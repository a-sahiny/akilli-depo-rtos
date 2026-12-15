/* Şifreli bağlantı host testi (K-27): gerçek App/Src/link_sec.c + frame.c + mbedTLS (App/Vendor/mbedtls) derlenir.
   HT-CR-01 NIST GCM test vektörleri, HT-CR-02 değiştirilmiş çerçeve, HT-CR-03 tekrar, HT-CR-04 el sıkışma ve yanlış
   anahtar, HT-CR-05 bellek havuzu, HT-CR-07 çerçeve boyu, HT-CR-08 hat maskesi (A1), HT-CR-09 anahtar yükleme (A2), HT-CR-10 / 11 / 12 çakışan maske adayları (H-110). Argüman verilirse HT-CR-06 için sabit anahtar ve nonce'larla
   üretilen çerçeveleri dosyaya yazar (JS ve Python aynı baytları üretmeli). */
#include "link_sec.h"
#include "frame.h"
#include "crc16.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static unsigned checks;

static void check(int ok, const char *id, const char *what)
{
    if (!ok)
    {
        fprintf(stderr, "FAIL %s: %s\n", id, what);
        exit(1);
    }
    ++checks;
}

static void hex(const char *s, uint8_t *out, size_t n)
{
    for (size_t i = 0; i < n; ++i)
    {
        unsigned v = 0U;
        (void)sscanf(&s[2U * i], "%2x", &v);
        out[i] = (uint8_t)v;
    }
}

/* Çerçeve baytlarını frame_push'tan geçirip görünümü ve yükün kopyasını alır. */
typedef struct
{
    FrameView v;
    uint8_t body[FRAME_MAX];
    uint8_t tag[FRAME2_TAG_LEN];
    int got;
    int res;
} Parsed;

static void sink(void *ctx, const FrameView *v, FrameResult r)
{
    Parsed *p = (Parsed *)ctx;
    p->v = *v;
    p->res = (int)r;
    p->got = 1;
    if (r == FRAME_OK)
    {
        memcpy(p->body, v->payload, v->len);
        p->v.payload = p->body;
        if (v->tag != NULL)
        {
            memcpy(p->tag, v->tag, FRAME2_TAG_LEN);
            p->v.tag = p->tag;
        }
    }
}

static FrameRx fr;

/* Alıcı rx'in maske adaylarıyla (dir gönderenin yönü) çerçeveyi ayrıştırır; aday tutmazsa p->got 0 kalır. */
static void parse(LsEnd *rx, uint8_t dir, const uint8_t *f, size_t n, Parsed *p)
{
    memset(p, 0, sizeof(*p));
    frame_rx_init(&fr);
    rx->mask_dirty = 1U;
    ls_rx_mask(rx, dir, &fr);
    frame_push(&fr, f, n, 0U, 0U, sink, p);   // görünümün yük / etiket işaretçileri p'nin kendi dizilerini gösterir
}

/* Saldırgan gibi: maskeli baytı değiştirip CRC'yi doğrusal düzeltir (CRC affin: crc(a^d) = crc(a)^crc(d)^crc(0)),
   maskeyi bilmeden. Değişiklik GCM etiketinde yakalanmalı. */
static void flip(uint8_t *f, size_t n, size_t off, uint8_t x)
{
    uint8_t d[FRAME_MAX] = { 0 };
    uint8_t z[FRAME_MAX] = { 0 };

    f[off] ^= x;
    d[off - 2U] = x;
    uint16_t c = (uint16_t)(((f[n - 2U] << 8) | f[n - 1U]) ^ crc16_ccitt(d, n - 4U) ^ crc16_ccitt(z, n - 4U));
    f[n - 2U] = (uint8_t)(c >> 8);
    f[n - 1U] = (uint8_t)c;
}

static void put_hex(FILE *o, const uint8_t *b, size_t n)
{
    for (size_t i = 0; i < n; ++i)
    {
        fprintf(o, "%02X", b[i]);
    }
    fprintf(o, "\n");
}

/* HT-CR-10 / 11 / 12 (H-110) vektörleri: JS ve Python aynı baytlarla sınar (cr_vec.txt 5..13. satırlar, 0'dan sayılır). */
static uint8_t col_ks[16];
static uint8_t col_pair[2];
static uint8_t col_line[128U * 40U];
static size_t col_ln;
static uint8_t alt_blk[2][FRAME_MASK_LEN];
static uint8_t alt_wire[FRAME_MAX];
static size_t alt_n;
static uint8_t bad_blk[2][FRAME_MASK_LEN];
static uint8_t bad_wire[FRAME_MAX];
static size_t bad_n;

/* Alıcı adaylarında maskeli senkronu aynı olan ilk çift (i < j, j oturum adayı); yoksa 0. Sıra JS ve Python'la aynı. */
static int first_collision(const FrameRx *m, uint8_t *ci, uint8_t *cj)
{
    for (uint8_t j = LS_MASK_HS; j < FRAME_MASK_N; ++j)
    {
        for (uint8_t i = 0; i < j; ++i)
        {
            const FrameMask *a = &m->mask[i];
            const FrameMask *b = &m->mask[j];
            if ((a->on != 0U) && (b->on != 0U) && (a->blk[0] == b->blk[0]) && (a->blk[1] == b->blk[1]))
            {
                *ci = i;
                *cj = j;
                return 1;
            }
        }
    }
    return 0;
}

/* Sayan alıcı: her sağlam çerçeve açılmaya çalışılır, açılan sayılır, adaylar yenilenir (product.c parser_on_frame gibi). */
typedef struct
{
    LsEnd *rx;
    FrameRx *fr;
    uint32_t opened;
    uint32_t errors;
} Counter;

static void count_sink(void *ctx, const FrameView *v, FrameResult r)
{
    Counter *c = (Counter *)ctx;
    uint8_t pt[FRAME_MAX];

    if ((r == FRAME_OK) && (ls_open_frame(c->rx, LS_DIR_PC, v, pt) != 0))
    {
        ++c->opened;
        ls_rx_mask(c->rx, LS_DIR_PC, c->fr);
    }
    else
    {
        ++c->errors;
    }
}

int main(int argc, char **argv)
{
    /* HT-CR-01: McGrew-Viega GCM test vektörleri (AES-128, test 2, 3, 4) mbedTLS ile; 12 B etiket ilk 12 bayttır */
    {
        uint8_t k[16], iv[12], p[64], aad[20], ct[64], tag[16], want[64], wtag[16];
        mbedtls_gcm_context g;

        memset(k, 0, 16);
        memset(iv, 0, 12);
        memset(p, 0, 16);
        mbedtls_gcm_init(&g);
        check(mbedtls_gcm_setkey(&g, MBEDTLS_CIPHER_ID_AES, k, 128) == 0, "HT-CR-01", "setkey");
        check(mbedtls_gcm_crypt_and_tag(&g, MBEDTLS_GCM_ENCRYPT, 16, iv, 12, NULL, 0, p, ct, 16, tag) == 0, "HT-CR-01", "TC2 şifre");
        hex("0388dace60b6a392f328c2b971b2fe78", want, 16);
        hex("ab6e47d42cec13bdf53a67b21257bddf", wtag, 16);
        check((memcmp(ct, want, 16) == 0) && (memcmp(tag, wtag, 16) == 0), "HT-CR-01", "TC2 şifreli metin ve etiket");
        hex("feffe9928665731c6d6a8f9467308308", k, 16);
        hex("cafebabefacedbaddecaf888", iv, 12);
        hex("d9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a721c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b391aafd255", p, 64);
        check(mbedtls_gcm_setkey(&g, MBEDTLS_CIPHER_ID_AES, k, 128) == 0, "HT-CR-01", "setkey 2");
        check(mbedtls_gcm_crypt_and_tag(&g, MBEDTLS_GCM_ENCRYPT, 64, iv, 12, NULL, 0, p, ct, 16, tag) == 0, "HT-CR-01", "TC3");
        hex("42831ec2217774244b7221b784d0d49ce3aa212f2c02a4e035c17e2329aca12e21d514b25466931c7d8f6a5aac84aa051ba30b396a0aac973d58e091473f5985", want, 64);
        hex("4d5c2af327cd64a62cf35abd2ba6fab4", wtag, 16);
        check((memcmp(ct, want, 64) == 0) && (memcmp(tag, wtag, 16) == 0), "HT-CR-01", "TC3 şifreli metin ve etiket");
        hex("feedfacedeadbeeffeedfacedeadbeefabaddad2", aad, 20);
        check(mbedtls_gcm_crypt_and_tag(&g, MBEDTLS_GCM_ENCRYPT, 60, iv, 12, aad, 20, p, ct, 12, tag) == 0, "HT-CR-01", "TC4");
        hex("5bc94fbc3221a5db94fae95ae7121a47", wtag, 16);
        check((memcmp(ct, want, 60) == 0) && (memcmp(tag, wtag, 12) == 0), "HT-CR-01", "TC4 (AAD, 12 B etiket = 16 B'nin ilk 12'si)");
        uint8_t back[64];
        check(mbedtls_gcm_auth_decrypt(&g, 60, iv, 12, aad, 20, tag, 12, ct, back) == 0 && (memcmp(back, p, 60) == 0), "HT-CR-01", "TC4 çözme");
        mbedtls_gcm_free(&g);
    }

    /* El sıkışma ve oturum (HT-CR-04): PC ucu ve kart ucu aynı anahtarla */
    uint8_t K[16], K2[16];
    hex("000102030405060708090A0B0C0D0E0F", K, 16);
    hex("0F0E0D0C0B0A09080706050403020100", K2, 16);
    static LsEnd pc_tx, pc_rx, kb_rx, kb_tx, bad;
    check(ls_end_init(&pc_tx, K) && ls_end_init(&pc_rx, K) && ls_end_init(&kb_rx, K) && ls_end_init(&kb_tx, K), "HT-CR-04", "uçlar");
    const uint8_t npc[8] = { 1, 2, 3, 4, 5, 6, 7, 8 };
    const uint8_t nb[8] = { 0xA1, 0xB2, 0xC3, 0xD4, 0xE5, 0xF6, 0x07, 0x18 };
    uint8_t f[FRAME_MAX];
    size_t n = ls_hello_frame(&pc_tx, 7U, npc, f, sizeof(f));
    check(n == FRAME2_HDR_LEN + LS_HELLO_LEN + FRAME2_TAG_LEN + FRAME_CRC_LEN, "HT-CR-04", "HELLO boyu 38");
    Parsed h;
    parse(&kb_rx, LS_DIR_PC, f, n, &h);
    uint8_t got_npc[8];
    check((h.res == FRAME_OK) && (h.v.ver == FRAME_VER2) && ls_hello_check(&kb_rx, &h.v, got_npc) && (memcmp(got_npc, npc, 8) == 0), "HT-CR-04",
          "kart HELLO'yu doğruladı, N_pc alındı");
    uint8_t info[28];
    for (uint8_t i = 0; i < 28U; ++i)
    {
        info[i] = (uint8_t)(i * 3U);
    }
    n = ls_hello_rsp_frame(&kb_tx, 0x1234U, 1U, npc, nb, info, 28U, f, sizeof(f));
    Parsed r;
    parse(&pc_rx, LS_DIR_BOARD, f, n, &r);
    uint8_t got_nb[8];
    check((r.res == FRAME_OK) && ls_hello_rsp_check(&pc_rx, &r.v, npc, got_nb) && (memcmp(got_nb, nb, 8) == 0) && (r.v.len == 36U) &&
          (memcmp(&r.v.payload[8], info, 28) == 0), "HT-CR-04", "PC HELLO_RSP'yi doğruladı, N_kart ve bilgi alındı");
    uint8_t other[8] = { 9, 9, 9, 9, 9, 9, 9, 9 };
    check(!ls_hello_rsp_check(&pc_rx, &r.v, other, got_nb), "HT-CR-04", "başka HELLO'nun N_pc'siyle cevap reddedilir");
    uint8_t ks1[16], ks2[16];
    ls_session_key(K, npc, nb, ks1);
    ls_session_key(K, got_npc, got_nb, ks2);
    check(memcmp(ks1, ks2, 16) == 0, "HT-CR-04", "iki uç aynı oturum anahtarı");
    check(ls_end_rekey(&pc_tx, ks1) && ls_end_rekey(&pc_rx, ks1) && ls_end_rekey(&kb_rx, ks1) && ls_end_rekey(&kb_tx, ks1), "HT-CR-04", "rekey");
    check(ls_end_init(&bad, K2), "HT-CR-04", "yanlış anahtarlı uç");
    n = ls_hello_frame(&bad, 8U, npc, f, sizeof(f));
    parse(&kb_rx, LS_DIR_PC, f, n, &h);
    check(!h.got && (fr.frames_ok == 0U), "HT-CR-04", "yanlış anahtarlı HELLO hatta bulunmaz (maskesi tutmaz)");
    Parsed hb;
    parse(&bad, LS_DIR_PC, f, n, &hb);
    hb.v.masked = 1U;
    check(!ls_hello_check(&kb_rx, &hb.v, got_npc), "HT-CR-04", "yanlış anahtarlı HELLO bulunsa da etiketi tutmaz");
    n = ls_hello_rsp_frame(&kb_tx, 0x1234U, 2U, npc, nb, info, 28U, f, sizeof(f));
    parse(&bad, LS_DIR_BOARD, f, n, &r);
    check(!r.got, "HT-CR-04", "yanlış anahtarlı PC HELLO_RSP'yi bulamaz");

    /* Çerçeveler: PC → kart ve kart → PC */
    const uint8_t sensor[12] = { 3, 0, 9, 1, 25, 120, 10, 0, 4, 1, 100, 1 };
    n = ls_seal_frame(&pc_tx, LS_DIR_PC, 0x03U, 0x1234U, 100U, sensor, 12U, f, sizeof(f));
    check(n == FRAME2_HDR_LEN + 12U + FRAME2_TAG_LEN + FRAME_CRC_LEN, "HT-CR-04", "SENSOR çerçevesi 39 B");
    Parsed s;
    parse(&kb_rx, LS_DIR_PC, f, n, &s);
    uint8_t pt[FRAME_MAX];
    check((s.res == FRAME_OK) && (s.v.ctr == 1U) && ls_open_frame(&kb_rx, LS_DIR_PC, &s.v, pt) && (memcmp(pt, sensor, 12) == 0), "HT-CR-04",
          "kart açtı, yük aynı");
    check(memcmp(s.v.payload, sensor, 12) != 0, "HT-CR-04", "hatta yük şifreli (düz metin görünmez)");
    n = ls_seal_frame(&kb_tx, LS_DIR_BOARD, 0x87U, 0x1234U, 5U, (const uint8_t *)"ACK!!!", 6U, f, sizeof(f));
    parse(&pc_rx, LS_DIR_BOARD, f, n, &s);
    check(ls_open_frame(&pc_rx, LS_DIR_BOARD, &s.v, pt) && (memcmp(pt, "ACK!!!", 6) == 0), "HT-CR-04", "PC açtı");
    check(!ls_open_frame(&kb_rx, LS_DIR_PC, &s.v, pt), "HT-CR-04", "yön ters: kartın çerçevesi PC çerçevesi gibi açılamaz");

    /* HT-CR-02: değiştirilmiş çerçeve (CRC doğrusal düzeltilir: hat gürültüsü değil, kasıtlı değişiklik) */
    {
        const size_t offs[4] = { 3U, 7U, FRAME2_HDR_LEN + 2U, FRAME2_HDR_LEN + 12U + 3U };   // TYPE, SEQ, yük, etiket
        const char *what[4] = { "başlık (TYPE)", "başlık (SEQ)", "yük", "etiket" };
        for (uint8_t i = 0; i < 4U; ++i)
        {
            n = ls_seal_frame(&pc_tx, LS_DIR_PC, 0x03U, 0x1234U, (uint16_t)(200U + i), sensor, 12U, f, sizeof(f));
            flip(f, n, offs[i], 0x01U);
            parse(&kb_rx, LS_DIR_PC, f, n, &s);
            uint32_t af = kb_rx.auth_fail, ctr = kb_rx.ctr;
            check((s.res == FRAME_OK) && !ls_open_frame(&kb_rx, LS_DIR_PC, &s.v, pt) && (kb_rx.auth_fail == af + 1U) && (kb_rx.ctr == ctr),
                  "HT-CR-02", what[i]);
        }
        n = ls_seal_frame(&pc_tx, LS_DIR_PC, 0x03U, 0x1234U, 300U, sensor, 12U, f, sizeof(f));
        f[20] ^= 0x80U;                                 // CRC düzeltilmedi: hat gürültüsü çerçeve katmanında yakalanır
        parse(&kb_rx, LS_DIR_PC, f, n, &s);
        check(s.res == FRAME_ERR_CRC, "HT-CR-02", "gürültü CRC hatası (doğrulamaya gelmez)");
    }

    /* HT-CR-03: tekrar ve eski sayaç */
    {
        n = ls_seal_frame(&pc_tx, LS_DIR_PC, 0x05U, 0x1234U, 400U, sensor, 4U, f, sizeof(f));
        uint8_t keep[FRAME_MAX];
        size_t kn = n;
        memcpy(keep, f, n);
        Parsed first;
        parse(&kb_rx, LS_DIR_PC, keep, kn, &first);
        check(ls_open_frame(&kb_rx, LS_DIR_PC, &first.v, pt), "HT-CR-03", "ilk kez kabul");
        uint32_t rp = kb_rx.replay;
        parse(&kb_rx, LS_DIR_PC, keep, kn, &s);
        check(s.got && !ls_open_frame(&kb_rx, LS_DIR_PC, &s.v, pt) && (kb_rx.replay == rp + 1U), "HT-CR-03", "aynı çerçeve ikinci kez: tekrar");
        n = ls_seal_frame(&pc_tx, LS_DIR_PC, 0x05U, 0x1234U, 401U, sensor, 4U, f, sizeof(f));
        uint8_t later[FRAME_MAX];
        memcpy(later, f, n);
        n = ls_seal_frame(&pc_tx, LS_DIR_PC, 0x05U, 0x1234U, 402U, sensor, 4U, f, sizeof(f));
        parse(&kb_rx, LS_DIR_PC, f, n, &s);
        check(ls_open_frame(&kb_rx, LS_DIR_PC, &s.v, pt), "HT-CR-03", "sayaç atladı (kayıp): kabul");
        parse(&kb_rx, LS_DIR_PC, later, n, &s);
        check(s.got && !ls_open_frame(&kb_rx, LS_DIR_PC, &s.v, pt) && (kb_rx.replay == rp + 2U), "HT-CR-03", "geç gelen eski sayaç: tekrar sayılır");
        uint8_t v1[FRAME_MAX];
        size_t n1 = frame_encode(v1, sizeof(v1), 0x05U, 0x1234U, 403U, sensor, 4U);
        parse(&kb_rx, LS_DIR_PC, v1, n1, &s);
        check((s.res == FRAME_OK) && !ls_open_frame(&kb_rx, LS_DIR_PC, &s.v, pt) && (kb_rx.plain == 1U), "HT-CR-03", "şifresiz (sürüm 1) çerçeve reddedilir");
        first.v.masked = 0U;
        check(!ls_open_frame(&kb_rx, LS_DIR_PC, &first.v, pt) && (kb_rx.plain == 2U), "HT-CR-03", "maskesiz sürüm 2 çerçeve reddedilir (A1)");
        first.v.masked = 1U;
        static LsEnd fresh;
        (void)ls_end_init(&fresh, K);
        parse(&fresh, LS_DIR_PC, keep, kn, &s);
        check(!s.got && !ls_open_frame(&fresh, LS_DIR_PC, &first.v, pt) && (fresh.nokey == 1U), "HT-CR-03", "oturum anahtarı yokken reddedilir");
    }

    /* HT-CR-05: havuz: dört uç, on yeniden anahtarlama: en çok 5 blok (4 oturum + yeniden anahtarda geçici) ve sızıntı yok */
    for (uint8_t i = 0; i < 10U; ++i)
    {
        check(ls_end_rekey(&kb_rx, ks1) && ls_end_rekey(&kb_tx, ks1) && ls_end_rekey(&pc_rx, ks1) && ls_end_rekey(&pc_tx, ks1), "HT-CR-05",
              "yeniden anahtar (iki uç birlikte: sayaçlar 0)");
    }
    check(ls_pool_peak() <= LS_POOL_N, "HT-CR-05", "havuz sınırı");
    {
        void *p[LS_POOL_N + 1U];
        uint8_t got = 0U;
        for (uint8_t i = 0; i <= LS_POOL_N; ++i)
        {
            p[i] = ls_calloc(1U, 280U);
            got = (uint8_t)(got + (p[i] != NULL));
        }
        check(got < LS_POOL_N + 1U, "HT-CR-05", "havuz dolunca NULL (heap'e düşmez)");
        check(ls_calloc(1U, 4096U) == NULL, "HT-CR-05", "blok boyundan büyük istek NULL");
        for (uint8_t i = 0; i <= LS_POOL_N; ++i)
        {
            ls_free(p[i]);
        }
    }

    /* HT-CR-07: çerçeve boyu: 101 B yük 128 B çerçeve, 102 reddedilir */
    {
        uint8_t big[110];
        memset(big, 0x5A, sizeof(big));
        n = ls_seal_frame(&kb_tx, LS_DIR_BOARD, 0x89U, 0x1234U, 9U, big, 101U, f, sizeof(f));
        check(n == 128U, "HT-CR-07", "101 B yük = 128 B çerçeve");
        parse(&pc_rx, LS_DIR_BOARD, f, n, &s);
        check((s.res == FRAME_OK) && ls_open_frame(&pc_rx, LS_DIR_BOARD, &s.v, pt), "HT-CR-07", "128 B çerçeve açıldı");
        check(ls_seal_frame(&kb_tx, LS_DIR_BOARD, 0x89U, 0x1234U, 10U, big, 102U, f, sizeof(f)) == 0U, "HT-CR-07", "102 B yük reddedilir");
    }

    /* HT-CR-08: hat maskesi (A1). Hatta A5 5A yok, ardışık çerçevelerin baştaki baytları farklı; araya çöp, bozuk çerçeve
       ve 22 çerçevelik kayıp girse de alıcı sağlam çerçeveleri bulur (adaylar CTR & 63: kayıp boyu önemsiz). */
    {
        static uint8_t line[4096];
        size_t ln = 0U;
        uint8_t prev0 = 0U;
        uint8_t prev1 = 0U;
        int same = 0;
        int sync_seen = 0;
        uint32_t c0 = pc_tx.ctr;
        for (uint16_t i = 0; i < 80U; ++i)
        {
            n = ls_seal_frame(&pc_tx, LS_DIR_PC, 0x03U, 0x1234U, (uint16_t)(600U + i), sensor, 12U, f, sizeof(f));
            sync_seen |= (f[0] == FRAME_SYNC0) && (f[1] == FRAME_SYNC1);
            same += (i > 0U) && (f[0] == prev0) && (f[1] == prev1);
            prev0 = f[0];
            prev1 = f[1];
            if (i == 5U)
            {
                f[20] ^= 0x10U;                         // gürültü: CRC hatası
            }
            if ((i >= 9U) && (i < 31U))
            {
                continue;                               // kayıp: 22 çerçeve hiç gelmedi
            }
            if (i == 12U)
            {
                line[ln++] = f[0];                      // senkronun ilk baytı tekrar: yanlış aday
            }
            memcpy(&line[ln], f, n);
            ln += n;
            line[ln++] = (uint8_t)(0x3CU + i);          // çerçeveler arası çöp (aday ilk baytı da olabilir)
        }
        check(!sync_seen && (same == 0), "HT-CR-08", "hatta A5 5A görünmez, çerçeve başları her seferinde farklı");
        frame_rx_init(&fr);
        kb_rx.mask_dirty = 1U;
        ls_rx_mask(&kb_rx, LS_DIR_PC, &fr);
        uint32_t ok = 0U;
        size_t pos = 0U;
        while (pos < ln)
        {
            Parsed q;
            size_t step = ((ln - pos) < 7U) ? (ln - pos) : 7U;  // parça parça (UART DMA gibi)
            memset(&q, 0, sizeof(q));
            frame_push(&fr, &line[pos], step, 0U, 0U, sink, &q);
            pos += step;
            if (q.got && (q.res == FRAME_OK) && ls_open_frame(&kb_rx, LS_DIR_PC, &q.v, pt))
            {
                ++ok;
                ls_rx_mask(&kb_rx, LS_DIR_PC, &fr);
            }
        }
        check((ok == 57U) && (kb_rx.ctr == c0 + 80U) && (fr.crc_err == 1U), "HT-CR-08", "57 sağlam çerçeve bulundu (1 bozuk, 22 kayıp)");
    }

    /* HT-CR-09: anahtar yükleme (A2): KEY_SET'in düz yükü alan ucun uzun dönem anahtarını değiştirir; yeni anahtarla gelen
       HELLO bulunur ve doğrulanır, eski anahtarla gelen bulunmaz; HELLO_RSP LsHandoff.mk ile yeni anahtarla gider. */
    {
        uint8_t mk[16];
        FrameView kv;
        memset(&kv, 0, sizeof(kv));
        kv.ver = 1U;
        kv.type = 0x0CU;
        kv.len = 15U;
        kv.payload = K2;
        check(!ls_board_key(&kb_rx, &kv, mk), "HT-CR-09", "15 B yük reddedilir");
        kv.len = 16U;
        check(ls_board_key(&kb_rx, &kv, mk) && (memcmp(mk, K2, 16) == 0), "HT-CR-09", "16 B yük: anahtar değişti");
        n = ls_hello_frame(&bad, 9U, npc, f, sizeof(f));
        parse(&kb_rx, LS_DIR_PC, f, n, &h);
        check(h.got && ls_hello_check(&kb_rx, &h.v, got_npc), "HT-CR-09", "yeni anahtarla HELLO doğrulandı");
        n = ls_hello_frame(&pc_tx, 10U, npc, f, sizeof(f));
        parse(&kb_rx, LS_DIR_PC, f, n, &h);
        check(!h.got, "HT-CR-09", "eski anahtarla HELLO bulunmaz");
        LsHandoff hs;
        ls_board_hello(&kb_rx, mk, npc, nb, &hs);
        n = ls_board_tx(&kb_tx, &hs, 0x81U, 0x1234U, 3U, info, 28U, f, sizeof(f));
        static LsEnd pc2;
        (void)ls_end_init(&pc2, K2);
        parse(&pc2, LS_DIR_BOARD, f, n, &r);
        check(r.got && ls_hello_rsp_check(&pc2, &r.v, npc, got_nb), "HT-CR-09", "HELLO_RSP yeni anahtarla etiketlendi");
        (void)ls_set_master(&kb_rx, K);
        (void)ls_set_master(&kb_tx, K);
    }

    /* HT-CR-10 (H-110): iki adayın maskeli senkronu aynıysa ikisi de bulunur. Çakışan bir oturum anahtarı aranır
       (ks = K, son iki bayt t; oturum başına olasılık ~%3,8), o oturumda 64 sayaç sınıfının her birinden ikişer çerçeve
       araya çöp konarak 7'şer bayt beslenir. Düzeltmeden önce gölgelenen sınıfın iki çerçevesi kayboluyordu. */
    {
        static LsEnd ctx_e, ctx_rx;
        static FrameRx m;
        int found = 0;
        /* Uçlar bir kez kurulur, döngüde yalnız anahtar yenilenir: ls_end_init her çağrıda havuzdan yeni bağlam alır */
        check(ls_end_init(&ctx_e, K) && ls_end_init(&ctx_rx, K), "HT-CR-10", "uçlar");
        for (uint32_t t = 0U; (t < 4096U) && (found == 0); ++t)
        {
            memcpy(col_ks, K, 16);
            col_ks[14] = (uint8_t)(t >> 8);
            col_ks[15] = (uint8_t)t;
            check(ls_end_rekey(&ctx_e, col_ks), "HT-CR-10", "anahtar");
            frame_rx_init(&m);
            ls_rx_mask(&ctx_e, LS_DIR_PC, &m);
            found = first_collision(&m, &col_pair[0], &col_pair[1]);
        }
        check(found, "HT-CR-10", "çakışan adaylı oturum anahtarı bulundu");
        (void)ls_end_rekey(&ctx_e, col_ks);             // gönderen sayaç 0'dan
        col_ln = 0U;
        for (uint16_t i = 0; i < 128U; ++i)
        {
            n = ls_seal_frame(&ctx_e, LS_DIR_PC, 0x03U, 0x1234U, (uint16_t)(1000U + i), sensor, 12U, f, sizeof(f));
            memcpy(&col_line[col_ln], f, n);
            col_ln += n;
            col_line[col_ln++] = (uint8_t)(0x3CU + i);  // çerçeveler arası çöp
        }
        (void)ls_end_rekey(&ctx_rx, col_ks);
        frame_rx_init(&fr);
        ctx_rx.mask_dirty = 1U;
        ls_rx_mask(&ctx_rx, LS_DIR_PC, &fr);
        Counter c = { &ctx_rx, &fr, 0U, 0U };
        for (size_t pos = 0U; pos < col_ln; pos += 7U)
        {
            size_t step = ((col_ln - pos) < 7U) ? (col_ln - pos) : 7U;
            frame_push(&fr, &col_line[pos], step, 0U, 0U, count_sink, &c);
        }
        if (c.opened != 128U)
        {
            fprintf(stderr, "  aday çifti %u-%u, açılan %u, hata %u, CRC %u\n", col_pair[0], col_pair[1], (unsigned)c.opened,
                    (unsigned)c.errors, (unsigned)fr.crc_err);
        }
        check((c.opened == 128U) && (c.errors == 0U) && (fr.crc_err == 0U) && (ctx_rx.ctr == 128U), "HT-CR-10",
              "çakışan adaylı oturumda 128 / 128 çerçeve açıldı, CRC hatası 0");
        mbedtls_gcm_free(&ctx_e.master.gcm);           // havuz bağlamları iade: sonraki testler aynı havuzu kullanır
        mbedtls_gcm_free(&ctx_e.sess.gcm);
        mbedtls_gcm_free(&ctx_rx.master.gcm);
        mbedtls_gcm_free(&ctx_rx.sess.gcm);
    }

    /* HT-CR-11 (H-110): yanlış aday başlık denetimini geçip CRC'de kalırsa aynı konumda sıradaki aday denenir. Aday 8 ile 9
       aynı senkronla başlar; çerçeve 9'un (CTR & 63 = 4). 8'in bloğu başlığı CTR 3'lü geçerli bir başlığa açacak şekilde kurulur:
       gerçekte iki çakışma birden gerektirir, nadirdir ama olabilir. CRC hatası sayılmamalı, çerçeve bulunmalı. */
    {
        static FrameRx m;
        uint8_t body[5] = { 1, 2, 3, 4, 5 };
        uint8_t tag[FRAME2_TAG_LEN];
        uint8_t q[FRAME_MAX];
        memset(tag, 0x77, sizeof(tag));
        frame_rx_init(&m);
        FrameMask *a = &m.mask[LS_MASK_HS];
        FrameMask *b = &m.mask[LS_MASK_HS + 1U];
        for (uint8_t k = 0; k < FRAME_MASK_LEN; ++k)
        {
            b->blk[k] = (uint8_t)(0x37U * k + 0x11U);
        }
        alt_n = frame_encode2(alt_wire, sizeof(alt_wire), 0x03U, 0x1234U, 77U, 4U, body, 5U, tag);
        (void)frame_encode2(q, sizeof(q), 0x03U, 0x1234U, 77U, 3U, body, 5U, tag);
        for (uint8_t k = 0; k < FRAME_MASK_LEN; ++k)
        {
            a->blk[k] = (k < 2U) ? b->blk[k] : ((k < FRAME2_HDR_LEN) ? (uint8_t)(b->blk[k] ^ alt_wire[k] ^ q[k]) : (uint8_t)(b->blk[k] ^ 0x5AU));
            alt_wire[k] ^= b->blk[k];                   // hatta 9'un maskesiyle
        }
        a->ctr_mask = LS_MASK_SESS - 1U;
        a->ctr_val = 3U;
        a->seq7 = FRAME_MASK_ANY;
        a->on = 1U;
        b->ctr_mask = LS_MASK_SESS - 1U;
        b->ctr_val = 4U;
        b->seq7 = FRAME_MASK_ANY;
        b->on = 1U;
        frame_mask_index(&m);
        memcpy(alt_blk[0], a->blk, FRAME_MASK_LEN);
        memcpy(alt_blk[1], b->blk, FRAME_MASK_LEN);
        Parsed p;
        memset(&p, 0, sizeof(p));
        frame_push(&m, alt_wire, alt_n, 0U, 0U, sink, &p);
        check(p.got && (p.res == FRAME_OK) && (p.v.ctr == 4U) && (m.crc_err == 0U) && (memcmp(p.body, body, 5U) == 0), "HT-CR-11",
              "yanlış aday CRC'de kaldı, sıradaki aday çerçeveyi buldu; CRC hatası sayılmadı");
    }

    /* HT-CR-12 (H-110): doğru adayın çerçevesi hatta bozulur, aynı senkronu tutan sıradaki aday da vardır. Sıradaki aday
       denenir, o da tutmaz (başlığı VER'de kalır); gerçek bozulma görünmez olmamalı: tek CRC hatası sayılır. */
    {
        static FrameRx m;
        uint8_t body[5] = { 9, 8, 7, 6, 5 };
        uint8_t tag[FRAME2_TAG_LEN];
        memset(tag, 0x33, sizeof(tag));
        frame_rx_init(&m);
        FrameMask *a = &m.mask[LS_MASK_HS];
        FrameMask *b = &m.mask[LS_MASK_HS + 1U];
        for (uint8_t k = 0; k < FRAME_MASK_LEN; ++k)
        {
            a->blk[k] = (uint8_t)(0x5BU * k + 0x29U);
            b->blk[k] = (k < 2U) ? a->blk[k] : (uint8_t)(a->blk[k] ^ 0xFFU);   // aynı senkron, VER 0xFD açılır
        }
        a->ctr_mask = LS_MASK_SESS - 1U;
        a->ctr_val = 3U;
        a->seq7 = FRAME_MASK_ANY;
        a->on = 1U;
        b->ctr_mask = LS_MASK_SESS - 1U;
        b->ctr_val = 4U;
        b->seq7 = FRAME_MASK_ANY;
        b->on = 1U;
        frame_mask_index(&m);
        bad_n = frame_encode2(bad_wire, sizeof(bad_wire), 0x03U, 0x1234U, 78U, 3U, body, 5U, tag);
        for (uint8_t k = 0; k < FRAME_MASK_LEN; ++k)
        {
            bad_wire[k] ^= a->blk[k];
        }
        bad_wire[20] ^= 0x01U;                          // yükte gürültü
        memcpy(bad_blk[0], a->blk, FRAME_MASK_LEN);
        memcpy(bad_blk[1], b->blk, FRAME_MASK_LEN);
        Parsed p;
        memset(&p, 0, sizeof(p));
        frame_push(&m, bad_wire, bad_n, 0U, 0U, sink, &p);
        check(((p.got == 0) || (p.res != FRAME_OK)) && (m.crc_err == 1U), "HT-CR-12",
              "doğru adayın bozuk çerçevesi: sıradaki aday denendi, tek CRC hatası sayıldı");
    }

    /* HT-CR-06 vektörleri: sabit anahtar ve nonce'larla HELLO, HELLO_RSP, iki yönde birer çerçeve */
    if (argc == 2)
    {
        FILE *o = fopen(argv[1], "w");
        if (o == NULL)
        {
            return 2;
        }
        static LsEnd a, b, c2, d;
        (void)ls_end_init(&a, K);
        (void)ls_end_init(&b, K);
        (void)ls_end_init(&c2, K);
        (void)ls_end_init(&d, K);
        n = ls_hello_frame(&a, 7U, npc, f, sizeof(f));
        put_hex(o, f, n);
        n = ls_hello_rsp_frame(&b, 0x1234U, 1U, npc, nb, info, 28U, f, sizeof(f));
        put_hex(o, f, n);
        ls_session_key(K, npc, nb, ks1);
        put_hex(o, ks1, 16);
        (void)ls_end_rekey(&c2, ks1);
        (void)ls_end_rekey(&d, ks1);
        n = ls_seal_frame(&c2, LS_DIR_PC, 0x03U, 0x1234U, 100U, sensor, 12U, f, sizeof(f));
        put_hex(o, f, n);
        n = ls_seal_frame(&d, LS_DIR_BOARD, 0x87U, 0x1234U, 5U, (const uint8_t *)"ACK!!!", 6U, f, sizeof(f));
        put_hex(o, f, n);
        put_hex(o, col_ks, 16);                         // 5: HT-CR-10 oturum anahtarı
        put_hex(o, col_pair, 2);                        // 6: çakışan aday çifti (i, j)
        put_hex(o, col_line, col_ln);                   // 7: 128 çerçeve + çöp
        put_hex(o, alt_blk[0], FRAME_MASK_LEN);         // 8: HT-CR-11 aday 8 ve 9'un blokları
        put_hex(o, alt_blk[1], FRAME_MASK_LEN);
        put_hex(o, alt_wire, alt_n);                    // 10: hattaki çerçeve
        put_hex(o, bad_blk[0], FRAME_MASK_LEN);         // 11: HT-CR-12 aday 8 ve 9'un blokları
        put_hex(o, bad_blk[1], FRAME_MASK_LEN);
        put_hex(o, bad_wire, bad_n);                    // 13: hatta bozulmuş çerçeve
        fclose(o);
    }
    printf("PASS crypto_test (%u kontrol: NIST GCM vektörleri, el sıkışma, yanlış anahtar, değiştirilmiş çerçeve, tekrar, havuz, boy)\n", checks);
    return 0;
}
