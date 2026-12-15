/* IMU kalibrasyonu (H6 CAL) ve att_dynamic_acc host testi: App/Src/attitude.c + seismic.c.
   CAL senaryoları build/seis_in.bin'den; bayrak değişimleri ve CAL anındaki yer çekimi çıkarma sonucu
   JS eşiyle karşılaştırılmak üzere build/cal_out.txt'ye yazılır. Kullanım: attcal_test <seis_in.bin> <cal_out.txt> */
#include "attitude.h"
#include "seismic.h"
#include "seis_vec.h"

#include <assert.h>
#include <math.h>

#define FLAGS_CAL  (ATT_FLAG_BIAS_READY | ATT_FLAG_CAL_BUSY | ATT_FLAG_CAL_DONE)
#define BLOCK      10U                  // nokta / çıkış: 1 kHz nokta, 100 Hz çıkış (imu_task ile aynı)
#define DEG_F      (3.14159265f / 180.0f)

static const float probes[3][3] =
{
    { 0.0f, 0.0f, 1.0f },
    { 0.3f, -0.2f, 0.95f },
    { -0.17f, 0.41f, 0.89f },
};

typedef struct
{
    int done_at;                        // CAL_DONE'un ilk görüldüğü çıkış; -1 = hiç
    int busy_end;                       // CAL_BUSY'nin ilk düştüğü çıkış; -1 = hiç
    float dyn_nominal;                  // CAL anında |att_dynamic_acc(nominal)| (g)
} CalRun;

static Vec vecs[VEC_MAX];
static SeisState st;
static unsigned checks;

static void check(int ok, const char *id, const char *what)
{
    if (!ok)
    {
        fprintf(stderr, "FAIL %s: %s\n", id, what);
        exit(1);
    }
    ++checks;
}

static float norm(const float v[3])
{
    return sqrtf(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
}

/* CAL senaryosu: att_calibrate, sonra 10 noktalık bloklar; bayrak değişimi ve CAL anı out'a yazılır. */
static void run_cal(const Vec *v, FILE *out, CalRun *r, const float nominal[3])
{
    AttOutput o;
    uint8_t last = 0xFFU;

    att_init();
    att_set_rate(100.0f, 1000.0f);
    att_calibrate();
    r->done_at = -1;
    r->busy_end = -1;
    r->dyn_nominal = -1.0f;
    for (uint32_t k = 0; k < v->n / BLOCK; ++k)
    {
        AttPoint pts[BLOCK];

        for (uint32_t j = 0; j < BLOCK; ++j)
        {
            memcpy(pts[j].acc, &v->data[(k * BLOCK + j) * 6U], sizeof(pts[j].acc));
            memcpy(pts[j].gyro, &v->data[(k * BLOCK + j) * 6U + 3U], sizeof(pts[j].gyro));
        }
        att_update(pts, BLOCK, 0.001f, &o);
        uint8_t fl = (uint8_t)(o.flags & FLAGS_CAL);
        if (fl != last)
        {
            fprintf(out, "C %s %u %02x\n", v->name, (unsigned)k, (unsigned)fl);
            last = fl;
        }
        if (((fl & ATT_FLAG_CAL_DONE) != 0U) && (r->done_at < 0))
        {
            float d[3];

            r->done_at = (int)k;
            fprintf(out, "D %s %u", v->name, (unsigned)k);
            for (size_t p = 0; p < 3U; ++p)
            {
                att_dynamic_acc(probes[p], d);  // q CAL anında birim: sonuç yalnız montaj ve ölçeğe bağlı
                fprintf(out, " %08x %08x %08x", (unsigned)fbits(d[0]), (unsigned)fbits(d[1]), (unsigned)fbits(d[2]));
            }
            fprintf(out, "\n");
            att_dynamic_acc(nominal, d);
            r->dyn_nominal = norm(d);
        }
        if (((fl & ATT_FLAG_CAL_BUSY) == 0U) && (r->busy_end < 0))
        {
            r->busy_end = (int)k;
        }
    }
}

static const Vec *find_vec(uint32_t count, const char *name)
{
    for (uint32_t s = 0; s < count; ++s)
    {
        if (strcmp(vecs[s].name, name) == 0)
        {
            return &vecs[s];
        }
    }
    fprintf(stderr, "senaryo yok: %s\n", name);
    exit(1);
}

/* Testin kendi gürültüsü (yalnız C tarafı): 12 tekdüze toplamı ~ N(0, 1). */
static uint32_t lcg = 12345U;
static float noise(void)
{
    float sum = 0.0f;

    for (int i = 0; i < 12; ++i)
    {
        lcg = lcg * 1664525U + 1013904223U;
        sum += (float)(lcg >> 8) / 16777216.0f;
    }
    return sum - 6.0f;
}

/* HT-ATT-DYN-01: CAL'den sonra kart 1 s'de 60° eğiliyor (jiro ve ivme tutarlı). Yer çekimi quaternion ile
   çıkarılınca artık < 0,05 g kalır ve sismik seviye 0'da kalır (aynı eğilme ham yolda L1: HT-SEIS-06). */
static void test_dyn_tilt(void)
{
    const float bias[3] = { 0.5f * DEG_F, -0.3f * DEG_F, 0.2f * DEG_F };
    const float rate = 60.0f * DEG_F;
    AttOutput o;
    SeisEvent ev;
    float max_dyn = 0.0f;
    int started = 0;
    int raised = 0;

    att_init();
    att_set_rate(100.0f, 1000.0f);
    att_calibrate();
    seismic_init(&st, SEIS_FULL_DEFAULT_MG);
    for (uint32_t k = 0; k < 450U; ++k)        // 4,5 s: 1,5 s düz, 1 s eğilme, 2 s eğik
    {
        AttPoint pts[BLOCK];

        for (uint32_t j = 0; j < BLOCK; ++j)
        {
            float t = (float)(k * BLOCK + j) / 1000.0f;
            float th = fminf(fmaxf(t - 1.5f, 0.0f), 1.0f) * rate;
            float w = ((t >= 1.5f) && (t < 2.5f)) ? rate : 0.0f;

            pts[j].acc[0] = 0.003f * noise();
            pts[j].acc[1] = sinf(th) + 0.003f * noise();
            pts[j].acc[2] = cosf(th) + 0.003f * noise();
            pts[j].gyro[0] = w + bias[0] + 0.15f * DEG_F * noise();
            pts[j].gyro[1] = bias[1] + 0.15f * DEG_F * noise();
            pts[j].gyro[2] = bias[2] + 0.15f * DEG_F * noise();
        }
        att_update(pts, BLOCK, 0.001f, &o);
        if ((started == 0) && ((o.flags & ATT_FLAG_CAL_DONE) != 0U))
        {
            started = 1;                        // imu_task: yer çekimi kaynağı quaternion'a geçti
            seismic_rebase(&st);
        }
        if (started == 0)
        {
            continue;
        }
        for (uint32_t j = 0; j < BLOCK; ++j)
        {
            float d[3];

            att_dynamic_acc(pts[j].acc, d);
            max_dyn = fmaxf(max_dyn, norm(d));
            if ((seismic_point(&st, d, &ev) != 0) && (ev.kind == SEIS_EV_LEVEL_UP))
            {
                raised = 1;
            }
        }
    }
    check(started != 0, "HT-ATT-DYN-01", "CAL bitti");
    check(max_dyn < 0.05f, "HT-ATT-DYN-01", "artık < 0,05 g");
    check((raised == 0) && (st.level == 0U), "HT-ATT-DYN-01", "seviye 0");
    printf("PASS HT-ATT-DYN-01 60° eğilme, yer çekimi quaternion ile çıkarıldı: en büyük artık %.3f g, seviye 0\n",
           (double)max_dyn);
}

int main(int argc, char **argv)
{
    if (argc != 3)
    {
        fprintf(stderr, "kullanım: attcal_test <seis_in.bin> <cal_out.txt>\n");
        return 2;
    }
    uint32_t count = vec_load(argv[1], vecs, VEC_MAX);
    FILE *out = fopen(argv[2], "w");
    CalRun r;
    const float flat[3] = { 0.0f, 0.0f, 1.0f };

    if ((count == 0U) || (out == NULL))
    {
        fprintf(stderr, "senaryo dosyası okunamadı ya da çıktı açılamadı\n");
        return 1;
    }

    run_cal(find_vec(count, "kal_duz"), out, &r, flat);
    check(r.done_at == 99, "HT-CAL-01", "1,0 s'de biter");
    check(r.busy_end == 99, "HT-CAL-01", "CAL_BUSY aynı anda düşer");
    check(r.dyn_nominal < 0.002f, "HT-CAL-01", "duran kartta yer çekimi sıfırlanır");
    printf("PASS HT-CAL-01 düz masa: CAL 1,00 s'de bitti, duran ivmenin artığı %.4f g\n", (double)r.dyn_nominal);

    {
        /* scen.js TILT ile aynı duruş: 25° x, 10° y, ölçek 1,02 */
        const float ax = 25.0f * DEG_F;
        const float ay = 10.0f * DEG_F;
        const float tilt[3] = { -sinf(ay) * 1.02f, sinf(ax) * cosf(ay) * 1.02f, cosf(ax) * cosf(ay) * 1.02f };

        run_cal(find_vec(count, "kal_egik"), out, &r, tilt);
        check(r.done_at == 99, "HT-CAL-02", "1,0 s'de biter");
        check(r.dyn_nominal < 0.002f, "HT-CAL-02", "eğik duruş düz kabul edilir");
        printf("PASS HT-CAL-02 eğik montaj (25°/10°, ölçek %%2): CAL 1,00 s, eğik duruşun artığı %.4f g\n",
               (double)r.dyn_nominal);
    }

    run_cal(find_vec(count, "kal_sallama"), out, &r, flat);
    check(r.done_at == 399, "HT-CAL-03", "sakin ilk pencere 3-4 s: 4,0 s'de biter");
    printf("PASS HT-CAL-03 CAL sırasında sallama: pencereler 3 kez baştan, CAL 4,00 s'de bitti\n");

    run_cal(find_vec(count, "kal_vazgec"), out, &r, flat);
    check(r.done_at < 0, "HT-CAL-04", "CAL_DONE yok");
    check(r.busy_end == 999, "HT-CAL-04", "10 s sonra vazgeçer");
    printf("PASS HT-CAL-04 hiç durmayan kart: 10,00 s'de vazgeçildi, eski ayar geçerli\n");

    test_dyn_tilt();

    fclose(out);
    printf("PASS attcal_test (%u kontrol)\n", checks);
    return 0;
}
