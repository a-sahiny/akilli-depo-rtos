/* Uygulama girişi: CubeMX main.c USER CODE 2'den app_start(). Scheduler'ı CubeMX osKernelStart() başlatır. */
#pragma once

void app_start(void);                       // nesneler ve task'lar; geri döner
void StartDefaultTask(void *argument);      // CubeMX defaultTask gövdesi ("As external"): kendini siler
