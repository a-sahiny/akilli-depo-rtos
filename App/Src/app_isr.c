/* Bütün HAL kesme callback'leri ve FreeRTOS tick kancası (06_Fonksiyonlar 2.3). IRQ handler'lar CubeMX'in stm32f7xx_it.c'sindedir.
   Sıra: kaynağı doğrula -> woken = pdFALSE -> FromISR -> kaybı say -> portYIELD_FROM_ISR (docs/05 4).
   FromISR çağıran kesmeler NVIC'te 5 ve üstündedir (küçük sayı daha acil; configLIBRARY_MAX_SYSCALL 5). */
#include "app_config.h"
#include "board.h"
#include "product.h"
#include "uart_link.h"
#include "hw_tests.h"
#include "app_link.h"
#include "imu.h"
#if APP_SYSVIEW
#include "sysview.h"
#endif

/* USART1 HT / TC / IDLE: boşaltma ve yield uart_rx_drain içinde. */
void HAL_UARTEx_RxEventCallback(UART_HandleTypeDef *huart, uint16_t size)
{
#if APP_SYSVIEW
    if (huart == &huart6)
    {
        sysview_uart_rx_event(size);                // SystemView PC komutları (USART6 IDLE / tampon doldu)
        return;
    }
#endif
    if (huart != &huart1)
    {
        return;
    }
    (void)size;                                     // HT/TC'de sabit değer: geç işlenirse eski yer (H-24); NDTR okunur
    uart_rx_drain();
}

/* ORE / FE / NE / DMA hatası: kayıp dönemi artar, RX gerekirse yeniden kurulur. */
void HAL_UART_ErrorCallback(UART_HandleTypeDef *huart)
{
#if APP_SYSVIEW
    if (huart == &huart6)
    {
        sysview_uart_error();
        return;
    }
#endif
    if (huart != &huart1)
    {
        return;
    }
    uart_rx_error_isr();
}

/* TX DMA bitti: tx_task'a bit. */
void HAL_UART_TxCpltCallback(UART_HandleTypeDef *huart)
{
#if APP_SYSVIEW
    if (huart == &huart6)
    {
        sysview_uart_tx_done();                     // SystemView parçası gitti: sıradaki parça
        return;
    }
#endif
    if ((huart != &huart1) || (tx_handle == NULL))
    {
        return;
    }
    BaseType_t woken = pdFALSE;
    (void)xTaskNotifyFromISR(tx_handle, BIT_TX_DONE, eSetBits, &woken);
    portYIELD_FROM_ISR(woken);
}

/* IMU DRDY (PG6, EXTI6, 1 kHz): HW-06 sayacı ve imu_task'ın blok sayımı (10 noktada bir bildirim). */
void HAL_GPIO_EXTI_Callback(uint16_t pin)
{
    if (pin != MPU_DRDY_Pin)
    {
        return;
    }
    imu_drdy_isr();
    imu_task_drdy_isr();
}

void HAL_SPI_TxRxCpltCallback(SPI_HandleTypeDef *hspi)
{
    if (hspi != &hspi2)
    {
        return;
    }
    imu_spi_isr(0);                     // sahibine: imu_task ya da duraklatmada worker
}

void HAL_SPI_ErrorCallback(SPI_HandleTypeDef *hspi)
{
    if (hspi != &hspi2)
    {
        return;
    }
    imu_spi_isr(1);
}

#if APP_PROFILE == APP_PROFILE_PRODUCT
/* FreeRTOS tick kancası: SysTick kesmesinin içinde, her tick (1 ms) bir kez; scheduler askıdayken de çağrılır.
   configUSE_TICK_HOOK FreeRTOSConfig.h USER CODE Defines'ta. Ürün profilinde ctrl'nin 10 ms tikini verir (TICK-01);
   diğer profillerde cmsis_os2.c'nin boş zayıf tanımı kalır. */
void vApplicationTickHook(void)
{
    product_tick_isr();
}
#endif
