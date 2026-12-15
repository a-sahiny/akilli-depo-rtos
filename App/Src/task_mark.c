/* Task süre ölçümü kayıtları (U3, 12_Performans): her kaydın tek yazarı kendi task'ı, okuyanı tx_task (TASKS 0x91).
   Kritik bölge birkaç yükleme / saklama sürer (kesme gecikmesine katkısı < 1 µs); bloklayan çağrı içermez. Hedef periyotlar
   task'ların kendi sabitlerinden: sapma ve kaçan periyot bunlara göre ölçülür (parser olay güdümlü: 0). */
#include "task_mark.h"
#include "board.h"
#include "app_config.h"
#include "ctrl_core.h"

#include "FreeRTOS.h"
#include "task.h"

#define IMU_BLOCK_US    10000U          // IMU FIFO bloğu 10 ms'de bir (11_IMU_Deprem 2.1, DRDY_TIMEOUT 2 blok)

static TaskStat tab[TS_COUNT] =
{
    [TS_PARSER] = { .period_us = 0U },                              // olay güdümlü (RX ya da 20 ms zaman aşımı)
    [TS_CTRL] = { .period_us = CTRL_TICK_MS * 1000U },              // 10 ms tik
    [TS_TX] = { .period_us = TEL_PERIOD_MS * 1000U },               // 50 ms telemetri
    [TS_IMU] = { .period_us = IMU_BLOCK_US },
    [TS_DISPLAY] = { .period_us = DISPLAY_PERIOD_MS * 1000U },      // 33 ms kare
    [TS_SUPERVISOR] = { .period_us = SUP_PERIOD_MS * 1000U },       // 100 ms
};

void tm_begin(uint8_t id)
{
    uint32_t u = timer_us();

    taskENTER_CRITICAL();
    ts_begin(&tab[id], u);
    taskEXIT_CRITICAL();
}

void tm_end(uint8_t id)
{
    uint32_t u = timer_us();

    taskENTER_CRITICAL();
    ts_end(&tab[id], u);
    taskEXIT_CRITICAL();
}

void tm_tick(uint8_t id)
{
    uint32_t u = timer_us();

    taskENTER_CRITICAL();
    ts_tick(&tab[id], u);
    taskEXIT_CRITICAL();
}

void tm_take(uint8_t id, TaskWindow *w)
{
    taskENTER_CRITICAL();
    ts_take(&tab[id], w);
    taskEXIT_CRITICAL();
}

uint32_t tm_misses(uint8_t id)
{
    return tab[id].miss_all;            // hizalı 32 bit tek okuma: yazarla yırtılmaz
}
