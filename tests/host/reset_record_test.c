/* reset_record.c host testi (HT-RR, 09_Watchdog 11).
   Test koşulları:
   01 CRC: mühürlenen kayıt geçerli; herhangi bir bayt değişince geçersiz; crc alanı CRC'ye girmez
   02 Bozuk / ilk enerji kaydı: sıfırdan başlar (magic, sürüm), boot_count 1, was_valid 0, önceki neden NONE
   03 IWDG reseti: streak +1, 100'de doyar; 3. ardışıkta maint = 1
   04 IWDG dışı reset (POR, NRST, yazılım): streak 0; önceki neden döner; yeni neden STARTUP; boot_count artar
   05 Dosya adı: uzun yolda son 23 karakter, kısa adda aynen, her durumda '\0' ile biter */
#include "reset_record.h"

#include <assert.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>

int main(void)
{
    ResetRecord r;
    ResetBoot b;

    /* 02: rastgele içerikli (ilk enerji) kayıt */
    memset(&r, 0xA5, sizeof(r));
    reset_record_update(&r, RR_CSR_PORRSTF | RR_CSR_PINRSTF, &b);
    assert(b.was_valid == 0);
    assert(b.prev_reason == REASON_NONE);
    assert(r.magic == RESET_MAGIC && r.version == RESET_VERSION);
    assert(r.boot_count == 1 && r.iwdg_streak == 0 && r.reason == REASON_STARTUP);
    assert(b.csr == (RR_CSR_PORRSTF | RR_CSR_PINRSTF));
    assert(reset_record_valid(&r) == 1);

    /* 01 */
    assert((r.crc & 0xFFFF0000U) == 0U);
    for (size_t i = 0; i < offsetof(ResetRecord, crc); ++i)
    {
        ResetRecord c = r;
        ((uint8_t *)&c)[i] ^= 0x01U;
        assert(reset_record_valid(&c) == 0);
    }
    ResetRecord c = r;
    c.crc ^= 0x10000U;                      // üst 16 bit kullanılmaz ama eşitlik bozulur
    assert(reset_record_valid(&c) == 0);

    /* 03: art arda IWDG; araya neden yazılır (supervisor gibi) */
    r.reason = REASON_HEALTH_CTRL;
    reset_record_seal(&r);
    reset_record_update(&r, RR_CSR_IWDGRSTF | RR_CSR_PINRSTF, &b);
    assert(b.was_valid == 1 && b.prev_reason == REASON_HEALTH_CTRL);
    assert(r.iwdg_streak == 1 && b.maint == 0 && r.boot_count == 2);
    reset_record_update(&r, RR_CSR_IWDGRSTF, &b);
    assert(r.iwdg_streak == 2 && b.maint == 0);
    assert(b.prev_reason == REASON_STARTUP);   // not düşülmemiş reset
    reset_record_update(&r, RR_CSR_IWDGRSTF, &b);
    assert(r.iwdg_streak == 3 && b.maint == 1);
    for (int i = 0; i < 200; ++i)
    {
        reset_record_update(&r, RR_CSR_IWDGRSTF, &b);
    }
    assert(r.iwdg_streak == RESET_STREAK_MAX);
    assert(r.boot_count == 204);            // 1 (ilk) + 3 + 200

    /* 04 */
    const uint32_t others[] = { RR_CSR_PORRSTF, RR_CSR_PINRSTF, RR_CSR_SFTRSTF, RR_CSR_BORRSTF };
    for (size_t i = 0; i < sizeof(others) / sizeof(others[0]); ++i)
    {
        r.reason = REASON_ASSERT;
        r.iwdg_streak = 5;
        reset_record_seal(&r);
        uint32_t before = r.boot_count;
        reset_record_update(&r, others[i], &b);
        assert(b.was_valid == 1 && b.prev_reason == REASON_ASSERT);
        assert(r.iwdg_streak == 0 && b.maint == 0);
        assert(r.reason == REASON_STARTUP && r.boot_count == before + 1);
        assert(reset_record_valid(&r) == 1);
    }

    /* 05 */
    reset_record_set_file(&r, "C:/Users/x/RTOS_Final_Project/App/Src/bringup.c");
    assert(strlen(r.fault_file) == RESET_FILE_LEN - 1);
    assert(strcmp(r.fault_file, "Project/App/Src/bringup.c" + 2) == 0);
    reset_record_set_file(&r, "main.c");
    assert(strcmp(r.fault_file, "main.c") == 0);
    reset_record_set_file(&r, NULL);
    assert(r.fault_file[0] == '\0');

    printf("PASS reset_record (HT-RR-01..05)\n");
    return 0;
}
