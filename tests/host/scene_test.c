/* Ekran sahnesi host testi (HT-SC, HT-LY, HT-FNT; 10_Ekran 7).
   Test koşulları:
   LY-01 harita: 21 düğüm, 22 kenar (hepsi eksene paralel, uzunluk tamsayı), 4 raf, 63 kaynak
   FNT-01 atlas: ASCII 32..126 ve Türkçe harfler var, atlas yalnız 0/255
   SC-01 kodlama/çözme: rastgele 200 sahnede R/S/P -> çöz -> alanlar aynı; bozuk uzunluk ve alanlar reddedilir,
         reddedilen çerçeve sahneyi değiştirmez
   SC-02 (JS tarafı tests/host/test_scene_js.js): build/scene_vec.bin'deki her sahne için C çizimi; JS aynı baytları üretmeli
   SC-03 işlem sınırı: en kötü sahnede işlem <= GFX_OPS_MAX, düşen 0; her işlem ekran içinde
   SC-04 görünüm (araç simgeli harita, 06.12.2026): park eden robot yuvasının içinde; araç önü (sensör) gidiş yönünde
         (dört yön); yüklü robotta kutu; stok 6 olan rafta son iki göz boş; düşen kutu bildirilen yerde; YR kutusunda
         malzeme varsa üstünde kutu; robot kimlik etiketi robot renginde
   Komut satırı (kart testi tests/hil/display_demo.py için):
     scene_test --default <fb.bin>            varsayılan sahnenin 480x272 RGB565 görüntüsü
     scene_test --gen <N> <seed> <trios.bin>  N rastgele sahnelik R/S/P dizisi
     scene_test --render <trios.bin> <fb.bin> diziyi sırayla çözüp son sahnenin görüntüsü
     scene_test --sizeof                      sizeof(Scene) (kartın RAM'indeki sahneyle boy denetimi)
     scene_test --render-raw <scene.bin> <fb> kartın RAM'inden (SWD) okunan Scene'in görüntüsü
     scene_test --cmp-raw <scene.bin> <trios.bin|-> kartın sahnesi = dizinin sonu (ya da varsayılan sahne); kartın kendi
                                              IMU'sundan doldurduğu alanlar (seviye, M, sarsıntı, sismograf, IMU biti, alt
                                              şerit) hariç (display.c seis_overlay) */
#include "scene.h"
#include "gfx_ops.h"
#include "display_gen.h"
#include "app_config.h"

#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define FB_PIX (480 * 272)

static uint16_t bg[FB_PIX];
static uint16_t fb[FB_PIX];
static GfxList gl;

/* Yazılım yürütücüsü: kartın DMA2D + CPU yürütücüsüyle aynı anlam. */
static void run(const GfxList *l, uint16_t *dst, const uint16_t *src_bg)
{
    for (int i = 0; i < l->n; ++i)
    {
        const GfxOp *o = &l->op[i];
        assert((o->x >= 0) && (o->y >= 0) && ((o->x + o->w) <= 480) && ((o->y + o->h) <= 272));
        for (int r = 0; r < o->h; ++r)
        {
            uint16_t *row = &dst[(o->y + r) * 480 + o->x];
            for (int c = 0; c < o->w; ++c)
            {
                if (o->kind == GFX_FILL)
                {
                    row[c] = o->color;
                }
                else if (o->kind == GFX_COPY)
                {
                    row[c] = src_bg[o->src + (uint32_t)r * o->stride + (uint32_t)c];
                }
                else
                {
                    if (dg_atlas[o->src + (uint32_t)r * o->stride + (uint32_t)c] != 0U)
                    {
                        row[c] = o->color;
                    }
                }
            }
        }
    }
}

static void build_bg(void)
{
    scene_build_bg(&gl);
    assert(gl.dropped == 0U);
    memset(bg, 0, sizeof(bg));
    run(&gl, bg, bg);
}

static void render(const Scene *s)
{
    scene_build(s, &gl);
    assert(gl.dropped == 0U);
    memset(fb, 0, sizeof(fb));
    run(&gl, fb, bg);
}

static uint32_t rnd_state;

static uint32_t rnd(uint32_t n)
{
    rnd_state = rnd_state * 1103515245U + 12345U;
    return ((rnd_state >> 8) & 0xFFFFFFU) % n;
}

static const char *const tickers[] =
{
    "00:12.345 R3 GRANT e5→A2",
    "DEPREM L2: Z1–B2–Z2 KAPALI",
    "YR1 ÇIKIŞ ŞERİDİ · ENGEL #4",
    "İŞ J17 TESLİM ĞÜŞIÖÇ çğıöşü",
    ""
};

/* Geçerli rastgele sahne (alan sınırları 08_Protokol 4.2.3). */
static void gen_scene(Scene *s, uint16_t seq)
{
    memset(s, 0, sizeof(*s));
    s->seq = seq;
    s->mode = (uint8_t)rnd(DG_MODES);
    s->quake = (uint8_t)rnd(3);
    s->m10 = (uint8_t)rnd(90);
    s->shake_px = (uint8_t)(rnd(3) == 0 ? rnd(7) : 0);
    s->seis_seq = (uint16_t)(seq + rnd(3));
    s->seis_val = (uint8_t)rnd(256);
    for (int i = 0; i < 8; ++i)
    {
        SceneRobot *r = &s->robot[i];
        r->loc = (uint8_t)rnd(DG_RES);
        r->progress = (uint8_t)rnd(SCENE_PROG_MAX + 1U);
        if (r->loc >= DG_NODES)
        {
            const DgEdge *E = &dg_edges[(r->loc - 21) / 3];
            r->toward = rnd(2) ? E->a : E->b;
        }
        else
        {
            r->toward = r->loc;
        }
        r->state = (uint8_t)rnd(DG_STATES);
        r->job_low = (uint8_t)rnd(256);
        r->flags = (uint8_t)rnd(32);
    }
    s->obs_count = (uint8_t)rnd(9);
    for (int i = 0; i < s->obs_count; ++i)
    {
        s->obs[i].edge = (uint8_t)rnd(14);
        s->obs[i].kind_rack = (uint8_t)((rnd(2) ? 0x80U : 0U) | rnd(4));
        s->obs[i].pos = (uint8_t)rnd(256);
    }
    s->overlay = (uint8_t)(rnd(2) ? (SCN_OV_IMU_LOST | SCN_OV_STALL) : 0U);
    for (int i = 0; i < 4; ++i)
    {
        s->stock[i] = (uint8_t)rnd(9);
    }
    s->yr_bin[0] = (uint8_t)rnd(9);
    s->yr_bin[1] = (uint8_t)rnd(9);
    int k = (int)rnd(SCENE_S_MAX_N + 1U);
    for (int i = 0; i < k; ++i)
    {
        int id = (int)rnd(DG_RES);
        uint8_t st = (uint8_t)(1U + rnd(3));
        st |= (uint8_t)((1U + rnd(8)) << 2);
        if (rnd(5) == 0)
        {
            st = rnd(2) ? 0x80U : (uint8_t)(st | 0x80U);
        }
        s->res[id] = st;
    }
    s->session = (uint16_t)(rnd(4) ? rnd(65536) : 0U);
    s->t_ds = rnd(36000);
    s->jobs_pending = (uint8_t)rnd(20);
    s->jobs_done = (uint16_t)rnd(1000);
    s->deadlocks = (uint16_t)rnd(10);
    static const uint8_t caps[3] = { 16, 24, 32 };
    for (int q = 0; q < 3; ++q)
    {
        s->q_cap[q] = caps[q];
        s->q_level[q] = (uint8_t)rnd(caps[q] + 1U);
        s->q_hwm[q] = (uint8_t)(s->q_level[q] + rnd(caps[q] + 1U - s->q_level[q]));
    }
    const char *t = tickers[rnd(5)];
    s->ticker_len = (uint8_t)strlen(t);
    assert(s->ticker_len <= SCENE_TICKER_MAX);
    memcpy(s->ticker, t, s->ticker_len);
}

/* En kötü sahne: 32 kaynak, 8 engel, kapalı bölgeler, sarsıntı, uzun yazılar (SC-03). */
static void worst_scene(Scene *s)
{
    gen_scene(s, 7U);
    s->shake_px = 6U;
    s->quake = 2U;
    s->obs_count = 8U;
    for (int i = 0; i < 8; ++i)
    {
        s->obs[i].edge = (uint8_t)(i % 14);
        s->obs[i].kind_rack = 0x80U;
        s->obs[i].pos = 128U;
    }
    memset(s->res, 0, sizeof(s->res));
    for (int i = 0; i < 32; ++i)
    {
        s->res[(i * 2) % DG_RES] = (uint8_t)(0x80U | 0x02U | (uint8_t)((1 + i % 8) << 2));
    }
    for (int e = 0; e < 14; ++e)
    {
        s->res[21 + 3 * e] |= 0x80U;
    }
    for (int i = 0; i < 8; ++i)
    {
        s->robot[i].state = 19U;
        s->robot[i].job_low = 255U;
        s->robot[i].flags = SCN_RF_LOADED;
    }
    memset(s->seis, 255, sizeof(s->seis));
    s->seis_valid = 1U;
    memset(s->stock, 0, sizeof(s->stock));                // bütün gözler boş: en çok işlem
    s->yr_bin[0] = 8U;
    s->yr_bin[1] = 8U;
    for (int i = 0; i < 8; ++i)
    {
        s->robot[i].flags = (uint8_t)(SCN_RF_LOADED | SCN_RF_STOPPED);
    }
    const char *t = "ÇĞİÖŞÜ ÇĞİÖŞÜ ÇĞİÖŞÜ ÇĞİÖŞÜ";          // 51 B <= SCENE_TICKER_MAX
    s->ticker_len = (uint8_t)strlen(t);
    assert(s->ticker_len <= SCENE_TICKER_MAX);
    memcpy(s->ticker, t, s->ticker_len);
}

static uint16_t px_at(int x, int y)
{
    return fb[y * 480 + x];
}

/* Robot i'yi e kenarının k şeridine (ilerleme p) koyar; diğerleri yuvalarında. Sahne çözülerek kurulur (yön dahil). */
static void sc04_scene(Scene *s, int i, int loc, int prog, int toward)
{
    static Scene a;
    uint8_t p[128];
    scene_default(&a);
    a.mode = 3U;
    a.robot[i].loc = (uint8_t)loc;
    a.robot[i].progress = (uint8_t)prog;
    a.robot[i].toward = (uint8_t)toward;
    scene_default(s);
    assert(scene_decode_r(s, p, scene_encode_r(&a, p)) == 1);
}

/* HT-SC-05: filo 4 taşıyıcı + 2 YR (APP_CARRIERS). Varsayılan sahnede R5, R6 yok bayraklı; P5 / P6'da araç çizilmez,
   P1..P4'te çizilir; panelde satırlar boşluksuz: 5. satırda (R5 yerine) YR1'in kare işareti, 7. ve 8. satır boş.
   Panel sabitleri scene.c ile aynı: PX 344, ROW0 123, PITCH 11. */
static void sc05(void)
{
    static Scene s;
    scene_default(&s);
    assert(APP_CARRIERS == 4U);
    for (int i = 0; i < 8; ++i)
    {
        assert(((s.robot[i].flags & SCN_RF_ABSENT) != 0U) == ((i == 4) || (i == 5)));
    }
    render(&s);
    for (int k = 0; k < 6; ++k)
    {
        const DgNode *P = &dg_nodes[13 + k];
        assert((px_at(P->x, P->y + DG_MAP_Y) == DG_C_BODY) == (k < 4));
    }
    assert(px_at(344 + 2, 123 + 11 * 4 + 4 + 2) == DG_C_YR);      // satır 5: YR1 (dolu kare)
    assert(px_at(344 + 2, 123 + 11 * 5 + 4 + 2) == DG_C_YR2);     // satır 6: YR2
    assert(px_at(344 + 2, 123 + 11 * 6 + 4 + 2) != DG_C_R1);      // satır 7 boş (eski R? / YR satırı yok)
    assert(px_at(344 + 2, 123 + 11 * 6 + 4 + 2) != DG_C_YR2);
}

static void sc04(void)
{
    static Scene s;
    int x;
    int y;
    /* park: varsayılan sahnede R1 P1'in içinde (yuva merkezi gövde rengi), kimlik etiketi robot renginde */
    scene_default(&s);
    render(&s);
    const DgNode *P1 = &dg_nodes[13];
    assert(px_at(P1->x, P1->y + DG_MAP_Y) == DG_C_BODY);
    scene_robot_xy(&s, 0, &x, &y);
    assert(x == P1->x && y == P1->y);
    assert(px_at(x + 2, y + DG_MAP_Y + 8 + 5) == DG_C_R1 || px_at(x - 3, y + DG_MAP_Y + 8 + 5) == DG_C_R1);
    /* yön: e0 (A0 -> A1) doğu ve batı şeridi, e8 (A0 -> B0) güney ve kuzey şeridi; sensör aracın önünde */
    static const int lane[4][2] = { { 0, 0 }, { 0, 1 }, { 8, 0 }, { 8, 1 } };
    static const int eye[4][2] = { { 5, -1 }, { -5, 0 }, { 0, 5 }, { 0, -5 } };
    for (int k = 0; k < 4; ++k)
    {
        int e = lane[k][0];
        sc04_scene(&s, 0, 21 + 3 * e + lane[k][1], 125, 0);
        render(&s);
        scene_robot_xy(&s, 0, &x, &y);
        assert(s.hd[0] == (uint8_t)((k == 0) ? 0 : ((k == 1) ? 2 : ((k == 2) ? 1 : 3))));
        assert(px_at(x + eye[k][0], y + DG_MAP_Y + eye[k][1]) == DG_C_EYE);
    }
    /* yüklü: aracın ortasında kutu */
    scene_default(&s);
    {
        static Scene a;
        uint8_t p[128];
        scene_default(&a);
        a.robot[1].loc = 21 + 3 * 1;                   // e1 (A1 -> A2) doğu şeridi
        a.robot[1].progress = 125U;
        a.robot[1].flags = SCN_RF_LOADED;
        a.stock[0] = 6U;                               // RAF1: 6 kutu
        a.obs_count = 1U;
        a.obs[0].edge = 3U;                            // e3 (A3 -> A4), a ucundan 64/255
        a.obs[0].kind_rack = 1U;
        a.obs[0].pos = 64U;
        a.yr_bin[0] = 2U;
        assert(scene_decode_r(&s, p, scene_encode_r(&a, p)) == 1);
    }
    render(&s);
    scene_robot_xy(&s, 1, &x, &y);
    assert(px_at(x, y + DG_MAP_Y) == DG_C_BOX);
    /* raf: 6 kutu dolu, 6. ve 7. göz boş */
    for (int k = 0; k < 8; ++k)
    {
        const DgRack *r = &dg_racks[0];
        int bx = r->x0 + 9 + 23 * (k % 4);
        int by = r->y0 + 14 + 1 + 21 * (k / 4) + DG_MAP_Y;
        assert(px_at(bx + 3, by + 8) == ((k < 6) ? DG_C_BOX : DG_C_EMPTY));
    }
    /* düşen kutu: e3'te a ucundan (65 x 64 + 127) / 255 = 16 px */
    {
        const DgNode *A3 = &dg_nodes[3];
        int ox = A3->x + 16;
        int oy = A3->y + DG_MAP_Y;
        assert(px_at(ox + 2, oy + 1) == DG_C_BOX);
        assert(px_at(ox + 10, oy) == DG_C_WARN || px_at(ox - 10, oy) == DG_C_WARN || px_at(ox, oy + 10) == DG_C_WARN ||
               px_at(ox, oy - 10) == DG_C_WARN || px_at(ox + 9, oy) == DG_C_WARN || px_at(ox - 9, oy) == DG_C_WARN);
    }
    /* YR1 kutusunda 2 malzeme: üssünde, gövdenin ortasında kutu; kutusuz YR2'de gövde rengi */
    scene_robot_xy(&s, 6, &x, &y);
    assert(px_at(x, y + DG_MAP_Y) == DG_C_BOX);
    scene_robot_xy(&s, 7, &x, &y);
    assert(px_at(x, y + DG_MAP_Y) == DG_C_YR_BODY);
}

static void put_rec(FILE *f, uint8_t type, const uint8_t *p, uint16_t len)
{
    fputc(type, f);
    fputc(len, f);
    fwrite(p, 1, len, f);
}

/* R, S, P çerçevelerini dosyaya yazar (kart kendi sırasıyla aynısını alır). */
static void put_trio(FILE *f, const Scene *s)
{
    uint8_t buf[128];
    uint16_t n = scene_encode_r(s, buf);
    put_rec(f, 0x0D, buf, n);
    n = scene_encode_s(s, buf);
    put_rec(f, 0x0E, buf, n);
    n = scene_encode_p(s, buf);
    put_rec(f, 0x0F, buf, n);
}

/* Dosyadaki diziyi alıcı sahnesine uygular (kartın display_feed'i ile aynı sıra); son görüntüyü fb'ye çizer. */
static Scene rx;

/* R/S/P dizisini sırayla rx'e çözer (varsayılan sahneden başlayarak); 1 tamam. */
static int decode_file(const char *path)
{
    FILE *f = fopen(path, "rb");
    if (f == NULL)
    {
        return 0;
    }
    scene_default(&rx);
    int t;
    while ((t = fgetc(f)) != EOF)
    {
        int len = fgetc(f);
        uint8_t p[256];
        if ((len == EOF) || (fread(p, 1, (size_t)len, f) != (size_t)len))
        {
            fclose(f);
            return 0;
        }
        int ok = (t == 0x0D) ? scene_decode_r(&rx, p, (uint16_t)len)
               : (t == 0x0E) ? scene_decode_s(&rx, p, (uint16_t)len)
               : scene_decode_p(&rx, p, (uint16_t)len);
        if (ok == 0)
        {
            fclose(f);
            return 0;
        }
    }
    fclose(f);
    return 1;
}

static int render_file(const char *path)
{
    if (decode_file(path) == 0)
    {
        return 0;
    }
    render(&rx);
    return 1;
}

static int load_raw(const char *path, Scene *s)
{
    FILE *f = fopen(path, "rb");
    if (f == NULL)
    {
        return 0;
    }
    size_t n = fread(s, 1, sizeof(*s), f);
    fclose(f);
    return n == sizeof(*s);
}

/* Kartın sahnesi (b) ile host'un (a) IMU dışı alanları; farklı alanlar yazılır, 0 aynı. */
static int cmp_scene(const Scene *a, const Scene *b)
{
    int bad = 0;
    if ((a->seq != b->seq) || (a->mode != b->mode) || ((a->quake & 0xFCU) != (b->quake & 0xFCU)))
    {
        fprintf(stderr, "seq / mod / quake b2..: %u/%u %u/%u\n", a->seq, b->seq, a->mode, b->mode);
        ++bad;
    }
    if (memcmp(a->robot, b->robot, sizeof(a->robot)) != 0)
    {
        fprintf(stderr, "robotlar farklı\n");
        ++bad;
    }
    if ((a->obs_count != b->obs_count) || (memcmp(a->obs, b->obs, sizeof(a->obs)) != 0))
    {
        fprintf(stderr, "engeller farklı\n");
        ++bad;
    }
    if ((memcmp(a->stock, b->stock, 4) != 0) || (memcmp(a->yr_bin, b->yr_bin, 2) != 0) || (memcmp(a->res, b->res, sizeof(a->res)) != 0))
    {
        fprintf(stderr, "raf stoğu / YR kutusu / kaynaklar farklı\n");
        ++bad;
    }
    if ((a->overlay & (uint8_t)~SCN_OV_IMU_LOST) != (b->overlay & (uint8_t)~SCN_OV_IMU_LOST))
    {
        fprintf(stderr, "overlay farklı\n");
        ++bad;
    }
    if ((a->session != b->session) || (a->t_ds != b->t_ds) || (a->jobs_done != b->jobs_done) || (a->jobs_pending != b->jobs_pending) ||
        (memcmp(a->q_level, b->q_level, 3) != 0) || (memcmp(a->hd, b->hd, 8) != 0))
    {
        fprintf(stderr, "panel / yön farklı\n");
        ++bad;
    }
    return bad;
}

static void write_fb(const char *path)
{
    FILE *f = fopen(path, "wb");
    assert(f != NULL);
    fwrite(fb, 2, FB_PIX, f);
    fclose(f);
}

static int cli(int argc, char **argv)
{
    build_bg();
    if ((argc == 3) && (strcmp(argv[1], "--default") == 0))
    {
        static Scene s;
        scene_default(&s);
        render(&s);
        write_fb(argv[2]);
        return 0;
    }
    if ((argc == 5) && (strcmp(argv[1], "--gen") == 0))
    {
        int n = atoi(argv[2]);
        rnd_state = (uint32_t)strtoul(argv[3], NULL, 10);
        FILE *f = fopen(argv[4], "wb");
        assert(f != NULL);
        static Scene s;
        for (int i = 0; i < n; ++i)
        {
            gen_scene(&s, (uint16_t)(i + 1));
            s.seis_seq = (uint16_t)(i + 1);
            put_trio(f, &s);
        }
        fclose(f);
        return 0;
    }
    if ((argc == 4) && (strcmp(argv[1], "--render") == 0))
    {
        if (render_file(argv[2]) == 0)
        {
            fprintf(stderr, "dizi okunamadı ya da reddedildi\n");
            return 1;
        }
        write_fb(argv[3]);
        return 0;
    }
    if ((argc == 2) && (strcmp(argv[1], "--sizeof") == 0))
    {
        printf("%u\n", (unsigned)sizeof(Scene));
        return 0;
    }
    if ((argc == 4) && (strcmp(argv[1], "--render-raw") == 0))
    {
        static Scene s;
        if (load_raw(argv[2], &s) == 0)
        {
            fprintf(stderr, "sahne dosyası okunamadı ya da boyu sizeof(Scene) değil\n");
            return 1;
        }
        render(&s);
        write_fb(argv[3]);
        return 0;
    }
    if ((argc == 4) && (strcmp(argv[1], "--cmp-raw") == 0))
    {
        static Scene b;
        if (load_raw(argv[2], &b) == 0)
        {
            return 1;
        }
        if (strcmp(argv[3], "-") == 0)
        {
            scene_default(&rx);
        }
        else if (decode_file(argv[3]) == 0)
        {
            return 1;
        }
        return (cmp_scene(&rx, &b) == 0) ? 0 : 3;
    }
    fprintf(stderr, "kullanım: --default <fb> | --gen <N> <seed> <dosya> | --render <dosya> <fb> | --sizeof | --render-raw <sahne> <fb> | --cmp-raw <sahne> <dizi|->\n");
    return 2;
}

int main(int argc, char **argv)
{
    if (argc > 1)
    {
        return cli(argc, argv);
    }
    /* LY-01 */
    assert(DG_NODES == 21U && DG_EDGES == 22U && DG_RACKS == 4U && DG_RES == 63U);
    for (int e = 0; e < (int)DG_EDGES; ++e)
    {
        const DgEdge *E = &dg_edges[e];
        assert((E->ux == 0) != (E->uy == 0));
        int dx = dg_nodes[E->b].x - dg_nodes[E->a].x;
        int dy = dg_nodes[E->b].y - dg_nodes[E->a].y;
        assert(E->len == abs(dx) + abs(dy));
        assert(E->ll == ((e < 14) ? (E->len - 2 * DG_HB) : (E->len - DG_HB)));
    }
    /* FNT-01 */
    for (uint16_t cp = 32U; cp < 127U; ++cp)
    {
        int found = 0;
        for (int i = 0; i < (int)DG_FONT_N; ++i)
        {
            found |= (dg_font_cp[i] == cp);
        }
        assert(found);
    }
    static const uint16_t tr[] = { 0xC7, 0xE7, 0x11E, 0x11F, 0x130, 0x131, 0xD6, 0xF6, 0x15E, 0x15F, 0xDC, 0xFC };
    for (int k = 0; k < 12; ++k)
    {
        int found = 0;
        for (int i = 0; i < (int)DG_FONT_N; ++i)
        {
            found |= (dg_font_cp[i] == tr[k]);
        }
        assert(found);
    }
    for (uint32_t i = 0; i < DG_ATLAS_SIZE; ++i)
    {
        assert((dg_atlas[i] == 0U) || (dg_atlas[i] == 255U));
    }

    FILE *fa = fopen("build/atlas.bin", "wb");          // JS tarafı atlası bununla karşılaştırır (FNT-01)
    assert(fa != NULL);
    fwrite(dg_atlas, 1, DG_ATLAS_SIZE, fa);
    fclose(fa);

    build_bg();

    /* SC-01 */
    rnd_state = 1U;
    static Scene a;
    static Scene b;
    uint8_t buf[128];
    for (int i = 0; i < 200; ++i)
    {
        gen_scene(&a, (uint16_t)i);
        scene_default(&b);
        assert(scene_decode_r(&b, buf, scene_encode_r(&a, buf)) == 1);
        assert(scene_decode_s(&b, buf, scene_encode_s(&a, buf)) == 1);
        assert(scene_decode_p(&b, buf, scene_encode_p(&a, buf)) == 1);
        assert(b.seq == a.seq && b.mode == a.mode && b.m10 == a.m10 && b.shake_px == a.shake_px && b.overlay == a.overlay);
        assert(memcmp(b.robot, a.robot, sizeof(a.robot)) == 0);
        assert(b.obs_count == a.obs_count && memcmp(b.obs, a.obs, sizeof(a.obs)) == 0);
        assert(memcmp(b.stock, a.stock, 4) == 0 && memcmp(b.yr_bin, a.yr_bin, 2) == 0);
        int nres = 0;
        for (int k = 0; k < (int)DG_RES; ++k)
        {
            nres += (a.res[k] != 0U);
        }
        if (nres <= (int)SCENE_S_MAX_N)
        {
            assert(memcmp(b.res, a.res, sizeof(a.res)) == 0);
        }
        assert(b.session == a.session && b.t_ds == a.t_ds && b.jobs_done == a.jobs_done && b.ticker_len == a.ticker_len);
        assert(memcmp(b.ticker, a.ticker, a.ticker_len) == 0 && memcmp(b.q_hwm, a.q_hwm, 3) == 0);
    }
    gen_scene(&a, 5U);
    uint16_t n = scene_encode_r(&a, buf);
    Scene keep = b;
    assert(scene_decode_r(&b, buf, (uint16_t)(n - 1U)) == 0);
    buf[2] = (uint8_t)DG_MODES;                        // geçersiz mod
    assert(scene_decode_r(&b, buf, n) == 0);
    buf[2] = 0U;
    buf[9] = (uint8_t)DG_RES;                          // geçersiz kaynak
    assert(scene_decode_r(&b, buf, n) == 0);
    buf[9] = 0U;
    buf[83] = 0x98U;                                   // raf stoğu 9 > 8
    assert(scene_decode_r(&b, buf, n) == 0);
    buf[83] = 0x88U;
    buf[85] = 0x09U;                                   // YR kutusu 9 > 8
    assert(scene_decode_r(&b, buf, n) == 0);
    assert(scene_decode_r(&b, buf, 83U) == 0);         // eski boy (06.12.2026 öncesi)
    assert(scene_decode_r(&b, buf, 87U) == 0);
    assert(memcmp(&keep, &b, sizeof(b)) == 0);         // reddedilen çerçeve sahneyi değiştirmez
    n = scene_encode_s(&a, buf);
    assert(scene_decode_s(&b, buf, (uint16_t)(n + 1U)) == 0);
    buf[2] = 33U;
    assert(scene_decode_s(&b, buf, (uint16_t)(3U + 66U)) == 0);
    n = scene_encode_p(&a, buf);
    assert(scene_decode_p(&b, buf, (uint16_t)(n + 1U)) == 0);

    /* SC-03 */
    worst_scene(&a);
    scene_build(&a, &gl);
    assert(gl.dropped == 0U && gl.n <= GFX_OPS_MAX);
    printf("en kotu sahne: %u islem\n", gl.n);
    render(&a);

    /* SC-02 vektörleri: varsayılan + uç durumlar + 20 rastgele; her biri R/S/P + C görüntüsü */
    FILE *f = fopen("build/scene_vec.bin", "wb");
    assert(f != NULL);
    static Scene rx;
    scene_default(&rx);
    render(&rx);
    fputc(0, f);                                       // 0: kayıt yok, yalnız görüntü (varsayılan sahne)
    fwrite(fb, 2, FB_PIX, f);
    rnd_state = 42U;
    for (int i = 0; i < 24; ++i)
    {
        if (i == 0)
        {
            worst_scene(&a);
            a.seq = 100U;
        }
        else
        {
            gen_scene(&a, (uint16_t)(100 + i));
        }
        if (i == 1)
        {
            /* uç durum: dar geçitte iki yön, güvenlik şeridi, yuva bağlantısında robotlar, kapalı Z1/Z2 */
            a.robot[0].loc = (uint8_t)(21 + 3 * 12);
            a.robot[0].toward = dg_edges[12].b;
            a.robot[1].loc = (uint8_t)(21 + 3 * 13);
            a.robot[1].toward = dg_edges[13].a;
            a.robot[2].loc = (uint8_t)(21 + 3 * 1 + 2);
            a.robot[3].loc = 13U;
            a.robot[3].progress = 100U;
            a.robot[6].loc = 19U;
            a.robot[6].progress = 40U;
            a.robot[4].flags = SCN_RF_UNKNOWN | SCN_RF_LOADED;
            a.res[21 + 3 * 12] = 0x80U;
            a.res[21 + 3 * 13] = 0x80U | 0x02U | (3U << 2);
        }
        if ((i == 2) || (i == 3))
        {
            /* yön dizisi: P1 yuva bağlantısında ilerleme 100 -> 50 (kavşağa) -> 200 (yuvaya); BK1'de YR kutusu dolu */
            a.robot[3].loc = 13U;
            a.robot[3].progress = (i == 2) ? 50U : 200U;
            a.robot[6].loc = 19U;
            a.robot[6].progress = SCENE_PROG_MAX;
            a.yr_bin[0] = 3U;
        }
        uint8_t p[128];
        fputc(3, f);
        uint16_t ln = scene_encode_r(&a, p);
        fputc(0x0D, f);
        fputc(ln, f);
        fwrite(p, 1, ln, f);
        assert(scene_decode_r(&rx, p, ln) == 1);
        ln = scene_encode_s(&a, p);
        fputc(0x0E, f);
        fputc(ln, f);
        fwrite(p, 1, ln, f);
        assert(scene_decode_s(&rx, p, ln) == 1);
        ln = scene_encode_p(&a, p);
        fputc(0x0F, f);
        fputc(ln, f);
        fwrite(p, 1, ln, f);
        assert(scene_decode_p(&rx, p, ln) == 1);
        render(&rx);
        fwrite(fb, 2, FB_PIX, f);
    }
    fclose(f);

    /* SC-04: görünüm denetimi (piksel) */
    sc04();
    sc05();

    printf("PASS scene (HT-LY-01, HT-FNT-01, HT-SC-01, HT-SC-03, HT-SC-04, HT-SC-05; SC-02 vektorleri yazildi)\n");
    return 0;
}
