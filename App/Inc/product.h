/* Ürün firmware'i (APP_PROFILE_PRODUCT): parser, ctrl, tx ve supervisor task'ları; imu ve display modülleri aynı.
   Kararların hepsi ctrl_core'da (saf, host SIL ile sınandı); bu dosya onu RTOS nesnelerine bağlar. */
#pragma once
#include <stdint.h>

void product_start(uint16_t session);  // nesneler, task'lar, UART RX; geri döner (scheduler'ı CubeMX başlatır)
void product_tick_isr(void);           // tick kancasından (SysTick ISR, 1 ms): 10 tickte bir ctrl'ye tik bildirimi (TICK-01)
