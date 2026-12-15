/* Task süre ölçümü (U3): tur süresi, periyot sapması, kaçan periyot ve TASKS kodlayıcı. Saf modül (12_Performans). */
#include "task_stats.h"

#include <string.h>

void ts_init(TaskStat *t, uint32_t period_us)
{
    memset(t, 0, sizeof(*t));
    t->period_us = period_us;
}

void ts_begin(TaskStat *t, uint32_t now_us)
{
    t->start_us = now_us;
    t->in_loop = 1U;
}

void ts_end(TaskStat *t, uint32_t now_us)
{
    if (t->in_loop == 0U)
    {
        return;                                 // ölçüm başlamadan gelen tur sonu (ilk tur) sayılmaz
    }
    uint32_t d = (uint32_t)(now_us - t->start_us);  // 32 bit sarmada da doğru (71 dk)

    t->in_loop = 0U;
    t->last_us = d;
    ++t->loops;
    t->sum_us += d;
    if (d > t->max_us)
    {
        t->max_us = d;
    }
    if (d > t->max_all_us)
    {
        t->max_all_us = d;
    }
}

void ts_tick(TaskStat *t, uint32_t now_us)
{
    if ((t->period_us != 0U) && (t->has_tick != 0U))
    {
        uint32_t d = (uint32_t)(now_us - t->prev_tick_us);
        uint32_t j = (d > t->period_us) ? (d - t->period_us) : (t->period_us - d);

        if (j > t->jit_us)
        {
            t->jit_us = j;
        }
        if (d > (t->period_us + (t->period_us / 2U)))
        {
            /* aralıkta kaç periyot geçti (yarım periyot yuvarlama); fazlası kaçan */
            uint32_t k = (d + (t->period_us / 2U)) / t->period_us;
            uint32_t m = (k > 1U) ? (k - 1U) : 1U;

            t->misses += m;
            t->miss_all += m;
        }
    }
    t->prev_tick_us = now_us;
    t->has_tick = 1U;
}

void ts_take(TaskStat *t, TaskWindow *w)
{
    w->loops = t->loops;
    w->avg_us = (t->loops != 0U) ? (t->sum_us / t->loops) : 0U;
    w->max_us = t->max_us;
    w->jit_us = t->jit_us;
    w->misses = t->misses;
    w->max_all_us = t->max_all_us;
    t->loops = 0U;
    t->sum_us = 0U;
    t->max_us = 0U;
    t->jit_us = 0U;
    t->misses = 0U;
}

uint16_t ts_permille(uint32_t delta, uint32_t total)
{
    if (total == 0U)
    {
        return 0U;
    }
    if (delta >= total)
    {
        return 1000U;
    }
    return (uint16_t)(((uint64_t)delta * 1000U) / total);
}

static void put16(uint8_t *p, uint32_t v)
{
    uint16_t x = (v > 0xFFFFU) ? 0xFFFFU : (uint16_t)v;   // doyar: büyük değer küçülmüş görünmesin

    p[0] = (uint8_t)(x >> 8);
    p[1] = (uint8_t)x;
}

size_t ts_encode(const TaskRow *rows, uint8_t n, uint32_t win_ms, uint32_t heap_free, uint8_t *out)
{
    if (n > TS_ROWS_MAX)
    {
        return 0U;
    }
    put16(&out[0], win_ms);
    put16(&out[2], heap_free);
    out[4] = n;
    for (uint8_t i = 0; i < n; ++i)
    {
        uint8_t *p = &out[TS_HEAD_BYTES + ((size_t)i * TS_ROW_BYTES)];
        const TaskRow *r = &rows[i];

        p[0] = r->id;
        put16(&p[1], r->cpu_pm);
        put16(&p[3], r->w.loops);
        put16(&p[5], r->w.avg_us);
        put16(&p[7], r->w.max_us);
        put16(&p[9], r->w.jit_us);
        p[11] = (uint8_t)((r->w.misses > 255U) ? 255U : r->w.misses);
    }
    return TS_HEAD_BYTES + ((size_t)n * TS_ROW_BYTES);
}
