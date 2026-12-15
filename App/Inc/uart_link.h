/* USART1 bağlantısı (07 A-01, 06_Fonksiyonlar 2.4): RX dairesel DMA -> rx_stream, TX DMA.
   Akış: USART1/DMA2_S2 ISR -> uart_rx_drain -> rx_stream -> link_task. TX'in tek sahibi tx_task. */
#pragma once
#include <stdint.h>

#include "FreeRTOS.h"
#include "stream_buffer.h"
#include "queue.h"

typedef struct
{
    uint32_t rx_bytes;          // rx_stream'e verilen bayt
    uint32_t rx_drops;          // rx_stream doluydu: kayıp bayt
    uint32_t rx_errors;         // ORE / FE / NE / DMA hatası
    uint32_t rx_rearm_fail;     // RX yeniden kurulamadı (link_task devraldı)
    uint32_t loss_epoch;        // her kayıpta +1 (frame_push çerçeveyi atar)
    uint32_t rx_ts_drops;       // damga kuyruğu dolu: o boşaltmanın gecikme örneği geçersiz (A-17)
} UartRxStats;

void uart_link_start(StreamBufferHandle_t rx_stream);  // task'lar yaratıldıktan sonra: RX DMA + IDLE
void uart_link_set_stamps(QueueHandle_t rx_ts_q);       // ürün: her boşaltmada {toplam bayt, t_us} (RxStamp); start'tan önce
void uart_rx_drain(void);                               // ISR: HAL_UARTEx_RxEventCallback; yer canlı NDTR'den
void uart_rx_error_isr(void);                           // ISR: HAL_UART_ErrorCallback
int uart_link_rx_rearm_needed(void);                    // link_task: ISR RX'i yeniden kuramadı mı
int uart_link_rx_restart(void);                         // link_task: RX'i yeniden kur; başarı 1
uint32_t uart_rx_loss_epoch(void);
void uart_rx_stats(UartRxStats *out);                   // tutarlı kopya (kısa kritik bölge)
int uart_tx_start(const uint8_t *buf, uint16_t len);    // tx_task: DMA başlat; 32 B hizalı tampon; başarı 1
void uart_tx_abort(void);                               // tx_task: zaman aşımında
const uint8_t *uart_rx_dma_buffer(void);                // HW-07 raporu: tamponun adresi
