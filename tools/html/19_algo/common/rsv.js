/* Rezervasyon (reserve.c, A-06) ve dünya olayları (world.c, A-07) JS eşi: aynı adlar, aynı sıra, tamsayı.
   Dünya nesnesi depot.js world_new() biçimindedir; A-06/A-07 alanları burada eklenir (rsv_world_new).
   tr(id, vars): kod görünümü izi (code.json çapaları). test_rs_js.js sayfanın depo modelinin her çağrısını C'de
   yeniden oynatıp sonuçları satır satır karşılaştırır (HT-RS-16). */
(function (root) {
'use strict';
const D = (typeof module !== 'undefined' && module.exports) ? require('./depot.js') : root.DEPOT;
const { NODE_NONE, RES_NONE, NODE, EK, NODES, EDGES, MAP_RES, Z1, Z2, B2, W_ROBOTS, RS, map_edge_between, map_lane, map_safe,
        map_hop_res } = D;
const NEED_MAX = 6;
const GC = { OK: 0, NONE: 1, CLOSED: 2, BLOCKED: 3, BUSY: 4 };
const EV = { ENTER_LANE: 1, ENTER_NODE: 2, ENTER_SAFETY: 10 };
const EVR = { APPLIED: 0, OLD_SEQ: 1, BAD_STATE: 2, BAD_ARG: 3, VIOLATION: 4 };
const INV = { OK: 0, I1: 1, I2: 2, I3: 3, I4: 4 };
const MAP_NODES = NODES.length;

/* ---------- world.c ---------- */
function world_init() {
  const w = D.world_new();
  w.ev_violations = 0;
  for (let r = 1; r <= W_ROBOTS; r++) {
    const R = w.robot[r];
    Object.assign(R, { ev_seq: 0, ev_seen: 0, grant_gen: 0, need: [] });
    w.rs[R.home] = RS.OCCUPIED;
    w.ro[R.home] = r;
  }
  return w;
}
/* world.c world_set_absent: filoda olmayan robot taşıyıcı değil, iletişim kesik, hiçbir kaynağı tutmaz. */
function world_set_absent(w, r) {
  const R = w.robot[r];
  for (let x = 0; x < w.ro.length; x++) if (w.ro[x] === r) { w.rs[x] = RS.FREE; w.ro[x] = 0; }
  Object.assign(R, { carrier: 0, cut: 1, from: R.home, edge: NODE_NONE, safe: 0, goal: NODE_NONE, route: [], need: [] });
}
function world_pose_res(w, r) {
  const R = w.robot[r];
  if (R.edge === NODE_NONE) return R.from;
  if (R.safe) return map_safe(R.edge);
  if (EDGES[R.edge].kind === EK.SPUR) return EDGES[R.edge].b;
  return map_lane(R.edge, R.dir);
}
const seq_new = (R, seq) => !(R.ev_seen && ((((seq - R.ev_seq) & 0xFFFF) << 16) >> 16) <= 0);
function seq_take(R, seq) { R.ev_seq = seq & 0xFFFF; R.ev_seen = 1; }
/* world.c granted() ile aynı: UNCERTAIN da sayılır (robot SENSOR göndermeyince inanç kaynaklarını UNCERTAIN yapar; sessizlikten
   sonra ilk SENSOR'den önce gelen izinli ENTER ihlal sayılmaz, 13.12.2026). */
function granted(w, r, x, gen) {
  const R = w.robot[r];
  if (R.grant_gen === 0 || gen !== R.grant_gen || w.ro[x] !== r || (w.rs[x] !== RS.RESERVED && w.rs[x] !== RS.UNCERTAIN)) return 0;
  return R.need.indexOf(x) >= 0 ? 1 : 0;
}
function route_pop(R, n) { if (R.route.length && R.route[0] === n) R.route.shift(); }
function violation(w, R, seq, tr, why) {
  seq_take(R, seq);
  w.ev_violations++;
  if (tr) tr('w.viol', { neden: why, ihlal: w.ev_violations });
  return EVR.VIOLATION;
}
function enter_lane(w, r, seq, a, b, gen, tr) {
  const R = w.robot[r];
  if (a >= MAP_RES || b >= MAP_NODES) return EVR.BAD_ARG;
  if (R.edge !== NODE_NONE || R.from !== b || !granted(w, r, a, gen)) return violation(w, R, seq, tr, 'GRANT yok ya da konum tutmuyor');
  if (a < MAP_NODES) {
    if (map_edge_between(b, a) < 0) return violation(w, R, seq, tr, 'yuva bu kavşağın değil');
    w.rs[a] = RS.OCCUPIED;
    R.from = a;
    route_pop(R, a);
    seq_take(R, seq);
    if (tr) tr('w.slot', { yuva: NODES[a].name });
    return EVR.APPLIED;
  }
  const e = Math.floor((a - 21) / 3), E = EDGES[e], d = E.a === b ? 0 : 1;
  if (e >= EDGES.length || E.kind === EK.SPUR || (E.a !== b && E.b !== b) || map_lane(e, d) !== a) return violation(w, R, seq, tr, 'şerit bu kutudan başlamıyor');
  w.rs[a] = RS.OCCUPIED;
  R.edge = e; R.dir = d; R.safe = 0;
  R.from = d === 0 ? E.b : E.a;
  route_pop(R, R.from);
  seq_take(R, seq);
  if (tr) tr('w.lane', { şerit: D.res_name(a), 'karar düğümü': NODES[R.from].name });
  return EVR.APPLIED;
}
function enter_node(w, r, seq, a, gen, tr) {
  const R = w.robot[r];
  if (a >= MAP_NODES) return EVR.BAD_ARG;
  const onLane = R.edge !== NODE_NONE && R.from === a;
  const se = map_edge_between(R.from, a);
  const fromSlot = R.edge === NODE_NONE && R.from !== a && se >= 0 && EDGES[se].kind === EK.SPUR;
  if ((!onLane && !fromSlot) || !granted(w, r, a, gen)) return violation(w, R, seq, tr, 'GRANT yok ya da konum tutmuyor');
  w.rs[a] = RS.OCCUPIED;
  if (fromSlot) { R.from = a; route_pop(R, a); }
  R.edge = NODE_NONE; R.safe = 0; R.before_obs = 0;
  seq_take(R, seq);
  if (tr) tr('w.node', { kutu: NODES[a].name });
  return EVR.APPLIED;
}
function enter_safety(w, r, seq, e, d, gen, tr) {
  const R = w.robot[r];
  if (e >= EDGES.length || EDGES[e].kind !== EK.CORR || d > 1) return EVR.BAD_ARG;
  const x = map_safe(e);
  if (R.edge !== e || R.dir !== d || R.safe || !granted(w, r, x, gen)) return violation(w, R, seq, tr, 'güvenlik şeridi GRANT\'sız');
  w.rs[x] = RS.OCCUPIED;
  R.safe = 1;
  seq_take(R, seq);
  if (tr) tr('w.safe', { kenar: 'e' + e });
  return EVR.APPLIED;
}
function world_enter(w, r, seq, kind, a, b, gen, tr) {
  if (r === 0 || r > W_ROBOTS) return EVR.BAD_ARG;
  if (!seq_new(w.robot[r], seq)) { if (tr) tr('w.old', { event_seq: seq }); return EVR.OLD_SEQ; }
  if (kind === EV.ENTER_LANE) return enter_lane(w, r, seq, a, b, gen, tr);
  if (kind === EV.ENTER_NODE) return enter_node(w, r, seq, a, gen, tr);
  if (kind === EV.ENTER_SAFETY) return enter_safety(w, r, seq, a, b, gen, tr);
  return EVR.BAD_ARG;
}
function world_release(w, r, seq, res, tr) {
  if (r === 0 || r > W_ROBOTS || res >= MAP_RES) return EVR.BAD_ARG;
  const R = w.robot[r];
  if (!seq_new(R, seq)) return EVR.OLD_SEQ;
  seq_take(R, seq);
  if (w.ro[res] !== r || w.rs[res] === RS.FREE || world_pose_res(w, r) === res) return EVR.BAD_STATE;
  w.rs[res] = RS.FREE;
  w.ro[res] = 0;
  if (tr) tr('w.rel', { kaynak: D.res_name(res) });
  return EVR.APPLIED;
}
function world_invariants(w, loc, tr) {
  const out = { count: 0, code: 0, robot: 0, res: 0 };
  const add = (code, r, x) => { if (!out.count) { out.code = code; out.robot = r; out.res = x; } if (out.count < 255) out.count++; };
  for (let x = 0; x < MAP_RES; x++) if ((w.rs[x] === RS.FREE) !== (w.ro[x] === 0)) add(INV.I1, w.ro[x], x);
  for (let r = 1; r <= W_ROBOTS; r++) {
    if (!loc[r] || !loc[r].valid) continue;
    const x = loc[r].res;
    if (x >= MAP_RES) { add(INV.I2, r, x); continue; }
    if (w.rs[x] === RS.FREE) add(INV.I4, r, x);
    else if (w.ro[x] !== r) add(INV.I2, r, x);
    for (let q = r + 1; q <= W_ROBOTS; q++) if (loc[q] && loc[q].valid && loc[q].res === x) add(INV.I3, q, x);
  }
  if (tr && out.count) tr('w.inv', { ihlal: out.count, kod: 'I' + out.code, robot: out.robot, kaynak: D.res_name(out.res) });
  return out;
}

/* ---------- reserve.c ---------- */
const is_slot = n => n < MAP_NODES && (NODES[n].type === NODE.PARK || NODES[n].type === NODE.BASE);
function is_narrow_hop(u, v) { const e = map_edge_between(u, v); return e >= 0 && EDGES[e].kind === EK.NARROW; }
function chain(R, cur, i, prevent, need) {
  for (; i < R.route.length && need.length < NEED_MAX; i++) {
    const nx = R.route[i], x = map_hop_res(cur, nx);
    if (x === RES_NONE) break;
    need.push(x);
    if (!prevent || !is_narrow_hop(cur, nx) || need.length >= NEED_MAX) break;
    need.push(nx);
    cur = nx;
  }
  return need;
}
function reserve_need(w, r, prevent, tr) {
  const R = w.robot[r];
  let need = [];
  if (R.edge !== NODE_NONE && !R.route.length && R.goal !== R.from) {
    if (tr) tr('r.noroute', { robot: rn(r), hedef: R.goal === NODE_NONE ? '-' : NODES[R.goal].name, sonuç: 'durma çizgisinde bekler' });
  } else if (R.edge !== NODE_NONE) {
    need.push(R.from);
    need = chain(R, R.from, 0, prevent, need);
    if (tr) tr('r.line', { 'karar kutusu D': NODES[R.from].name, need: need.map(D.res_name).join(', ') });
  } else if (!R.route.length) {
    if (tr) tr('r.none', { robot: rn(r) });
  } else if (is_slot(R.from)) {
    need.push(R.route[0]);
    need = chain(R, R.route[0], 1, prevent, need);
    if (tr) tr('r.slot', { yuva: NODES[R.from].name, need: need.map(D.res_name).join(', ') });
  } else {
    need = chain(R, R.from, 0, prevent, need);
    if (tr) tr('r.box', { kutu: NODES[R.from].name, need: need.map(D.res_name).join(', ') });
  }
  if (tr && need.length > 2) tr('r.chain', { zincir: need.length + ' kaynak', önleme: prevent ? 'açık' : 'kapalı' });
  return need;
}
function reserve_check(w, r, need, task_res, tr) {
  const inside = w.closed[world_pose_res(w, r)] !== 0;
  if (!need.length) return { g: GC.NONE, owner: 0 };
  for (const x of need) {
    if (w.closed[x] && w.ro[x] !== r && !inside) { if (tr) tr('r.closed', { kaynak: D.res_name(x) }); return { g: GC.CLOSED, owner: 0 }; }
    if (x >= MAP_NODES && (x - 21) % 3 !== 2 && w.edge_obs[Math.floor((x - 21) / 3)] && x !== task_res) { if (tr) tr('r.blocked', { kaynak: D.res_name(x) }); return { g: GC.BLOCKED, owner: 0 }; }
    if (w.rs[x] !== RS.FREE && w.ro[x] !== r) { if (tr) tr('r.busy', { kaynak: D.res_name(x), sahibi: rn(w.ro[x]) }); return { g: GC.BUSY, owner: w.ro[x] }; }
  }
  if (tr) tr('r.ok', { need: need.map(D.res_name).join(', ') });
  return { g: GC.OK, owner: 0 };
}
function reserve_commit(w, r, need, tr) {
  const R = w.robot[r];
  for (const x of need) {
    if (w.rs[x] !== RS.OCCUPIED || w.ro[x] !== r) w.rs[x] = RS.RESERVED;
    w.ro[x] = r;
  }
  R.grant_gen = R.grant_gen === 255 ? 1 : R.grant_gen + 1;
  R.need = need.slice(0, NEED_MAX);
  if (tr) tr('r.commit', { robot: rn(r), grant_gen: R.grant_gen, kaynaklar: R.need.map(D.res_name).join(', ') });
}
function reserve_drop_unentered(w, r, tr) {
  let n = 0;
  for (let x = 0; x < MAP_RES; x++) if (w.ro[x] === r && w.rs[x] === RS.RESERVED) { w.rs[x] = RS.FREE; w.ro[x] = 0; n++; }
  if (tr) tr('r.drop', { robot: rn(r), bırakılan: n });
  return n;
}
function reserve_safety_ok(w, r, yield_yr, tr) {
  const R = w.robot[r];
  if (R.edge === NODE_NONE || R.safe || EDGES[R.edge].kind !== EK.CORR) return 0;
  if (R.edge >= 8 && R.edge <= 11 && !yield_yr) { if (tr) tr('r.service', { kenar: 'e' + R.edge }); return 0; }
  const x = map_safe(R.edge);
  const ok = w.rs[x] === RS.FREE || w.ro[x] === r ? 1 : 0;
  if (tr) tr('r.safety', { 'güvenlik şeridi': ok ? 'boş' : 'dolu' });
  return ok;
}
function rn(r) { return r >= 7 ? 'YR' + (r - 6) : 'R' + r; }

const api = { NEED_MAX, GC, EV, EVR, INV, world_init, world_set_absent, world_pose_res, world_enter, world_release, world_invariants,
  reserve_need, reserve_check, reserve_commit, reserve_drop_unentered, reserve_safety_ok, rn };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.RSV = api;
})(this);
