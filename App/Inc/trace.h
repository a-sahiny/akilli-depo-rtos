/* İz halkası (A-16): görevlerin karar ve olay kayıtları 512'lik halkada; tx_task tur başına en çok 2 × 7 kaydı TRACE
   çerçevesiyle PC'ye aktarır. Dolunca en eski ezilir ve sayılır. ISR'dan çağrılmaz (ISR sayaç tutar). Kayıt ve alma
   statik mutex'le (TRACE_LOCK, A18): bekleme sınırlı, alınamazsa kayıt düşer ve sayılır; host testinde kilit boştur.
   Host testi HT-TR. */
#ifndef TRACE_H
#define TRACE_H

#include <stddef.h>
#include <stdint.h>

#ifndef TRACE_N
#define TRACE_N         512U            // 512 × 16 B = 8 KB (SRAM1); 2'nin kuvveti: indeks maskeyle
#endif
#define TRACE_TAKE_MAX  7U              // TRACE çerçevesi: 1 + 7 × 14 = 99 B ≤ 101 (şifreli çerçeve, K-27)
#define TRACE_REC_LEN   14U             // kablodaki kayıt boyu (08_Protokol 4.2 TRACE)

#ifndef TRACE_LOCK
#if defined(__arm__)                    // kart: çok yazarlı halka (ctrl, parser, supervisor) statik mutex'le (product.c, A18)
int trace_lock(void);                   // 1: alındı; 0: sınırlı bekleme doldu (sayılır)
void trace_unlock(void);
#define TRACE_LOCK()    trace_lock()
#define TRACE_UNLOCK()  trace_unlock()
#else                                   // host testi: tek iş parçacığı, kilit boş
#define TRACE_LOCK()    1
#define TRACE_UNLOCK()
#endif
#endif

typedef enum                            // olay kataloğu (07_Algoritmalar A-16)
{
    TE_BOOT = 1, TE_HELLO, TE_SYNC_REQ, TE_SYNC_PART, TE_SYNC_DONE, TE_SYNC_TIMEOUT, TE_MODE, TE_GRANT, TE_GRANT_RESEND,
    TE_ENTER_LANE, TE_ENTER_NODE, TE_ENTER_SAFETY, TE_RELEASE, TE_JOB_NEW, TE_JOB_ASSIGN, TE_JOB_DONE, TE_ROUTE, TE_REPLAN,
    TE_DEADLOCK, TE_BACKOFF, TE_PULL_OVER, TE_UNKNOWN, TE_RECOVERED, TE_QUARANTINE, TE_STOP, TE_RESUME, TE_VIOLATION,
    TE_NACK, TE_DUP, TE_QUAKE, TE_SPEED, TE_OBSTACLE, TE_CLEARED, TE_RESTOCKED, TE_STALL, TE_SAFE, TE_RECOVERY_REQ,
    TE_DEGRADED, TE_FAULT, TE_INJECT, TE_CONFIG_FLEET, TE_ROBOT_FAULT, TE_HANDOVER, TE_MOVE, TE_GOTO
} TraceEvent;

typedef enum
{
    TA_ISR_RX = 1, TA_PARSER, TA_CTRL, TA_TX, TA_IMU, TA_DISPLAY, TA_SUPERVISOR
} TraceActor;

typedef struct
{
    uint32_t t_ms;
    uint16_t seq;                       // ilgili PC komutunun SEQ'i (yoksa 0)
    uint8_t actor;
    uint8_t event;
    uint8_t robot;
    uint8_t res;
    uint8_t result;
    uint8_t arg[3];                     // 24 bit, büyük endian
} TraceRec;

typedef struct
{
    TraceRec rec[TRACE_N];
    uint32_t head;                      // yazılan toplam (trace_written)
    uint32_t tail;                      // alınabilecek en eski
    uint32_t sent;                      // tx'e verilen
    uint32_t lost;                      // ezilen (en eski)
} TraceRing;

void trace_init(TraceRing *t);
void trace_put(TraceRing *t, uint32_t t_ms, uint16_t seq, uint8_t actor, uint8_t event, uint8_t robot, uint8_t res,
               uint8_t result, uint32_t arg);
uint8_t trace_take(TraceRing *t, TraceRec out[TRACE_TAKE_MAX]);                // en çok 7; dönüş alınan sayı
size_t trace_encode(const TraceRec *r, uint8_t k, uint8_t *out, size_t cap);   // TRACE yükü: K + K × 14 B; yer yoksa 0
uint32_t trace_pending(const TraceRing *t);

#endif
