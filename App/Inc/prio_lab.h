/* Öncelik deneyi profili (APP_PROFILE_PRIO_LAB; şartname slayt 10, docs/05 7, docs/13 10). Binary semaphore ile öncelik
   tersinmesi, mutex ile öncelik mirası; Hafta 8 sync_lab.c'nin BINARY / MUTEX kipleri. */
#pragma once
#include <stdint.h>

void prio_lab_start(uint16_t session);     // nesneler, task'lar, UART RX; geri döner (scheduler'ı CubeMX başlatır)
