/* ÜRETİLDİ: tools/gen_display.py <- tools/layout.json + 6x13 yazı tipi. Elle değiştirme. */
#ifndef DISPLAY_GEN_H
#define DISPLAY_GEN_H

#include <stdint.h>

#define DG_MAP_VER        2U
#define DG_W              480U
#define DG_H              272U
#define DG_MAP_X          0
#define DG_MAP_Y          22
#define DG_MAP_W          340
#define DG_MAP_H          232
#define DG_HB              9
#define DG_LO              6
#define DG_SLOT_HALF       5
#define DG_CORR_HALF       9
#define DG_SAFE_HALF       2
#define DG_SAFE_LINE       3
#define DG_NARROW_HALF     4
#define DG_SPUR_HALF       3
#define DG_NODES          21U
#define DG_EDGES          22U
#define DG_RACKS          4U
#define DG_RES            63U     // 21 kutu/yuva + 3 x 14 koridor şeridi
#define DG_FONT_W         6
#define DG_FONT_H         13
#define DG_FONT_N         110U
#define DG_BIG_W          12
#define DG_BIG_H          26
#define DG_BIG_N          15U
#define DG_ATLAS_SIZE     15434U
#define DG_ATLAS_FONT     0U
#define DG_ATLAS_BIG      8580U
#define DG_SPR_DISC12     13260U     // 12 x 12
#define DG_SPR_DISC10     13404U     // 10 x 10
#define DG_SPR_DOT5       13504U     // 5 x 5
#define DG_SPR_XH         13529U     // 16 x 5
#define DG_SPR_XV         13609U     // 5 x 16
#define DG_SPR_VEH_H      13689U     // 14 x 10
#define DG_SPR_VEH_V      13829U     // 10 x 14
#define DG_SPR_PILL9      13969U     // 9 x 11
#define DG_SPR_PILL15     14068U     // 15 x 11
#define DG_SPR_RING21     14233U     // 21 x 21
#define DG_SPR_ARR_E      14674U     // 5 x 5
#define DG_SPR_ARR_S      14699U     // 5 x 5
#define DG_SPR_ARR_W      14724U     // 5 x 5
#define DG_SPR_ARR_N      14749U     // 5 x 5
#define DG_SPR_DASH_H47   14774U     // 47 x 1
#define DG_SPR_DASH_V64   14821U     // 1 x 64
#define DG_SPR_DOT_H47    14885U     // 47 x 1
#define DG_SPR_DOT_V64    14932U     // 1 x 64
#define DG_SPR_PARK16     14996U     // 16 x 16
#define DG_SPR_CRACK      15252U     // 14 x 13
#define DG_MODES          8U
#define DG_STATES         24U
#define DG_PGA_N          101U

enum
{
    DG_C_SURFACE = 0x08A4U,
    DG_C_PLANE = 0x0062U,
    DG_C_CORRIDOR = 0x0883U,
    DG_C_SAFE = 0x2A0BU,
    DG_C_SAFE_LINE = 0x3AAEU,
    DG_C_BOX_EDGE = 0x1989U,
    DG_C_AXIS = 0x2A0CU,
    DG_C_GRID = 0x21A9U,
    DG_C_RACK = 0x1968U,
    DG_C_RACK_TEXT = 0x84B5U,
    DG_C_SEIS_BG = 0x08C5U,
    DG_C_UNKNOWN = 0x6BD1U,
    DG_C_R1 = 0x6DD9U,
    DG_C_R2 = 0xDC55U,
    DG_C_R3 = 0xE5ABU,
    DG_C_R4 = 0xA4DBU,
    DG_C_R5 = 0x7614U,
    DG_C_R6 = 0x9DEFU,
    DG_C_YR = 0xCD0FU,
    DG_C_YR2 = 0x8D59U,
    DG_C_GOOD = 0x4E94U,
    DG_C_WARN = 0xE5ABU,
    DG_C_SERIOUS = 0xECADU,
    DG_C_CRIT = 0xE3D0U,
    DG_C_TEXT = 0xD6FDU,
    DG_C_DIM = 0x84B5U,
    DG_C_BLUE = 0x6DD9U,
    DG_C_SAHA = 0x1106U,
    DG_C_MAP_GRID = 0x1147U,
    DG_C_ARROW = 0x5393U,
    DG_C_NARROW = 0x1123U,
    DG_C_HAZ = 0xE5ABU,
    DG_C_SHELF_LINE = 0x430FU,
    DG_C_SHELF_BAR = 0x5BB2U,
    DG_C_BOX = 0xB44AU,
    DG_C_BOX_TOP = 0xD54EU,
    DG_C_BOX_TAPE = 0x7AE7U,
    DG_C_EMPTY = 0x1127U,
    DG_C_ZONE = 0x3DD5U,
    DG_C_ZONE_BG = 0x1167U,
    DG_C_PARK = 0x5BB2U,
    DG_C_BASE = 0x8D59U,
    DG_C_BODY = 0xE75EU,
    DG_C_YR_BODY = 0xD677U,
    DG_C_WINDOW = 0x1947U,
    DG_C_EYE = 0x273FU,
    DG_C_CRACK = 0x38E4U,
    DG_C_YR_STRIPE = 0x6B0AU,
};

enum { DG_T_LOAD, DG_T_CORR, DG_T_DROP, DG_T_PARK, DG_T_BASE };

typedef struct
{
    int16_t x;
    int16_t y;
    uint8_t type;
    char name[4];
    char label[3];
} DgNode;

typedef struct
{
    uint8_t a;
    uint8_t b;
    uint8_t narrow;
    uint8_t corr;
    int8_t ux;                  // a -> b birim yön (-1, 0, 1)
    int8_t uy;
    int16_t len;                // kutu merkezleri arası (px)
    int16_t ll;                 // şerit boyu: kutu kenarından kutu kenarına (yuva bağlantısında yuva merkezine)
} DgEdge;

typedef struct
{
    int16_t x0;
    int16_t y0;
    int16_t x1;
    int16_t y1;
    char name[5];
} DgRack;

extern const DgNode dg_nodes[DG_NODES];
extern const DgEdge dg_edges[DG_EDGES];
extern const DgRack dg_racks[DG_RACKS];
extern const uint16_t dg_robot_col[9];          // [1..6] taşıyıcı, [7..8] YR
extern const char *const dg_modes[DG_MODES];
extern const uint16_t dg_mode_col[DG_MODES];
extern const char *const dg_states[DG_STATES];
extern const char *const dg_queues[3];
extern const uint16_t dg_pga_mg[DG_PGA_N];      // m10 0..100 -> PGA (mg)
extern const uint16_t dg_font_cp[DG_FONT_N];    // artan kod noktası; glif i: DG_ATLAS_FONT + i * 78
extern const uint16_t dg_big_cp[DG_BIG_N];      // glif i: DG_ATLAS_BIG + i * 312
extern const uint8_t dg_atlas[DG_ATLAS_SIZE];   // A8 maskeler, yalnız 0 / 255

#endif
