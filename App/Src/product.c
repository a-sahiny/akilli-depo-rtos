/* Ürün firmware'i (APP_PROFILE_PRODUCT; 04_Mimari 3-5, 05_RTOS_Nesneleri 2, 06_Fonksiyonlar 2.8-2.26, 09_Watchdog 7).
   Veri yolları:
     USART1 ISR -> rx_stream + rx_ts_q -> parser_task -> sensor_q / diag_q / cmd_q (+BIT_INPUT) -> ctrl_task
     imu_task -> quake_q (+BIT_QUAKE) -> ctrl_task;  imu_task -> QUAKE çerçevesi -> tx_ctrl_q
     ctrl_task (ctrl_core) -> tx_ctrl_q (+BIT_TX_QUEUE) -> tx_task -> USART1 TX DMA
     ctrl_task -> view_mb (son sahne + sayaçlar, 20 Hz) -> tx_task -> SCENE_R / SCENE_S / HEALTH, ekran (display_feed)
     supervisor_task: sağlık kayıtları -> health_policy -> IWDG beslemesi, toparlanma isteği, FAULT kilidi
   Sahiplik: Ctrl (dünya, inanç, dağıtıcı, kilitlenme, deprem) yalnız ctrl_task. İz halkası ctrl.tr çok yazarlı
   (ctrl, parser, supervisor; trace_mtx), okur tx. Gecikme halkaları lat (karar; ctrl yazar), lat_rx (rx→ayrıştırma;
   parser yazar), okur tx, lat_mtx (H-114). ISR yazarı yok; mutex beklemesi sınırlı (LOCK_WAIT_MS), dolarsa iş düşer, sayılır.
   FrameRx ve parser sayaçları parser_task; USART1 TX, TX tamponu ve tx sayaçları tx_task; IWDG supervisor_task.
   tx_ctrl_q'ya dört yazar (ctrl, parser NACK, imu QUAKE, supervisor STOP) değerle ve beklemeden koyar; her yazarın
   kabul ve ret sayacı kendisinindir (enq[], rej[]). Kontrol mesajı telemetrinin arkasında beklemez: tx her telemetri
   çerçevesinden önce tx_ctrl_q'yu boşaltır. */
#include "product.h"
#include "task_mark.h"
#include "app_link.h"
#include "app_config.h"
#include "board.h"

#if APP_PROFILE == APP_PROFILE_PRODUCT

#include "ctrl_core.h"
#include "display_api.h"
#include "frame.h"
#include "health.h"
#include "health_policy.h"
#include "imu.h"
#include "inject.h"
#include "lat.h"
#include "link_key.h"
#include "link_sec.h"
#include "seis_msg.h"
#include "telemetry.h"
#include "uart_link.h"
#include "watchdog.h"

#include "queue.h"
#include "semphr.h"
#include "stream_buffer.h"

#include <stdio.h>
#include <string.h>

#if configUSE_TICK_HOOK != 1
#error "ctrl'nin 10 ms tiki tick kancasından gelir (TICK-01): FreeRTOSConfig.h USER CODE Defines'ta configUSE_TICK_HOOK 1 olmalı"
#endif

#define BIT_INPUT       0x01UL          // ctrl: cmd_q / sensor_q / diag_q'ya öğe kondu (parser)
#define BIT_QUAKE       0x02UL          // ctrl: quake_q'ya olay kondu (imu)
#define BIT_TICK        0x04UL          // ctrl: 10 ms tik (tick kancası, product_tick_isr; TICK-01)
#define BAD_ADDR        0x90000000U     // MPU bölge 0'ın erişimsiz alt bölgesi (bring-up HW-08 ile aynı)
#define MAINT_MAGIC     0x4D43U         // MAINT_CLEAR (08_Protokol 4.1)

typedef struct                          // quake_q öğesi (imu -> ctrl)
{
    uint8_t ev;                         // QE_LEVEL_UP / QE_LEVEL_DOWN / QE_END
    uint8_t level;
    uint8_t m10;
} QuakeMsg;

typedef struct                          // view_mb öğesi: ctrl'un 20 Hz yayımı, tx ve ekran okur
{
    WorldView v;
    CtrlStats s;
    uint8_t mode;                       // kablodaki mod
    uint8_t overlay;
    uint8_t m10;
    uint8_t jobs_pending;
    uint8_t unknown;
    uint8_t obstacles;
    uint32_t jobs_done;
    uint32_t deadlocks;
    uint32_t stalls;
    uint32_t quarantines;
    uint32_t trace_lost;
} ViewMsg;

enum                                    // tx_ctrl_q yazarları
{
    ENQ_CTRL = 0,
    ENQ_PARSER,
    ENQ_IMU,
    ENQ_SUP,
    ENQ_N
};

TaskHandle_t tx_handle;
TaskHandle_t worker_handle;             // üründe worker yok: SPI bildirimleri yalnız imu_task'a
static TaskHandle_t parser_handle;
static TaskHandle_t ctrl_handle;
static TaskHandle_t sup_handle;

static StreamBufferHandle_t rx_stream;
static QueueHandle_t rx_ts_q;
static QueueHandle_t cmd_q;
static QueueHandle_t sensor_q;
static QueueHandle_t diag_q;
static QueueHandle_t quake_q;
static QueueHandle_t tx_ctrl_q;
static QueueHandle_t view_mb;
static uint16_t session;                // product_start yazar, sonra yalnız okunur

static Ctrl ctrl;                       // tek sahip ctrl_task (iz halkası hariç)
static LatRing lat;                     // lat_mtx: karar örnekleri (F2D, STOP; ctrl yazar), tx okur
static LatRing lat_rx;                  // lat_mtx: rx→ayrıştırma örnekleri (parser yazar); ayrı halka (H-114)
static uint32_t f2d_max_us;             // lat_mtx'te
static uint32_t stop_max_us;
static SemaphoreHandle_t trace_mtx;     // A18: iz halkası (ctrl.tr)
static SemaphoreHandle_t lat_mtx;       // A18: gecikme halkası ve en büyük değerleri
static volatile uint32_t trace_lock_to; // sınırlı bekleme doldu: kayıt düştü / alma ertelendi
static volatile uint32_t lat_lock_to;

/* parser_task'ın */
static FrameRx frx;
static StampQ stamps;
static uint32_t chunk_t_rx = LAT_INVALID;
static uint32_t sensor_q_drop;         // A19: bekleyen yuvadaki örneğin yerine yenisi geldi (konum kaybolmaz, eskisi geçersiz)
static SensorMsg sensor_pend[W_ROBOTS + 1U];   // A19: sensor_q doluyken robotun en yeni örneği; parser her turda yeniden dener
static uint16_t sensor_pend_bits;      // bit r: sensor_pend[r] dolu
static uint32_t diag_q_drop;
static uint32_t cmd_q_full;
static uint32_t nack_sent;
static uint32_t stale_drop;
static uint32_t ver_drop;
static uint16_t rx_stream_max;
static uint8_t rx_ts_max;
static uint8_t cmd_q_max;
static uint8_t sensor_q_max;

/* ctrl_task'ın */
static volatile uint32_t ctrl_ticks_given;  // tek yazar tick kancası (ISR), okur ctrl_task: verilen 10 ms tik sayısı
static uint32_t lat_t_rx = LAT_INVALID; // işlenen komutun ilk baytının anı; ilk mesajda örnek alınır
static uint8_t lat_type;
static uint32_t ctrl_turn_max_us;
static uint32_t ctrl_overrun;
static uint16_t scene_seq;
static ViewMsg view;                    // ctrl doldurur (statik: stack'te 400 B tutulmaz)
static uint8_t fatal_kind;              // ertelenmiş INJECT IRQ_OFF / HARDFAULT / ASSERT
static uint32_t fatal_at;
static struct                           // INJECT QUAKE: sentetik üçgen M profili (IMU yerine)
{
    uint8_t active;
    uint8_t peak;                       // tepe M × 10
    uint8_t level;
    uint8_t m10;
    uint16_t dur;
    uint32_t t0;
} iq;

/* tx_task'ın */
static uint8_t tx_buf[FRAME_MAX] __attribute__((aligned(32)));     // TX DMA tamponu: 128 B = 4 önbellek satırı

/* Şifreli bağlantı (K-27, link_sec.h): alan uç parser_task'ın, gönderen uç tx_task'ın. Yeni oturum (HELLO) parser'da
   doğrulanır; N_kart, oturum anahtarı ve N_pc 1 yerlik posta kutusuyla tx'e geçer, tx HELLO_RSP'yi gönderirken yeni anahtara
   geçer. Sayaç ve en uzun süreler HEALTH B'de. */
static LsEnd ls_rx;                     // tek yazar parser_task
static LsEnd ls_tx;                     // tek yazar tx_task
static QueueHandle_t ls_mb;             // parser → tx: LsHandoff, üzerine yazılır (son HELLO geçerli)
static uint8_t ls_pt[FRAME2_LEN_MAX];   // parser: açılmış yük (protocol_route kopyalar)
static uint8_t link_key[LS_KEY_LEN];    // uzun dönem anahtar (A2): açılışta yedek SRAM ya da link_key.h; tek yazar parser
static uint32_t ls_open_max_us;         // tek yazar parser_task
static uint32_t ls_seal_max_us;         // tek yazar tx_task

static void ls_lock(void)
{
    taskENTER_CRITICAL();               // mbedTLS havuzu: parser ve tx aynı anda anahtar kurabilir
}

static void ls_unlock(void)
{
    taskEXIT_CRITICAL();
}
static uint16_t tx_seq;
static volatile uint32_t tx_last_done_ms;
static uint32_t tx_frames;
static uint32_t tx_timeouts;
static uint32_t tx_start_fail;
static uint8_t tx_ctrl_max;
static ViewMsg tv;                      // tx'in view_mb kopyası
static uint16_t fed_seq;                // ekrana verilen son sahne

/* her yazarın kendi sayacı (tek yazar); deq tx'in */
static volatile uint32_t enq[ENQ_N];
static volatile uint32_t rej[ENQ_N];
static volatile uint32_t deq;

/* supervisor_task'ın */
static volatile uint8_t sup_fault;      // kilit; ctrl görünce FAULT yazar
static volatile uint8_t starve_safe;    // A17: supervisor yazar (açlık SAFE), ctrl_task okur
static volatile uint32_t feeds;
static volatile uint32_t recoveries;
static volatile uint8_t degraded;       // b0 imu, b1 display (kilitli)
static volatile uint16_t first_feed_ms;

static uint32_t tick_ms(void)
{
    return (uint32_t)xTaskGetTickCount();   // 1 tick = 1 ms
}

static uint16_t be16(const uint8_t *p)
{
    return (uint16_t)(((uint16_t)p[0] << 8) | p[1]);
}

/* Halka kilidi (A18): scheduler başlamadan tek akış, kilit gerekmez. Bekleme sınırlı; dolarsa sayaç kısa kritik
   bölgede artar (birden çok yazar), çağıran işi bırakır. Mutex öncelik mirası: tx tutarken bekleyen supervisor tx'i öne alır. */
static int ring_lock(SemaphoreHandle_t m, volatile uint32_t *timeouts)
{
    if (xTaskGetSchedulerState() == taskSCHEDULER_NOT_STARTED)
    {
        return 1;
    }
    if (xSemaphoreTake(m, pdMS_TO_TICKS(LOCK_WAIT_MS)) == pdTRUE)
    {
        return 1;
    }
    taskENTER_CRITICAL();
    *timeouts = *timeouts + 1U;
    taskEXIT_CRITICAL();
    return 0;
}

static void ring_unlock(SemaphoreHandle_t m)
{
    if (xTaskGetSchedulerState() != taskSCHEDULER_NOT_STARTED)
    {
        (void)xSemaphoreGive(m);
    }
}

int trace_lock(void)
{
    return ring_lock(trace_mtx, &trace_lock_to);
}

void trace_unlock(void)
{
    ring_unlock(trace_mtx);
}

/* Gecikme örneği (A-17); tür başına en büyük değer HEALTH B için. */
static void lat_add(uint8_t kind, uint32_t us)
{
    if (ring_lock(lat_mtx, &lat_lock_to) == 0)
    {
        return;                         // örnek düşer, lat_lock_to sayar
    }
    lat_put((kind == LK_RX_TO_PARSE) ? &lat_rx : &lat, kind, us);   // H-114: 50 Hz'te ~229 / s rx örneği karar örneklerini ezmez
    if ((kind == LK_FRAME_TO_DECISION) && (us > f2d_max_us))
    {
        f2d_max_us = us;
    }
    if ((kind == LK_STOP_PATH) && (us > stop_max_us))
    {
        stop_max_us = us;
    }
    ring_unlock(lat_mtx);
}

/* tx_ctrl_q'ya değerle, beklemeden; yazar kimliği sayaç içindir (her yazar yalnız kendi sayacını artırır). */
static int txq_put(uint8_t who, uint8_t type, const uint8_t *p, uint8_t len)
{
    OutMsg m;

    m.type = type;
    m.len = len;
    memcpy(m.p, p, len);
    if (xQueueSend(tx_ctrl_q, &m, 0) != pdPASS)
    {
        rej[who] = rej[who] + 1U;
        return 0;
    }
    enq[who] = enq[who] + 1U;
    (void)xTaskNotify(tx_handle, BIT_TX_QUEUE, eSetBits);   // önce veri, sonra bildirim (docs/05 2.2)
    return 1;
}

static uint8_t tx_pending(void)
{
    uint32_t e = enq[ENQ_CTRL] + enq[ENQ_PARSER] + enq[ENQ_IMU] + enq[ENQ_SUP];
    return (uint8_t)(e != deq);
}

/* ---------- app_link.h (imu_task) ---------- */
int app_send(uint8_t type, const uint8_t *p, uint8_t len)
{
    return txq_put(ENQ_IMU, type, p, len);
}

/* Seviye olayları ctrl'a; ONSET ve A_FULL bitişi karar değiştirmez (yalnız QUAKE çerçevesi). Dolu ise 0. */
int app_quake_event(uint8_t ev, uint8_t level, uint8_t m10)
{
    if ((ev != QE_LEVEL_UP) && (ev != QE_LEVEL_DOWN) && (ev != QE_END))
    {
        return 1;
    }
    const QuakeMsg q = { ev, level, m10 };
    if (xQueueSend(quake_q, &q, 0) != pdPASS)
    {
        return 0;
    }
    (void)xTaskNotify(ctrl_handle, BIT_QUAKE, eSetBits);
    return 1;
}

/* ---------- parser_task ---------- */

/* KEY_SET (A2): yeni uzun dönem anahtar yedek SRAM'e yazılır ve alan uca kurulur; ACK'ten sonra PC yeni anahtarla HELLO
   gönderir. Yük yanlışsa NACK BAD_LEN, eski oturumsa STALE_SESSION. Aynı SEQ'in yinelemesi aynı anahtarı yeniden yazar. */
static void parser_key_set(const FrameView *v)
{
    uint8_t p[6];

    if (v->session != session)
    {
        (void)proto_nack(p, v->seq, v->type, NACK_STALE_SESSION);
    }
    else if (ls_board_key(&ls_rx, v, link_key) == 0)
    {
        (void)proto_nack(p, v->seq, v->type, NACK_BAD_LEN);
    }
    else
    {
        key_store_save(link_key);
        ls_rx_mask(&ls_rx, LS_DIR_PC, &frx);   // el sıkışma adayları yeni anahtarla
        (void)proto_ack(p, v->seq, v->type, 0U, 1U);     // bilgi 1: anahtar yazıldı (PC ACK'i NACK'ten ayırır)
        (void)txq_put(ENQ_PARSER, B2P_ACK, p, 6U);
        return;
    }
    if (txq_put(ENQ_PARSER, B2P_NACK, p, 4U) != 0)
    {
        ++nack_sent;
    }
}

/* A19: konum önemli, kaybolmaz. sensor_q doluysa robotun en yeni örneği bekleyen yuvaya yazılır (aynı robotun eskisi
   geçersizdir); robotun yuvası doluyken gelen örnek de sırayı korumak için yuvaya gider. 1 kuyruğa girdi, 0 yuvada. */
static int sensor_put(const SensorMsg *s)
{
    if ((s->robot == 0U) || (s->robot > W_ROBOTS))
    {
        return (xQueueSend(sensor_q, s, 0) == pdPASS) ? 1 : 0;   // ctrl aralık dışını atar; yuva yok
    }
    uint16_t bit = (uint16_t)(1U << s->robot);
    if (((sensor_pend_bits & bit) == 0U) && (xQueueSend(sensor_q, s, 0) == pdPASS))
    {
        return 1;
    }
    if ((sensor_pend_bits & bit) != 0U)
    {
        ++sensor_q_drop;                // yuvadaki eski örnek yenisiyle değişti
    }
    sensor_pend[s->robot] = *s;
    sensor_pend_bits = (uint16_t)(sensor_pend_bits | bit);
    return 0;
}

/* Bekleyen yuvaları robot sırasıyla kuyruğa boşaltır; kuyruk dolarsa kalanlar sonraki turda. 1 en az biri gitti. */
static int sensor_flush(void)
{
    int sent = 0;

    for (uint8_t r = 1; (r <= W_ROBOTS) && (sensor_pend_bits != 0U); ++r)
    {
        uint16_t bit = (uint16_t)(1U << r);
        if ((sensor_pend_bits & bit) == 0U)
        {
            continue;
        }
        if (xQueueSend(sensor_q, &sensor_pend[r], 0) != pdPASS)
        {
            break;
        }
        sensor_pend_bits = (uint16_t)(sensor_pend_bits & ~bit);
        sent = 1;
    }
    return sent;
}

/* frame_push sink'i (A-03): SENSOR -> sensor_q, DIAG -> diag_q, komut ve HELLO -> cmd_q, ret -> NACK. FrameView yükü bu çağrı süresince
   geçerlidir; kuyruğa değerle kopyalanır. */
static void parser_on_frame(void *ctx, const FrameView *v, FrameResult res)
{
    ProtoOut o;
    FrameView pv;
    uint8_t npc[LS_NONCE_LEN];

    (void)ctx;
    if (res != FRAME_OK)
    {
        return;                         // sayacı frame.c tuttu
    }
    uint32_t c0 = timer_us();
    LsRx lr = ls_board_open(&ls_rx, v, ls_pt, &pv, npc);
    if (lr == LS_RX_HELLO)
    {
        LsHandoff hs;
        uint8_t nb[LS_NONCE_LEN];
        board_random(nb, LS_NONCE_LEN);
        ls_board_hello(&ls_rx, link_key, npc, nb, &hs);
        (void)xQueueOverwrite(ls_mb, &hs);      // tx HELLO_RSP'de alır; ardışık HELLO'da sonuncusu geçerli
    }
    else if ((lr == LS_RX_FRAME) && ((uint32_t)(timer_us() - c0) > ls_open_max_us))
    {
        ls_open_max_us = timer_us() - c0;       // doğrulama + çözme süresi (HEALTH B)
    }
    if (lr == LS_RX_DROP)
    {
        return;                         // değiştirilmiş, tekrar edilen ya da şifresiz çerçeve: yan etki yok (sayaç ls_rx)
    }
    ls_rx_mask(&ls_rx, LS_DIR_PC, &frx);   // A1: HELLO anahtarı değiştirdiyse 72 maske adayı yeniden (yoksa iş yok)
    v = &pv;                            // bundan sonrası düz (iç protokol sürüm 1) görünüm
    if (v->type == P2B_KEY_SET)
    {
        parser_key_set(v);
        return;
    }
    uint8_t route = protocol_route(v, session, chunk_t_rx, &o);
    if (chunk_t_rx != LAT_INVALID)
    {
        lat_add(LK_RX_TO_PARSE, timer_us() - chunk_t_rx);
    }
    switch (route)
    {
        case PR_SENSOR:
            if (sensor_put(&o.sensor) == 0)
            {
                return;                 // bekleyen yuvada: kuyruk açılınca gider
            }
            break;
        case PR_DIAG:
            if (xQueueSend(diag_q, &o.diag, 0) != pdPASS)
            {
                ++diag_q_drop;          // A19: arıza durumu 100 ms'de yeniden gelir
                return;
            }
            break;
        case PR_CMD:
        case PR_HELLO:
            if (xQueueSend(cmd_q, &o.cmd, 0) != pdPASS)
            {
                ++cmd_q_full;
                if (route == PR_CMD)
                {
                    uint8_t p[4];
                    (void)proto_nack(p, v->seq, v->type, NACK_BUSY);     // PC aynı SEQ ile yeniden dener
                    if (txq_put(ENQ_PARSER, B2P_NACK, p, 4U) != 0)
                    {
                        ++nack_sent;
                    }
                }
                return;
            }
            break;
        case PR_NACK:
        {
            uint8_t p[4];
            (void)proto_nack(p, v->seq, v->type, o.nack);
            if (txq_put(ENQ_PARSER, B2P_NACK, p, 4U) != 0)
            {
                ++nack_sent;
            }
            trace_put(&ctrl.tr, tick_ms(), v->seq, TA_PARSER, TE_NACK, 0, v->type, o.nack, 0);
            return;
        }
        case PR_DROP_VER:
            ++ver_drop;
            return;
        default:
            ++stale_drop;               // eski oturumun SENSOR / DIAG'ı
            return;
    }
    (void)xTaskNotify(ctrl_handle, BIT_INPUT, eSetBits);
}

/* Akış derinliği ve kuyruk yüksek su seviyeleri (HEALTH B): yalnız gözlem. */
static void parser_levels(size_t n)
{
    size_t level = xStreamBufferBytesAvailable(rx_stream) + n;
    if (level > rx_stream_max)
    {
        rx_stream_max = (uint16_t)level;
    }
    UBaseType_t c = uxQueueMessagesWaiting(cmd_q);
    UBaseType_t s = uxQueueMessagesWaiting(sensor_q);
    if (c > cmd_q_max)
    {
        cmd_q_max = (uint8_t)c;
    }
    if (s > sensor_q_max)
    {
        sensor_q_max = (uint8_t)s;
    }
}

/* Alım task'ı (P4): rx_stream'den en çok 64 B, 20 ms beklemeyle (yarım çerçeve zaman aşımı bu periyotta). Damgalar
   rx_ts_q'dan alınır; okunan parçanın son baytını getiren boşaltmanın anı o parçadaki çerçevelerin t_rx'idir (çerçeve
   parçanın ortasında bitmişse gecikme en çok bir parçanın varış süresi, 64 B @ 1 Mbaud = 0,64 ms kadar az ölçülür). */
static void parser_task(void *arg)
{
    (void)arg;
    static uint8_t buf[RX_READ_CHUNK];
    uint32_t consumed = 0U;

    for (;;)
    {
        uint32_t now = tick_ms();
        if ((health_recovery_pending(HEALTH_PARSER) != 0) && (inject_noack(HEALTH_PARSER) == 0))
        {
            frame_rx_init(&frx);        // yarım çerçeve atılır (09_Watchdog 5)
            ls_rx.mask_dirty = 1U;      // maske adayları da silindi: yeniden kurulur
            ls_rx_mask(&ls_rx, LS_DIR_PC, &frx);
            inject_clear(INJ_PARSER_HANG);
            health_recovery_done(HEALTH_PARSER);
            trace_put(&ctrl.tr, now, 0, TA_PARSER, TE_RECOVERY_REQ, 0, HEALTH_PARSER, 1, 0);
        }
        if (inject_active(INJ_PARSER_HANG, now) != 0)
        {
            vTaskDelay(pdMS_TO_TICKS(RX_WAIT_MS));     // okumaz: akış dolar, ilerleme durur
            health_pulse(HEALTH_PARSER, 0);
            continue;
        }
        size_t n = xStreamBufferReceive(rx_stream, buf, sizeof(buf), pdMS_TO_TICKS(RX_WAIT_MS));
        tm_begin(TS_PARSER);            // tur: akıştan dönüşten sonraki iş (U3)
        now = tick_ms();
        RxStamp t;
        UBaseType_t ts = uxQueueMessagesWaiting(rx_ts_q);
        if (ts > rx_ts_max)
        {
            rx_ts_max = (uint8_t)ts;
        }
        while (xQueueReceive(rx_ts_q, &t, 0) == pdPASS)
        {
            lat_stamp_push(&stamps, t.total, t.t_us);
        }
        parser_levels(n);
        if ((sensor_pend_bits != 0U) && (sensor_flush() != 0))
        {
            (void)xTaskNotify(ctrl_handle, BIT_INPUT, eSetBits);
        }
        if (n > 0U)
        {
            consumed += (uint32_t)n;
            chunk_t_rx = lat_match(&stamps, consumed);
            frame_push(&frx, buf, n, now, uart_rx_loss_epoch(), parser_on_frame, NULL);
        }
        frame_tick(&frx, now, uart_rx_loss_epoch());
        if (uart_link_rx_rearm_needed() != 0)
        {
            (void)uart_link_rx_restart();
        }
        /* İlerleme: bayt tüketti ya da akış boş (geride değil). */
        health_pulse(HEALTH_PARSER, (n > 0U) || (xStreamBufferIsEmpty(rx_stream) == pdTRUE));
        tm_end(TS_PARSER);
    }
}

/* ---------- ctrl_task ---------- */

/* ctrl_core çıkışı: tx_ctrl_q'ya 0 bekleme. Ret ctrl_core'da sayılır (tx_full) ve SAFE kararına girer (A-14). İşlenen
   komutun ilk mesajı gecikme örneğidir: STOP_REQ'te STOP (STOP_PATH), diğerlerinde FRAME_TO_DECISION. */
static int ctrl_emit(void *ctx, const OutMsg *m)
{
    (void)ctx;
    if (xQueueSend(tx_ctrl_q, m, 0) != pdPASS)
    {
        return 0;
    }
    enq[ENQ_CTRL] = enq[ENQ_CTRL] + 1U;
    if (lat_t_rx != LAT_INVALID)
    {
        uint8_t kind = ((m->type == B2P_STOP) && (lat_type == P2B_STOP_REQ)) ? LK_STOP_PATH : LK_FRAME_TO_DECISION;
        lat_add(kind, timer_us() - lat_t_rx);
        lat_t_rx = LAT_INVALID;
    }
    (void)xTaskNotify(tx_handle, BIT_TX_QUEUE, eSetBits);
    return 1;
}

/* Sentetik deprem olayı: ctrl'a ve QUAKE çerçevesiyle PC'ye (src INJECT). */
static void iq_event(uint8_t ev, uint8_t level, uint32_t now)
{
    OutMsg m;

    iq.level = level;
    ctrl_on_quake(&ctrl, ev, level, now);
    m.type = MSG_QUAKE;
    m.len = (uint8_t)quake_encode(ev, level, iq.m10, 0U, now - iq.t0, QUAKE_SRC_INJECT, m.p);
    (void)ctrl_emit(NULL, &m);
}

/* INJECT QUAKE profili, docs/16 deprem modeliyle aynı yamuk: süre/3 yükselir, süre/3 tepede kalır, süre/3 iner
   (PC depo fiziği raf düşmelerini aynı M(t) ile hesaplar). Eşikler seismic.c ile aynı (L1 ≥ 3,5, L2 ≥ 5,5,
   L2→L1 < 4,5, bitiş < 2,5). Profil sürerken gerçek IMU olayları ctrl'a verilmez. */
static void iq_step(uint32_t now)
{
    if (iq.active == 0U)
    {
        return;
    }
    uint32_t t = now - iq.t0;
    uint32_t d = iq.dur;
    uint32_t third = d / 3U;                    // INJECT d >= 1000 ms: third >= 333, bölme sıfıra değil
    if (t >= d)
    {
        iq.m10 = 0U;
    }
    else if (t < third)
    {
        iq.m10 = (uint8_t)(((uint32_t)iq.peak * t) / third);
    }
    else if (t < (d - third))
    {
        iq.m10 = iq.peak;
    }
    else
    {
        iq.m10 = (uint8_t)(((uint32_t)iq.peak * (d - t)) / third);
    }
    if ((iq.level < 2U) && (iq.m10 >= 55U))
    {
        iq_event(QE_LEVEL_UP, 2U, now);
    }
    else if ((iq.level < 1U) && (iq.m10 >= 35U))
    {
        iq_event(QE_LEVEL_UP, 1U, now);
    }
    else if ((iq.level == 2U) && (iq.m10 < 45U) && (2U * t > d))
    {
        iq_event(QE_LEVEL_DOWN, 1U, now);
    }
    else if ((2U * t > d) && (iq.m10 < 25U))
    {
        if (iq.level != 0U)
        {
            iq_event(QE_END, 0U, now);
        }
        iq.active = 0U;
    }
}

/* Kart katmanının komutları (ctrl_core tekrar algılamasından sonra): MAINT_CLEAR ve INJECT. 0 uygulandı, aksi NACK. */
static uint8_t ctrl_hook(void *ctx, const Cmd *cmd, uint32_t now)
{
    (void)ctx;
    if (cmd->type == P2B_MAINT_CLEAR)
    {
        if (be16(cmd->p) != MAINT_MAGIC)
        {
            return NACK_BAD_ARG;
        }
        boot_mark_healthy();            // streak 0: sonraki açılış bakımsız
        return 0U;
    }
    if ((cmd->type != P2B_INJECT) || (APP_FAULT_INJECT == 0))
    {
        return NACK_BAD_STATE;
    }
    uint8_t kind = cmd->p[0];
    uint16_t arg = be16(&cmd->p[1]);
    uint16_t dur = be16(&cmd->p[3]);
    switch (kind)
    {
        case INJ_QUAKE:
            if ((dur < 1000U) || (arg == 0U) || (arg > 70U) || (iq.active != 0U))
            {
                return NACK_BAD_ARG;
            }
            iq.active = 1U;
            iq.peak = (uint8_t)arg;
            iq.dur = dur;
            iq.t0 = now;
            iq.level = 0U;
            iq.m10 = 0U;
            return 0U;
        case INJ_TX_STALL:
        case INJ_CTRL_HANG:
        case INJ_PARSER_HANG:
        case INJ_IMU_OFF:
        case INJ_DISPLAY_HANG:
        case INJ_CPU_HOG:
            if (dur == 0U)
            {
                return NACK_BAD_ARG;
            }
            inject_set(kind, now, dur, arg);
            return 0U;
        case INJ_RECOVERY_NOACK:
            if (arg >= HEALTH_COUNT)
            {
                return NACK_BAD_ARG;
            }
            inject_set(kind, now, 0U, arg);
            return 0U;
        case INJ_IRQ_OFF:
        case INJ_HARDFAULT:
        case INJ_ASSERT:
            fatal_kind = kind;          // ACK gitsin diye ertelenir
            fatal_at = now + FATAL_DELAY_MS;
            return 0U;
        default:
            return NACK_BAD_ARG;
    }
}

/* Ertelenmiş ölümcül enjeksiyonlar (09_Watchdog 7.8): her biri kendi neden koduyla resetle biter. */
static void run_fatal(uint32_t now)
{
    if ((fatal_kind == 0U) || ((int32_t)(now - fatal_at) < 0))
    {
        return;
    }
    if (fatal_kind == INJ_IRQ_OFF)
    {
        watchdog_note(REASON_IRQ_OFF);
        __disable_irq();
        for (;;)
        {
        }
    }
    if (fatal_kind == INJ_HARDFAULT)
    {
        (void)*(volatile uint32_t *)BAD_ADDR;  // MemManage -> fault_note -> REASON_HARDFAULT
    }
    configASSERT(0);                    // INJ_ASSERT: fatal() -> REASON_ASSERT
}

/* Overlay bitleri (08_Protokol 4.2.2): L1, L2, imu_lost, display_lost, link_degraded (SAFE), STALL. */
static uint8_t overlay_bits(void)
{
    uint8_t o = 0U;
    if (ctrl.qc.level >= 1U)
    {
        o |= 0x01U;
    }
    if (ctrl.qc.level >= 2U)
    {
        o |= 0x02U;
    }
    o |= (uint8_t)((degraded & 0x03U) << 2);
    if (ctrl.mode == MODE_SAFE)
    {
        o |= 0x10U;
    }
    if (ctrl.qc.stalls != 0U)
    {
        o |= 0x20U;
    }
    return o;
}

/* 20 Hz yayın: ekran aynası (SCENE_R/S + panel) ve tx'in HEALTH için okuduğu ctrl sayaçları. World'ü yalnız ctrl
   okur; diğer task'lar bu kopyayı görür (04_Mimari 5). */
static void publish_view(uint32_t now)
{
    SceneSeis q;
    SeisSummary s;

    memset(&q, 0, sizeof(q));
    if (iq.active != 0U)
    {
        q.level = iq.level;
        q.m10 = iq.m10;
        q.shaking = 1U;
        q.inject = 1U;
    }
    else if (imu_seis_peek(&s) != 0)
    {
        q.level = s.level;
        q.m10 = s.m10;
        q.shaking = s.event_open;
        q.seis_seq = (uint16_t)s.samples;
        q.seis_val = s.ring[SEIS_MSG_RING - 1U];
    }
    uint8_t ov = overlay_bits();
    ++scene_seq;
    scene_r_encode(&ctrl, scene_seq, &q, ov, view.v.r);
    view.v.s_len = scene_s_encode(&ctrl, scene_seq, view.v.s);

    const uint8_t cap[3] = { CMD_Q_LEN, SENSOR_Q_LEN, TX_CTRL_Q_LEN };
    const uint8_t lev[3] = { (uint8_t)uxQueueMessagesWaiting(cmd_q), (uint8_t)uxQueueMessagesWaiting(sensor_q),
                             (uint8_t)uxQueueMessagesWaiting(tx_ctrl_q) };
    const uint8_t hwm[3] = { cmd_q_max, sensor_q_max, tx_ctrl_max };
    char tick[PANEL_TICKER_MAX + 1U];
    int tl = snprintf(tick, sizeof(tick), "GRANT %lu  ROUTE %lu  SYNC %lu  SAFE %lu",
                      (unsigned long)ctrl.s.grants, (unsigned long)ctrl.s.routes, (unsigned long)ctrl.s.syncs,
                      (unsigned long)ctrl.s.safe_entries);
    if ((tl < 0) || ((size_t)tl >= sizeof(tick)))
    {
        tick[0] = '\0';                 // sığmadı: boş şerit (kesik metin gösterilmez)
    }
    view.v.p_len = panel_encode(&ctrl, scene_seq, session, now, lev, cap, hwm, tick, view.v.p);

    view.s = ctrl.s;
    view.mode = ctrl_wire_mode(ctrl.mode);
    view.overlay = ov;
    view.m10 = q.m10;
    view.jobs_pending = dispatch_pending(&ctrl.d);
    view.jobs_done = ctrl.d.done;
    view.deadlocks = ctrl.dl.deadlocks;
    view.stalls = ctrl.qc.stalls;
    view.quarantines = ctrl.b.quarantines;
    view.trace_lost = ctrl.tr.lost;
    uint8_t unk = 0U;
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        unk = (uint8_t)(unk + (((ctrl.b.rb[r].state != RB_KNOWN) && (ctrl_present(&ctrl, r) != 0)) ? 1U : 0U));
    }
    view.unknown = unk;
    view.obstacles = ctrl.qc.n_obs;             // listedeki engeller; dizide kalan eski kayıt sayılmaz (H-75 ile aynı kök)
    (void)xQueueOverwrite(view_mb, &view);
}

/* Giriş kuyrukları: önce komutların tamamı, sonra deprem olayları, sonra en çok 32 SENSOR, en son en çok 8 DIAG
   (docs/04 4.1, A19: önem sırası). */
static void ctrl_inputs(uint32_t now)
{
    Cmd c;
    QuakeMsg q;
    SensorMsg s;
    DiagMsg d;

    while (xQueueReceive(cmd_q, &c, 0) == pdPASS)
    {
        lat_t_rx = c.t_rx_us;
        lat_type = c.type;
        if (c.type == P2B_HELLO)
        {
            ctrl_on_hello(&ctrl, &c, now);
        }
        else
        {
            ctrl_on_cmd(&ctrl, &c, now);
        }
        lat_t_rx = LAT_INVALID;         // mesaj üretmeyen komutun örneği yok
    }
    while (xQueueReceive(quake_q, &q, 0) == pdPASS)
    {
        if (iq.active == 0U)
        {
            ctrl_on_quake(&ctrl, q.ev, q.level, now);
        }
    }
    for (uint32_t i = 0; (i < SENSOR_PER_TURN) && (xQueueReceive(sensor_q, &s, 0) == pdPASS); ++i)
    {
        ctrl_on_sensor(&ctrl, &s, now);
    }
    for (uint32_t i = 0; (i < DIAG_PER_TURN) && (xQueueReceive(diag_q, &d, 0) == pdPASS); ++i)
    {
        ctrl_on_diag(&ctrl, &d, now);
    }
}

/* Tick kancasından (SysTick ISR, her tick = 1 ms, tick_ms ile aynı varsayım): CTRL_TICK_MS tickte bir ctrl'ye BIT_TICK
   verir. Tik kesmenin içinde başlar; eski "kalan süreyi oku, sonra bekle" düzenindeki yarış (okuma ile bloklama arasında
   daha öncelikli task çalışırken tick sınırı geçerse bir tick geç uyanma) yoktur (TICK-01, 12_Performans 10).
   Sayaç önce artar, bildirim sonra: ctrl biti görünce sayacın yeni değerini okur. */
void product_tick_isr(void)
{
    static uint32_t n;                  // yalnız bu ISR yazar ve okur

    if (ctrl_handle == NULL)
    {
        return;                         // ctrl yok (product_start çağrılmadı)
    }
    if (++n < CTRL_TICK_MS)
    {
        return;
    }
    n = 0U;
    ctrl_ticks_given = ctrl_ticks_given + 1U;
    BaseType_t woken = pdFALSE;
    (void)xTaskNotifyFromISR(ctrl_handle, BIT_TICK, eSetBits, &woken);   // eSetBits her zaman pdPASS
    portYIELD_FROM_ISR(woken);          // ctrl çalışandan öncelikliyse tick kesmesinin çıkışında ona geçilir
}

/* Karar task'ı (P3, A-05): bildirim (BIT_INPUT, BIT_QUAKE) ya da 10 ms tik (BIT_TICK, tick kancası); dünyanın tek
   yazarı. Tur süresi TIM2 ile ölçülür (HEALTH B ctrl_turn_max). */
static void ctrl_task(void *arg)
{
    (void)arg;
    uint32_t seen = ctrl_ticks_given;   // işlenen son kanca tiki
    uint32_t next_view = tick_ms() + CTRL_TICK_MS;

    for (;;)
    {
        uint32_t v = 0U;
        /* Süresiz bekleme: tik kesmeden her 10 ms gelir, kalan süre hesabı yok. Bağımsız denetim supervisor'da: ctrl
           dönmezse heartbeat durur, toparlanma, sonra IWDG (09_Watchdog 7). */
        (void)xTaskNotifyWait(0U, BIT_INPUT | BIT_QUAKE | BIT_TICK, &v, portMAX_DELAY);
        tm_begin(TS_CTRL);              // tur: bildirim ya da tik (U3)
        uint32_t now = tick_ms();
        uint32_t given = ctrl_ticks_given;  // hizalı 32 bit okuma tek komut: kancayla yırtılmaz
        uint32_t ticks = given - seen;      // bu tura gelen tik (sarmada da doğru)
        seen = given;
        if ((health_recovery_pending(HEALTH_CTRL) != 0) && (inject_noack(HEALTH_CTRL) == 0))
        {
            inject_clear(INJ_CTRL_HANG);
            inject_clear(INJ_CPU_HOG);
            (void)xQueueReset(cmd_q);   // yarım kalan komutlar: PC cevapsız kalanı aynı SEQ ile yeniden gönderir
            (void)xQueueReset(sensor_q);
            (void)xQueueReset(diag_q);
            ctrl_recover(&ctrl, now);   // SAFE + SYNC_REQ(RECOVERY) (09_Watchdog 7.7)
            health_recovery_done(HEALTH_CTRL);
        }
        if (inject_active(INJ_CTRL_HANG, now) != 0)
        {
            health_pulse(HEALTH_CTRL, 0);   // sahte heartbeat: tur işi yok (09_Watchdog 9.2)
            continue;
        }
        uint32_t t0 = timer_us();
        ctrl_inputs(now);
        if (ticks != 0U)
        {
            tm_tick(TS_CTRL);           // 10 ms tik: sapma ve kaçan tik ölçülür
            ctrl_starve(&ctrl, starve_safe, now);   // A17: supervisor'ın açlık kararı
            ctrl_tick(&ctrl, now, tx_last_done_ms, tx_pending());
            iq_step(now);
            if (ticks > 1U)
            {
                ctrl_overrun += ticks - 1U;     // tur bir tikten uzun sürdü: birikmiş tikler toplu işlenmez
            }
        }
        if ((sup_fault != 0U) && (ctrl.mode != MODE_FAULT))
        {
            ctrl_fault(&ctrl, now);
        }
        if ((int32_t)(now - next_view) >= 0)
        {
            next_view += TEL_PERIOD_MS;
            if ((int32_t)(now - next_view) >= 0)
            {
                next_view = now + TEL_PERIOD_MS;
            }
            publish_view(now);
        }
        if (inject_active(INJ_CPU_HOG, now) != 0)
        {
            uint32_t h0 = timer_us();
            while ((uint32_t)(timer_us() - h0) < inject_arg(INJ_CPU_HOG))
            {
            }
        }
        run_fatal(now);
        uint32_t us = timer_us() - t0;
        if (us > ctrl_turn_max_us)
        {
            ctrl_turn_max_us = us;
        }
        health_pulse(HEALTH_CTRL, 1);
        tm_end(TS_CTRL);
    }
}

/* ---------- tx_task ---------- */

/* Bir çerçeveyi kodlayıp USART1 TX DMA ile gönderir, bitmesini en çok TX_WAIT_MS bekler; SEQ burada artar.
   Tamamlandıysa 1 (sağlık ilerlemesi ve A-14 tx_last_done_ms). */
static int tx_frame(uint8_t type, const uint8_t *p, uint8_t len)
{
    uint32_t v = 0U;
    LsHandoff hs;
    const LsHandoff *hp = NULL;

    if ((type == B2P_HELLO_RSP) && (xQueueReceive(ls_mb, &hs, 0) == pdPASS))
    {
        hp = &hs;                       // parser'ın doğruladığı son HELLO
    }
    uint32_t c0 = timer_us();
    size_t n = ls_board_tx(&ls_tx, hp, type, session, ++tx_seq, p, len, tx_buf, sizeof(tx_buf));
    if ((n != 0U) && (type != B2P_HELLO_RSP) && ((uint32_t)(timer_us() - c0) > ls_seal_max_us))
    {
        ls_seal_max_us = timer_us() - c0;
    }
    if (n == 0U)
    {
        /* Oturum anahtarı yok (açılış, PC henüz HELLO göndermedi): çerçeve gönderilmez ama "işlendi" sayılır; yoksa PC
           bağlı değilken tx ilerlemiyor görünür ve supervisor toparlanma ister (ls_tx.nokey sayar). */
        return 1;
    }
    while (xTaskNotifyWait(0U, BIT_TX_DONE, &v, 0U) == pdTRUE)   // geçmiş aktarımdan kalan TC bitini tüket
    {
    }
    if (uart_tx_start(tx_buf, (uint16_t)n) == 0)
    {
        uart_tx_abort();
        ++tx_start_fail;
        return 0;
    }
    TimeOut_t to;
    TickType_t left = pdMS_TO_TICKS(TX_WAIT_MS);
    vTaskSetTimeOutState(&to);
    for (;;)
    {
        if ((xTaskNotifyWait(0U, BIT_TX_DONE, &v, left) == pdTRUE) && ((v & BIT_TX_DONE) != 0U))
        {
            ++tx_frames;
            tx_last_done_ms = tick_ms();
            return 1;
        }
        if (xTaskCheckForTimeOut(&to, &left) != pdFALSE)
        {
            uart_tx_abort();
            ++tx_timeouts;
            return 0;
        }
    }
}

/* Kontrol kuyruğunun tamamı: telemetriden önce (kontrol mesajı telemetrinin arkasında beklemez). */
static int drain_ctrl(void)
{
    OutMsg m;
    int done = 0;

    UBaseType_t w = uxQueueMessagesWaiting(tx_ctrl_q);
    if (w > tx_ctrl_max)
    {
        tx_ctrl_max = (uint8_t)w;
    }
    while (xQueueReceive(tx_ctrl_q, &m, 0) == pdPASS)
    {
        deq = deq + 1U;
        done |= tx_frame(m.type, m.p, m.len);
    }
    return done;
}

static void health_a(uint8_t out[HEALTH_A_LEN])
{
    HealthA h;
    UartRxStats u;
    SeisSummary s;
    DisplayStats ds;
    const ResetBoot *b = watchdog_boot();
    ResetRecord r;

    memset(&h, 0, sizeof(h));
    uart_rx_stats(&u);
    watchdog_record_copy(&r);
    int imu = imu_seis_peek(&s);
    int dsp = display_stats(&ds);
    h.mode = tv.mode;
    h.overlay = tv.overlay;
    h.sup_state = sup_fault;
    h.uptime_ms = tick_ms();
    h.feeds = feeds;
    h.m10 = tv.m10;
    h.imu_state = ((degraded & 0x01U) != 0U) ? 2U : (uint8_t)((imu != 0) && (s.imu_ok != 0U));
    h.fps = (dsp != 0) ? (uint8_t)(ds.fps10 / 10U) : 0U;
    h.rx_bytes = u.rx_bytes;
    h.crc_err = frx.crc_err;
    h.frame_err = frx.len_err + frx.frame_timeouts + frx.frame_loss_drop;
    h.rx_drops = u.rx_drops;
    h.rx_errors = u.rx_errors;
    h.sensor_drop = sensor_q_drop;
    h.cmd_full = cmd_q_full;
    h.tx_full = rej[ENQ_CTRL] + rej[ENQ_PARSER] + rej[ENQ_IMU] + rej[ENQ_SUP];
    h.tx_timeouts = tx_timeouts;
    h.jobs_pending = tv.jobs_pending;
    h.jobs_done = tv.jobs_done;
    h.grants = tv.s.grants;
    h.replans = tv.s.routes;            // gönderilen ROUTE (yeni iş, yeniden planlama, geri çekilme)
    h.deadlocks = tv.deadlocks;
    h.invariant_viol = tv.s.invariant_viol;
    h.unknown_robots = tv.unknown;
    h.obstacles = tv.obstacles;
    h.trace_lost = tv.trace_lost;
    h.heap_min = (uint32_t)xPortGetMinimumEverFreeHeapSize();
    h.boot_streak = (uint8_t)((r.iwdg_streak > 255U) ? 255U : r.iwdg_streak);
    h.prev_reason = (uint8_t)b->prev_reason;
    h.sync_count = tv.s.syncs;
    h.recoveries = recoveries;
    h.degraded = degraded;
    h.boot_to_first_feed_ms = first_feed_ms;
    h.stalls = tv.stalls;
    h.violations = tv.s.violations;
    h.safe_entries = tv.s.safe_entries;
    h.quarantines = tv.quarantines;
    (void)health_a_encode(&h, out);
}

static uint16_t hwm16(TaskHandle_t t)
{
    UBaseType_t w = (t != NULL) ? uxTaskGetStackHighWaterMark(t) : 0U;
    return (w > 0xFFFFU) ? 0xFFFFU : (uint16_t)w;
}

static void health_b(uint8_t out[HEALTH_B_LEN])
{
    HealthB h;
    ImuStats is;
    DisplayStats ds;

    memset(&h, 0, sizeof(h));
    imu_stats(&is);
    int dsp = display_stats(&ds);
    h.hwm[0] = hwm16(parser_handle);
    h.hwm[1] = hwm16(ctrl_handle);
    h.hwm[2] = hwm16(tx_handle);
    h.hwm[3] = (uint16_t)is.stack_free_words;
    h.hwm[4] = (dsp != 0) ? (uint16_t)ds.stack_free : 0xFFFFU;
    h.hwm[5] = hwm16(sup_handle);
    h.rx_stream_max = rx_stream_max;
    h.rx_ts_max = rx_ts_max;
    h.cmd_q_max = cmd_q_max;
    h.sensor_q_max = sensor_q_max;
    h.tx_ctrl_max = tx_ctrl_max;
    if (ring_lock(lat_mtx, &lat_lock_to) != 0)
    {
        h.frame_to_decision_max = f2d_max_us;
        h.stop_path_max = stop_max_us;
        h.lat_lost = lat.lost;          // H-114: ezilen karar örneği (0 olmalı)
        h.lat_rx_lost = lat_rx.lost;    // ezilen rx→ayrıştırma örneği (yüksek SENSOR hızında olabilir)
        ring_unlock(lat_mtx);
    }
    h.imu_block_max = (uint16_t)((is.block_us_max > 0xFFFFU) ? 0xFFFFU : is.block_us_max);
    h.display_frame_max = (dsp != 0) ? (uint16_t)((ds.frame_us_max > 0xFFFFU) ? 0xFFFFU : ds.frame_us_max) : 0U;
    h.ctrl_turn_max = (uint16_t)((ctrl_turn_max_us > 0xFFFFU) ? 0xFFFFU : ctrl_turn_max_us);
    h.ls_seal_max = ls_seal_max_us;     // 32 bit tek kelime: okuma bölünmez
    h.ls_open_max = ls_open_max_us;
    h.ls_auth_fail = ls_rx.auth_fail;   // parser'ın sayaçları: sayaç okuması tek kelime, küçük gecikme önemsiz
    h.ls_replay = ls_rx.replay;
    h.ls_plain = ls_rx.plain + ls_rx.nokey;
    h.q_now[0] = (uint8_t)uxQueueMessagesWaiting(cmd_q);   // S16: kuyruk panosu
    h.q_now[1] = (uint8_t)uxQueueMessagesWaiting(sensor_q);
    h.q_now[2] = (uint8_t)uxQueueMessagesWaiting(diag_q);
    h.q_now[3] = (uint8_t)uxQueueMessagesWaiting(tx_ctrl_q);
    h.diag_q_drop = diag_q_drop;
    h.trace_lock_to = trace_lock_to;
    h.lat_lock_to = lat_lock_to;
    (void)health_b_encode(&h, out);
}

static size_t tasks_frame(uint8_t *out, uint32_t now);

/* Telemetri turu (50 ms): SEIS, SCENE_R/S (+ ekran), HEALTH (200 ms'de bir, A/B dönüşümlü), TASKS (1 s), TRACE ve LAT
   kalan bantla. Her çerçeveden önce kontrol kuyruğu boşaltılır. Bir çerçeve tamamlandıysa 1. */
static int telemetry(uint32_t n)
{
    int done = 0;
    uint8_t p[FRAME_LEN_MAX];
    SeisSummary s;

    if (imu_seis_peek(&s) != 0)
    {
        done |= drain_ctrl();
        (void)seis_encode(&s, p);
        done |= tx_frame(MSG_SEIS, p, SEIS_LEN);
    }
    if (xQueuePeek(view_mb, &tv, 0) == pdPASS)
    {
        uint16_t seq = be16(tv.v.r);
        done |= drain_ctrl();
        done |= tx_frame(B2P_SCENE_R, tv.v.r, SCENE_R_BYTES);
        done |= drain_ctrl();
        done |= tx_frame(B2P_SCENE_S, tv.v.s, tv.v.s_len);
        if (seq != fed_seq)
        {
            fed_seq = seq;              // ekran aynı üç parçayı alır; tek çağıran tx_task
            (void)display_feed(DISPLAY_MSG_SCENE_R, tv.v.r, SCENE_R_BYTES);
            (void)display_feed(DISPLAY_MSG_SCENE_S, tv.v.s, tv.v.s_len);
            (void)display_feed(DISPLAY_MSG_PANEL, tv.v.p, tv.v.p_len);
        }
    }
    if ((n % TASKS_EVERY) == (TASKS_EVERY / 2U))
    {
        done |= drain_ctrl();
        size_t len = tasks_frame(p, tick_ms());
        done |= tx_frame(B2P_TASKS, p, (uint8_t)len);
    }
    if ((n % HEALTH_EVERY) == 0U)
    {
        done |= drain_ctrl();
        if (((n / HEALTH_EVERY) & 1U) == 0U)
        {
            health_a(p);
            done |= tx_frame(B2P_HEALTH, p, HEALTH_A_LEN);
        }
        else
        {
            health_b(p);
            done |= tx_frame(B2P_HEALTH, p, HEALTH_B_LEN);
        }
    }
    for (uint32_t i = 0; i < TRACE_PER_TURN; ++i)
    {
        TraceRec r[TRACE_TAKE_MAX];
        uint8_t k = trace_take(&ctrl.tr, r);
        if (k == 0U)
        {
            break;
        }
        done |= drain_ctrl();
        size_t len = trace_encode(r, k, p, sizeof(p));
        done |= tx_frame(B2P_TRACE, p, (uint8_t)len);
    }
    uint32_t d[LAT_TAKE_MAX];
    uint8_t kind = 0U;
    uint8_t k = 0U;
    if (ring_lock(lat_mtx, &lat_lock_to) != 0)
    {
        LatRing *r = (lat_next_kind(&lat) != 0U) ? &lat : &lat_rx;   // H-114: önce karar halkası; tur başına yine bir LAT
        kind = lat_next_kind(r);
        k = (kind != 0U) ? lat_take(r, kind, d) : 0U;
        ring_unlock(lat_mtx);
    }
    if (k != 0U)
    {
        p[0] = kind;
        p[1] = k;
        for (uint8_t i = 0; i < k; ++i)
        {
            p[2U + 4U * i] = (uint8_t)(d[i] >> 24);
            p[3U + 4U * i] = (uint8_t)(d[i] >> 16);
            p[4U + 4U * i] = (uint8_t)(d[i] >> 8);
            p[5U + 4U * i] = (uint8_t)d[i];
        }
        done |= drain_ctrl();
        done |= tx_frame(B2P_LAT, p, (uint8_t)(2U + 4U * k));
    }
    return done;
}

/* TASKS (0x91, 1 Hz; U3): FreeRTOS'un task başına CPU sayacı + her task'ın kendi ölçümü (tur süresi, periyot sapması,
   kaçan periyot) + heap. uxTaskGetSystemState scheduler'ı askıya alıp 8 task'ı dolaşır (sınırlı iş; süresi bu
   task'ın ölçümünde görünür). Satırlar sabit sırada (kimlik 1..8); bulunmayan task (ör. ekran kapalı) atlanır.
   Tek çağıran tx_task: önceki sayaç değerleri statik. */
static uint8_t task_wire_id(const char *name)
{
    static const char *const names[TS_ROWS_MAX] = { "parser", "ctrl", "tx", "imu", "display", "supervisor", "IDLE", "Tmr Svc" };

    for (uint8_t i = 0; i < TS_ROWS_MAX; ++i)
    {
        if (strcmp(name, names[i]) == 0)
        {
            return (uint8_t)(i + 1U);
        }
    }
    return 0U;
}

static size_t tasks_frame(uint8_t *out, uint32_t now)
{
    static TaskStatus_t sys[TASKS_SYS_MAX];
    static uint32_t prev_rt[TS_ROWS_MAX + 1U];
    static uint32_t prev_total;
    static uint32_t prev_ms;
    uint32_t total = 0U;
    UBaseType_t n = uxTaskGetSystemState(sys, TASKS_SYS_MAX, &total);
    uint32_t dt = total - prev_total;
    TaskRow rows[TS_ROWS_MAX];
    uint8_t k = 0U;

    for (uint8_t id = 1U; id <= TS_ROWS_MAX; ++id)
    {
        for (UBaseType_t i = 0; i < n; ++i)
        {
            if (task_wire_id(sys[i].pcTaskName) != id)
            {
                continue;
            }
            TaskRow *r = &rows[k++];
            memset(r, 0, sizeof(*r));
            r->id = id;
            r->cpu_pm = ts_permille((uint32_t)sys[i].ulRunTimeCounter - prev_rt[id], dt);
            prev_rt[id] = (uint32_t)sys[i].ulRunTimeCounter;
            if (id <= TS_COUNT)
            {
                tm_take((uint8_t)(id - 1U), &r->w);    // TaskStatId = kimlik - 1 (IDLE / Tmr Svc'nin kendi ölçümü yok)
            }
            break;
        }
    }
    prev_total = total;
    uint32_t win = now - prev_ms;
    prev_ms = now;
    return ts_encode(rows, k, win, (uint32_t)xPortGetFreeHeapSize(), out);
}

/* Gönderim task'ı (P2, USART1 TX'in tek sahibi): bildirimle uyanınca kontrol kuyruğunu, 50 ms'de bir telemetriyi gönderir.
   Bekleme bir sonraki telemetri anına kadar: bildirim kaçsa da en geç 50 ms'de boşaltılır. */
static void tx_task(void *arg)
{
    (void)arg;
    uint32_t next_tel = tick_ms() + TEL_PERIOD_MS;
    uint32_t n = 0U;

    for (;;)
    {
        uint32_t v = 0U;
        uint32_t now = tick_ms();
        int32_t left = (int32_t)(next_tel - now);
        (void)xTaskNotifyWait(0U, BIT_TX_QUEUE, &v, (left > 0) ? (TickType_t)left : 0U);
        tm_begin(TS_TX);
        now = tick_ms();
        if ((health_recovery_pending(HEALTH_TX) != 0) && (inject_noack(HEALTH_TX) == 0))
        {
            uart_tx_abort();            // yarım aktarım bırakılır (09_Watchdog 5)
            inject_clear(INJ_TX_STALL);
            health_recovery_done(HEALTH_TX);
        }
        if (inject_active(INJ_TX_STALL, now) != 0)
        {
            health_pulse(HEALTH_TX, 0); // DMA başlatılmaz: kuyruk dolar, ctrl 300 ms'de SAFE (09_Watchdog 9.1)
            vTaskDelay(pdMS_TO_TICKS(10));
            continue;
        }
        int done = drain_ctrl();
        if ((int32_t)(now - next_tel) >= 0)
        {
            next_tel += TEL_PERIOD_MS;
            if ((int32_t)(now - next_tel) >= 0)
            {
                next_tel = now + TEL_PERIOD_MS;     // geride kaldı: kaçan turlar toplu gönderilmez
            }
            tm_tick(TS_TX);
            done |= telemetry(n++);
        }
        health_pulse(HEALTH_TX, done);
        tm_end(TS_TX);
    }
}

/* ---------- supervisor_task ---------- */

static const HealthLimits limits[HEALTH_COUNT] =
{
    { HB_LIMIT_MS, PROGRESS_LIMIT_MS, RECOVERY_LIMIT_MS, MAX_RECOVERIES },   // parser
    { HB_LIMIT_MS, PROGRESS_LIMIT_MS, RECOVERY_LIMIT_MS, MAX_RECOVERIES },   // ctrl
    { HB_LIMIT_MS, TX_PROGRESS_MS, RECOVERY_LIMIT_MS, MAX_RECOVERIES },      // tx: 3 s tıkanma reset değil SAFE
    { HB_LIMIT_MS, PROGRESS_LIMIT_MS, RECOVERY_LIMIT_MS, MAX_RECOVERIES },   // imu
    { HB_LIMIT_MS, PROGRESS_LIMIT_MS, RECOVERY_LIMIT_MS, MAX_RECOVERIES },   // display
};

static const HealthClass classes[HEALTH_COUNT] =
{
    CLASS_CRITICAL, CLASS_CRITICAL, CLASS_CRITICAL, CLASS_DEGRADABLE, CLASS_OPTIONAL
};

/* A17: IDLE task'ının son çağrıdan beri CPU payı (binde). uxTaskGetSystemState scheduler'ı kısa askıya alır (8 task);
   dizi statik (yığında değil). Tek çağıran supervisor_task (tx'in TASKS ölçümünden bağımsız: açlıkta tx çalışamaz). */
static uint16_t idle_permille(void)
{
    static TaskStatus_t sys[TASKS_SYS_MAX];
    static uint32_t prev_idle;
    static uint32_t prev_total;
    uint32_t total = 0U;
    uint32_t idle = prev_idle;
    UBaseType_t n = uxTaskGetSystemState(sys, TASKS_SYS_MAX, &total);

    for (UBaseType_t i = 0; i < n; ++i)
    {
        if (task_wire_id(sys[i].pcTaskName) == TSI_IDLE)
        {
            idle = (uint32_t)sys[i].ulRunTimeCounter;
        }
    }
    uint16_t pm = ts_permille(idle - prev_idle, total - prev_total);
    prev_idle = idle;
    prev_total = total;
    return pm;
}

/* Bozulmuş çalışma biti: imu b0, display b1; kritik task'ların biti yok. */
static uint8_t deg_bit(uint8_t id)
{
    return (id >= HEALTH_IMU) ? (uint8_t)(1U << (id - HEALTH_IMU)) : 0U;
}

/* Denetçi (P6, 100 ms, 09_Watchdog 7.6): IWDG'nin tek besleyicisi. Kayıtlar kritik bölgede kopyalanır, karar saf
   politikayla kopya üzerinden verilir. FAULT kilittir: besleme biter, IWDG reseti gelir. A17: 1 s'de bir IDLE payı ve
   ctrl'nin kaçan periyotları; ctrl ilerlemiyorsa mevcut toparlanma merdiveni, açlıkta SAFE, sürerse STARVATION. */
static void supervisor_task(void *arg)
{
    (void)arg;
    static HealthPolicy pol[HEALTH_COUNT];
    static StarvePolicy sv;
    uint32_t sv_at = tick_ms();
    uint32_t sv_miss = tm_misses(TS_CTRL);
    TickType_t wake = xTaskGetTickCount();
    uint32_t stable_since = tick_ms();
    uint8_t stable = 1U;
    uint8_t marked = 0U;
    uint8_t first = 1U;
    const uint8_t maint = watchdog_boot()->maint;

    for (;;)
    {
        vTaskDelayUntil(&wake, pdMS_TO_TICKS(SUP_PERIOD_MS));
        tm_begin(TS_SUPERVISOR);
        tm_tick(TS_SUPERVISOR);
        uint32_t now = tick_ms();
        HealthRecord rec[HEALTH_COUNT];
        uint8_t ack[HEALTH_COUNT];
        HealthAction act[HEALTH_COUNT];
        health_snapshot(rec, ack);
        uint8_t stall = 0U;
        if ((uint32_t)(now - sv_at) >= SV_WIN_MS)
        {
            uint32_t miss = tm_misses(TS_CTRL);
            StarveDecision sd = starve_step(&sv, now, idle_permille(), miss - sv_miss);
            sv_at = now;
            sv_miss = miss;
            stall = sd.ctrl_stall ? 1U : 0U;
            starve_safe = sd.safe ? 1U : 0U;    // ctrl_task okur: SAFE, yeni iş yok
            if (sd.fault && (sup_fault == 0U))
            {
                sup_fault = 1U;                 // besleme biter: IWDG reseti
                watchdog_note(REASON_STARVATION);
                const uint8_t p[3] = { 0xFFU, 0U, 4U };   // açlıkta da STOP ALL: kuşak 0, neden FAULT
                (void)txq_put(ENQ_SUP, B2P_STOP, p, 3U);
                trace_put(&ctrl.tr, now, 0, TA_SUPERVISOR, TE_FAULT, 0, HEALTH_COUNT, 1U, 0);   // res: task yok, sonuç 1 açlık
            }
        }
        HealthState ctrl_before = pol[HEALTH_CTRL].state;
        for (uint8_t i = 0; i < HEALTH_COUNT; ++i)
        {
            HealthInput in = { now, rec[i].heartbeat_at, rec[i].progress_at, rec[i].done, ack[i] != 0U };
            if ((i == HEALTH_CTRL) && (stall != 0U) && (pol[i].state == HEALTH_NORMAL))
            {
                in.progress_at = now - (limits[i].progress_ms + 1U);   // A17: pencerede 3+ kaçan periyot: ilerlemiyor
            }
            act[i] = ((degraded & deg_bit(i)) != 0U) ? ACTION_FEED : health_step(&pol[i], &limits[i], in);
        }
        sv_miss = starve_miss_base(sv_miss, tm_misses(TS_CTRL), ctrl_before, pol[HEALTH_CTRL].state);   // H-113
        HealthDecision d = health_combine(act, classes, HEALTH_COUNT);
        for (uint8_t i = 0; i < HEALTH_COUNT; ++i)
        {
            if ((d.request_mask & (1U << i)) != 0U)
            {
                health_request(i);
                recoveries = recoveries + 1U;
                trace_put(&ctrl.tr, now, 0, TA_SUPERVISOR, TE_RECOVERY_REQ, 0, i, 0, 0);
            }
            if (((d.degraded_mask & (1U << i)) != 0U) && ((degraded & deg_bit(i)) == 0U))
            {
                degraded = (uint8_t)(degraded | deg_bit(i));   // imu_lost / display_lost, kilitli
                trace_put(&ctrl.tr, now, 0, TA_SUPERVISOR, TE_DEGRADED, 0, i, 0, 0);
            }
        }
        if (d.feed && (sup_fault == 0U))
        {
            watchdog_feed();
            feeds = feeds + 1U;
            if (first != 0U)
            {
                first_feed_ms = (uint16_t)watchdog_ms_since_start();   // WD-02
                first = 0U;
            }
            if (stable == 0U)
            {
                stable = 1U;
                stable_since = now;
            }
            if ((maint == 0U) && (marked == 0U) && ((uint32_t)(now - stable_since) >= HEALTHY_MS))
            {
                boot_mark_healthy();    // WD-10: 30 s kesintisiz sağlıklı
                marked = 1U;
            }
        }
        else
        {
            stable = 0U;
        }
        if (d.fault && (sup_fault == 0U))
        {
            sup_fault = 1U;
            watchdog_note(REASON_HEALTH_PARSER + d.fault_task);
            const uint8_t p[3] = { 0xFFU, 0U, 4U };   // STOP ALL, kuşak 0 (supervisor), neden FAULT
            (void)txq_put(ENQ_SUP, B2P_STOP, p, 3U);
            trace_put(&ctrl.tr, now, 0, TA_SUPERVISOR, TE_FAULT, 0, d.fault_task, 0, 0);
        }
        tm_end(TS_SUPERVISOR);
    }
}

/* ---------- başlatma ---------- */

/* ---------- statik RTOS bellekleri ---------- */
/* Bütün task ve kuyruklar statik oluşturulur, heap'ten alınmaz; boyutlar eski dinamik çağrılarla aynı. Yığınlar word
   (StackType_t, 4 B). Akış tamponu: statik sürüm verilen boyuta 1 bayt eklemez, dinamik ekler (stream_buffer.c); aynı
   kapasite için tampon ve verilen boyut RX_STREAM_SIZE + 1. */
static StaticSemaphore_t trace_mtx_obj;
static StaticSemaphore_t lat_mtx_obj;
static StaticQueue_t ls_mb_obj;
static uint8_t ls_mb_mem[1U * sizeof(LsHandoff)];
static StaticStreamBuffer_t rx_stream_obj;
static uint8_t rx_stream_mem[RX_STREAM_SIZE + 1U];
static StaticQueue_t rx_ts_q_obj;
static uint8_t rx_ts_q_mem[RX_TS_Q_LEN * sizeof(RxStamp)];
static StaticQueue_t cmd_q_obj;
static uint8_t cmd_q_mem[CMD_Q_LEN * sizeof(Cmd)];
static StaticQueue_t sensor_q_obj;
static uint8_t sensor_q_mem[SENSOR_Q_LEN * sizeof(SensorMsg)];
static StaticQueue_t diag_q_obj;
static uint8_t diag_q_mem[DIAG_Q_LEN * sizeof(DiagMsg)];
static StaticQueue_t quake_q_obj;
static uint8_t quake_q_mem[QUAKE_Q_LEN * sizeof(QuakeMsg)];
static StaticQueue_t tx_ctrl_q_obj;
static uint8_t tx_ctrl_q_mem[TX_CTRL_Q_LEN * sizeof(OutMsg)];
static StaticQueue_t view_mb_obj;
static uint8_t view_mb_mem[1U * sizeof(ViewMsg)];
static StaticTask_t sup_tcb;
static StackType_t sup_stack[STACK_SUP_PROD];           // 2 KB
static StaticTask_t parser_tcb;
static StackType_t parser_stack[STACK_PARSER];          // 3 KB
static StaticTask_t ctrl_tcb;
static StackType_t ctrl_stack[STACK_CTRL];              // 8 KB
static StaticTask_t tx_tcb;
static StackType_t tx_stack[STACK_TX_PROD];             // 4 KB

/* Nesneler ve task'lar scheduler'dan önce (çalışırken tahsis yok); UART RX en son açılır (alıcı task ve akış hazır). */
void product_start(uint16_t s)
{
    const ResetBoot *b = watchdog_boot();
    ResetRecord r;

    session = s;
    watchdog_record_copy(&r);
    trace_mtx = xSemaphoreCreateMutexStatic(&trace_mtx_obj);   // A18: ctrl_init iz yazmadan önce
    lat_mtx = xSemaphoreCreateMutexStatic(&lat_mtx_obj);
    configASSERT((trace_mtx != NULL) && (lat_mtx != NULL));
    vQueueAddToRegistry(trace_mtx, "trace_mtx");
    vQueueAddToRegistry(lat_mtx, "lat_mtx");
    ctrl_init(&ctrl, s, 1U, ctrl_emit, NULL, 0U);
    ctrl.hook = ctrl_hook;
    ctrl.boot[0] = (uint8_t)(b->csr >> 24);
    ctrl.boot[1] = (uint8_t)b->prev_reason;
    ctrl.boot[2] = (uint8_t)((r.iwdg_streak > 255U) ? 255U : r.iwdg_streak);
    ctrl.boot[3] = (uint8_t)(((b->maint != 0U) ? 0x01U : 0U) | ((WDG_DEBUG_FREEZE != 0) ? 0x02U : 0U) |
                             ((APP_FAULT_INJECT != 0) ? 0x04U : 0U));
    if (b->maint != 0U)
    {
        ctrl_enter_maint(&ctrl, 0U);    // 09_Watchdog 8: yalnız MAINT_CLEAR
    }
    lat_init(&lat);
    lat_init(&lat_rx);
    frame_rx_init(&frx);
    health_init(0U);

    if (key_store_load(link_key) == 0)
    {
        memcpy(link_key, LINK_KEY, sizeof(link_key));   // enerji kesildi ya da KEY_SET hiç gelmedi: derlenmiş anahtar
    }
    configASSERT((ls_end_init(&ls_rx, link_key) != 0) && (ls_end_init(&ls_tx, link_key) != 0));   // havuzdan 2 blok
    ls_rx_mask(&ls_rx, LS_DIR_PC, &frx);   // A1: HELLO adayları (8 blok; oturum yok)
    ls_set_lock(ls_lock, ls_unlock);        // bundan sonra anahtar kuran task'lar havuzu kilitler (scheduler'dan önce kilit yok)
    ls_mb = xQueueCreateStatic(1U, sizeof(LsHandoff), ls_mb_mem, &ls_mb_obj);
    configASSERT(ls_mb != NULL);
    vQueueAddToRegistry(ls_mb, "ls_mb");
    rx_stream = xStreamBufferCreateStatic(RX_STREAM_SIZE + 1U, 1U, rx_stream_mem, &rx_stream_obj);   // tetik 1: tek bayt da parser'ı uyandırır
    rx_ts_q = xQueueCreateStatic(RX_TS_Q_LEN, sizeof(RxStamp), rx_ts_q_mem, &rx_ts_q_obj);
    cmd_q = xQueueCreateStatic(CMD_Q_LEN, sizeof(Cmd), cmd_q_mem, &cmd_q_obj);
    sensor_q = xQueueCreateStatic(SENSOR_Q_LEN, sizeof(SensorMsg), sensor_q_mem, &sensor_q_obj);
    diag_q = xQueueCreateStatic(DIAG_Q_LEN, sizeof(DiagMsg), diag_q_mem, &diag_q_obj);
    quake_q = xQueueCreateStatic(QUAKE_Q_LEN, sizeof(QuakeMsg), quake_q_mem, &quake_q_obj);
    tx_ctrl_q = xQueueCreateStatic(TX_CTRL_Q_LEN, sizeof(OutMsg), tx_ctrl_q_mem, &tx_ctrl_q_obj);
    view_mb = xQueueCreateStatic(1U, sizeof(ViewMsg), view_mb_mem, &view_mb_obj);   // son değer (overwrite / peek)
    configASSERT((rx_stream != NULL) && (rx_ts_q != NULL) && (cmd_q != NULL) && (sensor_q != NULL) && (diag_q != NULL) && (quake_q != NULL) &&
                 (tx_ctrl_q != NULL) && (view_mb != NULL));
    vQueueAddToRegistry(cmd_q, "cmd_q");
    vQueueAddToRegistry(sensor_q, "sensor_q");
    vQueueAddToRegistry(diag_q, "diag_q");
    vQueueAddToRegistry(tx_ctrl_q, "tx_ctrl_q");
    vQueueAddToRegistry(view_mb, "view_mb");

    sup_handle = xTaskCreateStatic(supervisor_task, "supervisor", STACK_SUP_PROD, NULL, PRIO_SUPERVISOR, sup_stack, &sup_tcb);
    parser_handle = xTaskCreateStatic(parser_task, "parser", STACK_PARSER, NULL, PRIO_PARSER, parser_stack, &parser_tcb);
    ctrl_handle = xTaskCreateStatic(ctrl_task, "ctrl", STACK_CTRL, NULL, PRIO_CTRL, ctrl_stack, &ctrl_tcb);
    tx_handle = xTaskCreateStatic(tx_task, "tx", STACK_TX_PROD, NULL, PRIO_TX, tx_stack, &tx_tcb);
    configASSERT((sup_handle != NULL) && (parser_handle != NULL) && (ctrl_handle != NULL) && (tx_handle != NULL));
    imu_start();                                            // P5; IMU yoksa task yeniden dener
    display_start();                                        // P1; ekran modülü yoksa boş saplama

    uart_link_set_stamps(rx_ts_q);
    uart_link_start(rx_stream);
}

#endif
