/* SIL (yazılım-döngüde): kartın ürün kararlarını host'ta çalıştırır. Gerçek çerçeve katmanı (frame.c), doğrulama
   (protocol.c) ve ctrl_core.c; PC tarafı test_sil.js (depo fiziği + uzak beyin). Satır protokolü (stdin):
     "F now n b1..bn"   PC'den gelen baytlar
     "T now"            10 ms tik (TX her zaman boşta: son tamamlanma = now)
     "Q ev level now"   deprem olayı (imu_task yerine)
     "S"                sayaçlar
   Her satırdan sonra kartın gönderdiği çerçeveler "O n b1..bn", sonunda "." (stdout).
   Bağlantı kartla aynı: AES-128-GCM (link_sec.c, sürüm 2 çerçeve, K-27). Kartın rastgele N_kart'ı burada sayaçtan:
   aynı girdi aynı çıktıyı verir (HT-DET-01). */
#include "ctrl_core.h"
#include "frame.h"
#include "link_sec.h"
#include "link_key.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define SIL_SESSION     0x5A5AU
#define SIL_TXQ         32U             // tur başına tx_ctrl_q boyu (kuyruk dolu davranışı da sınanır)

static Ctrl c;
static FrameRx fr;
static uint16_t txseq;
static unsigned emitted;
static uint32_t now_ms;
static unsigned long tx_full_model;
static LsEnd ls_rx;                     // alan uç (kartta parser_task)
static LsEnd ls_tx;                     // gönderen uç (kartta tx_task)
static LsHandoff ls_hs;                 // kartta 1 yerlik posta kutusu
static uint8_t link_key[LS_KEY_LEN];    // A2: kartta yedek SRAM (SIL resetinden sağ çıkar)
static int ls_hs_valid;
static unsigned sil_resets;              // 'R' ile benzetilen kart resetleri (yeni oturum kimliği için)
static uint32_t ls_hellos;

/* Bir mesajı kartın tx_task'ı gibi mühürleyip "O" satırı olarak yazar; oturum anahtarı yoksa gönderilmez. */
static void emit_frame(const OutMsg *m)
{
    uint8_t f[FRAME_MAX];

    size_t n = ls_board_tx(&ls_tx, ls_hs_valid ? &ls_hs : NULL, m->type, c.session, ++txseq, m->p, m->len, f, sizeof(f));
    if (m->type == 0x81U)
    {
        ls_hs_valid = 0;                // posta kutusu tüketildi
    }
    if (n == 0U)
    {
        return;                         // oturum anahtarı yok: kartta da gönderilmez (ls_tx.nokey sayar)
    }
    printf("O %u", (unsigned)n);
    for (size_t i = 0; i < n; ++i)
    {
        printf(" %u", f[i]);
    }
    printf("\n");
}

static int emit_cb(void *ctx, const OutMsg *m)
{
    (void)ctx;
    if (emitted >= SIL_TXQ)
    {
        ++tx_full_model;
        return 0;
    }
    ++emitted;
    emit_frame(m);
    return 1;
}

static void sink(void *ctx, const FrameView *v, FrameResult r)
{
    ProtoOut o;
    static uint8_t pt[FRAME2_LEN_MAX];
    FrameView pv;
    uint8_t npc[LS_NONCE_LEN];

    (void)ctx;
    if (r != FRAME_OK)
    {
        return;
    }
    LsRx lr = ls_board_open(&ls_rx, v, pt, &pv, npc);
    if (lr == LS_RX_DROP)
    {
        return;                         // değiştirilmiş, tekrar ya da şifresiz çerçeve: sayaç ls_rx'te
    }
    if (lr == LS_RX_HELLO)
    {
        uint32_t k = ++ls_hellos;
        const uint8_t nb[LS_NONCE_LEN] = { 0x53U, 0x49U, 0x4CU, 0x00U, (uint8_t)(k >> 24), (uint8_t)(k >> 16), (uint8_t)(k >> 8), (uint8_t)k };
        ls_board_hello(&ls_rx, link_key, npc, nb, &ls_hs);
        ls_hs_valid = 1;
    }
    ls_rx_mask(&ls_rx, LS_DIR_PC, &fr);
    v = &pv;
    if (v->type == P2B_KEY_SET)                 // kartta parser_key_set (yedek SRAM yazımı hariç)
    {
        OutMsg m;
        if ((v->session == c.session) && (ls_board_key(&ls_rx, v, link_key) != 0))
        {
            ls_rx_mask(&ls_rx, LS_DIR_PC, &fr);
            m.type = B2P_ACK;
            m.len = (uint8_t)proto_ack(m.p, v->seq, v->type, 0U, 1U);
        }
        else
        {
            m.type = B2P_NACK;
            m.len = (uint8_t)proto_nack(m.p, v->seq, v->type, (v->session == c.session) ? NACK_BAD_LEN : NACK_STALE_SESSION);
        }
        (void)emit_cb(NULL, &m);
        return;
    }
    switch (protocol_route(v, c.session, 0, &o))
    {
        case PR_SENSOR:
            ctrl_on_sensor(&c, &o.sensor, now_ms);
            break;
        case PR_DIAG:
            ctrl_on_diag(&c, &o.diag, now_ms);
            break;
        case PR_CMD:
            ctrl_on_cmd(&c, &o.cmd, now_ms);
            break;
        case PR_HELLO:
            ctrl_on_hello(&c, &o.cmd, now_ms);
            break;
        case PR_NACK:
        {
            OutMsg m;
            m.type = B2P_NACK;
            m.len = (uint8_t)proto_nack(m.p, v->seq, v->type, o.nack);
            (void)emit_cb(NULL, &m);
            break;
        }
        default:
            break;
    }
}

int main(void)
{
    char op[4];

    memcpy(link_key, LINK_KEY, sizeof(link_key));
    if (!ls_end_init(&ls_rx, link_key) || !ls_end_init(&ls_tx, link_key))
    {
        return 2;
    }
    ctrl_init(&c, SIL_SESSION, 1, emit_cb, NULL, 0);
    frame_rx_init(&fr);
    ls_rx_mask(&ls_rx, LS_DIR_PC, &fr);
    setvbuf(stdout, NULL, _IOFBF, 1 << 16);
    while (scanf("%3s", op) == 1)
    {
        emitted = 0U;
        if (op[0] == 'F')
        {
            unsigned t;
            unsigned n;
            static uint8_t buf[4096];
            if ((scanf("%u %u", &t, &n) != 2) || (n > sizeof(buf)))
            {
                return 2;
            }
            for (unsigned i = 0; i < n; ++i)
            {
                unsigned x;
                if (scanf("%u", &x) != 1)
                {
                    return 2;
                }
                buf[i] = (uint8_t)x;
            }
            now_ms = t;
            frame_push(&fr, buf, n, t, 0, sink, NULL);
        }
        else if (op[0] == 'T')
        {
            unsigned t;
            if (scanf("%u", &t) != 1)
            {
                return 2;
            }
            now_ms = t;
            frame_tick(&fr, t, 0);
            ctrl_tick(&c, t, t, 1);
            if ((t % 200U) == 0U)
            {
                /* HEALTH canlılığı (kartta tx_task 5 Hz gönderir; 06.12.2026'dan beri SIL'de de): PC'nin 2 s sessizlik
                   denetimi (pcbrain.js LS_SILENT_MS) SIL'de yanlış tetiklenmesin. Yük yalnız sayfa baytı (PC çözmez);
                   oturum anahtarı yoksa (açılış, 'R' resetinden sonra) kartta olduğu gibi gönderilmez. */
                OutMsg h;
                memset(&h, 0, sizeof(h));
                h.type = 0x89U;
                h.len = 1U;
                h.p[0] = 1U;
                emit_frame(&h);
            }
        }
        else if (op[0] == 'X')                  // supervisor kilidi: FAULT + STOP(ALL) (09_Watchdog 9.3)
        {
            unsigned t;
            if (scanf("%u", &t) != 1)
            {
                return 2;
            }
            now_ms = t;
            ctrl_fault(&c, t);
        }
        else if (op[0] == 'R')                  // watchdog reseti gibi: yeni oturum, oturum anahtarı yok, dünya boş (SIL-15)
        {
            unsigned t;
            if (scanf("%u", &t) != 1)
            {
                return 2;
            }
            now_ms = t;
            ++sil_resets;
            frame_rx_init(&fr);
            ls_rx.ready = 0U;                   // oturum anahtarı RAM'de kayboldu (bağlamlar havuzda kalır: kartta RAM sıfırlanır,
            ls_tx.ready = 0U;                   // burada yeniden ayırmak 4 bloklu havuzu taşırırdı; sonraki HELLO yeniden anahtarlar)
            ls_rx.ctr = 0U;
            ls_tx.ctr = 0U;
            ls_hs_valid = 0;
            ls_rx.mask_dirty = 1U;
            ls_rx_mask(&ls_rx, LS_DIR_PC, &fr);
            ctrl_init(&c, (uint16_t)(SIL_SESSION + (0x0101U * sil_resets)), 1, emit_cb, NULL, t);
        }
        else if (op[0] == 'Q')
        {
            unsigned ev;
            unsigned lv;
            unsigned t;
            if (scanf("%u %u %u", &ev, &lv, &t) != 3)
            {
                return 2;
            }
            now_ms = t;
            ctrl_on_quake(&c, (uint8_t)ev, (uint8_t)lv, t);
        }
        else if (op[0] == 'D')                  // son iz kayıtları (hata ayıklama): "D n"
        {
            unsigned k;
            if (scanf("%u", &k) != 1)
            {
                return 2;
            }
            for (uint32_t i = (c.tr.head > k) ? (c.tr.head - k) : 0U; i < c.tr.head; ++i)
            {
                const TraceRec *t = &c.tr.rec[i % TRACE_N];
                printf("R t=%u ev=%u robot=%u res=%u result=%u arg=%u\n", (unsigned)t->t_ms, t->event, t->robot, t->res, t->result,
                       ((unsigned)t->arg[0] << 16) | ((unsigned)t->arg[1] << 8) | t->arg[2]);
            }
        }
        else if (op[0] == 'W')                  // dünya dökümü (hata ayıklama): robotlar ve boş olmayan kaynaklar
        {
            for (uint8_t r = 1; r <= W_ROBOTS; ++r)
            {
                const WRobot *R = &c.w.robot[r];
                printf("W r=%u from=%u edge=%u dir=%u goal=%u gen=%u seen=%u prog=%u bstate=%u stopped=%u need=", r, R->from, R->edge,
                       R->dir, R->goal, R->grant_gen, c.b.rb[r].grant_gen_seen, c.progress[r], c.b.rb[r].state, c.b.rb[r].stopped);
                for (uint8_t i = 0; i < R->n_need; ++i)
                {
                    printf("%u,", R->need[i]);
                }
                printf(" route=");
                for (uint8_t i = 0; i < R->n_route; ++i)
                {
                    printf("%u,", R->route[i]);
                }
                printf(" dlgc=%u owner=%u\n", c.dl.wait[r].gc, c.dl.wait[r].owner);
            }
            printf("W qc level=%u n_obs=%u n_queue=%u", c.qc.level, c.qc.n_obs, c.qc.n_queue);   // A-15 durumu
            for (uint8_t i = 0; i < c.qc.n_obs; ++i)
            {
                printf(" obs%u:e%u/k%u", c.qc.obs[i].id, c.qc.obs[i].e, c.qc.obs[i].kind);
            }
            printf(" queue=");
            for (uint8_t i = 0; i < c.qc.n_queue; ++i)
            {
                printf("%u,", c.qc.queue[i]);
            }
            for (uint8_t k = 1; k <= 2U; ++k)
            {
                printf(" YR%u:ph%u obs%u x%u bin%u tabu%u@%u", k, c.qc.task[k].phase, c.qc.task[k].obs, c.qc.task[k].x, c.qc.n_bin[k],
                       c.qc.tabu_obs[k], (unsigned)c.qc.tabu_until[k]);
            }
            printf("\n");
            printf("W res=");
            for (uint8_t x = 0; x < MAP_RES; ++x)
            {
                if (c.w.rs[x] != RS_FREE)
                {
                    printf("%u:%u/%u ", x, c.w.rs[x], c.w.ro[x]);
                }
            }
            printf("\n");
        }
        else if (op[0] == 'S')
        {
            const CtrlStats *s = &c.s;
            printf("S mode=%u cmds=%u acks=%u nacks=%u dups=%u conflicts=%u grants=%u resends=%u exhausted=%u tx_full=%u "
                   "violations=%u invariant=%u routes=%u syncs=%u sync_timeouts=%u safe=%u deadlocks=%u jobs_done=%u pending=%u "
                   "trace=%u trace_lost=%u unknown=%u quarantines=%u tx_full_model=%u audit_skipped=%u grant_blocked=%u\n",
                   c.mode, s->cmds, s->acks, s->nacks, s->dups, s->conflicts, s->grants, s->grant_resends, s->grant_resend_exhausted,
                   s->tx_full, s->violations, s->invariant_viol, s->routes, s->syncs, s->sync_timeouts, s->safe_entries,
                   (unsigned)c.dl.deadlocks, (unsigned)c.d.done, dispatch_pending(&c.d), (unsigned)c.tr.head,
                   (unsigned)c.tr.lost, (unsigned)c.b.unknown_events, (unsigned)c.b.quarantines, (unsigned)tx_full_model,
                   (unsigned)s->audit_skipped, (unsigned)s->grant_blocked);
        }
        else
        {
            return 2;
        }
        printf(".\n");
        fflush(stdout);
    }
    return 0;
}
