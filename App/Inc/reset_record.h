/* Reset kaydı (09_Watchdog 6, 7.1): yedek SRAM'deki tek kaydın saf yardımcıları.
   Saf modül: watchdog.c (kart) ve host testi (HT-RR) aynı kaynağı derler; donanıma dokunmaz. */
#ifndef RESET_RECORD_H
#define RESET_RECORD_H

#include <stdint.h>

#define RESET_MAGIC        0x57444737U  // "WDG7"
#define RESET_VERSION      1U
#define RESET_STREAK_MAX   100U         // ardışık IWDG sayacı burada doyar
#define RESET_MAINT_STREAK 3U           // bu kadar ardışık IWDG reseti: bakım modu (09 bölüm 8)
#define RESET_FILE_LEN     24U          // __FILE__ son 23 karakteri + '\0'

/* RCC_CSR bayrakları (RM0385 5.3.21). Kart tarafı HAL sabitleriyle eşitliği _Static_assert ile denetler. */
#define RR_CSR_BORRSTF     (1UL << 25)
#define RR_CSR_PINRSTF     (1UL << 26)
#define RR_CSR_PORRSTF     (1UL << 27)
#define RR_CSR_SFTRSTF     (1UL << 28)
#define RR_CSR_IWDGRSTF    (1UL << 29)
#define RR_CSR_WWDGRSTF    (1UL << 30)
#define RR_CSR_LPWRRSTF    (1UL << 31)

typedef enum
{
    REASON_NONE = 0,            // 30 s sağlıklı çalıştı
    REASON_STARTUP,             // açılış sürüyor; sonraki açılışta hâlâ buysa not düşülmemiş reset
    REASON_HEALTH_PARSER,
    REASON_HEALTH_CTRL,
    REASON_HEALTH_TX,
    REASON_HARDFAULT,
    REASON_ASSERT,
    REASON_STACK_OVERFLOW,
    REASON_MALLOC_FAILED,
    REASON_IRQ_OFF,
    REASON_STARVATION
} ResetReason;

/* Alan sırası 09_Watchdog 6 ile aynı; CRC magic..stacked_lr baytları üzerinden. */
typedef struct
{
    uint32_t magic;
    uint32_t version;
    uint32_t boot_count;        // her açılışta +1 (enerji kesilince sıfırlanır)
    uint32_t iwdg_streak;       // ardışık IWDG reseti
    uint32_t reason;            // son yazılan neden
    uint32_t uptime_ms;         // neden yazıldığı an
    uint32_t fault_line;
    char fault_file[RESET_FILE_LEN];
    uint32_t cfsr;
    uint32_t hfsr;
    uint32_t mmfar;
    uint32_t bfar;
    uint32_t stacked_pc;
    uint32_t stacked_lr;
    uint32_t crc;               // CRC-16/CCITT-FALSE, üst 16 bit 0
} ResetRecord;

/* Bağlantı anahtarı kaydı (A2, 08_Protokol 2.5): PC'nin KEY_SET ile yüklediği uzun dönem anahtar. Yedek SRAM'de reset
   kaydından sonra (KEY_RECORD_WORD); reset ve watchdog'dan sağ çıkar, enerji kesilince silinir, kart derlenmiş anahtara
   (link_key.h) döner. */
#define KEY_MAGIC          0x4B455931U  // "KEY1"
#define KEY_RECORD_WORD    64U          // yedek SRAM'de 256. bayt (reset kaydı 80 B)

typedef struct
{
    uint32_t magic;
    uint8_t key[16];
    uint32_t crc;               // CRC-16/CCITT-FALSE magic..key, üst 16 bit 0
} KeyRecord;

/* Açılışta reset_record_update'in RAM'e bıraktığı özet (HELLO_RSP, RESET_INFO). */
typedef struct
{
    uint32_t prev_reason;       // bu açılıştan önceki kayıtlı neden
    uint32_t csr;               // RCC_CSR kopyası (bayraklar silinmeden)
    uint8_t was_valid;          // kayıt magic + sürüm + CRC ile geçerliydi
    uint8_t maint;              // iwdg_streak >= RESET_MAINT_STREAK
} ResetBoot;

uint32_t reset_record_crc(const ResetRecord *r);                        // magic..stacked_lr üzerinden CRC
int reset_record_valid(const ResetRecord *r);                           // geçerliyse 1
void reset_record_seal(ResetRecord *r);                                 // crc alanını yeniden yazar
void reset_record_update(ResetRecord *r, uint32_t csr, ResetBoot *out); // açılış adımı (09 7.1)
void reset_record_set_file(ResetRecord *r, const char *file);          // dosya adının son 23 karakteri
void key_record_seal(KeyRecord *k, const uint8_t key[16]);             // magic, anahtar ve CRC yazılır
int key_record_valid(const KeyRecord *k);                              // magic ve CRC tutuyorsa 1

#endif
