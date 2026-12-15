/* IWDG ve yedek SRAM'deki reset kaydı (09_Watchdog 3, 6, 7). Besleyen tek task supervisor'dır. */
#pragma once
#include <stdint.h>

#include "reset_record.h"

void boot_capture(void);                                    // main USER CODE 1: reset bayrakları silinmeden kayıt
void watchdog_start(void);                                  // main USER CODE SysInit: IWDG /64, RLR 999
void watchdog_feed(void);                                   // yalnız supervisor
void watchdog_note(uint32_t reason);                        // task bağlamı: nedeni kayda yaz
void watchdog_note_fault(uint32_t reason, const char *file, uint32_t line); // IRQ kapalı yol (fatal, kanca)
void fault_note(void);                                      // CubeMX HardFault ve MemManage USER CODE: tek satır
void boot_mark_healthy(void);                               // 30 s sağlıklı: streak 0, neden NONE
const ResetBoot *watchdog_boot(void);                       // açılışta yakalanan özet
void watchdog_record_copy(ResetRecord *out);                // kaydın RAM kopyası
uint32_t watchdog_ms_since_start(void);                     // IWDG başlatılalı geçen ms (DWT, 216 MHz)
int key_store_load(uint8_t key[16]);                        // yedek SRAM'deki anahtar geçerliyse kopyalar, 1 (A2)
void key_store_save(const uint8_t key[16]);                 // tek yazar parser_task (KEY_SET)
