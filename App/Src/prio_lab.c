/* Öncelik deneyi (APP_PROFILE_PRIO_LAB; şartname slayt 10, docs/05 7, docs/13 10). Hafta 8 sync_lab.c'nin BINARY ve
   MUTEX kipleri: Low bir kaynağı tutarken High aynı kaynağı ister, Medium aynı anda CPU yakar. Binary semaphore'da öncelik
   devri yoktur, High Medium'un bitmesini de bekler (tersinme). Mutex'te Low High'ın önceliğini miras alır, Medium'dan önce
   işini bitirir.
   Veri yolu: USART1 RX DMA -> rx_stream -> lab_console (satır komutu) -> cmd_q -> lab_coordinator -> kapılar ->
   lab_low / lab_medium / lab_high -> iz (kritik bölge) -> res_q -> lab_console -> USART1 TX DMA.
   Sahiplik: UART TX'in tek sahibi lab_console; iz dizisinin yazarları üç deney task'ı (kritik bölgede), okuru koordinatör
   (bütün aktörler bittikten sonra). Ölçülen aralıkta UART yok: iz deney bitince kopyalanır. IWDG bu profilde başlatılmaz
   (watchdog.c): deney bilinçli bloklamalar içerir (Hafta 8 sync profiliyle aynı). */
#include "prio_lab.h"
#include "app_config.h"
#include "app_link.h"
#include "board.h"

#if APP_PROFILE == APP_PROFILE_PRIO_LAB

#include "FreeRTOS.h"
#include "task.h"
#include "queue.h"
#include "semphr.h"
#include "stream_buffer.h"
#include "uart_link.h"

#include <stdio.h>
#include <string.h>

#define LAB_TRACE_N      32U           // iz kaydı: bir deneyde 10 olay olur; 32 bol
#define LOW_WORK_MS      40U           // Low'un kaynağı tutarken çalışma süresi (Hafta 8 ile aynı)
#define MEDIUM_WORK_MS   120U          // Medium'un CPU yükü (docs/13 LAB-01: 120 tick)
#define LAB_RX_STREAM    256U          // komut satırları en çok LAB_LINE_MAX bayt; birkaç satır birikebilir
#define LAB_LINE_MAX     24U           // en uzun komut "BINARY" 6 B; taşan satır atılır
#define LAB_TX_BUF       128U          // en uzun satır (sonuç JSON'u) ~110 B; DMA tamponu 32 B hizalı, 4 önbellek satırı
#define LAB_TX_WAIT_MS   20U           // 128 B @ 1 Mbaud = 1,3 ms; 15 kat pay
#define LAB_RX_WAIT_MS   100U          // komut beklemesi; boşta da döngü döner

enum
{
    MODE_BINARY = 1,
    MODE_MUTEX = 2
};

enum                                    // aktör kimliği = temel önceliği (izde okunurluk için)
{
    ACT_LOW = 2,
    ACT_MEDIUM = 4,
    ACT_HIGH = 5
};

enum
{
    EV_TOOK = 1,                        // kaynağı aldı
    EV_WAIT = 2,                        // kaynağı istedi (bloklanabilir)
    EV_GAVE = 3,                        // kaynağı bıraktı
    EV_DONE = 5,                        // işi bitti
    EV_RUN = 8                          // işine başladı
};

typedef struct
{
    uint32_t tick;
    uint8_t actor;
    uint8_t event;
    uint8_t prio;                       // olay anındaki etkin öncelik (miras dahil)
} LabTrace;

typedef struct
{
    uint8_t mode;
    uint8_t low_effective;              // Low'un kaynağı tutarken gördüğü en yüksek etkin öncelik
    uint8_t n;
    uint32_t high_wait;                 // High'ın kaynağı istemesiyle alması arası (tick = ms)
    LabTrace tr[LAB_TRACE_N];
} LabResult;

TaskHandle_t tx_handle;                 // app_link.h: TX DMA bitiş bildirimi lab_console'a
TaskHandle_t worker_handle;             // bu profilde SPI testi yok

static StreamBufferHandle_t rx_stream;
static QueueHandle_t cmd_q;             // lab_console -> koordinatör: kip (1 öğe yeter: deney sürerken yeni komut "busy")
static QueueHandle_t res_q;             // koordinatör -> lab_console: sonuç (1 öğe)
static SemaphoreHandle_t res_binary;    // incelenen kaynak 1: binary semaphore (öncelik devri yok)
static SemaphoreHandle_t res_mutex;     // incelenen kaynak 2: mutex (öncelik mirası)
static SemaphoreHandle_t gate_low_start;    // kapılar: orkestrasyon, incelenen kilit değil
static SemaphoreHandle_t gate_high_start;
static SemaphoreHandle_t gate_medium_start;
static SemaphoreHandle_t gate_low_work;
static SemaphoreHandle_t gate_acquired;     // Low kaynağı aldı
static SemaphoreHandle_t gate_finished;     // sayan: üç aktör bitti
static SemaphoreHandle_t res_cur;           // koordinatör yazar (aktörler bloklıyken), aktörler okur
static volatile uint8_t lab_busy;           // tek yazar: koordinatör (deney bitti) ve lab_console (deney başladı)
static LabResult res;                       // iz: kritik bölgede yazılır; koordinatör aktörler bitince okur
static uint8_t tx_buf[LAB_TX_BUF] __attribute__((aligned(32)));

/* Kapı / kaynak alma: sonsuz bekleme bilinçli (deney orkestrasyonu); başarısızlık olamaz. */
static void take(SemaphoreHandle_t s)
{
    configASSERT(xSemaphoreTake(s, portMAX_DELAY) == pdPASS);
}

/* Kapı / kaynak verme: verilen kapı boştur, başarısızlık olamaz. */
static void give(SemaphoreHandle_t s)
{
    configASSERT(xSemaphoreGive(s) == pdPASS);
}

/* Çağıran task'ın etkin önceliği (miras dahil). INCLUDE_uxTaskPriorityGet kapalı (CubeMX); vTaskGetInfo
   configUSE_TRACE_FACILITY ile açık, durum "eRunning" verilince yalnız TCB alanlarını kopyalar. */
static uint8_t prio_now(void)
{
    TaskStatus_t st;
    vTaskGetInfo(NULL, &st, pdFALSE, eRunning);
    return (uint8_t)st.uxCurrentPriority;
}

/* İze bir olay ekler; çok yazarlı dizi, kısa kritik bölgede. */
static void record(uint8_t actor, uint8_t event)
{
    uint8_t p = prio_now();             // kritik bölgenin dışında okunur
    taskENTER_CRITICAL();
    if (res.n < LAB_TRACE_N)
    {
        res.tr[res.n].tick = xTaskGetTickCount();
        res.tr[res.n].actor = actor;
        res.tr[res.n].event = event;
        res.tr[res.n].prio = p;
        ++res.n;
    }
    taskEXIT_CRITICAL();
}

/* ms kadar meşgul çalışır (tick farkıyla; kalibre CPU döngüsü değildir, H8 ile aynı); gördüğü en yüksek etkin önceliği döndürür. */
static uint8_t busy_ms(uint32_t ms)
{
    uint8_t peak = 0U;
    TickType_t t0 = xTaskGetTickCount();
    while ((TickType_t)(xTaskGetTickCount() - t0) < pdMS_TO_TICKS(ms))
    {
        uint8_t p = prio_now();
        if (p > peak)
        {
            peak = p;
        }
    }
    return peak;
}

/* Low (P2): kaynağı alır, koordinatörün işaretiyle 40 ms çalışır, bırakır. */
static void lab_low(void *arg)
{
    (void)arg;

    for (;;)
    {
        take(gate_low_start);
        take(res_cur);
        record(ACT_LOW, EV_TOOK);
        give(gate_acquired);
        take(gate_low_work);
        record(ACT_LOW, EV_RUN);
        uint8_t peak = busy_ms(LOW_WORK_MS);
        res.low_effective = peak;       // tek yazar Low; koordinatör finished'tan sonra okur
        give(res_cur);
        record(ACT_LOW, EV_GAVE);
        give(gate_finished);
    }
}

/* Medium (P4): kaynağa dokunmaz, 120 ms CPU yakar. */
static void lab_medium(void *arg)
{
    (void)arg;

    for (;;)
    {
        take(gate_medium_start);
        record(ACT_MEDIUM, EV_RUN);
        (void)busy_ms(MEDIUM_WORK_MS);
        record(ACT_MEDIUM, EV_DONE);
        give(gate_finished);
    }
}

/* High (P5): kaynağı ister, bekleme süresini ölçer, alıp hemen bırakır. */
static void lab_high(void *arg)
{
    (void)arg;

    for (;;)
    {
        take(gate_high_start);
        record(ACT_HIGH, EV_WAIT);
        TickType_t t0 = xTaskGetTickCount();
        take(res_cur);
        res.high_wait = (uint32_t)(xTaskGetTickCount() - t0);
        record(ACT_HIGH, EV_TOOK);
        give(res_cur);
        record(ACT_HIGH, EV_GAVE);
        give(gate_finished);
    }
}

/* Koordinatör (P6): bir kip alır, kapıları sırayla açar, bitişleri bekler, sonucu lab_console'a verir. */
static void lab_coordinator(void *arg)
{
    (void)arg;

    for (;;)
    {
        uint8_t mode = 0U;
        configASSERT(xQueueReceive(cmd_q, &mode, portMAX_DELAY) == pdPASS);   // olay güdümlü: komut gelince
        res_cur = (mode == MODE_MUTEX) ? res_mutex : res_binary;              // aktörlerin hepsi kapıda bloklu
        memset(&res, 0, sizeof(res));
        res.mode = mode;
        give(gate_low_start);
        take(gate_acquired);            // Low kaynağı tuttu
        give(gate_high_start);
        vTaskDelay(pdMS_TO_TICKS(2));   // High kaynağı isteyip bloklansın (Hafta 8: 2 ms)
        vTaskSuspendAll();              // Low'un işi ve Medium aynı anda serbest kalsın
        give(gate_low_work);
        give(gate_medium_start);
        (void)xTaskResumeAll();
        for (uint32_t i = 0; i < 3U; ++i)
        {
            take(gate_finished);
        }
        configASSERT(xQueueOverwrite(res_q, &res) == pdPASS);   // 1 öğelik posta kutusu, son sonuç
        lab_busy = 0U;
    }
}

/* Bir satırı USART1 TX DMA ile gönderir, bitmesini en çok LAB_TX_WAIT_MS bekler. Başarı 1. */
static int send_line(const char *s)
{
    uint32_t v = 0U;
    size_t n = strlen(s);

    if (n > LAB_TX_BUF)
    {
        return 0;
    }
    while (xTaskNotifyWait(0U, BIT_TX_DONE, &v, 0U) == pdTRUE)
    {
        // geçmiş aktarımdan kalan bit tüketilir
    }
    memcpy(tx_buf, s, n);
    if (uart_tx_start(tx_buf, (uint16_t)n) == 0)
    {
        return 0;
    }
    if ((xTaskNotifyWait(0U, BIT_TX_DONE, &v, pdMS_TO_TICKS(LAB_TX_WAIT_MS)) == pdTRUE) && ((v & BIT_TX_DONE) != 0U))
    {
        return 1;
    }
    uart_tx_abort();                    // takılan aktarım bırakılır
    return 0;
}

/* Deney sonucunu iz satırları ve tek sonuç satırı olarak gönderir (JSON, satır başına bir kayıt). */
static void send_result(const LabResult *r)
{
    char line[LAB_TX_BUF];
    uint32_t t0 = (r->n > 0U) ? r->tr[0].tick : 0U;

    for (uint8_t i = 0; i < r->n; ++i)
    {
        int k = snprintf(line, sizeof(line), "{\"type\":\"trace\",\"t\":%lu,\"actor\":%u,\"event\":%u,\"prio\":%u}\n",
                         (unsigned long)(r->tr[i].tick - t0), r->tr[i].actor, r->tr[i].event, r->tr[i].prio);
        if ((k > 0) && ((size_t)k < sizeof(line)))
        {
            (void)send_line(line);
        }
    }
    int k = snprintf(line, sizeof(line),
                     "{\"type\":\"result\",\"mode\":\"%s\",\"high_wait_ticks\":%lu,\"low_effective\":%u,\"low_ms\":%u,\"medium_ms\":%u}\n",
                     (r->mode == MODE_MUTEX) ? "MUTEX" : "BINARY", (unsigned long)r->high_wait, r->low_effective,
                     (unsigned)LOW_WORK_MS, (unsigned)MEDIUM_WORK_MS);
    if ((k > 0) && ((size_t)k < sizeof(line)))
    {
        (void)send_line(line);
    }
}

/* Tam bir satırı uygular: HELLO, BINARY, MUTEX; deney sürerken "busy", bilinmeyen komutta "unknown". */
static void handle_line(const char *s)
{
    uint8_t mode = 0U;

    if (strcmp(s, "HELLO") == 0)
    {
        (void)send_line("{\"type\":\"hello\",\"fw\":\"prio_lab\",\"board\":\"STM32F746G-DISCO\",\"baud\":1000000,\"tick_hz\":1000}\n");
        return;
    }
    if (strcmp(s, "BINARY") == 0)
    {
        mode = MODE_BINARY;
    }
    else if (strcmp(s, "MUTEX") == 0)
    {
        mode = MODE_MUTEX;
    }
    else
    {
        (void)send_line("{\"type\":\"error\",\"why\":\"unknown\"}\n");    // girdi geri yansıtılmaz
        return;
    }
    if (lab_busy != 0U)
    {
        (void)send_line("{\"type\":\"error\",\"why\":\"busy\"}\n");
        return;
    }
    lab_busy = 1U;
    configASSERT(xQueueSend(cmd_q, &mode, 0) == pdPASS);   // lab_busy kapısı kuyruğu boş tutar
}

/* lab_console (P3): UART'ın tek sahibi. rx_stream'den satır toplar (used + discard), sonuç gelince gönderir. */
static void lab_console(void *arg)
{
    (void)arg;
    char line[LAB_LINE_MAX + 1U];
    uint32_t used = 0U;
    uint8_t discard = 0U;

    for (;;)
    {
        uint8_t buf[32];
        size_t n = xStreamBufferReceive(rx_stream, buf, sizeof(buf), pdMS_TO_TICKS(LAB_RX_WAIT_MS));
        for (size_t i = 0; i < n; ++i)
        {
            char c = (char)buf[i];
            if (c == '\r')
            {
                continue;
            }
            if (c == '\n')
            {
                if ((discard == 0U) && (used > 0U))
                {
                    line[used] = '\0';
                    handle_line(line);
                }
                used = 0U;
                discard = 0U;
                continue;
            }
            if ((used >= LAB_LINE_MAX) || (c < ' ') || (c > '~'))
            {
                discard = 1U;           // taşan ya da geçersiz satır sonraki '\n'e kadar atılır
                continue;
            }
            line[used++] = c;
        }
        LabResult r;
        if (xQueueReceive(res_q, &r, 0) == pdPASS)
        {
            send_result(&r);
        }
        if (uart_link_rx_rearm_needed() != 0)
        {
            (void)uart_link_rx_restart();
        }
    }
}

int app_send(uint8_t type, const uint8_t *p, uint8_t len)
{
    (void)type;
    (void)p;
    (void)len;
    return 0;                           // bu profilde çerçeve protokolü yok
}

int app_quake_event(uint8_t ev, uint8_t level, uint8_t m10)
{
    (void)ev;
    (void)level;
    (void)m10;
    return 0;                           // bu profilde imu_task yok
}

/* ---------- statik RTOS bellekleri ---------- */
/* Bütün task, kuyruk ve semaphore'lar statik oluşturulur, heap'ten alınmaz; boyutlar eski dinamik çağrılarla aynı.
   Akış tamponu: statik sürüm verilen boyuta 1 bayt eklemez, dinamik ekler (stream_buffer.c); aynı kapasite için tampon
   ve verilen boyut LAB_RX_STREAM + 1. */
#define LAB_STACK_COORD   768U          // 3 KB
#define LAB_STACK_ACT     384U          // 1,5 KB: high / medium / low
#define LAB_STACK_CONSOLE 1024U         // 4 KB: snprintf + LabResult kopyası
static StaticStreamBuffer_t rx_stream_obj;
static uint8_t rx_stream_mem[LAB_RX_STREAM + 1U];
static StaticQueue_t cmd_q_obj;
static uint8_t cmd_q_mem[1U * sizeof(uint8_t)];
static StaticQueue_t res_q_obj;
static uint8_t res_q_mem[1U * sizeof(LabResult)];
static StaticSemaphore_t res_binary_obj;
static StaticSemaphore_t res_mutex_obj;
static StaticSemaphore_t gate_low_start_obj;
static StaticSemaphore_t gate_high_start_obj;
static StaticSemaphore_t gate_medium_start_obj;
static StaticSemaphore_t gate_low_work_obj;
static StaticSemaphore_t gate_acquired_obj;
static StaticSemaphore_t gate_finished_obj;
static StaticTask_t coord_tcb;
static StackType_t coord_stack[LAB_STACK_COORD];
static StaticTask_t high_tcb;
static StackType_t high_stack[LAB_STACK_ACT];
static StaticTask_t medium_tcb;
static StackType_t medium_stack[LAB_STACK_ACT];
static StaticTask_t console_tcb;
static StackType_t console_stack[LAB_STACK_CONSOLE];
static StaticTask_t low_tcb;
static StackType_t low_stack[LAB_STACK_ACT];

/* Nesneler ve task'lar scheduler'dan önce (çalışırken tahsis yok); UART RX en son açılır. */
void prio_lab_start(uint16_t session)
{
    (void)session;

    rx_stream = xStreamBufferCreateStatic(LAB_RX_STREAM + 1U, 1U, rx_stream_mem, &rx_stream_obj);
    cmd_q = xQueueCreateStatic(1U, sizeof(uint8_t), cmd_q_mem, &cmd_q_obj);
    res_q = xQueueCreateStatic(1U, sizeof(LabResult), res_q_mem, &res_q_obj);
    res_binary = xSemaphoreCreateBinaryStatic(&res_binary_obj);
    res_mutex = xSemaphoreCreateMutexStatic(&res_mutex_obj);
    gate_low_start = xSemaphoreCreateBinaryStatic(&gate_low_start_obj);
    gate_high_start = xSemaphoreCreateBinaryStatic(&gate_high_start_obj);
    gate_medium_start = xSemaphoreCreateBinaryStatic(&gate_medium_start_obj);
    gate_low_work = xSemaphoreCreateBinaryStatic(&gate_low_work_obj);
    gate_acquired = xSemaphoreCreateBinaryStatic(&gate_acquired_obj);
    gate_finished = xSemaphoreCreateCountingStatic(3U, 0U, &gate_finished_obj);
    configASSERT((rx_stream != NULL) && (cmd_q != NULL) && (res_q != NULL) && (res_binary != NULL) && (res_mutex != NULL) &&
                 (gate_low_start != NULL) && (gate_high_start != NULL) && (gate_medium_start != NULL) &&
                 (gate_low_work != NULL) && (gate_acquired != NULL) && (gate_finished != NULL));
    give(res_binary);                   // binary semaphore boş yaratılır; kaynak "serbest" başlar
    res_cur = res_binary;

    /* Öncelikler docs/05 7: koordinatör en üstte (kapıları kesintisiz açar), konsol deney task'larının arasında */
    TaskHandle_t coord = xTaskCreateStatic(lab_coordinator, "lab_coord", LAB_STACK_COORD, NULL, 6, coord_stack, &coord_tcb);
    TaskHandle_t high = xTaskCreateStatic(lab_high, "lab_high", LAB_STACK_ACT, NULL, ACT_HIGH, high_stack, &high_tcb);
    TaskHandle_t medium = xTaskCreateStatic(lab_medium, "lab_medium", LAB_STACK_ACT, NULL, ACT_MEDIUM, medium_stack, &medium_tcb);
    tx_handle = xTaskCreateStatic(lab_console, "lab_console", LAB_STACK_CONSOLE, NULL, 3, console_stack, &console_tcb);
    TaskHandle_t low = xTaskCreateStatic(lab_low, "lab_low", LAB_STACK_ACT, NULL, ACT_LOW, low_stack, &low_tcb);
    configASSERT((coord != NULL) && (high != NULL) && (medium != NULL) && (tx_handle != NULL) && (low != NULL));
    uart_link_start(rx_stream);
}

#endif
