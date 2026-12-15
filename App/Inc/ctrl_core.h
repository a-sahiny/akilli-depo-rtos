/* ctrl_task'ın saf çekirdeği (A-05): komut, SENSOR, deprem olayı ve 10 ms tikten karar; çıkış mesajları emit ile
   (kartta tx_ctrl_q'ya xQueueSend 0 bekleme, host'ta tampon). Modülleri birleştirir: tekrar algılama (A-04), inanç
   (A-12, A-13), uzlaşma (A-11), olaylar (A-07), rezervasyon (A-06), dağıtıcı (A-09), kilitlenme (A-10), deprem (A-15),
   bağlantı (A-14), iz (A-16). RTOS çağırmaz; tek çağıran ctrl_task (ya da host SIL testi). Host testi HT-CC, SIL-01.. */
#ifndef CTRL_CORE_H
#define CTRL_CORE_H

#include "deadlock.h"
#include "dedup.h"
#include "dispatch.h"
#include "link_policy.h"
#include "quake_ctrl.h"
#include "reconcile.h"
#include "trace.h"

#define CTRL_TICK_MS        10U
#define CTRL_SLOW_MS        100U        // dağıtıcı, kilitlenme, deprem ilerlemesi
#define GRANT_RESEND_MS     200U        // SENSOR grant_gen_seen beklenen kuşağı göstermezse (08_Protokol 3)
#define GRANT_RESEND_MAX    10U         // sonra rezervasyon korunur, sayılır
#define GRANT_PROGRESS_MIN  180U        // şeritte SENSOR ilerlemesi (0..250) %72'ye gelince sonraki adım istenir. SIL ölçümü
                                        // (05.12.2026): 100'de kaynaklar erken tutulup BUSY bekleme arttı, iş hızı %37 düştü

typedef enum
{
    MODE_BOOT = 0,                      // HELLO bekleniyor, izin yok
    MODE_SYNC,                          // WORLD_SYNC toplanıyor, yeni GRANT yok
    MODE_READY,
    MODE_SAFE,                          // bağlantı / ihlal: yeni GRANT yok, robotlar STOP
    MODE_FAULT,                         // supervisor kilidi
    MODE_MAINT                          // açılışta iwdg_streak >= 3 (09_Watchdog 8): yalnız MAINT_CLEAR kabul
} CtrlMode;

/* Kablodaki mod kodu (08_Protokol HELLO_RSP / HEALTH / SCENE_R, ekranın dg_modes sırası):
   0 BOOT, 1 SYNC, 2 VALIDATE, 3 READY, 4 SAFE, 5 MAINT, 6 FAULT. VALIDATE ayrı mod değil (denetim senkronu READY'de). */
static inline uint8_t ctrl_wire_mode(uint8_t mode)
{
    static const uint8_t wire[6] = { 0U, 1U, 3U, 4U, 6U, 5U };
    return (mode < 6U) ? wire[mode] : 0U;
}

enum                                    // Kart → PC tipleri (08_Protokol 4.2)
{
    B2P_SYNC_REQ = 0x82,
    B2P_GRANT = 0x83,
    B2P_ROUTE = 0x84,
    B2P_STOP = 0x85,
    B2P_SPEED = 0x86,
    B2P_HEALTH = 0x89,                  // telemetri (tx_task)
    B2P_SCENE_R = 0x8A,
    B2P_TRACE = 0x8C,
    B2P_LAT = 0x8D,
    B2P_SCENE_S = 0x8E
};

typedef struct
{
    uint8_t type;
    uint8_t len;
    uint8_t p[FRAME_LEN_MAX];
} OutMsg;

typedef int (*CtrlEmit)(void *ctx, const OutMsg *m);   // 1 kuyruğa girdi, 0 dolu (gönderilmedi)
/* Kart katmanının komutları (INJECT, MAINT_CLEAR): tekrar algılamadan sonra çağrılır; 0 uygulandı, aksi NACK nedeni. */
typedef uint8_t (*CtrlHook)(void *ctx, const Cmd *cmd, uint32_t now);

typedef struct                          // A4: robotun ölçülen konumu (SENSOR 20 B)
{
    uint16_t x_cm;
    uint16_t y_cm;
    uint16_t heading_deg;
    uint16_t speed_cmps;
} RobotPose;

typedef struct
{
    uint32_t cmds;
    uint32_t acks;
    uint32_t nacks;
    uint32_t dups;
    uint32_t conflicts;
    uint32_t grants;
    uint32_t grant_resends;
    uint32_t grant_resend_exhausted;
    uint32_t tx_full;                   // emit reddi (kuyruk dolu)
    uint32_t violations;                // kural dışı giriş (A-07)
    uint32_t invariant_viol;            // değişmez ihlali
    uint32_t routes;
    uint32_t syncs;
    uint32_t sync_timeouts;
    uint32_t safe_entries;
    uint32_t audit_skipped;             // READY dışında istenip başlatılmayan denetim senkronu (M3, 13.12.2026)
    uint32_t grant_blocked;             // READY dışında verilmeyen GRANT (pull_over / YIELD / kurtarma, 13.12.2026)
} CtrlStats;

typedef struct
{
    uint8_t mode;                       // CtrlMode; tek yazar ctrl
    uint8_t prevent;                    // cfg.deadlock_prevent
    uint16_t session;
    uint8_t sync_id;
    uint8_t stop_all_sent;              // SAFE'te STOP ALL bir kez
    World w;
    Belief b;
    Dispatch d;
    Deadlock dl;
    QcState qc;
    Dedup dd;
    Staging st;
    LinkPolicy lp;
    TraceRing tr;
    uint8_t route_gen[W_ROBOTS + 1U];
    uint8_t progress[W_ROBOTS + 1U];    // son SENSOR ilerlemesi
    RobotPose pose[W_ROBOTS + 1U];      // A4: son SENSOR konumu, yönü ve ölçülen hızı (A9 ETA)
    uint8_t faults[W_ROBOTS + 1U];      // A5: son DIAG arıza bitleri (DF_*)
    uint8_t fault_n[W_ROBOTS + 1U];     // arıza başlangıçları (0 → arıza), 255'te durur: "en az arızalı" seçimi
    uint8_t fault_stop[W_ROBOTS + 1U];  // A7: robot arıza yüzünden durduruldu; arıza bitince bu STOP kalkar
    uint16_t vmax[W_ROBOTS + 1U];       // A8: DIAG'daki en yüksek hız (cm/s)
    uint32_t diag_ms[W_ROBOTS + 1U];    // son DIAG anı
    uint8_t yr_res[2];                  // görevli YR'nin son konum kaynağı ve ilerlemesi (A-15 takılma denetimi)
    uint8_t yr_prog[2];
    uint32_t yr_move_ms[2];             // son kıpırdama anı: QC_STUCK_MS kıpırdamazsa qc_yr_stuck
    uint8_t obs_pos[MAP_EDGES];         // kenardaki engelin yeri (a ucundan 0..255, PC bildirir); yalnız ekran aynası okur
    uint16_t absent;                    // filoda olmayan robotlar (bit r; APP_CARRIERS + 1 .. YR_FIRST - 1)
    uint8_t op_stop[W_ROBOTS + 1U];     // operatör STOP'u (K-26): 0 yok, 1 süre sayılıyor, 2 kurtarma istendi / gerekmedi
    uint32_t op_stop_ms[W_ROBOTS + 1U]; // STOP'un geldiği an
    uint32_t grant_sent_ms[W_ROBOTS + 1U];
    uint8_t grant_resends[W_ROBOTS + 1U];
    uint32_t last_rx_ms;
    uint32_t next_slow;
    CtrlEmit emit;
    void *emit_ctx;
    CtrlHook hook;                      // NULL: INJECT / MAINT_CLEAR → NACK BAD_STATE (host SIL)
    uint8_t boot[4];                    // HELLO_RSP: reset_flags, prev_reason, boot_streak, flags (kart katmanı yazar)
    uint8_t starve;                     // A17: CPU açlığı (supervisor): SAFE, yeni iş yok
    CtrlStats s;
} Ctrl;

int ctrl_present(const Ctrl *c, uint8_t r);                         // robot 1..8 filoda mı (APP_CARRIERS)
void ctrl_init(Ctrl *c, uint16_t session, uint8_t prevent, CtrlEmit emit, void *ctx, uint32_t now);
void ctrl_on_hello(Ctrl *c, const Cmd *cmd, uint32_t now);                     // HELLO_RSP; BOOT'ta SYNC_REQ(BOOT)
void ctrl_on_cmd(Ctrl *c, const Cmd *cmd, uint32_t now);                       // güvenilir komut: tekrar algılama + uygulama + cevap
void ctrl_on_sensor(Ctrl *c, const SensorMsg *s, uint32_t now);
void ctrl_on_diag(Ctrl *c, const DiagMsg *d, uint32_t now);                    // A5: arıza bitleri (davranış A6 / A7)
void ctrl_on_quake(Ctrl *c, uint8_t ev, uint8_t level, uint32_t now);         // imu_task'tan (QE_*)
void ctrl_tick(Ctrl *c, uint32_t now, uint32_t tx_last_done_ms, uint8_t tx_pending);   // 10 ms
void ctrl_send_route(Ctrl *c, uint8_t r, uint8_t purpose, uint16_t ref);       // robotun World'deki rotası → ROUTE
void ctrl_recover(Ctrl *c, uint32_t now);                                      // supervisor isteği: SAFE + SYNC_REQ(RECOVERY)
void ctrl_enter_maint(Ctrl *c, uint32_t now);                                  // açılış: bakım modu
void ctrl_fault(Ctrl *c, uint32_t now);                                        // supervisor kilidi: FAULT + STOP ALL
void ctrl_starve(Ctrl *c, uint8_t on, uint32_t now);                           // A17: açlık başladı / bitti (supervisor kararı)

#endif
