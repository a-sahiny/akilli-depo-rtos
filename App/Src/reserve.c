/* Rezervasyon (A-06): durma çizgisinde {kavşak, çıkış şeridi} birlikte; dar bölgede (Z1–B2–Z2) bütün zincir birlikte
   (önleme); kapalı / engelli / başkasının kaynağı verilmez. GRANT kart tarafından kuyruğa konduktan sonra uygulanır
   (reserve_commit): TX doluysa hiçbir kaynak ayrılmaz. Saf modül, tek çağıran ctrl_task. */
#include "reserve.h"

#include <string.h>

/* Robotun bulunduğu yuva mı (park / üs). */
static int is_slot(uint8_t n)
{
    return (n < MAP_NODES) && ((map_nodes[n].type == NODE_PARK) || (map_nodes[n].type == NODE_BASE));
}

static int is_narrow_hop(uint8_t u, uint8_t v)
{
    int e = map_edge_between(u, v);
    return (e >= 0) && (map_edges[e].kind == EDGE_NARROW);
}

/* zincir(cur, rota[i..]): ilk çıkış kaynağı; çıkış dar geçitse (ve önleme açıksa) sonraki kutu ve ondan çıkış da
   eklenir, dar bölge bitene kadar. Yuvaya giriş adımında kaynak yuvanın kendisidir. */
static uint8_t chain(const WRobot *R, uint8_t cur, uint8_t i, int prevent, uint8_t *need, uint8_t k)
{
    for (; (i < R->n_route) && (k < NEED_MAX); ++i)
    {
        uint8_t nx = R->route[i];
        uint8_t x = map_hop_res(cur, nx);

        if (x == RES_NONE)
        {
            break;                              // yuvadan çıkış adımı: kaynak yok (çağıran M'yi ekledi)
        }
        need[k++] = x;
        if ((prevent == 0) || !is_narrow_hop(cur, nx) || (k >= NEED_MAX))
        {
            break;
        }
        need[k++] = nx;                         // dar bölge: kutu da zincire girer, robot içinde beklemez
        cur = nx;
    }
    return k;
}

uint8_t reserve_need(const World *w, uint8_t r, int prevent, uint8_t need[NEED_MAX])
{
    const WRobot *R = &w->robot[r];
    uint8_t k = 0U;

    if (R->edge != NODE_NONE)                   // şeritte ya da güvenlik şeridinde, durma çizgisinde
    {
        if ((R->n_route == 0U) && (R->goal != R->from))
        {
            return 0U;                          // yolsuz: kavşağa girmez, durma çizgisinde bekler (A-09)
        }
        need[k++] = R->from;                    // karar kutusu D; rota boşsa D hedeftir
        return chain(R, R->from, 0U, prevent, need, k);
    }
    if (R->n_route == 0U)
    {
        return 0U;                              // kutuda / yuvada ve gidecek yer yok
    }
    if (is_slot(R->from))                       // yuvadan çıkış: bağlantının kavşağı M + zincir(M)
    {
        need[k++] = R->route[0];
        return chain(R, R->route[0], 1U, prevent, need, k);
    }
    return chain(R, R->from, 0U, prevent, need, k);     // istasyon kutusu / raf kavşağı: kutu zaten robotta
}

GrantCheck reserve_check(const World *w, uint8_t r, const uint8_t *need, uint8_t n, uint8_t task_res, uint8_t *owner)
{
    int inside = w->closed[world_pose_res(w, r)] != 0U;   // bölgenin içindeki robot kapalı zincirinden çıkabilir

    *owner = 0U;
    if (n == 0U)
    {
        return GC_NONE;
    }
    for (uint8_t i = 0; i < n; ++i)
    {
        uint8_t x = need[i];

        if ((w->closed[x] != 0U) && (w->ro[x] != r) && !inside)
        {
            return GC_CLOSED;
        }
        if ((x >= MAP_NODES) && (((x - 21U) % 3U) != 2U) && (w->edge_obs[(x - 21U) / 3U] != 0U) && (x != task_res))
        {
            return GC_BLOCKED;                  // engel iki araç şeridini keser; güvenlik şeridi açık kalır
        }
        if ((w->rs[x] != RS_FREE) && (w->ro[x] != r))
        {
            *owner = w->ro[x];
            return GC_BUSY;
        }
    }
    return GC_OK;
}

void reserve_commit(World *w, uint8_t r, const uint8_t *need, uint8_t n)
{
    WRobot *R = &w->robot[r];

    for (uint8_t i = 0; i < n; ++i)
    {
        uint8_t x = need[i];

        if ((w->rs[x] != RS_OCCUPIED) || (w->ro[x] != r))
        {
            w->rs[x] = RS_RESERVED;             // robotun zaten içinde olduğu kaynak OCCUPIED kalır
        }
        w->ro[x] = r;
    }
    R->grant_gen = (uint8_t)((R->grant_gen == 255U) ? 1U : (R->grant_gen + 1U));
    R->n_need = (n > NEED_MAX) ? NEED_MAX : n;
    memcpy(R->need, need, R->n_need);
}

uint8_t reserve_drop_unentered(World *w, uint8_t r)
{
    uint8_t n = 0U;

    for (uint8_t x = 0; x < MAP_RES; ++x)
    {
        if ((w->ro[x] == r) && (w->rs[x] == RS_RESERVED))
        {
            w->rs[x] = RS_FREE;
            w->ro[x] = 0U;
            ++n;
        }
    }
    return n;
}

int reserve_safety_ok(const World *w, uint8_t r, int yield_yr)
{
    const WRobot *R = &w->robot[r];

    if ((R->edge == NODE_NONE) || (R->safe != 0U) || (map_edges[R->edge].kind != EDGE_CORR))
    {
        return 0;
    }
    if ((R->edge >= 8U) && (R->edge <= 11U) && (yield_yr == 0))
    {
        return 0;                               // YR servis koridoru: yalnız görevli YR'ye yol verirken (04_Mimari 2.4)
    }
    uint8_t x = map_safe(R->edge);
    return ((w->rs[x] == RS_FREE) || (w->ro[x] == r)) ? 1 : 0;
}
