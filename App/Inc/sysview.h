/* SEGGER SystemView'ın USART6 taşıyıcısı (APP_SYSVIEW 1; App/Src/sysview.c). Kesme callback'leri app_isr.c'den çağırır. */
#pragma once
#include <stdint.h>

void sysview_start(void);                       // SystemView'ı kurar, USART6 RX DMA'sını başlatır (scheduler'dan önce)
void sysview_uart_tx_done(void);                // USART6 TX DMA bitti (HAL_UART_TxCpltCallback)
void sysview_uart_rx_event(uint16_t size);      // USART6 RX: IDLE ya da tampon doldu (HAL_UARTEx_RxEventCallback)
void sysview_uart_error(void);                  // USART6 / DMA hatası (HAL_UART_ErrorCallback)

/* Tanı sayaçları (hata ayıklayıcıdan okunur): HAL reddi taşıyıcıyı öldürmez, sayılır, sıradaki olayda yeniden denenir. */
extern volatile uint32_t sysview_tx_chunks;     // gönderilen DMA parçası
extern volatile uint32_t sysview_tx_fail;       // HAL_UART_Transmit_DMA reddi
extern volatile uint32_t sysview_rx_fail;       // RX DMA yeniden kurulamadı
extern volatile uint32_t sysview_uart_errors;   // ORE / FE / NE / DMA hatası
