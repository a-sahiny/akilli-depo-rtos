/* Tekrar algılama (A-04): 32 kayıtlık halka. ctrl_task komutu uygulamadan önce dedup_check, cevabı gönderdikten sonra
   dedup_store çağırır. Saf modül. */
#include "dedup.h"

#include <string.h>

void dedup_init(Dedup *d)
{
    memset(d, 0, sizeof(*d));
}

DedupResult dedup_check(Dedup *d, uint16_t seq, uint8_t type, uint16_t fp, const DedupEntry **hit)
{
    *hit = NULL;
    for (uint8_t k = 1; k <= DEDUP_N; ++k)
    {
        const DedupEntry *e = &d->e[(uint8_t)(d->head + DEDUP_N - k) % DEDUP_N];   // en yeniden geriye

        if ((e->used == 0U) || (e->seq != seq))
        {
            continue;
        }
        if ((e->type == type) && (e->fp == fp))
        {
            *hit = e;
            ++d->replays;
            return DD_REPLAY;                   // aynı komut tekrar geldi: yan etki yok, önceki cevap
        }
        ++d->conflicts;
        return DD_CONFLICT;                     // aynı SEQ başka içerikle: PC hatası ya da eski oturum artığı
    }
    return DD_NEW;
}

void dedup_store(Dedup *d, uint16_t seq, uint8_t type, uint16_t fp, uint8_t nack, uint8_t code, uint16_t info)
{
    DedupEntry *e = &d->e[d->head];

    e->seq = seq;
    e->type = type;
    e->used = 1U;
    e->fp = fp;
    e->nack = nack;
    e->code = code;
    e->info = info;
    d->head = (uint8_t)((d->head + 1U) % DEDUP_N);  // en eskisinin üzerine
}
