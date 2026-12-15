/* Robot inancı (A-12 yaş, A-13 STOP): kartın her robot hakkındaki bilgisinin tazeliği. SENSOR 400 ms gelmezse robot
   UNKNOWN olur, kaynakları UNCERTAIN (sahibi kalır, planlamada geçilmez, yeni GRANT yok); tutarlı SENSOR'le geri döner,
   tutarsızsa QUARANTINED (ctrl SYNC_REQ(VALIDATE_FAIL) ister). STOP: kuşak sayacı, robot görene kadar 100 ms'de bir
   yeniden. Saf modül, tek yazar ctrl_task. World'e dokunur (UNCERTAIN), ama World yapısını değiştirmez.
   JS eşi tools/html/19_algo/common/belief.js; host testi HT-AG, HT-ST. */
#ifndef BELIEF_H
#define BELIEF_H

#include "protocol.h"
#include "world.h"

#define AGE_UNKNOWN_MS  400U            // + 10 ms tik çözünürlüğü → ≤ 410 ms (kabul ≤ 500 ms)
#define STOP_RESEND_MS  100U            // STOP görülene kadar tekrar (08_Protokol 3)

typedef enum
{
    RB_KNOWN = 0,
    RB_UNKNOWN,                         // SENSOR yaşı > 400 ms ya da açılışta senkron öncesi
    RB_QUARANTINED                      // dönüşte konum inançla çelişti
} RbState;

typedef enum
{
    SA_APPLIED = 0,
    SA_OLD,                             // robot_seq eski ya da aynı: atıldı (sensor_old)
    SA_BAD_ARG,                         // robot ya da kaynak aralık dışı
    SA_RECOVERED,                       // UNKNOWN / QUARANTINED → KNOWN (UNCERTAIN kaynaklar eski hâline)
    SA_QUARANTINE                       // UNKNOWN iken çelişen konum: QUARANTINED, ctrl SYNC_REQ(VALIDATE_FAIL)
} SensorApply;

typedef struct
{
    uint8_t state;                      // RbState
    uint8_t seen;                       // en az bir SENSOR uygulandı
    uint16_t robot_seq;
    uint32_t last_ms;                   // son uygulanan SENSOR anı
    uint8_t loc_res;                    // son SENSOR'deki kaynak (değişmez denetimi)
    uint8_t grant_gen_seen;
    uint8_t stop_gen_seen;
    uint8_t flags;                      // b0 yüklü, b1 önü kapalı, b2 yerel fail-safe
    uint8_t stopped;                    // STOP verildi, RESUME'a kadar GRANT yok
    uint8_t stop_gen;                   // robotun görmesi beklenen STOP kuşağı
    uint32_t stop_sent_ms;
} RobotBelief;

typedef struct
{
    RobotBelief rb[W_ROBOTS + 1U];
    uint8_t rs_prev[MAP_RES];           // UNCERTAIN'den önceki durum (RESERVED / OCCUPIED)
    uint8_t stop_counter;               // 1..255, 0 kullanılmaz
    uint32_t unknown_events;
    uint32_t recovered;
    uint32_t quarantines;
    uint32_t sensor_old;
} Belief;

void belief_init(Belief *b, uint8_t boot_unknown);             // açılışta robotlar UNKNOWN (senkrona kadar)
SensorApply belief_sensor(Belief *b, World *w, const SensorMsg *s, uint32_t now);
uint16_t belief_age_step(Belief *b, World *w, uint32_t now);   // bu turda UNKNOWN'a düşen robotlar (bit r)
int belief_can_grant(const Belief *b, uint8_t r);              // KNOWN ve STOP'ta değil
void belief_locs(const Belief *b, SensorLoc loc[W_ROBOTS + 1U]);   // world_invariants girdisi
uint8_t stop_request(Belief *b, uint8_t target, uint32_t now);    // target 1..8 ya da 0xFF; dönüş kuşak
void stop_resume(Belief *b, uint8_t target);
uint16_t stop_due(Belief *b, uint32_t now);                     // yeniden STOP: durdurulmuş, SENSOR'ü gelmiş, kuşağı görmemiş (bit r)
int belief_consistent(const World *w, uint8_t r, uint8_t loc);   // bulunduğu kaynak ya da GRANT'ında kalan sahipli kaynak
void belief_mark_uncertain(Belief *b, World *w, uint8_t r);        // RESERVED/OCCUPIED → UNCERTAIN (önceki saklanır)

#endif
