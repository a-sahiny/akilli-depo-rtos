/* A-06 rezervasyon + A-07 olaylar ve değişmezler host testi: App/Src/{reserve,world,depot_map}.c.
   1) Elle kurulan dünyalarda HT-RS-01..14 ve HT-WO-01..15.
   2) Sayfadaki depo modelinin kaydettiği çağrıları yeniden oynatır, sonuçları yazar (HT-RS-16: test_rs_js.js aynı
      satırları JS eşinden üretir ve karşılaştırır).
   Kullanım: reserve_test [<rs_calls.txt> <rs_c_out.txt>] */
#include "reserve.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { A0 = 0, A1, A2, A3, A4, B0, B2, B4, C0, C1, C2, C3, C4, P1, P2, P3, P4, P5, P6, BK1, BK2 };

static World w;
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

/* Robotun bulunduğu kaynağı bırakır (yer değiştirmeden önce). */
static void leave(uint8_t r)
{
    uint8_t x = world_pose_res(&w, r);

    if (w.ro[x] == r)
    {
        w.rs[x] = RS_FREE;
        w.ro[x] = 0U;
    }
}

static void put_node(uint8_t r, uint8_t n)
{
    WRobot *R = &w.robot[r];

    leave(r);
    R->from = n;
    R->edge = NODE_NONE;
    R->safe = 0U;
    w.rs[n] = RS_OCCUPIED;
    w.ro[n] = r;
}

/* e kenarının d yönlü şeridinde, durma çizgisinde; karar düğümü şeridin sonu. */
static void put_lane(uint8_t r, uint8_t e, uint8_t d)
{
    WRobot *R = &w.robot[r];
    uint8_t x = map_lane(e, d);

    leave(r);
    R->edge = e;
    R->dir = d;
    R->safe = 0U;
    R->from = (d == 0U) ? map_edges[e].b : map_edges[e].a;
    w.rs[x] = RS_OCCUPIED;
    w.ro[x] = r;
}

static void route(uint8_t r, uint8_t n, const uint8_t *nodes)
{
    WRobot *R = &w.robot[r];

    R->n_route = n;
    memcpy(R->route, nodes, n);
    R->goal = (n > 0U) ? nodes[n - 1U] : R->from;
}

static int same(const uint8_t *a, uint8_t na, const uint8_t *b, uint8_t nb)
{
    return (na == nb) && (memcmp(a, b, na) == 0);
}

static uint8_t lane(uint8_t u, uint8_t v)
{
    return map_hop_res(u, v);
}

static void zone_close(void)
{
    w.closed[map_lane(MAP_Z1, 0U)] = 1U;
    w.closed[MAP_B2] = 1U;
    w.closed[map_lane(MAP_Z2, 0U)] = 1U;
}

/* need hesapla, denetle, GRANT gönderilmiş say (commit). Sonuç GrantCheck. */
static GrantCheck grant(uint8_t r, int prevent, uint8_t task_res, uint8_t *owner)
{
    uint8_t need[NEED_MAX];
    uint8_t n = reserve_need(&w, r, prevent, need);
    GrantCheck g = reserve_check(&w, r, need, n, task_res, owner);

    if (g == GC_OK)
    {
        reserve_commit(&w, r, need, n);
    }
    return g;
}

static void test_reserve(void)
{
    uint8_t need[NEED_MAX];
    uint8_t own;

    /* HT-RS-01 aynı kaynağa iki istek */
    world_init(&w);
    put_lane(1, 0, 0);                              // A0→A1, D = A1
    route(1, 1, (const uint8_t[]){ A2 });
    put_lane(2, 1, 1);                              // A2→A1, D = A1
    route(2, 1, (const uint8_t[]){ A0 });
    check(grant(1, 1, RES_NONE, &own) == GC_OK, "HT-RS-01", "R1 {A1, A1→A2}");
    check((grant(2, 1, RES_NONE, &own) == GC_BUSY) && (own == 1U), "HT-RS-01", "R2 BUSY, sahibi R1");

    /* HT-RS-02 kavşak + çıkış ikisi ya da hiçbiri */
    world_init(&w);
    put_lane(1, 0, 0);
    route(1, 1, (const uint8_t[]){ A2 });
    put_lane(3, 1, 0);                              // R3 A1→A2 şeridinde: R1'in çıkışı dolu
    check((grant(1, 1, RES_NONE, &own) == GC_BUSY) && (own == 3U), "HT-RS-02", "çıkış dolu: BUSY");
    check((w.rs[A1] == RS_FREE) && (w.robot[1].grant_gen == 0U), "HT-RS-02", "kavşak da ayrılmadı");

    /* HT-RS-03 yön başına ayrı şerit */
    world_init(&w);
    put_lane(1, 0, 0);                              // D = A1, sonra A1→A2
    route(1, 1, (const uint8_t[]){ A2 });
    put_lane(2, 2, 1);                              // A3→A2, D = A2, sonra A2→A1
    route(2, 1, (const uint8_t[]){ A1 });
    check(grant(2, 1, RES_NONE, &own) == GC_OK, "HT-RS-03", "R2 {A2, A2→A1}");
    check(grant(1, 1, RES_NONE, &own) == GC_OK, "HT-RS-03", "R1 {A1, A1→A2}: karşı şerit ayrı kaynak");
    check((w.ro[lane(A1, A2)] == 1U) && (w.ro[lane(A2, A1)] == 2U), "HT-RS-03", "iki şerit iki sahip");

    /* HT-RS-04 dar bölge zinciri; HT-RS-05 hiçbiri; HT-RS-06 önleme kapalı */
    world_init(&w);
    put_lane(1, 1, 0);                              // A1→A2, D = A2
    route(1, 3, (const uint8_t[]){ B2, C2, C1 });
    {
        const uint8_t exp[] = { A2, (uint8_t)map_lane(MAP_Z1, 0U), B2, (uint8_t)map_lane(MAP_Z2, 0U), C2, lane(C2, C1) };
        uint8_t n = reserve_need(&w, 1, 1, need);
        check(same(need, n, exp, 6U), "HT-RS-04", "zincir {A2, Z1, B2, Z2, C2, C2→C1}");
        const uint8_t exp2[] = { A2, (uint8_t)map_lane(MAP_Z1, 0U) };
        n = reserve_need(&w, 1, 0, need);
        check(same(need, n, exp2, 2U), "HT-RS-06", "önleme kapalı: {A2, Z1}");
    }
    put_lane(3, MAP_Z2, 1);                         // R3 Z2'de (C2→B2)
    check((grant(1, 1, RES_NONE, &own) == GC_BUSY) && (own == 3U), "HT-RS-05", "Z2 dolu: zincir BUSY");
    check((w.rs[A2] == RS_FREE) && (w.rs[map_lane(MAP_Z1, 0U)] == RS_FREE) && (w.rs[MAP_B2] == RS_FREE), "HT-RS-05",
          "zincirin hiçbir parçası ayrılmadı");
    leave(3);
    put_lane(3, 6, 0);                              // başka yere (C2→C3)
    check(grant(1, 1, RES_NONE, &own) == GC_OK, "HT-RS-04", "Z2 boşalınca altısı birlikte");
    check((w.robot[1].n_need == 6U) && (w.rs[C2] == RS_RESERVED) && (w.ro[lane(C2, C1)] == 1U), "HT-RS-04", "altısı R1'e ayrıldı");

    /* HT-RS-07 kapalı bölge; HT-RS-08 içerideki çıkabilir */
    world_init(&w);
    zone_close();
    put_lane(1, 1, 0);
    route(1, 2, (const uint8_t[]){ B2, C2 });
    check(grant(1, 1, RES_NONE, &own) == GC_CLOSED, "HT-RS-07", "dışarıdaki robot: CLOSED");
    put_lane(2, MAP_Z1, 0);                         // R2 Z1'in içinde (A2→B2), D = B2
    route(2, 2, (const uint8_t[]){ C2, C3 });
    check(grant(2, 1, RES_NONE, &own) == GC_OK, "HT-RS-08", "içerideki robot {B2, Z2, C2, C2→C3} alır");

    /* HT-RS-09 engelli şerit; HT-RS-10 görevli YR istisnası */
    world_init(&w);
    w.edge_obs[1] = 3U;                             // A1–A2'de engel
    put_lane(1, 0, 0);
    route(1, 1, (const uint8_t[]){ A2 });
    check(grant(1, 1, RES_NONE, &own) == GC_BLOCKED, "HT-RS-09", "engelli şerit: BLOCKED");
    put_lane(7, 0, 0);                              // YR1 aynı yerde (R1'i kaldır)
    leave(1);
    route(7, 1, (const uint8_t[]){ A2 });
    check(grant(7, 1, lane(A1, A2), &own) == GC_OK, "HT-RS-10", "görevli YR görev şeridine girer");

    /* HT-RS-11 güvenlik şeridi izni */
    world_init(&w);
    put_lane(1, 2, 0);                              // koridor e2
    check(reserve_safety_ok(&w, 1, 0) == 1, "HT-RS-11", "koridorda boş güvenlik şeridi");
    w.rs[map_safe(2)] = RS_OCCUPIED;
    w.ro[map_safe(2)] = 2U;
    check(reserve_safety_ok(&w, 1, 0) == 0, "HT-RS-11", "güvenlik şeridi dolu");
    put_lane(1, 8, 0);                              // servis koridoru e8
    check((reserve_safety_ok(&w, 1, 0) == 0) && (reserve_safety_ok(&w, 1, 1) == 1), "HT-RS-11",
          "servis koridorunda yalnız YR'ye yol verirken");
    put_lane(1, MAP_Z1, 0);
    check(reserve_safety_ok(&w, 1, 1) == 0, "HT-RS-11", "dar geçitte güvenlik şeridi yok");

    /* HT-RS-12 girilmemiş kaynakların bırakılması */
    world_init(&w);
    put_lane(1, 1, 0);
    route(1, 3, (const uint8_t[]){ B2, C2, C1 });
    check(grant(1, 1, RES_NONE, &own) == GC_OK, "HT-RS-12", "zincir verildi");
    uint8_t g = w.robot[1].grant_gen;
    check(world_enter(&w, 1, 1, EV_ENTER_NODE, A2, lane(A1, A2), g) == EVR_APPLIED, "HT-RS-12", "A2'ye girdi");
    check(world_release(&w, 1, 2, lane(A1, A2)) == EVR_APPLIED, "HT-RS-12", "A1→A2 bıraktı");
    check(world_enter(&w, 1, 3, EV_ENTER_LANE, (uint8_t)map_lane(MAP_Z1, 0U), A2, g) == EVR_APPLIED, "HT-RS-12", "Z1'e girdi");
    check(reserve_drop_unentered(&w, 1) == 4U, "HT-RS-12", "B2, Z2, C2, C2→C1 bırakıldı");
    check((w.rs[A2] == RS_OCCUPIED) && (w.rs[map_lane(MAP_Z1, 0U)] == RS_OCCUPIED) && (w.rs[MAP_B2] == RS_FREE), "HT-RS-12",
          "girilenler OCCUPIED kaldı");

    /* HT-RS-13 yuvadan çıkış; istasyon kutusundan çıkış */
    world_init(&w);
    route(1, 2, (const uint8_t[]){ A1, A2 });       // R1 P1'de
    {
        const uint8_t exp[] = { A1, lane(A1, A2) };
        uint8_t n = reserve_need(&w, 1, 1, need);
        check(same(need, n, exp, 2U), "HT-RS-13", "P1'den {A1, A1→A2}");
    }
    put_node(2, A0);                                // Y1 istasyonunda
    route(2, 1, (const uint8_t[]){ A1 });
    {
        const uint8_t exp[] = { lane(A0, A1) };
        uint8_t n = reserve_need(&w, 2, 1, need);
        check(same(need, n, exp, 1U), "HT-RS-13", "istasyondan yalnız çıkış şeridi (kutu zaten robotta)");
    }

    /* HT-RS-14 TX dolu: commit yok -> hiçbir kaynak ayrılmaz */
    world_init(&w);
    put_lane(1, 0, 0);
    route(1, 1, (const uint8_t[]){ A2 });
    {
        uint8_t n = reserve_need(&w, 1, 1, need);
        check(reserve_check(&w, 1, need, n, RES_NONE, &own) == GC_OK, "HT-RS-14", "denetim geçer");
        check((w.rs[A1] == RS_FREE) && (w.rs[lane(A1, A2)] == RS_FREE) && (w.robot[1].grant_gen == 0U), "HT-RS-14",
              "GRANT kuyruğa girmedi: rezervasyon yok, gen artmadı");
    }
    /* HT-RS-15 savunma dalı: küme robotun zaten içinde olduğu kaynağı içerirse OCCUPIED kalır (RESERVED'e düşmez).
       Gerçek akışta oluşmaz (küme hep önündeki kaynaklar); senaryolar bu dalı çalıştırmadığı için ayrıca sınanır. */
    world_init(&w);
    put_node(1, A1);
    {
        const uint8_t s[2] = { A1, lane(A1, A2) };
        reserve_commit(&w, 1, s, 2);
        check((w.rs[A1] == RS_OCCUPIED) && (w.rs[lane(A1, A2)] == RS_RESERVED) && (w.ro[A1] == 1U), "HT-RS-15",
              "kendi kutusu OCCUPIED kaldı, şerit RESERVED");
    }
    /* HT-RS-17 yolsuz robot (A-09): şeritte, rota boş ve hedef karar kutusu değil → istenecek kaynak yok, kavşağa girmez */
    world_init(&w);
    put_lane(1, 0, 0);                                  // A0→A1, karar kutusu A1
    w.robot[1].goal = C0;
    w.robot[1].n_route = 0U;
    check((reserve_need(&w, 1, 1, need) == 0U) && (grant(1, 1, RES_NONE, &own) == GC_NONE), "HT-RS-17",
          "yolsuz: need boş, GC_NONE (durma çizgisinde bekler)");
    w.robot[1].goal = A1;
    check((reserve_need(&w, 1, 1, need) == 1U) && (need[0] == A1), "HT-RS-17", "hedef karar kutusuysa {A1}");
    printf("PASS reserve HT-RS-01..15, 17\n");
}

static void all_locs(SensorLoc *loc)
{
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        loc[r].valid = 1U;
        loc[r].res = world_pose_res(&w, r);
    }
}

static void test_world(void)
{
    uint8_t own;
    SensorLoc loc[W_ROBOTS + 1U];
    InvReport inv;

    /* HT-WO-01..03 GRANT'sız / yanlış gen / başkasının */
    world_init(&w);
    put_node(1, A1);
    route(1, 1, (const uint8_t[]){ A2 });
    check(world_enter(&w, 1, 10, EV_ENTER_LANE, lane(A1, A2), A1, 0) == EVR_VIOLATION, "HT-WO-01", "GRANT'sız giriş");
    check((w.ev_violations == 1U) && (w.rs[lane(A1, A2)] == RS_FREE), "HT-WO-01", "dünya değişmedi, ihlal sayıldı");
    check(grant(1, 1, RES_NONE, &own) == GC_OK, "HT-WO-02", "GRANT {A1→A2}");
    check(world_enter(&w, 1, 11, EV_ENTER_LANE, lane(A1, A2), A1, (uint8_t)(w.robot[1].grant_gen + 1U)) == EVR_VIOLATION,
          "HT-WO-02", "yanlış grant_gen");
    put_lane(2, 3, 1);                              // R2 A4→A3, D = A3: A3→A2 R2'ye verilsin
    route(2, 1, (const uint8_t[]){ A2 });
    check(grant(2, 1, RES_NONE, &own) == GC_OK, "HT-WO-03", "R2 {A3, A3→A2}");
    check(world_enter(&w, 1, 12, EV_ENTER_NODE, A3, RES_NONE, w.robot[1].grant_gen) == EVR_VIOLATION, "HT-WO-03",
          "başkasına ayrılmış kutuya giriş");

    /* HT-WO-04 ENTER_LANE; HT-WO-05 ENTER_NODE; HT-WO-06 GRANT dışı kutu */
    check(world_enter(&w, 1, 13, EV_ENTER_LANE, lane(A1, A2), A1, w.robot[1].grant_gen) == EVR_APPLIED, "HT-WO-04", "girildi");
    check((w.rs[lane(A1, A2)] == RS_OCCUPIED) && (w.robot[1].edge == 1U) && (w.robot[1].from == A2) && (w.robot[1].n_route == 0U),
          "HT-WO-04", "şeritte, karar düğümü A2, rota düştü");
    check(world_enter(&w, 1, 14, EV_ENTER_NODE, A2, lane(A1, A2), w.robot[1].grant_gen) == EVR_VIOLATION, "HT-WO-06",
          "A2 GRANT'ta değil");
    check(grant(1, 1, RES_NONE, &own) == GC_OK, "HT-WO-05", "durma çizgisinde {A2}");
    check(world_enter(&w, 1, 15, EV_ENTER_NODE, A2, lane(A1, A2), w.robot[1].grant_gen) == EVR_APPLIED, "HT-WO-05", "A2'de");
    check((w.robot[1].edge == NODE_NONE) && (w.robot[1].from == A2) && (w.rs[A2] == RS_OCCUPIED), "HT-WO-05", "kutuda");

    /* HT-WO-07 güvenlik şeridi */
    world_init(&w);
    put_lane(1, 2, 0);
    check(world_enter(&w, 1, 1, EV_ENTER_SAFETY, 2, 0, 0) == EVR_VIOLATION, "HT-WO-07", "izinsiz güvenlik şeridi");
    {
        uint8_t s[1] = { map_safe(2) };
        reserve_commit(&w, 1, s, 1);
    }
    check(world_enter(&w, 1, 2, EV_ENTER_SAFETY, 2, 0, w.robot[1].grant_gen) == EVR_APPLIED, "HT-WO-07", "çekildi");
    check((w.robot[1].safe == 1U) && (world_pose_res(&w, 1) == map_safe(2)), "HT-WO-07", "konum güvenlik şeridi");

    /* HT-WO-08 eski / aynı event_seq; 16 bit sarma */
    check(world_release(&w, 1, 2, map_lane(2, 0)) == EVR_OLD_SEQ, "HT-WO-08", "aynı seq");
    check(world_release(&w, 1, 1, map_lane(2, 0)) == EVR_OLD_SEQ, "HT-WO-08", "eski seq");
    check(w.rs[map_lane(2, 0)] == RS_OCCUPIED, "HT-WO-08", "eski seq bir şey değiştirmedi");
    w.robot[1].ev_seq = 65535U;
    check(world_release(&w, 1, 0, map_lane(2, 0)) == EVR_APPLIED, "HT-WO-08", "65535'ten sonra 0 yeni");

    /* HT-WO-09 RELEASE sahibi değil / hâlâ içinde; HT-WO-10 RELEASE */
    check(world_release(&w, 2, 1, map_safe(2)) == EVR_BAD_STATE, "HT-WO-09", "sahibi değil");
    check(world_release(&w, 1, 1, map_safe(2)) == EVR_BAD_STATE, "HT-WO-09", "hâlâ içinde");
    check(w.rs[map_lane(2, 0)] == RS_FREE, "HT-WO-10", "araç şeridi bırakıldı");

    /* HT-WO-11..13 değişmezler */
    world_init(&w);
    put_node(1, A1);
    put_node(2, A3);
    all_locs(loc);
    check(world_invariants(&w, loc, &inv) == 0U, "HT-WO-11", "tutarlı dünya: 0 ihlal");
    loc[1].res = A3;
    check((world_invariants(&w, loc, &inv) >= 1U) && (inv.code == INV_I2) && (inv.robot == 1U), "HT-WO-11", "I2 başkasının kutusu");
    check((inv.count == 2U), "HT-WO-12", "I3: aynı kutuda iki robot da sayıldı");
    loc[1].res = A2;
    check((world_invariants(&w, loc, &inv) == 1U) && (inv.code == INV_I4), "HT-WO-13", "I4 GRANT'sız kutu");
    w.ro[C4] = 3U;
    loc[1].res = A1;
    check((world_invariants(&w, loc, &inv) == 1U) && (inv.code == INV_I1), "HT-WO-13", "I1 FREE ama sahipli");
    printf("PASS world HT-WO-01..13\n");

    /* HT-WO-14 tam döngü: P1 -> A1 -> A2 (durma çizgisi) -> A2; her adımda değişmez 0 */
    world_init(&w);
    route(1, 2, (const uint8_t[]){ A1, A2 });
    uint16_t seq = 100U;
    check(grant(1, 1, RES_NONE, &own) == GC_OK, "HT-WO-14", "P1'den {A1, A1→A2}");
    uint8_t g = w.robot[1].grant_gen;
    check(world_enter(&w, 1, seq++, EV_ENTER_NODE, A1, RES_NONE, g) == EVR_APPLIED, "HT-WO-14", "A1");
    check(world_release(&w, 1, seq++, P1) == EVR_APPLIED, "HT-WO-14", "P1 bırakıldı");
    check(world_enter(&w, 1, seq++, EV_ENTER_LANE, lane(A1, A2), A1, g) == EVR_APPLIED, "HT-WO-14", "A1→A2");
    check(world_release(&w, 1, seq++, A1) == EVR_APPLIED, "HT-WO-14", "A1 bırakıldı");
    all_locs(loc);
    check(world_invariants(&w, loc, &inv) == 0U, "HT-WO-14", "değişmez 0");
    check(grant(1, 1, RES_NONE, &own) == GC_OK, "HT-WO-14", "durma çizgisinde {A2}");
    check(world_enter(&w, 1, seq++, EV_ENTER_NODE, A2, lane(A1, A2), w.robot[1].grant_gen) == EVR_APPLIED, "HT-WO-14", "A2");
    check(world_release(&w, 1, seq++, lane(A1, A2)) == EVR_APPLIED, "HT-WO-14", "şerit bırakıldı");
    all_locs(loc);
    check((world_invariants(&w, loc, &inv) == 0U) && (w.ev_violations == 0U), "HT-WO-14", "döngü boyunca ihlal 0");

    /* HT-WO-15 dar bölge: zincir sırayla girilip bırakılır */
    world_init(&w);
    put_lane(1, 1, 0);
    route(1, 3, (const uint8_t[]){ B2, C2, C1 });
    check(grant(1, 1, RES_NONE, &own) == GC_OK, "HT-WO-15", "zincir");
    g = w.robot[1].grant_gen;
    const uint8_t z1 = (uint8_t)map_lane(MAP_Z1, 0U);
    const uint8_t z2 = (uint8_t)map_lane(MAP_Z2, 0U);
    seq = 1U;
    check(world_enter(&w, 1, seq++, EV_ENTER_NODE, A2, lane(A1, A2), g) == EVR_APPLIED, "HT-WO-15", "A2");
    check(world_release(&w, 1, seq++, lane(A1, A2)) == EVR_APPLIED, "HT-WO-15", "bırak");
    check(world_enter(&w, 1, seq++, EV_ENTER_LANE, z1, A2, g) == EVR_APPLIED, "HT-WO-15", "Z1");
    check(world_release(&w, 1, seq++, A2) == EVR_APPLIED, "HT-WO-15", "bırak A2");
    check(world_enter(&w, 1, seq++, EV_ENTER_NODE, B2, z1, g) == EVR_APPLIED, "HT-WO-15", "B2 (aynı GRANT)");
    check(world_release(&w, 1, seq++, z1) == EVR_APPLIED, "HT-WO-15", "bırak Z1");
    check(world_enter(&w, 1, seq++, EV_ENTER_LANE, z2, B2, g) == EVR_APPLIED, "HT-WO-15", "Z2");
    check(world_release(&w, 1, seq++, B2) == EVR_APPLIED, "HT-WO-15", "bırak B2");
    check(world_enter(&w, 1, seq++, EV_ENTER_NODE, C2, z2, g) == EVR_APPLIED, "HT-WO-15", "C2");
    check(world_release(&w, 1, seq++, z2) == EVR_APPLIED, "HT-WO-15", "bırak Z2");
    check(world_enter(&w, 1, seq++, EV_ENTER_LANE, lane(C2, C1), C2, g) == EVR_APPLIED, "HT-WO-15", "C2→C1");
    check(world_release(&w, 1, seq++, C2) == EVR_APPLIED, "HT-WO-15", "bırak C2");
    all_locs(loc);
    check((world_invariants(&w, loc, &inv) == 0U) && (w.ev_violations == 0U) && (w.robot[1].n_route == 0U), "HT-WO-15",
          "dar bölge geçişi: ihlal 0, rota bitti");

    /* HT-WO-16 (13.12.2026): robot 400 ms SENSOR göndermeyince inanç kaynaklarını UNCERTAIN yapar, sahibi aynı kalır
       (belief_mark_uncertain). GRANT'ındaki UNCERTAIN şeride aynı kuşakla giriş izinlidir; başkasının UNCERTAIN kaynağına giriş
       ihlaldir. Önceden ilk SENSOR'den önce gelen izinli giriş ihlal sayılıyordu. */
    world_init(&w);
    put_node(1, A1);
    route(1, 1, (const uint8_t[]){ A2 });
    check(grant(1, 1, RES_NONE, &own) == GC_OK, "HT-WO-16", "GRANT {A1→A2}");
    w.rs[lane(A1, A2)] = RS_UNCERTAIN;                  // inanç modülünün yaptığı: durum UNCERTAIN, sahip R1
    check(world_enter(&w, 1, 1, EV_ENTER_LANE, lane(A1, A2), A1, w.robot[1].grant_gen) == EVR_APPLIED, "HT-WO-16",
          "kendi GRANT'ındaki UNCERTAIN şerit: girildi");
    check((w.rs[lane(A1, A2)] == RS_OCCUPIED) && (w.ev_violations == 0U), "HT-WO-16", "şerit OCCUPIED, ihlal 0");
    world_init(&w);
    put_node(1, A1);
    route(1, 1, (const uint8_t[]){ A2 });
    check(grant(1, 1, RES_NONE, &own) == GC_OK, "HT-WO-16", "GRANT {A1→A2} (olumsuz)");
    w.rs[lane(A1, A2)] = RS_UNCERTAIN;
    w.ro[lane(A1, A2)] = 2U;                            // başkasının sessiz kalmış kaynağı
    check(world_enter(&w, 1, 1, EV_ENTER_LANE, lane(A1, A2), A1, w.robot[1].grant_gen) == EVR_VIOLATION, "HT-WO-16",
          "başkasının UNCERTAIN kaynağı: ihlal");
    printf("PASS world HT-WO-14..16 (tam döngü, dar bölge, UNCERTAIN kaynağa izinli giriş)\n");
}

/* Kayıt yeniden oynatma: satır "fn r a0..a4" + dünya (rs ro closed edge_obs, robot alanları). Çıktı fn'ye göre. */
static int read_ints(FILE *f, int *v, int n)
{
    for (int i = 0; i < n; ++i)
    {
        if (fscanf(f, "%d", &v[i]) != 1)
        {
            return 0;
        }
    }
    return 1;
}

static int read_world(FILE *f)
{
    int v;
    uint8_t *arr[3] = { w.rs, w.ro, w.closed };

    memset(&w, 0, sizeof(w));
    for (int k = 0; k < 3; ++k)
    {
        for (unsigned i = 0; i < MAP_RES; ++i)
        {
            if (fscanf(f, "%d", &v) != 1)
            {
                return 0;
            }
            arr[k][i] = (uint8_t)v;
        }
    }
    for (unsigned e = 0; e < MAP_EDGES; ++e)
    {
        if (fscanf(f, "%d", &v) != 1)
        {
            return 0;
        }
        w.edge_obs[e] = (uint8_t)v;
    }
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        WRobot *R = &w.robot[r];
        int x[13];

        if (!read_ints(f, x, 13))
        {
            return 0;
        }
        R->carrier = (uint8_t)x[0];
        R->home = (uint8_t)x[1];
        R->from = (uint8_t)x[2];
        R->edge = (uint8_t)x[3];
        R->dir = (uint8_t)x[4];
        R->safe = (uint8_t)x[5];
        R->goal = (uint8_t)x[6];
        R->ev_seq = (uint16_t)x[7];
        R->ev_seen = (uint8_t)x[8];
        R->grant_gen = (uint8_t)x[9];
        R->n_need = (uint8_t)x[10];
        R->n_route = (uint8_t)x[11];
        int nn = x[12];                         // need + rota sayısı kontrolü
        if ((R->n_need > NEED_MAX) || (R->n_route > ROUTE_MAX) || (nn != R->n_need + R->n_route))
        {
            return 0;
        }
        for (uint8_t i = 0; i < R->n_need; ++i)
        {
            if (fscanf(f, "%d", &v) != 1)
            {
                return 0;
            }
            R->need[i] = (uint8_t)v;
        }
        for (uint8_t i = 0; i < R->n_route; ++i)
        {
            if (fscanf(f, "%d", &v) != 1)
            {
                return 0;
            }
            R->route[i] = (uint8_t)v;
        }
    }
    if (fscanf(f, "%d", &v) != 1)
    {
        return 0;
    }
    w.ev_violations = (uint32_t)v;
    return 1;
}

/* Sonuç satırı: dönüş değerleri + değişen dünya (rs ro) + robotun pozu ve GRANT'ı. */
static void dump(FILE *o, int fn, int ret, uint8_t r)
{
    fprintf(o, "%d %d |", fn, ret);
    for (unsigned i = 0; i < MAP_RES; ++i)
    {
        fprintf(o, " %u", w.rs[i]);
    }
    fprintf(o, " |");
    for (unsigned i = 0; i < MAP_RES; ++i)
    {
        fprintf(o, " %u", w.ro[i]);
    }
    const WRobot *R = &w.robot[r];
    fprintf(o, " | %u %u %u %u %u %u %u %u", R->from, R->edge, R->dir, R->safe, R->grant_gen, R->n_need, R->n_route, R->ev_seq);
    for (uint8_t i = 0; i < R->n_need; ++i)
    {
        fprintf(o, " %u", R->need[i]);
    }
    fprintf(o, " %lu\n", (unsigned long)w.ev_violations);
}

/* fn: 1 need(prevent a0) + check(task_res a1) + commit; 7 aynısı commit'siz (TX dolu); 2 güvenlik şeridi commit (a0);
   3 enter(kind a0, a a1, b a2, gen a3, seq a4); 4 release(res a0, seq a1); 5 drop; 6 safety_ok(yield a0). */
static unsigned replay(const char *in_path, const char *out_path)
{
    FILE *in = fopen(in_path, "r");
    FILE *out = fopen(out_path, "w");
    unsigned n = 0U;
    int h[7];

    if ((in == NULL) || (out == NULL))
    {
        fprintf(stderr, "FAIL HT-RS-16: dosya açılamadı\n");
        exit(1);
    }
    while (read_ints(in, h, 7))
    {
        int fn = h[0];
        uint8_t r = (uint8_t)h[1];

        if (!read_world(in))
        {
            fprintf(stderr, "FAIL HT-RS-16: satır %u bozuk\n", n + 1U);
            exit(1);
        }
        int ret = 0;
        if ((fn == 1) || (fn == 7))             // 7: GRANT kuyruğa girmedi (TX dolu): denetim var, commit yok
        {
            uint8_t need[NEED_MAX];
            uint8_t own = 0U;
            uint8_t k = reserve_need(&w, r, h[2], need);
            GrantCheck g = reserve_check(&w, r, need, k, (uint8_t)h[3], &own);
            ret = (int)g * 1000 + own * 10 + k;
            if ((g == GC_OK) && (fn == 1))
            {
                reserve_commit(&w, r, need, k);
            }
        }
        else if (fn == 2)                       // güvenlik şeridi GRANT'ı: {güvenlik şeridi} commit
        {
            uint8_t s[1] = { (uint8_t)h[2] };
            reserve_commit(&w, r, s, 1);
        }
        else if (fn == 3)
        {
            ret = (int)world_enter(&w, r, (uint16_t)h[6], (uint8_t)h[2], (uint8_t)h[3], (uint8_t)h[4], (uint8_t)h[5]);
        }
        else if (fn == 4)
        {
            ret = (int)world_release(&w, r, (uint16_t)h[3], (uint8_t)h[2]);
        }
        else if (fn == 5)
        {
            ret = reserve_drop_unentered(&w, r);
        }
        else if (fn == 6)
        {
            ret = reserve_safety_ok(&w, r, h[2]);
        }
        dump(out, fn, ret, r);
        ++n;
    }
    fclose(in);
    fclose(out);
    return n;
}

int main(int argc, char **argv)
{
    test_reserve();
    test_world();
    if (argc == 3)
    {
        unsigned n = replay(argv[1], argv[2]);
        printf("PASS reserve_test (%u kontrol, %u kayıtlı çağrı yeniden oynatıldı)\n", checks, n);
    }
    else
    {
        printf("PASS reserve_test (%u kontrol)\n", checks);
    }
    return 0;
}
