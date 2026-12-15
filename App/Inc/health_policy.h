/* Sağlık politikası (A-19, 09_Watchdog 7.4-7.5): denetlenen task başına kalp atışı ve ilerleme yaşından besleme /
   toparlanma isteği / bekleme / durdurma kararı; sınıflara göre birleştirme. Saf modül, tek çağıran supervisor_task.
   Hafta 8 health_step gövdesinin uyarlaması (sınırlar parametre). JS eşi common/health.js; host testi HT-HP, HT-HC. */
#ifndef HEALTH_POLICY_H
#define HEALTH_POLICY_H

#include <stdbool.h>
#include <stdint.h>

#define T_SUP_MS            100U        // supervisor periyodu
#define HB_LIMIT_MS         600U        // kalp atışı yaşı sınırı (dahil); en uzun bloklanma ≤ 50 ms → 12 kat pay
#define PROGRESS_LIMIT_MS   600U        // ilerleme yaşı sınırı (dahil)
#define TX_PROGRESS_MS      5000U       // TX: 3 s tıkanma SAFE ile karşılanır, reset değil (5000 > 3000 + %66)
#define RECOVERY_LIMIT_MS   500U        // toparlanma penceresi: bu sürede besleme yok
#define MAX_RECOVERIES      2U          // task başına, açılıştan beri
#define T_IWDG_MIN_MS       1362U       // LSI 47 kHz, /64, 1000 sayım

/* A17 açlık denetimi (kademeli; başlangıç değerleri, kartta ölçülüp ayarlanacak): supervisor 1 s'lik pencerede
   ctrl'nin kaçan periyotlarını ve IDLE task'ının CPU payını verir. */
#define SV_WIN_MS           1000U       // pencere
#define SV_CTRL_MISS        3U          // pencerede bu kadar kaçan ctrl periyodu: ilerlemiyor (toparlanma merdiveni)
#define SV_IDLE_MIN_PM      50U         // IDLE payı binde 50'nin (%5) altı: düşük pencere
#define SV_LOW_WINS         3U          // art arda düşük pencere: SAFE, yeni iş yok
#define SV_FAULT_MS         10000U      // açlık SAFE'i bu kadar sürerse: REASON_STARVATION, besleme biter

/* Başarılı toparlanmada en uzun beslemesiz aralık IWDG'nin en kısa süresinden kısa olmalı (09_Watchdog 4.2). */
_Static_assert(RECOVERY_LIMIT_MS + 2U * T_SUP_MS < T_IWDG_MIN_MS, "toparlanma IWDG süresine sığmıyor");

typedef enum
{
    HEALTH_NORMAL = 0,
    HEALTH_RECOVERING,
    HEALTH_FAULT                        // kilit: bir daha FEED dönmez
} HealthState;

typedef enum
{
    ACTION_FEED = 0,
    ACTION_REQUEST,                     // toparlanma iste (bu turda)
    ACTION_WAIT,                        // toparlanma penceresinde: besleme yok
    ACTION_STOP
} HealthAction;

typedef enum
{
    CLASS_CRITICAL = 0,                 // STOP → besleme biter → IWDG reseti
    CLASS_DEGRADABLE,                   // STOP → bozulmuş çalışma (ör. imu_lost), besleme sürer
    CLASS_OPTIONAL                      // STOP → bayrak (ör. display_lost), besleme sürer
} HealthClass;

typedef struct
{
    uint32_t heartbeat_ms;
    uint32_t progress_ms;
    uint32_t recovery_ms;
    uint32_t max_recoveries;
} HealthLimits;

typedef struct
{
    uint8_t state;                      // HealthState
    uint32_t requested_at;
    uint32_t baseline_done;
    uint32_t attempts;
} HealthPolicy;

typedef struct
{
    uint32_t now;
    uint32_t heartbeat_at;
    uint32_t progress_at;
    uint32_t done;
    bool recovery_ack;                  // ack == req
} HealthInput;

typedef struct
{
    bool feed;                          // IWDG beslensin mi
    bool fault;                         // kritik task FAULT'ta
    uint8_t fault_task;                 // ilk FAULT olan kritik task (n: yok)
    uint8_t request_mask;               // bu turda toparlanma istenen task'lar
    uint8_t degraded_mask;              // FAULT'a düşmüş DEGRADE / OPSİYONEL task'lar
} HealthDecision;

typedef struct
{
    uint8_t low;                        // art arda düşük IDLE penceresi
    uint8_t safe;                       // açlık SAFE'i sürüyor
    uint8_t fault;                      // kilit
    uint32_t safe_since;
} StarvePolicy;

typedef struct
{
    bool ctrl_stall;                    // bu pencerede ctrl ilerlemiyor
    bool safe;                          // açlık SAFE'i: yeni iş yok; kalkınca ctrl tam senkron ister (S12)
    bool fault;                         // REASON_STARVATION, besleme yok
} StarveDecision;

HealthAction health_step(HealthPolicy *p, const HealthLimits *lim, HealthInput in);
StarveDecision starve_step(StarvePolicy *p, uint32_t now, uint16_t idle_pm, uint32_t ctrl_miss);   // pencere başına bir
uint32_t starve_miss_base(uint32_t base, uint32_t misses, HealthState before, HealthState after);   // tur sonunda; yeni taban
HealthDecision health_combine(const HealthAction act[], const HealthClass cls[], uint32_t n);

#endif
