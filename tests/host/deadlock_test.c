/* A-10 kilitlenme host testi: App/Src/{deadlock,planner,reserve,world,depot_map}.c.
   1) Elle kurulan bekleme kayıtları ve dünyalarda HT-DL-01..11, HT-DL-13 (kurtarma isteği, K-24).
   2) Sayfanın depo modelinin kaydettiği çağrıları yeniden oynatır, sonuçları yazar (HT-DL-12: test_dl_js.js aynı
      satırları JS eşinden üretir ve karşılaştırır).
   Kullanım: deadlock_test [<dl_calls.txt> <dl_c_out.txt>] */
#include "deadlock.h"

#include "reserve.h"
#include "world_fix.h"

#include <stdlib.h>

static World w;
static Deadlock dl;
static DlInfo info[W_ROBOTS + 1U];
static DlOut out;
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

static void reset(uint8_t prevent)
{
    world_init(&w);
    deadlock_init(&dl, prevent);
    memset(info, 0, sizeof(info));
    memset(&out, 0, sizeof(out));
}

/* a ↔ b iki robotluk döngü, ikisi de t anından beri BUSY. */
static void pair(uint8_t a, uint8_t b, uint32_t t)
{
    deadlock_note(&dl, a, GC_BUSY, b, t);
    deadlock_note(&dl, b, GC_BUSY, a, t);
}

static Cycle one(uint8_t a, uint8_t b)
{
    Cycle c;

    memset(&c, 0, sizeof(c));
    c.n = 2U;
    c.m[0] = a;
    c.m[1] = b;
    return c;
}

/* Döngü {a, b} çözülür; ilk kararın robotu ve türü döner. */
static const DlAct *solve(uint8_t a, uint8_t b, uint32_t now)
{
    Cycle c = one(a, b);

    memset(&out, 0, sizeof(out));
    (void)deadlock_is_new(&dl, &c, now);
    (void)deadlock_resolve(&dl, &w, &c, info, now, &out);
    return (out.n > 0U) ? &out.act[0] : NULL;
}

static void test_find(void)
{
    Cycle c[DL_CYCLE_MAX];

    /* HT-DL-01 bekleme kaydı */
    reset(1);
    deadlock_note(&dl, 1, GC_BUSY, 2, 100);
    check((dl.wait[1].gc == GC_BUSY) && (dl.wait[1].owner == 2U) && (dl.wait[1].since == 100U), "HT-DL-01", "BUSY başlar");
    deadlock_note(&dl, 1, GC_BUSY, 3, 300);
    check((dl.wait[1].owner == 3U) && (dl.wait[1].since == 100U), "HT-DL-01", "sahip değişti, süre sürer");
    deadlock_note(&dl, 1, GC_CLOSED, 0, 400);
    check((dl.wait[1].gc == GC_CLOSED) && (dl.wait[1].owner == 0U) && (dl.wait[1].since == 400U), "HT-DL-01",
          "neden değişti: süre yeniden");
    deadlock_note(&dl, 1, GC_BUSY, 2, 500);
    check(dl.wait[1].since == 500U, "HT-DL-01", "yeniden BUSY: süre yeniden");
    deadlock_note(&dl, 1, GC_OK, 0, 600);
    check((dl.wait[1].gc == 0U) && (dl.wait[1].owner == 0U), "HT-DL-01", "GRANT: bekleme silindi");
    deadlock_note(&dl, 1, GC_BUSY, 2, 700);
    deadlock_note(&dl, 1, GC_NONE, 0, 800);
    check(dl.wait[1].gc == 0U, "HT-DL-01", "istenecek yok: bekleme silindi");
    deadlock_note(&dl, 0, GC_BUSY, 2, 800);
    deadlock_note(&dl, 9, GC_BUSY, 2, 800);
    check(dl.wait[0].gc == 0U, "HT-DL-01", "aralık dışı robot yok sayılır");

    /* HT-DL-02 eşik */
    reset(1);
    pair(1, 2, 0);
    check(deadlock_find(&dl, &w, 500, c) == 0U, "HT-DL-02", "500 ms: ok yok");
    check((deadlock_find(&dl, &w, 501, c) == 1U) && (c[0].n == 2U) && (c[0].m[0] == 1U) && (c[0].m[1] == 2U), "HT-DL-02",
          "501 ms: {1, 2}");

    /* HT-DL-03 4'lü döngü ve kuyruk */
    reset(1);
    deadlock_note(&dl, 3, GC_BUSY, 4, 0);
    deadlock_note(&dl, 1, GC_BUSY, 2, 0);
    deadlock_note(&dl, 4, GC_BUSY, 1, 0);
    deadlock_note(&dl, 2, GC_BUSY, 3, 0);
    deadlock_note(&dl, 5, GC_BUSY, 1, 0);
    check((deadlock_find(&dl, &w, 600, c) == 1U) && (c[0].n == 4U) && (c[0].m[0] == 1U) && (c[0].m[3] == 4U), "HT-DL-03",
          "tek döngü {1, 2, 3, 4}, kuyruktaki 5 yok");

    /* HT-DL-04 iki ayrık döngü */
    reset(1);
    pair(1, 2, 0);
    deadlock_note(&dl, 3, GC_BUSY, 4, 0);
    deadlock_note(&dl, 4, GC_BUSY, 5, 0);
    deadlock_note(&dl, 5, GC_BUSY, 3, 0);
    check((deadlock_find(&dl, &w, 600, c) == 2U) && (c[0].n == 2U) && (c[1].n == 3U) && (c[1].m[0] == 3U), "HT-DL-04",
          "{1, 2} ve {3, 4, 5} aynı turda");

    /* HT-DL-05 aynı döngü bir kez */
    reset(1);
    Cycle k = one(1, 2);
    check(deadlock_is_new(&dl, &k, 600) == 1, "HT-DL-05", "ilk görülüş yeni");
    for (uint32_t t = 700; t <= 1000; t += 100U)
    {
        check(deadlock_is_new(&dl, &k, t) == 0, "HT-DL-05", "100 ms sonra aynı döngü yeni değil");
    }
    check(dl.deadlocks == 1U, "HT-DL-05", "deadlocks 1");
    check((deadlock_is_new(&dl, &k, 1601) == 1) && (dl.deadlocks == 2U), "HT-DL-05", "601 ms görülmedi: yeniden sayılır");
    printf("PASS deadlock HT-DL-01..05 (bekleme, eşik, döngüler, bir kez sayma)\n");
}

/* İki robot koridor şeritlerinde, hedefsiz (yalnız PULL_OVER mümkün): ilk karar aday sırasını gösterir. */
static void two_on_lanes(void)
{
    reset(1);
    fx_lane(&w, 1, 0, 0);                               // A0→A1
    fx_lane(&w, 2, 3, 0);                               // A3→A4
    w.robot[1].goal = NODE_NONE;
    w.robot[2].goal = NODE_NONE;
    pair(1, 2, 0);
}

static void test_order(void)
{
    /* HT-DL-06 */
    const DlAct *a;

    two_on_lanes();
    a = solve(1, 2, 600);
    check((a != NULL) && (a->robot == 2U), "HT-DL-06", "eşitlikte büyük numara önce (R2)");
    two_on_lanes();
    info[2].yr_task = 1U;
    a = solve(1, 2, 600);
    check((a != NULL) && (a->robot == 1U), "HT-DL-06", "görevli YR en son");
    two_on_lanes();
    info[2].loaded = 1U;
    a = solve(1, 2, 600);
    check((a != NULL) && (a->robot == 1U), "HT-DL-06", "yüksüz önce");
    two_on_lanes();
    info[2].prio = 1U;
    a = solve(1, 2, 600);
    check((a != NULL) && (a->robot == 1U), "HT-DL-06", "düşük öncelik önce");
    two_on_lanes();
    dl.wait[1].since = 50U;                             // R1 daha yeni bekliyor
    a = solve(1, 2, 600);
    check((a != NULL) && (a->robot == 1U), "HT-DL-06", "beklemesi yeni önce");
    printf("PASS deadlock HT-DL-06 (aday sırası)\n");
}

static void test_resolve(void)
{
    const DlAct *a;

    /* HT-DL-07 BACKOFF (önleme kapalı kurgu: R1 Z1'de, R2 Z2'de) */
    reset(0);
    fx_lane(&w, 1, MAP_Z1, 0);                          // A2→B2
    fx_route(&w, 1, 2, (const uint8_t[]){ C2, C1 });
    fx_lane(&w, 2, MAP_Z2, 1);                          // C2→B2
    fx_route(&w, 2, 2, (const uint8_t[]){ A2, A1 });
    w.rs[MAP_B2] = RS_RESERVED;                         // B2 R1'de (parça parça alındı)
    w.ro[MAP_B2] = 1U;
    pair(1, 2, 0);
    a = solve(1, 2, 600);
    const WRobot *R2 = &w.robot[2];
    int no_b2 = 1;
    for (uint8_t i = 0; i < R2->n_route; ++i)
    {
        no_b2 = no_b2 && (R2->route[i] != B2);
    }
    check((a != NULL) && (a->kind == DLA_BACKOFF) && (a->robot == 2U) && (a->a == MAP_Z2) && (a->b == 1U), "HT-DL-07",
          "R2 (büyük numara) dar geçitte: BACKOFF");
    check((R2->from == C2) && (R2->dir == 0U) && (R2->n_route > 0U) && no_b2 && (R2->goal == A1), "HT-DL-07",
          "girdiği uç C2, yön döndü, rota B2'siz");
    check((dl.wait[2].gc == 0U) && (dl.resolved == 1U), "HT-DL-07", "bekleme silindi, çözüldü");

    /* HT-DL-08 DETOUR */
    reset(1);
    fx_lane(&w, 1, 0, 0);                               // A0→A1, hedef A2
    fx_route(&w, 1, 1, (const uint8_t[]){ A2 });
    fx_lane(&w, 2, 1, 0);                               // A1→A2 R2'de
    pair(1, 2, 0);
    info[2].yr_task = 1U;                               // R1 ilk aday
    a = solve(1, 2, 600);
    check((a != NULL) && (a->kind == DLA_DETOUR) && (a->robot == 1U) && (w.robot[1].route[0] == A0), "HT-DL-08",
          "A1→A2 hariç: A1'den A0'a dönen rota");

    reset(1);
    fx_lane(&w, 1, 0, 0);
    fx_route(&w, 1, 1, (const uint8_t[]){ A2 });
    fx_lane(&w, 2, 1, 0);
    w.rs[A1] = RS_OCCUPIED;                             // önündeki kutu R3'te
    w.ro[A1] = 3U;
    pair(1, 2, 0);
    info[2].yr_task = 1U;
    a = solve(1, 2, 600);
    check((a != NULL) && (a->kind == DLA_PULL_OVER) && (a->robot == 1U), "HT-DL-08", "önündeki kutu başkasında: DETOUR yok");

    reset(1);
    fx_lane(&w, 1, 0, 0);
    fx_route(&w, 1, 1, (const uint8_t[]){ A2 });
    fx_lane(&w, 2, 1, 0);
    w.rs[map_lane(0, 1)] = RS_OCCUPIED;                 // A1→A0 R4'te: yeni rotanın ilk adımı alınamaz
    w.ro[map_lane(0, 1)] = 4U;
    pair(1, 2, 0);
    info[2].yr_task = 1U;
    a = solve(1, 2, 600);
    check((a != NULL) && (a->kind == DLA_PULL_OVER) && (w.robot[1].n_route == 1U) && (w.robot[1].route[0] == A2), "HT-DL-08",
          "ilk adım alınamıyor: rota eski haline döndü, PULL_OVER");

    /* HT-DL-09 PULL_OVER ve bekletme */
    two_on_lanes();
    info[2].yr_task = 1U;
    a = solve(1, 2, 600);
    check((a != NULL) && (a->kind == DLA_PULL_OVER) && (a->robot == 1U) && (a->a == map_safe(0)), "HT-DL-09",
          "koridor şeridi: güvenlik şeridine");
    check(deadlock_held(&dl, 1, 1599) && !deadlock_held(&dl, 1, 1600), "HT-DL-09", "bekletme 999 ms 1, 1000 ms 0");

    two_on_lanes();
    info[2].yr_task = 1U;
    w.rs[map_safe(0)] = RS_OCCUPIED;
    w.ro[map_safe(0)] = 5U;
    a = solve(1, 2, 600);
    check((a != NULL) && (a->robot == 2U), "HT-DL-09", "güvenlik şeridi dolu: sıradaki aday (YR)");

    two_on_lanes();
    info[2].yr_task = 1U;
    fx_lane(&w, 1, 8, 1);                               // B0→A0 servis koridoru
    w.robot[1].goal = NODE_NONE;
    a = solve(1, 2, 600);
    check((a != NULL) && (a->robot == 2U), "HT-DL-09", "servis koridoru: sıradaki aday");

    /* HT-DL-10 çözümsüz */
    reset(1);
    fx_node(&w, 1, A1);
    fx_node(&w, 2, A3);
    w.robot[1].goal = NODE_NONE;
    w.robot[2].goal = NODE_NONE;
    pair(1, 2, 0);
    memset(&out, 0, sizeof(out));
    check(deadlock_step(&dl, &w, info, 600, &out) == 1U, "HT-DL-10", "döngü bulundu");
    check((dl.unresolved == 1U) && (out.n == 2U) && (out.act[0].kind == DLA_CYCLE) && (out.act[1].kind == DLA_UNRESOLVED),
          "HT-DL-10", "CYCLE + UNRESOLVED");
    memset(&out, 0, sizeof(out));
    (void)deadlock_step(&dl, &w, info, 700, &out);
    check((dl.unresolved == 1U) && (out.n == 0U) && (dl.deadlocks == 1U), "HT-DL-10", "100 ms sonra: yeniden sayılmaz");
    printf("PASS deadlock HT-DL-07..10 (BACKOFF, DETOUR, PULL_OVER, çözümsüz)\n");
}

static void test_yield(void)
{
    /* HT-DL-11 */
    reset(1);
    fx_lane(&w, 2, 1, 0);                               // R2 A1→A2'de bekliyor
    fx_route(&w, 2, 1, (const uint8_t[]){ A3 });
    deadlock_note(&dl, 2, GC_BUSY, 3, 0);
    deadlock_note(&dl, 7, GC_BUSY, 2, 0);               // YR1 R2'yi bekliyor
    info[7].yr_task = 1U;
    memset(&out, 0, sizeof(out));
    check(deadlock_yield(&dl, &w, info, 1000, &out) == 0U, "HT-DL-11", "1,0 s: yok");
    check((deadlock_yield(&dl, &w, info, 1001, &out) == 1U) && (out.act[0].kind == DLA_YIELD) && (out.act[0].robot == 2U) &&
          (out.act[0].a == 7U) && (out.act[0].b == map_safe(1)) && (dl.held[2] == 1U), "HT-DL-11", "görevli YR: R2 yol verir");

    reset(1);
    fx_lane(&w, 2, 8, 1);                               // servis koridoru
    fx_route(&w, 2, 1, (const uint8_t[]){ A1 });
    deadlock_note(&dl, 2, GC_BUSY, 3, 0);
    deadlock_note(&dl, 7, GC_BUSY, 2, 0);
    info[7].yr_task = 1U;
    memset(&out, 0, sizeof(out));
    check(deadlock_yield(&dl, &w, info, 1100, &out) == 1U, "HT-DL-11", "görevli YR için servis koridorunda da");

    reset(1);
    fx_lane(&w, 2, 1, 0);
    w.robot[2].goal = C0;                               // yolsuz: hedef var, rota yok
    w.robot[2].n_route = 0U;
    deadlock_note(&dl, 1, GC_BUSY, 2, 0);
    memset(&out, 0, sizeof(out));
    check(deadlock_yield(&dl, &w, info, 1100, &out) == 1U, "HT-DL-11", "taşıyıcıyı bekleten yolsuz robot yol verir");

    reset(1);
    fx_lane(&w, 2, 8, 1);
    w.robot[2].goal = C0;
    w.robot[2].n_route = 0U;
    deadlock_note(&dl, 1, GC_BUSY, 2, 0);
    memset(&out, 0, sizeof(out));
    check(deadlock_yield(&dl, &w, info, 1100, &out) == 0U, "HT-DL-11", "yolsuz robot servis koridorunda çekilmez");

    reset(1);
    fx_lane(&w, 2, 1, 0);
    fx_route(&w, 2, 1, (const uint8_t[]){ A3 });        // ilerliyor: beklemiyor, rotası var
    deadlock_note(&dl, 7, GC_BUSY, 2, 0);
    deadlock_note(&dl, 1, GC_BUSY, 2, 0);
    info[7].yr_task = 1U;
    memset(&out, 0, sizeof(out));
    check(deadlock_yield(&dl, &w, info, 1100, &out) == 0U, "HT-DL-11", "önündeki ilerliyor: yol verme yok");
    printf("PASS deadlock HT-DL-11 (yol verme)\n");
}

/* ---------- kayıt yeniden oynatma ---------- */
static int read_dl(FILE *f)
{
    int v[5];

    memset(&dl, 0, sizeof(dl));
    if (!fx_ints(f, v, 2))
    {
        return 0;
    }
    dl.prevent = (uint8_t)v[0];
    dl.resolve_off = (uint8_t)v[1];
    for (uint8_t r = 0; r <= W_ROBOTS; ++r)
    {
        if (!fx_ints(f, v, 5))
        {
            return 0;
        }
        dl.wait[r].gc = (uint8_t)v[0];
        dl.wait[r].owner = (uint8_t)v[1];
        dl.wait[r].since = (uint32_t)v[2];
        dl.held[r] = (uint8_t)v[3];
        dl.hold_until[r] = (uint32_t)v[4];
    }
    if (!fx_ints(f, v, 1) || (v[0] > (int)DL_SEEN_MAX))
    {
        return 0;
    }
    dl.n_seen = (uint8_t)v[0];
    for (uint8_t i = 0; i < dl.n_seen; ++i)
    {
        DlSeen *s = &dl.seen[i];

        if (!fx_ints(f, v, 1) || (v[0] > (int)W_ROBOTS))
        {
            return 0;
        }
        s->c.n = (uint8_t)v[0];
        if (!fx_bytes(f, s->c.m, s->c.n) || !fx_ints(f, v, 4))
        {
            return 0;
        }
        s->first = (uint32_t)v[0];
        s->last = (uint32_t)v[1];
        s->unres = (uint8_t)v[2];
        s->rescue = (uint8_t)v[3];
    }
    if (!fx_ints(f, v, 5))
    {
        return 0;
    }
    dl.deadlocks = (uint32_t)v[0];
    dl.resolved = (uint32_t)v[1];
    dl.unresolved = (uint32_t)v[2];
    dl.yields = (uint32_t)v[3];
    dl.rescues = (uint32_t)v[4];
    for (uint8_t r = 0; r <= W_ROBOTS; ++r)
    {
        if (!fx_ints(f, v, 4))
        {
            return 0;
        }
        info[r].loaded = (uint8_t)v[0];
        info[r].prio = (uint8_t)v[1];
        info[r].yr_task = (uint8_t)v[2];
        info[r].rescue = (uint8_t)v[3];
    }
    return 1;
}

static void dump(FILE *o, int fn, int ret)
{
    fprintf(o, "%d %d | %u %u :", fn, ret, out.n, out.lost);
    for (uint8_t i = 0; i < out.n; ++i)
    {
        fprintf(o, " %u %u %u %u", out.act[i].kind, out.act[i].robot, out.act[i].a, out.act[i].b);
    }
    fprintf(o, " | %u %u", dl.prevent, dl.resolve_off);
    for (uint8_t r = 0; r <= W_ROBOTS; ++r)
    {
        fprintf(o, " %u %u %lu %u %lu", dl.wait[r].gc, dl.wait[r].owner, (unsigned long)dl.wait[r].since, dl.held[r],
                (unsigned long)dl.hold_until[r]);
    }
    fprintf(o, " %u", dl.n_seen);
    for (uint8_t i = 0; i < dl.n_seen; ++i)
    {
        fprintf(o, " %u", dl.seen[i].c.n);
        for (uint8_t k = 0; k < dl.seen[i].c.n; ++k)
        {
            fprintf(o, " %u", dl.seen[i].c.m[k]);
        }
        fprintf(o, " %lu %lu %u %u", (unsigned long)dl.seen[i].first, (unsigned long)dl.seen[i].last, dl.seen[i].unres,
                dl.seen[i].rescue);
    }
    fprintf(o, " %lu %lu %lu %lu %lu", (unsigned long)dl.deadlocks, (unsigned long)dl.resolved, (unsigned long)dl.unresolved,
            (unsigned long)dl.yields, (unsigned long)dl.rescues);
    fx_dump_robots(o, &w);
    fprintf(o, "\n");
}

static unsigned replay(const char *in_path, const char *out_path)
{
    FILE *f = fopen(in_path, "r");
    FILE *o = fopen(out_path, "w");
    unsigned n = 0U;
    int a[6];

    check((f != NULL) && (o != NULL), "HT-DL-12", "kayıt dosyası açılmadı");
    while (fx_ints(f, a, 6))
    {
        check(fx_read_world(f, &w) && read_dl(f), "HT-DL-12", "kayıt satırı bozuk");
        memset(&out, 0, sizeof(out));
        int ret = 0;
        if (a[0] == 1)
        {
            deadlock_note(&dl, (uint8_t)a[1], (uint8_t)a[2], (uint8_t)a[3], (uint32_t)a[4]);
        }
        else if (a[0] == 2)
        {
            ret = deadlock_step(&dl, &w, info, (uint32_t)a[1], &out);
        }
        else
        {
            check(0, "HT-DL-12", "bilinmeyen çağrı");
        }
        dump(o, a[0], ret);
        ++n;
    }
    fclose(f);
    fclose(o);
    return n;
}

/* HT-DL-13 (K-24): kurtarma isteği. {R1, R2} iki koridor şeridinde (rotalı: yol verme konusu değil), kartın çözümü kapalı.
   Döngü 600 ms'de bulunur; 10 s dolmadan istek yok, 10,6 s'de tek DLA_RESCUE: kurban yüksüz R1 (R2 yüklü), b vinç noktası
   (şeridi girdiği kutu A0); aynı döngü için ikinci istek yok; çözüm kapalıyken BACKOFF / DETOUR / PULL_OVER yok.
   Kurtarılan robot (info.rescue) çözüm adayı değil: sıradaki aday seçilir. */
static void test_rescue(void)
{
    static const uint8_t r1[2] = { 1U, 2U };            // A1 → A2
    static const uint8_t r2[1] = { 4U };                // A4
    uint32_t first = 0U;
    uint8_t got = 0U;
    uint8_t v = 0U;
    uint8_t x = 0xFFU;
    uint8_t other = 0U;

    reset(1);
    dl.resolve_off = 1U;
    fx_lane(&w, 1, 0, 0);                               // A0→A1, vinç noktası A0
    fx_lane(&w, 2, 3, 0);                               // A3→A4, vinç noktası A3
    fx_route(&w, 1, 2, r1);
    fx_route(&w, 2, 1, r2);
    info[2].loaded = 1U;
    pair(1, 2, 0);
    for (uint32_t t = 100U; t <= 12000U; t += 100U)
    {
        memset(&out, 0, sizeof(out));
        (void)deadlock_step(&dl, &w, info, t, &out);
        for (uint8_t i = 0; i < out.n; ++i)
        {
            if (out.act[i].kind == DLA_RESCUE)
            {
                ++got;
                v = out.act[i].robot;
                x = out.act[i].b;
                first = (first == 0U) ? t : first;
            }
            else if ((out.act[i].kind == DLA_BACKOFF) || (out.act[i].kind == DLA_DETOUR) || (out.act[i].kind == DLA_PULL_OVER))
            {
                ++other;
            }
        }
    }
    check(first == 10600U, "HT-DL-13", "istek döngü bulunduktan 10 s sonra (10,6 s)");
    check(got == 1U, "HT-DL-13", "aynı döngü için tek istek");
    check((v == 1U) && (x == 0U), "HT-DL-13", "kurban yüksüz R1, vinç noktası A0");
    check(other == 0U, "HT-DL-13", "çözüm kapalı: kartın kendi kararı yok");
    check(dl.rescues == 1U, "HT-DL-13", "rescues sayacı");

    reset(1);
    fx_lane(&w, 1, 0, 0);
    fx_lane(&w, 2, 3, 0);
    w.robot[1].goal = NODE_NONE;
    w.robot[2].goal = NODE_NONE;
    pair(1, 2, 0);
    info[2].rescue = 1U;                                // R2 kurtarılıyor: eşitlikte önce gelirdi
    const DlAct *a = solve(1, 2, 600);
    check((a != NULL) && (a->robot == 1U), "HT-DL-13", "kurtarılan robot aday değil (R1 çekilir)");
    printf("PASS deadlock HT-DL-13 (10 s çözülmeyen döngüde tek kurtarma isteği, kurban, vinç noktası)\n");
}

int main(int argc, char **argv)
{
    test_find();
    test_order();
    test_resolve();
    test_yield();
    test_rescue();
    unsigned unit = checks;
    unsigned n = 0U;
    if (argc == 3)
    {
        n = replay(argv[1], argv[2]);
    }
    printf("PASS deadlock_test (%u kontrol, %u kayıtlı çağrı yeniden oynatıldı)\n", unit, n);
    return 0;
}
