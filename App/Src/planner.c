/* Rota planlayıcı (A-08 taslağı). Maliyet = uzunluk × (1 + 2·dolu şerit + 1·ayrılmış şerit + 1·dolu kutu
   + 1·hedef olmayan istasyon). Engelli kenar, deprem kapatması ve belirsiz kaynak geçilmez (kaynağın sahibi hariç). */
#include "planner.h"

#include <stddef.h>
#include <string.h>

#define COST_INF 0xFFFFFFFFU

static int excluded(const uint8_t *ex, uint8_t n_ex, uint8_t x)
{
    for (uint8_t i = 0; i < n_ex; ++i)
    {
        if (ex[i] == x)
        {
            return 1;
        }
    }
    return 0;
}

/* Kapalı ya da belirsiz kaynağa yalnız sahibi girer. */
static int passable(const World *w, uint8_t robot, uint8_t x)
{
    if ((w->closed[x] != 0U) && (w->ro[x] != robot))
    {
        return 0;
    }
    if ((w->rs[x] == RS_UNCERTAIN) && (w->ro[x] != robot))
    {
        return 0;
    }
    if ((w->rs[x] == RS_OCCUPIED) && (w->ro[x] == robot) && ((x == map_lane(MAP_Z1, 0U)) || (x == map_lane(MAP_Z2, 0U))))
    {
        return 0;                       // robotun içinde olduğu dar geçit: U dönüşü yok (tek şerit; GRANT onu yeniden ayıramaz, H-68)
    }
    return 1;
}

/* u→v adımının maliyeti; kullanılamazsa COST_INF. */
static uint32_t hop_cost(const World *w, uint8_t robot, uint8_t e, uint8_t u, uint8_t v, uint8_t from, uint8_t to,
                         const uint8_t *ex, uint8_t n_ex)
{
    const MapEdge *E = &map_edges[e];

    if (E->kind == EDGE_SPUR)
    {
        uint8_t slot = E->b;            // bağlantı yalnız uç yuvası başlangıç ya da hedefse

        if ((slot != from) && (slot != to))
        {
            return COST_INF;
        }
        if ((map_nodes[slot].type == NODE_BASE) && (w->robot[robot].home != slot))
        {
            return COST_INF;            // üs yalnız kendi YR'sine
        }
        if ((map_nodes[slot].type == NODE_PARK) && (w->robot[robot].carrier == 0U))
        {
            return COST_INF;            // park yalnız taşıyıcıya
        }
        if (excluded(ex, n_ex, v))
        {
            return COST_INF;
        }
        return E->len;
    }

    uint8_t x = map_lane(e, (uint8_t)((E->a == u) ? 0U : 1U));

    if (w->edge_obs[e] != 0U)
    {
        return COST_INF;                // engel iki araç şeridini de keser
    }
    if (excluded(ex, n_ex, x) || excluded(ex, n_ex, v) || !passable(w, robot, x) || !passable(w, robot, v))
    {
        return COST_INF;
    }

    uint32_t k = 1U;

    if ((w->ro[x] != 0U) && (w->ro[x] != robot))
    {
        k += (w->rs[x] == RS_OCCUPIED) ? 2U : 1U;
    }
    if ((w->ro[v] != 0U) && (w->ro[v] != robot))
    {
        k += 1U;
    }
    if (((map_nodes[v].type == NODE_LOAD) || (map_nodes[v].type == NODE_DROP)) && (v != to))
    {
        k += 1U;                        // başkasının istasyonundan geçme
    }
    return E->len * k;
}

/* Dijkstra: en küçük mesafeli düğüm (eşitlikte küçük indeks), komşular kenar sırasıyla. */
int planner_route(const World *w, uint8_t robot, uint8_t from, uint8_t to, const uint8_t *ex, uint8_t n_ex, Route *out)
{
    uint32_t dist[MAP_NODES];
    uint8_t prev[MAP_NODES];
    uint8_t done[MAP_NODES];

    memset(out, 0, sizeof(*out));
    if ((from >= MAP_NODES) || (to >= MAP_NODES))
    {
        return 0;
    }
    for (size_t i = 0; i < MAP_NODES; ++i)
    {
        dist[i] = COST_INF;
        prev[i] = NODE_NONE;
        done[i] = 0U;
    }
    dist[from] = 0U;
    for (size_t it = 0; it < MAP_NODES; ++it)
    {
        int u = -1;

        for (size_t i = 0; i < MAP_NODES; ++i)
        {
            if ((done[i] == 0U) && (dist[i] != COST_INF) && ((u < 0) || (dist[i] < dist[u])))
            {
                u = (int)i;
            }
        }
        if (u < 0)
        {
            break;
        }
        done[u] = 1U;
        if ((uint8_t)u == to)
        {
            break;
        }
        for (size_t e = 0; e < MAP_EDGES; ++e)
        {
            uint8_t v;

            if (map_edges[e].a == (uint8_t)u)
            {
                v = map_edges[e].b;
            }
            else if (map_edges[e].b == (uint8_t)u)
            {
                v = map_edges[e].a;
            }
            else
            {
                continue;
            }
            uint32_t c = hop_cost(w, robot, (uint8_t)e, (uint8_t)u, v, from, to, ex, n_ex);
            if ((c != COST_INF) && (dist[u] + c < dist[v]))
            {
                dist[v] = dist[u] + c;
                prev[v] = (uint8_t)u;
            }
        }
    }
    if (dist[to] == COST_INF)
    {
        return 0;
    }

    uint8_t rev[MAP_NODES];
    uint8_t n = 0U;

    for (uint8_t v = to; v != NODE_NONE; v = prev[v])
    {
        rev[n++] = v;
    }
    for (uint8_t i = 0; i < n; ++i)
    {
        out->node[i] = rev[n - 1U - i];
    }
    out->n = n;
    out->cost = dist[to];
    return 1;
}

uint32_t route_len(const uint8_t *node, uint8_t n)
{
    uint32_t s = 0U;

    for (uint8_t i = 1; i < n; ++i)
    {
        int e = map_edge_between(node[i - 1U], node[i]);

        if (e >= 0)
        {
            s += map_edges[e].len;
        }
    }
    return s;
}
