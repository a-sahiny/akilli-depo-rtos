/* Eşdeğerlik sürücüsü: esdeger.js'in ürettiği senaryo dosyasını gerçek frame.c ile koşar.
   Girdi satırları: I (init) | T now epoch (frame_tick) | P now epoch hexbaytlar (frame_push) | E (sayaçları yaz).
   Çıktı: her sink çağrısı için "EV ..." satırı, her E için "CNT ..." satırı; JS kopyasıyla aynı biçim. */
#include "frame.h"

#include <stdio.h>
#include <string.h>

static FrameRx rx;
static char line[200000];
static uint8_t data[100000];

/* FrameSink: sonucu ve başlığı yazar; yük yalnız FRAME_OK'te. */
static void sink(void *ctx, const FrameView *v, FrameResult r)
{
    (void)ctx;
    printf("EV %d %u %u %u %u %u", (int)r, v->ver, v->type, v->len, v->session, v->seq);
    if (r == FRAME_OK)
    {
        printf(" ");
        for (unsigned i = 0; i < v->len; ++i)
        {
            printf("%02x", v->payload[i]);
        }
    }
    printf("\n");
}

int main(void)
{
    while (fgets(line, sizeof line, stdin) != NULL)
    {
        if (line[0] == 'I')
        {
            frame_rx_init(&rx);
        }
        else if (line[0] == 'T')
        {
            unsigned long now;
            unsigned long ep;
            if (sscanf(line + 2, "%lu %lu", &now, &ep) != 2)
            {
                return 2;
            }
            frame_tick(&rx, (uint32_t)now, (uint32_t)ep);
        }
        else if (line[0] == 'P')
        {
            unsigned long now;
            unsigned long ep;
            int off = 0;
            if (sscanf(line + 2, "%lu %lu %n", &now, &ep, &off) != 2)
            {
                return 2;
            }
            const char *h = line + 2 + off;
            size_t n = 0;
            while (h[0] != '\0' && h[0] != '\n' && h[0] != '\r' && n < sizeof data)
            {
                unsigned x;
                if (sscanf(h, "%2x", &x) != 1)
                {
                    return 2;
                }
                data[n++] = (uint8_t)x;
                h += 2;
            }
            frame_push(&rx, data, n, (uint32_t)now, (uint32_t)ep, sink, NULL);
        }
        else if (line[0] == 'E')
        {
            printf("CNT %u %u %u %u %u %u %u st%u n%u\n", (unsigned)rx.frames_ok, (unsigned)rx.crc_err, (unsigned)rx.len_err,
                   (unsigned)rx.frame_timeouts, (unsigned)rx.frame_loss_drop, (unsigned)rx.junk_bytes, (unsigned)rx.resyncs,
                   (unsigned)rx.state, (unsigned)rx.n);
        }
    }
    return 0;
}
