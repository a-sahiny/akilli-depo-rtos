/* Dünya modeli (A-07): giriş olayları (ENTER_LANE / ENTER_NODE / ENTER_SAFETY), RELEASE ve değişmez denetimi.
   Saf modül, tek yazar ctrl_task. PC'nin bildirdiği her olay önce event_seq ile (tekrar uygulanmaz), sonra konum ve
   GRANT ile denetlenir: GRANT'sız ya da kartın bildiği konumla çelişen giriş dünyayı değiştirmez, ihlal sayılır
   (ctrl SAFE'e geçer). Host testi HT-WO; sayfadaki JS eşi world.js, kayıtlarla karşılaştırılır. */
#include "world.h"

#include <string.h>

/* Boş depo: robotlar evinde (park yuvası ya da üs, OCCUPIED), hedef ve rota yok. */
void world_init(World *w)
{
    memset(w, 0, sizeof(*w));
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        WRobot *R = &w->robot[r];

        R->carrier = (uint8_t)(r <= 6U);
        R->home = (uint8_t)(12U + r);           // P1..P6 = 13..18, BK1 = 19, BK2 = 20
        R->from = R->home;
        R->edge = NODE_NONE;
        R->goal = NODE_NONE;
        w->rs[R->home] = RS_OCCUPIED;
        w->ro[R->home] = r;
    }
}

/* Filoda olmayan robot (APP_CARRIERS dışındaki taşıyıcı yuvası): taşıyıcı değil, iletişim kesik, hiçbir kaynağı
   tutmaz; evindeki park yuvası boşalır, başka robot park edebilir. */
void world_set_absent(World *w, uint8_t r)
{
    WRobot *R = &w->robot[r];

    for (uint8_t x = 0; x < MAP_RES; ++x)
    {
        if (w->ro[x] == r)
        {
            w->rs[x] = RS_FREE;
            w->ro[x] = 0U;
        }
    }
    R->carrier = 0U;
    R->cut = 1U;
    R->from = R->home;
    R->edge = NODE_NONE;
    R->safe = 0U;
    R->goal = NODE_NONE;
    R->n_route = 0U;
    R->n_need = 0U;
}

/* Robotun şu an bulunduğu kaynak: kutu/yuva, araç şeridi ya da güvenlik şeridi. */
uint8_t world_pose_res(const World *w, uint8_t r)
{
    const WRobot *R = &w->robot[r];

    if (R->edge == NODE_NONE)
    {
        return R->from;
    }
    if (R->safe != 0U)
    {
        return map_safe(R->edge);
    }
    if (map_edges[R->edge].kind == EDGE_SPUR)
    {
        return map_edges[R->edge].b;
    }
    return map_lane(R->edge, R->dir);
}

/* event_seq yeni mi: 16 bit sarmalı fark (08_Protokol 3); ilk olay her değerle kabul edilir. */
static int seq_new(const WRobot *R, uint16_t seq)
{
    if ((R->ev_seen != 0U) && ((int16_t)(uint16_t)(seq - R->ev_seq) <= 0))
    {
        return 0;
    }
    return 1;
}

static void seq_take(WRobot *R, uint16_t seq)
{
    R->ev_seq = seq;
    R->ev_seen = 1U;
}

/* x bu robotun son GRANT'ında ve hâlâ ona ayrılmış mı (aynı gen). UNCERTAIN da sayılır: robot 400 ms SENSOR göndermeyince
   inanç modülü kaynaklarını UNCERTAIN yapar (sahibi aynı kalır, başkasına verilemez). Sessizlikten sonra PC'nin bekleyen ENTER'ı
   ilk SENSOR'den önce gelirse izinli giriş ihlal sayılıyordu (13.12.2026, SIL-23 20 ms gecikmeyle; kartta SVS-10 / 11). */
static int granted(const World *w, uint8_t r, uint8_t x, uint8_t gen)
{
    const WRobot *R = &w->robot[r];

    if ((R->grant_gen == 0U) || (gen != R->grant_gen) || (w->ro[x] != r) ||
        ((w->rs[x] != RS_RESERVED) && (w->rs[x] != RS_UNCERTAIN)))
    {
        return 0;
    }
    for (uint8_t i = 0; i < R->n_need; ++i)
    {
        if (R->need[i] == x)
        {
            return 1;
        }
    }
    return 0;
}

/* Rotanın ilk düğümü n ise düşer: robot o düğüme doğru ilerledi. */
static void route_pop(WRobot *R, uint8_t n)
{
    if ((R->n_route > 0U) && (R->route[0] == n))
    {
        memmove(&R->route[0], &R->route[1], (size_t)(R->n_route - 1U));
        --R->n_route;
    }
}

/* Kural dışı giriş: dünya değişmez, olay tekrar uygulanmasın diye seq alınır, sayaç artar. */
static EvResult violation(World *w, WRobot *R, uint16_t seq)
{
    seq_take(R, seq);
    ++w->ev_violations;
    return EVR_VIOLATION;
}

/* ENTER_LANE: kutudan (b) şeride, dar geçide ya da yuvaya (a). */
static EvResult enter_lane(World *w, uint8_t r, uint16_t seq, uint8_t a, uint8_t b, uint8_t gen)
{
    WRobot *R = &w->robot[r];

    if ((a >= MAP_RES) || (b >= MAP_NODES))
    {
        return EVR_BAD_ARG;
    }
    if ((R->edge != NODE_NONE) || (R->from != b) || !granted(w, r, a, gen))
    {
        return violation(w, R, seq);            // kartın bildiği yerden çıkmıyor ya da GRANT yok
    }
    if (a < MAP_NODES)                          // yuvaya giriş: bağlantı yuvanın parçası
    {
        if (map_edge_between(b, a) < 0)
        {
            return violation(w, R, seq);
        }
        w->rs[a] = RS_OCCUPIED;
        R->from = a;
        route_pop(R, a);
        seq_take(R, seq);
        return EVR_APPLIED;
    }

    uint8_t e = (uint8_t)((a - 21U) / 3U);
    const MapEdge *E = &map_edges[e];
    uint8_t d = (uint8_t)((E->a == b) ? 0U : 1U);

    if ((e >= MAP_EDGES) || (E->kind == EDGE_SPUR) || ((E->a != b) && (E->b != b)) || (map_lane(e, d) != a))
    {
        return violation(w, R, seq);            // şerit bu kutudan başlamıyor ya da yön tutmuyor
    }
    w->rs[a] = RS_OCCUPIED;
    R->edge = e;
    R->dir = d;
    R->safe = 0U;
    R->from = (d == 0U) ? E->b : E->a;          // karar düğümü: şeridin vardığı kutu
    route_pop(R, R->from);
    seq_take(R, seq);
    return EVR_APPLIED;
}

/* ENTER_NODE: şeritten (ya da yuvadan) kutuya (a). */
static EvResult enter_node(World *w, uint8_t r, uint16_t seq, uint8_t a, uint8_t gen)
{
    WRobot *R = &w->robot[r];

    if (a >= MAP_NODES)
    {
        return EVR_BAD_ARG;
    }
    int on_lane = (R->edge != NODE_NONE) && (R->from == a);
    int from_slot = (R->edge == NODE_NONE) && (R->from != a) && (map_edge_between(R->from, a) >= 0) &&
                    (map_edges[map_edge_between(R->from, a)].kind == EDGE_SPUR);
    if ((!on_lane && !from_slot) || !granted(w, r, a, gen))
    {
        return violation(w, R, seq);
    }
    w->rs[a] = RS_OCCUPIED;
    if (from_slot != 0)
    {
        R->from = a;
        route_pop(R, a);
    }
    R->edge = NODE_NONE;
    R->safe = 0U;
    R->before_obs = 0U;
    seq_take(R, seq);
    return EVR_APPLIED;
}

/* ENTER_SAFETY: araç şeridinden aynı kenarın güvenlik şeridine (A-10 PULL_OVER, A-15 yol verme). */
static EvResult enter_safety(World *w, uint8_t r, uint16_t seq, uint8_t e, uint8_t d, uint8_t gen)
{
    WRobot *R = &w->robot[r];

    if ((e >= MAP_EDGES) || (map_edges[e].kind != EDGE_CORR) || (d > 1U))
    {
        return EVR_BAD_ARG;
    }
    uint8_t x = map_safe(e);
    if ((R->edge != e) || (R->dir != d) || (R->safe != 0U) || !granted(w, r, x, gen))
    {
        return violation(w, R, seq);
    }
    w->rs[x] = RS_OCCUPIED;
    R->safe = 1U;
    seq_take(R, seq);
    return EVR_APPLIED;
}

/* EVENT giriş türleri; seq eskiyse hiçbir şey değişmez (PC tekrar gönderse de bir kez uygulanır). */
EvResult world_enter(World *w, uint8_t r, uint16_t seq, uint8_t kind, uint8_t a, uint8_t b, uint8_t gen)
{
    if ((r == 0U) || (r > W_ROBOTS))
    {
        return EVR_BAD_ARG;
    }
    if (!seq_new(&w->robot[r], seq))
    {
        return EVR_OLD_SEQ;
    }
    if (kind == EV_ENTER_LANE)
    {
        return enter_lane(w, r, seq, a, b, gen);
    }
    if (kind == EV_ENTER_NODE)
    {
        return enter_node(w, r, seq, a, gen);
    }
    if (kind == EV_ENTER_SAFETY)
    {
        return enter_safety(w, r, seq, a, b, gen);
    }
    return EVR_BAD_ARG;
}

/* RELEASE: robot bir kaynaktan çıktı (ya da girmediği ayrılmış kaynağı bırakıyor). Sahibi değilse ya da hâlâ içindeyse
   BAD_STATE. */
EvResult world_release(World *w, uint8_t r, uint16_t seq, uint8_t res)
{
    if ((r == 0U) || (r > W_ROBOTS) || (res >= MAP_RES))
    {
        return EVR_BAD_ARG;
    }
    WRobot *R = &w->robot[r];

    if (!seq_new(R, seq))
    {
        return EVR_OLD_SEQ;
    }
    seq_take(R, seq);
    if ((w->ro[res] != r) || (w->rs[res] == RS_FREE) || (world_pose_res(w, r) == res))
    {
        return EVR_BAD_STATE;
    }
    w->rs[res] = RS_FREE;
    w->ro[res] = 0U;
    return EVR_APPLIED;
}

static void inv_add(InvReport *out, uint8_t code, uint8_t r, uint8_t x)
{
    if (out->count == 0U)
    {
        out->code = code;
        out->robot = r;
        out->res = x;
    }
    if (out->count < 255U)
    {
        ++out->count;
    }
}

/* I1 durum/sahip tutarlı; I2 SENSOR konumu o robotun; I3 aynı kaynakta iki robot yok; I4 GRANT'sız kaynakta robot yok.
   Her uygulanan olaydan ve SENSOR'den sonra çağrılır; ihlal sayısı (ctrl: invariant_viol++, SAFE, STOP ALL). */
uint8_t world_invariants(const World *w, const SensorLoc loc[W_ROBOTS + 1U], InvReport *out)
{
    memset(out, 0, sizeof(*out));
    for (uint8_t x = 0; x < MAP_RES; ++x)
    {
        if ((w->rs[x] == RS_FREE) != (w->ro[x] == 0U))
        {
            inv_add(out, INV_I1, w->ro[x], x);
        }
    }
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        if (loc[r].valid == 0U)
        {
            continue;
        }
        uint8_t x = loc[r].res;
        if (x >= MAP_RES)
        {
            inv_add(out, INV_I2, r, x);
            continue;
        }
        if (w->rs[x] == RS_FREE)
        {
            inv_add(out, INV_I4, r, x);
        }
        else if (w->ro[x] != r)
        {
            inv_add(out, INV_I2, r, x);
        }
        for (uint8_t q = (uint8_t)(r + 1U); q <= W_ROBOTS; ++q)
        {
            if ((loc[q].valid != 0U) && (loc[q].res == x))
            {
                inv_add(out, INV_I3, q, x);
            }
        }
    }
    return out->count;
}
