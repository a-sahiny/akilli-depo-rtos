/* Depo haritası (depot_map.c) ve rota planlayıcı (planner.c, A-08) JS eşi: aynı adlar, aynı sıra, tamsayı.
   A-15 (qc.js) ve A-08 sayfası bu tek dosyayı kullanır; test_pl_js.js rastgele dünyalarda C ile karşılaştırır.
   planner_route(..., tr, log): tr(id, vars) kod görünümü izi (code.json çapaları); log dizisi verilirse
   Dijkstra'nın her adımı kaydedilir (A-08 laboratuvarı adım adım oynatır). */
(function (root) {
'use strict';
const NODE_NONE = 255, RES_NONE = 255;
const NODE = { LOAD: 0, DROP: 1, CORR: 2, PARK: 3, BASE: 4 };
const EK = { CORR: 0, NARROW: 1, SPUR: 2 };
const NODES = [['A0', 40, 34, 0], ['A1', 105, 34, 2], ['A2', 170, 34, 2], ['A3', 235, 34, 2], ['A4', 300, 34, 1],
  ['B0', 40, 116, 2], ['B2', 170, 116, 2], ['B4', 300, 116, 2], ['C0', 40, 198, 0], ['C1', 105, 198, 2], ['C2', 170, 198, 2],
  ['C3', 235, 198, 2], ['C4', 300, 198, 1], ['P1', 105, 9, 3], ['P2', 235, 9, 3], ['P3', 105, 223, 3], ['P4', 235, 223, 3],
  ['P5', 92, 116, 3], ['P6', 248, 116, 3], ['BK1', 13, 116, 4], ['BK2', 327, 116, 4]].map(a => ({ name: a[0], x: a[1], y: a[2], type: a[3] }));
const EDGES = [[0, 1, 65, 0], [1, 2, 65, 0], [2, 3, 65, 0], [3, 4, 65, 0], [8, 9, 65, 0], [9, 10, 65, 0], [10, 11, 65, 0], [11, 12, 65, 0],
  [0, 5, 82, 0], [5, 8, 82, 0], [4, 7, 82, 0], [7, 12, 82, 0], [2, 6, 82, 1], [6, 10, 82, 1],
  [1, 13, 25, 2], [3, 14, 25, 2], [9, 15, 25, 2], [11, 16, 25, 2], [5, 17, 52, 2], [7, 18, 52, 2], [5, 19, 27, 2], [7, 20, 27, 2]]
  .map(a => ({ a: a[0], b: a[1], len: a[2], kind: a[3] }));
/* fall: rafın dört yanındaki yollar (üst / alt sıra, kenar sütun, dar geçit): birlikte 14 yolun hepsi (depot_map.c) */
const RACKS = [{ fall: [0, 1, 8, 12], restock: 1 }, { fall: [2, 3, 10, 12], restock: 3 }, { fall: [4, 5, 9, 13], restock: 9 }, { fall: [6, 7, 11, 13], restock: 11 }];
const MAP_RES = 63, Z1 = 12, Z2 = 13, B2 = 6, HB = 9;
const W_ROBOTS = 8, YR_FIRST = 7, ROUTE_MAX = 24;
/* Depo filosu: 4 taşıyıcı (R1..R4) + YR1 / YR2 (robot 7, 8). Robot 5, 6 yuvaları filoda yok. Kartta app_config.h
   APP_CARRIERS; ikisinin aynı olduğunu host testi (test_scene_js.js) denetler. Algoritma sayfaları 6 taşıyıcıyla da
   çalışır (twinBrain carriers verilmezse hepsi taşıyıcı). */
const CARRIERS = 4;
const FLEET = [];
for (let r = 1; r <= W_ROBOTS; r++) if (r <= CARRIERS || r >= YR_FIRST) FLEET.push(r);
const RS = { FREE: 0, RESERVED: 1, OCCUPIED: 2, UNCERTAIN: 3 };
const INF = Infinity;

/* ---------- depot_map.c ---------- */
function map_edge_between(a, b) {
  for (let e = 0; e < EDGES.length; e++) if ((EDGES[e].a === a && EDGES[e].b === b) || (EDGES[e].a === b && EDGES[e].b === a)) return e;
  return -1;
}
function map_lane(e, d) { return EDGES[e].kind === EK.NARROW ? 21 + 3 * e : 21 + 3 * e + d; }
function map_safe(e) { return 21 + 3 * e + 2; }
function map_hop_res(u, v) {
  const e = map_edge_between(u, v);
  if (e < 0) return RES_NONE;
  if (EDGES[e].kind !== EK.SPUR) return map_lane(e, EDGES[e].a === u ? 0 : 1);
  return EDGES[e].b === v ? v : RES_NONE;
}
function res_name(x) {
  if (x < 21) return NODES[x].name;
  const e = Math.floor((x - 21) / 3), k = (x - 21) % 3, E = EDGES[e];
  if (k === 2) return 'güvenlik ' + NODES[E.a].name + '–' + NODES[E.b].name;
  if (E.kind === EK.NARROW) return (e === Z1 ? 'Z1 ' : 'Z2 ') + NODES[E.a].name + '–' + NODES[E.b].name;
  return k === 0 ? NODES[E.a].name + '→' + NODES[E.b].name : NODES[E.b].name + '→' + NODES[E.a].name;
}

/* Boş dünya: 1..6 taşıyıcı (park P1..P6), 7..8 YR (üs BK1, BK2). */
function world_new() {
  const w = { rs: new Array(MAP_RES).fill(0), ro: new Array(MAP_RES).fill(0), closed: new Array(MAP_RES).fill(0),
              edge_obs: new Array(EDGES.length).fill(0), robot: [null] };
  for (let r = 1; r <= W_ROBOTS; r++) {
    const home = 12 + r;                                   // P1..P6 = 13..18, BK1/BK2 = 19/20
    w.robot.push({ carrier: r < YR_FIRST ? 1 : 0, home: home, cut: 0, from: home, edge: NODE_NONE, dir: 0, safe: 0,
                   before_obs: 0, goal: NODE_NONE, route: [] });
  }
  return w;
}

/* ---------- planner.c ---------- */
function excluded(ex, x) { return !!ex && ex.indexOf(x) >= 0; }
function passable(w, robot, x) {
  if (w.closed[x] !== 0 && w.ro[x] !== robot) return 0;
  if (w.rs[x] === RS.UNCERTAIN && w.ro[x] !== robot) return 0;
  if (w.rs[x] === RS.OCCUPIED && w.ro[x] === robot && (x === map_lane(Z1, 0) || x === map_lane(Z2, 0))) return 0;   // dar geçitte U dönüşü yok (H-68)
  return 1;
}
/* Neden kodu (A-08 laboratuvarı): hangi kural ∞ verdi ya da hangi katsayılar eklendi. */
function hop_cost_why(w, robot, e, u, v, from, to, ex) {
  const E = EDGES[e];
  if (E.kind === EK.SPUR) {
    const slot = E.b;
    if (slot !== from && slot !== to) return { c: INF, why: 'spur_end' };
    if (NODES[slot].type === NODE.BASE && w.robot[robot].home !== slot) return { c: INF, why: 'base' };
    if (NODES[slot].type === NODE.PARK && w.robot[robot].carrier === 0) return { c: INF, why: 'park' };
    if (excluded(ex, v)) return { c: INF, why: 'ex_slot' };
    return { c: E.len, why: 'spur', len: E.len, mul: 1 };
  }
  const x = map_lane(e, E.a === u ? 0 : 1);
  if (w.edge_obs[e] !== 0) return { c: INF, why: 'obs', x: x };
  if (excluded(ex, x) || excluded(ex, v)) return { c: INF, why: 'ex', x: x };
  if (!passable(w, robot, x)) return { c: INF, why: w.closed[x] !== 0 && w.ro[x] !== robot ? 'closed' : 'uncertain', x: x, at: x };
  if (!passable(w, robot, v)) return { c: INF, why: w.closed[v] !== 0 && w.ro[v] !== robot ? 'closed' : 'uncertain', x: x, at: v };
  let k = 1, lane = 0, box = 0, st = 0;
  if (w.ro[x] !== 0 && w.ro[x] !== robot) { lane = w.rs[x] === RS.OCCUPIED ? 2 : 1; k += lane; }
  if (w.ro[v] !== 0 && w.ro[v] !== robot) { box = 1; k += 1; }
  if ((NODES[v].type === NODE.LOAD || NODES[v].type === NODE.DROP) && v !== to) { st = 1; k += 1; }
  return { c: E.len * k, why: 'ok', x: x, len: E.len, mul: k, lane: lane, box: box, st: st };
}
function hop_cost(w, robot, e, u, v, from, to, ex, tr) {
  const h = hop_cost_why(w, robot, e, u, v, from, to, ex);
  if (h.why === 'obs' && tr) tr('pl.obs', { kenar: 'e' + e });
  return h.c;
}
function planner_route(w, robot, from, to, ex, tr, log) {
  const n = NODES.length;
  const dist = new Array(n).fill(INF), prev = new Array(n).fill(NODE_NONE), done = new Array(n).fill(0);
  if (from >= n || to >= n) return null;
  dist[from] = 0;
  if (log) log.push({ k: 'init', from: from, to: to });
  for (let it = 0; it < n; it++) {
    let u = -1;
    for (let i = 0; i < n; i++) if (!done[i] && dist[i] !== INF && (u < 0 || dist[i] < dist[u])) u = i;
    if (u < 0) { if (log) log.push({ k: 'empty' }); break; }
    done[u] = 1;
    if (log) log.push({ k: 'pick', u: u, d: dist[u] });
    if (u === to) { if (log) log.push({ k: 'stop', u: u }); break; }
    for (let e = 0; e < EDGES.length; e++) {
      let v;
      if (EDGES[e].a === u) v = EDGES[e].b; else if (EDGES[e].b === u) v = EDGES[e].a; else continue;
      const h = hop_cost_why(w, robot, e, u, v, from, to, ex);
      if (h.why === 'obs' && tr) tr('pl.obs', { kenar: 'e' + e });
      const old = dist[v];
      const upd = h.c !== INF && dist[u] + h.c < dist[v];
      if (upd) { dist[v] = dist[u] + h.c; prev[v] = u; }
      if (log) log.push(Object.assign({ k: 'hop', e: e, u: u, v: v, du: dist[u], old: old, nd: upd ? dist[v] : old, upd: upd, done: done[v] }, h));
    }
  }
  if (dist[to] === INF) { if (log) log.push({ k: 'none' }); return null; }
  const node = [];
  for (let v = to; v !== NODE_NONE; v = prev[v]) node.unshift(v);
  if (tr) tr('pl.done', { rota: node.map(i => NODES[i].name).join('→'), maliyet: dist[to] });
  if (log) log.push({ k: 'done', node: node.slice(), cost: dist[to] });
  return { node: node, cost: dist[to] };
}
function route_len(node) {
  let s = 0;
  for (let i = 1; i < node.length; i++) { const e = map_edge_between(node[i - 1], node[i]); if (e >= 0) s += EDGES[e].len; }
  return s;
}

const api = { NODE_NONE, RES_NONE, NODE, EK, NODES, EDGES, RACKS, MAP_RES, Z1, Z2, B2, HB, W_ROBOTS, YR_FIRST, ROUTE_MAX, RS, INF, CARRIERS, FLEET,
  map_edge_between, map_lane, map_safe, map_hop_res, res_name, world_new, excluded, passable, hop_cost_why, hop_cost,
  planner_route, route_len };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.DEPOT = api;
})(this);
