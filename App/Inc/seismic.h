/* Sismik dedektör (A-21): 1 kHz gövde ivmesinden deprem seviyesi, olaylar ve 20 Hz sismograf.
   RTOS ve HAL içermez; tek kullanıcısı imu_task, host testi ve sayfanın JS eşi aynı kuralları sınar. */
#ifndef SEISMIC_H
#define SEISMIC_H

#include <stddef.h>
#include <stdint.h>

#define SEIS_BUCKET_PTS      100U       // kova: 100 nokta = 100 ms @ 1 kHz
#define SEIS_SAMPLE_PTS      50U        // sismograf örneği: 50 nokta = 50 ms (20 Hz, SCENE ile aynı hız)
#define SEIS_RING            128U       // sismograf halkası: LCD panelindeki şerit 128 px
#define SEIS_M10_MAX         70U        // M 7,0: ölçeğin tavanı
#define SEIS_HIST            20U        // seviye makinesinin en uzun geçmişi (END: 20 kova = 2 s)
#define SEIS_STA_N           5U         // STA: 5 kova = 0,5 s
#define SEIS_LTA_N           100U       // LTA: 100 kova = 10 s
#define SEIS_PGA_N           10U        // PGA_1s: 10 kova = 1 s
#define SEIS_FULL_BUCKETS    50U        // A_FULL ölçümü: 50 kova = 5 s
#define SEIS_FULL_DEFAULT_MG 4000U      // tahmini başlangıç; DT-01 ile kartta ölçülür
#define SEIS_FULL_MIN_MG     500U
#define SEIS_FULL_MAX_MG     16000U     // ivmeölçer ±16 g'de doyar

typedef enum
{
    SEIS_EV_NONE = 0,
    SEIS_EV_ONSET,                      // L0'da STA/LTA tetiği: ölçüm başlangıcı, karar değiştirmez
    SEIS_EV_LEVEL_UP,
    SEIS_EV_LEVEL_DOWN,
    SEIS_EV_END,                        // olay kapandı, seviye 0
    SEIS_EV_FULL_DONE                   // A_FULL ölçümü bitti, yeni ölçek uygulandı
} SeisEventKind;

/* Kova başına en çok bir olay. */
typedef struct
{
    uint8_t kind;                       // SeisEventKind
    uint8_t level;                      // olaydan sonraki seviye 0..2
    uint8_t m10;                        // son 1 s tepe ivmenin M'si × 10
    uint16_t pga_mg;                    // son 1 s tepe ivme (mg); FULL_DONE'da yeni A_FULL
    uint32_t dur_ms;                    // olay başından beri
} SeisEvent;

typedef struct
{
    float dc_in[3];                     // DC engelleyici: önceki giriş (g)
    float dc_out[3];                    // DC engelleyici: önceki çıkış (g)
    float z1[3];                        // 20 Hz alçak geçiren durumu
    float z2[3];
    float peak;                         // açık kovanın tepe |a| (g)
    float sum;                          // açık kovanın |a| toplamı (STA/LTA)
    float sample_peak;                  // açık sismograf örneğinin tepesi (g)
    float sta;                          // son kapanışta STA (g)
    float lta;                          // son kapanışta LTA (g)
    float full_peak;                    // A_FULL ölçümünde görülen en büyük kova tepesi (g)
    float bucket_peak[SEIS_PGA_N];      // halka: kova tepeleri
    float bucket_mean[SEIS_LTA_N];      // halka: kova ortalamaları
    float thr[SEIS_M10_MAX];            // M eşikleri (g): tepe >= thr[k] ise m10 > k
    uint32_t pts;                       // açık kovadaki nokta
    uint32_t buckets;                   // kapanan kova (zaman = × 100 ms)
    uint32_t since;                     // seviye ve STA/LTA geçmişi bu kovadan başlar (A_FULL sonrası)
    uint32_t event_start;               // açık olayın başladığı kova
    uint32_t full_left;                 // A_FULL ölçümünde kalan kova; 0 = ölçüm yok
    uint32_t samples;                   // halkaya yazılan sismograf örneği
    uint16_t full_mg;                   // geçerli A_FULL (mg)
    uint16_t pga_mg;                    // son 1 s tepe ivme (mg)
    uint8_t m10_hist[SEIS_HIST];        // halka: kova tepelerinin M'si × 10
    uint8_t ring[SEIS_RING];            // sismograf: 0..255 (= 255 × M / 7)
    uint8_t ring_head;                  // halkada sonraki yazılacak yer
    uint8_t m10_now;                    // son 1 s tepe ivmenin M'si × 10
    uint8_t level;                      // 0..2
    uint8_t event_open;
    uint8_t primed;                     // DC engelleyici ilk noktayı gördü
} SeisState;

void seismic_init(SeisState *st, uint16_t full_mg);         // sıfır durum + M eşikleri
void seismic_set_full(SeisState *st, uint16_t full_mg);     // A_FULL'u sınırlar, eşik tablosunu kurar
void seismic_rebase(SeisState *st);                         // giriş kaynağı değişti: süzgeç sıçramasın
int seismic_full_begin(SeisState *st);                      // 5 s A_FULL ölçümü; olay sürerken 0
uint8_t seismic_m10(const SeisState *st, float peak_g);     // tepe ivme -> M × 10 (0..70)
/* Bir nokta (gövde ekseni, yer çekimi çıkarılmış, g). Kova kapanır ve olay çıkarsa 1, ev doldurulur. */
int seismic_point(SeisState *st, const float a[3], SeisEvent *ev);

#endif
