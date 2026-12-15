/* Deprem mesajları host testi (HT-SM-01..04): App/Src/seis_msg.c.
   01 QUAKE: alanlar büyük endian, sıra 08_Protokol 4.3; dur_ms 65 535'te doyar; uzunluk 8
   02 SEIS: alanlar ve sıra; samples düşük bayt; v = sismografın son dört örneği (eski -> yeni); uzunluk 19
   03 cal baytı: her bit tek başına ve birlikte
   04 sarsıntı: (M - 3) × 1,5 yarım yukarı, 0..6 (PC p7_kart.js ile aynı) */
#include "seis_msg.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

static unsigned checks;

#define CHECK(x) do { assert(x); ++checks; } while (0)

int main(void)
{
    uint8_t q[QUAKE_LEN];

    CHECK(quake_encode(2U, 2U, 61U, 0x04D2U, 1500U, QUAKE_SRC_IMU, q) == QUAKE_LEN);
    const uint8_t q_exp[QUAKE_LEN] = { 2U, 2U, 61U, 0x04U, 0xD2U, 0x05U, 0xDCU, 0U };
    CHECK(memcmp(q, q_exp, QUAKE_LEN) == 0);
    (void)quake_encode(4U, 0U, 0U, 0U, 70000U, QUAKE_SRC_INJECT, q);
    CHECK((q[5] == 0xFFU) && (q[6] == 0xFFU) && (q[7] == 1U));
    (void)quake_encode(1U, 0U, 25U, 0U, 65535U, 0U, q);
    CHECK((q[5] == 0xFFU) && (q[6] == 0xFFU));
    printf("PASS HT-SM-01 QUAKE: 8 bayt, büyük endian, dur_ms 65535'te doyar\n");

    static SeisSummary s;
    s.level = 2U;
    s.m10 = 63U;
    s.pga_mg = 0x0102U;
    s.sta_mg = 0x0304U;
    s.lta_mg = 0x0506U;
    s.full_mg = 0x0FA0U;
    s.full_left = 50U;
    s.cal = SEIS_CAL_DONE | SEIS_CAL_BIAS;
    s.cal_pct = 100U;
    s.cal_left_ds = 7U;
    s.samples = 0xABCD12U;
    for (uint32_t i = 0; i < SEIS_MSG_RING; ++i)
    {
        s.ring[i] = (uint8_t)(200U - i);
    }
    uint8_t v[SEIS_LEN];
    CHECK(seis_encode(&s, v) == SEIS_LEN);
    const uint8_t v_exp[SEIS_LEN] = { 2U, 63U, 1U, 2U, 3U, 4U, 5U, 6U, 0x0FU, 0xA0U, 50U, 0x0AU, 100U, 7U, 0x12U,
                                      (uint8_t)(200U - 124U), (uint8_t)(200U - 125U), (uint8_t)(200U - 126U), (uint8_t)(200U - 127U) };
    CHECK(memcmp(v, v_exp, SEIS_LEN) == 0);
    printf("PASS HT-SM-02 SEIS: 19 bayt, alan sırası 08_Protokol 4.3, v = son dört örnek\n");

    CHECK(seis_cal_bits(0, 0, 0, 0) == 0U);
    CHECK(seis_cal_bits(1, 0, 0, 0) == SEIS_CAL_BUSY);
    CHECK(seis_cal_bits(0, 1, 0, 0) == SEIS_CAL_DONE);
    CHECK(seis_cal_bits(0, 0, 1, 0) == SEIS_CAL_FAIL);
    CHECK(seis_cal_bits(0, 0, 0, 1) == SEIS_CAL_BIAS);
    CHECK(seis_cal_bits(1, 1, 1, 1) == 0x0FU);
    printf("PASS HT-SM-03 cal baytı: BUSY b0, DONE b1, FAIL b2, BIAS b3\n");

    static const uint8_t m[] = { 0U, 30U, 33U, 34U, 37U, 40U, 63U, 70U, 255U };
    static const uint8_t px[] = { 0U, 0U, 0U, 1U, 1U, 2U, 5U, 6U, 6U };
    for (size_t i = 0; i < sizeof(m); ++i)
    {
        CHECK(seis_shake_px(m[i]) == px[i]);
    }
    printf("PASS HT-SM-04 sarsıntı: M 3,4 -> 1 px, 4,0 -> 2 px, 6,3 -> 5 px, 7,0 ve üstü 6 px\n");
    printf("PASS seis_msg (HT-SM-01..04, %u kontrol)\n", checks);
    return 0;
}
