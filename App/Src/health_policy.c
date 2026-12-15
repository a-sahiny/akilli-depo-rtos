/* Sağlık politikası (A-19): saf karar mantığı, kart ve host testinde aynı kaynak. Yaşlar uint32 farkıyla (sarmaya
   dayanıklı, ufuk < 2^31 ms). Kalp atışı "döngü dönüyor", ilerleme "iş çıkıyor" demektir: ikisi ayrı denetlenir. */
#include "health_policy.h"

static uint32_t age(uint32_t now, uint32_t t)
{
    return (uint32_t)(now - t);
}

HealthAction health_step(HealthPolicy *p, const HealthLimits *lim, HealthInput in)
{
    if (p->state == HEALTH_FAULT)
    {
        return ACTION_STOP;                     // kilit
    }
    if (p->state == HEALTH_RECOVERING)
    {
        if (in.recovery_ack && (in.done != p->baseline_done) && (age(in.now, in.progress_at) <= lim->progress_ms) &&
            (age(in.now, in.heartbeat_at) <= lim->heartbeat_ms))
        {
            p->state = HEALTH_NORMAL;           // onay + istekten sonra yeni iş + taze: toparlandı
            return ACTION_FEED;
        }
        if (age(in.now, p->requested_at) >= lim->recovery_ms)
        {
            p->state = HEALTH_FAULT;            // pencere bitti
            return ACTION_STOP;
        }
        return ACTION_WAIT;                     // pencere boyunca besleme yok
    }
    if ((age(in.now, in.heartbeat_at) <= lim->heartbeat_ms) && (age(in.now, in.progress_at) <= lim->progress_ms))
    {
        return ACTION_FEED;
    }
    if (p->attempts >= lim->max_recoveries)
    {
        p->state = HEALTH_FAULT;                // toparlanma bütçesi bitti
        return ACTION_STOP;
    }
    ++p->attempts;
    p->state = HEALTH_RECOVERING;
    p->requested_at = in.now;
    p->baseline_done = in.done;                 // onaydan sonra bundan farklı done görülmeli (sahte heartbeat yetmez)
    return ACTION_REQUEST;
}

/* A17: düşük IDLE penceresi art arda SV_LOW_WINS olunca SAFE; bir iyi pencere SAFE'i kaldırır; SAFE SV_FAULT_MS
   sürerse kilit. ctrl'nin kaçan periyotları ayrıca bu pencerenin kararıdır (merdiveni supervisor uygular). */
StarveDecision starve_step(StarvePolicy *p, uint32_t now, uint16_t idle_pm, uint32_t ctrl_miss)
{
    StarveDecision d = { ctrl_miss >= SV_CTRL_MISS, false, false };

    if (p->fault == 0U)
    {
        if (idle_pm < SV_IDLE_MIN_PM)
        {
            p->low = (uint8_t)((p->low < 255U) ? (p->low + 1U) : 255U);
        }
        else
        {
            p->low = 0U;
            p->safe = 0U;
        }
        if ((p->safe == 0U) && (p->low >= SV_LOW_WINS))
        {
            p->safe = 1U;
            p->safe_since = now;
        }
        if ((p->safe != 0U) && (age(now, p->safe_since) >= SV_FAULT_MS))
        {
            p->fault = 1U;
        }
    }
    d.safe = (p->safe != 0U);
    d.fault = (p->fault != 0U);
    return d;
}

/* A17 penceresinin ctrl kaçan periyot tabanı (H-113): ctrl'nin politikası turun başında ya da sonunda NORMAL değilse taban
   açılıştan beri kaçan sayısına çekilir. Takılma boyunca birikip ctrl dönünce tek seferde eklenen kaçanlar açlık penceresine
   girmez: o takılmayı ilerleme denetimi zaten yakaladı, ikinci toparlanma istenmez. NORMAL'de taban yalnız pencere sonunda
   değişir (supervisor). Dönüş: yeni taban. */
uint32_t starve_miss_base(uint32_t base, uint32_t misses, HealthState before, HealthState after)
{
    if ((before != HEALTH_NORMAL) || (after != HEALTH_NORMAL))
    {
        return misses;
    }
    return base;
}

HealthDecision health_combine(const HealthAction act[], const HealthClass cls[], uint32_t n)
{
    HealthDecision d = { true, false, (uint8_t)n, 0U, 0U };

    for (uint32_t i = 0; i < n; ++i)
    {
        if (act[i] == ACTION_REQUEST)
        {
            d.request_mask |= (uint8_t)(1U << i);
        }
        if (cls[i] == CLASS_CRITICAL)
        {
            if (act[i] == ACTION_STOP)
            {
                d.fault = true;
                d.feed = false;
                if (d.fault_task == n)
                {
                    d.fault_task = (uint8_t)i;  // ilk FAULT olan
                }
            }
            else if (act[i] != ACTION_FEED)
            {
                d.feed = false;                 // REQUEST / WAIT: pencere boyunca besleme yok
            }
        }
        else if (act[i] == ACTION_STOP)
        {
            d.degraded_mask |= (uint8_t)(1U << i);  // besleme etkilenmez
        }
    }
    return d;
}
