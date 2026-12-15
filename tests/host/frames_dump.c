/* C çerçeve kodlayıcısının ürettiği örnek çerçeveleri hex satırları olarak basar (HT-PY-01).
   tests/host/test_pc_protocol.py bu çıktıyı pc/protocol.py ile çözer: iki dilin aynı baytı ürettiğini sınar. */
#include "bringup_msg.h"
#include "frame.h"
#include "seis_msg.h"
#include "seismic.h"

#include <stdio.h>
#include <string.h>

/* Çerçeveyi "ad hex" satırı olarak yazar. */
static void dump(const char *name, uint8_t type, uint16_t session, uint16_t seq, const uint8_t *p, uint8_t len)
{
    uint8_t f[FRAME_MAX];
    size_t n = frame_encode(f, sizeof(f), type, session, seq, p, len);
    printf("%s ", name);
    for (size_t i = 0; i < n; ++i)
    {
        printf("%02X", f[i]);
    }
    printf("\n");
}

int main(void)
{
    HelloRsp h;
    memset(&h, 0, sizeof(h));
    strcpy(h.fw_name, "akilli-depo");
    h.fw_ver[1] = 1;
    h.board = 0x46;
    h.baud = 1000000;
    h.tick_hz = 1000;
    h.map_ver = 2;
    h.reset_flags = 0x24;
    h.prev_reason = 1;
    h.boot_streak = 0;
    h.flags = HELLO_FLAG_BRINGUP | HELLO_FLAG_WDG_FREEZE;
    uint8_t p[HELLO_RSP_LEN];
    hello_rsp_encode(&h, p);
    dump("hello_rsp", MSG_HELLO_RSP, 0x3C91, 7, p, HELLO_RSP_LEN);

    MsgBuf m;
    msg_test_rsp(&m, TEST_CLOCK, 0, TST_OK);
    msg_u32(&m, 216000000U);
    msg_u32(&m, 216000000U);
    msg_u32(&m, 54000000U);
    msg_u32(&m, 108000000U);
    msg_u32(&m, 123456789U);
    msg_u32(&m, 4242U);
    msg_u8(&m, 7);
    msg_u8(&m, 1);
    dump("test_rsp_clock", MSG_TEST_RSP, 0x3C91, 8, m.buf, m.len);

    const uint8_t hello[3] = { 'P', 1, 0 };
    dump("hello", MSG_HELLO, 0, 1, hello, sizeof(hello));
    dump("empty", MSG_TEST_RSP, 0xFFFF, 0xFFFF, NULL, 0);

    uint8_t q[QUAKE_LEN];
    (void)quake_encode(2U, 2U, 61U, 1234U, 70000U, QUAKE_SRC_IMU, q);       // dur_ms 65535'te doyar
    dump("quake", MSG_QUAKE, 0x3C91, 9, q, QUAKE_LEN);

    static SeisSummary s;
    s.level = 1U;
    s.m10 = 47U;
    s.pga_mg = 321U;
    s.sta_mg = 45U;
    s.lta_mg = 12U;
    s.full_mg = 4000U;
    s.full_left = 37U;
    s.cal = seis_cal_bits(1, 0, 0, 1);
    s.cal_pct = 55U;
    s.cal_left_ds = 83U;
    s.samples = 0x1234U;
    for (uint32_t i = 0; i < SEIS_MSG_RING; ++i)
    {
        s.ring[i] = (uint8_t)i;
    }
    uint8_t v[SEIS_LEN];
    (void)seis_encode(&s, v);
    dump("seis", MSG_SEIS, 0x3C91, 10, v, SEIS_LEN);

    /* Eşik tablosu (seismic_set_full): Python seis_thresholds aynı bitleri vermeli (HT-PY-03) */
    static const uint16_t fulls[3] = { 500U, 4000U, 16000U };
    for (uint32_t f = 0; f < 3U; ++f)
    {
        static SeisState st;
        seismic_init(&st, fulls[f]);
        printf("thr%u ", (unsigned)fulls[f]);
        for (uint32_t k = 0; k < SEIS_M10_MAX; ++k)
        {
            uint32_t b;
            memcpy(&b, &st.thr[k], sizeof(b));
            printf("%08lX", (unsigned long)b);
        }
        printf("\n");
    }
    return 0;
}
