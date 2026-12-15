/* Depo haritası (04_Mimari 2, MAP_VER = 2): düğümler, kenarlar, raflar ve kaynak kimlikleri.
   Sabit tablo; ctrl'un saf modülleri (planner, quake_ctrl) ve host testleri okur. JS eşi: 19_algo/a15_deprem/qc.js. */
#ifndef DEPOT_MAP_H
#define DEPOT_MAP_H

#include <stdint.h>

#define MAP_NODES   21U
#define MAP_EDGES   22U
#define MAP_RES     63U                 // 21 kutu/yuva + 14 koridor × 3 şerit
#define MAP_RACKS   4U
#define NODE_NONE   0xFFU
#define RES_NONE    0xFFU
#define MAP_HB      9U                  // kavşak kutusunun yarı boyu (px)

#define MAP_Z1      12U                 // dar geçit A2–B2
#define MAP_Z2      13U                 // dar geçit B2–C2
#define MAP_B2      6U                  // dar bölgenin ortasındaki kavşak

typedef enum
{
    NODE_LOAD = 0,                      // yükleme istasyonu (Y1, Y2)
    NODE_DROP,                          // teslim istasyonu (T1, T2)
    NODE_CORR,                          // kavşak
    NODE_PARK,                          // taşıyıcı park yuvası
    NODE_BASE                           // yardımcı robot üssü
} NodeType;

typedef enum
{
    EDGE_CORR = 0,                      // koridor: iki araç şeridi + güvenlik şeridi
    EDGE_NARROW,                        // dar geçit: tek şerit, iki yönlü
    EDGE_SPUR                           // park/üs bağlantısı: yuvanın parçası, b ucu yuva
} EdgeKind;

typedef struct
{
    char name[4];
    int16_t x;
    int16_t y;
    uint8_t type;                       // NodeType
} MapNode;

typedef struct
{
    uint8_t a;
    uint8_t b;
    uint16_t len;                       // px (bütün kenarlar eksene paralel: tamsayı)
    uint8_t kind;                       // EdgeKind
} MapEdge;

typedef struct
{
    uint8_t fall[4];                    // malzemenin düşebileceği kenarlar: rafın dört yanındaki yollar
    uint8_t restock;                    // yerine koyma kavşağı
} MapRack;

extern const MapNode map_nodes[MAP_NODES];
extern const MapEdge map_edges[MAP_EDGES];
extern const MapRack map_racks[MAP_RACKS];

int map_edge_between(uint8_t a, uint8_t b);         // kenar kimliği; yoksa -1
uint8_t map_lane(uint8_t e, uint8_t d);             // araç şeridi kaynağı (d 0: a→b, 1: b→a); dar geçitte tek şerit
uint8_t map_safe(uint8_t e);                        // güvenlik şeridi kaynağı (yalnız koridor)
uint8_t map_hop_res(uint8_t u, uint8_t v);          // u→v adımının şerit kaynağı; park/üs bağlantısında yuva

#endif
