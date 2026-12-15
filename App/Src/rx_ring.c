/* Dairesel DMA tamponunda yeni bayt parçaları (07 A-01). ISR'dan çağrılır: döngü yok, sabit süre. */
#include "rx_ring.h"

/* Yeni baytları en çok iki parça olarak verir. HT kesmesi yarım tamponda bir olay ürettiği için
   iki olay arasında tamponun tamamı dolup taşmaz; pos == last "yeni bayt yok" demektir.
   pos geriye gitmiş görünürse sarma sayılır: bu yüzden pos her zaman canlı DMA sayacından gelmelidir. */
uint8_t uart_rx_spans(uint16_t last, uint16_t pos, uint16_t size, RxSpan out[2])
{
    if ((size == 0U) || (last >= size) || (pos > size) || (pos == last))
    {
        return 0U;
    }

    if (pos > last)
    {
        out[0].off = last;
        out[0].len = (uint16_t)(pos - last);
        return 1U;
    }

    out[0].off = last;                          // sarma: önce tamponun sonuna kadar
    out[0].len = (uint16_t)(size - last);
    if (pos == 0U)
    {
        return 1U;
    }
    out[1].off = 0U;                            // sonra baştan pos'a kadar
    out[1].len = pos;
    return 2U;
}

/* TC olayında pos == size gelir; bir sonraki yazma tamponun başından olur. */
uint16_t uart_rx_next_last(uint16_t pos, uint16_t size)
{
    if (pos >= size)
    {
        return 0U;
    }
    return pos;
}

/* NDTR kalan sayıyı tutar; dairesel kipte sona gelince size'a yeniden yüklenir (yer 0). */
uint16_t uart_rx_dma_pos(uint16_t remaining, uint16_t size)
{
    if (remaining >= size)
    {
        return 0U;
    }
    return (uint16_t)(size - remaining);
}
