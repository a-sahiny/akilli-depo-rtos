/* Şifreli bağlantı (K-27, 08_Protokol 2.3): AES-128-GCM, mbedTLS (yalnız aes + gcm, App/Vendor/mbedtls).
   Çerçeve sürüm 2: A5 5A | VER=2 TYPE LEN SESSION(2) SEQ(2) CTR(4) | şifreli yük (LEN ≤ 101) | ETİKET(12) | CRC16.
   - Ek doğrulanan veri (AAD): VER..CTR (11 B); başlık okunur kalır ama değiştirilemez.
   - Nonce (12 B): yön ('P' PC → kart, 'K' kart → PC) + 7 sıfır + CTR (BE). CTR her yönde 1'den başlar ve yalnız artar:
     aynı oturum anahtarıyla nonce asla tekrar etmez; alıcı CTR'si sonuncudan büyük olmayan çerçeveyi reddeder (tekrar
     saldırısı).
   - Oturum anahtarı: K_s = AES-128-ECB(K, N_pc(8) || N_kart(8)). N_pc HELLO'da, N_kart HELLO_RSP'de açık gider; ikisi de
     uzun dönem anahtarla GMAC etiketlenir (anahtarı bilmeyen oturum açamaz, yanlış anahtar HELLO_RSP'de anlaşılır).
   - Hat maskesi (A1, 08_Protokol 2.4): çerçevenin ilk 16 baytı (SYNC dahil) maske bloğuyla XOR'lanır. Blok = anahtar
     altında 16 sıfır baytın GCM anahtar akışı, IV = yön + 'M' + 6 sıfır + n. Oturum çerçevesi: oturum anahtarı,
     n = CTR & 63; el sıkışma: uzun dönem anahtar, n = SEQ & 7. Alıcı 72 adayı anahtar değişince bir kez kurar
     (ls_rx_mask); kayıp ne kadar uzun olsa da sonraki çerçeve bulunur. Tekrarı yine sayaç denetimi reddeder. Maskesiz
     sürüm 2 reddedilir.
   - Anahtar yükleme (A2): KEY_SET oturum anahtarıyla gelir; yeni uzun dönem anahtar bir sonraki HELLO'dan geçerlidir.
   Saf modül: zaman ve rastgelelik dışarıdan gelir. Her LsEnd'in tek sahibi bir task'tır (parser alır, tx gönderir);
   mbedTLS bağlamları statik havuzdan (ls_calloc), havuz ls_set_lock ile kilitlenir. Host testi HT-CR-01..07. */
#ifndef LINK_SEC_H
#define LINK_SEC_H

#include "frame.h"
#include "mbedtls/gcm.h"

#include <stddef.h>
#include <stdint.h>

#define LS_KEY_LEN      16U
#define LS_TAG_LEN      12U             // 96 bit: NIST SP 800-38D'nin kısıtsız izin verdiği en kısa etiket
#define LS_NONCE_LEN    8U              // N_pc, N_kart
#define LS_AAD_LEN      11U             // VER TYPE LEN SESSION(2) SEQ(2) CTR(4)
#define LS_DIR_PC       0x50U           // 'P': PC → kart
#define LS_DIR_BOARD    0x4BU           // 'K': kart → PC
#ifndef LS_POOL_N
#define LS_POOL_N       4U              // GCM bağlamı başına bir AES çizelgesi: kart 4 (parser: uzun dönem + oturum, tx: aynı);
#endif                                  // yeniden anahtarlamada önce bırakılır sonra alınır (tepe yine 4). Host testleri büyütür.
#define LS_HELLO_LEN    (3U + LS_NONCE_LEN)         // 'P' sürüm bayrak + N_pc
#define LS_INFO_MAX     40U             // HELLO_RSP bilgi alanı (bugün 28 B)
#define LS_MASK_IV      0x4DU           // 'M': maske IV'sinin ikinci baytı (çerçeve IV'sinde 0)
#define LS_MASK_HS      8U              // el sıkışma adayı: SEQ & 7
#define LS_MASK_SESS    64U             // oturum adayı: CTR & 63

typedef struct
{
    mbedtls_gcm_context gcm;
    uint8_t keyed;
} LsKey;

typedef struct                          // bağlantının bir ucu, bir yön: gönderen ya da alan
{
    LsKey master;                       // uzun dönem anahtar: yalnız HELLO / HELLO_RSP etiketi
    LsKey sess;                         // oturum anahtarı
    uint8_t ready;                      // oturum anahtarı kurulu
    uint32_t ctr;                       // gönderen: son gönderilen sayaç; alan: son kabul edilen sayaç
    uint32_t ok;                        // mühürlenen / açılan çerçeve
    uint32_t auth_fail;                 // etiket tutmadı (değiştirilmiş çerçeve ya da yanlış anahtar)
    uint32_t replay;                    // sayaç geri ya da aynı (tekrar)
    uint32_t nokey;                     // oturum anahtarı yokken gelen / gönderilmek istenen
    uint32_t plain;                     // şifresiz (sürüm 1) ya da maskesiz sürüm 2 çerçeve: reddedildi
    uint8_t mask_dirty;                 // anahtar değişti: alıcının bütün maske adayları yeniden hesaplanır
} LsEnd;

/* Havuz kilidi (iki task aynı anda anahtar kurabilir). NULL: kilit yok (host, tek iş parçacığı). */
void ls_set_lock(void (*lock)(void), void (*unlock)(void));
uint8_t ls_pool_peak(void);                                         // havuzda aynı anda en çok kullanılan blok

int ls_end_init(LsEnd *e, const uint8_t master[LS_KEY_LEN]);       // 1 başarı
void ls_session_key(const uint8_t master[LS_KEY_LEN], const uint8_t npc[LS_NONCE_LEN], const uint8_t nb[LS_NONCE_LEN],
                    uint8_t ks[LS_KEY_LEN]);
int ls_end_rekey(LsEnd *e, const uint8_t ks[LS_KEY_LEN]);          // oturum anahtarı kurulur, sayaç 0; 1 başarı
int ls_set_master(LsEnd *e, const uint8_t master[LS_KEY_LEN]);     // uzun dönem anahtar değişir (A2); 1 başarı
/* Alıcının maske adayları (FrameRx.mask): dir gönderenin yönü. Anahtar değiştiyse (mask_dirty) 8 + 64 blok hesaplanır,
   değilse hiçbir şey yapmaz: her açılan çerçeveden sonra çağrılabilir. */
void ls_rx_mask(LsEnd *e, uint8_t dir, FrameRx *fr);

/* Gönderen: düz yükü mühürleyip sürüm 2 çerçeve yazar (CTR = ++ctr). Dönüş çerçeve boyu; anahtar yoksa, LEN > 101 ya da
   yer yoksa 0. */
size_t ls_seal_frame(LsEnd *e, uint8_t dir, uint8_t type, uint16_t session, uint16_t seq, const uint8_t *pt, uint8_t len,
                     uint8_t *out, size_t cap);
/* Alan: sürüm 2 çerçeveyi doğrular ve açar (pt en az v->len). 1 başarı; 0 ret (sayaçlar artar, pt'ye güvenilmez). */
int ls_open_frame(LsEnd *e, uint8_t dir, const FrameView *v, uint8_t *pt);

/* El sıkışma. PC: HELLO (yük 'P' 1 0 + N_pc, uzun dönem anahtarla etiket). */
size_t ls_hello_frame(LsEnd *e, uint16_t seq, const uint8_t npc[LS_NONCE_LEN], uint8_t *out, size_t cap);
/* Kart: HELLO etiketi doğru mu; 1 ise npc doldurulur. */
int ls_hello_check(LsEnd *e, const FrameView *v, uint8_t npc[LS_NONCE_LEN]);
/* Kart: HELLO_RSP (yük N_kart + bilgi; etiket N_pc'yi de kapsar: cevap bu HELLO'ya aittir). */
size_t ls_hello_rsp_frame(LsEnd *e, uint16_t session, uint16_t seq, const uint8_t npc[LS_NONCE_LEN], const uint8_t nb[LS_NONCE_LEN],
                          const uint8_t *info, uint8_t len, uint8_t *out, size_t cap);
/* PC: HELLO_RSP etiketi doğru mu (yanlış anahtar burada anlaşılır); 1 ise nb doldurulur. */
int ls_hello_rsp_check(LsEnd *e, const FrameView *v, const uint8_t npc[LS_NONCE_LEN], uint8_t nb[LS_NONCE_LEN]);

/* ---------- kart ucu (product.c ve host SIL ctrl_sil.c aynı kodu kullanır) ---------- */

typedef struct                          // alan uçtan gönderen uca yeni oturum (kartta 1 yerlik posta kutusu)
{
    uint8_t npc[LS_NONCE_LEN];
    uint8_t nb[LS_NONCE_LEN];
    uint8_t ks[LS_KEY_LEN];
    uint8_t mk[LS_KEY_LEN];             // HELLO'yu doğrulayan uzun dönem anahtar: HELLO_RSP bununla etiketlenir (A2)
} LsHandoff;

typedef enum
{
    LS_RX_DROP = 0,                     // at (sayacı uçta)
    LS_RX_FRAME,                        // açıldı: out düz görünüm (ver 1, yük pt)
    LS_RX_HELLO                         // doğrulanmış HELLO: npc dolu; ls_board_hello çağrılmalı, out 3 B'lık HELLO
} LsRx;

/* Gelen çerçeveyi düz görünüme çevirir (protocol_route sürüm 1 görünüm bekler). */
LsRx ls_board_open(LsEnd *rx, const FrameView *v, uint8_t *pt, FrameView *out, uint8_t npc[LS_NONCE_LEN]);
/* HELLO sonrası: oturum anahtarı K_s = AES(K, npc || nb), alan uç yeniden anahtarlanır, hs doldurulur. */
void ls_board_hello(LsEnd *rx, const uint8_t master[LS_KEY_LEN], const uint8_t npc[LS_NONCE_LEN], const uint8_t nb[LS_NONCE_LEN],
                    LsHandoff *hs);
/* KEY_SET (A2): açılmış düz görünümün yükü (16 B) master'a yazılır, alan uç yeni anahtarla HELLO bekler. Gönderen uç
   yeni anahtarı bir sonraki HELLO_RSP'de LsHandoff.mk ile alır. 1 kabul; yük boyu yanlışsa 0. */
int ls_board_key(LsEnd *rx, const FrameView *pv, uint8_t master[LS_KEY_LEN]);
/* Giden çerçeve: HELLO_RSP ise (hs gerekli) gönderen uç yeni anahtara geçer ve el sıkışma çerçevesi yazılır; diğerleri
   mühürlenir. Dönüş çerçeve boyu; anahtar yoksa / HELLO_RSP'nin hs'i yoksa 0. */
size_t ls_board_tx(LsEnd *tx, const LsHandoff *hs, uint8_t type, uint16_t session, uint16_t seq, const uint8_t *p, uint8_t len,
                   uint8_t *out, size_t cap);

#endif
