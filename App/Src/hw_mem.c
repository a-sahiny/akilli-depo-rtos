/* SDRAM, LTDC ve DMA2D getirme testleri (HW-03, HW-04, HW-05). Yalnız worker_task çağırır.
   SDRAM MPU bölge 1 ile önbelleksiz Normal bellektir (03_Donanim 4.1): CPU yazmaları önbellek bakımı istemez. */
#include "hw_tests.h"
#include "board.h"
#include "app_config.h"

#include "FreeRTOS.h"
#include "task.h"

#define SDRAM_WORDS   (SDRAM_SIZE / 4U)
#define DMA2D_WAIT_MS 50U               // tam ekran kopya hedefi < 6 ms; x8 pay (10_Ekran 7)
#define CHAIN_N       300U              // 10_Ekran 7: 300 glif zinciri
#define GLYPH_W       8U
#define GLYPH_H       12U

/* DWT sayacından mikro saniye (216 MHz'de 19,9 s'ye kadar doğru). */
static uint32_t cycles_to_us(uint32_t c)
{
    return c / (SystemCoreClock / 1000000U);
}

/* Hata kaydı: yalnız ilk hatanın ayrıntısı saklanır, sayı hepsini sayar. */
static void sdram_fail(SdramResult *r, uint8_t phase, uint32_t addr, uint32_t expect, uint32_t got)
{
    if (r->errors == 0U)
    {
        r->phase = phase;
        r->first_addr = addr;
        r->expect = expect;
        r->got = got;
    }
    ++r->errors;
}

/* Adresten türetilen desen: her kelime farklı, komşu kelimeler bit bit farklı. */
static uint32_t pattern(uint32_t i)
{
    return (i * 0x9E3779B1U) ^ (i << 7);
}

/* Barr'ın gömülü bellek testi sırası: veri yolu (yürüyen 1), adres yolu (2'nin kuvvetleri), tam desen. */
void sdram_test(SdramResult *r)
{
    volatile uint32_t *m = (volatile uint32_t *)SDRAM_BASE;
    uint32_t t0 = timer_us();
    r->phase = 0U;
    r->errors = 0U;
    r->first_addr = 0U;
    r->expect = 0U;
    r->got = 0U;

    for (uint32_t bit = 1U; bit != 0U; bit <<= 1)                // veri yolu: tek adreste 32 desen
    {
        m[0] = bit;
        __DSB();
        if (m[0] != bit)
        {
            sdram_fail(r, 1U, SDRAM_BASE, bit, m[0]);
        }
    }

    for (uint32_t off = 1U; off < SDRAM_WORDS; off <<= 1)          // adres yolu: kısa devre / kopuk hat
    {
        m[off] = 0xAAAAAAAAU;
    }
    m[0] = 0x55555555U;
    __DSB();
    for (uint32_t off = 1U; off < SDRAM_WORDS; off <<= 1)
    {
        if (m[off] != 0xAAAAAAAAU)
        {
            sdram_fail(r, 2U, SDRAM_BASE + off * 4U, 0xAAAAAAAAU, m[off]);
        }
    }

    for (uint32_t i = 0U; i < SDRAM_WORDS; ++i)                    // tam desen
    {
        m[i] = pattern(i);
    }
    __DSB();
    for (uint32_t i = 0U; i < SDRAM_WORDS; ++i)
    {
        uint32_t v = m[i];
        if (v != pattern(i))
        {
            sdram_fail(r, 3U, SDRAM_BASE + i * 4U, pattern(i), v);
        }
    }

    for (uint32_t i = 0U; i < SDRAM_WORDS; ++i)                    // ters desen: her bit iki değeri de görür
    {
        m[i] = ~pattern(i);
    }
    __DSB();
    for (uint32_t i = 0U; i < SDRAM_WORDS; ++i)
    {
        uint32_t v = m[i];
        if (v != ~pattern(i))
        {
            sdram_fail(r, 4U, SDRAM_BASE + i * 4U, ~pattern(i), v);
        }
    }
    r->dur_ms = (timer_us() - t0) / 1000U;
}

/* RGB565 renk çubukları (8 renk) + her 16 pikselde 1 piksel beyaz ızgara. */
static void draw_pattern(volatile uint16_t *fb)
{
    static const uint16_t bars[8] = { 0xFFFFU, 0xFFE0U, 0x07FFU, 0x07E0U, 0xF81FU, 0xF800U, 0x001FU, 0x0000U };
    for (uint32_t y = 0U; y < LCD_H; ++y)
    {
        for (uint32_t x = 0U; x < LCD_W; ++x)
        {
            uint16_t c = bars[(x * 8U) / LCD_W];
            if (((x % 16U) == 0U) || ((y % 16U) == 0U) || (x == LCD_W - 1U) || (y == LCD_H - 1U))
            {
                c = (c == 0xFFFFU) ? 0x0000U : 0xFFFFU;            // ızgara her çubukta görünsün
            }
            fb[y * LCD_W + x] = c;
        }
    }
    __DSB();
}

/* Deseni FB0'a çizer (LTDC katmanı CubeMX'te 0xC000_0000), paneli ve arka ışığı açar, VSYNC kenarlarını sayar.
   Sayım yoklamayla yapılır (en düşük öncelikli task, 1 s); kesme yolu Faz 3 ekran task'ında sınanır. */
void ltdc_test(LtdcResult *r)
{
    draw_pattern((volatile uint16_t *)FB0_ADDR);
    HAL_GPIO_WritePin(LCD_DISP_GPIO_Port, LCD_DISP_Pin, GPIO_PIN_SET);
    HAL_GPIO_WritePin(LCD_BL_CTRL_GPIO_Port, LCD_BL_CTRL_Pin, GPIO_PIN_SET);

    uint32_t frames = 0U;
    uint32_t prev = LTDC->CDSR & LTDC_CDSR_VSYNCS;
    uint32_t t0 = timer_us();
    uint32_t now = t0;
    while ((uint32_t)(now - t0) < 1000000U)
    {
        uint32_t v = LTDC->CDSR & LTDC_CDSR_VSYNCS;
        if ((v != 0U) && (prev == 0U))
        {
            ++frames;
        }
        prev = v;
        now = timer_us();
    }
    r->frames = frames;
    r->window_us = now - t0;
}

/* DMA2D'yi kip ve renk biçimiyle yeniden kurar; kanal ayarı CubeMX'in MX_DMA2D_Init'inden gelir. */
static int dma2d_mode(uint32_t mode, uint32_t out_offset)
{
    hdma2d.Init.Mode = mode;
    hdma2d.Init.ColorMode = DMA2D_OUTPUT_RGB565;
    hdma2d.Init.OutputOffset = out_offset;
    return (HAL_DMA2D_Init(&hdma2d) == HAL_OK) ? 1 : 0;
}

/* Tek işi bitene kadar yoklar; süre DWT ile ölçülür, zaman aşımı hata sayılır. */
static int dma2d_wait(void)
{
    return (HAL_DMA2D_PollForTransfer(&hdma2d, DMA2D_WAIT_MS) == HAL_OK) ? 1 : 0;
}

/* FILL (R2M) ve COPY (M2M) tam ekran, sonra 8x12 A8 glif x 300 karıştırma (M2M_BLEND). */
void dma2d_test(Dma2dResult *r)
{
    r->errors = 0U;
    r->chain_n = 0U;

    uint32_t c0 = DWT->CYCCNT;
    // R2M'de renk ARGB8888 verilir, HAL çıkış biçimine (RGB565) çevirir: mavi
    if (!dma2d_mode(DMA2D_R2M, 0U) || (HAL_DMA2D_Start(&hdma2d, 0xFF0000FFU, FB1_ADDR, LCD_W, LCD_H) != HAL_OK) || !dma2d_wait())
    {
        ++r->errors;
    }
    r->fill_us = cycles_to_us(DWT->CYCCNT - c0);

    hdma2d.LayerCfg[1].InputOffset = 0U;
    hdma2d.LayerCfg[1].InputColorMode = DMA2D_INPUT_RGB565;
    hdma2d.LayerCfg[1].AlphaMode = DMA2D_NO_MODIF_ALPHA;
    hdma2d.LayerCfg[1].InputAlpha = 0xFFU;
    c0 = DWT->CYCCNT;
    if (!dma2d_mode(DMA2D_M2M, 0U) || (HAL_DMA2D_ConfigLayer(&hdma2d, 1U) != HAL_OK) ||
        (HAL_DMA2D_Start(&hdma2d, FB1_ADDR, FB0_ADDR, LCD_W, LCD_H) != HAL_OK) || !dma2d_wait())
    {
        ++r->errors;
    }
    r->copy_us = cycles_to_us(DWT->CYCCNT - c0);

    volatile uint8_t *glyph = (volatile uint8_t *)ATLAS_ADDR;     // basit A8 glif: kenarı opak, içi saydam
    for (uint32_t i = 0U; i < GLYPH_W * GLYPH_H; ++i)
    {
        uint32_t x = i % GLYPH_W;
        uint32_t y = i / GLYPH_W;
        glyph[i] = ((x == 0U) || (y == 0U) || (x == GLYPH_W - 1U) || (y == GLYPH_H - 1U)) ? 0xFFU : 0x40U;
    }
    __DSB();
    hdma2d.LayerCfg[1].InputColorMode = DMA2D_INPUT_A8;            // ön plan: A8 + sabit renk
    hdma2d.LayerCfg[1].AlphaMode = DMA2D_NO_MODIF_ALPHA;
    hdma2d.LayerCfg[1].InputAlpha = 0xFFFFFF00U;                   // A8'de sabit renk (sarı) bu alanda
    hdma2d.LayerCfg[1].InputOffset = 0U;
    hdma2d.LayerCfg[0].InputColorMode = DMA2D_INPUT_RGB565;        // arka plan: kare tamponunun kendisi
    hdma2d.LayerCfg[0].AlphaMode = DMA2D_NO_MODIF_ALPHA;
    hdma2d.LayerCfg[0].InputAlpha = 0xFFU;
    hdma2d.LayerCfg[0].InputOffset = LCD_W - GLYPH_W;
    if (!dma2d_mode(DMA2D_M2M_BLEND, LCD_W - GLYPH_W) || (HAL_DMA2D_ConfigLayer(&hdma2d, 0U) != HAL_OK) ||
        (HAL_DMA2D_ConfigLayer(&hdma2d, 1U) != HAL_OK))
    {
        ++r->errors;
        return;
    }
    c0 = DWT->CYCCNT;
    for (uint32_t k = 0U; k < CHAIN_N; ++k)
    {
        uint32_t x = (k * 37U) % (LCD_W - GLYPH_W);
        uint32_t y = (k * 13U) % (LCD_H - GLYPH_H);
        uint32_t dst = FB0_ADDR + 2U * (y * LCD_W + x);
        if ((HAL_DMA2D_BlendingStart(&hdma2d, ATLAS_ADDR, dst, dst, GLYPH_W, GLYPH_H) != HAL_OK) || !dma2d_wait())
        {
            ++r->errors;
            break;
        }
        ++r->chain_n;
    }
    r->chain_us = cycles_to_us(DWT->CYCCNT - c0);
}
