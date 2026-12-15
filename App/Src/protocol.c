/* Parser doğrulaması (A-03): sıra sürüm → tip → uzunluk → oturum → ayrıştırma. Tam ve doğrulanmış çerçeveden önce
   hiçbir yan etki yok; kullanıcı girdisi cevaba geri yansıtılmaz (yalnız SEQ ve TYPE). Saf modül, tek çağıran
   parser_task. */
#include "protocol.h"

#include "crc16.h"

#include <string.h>

typedef struct
{
    uint8_t min;
    uint8_t max;
} LenRange;

/* 08_Protokol bölüm 6: tip başına izinli LEN; indeks TYPE (0x01..0x0F). */
static const LenRange len_tab[P2B_GOTO + 1] =
{
    [P2B_HELLO] = { 3U, 3U },
    [P2B_WORLD_SYNC] = { 7U, 117U },            // 4 B başlık + en az bir 3 B kayıt (END)
    [P2B_SENSOR] = { SENSOR_LEN_OLD, SENSOR_LEN },  // 12: konumsuz eski biçim; 20: konumlu (A4)
    [P2B_EVENT] = { 8U, 8U },
    [P2B_RELEASE] = { 4U, 4U },
    [P2B_JOB] = { 5U, 8U },                     // 8: sabit robot + son süre s (A9)
    [P2B_STOP_REQ] = { 2U, 2U },
    [P2B_RESUME_REQ] = { 1U, 1U },
    [P2B_CONFIG] = { 11U, 12U },                // 12: fleet baytı (K-25, robot seçimi)
    [P2B_INJECT] = { 5U, 5U },
    [P2B_MAINT_CLEAR] = { 2U, 2U },
    [P2B_KEY_SET] = { 16U, 16U },               // bağlantı katmanı işler; buraya gelmez
    [P2B_DIAG] = { 4U, 4U },
    [P2B_MOVE] = { 2U, 2U },
    [P2B_GOTO] = { 2U, 2U },
};

int proto_len_ok(uint8_t type, uint8_t len)
{
    if ((type == 0U) || (type > P2B_GOTO))
    {
        return -1;                              // PC → Kart tipi değil
    }
    if ((type == P2B_SENSOR) || (type == P2B_JOB))
    {
        return ((len == len_tab[type].min) || (len == len_tab[type].max)) ? 1 : 0;   // iki biçim: kısa ya da uzun (A4, A9)
    }
    return ((len >= len_tab[type].min) && (len <= len_tab[type].max)) ? 1 : 0;
}

uint16_t proto_fp(uint8_t type, const uint8_t *p, uint8_t len)
{
    uint16_t c = crc16_step(CRC16_INIT, type);

    for (uint8_t i = 0; i < len; ++i)
    {
        c = crc16_step(c, p[i]);
    }
    return c;
}

static uint16_t be16(const uint8_t *p)
{
    return (uint16_t)(((uint16_t)p[0] << 8) | p[1]);
}

uint8_t protocol_route(const FrameView *v, uint16_t session, uint32_t t_rx_us, ProtoOut *out)
{
    memset(out, 0, sizeof(*out));
    if (v->ver != PROTO_VER)
    {
        out->route = PR_DROP_VER;               // biçim güvenilmez: NACK'in alanlarına da güvenilmez
        return out->route;
    }
    int ok = proto_len_ok(v->type, v->len);
    if (ok < 0)
    {
        out->route = PR_NACK;
        out->nack = NACK_UNKNOWN_TYPE;
        return out->route;
    }
    if (ok == 0)
    {
        out->route = PR_NACK;
        out->nack = NACK_BAD_LEN;
        return out->route;
    }
    if ((v->type != P2B_HELLO) && (v->session != session))
    {
        if ((v->type == P2B_SENSOR) || (v->type == P2B_DIAG))
        {
            out->route = PR_DROP_STALE;         // 50 Hz × 8 robot NACK hattı doldururdu
            return out->route;
        }
        out->route = PR_NACK;
        out->nack = NACK_STALE_SESSION;         // reset öncesi izinler uygulanmaz
        return out->route;
    }
    if (v->type == P2B_SENSOR)
    {
        const uint8_t *p = v->payload;
        SensorMsg *s = &out->sensor;

        s->robot = p[0];
        s->robot_seq = be16(&p[1]);
        s->loc_kind = p[3];
        s->loc_id = p[4];
        s->progress = p[5];
        s->toward = p[6];
        s->state = p[7];
        s->grant_gen_seen = p[8];
        s->stop_gen_seen = p[9];
        s->speed_pct = p[10];
        s->flags = p[11];
        if (v->len == SENSOR_LEN)
        {
            s->x_cm = be16(&p[12]);
            s->y_cm = be16(&p[14]);
            s->heading_deg = be16(&p[16]);
            s->speed_cmps = be16(&p[18]);
        }
        out->route = PR_SENSOR;
        return out->route;
    }
    if (v->type == P2B_DIAG)
    {
        const uint8_t *p = v->payload;
        DiagMsg *d = &out->diag;

        d->robot = p[0];
        d->faults = p[1];
        d->vmax_cmps = be16(&p[2]);
        out->route = PR_DIAG;
        return out->route;
    }
    Cmd *c = &out->cmd;

    c->type = v->type;
    c->len = v->len;
    c->seq = v->seq;
    c->fp = proto_fp(v->type, v->payload, v->len);
    c->t_rx_us = t_rx_us;
    memcpy(c->p, v->payload, v->len);           // LEN tablodan geçti: ≤ 117
    out->route = (v->type == P2B_HELLO) ? PR_HELLO : PR_CMD;
    return out->route;
}

size_t proto_ack(uint8_t out[6], uint16_t seq, uint8_t type, uint8_t result, uint16_t info)
{
    out[0] = (uint8_t)(seq >> 8);
    out[1] = (uint8_t)seq;
    out[2] = type;
    out[3] = result;
    out[4] = (uint8_t)(info >> 8);
    out[5] = (uint8_t)info;
    return 6U;
}

size_t proto_nack(uint8_t out[4], uint16_t seq, uint8_t type, uint8_t reason)
{
    out[0] = (uint8_t)(seq >> 8);
    out[1] = (uint8_t)seq;
    out[2] = type;
    out[3] = reason;
    return 4U;
}
