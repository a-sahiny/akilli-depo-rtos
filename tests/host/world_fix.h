/* Host testleri için dünya kurulumu ve kayıt okuma/yazma (dispatch_test, deadlock_test). Yalnız testlerde derlenir.
   Kayıt biçimi world_io.js ile aynı: rs ro closed edge_obs, sonra her robot için sabit alanlar + need + rota, ev_violations. */
#ifndef WORLD_FIX_H
#define WORLD_FIX_H

#include "world.h"

#include <stdio.h>
#include <string.h>

enum { A0 = 0, A1, A2, A3, A4, B0, B2, B4, C0, C1, C2, C3, C4, P1, P2, P3, P4, P5, P6, BK1, BK2 };

/* Robotun bulunduğu kaynağı bırakır (yer değiştirmeden önce). */
static inline void fx_leave(World *w, uint8_t r)
{
    uint8_t x = world_pose_res(w, r);

    if (w->ro[x] == r)
    {
        w->rs[x] = RS_FREE;
        w->ro[x] = 0U;
    }
}

static inline void fx_node(World *w, uint8_t r, uint8_t n)
{
    WRobot *R = &w->robot[r];

    fx_leave(w, r);
    R->from = n;
    R->edge = NODE_NONE;
    R->safe = 0U;
    w->rs[n] = RS_OCCUPIED;
    w->ro[n] = r;
}

/* e kenarının d yönlü şeridinde, durma çizgisinde; karar düğümü şeridin sonu. */
static inline void fx_lane(World *w, uint8_t r, uint8_t e, uint8_t d)
{
    WRobot *R = &w->robot[r];
    uint8_t x = map_lane(e, d);

    fx_leave(w, r);
    R->edge = e;
    R->dir = d;
    R->safe = 0U;
    R->from = (d == 0U) ? map_edges[e].b : map_edges[e].a;
    w->rs[x] = RS_OCCUPIED;
    w->ro[x] = r;
}

static inline void fx_route(World *w, uint8_t r, uint8_t n, const uint8_t *nodes)
{
    WRobot *R = &w->robot[r];

    R->n_route = n;
    memcpy(R->route, nodes, n);
    R->goal = (n > 0U) ? nodes[n - 1U] : R->from;
}

static inline int fx_ints(FILE *f, int *v, int n)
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

static inline int fx_bytes(FILE *f, uint8_t *a, unsigned n)
{
    int v;

    for (unsigned i = 0; i < n; ++i)
    {
        if (fscanf(f, "%d", &v) != 1)
        {
            return 0;
        }
        a[i] = (uint8_t)v;
    }
    return 1;
}

static inline int fx_read_world(FILE *f, World *w)
{
    memset(w, 0, sizeof(*w));
    if (!fx_bytes(f, w->rs, MAP_RES) || !fx_bytes(f, w->ro, MAP_RES) || !fx_bytes(f, w->closed, MAP_RES) ||
        !fx_bytes(f, w->edge_obs, MAP_EDGES))
    {
        return 0;
    }
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        WRobot *R = &w->robot[r];
        int x[15];

        if (!fx_ints(f, x, 15))
        {
            return 0;
        }
        R->carrier = (uint8_t)x[0];
        R->home = (uint8_t)x[1];
        R->cut = (uint8_t)x[2];
        R->from = (uint8_t)x[3];
        R->edge = (uint8_t)x[4];
        R->dir = (uint8_t)x[5];
        R->safe = (uint8_t)x[6];
        R->before_obs = (uint8_t)x[7];
        R->goal = (uint8_t)x[8];
        R->ev_seq = (uint16_t)x[9];
        R->ev_seen = (uint8_t)x[10];
        R->grant_gen = (uint8_t)x[11];
        R->n_need = (uint8_t)x[12];
        R->n_route = (uint8_t)x[13];
        if ((R->n_need > NEED_MAX) || (R->n_route > ROUTE_MAX) || (x[14] != R->n_need + R->n_route))
        {
            return 0;
        }
        if (!fx_bytes(f, R->need, R->n_need) || !fx_bytes(f, R->route, R->n_route))
        {
            return 0;
        }
    }
    int v;
    if (fscanf(f, "%d", &v) != 1)
    {
        return 0;
    }
    w->ev_violations = (uint32_t)v;
    return 1;
}

/* Sonuç satırı için dünyanın karar modüllerinin değiştirdiği kısmı: robotların hedef, rota, yön, karar düğümü. */
static inline void fx_dump_robots(FILE *o, const World *w)
{
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        const WRobot *R = &w->robot[r];

        fprintf(o, " | %u %u %u %u %u :", R->from, R->edge, R->dir, R->goal, R->n_route);
        for (uint8_t i = 0; i < R->n_route; ++i)
        {
            fprintf(o, " %u", R->route[i]);
        }
    }
}

#endif
