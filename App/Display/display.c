/* Ekran modülü (10_Ekran 4): display_task (P1) sahneyi SDRAM'deki iki kare tamponundan birine çizer, LTDC katman
   adresini dikey boşlukta çevirir. Veri yolu: display_feed (R/S/P çözümü; bring-up'ta link_task demo çerçeveleriyle,
   üründe tx_task ctrl'un 20 Hz sahnesiyle, tek çağıran) -> scene_mb (tek öğe, üzerine yaz) -> display_task. PC bağlı
   değilken statik varsayılan sahne çizilir. Sağlık: her turda health_pulse(DISPLAY), ilerleme = sunulan kare.
   Sahiplik: LTDC katman adresi, DMA2D, FB0/FB1/BG bölgeleri display_task'ındır; worker HW-03/04/05'te display_pause()
   ile geçici devralır. staging ve decode sayaçları display_feed çağıranın, kare sayaçları display_task'ın.
   Büyük işlemler DMA2D ile (kesme -> bildirim), maskeler ve küçük işlemler CPU ile; sıra aynı kalır. Maskeler yalnız
   0/255 olduğu için sonuç host'taki ve PC aynasındaki yazılım yürütücüsüyle piksel piksel aynıdır (HT-SC-02, LCD-D1).
   DMA2D bitiş kesmesi HAL tanıtıcısının geri çağırma işaretçisine bağlanır: app_isr.c'ye ekleme yok, modül çıkarılınca
   iz kalmaz (kullanıcı isteği). Çekirdeğe bağlantılar App/Inc/display_api.h ve deprem paneli için imu.h (imu_seis_peek).
   Deprem paneli (seviye, M, sismograf, sarsıntı) her zaman kartın kendi IMU ölçümündendir; CAL ve A_FULL sürerken alt
   şeritte bant gösterilir (A-21, docs/11 2.1). */
#include "app_config.h"
#include "task_mark.h"

#if APP_DISPLAY                         // ekran modülü kapalıyken boş derlenir

#include "display_api.h"
#include "scene.h"
#include "gfx_ops.h"
#include "display_gen.h"
#include "board.h"
#include "imu.h"
#include "health.h"
#include "inject.h"

#include "FreeRTOS.h"
#include "task.h"
#include "queue.h"
#include "semphr.h"

#include <string.h>

#define FB_STRIDE       480U
#define BIT_DMA2D_DONE  0x01U           // display_task bildirim bitleri (FreeRTOS 10.2: tek değer, bitler)
#define BIT_DMA2D_ERR   0x02U
#define BIT_RESUME      0x04U
#define CPU_AREA_MAX    256U            // bundan küçük işlem CPU ile: DMA2D kurma + kesme + bağlam değişimi daha pahalı
#define DMA2D_WAIT_MS   20U             // tam ekran COPY ~4 ms (HW-05) x 5 pay
#define VSYNC_WAIT_MS   25U             // 59,3 Hz kare 16,9 ms + pay
#define PAUSE_WAIT_MS   500U            // en uzun kare (~25 ms) + 33 ms dönem + VSYNC + pay

static const uint32_t fb_addr[2] = { FB0_ADDR, FB1_ADDR };

static GfxList list;                    // display_task
static Scene staging;                   // link_task: R/S/P buraya çözülür
static Scene draw;                      // display_task: çizilen kopya
static QueueHandle_t scene_mb;          // tek öğe, xQueueOverwrite: link_task -> display_task
static SemaphoreHandle_t pause_ack;     // display_task -> worker: durdu, katman FB0'da
static TaskHandle_t disp_task;
static volatile uint8_t pause_req;      // worker yazar, display_task okur
static volatile uint32_t hold_ms_req;   // worker yazar (display_resume), display_task okur
static uint8_t front;                   // display_task

static volatile uint32_t scenes;        // link_task yazar
static volatile uint32_t decode_err;
static volatile uint32_t pair_miss;
static volatile uint32_t frames;        // display_task yazar
static volatile uint32_t dma2d_err;
static volatile uint32_t vsync_timeouts;
static volatile uint16_t fps10;
static volatile uint16_t last_seq;
static volatile uint16_t ops_max;
static volatile uint16_t ops_dropped;
static volatile uint32_t frame_us_max;
static volatile uint32_t pause_timeouts; // worker yazar
static volatile uint8_t freeze_req;     // link_task yazar (TEST_DISPLAY op 1)
static volatile uint8_t frozen;         // display_task yazar
static volatile uint8_t paused;

#define BAND_SHOW_MS    3000U           // CAL / A_FULL sonucu alt şeritte bu kadar kalır

_Static_assert(SCENE_SEIS_N == SEIS_MSG_RING, "sismograf geçmişi aynı uzunlukta");

/* Alt şeride yazı ekler; sığmazsa keser (SCENE_TICKER_MAX bayt). */
static void band_put(Scene *s, const char *str)
{
    while ((*str != 0) && (s->ticker_len < SCENE_TICKER_MAX))
    {
        s->ticker[s->ticker_len++] = *str++;
    }
}

/* Ondalık sayı ekler; tenths 1 ise son basamaktan önce virgül (0,1 birim). */
static void band_num(Scene *s, uint32_t v, int tenths)
{
    char d[12];
    int n = 0;

    do
    {
        d[n++] = (char)('0' + (v % 10U));
        v /= 10U;
        if ((tenths != 0) && (n == 1) && (v == 0U))
        {
            d[n++] = '0';               // 0,5 gibi: virgülden önce sıfır
        }
    } while ((v != 0U) && (n < 10));
    while (n > 0)
    {
        if ((tenths != 0) && (n == 1) && (s->ticker_len < SCENE_TICKER_MAX))
        {
            s->ticker[s->ticker_len++] = ',';
        }
        if (s->ticker_len < SCENE_TICKER_MAX)
        {
            s->ticker[s->ticker_len++] = d[--n];
        }
        else
        {
            --n;
        }
    }
}

/* Kartın IMU özetini sahneye uygular: seviye, M, sismograf ve sarsıntı her zaman yerel; IMU yoksa uyarı;
   CAL / A_FULL sürerken ve bittikten sonra 3 s alt şeritte bant. Özet yoksa (IMU modülü başlamadı) sahne değişmez. */
static void seis_overlay(Scene *s)
{
    SeisSummary q;

    if (imu_seis_peek(&q) == 0)
    {
        return;
    }
    s->quake = (uint8_t)((s->quake & ~0x03U) | (q.level & 0x03U));
    s->m10 = q.m10;
    s->shake_px = seis_shake_px(q.m10);
    memcpy(s->seis, q.ring, SCENE_SEIS_N);
    s->seis_valid = 1U;
    if (q.imu_ok == 0U)
    {
        s->overlay |= SCN_OV_IMU_LOST;
    }
    else
    {
        s->overlay &= (uint8_t)~SCN_OV_IMU_LOST;
    }

    uint32_t now = (uint32_t)xTaskGetTickCount();
    int cal_recent = (q.cal_end_ms != 0U) && ((uint32_t)(now - q.cal_end_ms) < BAND_SHOW_MS);
    int full_recent = (q.full_end_ms != 0U) && ((uint32_t)(now - q.full_end_ms) < BAND_SHOW_MS);
    if ((q.cal & SEIS_CAL_BUSY) != 0U)
    {
        s->ticker_len = 0U;
        band_put(s, "KALİBRASYON: kartı sabit tutun %");
        band_num(s, q.cal_pct, 0);
        band_put(s, " · ");
        band_num(s, q.cal_left_ds, 1);
        band_put(s, " s");
    }
    else if (cal_recent != 0)
    {
        s->ticker_len = 0U;
        band_put(s, ((q.cal & SEIS_CAL_FAIL) != 0U) ? "KALİBRASYON OLMADI: kart durmadı" : "KALİBRASYON TAMAM: IMU sıfırlandı");
    }
    else if (q.full_left != 0U)
    {
        s->ticker_len = 0U;
        band_put(s, "A_FULL ÖLÇÜMÜ: en güçlü sallayın · ");
        band_num(s, q.full_left, 1);
        band_put(s, " s");
    }
    else if (full_recent != 0)
    {
        s->ticker_len = 0U;
        band_put(s, "A_FULL = ");
        band_num(s, q.full_mg, 0);
        band_put(s, " mg (yeni ölçek)");
    }
}

/* DMA2D bitti (HAL_DMA2D_IRQHandler'dan, ISR; öncelik 5 = FromISR sınırı): display_task'a bit. */
static void dma2d_done_isr(DMA2D_HandleTypeDef *h)
{
    (void)h;
    BaseType_t woken = pdFALSE;
    (void)xTaskNotifyFromISR(disp_task, BIT_DMA2D_DONE, eSetBits, &woken);
    portYIELD_FROM_ISR(woken);
}

static void dma2d_err_isr(DMA2D_HandleTypeDef *h)
{
    (void)h;
    BaseType_t woken = pdFALSE;
    (void)xTaskNotifyFromISR(disp_task, BIT_DMA2D_ERR, eSetBits, &woken);
    portYIELD_FROM_ISR(woken);
}

/* İstenen bitlerden biri gelene kadar ya da süre bitene kadar bekler; gelen bitler (0: süre doldu). */
static uint32_t wait_bits(uint32_t bits, uint32_t ms)
{
    TickType_t t0 = xTaskGetTickCount();
    TickType_t limit = pdMS_TO_TICKS(ms);
    for (;;)
    {
        TickType_t used = xTaskGetTickCount() - t0;
        if (used >= limit)
        {
            return 0U;
        }
        uint32_t v = 0U;
        if ((xTaskNotifyWait(0U, bits, &v, limit - used) == pdPASS) && ((v & bits) != 0U))
        {
            return v & bits;
        }
    }
}

/* Mantıksal işlemi panel koordinatına çevirir. LCD_ROTATE_180: dikdörtgen ekran merkezine göre aynalanır; COPY'nin
   kaynağı da (BG de aynı yürütücüyle döndürülmüş saklanır), MASK'ın okuma sırası cpu_run'da tersine döner. */
static void to_panel(const GfxOp *o, GfxOp *p)
{
    *p = *o;
#if LCD_ROTATE_180
    p->x = (int16_t)(DG_W - o->x - o->w);
    p->y = (int16_t)(DG_H - o->y - o->h);
    if (o->kind == GFX_COPY)
    {
        uint32_t sx = o->src % FB_STRIDE;
        uint32_t sy = o->src / FB_STRIDE;
        p->src = (DG_H - sy - o->h) * FB_STRIDE + (DG_W - sx - o->w);
    }
#endif
}

/* Büyük FILL / COPY: DMA2D ile, bitişe kadar task bekler. Başarı 1. */
static int dma2d_run(const GfxOp *o, uint32_t dst)
{
    uint32_t v = 0U;
    (void)xTaskNotifyWait(0U, BIT_DMA2D_DONE | BIT_DMA2D_ERR, &v, 0U);     // önceki kareden kalan bit
    DMA2D->IFCR = DMA2D_IFCR_CTCIF | DMA2D_IFCR_CTEIF | DMA2D_IFCR_CCEIF;
    DMA2D->OPFCCR = DMA2D_OUTPUT_RGB565;
    DMA2D->OMAR = dst + ((uint32_t)o->y * FB_STRIDE + (uint32_t)o->x) * 2U;
    DMA2D->OOR = FB_STRIDE - o->w;
    DMA2D->NLR = ((uint32_t)o->w << 16) | o->h;
    if (o->kind == GFX_FILL)
    {
        DMA2D->OCOLR = o->color;
        DMA2D->CR = DMA2D_R2M | DMA2D_CR_TCIE | DMA2D_CR_TEIE | DMA2D_CR_CEIE | DMA2D_CR_START;
    }
    else
    {
        DMA2D->FGMAR = BG_ADDR + o->src * 2U;
        DMA2D->FGOR = (uint32_t)o->stride - o->w;
        DMA2D->FGPFCCR = DMA2D_INPUT_RGB565;
        DMA2D->CR = DMA2D_M2M | DMA2D_CR_TCIE | DMA2D_CR_TEIE | DMA2D_CR_CEIE | DMA2D_CR_START;
    }
    if (wait_bits(BIT_DMA2D_DONE | BIT_DMA2D_ERR, DMA2D_WAIT_MS) != BIT_DMA2D_DONE)
    {
        DMA2D->CR |= DMA2D_CR_ABORT;                    // asılı işlem: durdurulur, kare atlanır
        DMA2D->CR &= ~(DMA2D_CR_TCIE | DMA2D_CR_TEIE | DMA2D_CR_CEIE);
        return 0;
    }
    return 1;
}

/* Maske ve küçük işlem: CPU ile, SDRAM önbelleksiz (MPU bölge 1) olduğu için doğrudan yazılır. */
static void cpu_run(const GfxOp *o, uint32_t dst)
{
    volatile uint16_t *d = (volatile uint16_t *)dst;
    const volatile uint16_t *bg = (const volatile uint16_t *)BG_ADDR;
    for (uint32_t r = 0U; r < o->h; ++r)
    {
        volatile uint16_t *row = &d[((uint32_t)o->y + r) * FB_STRIDE + (uint32_t)o->x];
        uint32_t s = o->src + r * o->stride;
        for (uint32_t c = 0U; c < o->w; ++c)
        {
            if (o->kind == GFX_FILL)
            {
                row[c] = o->color;
            }
            else if (o->kind == GFX_COPY)
            {
                row[c] = bg[s + c];
            }
            else
            {
#if LCD_ROTATE_180
                uint32_t m = o->src + (o->h - 1U - r) * o->stride + (o->w - 1U - c);   // 180°: maske ters okunur
#else
                uint32_t m = s + c;
#endif
                if (dg_atlas[m] != 0U)
                {
                    row[c] = o->color;
                }
            }
        }
    }
}

/* Listeyi sırayla yürütür; DMA2D hatasında 0. */
static int list_run(const GfxList *l, uint32_t dst)
{
    for (uint32_t i = 0U; i < l->n; ++i)
    {
        GfxOp p;
        to_panel(&l->op[i], &p);
        if ((p.kind == GFX_MASK) || (((uint32_t)p.w * p.h) <= CPU_AREA_MAX))
        {
            cpu_run(&p, dst);
        }
        else
        {
            __DSB();                                    // CPU yazmaları DMA2D başlamadan SDRAM'e ulaşsın
            if (dma2d_run(&p, dst) == 0)
            {
                ++dma2d_err;
                return 0;
            }
        }
    }
    __DSB();
    return 1;
}

/* Katman adresini dikey boşlukta değiştirir; yükleme bitene kadar bekler. Başarı 1. */
static int ltdc_show(uint32_t addr)
{
    LTDC_Layer1->CFBAR = addr;
    LTDC->SRCR = LTDC_SRCR_VBR;
    for (uint32_t t = 0U; t < VSYNC_WAIT_MS; ++t)
    {
        if ((LTDC->SRCR & LTDC_SRCR_VBR) == 0U)
        {
            return 1;
        }
        vTaskDelay(pdMS_TO_TICKS(1));
    }
    return 0;
}

/* Statik arka planı BG tamponuna çizer (açılışta ve SDRAM'i silen testten sonra). */
static int bg_setup(void)
{
    scene_build_bg(&list);
    return list_run(&list, BG_ADDR);
}

static void display_task(void *arg)
{
    (void)arg;
    hdma2d.XferCpltCallback = dma2d_done_isr;
    hdma2d.XferErrorCallback = dma2d_err_isr;
    int ready = bg_setup();
    uint8_t panel_on = 0U;
    uint32_t win_frames = 0U;
    uint32_t win_t0 = timer_us();
    TickType_t wake = xTaskGetTickCount();
    for (;;)
    {
        tm_begin(TS_DISPLAY);                           // tur: kare hazırlama ve sunma (U3)
        tm_tick(TS_DISPLAY);
        uint32_t now_ms = (uint32_t)xTaskGetTickCount();
        if ((health_recovery_pending(HEALTH_DISPLAY) != 0) && (inject_noack(HEALTH_DISPLAY) == 0))
        {
            /* Toparlanma (09_Watchdog 5): enjeksiyon kalkar, arka plan yeniden kurulur; sonraki kare kanıttır. */
            inject_clear(INJ_DISPLAY_HANG);
            ready = bg_setup();
            health_recovery_done(HEALTH_DISPLAY);
        }
        if (inject_active(INJ_DISPLAY_HANG, now_ms) != 0)
        {
            health_pulse(HEALTH_DISPLAY, 0);            // çizim durdu: heartbeat sürer, kare yok
            vTaskDelayUntil(&wake, pdMS_TO_TICKS(DISPLAY_PERIOD_MS));
            continue;
        }
        if (pause_req != 0U)
        {
            /* Worker test için devralıyor: katman CubeMX'teki gibi FB0'da (HW-04 oraya çizer). */
            (void)ltdc_show(FB0_ADDR);
            front = 0U;
            paused = 1U;
            (void)xSemaphoreGive(pause_ack);
            while (pause_req != 0U)
            {
                (void)wait_bits(BIT_RESUME, 1000U);
            }
            TickType_t hold0 = xTaskGetTickCount();
            while ((pause_req == 0U) && ((xTaskGetTickCount() - hold0) < pdMS_TO_TICKS(hold_ms_req)))
            {
                vTaskDelay(pdMS_TO_TICKS(50));          // test görüntüsü kalsın (HW-04 göz kontrolü)
            }
            if (pause_req != 0U)
            {
                continue;                               // bekleme sırasında yeni test: hemen yeniden onayla
            }
            paused = 0U;
            ready = bg_setup();                         // HW-03 SDRAM'i silmiş olabilir
            wake = xTaskGetTickCount();
            continue;
        }
        if (freeze_req != 0U)
        {
            frozen = 1U;                                // son kare gösterilmeye devam eder, hiçbir tampona yazılmaz
            vTaskDelay(pdMS_TO_TICKS(10));
            wake = xTaskGetTickCount();
            continue;
        }
        frozen = 0U;
        if (xQueuePeek(scene_mb, &draw, 0) != pdPASS)
        {
            scene_default(&draw);                       // PC bağlı değil: statik görünüm
        }
        seis_overlay(&draw);                            // deprem paneli kartın IMU'sundan
        uint32_t t0 = timer_us();
        if (ready == 0)
        {
            ready = bg_setup();
        }
        scene_build(&draw, &list);
        if (list.n > ops_max)
        {
            ops_max = list.n;
        }
        ops_dropped = (uint16_t)(ops_dropped + list.dropped);
        uint8_t back = (uint8_t)(front ^ 1U);
        int shown = 0;
        if ((ready != 0) && (list_run(&list, fb_addr[back]) != 0))
        {
            if (ltdc_show(fb_addr[back]) != 0)
            {
                shown = 1;
                front = back;
                ++frames;
                ++win_frames;
                last_seq = draw.seq;
                if (panel_on == 0U)
                {
                    /* İlk kare çizildikten sonra panel açılır: çöp görüntü görünmez (10_Ekran 1.1) */
                    HAL_GPIO_WritePin(LCD_DISP_GPIO_Port, LCD_DISP_Pin, GPIO_PIN_SET);
                    HAL_GPIO_WritePin(LCD_BL_CTRL_GPIO_Port, LCD_BL_CTRL_Pin, GPIO_PIN_SET);
                    panel_on = 1U;
                }
            }
            else
            {
                ++vsync_timeouts;
            }
        }
        uint32_t now = timer_us();
        if ((uint32_t)(now - t0) > frame_us_max)
        {
            frame_us_max = now - t0;
        }
        if ((uint32_t)(now - win_t0) >= 1000000U)
        {
            fps10 = (uint16_t)((uint64_t)win_frames * 10000000U / (uint32_t)(now - win_t0));
            win_frames = 0U;
            win_t0 = now;
        }
        health_pulse(HEALTH_DISPLAY, shown);            // ilerleme: kare VSYNC'te sunuldu
        tm_end(TS_DISPLAY);
        vTaskDelayUntil(&wake, pdMS_TO_TICKS(DISPLAY_PERIOD_MS));
    }
}

/* Statik RTOS bellekleri (heap'ten alınmaz); boyutlar eski dinamik çağrılarla aynı. */
static StaticQueue_t scene_mb_obj;
static uint8_t scene_mb_mem[1U * sizeof(Scene)];
static StaticSemaphore_t pause_ack_obj;
static StaticTask_t disp_tcb;
static StackType_t disp_stack[STACK_DISPLAY];          // 2,5 KB

void display_start(void)
{
    scene_default(&staging);
    scene_mb = xQueueCreateStatic(1U, sizeof(Scene), scene_mb_mem, &scene_mb_obj);   // en son sahne yeter: eskisi üzerine yazılır
    pause_ack = xSemaphoreCreateBinaryStatic(&pause_ack_obj);
    configASSERT((scene_mb != NULL) && (pause_ack != NULL));
    vQueueAddToRegistry(scene_mb, "scene_mb");
    // P1 (en düşük): ekran hiçbir zaman kontrolü geciktirmez; 640 word (2,5 KB): sahne ve liste statik
    disp_task = xTaskCreateStatic(display_task, "display", STACK_DISPLAY, NULL, PRIO_DISPLAY, disp_stack, &disp_tcb);
    configASSERT(disp_task != NULL);
}

int display_feed(uint8_t type, const uint8_t *payload, uint16_t len)
{
    int ok;
    if (type == DISPLAY_MSG_SCENE_R)
    {
        ok = scene_decode_r(&staging, payload, len);
    }
    else if (type == DISPLAY_MSG_SCENE_S)
    {
        ok = scene_decode_s(&staging, payload, len);
    }
    else if (type == DISPLAY_MSG_PANEL)
    {
        ok = scene_decode_p(&staging, payload, len);
    }
    else
    {
        return 0;
    }
    if (ok == 0)
    {
        ++decode_err;                                   // reddedilen çerçeve sahneyi değiştirmez
        return 1;
    }
    if (type == DISPLAY_MSG_PANEL)
    {
        /* Üçlü tamamlandı: R, S ve P aynı seq'i taşıyorsa yayımlanır (08_Protokol 4.2.3 eşleme kuralı) */
        if ((staging.s_seq == staging.seq) && (staging.p_seq == staging.seq))
        {
            (void)xQueueOverwrite(scene_mb, &staging);
            ++scenes;
        }
        else
        {
            ++pair_miss;
        }
    }
    return 1;
}

void display_pause(void)
{
    (void)xSemaphoreTake(pause_ack, 0U);               // önceki duraklatmadan kalan onay sayılmasın
    pause_req = 1U;
    if (xSemaphoreTake(pause_ack, pdMS_TO_TICKS(PAUSE_WAIT_MS)) != pdTRUE)
    {
        ++pause_timeouts;                               // ekran yanıt vermedi: test yine de koşar, sayaç rapora girer
    }
}

void display_resume(uint32_t hold_ms)
{
    hold_ms_req = hold_ms;
    pause_req = 0U;
    (void)xTaskNotify(disp_task, BIT_RESUME, eSetBits);
}

void display_freeze(int on)
{
    freeze_req = (on != 0) ? 1U : 0U;
}

int display_stats(DisplayStats *out)
{
    taskENTER_CRITICAL();
    out->frames = frames;
    out->scenes = scenes;
    out->decode_err = decode_err;
    out->pair_miss = pair_miss;
    out->dma2d_err = dma2d_err;
    out->vsync_timeouts = vsync_timeouts;
    out->pause_timeouts = pause_timeouts;
    out->fps10 = fps10;
    out->last_seq = last_seq;
    out->ops_max = ops_max;
    out->ops_dropped = ops_dropped;
    out->front_addr = LTDC_Layer1->CFBAR;
    out->frame_us_max = frame_us_max;
    out->flags = (uint32_t)frozen | ((uint32_t)paused << 1) | ((uint32_t)LCD_ROTATE_180 << 2);
    taskEXIT_CRITICAL();
    out->stack_free = (uint32_t)uxTaskGetStackHighWaterMark(disp_task);
    return 1;
}

#endif
