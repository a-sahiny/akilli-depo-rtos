/* Çizim işlem listesi: ekleme ve kırpma (10_Ekran 4.1). Saf; PC aynası aynı kuralları uygular. */
#include "app_config.h"

#if APP_DISPLAY                         // ekran modülü kapalıyken boş derlenir

#include "gfx_ops.h"

#include <stddef.h>

static int imax(int a, int b)
{
    return (a > b) ? a : b;
}

static int imin(int a, int b)
{
    return (a < b) ? a : b;
}

/* Yeni işlem yeri; dolduysa NULL ve dropped++. */
static GfxOp *gfx_slot(GfxList *l)
{
    if (l->n >= GFX_OPS_MAX)
    {
        ++l->dropped;
        return NULL;
    }
    return &l->op[l->n++];
}

void gfx_reset(GfxList *l)
{
    l->n = 0U;
    l->dropped = 0U;
    gfx_clip(l, 0, 0, GFX_SCREEN_W, GFX_SCREEN_H);
}

void gfx_clip(GfxList *l, int x, int y, int w, int h)
{
    l->cx0 = (int16_t)imax(x, 0);
    l->cy0 = (int16_t)imax(y, 0);
    l->cx1 = (int16_t)imin(x + w, GFX_SCREEN_W);
    l->cy1 = (int16_t)imin(y + h, GFX_SCREEN_H);
}

/* (x, y, w, h)'yi kırpar; görünür kısım yoksa 0. Sol/üstten kesilen miktar *dx, *dy'ye yazılır. */
static int clip_rect(const GfxList *l, int *x, int *y, int *w, int *h, int *dx, int *dy)
{
    int x0 = imax(*x, l->cx0);
    int y0 = imax(*y, l->cy0);
    int x1 = imin(*x + *w, l->cx1);
    int y1 = imin(*y + *h, l->cy1);
    if ((x1 <= x0) || (y1 <= y0))
    {
        return 0;
    }
    *dx = x0 - *x;
    *dy = y0 - *y;
    *x = x0;
    *y = y0;
    *w = x1 - x0;
    *h = y1 - y0;
    return 1;
}

void gfx_fill(GfxList *l, int x, int y, int w, int h, uint16_t color)
{
    int dx;
    int dy;
    if (clip_rect(l, &x, &y, &w, &h, &dx, &dy) == 0)
    {
        return;
    }
    GfxOp *o = gfx_slot(l);
    if (o == NULL)
    {
        return;
    }
    o->kind = GFX_FILL;
    o->color = color;
    o->x = (int16_t)x;
    o->y = (int16_t)y;
    o->w = (uint16_t)w;
    o->h = (uint16_t)h;
    o->src = 0U;
    o->stride = 0U;
}

void gfx_copy(GfxList *l, int x, int y, int sx, int sy, int w, int h)
{
    int dx;
    int dy;
    if (clip_rect(l, &x, &y, &w, &h, &dx, &dy) == 0)
    {
        return;
    }
    sx += dx;
    sy += dy;
    if ((sx < 0) || (sy < 0) || ((sx + w) > GFX_SCREEN_W) || ((sy + h) > GFX_SCREEN_H))
    {
        return;                         // kaynak BG dışına taşıyor: çağıran bunu önler (sarsıntı kenarı dolgu ile)
    }
    GfxOp *o = gfx_slot(l);
    if (o == NULL)
    {
        return;
    }
    o->kind = GFX_COPY;
    o->color = 0U;
    o->x = (int16_t)x;
    o->y = (int16_t)y;
    o->w = (uint16_t)w;
    o->h = (uint16_t)h;
    o->src = (uint32_t)(sy * GFX_SCREEN_W + sx);
    o->stride = (uint16_t)GFX_SCREEN_W;
}

void gfx_mask(GfxList *l, uint32_t off, int mw, int mh, int x, int y, uint16_t color)
{
    int w = mw;
    int h = mh;
    int dx;
    int dy;
    if (clip_rect(l, &x, &y, &w, &h, &dx, &dy) == 0)
    {
        return;
    }
    GfxOp *o = gfx_slot(l);
    if (o == NULL)
    {
        return;
    }
    o->kind = GFX_MASK;
    o->color = color;
    o->x = (int16_t)x;
    o->y = (int16_t)y;
    o->w = (uint16_t)w;
    o->h = (uint16_t)h;
    o->src = off + (uint32_t)(dy * mw + dx);
    o->stride = (uint16_t)mw;
}

#endif
