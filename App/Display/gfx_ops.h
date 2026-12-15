/* Çizim işlem listesi (10_Ekran 4.1): sahne kurucu yazar, yürütücü (kartta DMA2D + CPU, host/PC'de yazılım) çalıştırır.
   Saf modül: donanıma dokunmaz; aynı mantık PC aynasında (p7_kart.js) birebir tekrarlanır. Kırpma ekleme anında yapılır,
   listede ekran ya da kırpma dışına taşan işlem olmaz. */
#ifndef GFX_OPS_H
#define GFX_OPS_H

#include <stdint.h>

#define GFX_OPS_MAX     1536U           // en kötü sahne < 1536 işlem (HT-SC-03, araç simgeli görünüm); 20 B x 1536 = 30 KB
#define GFX_SCREEN_W    480
#define GFX_SCREEN_H    272

enum
{
    GFX_FILL = 1,                       // dikdörtgeni tek renkle doldur
    GFX_COPY,                           // arka plan tamponundan (BG) kopyala
    GFX_MASK                            // A8 maskenin 0 olmayan piksellerine renk yaz (maskeler yalnız 0/255)
};

typedef struct
{
    uint8_t kind;
    uint8_t pad;
    uint16_t color;                     // FILL, MASK: RGB565
    int16_t x;                          // hedef sol üst (ekran)
    int16_t y;
    uint16_t w;
    uint16_t h;
    uint32_t src;                       // MASK: atlas bayt ofseti; COPY: BG'de başlangıç pikseli (y * 480 + x)
    uint16_t stride;                    // MASK: maske satır genişliği; COPY: 480
    uint16_t pad2;
} GfxOp;

typedef struct
{
    GfxOp op[GFX_OPS_MAX];
    uint16_t n;
    uint16_t dropped;                   // sığmayan işlem (0 olmalı)
    int16_t cx0;                        // kırpma [cx0, cx1) x [cy0, cy1)
    int16_t cy0;
    int16_t cx1;
    int16_t cy1;
} GfxList;

void gfx_reset(GfxList *l);                                                        // boş liste, tam ekran kırpma
void gfx_clip(GfxList *l, int x, int y, int w, int h);                             // sonraki işlemlerin kırpması (ekranla kesişimi)
void gfx_fill(GfxList *l, int x, int y, int w, int h, uint16_t color);
void gfx_copy(GfxList *l, int x, int y, int sx, int sy, int w, int h);             // BG (sx, sy) -> ekran (x, y)
void gfx_mask(GfxList *l, uint32_t off, int mw, int mh, int x, int y, uint16_t color);

#endif
