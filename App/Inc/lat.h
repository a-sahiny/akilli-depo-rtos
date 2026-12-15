/* Gecikme ölçümü (A-17): UART ISR her boşaltmada {rx_total, t_us} damgası verir (rx_ts_q). Parser bir çerçevenin son
   baytının akıştaki sırasını (consumed_total) damgalarla eşler: o baytı boşaltan ISR anı t_rx_us. Ctrl karar mesajını
   kuyruğa koyduğu an d = t_us − t_rx_us örneği LatRing'e yazılır; tx LAT çerçevesiyle gönderir. Saf; host testi HT-LT. */
#ifndef LAT_H
#define LAT_H

#include <stdint.h>

#define LAT_INVALID     0xFFFFFFFFU
#define LAT_STAMP_N     16U             // parser'ın elinde bekleyen damga (rx_ts_q'dan alınmış, henüz eşlenmemiş)
#define LAT_N           64U             // örnek halkası
#define LAT_TAKE_MAX    24U             // LAT çerçevesi: 2 + 24 × 4 = 98 B ≤ 101 (şifreli çerçeve, K-27)

typedef enum
{
    LK_FRAME_TO_DECISION = 1,           // SENSOR / EVENT / JOB'un ilk ürettiği mesaj
    LK_STOP_PATH,                       // STOP_REQ → STOP kuyrukta
    LK_RX_TO_PARSE                      // son bayt ISR'ı → parser çerçeveyi bitirdi
} LatKind;

typedef struct
{
    uint32_t total;                     // bu boşaltmadan sonraki toplam bayt (ISR rx_total)
    uint32_t t_us;                      // boşaltma anı (TIM2 serbest sayaç)
} RxStamp;

typedef struct
{
    RxStamp s[LAT_STAMP_N];
    uint8_t n;
    uint32_t dropped;                   // yer yokken gelen damga (eşleme o çerçevede geçersiz olur)
} StampQ;

typedef struct
{
    uint32_t d[LAT_N];
    uint8_t kind[LAT_N];
    uint32_t head;                      // yazılan toplam
    uint32_t tail;
    uint32_t lost;                      // alınmadan ezilen örnek
} LatRing;

void lat_stamp_push(StampQ *q, uint32_t total, uint32_t t_us);         // rx_ts_q'dan alınan damga
uint32_t lat_match(StampQ *q, uint32_t last_byte_total);                 // t_rx_us ya da LAT_INVALID
void lat_init(LatRing *r);
void lat_put(LatRing *r, uint8_t kind, uint32_t d_us);
uint8_t lat_take(LatRing *r, uint8_t kind, uint32_t out[LAT_TAKE_MAX]);  // en eski örneklerden bu türden en çok 24
uint8_t lat_next_kind(const LatRing *r);                                // sıradaki örneğin türü, boşsa 0

#endif
