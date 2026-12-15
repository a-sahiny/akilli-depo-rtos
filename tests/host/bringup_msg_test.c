/* bringup_msg.c host testi (HT-BM, docs/18_Bringup).
   Test koşulları:
   01 HELLO: LEN 3 çözülür (client, proto_ver, flags); LEN 2 ve 4 reddedilir
   02 HELLO_RSP: tam 28 bayt; alanlar 08_Protokol 4.2 sırasında ve büyük endian; ad '\0' ile biter
   03 TEST_REQ: LEN 2 (argümansız) ve 117 kabul; LEN 0, 1, 118 reddedilir; arg yükün 3. baytını gösterir
   04 TEST_RSP başlığı: test, op, status
   05 Yazıcı taşması: 117 bayttan fazlası yazılmaz, ok = 0 kalır; taşmadan önceki içerik bozulmaz
   06 Büyük endian okuma/yazma simetrik (u16, u32) */
#include "bringup_msg.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

int main(void)
{
    /* 01 */
    const uint8_t hello[3] = { 'P', 1, 0x05 };
    HelloReq hr;
    assert(hello_parse(hello, 3, &hr) == 1);
    assert(hr.client == 'P' && hr.proto_ver == 1 && hr.flags == 0x05);
    assert(hello_parse(hello, 2, &hr) == 0);
    assert(hello_parse(hello, 4, &hr) == 0);
    assert(hello_parse(NULL, 3, &hr) == 0);

    /* 02 */
    HelloRsp h;
    memset(&h, 0, sizeof(h));
    strcpy(h.fw_name, "akilli-depo");
    h.fw_ver[0] = 0;
    h.fw_ver[1] = 1;
    h.fw_ver[2] = 2;
    h.board = 0x46;
    h.baud = 1000000;
    h.tick_hz = 1000;
    h.map_ver = 2;
    h.mode = 0;
    h.reset_flags = 0x24;
    h.prev_reason = 5;
    h.boot_streak = 2;
    h.flags = HELLO_FLAG_BRINGUP | HELLO_FLAG_WDG_FREEZE;
    uint8_t out[HELLO_RSP_LEN];
    assert(hello_rsp_encode(&h, out) == HELLO_RSP_LEN);
    assert(memcmp(out, "akilli-depo\0", 12) == 0);
    const uint8_t tail[] = { 0, 1, 2, 0x46, 0x00, 0x0F, 0x42, 0x40, 0x03, 0xE8, 2, 0, 0x24, 5, 2, 0x12 };
    assert(memcmp(&out[12], tail, sizeof(tail)) == 0);
    memset(h.fw_name, 'x', sizeof(h.fw_name));  // sonlanmamış ad
    hello_rsp_encode(&h, out);
    assert(out[11] == '\0');

    /* 03 */
    uint8_t req[MSG_PAYLOAD_MAX + 1];
    for (unsigned i = 0; i < sizeof(req); ++i)
    {
        req[i] = (uint8_t)i;
    }
    TestReq t;
    assert(test_req_parse(req, 2, &t) == 1);
    assert(t.test == 0 && t.op == 1 && t.arg_len == 0);
    assert(test_req_parse(req, MSG_PAYLOAD_MAX, &t) == 1);
    assert(t.arg == &req[2] && t.arg_len == MSG_PAYLOAD_MAX - 2);
    assert(test_req_parse(req, 0, &t) == 0);
    assert(test_req_parse(req, 1, &t) == 0);
    assert(test_req_parse(req, MSG_PAYLOAD_MAX + 1, &t) == 0);

    /* 04 */
    MsgBuf m;
    msg_test_rsp(&m, TEST_SDRAM, 0, TST_STARTED);
    assert(m.ok == 1 && m.len == 3);
    assert(m.buf[0] == TEST_SDRAM && m.buf[1] == 0 && m.buf[2] == TST_STARTED);

    /* 05 */
    msg_begin(&m);
    for (int i = 0; i < 29; ++i)
    {
        msg_u32(&m, 0x01020304U);
    }
    assert(m.ok == 1 && m.len == 116);
    msg_u16(&m, 0xAABB);                    // 118 olurdu: yazılmaz
    assert(m.ok == 0 && m.len == 116);
    msg_u8(&m, 0x77);                       // ok düştükten sonra hiçbir şey yazılmaz
    assert(m.len == 116);
    assert(m.buf[112] == 1 && m.buf[115] == 4);

    /* 06 */
    msg_begin(&m);
    msg_u16(&m, 0x1234);
    msg_u32(&m, 0xDEADBEEFU);
    assert(m.len == 6 && m.buf[0] == 0x12 && m.buf[1] == 0x34 && m.buf[2] == 0xDE && m.buf[5] == 0xEF);
    assert(msg_get_u16(&m.buf[0]) == 0x1234);
    assert(msg_get_u32(&m.buf[2]) == 0xDEADBEEFU);

    printf("PASS bringup_msg (HT-BM-01..06)\n");
    return 0;
}
