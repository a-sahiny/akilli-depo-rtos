/* Kart katmanı: TIM2 zamanı, RNG oturumu, SDRAM açılış dizisi ve tek ölüm noktası (09_Watchdog 7.8).
   fatal ve kanca yolları RTOS API çağırmaz; IRQ kapalı yazar ve IWDG resetini bekler. */
#include "board.h"
#include "watchdog.h"
#include "app_config.h"

#include <stdint.h>

/* SDRAM açılışı: sıra ST kart BSP'sinden (stm32746g_discovery_sdram.c, FW_F7 1.17.4), değerler veri sayfalarından.
   SDCLK = HCLK / 3 = 72 MHz: DS10916 Rev 5 FMC_SDCLK en çok 100 MHz (3,0-3,6 V); IS42S32400F Rev. D -6, CAS 2 için tCK >= 10 ns. */
#define SDRAM_CMD_TIMEOUT   0xFFFFU     // HAL tick (ms) cinsinden üst sınır, BSP SDRAM_TIMEOUT
#define SDRAM_REFRESH_COUNT 1017U       // (1017 + 20) / 72 MHz = 14,4 us < 64 ms / 4096 satır = 15,6 us (%8 pay)
#define SDRAM_MODE_REG      0x0220U     // burst 1, sıralı, CAS 2, standart, tekli yazma (FMC CASLatency ile aynı olmalı)

volatile const char *fatal_file;        // debugger'da görülsün diye
volatile int fatal_line;
static volatile uint8_t sdram_ready;    // tek yazar board_sdram_init; fatal okur

/* Ön kare tamponunun üst 22 satırını kırmızıya boyar: RTOS ve DMA2D olmadan, CPU ile (SDRAM önbelleksiz). */
static void fatal_paint(void)
{
    if (sdram_ready == 0U)
    {
        return;                         // SDRAM açılmadan yazmak anlamsız
    }
    volatile uint16_t *fb = (volatile uint16_t *)LTDC_Layer1->CFBAR;
#if LCD_ROTATE_180
    fb += LCD_W * (LCD_H - 22U);        // döndürülmüş ekranda kullanıcının gördüğü üst kenar panelin alt satırları
#endif
    for (uint32_t i = 0; i < (LCD_W * 22U); ++i)
    {
        fb[i] = 0xF800U;                // RGB565 kırmızı
    }
}

/* Kaydı yazar, LD1'i (PI1, SPI2_SCK ile ortak) yakar, sonsuz döngüde IWDG resetini bekler. */
static void fatal_reason(uint32_t reason, const char *file, uint32_t line) __attribute__((noreturn));
static void fatal_reason(uint32_t reason, const char *file, uint32_t line)
{
    __disable_irq();
    fatal_file = file;
    fatal_line = (int)line;
    watchdog_note_fault(reason, file, line);
    GPIOI->MODER = (GPIOI->MODER & ~(3UL << (1U * 2U))) | (1UL << (1U * 2U));   // PI1 genel çıkış
    GPIOI->BSRR = GPIO_PIN_1;
    fatal_paint();
    for (;;)
    {
        __NOP();
    }
}

void fatal(const char *file, int line)
{
    fatal_reason(REASON_ASSERT, file, (uint32_t)line);
}

/* CubeMX freertos.c kancalarından (USER CODE 4/5) çağrılır; görev adı dosya alanına yazılır. */
void board_stack_overflow(const char *task_name)
{
    fatal_reason(REASON_STACK_OVERFLOW, task_name, 0U);
}

void board_malloc_failed(void)
{
    fatal_reason(REASON_MALLOC_FAILED, __FILE__, (uint32_t)__LINE__);
}

/* CubeMX TIM2'yi PSC 107 ile kurar: 108 MHz / 108 = 1 MHz, 32 bit serbest sayaç. */
void board_timer_start(void)
{
    if (HAL_TIM_Base_Start(&htim2) != HAL_OK)
    {
        fatal(__FILE__, __LINE__);
    }
}

uint32_t timer_us(void)
{
    return TIM2->CNT;
}

/* RNG hata verirse DWT sayacından türetilir; 0 "oturum yok" anlamına geldiği için kullanılmaz. */
uint16_t board_session_new(void)
{
    uint32_t v = 0U;
    if (HAL_RNG_GenerateRandomNumber(&hrng, &v) != HAL_OK)
    {
        v = DWT->CYCCNT * 2654435761U;  // yedek: Knuth çarpımı
    }
    uint16_t s = (uint16_t)(v ^ (v >> 16));
    if (s == 0U)
    {
        s = 1U;
    }
    return s;
}

/* Donanım rastgele sayı üretecinden n bayt (K-27: el sıkışmanın N_kart'ı). Task bağlamında çağrılır: HAL'in zaman aşımı
   HAL tikiyle (scheduler çalışırken işler). RNG hata verirse DWT sayacından karıştırılmış yedek değer (oturum anahtarı
   yine iki tarafın rastgelesine bağlıdır: N_pc PC'den). */
void board_random(uint8_t *out, uint32_t n)
{
    uint32_t i = 0U;

    while (i < n)
    {
        uint32_t v = 0U;
        if (HAL_RNG_GenerateRandomNumber(&hrng, &v) != HAL_OK)
        {
            v = DWT->CYCCNT * 2654435761U;
        }
        for (uint32_t k = 0U; (k < 4U) && (i < n); ++k)
        {
            out[i++] = (uint8_t)(v >> (8U * k));
        }
    }
}

/* BSP_SDRAM_Initialization_sequence ile aynı sıra. HAL_Delay kullanır: RTOS nesnesi yaratılmadan önce çağrılır
   (scheduler başlamadan ilk kritik bölgeden sonra BASEPRI 5'te kalır, TIM6 tiki durur). */
int board_sdram_init(void)
{
    FMC_SDRAM_CommandTypeDef cmd = { 0 };
    cmd.CommandTarget = FMC_SDRAM_CMD_TARGET_BANK1;

    cmd.CommandMode = FMC_SDRAM_CMD_CLK_ENABLE;
    cmd.AutoRefreshNumber = 1U;
    if (HAL_SDRAM_SendCommand(&hsdram1, &cmd, SDRAM_CMD_TIMEOUT) != HAL_OK)
    {
        return 0;
    }
    HAL_Delay(1);                       // en az 100 us güç-açılış beklemesi

    cmd.CommandMode = FMC_SDRAM_CMD_PALL;
    if (HAL_SDRAM_SendCommand(&hsdram1, &cmd, SDRAM_CMD_TIMEOUT) != HAL_OK)
    {
        return 0;
    }

    cmd.CommandMode = FMC_SDRAM_CMD_AUTOREFRESH_MODE;
    cmd.AutoRefreshNumber = 8U;
    if (HAL_SDRAM_SendCommand(&hsdram1, &cmd, SDRAM_CMD_TIMEOUT) != HAL_OK)
    {
        return 0;
    }

    cmd.CommandMode = FMC_SDRAM_CMD_LOAD_MODE;
    cmd.AutoRefreshNumber = 1U;
    cmd.ModeRegisterDefinition = SDRAM_MODE_REG;
    if (HAL_SDRAM_SendCommand(&hsdram1, &cmd, SDRAM_CMD_TIMEOUT) != HAL_OK)
    {
        return 0;
    }

    if (HAL_SDRAM_ProgramRefreshRate(&hsdram1, SDRAM_REFRESH_COUNT) != HAL_OK)
    {
        return 0;
    }
    sdram_ready = 1U;
    return 1;
}

int board_sdram_ready(void)
{
    return sdram_ready;
}
