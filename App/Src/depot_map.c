/* Depo haritası tabloları (04_Mimari 2.2–2.4). Koordinatlar LCD harita alanı pikseli; 1 px = 0,1 m. */
#include "depot_map.h"

#include <stddef.h>

const MapNode map_nodes[MAP_NODES] =
{
    { "A0", 40, 34, NODE_LOAD }, { "A1", 105, 34, NODE_CORR }, { "A2", 170, 34, NODE_CORR },
    { "A3", 235, 34, NODE_CORR }, { "A4", 300, 34, NODE_DROP },
    { "B0", 40, 116, NODE_CORR }, { "B2", 170, 116, NODE_CORR }, { "B4", 300, 116, NODE_CORR },
    { "C0", 40, 198, NODE_LOAD }, { "C1", 105, 198, NODE_CORR }, { "C2", 170, 198, NODE_CORR },
    { "C3", 235, 198, NODE_CORR }, { "C4", 300, 198, NODE_DROP },
    { "P1", 105, 9, NODE_PARK }, { "P2", 235, 9, NODE_PARK }, { "P3", 105, 223, NODE_PARK },
    { "P4", 235, 223, NODE_PARK }, { "P5", 92, 116, NODE_PARK }, { "P6", 248, 116, NODE_PARK },
    { "BK1", 13, 116, NODE_BASE }, { "BK2", 327, 116, NODE_BASE },
};

/* 0..11 koridor, 12..13 dar geçit (Z1, Z2), 14..21 park/üs bağlantısı (b ucu yuva) */
const MapEdge map_edges[MAP_EDGES] =
{
    { 0, 1, 65, EDGE_CORR }, { 1, 2, 65, EDGE_CORR }, { 2, 3, 65, EDGE_CORR }, { 3, 4, 65, EDGE_CORR },
    { 8, 9, 65, EDGE_CORR }, { 9, 10, 65, EDGE_CORR }, { 10, 11, 65, EDGE_CORR }, { 11, 12, 65, EDGE_CORR },
    { 0, 5, 82, EDGE_CORR }, { 5, 8, 82, EDGE_CORR }, { 4, 7, 82, EDGE_CORR }, { 7, 12, 82, EDGE_CORR },
    { 2, 6, 82, EDGE_NARROW }, { 6, 10, 82, EDGE_NARROW },
    { 1, 13, 25, EDGE_SPUR }, { 3, 14, 25, EDGE_SPUR }, { 9, 15, 25, EDGE_SPUR }, { 11, 16, 25, EDGE_SPUR },
    { 5, 17, 52, EDGE_SPUR }, { 7, 18, 52, EDGE_SPUR }, { 5, 19, 27, EDGE_SPUR }, { 7, 20, 27, EDGE_SPUR },
};

/* Düşme rafın dört yanındaki yollara: üst / alt sıra, kenar sütun (e8–e11) ve dar geçit; birlikte 14 yolun hepsi.
   Kullanıcı isteğiyle e8–e11 artık korumalı değil (04_Mimari 2.4): YR kendi çıkışındaki kutuyu üs tarafından kaldırır. */
const MapRack map_racks[MAP_RACKS] =
{
    { { 0, 1, 8, 12 }, 1 }, { { 2, 3, 10, 12 }, 3 }, { { 4, 5, 9, 13 }, 9 }, { { 6, 7, 11, 13 }, 11 },
};

/* İki düğüm arasındaki kenar; yoksa -1. */
int map_edge_between(uint8_t a, uint8_t b)
{
    for (size_t e = 0; e < MAP_EDGES; ++e)
    {
        if (((map_edges[e].a == a) && (map_edges[e].b == b)) || ((map_edges[e].a == b) && (map_edges[e].b == a)))
        {
            return (int)e;
        }
    }
    return -1;
}

/* Kaynak kimliği 21 + 3·e + k; dar geçitte iki yön aynı şerit (k = 0). */
uint8_t map_lane(uint8_t e, uint8_t d)
{
    if (map_edges[e].kind == EDGE_NARROW)
    {
        return (uint8_t)(21U + 3U * e);
    }
    return (uint8_t)(21U + 3U * e + d);
}

uint8_t map_safe(uint8_t e)
{
    return (uint8_t)(21U + 3U * e + 2U);
}

/* u→v adımının kaynağı: koridor/dar geçitte yönlü şerit, bağlantıda yuvaya giriş (yuvadan çıkışta yok). */
uint8_t map_hop_res(uint8_t u, uint8_t v)
{
    int e = map_edge_between(u, v);

    if (e < 0)
    {
        return RES_NONE;
    }
    if (map_edges[e].kind != EDGE_SPUR)
    {
        return map_lane((uint8_t)e, (uint8_t)((map_edges[e].a == u) ? 0U : 1U));
    }
    return (map_edges[e].b == v) ? v : RES_NONE;
}
