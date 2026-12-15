"""Ekran için tek kaynaktan üretim (10_Ekran 2 ve 6): harita, palet, adlar, yazı tipi ve maske atlası.

Kullanım:  python -I tools/gen_display.py [--bdf <6x13.bdf>] [--check]
  Girdi : tools/layout.json, yazı tipi tools/font/6x13_subset.bdf (ya da --bdf ile tam dosya)
  Çıktı : App/Display/display_gen.h, App/Display/display_gen.c, tools/html/15_mimari/p6_kart_gen.js,
          tools/font/6x13_subset.bdf (yalnız kullanılan glifler)
  --check: yazmaz; üretilen ile depodaki dosyalar aynı mı (çıkış kodu 0 = aynı)

Yazı tipi X11 misc-fixed 6x13 (ISO10646-1), "Public domain font. Share and enjoy."; kaynak
gitlab.freedesktop.org/xorg/font/misc-misc. Maskeler yalnız 0 ve 255 içerir: LCD ve PC aynası
aynı pikselleri yazar (karıştırma aritmetiği farkı olmaz).
"""
import base64
import json
import math
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
LAYOUT = os.path.join(HERE, "layout.json")
SUBSET = os.path.join(HERE, "font", "6x13_subset.bdf")
OUT_H = os.path.join(ROOT, "App", "Display", "display_gen.h")
OUT_C = os.path.join(ROOT, "App", "Display", "display_gen.c")
OUT_JS = os.path.join(ROOT, "tools", "html", "15_mimari", "p6_kart_gen.js")

FW, FH, ASC = 6, 13, 11       # glif hücresi ve taban çizgisi (FONTBOUNDINGBOX 6 13 0 -2)


def rgb565(hexs):
    v = int(hexs[1:], 16)
    r, g, b = (v >> 16) & 255, (v >> 8) & 255, v & 255
    return ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3)


def parse_bdf(path):
    """BDF -> {kod noktası: (başlık satırları, glif satırları, 6x13 maske)}; başlık metni ayrıca."""
    with open(path, encoding="latin-1") as f:
        lines = f.read().split("\n")
    head = []
    i = 0
    while not lines[i].startswith("CHARS "):
        head.append(lines[i])
        i += 1
    glyphs = {}
    while i < len(lines):
        if not lines[i].startswith("STARTCHAR"):
            i += 1
            continue
        block = []
        enc = None
        bbx = None
        bits = []
        in_bm = False
        while True:
            ln = lines[i]
            block.append(ln)
            if ln.startswith("ENCODING "):
                enc = int(ln.split()[1])
            elif ln.startswith("BBX "):
                bbx = [int(x) for x in ln.split()[1:]]
            elif ln == "BITMAP":
                in_bm = True
            elif ln == "ENDCHAR":
                break
            elif in_bm:
                bits.append(int(ln, 16))
            i += 1
        i += 1
        w, h, xo, yo = bbx
        cell = [[0] * FW for _ in range(FH)]
        top = ASC - (yo + h)
        nbytes = (w + 7) // 8
        for r, row in enumerate(bits):
            for c in range(w):
                if (row >> (nbytes * 8 - 1 - c)) & 1:
                    y, x = top + r, xo + c
                    if 0 <= y < FH and 0 <= x < FW:
                        cell[y][x] = 255
        glyphs[enc] = (block, cell)
    return head, glyphs


def disc(d):
    r = d / 2.0
    return [[255 if (x + 0.5 - r) ** 2 + (y + 0.5 - r) ** 2 <= r * r else 0 for x in range(d)] for y in range(d)]


def cross(w, h):
    m = [[0] * w for _ in range(h)]
    n = max(w, h)
    for i in range(n):
        x = round(i * (w - 1) / (n - 1))
        y = round(i * (h - 1) / (n - 1))
        m[y][x] = 255
        m[y][w - 1 - x] = 255
    return m


def rrect(w, h, r):
    """Köşeleri r yarıçapla yuvarlatılmış dolu dikdörtgen (araç gövdesi, kimlik etiketi)."""
    m = [[255] * w for _ in range(h)]
    for y in range(h):
        for x in range(w):
            cx = r if x < r else (w - r if x >= w - r else None)
            cy = r if y < r else (h - r if y >= h - r else None)
            if cx is not None and cy is not None:
                if (x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 > r * r:
                    m[y][x] = 0
    return m


def ring(d, dashes):
    """1 px çember; dashes > 0 ise 2*dashes parçaya bölünüp tekler atılır (kesikli halka)."""
    r = d / 2.0
    m = [[0] * d for _ in range(d)]
    for y in range(d):
        for x in range(d):
            dx, dy = x + 0.5 - r, y + 0.5 - r
            if abs(math.hypot(dx, dy) - (r - 0.5)) <= 0.5:
                if dashes:
                    a = (math.atan2(dy, dx) + math.pi) / (2 * math.pi)
                    if int(a * 2 * dashes) % 2:
                        continue
                m[y][x] = 255
    return m


def arrow(d):
    """5x5 yön oku: d 0 doğu, 1 güney, 2 batı, 3 kuzey (taban geride, uç ileride)."""
    m = [[0] * 5 for _ in range(5)]
    for y in range(5):
        for x in range(5):
            if x <= 2 * (2 - abs(y - 2)):
                m[y][x] = 255
    for _ in range(d):
        m = [[m[4 - x][y] for x in range(5)] for y in range(5)]    # saat yönünde 90 derece
    return m


def dash(n, on, off, vertical):
    """n uzunluğunda kesikli çizgi (on yanık, off boş); şeritlerin ve güvenlik şeridinin çizgisi."""
    row = [255 if (i % (on + off)) < on else 0 for i in range(n)]
    return [[v] for v in row] if vertical else [row]


def park_frame(n):
    """n x n kesikli kare çerçeve (park yuvası)."""
    m = [[0] * n for _ in range(n)]
    for i in range(n):
        on = 255 if (i % 4) < 2 else 0
        m[0][i] = m[n - 1][i] = on
        m[i][0] = m[i][n - 1] = on
    return m


def polyline(w, h, pts):
    """Kırık çizgi (zemin hasarı çatlağı)."""
    m = [[0] * w for _ in range(h)]
    for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
        n = max(abs(x1 - x0), abs(y1 - y0))
        for i in range(n + 1):
            x = int(round(x0 + (x1 - x0) * i / n))
            y = int(round(y0 + (y1 - y0) * i / n))
            m[y][x] = 255
    return m


def scale2(cell):
    out = []
    for row in cell:
        r2 = []
        for v in row:
            r2 += [v, v]
        out.append(r2)
        out.append(list(r2))
    return out


def build(bdf_path):
    with open(LAYOUT, encoding="utf-8") as f:
        L = json.load(f)
    head, glyphs = parse_bdf(bdf_path)
    cps = list(range(32, 127)) + sorted(ord(ch) for ch in L["font_extra"])
    missing = [cp for cp in cps if cp not in glyphs]
    if missing:
        raise SystemExit("yazı tipinde yok: %s" % missing)
    big = [ord(ch) for ch in L["big_chars"]]
    big.sort()

    atlas = bytearray()
    font_off = len(atlas)
    for cp in cps:
        for row in glyphs[cp][1]:
            atlas += bytes(row)
    big_off = len(atlas)
    for cp in big:
        for row in scale2(glyphs[cp][1]):
            atlas += bytes(row)
    crack = polyline(14, 13, [(1, 3), (5, 6), (3, 9), (8, 11), (12, 10)])
    for y, row in enumerate(polyline(14, 13, [(5, 6), (9, 3), (13, 1)])):
        crack[y] = [max(a, b) for a, b in zip(crack[y], row)]
    sprites = [("DISC12", disc(12)), ("DISC10", disc(10)), ("DOT5", disc(5)), ("XH", cross(16, 5)), ("XV", cross(5, 16)),
               ("VEH_H", rrect(14, 10, 2)), ("VEH_V", rrect(10, 14, 2)), ("PILL9", rrect(9, 11, 3)), ("PILL15", rrect(15, 11, 3)),
               ("RING21", ring(21, 8)), ("ARR_E", arrow(0)), ("ARR_S", arrow(1)), ("ARR_W", arrow(2)), ("ARR_N", arrow(3)),
               ("DASH_H47", dash(47, 3, 3, False)), ("DASH_V64", dash(64, 3, 3, True)), ("DOT_H47", dash(47, 1, 3, False)),
               ("DOT_V64", dash(64, 1, 3, True)), ("PARK16", park_frame(16)), ("CRACK", crack)]
    spr = []
    for name, m in sprites:
        spr.append((name, len(atlas), len(m[0]), len(m)))
        for row in m:
            atlas += bytes(row)
    assert set(atlas) <= {0, 255}

    nodes = L["nodes"]
    types = {"load": 0, "corr": 1, "drop": 2, "park": 3, "base": 4}
    edges = []
    hb = L["geom"]["hb"]
    for i, (a, b) in enumerate(L["edges"]):
        A, B = nodes[a], nodes[b]
        dx, dy = B[2] - A[2], B[3] - A[3]
        assert dx == 0 or dy == 0, "kenar eksene paralel değil: %d" % i
        ln = abs(dx) + abs(dy)
        corr = i < 14
        ll = ln - 2 * hb if corr else ln - hb
        edges.append((a, b, 1 if i in L["narrow_edges"] else 0, 1 if corr else 0, (dx > 0) - (dx < 0), (dy > 0) - (dy < 0), ln, ll))
    pal_names = list(L["palette"].keys())
    pal = [rgb565(L["palette"][k]) for k in pal_names]
    # PGA (mg), M = m10 / 10; 15. sayfadaki gösterimle aynı formül, tamsayı tablo
    pga = [int(round(10 * (math.pow(10, (m / 10.0) / 7 * math.log10(1 + 400)) - 1))) for m in range(101)]
    return L, head, glyphs, cps, big, atlas, font_off, big_off, spr, nodes, types, edges, pal_names, pal, pga


def gen_c(L, cps, big, atlas, font_off, big_off, spr, nodes, types, edges, pal_names, pal, pga):
    g = L["geom"]
    h = []
    h.append("/* ÜRETİLDİ: tools/gen_display.py <- tools/layout.json + 6x13 yazı tipi. Elle değiştirme. */")
    h.append("#ifndef DISPLAY_GEN_H")
    h.append("#define DISPLAY_GEN_H")
    h.append("")
    h.append("#include <stdint.h>")
    h.append("")
    h.append("#define DG_MAP_VER        %dU" % L["map_ver"])
    h.append("#define DG_W              %dU" % L["screen"]["w"])
    h.append("#define DG_H              %dU" % L["screen"]["h"])
    mr = L["map_rect"]
    h.append("#define DG_MAP_X          %d" % mr[0])
    h.append("#define DG_MAP_Y          %d" % mr[1])
    h.append("#define DG_MAP_W          %d" % mr[2])
    h.append("#define DG_MAP_H          %d" % mr[3])
    for k, v in g.items():
        h.append("#define DG_%-15s %d" % (k.upper(), v))
    h.append("#define DG_NODES          %dU" % len(nodes))
    h.append("#define DG_EDGES          %dU" % len(edges))
    h.append("#define DG_RACKS          %dU" % len(L["racks"]))
    h.append("#define DG_RES            %dU     // 21 kutu/yuva + 3 x 14 koridor şeridi" % (len(nodes) + 3 * 14))
    h.append("#define DG_FONT_W         %d" % FW)
    h.append("#define DG_FONT_H         %d" % FH)
    h.append("#define DG_FONT_N         %dU" % len(cps))
    h.append("#define DG_BIG_W          %d" % (FW * 2))
    h.append("#define DG_BIG_H          %d" % (FH * 2))
    h.append("#define DG_BIG_N          %dU" % len(big))
    h.append("#define DG_ATLAS_SIZE     %dU" % len(atlas))
    h.append("#define DG_ATLAS_FONT     %dU" % font_off)
    h.append("#define DG_ATLAS_BIG      %dU" % big_off)
    for name, off, w, hh in spr:
        h.append("#define DG_SPR_%-10s %dU     // %d x %d" % (name, off, w, hh))
    h.append("#define DG_MODES          %dU" % len(L["modes"]))
    h.append("#define DG_STATES         %dU" % len(L["states"]))
    h.append("#define DG_PGA_N          %dU" % len(pga))
    h.append("")
    h.append("enum")
    h.append("{")
    for i, k in enumerate(pal_names):
        h.append("    DG_C_%s = 0x%04XU," % (k.upper(), pal[i]))
    h.append("};")
    h.append("")
    h.append("enum { DG_T_LOAD, DG_T_CORR, DG_T_DROP, DG_T_PARK, DG_T_BASE };")
    h.append("")
    h.append("typedef struct")
    h.append("{")
    h.append("    int16_t x;")
    h.append("    int16_t y;")
    h.append("    uint8_t type;")
    h.append("    char name[4];")
    h.append("    char label[3];")
    h.append("} DgNode;")
    h.append("")
    h.append("typedef struct")
    h.append("{")
    h.append("    uint8_t a;")
    h.append("    uint8_t b;")
    h.append("    uint8_t narrow;")
    h.append("    uint8_t corr;")
    h.append("    int8_t ux;                  // a -> b birim yön (-1, 0, 1)")
    h.append("    int8_t uy;")
    h.append("    int16_t len;                // kutu merkezleri arası (px)")
    h.append("    int16_t ll;                 // şerit boyu: kutu kenarından kutu kenarına (yuva bağlantısında yuva merkezine)")
    h.append("} DgEdge;")
    h.append("")
    h.append("typedef struct")
    h.append("{")
    h.append("    int16_t x0;")
    h.append("    int16_t y0;")
    h.append("    int16_t x1;")
    h.append("    int16_t y1;")
    h.append("    char name[5];")
    h.append("} DgRack;")
    h.append("")
    h.append("extern const DgNode dg_nodes[DG_NODES];")
    h.append("extern const DgEdge dg_edges[DG_EDGES];")
    h.append("extern const DgRack dg_racks[DG_RACKS];")
    h.append("extern const uint16_t dg_robot_col[9];          // [1..6] taşıyıcı, [7..8] YR")
    h.append("extern const char *const dg_modes[DG_MODES];")
    h.append("extern const uint16_t dg_mode_col[DG_MODES];")
    h.append("extern const char *const dg_states[DG_STATES];")
    h.append("extern const char *const dg_queues[3];")
    h.append("extern const uint16_t dg_pga_mg[DG_PGA_N];      // m10 0..100 -> PGA (mg)")
    h.append("extern const uint16_t dg_font_cp[DG_FONT_N];    // artan kod noktası; glif i: DG_ATLAS_FONT + i * 78")
    h.append("extern const uint16_t dg_big_cp[DG_BIG_N];      // glif i: DG_ATLAS_BIG + i * 312")
    h.append("extern const uint8_t dg_atlas[DG_ATLAS_SIZE];   // A8 maskeler, yalnız 0 / 255")
    h.append("")
    h.append("#endif")
    h.append("")

    c = []
    c.append("/* ÜRETİLDİ: tools/gen_display.py <- tools/layout.json + 6x13 yazı tipi. Elle değiştirme. */")
    c.append('#include "app_config.h"')
    c.append("")
    c.append("#if APP_DISPLAY                  // ekran modülü kapalıyken (app_config.h) boş derlenir")
    c.append("")
    c.append('#include "display_gen.h"')
    c.append("")
    c.append("const DgNode dg_nodes[DG_NODES] =")
    c.append("{")
    for n in nodes:
        c.append('    { %d, %d, %d, "%s", "%s" },' % (n[2], n[3], types[n[4]], n[0], n[1]))
    c.append("};")
    c.append("")
    c.append("const DgEdge dg_edges[DG_EDGES] =")
    c.append("{")
    for e in edges:
        c.append("    { %d, %d, %d, %d, %d, %d, %d, %d }," % e)
    c.append("};")
    c.append("")
    c.append("const DgRack dg_racks[DG_RACKS] =")
    c.append("{")
    for r in L["racks"]:
        c.append('    { %d, %d, %d, %d, "%s" },' % (r[1], r[2], r[3], r[4], r[0]))
    c.append("};")
    c.append("")
    rc = ["0x0000U"] + ["DG_C_%s" % k.upper() for k in ("r1", "r2", "r3", "r4", "r5", "r6", "yr", "yr2")]
    c.append("const uint16_t dg_robot_col[9] = { %s };" % ", ".join(rc))
    c.append("const char *const dg_modes[DG_MODES] = { %s };" % ", ".join('"%s"' % m for m in L["modes"]))
    c.append("const uint16_t dg_mode_col[DG_MODES] = { %s };" % ", ".join("DG_C_%s" % k.upper() for k in L["mode_colors"]))
    c.append("const char *const dg_states[DG_STATES] = { %s };" % ", ".join('"%s"' % m for m in L["states"]))
    c.append("const char *const dg_queues[3] = { %s };" % ", ".join('"%s"' % m for m in L["queues"]))
    c.append("const uint16_t dg_pga_mg[DG_PGA_N] = { %s };" % ", ".join(str(v) for v in pga))
    c.append("const uint16_t dg_font_cp[DG_FONT_N] = { %s };" % ", ".join("0x%04X" % v for v in cps))
    c.append("const uint16_t dg_big_cp[DG_BIG_N] = { %s };" % ", ".join("0x%04X" % v for v in big))
    c.append("const uint8_t dg_atlas[DG_ATLAS_SIZE] =")
    c.append("{")
    for i in range(0, len(atlas), 26):
        c.append("    " + ", ".join("%d" % b for b in atlas[i:i + 26]) + ",")
    c.append("};")
    c.append("")
    c.append("#endif")
    c.append("")
    return "\n".join(h), "\n".join(c)


def app_carriers():
    """App/Inc/app_config.h içindeki APP_CARRIERS (taşıyıcı sayısı); tek kaynak orası."""
    import re
    s = open(os.path.join(ROOT, "App", "Inc", "app_config.h"), encoding="utf-8").read()
    m = re.search(r"#define\s+APP_CARRIERS\s+(\d+)U", s)
    if not m:
        raise SystemExit("app_config.h: APP_CARRIERS bulunamadı")
    return int(m.group(1))


def gen_js(L, cps, big, atlas, font_off, big_off, spr, nodes, types, edges, pal_names, pal, pga):
    d = {
        "MAP_VER": L["map_ver"], "W": L["screen"]["w"], "H": L["screen"]["h"], "MAP": L["map_rect"], "G": L["geom"],
        "nodes": [[n[2], n[3], types[n[4]], n[0], n[1]] for n in nodes],
        "edges": [list(e) for e in edges],
        "racks": [[r[1], r[2], r[3], r[4], r[0]] for r in L["racks"]],
        "C": {k.upper(): pal[i] for i, k in enumerate(pal_names)},
        "modes": L["modes"], "mode_col": [pal[pal_names.index(k)] for k in L["mode_colors"]],
        "states": L["states"], "queues": L["queues"], "pga": pga,
        "font_cp": cps, "big_cp": big, "font_off": font_off, "big_off": big_off,
        "spr": {name: [off, w, hh] for name, off, w, hh in spr},
        "atlas_b64": base64.b64encode(bytes(atlas)).decode("ascii"),
    }
    rc = [0] + [pal[pal_names.index(k)] for k in ("r1", "r2", "r3", "r4", "r5", "r6", "yr", "yr2")]
    d["robot_col"] = rc
    d["carriers"] = app_carriers()                 # filo: scene.c APP_CARRIERS ile aynı kaynaktan
    body = json.dumps(d, ensure_ascii=False, separators=(",", ":"))
    return ("/* ===================== ÜRETİLDİ: tools/gen_display.py <- tools/layout.json + 6x13 yazı tipi (10_Ekran 6). Elle değiştirme. ===================== */\n"
            "const KART_GEN = " + body + ";\n"
            "if (typeof module !== 'undefined') { module.exports = KART_GEN; }\n")


def gen_subset(head, glyphs, cps):
    out = list(head)
    out.append("CHARS %d" % len(cps))
    for cp in cps:
        out += glyphs[cp][0]
    out.append("ENDFONT")
    out.append("")
    return "\n".join(out)


def main():
    args = sys.argv[1:]
    check = "--check" in args
    bdf = SUBSET
    if "--bdf" in args:
        bdf = args[args.index("--bdf") + 1]
    L, head, glyphs, cps, big, atlas, font_off, big_off, spr, nodes, types, edges, pal_names, pal, pga = build(bdf)
    h, c = gen_c(L, cps, big, atlas, font_off, big_off, spr, nodes, types, edges, pal_names, pal, pga)
    js = gen_js(L, cps, big, atlas, font_off, big_off, spr, nodes, types, edges, pal_names, pal, pga)
    sub = gen_subset(head, glyphs, sorted(set(cps)))
    outs = [(OUT_H, h), (OUT_C, c), (OUT_JS, js), (SUBSET, sub)]
    bad = 0
    for path, text in outs:
        rel = os.path.relpath(path, ROOT).replace("\\", "/")
        if check:
            same = os.path.exists(path) and open(path, encoding="utf-8").read() == text
            print(("AYNI   " if same else "FARKLI ") + rel)
            bad += 0 if same else 1
        else:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            enc = "latin-1" if path == SUBSET else "utf-8"
            with open(path, "w", encoding=enc, newline="\n") as f:
                f.write(text)
            print("yazildi " + rel)
    print("atlas %d B, glif %d + buyuk %d, sprite %d" % (len(atlas), len(cps), len(big), len(spr)))
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
