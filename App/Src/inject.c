/* Test enjeksiyonu durumu. Yazar: ctrl (inject_set); süre bitince kendiliğinden kalkar; etkilenen task toparlanırken
   inject_clear yazar (32 bit tek yazma, atomik). Okur: parser, ctrl, tx, imu, display. */
#include "inject.h"

static volatile uint32_t until[INJ_KINDS];   // bitiş anı (ms); 0 etkin değil
static volatile uint16_t arg_v[INJ_KINDS];
static volatile uint32_t noack_mask;         // RECOVERY_NOACK hedefleri (bit = sağlık kimliği)

int inject_active(uint8_t kind, uint32_t now)
{
    if ((kind == 0U) || (kind >= INJ_KINDS))
    {
        return 0;
    }
    uint32_t u = until[kind];
    return (u != 0U) && ((int32_t)(u - now) > 0);
}

uint16_t inject_arg(uint8_t kind)
{
    return (kind < INJ_KINDS) ? arg_v[kind] : 0U;
}

void inject_set(uint8_t kind, uint32_t now, uint16_t dur_ms, uint16_t arg)
{
    if ((kind == 0U) || (kind >= INJ_KINDS))
    {
        return;
    }
    if (kind == INJ_RECOVERY_NOACK)
    {
        noack_mask = noack_mask | (1UL << (arg & 31U));
        return;
    }
    arg_v[kind] = arg;
    uint32_t u = now + dur_ms;
    until[kind] = (u == 0U) ? 1U : u;   // 0 "etkin değil" anlamında: sarmada 1 ms kaydır
}

void inject_clear(uint8_t kind)
{
    if ((kind != 0U) && (kind < INJ_KINDS))
    {
        until[kind] = 0U;
    }
}

int inject_noack(uint8_t health_id)
{
    return (health_id < 32U) && ((noack_mask & (1UL << health_id)) != 0U);
}
