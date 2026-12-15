/* A-12 robot yaşı + A-13 STOP + A-11 uzlaşma host testi: App/Src/{belief,reconcile,world,reserve,planner,depot_map}.c.
   1) HT-AG-01..06, HT-ST-01..03, HT-RC-01..08, HT-RC-10.
   2) Sayfa senaryolarının kaydettiği çağrıları yeniden oynatır (HT-RC-09: test_bf_js.js karşılaştırır).
   Kullanım: belief_test [<bf_calls.txt> <bf_c_out.txt>] */
#include "planner.h"
#include "reconcile.h"
#include "reserve.h"

#include "world_fix.h"

#include <stdlib.h>

static World w;
static Belief b;
static Staging st;
static RecOut ro;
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

static SensorMsg sens(uint8_t r, uint16_t seq, uint8_t loc)
{
    SensorMsg s;

    memset(&s, 0, sizeof(s));
    s.robot = r;
    s.robot_seq = seq;
    s.loc_id = loc;
    return s;
}

static void test_age(void)
{
    SensorMsg s;
    uint8_t own;

    /* HT-AG-01 400 / 410 ms */
    world_init(&w);
    belief_init(&b, 0);
    fx_lane(&w, 1, 1, 0);                       // R1 A1→A2 şeridinde
    w.rs[A2] = RS_RESERVED;                     // ve A2'yi ayırmış (son GRANT {A2})
    w.ro[A2] = 1U;
    w.robot[1].n_need = 1U;
    w.robot[1].need[0] = A2;
    w.rs[map_lane(0, 0)] = RS_OCCUPIED;         // arkasındaki A0→A1 şeridi: RELEASE'i kesintide kayboldu
    w.ro[map_lane(0, 0)] = 1U;
    s = sens(1, 1, map_lane(1, 0));
    check(belief_sensor(&b, &w, &s, 1000) == SA_APPLIED, "HT-AG-01", "SENSOR");
    check(belief_age_step(&b, &w, 1400) == 0U, "HT-AG-01", "400 ms: bilinir");
    check(belief_age_step(&b, &w, 1410) == (1U << 1), "HT-AG-01", "410 ms: UNKNOWN");
    check((b.rb[1].state == RB_UNKNOWN) && (w.rs[map_lane(1, 0)] == RS_UNCERTAIN) && (w.ro[map_lane(1, 0)] == 1U) &&
          (w.rs[A2] == RS_UNCERTAIN) && (b.unknown_events == 1U), "HT-AG-01", "kaynaklar UNCERTAIN, sahibi R1");
    check(belief_age_step(&b, &w, 1500) == 0U, "HT-AG-01", "bir kez sayılır");

    /* HT-AG-02 UNCERTAIN geçilmez, yeni GRANT yok */
    fx_node(&w, 2, A1);
    fx_route(&w, 2, 2, (const uint8_t[]){ A2, A3 });
    uint8_t need[NEED_MAX];
    uint8_t n = reserve_need(&w, 2, 1, need);
    check(reserve_check(&w, 2, need, n, RES_NONE, &own) == GC_BUSY, "HT-AG-02", "UNCERTAIN kaynak başkasına BUSY");
    Route rt;
    check(!planner_route(&w, 2, A1, A3, NULL, 0, &rt) || (rt.node[1] != A2), "HT-AG-02", "planlayıcı UNCERTAIN A2'den geçmez");
    check(!belief_can_grant(&b, 1) && belief_can_grant(&b, 2), "HT-AG-02", "UNKNOWN robota GRANT yok, diğerine var");

    /* HT-AG-03 tutarlı dönüş */
    s = sens(1, 2, map_lane(1, 0));
    check(belief_sensor(&b, &w, &s, 2000) == SA_RECOVERED, "HT-AG-03", "tutarlı: RECOVERED");
    check((b.rb[1].state == RB_KNOWN) && (w.rs[map_lane(1, 0)] == RS_OCCUPIED) && (w.rs[A2] == RS_RESERVED), "HT-AG-03",
          "bulunduğu şerit ve GRANT'taki A2 eski hâline (OCCUPIED / RESERVED)");
    check((w.rs[map_lane(0, 0)] == RS_FREE) && (w.ro[map_lane(0, 0)] == 0U), "HT-AG-03", "kesintide çıktığı A0→A1 boşaltıldı");

    /* HT-AG-04 tutarsız dönüş, sonra tutarlı */
    (void)belief_age_step(&b, &w, 2500);
    s = sens(1, 3, map_lane(4, 0));             // C0→C1: inançla çelişiyor
    check((belief_sensor(&b, &w, &s, 2600) == SA_QUARANTINE) && (b.rb[1].state == RB_QUARANTINED), "HT-AG-04", "tutarsız: karantina");
    check(w.rs[map_lane(1, 0)] == RS_UNCERTAIN, "HT-AG-04", "kaynaklar UNCERTAIN kalır");
    s = sens(1, 4, map_lane(1, 0));
    check(belief_sensor(&b, &w, &s, 2700) == SA_RECOVERED, "HT-AG-04", "sonraki tutarlı SENSOR: normale döner");

    /* HT-AG-05 robot_seq, diğer robotlar */
    s = sens(1, 4, map_lane(1, 0));
    check(belief_sensor(&b, &w, &s, 2800) == SA_OLD, "HT-AG-05", "aynı seq: OLD");
    s = sens(1, 3, map_lane(1, 0));
    check((belief_sensor(&b, &w, &s, 2800) == SA_OLD) && (b.sensor_old == 2U), "HT-AG-05", "eski seq: OLD, sayıldı");
    belief_init(&b, 0);
    s = sens(1, 65535, map_lane(1, 0));
    (void)belief_sensor(&b, &w, &s, 3000);
    s = sens(1, 0, map_lane(1, 0));
    check(belief_sensor(&b, &w, &s, 3100) == SA_APPLIED, "HT-AG-05", "65535 → 0 yeni");
    s = sens(2, 1, A1);
    (void)belief_sensor(&b, &w, &s, 3100);
    check((belief_age_step(&b, &w, 3500) == 0U) && (belief_age_step(&b, &w, 3510) == ((1U << 1) | (1U << 2))), "HT-AG-05",
          "yalnız yaşı geçenler");

    /* HT-AG-06 aralık */
    s = sens(9, 1, A1);
    check(belief_sensor(&b, &w, &s, 4000) == SA_BAD_ARG, "HT-AG-06", "robot 9");
    s = sens(1, 9, 63);
    check(belief_sensor(&b, &w, &s, 4000) == SA_BAD_ARG, "HT-AG-06", "kaynak 63");
    printf("PASS belief HT-AG-01..06 (yaş, UNCERTAIN, dönüş, karantina)\n");
}

static void test_stop(void)
{
    world_init(&w);
    belief_init(&b, 0);
    SensorMsg s0 = sens(3, 1, 16);
    (void)belief_sensor(&b, &w, &s0, 900);      // R3 sahada (SENSOR'ü geliyor)
    check((stop_request(&b, 3, 1000) == 1U) && b.rb[3].stopped && !belief_can_grant(&b, 3), "HT-ST-01", "STOP R3: kuşak 1, GRANT yok");
    check(stop_due(&b, 1099) == 0U, "HT-ST-01", "99 ms: tekrar yok");
    check(stop_due(&b, 1100) == (1U << 3), "HT-ST-01", "100 ms: tekrar");
    SensorMsg s = sens(3, 2, 16);
    s.stop_gen_seen = 1U;
    (void)belief_sensor(&b, &w, &s, 1150);
    check(stop_due(&b, 1300) == 0U, "HT-ST-01", "robot gördü: tekrar biter");
    check(stop_request(&b, 0xFF, 2000) == 2U, "HT-ST-02", "STOP ALL kuşak 2");
    check(b.rb[1].stopped && b.rb[8].stopped && (b.rb[5].stop_gen == 2U), "HT-ST-02", "hepsi durdu, aynı kuşak");
    check((stop_due(&b, 2200) & (1U << 8)) == 0U, "HT-ST-02", "hiç SENSOR'ü gelmemiş robota tekrar yok");
    stop_resume(&b, 3);
    check(belief_can_grant(&b, 3) && !belief_can_grant(&b, 4), "HT-ST-02", "RESUME yalnız R3");
    b.stop_counter = 255U;
    check(stop_request(&b, 1, 3000) == 1U, "HT-ST-03", "255'ten sonra 1 (0 kullanılmaz)");
    printf("PASS stop HT-ST-01..03\n");
}

/* WORLD_SYNC yükü kurucu */
static uint8_t pay[117];
static uint8_t plen;
static void part(uint8_t id, uint8_t kind)
{
    pay[0] = id;
    pay[1] = 0;
    pay[2] = 1;
    pay[3] = kind;
    plen = 4U;
}
static void robot_rec(uint8_t r, uint8_t kind, uint8_t loc, uint8_t toward)
{
    const uint8_t rec[9] = { r, kind, loc, 0, toward, 0, 0, 0, 0 };
    memcpy(&pay[plen], rec, 9);
    plen = (uint8_t)(plen + 9U);
}

static void test_reconcile(void)
{
    /* HT-RC-01 parçalar */
    world_init(&w);
    belief_init(&b, 1);
    memset(&st, 0, sizeof(st));
    part(7, 1);
    check(reconcile_part(&st, pay, plen) == SP_BAD_ID, "HT-RC-01", "senkron yokken parça");
    reconcile_begin(&st, SR_BOOT, 7, 1000);
    part(6, 1);
    check(reconcile_part(&st, pay, plen) == SP_BAD_ID, "HT-RC-01", "eski sync_id");
    part(7, 1);
    robot_rec(1, 0, P1, 0);
    pay[plen++] = 0;
    check(reconcile_part(&st, pay, plen) == SP_BAD_REC, "HT-RC-01", "kayıt boyu 9'un katı değil");
    part(7, 1);
    robot_rec(1, 0, P1, 0);
    check(reconcile_part(&st, pay, plen) == SP_STORED, "HT-RC-01", "ROBOTS saklandı");
    part(7, 4);
    pay[4] = 2;
    pay[5] = 0;
    pay[6] = 0;
    plen = 7U;
    check(reconcile_part(&st, pay, plen) == SP_END_MISMATCH, "HT-RC-01", "END toplamı tutmadı");
    pay[4] = 1;
    check(reconcile_part(&st, pay, plen) == SP_END_OK, "HT-RC-01", "END tuttu");

    /* HT-RC-02 bütçe */
    reconcile_begin(&st, SR_BOOT, 8, 5000);
    check(!reconcile_expired(&st, 7000) && reconcile_expired(&st, 7001), "HT-RC-02", "2000 ms dahil, 2001 bitti");

    /* HT-RC-03 tam senkron */
    world_init(&w);
    belief_init(&b, 1);
    w.closed[MAP_B2] = 1U;                       // deprem kapatması korunmalı
    w.robot[1].grant_gen = 9U;
    reconcile_begin(&st, SR_BOOT, 9, 0);
    part(9, 1);
    robot_rec(1, 0, A1, 0);                      // kutuda
    robot_rec(2, 1, (uint8_t)map_lane(2, 0), A3);// A2→A3 şeridinde
    robot_rec(3, 2, (uint8_t)map_safe(4), C1);   // C0–C1 güvenlik şeridinde, C1'e doğru
    (void)reconcile_part(&st, pay, plen);
    part(9, 2);
    { const uint8_t o[5] = { 4, 6, 0, 1, 128 }; memcpy(&pay[plen], o, 5); plen = (uint8_t)(plen + 5U); }
    (void)reconcile_part(&st, pay, plen);
    part(9, 4);
    pay[4] = 3;
    pay[5] = 1;
    pay[6] = 0;
    plen = 7U;
    check(reconcile_part(&st, pay, plen) == SP_END_OK, "HT-RC-03", "END");
    check(reconcile_apply(&st, &w, &b, 0, &ro) == 0U, "HT-RC-03", "çelişki 0");
    check((w.rs[A1] == RS_OCCUPIED) && (w.ro[A1] == 1U) && (w.robot[1].edge == NODE_NONE) && (b.rb[1].state == RB_KNOWN), "HT-RC-03", "R1 A1'de");
    check((w.robot[2].edge == 2U) && (w.robot[2].dir == 0U) && (w.robot[2].from == A3) && (w.ro[map_lane(2, 0)] == 2U), "HT-RC-03",
          "R2 A2→A3 şeridinde, karar düğümü A3");
    check((w.robot[3].safe == 1U) && (w.robot[3].from == C1) && (w.ro[map_safe(4)] == 3U), "HT-RC-03", "R3 güvenlik şeridinde");
    check((b.rb[4].state == RB_UNKNOWN) && (w.rs[P4] == RS_FREE), "HT-RC-03", "staging'de olmayan R4 UNKNOWN, eski yuvası boş");
    check((w.edge_obs[6] == 4U) && (ro.n_obs_new == 1U) && (w.closed[MAP_B2] == 1U) && (w.robot[1].grant_gen == 0U), "HT-RC-03",
          "engel kuruldu, kapatma korundu, GRANT kuşağı sıfır");

    /* HT-RC-10 (H-76): kart eski oturumda READY kalmışken yeni PC bağlanır; PC robot_seq'i 0'dan sayar. Tam senkron
       (LINK) SENSOR sırasını sıfırlar: seq 1 kabul edilir. Denetim senkronu (QUAKE) sıfırlamaz: seq 1 eski. */
    {
        SensorMsg s;
        world_init(&w);
        belief_init(&b, 0);
        fx_node(&w, 1, A1);
        b.rb[1].seen = 1U;
        b.rb[1].robot_seq = 1500U;              // önceki PC oturumunun son SENSOR'ü
        reconcile_begin(&st, SR_LINK, 13, 0);
        part(13, 1);
        robot_rec(1, 0, A1, 0);
        (void)reconcile_part(&st, pay, plen);
        part(13, 4);
        pay[4] = 1;
        pay[5] = 0;
        pay[6] = 0;
        plen = 7U;
        (void)reconcile_part(&st, pay, plen);
        check(reconcile_apply(&st, &w, &b, 0, &ro) == 0U, "HT-RC-10", "LINK senkronu çelişkisiz");
        s = sens(1, 1, A1);
        check(belief_sensor(&b, &w, &s, 100) == SA_APPLIED, "HT-RC-10", "tam senkrondan sonra seq 1 kabul");
        check((b.rb[1].state == RB_KNOWN) && (b.rb[1].robot_seq == 1U), "HT-RC-10", "R1 bilinir, sıra 1");

        world_init(&w);
        belief_init(&b, 0);
        fx_node(&w, 1, A1);
        b.rb[1].seen = 1U;
        b.rb[1].robot_seq = 1500U;
        reconcile_begin(&st, SR_QUAKE, 14, 0);
        part(14, 1);
        robot_rec(1, 0, A1, 0);
        (void)reconcile_part(&st, pay, plen);
        part(14, 4);
        pay[4] = 1;
        pay[5] = 0;
        pay[6] = 0;
        plen = 7U;
        (void)reconcile_part(&st, pay, plen);
        (void)reconcile_apply(&st, &w, &b, 1, &ro);
        check(belief_sensor(&b, &w, &s, 200) == SA_OLD, "HT-RC-10", "denetim senkronu sırayı korur: seq 1 eski");
    }

    /* HT-RC-04..06 çelişkiler */
    world_init(&w);
    belief_init(&b, 1);
    reconcile_begin(&st, SR_LINK, 10, 0);
    part(10, 1);
    robot_rec(1, 0, A2, 0);
    robot_rec(2, 0, A2, 0);                      // aynı kutu
    robot_rec(3, 1, A1, A2);                     // şerit türü ama kutu numarası
    robot_rec(4, 2, (uint8_t)map_safe(MAP_Z1), B2); // dar geçitte güvenlik şeridi yok
    robot_rec(5, 1, (uint8_t)map_lane(0, 0), C0);// toward kenarın ucu değil
    robot_rec(1, 0, A3, 0);                      // R1 ikinci kez
    (void)reconcile_part(&st, pay, plen);
    part(10, 4);
    pay[4] = 6;
    pay[5] = 0;
    pay[6] = 0;
    plen = 7U;
    (void)reconcile_part(&st, pay, plen);
    check(reconcile_apply(&st, &w, &b, 0, &ro) == 5U, "HT-RC-04", "5 çelişki");
    check((w.rs[A2] == RS_UNCERTAIN) && (b.rb[1].state == RB_QUARANTINED) && (b.rb[2].state == RB_QUARANTINED), "HT-RC-04",
          "aynı kutuda iki robot: ikisi de karantina, kaynak UNCERTAIN");
    check((b.rb[3].state == RB_QUARANTINED) && (b.rb[4].state == RB_QUARANTINED) && (b.rb[5].state == RB_QUARANTINED), "HT-RC-05",
          "geçersiz konumlar karantina");
    check(w.rs[A3] == RS_FREE, "HT-RC-06", "ikinci R1 kaydı uygulanmadı");

    /* HT-RC-07 denetim senkronu */
    world_init(&w);
    belief_init(&b, 0);
    fx_node(&w, 1, A1);
    fx_node(&w, 2, A3);
    reconcile_begin(&st, SR_QUAKE, 11, 0);
    part(11, 1);
    robot_rec(1, 0, A1, 0);                      // tutarlı
    robot_rec(2, 0, C3, 0);                      // tutarsız, C3 boş
    robot_rec(3, 0, A1, 0);                      // tutarsız, A1 R1'in
    (void)reconcile_part(&st, pay, plen);
    part(11, 4);
    pay[4] = 3;
    pay[5] = 0;
    pay[6] = 0;
    plen = 7U;
    (void)reconcile_part(&st, pay, plen);
    check(reconcile_apply(&st, &w, &b, 1, &ro) == 2U, "HT-RC-07", "2 tutarsız robot");
    check((b.rb[1].state == RB_KNOWN) && (w.ro[A1] == 1U), "HT-RC-07", "tutarlı R1 dokunulmadı");
    check((b.rb[2].state == RB_QUARANTINED) && (w.rs[A3] == RS_UNCERTAIN) && (w.rs[C3] == RS_OCCUPIED) && (w.ro[C3] == 2U) &&
          (w.robot[2].from == C3), "HT-RC-07", "R2 karantina, eski kutu UNCERTAIN, C3 OCCUPIED");
    check(ro.violations == 1U, "HT-RC-07", "R3 başkasının kaynağında: ihlal (ctrl SAFE)");

    /* HT-RC-08 engeller */
    world_init(&w);
    belief_init(&b, 0);
    w.edge_obs[2] = 3U;
    reconcile_begin(&st, SR_QUAKE, 12, 0);
    part(12, 2);
    { const uint8_t o[10] = { 3, 2, 0, 1, 10, 5, 9, 0, 3, 200 }; memcpy(&pay[plen], o, 10); plen = (uint8_t)(plen + 10U); }
    (void)reconcile_part(&st, pay, plen);
    part(12, 4);
    pay[4] = 0;
    pay[5] = 2;
    pay[6] = 0;
    plen = 7U;
    (void)reconcile_part(&st, pay, plen);
    (void)reconcile_apply(&st, &w, &b, 1, &ro);
    check((ro.n_obs_new == 1U) && (ro.obs_new[0].obs_id == 5U) && (w.edge_obs[9] == 5U) && (w.edge_obs[2] == 3U), "HT-RC-08",
          "denetim: yeni engel eklendi, bilinen kaldı");
    printf("PASS reconcile HT-RC-01..08, HT-RC-10\n");
}

/* ---------- kayıt yeniden oynatma: "fn args | dünya | inanç" yerine yalnız JS'in ürettiği çağrı dizisi
   (dünya ve inanç senaryo başında R ile sıfırlanır, durum iki tarafta aynı çağrılarla ilerler) ---------- */
static void dump(FILE *o, int ret)
{
    fprintf(o, "%d |", ret);
    for (uint8_t x = 0; x < MAP_RES; ++x)
    {
        fprintf(o, " %u", w.rs[x]);
    }
    fprintf(o, " |");
    for (uint8_t x = 0; x < MAP_RES; ++x)
    {
        fprintf(o, " %u", w.ro[x]);
    }
    fprintf(o, " |");
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        const RobotBelief *B = &b.rb[r];
        fprintf(o, " %u %u %u %u %u %u %u", B->state, B->stopped, B->stop_gen, w.robot[r].from, w.robot[r].edge, w.robot[r].dir,
                w.robot[r].safe);
    }
    fprintf(o, " | %lu %lu %lu %lu %u\n", (unsigned long)b.unknown_events, (unsigned long)b.recovered, (unsigned long)b.quarantines,
            (unsigned long)b.sensor_old, b.stop_counter);
}

static unsigned replay(const char *in_path, const char *out_path)
{
    FILE *f = fopen(in_path, "r");
    FILE *o = fopen(out_path, "w");
    char op[4];
    unsigned n = 0U;

    check((f != NULL) && (o != NULL), "HT-RC-09", "kayıt dosyası");
    while (fscanf(f, "%3s", op) == 1)
    {
        unsigned v[12];
        int ret = 0;
        if (op[0] == 'R')                       // senaryo başı: dünya ve inanç (boot_unknown)
        {
            check(fscanf(f, "%u", &v[0]) == 1, "HT-RC-09", "R");
            world_init(&w);
            belief_init(&b, (uint8_t)v[0]);
        }
        else if (op[0] == 'N')                  // robotu kutuya koy (senaryo kurulumu)
        {
            check(fscanf(f, "%u %u", &v[0], &v[1]) == 2, "HT-RC-09", "N");
            fx_node(&w, (uint8_t)v[0], (uint8_t)v[1]);
        }
        else if (op[0] == 'L')                  // robotu şeride koy
        {
            check(fscanf(f, "%u %u %u", &v[0], &v[1], &v[2]) == 3, "HT-RC-09", "L");
            fx_lane(&w, (uint8_t)v[0], (uint8_t)v[1], (uint8_t)v[2]);
        }
        else if (op[0] == 'V')                  // kaynak durumu (kurulum): x sahip durum
        {
            check(fscanf(f, "%u %u %u", &v[0], &v[1], &v[2]) == 3, "HT-RC-09", "V");
            w.ro[v[0]] = (uint8_t)v[1];
            w.rs[v[0]] = (uint8_t)v[2];
        }
        else if (op[0] == 'O')                  // bilinen engel (kurulum): kenar kimlik
        {
            check(fscanf(f, "%u %u", &v[0], &v[1]) == 2, "HT-RC-09", "O");
            w.edge_obs[v[0]] = (uint8_t)v[1];
        }
        else if (op[0] == 'G')                  // robotun son GRANT kümesi (kurulum): r n x…
        {
            check((fscanf(f, "%u %u", &v[0], &v[1]) == 2) && (v[1] <= NEED_MAX), "HT-RC-09", "G");
            w.robot[v[0]].n_need = (uint8_t)v[1];
            for (unsigned i = 0; i < v[1]; ++i)
            {
                check(fscanf(f, "%u", &v[2]) == 1, "HT-RC-09", "G x");
                w.robot[v[0]].need[i] = (uint8_t)v[2];
            }
        }
        else if (op[0] == 'S')                  // SENSOR: robot seq loc gseen sseen now
        {
            for (int i = 0; i < 6; ++i)
            {
                check(fscanf(f, "%u", &v[i]) == 1, "HT-RC-09", "S");
            }
            SensorMsg s = sens((uint8_t)v[0], (uint16_t)v[1], (uint8_t)v[2]);
            s.grant_gen_seen = (uint8_t)v[3];
            s.stop_gen_seen = (uint8_t)v[4];
            ret = belief_sensor(&b, &w, &s, v[5]);
        }
        else if (op[0] == 'A')
        {
            check(fscanf(f, "%u", &v[0]) == 1, "HT-RC-09", "A");
            ret = belief_age_step(&b, &w, v[0]);
        }
        else if (op[0] == 'T')                  // STOP target now
        {
            check(fscanf(f, "%u %u", &v[0], &v[1]) == 2, "HT-RC-09", "T");
            ret = stop_request(&b, (uint8_t)v[0], v[1]);
        }
        else if (op[0] == 'U')
        {
            check(fscanf(f, "%u", &v[0]) == 1, "HT-RC-09", "U");
            stop_resume(&b, (uint8_t)v[0]);
        }
        else if (op[0] == 'D')
        {
            check(fscanf(f, "%u", &v[0]) == 1, "HT-RC-09", "D");
            ret = stop_due(&b, v[0]);
        }
        else if (op[0] == 'B')                  // senkron başı: reason id now
        {
            check(fscanf(f, "%u %u %u", &v[0], &v[1], &v[2]) == 3, "HT-RC-09", "B");
            reconcile_begin(&st, (uint8_t)v[0], (uint8_t)v[1], v[2]);
        }
        else if (op[0] == 'P')                  // parça: len bayt…
        {
            uint8_t p[117];
            check((fscanf(f, "%u", &v[0]) == 1) && (v[0] <= 117U), "HT-RC-09", "P");
            for (unsigned i = 0; i < v[0]; ++i)
            {
                unsigned x;
                check(fscanf(f, "%u", &x) == 1, "HT-RC-09", "P bayt");
                p[i] = (uint8_t)x;
            }
            ret = reconcile_part(&st, p, (uint8_t)v[0]);
        }
        else if (op[0] == 'X')                  // uygula: audit
        {
            check(fscanf(f, "%u", &v[0]) == 1, "HT-RC-09", "X");
            ret = reconcile_apply(&st, &w, &b, (uint8_t)v[0], &ro);
            ret = ret * 1000 + ro.violations * 100 + ro.n_obs_new * 10 + (ro.quarantined != 0U);
        }
        else
        {
            check(0, "HT-RC-09", "bilinmeyen işlem");
        }
        dump(o, ret);
        ++n;
    }
    fclose(f);
    fclose(o);
    return n;
}

int main(int argc, char **argv)
{
    test_age();
    test_stop();
    test_reconcile();
    unsigned unit = checks;
    unsigned n = 0U;
    if (argc == 3)
    {
        n = replay(argv[1], argv[2]);
    }
    printf("PASS belief_test (%u kontrol, %u kayıtlı çağrı yeniden oynatıldı)\n", unit, n);
    return 0;
}
