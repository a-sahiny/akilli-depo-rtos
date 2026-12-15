/* Bring-up firmware'i (docs/18_Bringup, 13_Test_Plani 4). Ürünle aynı alım/gönderim yolu:
   USART1 ISR -> rx_stream -> link_task (frame_push, kısa cevaplar) -> tx_q -> tx_task -> USART1 TX DMA.
   Uzun testler: link_task -> work_q -> worker_task -> tx_q. supervisor_task IWDG'nin tek besleyicisidir.
   Deprem: imu_task (imu.c) -> QUAKE -> tx_q; seismic_mb -> tx_task her 50 ms SEIS (A-21).
   Sahiplik: FrameRx ve bağlantı sayaçları link_task; tx sayaçları ve SEQ tx_task; SPI2 imu_task (HW-06/07'de worker
   imu_pause() ile geçici devralır). LTDC, DMA2D ve
   kare tamponları ekran modülünün (display_task, App/Display); worker HW-03/04/05'te display_pause() ile geçici devralır.
   Ekran modülü yoksa (display_api.h saplamaları) bunların tek sahibi worker_task'tır. */
#include "bringup.h"
#include "board.h"
#include "watchdog.h"
#include "uart_link.h"
#include "frame.h"
#include "bringup_msg.h"
#include "hw_tests.h"
#include "app_config.h"
#include "display_api.h"
#include "imu.h"
#include "seis_msg.h"

#include "queue.h"
#include "stream_buffer.h"

#include <string.h>

#if APP_PROFILE == APP_PROFILE_BRINGUP  // ürün profilinde aynı adları product.c tanımlar

typedef struct                          // tx_q öğesi, 119 B: değerle kopyalanır
{
    uint8_t type;
    uint8_t len;
    uint8_t payload[MSG_PAYLOAD_MAX];
} OutFrame;

typedef struct                          // work_q öğesi
{
    uint8_t test;
    uint16_t arg;
} Job;

enum
{
    ACT_NONE = 0,
    ACT_SW_RESET,                       // NVIC_SystemReset
    ACT_FATAL,                          // fatal(): REASON_ASSERT + IWDG reseti
    ACT_HARDFAULT                       // erişimi kapalı adres: MemManage (HAL_MPU_Enable açar) -> fault_note
};

#define ACT_DELAY_MS   50U              // cevap çerçevesi gitsin diye (35 B @ 1 Mbaud = 0,35 ms; tx P2)
#define SOAK_DEFAULT_S 600U             // HW-07: 10 dk
#define SOAK_MAX_S     3600U
#define IMU_WINDOW_MS  10000U           // HW-06: 10 s DRDY sayımı
#define LTDC_HOLD_MS   20000U           // HW-04: desen ekranda kalır (göz kontrolü), sonra ekran sahnesine döner
#define BAD_ADDR       0x90000000U      // MPU bölge 0'ın erişimsiz alt bölgesi (QSPI alanı, kullanılmıyor)

TaskHandle_t tx_handle;
TaskHandle_t worker_handle;
static TaskHandle_t link_handle;           // TEST_TASKS: stack boşluğu
static TaskHandle_t sup_handle;

static StreamBufferHandle_t rx_stream;
static QueueHandle_t tx_q;
static QueueHandle_t work_q;
static uint16_t session;                // bringup_start yazar, sonra yalnız okunur

static FrameRx frx;                     // tek yazar link_task
static uint32_t hello_count;
static uint32_t stale_count;            // yanlış oturumlu TEST_REQ (sessizce atılır)
static uint32_t ver_err;
static uint16_t rx_stream_max;
static uint32_t soak_echo;              // HW-07 yankı sayısı (link_task yazar, worker okur)
static uint8_t action;                  // link_task'ın ertelenmiş eylemi
static uint32_t action_at;

static uint32_t tx_frames;              // tek yazar tx_task
static uint32_t tx_timeouts;
static uint32_t tx_start_fail;
static uint32_t tx_q_full;              // çok yazarlı (link, worker): kritik bölgede artar

static volatile uint8_t feed_stop;      // link yazar, supervisor okur (HW-08 IWDG testi)
static volatile uint8_t worker_busy;    // worker yazar, link okur
static volatile uint16_t first_feed_ms; // supervisor yazar

static uint8_t tx_buf[FRAME_MAX] __attribute__((aligned(32)));     // TX DMA tamponu: 128 B = 4 önbellek satırı

/* Çerçeveyi tx_q'ya değerle koyar (0 bekleme); doluysa sayar, sessizce düşmez. Kuyruğa girdiyse 1. */
static int send(uint8_t type, const uint8_t *p, uint8_t len)
{
    OutFrame f;
    f.type = type;
    f.len = len;
    if (len > 0U)
    {
        memcpy(f.payload, p, len);
    }
    if (xQueueSend(tx_q, &f, 0) != pdPASS)
    {
        taskENTER_CRITICAL();
        ++tx_q_full;
        taskEXIT_CRITICAL();
        return 0;
    }
    (void)xTaskNotify(tx_handle, BIT_TX_QUEUE, eSetBits);   // önce veri, sonra bildirim (docs/05 2.2)
    return 1;
}

/* Diğer task'lar (imu_task: QUAKE) için aynı yol (app_link.h). */
int app_send(uint8_t type, const uint8_t *p, uint8_t len)
{
    return send(type, p, len);
}

/* Bring-up'ta karar task'ı yok: deprem olayı yalnız QUAKE çerçevesiyle PC'ye gider. Her zaman kabul. */
int app_quake_event(uint8_t ev, uint8_t level, uint8_t m10)
{
    (void)ev;
    (void)level;
    (void)m10;
    return 1;
}

static void send_msg(const MsgBuf *m)
{
    if (m->ok == 0U)
    {
        fatal(__FILE__, __LINE__);      // düzen 117 baytı aşıyor: programlama hatası
    }
    send(MSG_TEST_RSP, m->buf, m->len);
}

static void reply_status(uint8_t test, uint8_t op, uint8_t status)
{
    MsgBuf m;
    msg_test_rsp(&m, test, op, status);
    send_msg(&m);
}

/* HELLO_RSP (08_Protokol 4.2): kimlik, önceki reset nedeni ve bayraklar. */
static void reply_hello(void)
{
    const ResetBoot *b = watchdog_boot();
    ResetRecord r;
    watchdog_record_copy(&r);

    HelloRsp h;
    memset(&h, 0, sizeof(h));
    memcpy(h.fw_name, FW_NAME, sizeof(FW_NAME));
    h.fw_ver[0] = FW_VER_MAJOR;
    h.fw_ver[1] = FW_VER_MINOR;
    h.fw_ver[2] = FW_VER_PATCH;
    h.board = FW_BOARD_ID;
    h.baud = huart1.Init.BaudRate;
    h.tick_hz = (uint16_t)configTICK_RATE_HZ;
    h.map_ver = MAP_VER;
    h.mode = 0U;                        // BOOT: bring-up'ta mod makinesi yok
    h.reset_flags = (uint8_t)(b->csr >> 24);
    h.prev_reason = (uint8_t)b->prev_reason;
    h.boot_streak = (uint8_t)((r.iwdg_streak > 255U) ? 255U : r.iwdg_streak);
    h.flags = HELLO_FLAG_BRINGUP;
    if (WDG_DEBUG_FREEZE)
    {
        h.flags |= HELLO_FLAG_WDG_FREEZE;
    }
    if (b->maint != 0U)
    {
        h.flags |= HELLO_FLAG_MAINT;
    }

    uint8_t p[HELLO_RSP_LEN];
    hello_rsp_encode(&h, p);
    send(MSG_HELLO_RSP, p, HELLO_RSP_LEN);
}

/* HW-01: saat değerleri ve iki sayaç; PC iki anlık görüntüyü kendi saatiyle karşılaştırır. */
static void reply_clock(void)
{
    MsgBuf m;
    msg_test_rsp(&m, TEST_CLOCK, 0U, TST_OK);
    msg_u32(&m, HAL_RCC_GetSysClockFreq());
    msg_u32(&m, HAL_RCC_GetHCLKFreq());
    msg_u32(&m, HAL_RCC_GetPCLK1Freq());
    msg_u32(&m, HAL_RCC_GetPCLK2Freq());
    msg_u32(&m, timer_us());
    msg_u32(&m, (uint32_t)xTaskGetTickCount());
    msg_u8(&m, (uint8_t)__HAL_FLASH_GET_LATENCY());
    msg_u8(&m, ((PWR->CSR1 & PWR_CSR1_ODRDY) != 0U) ? 1U : 0U);
    send_msg(&m);
}

/* HW-02: bağlantı sayaçları; PC önce/sonra okuyup farkı alır (sayaçlar sıfırlanmaz: tek yazar kuralı). */
static void reply_link(void)
{
    UartRxStats u;
    uart_rx_stats(&u);
    taskENTER_CRITICAL();               // tx_task sayaçlarıyla tutarlı kopya
    uint32_t tf = tx_frames;
    uint32_t tt = tx_timeouts;
    uint32_t tq = tx_q_full + tx_start_fail;
    taskEXIT_CRITICAL();

    MsgBuf m;
    msg_test_rsp(&m, TEST_LINK, 0U, TST_OK);
    msg_u32(&m, u.rx_bytes);
    msg_u32(&m, frx.frames_ok);
    msg_u32(&m, frx.crc_err);
    msg_u32(&m, frx.len_err);
    msg_u32(&m, frx.frame_timeouts);
    msg_u32(&m, frx.frame_loss_drop);
    msg_u32(&m, frx.junk_bytes);
    msg_u32(&m, frx.resyncs);
    msg_u32(&m, u.rx_drops);
    msg_u32(&m, u.rx_errors);
    msg_u32(&m, u.rx_rearm_fail);
    msg_u32(&m, tf);
    msg_u32(&m, tt);
    msg_u32(&m, tq);
    msg_u32(&m, hello_count);
    msg_u16(&m, rx_stream_max);
    send_msg(&m);
}

/* HW-08: kaydın tamamı ve açılış özeti. */
static void reply_reset_info(void)
{
    const ResetBoot *b = watchdog_boot();
    ResetRecord r;
    watchdog_record_copy(&r);

    MsgBuf m;
    msg_test_rsp(&m, TEST_RESET, 0U, TST_OK);
    msg_u8(&m, b->was_valid);
    msg_u8(&m, (uint8_t)(b->csr >> 24));
    msg_u8(&m, (uint8_t)b->prev_reason);
    msg_u32(&m, r.boot_count);
    msg_u32(&m, r.iwdg_streak);
    msg_u16(&m, first_feed_ms);
    msg_u32(&m, r.cfsr);
    msg_u32(&m, r.hfsr);
    msg_u32(&m, r.stacked_pc);
    msg_u32(&m, r.fault_line);
    msg_bytes(&m, r.fault_file, sizeof(r.fault_file));
    send_msg(&m);
}

/* TEST_DISPLAY: ekran modülünün sayaçları (LCD-D1/D2); modül yoksa NO_DEVICE. */
static void reply_display(void)
{
    DisplayStats d;
    if (display_stats(&d) == 0)
    {
        reply_status(TEST_DISPLAY, 0U, TST_NO_DEVICE);
        return;
    }
    MsgBuf m;
    msg_test_rsp(&m, TEST_DISPLAY, 0U, TST_OK);
    msg_u32(&m, d.frames);
    msg_u32(&m, d.scenes);
    msg_u32(&m, d.decode_err);
    msg_u32(&m, d.pair_miss);
    msg_u32(&m, d.dma2d_err);
    msg_u32(&m, d.vsync_timeouts);
    msg_u32(&m, d.pause_timeouts);
    msg_u16(&m, d.fps10);
    msg_u16(&m, d.last_seq);
    msg_u16(&m, d.ops_max);
    msg_u16(&m, d.ops_dropped);
    msg_u32(&m, d.front_addr);
    msg_u32(&m, d.frame_us_max);
    msg_u32(&m, d.stack_free);
    msg_u32(&m, d.flags);
    send_msg(&m);
}

/* TEST_SEIS op 2: IMU sayaçları (PF-04 blok süresi, ARCH-02 duraklatma, A-21 olay ve CAL sayıları). */
static void reply_imu_stats(void)
{
    ImuStats s;
    imu_stats(&s);

    MsgBuf m;
    msg_test_rsp(&m, TEST_SEIS, 2U, TST_OK);
    msg_u32(&m, s.blocks);
    msg_u32(&m, s.points);
    msg_u32(&m, s.drdy_timeouts);
    msg_u32(&m, s.spi_errors);
    msg_u32(&m, s.fifo_resyncs);
    msg_u32(&m, s.fifo_slips);
    msg_u32(&m, s.block_us_max);
    msg_u32(&m, s.block_us_last);
    msg_u32(&m, s.quake_events);
    msg_u32(&m, s.quake_drops);
    msg_u32(&m, s.full_busy);
    msg_u32(&m, s.cal_ok);
    msg_u32(&m, s.cal_fail);
    msg_u32(&m, s.pauses);
    msg_u32(&m, s.pause_us_max);
    msg_u32(&m, s.restarts);
    msg_u32(&m, s.pause_us_last);
    msg_u32(&m, s.stack_free_words);
    msg_u8(&m, s.imu_ok);
    msg_u8(&m, s.who_am_i);
    send_msg(&m);
}

/* TEST_SEIS op 3 (IMU-M1): M eşik tablosunun bir parçası; PC host'taki hesapla karşılaştırır (libm farkı var mı). */
static void reply_thr(uint8_t part)
{
    uint32_t bits[24];
    uint16_t full = 0U;
    uint8_t n = imu_thr_part(part, &full, bits);

    MsgBuf m;
    msg_test_rsp(&m, TEST_SEIS, 3U, TST_OK);
    msg_u8(&m, part);
    msg_u16(&m, full);
    msg_u8(&m, n);
    for (uint8_t i = 0; i < n; ++i)
    {
        msg_u32(&m, bits[i]);
    }
    send_msg(&m);
}

/* TEST_TASKS: her task'ın stack'inde hiç kullanılmamış alan (word) ve boyu; heap boş ve en düşük (ARCH-03, PF-06). */
static void reply_tasks(void)
{
    ImuStats is;
    DisplayStats ds;
    imu_stats(&is);
    uint32_t disp_free = (display_stats(&ds) != 0) ? ds.stack_free : 0xFFFFFFFFU;   // word; ekran yoksa hepsi 1

    MsgBuf m;
    msg_test_rsp(&m, TEST_TASKS, 0U, TST_OK);
    msg_u32(&m, (uint32_t)uxTaskGetStackHighWaterMark(sup_handle));
    msg_u16(&m, STACK_SUPERVISOR);
    msg_u32(&m, (uint32_t)uxTaskGetStackHighWaterMark(link_handle));
    msg_u16(&m, STACK_LINK);
    msg_u32(&m, (uint32_t)uxTaskGetStackHighWaterMark(tx_handle));
    msg_u16(&m, STACK_TX);
    msg_u32(&m, (uint32_t)uxTaskGetStackHighWaterMark(worker_handle));
    msg_u16(&m, STACK_WORKER);
    msg_u32(&m, is.stack_free_words);
    msg_u16(&m, STACK_IMU);
    msg_u32(&m, disp_free);
    msg_u16(&m, STACK_DISPLAY);
    msg_u32(&m, (uint32_t)xPortGetFreeHeapSize());
    msg_u32(&m, (uint32_t)xPortGetMinimumEverFreeHeapSize());
    send_msg(&m);
}

/* Uzun testi worker'a verir: worker meşgulse ya da kuyrukta iş varsa BUSY. */
static void start_job(uint8_t test, uint16_t arg)
{
    Job j;
    j.test = test;
    j.arg = arg;
    if ((worker_busy != 0U) || (xQueueSend(work_q, &j, 0) != pdPASS))
    {
        reply_status(test, 0U, TST_BUSY);
        return;
    }
    reply_status(test, 0U, TST_STARTED);
}

/* TEST_REQ yönlendirme; bilinmeyen test/op BAD_ARG. Reset eylemleri cevaptan sonra ertelenir. */
static void handle_test(const TestReq *t)
{
    switch (t->test)
    {
        case TEST_CLOCK:
            if (t->op == 0U)
            {
                reply_clock();
                return;
            }
            break;
        case TEST_LINK:
            if (t->op == 0U)
            {
                reply_link();
                return;
            }
            break;
        case TEST_SDRAM:
        case TEST_LTDC:
        case TEST_DMA2D:
        case TEST_IMU:
            if (t->op == 0U)
            {
                start_job(t->test, 0U);
                return;
            }
            break;
        case TEST_SOAK:
            if (t->op == 0U)
            {
                uint16_t s = (t->arg_len >= 2U) ? msg_get_u16(t->arg) : (uint16_t)SOAK_DEFAULT_S;
                if ((s == 0U) || (s > SOAK_MAX_S))
                {
                    break;
                }
                start_job(TEST_SOAK, s);
                return;
            }
            if (t->op == 1U)                                    // yankı: yük olduğu gibi geri
            {
                MsgBuf m;
                msg_test_rsp(&m, TEST_SOAK, 1U, TST_OK);
                msg_bytes(&m, t->arg, t->arg_len);
                if (m.ok == 0U)
                {
                    break;                                      // 114 bayttan uzun yankı sığmaz
                }
                ++soak_echo;
                send_msg(&m);
                return;
            }
            break;
        case TEST_RESET:
            if (t->op == 0U)
            {
                reply_reset_info();
                return;
            }
            if ((t->op >= 1U) && (t->op <= 4U))
            {
                reply_status(TEST_RESET, t->op, TST_OK);
                if (t->op == 1U)
                {
                    feed_stop = 1U;                             // supervisor beslemeyi keser: IWDG 1,36-3,77 s
                }
                else
                {
                    action = (uint8_t)(t->op - 1U);             // 2 -> SW_RESET, 3 -> FATAL, 4 -> HARDFAULT
                    action_at = (uint32_t)xTaskGetTickCount();
                }
                return;
            }
            break;
        case TEST_DISPLAY:
            if (t->op == 0U)
            {
                reply_display();
                return;
            }
            if ((t->op == 1U) && (t->arg_len >= 1U))
            {
                DisplayStats d;
                if (display_stats(&d) == 0)
                {
                    reply_status(TEST_DISPLAY, 1U, TST_NO_DEVICE);
                    return;
                }
                display_freeze(t->arg[0]);              // 1: dondur, 0: devam (LCD-D1/D2 SWD dökümü için)
                reply_status(TEST_DISPLAY, 1U, TST_OK);
                return;
            }
            break;
        case TEST_SEIS:
            if (t->op == 0U)
            {
                reply_status(TEST_SEIS, 0U, (imu_request_cal() > 0) ? TST_STARTED : TST_NO_DEVICE);
                return;
            }
            if (t->op == 1U)
            {
                int r = imu_request_full();
                reply_status(TEST_SEIS, 1U, (r > 0) ? TST_STARTED : ((r == 0) ? TST_BUSY : TST_NO_DEVICE));
                return;
            }
            if (t->op == 2U)
            {
                reply_imu_stats();
                return;
            }
            if ((t->op == 3U) && (t->arg_len >= 1U) && (t->arg[0] <= 2U))
            {
                reply_thr(t->arg[0]);
                return;
            }
            break;
        case TEST_TASKS:
            if (t->op == 0U)
            {
                reply_tasks();
                return;
            }
            break;
        default:
            break;
    }
    reply_status(t->test, t->op, TST_BAD_ARG);
}

/* frame_push sink'i: yalnız biçimi doğru çerçeveler; FrameView yükü bu çağrı süresince geçerlidir. */
static void on_frame(void *ctx, const FrameView *v, FrameResult res)
{
    (void)ctx;
    if (res != FRAME_OK)
    {
        return;                         // sayacı frame.c tuttu
    }
    if (v->ver != FRAME_VER)
    {
        ++ver_err;
        return;
    }
    if (v->type == MSG_HELLO)
    {
        HelloReq h;
        if (hello_parse(v->payload, v->len, &h) != 0)
        {
            ++hello_count;
            reply_hello();
        }
        return;
    }
    if (v->session != session)
    {
        ++stale_count;                  // eski oturumun isteği ya da sahnesi uygulanmaz
        return;
    }
    if (v->type == MSG_TEST_REQ)
    {
        TestReq t;
        if (test_req_parse(v->payload, v->len, &t) != 0)
        {
            handle_test(&t);
        }
        return;
    }
    (void)display_feed(v->type, v->payload, v->len);   // demo sahnesi (0x0D/0x0E/0x0F); ekran modülü yoksa yok sayılır
}

/* Ertelenmiş reset eylemi: cevap çerçevesine gitme süresi tanınır. */
static void run_action(void)
{
    if ((action == ACT_NONE) || ((uint32_t)((uint32_t)xTaskGetTickCount() - action_at) < ACT_DELAY_MS))
    {
        return;
    }
    switch (action)
    {
        case ACT_SW_RESET:
            NVIC_SystemReset();
            break;
        case ACT_FATAL:
            fatal(__FILE__, __LINE__);
            break;
        case ACT_HARDFAULT:
            (void)*(volatile uint32_t *)BAD_ADDR;
            break;
        default:
            break;
    }
    action = ACT_NONE;
}

/* Alım task'ı: rx_stream'den en çok 64 B, 20 ms beklemeyle (yarım çerçeve denetimi bu periyotta). */
static void link_task(void *arg)
{
    (void)arg;
    static uint8_t buf[RX_READ_CHUNK];
    frame_rx_init(&frx);
    for (;;)
    {
        size_t n = xStreamBufferReceive(rx_stream, buf, sizeof(buf), pdMS_TO_TICKS(RX_WAIT_MS));
        uint32_t now = (uint32_t)xTaskGetTickCount();          // 1 tick = 1 ms
        uint32_t epoch = uart_rx_loss_epoch();
        size_t level = xStreamBufferBytesAvailable(rx_stream) + n;
        if (level > rx_stream_max)
        {
            rx_stream_max = (uint16_t)level;
        }
        if (n > 0U)
        {
            frame_push(&frx, buf, n, now, epoch, on_frame, NULL);
        }
        frame_tick(&frx, now, epoch);
        if (uart_link_rx_rearm_needed() != 0)
        {
            (void)uart_link_rx_restart();
        }
        run_action();
    }
}

/* Bir çerçeveyi kodlayıp USART1 TX DMA ile gönderir, bitmesini en çok TX_WAIT_MS bekler; SEQ burada artar. */
static void tx_frame(uint8_t type, const uint8_t *p, uint8_t len, uint16_t *seq)
{
    uint32_t v = 0U;
    size_t n = frame_encode(tx_buf, sizeof(tx_buf), type, session, *seq, p, len);
    ++*seq;
    while (xTaskNotifyWait(0U, BIT_TX_DONE, &v, 0U) == pdTRUE)   // geçmiş aktarımdan kalan TC bitini tüket
    {
    }
    if ((n == 0U) || (uart_tx_start(tx_buf, (uint16_t)n) == 0))
    {
        uart_tx_abort();
        ++tx_start_fail;
        return;
    }

    TimeOut_t to;
    TickType_t left = pdMS_TO_TICKS(TX_WAIT_MS);
    vTaskSetTimeOutState(&to);
    for (;;)
    {
        if ((xTaskNotifyWait(0U, BIT_TX_DONE, &v, left) == pdTRUE) && ((v & BIT_TX_DONE) != 0U))
        {
            ++tx_frames;
            break;
        }
        if (xTaskCheckForTimeOut(&to, &left) != pdFALSE)
        {
            uart_tx_abort();
            ++tx_timeouts;
            break;
        }
    }
}

/* Gönderim task'ı (USART1 TX'in tek sahibi): her uyanışta tx_q tamamen boşaltılır; 50 ms'de bir seismic_mb'deki son
   özet SEIS olarak gider (bekleme süresi bir sonraki SEIS anına kadar: bildirim kaçsa da en geç 50 ms'de boşaltılır). */
static void tx_task(void *arg)
{
    (void)arg;
    uint16_t seq = 0U;
    OutFrame f;
    TickType_t next_seis = xTaskGetTickCount() + pdMS_TO_TICKS(SEIS_PERIOD_MS);
    for (;;)
    {
        uint32_t v = 0U;
        TickType_t now = xTaskGetTickCount();
        TickType_t wait = ((int32_t)(next_seis - now) > 0) ? (TickType_t)(next_seis - now) : 0U;
        (void)xTaskNotifyWait(0U, BIT_TX_QUEUE, &v, wait);
        while (xQueueReceive(tx_q, &f, 0) == pdPASS)
        {
            tx_frame(f.type, f.payload, f.len, &seq);
        }
        now = xTaskGetTickCount();
        if ((int32_t)(now - next_seis) >= 0)
        {
            next_seis += pdMS_TO_TICKS(SEIS_PERIOD_MS);
            if ((int32_t)(now - next_seis) >= 0)
            {
                next_seis = now + pdMS_TO_TICKS(SEIS_PERIOD_MS);   // geride kaldı: kaçan SEIS'ler toplu gönderilmez
            }
            SeisSummary s;
            if (imu_seis_peek(&s) != 0)
            {
                uint8_t p[SEIS_LEN];
                (void)seis_encode(&s, p);
                tx_frame(MSG_SEIS, p, SEIS_LEN, &seq);
            }
        }
    }
}

/* IWDG'nin tek besleyicisi (09_Watchdog 7.6'nın bring-up sadeleştirmesi: sağlık politikası Faz 6'da). */
static void supervisor_task(void *arg)
{
    (void)arg;
    TickType_t last = xTaskGetTickCount();
    uint32_t fed_ms = 0U;
    uint8_t first = 1U;
    uint8_t healthy = 0U;
    for (;;)
    {
        vTaskDelayUntil(&last, pdMS_TO_TICKS(SUP_PERIOD_MS));
        if (feed_stop != 0U)
        {
            continue;                   // HW-08: besleme kesildi, IWDG reseti beklenir
        }
        watchdog_feed();
        if (first != 0U)
        {
            first_feed_ms = (uint16_t)watchdog_ms_since_start();   // WD-02: IWDG başlangıcından ilk beslemeye
            first = 0U;
        }
        fed_ms += SUP_PERIOD_MS;
        if ((healthy == 0U) && (fed_ms >= HEALTHY_MS))
        {
            boot_mark_healthy();        // WD-10: 30 s sağlıklı
            healthy = 1U;
        }
    }
}

/* HW-07: süre boyunca 1 ms'de bir SPI DMA bloğu; aynı anda PC yankı çerçeveleri gönderir (link_task cevaplar). */
static void run_soak(uint16_t seconds)
{
    SpiSoakResult s;
    memset(&s, 0, sizeof(s));
    uint8_t who = 0U;
    int imu_ok = imu_init(&who);
    vTaskDelay(pdMS_TO_TICKS(50));      // H-28: kurulumdan hemen sonra jiro ve sıcaklık yazmaçları ilk dönüşüme kadar 0 okunur
                                        // (kartta 3. blokta hâlâ 0 görüldü); 0'dan ilk gerçek sıcaklığa geçiş sıçrama sayılıyordu
    uint32_t echo0 = soak_echo;
    uint32_t t0 = timer_us();
    TickType_t until = xTaskGetTickCount() + pdMS_TO_TICKS((uint32_t)seconds * 1000U);
    while ((int32_t)(until - xTaskGetTickCount()) > 0)
    {
        if (imu_ok != 0)
        {
            spi_soak_step(&s);
        }
        vTaskDelay(pdMS_TO_TICKS(1));
    }

    uint8_t status = TST_OK;
    if (imu_ok == 0)
    {
        status = TST_NO_DEVICE;
    }
    else if ((s.spi_errors != 0U) || (s.temp_jumps != 0U))
    {
        status = TST_FAIL;
    }
    MsgBuf m;
    msg_test_rsp(&m, TEST_SOAK, 0U, status);
    msg_u32(&m, s.blocks);
    msg_u32(&m, s.spi_errors);
    msg_u32(&m, s.temp_jumps);
    msg_u32(&m, soak_echo - echo0);
    msg_u32(&m, (timer_us() - t0) / 1000U);
    msg_u32(&m, (uint32_t)uart_rx_dma_buffer());
    msg_u32(&m, (uint32_t)tx_buf);
    msg_u32(&m, (uint32_t)imu_spi_buffer());
    msg_u32(&m, s.jump_block);          // H-28: ilk sıcaklık sıçramasının ham baytları (3 + 32 + 4 + 28 = 67 B < 117)
    msg_bytes(&m, s.jump_prev, sizeof(s.jump_prev));
    msg_bytes(&m, s.jump_cur, sizeof(s.jump_cur));
    send_msg(&m);
}

/* Uzun testleri sırayla koşturur; sonuç ayrı TEST_RSP ile gider. */
static void run_job(const Job *j)
{
    MsgBuf m;
    switch (j->test)
    {
        case TEST_SDRAM:
        {
            SdramResult r;
            sdram_test(&r);
            msg_test_rsp(&m, TEST_SDRAM, 0U, (r.errors == 0U) ? TST_OK : TST_FAIL);
            msg_u8(&m, r.phase);
            msg_u32(&m, r.errors);
            msg_u32(&m, r.first_addr);
            msg_u32(&m, r.expect);
            msg_u32(&m, r.got);
            msg_u32(&m, r.dur_ms);
            break;
        }
        case TEST_LTDC:
        {
            LtdcResult r;
            ltdc_test(&r);
            msg_test_rsp(&m, TEST_LTDC, 0U, TST_OK);
            msg_u32(&m, r.frames);
            msg_u32(&m, r.window_us);
            break;
        }
        case TEST_DMA2D:
        {
            Dma2dResult r;
            dma2d_test(&r);
            msg_test_rsp(&m, TEST_DMA2D, 0U, (r.errors == 0U) ? TST_OK : TST_FAIL);
            msg_u32(&m, r.fill_us);
            msg_u32(&m, r.copy_us);
            msg_u32(&m, r.chain_us);
            msg_u16(&m, r.chain_n);
            msg_u8(&m, r.errors);
            break;
        }
        case TEST_IMU:
        {
            ImuResult r;
            imu_drdy_test(&r, IMU_WINDOW_MS);
            msg_test_rsp(&m, TEST_IMU, 0U, (r.init_ok != 0U) ? TST_OK : TST_NO_DEVICE);
            msg_u8(&m, r.init_ok);
            msg_u8(&m, r.who_am_i);
            msg_u32(&m, r.drdy);
            msg_u32(&m, r.window_us);
            break;
        }
        case TEST_SOAK:
            run_soak(j->arg);
            return;
        default:
            msg_test_rsp(&m, j->test, 0U, TST_BAD_ARG);
            break;
    }
    send_msg(&m);
}

/* İş task'ı: en düşük öncelik; SDRAM/LTDC/DMA2D testlerinde ekranı, IMU testlerinde SPI2'yi duraklatıp devralır. */
static void worker_task(void *arg)
{
    (void)arg;
    Job j;
    for (;;)
    {
        if (xQueueReceive(work_q, &j, pdMS_TO_TICKS(1000)) != pdPASS)
        {
            continue;                   // sonlu bekleme: ürün kuralı (docs/05 3), bring-up'ta sağlık izlemesi yok
        }
        worker_busy = 1U;
        int gfx = (j.test == TEST_SDRAM) || (j.test == TEST_LTDC) || (j.test == TEST_DMA2D);
        int spi = (j.test == TEST_IMU) || (j.test == TEST_SOAK);
        if (gfx != 0)
        {
            display_pause();            // ekran durur, katman FB0'da: test çevre birimlerini tek başına kullanır
        }
        if ((spi != 0) && (imu_pause() == 0))
        {
            imu_resume();               // geç gelen onay serbest kalsın; SPI2 iki sahipli olamaz: test koşulmaz
            reply_status(j.test, 0U, TST_BUSY);
            worker_busy = 0U;
            continue;
        }
        run_job(&j);
        if (spi != 0)
        {
            imu_resume();               // imu_task IMU'yu baştan kurar (test onu sıfırladı)
        }
        if (gfx != 0)
        {
            display_resume((j.test == TEST_LTDC) ? LTDC_HOLD_MS : 0U);
        }
        worker_busy = 0U;
    }
}

/* Statik RTOS bellekleri (heap'ten alınmaz); boyutlar eski dinamik çağrılarla aynı. Akış tamponu: statik sürüm verilen
   boyuta 1 bayt eklemez, dinamik ekler (stream_buffer.c); aynı kapasite için tampon ve verilen boyut RX_STREAM_SIZE + 1. */
static StaticStreamBuffer_t rx_stream_obj;
static uint8_t rx_stream_mem[RX_STREAM_SIZE + 1U];
static StaticQueue_t tx_q_obj;
static uint8_t tx_q_mem[TX_QUEUE_LEN * sizeof(OutFrame)];
static StaticQueue_t work_q_obj;
static uint8_t work_q_mem[1U * sizeof(Job)];
static StaticTask_t sup_tcb;
static StackType_t sup_stack[STACK_SUPERVISOR];        // 1 KB
static StaticTask_t link_tcb;
static StackType_t link_stack[STACK_LINK];             // 5 KB (H-109)
static StaticTask_t tx_tcb;
static StackType_t tx_stack[STACK_TX];                 // 1,5 KB
static StaticTask_t worker_tcb;
static StackType_t worker_stack[STACK_WORKER];         // 3 KB

/* Nesneler ve task'lar scheduler'dan önce; UART RX en son açılır (alıcı task ve akış hazır). */
void bringup_start(uint16_t s)
{
    session = s;
    rx_stream = xStreamBufferCreateStatic(RX_STREAM_SIZE + 1U, 1U, rx_stream_mem, &rx_stream_obj);   // tetik 1: tek bayt da parser'ı uyandırır
    tx_q = xQueueCreateStatic(TX_QUEUE_LEN, sizeof(OutFrame), tx_q_mem, &tx_q_obj);
    work_q = xQueueCreateStatic(1U, sizeof(Job), work_q_mem, &work_q_obj);   // aynı anda tek uzun test
    configASSERT((rx_stream != NULL) && (tx_q != NULL) && (work_q != NULL));
    vQueueAddToRegistry(tx_q, "tx_q");
    vQueueAddToRegistry(work_q, "work_q");

    sup_handle = xTaskCreateStatic(supervisor_task, "supervisor", STACK_SUPERVISOR, NULL, PRIO_SUPERVISOR, sup_stack, &sup_tcb);
    link_handle = xTaskCreateStatic(link_task, "link", STACK_LINK, NULL, PRIO_LINK, link_stack, &link_tcb);
    tx_handle = xTaskCreateStatic(tx_task, "tx", STACK_TX, NULL, PRIO_TX, tx_stack, &tx_tcb);
    worker_handle = xTaskCreateStatic(worker_task, "worker", STACK_WORKER, NULL, PRIO_WORKER, worker_stack, &worker_tcb);
    configASSERT((sup_handle != NULL) && (link_handle != NULL) && (tx_handle != NULL) && (worker_handle != NULL));
    imu_start();                                           // imu_task + seismic_mb (A-21); IMU yoksa task yeniden dener
    display_start();                                       // ekran modülü (yoksa boş saplama)

    uart_link_start(rx_stream);
}

#endif
