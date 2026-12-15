/* Test enjeksiyonu (06_Fonksiyonlar 2.19, 08_Protokol 4.1.3). INJECT komutunu ctrl uygular (inject_set); etkilenen task
   her döngüde inject_active ile okur, kendi toparlanmasında inject_clear ile kaldırır (09_Watchdog 7.3). Her tür tek
   32 bit bitiş anıyla tutulur: yazma ve okuma atomik, okuma-değiştirme-yazma yok. APP_FAULT_INJECT 0 iken ctrl
   INJECT'i NACK BAD_STATE ile reddeder, buradaki değerler hep 0 kalır. */
#pragma once
#include <stdint.h>

enum
{
    INJ_QUAKE = 1,                      // sentetik deprem profili (IMU yerine)
    INJ_TX_STALL,                       // tx DMA başlatmaz
    INJ_CTRL_HANG,                      // ctrl yalnız heartbeat (sahte)
    INJ_PARSER_HANG,                    // parser okumaz
    INJ_IMU_OFF,                        // IMU okunmaz
    INJ_DISPLAY_HANG,                   // ekran çizmez
    INJ_RECOVERY_NOACK,                 // hedef task toparlanma isteğini onaylamaz (arg: task no)
    INJ_CPU_HOG,                        // ctrl turunda arg µs meşgul döngü
    INJ_IRQ_OFF,                        // kesmeler kapalı sonsuz döngü
    INJ_HARDFAULT,                      // geçersiz adrese okuma
    INJ_ASSERT,                         // configASSERT(0)
    INJ_KINDS
};

int inject_active(uint8_t kind, uint32_t now);                  // süreli tür şu an etkin mi
uint16_t inject_arg(uint8_t kind);
void inject_set(uint8_t kind, uint32_t now, uint16_t dur_ms, uint16_t arg);   // ctrl
void inject_clear(uint8_t kind);                                // etkilenen task, toparlanırken
int inject_noack(uint8_t health_id);                            // RECOVERY_NOACK hedefi mi (açılışa kadar kalıcı)
