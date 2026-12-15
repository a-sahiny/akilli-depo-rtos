/* Deprem mesajları (08_Protokol 4.3, A-21): QUAKE olayı (0x8B) ve 20 Hz SEIS özeti (0x90) yüklerinin kodlanması.
   Saf modül: çerçeve başlığını frame.c kurar. Yazar imu_task (QUAKE) ve tx_task (SEIS), host testi HT-SM. */
#ifndef SEIS_MSG_H
#define SEIS_MSG_H

#include <stddef.h>
#include <stdint.h>

#define MSG_QUAKE          0x8BU    // Kart -> PC, olay
#define MSG_SEIS           0x90U    // Kart -> PC, 20 Hz özet
#define QUAKE_LEN          8U       // event, level, m10, pga_mg(2), dur_ms(2), src
#define SEIS_LEN           19U      // 08_Protokol 4.3 tablosu
#define SEIS_MSG_RING      128U     // sismograf geçmişi (= SEIS_RING = SCENE_SEIS_N)

#define QUAKE_SRC_IMU      0U
#define QUAKE_SRC_INJECT   1U

/* SEIS cal bayt bitleri */
#define SEIS_CAL_BUSY      0x01U    // CAL sürüyor: kart durunca 1 s pencere ölçülür
#define SEIS_CAL_DONE      0x02U    // son CAL başarıyla sıfırladı
#define SEIS_CAL_FAIL      0x04U    // son CAL vazgeçti (kart 10 s içinde durmadı)
#define SEIS_CAL_BIAS      0x08U    // jiro bias'ı hazır: yer çekimi quaternion ile çıkarılıyor

/* imu_task'ın 50 ms'de bir seismic_mb'ye yazdığı özet; tx_task SEIS çerçevesini, display_task deprem panelini bundan kurar. */
typedef struct
{
    uint8_t level;                      // 0..2
    uint8_t m10;                        // son 1 s tepe ivmenin M'si × 10
    uint16_t pga_mg;
    uint16_t sta_mg;
    uint16_t lta_mg;
    uint16_t full_mg;                   // geçerli A_FULL
    uint8_t full_left;                  // A_FULL ölçümünde kalan kova (0,1 s); 0 = ölçüm yok
    uint8_t cal;                        // SEIS_CAL_*
    uint8_t cal_pct;                    // CAL penceresinin doluluğu (%)
    uint8_t cal_left_ds;                // CAL vazgeçmeye kalan süre (0,1 s)
    uint8_t imu_ok;                     // 1: IMU akıyor; 0: yok ya da duraklatıldı
    uint8_t event_open;                 // açık olay (ONSET dahil): A_FULL ölçümü başlamaz (SEIS çerçevesinde yok)
    uint32_t samples;                   // sismograf örnek sayacı (20 Hz)
    uint8_t ring[SEIS_MSG_RING];        // sismograf 0..255, eski -> yeni
    uint32_t t_ms;                      // özetin anı (tick)
    uint32_t cal_end_ms;                // son CAL bitişi (TAMAM ya da vazgeçme); 0 = hiç
    uint32_t full_end_ms;               // son A_FULL bitişi; 0 = hiç
} SeisSummary;

/* QUAKE yükü; dur_ms 65 535'te doyar. Her zaman QUAKE_LEN döner. */
size_t quake_encode(uint8_t event, uint8_t level, uint8_t m10, uint16_t pga_mg, uint32_t dur_ms, uint8_t src,
                    uint8_t out[QUAKE_LEN]);
/* SEIS yükü; v[4] sismografın son dört örneği (eski -> yeni). Her zaman SEIS_LEN döner. */
size_t seis_encode(const SeisSummary *s, uint8_t out[SEIS_LEN]);
/* SEIS cal baytı: CAL bayrakları ve bias. busy/done/fail/bias: 0 ya da 1. */
uint8_t seis_cal_bits(int busy, int done, int fail, int bias);
/* Ekran sarsıntısı (px, 0..6): (M - 3,0) × 1,5 yuvarlanır (PC p7_kart.js ile aynı). */
uint8_t seis_shake_px(uint8_t m10);

#endif
