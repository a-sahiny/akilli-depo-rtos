/* A-15 (quake_ctrl.c) JS eşi: aynı adlar, aynı sıra. Harita ve planlayıcı (A-08) ortak common/depot.js'ten.
   Bütün değerler tamsayı; test_qc_js.js sayfadaki depo modelinin her karar çağrısını C'de yeniden oynatır ve
   sonuçları satır satır karşılaştırır. tr(id, vars): sayfadaki kod görünümü için iz (code.json çapaları). */
(function (root) {
'use strict';
const D = (typeof module !== 'undefined' && module.exports) ? require('../common/depot.js') : root.DEPOT;
const { NODE_NONE, RES_NONE, NODE, EK, NODES, EDGES, RACKS, MAP_RES, Z1, Z2, B2, HB, W_ROBOTS, YR_FIRST, RS,
        map_edge_between, map_lane, map_safe, planner_route, route_len } = D;
const QE = { LEVEL_UP: 2, LEVEL_DOWN: 3, END: 4 };
const OBS = { ITEM: 0, DAMAGE: 1 };
const QT = { NONE: 0, GO: 1, WORK: 2, RACK: 3, TOW: 4, DROP: 5 };             // TOW / DROP: kurtarma (K-24)
const QA = { SPEED: 1, ROUTE: 2, YIELD: 3, SYNC_REQ: 4, TASK: 5, BACKOFF: 6, STALL: 7, DROP: 8, RESCUE: 9 };
const PUR = { PICKUP: 1, DELIVER: 2, PARK: 3, CLEAR: 4, RESTOCK: 5, INSPECT: 6, RETURN_BASE: 7, DETOUR: 8, BACKOFF: 9, RESCUE: 10 };
const QC = { OBS_MAX: 8, BIN_MAX: 8, ACT_MAX: 32, YIELD_COST: 40, STUCK_MS: 5000, TABU_MS: 10000, STALL_MS: 30000, RESCUE_MAX: 2,
             STOP_RESCUE_MS: 5000 };   // STOP_RESCUE_MS: operatör STOP'undaki robot bu kadar sonra yoldan çekilir (K-26)

/* ---------- quake_ctrl.c ---------- */
function emit(out, kind, robot, a, b) {
  if (out.act.length >= QC.ACT_MAX) { out.lost++; return; }
  out.act.push({ kind: kind, robot: robot, a: a, b: b });
}
const is_yr = r => r >= YR_FIRST;
function find_obs(s, id) { return s.obs.find(o => o.id === id) || null; }
function queue_remove(s, id) { s.queue = s.queue.filter(x => x !== id); }
function route_uses_edge(R, e) {
  let prev = R.from;
  for (const v of R.route) { if (map_edge_between(prev, v) === e) return 1; prev = v; }
  return 0;
}
const route_has_node = (R, n) => R.route.indexOf(n) >= 0;
function pose_res(R) {
  if (R.edge === NODE_NONE) return R.from;
  if (R.safe) return map_safe(R.edge);
  if (EDGES[R.edge].kind === EK.SPUR) return EDGES[R.edge].b;
  return map_lane(R.edge, R.dir);
}
function replan(s, w, r, purpose, ex, out, tr) {
  const R = w.robot[r];
  const T = is_yr(r) ? s.task[r - 6] : null;
  const target = T && T.phase === QT.GO ? T.x : R.goal;
  if (target === NODE_NONE) return;
  const rt = R.from === target ? null : planner_route(w, r, R.from, target, ex, tr);
  if (R.from === target || rt) {
    const route = R.from !== target ? rt.node.slice(1) : [];
    if (T && T.phase === QT.GO && T.rescue === 0) route.push(T.y);
    R.route = route;
    emit(out, QA.ROUTE, r, purpose, 1);
  } else {
    R.route = [];
    emit(out, QA.ROUTE, r, purpose, 0);
  }
  if (purpose === PUR.DETOUR) s.detours++;
}
/* Kapanma kalktı: rotası olan robot bir sonraki karar düğümünden yeniden planlanır; rota değiştiyse ROUTE. */
function reoptimize(s, w, out, tr) {
  for (let r = 1; r <= W_ROBOTS; r++) {
    const R = w.robot[r];
    const T = is_yr(r) ? s.task[r - 6] : null;
    const go = T && T.phase === QT.GO && T.rescue === 0 ? 1 : 0;   // kurtarmada son adım yok
    const target = go ? T.x : R.goal;
    if (R.cut !== 0 || R.route.length === 0 || target === NODE_NONE || R.from === target) continue;
    const rt = planner_route(w, r, R.from, target, null);
    if (!rt) continue;
    const route = rt.node.slice(1);
    if (go) route.push(T.y);
    if (route.length === R.route.length && route.every((v, k) => v === R.route[k])) continue;
    R.route = route;
    emit(out, QA.ROUTE, r, PUR.DETOUR, 1);
    if (tr) tr('q.opt', { robot: rname(r), 'yeni rota': [R.from].concat(route).map(i => NODES[i].name).join('→') });
  }
}
function eligible(s, w, o) {
  if (o.kind === OBS.DAMAGE && s.level > 0) return 0;
  if (w.closed[map_lane(o.e, 0)] !== 0) return 0;
  return 1;
}
function set_zone(w, on) { w.closed[map_lane(Z1, 0)] = on; w.closed[B2] = on; w.closed[map_lane(Z2, 0)] = on; }

function best_option(s, w, yr, now, tr) {
  const R = w.robot[yr], k = yr - 6;
  let best = null;
  for (const id of s.queue) {
    let o = null;
    for (const q of s.obs) if (q.id === id) o = q;
    if (!o || !eligible(s, w, o)) { if (tr && o) tr('h.elig', { engel: '#' + o.id, neden: o.kind === OBS.DAMAGE && s.level > 0 ? 'hasar: deprem sürüyor' : 'kapalı bölgede' }); continue; }
    if (s.tabu_obs[k] === o.id && now < s.tabu_until[k]) continue;
    if (o.kind === OBS.ITEM && s.bin[k].length >= QC.BIN_MAX) continue;
    const E = EDGES[o.e], narrow = E.kind === EK.NARROW;
    const d0 = narrow ? (E.a === B2 ? 1 : 0) : 0, d1 = narrow ? d0 : 1;
    for (let d = d0; d <= d1; d++) {
      const x = d === 0 ? E.a : E.b, lane = map_lane(o.e, d);
      if (tr) tr('h.end', { YR: yr === 7 ? 'YR1' : 'YR2', engel: '#' + o.id + ' e' + o.e, uç: NODES[x].name });
      if (w.rs[lane] === RS.UNCERTAIN) continue;
      const h = w.ro[lane] !== 0 && w.ro[lane] !== yr ? w.ro[lane] : 0;
      if (h !== 0 && !narrow && w.rs[map_safe(o.e)] !== RS.FREE) { if (tr) tr('h.skip', { öndeki: 'R' + h, 'güvenlik şeridi': 'dolu' }); continue; }
      const rt = R.from === x ? { node: [x], cost: 0 } : planner_route(w, yr, R.from, x, null, tr);
      if (!rt) continue;
      const cost = route_len(rt.node) + (h !== 0 ? QC.YIELD_COST : 0);
      if (tr) tr('h.cost', { uç: NODES[x].name, yol: route_len(rt.node), öndeki: h ? 'R' + h + ' (+40)' : '-', maliyet: cost });
      if (!best || cost < best.cost) best = { id: o.id, d: d, h: h, cost: cost, rt: rt };
    }
  }
  return best;
}
function assign(s, w, yr, opt, out, tr) {
  const R = w.robot[yr], T = s.task[yr - 6], o = find_obs(s, opt.id), E = EDGES[o.e];
  queue_remove(s, opt.id);
  T.phase = QT.GO; T.obs = opt.id; T.e = o.e; T.d = opt.d;
  T.x = opt.d === 0 ? E.a : E.b; T.y = opt.d === 0 ? E.b : E.a; T.kind = o.kind; T.rack = o.rack;
  R.goal = NODE_NONE;
  R.route = opt.rt.node.slice(1);
  R.route.push(T.y);
  emit(out, QA.TASK, yr, opt.id, T.x);
  emit(out, QA.ROUTE, yr, o.kind === OBS.ITEM ? PUR.CLEAR : PUR.INSPECT, 1);
  if (tr) tr('a.task', { YR: yr === 7 ? 'YR1' : 'YR2', engel: '#' + opt.id, uç: NODES[T.x].name, maliyet: opt.cost });
  if (opt.h !== 0 && E.kind === EK.CORR) {
    s.yield_to[opt.h] = yr;
    emit(out, QA.YIELD, opt.h, yr, 0);
    if (tr) tr('a.yield', { robot: 'R' + opt.h, 'yol verdiği': yr === 7 ? 'YR1' : 'YR2' });
  }
}
function restock_or_base(s, w, yr, out, tr) {
  const R = w.robot[yr], k = yr - 6, T = s.task[k];
  for (let i = 0; i < s.bin[k].length; i++) {
    const rack = s.bin[k][i];
    if (s.bin[k].slice(0, i).indexOf(rack) >= 0) continue;
    const n = RACKS[rack].restock;
    const rt = R.from === n ? null : planner_route(w, yr, R.from, n, null, tr);
    if (R.from === n || rt) {
      T.phase = QT.RACK; T.rack = rack; T.x = n;
      R.goal = n;
      R.route = R.from !== n ? rt.node.slice(1) : [];
      emit(out, QA.ROUTE, yr, PUR.RESTOCK, 1);
      if (tr) tr('r.rack', { YR: yr === 7 ? 'YR1' : 'YR2', raf: 'RAF' + (rack + 1), kavşak: NODES[n].name });
      return;
    }
  }
  if (R.from !== R.home && (R.goal !== R.home || R.route.length === 0)) {
    R.goal = R.home;
    replan(s, w, yr, PUR.RETURN_BASE, null, out, tr);
    if (tr) tr('r.base', { YR: yr === 7 ? 'YR1' : 'YR2', üs: NODES[R.home].name });
  }
}
/* quake_ctrl.c rescue_assign (K-24): kuyruktaki ilk kurtarmaya boştaki en yakın YR. */
function rescue_assign(s, w, out, tr) {
  if (s.rq.length === 0) return 0;
  const v = s.rq[0].v, x = s.rq[0].x;
  let who = 0, best = 0, brt = null;
  for (let r = YR_FIRST; r <= W_ROBOTS; r++) {
    const R = w.robot[r];
    if (R.cut !== 0 || s.task[r - 6].phase !== QT.NONE) continue;
    const rt = R.from === x ? { n: 1, node: [x] } : planner_route(w, r, R.from, x, null);
    if (!rt) continue;
    const cost = route_len(rt.node);
    if (who === 0 || cost < best) { who = r; best = cost; brt = rt; }
  }
  if (who === 0) return 0;
  s.rq.shift();
  const T = s.task[who - 6], R = w.robot[who];
  Object.assign(T, { phase: R.edge === NODE_NONE && R.from === x ? QT.WORK : QT.GO, obs: 0, e: NODE_NONE, d: 0, x: x, y: NODE_NONE, kind: 0, rack: 0, rescue: v });
  R.goal = x;
  R.route = brt.node.slice(1);
  s.rescues++;
  emit(out, QA.RESCUE, who, v, x);
  emit(out, QA.ROUTE, who, PUR.RESCUE, 1);
  if (tr) tr('v.go', { YR: rname(who), kurtarılan: rname(v), 'vinç noktası': NODES[x].name, yol: best + ' px' });
  return 1;
}
function rescue_known(s, v) { return s.rq.some(q => q.v === v) || s.task[1].rescue === v || s.task[2].rescue === v; }
function qc_rescue_request(s, w, v, x, now, out, tr) {
  if (v === 0 || v >= YR_FIRST || x >= NODES.length || rescue_known(s, v) || s.rq.length >= QC.RESCUE_MAX) return 0;
  s.rq.push({ v: v, x: x });
  while (rescue_assign(s, w, out, tr)) { /* ikinci istek ikinci YR'ye */ }
  return 1;
}
function qc_rescue_phase(s, v) {
  if (v === 0 || v >= YR_FIRST) return QT.NONE;
  for (let k = 1; k <= 2; k++) if (s.task[k].rescue === v) return s.task[k].phase;
  return s.rq.some(q => q.v === v) ? QT.GO : QT.NONE;
}
function qc_rescue_at(s, yr, node) {
  if (!is_yr(yr)) return;
  const T = s.task[yr - 6];
  if (T.rescue !== 0 && T.phase === QT.GO && node === T.x) T.phase = QT.WORK;
  else if (T.rescue !== 0 && T.phase === QT.TOW && node === T.x) T.phase = QT.DROP;
}
function slot_junction(p) {
  const E = EDGES.find(e => e.kind === EK.SPUR && (e.a === p || e.b === p));
  return E ? (E.a === p ? E.b : E.a) : NODE_NONE;
}
function qc_rescue_lifted(s, w, yr, v, now, out, tr) {
  if (!is_yr(yr) || v === 0 || v >= YR_FIRST) return NODE_NONE;
  const T = s.task[yr - 6], Y = w.robot[yr], V = w.robot[v];
  if (T.rescue !== v || T.phase !== QT.WORK) return NODE_NONE;
  let best = NODE_NONE, bj = NODE_NONE, bc = 0, brt = null;
  for (let p = 0; p < NODES.length; p++) {
    if (NODES[p].type !== NODE.PARK || w.rs[p] !== RS.FREE) continue;
    let claimed = 0;
    for (let r = 1; r <= W_ROBOTS; r++) if (r !== v && w.robot[r].goal === p) claimed = 1;
    const j = slot_junction(p);
    if (claimed || j === NODE_NONE) continue;
    const rt = Y.from === j ? { n: 1, node: [j] } : planner_route(w, yr, Y.from, j, null);
    if (!rt) continue;
    const cost = route_len(rt.node);
    if (best === NODE_NONE || cost < bc) { best = p; bj = j; bc = cost; brt = rt; }
  }
  if (best === NODE_NONE) return NODE_NONE;
  for (let x = 0; x < MAP_RES; x++) if (w.ro[x] === v) { w.rs[x] = RS.FREE; w.ro[x] = 0; }
  Object.assign(V, { edge: NODE_NONE, safe: 0, before_obs: 0, from: bj, goal: best, route: [best], need: [] });
  T.phase = QT.TOW; T.x = bj; T.y = best;
  Y.goal = bj;
  Y.route = brt.node.slice(1);
  if (Y.route.length === 0) T.phase = QT.DROP;
  emit(out, QA.ROUTE, yr, PUR.RESCUE, 1);
  if (tr) tr('v.lift', { YR: rname(yr), kurtarılan: rname(v), park: NODES[best].name, kavşak: NODES[bj].name });
  return best;
}
/* quake_ctrl.c qc_winch_point (K-26): STOP'taki robotun vinç noktası. */
function qc_winch_point(w, r) {
  const R = w.robot[r];
  if (R.edge !== NODE_NONE) {
    const E = EDGES[R.edge];
    if (E.kind === EK.SPUR) return NODE_NONE;
    const rear = R.dir === 0 ? E.a : E.b;
    if (w.rs[rear] === RS.FREE) return rear;
    if (w.rs[R.from] === RS.FREE) return R.from;
    return rear;
  }
  const n = R.from;
  if (n >= NODES.length || NODES[n].type === NODE.PARK || NODES[n].type === NODE.BASE) return NODE_NONE;
  let first = NODE_NONE;
  for (let e = 0; e < EDGES.length; e++) {
    const E = EDGES[e];
    if (E.kind === EK.SPUR || (E.a !== n && E.b !== n)) continue;
    const m = E.a === n ? E.b : E.a;
    if (first === NODE_NONE) first = m;
    if (w.rs[m] === RS.FREE) return m;
  }
  return first;
}
function qc_rescue_dropped(s, w, yr, v, now, out, tr) {
  if (!is_yr(yr)) return 0;
  const T = s.task[yr - 6];
  if (T.rescue !== v || T.phase !== QT.DROP) return 0;
  Object.assign(T, { phase: 0, obs: 0, e: 0, d: 0, x: 0, y: 0, kind: 0, rack: 0, rescue: 0 });
  w.robot[yr].goal = NODE_NONE;
  w.robot[yr].route = [];
  s.progress_ms = now;
  if (tr) tr('v.drop', { YR: rname(yr), kurtarılan: rname(v) });
  assign_idle(s, w, now, out, tr);
  return 1;
}
function qc_helper_step(s, w, yr, now, out, tr) {
  if (w.robot[yr].cut !== 0 || s.task[yr - 6].phase !== QT.NONE) return;
  while (rescue_assign(s, w, out, tr)) { /* kurtarma engelden önce */ }
  if (s.task[yr - 6].phase !== QT.NONE) return;
  const opt = best_option(s, w, yr, now, tr);
  if (opt) { assign(s, w, yr, opt, out, tr); return; }
  restock_or_base(s, w, yr, out, tr);
}
function assign_idle(s, w, now, out, tr) {
  while (rescue_assign(s, w, out, tr)) { /* kurtarma engelden önce */ }
  for (;;) {
    let best = null, who = 0;
    for (let r = YR_FIRST; r <= W_ROBOTS; r++) {
      if (w.robot[r].cut !== 0 || s.task[r - 6].phase !== QT.NONE) continue;
      const opt = best_option(s, w, r, now, tr);
      if (opt && (who === 0 || opt.cost < best.cost)) { best = opt; who = r; }
    }
    if (who === 0) break;
    if (tr) tr('i.pick', { seçilen: who === 7 ? 'YR1' : 'YR2', maliyet: best.cost });
    assign(s, w, who, best, out, tr);
  }
  for (let r = YR_FIRST; r <= W_ROBOTS; r++) if (w.robot[r].cut === 0 && s.task[r - 6].phase === QT.NONE) restock_or_base(s, w, r, out, tr);
}
function qc_new() {
  const task = () => ({ phase: 0, obs: 0, e: 0, d: 0, x: 0, y: 0, kind: 0, rack: 0, rescue: 0 });
  return { level: 0, speed_pct: 100, obs: [], next_id: 1, queue: [], task: [task(), task(), task()], bin: [[], [], []],
           tabu_obs: [0, 0, 0], tabu_until: [0, 0, 0], yield_to: new Array(W_ROBOTS + 1).fill(0), progress_ms: 0, stalls: 0, dropped: 0, detours: 0,
           rq: [], rescues: 0 };
}
function qc_level(s, w, ev, level, now, out, tr) {
  if (ev === QE.LEVEL_UP && level === 1) {
    s.level = 1; s.speed_pct = 60;
    emit(out, QA.SPEED, 0, 60, 1);
    if (tr) tr('l.l1', { seviye: 1, hız: '60 %' });
  } else if (ev === QE.LEVEL_UP && level === 2) {
    s.level = 2; s.speed_pct = 30;
    emit(out, QA.SPEED, 0, 30, 2);
    if (tr) tr('l.l2', { seviye: 2, hız: '30 %' });
    set_zone(w, 1);
    if (tr) tr('l.zone', { kapalı: 'Z1, B2, Z2' });
    for (let r = 1; r <= W_ROBOTS; r++) {
      const R = w.robot[r];
      if (R.cut !== 0 || (is_yr(r) && s.task[r - 6].phase === QT.WORK)) continue;
      const inside = w.closed[pose_res(R)] !== 0;
      const uses = route_uses_edge(R, Z1) || route_uses_edge(R, Z2) || route_has_node(R, B2);
      if (tr && uses) tr('l.inside', { robot: rname(r), içeride: inside ? 'evet: devam' : 'hayır' });
      if (!inside && uses) { replan(s, w, r, PUR.DETOUR, null, out, tr); if (tr) tr('l.detour', { robot: rname(r), 'yeni rota': R.route.map(i => NODES[i].name).join('→') || 'yok' }); }
    }
  } else if (ev === QE.LEVEL_DOWN) {
    s.level = 1; s.speed_pct = 60;
    set_zone(w, 0);
    emit(out, QA.SPEED, 0, 60, 1);
    if (tr) tr('l.down', { seviye: 1, bölge: 'açık', hız: '60 %' });
    reoptimize(s, w, out, tr);
  } else if (ev === QE.END) {
    s.level = 0; s.speed_pct = 100;
    set_zone(w, 0);
    emit(out, QA.SPEED, 0, 100, 0);
    emit(out, QA.SYNC_REQ, 0, 3, 0);
    if (tr) tr('l.end', { hız: '100 %', 'SYNC_REQ': 'QUAKE' });
    reoptimize(s, w, out, tr);
    assign_idle(s, w, now, out, tr);
    if (tr) tr('l.wake', { 'bekleyen engel': s.queue.length });
  }
}
function qc_obstacle_seen(s, w, e, kind, rack, now, out, tr) {
  if (s.obs.length >= QC.OBS_MAX || w.edge_obs[e] !== 0) {
    s.dropped++;
    emit(out, QA.DROP, 0, e, 0);
    if (tr) tr('o.drop', { kenar: 'e' + e, reddedilen: s.dropped });
    return 0;
  }
  if (s.obs.length === 0) s.progress_ms = now;
  const o = { id: s.next_id, e: e, kind: kind, rack: rack };
  s.obs.push(o);
  s.next_id = s.next_id === 255 ? 1 : s.next_id + 1;
  s.queue.push(o.id);
  w.edge_obs[e] = o.id;
  if (tr) tr('o.reg', { engel: '#' + o.id, kenar: 'e' + e, tür: kind === OBS.ITEM ? 'malzeme' : 'hasar' });
  for (let r = 1; r <= W_ROBOTS; r++) {
    const R = w.robot[r];
    if (R.cut !== 0 || (is_yr(r) && s.task[r - 6].phase >= QT.WORK)) continue;
    if (route_uses_edge(R, e)) { replan(s, w, r, PUR.DETOUR, null, out, tr); if (tr) tr('o.detour', { robot: rname(r), 'yeni rota': R.route.map(i => NODES[i].name).join('→') || 'yok' }); }
  }
  for (let r = YR_FIRST; r <= W_ROBOTS; r++) {
    const T = s.task[r - 6];
    if (w.robot[r].cut !== 0 || T.phase === QT.GO || T.phase === QT.WORK) continue;
    if (T.phase === QT.RACK) T.phase = QT.NONE;
  }
  if (tr) tr('o.assign', { 'kuyruk': s.queue.map(x => '#' + x).join(' ') });
  assign_idle(s, w, now, out, tr);
  return o.id;
}
function qc_yr_at_obstacle(s, yr, tr) {
  const T = s.task[yr - 6];
  if (T.phase === QT.GO) { T.phase = QT.WORK; if (tr) tr('w.work', { YR: rname(yr), iş: T.kind === OBS.ITEM ? 'CLEAR 3 s' : 'INSPECT 4 s' }); }
}
function qc_obstacle_cleared(s, w, by, id, now, out, tr) {
  const i = s.obs.findIndex(o => o.id === id);
  if (i < 0) return;
  const o = s.obs[i], kind = o.kind, rack = o.rack, e = o.e;
  w.edge_obs[o.e] = 0;
  if (tr) tr('c.open', { engel: '#' + id, kenar: 'e' + o.e, kaldıran: by ? rname(by) : 'operatör' });
  s.obs[i] = s.obs[s.obs.length - 1];
  s.obs.pop();
  queue_remove(s, id);
  s.progress_ms = now;
  for (let r = 1; r <= W_ROBOTS; r++) {
    const y = s.yield_to[r];
    if (y !== 0 && s.task[y - 6].obs === id) { s.yield_to[r] = 0; if (tr) tr('c.yield', { robot: rname(r), durum: 'güvenlik şeridinden devam' }); }
  }
  for (let r = YR_FIRST; r <= W_ROBOTS; r++) {
    const T = s.task[r - 6];
    if (T.obs === id && (T.phase === QT.GO || T.phase === QT.WORK)) {
      T.phase = QT.NONE; T.obs = 0;
      if (r !== by) w.robot[r].route = [];
      else if (EDGES[e].kind === EK.NARROW && w.robot[r].edge === e) {   // dar geçitten geldiği uca geri çıkar (docs/16, H-68)
        const Y = w.robot[r];
        Y.from = T.x; Y.dir = 1 - Y.dir; Y.goal = T.x; Y.route = [];
        emit(out, QA.BACKOFF, r, e, 0);
        emit(out, QA.ROUTE, r, PUR.BACKOFF, 1);
        if (tr) tr('c.back', { YR: rname(r), 'geri çıkış': NODES[T.x].name });
      }
    }
  }
  if (is_yr(by) && kind === OBS.ITEM && s.bin[by - 6].length < QC.BIN_MAX) { s.bin[by - 6].push(rack); if (tr) tr('c.bin', { YR: rname(by), kutu: s.bin[by - 6].map(k => 'RAF' + (k + 1)).join(' ') }); }
  for (let r = 1; r <= W_ROBOTS; r++) {
    const R = w.robot[r];
    if (R.cut === 0 && R.goal !== NODE_NONE && R.route.length === 0 && R.from !== R.goal) { replan(s, w, r, PUR.DETOUR, null, out, tr); if (tr) tr('c.replan', { robot: rname(r), 'yeni rota': R.route.map(i => NODES[i].name).join('→') || 'yok' }); }
  }
  reoptimize(s, w, out, tr);
}
function qc_restocked(s, w, yr, now, tr) {
  const k = yr - 6, rack = s.task[k].rack;
  if (s.task[k].phase !== QT.RACK) return;               // geç gelen RESTOCKED: yeni engel görevi silinmez (H-71)
  s.bin[k] = s.bin[k].filter(x => x !== rack);
  if (tr) tr('r.rest', { YR: rname(yr), raf: 'RAF' + (rack + 1), 'kutuda kalan': s.bin[k].length });
  s.task[k].phase = QT.NONE;
  w.robot[yr].goal = NODE_NONE;
  s.progress_ms = now;
}
function qc_blocked_ahead(s, w, r, now, out, tr) {
  const R = w.robot[r];
  if (R.edge === NODE_NONE || EDGES[R.edge].kind !== EK.NARROW) {
    R.before_obs = 1;                                    // engelin önünde durduğu bilinir (H-69)
    if (s.yield_to[r] !== 0) emit(out, QA.YIELD, r, s.yield_to[r], 0);
    if (tr) tr('b.wait', { robot: rname(r), karar: s.yield_to[r] ? 'koridorda bekler, ' + rname(s.yield_to[r]) + ' için yol verir' : 'koridorda bekler' });
    return;
  }
  const e = R.edge, ex = [map_lane(e, 0)];
  R.from = R.dir === 0 ? EDGES[e].a : EDGES[e].b;
  R.dir = 1 - R.dir;
  R.before_obs = 0;
  emit(out, QA.BACKOFF, r, e, 0);
  if (tr) tr('b.back', { robot: rname(r), 'geri döndüğü uç': NODES[R.from].name });
  replan(s, w, r, PUR.BACKOFF, ex, out, tr);
}
function qc_yr_stuck(s, w, yr, now, out, tr) {
  const k = yr - 6, T = s.task[k];
  if (T.phase !== QT.GO || T.rescue !== 0) return;              // kurtarmada YR bekler
  s.queue.push(T.obs);
  s.tabu_obs[k] = T.obs;
  s.tabu_until[k] = now + QC.TABU_MS;
  if (tr) tr('s.tabu', { YR: rname(yr), engel: '#' + T.obs, 'tabu bitişi': (now + QC.TABU_MS) / 1000 + ' s' });
  for (let r = 1; r <= W_ROBOTS; r++) if (s.yield_to[r] === yr) s.yield_to[r] = 0;
  T.phase = QT.NONE; T.obs = 0;
  w.robot[yr].route = [];
  qc_helper_step(s, w, yr, now, out, tr);
}
function qc_progress(s, now, out, tr) {
  if (s.obs.length === 0 || ((now - s.progress_ms) >>> 0) <= QC.STALL_MS) return 0;
  let pick = 0;
  for (let i = 0; i < s.obs.length && pick === 0; i++) for (let k = 1; k <= 2; k++) if (s.tabu_obs[k] === s.obs[i].id && now < s.tabu_until[k]) pick = s.obs[i].id;
  for (let i = 0; i < s.queue.length && pick === 0; i++) pick = s.queue[i];
  for (let i = 0; i < s.obs.length && pick === 0; i++) {
    let worked = 0;
    for (let k = 1; k <= 2; k++) worked |= (s.task[k].phase === QT.WORK && s.task[k].obs === s.obs[i].id) ? 1 : 0;
    pick = worked ? 0 : s.obs[i].id;
  }
  s.stalls++;
  s.progress_ms = now;
  emit(out, QA.STALL, 0, pick, 0);
  if (tr) tr('p.stall', { 'ilerlemesiz': '30 s', öneri: pick ? '#' + pick : 'yok' });
  return 1;
}
function qc_note_progress(s, now) { s.progress_ms = now; }
function rname(r) { return r >= 7 ? 'YR' + (r - 6) : 'R' + r; }

const api = { NODE_NONE, RES_NONE, NODE, EK, NODES, EDGES, RACKS, MAP_RES, Z1, Z2, B2, HB, W_ROBOTS, RS, QE, OBS, QT, QA, PUR, QC,
  map_edge_between, map_lane, map_safe, planner_route, route_len, pose_res, rname,
  qc_new, qc_level, qc_obstacle_seen, qc_helper_step, qc_yr_at_obstacle, qc_obstacle_cleared, qc_restocked, qc_blocked_ahead,
  qc_yr_stuck, qc_progress, qc_note_progress, qc_rescue_request, qc_rescue_phase, qc_rescue_at, qc_rescue_lifted, qc_rescue_dropped,
  qc_winch_point };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.QCJS = api;
})(this);
