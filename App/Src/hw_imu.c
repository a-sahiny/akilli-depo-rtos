/* IMU getirme testleri (HW-06, HW-07): MPU-6515, SPI2 DMA, DRDY EXTI6 (PG6). Başlatma sırası ve yazmaç değerleri
   H6 imu_spi.c (Odev_RTOS_Project_H6, with_MP257_Zephyr) ile aynı; FIFO yerine tek blok okunur.
   Sahiplik: SPI2 ve tamponlar yalnız worker_task'ındır. ISR'lar yalnız bildirim/sayaç yazar.
   Bildirimler (FreeRTOS 10.2: tek değer, bitler, docs/05 2.2): BIT_SPI_DONE, BIT_SPI_ERR. */
#include "hw_tests.h"
#include "board.h"
#include "app_link.h"

#include "FreeRTOS.h"
#include "task.h"

#include <string.h>

#define REG_SMPLRT_DIV    0x19U
#define REG_CONFIG        0x1AU
#define REG_GYRO_CONFIG   0x1BU
#define REG_ACCEL_CONFIG  0x1CU
#define REG_ACCEL_CONFIG2 0x1DU
#define REG_INT_PIN_CFG   0x37U
#define REG_INT_ENABLE    0x38U
#define REG_ACCEL_XOUT_H  0x3BU
#define REG_USER_CTRL     0x6AU
#define REG_PWR_MGMT_1    0x6BU
#define REG_PWR_MGMT_2    0x6CU
#define REG_WHO_AM_I      0x75U
#define READ_FLAG         0x80U

#define PWR_RESET         0x80U
#define PWR_CLKSEL_PLL    0x01U
#define USER_I2C_IF_DIS   0x10U         // yalnız SPI
#define FS_2000DPS        0x18U
#define FS_16G            0x18U
#define DLPF_184HZ        0x01U         // iç örnekleme 1 kHz (11_IMU_Deprem 2)
#define INT_PIN_CFG       0x00U         // aktif yüksek, push-pull, 50 us darbe
#define INT_RAW_RDY       0x01U

#define BLOCK_BYTES       14U           // ivme(6) sıcaklık(2) jiro(6)
#define XFER_TIMEOUT_MS   5U            // H6 APP_IMU_SPI_TIMEOUT_MS
#define TEMP_JUMP         512           // H6 IMU_TEMP_JUMP: 1,5 °C; noktalar arası daha büyükse veri kaymıştır

static uint8_t spi_tx[32] __attribute__((aligned(32)));    // DMA tamponları önbellek satırı boyunda (03_Donanim 4)
static uint8_t spi_rx[32] __attribute__((aligned(32)));
static volatile uint32_t drdy_count;                         // tek yazar EXTI6 ISR
static int16_t temp_last;
static uint8_t temp_valid;
static uint8_t raw_last[BLOCK_BYTES];   // HW-07: önceki bloğun ham baytları (H-28, ilk sıçramada sonuca kopyalanır)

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

/* Eski SPI bitlerini tüketir: yalnız bu task'a SPI bildirimi gelir, bekleyen varsa geçmiş bir aktarımdandır. */
static void spi_bits_clear(void)
{
    uint32_t v = 0U;
    while (xTaskNotifyWait(0U, BIT_SPI_DONE | BIT_SPI_ERR, &v, 0U) == pdTRUE)
    {
    }
}

/* DMA ile n baytlık tam çift yönlü aktarım; tek kalan süre bütçesiyle bekler (H6 prvTransfer). Başarı 1. */
static int spi_xfer(uint16_t n)
{
    spi_bits_clear();
    SCB_CleanDCache_by_Addr((uint32_t *)spi_tx, sizeof(spi_tx));
    cs_low();
    if (HAL_SPI_TransmitReceive_DMA(&hspi2, spi_tx, spi_rx, n) != HAL_OK)
    {
        cs_high();
        return 0;
    }

    TimeOut_t to;
    TickType_t left = pdMS_TO_TICKS(XFER_TIMEOUT_MS);
    vTaskSetTimeOutState(&to);
    uint32_t bits = 0U;
    for (;;)
    {
        uint32_t v = 0U;
        if ((xTaskNotifyWait(0U, BIT_SPI_DONE | BIT_SPI_ERR, &v, left) == pdTRUE) && ((v & (BIT_SPI_DONE | BIT_SPI_ERR)) != 0U))
        {
            bits = v;
            break;
        }
        if (xTaskCheckForTimeOut(&to, &left) != pdFALSE)
        {
            (void)HAL_SPI_Abort(&hspi2);
            __HAL_SPI_ENABLE(&hspi2);   // abort SPE'yi siler: SCK yeniden boşta yüksek (H6)
            break;
        }
    }
    cs_high();
    SCB_InvalidateDCache_by_Addr((uint32_t *)spi_rx, sizeof(spi_rx));    // DMA'nın yazdığını CPU görsün
    return ((bits & (BIT_SPI_DONE | BIT_SPI_ERR)) == BIT_SPI_DONE) ? 1 : 0;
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

/* H6 Imu_Init sırası: reset -> 100 ms -> yalnız SPI -> PLL -> 10 ms -> WHO_AM_I -> ayarlar -> geri okuma -> DRDY. */
int imu_init(uint8_t *who_am_i)
{
    cs_high();
    set_prescaler(SPI_BAUDRATEPRESCALER_64);     // 54 MHz / 64 = 844 kHz <= 1 MHz (yapılandırma sınırı)
    (void)reg_write(REG_PWR_MGMT_1, PWR_RESET);
    vTaskDelay(pdMS_TO_TICKS(100));
    (void)reg_write(REG_USER_CTRL, USER_I2C_IF_DIS);
    (void)reg_write(REG_PWR_MGMT_1, PWR_CLKSEL_PLL);
    vTaskDelay(pdMS_TO_TICKS(10));

    *who_am_i = reg_read(REG_WHO_AM_I);
    if (!who_ok(*who_am_i))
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
    (void)reg_write(REG_INT_PIN_CFG, INT_PIN_CFG);
    (void)reg_write(REG_INT_ENABLE, INT_RAW_RDY);
    set_prescaler(SPI_BAUDRATEPRESCALER_8);      // 54 MHz / 8 = 6,75 MHz <= 20 MHz (veri okuma)
    temp_valid = 0U;
    return 1;
}

/* IMU'yu kurar, DRDY kenarlarını window_ms boyunca sayar (EXTI6 ISR yazar, burada iki okuma farkı). */
void imu_drdy_test(ImuResult *r, uint32_t window_ms)
{
    memset(r, 0, sizeof(*r));
    r->init_ok = (uint8_t)imu_init(&r->who_am_i);
    if (r->init_ok == 0U)
    {
        return;
    }
    uint32_t c0 = drdy_count;
    uint32_t t0 = timer_us();
    vTaskDelay(pdMS_TO_TICKS(window_ms));
    r->drdy = drdy_count - c0;
    r->window_us = timer_us() - t0;
}

void imu_drdy_isr(void)
{
    ++drdy_count;
}

/* SPI2 DMA bitti / hata: worker'a bit bildirimi (ISR sırası: woken, FromISR, yield). */
void imu_spi_done_isr(int error)
{
    BaseType_t woken = pdFALSE;
    if (worker_handle != NULL)
    {
        (void)xTaskNotifyFromISR(worker_handle, error ? BIT_SPI_ERR : BIT_SPI_DONE, eSetBits, &woken);
    }
    portYIELD_FROM_ISR(woken);
}

/* HW-07 bir adım: 14 baytlık ölçüm bloğu DMA ile; sıcaklık bir öncekinden TEMP_JUMP'tan fazla saparsa
   bayt kayması / önbellek tutarsızlığı sayılır (H6 prvUnpack kuralı). */
void spi_soak_step(SpiSoakResult *r)
{
    memset(spi_tx, 0, BLOCK_BYTES + 1U);
    spi_tx[0] = (uint8_t)(REG_ACCEL_XOUT_H | READ_FLAG);
    if (spi_xfer(BLOCK_BYTES + 1U) == 0)
    {
        ++r->spi_errors;
        temp_valid = 0U;
        return;
    }
    int16_t t = (int16_t)(((uint16_t)spi_rx[7] << 8) | spi_rx[8]);   // bayt 0 adrese cevap; sıcaklık 7..8
    if ((temp_valid != 0U) && (((t - temp_last) > TEMP_JUMP) || ((temp_last - t) > TEMP_JUMP)))
    {
        if (r->temp_jumps == 0U)
        {
            /* H-28: ilk sıçramanın iki bloğu ham saklanır; bit hatası mı, bayt kayması mı, sensör mü ayrılsın */
            r->jump_block = r->blocks;
            memcpy(r->jump_prev, raw_last, BLOCK_BYTES);
            memcpy(r->jump_cur, &spi_rx[1], BLOCK_BYTES);
        }
        ++r->temp_jumps;
    }
    memcpy(raw_last, &spi_rx[1], BLOCK_BYTES);
    temp_last = t;
    temp_valid = 1U;
    ++r->blocks;
}

const uint8_t *imu_spi_buffer(void)
{
    return spi_rx;
}
