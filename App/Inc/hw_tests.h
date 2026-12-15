/* Donanım getirme testleri (13_Test_Plani 4, docs/18_Bringup): SDRAM, LTDC, DMA2D, IMU.
   Yalnız bring-up worker_task çağırır (tek sahip); IMU DRDY sayacını EXTI ISR'ı yazar. */
#pragma once
#include <stdint.h>

typedef struct
{
    uint8_t phase;              // 0 geçti, 1 veri yolu, 2 adres yolu, 3 desen, 4 ters desen
    uint32_t errors;
    uint32_t first_addr;        // ilk hatalı adres
    uint32_t expect;
    uint32_t got;
    uint32_t dur_ms;
} SdramResult;

typedef struct
{
    uint32_t frames;            // pencere içinde sayılan VSYNC başlangıcı
    uint32_t window_us;
} LtdcResult;

typedef struct
{
    uint32_t fill_us;           // tam ekran R2M
    uint32_t copy_us;           // tam ekran M2M
    uint32_t chain_us;          // CHAIN_N küçük karıştırma (glif benzeri)
    uint16_t chain_n;
    uint8_t errors;             // HAL hata ya da zaman aşımı sayısı
} Dma2dResult;

typedef struct
{
    uint8_t init_ok;
    uint8_t who_am_i;
    uint32_t drdy;
    uint32_t window_us;
} ImuResult;

typedef struct
{
    uint32_t blocks;            // başarılı SPI DMA blok okuması
    uint32_t spi_errors;
    uint32_t temp_jumps;        // ardışık sıcaklık farkı eşiği aştı: DMA/önbellek bozulması işareti
    uint32_t jump_block;        // ilk sıçramanın blok numarası (blocks sayacı), sıçrama yoksa 0 (H-28)
    uint8_t jump_prev[14];      // ilk sıçramadan önceki bloğun ham baytları: ivme(6) sıcaklık(2) jiro(6)
    uint8_t jump_cur[14];       // ilk sıçramadaki bloğun ham baytları
} SpiSoakResult;

void sdram_test(SdramResult *r);                        // veri yolu, adres yolu, 8 MB desen ve tersi
void ltdc_test(LtdcResult *r);                          // desen çizer, paneli açar, 1 s VSYNC sayar
void dma2d_test(Dma2dResult *r);                        // FILL, COPY, 300 karıştırma süreleri (DWT)
int imu_init(uint8_t *who_am_i);                        // H6 sırası; 1 kHz DRDY açık; başarı 1
void imu_drdy_test(ImuResult *r, uint32_t window_ms);   // imu_init + DRDY sayımı
void imu_drdy_isr(void);                                // EXTI6 (PG6) ISR'ından
void imu_spi_done_isr(int error);                       // SPI2 DMA callback'lerinden
void spi_soak_step(SpiSoakResult *r);                   // tek blok: 14 B DMA okuma + sıcaklık sürekliliği
const uint8_t *imu_spi_buffer(void);                    // HW-07 raporu: SPI RX tamponunun adresi
