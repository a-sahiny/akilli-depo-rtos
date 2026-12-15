/* Uzlaşma (A-11): WORLD_SYNC parçaları önce staging'e yazılır (canlı dünyaya değil), END toplamları tutunca uygulanır.
   Tam senkron (açılış, bağlantı, toparlanma): robot konumları, engeller ve işler staging'den kurulur, önceki oturumun
   GRANT'ları geçersizdir. Denetim senkronu (deprem, VALIDATE_FAIL): mod READY kalır, robot robot karşılaştırılır,
   tutarsız robot karantinaya alınır. Saf modül, tek yazar ctrl_task. JS eşi common/recon.js; host testi HT-RC. */
#ifndef RECONCILE_H
#define RECONCILE_H

#include "belief.h"

#define SYNC_BUDGET_MS  2000U           // END bu sürede gelmezse senkron yeniden istenir (yeni sync_id)
#define SYNC_ROBOT_MAX  W_ROBOTS
#define SYNC_OBS_MAX    8U
#define SYNC_JOB_MAX    32U

typedef enum                            // 08_Protokol 4.2 SYNC_REQ.reason
{
    SR_BOOT = 1,
    SR_LINK,
    SR_QUAKE,
    SR_VALIDATE_FAIL,
    SR_RECOVERY
} SyncReason;

typedef enum
{
    SP_STORED = 0,                      // parça saklandı: ACK STORED
    SP_END_OK,                          // END toplamları tuttu: uygula
    SP_BAD_ID,                          // senkron yok ya da sync_id farklı: NACK BAD_STATE
    SP_BAD_REC,                         // kayıt türü / boyu yanlış: NACK BAD_ARG
    SP_FULL,                            // staging kapasitesi aşıldı: NACK BAD_ARG
    SP_END_MISMATCH                     // END toplamları tutmadı: senkron yeniden istenir
} SyncPart;

typedef struct
{
    uint8_t robot;
    uint8_t loc_kind;                   // 0 kutu/yuva, 1 araç şeridi / dar geçit, 2 güvenlik şeridi
    uint8_t loc_id;
    uint8_t progress;
    uint8_t toward;                     // şeridin vardığı kavşak
    uint8_t state;
    uint16_t job_id;
    uint8_t loaded;
} SyncRobot;

typedef struct
{
    uint8_t obs_id;
    uint8_t edge;
    uint8_t kind;
    uint8_t rack;
    uint8_t pos;
} SyncObs;

typedef struct
{
    uint16_t job_id;
    uint8_t pickup;
    uint8_t drop;
    uint8_t prio;
    uint8_t state;                      // 0 bekliyor, 1 yolda-yüklü
} SyncJob;

typedef struct
{
    uint8_t active;
    uint8_t ended;
    uint8_t sync_id;
    uint8_t reason;                     // SyncReason
    uint32_t started_ms;
    SyncRobot r[SYNC_ROBOT_MAX];
    uint8_t n_r;
    SyncObs o[SYNC_OBS_MAX];
    uint8_t n_o;
    SyncJob j[SYNC_JOB_MAX];
    uint8_t n_j;
} Staging;

typedef struct
{
    uint8_t conflicts;                  // geçersiz kayıt, aynı kaynakta iki robot, geçersiz engel
    uint8_t inconsistent;               // denetimde inançla çelişen robot
    uint8_t violations;                 // denetimde başka robotun kaynağında görülen robot: ctrl SAFE
    uint16_t quarantined;               // karantinaya alınan robotlar (bit r)
    uint8_t n_obs_new;                  // ctrl'un quake_ctrl'a kaydedeceği engeller
    SyncObs obs_new[SYNC_OBS_MAX];
} RecOut;

void reconcile_begin(Staging *st, uint8_t reason, uint8_t sync_id, uint32_t now);
SyncPart reconcile_part(Staging *st, const uint8_t *p, uint8_t len);       // WORLD_SYNC yükü
int reconcile_expired(const Staging *st, uint32_t now);                     // END gelmeden bütçe bitti
/* SP_END_OK'tan sonra: tam senkron (audit 0) ya da denetim (audit 1). Dönüş: çelişki (tam) / tutarsız robot (denetim). */
uint8_t reconcile_apply(Staging *st, World *w, Belief *b, uint8_t audit, RecOut *out);

#endif
