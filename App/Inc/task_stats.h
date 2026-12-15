/* Task süre ölçümü (U3, 12_Performans): her task kendi kaydını yazar (tur başı / sonu, periyodik işin anı), tx_task
   saniyede bir pencereyi alıp sıfırlar ve FreeRTOS'un task başına CPU sayacıyla TASKS (0x91) çerçevesine koyar.
   Saf modül: zaman µs olarak dışarıdan gelir; kayıt başına tek yazar (kendi task'ı), okuyan tx_task (kritik bölgede).
   Host testi HT-TS-01..03; JS çözücü tools/html/pc_kart/kart_modu.js. */
#ifndef TASK_STATS_H
#define TASK_STATS_H

#include <stdint.h>
#include <stddef.h>

#define B2P_TASKS       0x91U           // Kart → PC, 1 Hz (08_Protokol 4.2)
#define TS_ROWS_MAX     8U              // 6 uygulama task'ı + IDLE + Tmr Svc
#define TS_ROW_BYTES    12U             // id, cpu‰, tur, ort, en uzun, sapma, kaçan
#define TS_HEAD_BYTES   5U              // pencere ms, heap boş, satır sayısı (en az heap HEALTH A'da)
#define TS_FRAME_MAX    (TS_HEAD_BYTES + (TS_ROWS_MAX * TS_ROW_BYTES))   // 101 ≤ 101 (şifreli çerçeve, FRAME2_LEN_MAX)

typedef enum
{
    TS_PARSER = 0,
    TS_CTRL,
    TS_TX,
    TS_IMU,
    TS_DISPLAY,
    TS_SUPERVISOR,
    TS_COUNT
} TaskStatId;

typedef enum                            // TASKS çerçevesindeki kimlik (PC tablosu bu sırayla)
{
    TSI_PARSER = 1,
    TSI_CTRL,
    TSI_TX,
    TSI_IMU,
    TSI_DISPLAY,
    TSI_SUPERVISOR,
    TSI_IDLE,
    TSI_TIMER
} TaskStatWireId;

typedef struct
{
    uint32_t period_us;                 // hedef periyot (0: olay güdümlü, sapma ve kaçan ölçülmez)
    uint32_t start_us;                  // açık turun başı
    uint32_t prev_tick_us;              // son periyodik işin anı
    uint8_t in_loop;                    // tur açık
    uint8_t has_tick;                   // en az bir periyodik iş görüldü
    uint32_t loops;                     // pencere: biten tur
    uint32_t sum_us;                    // pencere: tur süreleri toplamı
    uint32_t max_us;                    // pencere: en uzun tur
    uint32_t jit_us;                    // pencere: en büyük periyot sapması |aralık − periyot|
    uint32_t misses;                    // pencere: kaçan periyot (aralık 1,5 periyottan uzun)
    uint32_t max_all_us;                // açılıştan beri en uzun tur
    uint32_t last_us;                   // son tur süresi
    uint32_t miss_all;                  // açılıştan beri kaçan periyot (A17: supervisor kendi penceresinde farkını alır)
} TaskStat;

typedef struct
{
    uint32_t loops;
    uint32_t avg_us;
    uint32_t max_us;
    uint32_t jit_us;
    uint32_t misses;
    uint32_t max_all_us;
} TaskWindow;

typedef struct
{
    uint8_t id;                         // TaskStatWireId
    uint16_t cpu_pm;                    // pencerede CPU payı, binde (FreeRTOS run-time sayacı)
    TaskWindow w;                       // kendi ölçümü (IDLE ve Tmr Svc'de sıfır)
} TaskRow;

void ts_init(TaskStat *t, uint32_t period_us);
void ts_begin(TaskStat *t, uint32_t now_us);            // bloklayan çağrıdan dönüş: tur başı
void ts_end(TaskStat *t, uint32_t now_us);              // bir sonraki bloklayan çağrıdan önce: tur sonu
void ts_tick(TaskStat *t, uint32_t now_us);             // periyodik iş yapıldı (ctrl tiki, telemetri, kare, ...)
void ts_take(TaskStat *t, TaskWindow *w);               // pencereyi kopyalar ve sıfırlar (açılıştan beri en uzun kalır)
/* Pay: delta / toplam × 1000, 0..1000'e sınırlı; toplam 0 ise 0. 32 bit taşmadan (delta ≤ toplam ≤ ~4,29e6 µs). */
uint16_t ts_permille(uint32_t delta, uint32_t total);
/* TASKS yükü (BE): win_ms(2) heap_free(2) n(1), her satır id(1) cpu‰(2) tur(2) ort_us(2) en_uzun_us(2)
   sapma_us(2) kaçan(1). Değerler alanına sığmazsa doyar. Dönüş: yük uzunluğu; n > TS_ROWS_MAX ise 0. */
size_t ts_encode(const TaskRow *rows, uint8_t n, uint32_t win_ms, uint32_t heap_free, uint8_t *out);

#endif
