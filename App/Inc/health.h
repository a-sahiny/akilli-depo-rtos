/* Sağlık kayıtları ve toparlanma kanalları (09_Watchdog 6, 7.3). Her denetlenen task yalnız kendi kaydını yazar
   (health_pulse); supervisor kısa kritik bölgede hepsini kopyalar, kararı kopya üzerinden verir. Toparlanma kanalı iki
   tek yazarlı sayaçtır: req supervisor'ın, ack denetlenen task'ın. Profilden bağımsız: bring-up'ta imu ve display nabız
   atar, okuyan yoktur. */
#pragma once
#include <stdint.h>

enum
{
    HEALTH_PARSER = 0,
    HEALTH_CTRL,
    HEALTH_TX,
    HEALTH_IMU,
    HEALTH_DISPLAY,
    HEALTH_COUNT
};

typedef struct
{
    uint32_t heartbeat;                 // döngü sayısı
    uint32_t heartbeat_at;              // ms, son döngü
    uint32_t done;                      // ilerleme sayısı
    uint32_t progress_at;               // ms, son ilerleme
} HealthRecord;

void health_init(uint32_t now);                                         // init: kayıtlar now ile başlar
void health_pulse(uint8_t id, int useful);                              // task: döngü başı; useful iş çıktı demek
int health_recovery_pending(uint8_t id);                                // task: istek var mı (req != ack)
void health_recovery_done(uint8_t id);                                  // task: ack = req
void health_request(uint8_t id);                                        // supervisor: req++
void health_snapshot(HealthRecord out[HEALTH_COUNT], uint8_t ack_ok[HEALTH_COUNT]);  // supervisor: tutarlı kopya
