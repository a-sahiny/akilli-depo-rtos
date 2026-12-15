/* Sismik dedektör (A-21): nokta yolu (DC engelleyici -> 20 Hz alçak geçiren -> |a|) ve 100 ms kova yolu
   (PGA, STA/LTA, seviye makinesi, A_FULL ölçümü). Tek yazar imu_task; durum yalnız SeisState içinde. */
#include "seismic.h"

#include <math.h>
#include <string.h>

/* Debug derlemesi -O0: nokta başına (1 kHz) çalışan bu dosya da hızlandırılır (attitude.c ile aynı); PF-04'te güçlü
   sallamada blok süresi 100 us sınırına değdi (05.12.2026). fp-contract kapalı: M7'nin çarp-topla (FMA) komutu
   yuvarlamayı değiştirmesin, float sonuçlar host'taki (x86, FMA'sız) derlemeyle aynı kalsın. */
#if defined(__arm__)
#pragma GCC optimize ("O2", "fp-contract=off")
#endif

#define SEIS_A0_G       0.01f           // g: ölçeğin duyarlılık tabanı (11_IMU_Deprem 3.3); kartta -fsingle-precision-constant
                                        // var: sabit açıkça float, host ve JS de aynı değeri kullanır
#define SEIS_DC_R       0.998115f       // DC engelleyici: kesim (1 - R) × 1000 / 2π = 0,3 Hz
#define SEIS_LP_B0      0.00362168159f  // 2. derece Butterworth 20 Hz @ 1 kHz: tan(π·20/1000) ile, sabit
#define SEIS_LP_A1      (-1.8226949f)
#define SEIS_LP_A2      0.837181628f
#define SEIS_STA_MIN_G  0.03f           // ONSET: STA bunun altındaysa oran tek başına tetiklemez
#define SEIS_STA_RATIO  3.0f

/* A_FULL'u sınırlar ve M eşik tablosunu kurar. */
void seismic_set_full(SeisState *st, uint16_t full_mg)
{
    if (full_mg < SEIS_FULL_MIN_MG)
    {
        full_mg = SEIS_FULL_MIN_MG;
    }
    else if (full_mg > SEIS_FULL_MAX_MG)
    {
        full_mg = SEIS_FULL_MAX_MG;
    }
    st->full_mg = full_mg;

    /* m10 = round(70 × log(1 + P/A0) / log(1 + A_FULL/A0)): yuvarlama sınırları burada bir kez hesaplanır.
       double yalnız ayar değişince 70 kez çalışır (M7'de yazılımla, tahmini < 1 ms); nokta ve kova yolunda log yok. */
    double a0 = (double)SEIS_A0_G;
    double span = log((double)1 + ((double)full_mg / (double)1000) / a0);   // tamsayı sabitler: iki derlemede aynı double
    for (size_t k = 0; k < SEIS_M10_MAX; ++k)
    {
        st->thr[k] = (float)(a0 * (exp(span * (double)(2U * k + 1U) / (double)140) - (double)1));   // (k + 0,5) / 70 ile birebir
    }
}

/* Sıfır durum: seviye 0, geçmiş boş, DC engelleyici ilk noktayı bekler. */
void seismic_init(SeisState *st, uint16_t full_mg)
{
    memset(st, 0, sizeof(*st));
    seismic_set_full(st, full_mg);
}

/* Yer çekimi kaynağı değişti (yedek yol -> quaternion, CAL sonrası): giriş basamağı sarsıntı sanılmasın. */
void seismic_rebase(SeisState *st)
{
    st->primed = 0U;
}

/* A_FULL ölçümünü başlatır; deprem sürerken ya da ölçüm zaten açıkken 0. */
int seismic_full_begin(SeisState *st)
{
    if ((st->full_left != 0U) || (st->event_open != 0U) || (st->level != 0U))
    {
        return 0;
    }
    st->full_left = SEIS_FULL_BUCKETS;
    st->full_peak = 0.0f;
    return 1;
}

/* Tepe ivme -> M × 10: eşik tablosunda kaç sınır geçildi. */
uint8_t seismic_m10(const SeisState *st, float peak_g)
{
    uint8_t m = 0U;

    while ((m < SEIS_M10_MAX) && (peak_g >= st->thr[m]))
    {
        ++m;
    }
    return m;
}

/* g -> mg, yuvarlanmış, 65535'te kırpılmış. */
static uint16_t to_mg(float g)
{
    float mg = g * 1000.0f + 0.5f;

    if (mg >= 65535.0f)
    {
        return 65535U;
    }
    return (uint16_t)mg;
}

/* Son n kovanın hepsinde m10 >= limit mi? Geçmiş kısaysa 0. */
static int last_at_least(const SeisState *st, uint32_t n, uint8_t limit)
{
    if (st->buckets - st->since < n)
    {
        return 0;
    }
    for (uint32_t i = 1U; i <= n; ++i)
    {
        if (st->m10_hist[(st->buckets - i) % SEIS_HIST] < limit)
        {
            return 0;
        }
    }
    return 1;
}

/* Son n kovanın hepsinde m10 < limit mi? Geçmiş kısaysa 0. */
static int last_below(const SeisState *st, uint32_t n, uint8_t limit)
{
    if (st->buckets - st->since < n)
    {
        return 0;
    }
    for (uint32_t i = 1U; i <= n; ++i)
    {
        if (st->m10_hist[(st->buckets - i) % SEIS_HIST] >= limit)
        {
            return 0;
        }
    }
    return 1;
}

/* Son n kovanın |a| ortalaması (g); n = 0 ise 0. */
static float mean_last(const SeisState *st, uint32_t n)
{
    float sum = 0.0f;

    if (n == 0U)
    {
        return 0.0f;
    }
    for (uint32_t i = 1U; i <= n; ++i)
    {
        sum += st->bucket_mean[(st->buckets - i) % SEIS_LTA_N];
    }
    return sum / (float)n;
}

/* 100 ms kova kapanışı: geçmiş, PGA, A_FULL ölçümü, STA/LTA, seviye makinesi. En çok bir olay. */
static int bucket_close(SeisState *st, SeisEvent *ev)
{
    float pga = 0.0f;
    uint8_t kind = SEIS_EV_NONE;

    st->bucket_peak[st->buckets % SEIS_PGA_N] = st->peak;
    st->bucket_mean[st->buckets % SEIS_LTA_N] = st->sum / (float)SEIS_BUCKET_PTS;
    st->m10_hist[st->buckets % SEIS_HIST] = seismic_m10(st, st->peak);
    if ((st->full_left != 0U) && (st->peak > st->full_peak))
    {
        st->full_peak = st->peak;
    }
    ++st->buckets;
    st->pts = 0U;
    st->peak = 0.0f;
    st->sum = 0.0f;

    uint32_t n_pga = (st->buckets < SEIS_PGA_N) ? st->buckets : SEIS_PGA_N;
    for (uint32_t i = 1U; i <= n_pga; ++i)
    {
        float p = st->bucket_peak[(st->buckets - i) % SEIS_PGA_N];

        if (p > pga)
        {
            pga = p;
        }
    }
    st->m10_now = seismic_m10(st, pga);
    st->pga_mg = to_mg(pga);

    if (st->full_left != 0U)                    // A_FULL ölçümü: seviye makinesi ve ONSET kapalı
    {
        --st->full_left;
        if (st->full_left != 0U)
        {
            return 0;
        }
        seismic_set_full(st, to_mg(0.9f * st->full_peak));
        st->since = st->buckets;                // ölçümdeki sallama seviye makinesini tetiklemesin
        st->m10_now = seismic_m10(st, pga);
        ev->kind = SEIS_EV_FULL_DONE;
        ev->level = 0U;
        ev->m10 = st->m10_now;
        ev->pga_mg = st->full_mg;
        ev->dur_ms = 0U;
        return 1;
    }

    uint32_t valid = st->buckets - st->since;
    st->sta = mean_last(st, (valid < SEIS_STA_N) ? valid : SEIS_STA_N);
    st->lta = mean_last(st, (valid < SEIS_LTA_N) ? valid : SEIS_LTA_N);

    if ((st->event_open != 0U) && last_below(st, 20U, 25U))
    {
        kind = SEIS_EV_END;                     // 2 s boyunca M < 2,5
        st->level = 0U;
    }
    else if ((st->level < 2U) && last_at_least(st, 3U, 55U))
    {
        kind = SEIS_EV_LEVEL_UP;                // 300 ms boyunca M >= 5,5
        st->level = 2U;
    }
    else if ((st->level < 1U) && last_at_least(st, 3U, 35U))
    {
        kind = SEIS_EV_LEVEL_UP;                // 300 ms boyunca M >= 3,5
        st->level = 1U;
    }
    else if ((st->level == 2U) && last_below(st, 10U, 45U))
    {
        kind = SEIS_EV_LEVEL_DOWN;              // 1 s boyunca M < 4,5
        st->level = 1U;
    }
    else if ((st->level == 0U) && (st->event_open == 0U) && (valid >= SEIS_STA_N)
             && (st->sta >= SEIS_STA_MIN_G) && (st->sta >= SEIS_STA_RATIO * st->lta))
    {
        kind = SEIS_EV_ONSET;                   // ölçüm başlangıcı; seviye değişmez
        st->event_open = 1U;
        st->event_start = st->buckets;
    }

    if (kind == SEIS_EV_NONE)
    {
        return 0;
    }
    if ((kind == SEIS_EV_LEVEL_UP) && (st->event_open == 0U))
    {
        st->event_open = 1U;                    // ONSET olmadan yükseldi: olay sarsıntının başladığı kovadan sayılır
        st->event_start = st->buckets - 3U;
    }
    ev->kind = kind;
    ev->level = st->level;
    ev->m10 = st->m10_now;
    ev->pga_mg = st->pga_mg;
    ev->dur_ms = (st->buckets - st->event_start) * 100U;
    if (kind == SEIS_EV_END)
    {
        st->event_open = 0U;
    }
    return 1;
}

/* Bir nokta: süzgeçler, |a|, kova ve sismograf tepeleri; 100. noktada kova kapanır. */
int seismic_point(SeisState *st, const float a[3], SeisEvent *ev)
{
    float s2 = 0.0f;

    if (st->primed == 0U)
    {
        memcpy(st->dc_in, a, sizeof(st->dc_in));    // ilk nokta: giriş basamağı süzgece girmesin
        st->primed = 1U;
    }
    for (size_t i = 0; i < 3U; ++i)
    {
        float y = a[i] - st->dc_in[i] + SEIS_DC_R * st->dc_out[i];     // DC engelleyici: y = x - x₋₁ + R·y₋₁
        float x = SEIS_LP_B0 * y;                                       // 20 Hz: H6 lowpass_step ile aynı biçim
        float f = x + st->z1[i];

        st->dc_in[i] = a[i];
        st->dc_out[i] = y;
        st->z1[i] = 2.0f * x - SEIS_LP_A1 * f + st->z2[i];
        st->z2[i] = x - SEIS_LP_A2 * f;
        s2 += f * f;
    }

    float mag = sqrtf(s2);                      // yatay + düşey birlikte: elle sallama her eksende olur

    st->sum += mag;
    if (mag > st->peak)
    {
        st->peak = mag;
    }
    if (mag > st->sample_peak)
    {
        st->sample_peak = mag;
    }
    ++st->pts;

    if ((st->pts == SEIS_SAMPLE_PTS) || (st->pts == SEIS_BUCKET_PTS))
    {
        /* 50 ms'de bir sismograf örneği: v = 255 × M / 7 (yuvarlanmış) */
        st->ring[st->ring_head] = (uint8_t)(((uint32_t)seismic_m10(st, st->sample_peak) * 255U + 35U) / 70U);
        st->ring_head = (uint8_t)((st->ring_head + 1U) % SEIS_RING);
        ++st->samples;
        st->sample_peak = 0.0f;
    }
    if (st->pts < SEIS_BUCKET_PTS)
    {
        return 0;
    }
    return bucket_close(st, ev);
}
