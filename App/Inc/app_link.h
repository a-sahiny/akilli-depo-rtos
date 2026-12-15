/* Profilden bağımsız bağlantı arayüzü: ISR'lar (app_isr.c), imu_task ve SPI testleri yalnız bunu görür. Uygulayan
   profil dosyası: bring-up (bringup.c) ya da ürün (product.c). Hangisi derlenirse handle'ları o yazar. */
#pragma once
#include <stdint.h>

#include "FreeRTOS.h"
#include "task.h"

/* FreeRTOS 10.2.0: indeksli bildirim yok; her alıcı task tek değerde bitlerle çalışır (docs/05 2.2). */
#define BIT_TX_QUEUE  0x01UL            // tx_task: kuyruğa çerçeve kondu
#define BIT_TX_DONE   0x02UL            // tx_task: USART1 TX DMA bitti (ISR)
#define BIT_SPI_DONE  0x01UL            // worker_task: SPI2 DMA bitti (ISR)
#define BIT_SPI_ERR   0x02UL            // worker_task: SPI2 hata (ISR)

extern TaskHandle_t tx_handle;          // ISR bildirimleri için; profil başlatıcısı yazar, sonra yalnız okunur
extern TaskHandle_t worker_handle;      // ürün profilinde NULL (SPI testi yok)

int app_send(uint8_t type, const uint8_t *p, uint8_t len);     // çerçeveyi tx kuyruğuna değerle, beklemeden; dolu ise 0
int app_quake_event(uint8_t ev, uint8_t level, uint8_t m10);   // imu_task: deprem olayı karar task'ına; dolu ise 0
