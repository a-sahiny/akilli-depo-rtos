/* Task süre ölçümü host testi (HT-TS-01..03): tur süresi, periyot sapması / kaçan periyot, TASKS kodlayıcı.
   Gerçek App/Src/task_stats.c derlenir. */
#include "task_stats.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static unsigned checks;

static void check(int ok, const char *id, const char *what)
{
    if (!ok)
    {
        fprintf(stderr, "FAIL %s: %s\n", id, what);
        exit(1);
    }
    ++checks;
}

static unsigned be16(const uint8_t *p)
{
    return ((unsigned)p[0] << 8) | p[1];
}

int main(void)
{
    TaskStat t;
    TaskWindow w;

    /* HT-TS-01: tur süresi; başlamadan gelen tur sonu sayılmaz; 32 bit sarma */
    ts_init(&t, 0U);
    ts_end(&t, 500U);
    check(t.loops == 0U, "HT-TS-01", "başlamadan tur sonu sayılmaz");
    ts_begin(&t, 1000U);
    ts_end(&t, 1350U);
    ts_begin(&t, 2000U);
    ts_end(&t, 2400U);
    check((t.loops == 2U) && (t.last_us == 400U) && (t.max_us == 400U), "HT-TS-01", "iki tur: son 400, en uzun 400");
    ts_begin(&t, 0xFFFFFF00U);
    ts_end(&t, 0x00000064U);
    check(t.last_us == 0x164U, "HT-TS-01", "sarma: 356 µs");
    ts_take(&t, &w);
    check((w.loops == 3U) && (w.avg_us == (350U + 400U + 356U) / 3U) && (w.max_us == 400U) && (w.max_all_us == 400U), "HT-TS-01",
          "pencere: 3 tur, ortalama, en uzun");
    ts_take(&t, &w);
    check((w.loops == 0U) && (w.avg_us == 0U) && (w.max_us == 0U) && (w.max_all_us == 400U), "HT-TS-01",
          "pencere sıfırlandı, açılıştan beri en uzun kaldı");

    /* HT-TS-02: periyot 10 ms; sapma ve kaçan periyot; olay güdümlü task'ta ölçülmez */
    ts_init(&t, 10000U);
    ts_tick(&t, 0U);
    ts_tick(&t, 10000U);
    ts_tick(&t, 20500U);
    ts_tick(&t, 30500U);
    check((t.jit_us == 500U) && (t.misses == 0U), "HT-TS-02", "sapma 500 µs, kaçan yok");
    ts_tick(&t, 55500U);                                // 25 ms: 2 periyot kaçtı
    check((t.jit_us == 15000U) && (t.misses == 2U), "HT-TS-02", "25 ms aralık: kaçan 2, sapma 15 ms");
    ts_tick(&t, 70500U);                                // 15 ms: tam 1,5 periyot, kaçan değil
    check(t.misses == 2U, "HT-TS-02", "1,5 periyot sınırı kaçan sayılmaz");
    ts_tick(&t, 85501U);                                // 15,001 ms: sınırın üstü, bir kaçan
    check(t.misses == 3U, "HT-TS-02", "1,5 periyodun hemen üstü: kaçan 1");
    ts_take(&t, &w);
    check((w.misses == 3U) && (w.jit_us == 15000U), "HT-TS-02", "pencere");
    ts_tick(&t, 110501U);                               // 25 ms: 2 kaçan daha
    ts_take(&t, &w);
    check((w.misses == 2U) && (t.miss_all == 5U), "HT-TS-02", "A17: toplam kaçan pencereyle sıfırlanmaz");
    ts_init(&t, 0U);
    ts_tick(&t, 0U);
    ts_tick(&t, 1000000U);
    check((t.jit_us == 0U) && (t.misses == 0U), "HT-TS-02", "olay güdümlü: sapma ölçülmez");

    /* HT-TS-03: pay ve kodlayıcı (BE, doyma, uzunluk) */
    check((ts_permille(250U, 1000U) == 250U) && (ts_permille(0U, 0U) == 0U) && (ts_permille(1500U, 1000U) == 1000U) &&
          (ts_permille(999999U, 1000000U) == 999U), "HT-TS-03", "binde pay");
    TaskRow rows[2];
    memset(rows, 0, sizeof(rows));
    rows[0].id = TSI_CTRL;
    rows[0].cpu_pm = 123U;
    rows[0].w.loops = 1500U;
    rows[0].w.avg_us = 85U;
    rows[0].w.max_us = 412U;
    rows[0].w.jit_us = 210U;
    rows[0].w.misses = 0U;
    rows[1].id = TSI_IDLE;
    rows[1].cpu_pm = 800U;
    rows[1].w.avg_us = 70000U;                          // doyar
    rows[1].w.misses = 300U;                            // doyar
    uint8_t out[TS_FRAME_MAX];
    size_t n = ts_encode(rows, 2U, 1003U, 31000U, out);
    check(n == (TS_HEAD_BYTES + 2U * TS_ROW_BYTES), "HT-TS-03", "uzunluk 29");
    check((be16(&out[0]) == 1003U) && (be16(&out[2]) == 31000U) && (out[4] == 2U), "HT-TS-03", "başlık");
    check((out[5] == TSI_CTRL) && (be16(&out[6]) == 123U) && (be16(&out[8]) == 1500U) && (be16(&out[10]) == 85U) &&
          (be16(&out[12]) == 412U) && (be16(&out[14]) == 210U) && (out[16] == 0U), "HT-TS-03", "ctrl satırı");
    check((out[17] == TSI_IDLE) && (be16(&out[18]) == 800U) && (be16(&out[22]) == 0xFFFFU) && (out[28] == 255U), "HT-TS-03",
          "IDLE satırı, doyma");
    check(ts_encode(rows, (uint8_t)(TS_ROWS_MAX + 1U), 0U, 0U, out) == 0U, "HT-TS-03", "fazla satır reddedilir");
    check(TS_FRAME_MAX <= 101U, "HT-TS-03", "çerçeve ≤ 101 B (şifreli)");
    printf("PASS task_stats_test (%u kontrol: tur süresi, periyot sapması, kaçan periyot, TASKS kodlayıcı)\n", checks);
    return 0;
}
