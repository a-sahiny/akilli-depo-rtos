/* Çerçeve alımı (A-02 durum makinesi) ve kodlama.
   Akış: rx_stream -> parser_task -> frame_push -> sink (parser_on_frame). FrameRx'i yalnız parser_task değiştirir.
   Hat maskesi (A1): tampon maskesiz tutulur; hatadan sonra maske geri konup hattaki baytlar yeniden beslenir. */
#include "frame.h"
#include "crc16.h"

#include <string.h>

enum
{
    ST_HUNT_A5 = 0,             // ilk senkron baytını ara
    ST_HUNT_5A,                 // ikinci senkron baytını bekle
    ST_HEADER,                  // VER TYPE LEN SESSION SEQ
    ST_PAYLOAD,
    ST_CRC
};

enum
{
    OFF_VER = 2,
    OFF_TYPE = 3,
    OFF_LEN = 4,
    OFF_SESSION = 5,
    OFF_SEQ = 7,
    OFF_CTR = 9                 // sürüm 2
};

enum
{
    FEED_NONE = -1,             // çerçeve sürüyor, sonuç yok
    FEED_MISS = -2              // maskeli senkron rastlantıydı: başlık adayla uyuşmadı (sink çağrılmaz)
};

/* Büyük endian 16 bit okur. */
static uint16_t be16(const uint8_t *p)
{
    return (uint16_t)((p[0] << 8) | p[1]);
}

/* Bayt bir çerçevenin ilk baytı olabilir mi: A5 ya da bir adayın maskeli ilk senkron baytı. */
static int start_byte(const FrameRx *fr, uint8_t b)
{
    return (b == FRAME_SYNC0) || ((fr->first[b >> 3] & (1U << (b & 7U))) != 0U);
}

/* İki bayt senkron mu: from'dan başlayarak tutan ilk adayın dizini, maskesiz A5 5A ise FRAME_CAND_PLAIN, değilse
   FRAME_CAND_NONE. Sıra hep aynı: önce adaylar dizin sırasıyla, sonra maskesiz çerçeve. */
static uint8_t sync_pair(const FrameRx *fr, uint8_t b0, uint8_t b1, uint8_t from)
{
    for (uint8_t i = from; i < FRAME_MASK_N; ++i)
    {
        const FrameMask *m = &fr->mask[i];
        if ((m->on != 0U) && ((uint8_t)(b0 ^ m->blk[0]) == FRAME_SYNC0) && ((uint8_t)(b1 ^ m->blk[1]) == FRAME_SYNC1))
        {
            return i;
        }
    }
    if ((b0 == FRAME_SYNC0) && (b1 == FRAME_SYNC1))
    {
        return FRAME_CAND_PLAIN;
    }
    return FRAME_CAND_NONE;
}

/* Maskeli çerçevede i. baytın maskesi (ilk 16 bayt), diğer baytlarda ve maskesiz çerçevede 0. */
static uint8_t mask_at(const FrameRx *fr, size_t i)
{
    if ((fr->cand < FRAME_MASK_N) && (i < FRAME_MASK_LEN))
    {
        return fr->mask[fr->cand].blk[i];
    }
    return 0U;
}

/* Maskeli çerçevenin başlığı adayıyla uyuşuyor mu: CTR ve el sıkışmada SEQ & 7. */
static int cand_fits(const FrameRx *fr)
{
    const FrameMask *m = &fr->mask[fr->cand];
    uint32_t ctr = ((uint32_t)be16(&fr->buf[OFF_CTR]) << 16) | be16(&fr->buf[OFF_CTR + 2]);

    return ((ctr & m->ctr_mask) == m->ctr_val) && ((m->seq7 == FRAME_MASK_ANY) || ((fr->buf[OFF_SEQ + 1] & 7U) == m->seq7));
}

/* Maskeli çerçeve kaldığında aynı konumdaki senkronu tutan sıradaki yorum (H-110): sonraki aday ya da maskesiz A5 5A;
   yoksa, ya da çerçeve maskesizse FRAME_CAND_NONE. Hattaki senkron, adayın bloğuyla geri kurulur (tampon maskesiz). */
static uint8_t next_cand(const FrameRx *fr)
{
    if (fr->cand >= FRAME_MASK_N)
    {
        return FRAME_CAND_NONE;
    }
    const FrameMask *m = &fr->mask[fr->cand];
    return sync_pair(fr, (uint8_t)(FRAME_SYNC0 ^ m->blk[0]), (uint8_t)(FRAME_SYNC1 ^ m->blk[1]), (uint8_t)(fr->cand + 1U));
}

/* Sıradaki aday denenirken bekletilen CRC hatası (H-110): zincir sağlam çerçeveyle bitmediyse bir kez sayılır. */
static void crc_settle(FrameRx *fr)
{
    if (fr->crc_held != 0U)
    {
        ++fr->crc_err;
        fr->crc_held = 0U;
    }
}

/* Durumu başa alır; buf içeriği silinmez (bir sonraki çerçeve üzerine yazar). */
static void restart(FrameRx *fr)
{
    fr->state = ST_HUNT_A5;
    fr->n = 0U;
    fr->cand_from = 0U;
}

/* Yarım çerçeveyi sessizlik ya da UART kaybı varsa atar. */
static void expire(FrameRx *fr, uint32_t now, uint32_t loss_epoch)
{
    if (fr->state == ST_HUNT_A5)
    {
        return;
    }

    if ((uint32_t)(now - fr->last_ms) > FRAME_IDLE_MS)
    {
        ++fr->frame_timeouts;
        crc_settle(fr);
        restart(fr);
    }
    else if (loss_epoch != fr->epoch)
    {
        ++fr->frame_loss_drop;              // çerçevenin ortasında bayt kaybı olmuş olabilir
        crc_settle(fr);
        restart(fr);
    }
}

/* Hatadan sonra senkronu arar: buf[1..n) içindeki ilk A5'ten itibaren baytlar yeniden beslenir.
   Bayt atlamak yerine bir kaydırıp aramak, bozuk çerçevenin yuttuğu sağlam çerçeveyi kurtarır. Aynı senkronu tutan
   sıradaki aday varsa (H-110) önce o denenir: buf[0..n) baştan beslenir, arama o adaydan başlar. */
static void resync(FrameRx *fr)
{
    uint8_t from = (next_cand(fr) != FRAME_CAND_NONE) ? (uint8_t)(fr->cand + 1U) : 0U;
    if (from == 0U)
    {
        crc_settle(fr);                     // aynı konumda denenecek aday kalmadı
    }

    for (size_t k = 0U; k < fr->n; ++k)
    {
        fr->buf[k] ^= mask_at(fr, k);       // maskeli çerçeve: hattaki baytlar geri gelir (rep ile aynı)
    }
    size_t i = 0U;
    if (from == 0U)
    {
        i = 1U;
        while (i < fr->n && !start_byte(fr, fr->buf[i]))
        {
            ++i;
        }
    }
    size_t keep = fr->n - i;

    restart(fr);
    fr->cand_from = from;                   // aynı konumda ilk iki bayt yeniden gelince sync_pair buradan arar
    if (keep == 0U)
    {
        return;
    }

    if (fr->rep_i < fr->rep_n)
    {
        /* Yeniden besleme sürerken ikinci hata: çerçeve baytlarının hepsi rep'ten geldi ve
           buf[0..n) == rep[rep_i - n .. rep_i). Kopyalamak yerine okuma konumu geri sarılır (keep ≤ n ≤ rep_i). */
        fr->rep_i -= keep;
    }
    else
    {
        memcpy(fr->rep, &fr->buf[i], keep);
        fr->rep_n = keep;
        fr->rep_i = 0U;
    }
}

/* Bir baytı durum makinesine verir; FEED_NONE ya da FrameResult döndürür. */
static int feed(FrameRx *fr, uint8_t byte, uint32_t loss_epoch)
{
    if (fr->state >= ST_HEADER)
    {
        byte ^= mask_at(fr, fr->n);         // maskeli çerçevenin ilk 16 baytı açılır
    }
    switch (fr->state)
    {
    case ST_HUNT_A5:
        if (start_byte(fr, byte) != 0)
        {
            fr->buf[0] = byte;              // hattaki bayt: aday belli olunca maskesi açılır
            fr->n = 1U;
            fr->epoch = loss_epoch;
            fr->hlen = FRAME_HDR_LEN;       // VER gelene kadar sürüm 1 sayılır
            fr->tlen = 0U;
            fr->cand = FRAME_CAND_NONE;
            fr->state = ST_HUNT_5A;
        }
        else
        {
            ++fr->junk_bytes;
        }
        return FEED_NONE;

    case ST_HUNT_5A:
    {
        uint8_t c = sync_pair(fr, fr->buf[0], byte, fr->cand_from);
        fr->cand_from = 0U;                 // yalnız bu konum için: sonraki başlangıçlar bütün adayları dener
        if (c != FRAME_CAND_NONE)
        {
            fr->cand = c;
            fr->buf[0] = FRAME_SYNC0;       // tampon maskesiz tutulur (resync maskeyi geri koyar)
            fr->buf[fr->n++] = FRAME_SYNC1;
            fr->crc = CRC16_INIT;           // CRC kapsamı VER'den başlar (SYNC hariç)
            fr->state = ST_HEADER;
        }
        else if (start_byte(fr, byte) != 0)
        {
            ++fr->junk_bytes;               // A5 A5 5A: önceki aday atılır, bu bayt yeni aday (n = 1 kalır)
            fr->buf[0] = byte;
        }
        else
        {
            fr->junk_bytes += 2U;           // aday ve bu bayt; bu bayt aday olmadığı için yeniden aranmaz
            restart(fr);
        }
        return FEED_NONE;
    }

    case ST_HEADER:
        fr->buf[fr->n++] = byte;
        fr->crc = crc16_step(fr->crc, byte);
        if (fr->n == OFF_VER + 1U)
        {
            /* Sürüm başlığın ve kuyruğun boyunu belirler; bilinmeyen sürüm sürüm 1 düzeninde okunur, parser reddeder. */
            fr->hlen = (byte == FRAME_VER2) ? FRAME2_HDR_LEN : FRAME_HDR_LEN;
            fr->tlen = (byte == FRAME_VER2) ? FRAME2_TAG_LEN : 0U;
            if ((fr->cand < FRAME_MASK_N) && (byte != FRAME_VER2))
            {
                return FEED_MISS;           // maskeli senkron yalnız sürüm 2'de olur: rastlantı
            }
        }
        if (fr->n == OFF_LEN + 1U && byte > ((fr->hlen == FRAME2_HDR_LEN) ? FRAME2_LEN_MAX : FRAME_LEN_MAX))
        {
            return (fr->cand < FRAME_MASK_N) ? FEED_MISS : FRAME_ERR_LEN;   // yük baytı tampona girmeden reddedilir
        }
        if (fr->n == fr->hlen)
        {
            if ((fr->cand < FRAME_MASK_N) && (cand_fits(fr) == 0))
            {
                return FEED_MISS;
            }
            fr->state = (fr->buf[OFF_LEN] == 0U) ? ST_CRC : ST_PAYLOAD;
        }
        return FEED_NONE;

    case ST_PAYLOAD:
        fr->buf[fr->n++] = byte;            // n <= başlık + LEN: LEN başlıkta denetlendi (en çok 126 / 114)
        fr->crc = crc16_step(fr->crc, byte);
        if (fr->n == fr->hlen + fr->buf[OFF_LEN])
        {
            fr->state = ST_CRC;
        }
        return FEED_NONE;

    case ST_CRC:                            // sürüm 2'de önce 12 B etiket (CRC kapsamında), sonra CRC
        fr->buf[fr->n++] = byte;
        if (fr->n <= (size_t)fr->hlen + fr->buf[OFF_LEN] + fr->tlen)
        {
            fr->crc = crc16_step(fr->crc, byte);
            return FEED_NONE;
        }
        if (fr->n < (size_t)fr->hlen + fr->buf[OFF_LEN] + fr->tlen + FRAME_CRC_LEN)
        {
            return FEED_NONE;
        }
        return (be16(&fr->buf[fr->n - FRAME_CRC_LEN]) == fr->crc) ? FRAME_OK : FRAME_ERR_CRC;
    }
    return FEED_NONE;                       // erişilmez: her durum yukarıda döner
}

/* Sonucu sayar, sink'e verir; çerçeve bittiyse başa döner, hatadaysa yeniden senkron arar. */
static void finish(FrameRx *fr, FrameResult r, FrameSink sink, void *ctx)
{
    FrameView v;
    v.ver = fr->buf[OFF_VER];
    v.type = fr->buf[OFF_TYPE];
    v.len = fr->buf[OFF_LEN];
    v.session = (fr->n >= FRAME_HDR_LEN) ? be16(&fr->buf[OFF_SESSION]) : 0U;
    v.seq = (fr->n >= FRAME_HDR_LEN) ? be16(&fr->buf[OFF_SEQ]) : 0U;
    v.ctr = ((fr->hlen == FRAME2_HDR_LEN) && (fr->n >= FRAME2_HDR_LEN)) ?
            (((uint32_t)be16(&fr->buf[OFF_CTR]) << 16) | be16(&fr->buf[OFF_CTR + 2])) : 0U;
    v.payload = (r == FRAME_OK) ? &fr->buf[fr->hlen] : NULL;
    v.tag = ((r == FRAME_OK) && (fr->tlen != 0U)) ? &fr->buf[fr->hlen + v.len] : NULL;
    v.masked = (uint8_t)(fr->cand < FRAME_MASK_N);
    fr->crc_held = 0U;                      // sağlam: bekletilen CRC yanlış adaydandı; hata: bu sonuç bir kez sayılır

    if (r == FRAME_OK)
    {
        ++fr->frames_ok;
    }
    else if (r == FRAME_ERR_LEN)
    {
        ++fr->len_err;
    }
    else
    {
        ++fr->crc_err;
    }

    sink(ctx, &v, r);                       // buf sink dönene kadar değişmez

    if (r == FRAME_OK)
    {
        restart(fr);
    }
    else
    {
        ++fr->resyncs;
        resync(fr);
    }
}

/* Parser durumunu ve sayaçları sıfırlar. */
void frame_rx_init(FrameRx *fr)
{
    memset(fr, 0, sizeof *fr);
    fr->state = ST_HUNT_A5;
    fr->cand = FRAME_CAND_NONE;
}

/* Adayların maskeli ilk senkron baytlarından bit haritası: start_byte aday döngüsüne girmeden eler. */
void frame_mask_index(FrameRx *fr)
{
    memset(fr->first, 0, sizeof(fr->first));
    for (uint8_t i = 0; i < FRAME_MASK_N; ++i)
    {
        if (fr->mask[i].on != 0U)
        {
            uint8_t b = (uint8_t)(fr->mask[i].blk[0] ^ FRAME_SYNC0);
            fr->first[b >> 3] |= (uint8_t)(1U << (b & 7U));
        }
    }
}

/* Baytları sırayla işler: önce yeniden beslenecek baytlar, sonra yeni gelenler.
   Özyineleme yok; her hata akışı ya en az bir bayt ilerletir ya da aynı konumda daha büyük dizinli adaya geçer (en çok
   FRAME_MASK_N kez), döngü sınırlıdır. Maskeli çerçeve CRC'de kalır ve aynı senkronda başka aday varsa CRC hatası sayılmaz,
   o aday denenir (H-110): yanlış adayla açılan başlık rastlantıyla geçerli görünebilir. */
void frame_push(FrameRx *fr, const uint8_t *data, size_t len, uint32_t now,
                uint32_t loss_epoch, FrameSink sink, void *ctx)
{
    expire(fr, now, loss_epoch);            // frame_tick'ten önce gelen geç bayt eski yarım çerçeveye eklenmez

    size_t pos = 0U;
    while (fr->rep_i < fr->rep_n || pos < len)
    {
        uint8_t byte;
        if (fr->rep_i < fr->rep_n)
        {
            byte = fr->rep[fr->rep_i++];
        }
        else
        {
            byte = data[pos++];
        }

        int r = feed(fr, byte, loss_epoch);
        uint8_t retry = (uint8_t)((r == FRAME_ERR_CRC) && (next_cand(fr) != FRAME_CAND_NONE));
        if (retry != 0U)
        {
            fr->crc_held = 1U;              // yanlış aday olabilir: sıradaki denenir, sayım zincir sonunda
        }
        if ((r == FEED_MISS) || (retry != 0U))
        {
            ++fr->mask_miss;
            resync(fr);
        }
        else if (r != FEED_NONE)
        {
            finish(fr, (FrameResult)r, sink, ctx);
        }
    }

    if (len > 0U)
    {
        fr->last_ms = now;
    }
}

/* Her xStreamBufferReceive dönüşünde çağrılır: bayt gelmese de sessizlik süresi işler. */
void frame_tick(FrameRx *fr, uint32_t now, uint32_t loss_epoch)
{
    expire(fr, now, loss_epoch);
}

/* SYNC..CRC dizilimini out'a yazar; CRC VER'den yük sonuna kadar, alanlar büyük endian. */
size_t frame_encode(uint8_t *out, size_t cap, uint8_t type, uint16_t session, uint16_t seq,
                    const uint8_t *payload, uint8_t len)
{
    size_t total = FRAME_HDR_LEN + (size_t)len + FRAME_CRC_LEN;
    if (len > FRAME_LEN_MAX || cap < total)
    {
        return 0U;                          // çıkışa hiçbir bayt yazılmaz
    }

    out[0] = FRAME_SYNC0;
    out[1] = FRAME_SYNC1;
    out[OFF_VER] = FRAME_VER;
    out[OFF_TYPE] = type;
    out[OFF_LEN] = len;
    out[OFF_SESSION] = (uint8_t)(session >> 8);
    out[OFF_SESSION + 1] = (uint8_t)session;
    out[OFF_SEQ] = (uint8_t)(seq >> 8);
    out[OFF_SEQ + 1] = (uint8_t)seq;
    if (len > 0U)
    {
        memcpy(&out[FRAME_HDR_LEN], payload, len);
    }

    uint16_t crc = crc16_ccitt(&out[OFF_VER], FRAME_HDR_LEN - OFF_VER + (size_t)len);
    out[FRAME_HDR_LEN + len] = (uint8_t)(crc >> 8);
    out[FRAME_HDR_LEN + len + 1U] = (uint8_t)crc;
    return total;
}

/* Sürüm 2: SYNC VER=2 TYPE LEN SESSION SEQ CTR | gövde | etiket | CRC (VER'den etiketin sonuna kadar). */
size_t frame_encode2(uint8_t *out, size_t cap, uint8_t type, uint16_t session, uint16_t seq, uint32_t ctr,
                     const uint8_t *body, uint8_t len, const uint8_t tag[FRAME2_TAG_LEN])
{
    size_t total = FRAME2_HDR_LEN + (size_t)len + FRAME2_TAG_LEN + FRAME_CRC_LEN;
    if ((len > FRAME2_LEN_MAX) || (cap < total))
    {
        return 0U;
    }

    out[0] = FRAME_SYNC0;
    out[1] = FRAME_SYNC1;
    out[OFF_VER] = FRAME_VER2;
    out[OFF_TYPE] = type;
    out[OFF_LEN] = len;
    out[OFF_SESSION] = (uint8_t)(session >> 8);
    out[OFF_SESSION + 1] = (uint8_t)session;
    out[OFF_SEQ] = (uint8_t)(seq >> 8);
    out[OFF_SEQ + 1] = (uint8_t)seq;
    out[OFF_CTR] = (uint8_t)(ctr >> 24);
    out[OFF_CTR + 1] = (uint8_t)(ctr >> 16);
    out[OFF_CTR + 2] = (uint8_t)(ctr >> 8);
    out[OFF_CTR + 3] = (uint8_t)ctr;
    if (len > 0U)
    {
        memcpy(&out[FRAME2_HDR_LEN], body, len);
    }
    memcpy(&out[FRAME2_HDR_LEN + len], tag, FRAME2_TAG_LEN);

    uint16_t crc = crc16_ccitt(&out[OFF_VER], FRAME2_HDR_LEN - OFF_VER + (size_t)len + FRAME2_TAG_LEN);
    out[total - 2U] = (uint8_t)(crc >> 8);
    out[total - 1U] = (uint8_t)crc;
    return total;
}
