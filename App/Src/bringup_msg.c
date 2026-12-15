/* Bring-up mesaj yüklerinin kodlanması ve çözülmesi. Çerçeve (SYNC, oturum, SEQ, CRC) frame.c'dedir. */
#include "bringup_msg.h"

#include <string.h>

/* HELLO: client(1) proto_ver(1) flags(1); başka uzunluk BAD_LEN'dir (08_Protokol 6). */
int hello_parse(const uint8_t *p, uint8_t len, HelloReq *out)
{
    if ((p == NULL) || (len != HELLO_LEN))
    {
        return 0;
    }
    out->client = p[0];
    out->proto_ver = p[1];
    out->flags = p[2];
    return 1;
}

/* 08_Protokol 4.2 sırası: fw_name(12) fw_ver(3) board(1) baud(4) tick_hz(2) map_ver(1) mode(1)
   reset_flags(1) prev_reason(1) boot_streak(1) flags(1) = 28 B. */
size_t hello_rsp_encode(const HelloRsp *h, uint8_t out[HELLO_RSP_LEN])
{
    size_t i = 0U;
    memcpy(&out[i], h->fw_name, sizeof(h->fw_name));
    out[i + sizeof(h->fw_name) - 1U] = '\0';    // ad 11 karakterden uzunsa bile sonlanır
    i += sizeof(h->fw_name);
    memcpy(&out[i], h->fw_ver, sizeof(h->fw_ver));
    i += sizeof(h->fw_ver);
    out[i++] = h->board;
    out[i++] = (uint8_t)(h->baud >> 24);
    out[i++] = (uint8_t)(h->baud >> 16);
    out[i++] = (uint8_t)(h->baud >> 8);
    out[i++] = (uint8_t)h->baud;
    out[i++] = (uint8_t)(h->tick_hz >> 8);
    out[i++] = (uint8_t)h->tick_hz;
    out[i++] = h->map_ver;
    out[i++] = h->mode;
    out[i++] = h->reset_flags;
    out[i++] = h->prev_reason;
    out[i++] = h->boot_streak;
    out[i++] = h->flags;
    return i;
}

/* TEST_REQ: test(1) op(1) argümanlar(0..115). */
int test_req_parse(const uint8_t *p, uint8_t len, TestReq *out)
{
    if ((p == NULL) || (len < TEST_REQ_MIN) || (len > MSG_PAYLOAD_MAX))
    {
        return 0;
    }
    out->test = p[0];
    out->op = p[1];
    out->arg = &p[TEST_REQ_MIN];
    out->arg_len = (uint8_t)(len - TEST_REQ_MIN);
    return 1;
}

void msg_begin(MsgBuf *m)
{
    m->len = 0U;
    m->ok = 1U;
}

void msg_test_rsp(MsgBuf *m, uint8_t test, uint8_t op, uint8_t status)
{
    msg_begin(m);
    msg_u8(m, test);
    msg_u8(m, op);
    msg_u8(m, status);
}

/* Bütün yazıcılar buradan geçer: sığmazsa hiçbir bayt yazılmaz ve ok düşer. */
void msg_bytes(MsgBuf *m, const void *p, size_t n)
{
    if ((m->ok == 0U) || (n > (size_t)(MSG_PAYLOAD_MAX - m->len)))
    {
        m->ok = 0U;
        return;
    }
    if (n > 0U)
    {
        memcpy(&m->buf[m->len], p, n);
    }
    m->len = (uint8_t)(m->len + n);
}

void msg_u8(MsgBuf *m, uint8_t v)
{
    msg_bytes(m, &v, 1U);
}

void msg_u16(MsgBuf *m, uint16_t v)
{
    const uint8_t b[2] = { (uint8_t)(v >> 8), (uint8_t)v };
    msg_bytes(m, b, sizeof(b));
}

void msg_u32(MsgBuf *m, uint32_t v)
{
    const uint8_t b[4] = { (uint8_t)(v >> 24), (uint8_t)(v >> 16), (uint8_t)(v >> 8), (uint8_t)v };
    msg_bytes(m, b, sizeof(b));
}

uint16_t msg_get_u16(const uint8_t *p)
{
    return (uint16_t)(((uint16_t)p[0] << 8) | p[1]);
}

uint32_t msg_get_u32(const uint8_t *p)
{
    return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 8) | (uint32_t)p[3];
}
