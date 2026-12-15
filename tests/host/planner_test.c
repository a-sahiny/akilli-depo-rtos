/* A-08 rota planlayıcı host testi: App/Src/{depot_map,planner}.c.
   1) Elle hesaplanmış dünyalarda kurallar (HT-PL-02..07).
   2) test_pl_js.js'in yazdığı sorguları (10 senaryo + 5000 rastgele) çözer, sonucu yazar (HT-PL-08: JS ile karşılaştırılır).
   Kullanım: planner_test <pl_in.txt> <pl_c_out.txt> */
#include "planner.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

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

/* Boş dünya: robot yok; 1..6 taşıyıcı (park P1..P6), 7..8 YR (üs BK1, BK2). */
static void world_empty(void)
{
    memset(&w, 0, sizeof(w));
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        w.robot[r].carrier = (uint8_t)(r <= 6U);
        w.robot[r].home = (uint8_t)(12U + r);
        w.robot[r].from = NODE_NONE;
        w.robot[r].edge = NODE_NONE;
        w.robot[r].goal = NODE_NONE;
    }
}

static void own(uint8_t x, uint8_t state, uint8_t robot)
{
    w.rs[x] = state;
    w.ro[x] = robot;
}

static void zone_close(void)
{
    w.closed[map_lane(MAP_Z1, 0U)] = 1U;
    w.closed[MAP_B2] = 1U;
    w.closed[map_lane(MAP_Z2, 0U)] = 1U;
}

/* u→v yönlü şerit kaynağı (adla). */
static uint8_t lane(uint8_t u, uint8_t v)
{
    return map_hop_res(u, v);
}

/* Rota beklenen düğüm dizisi ve maliyet mi; exp_n = 0 ise yol olmamalı. */
static void expect(const char *id, uint8_t robot, uint8_t from, uint8_t to, const uint8_t *ex, uint8_t n_ex,
                   const uint8_t *exp, uint8_t exp_n, uint32_t exp_cost)
{
    Route rt;
    int ok = planner_route(&w, robot, from, to, ex, n_ex, &rt);

    if (exp_n == 0U)
    {
        check((ok == 0) && (rt.n == 0U), id, "yol olmamalıydı");
        return;
    }
    check(ok == 1, id, "yol bulunamadı");
    check(rt.n == exp_n, id, "düğüm sayısı");
    check(memcmp(rt.node, exp, exp_n) == 0, id, "rota");
    check(rt.cost == exp_cost, id, "maliyet");
}

enum { A0 = 0, A1, A2, A3, A4, B0, B2, B4, C0, C1, C2, C3, C4, P1, P2, P3, P4, P5, P6, BK1, BK2 };

static void unit_tests(void)
{
    /* HT-PL-02 park/üs bağlantısı yalnız uç yuvasıysa; üs yalnız kendi YR'sine, park yalnız taşıyıcıya */
    world_empty();
    expect("HT-PL-02", 1, A3, BK1, NULL, 0, NULL, 0, 0);                 // taşıyıcı üsse giremez
    expect("HT-PL-02", 7, A3, BK2, NULL, 0, NULL, 0, 0);                 // YR1 başkasının üssüne giremez
    expect("HT-PL-02", 7, A3, P2, NULL, 0, NULL, 0, 0);                  // YR park yuvasına giremez
    {
        const uint8_t r[] = { A3, A2, A1, A0, B0, BK1 };                 // 65 + 65 + 130 (A0 istasyonu) + 82 + 27
        expect("HT-PL-02", 7, A3, BK1, NULL, 0, r, 6, 369);
    }
    {
        const uint8_t r[] = { P1, A1, A2, A3, P2 };                      // yuvadan çıkış ve yuvaya giriş: 25 + 65 + 65 + 25
        expect("HT-PL-02", 1, P1, P2, NULL, 0, r, 5, 180);
    }

    /* HT-PL-03 kapalı ve belirsiz kaynağa yalnız sahibi girer; sahibine ceza yok */
    world_empty();
    zone_close();
    own(B2, RS_OCCUPIED, 3);
    own(map_lane(MAP_Z2, 0U), RS_RESERVED, 3);                           // bölgedeki R3 çıkış zincirini tutuyor (A-06)
    {
        const uint8_t r[] = { B2, C2, C3, C4 };                          // 82 + 65 + 65: kendi kaynakları cezasız
        expect("HT-PL-03", 3, B2, C4, NULL, 0, r, 4, 212);
    }
    world_empty();
    own(lane(A1, A2), RS_UNCERTAIN, 5);
    {
        const uint8_t r[] = { A0, B0, C0, C1, C2, B2, A2, A3 };          // 82 + 164 + 65 + 65 + 82 + 82 + 65
        expect("HT-PL-03", 1, A0, A3, NULL, 0, r, 8, 605);
        const uint8_t r5[] = { A0, A1, A2, A3 };                         // sahibi (R5) için belirsiz şerit geçilebilir
        expect("HT-PL-03", 5, A0, A3, NULL, 0, r5, 4, 195);
    }
    world_empty();
    own(A2, RS_UNCERTAIN, 5);                                            // belirsiz kutu: A2'ye hiç girilmez
    {
        const uint8_t r[] = { A0, B0, C0, C1, C2, C3, C4, B4, A4, A3 };  // 82+164+65+65+65+130+82+164+65
        expect("HT-PL-03", 1, A0, A3, NULL, 0, r, 10, 882);
    }

    /* HT-PL-04 engel iki yönü de keser (YR için de); dar geçitte iki yön tek kaynak */
    world_empty();
    w.edge_obs[1] = 1U;                                                  // A1–A2
    {
        const uint8_t r[] = { A2, B2, C2, C1, C0, B0, A0 };              // 82 + 82 + 65 + 130 (C0 istasyonu) + 82 + 82
        expect("HT-PL-04", 1, A2, A0, NULL, 0, r, 7, 523);
        const uint8_t y[] = { A1, A0, B0, C0, C1, C2, B2, A2 };          // görevli YR de planlayıcıda geçemez
        expect("HT-PL-04", 7, A1, A2, NULL, 0, y, 8, 670);
    }
    world_empty();
    own(map_lane(MAP_Z1, 0U), RS_OCCUPIED, 2);                           // R2 Z1'de A2→B2 yönünde
    {
        const uint8_t r[] = { B2, A2 };                                  // ters yön de aynı kaynak: 82 × 3
        expect("HT-PL-04", 1, B2, A2, NULL, 0, r, 2, 246);
    }
    world_empty();
    own(lane(A1, A2), RS_OCCUPIED, 2);                                   // koridor: ters yön ayrı şerit
    {
        const uint8_t r[] = { A2, A1 };
        expect("HT-PL-04", 1, A2, A1, NULL, 0, r, 2, 65);
    }

    /* HT-PL-05 dışlama listesi (BACKOFF, kilitlenme DETOUR) */
    world_empty();
    {
        const uint8_t ex1[] = { (uint8_t)map_lane(MAP_Z1, 0U) };
        const uint8_t ex2[] = { B2 };
        const uint8_t ex3[] = { P2 };
        const uint8_t r[] = { A0, A1, A2, A3, A4, B4, C4 };              // 65 × 3 + 130 + 82 + 82
        expect("HT-PL-05", 1, A0, C4, ex1, 1, r, 7, 489);
        expect("HT-PL-05", 1, A0, C4, ex2, 1, r, 7, 489);
        const uint8_t r2[] = { B2, C2, C1, C0, B0, A0 };                 // Z1 dışlanınca ters yönü de kapalı (tek şerit)
        expect("HT-PL-05", 1, B2, A0, ex1, 1, r2, 6, 441);
        expect("HT-PL-05", 1, A3, P2, ex3, 1, NULL, 0, 0);
    }

    /* HT-PL-06 sınırlar: başlangıç = hedef, geçersiz düğüm, route_len */
    world_empty();
    {
        Route rt;
        const uint8_t r[] = { A0, A1, A2, B2, C2, C3, C4 };

        check(planner_route(&w, 1, A2, A2, NULL, 0, &rt) == 1, "HT-PL-06", "başlangıç = hedef bulunur");
        check((rt.n == 1U) && (rt.node[0] == A2) && (rt.cost == 0U), "HT-PL-06", "tek düğüm, maliyet 0");
        check(planner_route(&w, 1, 21, A2, NULL, 0, &rt) == 0, "HT-PL-06", "geçersiz başlangıç");
        check(planner_route(&w, 1, A2, 200, NULL, 0, &rt) == 0, "HT-PL-06", "geçersiz hedef");
        check(rt.n == 0U, "HT-PL-06", "çıkış temizlendi");
        check(route_len(r, 7) == 424U, "HT-PL-06", "route_len 424");
        check(route_len(r, 1) == 0U, "HT-PL-06", "tek düğüm uzunluğu 0");
    }

    /* HT-PL-07 eşitlik: aynı maliyette küçük indeksli düğüm önce kesinleşir */
    world_empty();
    zone_close();
    {
        const uint8_t r[] = { A2, A1, A0, B0, C0, C1, C2 };              // batı = doğu = 571; C1 (9) C3'ten (11) önce
        expect("HT-PL-07", 1, A2, C2, NULL, 0, r, 7, 571);
    }
}

/* Sorgu dosyası: satır başına robot from to n_ex ex... rs ro closed edge_obs (carrier home)×8. */
static int read_query(FILE *f, uint8_t *robot, uint8_t *from, uint8_t *to, uint8_t *ex, uint8_t *n_ex)
{
    int v[4];

    if (fscanf(f, "%d %d %d %d", &v[0], &v[1], &v[2], &v[3]) != 4)
    {
        return 0;
    }
    if ((v[3] < 0) || (v[3] > 4))
    {
        fprintf(stderr, "FAIL HT-PL-08: n_ex %d\n", v[3]);
        exit(1);
    }
    *robot = (uint8_t)v[0];
    *from = (uint8_t)v[1];
    *to = (uint8_t)v[2];
    *n_ex = (uint8_t)v[3];
    for (int i = 0; i < v[3]; ++i)
    {
        int x;

        if (fscanf(f, "%d", &x) != 1)
        {
            return 0;
        }
        ex[i] = (uint8_t)x;
    }
    world_empty();

    uint8_t *arrays[3] = { w.rs, w.ro, w.closed };

    for (int k = 0; k < 3; ++k)
    {
        for (unsigned i = 0; i < MAP_RES; ++i)
        {
            int x;

            if (fscanf(f, "%d", &x) != 1)
            {
                return 0;
            }
            arrays[k][i] = (uint8_t)x;
        }
    }
    for (unsigned e = 0; e < MAP_EDGES; ++e)
    {
        int x;

        if (fscanf(f, "%d", &x) != 1)
        {
            return 0;
        }
        w.edge_obs[e] = (uint8_t)x;
    }
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        int c;
        int h;

        if (fscanf(f, "%d %d", &c, &h) != 2)
        {
            return 0;
        }
        w.robot[r].carrier = (uint8_t)c;
        w.robot[r].home = (uint8_t)h;
    }
    return 1;
}

int main(int argc, char **argv)
{
    if (argc != 3)
    {
        fprintf(stderr, "kullanım: planner_test <pl_in.txt> <pl_c_out.txt>\n");
        return 2;
    }
    unit_tests();
    printf("PASS planner_test HT-PL-02..07 (%u kontrol)\n", checks);

    FILE *in = fopen(argv[1], "r");
    FILE *out = fopen(argv[2], "w");

    if ((in == NULL) || (out == NULL))
    {
        fprintf(stderr, "FAIL HT-PL-08: dosya açılamadı\n");
        return 1;
    }

    uint8_t robot;
    uint8_t from;
    uint8_t to;
    uint8_t ex[4];
    uint8_t n_ex;
    unsigned n = 0U;

    while (read_query(in, &robot, &from, &to, ex, &n_ex))
    {
        Route rt;

        if (planner_route(&w, robot, from, to, ex, n_ex, &rt))
        {
            fprintf(out, "1 %u", rt.n);
            for (uint8_t i = 0; i < rt.n; ++i)
            {
                fprintf(out, " %u", rt.node[i]);
            }
            fprintf(out, " %lu\n", (unsigned long)rt.cost);
        }
        else
        {
            fprintf(out, "0\n");
        }
        ++n;
    }
    fclose(in);
    fclose(out);
    printf("planner_test: %u sorgu çözüldü\n", n);
    return 0;
}
