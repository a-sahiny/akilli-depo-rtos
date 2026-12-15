/* Tekrar algılama (A-04): son 32 güvenilir komutun (SEQ, tip, parmak izi, cevap) kaydı. Aynı SEQ + aynı parmak izi →
   önceki cevap yeniden gönderilir, ikinci yan etki yok; aynı SEQ + farklı içerik → NACK SEQ_CONFLICT. Saf modül, tek
   yazar ctrl_task. JS eşi tools/html/19_algo/common/proto.js; host testi HT-DD. */
#ifndef DEDUP_H
#define DEDUP_H

#include <stdint.h>

#define DEDUP_N     32U                 // pencere: en kötü ~30 güvenilir komut/s → ≥ 1 s > PC tekrar penceresi 450 ms

typedef enum
{
    DD_NEW = 0,
    DD_REPLAY,                          // önceki cevap aynen (ACK APPLIED ise ACK DUPLICATE)
    DD_CONFLICT                         // aynı SEQ, farklı tip ya da yük
} DedupResult;

typedef struct
{
    uint16_t seq;
    uint8_t type;
    uint8_t used;
    uint16_t fp;                        // CRC16(TYPE + yük)
    uint8_t nack;                       // 0: cevap ACK, 1: NACK
    uint8_t code;                       // ACK result ya da NACK reason
    uint16_t info;                      // ACK info
} DedupEntry;

typedef struct
{
    DedupEntry e[DEDUP_N];
    uint8_t head;                       // bir sonraki yazılacak (en eski) kayıt
    uint32_t replays;
    uint32_t conflicts;
} Dedup;

void dedup_init(Dedup *d);                                  // boş; yeni oturumda da çağrılır
/* En yeniden en eskiye arar; REPLAY'de *hit önceki cevabı gösterir. */
DedupResult dedup_check(Dedup *d, uint16_t seq, uint8_t type, uint16_t fp, const DedupEntry **hit);
void dedup_store(Dedup *d, uint16_t seq, uint8_t type, uint16_t fp, uint8_t nack, uint8_t code, uint16_t info);

#endif
