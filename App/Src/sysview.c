/* SEGGER SystemView'ın USART6 taşıyıcısı (APP_SYSVIEW 1; kullanıcı kararı 13.12.2026; Bootcamp Hafta 1 UART kaydedicisinin
   uyarlaması). Kayıt tamponunu (RTT kanal 1) 256 B'lık parçalar hâlinde TX DMA ile PC'ye boşaltır; PC'nin el sıkışma ve
   başlat / durdur komutlarını RX DMA (IDLE) ile alır. Task, kuyruk yok; hiçbir yerde beklenmez.
   Veri yolu: FreeRTOS izleme makroları -> SEGGER_SYSVIEW (RTT kanal 1) -> sysview_on_event -> tx_buf -> USART6 TX (DMA2 Stream6)
              USART6 RX (DMA2 Stream1, IDLE) -> rx_buf -> SYSVIEW_REC_ProcessIncoming -> kayıt başlar / durur
   Sahiplik: USART6, tx_buf, rx_buf ve durum bayrakları yalnız bu dosyanın; değişiklikler PRIMASK kapalıyken (görev, çekirdek
   kancası ya da kesme bağlamından çağrılabilir). Kesme olayları kaydedilmez: bu dosyanın kesmeleri de SystemView'da görünmez. */
#include "app_config.h"
#if APP_SYSVIEW
#include "sysview.h"
#include "board.h"

#include "../Vendor/segger/SEGGER_SYSVIEW.h"
#include "../Vendor/segger/SEGGER_SYSVIEW_FreeRTOS.h"
#include "../Vendor/segger/SEGGER_SYSVIEW_REC.h"
#include "../Vendor/segger/SEGGER_RTT.h"

#include <string.h>

#define SV_TX_CHUNK  256U                       // bir DMA parçası: 921600 baud'da 2,8 ms; önbellek satırının (32 B) katı
#define SV_RX_SIZE   32U                        // PC komutları birkaç bayt; IDLE kısa komutu tampon dolmadan teslim eder
#define SV_TS_FREQ   1000000U                   // zaman damgası TIM2, 1 MHz (SEGGER_SYSVIEW_Conf.h)

extern const SEGGER_SYSVIEW_OS_API SYSVIEW_X_OS_TraceAPI;

/* DMA tamponları önbellek satırına hizalı: D-cache açık, DMA'dan önce Clean, sonra Invalidate (V-03 kuralı). */
static uint8_t tx_buf[SV_TX_CHUNK] __attribute__((aligned(32)));
static uint8_t rx_buf[SV_RX_SIZE] __attribute__((aligned(32)));
static uint8_t cmd_buf[SV_RX_SIZE + 1U];        // RTT aşağı tamponu bir baytı boş bırakır: bir RX parçasının hepsi sığsın
static uint16_t tx_len;                         // tx_buf'ta gönderilmeyi bekleyen bayt (0: boş)
static volatile uint8_t tx_busy;                // TX DMA sürüyor
static uint8_t ready;                           // sysview_start bitti

volatile uint32_t sysview_tx_chunks;
volatile uint32_t sysview_tx_fail;
volatile uint32_t sysview_rx_fail;
volatile uint32_t sysview_uart_errors;

/* SystemView sistem tanımı: kesme adı yok (kesmeler kaydedilmez). Yalnız ASCII. O= yalın "FreeRTOS": SystemView API
   olaylarının adını SYSVIEW_<O>.txt açıklama dosyasından alır (kurulumda SYSVIEW_FreeRTOS.txt); sürüm (10.2.0) bu ada eklenmez. */
static void send_desc(void)
{
    SEGGER_SYSVIEW_SendSysDesc("N=Akilli Depo,D=STM32F746NG,C=Cortex-M7,O=FreeRTOS");
}

/* TX DMA boşsa kayıt tamponundan bir parça alıp başlatır. Her bağlamdan çağrılır; bekleme yok. */
static void kick(void)
{
    uint32_t mask = __get_PRIMASK();
    __disable_irq();
    if ((ready != 0U) && (tx_busy == 0U))
    {
        if (tx_len == 0U)
        {
            int n = SYSVIEW_REC_GetOutgoing(tx_buf, sizeof(tx_buf));
            tx_len = (n > 0) ? (uint16_t)n : 0U;
        }
        if (tx_len != 0U)
        {
            SCB_CleanDCache_by_Addr((uint32_t *)tx_buf, (int32_t)sizeof(tx_buf));   // DMA belleği okusun, önbelleği değil
            if (HAL_UART_Transmit_DMA(&huart6, tx_buf, tx_len) == HAL_OK)
            {
                tx_busy = 1U;
                ++sysview_tx_chunks;
            }
            else
            {
                ++sysview_tx_fail;              // parça tx_buf'ta kalır; sıradaki olay ya da RX yeniden dener
            }
        }
    }
    __set_PRIMASK(mask);
}

/* RX DMA'yı Normal kipte, IDLE olayıyla yeniden kurar; yarım tampon kesmesi kapalı (aynı bayt iki kez işlenmez). */
static void rx_restart(void)
{
    if (huart6.RxState != HAL_UART_STATE_READY)
    {
        return;                                 // zaten alıyor
    }
    SCB_InvalidateDCache_by_Addr((uint32_t *)rx_buf, (int32_t)sizeof(rx_buf));
    if (HAL_UARTEx_ReceiveToIdle_DMA(&huart6, rx_buf, (uint16_t)sizeof(rx_buf)) != HAL_OK)
    {
        ++sysview_rx_fail;                      // sıradaki hata ya da TX geri çağrısı yeniden dener
        return;
    }
    __HAL_DMA_DISABLE_IT(huart6.hdmarx, DMA_IT_HT);
}

void sysview_start(void)
{
    SEGGER_SYSVIEW_Init_Ex(SV_TS_FREQ, SystemCoreClock, &SYSVIEW_X_OS_TraceAPI, send_desc, SYSVIEW_SendTaskStates, NULL);
    SEGGER_SYSVIEW_SetRAMBase(0x20000000U);     // olay parametresi adresleri RAM tabanına göre kısa kodlanır
    (void)SEGGER_RTT_ConfigDownBuffer((unsigned)SEGGER_SYSVIEW_GetChannelID(), "SysView", cmd_buf, sizeof(cmd_buf),
                                      SEGGER_RTT_MODE_NO_BLOCK_SKIP);   // dönüş: kanal numarası geçerli, hata yok
    ready = 1U;
    rx_restart();
}

void sysview_on_event(unsigned bytes)
{
    (void)bytes;
    kick();
}

void sysview_uart_tx_done(void)
{
    tx_len = 0U;
    tx_busy = 0U;
    kick();
}

void sysview_uart_rx_event(uint16_t size)
{
    uint8_t got[SV_RX_SIZE];
    uint16_t n = (size <= SV_RX_SIZE) ? size : (uint16_t)SV_RX_SIZE;
    uint32_t mask = __get_PRIMASK();

    __disable_irq();
    SCB_InvalidateDCache_by_Addr((uint32_t *)rx_buf, (int32_t)sizeof(rx_buf));   // DMA'nın yazdığını CPU görsün
    memcpy(got, rx_buf, n);                     // Normal DMA durdu: aynı tampona yeniden kurmadan önce kopya
    rx_restart();
    for (uint16_t i = 0; i < n; ++i)
    {
        (void)SYSVIEW_REC_ProcessIncoming(&got[i], 1U);   // el sıkışma ve komut durum makinesi; cevabı GetOutgoing verir
        kick();
    }
    while (SEGGER_RTT_HASDATA((unsigned)SEGGER_SYSVIEW_GetChannelID()) != 0U)
    {
        (void)SEGGER_SYSVIEW_IsStarted();       // komut (başlat / durdur) bütün baytları geldikten sonra işlenir
    }
    __set_PRIMASK(mask);
}

void sysview_uart_error(void)
{
    uint32_t mask = __get_PRIMASK();

    __disable_irq();
    ++sysview_uart_errors;
    if ((huart6.ErrorCode & HAL_UART_ERROR_DMA) != 0U)
    {
        /* DMA hatasında HAL iki yönü de bitirir: iki akışı durdurup tamponları bırak. */
        if (HAL_UART_Abort(&huart6) != HAL_OK)
        {
            ++sysview_rx_fail;
        }
        tx_len = 0U;
        tx_busy = 0U;
    }
    rx_restart();                               // taşma (ORE) RX'i bitirir: USART1'e dokunmadan yeniden kur
    kick();
    __set_PRIMASK(mask);
}

#endif /* APP_SYSVIEW */
