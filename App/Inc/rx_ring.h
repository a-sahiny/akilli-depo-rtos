/* UART RX dairesel DMA tamponunda yeni baytların yeri (07 A-01). Saf modül: uart_rx_drain (ISR) çağırır,
   aynı kaynak host testinde (HT-RXR) derlenir. Tamponu DMA yazar, CPU yalnız okur. */
#ifndef RX_RING_H
#define RX_RING_H

#include <stdint.h>

typedef struct
{
    uint16_t off;               // tampon içindeki başlangıç
    uint16_t len;               // bayt sayısı
} RxSpan;

/* last: önceki boşaltmanın bittiği yer, pos: DMA'nın yazdığı yer (0..size, uart_rx_dma_pos).
   0, 1 ya da 2 parça döndürür; pos > size ya da last >= size geçersizdir (0 parça). */
uint8_t uart_rx_spans(uint16_t last, uint16_t pos, uint16_t size, RxSpan out[2]);

/* Boşaltmadan sonraki last: pos tamponun sonuysa (TC olayı) 0, değilse pos. */
uint16_t uart_rx_next_last(uint16_t pos, uint16_t size);

/* DMA'nın o anki yazma yeri, NDTR'deki kalan sayıdan: size - remaining. remaining == size (yeni sarmış) ya da
   geçersiz (> size) ise 0. HAL'in HT/TC olayında verdiği sabit size/2 ve size yerine kullanılır (H-24). */
uint16_t uart_rx_dma_pos(uint16_t remaining, uint16_t size);

#endif
