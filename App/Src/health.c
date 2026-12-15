/* Sağlık kayıtları (09_Watchdog 6). Yazarlar: kaydı kendi task'ı (health_pulse), req supervisor, ack kendi task'ı.
   Okur: supervisor (health_snapshot, kritik bölgede bütün kopya). Kritik bölge < 2 µs: 5 kayıt × 16 B kopya. */
#include "health.h"

#include "FreeRTOS.h"
#include "task.h"

#include <string.h>

typedef struct
{
    volatile uint32_t req;              // tek yazar: supervisor
    volatile uint32_t ack;              // tek yazar: denetlenen task
} RecoveryChannel;

static HealthRecord rec[HEALTH_COUNT];
static RecoveryChannel chan[HEALTH_COUNT];

void health_init(uint32_t now)
{
    for (uint32_t i = 0; i < HEALTH_COUNT; ++i)
    {
        rec[i].heartbeat = 0U;
        rec[i].heartbeat_at = now;      // ilk supervisor turu FEED verir (09_Watchdog 4.3)
        rec[i].done = 0U;
        rec[i].progress_at = now;
    }
}

/* Çok alanlı kayıt bütün olarak güncellenir: supervisor yarım kayıt görmez (H7 S9). */
void health_pulse(uint8_t id, int useful)
{
    if (id >= HEALTH_COUNT)
    {
        return;
    }
    uint32_t now = (uint32_t)xTaskGetTickCount();     // 1 tick = 1 ms
    taskENTER_CRITICAL();
    ++rec[id].heartbeat;
    rec[id].heartbeat_at = now;
    if (useful != 0)
    {
        ++rec[id].done;
        rec[id].progress_at = now;
    }
    taskEXIT_CRITICAL();
}

int health_recovery_pending(uint8_t id)
{
    return (id < HEALTH_COUNT) && (chan[id].req != chan[id].ack);
}

void health_recovery_done(uint8_t id)
{
    if (id < HEALTH_COUNT)
    {
        chan[id].ack = chan[id].req;
    }
}

void health_request(uint8_t id)
{
    if (id < HEALTH_COUNT)
    {
        chan[id].req = chan[id].req + 1U;
    }
}

void health_snapshot(HealthRecord out[HEALTH_COUNT], uint8_t ack_ok[HEALTH_COUNT])
{
    taskENTER_CRITICAL();
    memcpy(out, rec, sizeof(rec));
    for (uint32_t i = 0; i < HEALTH_COUNT; ++i)
    {
        ack_ok[i] = (uint8_t)(chan[i].req == chan[i].ack);
    }
    taskEXIT_CRITICAL();
}
