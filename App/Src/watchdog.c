/* IWDG başlatma/besleme ve yedek SRAM'deki reset kaydı (09_Watchdog 7.1, 7.2, 7.8).
   Kayda yazanlar: boot_capture (açılış), supervisor (watchdog_note, boot_mark_healthy), fatal ve istisna yolları
   (IRQ kapalı). Yedek SRAM aygıt belleğidir: yalnız hizalı 32 bit erişim, kayıt RAM kopyası üzerinde değiştirilir. */
#include "watchdog.h"
#include "board.h"
#include "app_config.h"

#include "FreeRTOS.h"
#include "task.h"

#include <string.h>

_Static_assert(RR_CSR_IWDGRSTF == RCC_CSR_IWDGRSTF, "RCC_CSR bayrak konumu");
_Static_assert(RR_CSR_PINRSTF == RCC_CSR_PINRSTF, "RCC_CSR bayrak konumu");
_Static_assert(RR_CSR_SFTRSTF == RCC_CSR_SFTRSTF, "RCC_CSR bayrak konumu");
_Static_assert(sizeof(ResetRecord) % 4U == 0U, "kayıt 32 bit kelimelerle kopyalanır");
_Static_assert(sizeof(ResetRecord) <= 4096U, "yedek SRAM 4 KB");

#define RECORD_WORDS (sizeof(ResetRecord) / 4U)

static volatile uint32_t *const bkp = (volatile uint32_t *)BKPSRAM_BASE;   // 0x4002_4000
static ResetBoot boot;              // boot_capture yazar, sonra yalnız okunur
static uint32_t start_cycles;       // IWDG başlatıldığı andaki DWT sayacı

/* Yedek SRAM'den RAM'e kelime kelime kopya (aygıt belleğinde hizasız erişim hata verir). */
static void rec_load(ResetRecord *r)
{
    uint32_t *d = (uint32_t *)r;
    for (uint32_t i = 0; i < RECORD_WORDS; ++i)
    {
        d[i] = bkp[i];
    }
}

/* RAM kopyasını yedek SRAM'e yazar; __DSB yazmaların resetten önce bitmesini sağlar. */
static void rec_store(const ResetRecord *r)
{
    const uint32_t *s = (const uint32_t *)r;
    for (uint32_t i = 0; i < RECORD_WORDS; ++i)
    {
        bkp[i] = s[i];
    }
    __DSB();
}

/* HAL_Init, MPU ve önbellekten önce çalışır: doğrudan kayıt erişimi, HAL çağrısı yok. */
void boot_capture(void)
{
    RCC->APB1ENR |= RCC_APB1ENR_PWREN;
    (void)RCC->APB1ENR;                         // saat açılmadan erişilmesin (okuma geri dönüşü bekler)
    PWR->CR1 |= PWR_CR1_DBP;                    // yedek alanına yazma izni
    RCC->AHB1ENR |= RCC_AHB1ENR_BKPSRAMEN;
    (void)RCC->AHB1ENR;

    uint32_t csr = RCC->CSR;                    // HAL bayrakları silmeden önceki kopya
    ResetRecord r;
    rec_load(&r);
    reset_record_update(&r, csr, &boot);
    rec_store(&r);
    RCC->CSR |= RCC_CSR_RMVF;                   // bayrakları temizle: bir sonraki reset kendi bayrağını bırakır
}

/* Saat kurulduktan hemen sonra: CubeMX init'leri ve app_start da bekçi altında (09 4.3). */
void watchdog_start(void)
{
#if APP_PROFILE == APP_PROFILE_PRIO_LAB
    return;                                     // öncelik deneyi bilinçli bloklar içerir: IWDG başlatılmaz (Hafta 8 sync gibi)
#endif
#if WDG_DEBUG_FREEZE
    __HAL_DBGMCU_FREEZE_IWDG();
#else
    __HAL_DBGMCU_UNFREEZE_IWDG();
#endif
    IWDG->KR = 0xCCCCU;                         // başlat: reset dışında durdurulamaz
    IWDG->KR = 0x5555U;                         // PR/RLR yazma izni
    IWDG->PR = 4U;                              // /64
    IWDG->RLR = 999U;                           // 1000 sayım: LSI 47/32/17 kHz -> 1,36/2,00/3,77 s
    uint32_t t0 = HAL_GetTick();
    while (IWDG->SR != 0U)                      // PR/RLR güncellemesi LSI hızında biter
    {
        if ((uint32_t)(HAL_GetTick() - t0) > 100U)
        {
            fatal(__FILE__, __LINE__);
        }
    }
    IWDG->KR = 0xAAAAU;                         // ilk yükleme (scheduler öncesi tek istisna)

    CoreDebug->DEMCR |= CoreDebug_DEMCR_TRCENA_Msk;
    DWT->LAR = 0xC5ACCE55U;                     // M7 yazılım kilidi: hata ayıklayıcısız açılışta DWT yazmaları yok sayılır (H-27)
    DWT->CYCCNT = 0U;
    DWT->CTRL |= DWT_CTRL_CYCCNTENA_Msk;        // ilk beslemeye kadar geçen süre (WD-02) için
    start_cycles = DWT->CYCCNT;
}

void watchdog_feed(void)
{
    IWDG->KR = 0xAAAAU;
}

/* DWT 216 MHz'de 19,9 s'de sarar; ilk besleme 1,36 s içinde olmak zorunda olduğundan yeterli. */
uint32_t watchdog_ms_since_start(void)
{
    return (uint32_t)(DWT->CYCCNT - start_cycles) / (SystemCoreClock / 1000U);
}

/* Task bağlamında kısa kritik bölge: fatal yolu IRQ kapalı yazarsa onunla karışmaz. */
void watchdog_note(uint32_t reason)
{
    ResetRecord r;
    taskENTER_CRITICAL();
    rec_load(&r);
    r.reason = reason;
    r.uptime_ms = HAL_GetTick();
    reset_record_seal(&r);
    rec_store(&r);
    taskEXIT_CRITICAL();
}

/* fatal ve kanca yolları: IRQ zaten kapalı, RTOS çağrısı yok. */
void watchdog_note_fault(uint32_t reason, const char *file, uint32_t line)
{
    ResetRecord r;
    rec_load(&r);
    r.reason = reason;
    r.uptime_ms = HAL_GetTick();
    r.fault_line = line;
    reset_record_set_file(&r, file);
    reset_record_seal(&r);
    rec_store(&r);
}

/* CubeMX HardFault_Handler ve MemManage_Handler'dan tek satırla çağrılır; döner, CubeMX'in döngüsü IWDG resetini bekler.
   MemManage HardFault'a yükselmez: HAL_MPU_Enable onu ayrıca açıyor. Neden ikisinde de REASON_HARDFAULT; ayrım CFSR'den. */
void fault_note(void)
{
    __disable_irq();
    ResetRecord r;
    rec_load(&r);
    r.cfsr = SCB->CFSR;
    r.hfsr = SCB->HFSR;
    r.mmfar = SCB->MMFAR;
    r.bfar = SCB->BFAR;
    r.stacked_pc = 0U;
    r.stacked_lr = 0U;
    // Tahmin: hata task bağlamındaysa yığılan çerçeve PSP'dedir. PSP RAM içinde değilse (scheduler öncesi) okunmaz.
    uint32_t psp = __get_PSP();
    if ((psp >= 0x20000000U) && (psp <= (0x20050000U - 32U)) && ((psp & 3U) == 0U))
    {
        const uint32_t *frame = (const uint32_t *)psp;
        r.stacked_lr = frame[5];
        r.stacked_pc = frame[6];
    }
    r.reason = REASON_HARDFAULT;
    r.uptime_ms = HAL_GetTick();
    r.fault_line = 0U;
    reset_record_set_file(&r, NULL);
    reset_record_seal(&r);
    rec_store(&r);
}

void boot_mark_healthy(void)
{
    ResetRecord r;
    taskENTER_CRITICAL();
    rec_load(&r);
    r.iwdg_streak = 0U;
    r.reason = REASON_NONE;
    reset_record_seal(&r);
    rec_store(&r);
    taskEXIT_CRITICAL();
}

const ResetBoot *watchdog_boot(void)
{
    return &boot;
}

void watchdog_record_copy(ResetRecord *out)
{
    taskENTER_CRITICAL();
    rec_load(out);
    taskEXIT_CRITICAL();
}

/* ---------- bağlantı anahtarı kaydı (A2) ---------- */

#define KEY_WORDS (sizeof(KeyRecord) / 4U)

/* Yedek SRAM'deki anahtar kaydı geçerliyse anahtarı verir. boot_capture yedek SRAM saatini ve yazma iznini açmıştır. */
int key_store_load(uint8_t key[16])
{
    KeyRecord k;
    uint32_t *d = (uint32_t *)&k;

    for (uint32_t i = 0; i < KEY_WORDS; ++i)
    {
        d[i] = bkp[KEY_RECORD_WORD + i];
    }
    if (key_record_valid(&k) == 0)
    {
        return 0;
    }
    memcpy(key, k.key, sizeof(k.key));
    return 1;
}

/* Yeni anahtarı kelime kelime yazar; __DSB yazmaların bitmesini sağlar. */
void key_store_save(const uint8_t key[16])
{
    KeyRecord k;
    const uint32_t *s = (const uint32_t *)&k;

    key_record_seal(&k, key);
    for (uint32_t i = 0; i < KEY_WORDS; ++i)
    {
        bkp[KEY_RECORD_WORD + i] = s[i];
    }
    __DSB();
}
