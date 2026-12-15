/* İz halkası (A-16). Değişmez: head (yazılan) == sent + lost + (head - tail). Yazarlar ctrl, parser, supervisor,
   imu, display (görev bağlamı); okuyan yalnız tx_task. Kilit içinde kopya dışında iş yok; kilit alınamazsa kayıt
   yazılmaz ya da alma bu tur yapılmaz (A18, sayaç kilidin sahibinde). */
#include "trace.h"

#include <string.h>

void trace_init(TraceRing *t)
{
    memset(t, 0, sizeof(*t));
}

void trace_put(TraceRing *t, uint32_t t_ms, uint16_t seq, uint8_t actor, uint8_t event, uint8_t robot, uint8_t res,
               uint8_t result, uint32_t arg)
{
    if (TRACE_LOCK() == 0)
    {
        return;
    }
    TraceRec *r = &t->rec[t->head % TRACE_N];

    r->t_ms = t_ms;
    r->seq = seq;
    r->actor = actor;
    r->event = event;
    r->robot = robot;
    r->res = res;
    r->result = result;
    r->arg[0] = (uint8_t)(arg >> 16);
    r->arg[1] = (uint8_t)(arg >> 8);
    r->arg[2] = (uint8_t)arg;
    ++t->head;
    if ((uint32_t)(t->head - t->tail) > TRACE_N)
    {
        ++t->tail;                              // en eski ezildi: aktarılmadan kayboldu
        ++t->lost;
    }
    TRACE_UNLOCK();
}

uint8_t trace_take(TraceRing *t, TraceRec out[TRACE_TAKE_MAX])
{
    if (TRACE_LOCK() == 0)
    {
        return 0U;
    }
    uint32_t n = (uint32_t)(t->head - t->tail);
    uint8_t k = (uint8_t)((n < TRACE_TAKE_MAX) ? n : TRACE_TAKE_MAX);

    for (uint8_t i = 0; i < k; ++i)
    {
        out[i] = t->rec[(t->tail + i) % TRACE_N];
    }
    t->tail += k;
    t->sent += k;
    TRACE_UNLOCK();
    return k;
}

uint32_t trace_pending(const TraceRing *t)
{
    return (uint32_t)(t->head - t->tail);
}

size_t trace_encode(const TraceRec *r, uint8_t k, uint8_t *out, size_t cap)
{
    size_t need = 1U + (size_t)k * TRACE_REC_LEN;

    if ((k > TRACE_TAKE_MAX) || (cap < need))
    {
        return 0U;
    }
    out[0] = k;
    for (uint8_t i = 0; i < k; ++i)
    {
        uint8_t *o = &out[1U + (size_t)i * TRACE_REC_LEN];

        o[0] = (uint8_t)(r[i].t_ms >> 24);
        o[1] = (uint8_t)(r[i].t_ms >> 16);
        o[2] = (uint8_t)(r[i].t_ms >> 8);
        o[3] = (uint8_t)r[i].t_ms;
        o[4] = (uint8_t)(r[i].seq >> 8);
        o[5] = (uint8_t)r[i].seq;
        o[6] = r[i].actor;
        o[7] = r[i].event;
        o[8] = r[i].robot;
        o[9] = r[i].res;
        o[10] = r[i].result;
        o[11] = r[i].arg[0];
        o[12] = r[i].arg[1];
        o[13] = r[i].arg[2];
    }
    return need;
}
