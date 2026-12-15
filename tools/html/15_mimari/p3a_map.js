
/* ===================== Ortak harita (04_Mimari 2, MAP_VER = 2: koridor = 2 araç şeridi + orta güvenlik şeridi; Z1/Z2 tek şeritli dar geçit) ===================== */
const MAP = (function () {
  const nodes = [
    ['A0', 'Y1', 40, 34, 'load'], ['A1', '', 105, 34, 'corr'], ['A2', '', 170, 34, 'corr'], ['A3', '', 235, 34, 'corr'], ['A4', 'T1', 300, 34, 'drop'],
    ['B0', '', 40, 116, 'corr'], ['B2', '', 170, 116, 'corr'], ['B4', '', 300, 116, 'corr'],
    ['C0', 'Y2', 40, 198, 'load'], ['C1', '', 105, 198, 'corr'], ['C2', '', 170, 198, 'corr'], ['C3', '', 235, 198, 'corr'], ['C4', 'T2', 300, 198, 'drop'],
    ['P1', '', 105, 9, 'park'], ['P2', '', 235, 9, 'park'], ['P3', '', 105, 223, 'park'], ['P4', '', 235, 223, 'park'], ['P5', '', 92, 116, 'park'], ['P6', '', 248, 116, 'park'],
    ['BK1', '', 13, 116, 'base'], ['BK2', '', 327, 116, 'base'],
  ].map((a, i) => ({ id: i, n: a[0], lab: a[1], x: a[2], y: a[3], type: a[4] }));
  const HB = 9;     // kavşak kutusunun yarı boyu (px): kutu 18 × 18
  const LO = 6;     // araç şeridinin yol ekseninden uzaklığı (px); güvenlik şeridi eksende (0)
  /* 0..11 koridor (3 şerit: iki yön + orta güvenlik), 12..13 Z1/Z2 dar geçit (tek şerit, iki yönlü, güvenlik şeridi yok),
     14..21 park/üs bağlantısı (tek şerit, yuvanın parçası) */
  const edges = [[0, 1], [1, 2], [2, 3], [3, 4], [8, 9], [9, 10], [10, 11], [11, 12], [0, 5], [5, 8], [4, 7], [7, 12], [2, 6], [6, 10],
    [1, 13], [3, 14], [9, 15], [11, 16], [5, 17], [7, 18], [5, 19], [7, 20]].map((p, i) => {
    const A = nodes[p[0]];
    const B = nodes[p[1]];
    const len = Math.hypot(B.x - A.x, B.y - A.y);
    const ux = (B.x - A.x) / len;
    const uy = (B.y - A.y) / len;
    // r: a→b yönünün sağı (ekran koordinatında y aşağı); sağdan trafik
    return { id: i, a: p[0], b: p[1], len: len, ux: ux, uy: uy, rx: -uy, ry: ux, corr: i < 14, narrow: i === 12 || i === 13, special: i >= 14, ll: i < 14 ? len - 2 * HB : len - HB };
  });
  const adj = nodes.map(() => []);
  edges.forEach(e => { adj[e.a].push({ e: e.id, to: e.b }); adj[e.b].push({ e: e.id, to: e.a }); });
  // Düşme rafın dört yanındaki yollara (üst / alt sıra, servis koridoru e8–e11, Z1/Z2): 14 yolun hepsi; park/üs cepleri korumalı.
  const racks = [
    { n: 'RAF1', r: [52, 46, 158, 104], fall: [0, 1, 8, 12], restock: 1 },
    { n: 'RAF2', r: [182, 46, 288, 104], fall: [2, 3, 10, 12], restock: 3 },
    { n: 'RAF3', r: [52, 128, 158, 186], fall: [4, 5, 9, 13], restock: 9 },
    { n: 'RAF4', r: [182, 128, 288, 186], fall: [6, 7, 11, 13], restock: 11 },
  ];
  const edgeBetween = (a, b) => { const q = adj[a].find(x => x.to === b); return q ? q.e : -1; };
  // Kaynak kimlikleri: 0..20 kavşak kutusu / park / üs yuvası; 21 + 3·e + k koridor şeridi (k 0: a→b, 1: b→a, 2: güvenlik).
  // Dar geçitte (e12, e13) yalnız k = 0 kullanılır: tek şerit, iki yön aynı kaynak.
  const LR = (e, k) => 21 + 3 * e + k;
  const LX = (e, d) => (e === 12 || e === 13 ? LR(e, 0) : LR(e, d));
  const NR = 21 + 3 * 14;
  const resName = x => (x < 21 ? nodes[x].n : (x === LR(12, 0) ? 'Z1' : (x === LR(13, 0) ? 'Z2' : 'e' + Math.floor((x - 21) / 3) + ['→', '←', 'G'][(x - 21) % 3])));
  /* Koridor şeridi üzerinde nokta: d yön (0 a→b, 1 b→a), c şerit başından uzaklık (px), off yana kayma (LO araç, 0 güvenlik). */
  function lanePt(e, d, c, off) {
    const E = edges[e];
    const A = nodes[E.a];
    const B = nodes[E.b];
    if (d === 0) { return [A.x + (HB + c) * E.ux + off * E.rx, A.y + (HB + c) * E.uy + off * E.ry]; }
    return [B.x - (HB + c) * E.ux - off * E.rx, B.y - (HB + c) * E.uy - off * E.ry];
  }
  /* Park/üs bağlantısı: kavşak kutusunun kenarından yuvanın merkezine (tek şerit, eksende). */
  const spurBoxPt = e => { const E = edges[e]; const A = nodes[E.a]; return [A.x + HB * E.ux, A.y + HB * E.uy]; };
  // Raf düşmesinin bir şeridi kesme noktası, d yönündeki şerit koordinatında
  const obsC = (e, d, pos) => (d === 0 ? pos : 1 - pos) * edges[e].len - HB;
  return { nodes, edges, adj, racks, edgeBetween, LR, LX, NR, HB, LO, resName, lanePt, spurBoxPt, obsC,
    PARKS: [13, 14, 15, 16, 17, 18], BASES: [19, 20], SERVICE: [8, 9, 10, 11], B2: 6, A1: 1, A2: 2, A3: 3, A4: 4, C2: 10 };
})();
/* Dijkstra (A-08): dizi tabanlı O(V²). cost(e) null dönerse kenar kullanılamaz. */
function dijkstra(from, to, cost, nodeOk) {
  const n = MAP.nodes.length;
  const dist = new Array(n).fill(Infinity);
  const prev = new Array(n).fill(-1);
  const done = new Array(n).fill(false);
  dist[from] = 0;
  for (let it = 0; it < n; it++) {
    let u = -1;
    for (let i = 0; i < n; i++) { if (!done[i] && dist[i] < Infinity && (u < 0 || dist[i] < dist[u])) { u = i; } }
    if (u < 0) { break; }
    done[u] = true;
    if (u === to) { break; }
    for (const q of MAP.adj[u]) {
      if (nodeOk && !nodeOk(q.to)) { continue; }
      const c = cost(q.e, u, q.to);
      if (c === null) { continue; }
      if (dist[u] + c < dist[q.to]) { dist[q.to] = dist[u] + c; prev[q.to] = u; }
    }
  }
  if (dist[to] === Infinity) { return null; }
  const path = [];
  for (let v = to; v >= 0; v = prev[v]) { path.unshift(v); }
  return { path: path, d: dist[to] };
}
/* Park/üs kenarı yalnız uçlardan biri başlangıç ya da hedefse kullanılır (A-08). */
function specialOk(e, from, to) {
  const E = MAP.edges[e];
  return !E.special || E.a === from || E.b === from || E.a === to || E.b === to;
}

