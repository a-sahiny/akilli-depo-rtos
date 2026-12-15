/* rx_ring.c host testi (HT-RXR, 13_Test_Plani 3; 07 A-01).
   Test koşulları:
   01 pos == last: parça yok (0)
   02 ileri yazma (last < pos): tek parça [last, pos)
   03 sarma (pos < last, pos > 0): iki parça [last, size) ve [0, pos)
   04 TC olayı (pos == size): tek parça [last, size); sonraki last 0
   05 geçersiz giriş (pos > size, last >= size, size 0): parça yok; yeni bayt toplamı her durumda doğru
   06 uart_rx_dma_pos: NDTR kalan = size -> 0, 1 -> size-1, 0 -> size, > size -> 0
   07 olay sırası (H-24): HT/TC bekleyen IDLE'dan sonra işlenince canlı yerle boşaltılan baytlar yazılanla birebir
      aynı (tekrar yok, kayıp yok); HAL'in sabit HT/TC değeriyle aynı sıra fazla bayt verir (test hatayı yakalar);
      2000 baytlık rastgele olay sırasında (HT/TC en çok yarım tampon gecikmeli) teslim = yazılan */
#include "rx_ring.h"

#include <assert.h>
#include <stdio.h>

enum { SIZE = 1024 };
enum { SIM = 16, SIM_OUT = 4096 };

/* Benzetim: DMA SIM baytlık halkaya 0, 1, 2, ... yazar; ISR olayları halkayı boşaltır. */
typedef struct
{
    uint8_t ring[SIM];
    uint16_t w;                 // DMA'nın sıradaki yazma yeri
    uint16_t last;              // uart_link.c'deki rx_last
    uint8_t out[SIM_OUT];
    unsigned n_out;
} Sim;

static void sim_write(Sim *m, uint8_t b)
{
    m->ring[m->w] = b;
    m->w = (uint16_t)((m->w + 1U) % SIM);
}

/* NDTR: kalan; yer 0 iken dairesel kipte SIM'e yeniden yüklenmiştir. */
static uint16_t sim_remaining(const Sim *m)
{
    return (uint16_t)(SIM - m->w);
}

/* uart_rx_drain'in saf karşılığı: pos'a kadar yeni baytları out'a ekler. */
static void sim_drain(Sim *m, uint16_t pos)
{
    RxSpan s[2];
    uint8_t n = uart_rx_spans(m->last, pos, SIM, s);
    for (uint8_t i = 0; i < n; ++i)
    {
        for (uint16_t k = 0; k < s[i].len; ++k)
        {
            assert(m->n_out < SIM_OUT);
            m->out[m->n_out++] = m->ring[s[i].off + k];
        }
    }
    m->last = uart_rx_next_last(pos, SIM);
}

static void sim_drain_live(Sim *m)
{
    sim_drain(m, uart_rx_dma_pos(sim_remaining(m), SIM));
}

/* Teslim edilen baytlar 0, 1, 2, ... sırasında ve n tane mi. */
static int sim_exact(const Sim *m, unsigned n)
{
    if (m->n_out != n)
    {
        return 0;
    }
    for (unsigned i = 0; i < n; ++i)
    {
        if (m->out[i] != (uint8_t)i)
        {
            return 0;
        }
    }
    return 1;
}

/* 07: IDLE önce, HT (ya da TC) sonra işlenir; live = 1 canlı yer, 0 HAL'in sabit değeri.
   Doğruysa 0, değilse teslim edilen bayt sayısı. */
static unsigned late_event(int live, int tc)
{
    Sim m = {0};
    unsigned n = tc ? (SIM + 2U) : (SIM / 2U + 1U);   // HT: yarıyı 1 geçti; TC: sardı, 2 bayt daha
    for (unsigned i = 0; i < n; ++i)
    {
        sim_write(&m, (uint8_t)i);
        if (tc && (i == SIM / 2U - 1U))
        {
            sim_drain_live(&m);                     // HT zamanında işlendi
        }
    }
    sim_drain_live(&m);                             // IDLE (USART1 IRQ 37 önce)
    if (live)
    {
        sim_drain_live(&m);                         // gecikmiş HT/TC (DMA2_S2 IRQ 58), canlı yer
    }
    else
    {
        sim_drain(&m, tc ? (uint16_t)SIM : (uint16_t)(SIM / 2U));   // HAL'in sabit değeri
    }
    return sim_exact(&m, n) ? 0U : m.n_out;
}

/* Parçaların toplam uzunluğu. */
static unsigned total(const RxSpan *s, uint8_t n)
{
    unsigned t = 0U;
    for (uint8_t i = 0; i < n; ++i)
    {
        t += s[i].len;
    }
    return t;
}

int main(void)
{
    RxSpan s[2];

    /* 01 */
    assert(uart_rx_spans(0, 0, SIZE, s) == 0);
    assert(uart_rx_spans(700, 700, SIZE, s) == 0);

    /* 02 */
    assert(uart_rx_spans(0, 13, SIZE, s) == 1);
    assert(s[0].off == 0 && s[0].len == 13);
    assert(uart_rx_spans(500, 512, SIZE, s) == 1);
    assert(s[0].off == 500 && s[0].len == 12);
    assert(uart_rx_next_last(512, SIZE) == 512);

    /* 03 */
    assert(uart_rx_spans(1000, 30, SIZE, s) == 2);
    assert(s[0].off == 1000 && s[0].len == 24);
    assert(s[1].off == 0 && s[1].len == 30);
    assert(total(s, 2) == 54);

    /* 04 */
    assert(uart_rx_spans(512, SIZE, SIZE, s) == 1);
    assert(s[0].off == 512 && s[0].len == 512);
    assert(uart_rx_next_last(SIZE, SIZE) == 0);
    assert(uart_rx_spans(0, SIZE, SIZE, s) == 1);
    assert(s[0].len == SIZE);

    /* 05 */
    assert(uart_rx_spans(0, SIZE + 1, SIZE, s) == 0);
    assert(uart_rx_spans(SIZE, 5, SIZE, s) == 0);
    assert(uart_rx_spans(0, 5, 0, s) == 0);

    /* Bütün (last, pos) çiftlerinde toplam = dairesel uzaklık */
    for (unsigned last = 0; last < SIZE; last += 7)
    {
        for (unsigned pos = 1; pos <= SIZE; pos += 5)
        {
            uint8_t n = uart_rx_spans((uint16_t)last, (uint16_t)pos, SIZE, s);
            unsigned want = (pos >= last) ? (pos - last) : (SIZE - last + pos);
            if (pos == last)
            {
                want = 0U;
            }
            assert(total(s, n) == want);
            for (uint8_t i = 0; i < n; ++i)
            {
                assert(s[i].off + s[i].len <= SIZE);
            }
        }
    }

    /* 06 */
    assert(uart_rx_dma_pos(SIZE, SIZE) == 0);
    assert(uart_rx_dma_pos(1, SIZE) == SIZE - 1);
    assert(uart_rx_dma_pos(0, SIZE) == SIZE);
    assert(uart_rx_dma_pos(SIZE + 5, SIZE) == 0);
    assert(uart_rx_dma_pos(600, SIZE) == SIZE - 600);

    /* 07: tek olay sırası */
    assert(late_event(1, 0) == 0U);                 // canlı yer: HT geç gelince tekrar yok
    assert(late_event(1, 1) == 0U);                 // canlı yer: TC geç gelince tekrar yok
    assert(late_event(0, 0) > SIM / 2U + 1U);       // sabit size/2: eski baytlar yeniden (eski hata)
    assert(late_event(0, 1) > SIM + 2U);            // sabit size: eski baytlar yeniden (eski hata)

    /* 07: rastgele olay sırası, HT/TC en çok yarım tampon gecikmeli, IDLE ara ara */
    {
        Sim m = {0};
        uint32_t rnd = 12345U;
        int pend = 0;
        unsigned due = 0U;
        const unsigned total_bytes = 2000U;
        for (unsigned i = 0; i < total_bytes; ++i)
        {
            sim_write(&m, (uint8_t)i);
            rnd = rnd * 1103515245U + 12345U;
            if ((m.w == SIM / 2U) || (m.w == 0U))
            {
                assert(pend == 0);                  // önceki HT/TC işlenmeden yenisi gelmez
                pend = 1;
                due = i + ((rnd >> 16) % (SIM / 2U));
            }
            if ((rnd >> 8) % 5U == 0U)
            {
                sim_drain_live(&m);                 // IDLE
            }
            if (pend && (i >= due))
            {
                sim_drain_live(&m);                 // geç işlenen HT/TC
                pend = 0;
            }
        }
        sim_drain_live(&m);
        assert(sim_exact(&m, total_bytes));
    }

    printf("PASS rx_ring (HT-RXR-01..07)\n");
    return 0;
}
