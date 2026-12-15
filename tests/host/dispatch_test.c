/* A-09 iş dağıtıcı + yolsuz robot host testi: App/Src/{dispatch,planner,reserve,world,depot_map}.c.
   1) Elle kurulan dünyalarda HT-DP-01..11.
   2) Sayfanın depo modelinin kaydettiği çağrıları yeniden oynatır, sonuçları yazar (HT-DP-12: test_dp_js.js aynı
      satırları JS eşinden üretir ve karşılaştırır).
   Kullanım: dispatch_test [<dp_calls.txt> <dp_c_out.txt>] */
#include "dispatch.h"
#include "planner.h"

#include "world_fix.h"

#include <stdlib.h>

static World w;
static Dispatch d;
static DispOut out;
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

static void reset(void)
{
    world_init(&w);
    dispatch_init(&d, &w);
    memset(&out, 0, sizeof(out));
}

/* Yalnız verilen taşıyıcılar boşta: diğerleri iletişimsiz sayılır (kararlar dokunmaz). */
static void only(uint8_t a, uint8_t b)
{
    for (uint8_t r = 1; r <= 6U; ++r)
    {
        w.robot[r].cut = ((r == a) || (r == b)) ? 0U : 1U;
    }
}

static const Job *job_by_id(uint16_t id)
{
    for (uint8_t j = 0; j < JOB_MAX; ++j)
    {
        if ((d.job[j].state != JOB_FREE) && (d.job[j].id == id))
        {
            return &d.job[j];
        }
    }
    return NULL;
}

static int has_act(uint8_t kind, uint8_t r)
{
    for (uint8_t i = 0; i < out.n; ++i)
    {
        if ((out.act[i].kind == kind) && (out.act[i].robot == r))
        {
            return 1;
        }
    }
    return 0;
}

static unsigned count_act(uint8_t kind)
{
    unsigned n = 0U;

    for (uint8_t i = 0; i < out.n; ++i)
    {
        n += (out.act[i].kind == kind) ? 1U : 0U;
    }
    return n;
}

/* t0'dan t1'e 100 ms turları; karar listesi biriktirilir. */
static void run(uint32_t t0, uint32_t t1)
{
    for (uint32_t t = t0; t <= t1; t += 100U)
    {
        (void)dispatch_step(&d, &w, t, &out);
    }
}

static void test_add_score(void)
{
    reset();
    /* HT-DP-01 */
    for (uint16_t id = 1; id <= JOB_MAX; ++id)
    {
        check(dispatch_add(&d, id, A0, A4, 0, 0) == JA_ADDED, "HT-DP-01", "32 iş eklenir");
    }
    check(dispatch_add(&d, 33, A0, A4, 0, 0) == JA_FULL, "HT-DP-01", "33. iş FULL");
    check(dispatch_add(&d, 5, C0, C4, 1, 0) == JA_DUPLICATE, "HT-DP-01", "aynı kimlik DUPLICATE");
    check(dispatch_add(&d, 40, A4, A4, 0, 0) == JA_BAD_ARG, "HT-DP-01", "alma istasyonu değil");
    check(dispatch_add(&d, 40, A0, C0, 0, 0) == JA_BAD_ARG, "HT-DP-01", "teslim istasyonu değil");
    check(dispatch_add(&d, 40, A0, A4, 2, 0) == JA_BAD_ARG, "HT-DP-01", "öncelik 2");
    memset(&d.job[0], 0, sizeof(d.job[0]));             // iş 1 bitti
    check(dispatch_add(&d, 1, A0, A4, 0, 0) == JA_ADDED, "HT-DP-01", "biten işin kimliği yeniden eklenir");

    /* HT-DP-02 */
    Job j = { 0 };
    j.prio = 1U;
    check(dispatch_score(&j, 0) == 10U, "HT-DP-02", "acil yaş 0 → 10");
    j.prio = 0U;
    check(dispatch_score(&j, 9999) == 9U, "HT-DP-02", "9,999 s → 9");
    check(dispatch_score(&j, 10000) == 10U, "HT-DP-02", "10,0 s → 10");
    check(dispatch_score(&j, 100000) == 60U, "HT-DP-02", "100 s → 60 (tavan)");
    j.enq_ms = 0xFFFFF000U;
    check(dispatch_score(&j, 0x00000BB8U) == 7U, "HT-DP-02", "sayaç sarması: 7,096 s → 7");
    printf("PASS dispatch HT-DP-01..02\n");
}

static void test_aging(void)
{
    /* HT-DP-03: tek boş robot (R1) */
    reset();
    only(1, 1);
    (void)dispatch_add(&d, 5, A0, A4, 0, 0);
    (void)dispatch_add(&d, 9, C0, C4, 1, 10000);
    (void)dispatch_step(&d, &w, 10000, &out);
    check((job_by_id(5)->robot == 1U) && (job_by_id(9)->state == JOB_PENDING), "HT-DP-03", "10 s: eşit skor 10, küçük kimlik (5)");

    reset();
    only(1, 1);
    (void)dispatch_add(&d, 5, A0, A4, 0, 0);
    (void)dispatch_add(&d, 3, C0, C4, 1, 10500);
    (void)dispatch_step(&d, &w, 10500, &out);
    check((job_by_id(3)->robot == 1U) && (job_by_id(5)->state == JOB_PENDING), "HT-DP-03", "10,5 s: eşit skor, acil (3) önce");

    reset();
    only(1, 1);
    (void)dispatch_add(&d, 5, A0, A4, 0, 0);
    (void)dispatch_add(&d, 3, C0, C4, 1, 10500);
    (void)dispatch_step(&d, &w, 11000, &out);
    check((job_by_id(5)->robot == 1U) && (job_by_id(3)->state == JOB_PENDING), "HT-DP-03", "11 s: normal 11 > acil 10");
    printf("PASS dispatch HT-DP-03 (yaşlandırma)\n");
}

static void test_assign(void)
{
    /* HT-DP-04 en yakın robot */
    reset();
    only(1, 6);
    (void)dispatch_add(&d, 1, A0, A4, 0, 0);
    check(dispatch_step(&d, &w, 100, &out) == 1U, "HT-DP-04", "bir atama");
    const WRobot *R = &w.robot[1];
    check((job_by_id(1)->robot == 1U) && (d.rb[1].state == DS_TO_PICKUP) && (d.rb[6].state == DS_PARKED), "HT-DP-04",
          "P1'deki R1 (P6'daki R6'dan yakın)");
    check((R->goal == A0) && (R->n_route == 2U) && (R->route[0] == A1) && (R->route[1] == A0), "HT-DP-04", "rota P1→A1→A0");
    check((d.rb[1].park == NODE_NONE) && has_act(DA_ROUTE, 1) && (out.act[0].a == PUR_PICKUP) && (out.act[0].job == 1U),
          "HT-DP-04", "park bırakıldı, ROUTE PICKUP");

    /* HT-DP-05 alma → teslim yolu yok */
    reset();
    only(1, 2);
    w.edge_obs[4] = 1U;                                 // C0–C1
    w.edge_obs[9] = 1U;                                 // B0–C0: Y2 kapalı
    (void)dispatch_add(&d, 1, C0, C4, 0, 0);
    (void)dispatch_add(&d, 2, A0, A4, 0, 1000);
    (void)dispatch_step(&d, &w, 2000, &out);
    check((job_by_id(1)->state == JOB_PENDING) && (d.no_path_skips == 1U) && (job_by_id(2)->state == JOB_ASSIGNED), "HT-DP-05",
          "Y2 işi atlandı, Y1 işi atandı");
    w.edge_obs[4] = 0U;
    w.edge_obs[9] = 0U;
    (void)dispatch_step(&d, &w, 2100, &out);
    check(job_by_id(1)->state == JOB_ASSIGNED, "HT-DP-05", "engel kalkınca Y2 işi atandı");
    printf("PASS dispatch HT-DP-04..05 (en yakın robot, yolu kapalı iş)\n");
}

static void test_park(void)
{
    /* HT-DP-06 */
    reset();
    fx_node(&w, 2, C2);                                 // R2 işte: P2 boş
    d.rb[2].park = NODE_NONE;
    fx_node(&w, 1, A2);
    d.rb[1].park = NODE_NONE;                           // R1 işte: P1 boş
    check(dispatch_pick_park(&d, &w, 1) == P1, "HT-DP-06", "A2'den P1 ve P2 eşit (90): küçük numara P1");
    d.rb[3].park = P1;                                  // R3 P1'e yöneldi
    check(dispatch_pick_park(&d, &w, 1) == P2, "HT-DP-06", "P1 başkasının: P2");
    d.rb[3].park = P3;
    fx_node(&w, 4, B4);
    d.rb[4].park = NODE_NONE;
    check(dispatch_pick_park(&d, &w, 4) != P6, "HT-DP-06", "P6'da R6 var: seçilmez");

    reset();
    fx_node(&w, 1, A4);                                 // R1 T1'de boşalttı
    fx_node(&w, 2, C2);
    d.rb[2].park = NODE_NONE;
    d.rb[1].park = NODE_NONE;
    (void)dispatch_add(&d, 1, A0, A4, 0, 0);
    d.job[0].state = JOB_LOADED;
    d.job[0].robot = 1U;
    d.rb[1].job = 1U;
    d.rb[1].state = DS_TO_DROP;
    check(dispatch_unloaded(&d, &w, 1, 100, &out) == 1, "HT-DP-06", "UNLOADED");
    check((d.rb[1].park == P2) && (w.robot[1].goal == P2), "HT-DP-06", "T1'den en yakın boş park P2");
    fx_node(&w, 5, A2);
    d.rb[5].park = NODE_NONE;
    check(dispatch_pick_park(&d, &w, 5) == P1, "HT-DP-06", "aynı anda boşalan R5 P2'yi (R1'in) değil P1'i seçer");
    printf("PASS dispatch HT-DP-06 (park)\n");
}

static void test_no_route(void)
{
    /* HT-DP-07 yüksüz yolsuz */
    reset();
    only(1, 1);
    (void)dispatch_add(&d, 1, A0, A4, 0, 0);
    (void)dispatch_step(&d, &w, 0, &out);
    w.edge_obs[0] = 1U;                                 // A0–A1
    w.edge_obs[8] = 1U;                                 // A0–B0: Y1 kapalı
    w.robot[1].n_route = 0U;                            // A-15 DETOUR yol bulamadı
    run(100, 2000);
    check((d.rb[1].state == DS_TO_PICKUP) && (job_by_id(1)->robot == 1U), "HT-DP-07", "1,9 s: iş hâlâ robotta");
    run(2100, 2200);
    check((job_by_id(1)->state == JOB_PENDING) && (job_by_id(1)->robot == 0U) && (job_by_id(1)->enq_ms == 0U) &&
          (d.requeued == 1U) && (count_act(DA_REQUEUE) == 1U), "HT-DP-07", "2,1 s: iş sırada, yaş korundu");
    check((d.rb[1].state == DS_TO_PARK) && (d.rb[1].park == P1) && (d.rb[1].job == 0U), "HT-DP-07", "robot parka");
    (void)dispatch_step(&d, &w, 2300, &out);
    check((d.rb[1].state == DS_PARKED) && (job_by_id(1)->state == JOB_PENDING), "HT-DP-07",
          "parkta; alma kapalı iş yeniden atanmadı");

    /* HT-DP-08 yüklü yolsuz */
    reset();
    only(1, 1);
    (void)dispatch_add(&d, 1, A0, A4, 0, 0);
    (void)dispatch_step(&d, &w, 0, &out);
    fx_node(&w, 1, A0);
    check(dispatch_loaded(&d, &w, 1, 1000, &out) == 1, "HT-DP-08", "LOADED");
    w.edge_obs[3] = 1U;                                 // A3–A4
    w.edge_obs[10] = 1U;                                // A4–B4: T1 kapalı
    w.robot[1].n_route = 0U;
    run(1100, 3200);
    check((d.rb[1].resume == 1U) && (d.rb[1].state == DS_TO_PARK) && (job_by_id(1)->state == JOB_LOADED) &&
          (d.rb[1].park == P1), "HT-DP-08", "2,1 s: resume, iş LOADED, P1'e");
    fx_node(&w, 1, P1);
    (void)dispatch_step(&d, &w, 3300, &out);
    check(d.rb[1].state == DS_PARKED, "HT-DP-08", "parkta");
    w.edge_obs[3] = 0U;
    w.edge_obs[10] = 0U;
    memset(&out, 0, sizeof(out));
    (void)dispatch_step(&d, &w, 3400, &out);
    check((d.rb[1].state == DS_PARKED) || (d.rb[1].state == DS_TO_DROP), "HT-DP-08", "tur");
    run(3500, 4400);
    check((d.rb[1].state == DS_TO_DROP) && (d.rb[1].park == NODE_NONE) && (w.robot[1].goal == A4) && has_act(DA_ROUTE, 1),
          "HT-DP-08", "yol açılınca ≤ 1 s'de ROUTE DELIVER, park bırakıldı");

    reset();                                            // dispatch_kick: aynı turda
    only(1, 1);
    (void)dispatch_add(&d, 1, A0, A4, 0, 0);
    (void)dispatch_step(&d, &w, 0, &out);
    fx_node(&w, 1, A0);
    (void)dispatch_loaded(&d, &w, 1, 1000, &out);
    w.edge_obs[3] = 1U;
    w.edge_obs[10] = 1U;
    w.robot[1].n_route = 0U;
    run(1100, 3200);
    fx_node(&w, 1, P1);
    run(3300, 3400);
    w.edge_obs[3] = 0U;
    w.edge_obs[10] = 0U;
    dispatch_kick(&d);
    (void)dispatch_step(&d, &w, 3500, &out);
    check(d.rb[1].state == DS_TO_DROP, "HT-DP-08", "dispatch_kick: 100 ms sonra (1 s beklemeden)");

    /* HT-DP-09 şeritte yolsuz */
    reset();
    only(1, 1);
    (void)dispatch_add(&d, 1, C0, C4, 0, 0);
    (void)dispatch_step(&d, &w, 0, &out);
    fx_lane(&w, 1, 1, 0);                               // A1→A2 şeridinde, karar düğümü A2
    w.edge_obs[1] = 1U;
    w.edge_obs[2] = 1U;
    w.edge_obs[12] = 1U;                                // A2'den çıkış yok
    w.robot[1].n_route = 0U;
    memset(&out, 0, sizeof(out));
    run(100, 2100);
    check(count_act(DA_PULL_OVER) == 0U, "HT-DP-09", "2,0 s: çekilme yok");
    run(2200, 4000);
    check((count_act(DA_PULL_OVER) == 1U) && has_act(DA_PULL_OVER, 1), "HT-DP-09", "2,1 s: bir kez PULL_OVER");

    reset();
    only(1, 1);
    (void)dispatch_add(&d, 1, C0, C4, 0, 0);
    (void)dispatch_step(&d, &w, 0, &out);
    fx_lane(&w, 1, 8, 1);                               // B0→A0: servis koridoru
    w.edge_obs[0] = 1U;
    w.edge_obs[8] = 1U;
    w.robot[1].n_route = 0U;
    memset(&out, 0, sizeof(out));
    run(100, 4000);
    check(count_act(DA_PULL_OVER) == 0U, "HT-DP-09", "servis koridorunda çekilmez");

    reset();
    only(1, 1);
    (void)dispatch_add(&d, 1, C0, C4, 0, 0);
    (void)dispatch_step(&d, &w, 0, &out);
    fx_lane(&w, 1, 1, 0);
    w.edge_obs[1] = 1U;
    w.edge_obs[2] = 1U;
    w.edge_obs[12] = 1U;
    w.robot[1].n_route = 0U;
    w.rs[map_safe(1)] = RS_OCCUPIED;                    // güvenlik şeridinde başka robot
    w.ro[map_safe(1)] = 2U;
    memset(&out, 0, sizeof(out));
    run(100, 4000);
    check(count_act(DA_PULL_OVER) == 0U, "HT-DP-09", "güvenlik şeridi dolu: çekilmez");
    printf("PASS dispatch HT-DP-07..09 (yolsuz robot)\n");
}

static void test_cycle(void)
{
    /* HT-DP-10 tam döngü, HT-DP-11 yanlış durumda olay */
    reset();
    only(1, 1);
    (void)dispatch_add(&d, 7, A0, A4, 0, 0);
    (void)dispatch_step(&d, &w, 100, &out);
    check(dispatch_loaded(&d, &w, 1, 200, &out) == 0, "HT-DP-10", "istasyonda değilken LOADED reddedilir");
    fx_node(&w, 1, A0);
    check((dispatch_loaded(&d, &w, 1, 300, &out) == 1) && (d.rb[1].state == DS_TO_DROP) && (w.robot[1].goal == A4),
          "HT-DP-10", "LOADED: teslim rotası");
    check(dispatch_unloaded(&d, &w, 1, 400, &out) == 0, "HT-DP-10", "teslimde değilken UNLOADED reddedilir");
    fx_node(&w, 1, A4);
    check((dispatch_unloaded(&d, &w, 1, 500, &out) == 1) && (d.done == 1U) && (job_by_id(7) == NULL), "HT-DP-10",
          "UNLOADED: iş bitti, kayıt boş");
    check((d.rb[1].state == DS_TO_PARK) && (d.rb[1].park != NODE_NONE) && (w.robot[1].goal == d.rb[1].park), "HT-DP-10",
          "parka rota");
    fx_node(&w, 1, d.rb[1].park);
    (void)dispatch_step(&d, &w, 600, &out);
    check((d.rb[1].state == DS_PARKED) && has_act(DA_PARKED, 1), "HT-DP-10", "PARKED");

    check(dispatch_loaded(&d, &w, 2, 700, &out) == 0, "HT-DP-11", "işi olmayan robot");
    check((dispatch_loaded(&d, &w, 0, 700, &out) == 0) && (dispatch_unloaded(&d, &w, 9, 700, &out) == 0), "HT-DP-11",
          "robot numarası aralık dışı");
    (void)dispatch_add(&d, 8, A0, A4, 0, 700);
    (void)dispatch_step(&d, &w, 800, &out);
    check(dispatch_unloaded(&d, &w, 1, 900, &out) == 0, "HT-DP-11", "TO_PICKUP'ta UNLOADED");
    printf("PASS dispatch HT-DP-10..11 (tam döngü, yanlış durum)\n");
}

/* HT-DP-15 (K-24): dispatch_rescued. Yüksüz kurban (TO_PICKUP): iş sıraya döner (DA_REQUEUE, enq_ms korunur), robot
   TO_PARK, hedefi park, rotası [park]. Yüklü kurban (TO_DROP): iş robotta kalır (resume); parka varınca PARKED, ardından
   teslim rotası (DA_ROUTE DELIVER) ve TO_DROP. YR ve park olmayan düğüm reddedilir. */
static void test_rescued(void)
{
    const uint8_t P = w.robot[5].home;                  // P5: filoda boş yedek park (K-22)

    reset();
    only(1, 1);
    (void)dispatch_add(&d, 21, A0, A4, 0, 50);
    (void)dispatch_step(&d, &w, 100, &out);
    check((d.rb[1].state == DS_TO_PICKUP) && (d.rb[1].job != 0U), "HT-DP-15", "R1 işe atandı");
    memset(&out, 0, sizeof(out));
    check(dispatch_rescued(&d, &w, 1, P, &out) == 1, "HT-DP-15", "yüksüz kurban kabul");
    const Job *J = job_by_id(21);
    check((J != NULL) && (J->state == JOB_PENDING) && (J->robot == 0U) && (J->enq_ms == 50U) && has_act(DA_REQUEUE, 1) &&
          (d.requeued == 1U), "HT-DP-15", "yüksüz: iş sıraya döndü, yaşı korundu");
    check((d.rb[1].state == DS_TO_PARK) && (d.rb[1].job == 0U) && (d.rb[1].park == P) && (w.robot[1].goal == P) &&
          (w.robot[1].n_route == 1U) && (w.robot[1].route[0] == P), "HT-DP-15", "yüksüz: robot parka");

    reset();
    only(1, 1);
    (void)dispatch_add(&d, 22, A0, A4, 0, 0);
    (void)dispatch_step(&d, &w, 100, &out);
    fx_node(&w, 1, A0);
    (void)dispatch_loaded(&d, &w, 1, 200, &out);
    check(d.rb[1].state == DS_TO_DROP, "HT-DP-15", "R1 yüklü, teslime gidiyor");
    memset(&out, 0, sizeof(out));
    check(dispatch_rescued(&d, &w, 1, P, &out) == 1, "HT-DP-15", "yüklü kurban kabul");
    J = job_by_id(22);
    check((J != NULL) && (J->state == JOB_LOADED) && (J->robot == 1U) && (d.rb[1].resume == 1U) && (d.rb[1].state == DS_TO_PARK) &&
          (count_act(DA_REQUEUE) == 0U) && (w.robot[1].goal == P), "HT-DP-15", "yüklü: iş robotta, parka");
    fx_node(&w, 1, P);                                  // YR bıraktı, robot yuvaya girdi
    memset(&out, 0, sizeof(out));
    run(300, 1500);
    check(has_act(DA_PARKED, 1) && has_act(DA_ROUTE, 1) && (d.rb[1].state == DS_TO_DROP) && (d.rb[1].resume == 0U) &&
          (w.robot[1].goal == A4), "HT-DP-15", "yüklü: parkta PARKED, sonra teslim rotası");

    check(dispatch_rescued(&d, &w, 7, P, &out) == 0, "HT-DP-15", "YR kurban olamaz");
    check(dispatch_rescued(&d, &w, 2, A0, &out) == 0, "HT-DP-15", "park olmayan düğüm reddedilir");
    printf("PASS dispatch HT-DP-15 (kurtarılan robot: yüksüz iş sıraya, yüklü iş robotta, parktan teslime)\n");
}

/* HT-DP-17 (K-25 / K-26): operatör seçimi ve STOP duraklatması. (1) Yüksüz robot kapatılınca işi sıraya döner, robot
   parka gider, iş ona yeniden verilmez; başka robot açılınca ona verilir. (2) Yüklü robot kapatılınca yük robotta kalır,
   parka gider, parkta teslime çıkmaz; açılınca hemen teslim rotası. (3) STOP'taki (paused) robota iş verilmez. (4) YR ve
   robot 0 reddedilir. (5) Senkronda yüklü bildirilen kapalı robot teslime değil parka. (6) İletişimi kesikken kapatılan
   robotun kararı geri gelince uygulanır. */
static void test_active(void)
{
    reset();
    only(1, 1);
    (void)dispatch_add(&d, 31, A0, A4, 0, 0);
    (void)dispatch_step(&d, &w, 100, &out);
    check((d.rb[1].state == DS_TO_PICKUP) && (d.rb[1].job != 0U), "HT-DP-17", "R1 işe atandı");
    memset(&out, 0, sizeof(out));
    check(dispatch_set_active(&d, &w, 1, 0, 200, &out) == 1, "HT-DP-17", "kapatma kabul");
    const Job *J = job_by_id(31);
    check((J != NULL) && (J->state == JOB_PENDING) && (J->robot == 0U) && has_act(DA_REQUEUE, 1) && (d.rb[1].state == DS_TO_PARK) &&
          (dispatch_active(&d, 1) == 0), "HT-DP-17", "yüksüz kapatma: iş sıraya, robot parka");
    memset(&out, 0, sizeof(out));
    run(300, 2000);
    check((job_by_id(31)->state == JOB_PENDING) && (d.rb[1].job == 0U), "HT-DP-17", "kapalı robota iş verilmez");
    w.robot[2].cut = 0U;                                // R2 açıldı
    run(2100, 2100);
    check((job_by_id(31)->state == JOB_ASSIGNED) && (job_by_id(31)->robot == 2U), "HT-DP-17", "iş açık robota (R2) verildi");

    reset();
    only(1, 1);
    (void)dispatch_add(&d, 32, A0, A4, 0, 0);
    (void)dispatch_step(&d, &w, 100, &out);
    fx_node(&w, 1, A0);
    (void)dispatch_loaded(&d, &w, 1, 200, &out);
    memset(&out, 0, sizeof(out));
    (void)dispatch_set_active(&d, &w, 1, 0, 300, &out);
    J = job_by_id(32);
    check((J->state == JOB_LOADED) && (J->robot == 1U) && (d.rb[1].resume == 1U) && (d.rb[1].state == DS_TO_PARK) &&
          (count_act(DA_REQUEUE) == 0U) && (w.robot[1].goal == d.rb[1].park), "HT-DP-17", "yüklü kapatma: yük robotta, parka");
    fx_node(&w, 1, d.rb[1].park);
    memset(&out, 0, sizeof(out));
    run(400, 3000);
    check((d.rb[1].state == DS_PARKED) && (d.rb[1].resume == 1U) && !has_act(DA_ROUTE, 1), "HT-DP-17", "kapalıyken parkta bekler, teslime çıkmaz");
    memset(&out, 0, sizeof(out));
    (void)dispatch_set_active(&d, &w, 1, 1, 3100, &out);
    check(has_act(DA_ROUTE, 1) && (d.rb[1].state == DS_TO_DROP) && (d.rb[1].resume == 0U) && (w.robot[1].goal == A4), "HT-DP-17",
          "açılınca önce teslim");

    reset();
    only(1, 1);
    d.paused = (uint16_t)(1U << 1);
    (void)dispatch_add(&d, 33, A0, A4, 0, 0);
    run(100, 1000);
    check((d.rb[1].job == 0U) && (job_by_id(33)->state == JOB_PENDING), "HT-DP-17", "STOP'taki robota iş verilmez");
    d.paused = 0U;
    run(1100, 1100);
    check(job_by_id(33)->robot == 1U, "HT-DP-17", "STOP kalkınca iş verilir");

    check((dispatch_set_active(&d, &w, 7, 0, 0, &out) == 0) && (dispatch_set_active(&d, &w, 0, 0, 0, &out) == 0), "HT-DP-17",
          "YR ve robot 0 reddedilir");

    reset();
    (void)dispatch_set_active(&d, &w, 1, 0, 0, &out);
    fx_node(&w, 1, A2);
    memset(&out, 0, sizeof(out));
    check(dispatch_adopt(&d, &w, 40, A0, A4, 0, 1, 100, &out) == 1, "HT-DP-17", "senkronda yüklü iş");
    check((d.rb[1].resume == 1U) && (d.rb[1].state == DS_TO_PARK) && (w.robot[1].goal == d.rb[1].park), "HT-DP-17",
          "kapalı robotun yükü: teslime değil parka");

    reset();
    only(1, 1);
    (void)dispatch_add(&d, 34, A0, A4, 0, 0);
    (void)dispatch_step(&d, &w, 100, &out);
    w.robot[1].cut = 1U;                                // iletişim kesik
    memset(&out, 0, sizeof(out));
    (void)dispatch_set_active(&d, &w, 1, 0, 200, &out);
    check((job_by_id(34)->robot == 1U) && (out.n == 0U), "HT-DP-17", "kesikken karar bekler");
    w.robot[1].cut = 0U;
    run(300, 300);
    check((job_by_id(34)->state == JOB_PENDING) && (d.rb[1].job == 0U) && ((d.rb[1].state == DS_TO_PARK) || (d.rb[1].state == DS_PARKED)),
          "HT-DP-17", "geri gelince uygulanır (robot evindeydi: hemen PARKED)");
    printf("PASS dispatch HT-DP-17 (seçim: yüksüz iş sıraya, yüklü yük robotta, açılınca önce teslim; STOP'a iş yok)\n");
}

/* HT-DP-19 (A6..A10): (1) en erken varış: uzak ama hızlı robot seçilir; eşit sürede az arızalı. (2) Süreli iş önce, en
   erken son süre ilk; süreyi geçen teslim sayılır. (3) Sabit iş yalnız o robota. (4) Arızalı yüklü robot parkta yükü
   devreder: alma noktası park kavşağı, başka robot alır, devreden serbest kalır. (5) Devir: yüksüz iş hemen, yüklü parkta;
   "en hızlı" yalnız daha hızlı boş robot. (6) GIT: boştaki robot düğümde bekler, iş alabilir; meşgul robot ve üs reddedilir. */
static void test_g3(void)
{
    Route rt;

    reset();
    only(1, 3);
    (void)dispatch_add(&d, 50, A0, A4, 0, 0);
    d.vmax[3] = 4000U;
    (void)dispatch_step(&d, &w, 100, &out);
    check(job_by_id(50)->robot == 3U, "HT-DP-19", "uzak ama 10 kat hızlı R3 seçildi");
    reset();
    only(1, 3);
    (void)planner_route(&w, 1, w.robot[1].from, A0, NULL, 0U, &rt);
    d.vmax[1] = (uint16_t)rt.cost;
    (void)planner_route(&w, 3, w.robot[3].from, A0, NULL, 0U, &rt);
    d.vmax[3] = (uint16_t)rt.cost;                      // iki robot aynı sürede varır
    d.fault_n[1] = 2U;
    (void)dispatch_add(&d, 51, A0, A4, 0, 0);
    (void)dispatch_step(&d, &w, 100, &out);
    check(job_by_id(51)->robot == 3U, "HT-DP-19", "eşit sürede az arızalı R3");

    reset();
    only(1, 1);
    (void)dispatch_add(&d, 52, A0, A4, 1, 0);
    (void)dispatch_add(&d, 53, A0, A4, 0, 0);
    (void)dispatch_add(&d, 54, A0, A4, 0, 0);
    check((dispatch_terms(&d, &w, 53, 0, 60) == 1) && (dispatch_terms(&d, &w, 54, 0, 1) == 1), "HT-DP-19", "son süreler");
    check((dispatch_terms(&d, &w, 99, 0, 5) == 0) && (dispatch_terms(&d, &w, 53, 7, 5) == 0), "HT-DP-19", "iş yok / YR sabitlenmez");
    (void)dispatch_step(&d, &w, 100, &out);
    check(job_by_id(54)->robot == 1U, "HT-DP-19", "en erken son süreli iş acil işten önce");
    fx_node(&w, 1, A0);
    (void)dispatch_loaded(&d, &w, 1, 200, &out);
    fx_node(&w, 1, A4);
    memset(&out, 0, sizeof(out));
    (void)dispatch_unloaded(&d, &w, 1, 1500, &out);
    check((d.late == 1U) && (out.act[0].kind == DA_DONE) && (out.act[0].b == 1U), "HT-DP-19", "1 s'lik iş 1,5 s'de: geç");

    reset();
    only(1, 3);
    (void)dispatch_add(&d, 55, A0, A4, 0, 0);
    (void)dispatch_terms(&d, &w, 55, 3, 0);
    (void)dispatch_step(&d, &w, 100, &out);
    check(job_by_id(55)->robot == 3U, "HT-DP-19", "sabit iş R3'e (R1 daha yakın)");

    reset();
    only(1, 3);
    (void)dispatch_add(&d, 60, A0, A4, 0, 0);
    (void)dispatch_step(&d, &w, 100, &out);
    fx_node(&w, 1, A0);
    (void)dispatch_loaded(&d, &w, 1, 200, &out);
    d.faulty = (uint16_t)(1U << 1);
    run(300, 300);
    check((d.rb[1].resume == 1U) && (d.rb[1].state == DS_TO_PARK) && (job_by_id(60)->state == JOB_LOADED), "HT-DP-19",
          "arızalı yüklü robot parka (yük üstünde)");
    uint8_t park = d.rb[1].park;
    fx_node(&w, 1, park);
    memset(&out, 0, sizeof(out));
    run(400, 400);
    const Job *J = job_by_id(60);
    check(has_act(DA_HANDOVER, 1) && (d.rb[1].hand != 0U) && (d.rb[1].job == 0U) && (J->state == JOB_ASSIGNED) && (J->robot == 3U) &&
          (map_nodes[J->pickup].type == NODE_CORR) && (map_edges[map_edge_between(J->pickup, park)].kind == EDGE_SPUR),
          "HT-DP-19", "parkta devir: yeni alma park kavşağı, R3 aldı");
    fx_node(&w, 3, J->pickup);
    check((dispatch_loaded(&d, &w, 3, 500, &out) == 1) && (d.rb[1].hand == 0U) && (d.handovers == 1U), "HT-DP-19",
          "R3 yükledi: R1 serbest");
    d.faulty = 0U;
    (void)dispatch_add(&d, 61, A0, A4, 0, 0);
    run(600, 600);
    check(job_by_id(61)->robot == 1U, "HT-DP-19", "arıza bitince R1 yeniden iş alır");

    reset();
    only(1, 3);
    (void)dispatch_add(&d, 70, A0, A4, 0, 0);
    (void)dispatch_step(&d, &w, 100, &out);
    check((dispatch_move(&d, &w, 1, 3, 200, &out) == 1) && (job_by_id(70)->state == JOB_PENDING) && (job_by_id(70)->pin == 3U), "HT-DP-19",
          "yüksüz devir: iş sırada, R3'e sabit");
    run(300, 300);
    check(job_by_id(70)->robot == 3U, "HT-DP-19", "devredilen iş R3'te");
    check((dispatch_move(&d, &w, 3, DP_PIN_FAST, 400, &out) == 0), "HT-DP-19", "daha hızlı boş robot yok: ret");
    d.vmax[1] = 800U;
    check((dispatch_move(&d, &w, 3, DP_PIN_FAST, 400, &out) == 1) && (job_by_id(70)->pin == 1U), "HT-DP-19", "en hızlı: R1");
    check((dispatch_move(&d, &w, 2, 1, 400, &out) == 0) && (dispatch_move(&d, &w, 1, 7, 400, &out) == 0), "HT-DP-19",
          "işi olmayan / YR'ye devir reddedilir");

    reset();
    only(1, 3);
    (void)dispatch_add(&d, 71, A0, A4, 0, 0);
    (void)dispatch_step(&d, &w, 100, &out);
    fx_node(&w, 1, A0);
    (void)dispatch_loaded(&d, &w, 1, 200, &out);
    check((dispatch_move(&d, &w, 1, 0, 300, &out) == 1) && (d.rb[1].give == 1U) && (d.rb[1].state == DS_TO_PARK), "HT-DP-19",
          "yüklü devir: parka");
    fx_node(&w, 1, d.rb[1].park);
    run(400, 400);
    check((job_by_id(71)->robot == 3U) && (d.rb[1].hand != 0U), "HT-DP-19", "parkta devretti, R3 aldı");

    reset();
    only(1, 3);
    memset(&out, 0, sizeof(out));
    check((dispatch_goto(&d, &w, 1, B2, 100, &out) == 1) && (d.rb[1].state == DS_GOTO) && (w.robot[1].goal == B2) &&
          (out.act[0].a == PUR_GOTO), "HT-DP-19", "GIT R1 B2");
    fx_node(&w, 1, B2);
    run(200, 3000);
    check((d.rb[1].state == DS_GOTO) && (w.robot[1].from == B2), "HT-DP-19", "B2'de bekler (parka dönmez)");
    (void)dispatch_add(&d, 72, A0, A4, 0, 0);
    (void)dispatch_terms(&d, &w, 72, 1, 0);
    run(3100, 3100);
    check(job_by_id(72)->robot == 1U, "HT-DP-19", "GIT'teki robot iş alır");
    check((dispatch_goto(&d, &w, 1, C2, 3200, &out) == 0) && (dispatch_goto(&d, &w, 3, BK1, 3200, &out) == 0), "HT-DP-19",
          "meşgul robot ve üs reddedilir");
    reset();
    only(1, 3);
    (void)dispatch_goto(&d, &w, 1, B2, 100, &out);
    fx_node(&w, 1, B2);
    run(200, 400);
    d.blocking = (uint16_t)(1U << 1);           // kilitlenme bekleme grafiği: biri R1'i bekliyor
    run(500, 500);
    check((d.rb[1].state == DS_TO_PARK) && (w.robot[1].goal == d.rb[1].park), "HT-DP-19", "yol kapatan GIT robotu parka çekilir");
    printf("PASS dispatch HT-DP-19 (A6..A10: en erken varış, son süre, sabit iş, parkta devir, operatör devri, GIT)\n");
}

static void test_sync(void)
{
    /* HT-DP-13 tam senkrondan sonra: yuvadakiler PARKED, diğerleri parka */
    reset();
    fx_node(&w, 1, A2);                         // R1 kutuda
    fx_node(&w, 2, P5);                         // R2 başka parkta (P5)
    (void)dispatch_add(&d, 3, A0, A4, 0, 0);
    memset(&out, 0, sizeof(out));
    dispatch_resync(&d, &w, 100, &out);
    check((job_by_id(3) == NULL) && (d.rb[2].state == DS_PARKED) && (d.rb[2].park == P5), "HT-DP-13", "iş tablosu boş; R2 P5'te PARKED");
    check((d.rb[1].state == DS_TO_PARK) && (d.rb[1].park != NODE_NONE) && (d.rb[1].park != P5) && (w.robot[1].goal == d.rb[1].park), "HT-DP-13",
          "R1 boş bir parka gönderildi");
    check((d.rb[3].state == DS_PARKED) && (d.rb[3].park == P3) && (d.rb[7].state == DS_NONE), "HT-DP-13", "evindeki R3 PARKED; YR'ye dokunulmaz");

    /* HT-DP-14 yolda-yüklü iş robota bağlanır */
    reset();
    fx_node(&w, 1, A2);
    memset(&out, 0, sizeof(out));
    check(dispatch_adopt(&d, &w, 9, A0, A4, 1, 1, 200, &out) == 1, "HT-DP-14", "kabul");
    check((job_by_id(9)->state == JOB_LOADED) && (job_by_id(9)->robot == 1U) && (d.rb[1].state == DS_TO_DROP) && (w.robot[1].goal == A4) &&
          has_act(DA_ROUTE, 1), "HT-DP-14", "LOADED, teslim rotası");
    check((dispatch_adopt(&d, &w, 9, A0, A4, 0, 2, 200, &out) == 0) && (dispatch_adopt(&d, &w, 10, A0, A4, 0, 7, 200, &out) == 0), "HT-DP-14",
          "aynı kimlik ya da YR: reddedilir");
    printf("PASS dispatch HT-DP-13..14 (senkron sonrası)\n");
}

/* ---------- kayıt yeniden oynatma ---------- */
static int read_dispatch(FILE *f)
{
    int v[10];

    memset(&d, 0, sizeof(d));
    for (uint8_t j = 0; j < JOB_MAX; ++j)
    {
        if (!fx_ints(f, v, 9))
        {
            return 0;
        }
        Job *J = &d.job[j];
        J->id = (uint16_t)v[0];
        J->pickup = (uint8_t)v[1];
        J->drop = (uint8_t)v[2];
        J->prio = (uint8_t)v[3];
        J->state = (uint8_t)v[4];
        J->robot = (uint8_t)v[5];
        J->enq_ms = (uint32_t)v[6];
        J->pin = (uint8_t)v[7];
        J->due_s = (uint16_t)v[8];
    }
    for (uint8_t r = 0; r <= W_ROBOTS; ++r)
    {
        if (!fx_ints(f, v, 10))
        {
            return 0;
        }
        DRobot *B = &d.rb[r];
        B->state = (uint8_t)v[0];
        B->job = (uint8_t)v[1];
        B->park = (uint8_t)v[2];
        B->resume = (uint8_t)v[3];
        B->nr = (uint8_t)v[4];
        B->pulled = (uint8_t)v[5];
        B->nr_since = (uint32_t)v[6];
        B->nr_try = (uint32_t)v[7];
        B->hand = (uint8_t)v[8];
        B->give = (uint8_t)v[9];
    }
    if (!fx_ints(f, v, 11))
    {
        return 0;
    }
    d.assigned = (uint32_t)v[0];
    d.done = (uint32_t)v[1];
    d.requeued = (uint32_t)v[2];
    d.no_path_skips = (uint32_t)v[3];
    d.kick = (uint8_t)v[4];
    d.off = (uint16_t)v[5];
    d.paused = (uint16_t)v[6];
    d.faulty = (uint16_t)v[7];
    d.late = (uint32_t)v[8];
    d.handovers = (uint32_t)v[9];
    d.blocking = (uint16_t)v[10];
    for (uint8_t r = 0; r <= W_ROBOTS; ++r)
    {
        if (!fx_ints(f, v, 2))
        {
            return 0;
        }
        d.vmax[r] = (uint16_t)v[0];
        d.fault_n[r] = (uint8_t)v[1];
    }
    return 1;
}

static void dump(FILE *o, int fn, int ret)
{
    fprintf(o, "%d %d | %u %u :", fn, ret, out.n, out.lost);
    for (uint8_t i = 0; i < out.n; ++i)
    {
        const DispAct *a = &out.act[i];
        fprintf(o, " %u %u %u %u %u", a->kind, a->robot, a->a, a->b, a->job);
    }
    fprintf(o, " |");
    for (uint8_t j = 0; j < JOB_MAX; ++j)
    {
        const Job *J = &d.job[j];
        fprintf(o, " %u %u %u %u %u %u %lu %u %u", J->id, J->pickup, J->drop, J->prio, J->state, J->robot, (unsigned long)J->enq_ms,
                J->pin, J->due_s);
    }
    for (uint8_t r = 0; r <= W_ROBOTS; ++r)
    {
        const DRobot *B = &d.rb[r];
        fprintf(o, " %u %u %u %u %u %u %lu %lu %u %u", B->state, B->job, B->park, B->resume, B->nr, B->pulled,
                (unsigned long)B->nr_since, (unsigned long)B->nr_try, B->hand, B->give);
    }
    fprintf(o, " %lu %lu %lu %lu %u %u %u %u %lu %lu %u", (unsigned long)d.assigned, (unsigned long)d.done, (unsigned long)d.requeued,
            (unsigned long)d.no_path_skips, d.kick, d.off, d.paused, d.faulty, (unsigned long)d.late, (unsigned long)d.handovers, d.blocking);
    for (uint8_t r = 0; r <= W_ROBOTS; ++r)
    {
        fprintf(o, " %u %u", d.vmax[r], d.fault_n[r]);
    }
    fx_dump_robots(o, &w);
    fprintf(o, "\n");
}

static unsigned replay(const char *in_path, const char *out_path)
{
    FILE *f = fopen(in_path, "r");
    FILE *o = fopen(out_path, "w");
    unsigned n = 0U;
    int a[6];

    check((f != NULL) && (o != NULL), "HT-DP-12", "kayıt dosyası açılmadı");
    while (fx_ints(f, a, 6))
    {
        check(fx_read_world(f, &w) && read_dispatch(f), "HT-DP-12", "kayıt satırı bozuk");
        memset(&out, 0, sizeof(out));
        int ret = 0;
        switch (a[0])
        {
            case 1:
                ret = dispatch_add(&d, (uint16_t)a[1], (uint8_t)a[2], (uint8_t)a[3], (uint8_t)a[4], (uint32_t)a[5]);
                break;
            case 2:
                ret = dispatch_step(&d, &w, (uint32_t)a[1], &out);
                break;
            case 3:
                ret = dispatch_loaded(&d, &w, (uint8_t)a[1], (uint32_t)a[2], &out);
                break;
            case 4:
                ret = dispatch_unloaded(&d, &w, (uint8_t)a[1], (uint32_t)a[2], &out);
                break;
            case 5:
                dispatch_kick(&d);
                break;
            case 6:
                ret = dispatch_set_active(&d, &w, (uint8_t)a[1], (uint8_t)a[2], (uint32_t)a[3], &out);   // K-25 seçim
                break;
            default:
                check(0, "HT-DP-12", "bilinmeyen çağrı");
                break;
        }
        dump(o, a[0], ret);
        ++n;
    }
    fclose(f);
    fclose(o);
    return n;
}

int main(int argc, char **argv)
{
    test_add_score();
    test_aging();
    test_assign();
    test_park();
    test_no_route();
    test_cycle();
    test_rescued();
    test_active();
    test_g3();
    test_sync();
    unsigned unit = checks;                             // birim kontrolleri (yeniden oynatma satırları ayrı sayılır)
    unsigned n = 0U;
    if (argc == 3)
    {
        n = replay(argv[1], argv[2]);
    }
    printf("PASS dispatch_test (%u kontrol, %u kayıtlı çağrı yeniden oynatıldı)\n", unit, n);
    return 0;
}
