/* Deprem tepkisi, engel ve yardımcı robotlar (A-15 taslağı). Saf: ctrl_task çağırır, dünya görünümünü (World)
   ve kendi durumunu (QcState) değiştirir, PC'ye gidecek kararları QcOut listesine yazar. JS eşi: a15_deprem/qc.js. */
#ifndef QUAKE_CTRL_H
#define QUAKE_CTRL_H

#include "world.h"

#define QC_OBS_MAX      8U              // aynı anda en çok engel (11_IMU_Deprem 5)
#define QC_BIN_MAX      8U              // YR kutusu: en çok 8 malzeme
#define QC_ACT_MAX      32U
#define QC_YIELD_COST   40U             // önündeki robot güvenlik şeridine çekilecekse eklenen maliyet (px)
#define QC_STUCK_MS     5000U           // YR uca bu kadar ilerleyemezse görev kuyruğa döner
#define QC_TABU_MS      10000U          // ve o engel bu YR için bu kadar ertelenir
#define QC_STALL_MS     30000U          // engel varken bu kadar ilerleme yoksa STALL önerisi
#define QC_RESCUE_MAX   2U              // bekleyen kurtarma isteği (K-24): iki YR
#define QC_STOP_RESCUE_MS 5000U         // operatör STOP'undaki robot bu kadar sonra yoldan çekilir (K-26)

typedef enum
{
    QE_LEVEL_UP = 2,                    // SeisEventKind ile aynı değerler (seismic.h)
    QE_LEVEL_DOWN = 3,
    QE_END = 4
} QcLevelEvent;

typedef enum
{
    OBS_ITEM = 0,                       // raftan düşen malzeme: CLEAR 3 s, YR kutusuna
    OBS_DAMAGE                          // hasar: INSPECT 4 s, yalnız deprem bitince
} ObsKind;

typedef enum
{
    QT_NONE = 0,
    QT_GO,                              // engelin yaklaşma ucuna gidiyor
    QT_WORK,                            // engelin önünde çalışıyor (CLEAR / INSPECT)
    QT_RACK,                            // malzemeyi rafa geri koymaya gidiyor
    QT_TOW,                             // kurtarma: robotu platformunda park kavşağına taşıyor
    QT_DROP                             // kurtarma: robotu park bağlantısına bırakıyor (PC sayar)
} TaskPhase;

typedef enum
{
    QA_SPEED = 1,                       // a: hız %, b: neden (0 NORMAL, 1 QUAKE_L1, 2 QUAKE_L2)
    QA_ROUTE,                           // robot, a: amaç (PUR_*), b: 1 rota var / 0 yol yok
    QA_YIELD,                           // robot güvenlik şeridine çekilir, a: yol verilen YR
    QA_SYNC_REQ,                        // a: neden (3 QUAKE)
    QA_TASK,                            // robot (YR), a: engel kimliği, b: yaklaşma ucu
    QA_BACKOFF,                         // robot dar geçitten geri çekilir
    QA_STALL,                           // a: operatöre önerilen engel
    QA_DROP,                            // engel listesi dolu ya da kenarda zaten engel var, a: kenar
    QA_RESCUE                           // robot (YR) kurtarmaya gider: a kurtarılan, b vinç noktası
} QcActKind;

typedef struct
{
    uint8_t kind;                       // QcActKind
    uint8_t robot;
    uint8_t a;
    uint8_t b;
} QcAct;

typedef struct
{
    uint8_t n;
    uint8_t lost;                       // liste dolduğu için yazılamayan karar (olmamalı; testte 0)
    QcAct act[QC_ACT_MAX];
} QcOut;

typedef struct
{
    uint8_t id;                         // 1..255, 0 yok
    uint8_t e;
    uint8_t kind;                       // ObsKind
    uint8_t rack;
} QcObstacle;

typedef struct
{
    uint8_t phase;                      // TaskPhase
    uint8_t obs;
    uint8_t e;
    uint8_t d;                          // yaklaşma şeridinin yönü
    uint8_t x;                          // yaklaşma ucu
    uint8_t y;                          // öbür uç
    uint8_t kind;
    uint8_t rack;                       // QT_RACK: geri konacak raf
    uint8_t rescue;                     // kurtarılan robot (0: engel / raf görevi); x vinç noktası ya da park kavşağı, y park
} QcTask;

typedef struct
{
    uint8_t level;                      // 0..2
    uint8_t speed_pct;
    uint8_t n_obs;
    uint8_t next_id;
    uint8_t n_queue;
    QcObstacle obs[QC_OBS_MAX];
    uint8_t queue[QC_OBS_MAX];          // YR'ye verilmemiş engeller (kimlik, geliş sırası)
    QcTask task[3];                     // [1] YR1 (robot 7), [2] YR2 (robot 8)
    uint8_t n_bin[3];
    uint8_t bin[3][QC_BIN_MAX];         // YR kutusundaki malzemelerin rafı
    uint8_t tabu_obs[3];
    uint32_t tabu_until[3];
    uint8_t yield_to[W_ROBOTS + 1U];    // robot -> yol verdiği YR (0 yok)
    uint32_t progress_ms;
    uint16_t stalls;
    uint16_t dropped;
    uint16_t detours;
    uint8_t n_rq;                       // bekleyen kurtarma (geliş sırası)
    uint8_t rq[QC_RESCUE_MAX];          // kurtarılacak robot
    uint8_t rq_x[QC_RESCUE_MAX];        // vinç noktası: robotun şeridi girdiği kutu
    uint16_t rescues;                   // YR'ye verilen kurtarma
} QcState;

void qc_init(QcState *s);
void qc_level(QcState *s, World *w, uint8_t ev, uint8_t level, uint32_t now, QcOut *out);
uint8_t qc_obstacle_seen(QcState *s, World *w, uint8_t e, uint8_t kind, uint8_t rack, uint32_t now, QcOut *out);
void qc_helper_step(QcState *s, World *w, uint8_t yr, uint32_t now, QcOut *out);     // görevsiz YR'ye iş seç
void qc_yr_at_obstacle(QcState *s, uint8_t yr);                                       // YR engelin önüne vardı
void qc_obstacle_cleared(QcState *s, World *w, uint8_t by, uint8_t id, uint32_t now, QcOut *out);
void qc_restocked(QcState *s, World *w, uint8_t yr, uint32_t now);
void qc_blocked_ahead(QcState *s, World *w, uint8_t r, uint32_t now, QcOut *out);    // robot engelin önünde durdu
void qc_yr_stuck(QcState *s, World *w, uint8_t yr, uint32_t now, QcOut *out);         // YR 5 s ilerleyemedi
int qc_progress(QcState *s, uint32_t now, QcOut *out);                                // 100 ms: STALL denetimi
void qc_note_progress(QcState *s, uint32_t now);                                      // iş bitti (UNLOADED)
/* Kurtarma (K-24, A-10): çözülemeyen kilitlenmedeki robotu boştaki en yakın YR parka taşır. */
uint8_t qc_rescue_request(QcState *s, World *w, uint8_t v, uint8_t x, uint32_t now, QcOut *out);   // 1 kuyruğa alındı
uint8_t qc_rescue_phase(const QcState *s, uint8_t v);              // v kurtarılıyorsa YR görevinin fazı, değilse QT_NONE
void qc_rescue_at(QcState *s, uint8_t yr, uint8_t node);           // YR kutuya girdi: vinç noktasında WORK, kavşakta DROP
uint8_t qc_rescue_lifted(QcState *s, World *w, uint8_t yr, uint8_t v, uint32_t now, QcOut *out);    // park ya da NODE_NONE
int qc_rescue_dropped(QcState *s, World *w, uint8_t yr, uint8_t v, uint32_t now, QcOut *out);       // 1 bitti
/* STOP'taki robotun vinç noktası (K-26): şeritte girdiği uç (doluysa karar düğümü), kutuda boş komşu kutu; park / üs
   yuvasında ya da yuva bağlantısında NODE_NONE (yolu kapatmıyor, çekilmez). */
uint8_t qc_winch_point(const World *w, uint8_t r);

#endif
