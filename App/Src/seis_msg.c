/* Deprem mesajlarının yükleri (08_Protokol 4.3): alanlar büyük endian, sıra tablodaki gibi. */
#include "seis_msg.h"

static void put16(uint8_t *p, uint16_t v)
{
    p[0] = (uint8_t)(v >> 8);
    p[1] = (uint8_t)v;
}

size_t quake_encode(uint8_t event, uint8_t level, uint8_t m10, uint16_t pga_mg, uint32_t dur_ms, uint8_t src,
                    uint8_t out[QUAKE_LEN])
{
    out[0] = event;
    out[1] = level;
    out[2] = m10;
    put16(&out[3], pga_mg);
    put16(&out[5], (dur_ms > 0xFFFFU) ? 0xFFFFU : (uint16_t)dur_ms);    // 65 s üstü doyar: olay yine kapanır
    out[7] = src;
    return QUAKE_LEN;
}

size_t seis_encode(const SeisSummary *s, uint8_t out[SEIS_LEN])
{
    out[0] = s->level;
    out[1] = s->m10;
    put16(&out[2], s->pga_mg);
    put16(&out[4], s->sta_mg);
    put16(&out[6], s->lta_mg);
    put16(&out[8], s->full_mg);
    out[10] = s->full_left;
    out[11] = s->cal;
    out[12] = s->cal_pct;
    out[13] = s->cal_left_ds;
    out[14] = (uint8_t)s->samples;                      // düşük bayt: PC kaçan örnek sayısını farktan bulur
    for (size_t i = 0; i < 4U; ++i)
    {
        out[15U + i] = s->ring[SEIS_MSG_RING - 4U + i];
    }
    return SEIS_LEN;
}

uint8_t seis_cal_bits(int busy, int done, int fail, int bias)
{
    uint8_t v = 0U;

    if (busy != 0)
    {
        v |= SEIS_CAL_BUSY;
    }
    if (done != 0)
    {
        v |= SEIS_CAL_DONE;
    }
    if (fail != 0)
    {
        v |= SEIS_CAL_FAIL;
    }
    if (bias != 0)
    {
        v |= SEIS_CAL_BIAS;
    }
    return v;
}

uint8_t seis_shake_px(uint8_t m10)
{
    if (m10 <= 30U)
    {
        return 0U;
    }
    uint32_t px = ((uint32_t)(m10 - 30U) * 15U + 50U) / 100U;     // (M - 3) × 1,5, yarım yukarı
    return (px > 6U) ? 6U : (uint8_t)px;
}
