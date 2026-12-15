/* USART1 RX dairesel DMA ve TX DMA (07 A-01). RX tamponunu DMA yazar, CPU yalnız okur: okumadan önce önbellek
   geçersiz kılınır. TX tamponunu tx_task yazar: DMA'dan önce önbellek temizlenir (03_Donanim 4).
   Sayaçların tek yazarı USART1/DMA2_S2 ISR'ıdır (ikisi aynı NVIC önceliğinde, birbirini kesmez). */
#include "uart_link.h"
#include "board.h"
#include "rx_ring.h"
#include "lat.h"
#include "app_config.h"

#include "task.h"

_Static_assert((RX_DMA_SIZE % 32U) == 0U, "önbellek satırı 32 B: tampon satır katı olmalı");

static uint8_t rx_dma[RX_DMA_SIZE] __attribute__((aligned(32)));
static StreamBufferHandle_t stream;
static QueueHandle_t stamps;            // NULL: damga yok (bring-up)
static volatile uint16_t rx_last;       // ISR yazar; restart'ta link_task (ISR RX'i bırakmışken)
static volatile UartRxStats st;
static volatile uint8_t rearm_needed;   // ISR -> link_task sahiplik devri (A-01)

/* [p, p+n) aralığını kapsayan önbellek satırlarını geçersiz kılar. CPU bu tampona hiç yazmadığı için
   satırlarda kirli veri yoktur: fazladan satır geçersiz kılmak veri kaybettirmez. */
static void rx_invalidate(const uint8_t *p, uint32_t n)
{
    uint32_t a = (uint32_t)p & ~31U;
    uint32_t end = ((uint32_t)p + n + 31U) & ~31U;
    SCB_InvalidateDCache_by_Addr((uint32_t *)a, (int32_t)(end - a));
}

void uart_link_set_stamps(QueueHandle_t rx_ts_q)
{
    stamps = rx_ts_q;
}

void uart_link_start(StreamBufferHandle_t rx_stream)
{
    stream = rx_stream;
    rx_last = 0U;
    /* Baud derleme seçeneği (APP_UART_BAUD, PF-08): CubeMX USART1'i 1 Mbaud kurar; farklıysa DMA başlamadan yeniden kurulur.
       HAL_UART_Init ikinci çağrıda MSP'yi (pin, DMA) yeniden kurmaz, yalnız BRR ve kip yazılır (108 MHz / 230 400 = BRR 469). */
    if (huart1.Init.BaudRate != APP_UART_BAUD)
    {
        huart1.Init.BaudRate = APP_UART_BAUD;
        if (HAL_UART_Init(&huart1) != HAL_OK)
        {
            fatal(__FILE__, __LINE__);
        }
    }
    if (HAL_UARTEx_ReceiveToIdle_DMA(&huart1, rx_dma, RX_DMA_SIZE) != HAL_OK)
    {
        fatal(__FILE__, __LINE__);
    }
}

/* HT, TC ya da IDLE: DMA'nın yazdığı yere kadar yeni baytlar (en çok iki parça) akışa.
   Yer canlı NDTR'den okunur: HAL HT/TC'de sabit size/2 ve size verir; o olay aynı anda bekleyen IDLE'dan sonra
   işlenirse (USART1 IRQ 37, DMA2_S2 IRQ 58, ikisi öncelik 5) yer geri gitmiş görünür, sarma sanılır ve bir tur
   önceki baytlar yeniden verilir (H-24, HW-07'de ~5 000 eski çerçeve yankılandı). */
void uart_rx_drain(void)
{
    uint16_t pos = uart_rx_dma_pos((uint16_t)__HAL_DMA_GET_COUNTER(huart1.hdmarx), RX_DMA_SIZE);
    RxSpan s[2];
    uint8_t n = uart_rx_spans(rx_last, pos, RX_DMA_SIZE, s);
    if (n == 0U)
    {
        return;
    }

    BaseType_t woken = pdFALSE;
    uint32_t want = 0U;
    uint32_t sent = 0U;
    for (uint8_t i = 0; i < n; ++i)
    {
        rx_invalidate(&rx_dma[s[i].off], s[i].len);
        sent += xStreamBufferSendFromISR(stream, &rx_dma[s[i].off], s[i].len, &woken);
        want += s[i].len;
    }
    if (sent < want)
    {
        st.rx_drops += want - sent;     // akış dolu: parser yarım çerçeveyi atsın diye dönem artar
        ++st.loss_epoch;
    }
    st.rx_bytes += sent;
    if ((stamps != NULL) && (sent > 0U))
    {
        RxStamp t = { st.rx_bytes, timer_us() };   // bu boşaltmanın son baytı akışta rx_bytes. sırada (A-17)
        if (xQueueSendFromISR(stamps, &t, &woken) != pdPASS)
        {
            ++st.rx_ts_drops;
        }
    }
    rx_last = uart_rx_next_last(pos, RX_DMA_SIZE);
    portYIELD_FROM_ISR(woken);
}

/* ORE/FE/NE ya da DMA hatası: bayt kaybı olmuş olabilir. HAL alımı durdurduysa yeniden kurmayı dener. */
void uart_rx_error_isr(void)
{
    ++st.rx_errors;
    ++st.loss_epoch;
    if (huart1.RxState == HAL_UART_STATE_READY)
    {
        rx_last = 0U;                   // DMA tamponun başından yeniden yazar
        if (HAL_UARTEx_ReceiveToIdle_DMA(&huart1, rx_dma, RX_DMA_SIZE) != HAL_OK)
        {
            rearm_needed = 1U;          // ISR artık RX'e dokunmaz; link_task devralır
        }
    }
}

int uart_link_rx_rearm_needed(void)
{
    return rearm_needed;
}

/* rearm_needed iken ISR RX'e dokunmadığı için tek yazar link_task'tır. */
int uart_link_rx_restart(void)
{
    (void)HAL_UART_AbortReceive(&huart1);
    rx_last = 0U;
    if (HAL_UARTEx_ReceiveToIdle_DMA(&huart1, rx_dma, RX_DMA_SIZE) != HAL_OK)
    {
        taskENTER_CRITICAL();
        ++st.rx_rearm_fail;             // ISR bu sırada RX kapalı olduğu için yazmaz; yine de tutarlı artış
        taskEXIT_CRITICAL();
        return 0;
    }
    rearm_needed = 0U;
    return 1;
}

uint32_t uart_rx_loss_epoch(void)
{
    return st.loss_epoch;               // 32 bit hizalı okuma atomiktir
}

void uart_rx_stats(UartRxStats *out)
{
    taskENTER_CRITICAL();               // BASEPRI 5: USART1/DMA ISR'ları bu sırada çalışmaz
    out->rx_bytes = st.rx_bytes;
    out->rx_drops = st.rx_drops;
    out->rx_errors = st.rx_errors;
    out->rx_rearm_fail = st.rx_rearm_fail;
    out->loss_epoch = st.loss_epoch;
    out->rx_ts_drops = st.rx_ts_drops;
    taskEXIT_CRITICAL();
}

/* Tampon 32 B hizalı olmalı; temizlenen aralık tamponun sonunu satır katına yuvarlar. */
int uart_tx_start(const uint8_t *buf, uint16_t len)
{
    uint32_t a = (uint32_t)buf & ~31U;
    uint32_t end = ((uint32_t)buf + len + 31U) & ~31U;
    SCB_CleanDCache_by_Addr((uint32_t *)a, (int32_t)(end - a));
    return (HAL_UART_Transmit_DMA(&huart1, buf, len) == HAL_OK) ? 1 : 0;
}

void uart_tx_abort(void)
{
    (void)HAL_UART_AbortTransmit(&huart1);
}

const uint8_t *uart_rx_dma_buffer(void)
{
    return rx_dma;
}
