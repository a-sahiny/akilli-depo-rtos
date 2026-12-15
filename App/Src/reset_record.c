/* Reset kaydının saf yardımcıları (09_Watchdog 7.1). Kayda yalnız watchdog.c yazar; burada donanım yok. */
#include "reset_record.h"
#include "crc16.h"

#include <stddef.h>
#include <string.h>

_Static_assert(sizeof(ResetRecord) == 80U, "ResetRecord boyutu 09_Watchdog 6 ile aynı kalmalı");
_Static_assert(sizeof(ResetRecord) <= (KEY_RECORD_WORD * 4U), "anahtar kaydı reset kaydının üstüne binmemeli");
_Static_assert(sizeof(KeyRecord) == 24U, "KeyRecord 32 bit kelimelerle kopyalanır");

/* CRC, crc alanının önündeki bütün baytları kapsar. */
uint32_t reset_record_crc(const ResetRecord *r)
{
    return crc16_ccitt((const uint8_t *)r, offsetof(ResetRecord, crc));
}

/* Magic, sürüm ve CRC üçü birden tutmalı; ilk enerjide yedek SRAM içeriği belirsizdir. */
int reset_record_valid(const ResetRecord *r)
{
    if ((r->magic != RESET_MAGIC) || (r->version != RESET_VERSION))
    {
        return 0;
    }
    return (r->crc == reset_record_crc(r)) ? 1 : 0;
}

void reset_record_seal(ResetRecord *r)
{
    r->crc = reset_record_crc(r);
}

/* boot_capture sırası: geçersizse sıfırdan başlat, önceki nedeni sakla, sayaçları güncelle, STARTUP yaz. */
void reset_record_update(ResetRecord *r, uint32_t csr, ResetBoot *out)
{
    out->csr = csr;
    out->was_valid = (uint8_t)reset_record_valid(r);
    if (out->was_valid == 0U)
    {
        memset(r, 0, sizeof(*r));
        r->magic = RESET_MAGIC;
        r->version = RESET_VERSION;
        r->reason = REASON_NONE;            // önceki neden bilinmiyor: "yok" sayılır
    }

    out->prev_reason = r->reason;
    ++r->boot_count;

    // IWDG reseti NRST pinini de sürer, PINRSTF birlikte gelir: önce IWDGRSTF'e bakılır (09 7.1)
    if ((csr & RR_CSR_IWDGRSTF) != 0U)
    {
        if (r->iwdg_streak < RESET_STREAK_MAX)
        {
            ++r->iwdg_streak;
        }
    }
    else
    {
        r->iwdg_streak = 0U;
    }

    r->reason = REASON_STARTUP;
    r->uptime_ms = 0U;
    reset_record_seal(r);
    out->maint = (r->iwdg_streak >= RESET_MAINT_STREAK) ? 1U : 0U;
}

/* Yolu kısaltır: tam yol 23 karakterden uzunsa son 23 karakter alınır, her zaman '\0' ile biter. */
void reset_record_set_file(ResetRecord *r, const char *file)
{
    memset(r->fault_file, 0, sizeof(r->fault_file));
    if (file == NULL)
    {
        return;
    }

    size_t n = strlen(file);
    size_t keep = sizeof(r->fault_file) - 1U;
    const char *src = (n > keep) ? (file + (n - keep)) : file;
    memcpy(r->fault_file, src, (n > keep) ? keep : n);
}

/* Anahtar kaydı (A2): CRC magic ve anahtarı kapsar. */
void key_record_seal(KeyRecord *k, const uint8_t key[16])
{
    k->magic = KEY_MAGIC;
    memcpy(k->key, key, sizeof(k->key));
    k->crc = crc16_ccitt((const uint8_t *)k, offsetof(KeyRecord, crc));
}

/* İlk enerjide yedek SRAM belirsizdir: magic ve CRC ikisi birden tutmalı. */
int key_record_valid(const KeyRecord *k)
{
    if (k->magic != KEY_MAGIC)
    {
        return 0;
    }
    return (k->crc == crc16_ccitt((const uint8_t *)k, offsetof(KeyRecord, crc))) ? 1 : 0;
}
