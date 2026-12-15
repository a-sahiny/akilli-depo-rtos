/* A-16 iz halkası + A-17 gecikme eşleme host testi: App/Src/{trace,lat}.c.
   1) HT-TR-01..06, HT-LT-01..07 (07: ayrı karar ve rx halkası, H-114).
   2) Sayfa senaryolarının kaydettiği işlemleri yeniden oynatır (HT-TR-07: test_tr_js.js karşılaştırır).
   Kullanım: trace_test [<tr_ops.txt> <tr_c_out.txt>] */
#include "lat.h"
#include "trace.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static unsigned checks;
static TraceRing tr;
static StampQ sq;
static LatRing lr;

static void check(int ok, const char *id, const char *what)
{
    if (!ok)
    {
        fprintf(stderr, "FAIL %s: %s\n", id, what);
        exit(1);
    }
    ++checks;
}

static int inv_ok(const TraceRing *t)
{
    return t->head == t->sent + t->lost + trace_pending(t);
}

static void test_trace(void)
{
    TraceRec out[TRACE_TAKE_MAX];

    trace_init(&tr);
    check((trace_take(&tr, out) == 0U) && (trace_pending(&tr) == 0U), "HT-TR-01", "boş halka: 0");
    for (uint32_t i = 0; i < 3U; ++i)
    {
        trace_put(&tr, 100U + i, (uint16_t)i, TA_CTRL, TE_GRANT, 1, 22, 0, i);
    }
    check((trace_take(&tr, out) == 3U) && (out[0].t_ms == 100U) && (out[2].t_ms == 102U) && (tr.sent == 3U), "HT-TR-02",
          "3 kayıt sırayla");
    trace_init(&tr);
    for (uint32_t i = 0; i < 600U; ++i)
    {
        trace_put(&tr, i, 0, TA_CTRL, TE_ROUTE, 0, 0, 0, 0);
    }
    check((tr.lost == 88U) && (trace_pending(&tr) == TRACE_N), "HT-TR-03", "600 kayıt: 88 ezildi, 512 bekliyor");
    check((trace_take(&tr, out) == TRACE_TAKE_MAX) && (out[0].t_ms == 88U), "HT-TR-03", "en eski kalan kayıt 88");
    check(inv_ok(&tr), "HT-TR-04", "yazılan = gönderilen + ezilen + bekleyen");
    unsigned seed = 7U;
    int inv_all = 1;
    int max_ok = 1;
    for (unsigned k = 0; k < 5000U; ++k)        // rastgele yaz / al dizisi: değişmez her adımda
    {
        seed = seed * 1103515245U + 12345U;
        if ((seed >> 16) % 3U != 0U)
        {
            trace_put(&tr, k, 0, TA_PARSER, TE_NACK, 0, 0, 0, 0);
        }
        else
        {
            max_ok = max_ok && (trace_take(&tr, out) <= TRACE_TAKE_MAX);
        }
        inv_all = inv_all && inv_ok(&tr);
    }
    check(inv_all, "HT-TR-04", "5000 rastgele adımda değişmez korundu");
    check(max_ok, "HT-TR-05", "tek alışta en çok 7 (TRACE_TAKE_MAX)");
    TraceRec r[2];
    memset(r, 0, sizeof(r));
    r[0].t_ms = 0x01020304U;
    r[0].seq = 0xBEEF;
    r[0].actor = TA_CTRL;
    r[0].event = TE_GRANT;
    r[0].robot = 3;
    r[0].res = 22;
    r[0].result = 1;
    r[0].arg[0] = 0xAA;
    r[0].arg[1] = 0xBB;
    r[0].arg[2] = 0xCC;
    uint8_t buf[64];
    check((trace_encode(r, 2, buf, sizeof(buf)) == 29U) && (buf[0] == 2U) && (buf[1] == 1U) && (buf[4] == 4U) && (buf[5] == 0xBEU) &&
          (buf[7] == TA_CTRL) && (buf[8] == TE_GRANT) && (buf[12] == 0xAAU) && (buf[14] == 0xCCU), "HT-TR-06", "TRACE yükü 1 + 2 × 14, büyük endian");
    check((trace_encode(r, 2, buf, 28) == 0U) && (trace_encode(r, 9, buf, sizeof(buf)) == 0U), "HT-TR-06", "yer yok / K > 8: 0");
    printf("PASS trace HT-TR-01..06\n");
}

static void test_lat(void)
{
    uint32_t out[LAT_TAKE_MAX];

    memset(&sq, 0, sizeof(sq));
    lat_stamp_push(&sq, 100, 1000);
    lat_stamp_push(&sq, 250, 2000);
    check((lat_match(&sq, 100) == 1000U) && (sq.n == 2U), "HT-LT-01", "son bayt 100: ilk damga, damga kalır");
    check((lat_match(&sq, 101) == 2000U) && (sq.n == 1U), "HT-LT-02", "son bayt 101: ilk damga atıldı");
    check((lat_match(&sq, 120) == 2000U) && (lat_match(&sq, 200) == 2000U) && (sq.n == 1U), "HT-LT-04",
          "aynı boşaltmadaki iki çerçeve aynı damga");
    check((lat_match(&sq, 300) == LAT_INVALID) && (sq.n == 0U), "HT-LT-03", "damga yok: geçersiz");
    memset(&sq, 0, sizeof(sq));
    lat_stamp_push(&sq, 0xFFFFFF00U, 5);
    lat_stamp_push(&sq, 0x00000100U, 6);
    check(lat_match(&sq, 0x00000010U) == 6U, "HT-LT-04", "toplam sayaç sarması");
    memset(&sq, 0, sizeof(sq));
    for (uint32_t i = 0; i < 20U; ++i)
    {
        lat_stamp_push(&sq, i * 10U, i);
    }
    check((sq.n == LAT_STAMP_N) && (sq.dropped == 4U), "HT-LT-06", "16 dolu: 4 damga düştü");

    lat_init(&lr);
    for (uint32_t i = 0; i < 70U; ++i)
    {
        lat_put(&lr, (uint8_t)((i < 40U) ? LK_FRAME_TO_DECISION : LK_STOP_PATH), i);
    }
    check(lr.lost == 6U, "HT-LT-05", "64 dolu: 6 örnek ezildi");
    check((lat_next_kind(&lr) == LK_FRAME_TO_DECISION) && (lat_take(&lr, LK_FRAME_TO_DECISION, out) == 24U) && (out[0] == 6U), "HT-LT-05",
          "en eski 24 örnek (6'dan; çerçeve başına en çok 24, K-27)");
    check((lat_take(&lr, LK_FRAME_TO_DECISION, out) == 10U) && (lat_next_kind(&lr) == LK_STOP_PATH), "HT-LT-05", "kalan 10, sonra tür değişir");
    check((lat_take(&lr, LK_STOP_PATH, out) == 24U) && (lat_take(&lr, LK_STOP_PATH, out) == 6U) && (lat_next_kind(&lr) == 0U), "HT-LT-05",
          "STOP_PATH 30 örnek, halka boş");
    printf("PASS lat HT-LT-01..06\n");
}

/* HT-LT-07 (H-114): 60 s yük; tx turu 50 ms (product.c telemetri turu), tur başına bir LAT çerçevesi (en çok 24 örnek).
   rx_per_s rx→ayrıştırma örneği, 125 ms'de bir karar örneği (kartta HIL-01: ~229 / s ve ~7,7 / s). two 0: eski tek halka,
   en eski türden çerçeve; two 1: ayrı halkalar, önce karar halkası. Dönüş: gönderilen karar örneği. */
static uint32_t lat_model(int two, uint32_t rx_per_s, uint32_t *made, uint32_t *crit_lost, uint32_t *rx_lost)
{
    static LatRing crit;
    static LatRing rx;
    uint32_t out[LAT_TAKE_MAX];
    uint32_t sent = 0U;
    uint32_t acc = 0U;

    lat_init(&crit);
    lat_init(&rx);
    *made = 0U;
    for (uint32_t t = 1U; t <= 60000U; ++t)    // 1 ms adım
    {
        acc += rx_per_s;
        while (acc >= 1000U)
        {
            acc -= 1000U;
            lat_put((two != 0) ? &rx : &crit, LK_RX_TO_PARSE, 70U);
        }
        if ((t % 125U) == 0U)
        {
            lat_put(&crit, LK_FRAME_TO_DECISION, 110U);
            ++*made;
        }
        if ((t % 50U) == 0U)
        {
            LatRing *r = ((two == 0) || (lat_next_kind(&crit) != 0U)) ? &crit : &rx;
            uint8_t kind = lat_next_kind(r);
            uint8_t n = (kind != 0U) ? lat_take(r, kind, out) : 0U;
            if (kind == LK_FRAME_TO_DECISION)
            {
                sent += n;
            }
        }
    }
    *crit_lost = crit.lost;
    *rx_lost = rx.lost;
    return sent;
}

static void test_lat_rings(void)
{
    uint32_t made = 0U;
    uint32_t cl = 0U;
    uint32_t rl = 0U;
    uint32_t sent = lat_model(0, 229U, &made, &cl, &rl);
    check((sent < made) && (cl > 0U), "HT-LT-07", "eski tek halka, 50 Hz: karar örnekleri eziliyor (hata üretildi)");
    sent = lat_model(1, 229U, &made, &cl, &rl);
    check((sent == made) && (cl == 0U) && (rl == 0U), "HT-LT-07", "ayrı halkalar, 50 Hz: karar örneklerinin hepsi gitti, kayıp 0");
    sent = lat_model(1, 670U, &made, &cl, &rl);
    check((sent == made) && (cl == 0U) && (rl > 0U), "HT-LT-07", "100 Hz 6 robot: karar örneği kaybı 0, rx kaybı sayıldı");
    printf("PASS lat HT-LT-07\n");
}

/* Kayıt: "P t_ms seq actor event robot res result arg" | "T" | "S total t_us" | "M last" | "L kind d" | "K kind" */
static unsigned replay(const char *in_path, const char *out_path)
{
    FILE *f = fopen(in_path, "r");
    FILE *o = fopen(out_path, "w");
    char op[4];
    unsigned n = 0U;

    check((f != NULL) && (o != NULL), "HT-TR-07", "kayıt dosyası");
    trace_init(&tr);
    memset(&sq, 0, sizeof(sq));
    lat_init(&lr);
    while (fscanf(f, "%3s", op) == 1)
    {
        unsigned v[8];
        if (op[0] == 'P')
        {
            for (int i = 0; i < 8; ++i)
            {
                check(fscanf(f, "%u", &v[i]) == 1, "HT-TR-07", "P");
            }
            trace_put(&tr, v[0], (uint16_t)v[1], (uint8_t)v[2], (uint8_t)v[3], (uint8_t)v[4], (uint8_t)v[5], (uint8_t)v[6], v[7]);
            fprintf(o, "P %lu %lu %lu %lu\n", (unsigned long)tr.head, (unsigned long)tr.tail, (unsigned long)tr.sent, (unsigned long)tr.lost);
        }
        else if (op[0] == 'T')
        {
            TraceRec out[TRACE_TAKE_MAX];
            uint8_t buf[120];
            uint8_t k = trace_take(&tr, out);
            size_t len = trace_encode(out, k, buf, sizeof(buf));
            fprintf(o, "T %u %lu", k, (unsigned long)len);
            for (size_t i = 0; i < len; ++i)
            {
                fprintf(o, " %u", buf[i]);
            }
            fprintf(o, "\n");
        }
        else if (op[0] == 'S')
        {
            check(fscanf(f, "%u %u", &v[0], &v[1]) == 2, "HT-TR-07", "S");
            lat_stamp_push(&sq, v[0], v[1]);
            fprintf(o, "S %u %lu\n", sq.n, (unsigned long)sq.dropped);
        }
        else if (op[0] == 'M')
        {
            check(fscanf(f, "%u", &v[0]) == 1, "HT-TR-07", "M");
            uint32_t t = lat_match(&sq, v[0]);
            fprintf(o, "M %lu %u\n", (unsigned long)t, sq.n);
        }
        else if (op[0] == 'L')
        {
            check(fscanf(f, "%u %u", &v[0], &v[1]) == 2, "HT-TR-07", "L");
            lat_put(&lr, (uint8_t)v[0], v[1]);
            fprintf(o, "L %lu %lu %lu\n", (unsigned long)lr.head, (unsigned long)lr.tail, (unsigned long)lr.lost);
        }
        else if (op[0] == 'R')                  // yeni senaryo: boş halkalar
        {
            trace_init(&tr);
            memset(&sq, 0, sizeof(sq));
            lat_init(&lr);
            fprintf(o, "R\n");
        }
        else if (op[0] == 'K')
        {
            uint32_t out[LAT_TAKE_MAX];
            check(fscanf(f, "%u", &v[0]) == 1, "HT-TR-07", "K");
            uint8_t k = lat_take(&lr, (uint8_t)v[0], out);
            fprintf(o, "K %u", k);
            for (uint8_t i = 0; i < k; ++i)
            {
                fprintf(o, " %lu", (unsigned long)out[i]);
            }
            fprintf(o, "\n");
        }
        else
        {
            check(0, "HT-TR-07", "bilinmeyen işlem");
        }
        ++n;
    }
    fclose(f);
    fclose(o);
    return n;
}

int main(int argc, char **argv)
{
    test_trace();
    test_lat();
    test_lat_rings();
    unsigned unit = checks;
    unsigned n = 0U;
    if (argc == 3)
    {
        n = replay(argv[1], argv[2]);
    }
    printf("PASS trace_test (%u kontrol, %u kayıtlı işlem yeniden oynatıldı)\n", unit, n);
    return 0;
}
