/* A-15 deprem tepkisi + A-08 planlayıcı taslağı host testi: App/Src/{depot_map,planner,quake_ctrl}.c.
   1) Elle kurulan dünyalarda birim testleri (HT-PL-01, HT-QC-01..10, HT-QC-12 kurtarma).
   2) Sayfadaki depo modelinin kaydettiği karar çağrılarını yeniden oynatır, her çağrının sonucunu yazar (HT-QC-11:
      test_qc_js.js aynı satırları JS eşinden üretir ve karşılaştırır).
   Kullanım: qc_test <qc_calls.txt> <qc_c_out.txt> */
#include "quake_ctrl.h"
#include "planner.h"

#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static World w;
static QcState s;
static QcOut out;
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

/* Boş depo: taşıyıcılar parkta (P1..P6), YR'ler üste; hiçbirinin hedefi yok. */
static void world_reset(void)
{
    memset(&w, 0, sizeof(w));
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        WRobot *R = &w.robot[r];

        R->carrier = (uint8_t)(r <= 6U);
        R->home = (uint8_t)(12U + r);           // P1..P6 = 13..18, BK1 = 19, BK2 = 20
        R->from = R->home;
        R->edge = NODE_NONE;
        R->goal = NODE_NONE;
        w.rs[R->home] = RS_OCCUPIED;
        w.ro[R->home] = r;
    }
    qc_init(&s);
    memset(&out, 0, sizeof(out));
}

/* Robotu kutudan kaldırıp n kutusuna koyar (yuvayı boşaltır). */
static void put_box(uint8_t r, uint8_t n)
{
    WRobot *R = &w.robot[r];

    w.rs[R->from] = RS_FREE;
    w.ro[R->from] = 0U;
    R->from = n;
    R->edge = NODE_NONE;
    w.rs[n] = RS_OCCUPIED;
    w.ro[n] = r;
}

/* Robotu e kenarının d yönlü şeridine koyar; karar düğümü şeridin sonu. */
static void put_lane(uint8_t r, uint8_t e, uint8_t d)
{
    WRobot *R = &w.robot[r];
    uint8_t lane = map_lane(e, d);

    w.rs[R->from] = RS_FREE;
    w.ro[R->from] = 0U;
    R->edge = e;
    R->dir = d;
    R->from = (d == 0U) ? map_edges[e].b : map_edges[e].a;
    w.rs[lane] = RS_OCCUPIED;
    w.ro[lane] = r;
}

/* Hedefe planlanmış rota verir. */
static void give_route(uint8_t r, uint8_t goal)
{
    WRobot *R = &w.robot[r];
    Route rt;

    R->goal = goal;
    R->n_route = 0U;
    if (R->from == goal)
    {
        return;
    }
    assert(planner_route(&w, r, R->from, goal, NULL, 0U, &rt));
    for (uint8_t i = 1; i < rt.n; ++i)
    {
        R->route[R->n_route++] = rt.node[i];
    }
}

static int route_has(uint8_t r, uint8_t n)
{
    for (uint8_t i = 0; i < w.robot[r].n_route; ++i)
    {
        if (w.robot[r].route[i] == n)
        {
            return 1;
        }
    }
    return 0;
}

static int count_act(uint8_t kind, uint8_t robot)
{
    int n = 0;

    for (uint8_t i = 0; i < out.n; ++i)
    {
        n += (out.act[i].kind == kind) && ((robot == 0xFFU) || (out.act[i].robot == robot));
    }
    return n;
}

static const QcAct *find_act(uint8_t kind)
{
    for (uint8_t i = 0; i < out.n; ++i)
    {
        if (out.act[i].kind == kind)
        {
            return &out.act[i];
        }
    }
    return NULL;
}

static int same_path(const Route *rt, const uint8_t *p, uint8_t n)
{
    return (rt->n == n) && (memcmp(rt->node, p, n) == 0);
}

static void test_planner(void)
{
    Route rt;
    static const uint8_t zone[] = { 0, 1, 2, 6, 10, 11, 12 };
    static const uint8_t top[] = { 0, 1, 2, 3, 4, 7, 12 };
    static const uint8_t left[] = { 0, 5, 8, 9, 10, 11, 12 };

    world_reset();
    check(planner_route(&w, 1, 0, 12, NULL, 0, &rt) && same_path(&rt, zone, 7) && (rt.cost == 424U), "HT-PL-01",
          "A0 -> C4 dar bölgeden (istasyon cezası yok), 424");
    w.closed[map_lane(MAP_Z1, 0)] = 1U;
    w.closed[MAP_B2] = 1U;
    w.closed[map_lane(MAP_Z2, 0)] = 1U;
    check(planner_route(&w, 1, 0, 12, NULL, 0, &rt) && same_path(&rt, top, 7) && (rt.cost == 489U), "HT-PL-01",
          "bölge kapalı: T1 üzerinden, 489");
    world_reset();
    w.edge_obs[MAP_Z1] = 1U;
    check(planner_route(&w, 1, 0, 12, NULL, 0, &rt) && !same_path(&rt, zone, 7), "HT-PL-01", "engelli kenar kullanılmaz");
    world_reset();
    w.rs[map_lane(1, 0)] = RS_OCCUPIED;
    w.ro[map_lane(1, 0)] = 5U;
    check(planner_route(&w, 1, 0, 12, NULL, 0, &rt) && same_path(&rt, left, 7) && (rt.cost == 506U), "HT-PL-01",
          "dolu şerit ×3: sol koridor, 506");
    world_reset();
    check(planner_route(&w, 1, 13, 12, NULL, 0, &rt) && (rt.node[1] == 1U), "HT-PL-01", "taşıyıcı parktan çıkar");
    check(!planner_route(&w, 7, 5, 17, NULL, 0, &rt), "HT-PL-01", "YR parka giremez");
    check(!planner_route(&w, 1, 5, 19, NULL, 0, &rt), "HT-PL-01", "taşıyıcı üsse giremez");
    check(!planner_route(&w, 8, 5, 19, NULL, 0, &rt), "HT-PL-01", "YR2 YR1'in üssüne giremez");
    check(planner_route(&w, 1, 0, 4, NULL, 0, &rt) && (rt.n == 5U), "HT-PL-01", "bağlantı yalnız uç yuvasıysa (P1 ara yol değil)");
    printf("PASS HT-PL-01 planlayıcı: en kısa yol, kapalı/engelli kenar yok, dolu şerit ×3, park/üs kuralları\n");
}

static void test_levels(void)
{
    world_reset();
    put_box(1, 0);
    give_route(1, 12);
    qc_level(&s, &w, QE_LEVEL_UP, 1, 0, &out);
    check((out.n == 1U) && (out.act[0].kind == QA_SPEED) && (out.act[0].a == 60U) && (out.act[0].b == 1U), "HT-QC-01", "SPEED 60");
    check((w.closed[MAP_B2] == 0U) && route_has(1, MAP_B2), "HT-QC-01", "bölge açık, rota aynı");
    printf("PASS HT-QC-01 L1: SPEED 60 %%, bölge açık, rota değişmedi\n");

    world_reset();
    put_box(1, 0);
    give_route(1, 12);                  // dışarıda, rotası Z1-B2-Z2'den
    put_lane(2, MAP_Z1, 0);             // Z1'in içinde, B2'ye gidiyor
    give_route(2, 12);
    put_box(3, 11);
    give_route(3, 12);                  // bölgeyle ilgisiz
    memset(&out, 0, sizeof(out));
    qc_level(&s, &w, QE_LEVEL_UP, 2, 0, &out);
    check((out.act[0].kind == QA_SPEED) && (out.act[0].a == 30U) && (out.act[0].b == 2U), "HT-QC-02", "SPEED 30");
    check(w.closed[map_lane(MAP_Z1, 0)] && w.closed[MAP_B2] && w.closed[map_lane(MAP_Z2, 0)], "HT-QC-02", "bölge kapalı");
    check((count_act(QA_ROUTE, 0xFF) == 1) && (count_act(QA_ROUTE, 1) == 1), "HT-QC-02", "yalnız dıştaki robota DETOUR");
    check(!route_has(1, MAP_B2) && (w.robot[1].route[w.robot[1].n_route - 1U] == 12U), "HT-QC-02", "yeni rota bölgeden geçmez");
    check(route_has(2, MAP_B2) || (w.robot[2].from == MAP_B2), "HT-QC-02", "içerideki çıkışa kadar devam eder");
    printf("PASS HT-QC-02 L2: SPEED 30 %%, Z1/B2/Z2 kapalı, yalnız dışarıdaki robota DETOUR\n");

    memset(&out, 0, sizeof(out));
    qc_obstacle_seen(&s, &w, 5, OBS_DAMAGE, 2, 1000, &out);   // deprem sürerken hasar: YR'ye verilmez
    check(count_act(QA_TASK, 0xFF) == 0, "HT-QC-03", "deprem sürerken hasar görevi yok");
    w.rs[map_lane(MAP_Z1, 0U)] = RS_FREE;  // R2 bölgeden çıktı (P2), R3 kendi parkında (P3): dar geçit yolu yine en kısa
    w.ro[map_lane(MAP_Z1, 0U)] = 0U;
    put_box(2, 14);
    w.robot[2].goal = NODE_NONE;
    w.robot[2].n_route = 0U;
    put_box(3, 15);
    w.robot[3].goal = NODE_NONE;
    w.robot[3].n_route = 0U;
    memset(&out, 0, sizeof(out));
    qc_level(&s, &w, QE_LEVEL_DOWN, 1, 2000, &out);
    check(!w.closed[MAP_B2] && (out.act[0].a == 60U), "HT-QC-03", "iniş: bölge açık, SPEED 60");
    check((count_act(QA_ROUTE, 0xFF) == 1) && (count_act(QA_ROUTE, 1) == 1) && route_has(1, MAP_B2), "HT-QC-03",
          "bölge açılınca yalnız dolaşan R1'e ROUTE: kısa yola (B2) döndü");
    check(count_act(QA_TASK, 0xFF) == 0, "HT-QC-03", "L1'de de hasar görevi yok");
    memset(&out, 0, sizeof(out));
    qc_level(&s, &w, QE_END, 0, 3000, &out);
    check((out.act[0].kind == QA_SPEED) && (out.act[0].a == 100U) && (count_act(QA_SYNC_REQ, 0xFF) == 1), "HT-QC-03",
          "END: SPEED 100, SYNC_REQ bir kez");
    check(count_act(QA_TASK, 0xFF) == 1, "HT-QC-03", "END'de bekleyen hasar tek YR'ye");
    printf("PASS HT-QC-03 iniş ve bitiş: bölge açıldı, dolaşan robot kısa yola döndü, SPEED 60 -> 100, SYNC_REQ, hasar denetimi END'den sonra\n");
}

static void test_obstacle(void)
{
    world_reset();
    put_box(1, 1);
    give_route(1, 4);                   // A1 -> A4: e2'yi kullanacak
    put_lane(2, 2, 0);                  // e2'de, A3'e gidiyor
    give_route(2, 4);
    memset(&out, 0, sizeof(out));
    uint8_t id = qc_obstacle_seen(&s, &w, 2, OBS_ITEM, 1, 500, &out);
    check((id == 1U) && (w.edge_obs[2] == 1U), "HT-QC-04", "engel kaydı");
    check((count_act(QA_ROUTE, 1) == 1) && (count_act(QA_ROUTE, 2) == 0), "HT-QC-04", "girmemişe DETOUR, şerittekine yok");
    check(w.robot[1].route[w.robot[1].n_route - 1U] == 4U, "HT-QC-04", "yeni rota hedefe varır");
    const QcAct *t = find_act(QA_TASK);
    check((t != NULL) && (t->robot == 8U) && (t->b == 3U), "HT-QC-05", "YR2 A3 ucundan (174 < 239 + 40)");
    check((s.n_queue == 0U) && (count_act(QA_TASK, 7) == 0), "HT-QC-05", "iki YR aynı engeli almaz");
    printf("PASS HT-QC-04 engel: kenar kapandı, girmemiş robota DETOUR, şeritteki robota dokunulmadı\n");

    for (uint8_t e = 4; e < 11U; ++e)
    {
        (void)qc_obstacle_seen(&s, &w, e, OBS_ITEM, 2, 600, &out);
    }
    memset(&out, 0, sizeof(out));
    check((qc_obstacle_seen(&s, &w, 0, OBS_ITEM, 0, 700, &out) == 0U) && (s.dropped == 1U) && (count_act(QA_DROP, 0xFF) == 1),
          "HT-QC-04", "9. engel reddedilir ve sayılır");
    check(qc_obstacle_seen(&s, &w, 2, OBS_ITEM, 0, 700, &out) == 0U, "HT-QC-04", "aynı kenara ikinci engel reddedilir");
    printf("PASS HT-QC-04 engel listesi: en çok 8; 9. ve aynı kenardaki reddedilip sayıldı\n");
}

static void test_helper(void)
{
    /* dar geçit: yalnız dış uç */
    world_reset();
    memset(&out, 0, sizeof(out));
    (void)qc_obstacle_seen(&s, &w, MAP_Z2, OBS_ITEM, 2, 0, &out);
    const QcAct *t = find_act(QA_TASK);
    check((t != NULL) && (t->b == 10U), "HT-QC-05", "Z2'ye yalnız C2'den");

    /* tabu ve dolu kutu */
    world_reset();
    s.tabu_obs[2] = 1U;
    s.tabu_until[2] = 5000U;
    s.n_bin[1] = QC_BIN_MAX;
    memset(&out, 0, sizeof(out));
    (void)qc_obstacle_seen(&s, &w, 3, OBS_ITEM, 1, 1000, &out);
    check(count_act(QA_TASK, 0xFF) == 0, "HT-QC-05", "tabu ve dolu kutu: görev yok");
    qc_helper_step(&s, &w, 8, 6000, &out);
    check(count_act(QA_TASK, 8) == 1, "HT-QC-05", "tabu bitince YR2 alır");
    printf("PASS HT-QC-05 YR seçimi: en kısa yol, dar geçitte dış uç, tabu ve dolu kutu atlanır\n");

    /* yol verme */
    world_reset();
    put_lane(2, 3, 1);                  // A4 -> A3 şeridinde
    w.robot[2].before_obs = 1U;
    memset(&out, 0, sizeof(out));
    (void)qc_obstacle_seen(&s, &w, 3, OBS_ITEM, 1, 0, &out);
    t = find_act(QA_TASK);
    const QcAct *y = find_act(QA_YIELD);
    check((t != NULL) && (t->robot == 8U) && (t->b == 4U), "HT-QC-06", "YR2 A4 ucundan (109 + 40)");
    check((y != NULL) && (y->robot == 2U) && (y->a == 8U) && (s.yield_to[2] == 8U), "HT-QC-06", "öndeki robot yol verir");
    world_reset();
    put_lane(2, 3, 1);
    w.robot[2].before_obs = 1U;
    w.rs[map_safe(3)] = RS_OCCUPIED;
    w.ro[map_safe(3)] = 3U;
    memset(&out, 0, sizeof(out));
    (void)qc_obstacle_seen(&s, &w, 3, OBS_ITEM, 1, 0, &out);
    t = find_act(QA_TASK);
    check((count_act(QA_YIELD, 0xFF) == 0) && ((t == NULL) || (t->b == 3U)), "HT-QC-06", "güvenlik şeridi doluysa o uç aday değil");
    printf("PASS HT-QC-06 yol verme: öndeki robot güvenlik şeridine; şerit doluysa o uç seçilmez\n");

    /* raf ve üs */
    world_reset();
    put_box(8, 7);
    s.n_bin[2] = 2U;
    s.bin[2][0] = 1U;
    s.bin[2][1] = 1U;
    memset(&out, 0, sizeof(out));
    qc_helper_step(&s, &w, 8, 0, &out);
    check((count_act(QA_ROUTE, 8) == 1) && (out.act[0].a == PUR_RESTOCK) && (w.robot[8].goal == 3U), "HT-QC-07", "RESTOCK A3");
    qc_restocked(&s, &w, 8, 100);
    check(s.n_bin[2] == 0U, "HT-QC-07", "raf doldu, kutu boş");
    memset(&out, 0, sizeof(out));
    qc_helper_step(&s, &w, 8, 200, &out);
    check((out.n == 1U) && (out.act[0].a == PUR_RETURN_BASE) && (w.robot[8].goal == 20U), "HT-QC-07", "RETURN_BASE");
    printf("PASS HT-QC-07 iş yoksa: kutudaki malzeme rafa (RESTOCK), sonra üsse (RETURN_BASE)\n");
}

static void test_clear_backoff_stall(void)
{
    world_reset();
    put_box(1, 1);
    w.robot[1].goal = 4U;               // yolsuz bekliyor (rotası yok)
    (void)qc_obstacle_seen(&s, &w, 2, OBS_ITEM, 1, 0, &out);
    (void)qc_obstacle_seen(&s, &w, 6, OBS_ITEM, 3, 0, &out);
    qc_yr_at_obstacle(&s, 8);
    memset(&out, 0, sizeof(out));
    qc_obstacle_cleared(&s, &w, 8, 1, 4000, &out);
    check((w.edge_obs[2] == 0U) && (s.n_bin[2] == 1U) && (s.bin[2][0] == 1U), "HT-QC-08", "kenar açık, malzeme kutuda");
    check((count_act(QA_ROUTE, 1) == 1) && (w.robot[1].n_route > 0U), "HT-QC-08", "yolsuz bekleyen yeniden planlandı");
    uint8_t other = s.task[1].obs;
    put_box(5, 9);
    give_route(5, 12);                  // C1 -> C4: C2–C3 engelliyken kuzeyden dolaşıyor (588)
    check(!route_has(5, 11), "HT-QC-08", "R5 engel varken C3'ten geçmiyor");
    memset(&out, 0, sizeof(out));
    qc_obstacle_cleared(&s, &w, 0, other, 5000, &out);
    check((s.task[1].phase == QT_NONE) && (w.robot[7].n_route == 0U) && (s.n_obs == 0U), "HT-QC-08", "operatör kaldırdı: YR görevi düştü");
    check((count_act(QA_ROUTE, 5) == 1) && route_has(5, 11) && (w.robot[5].n_route == 3U), "HT-QC-08",
          "engel kalkınca dolaşan R5 kısa yola döndü (C2 C3 C4)");
    printf("PASS HT-QC-08 kaldırma: kenar açıldı, malzeme YR kutusunda, yolsuz bekleyen yeniden planlandı, dolaşan kısa yola döndü, operatör kaldırınca görev düştü\n");

    world_reset();
    put_lane(3, MAP_Z1, 0);
    give_route(3, 12);
    w.robot[3].before_obs = 1U;
    w.edge_obs[MAP_Z1] = 9U;
    memset(&out, 0, sizeof(out));
    qc_blocked_ahead(&s, &w, 3, 0, &out);
    check((out.act[0].kind == QA_BACKOFF) && (w.robot[3].from == 2U) && (w.robot[3].dir == 1U), "HT-QC-09", "A2'ye geri çekilir");
    check((count_act(QA_ROUTE, 3) == 1) && !route_has(3, MAP_B2) && (w.robot[3].route[w.robot[3].n_route - 1U] == 12U),
          "HT-QC-09", "Z1 hariç yeni rota");
    put_lane(4, 2, 0);
    memset(&out, 0, sizeof(out));
    qc_blocked_ahead(&s, &w, 4, 0, &out);
    check(out.n == 0U, "HT-QC-09", "koridorda yalnız bekler");
    printf("PASS HT-QC-09 dar geçitte geri çekilme (BACKOFF) + yeni rota; koridorda bekleme\n");

    world_reset();
    (void)qc_obstacle_seen(&s, &w, 3, OBS_ITEM, 1, 0, &out);
    uint8_t yr = s.task[2].phase == QT_GO ? 8U : 7U;
    memset(&out, 0, sizeof(out));
    qc_yr_stuck(&s, &w, yr, 1000, &out);
    check((s.tabu_until[yr - 6U] == 11000U) && (s.task[yr - 6U].phase != QT_GO || s.task[yr - 6U].obs != 1U), "HT-QC-10",
          "takılan YR: görev kuyruğa, 10 s tabu");
    s.task[1].phase = QT_NONE;
    s.task[2].phase = QT_NONE;
    s.n_queue = 1U;
    s.queue[0] = 1U;
    memset(&out, 0, sizeof(out));
    check((qc_progress(&s, 30000, &out) == 0) && (qc_progress(&s, 30001, &out) == 1), "HT-QC-10", "30 s ilerleme yok: STALL");
    check((find_act(QA_STALL)->a == 1U) && (s.stalls == 1U) && (qc_progress(&s, 30002, &out) == 0), "HT-QC-10", "öneri, sayaç sıfırlandı");
    s.n_queue = 0U;
    s.tabu_until[1] = 0U;
    s.tabu_until[2] = 0U;
    s.task[1].phase = QT_WORK;
    s.task[1].obs = 1U;
    memset(&out, 0, sizeof(out));
    (void)qc_progress(&s, 70000, &out);
    check(find_act(QA_STALL)->a == 0U, "HT-QC-10", "üzerinde çalışılan engel önerilmez");
    printf("PASS HT-QC-10 takılma: YR 5 s -> kuyruk + 10 s tabu; 30 s ilerleme yok -> STALL önerisi\n");
}

/* ---------- yeniden oynatma (HT-QC-11) ---------- */

static int rd(FILE *fp)
{
    int v;

    if (fscanf(fp, "%d", &v) != 1)
    {
        fprintf(stderr, "çağrı dosyası bozuk\n");
        exit(1);
    }
    return v;
}

static void load_world(FILE *fp)
{
    for (size_t i = 0; i < MAP_RES; ++i)
    {
        w.rs[i] = (uint8_t)rd(fp);
    }
    for (size_t i = 0; i < MAP_RES; ++i)
    {
        w.ro[i] = (uint8_t)rd(fp);
    }
    for (size_t i = 0; i < MAP_RES; ++i)
    {
        w.closed[i] = (uint8_t)rd(fp);
    }
    for (size_t i = 0; i < MAP_EDGES; ++i)
    {
        w.edge_obs[i] = (uint8_t)rd(fp);
    }
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        WRobot *R = &w.robot[r];

        R->carrier = (uint8_t)rd(fp);
        R->home = (uint8_t)rd(fp);
        R->cut = (uint8_t)rd(fp);
        R->from = (uint8_t)rd(fp);
        R->edge = (uint8_t)rd(fp);
        R->dir = (uint8_t)rd(fp);
        R->safe = (uint8_t)rd(fp);
        R->before_obs = (uint8_t)rd(fp);
        R->goal = (uint8_t)rd(fp);
        R->n_route = (uint8_t)rd(fp);
        for (size_t i = 0; i < ROUTE_MAX; ++i)
        {
            R->route[i] = (uint8_t)rd(fp);
        }
    }
}

/* Bir çağrının sonucu: kararlar | modül durumu | dünyada yazdıkları. test_qc_js.js'teki dump() ile aynı sıra. */
static void dump(FILE *fp, int fn, int ret)
{
    fprintf(fp, "%d %d %u", fn, ret, (unsigned)out.n);
    for (uint8_t i = 0; i < out.n; ++i)
    {
        fprintf(fp, " %u %u %u %u", out.act[i].kind, out.act[i].robot, out.act[i].a, out.act[i].b);
    }
    fprintf(fp, " | %u %u %u", s.level, s.speed_pct, s.n_obs);
    for (uint8_t i = 0; i < s.n_obs; ++i)
    {
        fprintf(fp, " %u %u %u %u", s.obs[i].id, s.obs[i].e, s.obs[i].kind, s.obs[i].rack);
    }
    fprintf(fp, " %u", s.n_queue);
    for (uint8_t i = 0; i < s.n_queue; ++i)
    {
        fprintf(fp, " %u", s.queue[i]);
    }
    for (uint8_t k = 1; k <= 2U; ++k)
    {
        const QcTask *T = &s.task[k];

        fprintf(fp, " %u %u %u %u %u %u %u %u %u", T->phase, T->obs, T->e, T->d, T->x, T->y, T->kind, T->rack, s.n_bin[k]);
        for (uint8_t i = 0; i < s.n_bin[k]; ++i)
        {
            fprintf(fp, " %u", s.bin[k][i]);
        }
        fprintf(fp, " %u %lu", s.tabu_obs[k], (unsigned long)s.tabu_until[k]);
    }
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        fprintf(fp, " %u", s.yield_to[r]);
    }
    fprintf(fp, " %lu %u %u %u | %u %u %u", (unsigned long)s.progress_ms, s.stalls, s.dropped, s.detours,
            w.closed[map_lane(MAP_Z1, 0)], w.closed[MAP_B2], w.closed[map_lane(MAP_Z2, 0)]);
    for (size_t e = 0; e < MAP_EDGES; ++e)
    {
        fprintf(fp, " %u", w.edge_obs[e]);
    }
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        const WRobot *R = &w.robot[r];

        fprintf(fp, " %u %u %u %u", R->from, R->dir, R->goal, R->n_route);
        for (uint8_t i = 0; i < R->n_route; ++i)
        {
            fprintf(fp, " %u", R->route[i]);
        }
    }
    fprintf(fp, "\n");
}

static unsigned replay(FILE *in, FILE *res)
{
    unsigned calls = 0U;
    int fn;

    while (fscanf(in, "%d", &fn) == 1)
    {
        uint32_t now = (uint32_t)rd(in);
        int a = rd(in);
        int b = rd(in);
        int c = rd(in);
        int ret = 0;

        if (fn == 0)
        {
            qc_init(&s);                // yeni senaryo
            continue;
        }
        load_world(in);
        memset(&out, 0, sizeof(out));
        switch (fn)
        {
            case 1: qc_level(&s, &w, (uint8_t)a, (uint8_t)b, now, &out); break;
            case 2: ret = qc_obstacle_seen(&s, &w, (uint8_t)a, (uint8_t)b, (uint8_t)c, now, &out); break;
            case 3: qc_helper_step(&s, &w, (uint8_t)a, now, &out); break;
            case 4: qc_yr_at_obstacle(&s, (uint8_t)a); break;
            case 5: qc_obstacle_cleared(&s, &w, (uint8_t)a, (uint8_t)b, now, &out); break;
            case 6: qc_restocked(&s, &w, (uint8_t)a, now); break;
            case 7: qc_blocked_ahead(&s, &w, (uint8_t)a, now, &out); break;
            case 8: qc_yr_stuck(&s, &w, (uint8_t)a, now, &out); break;
            case 9: ret = qc_progress(&s, now, &out); break;
            case 10: qc_note_progress(&s, now); break;
            default: fprintf(stderr, "bilinmeyen çağrı %d\n", fn); exit(1);
        }
        if (out.lost != 0U)
        {
            fprintf(stderr, "FAIL HT-QC-11: karar listesi taştı (çağrı %u)\n", calls + 1U);
            exit(1);
        }
        dump(res, fn, ret);
        ++calls;
    }
    return calls;
}

/* HT-QC-12 (K-24): kurtarma. R3 C1→C2 şeridinde takılı (vinç noktası C1). İstek → en yakın boş YR (YR1, B0 tarafı) vinç
   noktasına; ikinci istek aynı robot için reddedilir. YR C1'e girince WORK; LIFTED: R3'ün şeridi boşalır, robot park
   kavşağında (C1) "taşınıyor", hedefi tek boş park P3, YR zaten kavşakta: DROP; DROPPED: görev biter, YR üsse döner.
   İki YR meşgulken istek kuyrukta bekler (robot yerinde, faz GO), YR boşalınca verilir. */
static void test_rescue(void)
{
    world_reset();
    put_lane(3, 5, 0);                                  // C1→C2: karar düğümü C2, vinç noktası C1 (9)
    check(qc_rescue_request(&s, &w, 3, 9, 1000, &out) == 1U, "HT-QC-12", "istek kabul");
    check((s.task[1].phase == QT_GO) && (s.task[1].rescue == 3U) && (s.task[1].x == 9U) && (w.robot[7].goal == 9U), "HT-QC-12",
          "en yakın YR1 vinç noktasına");
    check((count_act(QA_RESCUE, 7) == 1) && (count_act(QA_ROUTE, 7) == 1) && (s.task[2].phase == QT_NONE), "HT-QC-12", "QA_RESCUE + ROUTE, YR2 boşta");
    memset(&out, 0, sizeof(out));
    check(qc_rescue_request(&s, &w, 3, 9, 1100, &out) == 0U, "HT-QC-12", "aynı robot için ikinci istek yok");
    check(qc_rescue_phase(&s, 3) == QT_GO, "HT-QC-12", "faz GO");
    put_box(7, 9);                                      // YR1 C1'de
    qc_rescue_at(&s, 7, 9);
    check(s.task[1].phase == QT_WORK, "HT-QC-12", "vinç noktasında WORK");
    memset(&out, 0, sizeof(out));
    uint8_t park = qc_rescue_lifted(&s, &w, 7, 3, 2000, &out);
    check(park == 15U, "HT-QC-12", "tek boş park P3");
    check((w.rs[map_lane(5, 0)] == RS_FREE) && (w.ro[map_lane(5, 0)] == 0U), "HT-QC-12", "R3'ün şeridi boşaldı");
    check((w.robot[3].edge == NODE_NONE) && (w.robot[3].from == 9U) && (w.robot[3].goal == 15U) && (w.robot[3].n_route == 1U), "HT-QC-12",
          "R3 platformda, park kavşağında, hedef P3");
    check((s.task[1].phase == QT_DROP) && (s.task[1].x == 9U) && (s.task[1].y == 15U), "HT-QC-12", "YR zaten kavşakta: DROP");
    check(qc_rescue_lifted(&s, &w, 7, 3, 2100, &out) == NODE_NONE, "HT-QC-12", "faz uymayan ikinci LIFTED reddedilir");
    memset(&out, 0, sizeof(out));
    check(qc_rescue_dropped(&s, &w, 7, 3, 3000, &out) == 1, "HT-QC-12", "DROPPED");
    check((s.task[1].phase == QT_NONE) && (s.task[1].rescue == 0U) && (qc_rescue_phase(&s, 3) == QT_NONE), "HT-QC-12", "görev bitti");
    check((w.robot[7].goal == 19U) && (count_act(QA_ROUTE, 7) == 1), "HT-QC-12", "YR1 üsse dönüyor");

    world_reset();                                      // iki YR meşgul: istek kuyrukta
    put_lane(3, 5, 0);
    s.task[1].phase = QT_RACK;
    s.task[2].phase = QT_RACK;
    check(qc_rescue_request(&s, &w, 3, 9, 1000, &out) == 1U, "HT-QC-12", "meşgulken istek kuyrukta");
    check((s.n_rq == 1U) && (qc_rescue_phase(&s, 3) == QT_GO), "HT-QC-12", "kuyrukta: robot yerinde bekletilir");
    s.task[2].phase = QT_NONE;
    memset(&out, 0, sizeof(out));
    qc_helper_step(&s, &w, 8, 1500, &out);
    check((s.n_rq == 0U) && (s.task[2].rescue == 3U) && (s.task[2].phase == QT_GO), "HT-QC-12", "YR2 boşalınca kurtarma ona");
    printf("PASS HT-QC-12 kurtarma: en yakın YR, tek istek, vinç, park seçimi, bırakma, kuyruk\n");
}

/* HT-QC-14 (K-26): STOP'taki robotun vinç noktası. Şeritte arka uç boşsa o; arka doluysa karar düğümü; ikisi de doluysa
   arka uç. Kutuda kenar sırasında ilk boş komşu kutu; hepsi doluysa ilk komşu. Park / üs yuvasında ve yuva bağlantısında
   NODE_NONE (çekilmez). */
static void test_winch_point(void)
{
    world_reset();
    put_lane(3, 5, 0);                                  // C1→C2: arka uç C1 (9), karar düğümü C2 (10)
    check(qc_winch_point(&w, 3) == 9U, "HT-QC-14", "şeritte: arka uç C1");
    put_box(4, 9);
    check(qc_winch_point(&w, 3) == 10U, "HT-QC-14", "arka dolu: karar düğümü C2");
    put_box(5, 10);
    check(qc_winch_point(&w, 3) == 9U, "HT-QC-14", "ikisi de dolu: arka uç (YR bekler)");
    world_reset();
    put_box(3, 1);                                      // A1 kavşağında
    uint8_t x = qc_winch_point(&w, 3);
    check((x != NODE_NONE) && (x != 1U) && (map_edge_between(1U, x) >= 0) && (w.rs[x] == RS_FREE), "HT-QC-14",
          "kutuda: boş komşu kutu");
    check(qc_winch_point(&w, 1) == NODE_NONE, "HT-QC-14", "park yuvasında: çekilmez");
    check(qc_winch_point(&w, 7) == NODE_NONE, "HT-QC-14", "üste: çekilmez");
    printf("PASS HT-QC-14 STOP vinç noktası: arka uç, dolu ise karar düğümü, kutuda boş komşu, yuvada yok\n");
}

int main(int argc, char **argv)
{
    if (argc != 3)
    {
        fprintf(stderr, "kullanım: qc_test <qc_calls.txt> <qc_c_out.txt>\n");
        return 2;
    }
    test_planner();
    test_levels();
    test_obstacle();
    test_helper();
    test_clear_backoff_stall();
    test_rescue();
    test_winch_point();

    FILE *in = fopen(argv[1], "r");
    FILE *res = fopen(argv[2], "w");
    if ((in == NULL) || (res == NULL))
    {
        fprintf(stderr, "çağrı dosyası yok: %s (önce: node test_qc_js.js gen)\n", argv[1]);
        return 1;
    }
    unsigned calls = replay(in, res);
    fclose(in);
    fclose(res);
    printf("PASS qc_test (%u kontrol, %u kayıtlı çağrı yeniden oynatıldı)\n", checks, calls);
    return 0;
}
