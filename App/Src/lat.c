/* Gecikme ölçümü (A-17). Ölçüm noktası "son baytı boşaltan ISR anı": IDLE olayı son bayttan bir bayt süresi (1 Mbaud'da
   10 µs) sonra gelir; bu fark raporda yazılır. PC ve MCU saatleri birbirinden çıkarılmaz. Saf modül. */
#include "lat.h"

#include <string.h>

void lat_stamp_push(StampQ *q, uint32_t total, uint32_t t_us)
{
    if (q->n >= LAT_STAMP_N)
    {
        ++q->dropped;                           // parser geride: bu damga kayıp, ilgili çerçeve geçersiz eşlenir
        return;
    }
    q->s[q->n].total = total;
    q->s[q->n].t_us = t_us;
    ++q->n;
}

uint32_t lat_match(StampQ *q, uint32_t last_byte_total)
{
    uint8_t k = 0U;

    while ((k < q->n) && ((int32_t)(q->s[k].total - last_byte_total) < 0))
    {
        ++k;                                    // bu boşaltmalar çerçevenin son baytından önce bitti: atılır
    }
    if (k > 0U)
    {
        memmove(&q->s[0], &q->s[k], (size_t)(q->n - k) * sizeof(RxStamp));
        q->n = (uint8_t)(q->n - k);
    }
    if (q->n == 0U)
    {
        return LAT_INVALID;                     // damga yok (kuyruk düştü): lat_invalid++
    }
    return q->s[0].t_us;                        // ilk total ≥ son bayt: o baytı bu boşaltma getirdi (damga kalır)
}

void lat_init(LatRing *r)
{
    memset(r, 0, sizeof(*r));
}

void lat_put(LatRing *r, uint8_t kind, uint32_t d_us)
{
    r->d[r->head % LAT_N] = d_us;
    r->kind[r->head % LAT_N] = kind;
    ++r->head;
    if ((uint32_t)(r->head - r->tail) > LAT_N)
    {
        ++r->tail;
        ++r->lost;
    }
}

uint8_t lat_take(LatRing *r, uint8_t kind, uint32_t out[LAT_TAKE_MAX])
{
    uint8_t k = 0U;

    /* en eskiden başlayarak bu türün örnekleri alınır; başka türden önce gelenler yerinde kalmaz: tür sırası korunur,
       farklı türler ayrı LAT çerçevelerine gider (tx sırayla ister) */
    while ((r->tail != r->head) && (k < LAT_TAKE_MAX) && (r->kind[r->tail % LAT_N] == kind))
    {
        out[k++] = r->d[r->tail % LAT_N];
        ++r->tail;
    }
    return k;
}

uint8_t lat_next_kind(const LatRing *r)
{
    return (r->tail == r->head) ? 0U : r->kind[r->tail % LAT_N];
}
