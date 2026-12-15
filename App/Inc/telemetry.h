/* Telemetri kodlayıcıları (06_Fonksiyonlar 2.21, 08_Protokol 4.2.2-4.2.3): ctrl'un dünyasından ekran aynası
   (SCENE_R, SCENE_S, panel eki) ve sayaç kayıtlarından HEALTH sayfaları. Saf modül: kartta ctrl (sahne) ve tx (HEALTH)
   çağırır, host testi HT-TM aynı kaynağı derler. Ekran modülü aynı yükleri display_feed ile alır (10_Ekran 5). */
#ifndef TELEMETRY_H
#define TELEMETRY_H

#include "ctrl_core.h"

#define SCENE_R_BYTES    86U             // 08_Protokol 4.2.3: 83 + raf stoğu 2 + YR kutusu 1 (06.12.2026)
#define SCENE_S_MAX      32U            // en çok kayıt (LEN ≤ 67)
#define SCENE_S_BYTES    (3U + 2U * SCENE_S_MAX)
#define PANEL_TICKER_MAX 60U
#define PANEL_BYTES      (23U + PANEL_TICKER_MAX)
#define HEALTH_A_LEN     64U
#define HEALTH_B_LEN     54U            // 50 + H-114: iki gecikme halkasının ezilen örnek sayısı

typedef struct                          // sahnenin deprem kısmı (imu özeti ya da enjeksiyon)
{
    uint8_t level;                      // ölçülen seviye 0..2
    uint8_t m10;
    uint8_t shaking;                    // olay açık
    uint8_t inject;                     // kaynak INJECT
    uint16_t seis_seq;
    uint8_t seis_val;
} SceneSeis;

typedef struct                          // ctrl'un yayımladığı ekran görünümü (world_view_mb, 1 öğe)
{
    uint8_t r[SCENE_R_BYTES];
    uint8_t s_len;
    uint8_t s[SCENE_S_BYTES];
    uint8_t p_len;
    uint8_t p[PANEL_BYTES];
} WorldView;

typedef struct                          // HEALTH sayfa A alanları (08_Protokol 4.2.2), tx doldurur
{
    uint8_t mode;                       // kablodaki mod kodu
    uint8_t overlay;
    uint8_t sup_state;                  // b0 FAULT kilidi
    uint32_t uptime_ms;
    uint32_t feeds;
    uint8_t m10;
    uint8_t imu_state;                  // 0 yok, 1 akıyor, 2 kayıp (bozulmuş)
    uint8_t fps;
    uint32_t rx_bytes;
    uint32_t crc_err;
    uint32_t frame_err;                 // uzunluk + zaman aşımı + kayıp sonrası atılan
    uint32_t rx_drops;
    uint32_t rx_errors;
    uint32_t sensor_drop;
    uint32_t cmd_full;
    uint32_t tx_full;
    uint32_t tx_timeouts;
    uint8_t jobs_pending;
    uint32_t jobs_done;
    uint32_t grants;
    uint32_t replans;
    uint32_t deadlocks;
    uint32_t invariant_viol;
    uint8_t unknown_robots;
    uint8_t obstacles;
    uint32_t trace_lost;
    uint32_t heap_min;                  // bayt
    uint8_t boot_streak;
    uint8_t prev_reason;
    uint32_t sync_count;
    uint32_t recoveries;
    uint8_t degraded;                   // b0 imu b1 display
    uint16_t boot_to_first_feed_ms;
    uint32_t stalls;
    uint32_t violations;                // rezerve alandan: kural dışı giriş (A-07)
    uint32_t safe_entries;
    uint32_t quarantines;
} HealthA;

typedef struct                          // HEALTH sayfa B (kaynak)
{
    uint16_t hwm[6];                    // stack'te hiç kullanılmamış word: parser, ctrl, tx, imu, display, supervisor
    uint16_t rx_stream_max;
    uint8_t rx_ts_max;
    uint8_t cmd_q_max;
    uint8_t sensor_q_max;
    uint8_t tx_ctrl_max;
    uint32_t frame_to_decision_max;     // µs
    uint32_t stop_path_max;
    uint16_t imu_block_max;
    uint16_t display_frame_max;
    uint16_t ctrl_turn_max;
    uint32_t ls_seal_max;               // K-27: en uzun mühürleme (µs)
    uint32_t ls_open_max;               // en uzun doğrulama + çözme (µs)
    uint32_t ls_auth_fail;              // etiketi tutmayan çerçeve (değiştirilmiş ya da yanlış anahtar)
    uint32_t ls_replay;                 // tekrar edilen (eski sayaçlı) çerçeve
    uint32_t ls_plain;                  // şifresiz ya da oturumsuz gelen çerçeve
    uint8_t q_now[4];                   // S16: anlık doluluk: cmd_q, sensor_q, diag_q, tx_ctrl_q
    uint32_t diag_q_drop;               // dolu diag_q'ya gelip atılan DIAG
    uint32_t trace_lock_to;             // A18: iz kilidi sınırlı beklemede alınamadı
    uint32_t lat_lock_to;               // A18: gecikme kilidi alınamadı
    uint32_t lat_lost;                  // H-114: karar halkasında (F2D, STOP) ezilen örnek
    uint32_t lat_rx_lost;               // rx→ayrıştırma halkasında ezilen örnek
} HealthB;

void scene_r_encode(const Ctrl *c, uint16_t seq, const SceneSeis *q, uint8_t overlay, uint8_t out[SCENE_R_BYTES]);
uint8_t scene_s_encode(const Ctrl *c, uint16_t seq, uint8_t out[SCENE_S_BYTES]);                 // LEN; sığmayan kayıt atlanır
uint8_t panel_encode(const Ctrl *c, uint16_t seq, uint16_t session, uint32_t t_ms, const uint8_t q_level[3],
                     const uint8_t q_cap[3], const uint8_t q_hwm[3], const char *ticker, uint8_t out[PANEL_BYTES]);
uint8_t health_a_encode(const HealthA *h, uint8_t out[HEALTH_A_LEN]);                             // HEALTH_A_LEN
uint8_t health_b_encode(const HealthB *h, uint8_t out[HEALTH_B_LEN]);                             // HEALTH_B_LEN
uint8_t scene_robot_state(const Ctrl *c, uint8_t r);                                              // ekran durum kodu (dg_states)

#endif
