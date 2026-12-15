/* IMU görevi (A-21, docs/11 2.1): MPU-6515 FIFO -> yönelim süzgeci -> sismik dedektör -> QUAKE olayları ve 50 ms özet.
   Dışarıya açık olanlar: komut bitleri (link_task), duraklatma (worker, HW-06/07), özetin okunması (tx_task, display_task),
   ISR girişleri (app_isr.c) ve sayaçlar (TEST_REQ 10 op 2). */
#ifndef IMU_H
#define IMU_H

#include "seis_msg.h"

#include <stdint.h>

typedef struct
{
    uint32_t blocks;                    // işlenen blok
    uint32_t points;                    // işlenen nokta
    uint32_t drdy_timeouts;             // 20 ms'de blok gelmedi
    uint32_t spi_errors;                // DMA süresi doldu ya da hata
    uint32_t fifo_resyncs;              // FIFO boşaltılıp sayımla yeniden eşitlendi
    uint32_t fifo_slips;                // sıcaklık sıçraması: kaymış veri süzgece girmedi
    uint32_t block_us_max;              // blok işleme süresi (att_update + sismik), en büyük
    uint32_t block_us_last;
    uint32_t quake_events;              // gönderilen QUAKE
    uint32_t quake_drops;               // tx_q dolu: QUAKE düştü
    uint32_t ctrl_retries;              // ürün: quake_q dolu, seviye olayı sonraki blokta yeniden verildi
    uint32_t full_busy;                 // A_FULL isteği deprem sürerken geldi
    uint32_t cal_ok;
    uint32_t cal_fail;
    uint32_t pauses;                    // HW-06/07 duraklatması
    uint32_t pause_us_max;              // duraklatma isteğinden onaya, en uzun (IMU yeniden kurulurken ~120 ms olabilir)
    uint32_t pause_us_last;             // son duraklatma
    uint32_t restarts;                  // IMU yeniden başlatma (açılış, hata, duraklatma sonrası)
    uint32_t stack_free_words;          // imu_task stack'inde hiç kullanılmamış en az alan
    uint8_t imu_ok;
    uint8_t who_am_i;
} ImuStats;

void imu_start(void);                                   // nesneler + task; scheduler'dan önce
int imu_seis_peek(SeisSummary *out);                    // son özet (beklemez); yoksa 0
int imu_request_cal(void);                              // CAL biti: 1 başladı, -1 IMU yok
int imu_request_full(void);                             // A_FULL: 1 başladı, 0 meşgul (olay ya da ölçüm sürüyor), -1 IMU yok
int imu_pause(void);                                    // worker: SPI2'yi devral, onay en çok 300 ms; başarı 1
void imu_resume(void);                                  // worker: SPI2'yi geri ver
void imu_stats(ImuStats *out);                          // tutarlı kopya (kritik bölge)
/* IMU-M1: M eşik tablosunun part. 24'lük parçası (float bitleri) ve geçerli A_FULL; part 0..2. Kopyalanan sayı. */
uint8_t imu_thr_part(uint8_t part, uint16_t *full_mg, uint32_t bits[24]);

void imu_task_drdy_isr(void);                           // EXTI6: 10 noktada bir task'a bildirim
void imu_spi_isr(int error);                            // SPI2 DMA bitti/hata: sahibine (imu_task ya da worker)

#endif
