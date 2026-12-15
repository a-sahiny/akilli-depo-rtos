/* Ekran sahnesi: çerçeve kodlama/çözme ve çizim listesi (10_Ekran 2, 5). Saf; display_task (kart), host testi ve
   PC aynası (p7_kart.js, satır satır aynı kurallar) kullanır. Bütün koordinatlar tamsayı; bölmeler negatif olmayan
   sayılarla yapılır (C ve JS aynı sonucu verir). */
#include "app_config.h"

#if APP_DISPLAY                         // ekran modülü kapalıyken boş derlenir

#include "scene.h"

#include <string.h>

#define MAP_OX     DG_MAP_X             // harita -> ekran
#define MAP_OY     DG_MAP_Y
#define FONT_GLYPH (DG_FONT_W * DG_FONT_H)
#define BIG_GLYPH  (DG_BIG_W * DG_BIG_H)
#define TOP_Y      4                    // üst bant yazı satırı
#define PX         344                  // sağ panel yazı sütunu
#define PR         476                  // sağ panel sağ kenar (sağa yaslı yazılar)
#define PITCH      11                   // panel satır aralığı: 6x13'te büyük harf 9 px + 2 px boşluk
#define SYS_Y      25                   // SİSTEM satırları: SYS_Y + 11 i (3 satır)
#define BIG_Y      60                   // büyük M yazısı (2x)
#define SEIS_X     346
#define SEIS_Y     84
#define SEIS_H     36
#define SEIS_MID   101
#define SEIS_AMP   17                   // en büyük genlik (px), SEIS_MID +- SEIS_AMP kutunun içinde
#define ROW0       123                  // robot satırları: ROW0 + 11 i
#define QLBL_Y     214                  // kuyruk satırları: QLBL_Y + 11 q, çubuk satırın ortasında
#define QBAR_X     386
#define QBAR_W     90
#define RACK_TOP   14                   // raf: ad şeridi, kutu sıraları altında
#define RACK_ROWH  21                   // (58 - 16) / 2: iki sıra
#define RACK_CW    23                   // dört göz arası
#define BOX_W      19                   // kutu (raf gözü)
#define BOX_H      16
#define LANE_H     47                   // yatay koridorun şerit boyu: 65 - 2 x 9
#define LANE_V     64                   // dikey koridor ve dar geçidin şerit boyu: 82 - 2 x 9
#define ST_BLOCKED 19U                  // dg_states "BLK_AHEAD"
#define ST_WORK    0x1614U              // iş başında: LOADING 2, UNLOAD 4, CLEAR 9, INSPECT 10, RESTOCK 12 (bit maskesi)

/* ---------- küçük yardımcılar ---------- */

static uint16_t get16(const uint8_t *p)
{
    return (uint16_t)(((uint16_t)p[0] << 8) | p[1]);
}

static uint32_t get32(const uint8_t *p)
{
    return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 8) | p[3];
}

static void put16(uint8_t *p, uint16_t v)
{
    p[0] = (uint8_t)(v >> 8);
    p[1] = (uint8_t)v;
}

static void put32(uint8_t *p, uint32_t v)
{
    p[0] = (uint8_t)(v >> 24);
    p[1] = (uint8_t)(v >> 16);
    p[2] = (uint8_t)(v >> 8);
    p[3] = (uint8_t)v;
}

/* v'yi en az width haneli (sıfır dolgulu) ondalık yazar; yazılan karakter sayısı. */
static int fmt_u(char *out, uint32_t v, int width)
{
    char t[10];
    int n = 0;
    do
    {
        t[n++] = (char)('0' + (v % 10U));
        v /= 10U;
    } while ((v != 0U) && (n < 10));
    while ((n < width) && (n < 10))
    {
        t[n++] = '0';
    }
    for (int i = 0; i < n; ++i)
    {
        out[i] = t[n - 1 - i];
    }
    return n;
}

static int fmt_hex4(char *out, uint16_t v)
{
    static const char hx[] = "0123456789ABCDEF";
    for (int i = 0; i < 4; ++i)
    {
        out[i] = hx[(v >> (12 - 4 * i)) & 0xFU];
    }
    return 4;
}

static int str_put(char *out, const char *s)
{
    int n = 0;
    while (s[n] != '\0')
    {
        out[n] = s[n];
        ++n;
    }
    return n;
}

/* UTF-8'den sıradaki kod noktası; *i ilerler. Bozuk bayt '?' sayılır. */
static uint16_t utf8_next(const char *s, int len, int *i)
{
    uint8_t c = (uint8_t)s[*i];
    if (c < 0x80U)
    {
        *i += 1;
        return c;
    }
    if (((c & 0xE0U) == 0xC0U) && ((*i + 1) < len))
    {
        uint16_t cp = (uint16_t)(((c & 0x1FU) << 6) | ((uint8_t)s[*i + 1] & 0x3FU));
        *i += 2;
        return cp;
    }
    if (((c & 0xF0U) == 0xE0U) && ((*i + 2) < len))
    {
        uint16_t cp = (uint16_t)(((c & 0x0FU) << 12) | (((uint8_t)s[*i + 1] & 0x3FU) << 6) | ((uint8_t)s[*i + 2] & 0x3FU));
        *i += 3;
        return cp;
    }
    *i += 1;
    return '?';
}

/* Kod noktasının glif sırası (ikili arama); yoksa -1. */
static int glyph_find(const uint16_t *tab, int n, uint16_t cp)
{
    int lo = 0;
    int hi = n - 1;
    while (lo <= hi)
    {
        int mid = (lo + hi) / 2;
        if (tab[mid] == cp)
        {
            return mid;
        }
        if (tab[mid] < cp)
        {
            lo = mid + 1;
        }
        else
        {
            hi = mid - 1;
        }
    }
    return -1;
}

/* Yazı (6x13); boşluk işlem üretmez. Çizilen genişlik (px). */
static int text_len(const char *s, int len, GfxList *l, int x, int y, uint16_t color)
{
    int i = 0;
    int cx = x;
    while (i < len)
    {
        uint16_t cp = utf8_next(s, len, &i);
        if (cp != ' ')
        {
            int g = glyph_find(dg_font_cp, (int)DG_FONT_N, cp);
            if (g < 0)
            {
                g = glyph_find(dg_font_cp, (int)DG_FONT_N, '?');
            }
            gfx_mask(l, DG_ATLAS_FONT + (uint32_t)g * FONT_GLYPH, DG_FONT_W, DG_FONT_H, cx, y, color);
        }
        cx += DG_FONT_W;
    }
    return cx - x;
}

static int text(GfxList *l, int x, int y, const char *s, uint16_t color)
{
    return text_len(s, (int)strlen(s), l, x, y, color);
}

/* Kod noktası sayısı x 6 (sağa ya da ortaya yaslamak için). */
static int text_w(const char *s, int len)
{
    int i = 0;
    int n = 0;
    while (i < len)
    {
        (void)utf8_next(s, len, &i);
        ++n;
    }
    return n * DG_FONT_W;
}

static void text_right(GfxList *l, int xr, int y, const char *s, uint16_t color)
{
    int len = (int)strlen(s);
    (void)text_len(s, len, l, xr - text_w(s, len), y, color);
}

static void big_text(GfxList *l, int x, int y, const char *s, uint16_t color)
{
    int len = (int)strlen(s);
    int i = 0;
    int cx = x;
    while (i < len)
    {
        uint16_t cp = utf8_next(s, len, &i);
        int g = glyph_find(dg_big_cp, (int)DG_BIG_N, cp);
        if ((cp != ' ') && (g >= 0))
        {
            gfx_mask(l, DG_ATLAS_BIG + (uint32_t)g * BIG_GLYPH, DG_BIG_W, DG_BIG_H, cx, y, color);
        }
        cx += DG_BIG_W;
    }
}

/* Çerçeve (iç kenar t px). */
static void frame(GfxList *l, int x, int y, int w, int h, int t, uint16_t color)
{
    gfx_fill(l, x, y, w, t, color);
    gfx_fill(l, x, y + h - t, w, t, color);
    gfx_fill(l, x, y + t, t, h - 2 * t, color);
    gfx_fill(l, x + w - t, y + t, t, h - 2 * t, color);
}

static int is_slot(int n)
{
    return (dg_nodes[n].type == DG_T_PARK) || (dg_nodes[n].type == DG_T_BASE);
}

/* Kenara dik dikdörtgen: eksen boyunca [a0, a1] (mutlak, dahil), eksene dik [o0, o1] (mutlak ofset, dahil). */
static void axis_fill(GfxList *l, int e, int a0, int a1, int o0, int o1, int ox, int oy, uint16_t color)
{
    const DgEdge *E = &dg_edges[e];
    const DgNode *A = &dg_nodes[E->a];
    int lo = (a0 < a1) ? a0 : a1;
    int hi = (a0 < a1) ? a1 : a0;
    if (E->uy == 0)
    {
        gfx_fill(l, lo + ox, A->y + o0 + oy, hi - lo + 1, o1 - o0 + 1, color);
    }
    else
    {
        gfx_fill(l, A->x + o0 + ox, lo + oy, o1 - o0 + 1, hi - lo + 1, color);
    }
}

/* Kenarın eksen koordinatı: a düğümünden s px ileri (yatayda x, dikeyde y). */
static int axis_at(int e, int s)
{
    const DgEdge *E = &dg_edges[e];
    const DgNode *A = &dg_nodes[E->a];
    return (E->uy == 0) ? (A->x + E->ux * s) : (A->y + E->uy * s);
}

/* Kesikli çizgi (3 dolu, 3 boş) eksen boyunca [a0, a1], dik ofset [o0, o1]. */
static void axis_dash(GfxList *l, int e, int a0, int a1, int o0, int o1, int ox, int oy, uint16_t color)
{
    int lo = (a0 < a1) ? a0 : a1;
    int hi = (a0 < a1) ? a1 : a0;
    const DgEdge *E = &dg_edges[e];
    for (int p = lo; p <= hi; p += 6)
    {
        int q = (p + 2 < hi) ? p + 2 : hi;
        if (E->uy == 0)
        {
            gfx_fill(l, p + ox, dg_nodes[E->a].y + o0 + oy, q - p + 1, o1 - o0 + 1, color);
        }
        else
        {
            gfx_fill(l, dg_nodes[E->a].x + o0 + ox, p + oy, o1 - o0 + 1, q - p + 1, color);
        }
    }
}

/* Araç yerel dikdörtgeni -> ekran: u ileri, v sağa (uçlar dahil); h yön (0 doğu, 1 güney, 2 batı, 3 kuzey). */
static void vrect(GfxList *l, int x, int y, int h, int u0, int u1, int v0, int v1, uint16_t color)
{
    static const int8_t HX[4] = { 1, 0, -1, 0 };
    static const int8_t HY[4] = { 0, 1, 0, -1 };
    int hx = HX[h];
    int hy = HY[h];
    int xa = x + u0 * hx - v0 * hy;                     // sağ = (-hy, hx)
    int ya = y + u0 * hy + v0 * hx;
    int xb = x + u1 * hx - v1 * hy;
    int yb = y + u1 * hy + v1 * hx;
    int x0 = (xa < xb) ? xa : xb;
    int y0 = (ya < yb) ? ya : yb;
    int x1 = (xa < xb) ? xb : xa;
    int y1 = (ya < yb) ? yb : ya;
    gfx_fill(l, x0, y0, x1 - x0 + 1, y1 - y0 + 1, color);
}

/* Dikey yazı (yalnız ASCII): karakterler 10 px arayla alt alta; dar geçidin içine sığar. */
static void text_v(GfxList *l, int x, int y, const char *s, uint16_t color)
{
    for (int i = 0; s[i] != '\0'; ++i)
    {
        char c[2];
        c[0] = s[i];
        c[1] = '\0';
        (void)text(l, x, y + 10 * i, c, color);
    }
}

/* Raf i'nin k. gözü (0..7: iki sıra x dört), harita koordinatı. */
static void rack_box(int i, int k, int *x, int *y)
{
    const DgRack *r = &dg_racks[i];
    *x = r->x0 + 9 + RACK_CW * (k % 4);
    *y = r->y0 + RACK_TOP + 1 + RACK_ROWH * (k / 4);
}

/* ---------- sahne verisi ---------- */

static uint8_t dir_of(int ux, int uy)
{
    if (ux > 0)
    {
        return 0U;
    }
    if (uy > 0)
    {
        return 1U;
    }
    return (ux < 0) ? 2U : 3U;
}

/* Araç yönü (alıcı durumu): şeritte gidiş yönü; güvenlik şeridinde eksendeki önceki yön; yuva bağlantısında ilerleme
   artıyorsa yuvaya, azalıyorsa kavşağa, yuvaya kavşaktan yeni girdiyse yuvaya, ilk görülüşte kavşağa bakar; kutuda son
   yön korunur (ilk görülüşte doğu). Kart, PC aynası ve test aynı çerçeve dizisinden aynı yönü bulur (HT-SC-02). */
static void heading_update(Scene *s, int i)
{
    const SceneRobot *r = &s->robot[i];
    int loc = r->loc;

    if (loc >= (int)DG_NODES)
    {
        int e = (loc - 21) / 3;
        int k = (loc - 21) % 3;
        const DgEdge *E = &dg_edges[e];
        uint8_t fw = dir_of(E->ux, E->uy);
        uint8_t bk = dir_of(-E->ux, -E->uy);
        if (E->narrow != 0U)
        {
            s->hd[i] = (r->toward == E->b) ? fw : bk;
        }
        else if (k == 2)
        {
            s->hd[i] = (s->hd[i] == bk) ? bk : fw;
        }
        else
        {
            s->hd[i] = (k == 1) ? bk : fw;
        }
    }
    else if (is_slot(loc))
    {
        for (int e = 14; e < (int)DG_EDGES; ++e)
        {
            const DgEdge *E = &dg_edges[e];
            if (E->b != loc)
            {
                continue;
            }
            uint8_t in = dir_of(E->ux, E->uy);          // kavşaktan yuvaya
            uint8_t out = dir_of(-E->ux, -E->uy);
            if (s->hd_loc[i] != (uint8_t)loc)
            {
                s->hd[i] = (s->hd_loc[i] == E->a) ? in : out;
            }
            else if (r->progress > s->hd_prog[i])
            {
                s->hd[i] = in;
            }
            else if (r->progress < s->hd_prog[i])
            {
                s->hd[i] = out;
            }
        }
    }
    else if (s->hd_loc[i] == 0xFFU)
    {
        s->hd[i] = 0U;
    }
    s->hd_loc[i] = (uint8_t)loc;
    s->hd_prog[i] = r->progress;
}

void scene_default(Scene *s)
{
    memset(s, 0, sizeof(*s));
    s->mode = 7U;                                       // "DEMO": PC bağlı değil, statik görünüm
    for (int i = 0; i < 8; ++i)
    {
        SceneRobot *r = &s->robot[i];
        r->loc = (uint8_t)((i < 6) ? (13 + i) : (19 + i - 6));   // P1..P6, BK1, BK2
        r->progress = SCENE_PROG_MAX;
        r->toward = r->loc;
        r->state = (uint8_t)((i < 6) ? 0U : 7U);       // PARKED / BASE
        r->flags = (uint8_t)(((i >= (int)APP_CARRIERS) && (i < 6)) ? SCN_RF_ABSENT : 0U);   // R5, R6 filoda yok
    }
    static const char msg[] = "PC BAĞLI DEĞİL: STATİK GÖRÜNÜM";
    s->ticker_len = (uint8_t)(sizeof(msg) - 1U);
    memcpy(s->ticker, msg, sizeof(msg) - 1U);
    s->q_cap[0] = 16U;
    s->q_cap[1] = 24U;
    s->q_cap[2] = 32U;
    memset(s->stock, 8, sizeof(s->stock));
    memset(s->hd_loc, 0xFF, sizeof(s->hd_loc));
    for (int i = 0; i < 8; ++i)
    {
        heading_update(s, i);
    }
}

static void seis_push(Scene *s, uint8_t v)
{
    memmove(&s->seis[0], &s->seis[1], SCENE_SEIS_N - 1U);
    s->seis[SCENE_SEIS_N - 1U] = v;
}

int scene_decode_r(Scene *s, const uint8_t *p, uint16_t len)
{
    if ((len != SCENE_R_LEN) || (p[2] >= DG_MODES) || (p[5] > 6U) || (p[57] > 8U))
    {
        return 0;
    }
    for (int i = 83; i <= 85; ++i)
    {
        if (((p[i] >> 4) > 8U) || ((p[i] & 0x0FU) > 8U))
        {
            return 0;                                   // raf stoğu ve YR kutusu 0..8
        }
    }
    for (int i = 0; i < 8; ++i)
    {
        const uint8_t *r = &p[9 + 6 * i];
        if ((r[0] >= DG_RES) || (r[1] > SCENE_PROG_MAX) || (r[2] >= DG_NODES) || (r[3] >= DG_STATES))
        {
            return 0;
        }
    }
    for (int i = 0; i < p[57]; ++i)
    {
        const uint8_t *o = &p[58 + 3 * i];
        if ((o[0] >= 14U) || ((o[1] & 0x7FU) >= DG_RACKS))
        {
            return 0;
        }
    }
    s->seq = get16(&p[0]);
    s->mode = p[2];
    s->quake = p[3];
    s->m10 = p[4];
    s->shake_px = p[5];
    s->seis_seq = get16(&p[6]);
    s->seis_val = p[8];
    for (int i = 0; i < 8; ++i)
    {
        const uint8_t *r = &p[9 + 6 * i];
        s->robot[i].loc = r[0];
        s->robot[i].progress = r[1];
        s->robot[i].toward = r[2];
        s->robot[i].state = r[3];
        s->robot[i].job_low = r[4];
        s->robot[i].flags = r[5];
    }
    s->obs_count = p[57];
    memset(s->obs, 0, sizeof(s->obs));
    for (int i = 0; i < s->obs_count; ++i)
    {
        s->obs[i].edge = p[58 + 3 * i];
        s->obs[i].kind_rack = p[59 + 3 * i];
        s->obs[i].pos = p[60 + 3 * i];
    }
    s->overlay = p[82];
    s->stock[0] = (uint8_t)(p[83] >> 4);
    s->stock[1] = (uint8_t)(p[83] & 0x0FU);
    s->stock[2] = (uint8_t)(p[84] >> 4);
    s->stock[3] = (uint8_t)(p[84] & 0x0FU);
    s->yr_bin[0] = (uint8_t)(p[85] >> 4);
    s->yr_bin[1] = (uint8_t)(p[85] & 0x0FU);
    for (int i = 0; i < 8; ++i)
    {
        heading_update(s, i);
    }
    /* Sismograf: yeni seis_seq'te örnek eklenir; kayıp örnekler 0 olarak eklenir (tekrar çizilmez, 08 4.2.3). */
    if (s->seis_valid == 0U)
    {
        seis_push(s, s->seis_val);
        s->seis_valid = 1U;
    }
    else
    {
        uint16_t gap = (uint16_t)(s->seis_seq - s->seis_last);
        if (gap > SCENE_SEIS_N)
        {
            memset(s->seis, 0, sizeof(s->seis));
            seis_push(s, s->seis_val);
        }
        else if (gap > 0U)
        {
            for (uint16_t k = 1U; k < gap; ++k)
            {
                seis_push(s, 0U);
            }
            seis_push(s, s->seis_val);
        }
    }
    s->seis_last = s->seis_seq;
    return 1;
}

int scene_decode_s(Scene *s, const uint8_t *p, uint16_t len)
{
    if ((len < SCENE_S_HDR) || (p[2] > SCENE_S_MAX_N) || (len != (uint16_t)(SCENE_S_HDR + 2U * p[2])))
    {
        return 0;
    }
    for (int i = 0; i < p[2]; ++i)
    {
        uint8_t id = p[3 + 2 * i];
        uint8_t st = p[4 + 2 * i];
        if ((id >= DG_RES) || (((st & 0x03U) == 0U) && ((st & 0x80U) == 0U)) || (((st >> 2) & 0x0FU) > 8U) || ((st & 0x40U) != 0U))
        {
            return 0;
        }
    }
    s->s_seq = get16(&p[0]);
    memset(s->res, 0, sizeof(s->res));
    for (int i = 0; i < p[2]; ++i)
    {
        s->res[p[3 + 2 * i]] = p[4 + 2 * i];
    }
    return 1;
}

int scene_decode_p(Scene *s, const uint8_t *p, uint16_t len)
{
    if ((len < SCENE_P_HDR) || (p[22] > SCENE_TICKER_MAX) || (len != (uint16_t)(SCENE_P_HDR + p[22])))
    {
        return 0;
    }
    s->p_seq = get16(&p[0]);
    s->session = get16(&p[2]);
    s->t_ds = get32(&p[4]);
    s->jobs_pending = p[8];
    s->jobs_done = get16(&p[9]);
    s->deadlocks = get16(&p[11]);
    for (int q = 0; q < 3; ++q)
    {
        s->q_level[q] = p[13 + q];
        s->q_cap[q] = p[16 + q];
        s->q_hwm[q] = p[19 + q];
    }
    s->ticker_len = p[22];
    memcpy(s->ticker, &p[23], p[22]);
    return 1;
}

uint16_t scene_encode_r(const Scene *s, uint8_t *out)
{
    memset(out, 0, SCENE_R_LEN);
    put16(&out[0], s->seq);
    out[2] = s->mode;
    out[3] = s->quake;
    out[4] = s->m10;
    out[5] = s->shake_px;
    put16(&out[6], s->seis_seq);
    out[8] = s->seis_val;
    for (int i = 0; i < 8; ++i)
    {
        uint8_t *r = &out[9 + 6 * i];
        r[0] = s->robot[i].loc;
        r[1] = s->robot[i].progress;
        r[2] = s->robot[i].toward;
        r[3] = s->robot[i].state;
        r[4] = s->robot[i].job_low;
        r[5] = s->robot[i].flags;
    }
    out[57] = s->obs_count;
    for (int i = 0; i < s->obs_count; ++i)
    {
        out[58 + 3 * i] = s->obs[i].edge;
        out[59 + 3 * i] = s->obs[i].kind_rack;
        out[60 + 3 * i] = s->obs[i].pos;
    }
    out[82] = s->overlay;
    out[83] = (uint8_t)((s->stock[0] << 4) | s->stock[1]);
    out[84] = (uint8_t)((s->stock[2] << 4) | s->stock[3]);
    out[85] = (uint8_t)((s->yr_bin[0] << 4) | s->yr_bin[1]);
    return SCENE_R_LEN;
}

uint16_t scene_encode_s(const Scene *s, uint8_t *out)
{
    uint8_t n = 0U;
    for (int i = 0; (i < (int)DG_RES) && (n < SCENE_S_MAX_N); ++i)
    {
        if (s->res[i] != 0U)
        {
            out[3 + 2 * n] = (uint8_t)i;
            out[4 + 2 * n] = s->res[i];
            ++n;
        }
    }
    put16(&out[0], s->seq);
    out[2] = n;
    return (uint16_t)(SCENE_S_HDR + 2U * n);
}

uint16_t scene_encode_p(const Scene *s, uint8_t *out)
{
    put16(&out[0], s->seq);
    put16(&out[2], s->session);
    put32(&out[4], s->t_ds);
    out[8] = s->jobs_pending;
    put16(&out[9], s->jobs_done);
    put16(&out[11], s->deadlocks);
    for (int q = 0; q < 3; ++q)
    {
        out[13 + q] = s->q_level[q];
        out[16 + q] = s->q_cap[q];
        out[19 + q] = s->q_hwm[q];
    }
    out[22] = s->ticker_len;
    memcpy(&out[23], s->ticker, s->ticker_len);
    return (uint16_t)(SCENE_P_HDR + s->ticker_len);
}

/* ---------- konumlar ---------- */

void scene_robot_xy(const Scene *s, int i, int *x, int *y)
{
    const SceneRobot *r = &s->robot[i];
    int loc = r->loc;
    if (loc < (int)DG_NODES)
    {
        *x = dg_nodes[loc].x;
        *y = dg_nodes[loc].y;
        if (is_slot(loc) && (r->progress < SCENE_PROG_MAX))
        {
            for (int e = 14; e < (int)DG_EDGES; ++e)      // yuva bağlantısı: kutu kenarından yuva merkezine
            {
                if (dg_edges[e].b == loc)
                {
                    const DgEdge *E = &dg_edges[e];
                    int sd = DG_HB + (E->ll * r->progress) / (int)SCENE_PROG_MAX;
                    *x = dg_nodes[E->a].x + E->ux * sd;
                    *y = dg_nodes[E->a].y + E->uy * sd;
                }
            }
        }
        return;
    }
    int e = (loc - 21) / 3;
    int k = (loc - 21) % 3;
    const DgEdge *E = &dg_edges[e];
    int d;
    int off;
    if (E->narrow != 0U)
    {
        d = (r->toward == E->b) ? 0 : 1;
        off = 0;
    }
    else
    {
        d = (k == 1) ? 1 : 0;
        off = (k == 2) ? 0 : DG_LO;
    }
    int c = DG_HB + (E->ll * r->progress) / (int)SCENE_PROG_MAX;
    int rx = -E->uy;                                    // a -> b yönünün sağı (ekranda y aşağı)
    int ry = E->ux;
    if (d == 0)
    {
        *x = dg_nodes[E->a].x + c * E->ux + off * rx;
        *y = dg_nodes[E->a].y + c * E->uy + off * ry;
    }
    else
    {
        *x = dg_nodes[E->b].x - c * E->ux - off * rx;
        *y = dg_nodes[E->b].y - c * E->uy - off * ry;
    }
}

/* Sarsıntı ofseti: seq'ten 16 bit karıştırma; iki tarafta aynı. */
static void shake_of(uint16_t seq, int px, int *dx, int *dy)
{
    *dx = 0;
    *dy = 0;
    if (px == 0)
    {
        return;
    }
    uint32_t v = ((uint32_t)seq * 40503U + 12345U) & 0xFFFFU;
    v ^= v >> 7;
    v ^= (v << 9) & 0xFFFFU;
    v ^= v >> 13;
    int span = 2 * px + 1;
    *dx = (int)(v % (uint32_t)span) - px;
    *dy = (int)((v >> 8) % (uint32_t)span) - px;
}

/* ---------- statik arka plan ---------- */

void scene_build_bg(GfxList *l)
{
    gfx_reset(l);
    gfx_fill(l, 0, 0, DG_W, DG_H, DG_C_SURFACE);
    gfx_fill(l, 0, 0, DG_W, 22, DG_C_PLANE);
    (void)text(l, 4, TOP_Y, "AKILLI DEPO", DG_C_TEXT);
    gfx_clip(l, DG_MAP_X, DG_MAP_Y, DG_MAP_W, DG_MAP_H);
    /* saha ve 20 px ızgara (PC depo sahasıyla aynı görünüm, tools/html/pc_kart/sahne.js) */
    gfx_fill(l, DG_MAP_X, DG_MAP_Y, DG_MAP_W, DG_MAP_H, DG_C_SAHA);
    for (int x = 10; x < DG_MAP_W; x += 20)
    {
        gfx_fill(l, DG_MAP_X + x, DG_MAP_Y, 1, DG_MAP_H, DG_C_MAP_GRID);
    }
    for (int y = 10; y < DG_MAP_H; y += 20)
    {
        gfx_fill(l, DG_MAP_X, DG_MAP_Y + y, DG_MAP_W, 1, DG_C_MAP_GRID);
    }
    /* raflar: gövde, çerçeve, ad, iki raf tahtası, sekiz kutu; eksilen kutu dinamik katmanda boş göz olur */
    for (int i = 0; i < (int)DG_RACKS; ++i)
    {
        const DgRack *r = &dg_racks[i];
        int y0 = r->y0 + MAP_OY;
        gfx_fill(l, r->x0, y0, r->x1 - r->x0, r->y1 - r->y0, DG_C_RACK);
        frame(l, r->x0, y0, r->x1 - r->x0, r->y1 - r->y0, 1, DG_C_SHELF_LINE);
        (void)text(l, r->x0 + 4, y0 + 1, r->name, DG_C_RACK_TEXT);
        for (int row = 0; row < 2; ++row)
        {
            gfx_fill(l, r->x0 + 4, y0 + RACK_TOP + RACK_ROWH * row + RACK_ROWH - 1, r->x1 - r->x0 - 8, 1, DG_C_SHELF_BAR);
        }
        for (int k = 0; k < 8; ++k)
        {
            int bx;
            int by;
            rack_box(i, k, &bx, &by);
            by += MAP_OY;
            gfx_fill(l, bx, by, BOX_W, BOX_H, DG_C_BOX);
            gfx_fill(l, bx + 1, by + 1, BOX_W - 2, 2, DG_C_BOX_TOP);
            gfx_fill(l, bx + BOX_W / 2, by, 1, BOX_H, DG_C_BOX_TAPE);
        }
    }
    /* yollar: koridorda iki tek yönlü şerit (kesikli) ve yön okları, ortada güvenlik şeridi (noktalı); dar geçit
       sarı kenarlı; yuva bağlantısı ince */
    for (int e = 0; e < (int)DG_EDGES; ++e)
    {
        const DgEdge *E = &dg_edges[e];
        const DgNode *A = &dg_nodes[E->a];
        int a0 = axis_at(e, 0);
        int a1 = axis_at(e, E->len);
        if (E->corr == 0U)
        {
            axis_fill(l, e, axis_at(e, DG_HB), a1, -DG_SPUR_HALF, DG_SPUR_HALF, 0, MAP_OY, DG_C_CORRIDOR);
            continue;
        }
        int horiz = (E->uy == 0);
        int sx = horiz ? (A->x + DG_HB) : A->x;         // şeridin başı: a kutusunun kenarı (koridorlar a -> b artan yönde)
        int sy = (horiz ? A->y : (A->y + DG_HB)) + MAP_OY;
        if (E->narrow != 0U)
        {
            axis_fill(l, e, a0, a1, -6, 6, 0, MAP_OY, DG_C_NARROW);
            gfx_mask(l, DG_SPR_DASH_V64, 1, LANE_V, sx - 6, sy, DG_C_HAZ);
            gfx_mask(l, DG_SPR_DASH_V64, 1, LANE_V, sx + 6, sy, DG_C_HAZ);
            gfx_mask(l, DG_SPR_DOT_V64, 1, LANE_V, sx, sy, DG_C_SAFE_LINE);
            continue;
        }
        axis_fill(l, e, a0, a1, -DG_CORR_HALF, DG_CORR_HALF - 1, 0, MAP_OY, DG_C_CORRIDOR);
        if (horiz)
        {
            gfx_mask(l, DG_SPR_DASH_H47, LANE_H, 1, sx, sy - DG_LO, DG_C_SAFE_LINE);
            gfx_mask(l, DG_SPR_DASH_H47, LANE_H, 1, sx, sy + DG_LO, DG_C_SAFE_LINE);
            gfx_mask(l, DG_SPR_DOT_H47, LANE_H, 1, sx, sy, DG_C_SAFE);
            gfx_mask(l, DG_SPR_ARR_E, 5, 5, sx + LANE_H / 2 - 2, sy + DG_LO - 2, DG_C_ARROW);  // a -> b sağ şeritte (aşağıda)
            gfx_mask(l, DG_SPR_ARR_W, 5, 5, sx + LANE_H / 2 - 2, sy - DG_LO - 2, DG_C_ARROW);
        }
        else
        {
            gfx_mask(l, DG_SPR_DASH_V64, 1, LANE_V, sx - DG_LO, sy, DG_C_SAFE_LINE);
            gfx_mask(l, DG_SPR_DASH_V64, 1, LANE_V, sx + DG_LO, sy, DG_C_SAFE_LINE);
            gfx_mask(l, DG_SPR_DOT_V64, 1, LANE_V, sx, sy, DG_C_SAFE);
            gfx_mask(l, DG_SPR_ARR_S, 5, 5, sx - DG_LO - 2, sy + LANE_V / 2 - 2, DG_C_ARROW);  // a -> b güneye, batı şeridi
            gfx_mask(l, DG_SPR_ARR_N, 5, 5, sx + DG_LO - 2, sy + LANE_V / 2 - 2, DG_C_ARROW);
        }
    }
    /* kavşak kutusu; YÜKLEME / TESLİM alanı ve etiketi; park yuvası (kesikli kare); YR üssü */
    for (int n = 0; n < (int)DG_NODES; ++n)
    {
        const DgNode *N = &dg_nodes[n];
        int x = N->x;
        int y = N->y + MAP_OY;
        if (N->type == DG_T_PARK)
        {
            gfx_fill(l, x - 8, y - 8, 16, 16, DG_C_CORRIDOR);
            gfx_mask(l, DG_SPR_PARK16, 16, 16, x - 8, y - 8, DG_C_PARK);
        }
        else if (N->type == DG_T_BASE)
        {
            gfx_fill(l, x - 9, y - 9, 18, 18, DG_C_CORRIDOR);
            frame(l, x - 9, y - 9, 18, 18, 1, DG_C_BASE);
        }
        else if ((N->type == DG_T_LOAD) || (N->type == DG_T_DROP))
        {
            char b[16];
            gfx_fill(l, x - 13, y - 13, 26, 26, DG_C_ZONE_BG);
            frame(l, x - 13, y - 13, 26, 26, 1, DG_C_ZONE);
            for (int k = -1; k <= 1; ++k)
            {
                gfx_fill(l, x + 3 * k, y - 11, 1, 4, DG_C_ZONE);    // istasyon çizgileri
            }
            int bn = str_put(b, (N->type == DG_T_LOAD) ? "YÜKLEME " : "TESLİM ");
            bn += str_put(&b[bn], N->label);
            b[bn] = '\0';
            int tw = text_w(b, bn);
            int ly = (N->y < 100) ? (y - 21) : (y + 21);   // üst sırada yukarıda, alt sırada aşağıda
            gfx_fill(l, x - tw / 2 - 3, ly - 6, tw + 6, 13, DG_C_SURFACE);
            frame(l, x - tw / 2 - 3, ly - 6, tw + 6, 13, 1, DG_C_ZONE);
            (void)text(l, x - tw / 2, ly - 7, b, DG_C_ZONE);
        }
        else
        {
            gfx_fill(l, x - DG_HB, y - DG_HB, 2 * DG_HB, 2 * DG_HB, DG_C_CORRIDOR);
        }
    }
    text_v(l, 168, 63 + MAP_OY, "Z1", DG_C_HAZ);
    text_v(l, 168, 145 + MAP_OY, "Z2", DG_C_HAZ);
    (void)text(l, 4, 127 + MAP_OY, "YR1", DG_C_BASE);         // üssün altında: YR'nin kimlik etiketi üstte
    (void)text(l, 318, 127 + MAP_OY, "YR2", DG_C_BASE);
    gfx_clip(l, 0, 0, DG_W, DG_H);
    /* sağ panel ve alt şerit */
    gfx_fill(l, 340, 22, 140, 232, DG_C_PLANE);
    gfx_fill(l, 340, 22, 1, 232, DG_C_GRID);
    gfx_fill(l, 340, 22, 140, 1, DG_C_GRID);
    gfx_fill(l, 340, 59, 140, 1, DG_C_GRID);
    gfx_fill(l, 340, 122, 140, 1, DG_C_GRID);
    gfx_fill(l, 340, 212, 140, 1, DG_C_GRID);
    gfx_fill(l, SEIS_X, SEIS_Y, (int)SCENE_SEIS_N, SEIS_H, DG_C_SEIS_BG);
    gfx_fill(l, SEIS_X, SEIS_MID, (int)SCENE_SEIS_N, 1, DG_C_GRID);
    for (int q = 0; q < 3; ++q)
    {
        (void)text(l, PX, QLBL_Y + PITCH * q, dg_queues[q], DG_C_DIM);
        gfx_fill(l, QBAR_X, QLBL_Y + PITCH * q + 4, QBAR_W, 5, DG_C_SEIS_BG);
    }
    gfx_fill(l, 0, 254, DG_W, 18, DG_C_PLANE);
}

/* ---------- dinamik sahne ---------- */

static uint16_t res_color(uint8_t st)
{
    if ((st & 0x03U) == 3U)
    {
        return DG_C_WARN;
    }
    return dg_robot_col[(st >> 2) & 0x0FU];
}

static void lanes(const Scene *s, GfxList *l, int ox, int oy)
{
    /* kapalı bölgeler (L2): kesikli kırmızı çizgi; önce çizilir, şerit durumları üstüne gelir */
    for (int e = 0; e < 14; ++e)
    {
        const DgEdge *E = &dg_edges[e];
        if ((s->res[21 + 3 * e] & 0x80U) == 0U)
        {
            continue;
        }
        int a0 = axis_at(e, 0);
        int a1 = axis_at(e, E->len);
        if (E->narrow != 0U)
        {
            axis_dash(l, e, a0, a1, -6, -5, ox, oy, DG_C_CRIT);
            axis_dash(l, e, a0, a1, 5, 6, ox, oy, DG_C_CRIT);
        }
        else
        {
            axis_dash(l, e, a0, a1, -9, -8, ox, oy, DG_C_CRIT);
            axis_dash(l, e, a0, a1, 7, 8, ox, oy, DG_C_CRIT);
        }
    }
    for (int e = 0; e < 14; ++e)
    {
        const DgEdge *E = &dg_edges[e];
        int b0 = axis_at(e, DG_HB);
        int b1 = axis_at(e, E->len - DG_HB - 1);
        for (int k = 0; k < 3; ++k)
        {
            uint8_t st = s->res[21 + 3 * e + k];
            if (((st & 0x03U) == 0U) || ((E->narrow != 0U) && (k != 0)))
            {
                continue;
            }
            /* şeridin ekseni: dik ofset (mutlak); k 0 a->b'nin sağı, k 1 solu, k 2 ve dar geçit eksen */
            int side = (E->uy == 0) ? E->ux : -E->uy;       // sağ yönün mutlak işareti
            int o = 0;
            if ((E->narrow == 0U) && (k != 2))
            {
                o = (k == 0) ? (DG_LO * side) : (-DG_LO * side);
            }
            int t = ((st & 0x03U) == 1U) ? 0 : 1;         // RESERVED 1 px, OCCUPIED/UNCERTAIN 3 px
            axis_fill(l, e, b0, b1, o - t, o + t, ox, oy, res_color(st));
        }
    }
    for (int n = 0; n < (int)DG_NODES; ++n)
    {
        uint8_t st = s->res[n];
        if (st == 0U)
        {
            continue;
        }
        uint16_t c = DG_C_CRIT;
        int t = 1;
        if ((st & 0x03U) != 0U)
        {
            c = res_color(st);
            t = ((st & 0x03U) == 1U) ? 1 : 2;
        }
        const DgNode *N = &dg_nodes[n];
        if (is_slot(n))
        {
            frame(l, N->x - DG_SLOT_HALF + 1 + ox, N->y - DG_SLOT_HALF + 1 + oy, 2 * DG_SLOT_HALF - 1, 2 * DG_SLOT_HALF - 1, t, c);
        }
        else
        {
            frame(l, N->x - DG_HB + 1 + ox, N->y - DG_HB + 1 + oy, 2 * DG_HB - 2, 2 * DG_HB - 2, t, c);
        }
    }
}

/* Kapalı dar geçit (L2): adın yerine dikey "KAPALI" (önce dar geçit rengiyle silinir, sarı kenar kalır). */
static void zone_closed(const Scene *s, GfxList *l, int ox, int oy)
{
    for (int z = 0; z < 2; ++z)
    {
        if ((s->res[21 + 3 * (12 + z)] & 0x80U) == 0U)
        {
            continue;
        }
        int y0 = (z == 0) ? 43 : 125;                   // dar geçidin içi: kutu kenarından kutu kenarına
        gfx_fill(l, 165 + ox, y0 + oy, 11, LANE_V, DG_C_NARROW);
        text_v(l, 168 + ox, y0 + oy, "KAPALI", DG_C_CRIT);
    }
}

/* Raf stoğu: eksilen kutuların gözü boş, başlıkta "s/8" (eksikse sarı). */
static void racks_dyn(const Scene *s, GfxList *l, int ox, int oy)
{
    char b[4];
    for (int i = 0; i < (int)DG_RACKS; ++i)
    {
        const DgRack *r = &dg_racks[i];
        int st = s->stock[i];
        for (int k = st; k < 8; ++k)
        {
            int bx;
            int by;
            rack_box(i, k, &bx, &by);
            gfx_fill(l, bx + ox, by + oy, BOX_W, BOX_H, DG_C_EMPTY);
        }
        b[0] = (char)('0' + st);
        b[1] = '/';
        b[2] = '8';
        b[3] = '\0';
        text_right(l, r->x1 - 4 + ox, r->y0 + 1 + oy, b, (st < 8) ? DG_C_WARN : DG_C_RACK_TEXT);
    }
}

/* Engel: raftan düşen kutu kümesi (sarı halka) ya da dar geçitte zemin hasarı (çatlak, kırmızı halka); PC'nin bildirdiği
   yerde. */
static void obstacles(const Scene *s, GfxList *l, int ox, int oy)
{
    static const int8_t BX[3] = { -5, 0, -3 };
    static const int8_t BY[3] = { -5, -1, 2 };
    for (int i = 0; i < s->obs_count; ++i)
    {
        const SceneObs *o = &s->obs[i];
        const DgEdge *E = &dg_edges[o->edge];
        int d = (E->len * o->pos + 127) / 255;
        int px = dg_nodes[E->a].x + E->ux * d + ox;
        int py = dg_nodes[E->a].y + E->uy * d + oy;
        int damage = (o->kind_rack & 0x80U) != 0U;
        if (damage)
        {
            gfx_fill(l, px - 7, py - 6, 14, 13, DG_C_CRACK);
            gfx_mask(l, DG_SPR_CRACK, 14, 13, px - 7, py - 6, DG_C_CRIT);
        }
        else
        {
            for (int k = 0; k < 3; ++k)
            {
                gfx_fill(l, px + BX[k], py + BY[k], 5, 5, DG_C_BOX);
                gfx_fill(l, px + BX[k], py + BY[k], 5, 1, DG_C_BOX_TOP);
            }
        }
        gfx_mask(l, DG_SPR_RING21, 21, 21, px - 10, py - 10, damage ? DG_C_CRIT : DG_C_WARN);
    }
}

/* Araç: üstten görünüm, gidiş yönüne bakar (14 x 10); arkada kimlik rengi, önde cam ve sensör, yüklüyse üstünde kutu;
   YR kum rengi, çizgili, kutusunda malzeme varsa üstünde kutu. Durum çerçevesi: durduruldu kırmızı, engel önünde sarı,
   iş başında yeşil, yol bekliyor açık. Üstünde (haritanın üst kenarında altında) robot renginde kimlik etiketi. */
static void robots(const Scene *s, GfxList *l, int ox, int oy)
{
    for (int i = 0; i < 8; ++i)
    {
        const SceneRobot *r = &s->robot[i];
        if ((r->flags & (SCN_RF_ABSENT | SCN_RF_CARRIED)) != 0U)
        {
            continue;                                   // filoda yok ya da kurtarıcının platformunda: ayrı çizilmez
        }
        int x;
        int y;
        scene_robot_xy(s, i, &x, &y);
        int top = (y < 20);
        x += ox;
        y += oy;
        int unk = (r->flags & SCN_RF_UNKNOWN) != 0U;
        int yr = (i >= 6);
        int h = s->hd[i];
        int horiz = ((h & 1) == 0);
        int hw = horiz ? 7 : 5;
        int hh = horiz ? 5 : 7;
        uint16_t col = unk ? DG_C_UNKNOWN : dg_robot_col[i + 1];
        uint16_t ring = 0U;
        int rt = 1;
        if ((r->flags & SCN_RF_STOPPED) != 0U)
        {
            ring = DG_C_CRIT;
            rt = 2;
        }
        else if (r->state == ST_BLOCKED)
        {
            ring = DG_C_WARN;
        }
        else if (((ST_WORK >> r->state) & 1U) != 0U)
        {
            ring = DG_C_GOOD;
        }
        else if ((r->flags & SCN_RF_WAIT) != 0U)
        {
            ring = DG_C_TEXT;
        }
        if (ring != 0U)
        {
            frame(l, x - hw - 2, y - hh - 2, 2 * hw + 4, 2 * hh + 4, rt, ring);
        }
        gfx_mask(l, horiz ? DG_SPR_VEH_H : DG_SPR_VEH_V, 2 * hw, 2 * hh, x - hw, y - hh,
                 unk ? DG_C_UNKNOWN : (yr ? DG_C_YR_BODY : DG_C_BODY));
        vrect(l, x, y, h, -6, -5, -4, 3, col);          // arka: kimlik rengi
        vrect(l, x, y, h, 3, 4, -3, 2, DG_C_WINDOW);    // ön cam
        vrect(l, x, y, h, 5, 5, -1, 0, DG_C_EYE);       // sensör
        if (yr)
        {
            for (int k = -3; k <= 1; k += 2)
            {
                vrect(l, x, y, h, k, k, -3, 3, DG_C_YR_STRIPE);
            }
            if (s->yr_bin[i - 6] > 0U)
            {
                vrect(l, x, y, h, -3, 1, -3, 2, DG_C_BOX);
                vrect(l, x, y, h, -3, 1, -3, -3, DG_C_BOX_TOP);
            }
        }
        else if ((r->flags & SCN_RF_LOADED) != 0U)
        {
            vrect(l, x, y, h, -3, 2, -3, 2, DG_C_BOX);
            vrect(l, x, y, h, -3, 2, -3, -3, DG_C_BOX_TOP);
            vrect(l, x, y, h, -1, -1, -3, 2, DG_C_BOX_TAPE);
        }
        int ty = top ? (y + 8) : (y - 18);
        char d[3];
        if (yr)
        {
            d[0] = 'Y';
            d[1] = unk ? '?' : (char)('1' + (i - 6));
            d[2] = '\0';
            gfx_mask(l, DG_SPR_PILL15, 15, 11, x - 7, ty, col);
            (void)text(l, x - 6, ty - 1, d, DG_C_PLANE);
        }
        else
        {
            d[0] = unk ? '?' : (char)('1' + i);
            d[1] = '\0';
            gfx_mask(l, DG_SPR_PILL9, 9, 11, x - 4, ty, col);
            (void)text(l, x - 3, ty - 1, d, DG_C_PLANE);
        }
    }
}

static void top_band(const Scene *s, GfxList *l)
{
    char b[24];
    int n;
    const char *mname = dg_modes[s->mode];
    int mw = text_w(mname, (int)strlen(mname));
    gfx_fill(l, 74, 5, 50, 12, dg_mode_col[s->mode]);
    (void)text(l, 74 + (50 - mw) / 2, TOP_Y, mname, DG_C_PLANE);
    n = str_put(b, "S:");
    if (s->session == 0U)
    {
        n += str_put(&b[n], "----");
    }
    else
    {
        n += fmt_hex4(&b[n], s->session);
    }
    b[n] = '\0';
    (void)text(l, 128, TOP_Y, b, DG_C_DIM);
    uint32_t ds = s->t_ds;
    n = fmt_u(b, (ds / 600U) % 100U, 2);
    b[n++] = ':';
    n += fmt_u(&b[n], (ds / 10U) % 60U, 2);
    b[n++] = '.';
    n += fmt_u(&b[n], ds % 10U, 1);
    b[n] = '\0';
    (void)text(l, 168, TOP_Y, b, DG_C_TEXT);
    (void)text(l, 216, TOP_Y, "RX", DG_C_DIM);
    gfx_mask(l, DG_SPR_DOT5, 5, 5, 229, 8, ((s->seq & 1U) != 0U) ? DG_C_GOOD : DG_C_AXIS);
    (void)text(l, 237, TOP_Y, "TX", DG_C_DIM);
    gfx_mask(l, DG_SPR_DOT5, 5, 5, 250, 8, ((s->seq & 1U) == 0U) ? DG_C_GOOD : DG_C_AXIS);
    (void)text(l, 260, TOP_Y, "DEMO", DG_C_DIM);
    if ((s->overlay & SCN_OV_STALL) != 0U)
    {
        (void)text(l, 290, TOP_Y, "STALL", DG_C_SERIOUS);
    }
    int lv = s->quake & 0x03U;
    n = str_put(b, "L");
    n += fmt_u(&b[n], (uint32_t)lv, 1);
    n += str_put(&b[n], " M");
    n += fmt_u(&b[n], s->m10 / 10U, 1);
    b[n++] = '.';
    n += fmt_u(&b[n], s->m10 % 10U, 1);
    b[n] = '\0';
    if (lv > 0)
    {
        gfx_fill(l, 400, 4, 76, 14, (lv >= 2) ? DG_C_CRIT : DG_C_WARN);
        (void)text(l, 400 + (76 - text_w(b, n)) / 2, TOP_Y, b, DG_C_PLANE);
    }
    else
    {
        text_right(l, 476, TOP_Y, b, DG_C_DIM);
    }
}

static void panel(const Scene *s, GfxList *l)
{
    char b[32];
    int n;
    n = str_put(b, "MOD ");
    n += str_put(&b[n], dg_modes[s->mode]);
    b[n] = '\0';
    (void)text(l, PX, SYS_Y, b, DG_C_TEXT);
    n = str_put(b, "İŞ B");
    n += fmt_u(&b[n], s->jobs_pending, 1);
    n += str_put(&b[n], " T");
    n += fmt_u(&b[n], s->jobs_done, 1);
    n += str_put(&b[n], " DL");
    n += fmt_u(&b[n], s->deadlocks, 1);
    b[n] = '\0';
    (void)text(l, PX, SYS_Y + PITCH, b, DG_C_DIM);
    int imu_lost = (s->overlay & SCN_OV_IMU_LOST) != 0U;
    int link_bad = (s->overlay & SCN_OV_LINK_DEGRADED) != 0U;
    n = str_put(b, imu_lost ? "IMU YOK" : "IMU OK");
    n += str_put(&b[n], link_bad ? " BAĞ ZAYIF" : " BAĞ OK");
    b[n] = '\0';
    (void)text(l, PX, SYS_Y + 2 * PITCH, b, (imu_lost || link_bad) ? DG_C_WARN : DG_C_DIM);
    /* deprem */
    int lv = s->quake & 0x03U;
    n = str_put(b, "M ");
    n += fmt_u(&b[n], s->m10 / 10U, 1);
    b[n++] = '.';
    n += fmt_u(&b[n], s->m10 % 10U, 1);
    b[n] = '\0';
    big_text(l, PX, BIG_Y, b, DG_C_TEXT);
    gfx_fill(l, 412, 66, 22, 12, (lv >= 2) ? DG_C_CRIT : ((lv == 1) ? DG_C_WARN : DG_C_AXIS));
    n = str_put(b, "L");
    n += fmt_u(&b[n], (uint32_t)lv, 1);
    b[n] = '\0';
    (void)text(l, 417, 65, b, (lv > 0) ? DG_C_PLANE : DG_C_TEXT);
    n = fmt_u(b, dg_pga_mg[(s->m10 < DG_PGA_N) ? s->m10 : (DG_PGA_N - 1U)], 1);
    b[n] = '\0';
    text_right(l, PR, 65, b, DG_C_DIM);
    uint16_t sc = (lv >= 2) ? DG_C_CRIT : ((lv == 1) ? DG_C_WARN : DG_C_R3);
    for (int i = 0; i < (int)SCENE_SEIS_N; ++i)
    {
        int a = ((int)s->seis[i] * SEIS_AMP + 127) / 255;
        if (a > 0)
        {
            gfx_fill(l, SEIS_X + i, SEIS_MID - a, 1, 2 * a + 1, sc);
        }
    }
    /* robotlar: yalnız filodakiler, boşluksuz satırlar (4 taşıyıcı + 2 YR = 6 satır) */
    int row = 0;
    for (int i = 0; i < 8; ++i)
    {
        const SceneRobot *r = &s->robot[i];
        if ((r->flags & SCN_RF_ABSENT) != 0U)
        {
            continue;
        }
        int y = ROW0 + PITCH * row;
        ++row;
        int unk = (r->flags & SCN_RF_UNKNOWN) != 0U;
        uint16_t c = unk ? DG_C_UNKNOWN : dg_robot_col[i + 1];
        if (i >= 6)
        {
            gfx_fill(l, PX, y + 4, 5, 5, c);
        }
        else
        {
            gfx_mask(l, DG_SPR_DOT5, 5, 5, PX, y + 4, c);
        }
        n = 0;
        if (i >= 6)
        {
            n += str_put(&b[n], "YR");
            n += fmt_u(&b[n], (uint32_t)(i - 5), 1);
        }
        else
        {
            b[n++] = 'R';
            n += fmt_u(&b[n], (uint32_t)(i + 1), 1);
        }
        b[n++] = ' ';
        n += str_put(&b[n], unk ? "UNKNOWN" : dg_states[r->state]);
        b[n] = '\0';
        (void)text(l, PX + 7, y, b, unk ? DG_C_WARN : DG_C_TEXT);
        if (r->job_low != 0U)
        {
            n = str_put(b, "J");
            n += fmt_u(&b[n], r->job_low, 1);
            b[n] = '\0';
            text_right(l, PR, y, b, DG_C_DIM);
        }
    }
    /* kuyruklar */
    for (int q = 0; q < 3; ++q)
    {
        int y = QLBL_Y + PITCH * q + 4;
        int cap = s->q_cap[q];
        if (cap == 0)
        {
            continue;
        }
        int lvl = (s->q_level[q] > cap) ? cap : s->q_level[q];
        int hw = (s->q_hwm[q] > cap) ? cap : s->q_hwm[q];
        int w = (QBAR_W * lvl) / cap;
        if (w > 0)
        {
            gfx_fill(l, QBAR_X, y, w, 5, DG_C_BLUE);
        }
        int hx = (QBAR_W * hw) / cap;
        gfx_fill(l, QBAR_X + ((hx > QBAR_W - 1) ? (QBAR_W - 1) : hx), y - 1, 1, 7, DG_C_TEXT);
    }
    /* alt şerit */
    (void)text_len(s->ticker, s->ticker_len, l, 4, 256, DG_C_TEXT);
}

void scene_build(const Scene *s, GfxList *l)
{
    gfx_reset(l);
    gfx_copy(l, 0, 0, 0, 0, DG_W, DG_H);
    int dx;
    int dy;
    shake_of(s->seq, s->shake_px, &dx, &dy);
    gfx_clip(l, DG_MAP_X, DG_MAP_Y, DG_MAP_W, DG_MAP_H);
    if ((dx != 0) || (dy != 0))
    {
        /* sarsıntı: harita BG'den kaydırılarak kopyalanır, açıkta kalan kenar düz renk (10_Ekran 3) */
        gfx_fill(l, DG_MAP_X, DG_MAP_Y, DG_MAP_W, DG_MAP_H, DG_C_PLANE);
        int sx = DG_MAP_X + ((dx < 0) ? -dx : 0);
        int sy = DG_MAP_Y + ((dy < 0) ? -dy : 0);
        int w = DG_MAP_W - ((dx < 0) ? -dx : dx);
        int h = DG_MAP_H - ((dy < 0) ? -dy : dy);
        gfx_copy(l, sx + dx, sy + dy, sx, sy, w, h);
    }
    zone_closed(s, l, dx, dy + MAP_OY);
    lanes(s, l, dx, dy + MAP_OY);
    racks_dyn(s, l, dx, dy + MAP_OY);
    obstacles(s, l, dx, dy + MAP_OY);
    robots(s, l, dx, dy + MAP_OY);
    gfx_clip(l, 0, 0, DG_W, DG_H);
    top_band(s, l);
    panel(s, l);
}

#endif
