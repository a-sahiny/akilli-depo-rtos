/* Çerçeve katmanı (07 A-02, 08_Protokol 2): bayt akışından A5 5A çerçevelerini çıkarır ve çerçeve kodlar.
   Saf modül: RTOS'a ve HAL'e dokunmaz. FrameRx'in tek yazarı parser_task; frame_encode'u tx_task çağırır. */
#ifndef FRAME_H
#define FRAME_H

#include <stddef.h>
#include <stdint.h>

#define FRAME_SYNC0    0xA5U
#define FRAME_SYNC1    0x5AU
#define FRAME_VER      0x01U
#define FRAME_HDR_LEN  9U       // SYNC(2) VER TYPE LEN SESSION(2) SEQ(2)
#define FRAME_CRC_LEN  2U
#define FRAME_LEN_MAX  117U     // 128 - 9 - 2: şartnamenin 128 B çerçeve sınırından
#define FRAME_MAX      128U     // FRAME_HDR_LEN + FRAME_LEN_MAX + FRAME_CRC_LEN
#define FRAME_IDLE_MS  20U      // yarım çerçevede bundan uzun sessizlik: çerçeve atılır (08_Protokol)

/* Sürüm 2: şifreli zarf (K-27, link_sec.h). Başlık 4 B sayaçla 13 B, yükten sonra 12 B GCM etiketi; CRC VER'den etiketin
   sonuna kadar. Toplam yine en çok 128 B: 13 + 101 + 12 + 2. */
#define FRAME_VER2      0x02U
#define FRAME2_HDR_LEN  13U     // SYNC(2) VER TYPE LEN SESSION(2) SEQ(2) CTR(4)
#define FRAME2_TAG_LEN  12U
#define FRAME2_LEN_MAX  101U    // 128 - 13 - 12 - 2

/* Hat maskesi (A1, 08_Protokol 2.4): sürüm 2 çerçevenin ilk 16 baytı (SYNC dahil) anahtardan türeyen blokla XOR'lanır;
   hatta sabit senkron ve okunur başlık görünmez. Alıcı olası blokları (aday) önceden bilir, bayt çiftini adayların
   maskeli senkronuyla karşılaştırır; ilk bayt bit haritasıyla elenir (aday döngüsü yalnız olası başlangıçta).
   İki adayın maskeli senkronu aynı olabilir (72 aday, oturum başına ~%3,8): tutan aday başlıkta ya da CRC'de kalırsa aynı
   konumda senkronu tutan sıradaki aday denenir (H-110); yalnız sonuncusu da kalırsa bir bayt ilerlenir.
   Adayları bağlantı katmanı doldurur (link_sec.c ls_rx_mask) ve frame_mask_index'i çağırır; aday yoksa (bring-up,
   sürüm 1) eski A5 5A araması aynen çalışır. */
#define FRAME_MASK_LEN  16U
#define FRAME_MASK_N    72U     // 8 el sıkışma (SEQ & 7) + 64 oturum (CTR & 63): kayıp ne kadar uzun olsa da bulunur
#define FRAME_MASK_ANY  0xFFU   // aday SEQ'e bakmaz (oturum çerçevesi)
#define FRAME_CAND_PLAIN 0xFEU  // çerçeve maskesiz A5 5A ile başladı
#define FRAME_CAND_NONE  0xFFU

typedef enum
{
    FRAME_OK = 0,               // CRC tuttu; görünüm tam çerçeveyi gösterir
    FRAME_ERR_LEN,              // LEN > 117: yük kopyalanmadan reddedildi
    FRAME_ERR_CRC               // CRC tutmadı
} FrameResult;

/* Çözülmüş başlık. payload FrameRx.buf içini gösterir: yalnız sink çağrısı süresince geçerli,
   saklanacaksa sink içinde kopyalanır. Hatalı çerçevede payload NULL, alanlar güvenilmez. */
typedef struct
{
    uint8_t ver;
    uint8_t type;
    uint8_t len;
    uint16_t session;
    uint16_t seq;
    uint32_t ctr;               // sürüm 2: gönderenin sayacı (sürüm 1'de 0)
    uint8_t masked;             // çerçeve hatta maskeliydi (A1)
    const uint8_t *payload;
    const uint8_t *tag;         // sürüm 2: 12 B GCM etiketi (sürüm 1'de NULL)
} FrameView;

/* Her tam çerçeve ve her çerçeve hatası için çağrılır; içinden frame_push/frame_tick çağrılmaz. */
typedef void (*FrameSink)(void *ctx, const FrameView *view, FrameResult result);

typedef struct                  // bir aday: beklenen çerçevenin maske bloğu
{
    uint8_t blk[FRAME_MASK_LEN];
    uint32_t ctr_mask;          // başlıktaki CTR & ctr_mask == ctr_val olmalı (el sıkışma: tam 0; oturum: CTR & 63)
    uint32_t ctr_val;
    uint8_t seq7;               // beklenen SEQ & 7 (el sıkışma) ya da FRAME_MASK_ANY
    uint8_t on;                 // aday dolu
} FrameMask;

typedef struct
{
    uint8_t state;
    uint8_t buf[FRAME_MAX];     // yapılan çerçeve; LEN kopyalamadan önce denetlendiği için taşmaz
    size_t n;                   // buf'taki bayt sayısı
    uint16_t crc;               // VER'den itibaren artımlı CRC
    uint32_t last_ms;           // son baytın geldiği an (ms)
    uint32_t epoch;             // çerçeve başladığında UART kayıp dönemi
    uint8_t hlen;               // bu çerçevenin başlık boyu (VER okununca: 9 ya da 13)
    uint8_t tlen;               // yükten sonraki etiket boyu (0 ya da 12)
    uint8_t cand;               // bu çerçevenin adayı: FrameMask dizini ya da FRAME_CAND_PLAIN
    uint8_t cand_from;          // senkron aramasının başladığı aday: aynı konumda sıradaki aday denenirken > 0 (H-110)
    uint8_t crc_held;           // CRC'de kalan maskeli çerçeve için sıradaki aday deneniyor: zincir sağlam çerçeveyle
                                // bitmezse tek CRC hatası sayılır (gerçek bozulma görünmez olmasın)
    FrameMask mask[FRAME_MASK_N];   // yazarı bağlantı katmanı (parser_task içinde, sink çağrısında ya da arasında)
    uint8_t first[32];          // bit haritası: adayların maskeli ilk senkron baytları (frame_mask_index)
    uint8_t rep[FRAME_MAX];     // hata sonrası yeniden beslenecek baytlar: buf[1..n), sıradaki aday denenecekse buf[0..n)
    size_t rep_n;
    size_t rep_i;

    /* Sayaçlar (tek yazar parser_task) */
    uint32_t frames_ok;
    uint32_t crc_err;
    uint32_t len_err;
    uint32_t frame_timeouts;    // yarım çerçeve FRAME_IDLE_MS sessizlikle atıldı
    uint32_t frame_loss_drop;   // yarım çerçeve UART kaybı (dönem değişimi) yüzünden atıldı
    uint32_t junk_bytes;        // senkron ararken atlanan bayt (yeniden beslenenler dahil)
    uint32_t resyncs;           // LEN/CRC hatasından sonra yeniden senkron arama sayısı
    uint32_t mask_miss;         // maskeli senkron tuttu ama başlık (ya da aynı senkronda başka aday varken CRC) adayla
                                // uyuşmadı: rastgele bayt çifti ya da çakışan aday; sessizce sıradakine geçildi
} FrameRx;

void frame_rx_init(FrameRx *fr);                                            // durum HUNT, sayaçlar 0, aday yok
void frame_push(FrameRx *fr, const uint8_t *data, size_t len, uint32_t now,
                uint32_t loss_epoch, FrameSink sink, void *ctx);            // baytları işler, sonuçları sink'e verir
void frame_tick(FrameRx *fr, uint32_t now, uint32_t loss_epoch);           // sessizlik ve kayıp dönemi denetimi
void frame_mask_index(FrameRx *fr);                                         // adaylar değişince ilk bayt haritası
size_t frame_encode(uint8_t *out, size_t cap, uint8_t type, uint16_t session, uint16_t seq,
                    const uint8_t *payload, uint8_t len);                   // çerçeve boyu; LEN > 117 ya da yer yoksa 0
/* Sürüm 2 çerçeve: gövde (şifreli yük ya da el sıkışmanın açık yükü) ve etiket hazır gelir; çerçeve boyu, LEN > 101 ya da
   yer yoksa 0. */
size_t frame_encode2(uint8_t *out, size_t cap, uint8_t type, uint16_t session, uint16_t seq, uint32_t ctr,
                     const uint8_t *body, uint8_t len, const uint8_t tag[FRAME2_TAG_LEN]);

#endif
