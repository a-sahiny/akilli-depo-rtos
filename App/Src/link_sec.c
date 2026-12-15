/* Şifreli bağlantı (K-27): AES-128-GCM çerçeve mühürleme / açma, el sıkışma ve mbedTLS'in statik bellek havuzu.
   Kart tarafında alan uç (rx) parser_task'ın, gönderen uç (tx) tx_task'ın; havuzu ikisi de kullanır (kilitli). */
#include "link_sec.h"

#include "mbedtls/aes.h"

#include <string.h>

/* ---------- statik bellek havuzu (mbedtls_calloc / mbedtls_free) ---------- */

#define LS_BLOCK        296U            // ≥ sizeof(mbedtls_aes_context) = 280 B (cipher_wrap.c aes_ctx_alloc'un tek isteği)

_Static_assert(sizeof(mbedtls_aes_context) <= LS_BLOCK, "mbedtls_aes_context havuz bloğuna sığmıyor");

static uint64_t pool[LS_POOL_N][LS_BLOCK / 8U];     // 8 B hizalı
static uint8_t used[LS_POOL_N];
static uint8_t peak;
static void (*pool_lock)(void);
static void (*pool_unlock)(void);

void ls_set_lock(void (*lock)(void), void (*unlock)(void))
{
    pool_lock = lock;
    pool_unlock = unlock;
}

uint8_t ls_pool_peak(void)
{
    return peak;
}

static void lock(void)
{
    if (pool_lock != NULL)
    {
        pool_lock();
    }
}

static void unlock(void)
{
    if (pool_unlock != NULL)
    {
        pool_unlock();
    }
}

void *ls_calloc(size_t n, size_t size)
{
    if ((n == 0U) || (size == 0U) || (size > (LS_BLOCK / n)))
    {
        return NULL;                            // istenen boy bloğa sığmıyor (çarpma taşmadan denetlenir)
    }
    void *p = NULL;
    uint8_t inuse = 0U;

    lock();
    for (uint8_t i = 0; i < LS_POOL_N; ++i)
    {
        if ((p == NULL) && (used[i] == 0U))
        {
            used[i] = 1U;
            p = pool[i];
        }
        inuse = (uint8_t)(inuse + used[i]);
    }
    if (inuse > peak)
    {
        peak = inuse;
    }
    unlock();
    if (p != NULL)
    {
        memset(p, 0, n * size);
    }
    return p;                                   // havuz doluysa NULL: mbedTLS MBEDTLS_ERR_CIPHER_ALLOC_FAILED döner
}

void ls_free(void *p)
{
    if (p == NULL)
    {
        return;
    }
    lock();
    for (uint8_t i = 0; i < LS_POOL_N; ++i)
    {
        if (p == (void *)pool[i])
        {
            used[i] = 0U;
        }
    }
    unlock();
}

/* ---------- yardımcılar ---------- */

static int key_set(LsKey *k, const uint8_t key[LS_KEY_LEN])
{
    if (k->keyed == 0U)
    {
        mbedtls_gcm_init(&k->gcm);
    }
    k->keyed = (uint8_t)(mbedtls_gcm_setkey(&k->gcm, MBEDTLS_CIPHER_ID_AES, key, 128U) == 0);
    return k->keyed;
}

static void put16(uint8_t *p, uint16_t v)
{
    p[0] = (uint8_t)(v >> 8);
    p[1] = (uint8_t)v;
}

static void put32(uint8_t *p, uint32_t v)
{
    p[0] = (uint8_t)(v >> 24);
    p[1] = (uint8_t)(v >> 16);
    p[2] = (uint8_t)(v >> 8);
    p[3] = (uint8_t)v;
}

/* AAD: VER TYPE LEN SESSION SEQ CTR (çerçevedeki sırayla). */
static void make_aad(uint8_t aad[LS_AAD_LEN], uint8_t type, uint8_t len, uint16_t session, uint16_t seq, uint32_t ctr)
{
    aad[0] = FRAME_VER2;
    aad[1] = type;
    aad[2] = len;
    put16(&aad[3], session);
    put16(&aad[5], seq);
    put32(&aad[7], ctr);
}

/* Nonce: yön + 7 sıfır + CTR (çerçeve) ya da 'H' / 'R' + N (el sıkışma) + 3 sıfır. */
static void make_iv(uint8_t iv[12], uint8_t dir, uint32_t ctr)
{
    memset(iv, 0, 12U);
    iv[0] = dir;
    put32(&iv[8], ctr);
}

static void make_iv_hs(uint8_t iv[12], uint8_t tag, const uint8_t n[LS_NONCE_LEN])
{
    memset(iv, 0, 12U);
    iv[0] = tag;
    memcpy(&iv[1], n, LS_NONCE_LEN);
}

/* Maske bloğu (A1): k altında 16 sıfır baytın GCM anahtar akışı, IV = yön + 'M' + 6 sıfır + n. IV ikinci baytı ('M')
   yüzünden çerçeve ve el sıkışma IV'leriyle çakışmaz: anahtar akışı tekrar etmez. 1 başarı. */
static int mask_block(LsKey *k, uint8_t dir, uint32_t n, uint8_t blk[FRAME_MASK_LEN])
{
    uint8_t iv[12];
    uint8_t z[FRAME_MASK_LEN] = { 0 };
    uint8_t t[4];                               // etiket kullanılmaz (mbedTLS en az 4 B ister)

    make_iv(iv, dir, n);
    iv[1] = LS_MASK_IV;
    return mbedtls_gcm_crypt_and_tag(&k->gcm, MBEDTLS_GCM_ENCRYPT, FRAME_MASK_LEN, iv, sizeof(iv), NULL, 0U, z, blk, sizeof(t), t) == 0;
}

/* Kodlanmış çerçevenin ilk 16 baytını maskeler; çerçeve boyu (0: çerçeve yok ya da maske hesaplanamadı). */
static size_t mask_out(LsKey *k, uint8_t dir, uint32_t n, uint8_t *out, size_t len)
{
    uint8_t blk[FRAME_MASK_LEN];

    if ((len < FRAME_MASK_LEN) || (mask_block(k, dir, n, blk) == 0))
    {
        return 0U;                              // maskesiz çerçeve hatta çıkmaz
    }
    for (uint8_t i = 0; i < FRAME_MASK_LEN; ++i)
    {
        out[i] ^= blk[i];
    }
    return len;
}

/* ---------- uçlar ---------- */

int ls_end_init(LsEnd *e, const uint8_t master[LS_KEY_LEN])
{
    memset(e, 0, sizeof(*e));
    e->mask_dirty = 1U;
    return key_set(&e->master, master);
}

int ls_set_master(LsEnd *e, const uint8_t master[LS_KEY_LEN])
{
    e->mask_dirty = 1U;                         // el sıkışma adayları yeni anahtarla
    return key_set(&e->master, master);
}

_Static_assert(LS_MASK_HS + LS_MASK_SESS == FRAME_MASK_N, "maske adayı sayısı");

void ls_rx_mask(LsEnd *e, uint8_t dir, FrameRx *fr)
{
    if (e->mask_dirty == 0U)
    {
        return;
    }
    for (uint8_t i = 0; i < LS_MASK_HS; ++i)
    {
        FrameMask *m = &fr->mask[i];
        m->ctr_mask = UINT32_MAX;               // el sıkışmanın CTR'si 0
        m->ctr_val = 0U;
        m->seq7 = i;
        m->on = (uint8_t)mask_block(&e->master, dir, i, m->blk);
    }
    for (uint8_t i = 0; i < LS_MASK_SESS; ++i)
    {
        FrameMask *m = &fr->mask[LS_MASK_HS + i];
        m->ctr_mask = LS_MASK_SESS - 1U;
        m->ctr_val = i;
        m->seq7 = FRAME_MASK_ANY;
        m->on = (uint8_t)((e->ready != 0U) && (mask_block(&e->sess, dir, i, m->blk) != 0));
    }
    frame_mask_index(fr);
    e->mask_dirty = 0U;
}

void ls_session_key(const uint8_t master[LS_KEY_LEN], const uint8_t npc[LS_NONCE_LEN], const uint8_t nb[LS_NONCE_LEN],
                    uint8_t ks[LS_KEY_LEN])
{
    uint8_t in[16];
    mbedtls_aes_context a;

    memcpy(in, npc, LS_NONCE_LEN);
    memcpy(&in[LS_NONCE_LEN], nb, LS_NONCE_LEN);
    mbedtls_aes_init(&a);                       // yığında 280 B; heap yok
    (void)mbedtls_aes_setkey_enc(&a, master, 128U);
    (void)mbedtls_aes_crypt_ecb(&a, MBEDTLS_AES_ENCRYPT, in, ks);
    mbedtls_aes_free(&a);                       // anahtar çizelgesi silinir
}

int ls_end_rekey(LsEnd *e, const uint8_t ks[LS_KEY_LEN])
{
    e->ctr = 0U;
    e->mask_dirty = 1U;
    e->ready = (uint8_t)key_set(&e->sess, ks);
    return e->ready;
}

size_t ls_seal_frame(LsEnd *e, uint8_t dir, uint8_t type, uint16_t session, uint16_t seq, const uint8_t *pt, uint8_t len,
                     uint8_t *out, size_t cap)
{
    if (e->ready == 0U)
    {
        ++e->nokey;
        return 0U;
    }
    if ((len > FRAME2_LEN_MAX) || (cap < (FRAME2_HDR_LEN + (size_t)len + LS_TAG_LEN + FRAME_CRC_LEN)) || (e->ctr == UINT32_MAX))
    {
        return 0U;                              // sayaç tükendi: yeni HELLO gerekir (2^32 / 20 çerçeve/s ≈ 6,8 yıl; pratikte olmaz)
    }
    uint32_t ctr = e->ctr + 1U;
    uint8_t aad[LS_AAD_LEN];
    uint8_t iv[12];
    uint8_t ct[FRAME2_LEN_MAX];
    uint8_t tag[LS_TAG_LEN];

    make_aad(aad, type, len, session, seq, ctr);
    make_iv(iv, dir, ctr);
    if (mbedtls_gcm_crypt_and_tag(&e->sess.gcm, MBEDTLS_GCM_ENCRYPT, len, iv, sizeof(iv), aad, LS_AAD_LEN, pt, ct, LS_TAG_LEN, tag) != 0)
    {
        return 0U;
    }
    e->ctr = ctr;
    ++e->ok;
    return mask_out(&e->sess, dir, ctr & (LS_MASK_SESS - 1U), out, frame_encode2(out, cap, type, session, seq, ctr, ct, len, tag));
}

int ls_open_frame(LsEnd *e, uint8_t dir, const FrameView *v, uint8_t *pt)
{
    if ((v->ver != FRAME_VER2) || (v->masked == 0U))
    {
        ++e->plain;
        return 0;
    }
    if (e->ready == 0U)
    {
        ++e->nokey;
        return 0;
    }
    if (v->ctr <= e->ctr)
    {
        ++e->replay;                            // aynı ya da eski sayaç: tekrar edilen çerçeve
        return 0;
    }
    uint8_t aad[LS_AAD_LEN];
    uint8_t iv[12];

    make_aad(aad, v->type, v->len, v->session, v->seq, v->ctr);
    make_iv(iv, dir, v->ctr);
    if (mbedtls_gcm_auth_decrypt(&e->sess.gcm, v->len, iv, sizeof(iv), aad, LS_AAD_LEN, v->tag, LS_TAG_LEN, v->payload, pt) != 0)
    {
        ++e->auth_fail;
        return 0;
    }
    e->ctr = v->ctr;                            // yalnız doğrulanmış çerçeve sayacı ilerletir
    ++e->ok;
    return 1;
}

/* El sıkışma etiketi: GMAC (boş düz metin), AAD = başlık + ek (N_pc) + yük. */
static int hs_tag(LsEnd *e, const uint8_t iv[12], const uint8_t aad_hdr[LS_AAD_LEN], const uint8_t *extra, uint8_t extra_len,
                  const uint8_t *body, uint8_t len, uint8_t tag[LS_TAG_LEN])
{
    uint8_t aad[LS_AAD_LEN + LS_NONCE_LEN + FRAME2_LEN_MAX];

    memcpy(aad, aad_hdr, LS_AAD_LEN);
    if (extra_len != 0U)
    {
        memcpy(&aad[LS_AAD_LEN], extra, extra_len);
    }
    memcpy(&aad[LS_AAD_LEN + extra_len], body, len);
    return mbedtls_gcm_crypt_and_tag(&e->master.gcm, MBEDTLS_GCM_ENCRYPT, 0U, iv, 12U, aad, (size_t)LS_AAD_LEN + extra_len + len,
                                     NULL, NULL, LS_TAG_LEN, tag) == 0;
}

/* Sabit zamanlı karşılaştırma: etiket baytları erken çıkmadan karşılaştırılır. */
static int tag_equal(const uint8_t *a, const uint8_t *b)
{
    uint8_t d = 0U;

    for (uint8_t i = 0; i < LS_TAG_LEN; ++i)
    {
        d = (uint8_t)(d | (a[i] ^ b[i]));
    }
    return d == 0U;
}

size_t ls_hello_frame(LsEnd *e, uint16_t seq, const uint8_t npc[LS_NONCE_LEN], uint8_t *out, size_t cap)
{
    uint8_t body[LS_HELLO_LEN] = { 0x50U, 1U, 0U };     // 'P', iç protokol sürümü 1, bayrak
    uint8_t aad[LS_AAD_LEN];
    uint8_t iv[12];
    uint8_t tag[LS_TAG_LEN];

    memcpy(&body[3], npc, LS_NONCE_LEN);
    make_aad(aad, 0x01U, LS_HELLO_LEN, 0U, seq, 0U);
    make_iv_hs(iv, 'H', npc);
    if (!hs_tag(e, iv, aad, NULL, 0U, body, LS_HELLO_LEN, tag))
    {
        return 0U;
    }
    return mask_out(&e->master, LS_DIR_PC, seq & 7U, out, frame_encode2(out, cap, 0x01U, 0U, seq, 0U, body, LS_HELLO_LEN, tag));
}

int ls_hello_check(LsEnd *e, const FrameView *v, uint8_t npc[LS_NONCE_LEN])
{
    if ((v->ver != FRAME_VER2) || (v->masked == 0U) || (v->type != 0x01U) || (v->len != LS_HELLO_LEN) || (v->ctr != 0U))
    {
        ++e->auth_fail;
        return 0;
    }
    uint8_t aad[LS_AAD_LEN];
    uint8_t iv[12];
    uint8_t tag[LS_TAG_LEN];

    make_aad(aad, v->type, v->len, v->session, v->seq, 0U);
    make_iv_hs(iv, 'H', &v->payload[3]);
    if (!hs_tag(e, iv, aad, NULL, 0U, v->payload, v->len, tag) || !tag_equal(tag, v->tag))
    {
        ++e->auth_fail;                         // anahtarı bilmeyen HELLO: oturum açılmaz
        return 0;
    }
    memcpy(npc, &v->payload[3], LS_NONCE_LEN);
    return 1;
}

size_t ls_hello_rsp_frame(LsEnd *e, uint16_t session, uint16_t seq, const uint8_t npc[LS_NONCE_LEN], const uint8_t nb[LS_NONCE_LEN],
                          const uint8_t *info, uint8_t len, uint8_t *out, size_t cap)
{
    if (len > LS_INFO_MAX)
    {
        return 0U;
    }
    uint8_t body[LS_NONCE_LEN + LS_INFO_MAX];
    uint8_t aad[LS_AAD_LEN];
    uint8_t iv[12];
    uint8_t tag[LS_TAG_LEN];
    uint8_t n = (uint8_t)(LS_NONCE_LEN + len);

    memcpy(body, nb, LS_NONCE_LEN);
    memcpy(&body[LS_NONCE_LEN], info, len);
    make_aad(aad, 0x81U, n, session, seq, 0U);
    make_iv_hs(iv, 'R', nb);
    if (!hs_tag(e, iv, aad, npc, LS_NONCE_LEN, body, n, tag))
    {
        return 0U;
    }
    return mask_out(&e->master, LS_DIR_BOARD, seq & 7U, out, frame_encode2(out, cap, 0x81U, session, seq, 0U, body, n, tag));
}

int ls_hello_rsp_check(LsEnd *e, const FrameView *v, const uint8_t npc[LS_NONCE_LEN], uint8_t nb[LS_NONCE_LEN])
{
    if ((v->ver != FRAME_VER2) || (v->masked == 0U) || (v->type != 0x81U) || (v->len < LS_NONCE_LEN) || (v->ctr != 0U))
    {
        ++e->auth_fail;
        return 0;
    }
    uint8_t aad[LS_AAD_LEN];
    uint8_t iv[12];
    uint8_t tag[LS_TAG_LEN];

    make_aad(aad, v->type, v->len, v->session, v->seq, 0U);
    make_iv_hs(iv, 'R', v->payload);
    if (!hs_tag(e, iv, aad, npc, LS_NONCE_LEN, v->payload, v->len, tag) || !tag_equal(tag, v->tag))
    {
        ++e->auth_fail;                         // yanlış anahtar ya da başka bir HELLO'nun cevabı
        return 0;
    }
    memcpy(nb, v->payload, LS_NONCE_LEN);
    return 1;
}

/* ---------- kart ucu ---------- */

LsRx ls_board_open(LsEnd *rx, const FrameView *v, uint8_t *pt, FrameView *out, uint8_t npc[LS_NONCE_LEN])
{
    if ((v->ver == FRAME_VER2) && (v->type == 0x01U))
    {
        if (ls_hello_check(rx, v, npc) == 0)
        {
            return LS_RX_DROP;
        }
        *out = *v;
        out->ver = 0x01U;                       // iç protokol sürümü (protocol.c PROTO_VER)
        out->len = 3U;                          // 'P' sürüm bayrak; N_pc bağlantı katmanında kalır
        out->tag = NULL;
        return LS_RX_HELLO;
    }
    if (ls_open_frame(rx, LS_DIR_PC, v, pt) == 0)
    {
        return LS_RX_DROP;
    }
    *out = *v;
    out->ver = 0x01U;
    out->payload = pt;
    out->tag = NULL;
    return LS_RX_FRAME;
}

void ls_board_hello(LsEnd *rx, const uint8_t master[LS_KEY_LEN], const uint8_t npc[LS_NONCE_LEN], const uint8_t nb[LS_NONCE_LEN],
                    LsHandoff *hs)
{
    memcpy(hs->npc, npc, LS_NONCE_LEN);
    memcpy(hs->nb, nb, LS_NONCE_LEN);
    memcpy(hs->mk, master, LS_KEY_LEN);
    ls_session_key(master, npc, nb, hs->ks);
    (void)ls_end_rekey(rx, hs->ks);            // PC'nin bundan sonraki çerçeveleri yeni anahtarla (CTR 1'den)
}

int ls_board_key(LsEnd *rx, const FrameView *pv, uint8_t master[LS_KEY_LEN])
{
    if (pv->len != LS_KEY_LEN)
    {
        return 0;
    }
    memcpy(master, pv->payload, LS_KEY_LEN);
    return ls_set_master(rx, master);
}

size_t ls_board_tx(LsEnd *tx, const LsHandoff *hs, uint8_t type, uint16_t session, uint16_t seq, const uint8_t *p, uint8_t len,
                   uint8_t *out, size_t cap)
{
    if (type == 0x81U)
    {
        if (hs == NULL)
        {
            ++tx->nokey;
            return 0U;
        }
        (void)ls_set_master(tx, hs->mk);        // A2: anahtar KEY_SET'le değiştiyse HELLO_RSP yenisiyle
        (void)ls_end_rekey(tx, hs->ks);         // HELLO_RSP'den sonraki her çerçeve yeni anahtarla
        return ls_hello_rsp_frame(tx, session, seq, hs->npc, hs->nb, p, len, out, cap);
    }
    return ls_seal_frame(tx, LS_DIR_BOARD, type, session, seq, p, len, out, cap);
}
