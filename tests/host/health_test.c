/* A-19 sağlık politikası + A-14 bağlantı politikası host testi: App/Src/{health_policy,link_policy}.c.
   1) HT-HP-01..20, HT-HC-01..08, HT-LP-01..06, HT-SV-01..04 (A17 açlık; 04 toparlanmadan sonra kaçan tabanı, H-113) (HT-WD-01: health_policy.h'deki _Static_assert derlemede).
   2) Sayfanın zaman çizelgesi modelinin kaydettiği çağrıları yeniden oynatır (HT-HP-21: test_hp_js.js karşılaştırır).
   Kullanım: health_test [<hp_calls.txt> <hp_c_out.txt>] */
#include "health_policy.h"
#include "link_policy.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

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

static const HealthLimits LIM = { 600U, 600U, 500U, 2U };
static const HealthLimits LIM_TX = { 600U, 5000U, 500U, 2U };

static HealthInput in(uint32_t now, uint32_t hb_age, uint32_t prog_age, uint32_t done, bool ack)
{
    HealthInput i = { now, now - hb_age, now - prog_age, done, ack };
    return i;
}

static void test_step(void)
{
    HealthPolicy p;

    memset(&p, 0, sizeof(p));
    check(health_step(&p, &LIM, in(10000, 0, 0, 5, false)) == ACTION_FEED, "HT-HP-01", "taze: FEED");
    check(health_step(&p, &LIM, in(10000, 600, 600, 5, false)) == ACTION_FEED, "HT-HP-02", "600 dahil: FEED");
    check(health_step(&p, &LIM, in(10000, 0, 601, 5, false)) == ACTION_REQUEST, "HT-HP-03", "ilerleme 601: REQUEST");
    check((p.state == HEALTH_RECOVERING) && (p.attempts == 1U) && (p.baseline_done == 5U) && (p.requested_at == 10000U), "HT-HP-15",
          "istek anı ve baz done yazıldı");
    memset(&p, 0, sizeof(p));
    check(health_step(&p, &LIM, in(10000, 601, 0, 5, false)) == ACTION_REQUEST, "HT-HP-04", "kalp atışı 601: REQUEST");

    /* toparlanma penceresi */
    memset(&p, 0, sizeof(p));
    (void)health_step(&p, &LIM, in(10000, 0, 700, 5, false));
    check(health_step(&p, &LIM, in(10100, 0, 0, 5, true)) == ACTION_WAIT, "HT-HP-05", "onay var, yeni iş yok: WAIT");
    check(health_step(&p, &LIM, in(10200, 0, 0, 6, false)) == ACTION_WAIT, "HT-HP-06", "yeni iş var, onay yok: WAIT");
    check(health_step(&p, &LIM, in(10300, 0, 601, 6, true)) == ACTION_WAIT, "HT-HP-08", "onay + iş ama ilerleme bayat: WAIT");
    check(health_step(&p, &LIM, in(10300, 0, 0, 6, true)) == ACTION_FEED, "HT-HP-07", "onay + yeni iş + taze: FEED");
    check(p.state == HEALTH_NORMAL, "HT-HP-07", "NORMAL'e döndü");
    check(p.attempts == 1U, "HT-HP-16", "deneme sayısı açılıştan beri korunur");

    memset(&p, 0, sizeof(p));
    (void)health_step(&p, &LIM, in(20000, 0, 700, 5, false));
    check(health_step(&p, &LIM, in(20499, 0, 900, 5, false)) == ACTION_WAIT, "HT-HP-09", "499 ms: WAIT");
    check(health_step(&p, &LIM, in(20500, 0, 900, 5, false)) == ACTION_STOP, "HT-HP-09", "500 ms: STOP");
    check(health_step(&p, &LIM, in(20600, 0, 0, 9, true)) == ACTION_STOP, "HT-HP-10", "FAULT kilidi");

    memset(&p, 0, sizeof(p));
    (void)health_step(&p, &LIM, in(30000, 0, 700, 1, false));
    check(health_step(&p, &LIM, in(30500, 0, 0, 2, true)) == ACTION_FEED, "HT-HP-17", "tam pencere sonunda başarı: FEED önce");
    check(health_step(&p, &LIM, in(31200, 0, 700, 2, false)) == ACTION_REQUEST, "HT-HP-18", "ikinci arıza: REQUEST");
    check(p.attempts == 2U, "HT-HP-18", "deneme 2");
    check(health_step(&p, &LIM, in(31300, 0, 600, 3, true)) == ACTION_FEED, "HT-HP-19", "ilerleme 600 dahil: FEED");
    check(health_step(&p, &LIM, in(32000, 0, 700, 3, false)) == ACTION_STOP, "HT-HP-11", "bütçe 2 bitti: STOP");

    memset(&p, 0, sizeof(p));
    (void)health_step(&p, &LIM, in(40000, 0, 700, 1, false));
    check(health_step(&p, &LIM, in(40300, 0, 0, 2, true)) == ACTION_FEED, "HT-HP-20", "300 ms'de başarı");

    memset(&p, 0, sizeof(p));
    HealthInput w = { 0x10U, 0xFFFFFFF0U, 0xFFFFFFF0U, 1U, false };
    check(health_step(&p, &LIM, w) == ACTION_FEED, "HT-HP-12", "sayaç sarması: yaş 32 ms");

    memset(&p, 0, sizeof(p));
    check(health_step(&p, &LIM_TX, in(50000, 0, 4999, 1, false)) == ACTION_FEED, "HT-HP-13", "TX 4999: FEED");
    check(health_step(&p, &LIM_TX, in(50000, 0, 5000, 1, false)) == ACTION_FEED, "HT-HP-13", "TX 5000 dahil: FEED");
    check(health_step(&p, &LIM_TX, in(50000, 0, 5001, 1, false)) == ACTION_REQUEST, "HT-HP-13", "TX 5001: REQUEST");
    memset(&p, 0, sizeof(p));
    check(health_step(&p, &LIM_TX, in(50000, 601, 0, 1, false)) == ACTION_REQUEST, "HT-HP-14", "TX kalp atışı 601: REQUEST");
    printf("PASS health HT-HP-01..20\n");
}

static void test_combine(void)
{
    const HealthClass cls[5] = { CLASS_CRITICAL, CLASS_CRITICAL, CLASS_CRITICAL, CLASS_DEGRADABLE, CLASS_OPTIONAL };
    HealthAction a[5] = { ACTION_FEED, ACTION_FEED, ACTION_FEED, ACTION_FEED, ACTION_FEED };
    HealthDecision d = health_combine(a, cls, 5);

    check(d.feed && !d.fault && (d.fault_task == 5U) && (d.request_mask == 0U) && (d.degraded_mask == 0U), "HT-HC-01", "hepsi FEED");
    a[1] = ACTION_STOP;
    d = health_combine(a, cls, 5);
    check(!d.feed && d.fault && (d.fault_task == 1U), "HT-HC-02", "kritik STOP");
    a[0] = ACTION_STOP;
    d = health_combine(a, cls, 5);
    check(d.fault_task == 0U, "HT-HC-03", "ilk FAULT olan");
    a[0] = ACTION_WAIT;
    a[1] = ACTION_FEED;
    d = health_combine(a, cls, 5);
    check(!d.feed && !d.fault, "HT-HC-04", "kritik WAIT: besleme yok");
    a[0] = ACTION_REQUEST;
    d = health_combine(a, cls, 5);
    check(!d.feed && (d.request_mask == 0x01U), "HT-HC-05", "kritik REQUEST: besleme yok, istek biti");
    a[0] = ACTION_FEED;
    a[3] = ACTION_STOP;
    d = health_combine(a, cls, 5);
    check(d.feed && !d.fault && (d.degraded_mask == 0x08U), "HT-HC-06", "DEGRADE STOP: besleme var, bozulmuş");
    a[3] = ACTION_FEED;
    a[4] = ACTION_REQUEST;
    d = health_combine(a, cls, 5);
    check(d.feed && (d.request_mask == 0x10U), "HT-HC-07", "OPSİYONEL REQUEST: besleme var");
    a[4] = ACTION_STOP;
    d = health_combine(a, cls, 5);
    check(d.feed && !d.fault && (d.degraded_mask == 0x10U), "HT-HC-08", "OPSİYONEL STOP: besleme var");
    printf("PASS health HT-HC-01..08\n");
}

static LinkAction lstep(LinkPolicy *p, uint32_t now, uint32_t tx_done, uint32_t rx, uint8_t pend, uint8_t ready)
{
    LinkInput i = { now, tx_done, rx, pend, ready };
    return link_policy_step(p, &i);
}

static void test_link(void)
{
    LinkPolicy p;

    link_policy_init(&p);
    check(lstep(&p, 300, 0, 300, 1, 1) == LA_NONE, "HT-LP-01", "TX 300: yok");
    check((lstep(&p, 301, 0, 301, 1, 1) == LA_ENTER_SAFE) && (p.cause == LC_TX), "HT-LP-01", "TX 301: SAFE");
    link_policy_init(&p);
    check(lstep(&p, 900, 0, 900, 0, 1) == LA_NONE, "HT-LP-01", "gönderilecek yokken eski tamamlanma SAFE değil");

    link_policy_init(&p);
    check(lstep(&p, 500, 500, 0, 1, 1) == LA_NONE, "HT-LP-02", "RX 500: yok");
    check((lstep(&p, 501, 501, 0, 1, 1) == LA_ENTER_SAFE) && (p.cause == LC_RX), "HT-LP-02", "RX 501: SAFE");

    link_policy_init(&p);
    check(lstep(&p, 2000, 0, 0, 1, 0) == LA_NONE, "HT-LP-03", "READY değilken SAFE yok");

    link_policy_init(&p);
    check(lstep(&p, 1000, 600, 1000, 1, 1) == LA_ENTER_SAFE, "HT-LP-04", "SAFE 1000");
    check(lstep(&p, 1100, 1100, 1100, 1, 1) == LA_NONE, "HT-LP-04", "neden kalktı: kararlılık başladı");
    check(lstep(&p, 1299, 1299, 1299, 1, 1) == LA_NONE, "HT-LP-04", "199 ms: bekle");
    check(lstep(&p, 1300, 1300, 1300, 1, 1) == LA_SYNC, "HT-LP-04", "200 ms kararlı, SAFE 300 ms: SYNC (S12)");

    link_policy_init(&p);
    (void)lstep(&p, 1000, 600, 1000, 1, 1);
    (void)lstep(&p, 1300, 1300, 1300, 1, 1);
    check(lstep(&p, 1500, 1500, 1500, 1, 1) == LA_SYNC, "HT-LP-05", "SAFE tam 500 ms: SYNC (S12)");
    link_policy_init(&p);
    (void)lstep(&p, 1000, 600, 1000, 1, 1);
    (void)lstep(&p, 1400, 1400, 1400, 1, 1);
    check(lstep(&p, 1600, 1600, 1600, 1, 1) == LA_SYNC, "HT-LP-05", "SAFE 600 ms: SYNC_REQ(LINK)");

    link_policy_init(&p);
    (void)lstep(&p, 501, 501, 0, 1, 1);
    (void)lstep(&p, 600, 600, 600, 1, 1);
    check(lstep(&p, 650, 650, 0, 1, 1) == LA_NONE, "HT-LP-06", "neden geri geldi: kararlılık sıfır");
    (void)lstep(&p, 700, 700, 700, 1, 1);
    check(lstep(&p, 899, 899, 899, 1, 1) == LA_NONE, "HT-LP-06", "kararlılık yeniden sayılıyor");
    check(lstep(&p, 900, 900, 900, 1, 1) == LA_SYNC, "HT-LP-06", "PC sessizliği vardı: kısa SAFE'te de SYNC");
    printf("PASS link HT-LP-01..06\n");
}

/* A17: 1 s pencereler; ctrl kaçanı, IDLE payı düşük pencereler, SAFE ve STARVATION */
static void test_starve(void)
{
    StarvePolicy p;
    memset(&p, 0, sizeof(p));
    StarveDecision d = starve_step(&p, 1000, 40, 2);
    check(!d.ctrl_stall && !d.safe && !d.fault, "HT-SV-01", "kaçan 2: ilerliyor; 1 düşük pencere");
    d = starve_step(&p, 2000, 40, 3);
    check(d.ctrl_stall && !d.safe, "HT-SV-01", "kaçan 3: ilerlemiyor");
    d = starve_step(&p, 3000, 49, 0);
    check(d.safe && !d.fault && (p.safe_since == 3000U), "HT-SV-02", "3 ardışık düşük pencere: SAFE");
    d = starve_step(&p, 4000, 50, 0);
    check(!d.safe && (p.low == 0U), "HT-SV-02", "IDLE binde 50: iyi pencere, SAFE kalkar");
    for (uint32_t t = 5000U; t <= 7000U; t += 1000U)
    {
        d = starve_step(&p, t, 10, 0);
    }
    check(d.safe && (p.safe_since == 7000U), "HT-SV-03", "yeniden SAFE 7000");
    d = starve_step(&p, 16999, 10, 0);
    check(d.safe && !d.fault, "HT-SV-03", "SAFE 9999 ms: FAULT yok");
    d = starve_step(&p, 17000, 10, 0);
    check(d.fault, "HT-SV-03", "SAFE 10 s: STARVATION");
    d = starve_step(&p, 18000, 900, 0);
    check(d.fault && d.safe, "HT-SV-03", "FAULT kilit: IDLE dönse de kalkmaz");
    printf("PASS starve HT-SV-01..03\n");
}

/* HT-SV-04 (H-113): supervisor turu product.c supervisor_task ile aynı sırada modellenir (100 ms tur, 1 s pencere).
   ctrl takılır; 700'deki turda toparlanma istenir; ctrl 710'da döner ve takılma boyunca kaçan 64 periyot tek seferde
   eklenir; 800'de politika NORMAL. 3600'den önce gerçek 3 kaçan periyot. use_base 0 eski akış (taban yalnız pencere
   sonunda), 1 starve_miss_base. Dönüş: ctrl NORMAL'ken ctrl_stall veren pencere sayısı; ilki first'e. */
static int stall_windows(int use_base, uint32_t *first)
{
    StarvePolicy sp;
    memset(&sp, 0, sizeof(sp));
    uint32_t misses = 0U;
    uint32_t base = 0U;
    uint32_t sv_at = 0U;
    HealthState st = HEALTH_NORMAL;
    int n = 0;

    *first = 0U;
    for (uint32_t now = 100U; now <= 5000U; now += 100U)
    {
        if (now == 800U)
        {
            misses += 64U;                      // ctrl 710'da döndü: ~650 ms'lik aralık tek seferde (ts_tick)
        }
        if (now == 3600U)
        {
            misses += 3U;                       // gerçek kaçan periyotlar
        }
        HealthState before = st;
        if ((now - sv_at) >= SV_WIN_MS)
        {
            StarveDecision d = starve_step(&sp, now, 900U, misses - base);
            sv_at = now;
            base = misses;
            if (d.ctrl_stall && (before == HEALTH_NORMAL))
            {
                ++n;                            // product.c: progress_at eskitilir, toparlanma istenir
                *first = (*first == 0U) ? now : *first;
            }
        }
        if (now == 700U)
        {
            st = HEALTH_RECOVERING;             // health_step: toparlanma isteği
        }
        else if (now == 800U)
        {
            st = HEALTH_NORMAL;                 // onay + taze ilerleme
        }
        if (use_base != 0)
        {
            base = starve_miss_base(base, misses, before, st);
        }
    }
    return n;
}

static void test_starve_base(void)
{
    uint32_t first = 0U;
    check((stall_windows(0, &first) == 2) && (first == 1000U), "HT-SV-04", "eski akış: toparlanmadan sonra gereksiz ikinci istek (hata üretildi)");
    check((stall_windows(1, &first) == 1) && (first == 4000U), "HT-SV-04", "taban: geriye dönük kaçanlar sayılmaz, gerçek 3 kaçan yakalanır");
    check(starve_miss_base(5U, 70U, HEALTH_NORMAL, HEALTH_NORMAL) == 5U, "HT-SV-04", "NORMAL'de taban sabit");
    check(starve_miss_base(5U, 70U, HEALTH_FAULT, HEALTH_FAULT) == 70U, "HT-SV-04", "FAULT'ta taban izler");
    printf("PASS starve HT-SV-04\n");
}

/* ---------- kayıt yeniden oynatma: satır "fn ..." ---------- */
static unsigned replay(const char *in_path, const char *out_path)
{
    FILE *f = fopen(in_path, "r");
    FILE *o = fopen(out_path, "w");
    unsigned n = 0U;
    int fn;

    check((f != NULL) && (o != NULL), "HT-HP-21", "kayıt dosyası");
    while (fscanf(f, "%d", &fn) == 1)
    {
        if (fn == 1)                            // health_step: lim(4) p(4) in(5)
        {
            unsigned v[13];
            for (int i = 0; i < 13; ++i)
            {
                check(fscanf(f, "%u", &v[i]) == 1, "HT-HP-21", "satır");
            }
            HealthLimits lim = { v[0], v[1], v[2], v[3] };
            HealthPolicy p = { (uint8_t)v[4], v[5], v[6], v[7] };
            HealthInput i = { v[8], v[9], v[10], v[11], v[12] != 0U };
            HealthAction a = health_step(&p, &lim, i);
            fprintf(o, "1 %d %u %lu %lu %lu\n", (int)a, p.state, (unsigned long)p.requested_at, (unsigned long)p.baseline_done,
                    (unsigned long)p.attempts);
        }
        else if (fn == 2)                       // health_combine: n, act[n], cls[n]
        {
            unsigned cnt;
            HealthAction act[8];
            HealthClass cls[8];
            check((fscanf(f, "%u", &cnt) == 1) && (cnt <= 8U), "HT-HP-21", "n");
            for (unsigned i = 0; i < cnt; ++i)
            {
                unsigned x;
                check(fscanf(f, "%u", &x) == 1, "HT-HP-21", "act");
                act[i] = (HealthAction)x;
            }
            for (unsigned i = 0; i < cnt; ++i)
            {
                unsigned x;
                check(fscanf(f, "%u", &x) == 1, "HT-HP-21", "cls");
                cls[i] = (HealthClass)x;
            }
            HealthDecision d = health_combine(act, cls, cnt);
            fprintf(o, "2 %d %d %u %u %u\n", d.feed ? 1 : 0, d.fault ? 1 : 0, d.fault_task, d.request_mask, d.degraded_mask);
        }
        else if (fn == 3)                       // link_policy_step: p(6) in(5)
        {
            unsigned v[11];
            for (int i = 0; i < 11; ++i)
            {
                check(fscanf(f, "%u", &v[i]) == 1, "HT-HP-21", "satır");
            }
            LinkPolicy p = { (uint8_t)v[0], (uint8_t)v[1], (uint8_t)v[2], v[3], v[4], v[5] };
            LinkInput i = { v[6], v[7], v[8], (uint8_t)v[9], (uint8_t)v[10] };
            LinkAction a = link_policy_step(&p, &i);
            fprintf(o, "3 %d %u %u %u %lu %lu %lu\n", (int)a, p.safe, p.cause, p.stable, (unsigned long)p.safe_since,
                    (unsigned long)p.stable_since, (unsigned long)p.safe_count);
        }
        else
        {
            check(0, "HT-HP-21", "bilinmeyen çağrı");
        }
        ++n;
    }
    fclose(f);
    fclose(o);
    return n;
}

int main(int argc, char **argv)
{
    test_step();
    test_combine();
    test_link();
    test_starve();
    test_starve_base();
    unsigned unit = checks;
    unsigned n = 0U;
    if (argc == 3)
    {
        n = replay(argv[1], argv[2]);
    }
    printf("PASS health_test (%u kontrol, %u kayıtlı çağrı yeniden oynatıldı)\n", unit, n);
    return 0;
}
