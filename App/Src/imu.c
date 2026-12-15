/* IMU görevi (A-21, docs/11 2.1): MPU-6515 1 kHz FIFO'dan 10 noktalık bloklar; yönelim süzgeci (attitude.c) yer çekimini
   çıkarır, sismik dedektör (seismic.c) deprem seviyesini ve olayları üretir.
   Veri yolu: EXTI6 DRDY ISR (10 noktada bir) -> bildirim -> imu_task -> SPI2 DMA blok -> att_update -> seismic_point
              -> olay: QUAKE çerçevesi (app_send -> tx kuyruğu; ürün profilinde ayrıca app_quake_event -> ctrl); 50 ms'de bir özet -> seismic_mb (tek yazar imu_task,
              okurlar tx_task SEIS için, display_task deprem paneli için, link_task komut kararı için).
   Sahiplik: SPI2, DMA tamponları ve FIFO sayımı imu_task'ındır. HW-06/07'de worker imu_pause() ile geçici devralır:
   imu_task IMU kesmesini kapatır, SPI bildirimlerini worker'a yönlendirir, onay verir ve RESUME'a kadar bekler.
   Sürücü H6 imu_spi.c'nin FIFO yöntemiyle aynıdır (Odev_RTOS_Project_H6); FreeRTOS 10.2.0'da ulTaskNotifyValueClear
   olmadığından bildirim bitleri task'ın yerel birikimine (pend) toplanır: aynı uyanışta gelen bit kaybolmaz. */
#include "imu.h"
#include "task_mark.h"
#include "board.h"
#include "app_link.h"
#include "app_config.h"
#include "attitude.h"
#include "seismic.h"
#include "hw_tests.h"
#include "health.h"
#include "inject.h"

#include "FreeRTOS.h"
#include "task.h"
#include "queue.h"
#include "semphr.h"

#include <string.h>

#define REG_SMPLRT_DIV    0x19U
#define REG_CONFIG        0x1AU
#define REG_GYRO_CONFIG   0x1BU
#define REG_ACCEL_CONFIG  0x1CU
#define REG_ACCEL_CONFIG2 0x1DU
#define REG_FIFO_EN       0x23U
#define REG_INT_PIN_CFG   0x37U
#define REG_INT_ENABLE    0x38U
#define REG_ACCEL_XOUT_H  0x3BU
#define REG_USER_CTRL     0x6AU
#define REG_PWR_MGMT_1    0x6BU
#define REG_PWR_MGMT_2    0x6CU
#define REG_FIFO_R_W      0x74U
#define REG_WHO_AM_I      0x75U
#define READ_FLAG         0x80U

#define PWR_RESET         0x80U
#define PWR_CLKSEL_PLL    0x01U
#define USER_I2C_IF_DIS   0x10U         // yalnız SPI
#define USER_FIFO_EN      0x40U
#define USER_FIFO_RST     0x04U         // kendiliğinden temizlenir
#define FIFO_EN_ALL       0xF8U         // sıcaklık, jiro xyz, ivme: nokta başına 14 bayt, yazmaç sırasıyla
#define FS_2000DPS        0x18U
#define FS_16G            0x18U
#define DLPF_184HZ        0x01U         // iç hız 1 kHz; 100 Hz çıkışta H6 hız tablosu satırı
#define INT_PIN_CFG       0x00U         // aktif yüksek, itme-çekme, 50 us darbe
#define INT_RAW_RDY       0x01U

#define POINT_BYTES       14U
#define BLOCK_PTS         10U           // 1 kHz / 10 = 100 Hz blok: att_set_rate(100, 1000)
#define BLOCK_MAX         30U           // 3 blokluk gecikmeye kadar FIFO'dan okunur; fazlası yeniden eşitleme
#define XFER_BYTES        (1U + (BLOCK_MAX * POINT_BYTES))
#define BUF_BYTES         448U          // 14 önbellek satırı (32 B): DMA tamponu satır sınırında, bakım satır başına
#define XFER_TIMEOUT_MS   5U            // 421 B @ 6,75 MHz = 0,5 ms; H6 APP_IMU_SPI_TIMEOUT_MS
#define DRDY_TIMEOUT_MS   20U           // iki blok süresi
#define RETRY_MS          2000U         // IMU yoksa yeniden deneme aralığı
#define BIAS_RETRY_BLOCKS 1100U         // 11 s: bias ölçümü (1 s durgun pencere, 10 s'de vazgeçer) olmadıysa yeniden
#define PAUSE_ACK_MS      300U          // onay beklemesinin üst sınırı: IMU yeniden kuruluyorsa (~120 ms) onay ondan sonra;
                                        // kararlı durumda ölçülen süre ARCH-02'de ≤ 50 ms (pause_us_last)
#define SUMMARY_BLOCKS    5U            // 5 blok = 50 ms: SEIS 20 Hz
#define FAIL_RESTART      3U            // art arda bu kadar hata: IMU yeniden kurulur
#define RESET_TRIES       3U            // FIFO yeniden başlatma denemesi
#define TEMP_JUMP         512           // 1,5 °C: noktadan noktaya daha çok değişirse FIFO kaymıştır (H6)
#define RAW_TO_G          (1.0f / 2048.0f)                          // ±16 g
#define RAW_TO_RAD        ((1.0f / 16.4f) * (3.14159265f / 180.0f))  // ±2000 °/s -> rad/s
#define POINT_DT_S        0.001f        // iki FIFO noktası arası

_Static_assert(XFER_BYTES <= BUF_BYTES, "en büyük blok tampona sığar");
_Static_assert((BUF_BYTES % 32U) == 0U, "önbellek satırı katı");
_Static_assert((BLOCK_MAX * POINT_BYTES) <= 512U, "blok IMU FIFO'suna (512 B) sığar");

/* imu_task bildirim bitleri (FreeRTOS 10.2: tek değer, docs/05 2.2) */
#define IMU_BIT_DRDY      0x01UL        // EXTI6 ISR: 10 nokta birikti
#define IMU_BIT_SPI_DONE  0x02UL        // SPI2 DMA ISR
#define IMU_BIT_SPI_ERR   0x04UL
#define IMU_BIT_CAL       0x08UL        // link_task: TEST_REQ 10 op 0
#define IMU_BIT_FULL      0x10UL        // link_task: TEST_REQ 10 op 1
#define IMU_BIT_PAUSE     0x20UL        // worker: HW-06/07 öncesi
#define IMU_BIT_RESUME    0x40UL        // worker: test bitti
#define IMU_BITS_SPI      (IMU_BIT_SPI_DONE | IMU_BIT_SPI_ERR)

static TaskHandle_t imu_handle;
static QueueHandle_t seismic_mb;        // uzunluk 1, xQueueOverwrite: okurlar hep son özeti görür
static SemaphoreHandle_t pause_ack;     // imu_task verir, worker alır

static uint8_t spi_tx[BUF_BYTES] __attribute__((aligned(32)));
static uint8_t spi_rx[BUF_BYTES] __attribute__((aligned(32)));

static volatile uint8_t running;        // imu_task yazar: 1 iken DRDY ISR blok sayar
static volatile uint8_t spi_to_worker;  // imu_task yazar: 1 iken SPI bildirimi worker'a gider
static volatile uint32_t groups;        // ISR yazar: biten blok sayısı
static volatile uint32_t in_group;      // ISR yazar; imu_task yalnız FIFO yeniden başlatılırken sıfırlar (H6 kuralı)
static uint32_t groups_read;            // imu_task: okunmuş blok sayısı
static uint8_t resync;                  // 1: FIFO boşaltılıp sayımla eşitlenecek
static int16_t temp_last;
static uint32_t pend;                   // imu_task: alınmış, işlenmemiş bildirim bitleri

static int16_t raw[BLOCK_MAX][6];       // ivme xyz, jiro xyz (ham)
static AttPoint pts[BLOCK_MAX];
static AttOutput att;
static SeisState seis;
static SeisSummary sum;                 // imu_task'ın yerel kopyası; seismic_mb'ye değerle yazılır
static ImuStats st;                     // tek yazar imu_task; imu_stats kritik bölgede kopyalar
static uint8_t cal_seen;                // CAL bayrağı bir kez görüldü: bitişi aranıyor
static uint8_t cal_failed;              // son CAL vazgeçti
static uint8_t last_quat;               // önceki blokta yer çekimi quaternion'dan mı çıkarıldı
static uint32_t bias_wait;              // bias hazır değilken geçen blok

static uint32_t pause_count;            // tek yazar worker (imu_pause)
static uint32_t pause_us_max;
static uint32_t pause_us_last;

static void cs_low(void)
{
    HAL_GPIO_WritePin(MPU_CS_GPIO_Port, MPU_CS_Pin, GPIO_PIN_RESET);
}

static void cs_high(void)
{
    HAL_GPIO_WritePin(MPU_CS_GPIO_Port, MPU_CS_Pin, GPIO_PIN_SET);
}

/* H6 prvSetPrescaler: SPE kapatılıp bölücü değişir, sonra açılır (CPOL 1: SCK boşta yüksek kalır). */
static void set_prescaler(uint32_t presc)
{
    __HAL_SPI_DISABLE(&hspi2);
    MODIFY_REG(hspi2.Instance->CR1, SPI_CR1_BR, presc);
    hspi2.Init.BaudRatePrescaler = presc;
    __HAL_SPI_ENABLE(&hspi2);
}

/* Bildirim değerini yerel birikime ekler (bütün bitler alınır, hiçbiri değerde kalmaz); en çok ticks bekler. */
static void collect(TickType_t ticks)
{
    uint32_t v = 0U;

    if (xTaskNotifyWait(0U, UINT32_MAX, &v, ticks) == pdTRUE)
    {
        pend |= v;
    }
}

/* mask'tan en az bir bit gelene kadar en çok ticks bekler; gelen mask bitleri tüketilir, diğerleri birikimde kalır.
   Tek kalan süre bütçesi taşınır (vTaskSetTimeOutState): başka bitlerle uyanmak beklemeyi uzatmaz. Yoksa 0. */
static uint32_t wait_any(uint32_t mask, TickType_t ticks)
{
    TimeOut_t to;
    TickType_t left = ticks;

    vTaskSetTimeOutState(&to);
    collect(0U);
    for (;;)
    {
        uint32_t got = pend & mask;
        if (got != 0U)
        {
            pend &= ~got;
            return got;
        }
        if (xTaskCheckForTimeOut(&to, &left) != pdFALSE)
        {
            return 0U;
        }
        collect(left);
    }
}

/* DMA ile n baytlık tam çift yönlü aktarım (H6 prvTransfer). Önceki aktarımdan kalan SPI biti bu aktarımı bitirmesin
   diye önce silinir. Önbellek: TX temizlenir, RX geçersiz kılınır (tamponlar satır hizalı, 03_Donanim 4). Başarı 1. */
static int spi_xfer(uint16_t n)
{
    collect(0U);
    pend &= ~IMU_BITS_SPI;
    SCB_CleanDCache_by_Addr((uint32_t *)spi_tx, (int32_t)sizeof(spi_tx));
    cs_low();
    if (HAL_SPI_TransmitReceive_DMA(&hspi2, spi_tx, spi_rx, n) != HAL_OK)
    {
        cs_high();
        return 0;
    }
    uint32_t got = wait_any(IMU_BITS_SPI, pdMS_TO_TICKS(XFER_TIMEOUT_MS));
    if (got == 0U)
    {
        (void)HAL_SPI_Abort(&hspi2);
        __HAL_SPI_ENABLE(&hspi2);       // abort SPE'yi siler: SCK yeniden boşta yüksek (H6)
    }
    cs_high();
    SCB_InvalidateDCache_by_Addr((uint32_t *)spi_rx, (int32_t)sizeof(spi_rx));
    return (got == IMU_BIT_SPI_DONE) ? 1 : 0;
}

static int reg_write(uint8_t reg, uint8_t val)
{
    spi_tx[0] = reg;
    spi_tx[1] = val;
    return spi_xfer(2U);
}

/* Okuma hatasında 0 döner; çağıran doğrulamayla (WHO_AM_I, geri okuma) yakalar. */
static uint8_t reg_read(uint8_t reg)
{
    spi_tx[0] = (uint8_t)(reg | READ_FLAG);
    spi_tx[1] = 0U;
    if (spi_xfer(2U) == 0)
    {
        return 0U;
    }
    return spi_rx[1];
}

static int who_ok(uint8_t v)
{
    return ((v == 0x70U) || (v == 0x71U) || (v == 0x73U) || (v == 0x74U)) ? 1 : 0;
}

/* H6 Imu_Init sırası + FIFO: reset -> 100 ms -> yalnız SPI -> PLL -> 10 ms -> WHO_AM_I -> ayarlar -> geri okuma
   -> FIFO ve DRDY açık -> okuma hızı. Başarı 1; DRDY sayımı açılır, ilk blok FIFO'yu boşaltıp eşitler. */
static int hw_start(void)
{
    running = 0U;
    cs_high();
    set_prescaler(SPI_BAUDRATEPRESCALER_64);     // 54 MHz / 64 = 844 kHz <= 1 MHz (yapılandırma sınırı)
    (void)reg_write(REG_PWR_MGMT_1, PWR_RESET);
    vTaskDelay(pdMS_TO_TICKS(100));
    (void)reg_write(REG_USER_CTRL, USER_I2C_IF_DIS);
    (void)reg_write(REG_PWR_MGMT_1, PWR_CLKSEL_PLL);
    vTaskDelay(pdMS_TO_TICKS(10));

    st.who_am_i = reg_read(REG_WHO_AM_I);
    if (who_ok(st.who_am_i) == 0)
    {
        return 0;
    }
    (void)reg_write(REG_PWR_MGMT_2, 0x00U);      // bütün eksenler açık
    (void)reg_write(REG_GYRO_CONFIG, FS_2000DPS);
    (void)reg_write(REG_ACCEL_CONFIG, FS_16G);
    (void)reg_write(REG_SMPLRT_DIV, 0x00U);      // 1 kHz / (1 + 0)
    (void)reg_write(REG_CONFIG, DLPF_184HZ);
    (void)reg_write(REG_ACCEL_CONFIG2, DLPF_184HZ);
    if ((reg_read(REG_GYRO_CONFIG) != FS_2000DPS) || (reg_read(REG_ACCEL_CONFIG) != FS_16G) ||
        (reg_read(REG_SMPLRT_DIV) != 0x00U) || (reg_read(REG_CONFIG) != DLPF_184HZ))
    {
        return 0;
    }
    (void)reg_write(REG_FIFO_EN, FIFO_EN_ALL);
    (void)reg_write(REG_INT_PIN_CFG, INT_PIN_CFG);
    (void)reg_write(REG_INT_ENABLE, INT_RAW_RDY);
    set_prescaler(SPI_BAUDRATEPRESCALER_8);      // 54 MHz / 8 = 6,75 MHz <= 20 MHz (veri okuma)
    ++st.restarts;
    resync = 1U;
    groups_read = groups;
    running = 1U;                                // bundan sonra DRDY ISR blok sayar
    return 1;
}

/* Duraklatma öncesi: IMU kesmesi kapanır, blok sayımı durur. */
static void hw_stop(void)
{
    running = 0U;
    set_prescaler(SPI_BAUDRATEPRESCALER_64);
    (void)reg_write(REG_INT_ENABLE, 0x00U);
}

/* FIFO'yu boşaltır, DRDY sayımını sıfırlar (H6 prvFifoRestart). Yazma sırasında DRDY geldiyse FIFO ile sayım
   ayrışır: yeniden denenir. Yazmaç yazması <= 1 MHz. */
static int fifo_restart(void)
{
    int ok = 0;

    set_prescaler(SPI_BAUDRATEPRESCALER_64);
    for (uint32_t i = 0; (i < RESET_TRIES) && (ok == 0); ++i)
    {
        in_group = 0U;
        groups_read = groups;
        (void)reg_write(REG_USER_CTRL, USER_I2C_IF_DIS | USER_FIFO_EN | USER_FIFO_RST);
        ok = ((in_group == 0U) && (groups_read == groups)) ? 1 : 0;
    }
    set_prescaler(SPI_BAUDRATEPRESCALER_8);
    if (ok != 0)
    {
        resync = 0U;
        ++st.fifo_resyncs;
    }
    return ok;
}

/* Büyük endian i16'lar, bayt 1'den (bayt 0 adrese cevap). Her noktanın sıcaklığı öncekine yakın olmalı: FIFO bir bayt
   bile kaysa buraya ivme ya da jiro düşer (H6 prvUnpack). Tek nokta (FIFO yeni boşaltıldı) referansı kurar. */
static int unpack(uint32_t count)
{
    const uint8_t *d = &spi_rx[1];

    for (uint32_t k = 0; k < count; ++k)
    {
        for (uint32_t i = 0; i < 3U; ++i)
        {
            raw[k][i] = (int16_t)(((uint16_t)d[2U * i] << 8) | d[(2U * i) + 1U]);
            raw[k][3U + i] = (int16_t)(((uint16_t)d[8U + (2U * i)] << 8) | d[9U + (2U * i)]);
        }
        int16_t t = (int16_t)(((uint16_t)d[6] << 8) | d[7]);
        if ((count > 1U) && (((t - temp_last) > TEMP_JUMP) || ((temp_last - t) > TEMP_JUMP)))
        {
            return 0;
        }
        temp_last = t;
        d += POINT_BYTES;
    }
    return 1;
}

/* Son DRDY'ye kadar biriken noktaları tek DMA ile okur. Sayım bozulduysa (açılış, taşma, SPI hatası, kayma) FIFO
   boşaltılır ve bu blok yazmaçlardan tek nokta olarak okunur: çıkışta boşluk olmaz. Okunan nokta sayısı; hata 0. */
static uint32_t read_block(void)
{
    uint32_t now = groups;
    uint32_t count = (now - groups_read) * BLOCK_PTS;

    groups_read = now;
    if ((count + in_group) > BLOCK_MAX)
    {
        resync = 1U;                    // FIFO 3 bloktan fazla birikmiş: taşmış olabilir
    }
    if (resync != 0U)
    {
        if (fifo_restart() == 0)
        {
            ++st.spi_errors;
            return 0U;
        }
        count = 1U;
        spi_tx[0] = (uint8_t)(REG_ACCEL_XOUT_H | READ_FLAG);
    }
    else
    {
        spi_tx[0] = (uint8_t)(REG_FIFO_R_W | READ_FLAG);
    }
    if (count == 0U)
    {
        return 0U;
    }
    memset(&spi_tx[1], 0, count * POINT_BYTES);  // okuma patlaması sıfır gönderir
    if (spi_xfer((uint16_t)(1U + (count * POINT_BYTES))) == 0)
    {
        resync = 1U;
        ++st.spi_errors;
        return 0U;
    }
    if (unpack(count) == 0)
    {
        resync = 1U;                    // kaymış veri süzgece girmez
        ++st.fifo_slips;
        return 0U;
    }
    return count;
}

static uint16_t to_mg(float g)
{
    float v = g * 1000.0f + 0.5f;
    if (v <= 0.0f)
    {
        return 0U;
    }
    return (v >= 65535.0f) ? 65535U : (uint16_t)v;
}

static SeisEvent ev_pend;                // ctrl'a verilemeyen son seviye olayı (quake_q dolu); sonraki blokta tekrar
static uint8_t ev_has;

/* Seviye olayını karar task'ına verir (ürün: quake_q; bring-up: yok). Kuyruk doluysa olay bekletilir: yenisi gelirse
   eskisinin yerine geçer (olaylar mutlak seviye taşır, son durum yeterli). */
static void deliver_ctrl(const SeisEvent *ev)
{
    if (app_quake_event(ev->kind, ev->level, ev->m10) == 0)
    {
        ev_pend = *ev;
        ev_has = 1U;
        ++st.ctrl_retries;
    }
    else
    {
        ev_has = 0U;
    }
}

/* Olay -> QUAKE çerçevesi (PC) ve seviye olayı (ctrl); tx kuyruğu doluysa sayılır (çerçeve kaybı sayaçta görünür). */
static void send_quake(const SeisEvent *ev)
{
    uint8_t p[QUAKE_LEN];

    deliver_ctrl(ev);

    (void)quake_encode(ev->kind, ev->level, ev->m10, ev->pga_mg, ev->dur_ms, QUAKE_SRC_IMU, p);
    if (app_send(MSG_QUAKE, p, QUAKE_LEN) != 0)
    {
        ++st.quake_events;
    }
    else
    {
        ++st.quake_drops;
    }
    if (ev->kind == SEIS_EV_FULL_DONE)
    {
        sum.full_end_ms = (uint32_t)xTaskGetTickCount();
    }
}

/* Bir blok: ham -> birim, yönelim süzgeci, CAL bitişi, her nokta sismik dedektörden. Süre TIM2 ile ölçülür (PF-04). */
static void process_block(uint32_t n)
{
    uint32_t t0 = timer_us();

    if (ev_has != 0U)
    {
        deliver_ctrl(&ev_pend);
    }

    for (uint32_t k = 0; k < n; ++k)
    {
        for (uint32_t i = 0; i < 3U; ++i)
        {
            pts[k].acc[i] = (float)raw[k][i] * RAW_TO_G;
            pts[k].gyro[i] = (float)raw[k][3U + i] * RAW_TO_RAD;
        }
    }
    att_update(pts, n, POINT_DT_S, &att);

    uint8_t busy = (uint8_t)((att.flags & ATT_FLAG_CAL_BUSY) != 0U);
    uint8_t quat = (uint8_t)((att.flags & ATT_FLAG_BIAS_READY) != 0U);
    if (busy != 0U)
    {
        cal_seen = 1U;
    }
    else if (cal_seen != 0U)
    {
        cal_seen = 0U;                  // CAL bitti: başarı CAL_DONE bayrağından
        if ((att.flags & ATT_FLAG_CAL_DONE) != 0U)
        {
            ++st.cal_ok;
        }
        else
        {
            cal_failed = 1U;
            ++st.cal_fail;
        }
        sum.cal_end_ms = (uint32_t)xTaskGetTickCount();
        seismic_rebase(&seis);          // montaj ve ölçek değişti: süzgeç sıçramasın (HT-SEIS-09)
    }
    if (quat != 0U)
    {
        bias_wait = 0U;
    }
    else if ((busy == 0U) && (++bias_wait >= BIAS_RETRY_BLOCKS))
    {
        bias_wait = 0U;
        att_restart();                  // kart 10 s içinde durmadı: jiro bias ölçümü yeniden (H6 START ile aynı)
    }
    if (quat != last_quat)
    {
        last_quat = quat;
        seismic_rebase(&seis);          // ham ivmeden quaternion'a geçiş: 1 g'lik basamak sarsıntı sayılmaz
    }
    for (uint32_t k = 0; k < n; ++k)
    {
        float a[3];
        SeisEvent ev;

        if (quat != 0U)
        {
            att_dynamic_acc(pts[k].acc, a);
        }
        else
        {
            memcpy(a, pts[k].acc, sizeof(a));       // ilk ~1 s: ham ivme, sabit 1 g'yi DC engelleyici siler
        }
        if (seismic_point(&seis, a, &ev) != 0)
        {
            send_quake(&ev);
        }
    }

    uint32_t us = timer_us() - t0;
    taskENTER_CRITICAL();               // imu_stats ile tutarlı çok alanlı güncelleme
    ++st.blocks;
    st.points += n;
    st.block_us_last = us;
    if (us > st.block_us_max)
    {
        st.block_us_max = us;
    }
    taskEXIT_CRITICAL();
}

/* Özeti seismic_mb'ye yazar (üzerine yazma: okurlar hep son özeti görür). */
static void publish(uint8_t imu_ok)
{
    uint8_t pct = 0U;
    uint16_t left = 0U;
    int busy = att_cal_progress(&pct, &left);

    sum.level = seis.level;
    sum.m10 = seis.m10_now;
    sum.pga_mg = seis.pga_mg;
    sum.sta_mg = to_mg(seis.sta);
    sum.lta_mg = to_mg(seis.lta);
    sum.full_mg = seis.full_mg;
    sum.full_left = (seis.full_left > 255U) ? 255U : (uint8_t)seis.full_left;
    sum.cal = seis_cal_bits(busy, (att.flags & ATT_FLAG_CAL_DONE) != 0U, cal_failed, (att.flags & ATT_FLAG_BIAS_READY) != 0U);
    sum.cal_pct = pct;
    sum.cal_left_ds = (left > 255U) ? 255U : (uint8_t)left;
    sum.imu_ok = imu_ok;
    sum.event_open = seis.event_open;
    sum.samples = seis.samples;
    for (uint32_t i = 0; i < SEIS_MSG_RING; ++i)
    {
        sum.ring[i] = seis.ring[(seis.ring_head + i) % SEIS_RING];      // halkanın başı en eski örnek
    }
    sum.t_ms = (uint32_t)xTaskGetTickCount();
    (void)xQueueOverwrite(seismic_mb, &sum);

    UBaseType_t free_words = uxTaskGetStackHighWaterMark(NULL);
    taskENTER_CRITICAL();
    st.stack_free_words = (uint32_t)free_words;
    st.imu_ok = imu_ok;
    taskEXIT_CRITICAL();
}

/* Duraklatma (HW-06/07): IMU kesmesi kapanır, SPI bildirimleri worker'a, onay; RESUME'a kadar sonlu beklemelerle
   beklenir. Worker IMU'yu kendi ayarıyla sıfırlar: dönüşte IMU baştan kurulur. Dönüş: IMU durumu. */
static uint8_t do_pause(void)
{
    hw_stop();
    spi_to_worker = 1U;
    publish(0U);                        // ekran ve PC duraklamayı "IMU YOK" olarak görür
    (void)xSemaphoreGive(pause_ack);
    while (wait_any(IMU_BIT_RESUME, pdMS_TO_TICKS(1000)) == 0U)
    {
    }
    spi_to_worker = 0U;
    uint8_t ok = (uint8_t)hw_start();
    seismic_rebase(&seis);
    publish(ok);
    return ok;
}

/* Komut bitleri: CAL (kart durunca sıfırlama) ve A_FULL ölçümü (deprem sürerken başlamaz). */
static void handle_cmds(void)
{
    if ((pend & IMU_BIT_CAL) != 0U)
    {
        pend &= ~IMU_BIT_CAL;
        att_calibrate();
        cal_failed = 0U;
    }
    if ((pend & IMU_BIT_FULL) != 0U)
    {
        pend &= ~IMU_BIT_FULL;
        if (seismic_full_begin(&seis) == 0)
        {
            ++st.full_busy;
        }
    }
}

/* IMU task'ı: P5 (docs/11 2.1), 10 ms blok; IMU yoksa 2 s'de bir yeniden dener, sistem çalışmaya devam eder. */
static void imu_task(void *arg)
{
    (void)arg;
    att_init();
    att_set_rate(100.0f, 1000.0f);
    att_restart();                      // H6 gibi: jiro bias ölçümü hemen başlar; hazır olunca yer çekimi quaternion ile
    seismic_init(&seis, SEIS_FULL_DEFAULT_MG);
    uint8_t ok = (uint8_t)hw_start();
    uint32_t fails = 0U;
    uint32_t nblk = 0U;
    publish(ok);

    for (;;)
    {
        collect(0U);
        if ((health_recovery_pending(HEALTH_IMU) != 0) && (inject_noack(HEALTH_IMU) == 0))
        {
            /* Toparlanma (09_Watchdog 5): SPI ve IMU baştan kurulur. IMU_OFF enjeksiyonu kablo kopması gibidir:
               temizlenmez, kurulum başarısız sayılır; bütçe bitince supervisor imu_lost der (9.4). */
            ok = (inject_active(INJ_IMU_OFF, (uint32_t)xTaskGetTickCount()) != 0) ? 0U : (uint8_t)hw_start();
            fails = 0U;
            publish(ok);
            health_recovery_done(HEALTH_IMU);
        }
        if (inject_active(INJ_IMU_OFF, (uint32_t)xTaskGetTickCount()) != 0)
        {
            vTaskDelay(pdMS_TO_TICKS(DRDY_TIMEOUT_MS));     // DRDY gelmiyor gibi: blok yok, heartbeat sürer
            health_pulse(HEALTH_IMU, 0);
            continue;
        }
        if ((pend & IMU_BIT_PAUSE) != 0U)
        {
            pend &= ~IMU_BIT_PAUSE;
            ok = do_pause();
            continue;
        }
        if (ok == 0U)
        {
            uint32_t got = wait_any(IMU_BIT_PAUSE | IMU_BIT_CAL | IMU_BIT_FULL, pdMS_TO_TICKS(RETRY_MS));
            if ((got & IMU_BIT_PAUSE) != 0U)
            {
                pend |= IMU_BIT_PAUSE;  // döngü başında işlenir
                continue;
            }
            ok = (uint8_t)hw_start();   // IMU yokken CAL/A_FULL yok sayılır (link_task NO_DEVICE cevapladı)
            publish(ok);
            health_pulse(HEALTH_IMU, 0);
            continue;
        }
        handle_cmds();
        if (wait_any(IMU_BIT_DRDY, pdMS_TO_TICKS(DRDY_TIMEOUT_MS)) == 0U)
        {
            health_pulse(HEALTH_IMU, 0);
            ++st.drdy_timeouts;
            if (++fails >= FAIL_RESTART)
            {
                ok = (uint8_t)hw_start();
                fails = 0U;
            }
            publish(ok);
            continue;
        }
        if ((groups == groups_read) && (resync == 0U))
        {
            continue;                   // bu blok önceki okumayla alındı (geç gelen bit)
        }
        tm_begin(TS_IMU);               // tur: DRDY'den sonra blok okuma ve işleme (U3)
        uint32_t n = read_block();
        if (n == 0U)
        {
            if (++fails >= FAIL_RESTART)
            {
                ok = (uint8_t)hw_start();
                fails = 0U;
            }
            continue;
        }
        fails = 0U;
        tm_tick(TS_IMU);
        process_block(n);
        health_pulse(HEALTH_IMU, 1);
        tm_end(TS_IMU);
        if (++nblk >= SUMMARY_BLOCKS)
        {
            nblk = 0U;
            publish(1U);
        }
    }
}

/* Statik RTOS bellekleri (heap'ten alınmaz); boyutlar eski dinamik çağrılarla aynı. */
static StaticQueue_t seismic_mb_obj;
static uint8_t seismic_mb_mem[1U * sizeof(SeisSummary)];
static StaticSemaphore_t pause_ack_obj;
static StaticTask_t imu_tcb;
static StackType_t imu_stack[STACK_IMU];               // 3 KB

void imu_start(void)
{
    seismic_mb = xQueueCreateStatic(1U, sizeof(SeisSummary), seismic_mb_mem, &seismic_mb_obj);
    pause_ack = xSemaphoreCreateBinaryStatic(&pause_ack_obj);
    configASSERT((seismic_mb != NULL) && (pause_ack != NULL));
    vQueueAddToRegistry(seismic_mb, "seismic_mb");
    /* P5: kontrol (link P4) ve ekrandan önce, supervisor'dan (P6) sonra. Blok başına ≤ 100 us (PF-04). Stack 768 word
       = 3 KB: att_update + seismic_point çağrı zinciri ve yerel diziler; özet ve durumlar statik. */
    imu_handle = xTaskCreateStatic(imu_task, "imu", STACK_IMU, NULL, PRIO_IMU, imu_stack, &imu_tcb);
    configASSERT(imu_handle != NULL);
}

int imu_seis_peek(SeisSummary *out)
{
    if (seismic_mb == NULL)
    {
        return 0;
    }
    return (xQueuePeek(seismic_mb, out, 0) == pdPASS) ? 1 : 0;
}

/* 1 başladı, -1 IMU yok. */
int imu_request_cal(void)
{
    SeisSummary s;

    if ((imu_seis_peek(&s) == 0) || (s.imu_ok == 0U))
    {
        return -1;
    }
    (void)xTaskNotify(imu_handle, IMU_BIT_CAL, eSetBits);
    return 1;
}

/* 1 başladı, 0 meşgul (deprem ya da ölçüm sürüyor), -1 IMU yok. */
int imu_request_full(void)
{
    SeisSummary s;

    if ((imu_seis_peek(&s) == 0) || (s.imu_ok == 0U))
    {
        return -1;
    }
    if ((s.level != 0U) || (s.full_left != 0U) || (s.event_open != 0U))
    {
        return 0;                       // seismic_full_begin ile aynı koşul: STARTED dendiyse ölçüm başlar
    }
    (void)xTaskNotify(imu_handle, IMU_BIT_FULL, eSetBits);
    return 1;
}

/* Worker: SPI2'yi devral. Onay 50 ms'de gelmezse 0; o durumda da imu_resume() çağrılmalı (geç onay serbest kalsın). */
int imu_pause(void)
{
    uint32_t t0 = timer_us();

    (void)xSemaphoreTake(pause_ack, 0);                 // eski onay kalmasın
    (void)xTaskNotify(imu_handle, IMU_BIT_PAUSE, eSetBits);
    if (xSemaphoreTake(pause_ack, pdMS_TO_TICKS(PAUSE_ACK_MS)) != pdTRUE)
    {
        return 0;
    }
    uint32_t us = timer_us() - t0;
    taskENTER_CRITICAL();
    ++pause_count;
    pause_us_last = us;
    if (us > pause_us_max)
    {
        pause_us_max = us;
    }
    taskEXIT_CRITICAL();
    return 1;
}

void imu_resume(void)
{
    (void)xTaskNotify(imu_handle, IMU_BIT_RESUME, eSetBits);
}

uint8_t imu_thr_part(uint8_t part, uint16_t *full_mg, uint32_t bits[24])
{
    uint8_t n = 0U;

    taskENTER_CRITICAL();               // tablo yalnız A_FULL değişince imu_task'ta yeniden yazılır
    *full_mg = seis.full_mg;
    for (uint32_t k = (uint32_t)part * 24U; (k < SEIS_M10_MAX) && (n < 24U); ++k)
    {
        memcpy(&bits[n], &seis.thr[k], sizeof(uint32_t));
        ++n;
    }
    taskEXIT_CRITICAL();
    return n;
}

void imu_stats(ImuStats *out)
{
    taskENTER_CRITICAL();
    *out = st;
    out->pauses = pause_count;
    out->pause_us_max = pause_us_max;
    out->pause_us_last = pause_us_last;
    taskEXIT_CRITICAL();
}

/* EXTI6 (DRDY, 1 kHz): yalnız çalışırken sayar; 10 noktada bir imu_task'a bildirim (ISR sırası: woken, FromISR, yield). */
void imu_task_drdy_isr(void)
{
    if ((running == 0U) || (imu_handle == NULL))
    {
        return;
    }
    uint32_t k = in_group + 1U;
    if (k < BLOCK_PTS)
    {
        in_group = k;
        return;
    }
    in_group = 0U;
    ++groups;
    BaseType_t woken = pdFALSE;
    (void)xTaskNotifyFromISR(imu_handle, IMU_BIT_DRDY, eSetBits, &woken);
    portYIELD_FROM_ISR(woken);
}

/* SPI2 DMA bitti/hata: duraklatmadaysa worker'ın sürücüsüne (hw_imu.c), değilse imu_task'a. */
void imu_spi_isr(int error)
{
    if (spi_to_worker != 0U)
    {
        imu_spi_done_isr(error);
        return;
    }
    if (imu_handle == NULL)
    {
        return;
    }
    BaseType_t woken = pdFALSE;
    (void)xTaskNotifyFromISR(imu_handle, (error != 0) ? IMU_BIT_SPI_ERR : IMU_BIT_SPI_DONE, eSetBits, &woken);
    portYIELD_FROM_ISR(woken);
}
