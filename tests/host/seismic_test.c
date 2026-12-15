/* A-21 sismik dedektör host testi: App/Src/seismic.c'yi derler.
   Senaryolar build/seis_in.bin'den (sayfadaki üreticiyle aynı); kova çıktıları JS eşiyle karşılaştırılmak üzere
   build/seis_out.txt'ye yazılır. Kullanım: seismic_test <seis_in.bin> <seis_out.txt> */
#include "seismic.h"
#include "seis_vec.h"

#include <assert.h>
#include <math.h>

#define RUN_EV_MAX 32U
#define RUN_B_MAX  200U

typedef struct
{
    uint32_t bucket;                    // olayın çıktığı kapanıştan sonraki kova sayısı (zaman = × 100 ms)
    SeisEvent ev;
} RunEv;

typedef struct
{
    RunEv ev[RUN_EV_MAX];
    uint32_t nev;
    uint32_t buckets;
    uint8_t max_level;
    uint8_t max_m10;
    uint8_t ring_max;
    uint32_t samples;
} Run;

static Vec vecs[VEC_MAX];
static SeisState st;
static unsigned checks;

/* Bir senaryoyu baştan sona koşturur; her kova kapanışını out'a yazar. */
static void run_seis(const Vec *v, FILE *out, Run *r)
{
    uint32_t c = 0U;

    seismic_init(&st, v->full_mg);
    memset(r, 0, sizeof(*r));
    for (uint32_t k = 0; k < v->n; ++k)
    {
        SeisEvent ev;

        if ((c < v->ncmd) && (v->cmd_at[c] == k))
        {
            assert(v->cmd[c] == 1U);
            assert(seismic_full_begin(&st) == 1);
            ++c;
        }
        memset(&ev, 0, sizeof(ev));
        int got = seismic_point(&st, &v->data[k * 3U], &ev);
        if (st.pts != 0U)
        {
            assert(got == 0);
            continue;
        }
        uint8_t r1 = st.ring[(st.ring_head + SEIS_RING - 2U) % SEIS_RING];
        uint8_t r2 = st.ring[(st.ring_head + SEIS_RING - 1U) % SEIS_RING];
        fprintf(out, "S %s %u %u %u %u %08x %08x %u %u %u %u %u %u %u %u %u\n", v->name, (unsigned)st.buckets,
                (unsigned)st.level, (unsigned)st.m10_now, (unsigned)st.pga_mg, (unsigned)fbits(st.sta),
                (unsigned)fbits(st.lta), (unsigned)r1, (unsigned)r2, (unsigned)ev.kind, (unsigned)ev.level,
                (unsigned)ev.m10, (unsigned)ev.pga_mg, (unsigned)ev.dur_ms, (unsigned)st.full_mg,
                (unsigned)st.full_left);
        if (got != 0)
        {
            assert(r->nev < RUN_EV_MAX);
            r->ev[r->nev].bucket = st.buckets;
            r->ev[r->nev].ev = ev;
            ++r->nev;
        }
        r->max_level = (st.level > r->max_level) ? st.level : r->max_level;
        r->max_m10 = (st.m10_now > r->max_m10) ? st.m10_now : r->max_m10;
        r->ring_max = (r1 > r->ring_max) ? r1 : r->ring_max;
        r->ring_max = (r2 > r->ring_max) ? r2 : r->ring_max;
    }
    r->buckets = st.buckets;
    r->samples = st.samples;
    fprintf(out, "T %s %u", v->name, (unsigned)st.full_mg);
    for (size_t k = 0; k < SEIS_M10_MAX; ++k)
    {
        fprintf(out, " %08x", (unsigned)fbits(st.thr[k]));
    }
    fprintf(out, "\n");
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

static void check(int ok, const char *id, const char *what)
{
    if (!ok)
    {
        fprintf(stderr, "FAIL %s: %s\n", id, what);
        exit(1);
    }
    ++checks;
}

static void print_events(const char *name, const Run *r)
{
    printf("  %-8s kova %3u, en yüksek seviye %u, en yüksek m10 %2u, olaylar:", name, (unsigned)r->buckets,
           (unsigned)r->max_level, (unsigned)r->max_m10);
    for (uint32_t i = 0; i < r->nev; ++i)
    {
        static const char *const names[] = { "-", "ONSET", "UP", "DOWN", "END", "FULL_DONE" };
        printf(" %s(L%u,%u.%us)", names[r->ev[i].ev.kind], (unsigned)r->ev[i].ev.level,
               (unsigned)(r->ev[i].bucket / 10U), (unsigned)(r->ev[i].bucket % 10U));
    }
    printf("\n");
}

/* HT-SEIS-01: M ölçeği 11_IMU_Deprem 3.3 tablosuyla aynı; eşikler artan; A_FULL sınırlanır. */
static void test_scale(void)
{
    static const struct { float g; uint8_t m10; } table[] =
    {
        { 0.0f, 0U }, { 0.003f, 3U }, { 0.05f, 21U }, { 0.19f, 35U }, { 0.3f, 40U },
        { 1.1f, 55U }, { 2.0f, 62U }, { 4.0f, 70U }, { 16.0f, 70U },
    };

    seismic_init(&st, SEIS_FULL_DEFAULT_MG);
    for (size_t i = 0; i < sizeof(table) / sizeof(table[0]); ++i)
    {
        check(seismic_m10(&st, table[i].g) == table[i].m10, "HT-SEIS-01", "M tablosu");
    }
    for (size_t k = 1; k < SEIS_M10_MAX; ++k)
    {
        check(st.thr[k] > st.thr[k - 1U], "HT-SEIS-01", "eşikler artan");
    }
    seismic_set_full(&st, 100U);
    check(st.full_mg == SEIS_FULL_MIN_MG, "HT-SEIS-01", "A_FULL alt sınır");
    seismic_set_full(&st, 20000U);
    check(st.full_mg == SEIS_FULL_MAX_MG, "HT-SEIS-01", "A_FULL üst sınır");
    printf("PASS HT-SEIS-01 M ölçeği: 0,19 g -> 3,5; 1,1 g -> 5,5; 4 g -> 7,0; A_FULL 500..16000 mg\n");
}

/* HT-SEIS-09: kaynak değişince (rebase) 1 g'lik giriş basamağı süzgeçten sarsıntı olarak geçmez. */
static void test_rebase(void)
{
    const float zero[3] = { 0.0f, 0.0f, 0.0f };
    const float up[3] = { 0.0f, 0.0f, 1.0f };
    SeisEvent ev;
    float with = 0.0f;
    float without = 0.0f;

    seismic_init(&st, SEIS_FULL_DEFAULT_MG);
    for (int k = 0; k < 500; ++k)
    {
        (void)seismic_point(&st, zero, &ev);
    }
    seismic_rebase(&st);
    for (int k = 0; k < 300; ++k)
    {
        (void)seismic_point(&st, up, &ev);
        with = fmaxf(with, fabsf(st.dc_out[2]));        // DC engelleyici çıkışı 0 ise sonraki süzgeç de 0
    }
    seismic_init(&st, SEIS_FULL_DEFAULT_MG);
    for (int k = 0; k < 500; ++k)
    {
        (void)seismic_point(&st, zero, &ev);
    }
    for (int k = 0; k < 300; ++k)
    {
        (void)seismic_point(&st, up, &ev);
        without = fmaxf(without, fabsf(st.dc_out[2]));
    }
    check(with < 1e-6f, "HT-SEIS-09", "rebase sonrası çıkış sıfır");
    check(without > 0.5f, "HT-SEIS-09", "rebase olmadan basamak geçer (karşılaştırma)");
    printf("PASS HT-SEIS-09 rebase: 1 g basamağı çıkışta %.1e g (rebase yoksa %.2f g)\n", (double)with, (double)without);
}

static int first_ev(const Run *r, uint8_t kind)
{
    for (uint32_t i = 0; i < r->nev; ++i)
    {
        if (r->ev[i].ev.kind == kind)
        {
            return (int)i;
        }
    }
    return -1;
}

static uint32_t count_ev(const Run *r, uint8_t kind)
{
    uint32_t n = 0U;

    for (uint32_t i = 0; i < r->nev; ++i)
    {
        n += (r->ev[i].ev.kind == kind) ? 1U : 0U;
    }
    return n;
}

int main(int argc, char **argv)
{
    if (argc != 3)
    {
        fprintf(stderr, "kullanım: seismic_test <seis_in.bin> <seis_out.txt>\n");
        return 2;
    }
    uint32_t count = vec_load(argv[1], vecs, VEC_MAX);
    FILE *out = fopen(argv[2], "w");
    Run r;

    if ((count == 0U) || (out == NULL))
    {
        fprintf(stderr, "senaryo dosyası okunamadı ya da çıktı açılamadı\n");
        return 1;
    }

    test_scale();
    test_rebase();

    run_seis(find_vec(count, "sessiz"), out, &r);
    print_events("sessiz", &r);
    check(r.nev == 0U, "HT-SEIS-02", "olay yok");
    check(r.max_level == 0U, "HT-SEIS-02", "seviye 0");
    check(r.max_m10 <= 10U, "HT-SEIS-02", "M <= 1,0");
    check(r.samples == 2U * r.buckets, "HT-SEIS-08", "sismograf 20 Hz");
    check(r.ring_max <= 40U, "HT-SEIS-08", "sessizde sismograf düşük");
    printf("PASS HT-SEIS-02 sessiz masa: 12 s, olay yok, en yüksek M %u.%u\n", (unsigned)(r.max_m10 / 10U),
           (unsigned)(r.max_m10 % 10U));

    run_seis(find_vec(count, "darbe"), out, &r);
    print_events("darbe", &r);
    check(r.max_level == 0U, "HT-SEIS-03", "tek darbe seviye değiştirmez");
    check(count_ev(&r, SEIS_EV_LEVEL_UP) == 0U, "HT-SEIS-03", "LEVEL_UP yok");
    if (first_ev(&r, SEIS_EV_ONSET) >= 0)
    {
        int e = first_ev(&r, SEIS_EV_END);
        check((e > first_ev(&r, SEIS_EV_ONSET)) && (r.ev[e].ev.level == 0U), "HT-SEIS-03", "ONSET'i END kapatır");
    }
    printf("PASS HT-SEIS-03 masaya vuruş: seviye 0 kaldı (%u olay: ONSET/END ölçüm kaydı)\n", (unsigned)r.nev);

    run_seis(find_vec(count, "orta"), out, &r);
    print_events("orta", &r);
    {
        int up = first_ev(&r, SEIS_EV_LEVEL_UP);
        int end = first_ev(&r, SEIS_EV_END);
        check((up >= 0) && (r.ev[up].ev.level == 1U) && (r.ev[up].bucket <= 35U), "HT-SEIS-04", "L1 <= 0,5 s");
        check(r.max_level == 1U, "HT-SEIS-04", "L2 olmaz");
        check((end >= 0) && (r.ev[end].bucket >= 100U) && (r.ev[end].bucket <= 103U), "HT-SEIS-04", "END 2,0-2,3 s");
        printf("PASS HT-SEIS-04 orta sallama: L1 %u ms'de, END duruştan %u ms sonra\n",
               (unsigned)((r.ev[up].bucket - 30U) * 100U), (unsigned)((r.ev[end].bucket - 80U) * 100U));
    }

    run_seis(find_vec(count, "guclu"), out, &r);
    print_events("guclu", &r);
    {
        check(r.nev == 4U, "HT-SEIS-05", "4 olay");
        check((r.ev[0].ev.kind == SEIS_EV_ONSET) && (r.ev[1].ev.kind == SEIS_EV_LEVEL_UP)
              && (r.ev[2].ev.kind == SEIS_EV_LEVEL_DOWN) && (r.ev[3].ev.kind == SEIS_EV_END), "HT-SEIS-05", "sıra");
        check((r.ev[1].ev.level == 2U) && (r.ev[1].bucket <= 35U), "HT-SEIS-05", "doğrudan L2 <= 0,5 s");
        check((r.ev[2].ev.level == 1U) && (r.ev[2].bucket >= 90U) && (r.ev[2].bucket <= 93U), "HT-SEIS-05", "L1 1,0-1,3 s");
        check((r.ev[3].bucket >= 100U) && (r.ev[3].bucket <= 103U), "HT-SEIS-05", "END 2,0-2,3 s");
        check(r.ev[3].ev.dur_ms == (r.ev[3].bucket - r.ev[0].bucket) * 100U, "HT-SEIS-05", "süre ONSET'ten");
        check(r.ring_max >= 200U, "HT-SEIS-08", "güçlüde sismograf >= M 5,5");
        printf("PASS HT-SEIS-05 güçlü sallama: ONSET, L2 (%u ms), L1, END; olay süresi %u ms\n",
               (unsigned)((r.ev[1].bucket - 30U) * 100U), (unsigned)r.ev[3].ev.dur_ms);
    }

    run_seis(find_vec(count, "esik"), out, &r);
    print_events("esik", &r);
    {
        int end = first_ev(&r, SEIS_EV_END);
        check((count_ev(&r, SEIS_EV_LEVEL_UP) == 1U) && (r.max_level == 1U), "HT-SEIS-11", "tek L1");
        check(count_ev(&r, SEIS_EV_LEVEL_DOWN) == 0U, "HT-SEIS-11", "sallama sürerken iniş yok");
        check((count_ev(&r, SEIS_EV_END) == 1U) && (r.ev[end].bucket >= 110U) && (r.ev[end].bucket <= 113U),
              "HT-SEIS-11", "END yalnız duruştan 2,0-2,3 s sonra");
        printf("PASS HT-SEIS-11 eşikte salınan sallama: tek L1, sallama boyunca titreme yok, END duruştan %u ms sonra\n",
               (unsigned)((r.ev[end].bucket - 90U) * 100U));
    }

    run_seis(find_vec(count, "egim_ham"), out, &r);
    print_events("egim_ham", &r);
    check(r.max_level == 1U, "HT-SEIS-06", "ham eğilme sahte L1 üretir");
    printf("PASS HT-SEIS-06 gerekçe: yer çekimi çıkarılmazsa 60° eğilme L1 sanılıyor (bkz. HT-ATT-DYN-01)\n");

    run_seis(find_vec(count, "full"), out, &r);
    print_events("full", &r);
    {
        int d = first_ev(&r, SEIS_EV_FULL_DONE);
        check((r.nev == 1U) && (d == 0), "HT-SEIS-07", "yalnız FULL_DONE");
        check(r.ev[0].bucket == 70U, "HT-SEIS-07", "5 s sonra biter");
        check((r.ev[0].ev.pga_mg >= 2500U) && (r.ev[0].ev.pga_mg <= 2900U), "HT-SEIS-07", "A_FULL = 0,9 × tepe");
        check(r.max_level == 0U, "HT-SEIS-07", "ölçüm seviye değiştirmez");
        printf("PASS HT-SEIS-07 A_FULL ölçümü: yeni A_FULL %u mg, ölçüm sırasında olay yok\n",
               (unsigned)r.ev[0].ev.pga_mg);
    }
    printf("PASS HT-SEIS-08 sismograf: kova başına 2 örnek (20 Hz), değer = 255 × M / 7\n");

    fclose(out);
    printf("PASS seismic_test (%u kontrol)\n", checks);
    return 0;
}
