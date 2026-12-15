/* Kart: zaman, oturum, SDRAM açılışı ve tek ölüm noktası fatal(). CubeMX tanıtıcılarını extern eder. */
#pragma once
#include <stdint.h>

#include "main.h"

extern UART_HandleTypeDef huart1;
extern UART_HandleTypeDef huart6;           // SystemView taşıyıcısı (APP_SYSVIEW; 0 iken kurulu ama boşta)
extern SPI_HandleTypeDef hspi2;
extern TIM_HandleTypeDef htim2;
extern RNG_HandleTypeDef hrng;
extern LTDC_HandleTypeDef hltdc;
extern DMA2D_HandleTypeDef hdma2d;
extern SDRAM_HandleTypeDef hsdram1;

void fatal(const char *file, int line) __attribute__((noreturn));          // IRQ kapalı, neden kaydı, IWDG reseti bekler
void board_timer_start(void);                                               // TIM2 1 MHz serbest sayaç
uint32_t timer_us(void);                                                    // TIM2->CNT, 71,6 dakikada sarar
uint16_t board_session_new(void);                                           // RNG'den 0 olmayan oturum kimliği
void board_random(uint8_t *out, uint32_t n);                                // RNG baytları (task bağlamı; K-27 N_kart)
int board_sdram_init(void);                                                 // JEDEC açılış dizisi; başarı 1
int board_sdram_ready(void);                                                // açılış dizisi bitti mi
void board_stack_overflow(const char *task_name) __attribute__((noreturn)); // FreeRTOS kancasından
void board_malloc_failed(void) __attribute__((noreturn));                   // FreeRTOS kancasından
