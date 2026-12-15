/* Bring-up firmware'i (docs/18_Bringup): HW-01..08 için HELLO ve TEST_REQ/TEST_RSP. Yalnız APP_PROFILE_BRINGUP. */
#pragma once
#include <stdint.h>

#include "app_link.h"                   // tx_handle, worker_handle, bitler, app_send (bringup.c uygular)

void bringup_start(uint16_t session);   // nesneler, task'lar, UART RX; geri döner (scheduler'ı CubeMX başlatır)
