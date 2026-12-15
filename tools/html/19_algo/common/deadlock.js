/* Kilitlenme (deadlock.c, A-10) JS eşi: aynı adlar, aynı sıra, tamsayı ms. Dünya rsv.js biçimindedir.
   tr(id, vars): kod görünümü izi (code.json çapaları). test_dl_js.js kayıtlı çağrıları C'de yeniden oynatıp
   sonuçları satır satır karşılaştırır (HT-DL-12). */
(function (root) {
'use strict';
const D = (typeof module !== 'undefined' && module.exports) ? require('./depot.js') : root.DEPOT;
const RSV = (typeof module !== 'undefined' && module.exports) ? require('./rsv.js') : root.RSV;
const { NODE_NONE, RES_NONE, EK, EDGES, W_ROBOTS, map_lane, map_safe } = D;
const DL_WAIT_MS = 500, DL_SEEN_MS = 500, DL_HOLD_MS = 1000, DL_YIELD_MS = 1000, DL_CYCLE_MAX = 4, DL_SEEN_MAX = 8, DL_ACT_MAX = 16;
const DL_RESCUE_MS = 10000;             // aynı döngü bu kadar sürerse kurtarıcı istenir (K-24)
const DLA = { CYCLE: 1, BACKOFF: 2, DETOUR: 3, PULL_OVER: 4, YIELD: 5, UNRESOLVED: 6, RESCUE: 7 };
const GC = RSV.GC;
const u32 = x => x >>> 0;
const i32 = x => x | 0;
const names = m => m.map(RSV.rn).join(', ');

function newOut() { return { n: 0, lost: 0, act: [] }; }
function emit(out, kind, r, a, b) {
  if (out.n >= DL_ACT_MAX) { out.lost++; return; }
  out.act.push({ kind: kind, robot: r, a: a, b: b });
  out.n++;
}
function deadlock_init(prevent) {
  const dl = { prevent: prevent, resolve_off: 0, wait: [], seen: [], held: [], hold_until: [], deadlocks: 0, resolved: 0, unresolved: 0, yields: 0, rescues: 0 };
  for (let r = 0; r <= W_ROBOTS; r++) { dl.wait.push({ gc: 0, owner: 0, since: 0 }); dl.held.push(0); dl.hold_until.push(0); }
  return dl;
}
function deadlock_note(dl, r, gc, owner, now, tr) {
  if (r === 0 || r > W_ROBOTS) return;
  const W = dl.wait[r];
  if (gc === GC.OK || gc === GC.NONE) { W.gc = 0; W.owner = 0; W.since = 0; return; }
  if (W.gc !== gc) {
    W.gc = gc;
    W.since = now;
    if (tr) tr('k.note', { robot: RSV.rn(r), neden: ['', '', 'CLOSED', 'BLOCKED', 'BUSY'][gc], 'bekleme başı (ms)': now });
  }
  W.owner = gc === GC.BUSY ? owner : 0;
}
function deadlock_held(dl, r, now) { return dl.held[r] !== 0 && i32(now - dl.hold_until[r]) < 0 ? 1 : 0; }

function deadlock_find(dl, w, now, tr) {
  const next = new Array(W_ROBOTS + 1).fill(0), mark = new Array(W_ROBOTS + 1).fill(0), out = [];
  for (let r = 1; r <= W_ROBOTS; r++) {
    const W = dl.wait[r];
    if (W.gc === GC.BUSY && W.owner >= 1 && W.owner <= W_ROBOTS && W.owner !== r && w.robot[r].cut === 0 && u32(now - W.since) > DL_WAIT_MS) {
      next[r] = W.owner;
      if (tr) tr('k.arrow', { ok: RSV.rn(r) + ' → ' + RSV.rn(W.owner), 'bekleme (ms)': u32(now - W.since) });
    }
  }
  for (let r = 1; r <= W_ROBOTS; r++) {
    let x = r;
    while (x !== 0 && mark[x] === 0) { mark[x] = r; x = next[x]; }
    if (x === 0 || mark[x] !== r || out.length >= DL_CYCLE_MAX) continue;
    const m = [];
    let y = x;
    do { m.push(y); y = next[y]; } while (y !== x);
    const ring = m.map(RSV.rn).join(' → ') + ' → ' + RSV.rn(m[0]);
    m.sort((a, b) => a - b);
    out.push({ n: m.length, m: m });
    if (tr) tr('k.cycle', { döngü: ring, üye: m.length });
  }
  return out;
}
function same_cycle(a, b) { return a.n === b.n && a.m.every((x, i) => x === b.m[i]); }
function find_seen(dl, c) { for (let i = 0; i < dl.seen.length; i++) if (same_cycle(dl.seen[i].c, c)) return dl.seen[i]; return null; }
function deadlock_is_new(dl, c, now, tr) {
  dl.seen = dl.seen.filter(s => u32(now - s.last) <= DL_SEEN_MS);
  const s = find_seen(dl, c);
  if (s) { s.last = now; if (tr) tr('k.seen', { döngü: names(c.m), sonuç: 'aynı döngü, yeniden sayılmaz' }); return 0; }
  const e = { c: { n: c.n, m: c.m.slice() }, first: now, last: now, unres: 0, rescue: 0 };
  if (dl.seen.length >= DL_SEEN_MAX) {
    let slot = 0;
    for (let i = 1; i < DL_SEEN_MAX; i++) if (i32(dl.seen[i].last - dl.seen[slot].last) < 0) slot = i;
    dl.seen[slot] = e;
  } else dl.seen.push(e);
  dl.deadlocks++;
  if (tr) tr('k.new', { döngü: names(c.m), kilitlenme: dl.deadlocks });
  return 1;
}
function before(dl, info, a, b) {
  if (info[a].yr_task !== info[b].yr_task) return info[a].yr_task < info[b].yr_task;
  if (info[a].loaded !== info[b].loaded) return info[a].loaded < info[b].loaded;
  if (info[a].prio !== info[b].prio) return info[a].prio < info[b].prio;
  if (dl.wait[a].since !== dl.wait[b].since) return i32(dl.wait[a].since - dl.wait[b].since) > 0;
  return a > b;
}
function replan(w, v, ex) {
  const R = w.robot[v];
  const rt = R.goal === NODE_NONE ? null : D.planner_route(w, v, R.from, R.goal, ex);
  if (!rt) { R.route = []; return 0; }
  R.route = rt.node.slice(1);
  return 1;
}
function try_backoff(w, v, out, tr) {
  const R = w.robot[v];
  if (R.edge === NODE_NONE || R.safe !== 0 || EDGES[R.edge].kind !== EK.NARROW) return 0;
  const e = R.edge, ex = map_lane(e, 0);
  R.from = R.dir === 0 ? EDGES[e].a : EDGES[e].b;
  R.dir = 1 - R.dir;
  R.before_obs = 0;
  const ok = replan(w, v, [ex]);
  emit(out, DLA.BACKOFF, v, e, ok);
  if (tr) tr('k.backoff', { robot: RSV.rn(v), geçit: D.res_name(ex), 'döndüğü uç': D.NODES[R.from].name,
                            rota: ok ? [R.from].concat(R.route).map(n => D.NODES[n].name).join('→') : 'yok (A-09)' });
  return 1;
}
function try_detour(dl, w, v, out, tr) {
  const R = w.robot[v];
  if (R.goal === NODE_NONE) return 0;
  if (R.edge !== NODE_NONE && w.ro[R.from] !== 0 && w.ro[R.from] !== v) {
    if (tr) tr('k.boxbusy', { robot: RSV.rn(v), kutu: D.NODES[R.from].name, sahibi: RSV.rn(w.ro[R.from]) });
    return 0;
  }
  let need = RSV.reserve_need(w, v, dl.prevent);
  const ex = need.filter(x => w.ro[x] !== 0 && w.ro[x] !== v);
  const rt = ex.length ? D.planner_route(w, v, R.from, R.goal, ex) : null;
  if (!rt) return 0;
  const old = R.route.slice();
  R.route = rt.node.slice(1);
  need = RSV.reserve_need(w, v, dl.prevent);
  if (need.length === 0 || RSV.reserve_check(w, v, need, RES_NONE).g !== GC.OK) {
    R.route = old;
    if (tr) tr('k.detourno', { robot: RSV.rn(v), sonuç: 'yeni rotanın ilk adımı da alınamıyor' });
    return 0;
  }
  emit(out, DLA.DETOUR, v, 1, 0);
  if (tr) tr('k.detour', { robot: RSV.rn(v), hariç: ex.map(D.res_name).join(', '), rota: [R.from].concat(R.route).map(n => D.NODES[n].name).join('→') });
  return 1;
}
function try_pull_over(dl, w, v, now, out, tr) {
  const R = w.robot[v];
  if (R.edge === NODE_NONE || R.safe !== 0 || !RSV.reserve_safety_ok(w, v, 0)) return 0;
  dl.held[v] = 1;
  dl.hold_until[v] = u32(now + DL_HOLD_MS);
  emit(out, DLA.PULL_OVER, v, map_safe(R.edge), 0);
  if (tr) tr('k.pull', { robot: RSV.rn(v), şerit: D.res_name(map_safe(R.edge)), 'bekletme (ms)': DL_HOLD_MS });
  return 1;
}
function deadlock_resolve(dl, w, c, info, now, out, tr) {
  const order = [];
  for (let i = 0; i < c.n; i++) {
    const v = c.m[i];
    let j = i;
    order.push(0);
    while (j > 0 && before(dl, info, v, order[j - 1])) { order[j] = order[j - 1]; j--; }
    order[j] = v;
  }
  if (tr) tr('k.order', { adaylar: names(order) });
  for (let i = 0; i < c.n; i++) {
    const v = order[i];
    if (info[v].rescue) continue;                // kurtarıcı geliyor: yerinden oynatılmaz
    if (try_backoff(w, v, out, tr) || try_detour(dl, w, v, out, tr) || try_pull_over(dl, w, v, now, out, tr)) {
      dl.wait[v] = { gc: 0, owner: 0, since: 0 };
      dl.resolved++;
      return 1;
    }
  }
  const s = find_seen(dl, c);
  if (s && s.unres === 0) {
    s.unres = 1;
    dl.unresolved++;
    emit(out, DLA.UNRESOLVED, c.m[0], c.n, c.m[0]);
    if (tr) tr('k.unres', { döngü: names(c.m), sonuç: 'hiçbir aday kaçamadı; 100 ms sonra yeniden' });
  }
  return 0;
}
/* deadlock.c rear_node / rescue_check: döngü DL_RESCUE_MS sürdüyse bir kez kurtarma; kurban şeritteki taşıyıcı (aday
   sırası, vinç noktası boş olan önce), b = vinç noktası (şeridin girildiği kutu). */
function rear_node(R) { return R.dir === 0 ? EDGES[R.edge].a : EDGES[R.edge].b; }
function rescue_check(dl, w, c, info, now, out, tr) {
  const s = find_seen(dl, c);
  if (!s || s.rescue !== 0 || u32(now - s.first) < DL_RESCUE_MS) return;
  let v = 0;
  for (let pass = 0; pass < 2 && v === 0; pass++) {
    for (let i = 0; i < c.n; i++) {
      const m = c.m[i], R = w.robot[m];
      if (R.carrier === 0 || R.edge === NODE_NONE || R.safe !== 0 || EDGES[R.edge].kind === EK.SPUR) continue;
      if (pass === 0 && w.rs[rear_node(R)] !== D.RS.FREE) continue;
      if (v === 0 || before(dl, info, m, v)) v = m;
    }
  }
  if (v === 0) return;
  s.rescue = 1;
  dl.rescues++;
  emit(out, DLA.RESCUE, v, c.n, rear_node(w.robot[v]));
  if (tr) tr('k.rescue', { döngü: names(c.m), süre: Math.round(u32(now - s.first) / 100) / 10 + ' s', kurban: RSV.rn(v), 'vinç noktası': D.NODES[rear_node(w.robot[v])].name });
}
function deadlock_yield(dl, w, info, now, out, tr) {
  let k = 0;
  for (let wr = 1; wr <= W_ROBOTS; wr++) {
    const W = dl.wait[wr];
    if (W.gc !== GC.BUSY || W.owner === 0 || W.owner > W_ROBOTS || u32(now - W.since) <= DL_YIELD_MS) continue;
    const h = W.owner, H = w.robot[h];
    if (H.edge === NODE_NONE || H.safe !== 0 || EDGES[H.edge].kind !== EK.CORR || dl.held[h] !== 0) continue;
    const h_noroute = H.goal === NODE_NONE || (H.from !== H.goal && H.route.length === 0);
    const h_stopped = dl.wait[h].gc !== 0 || h_noroute;
    const yr = info[wr].yr_task !== 0 ? 1 : 0;
    if (!h_stopped || !(yr || h_noroute) || !RSV.reserve_safety_ok(w, h, yr)) continue;
    dl.held[h] = 1;
    dl.hold_until[h] = u32(now + DL_HOLD_MS);
    dl.wait[h] = { gc: 0, owner: 0, since: 0 };
    dl.yields++;
    k++;
    emit(out, DLA.YIELD, h, wr, map_safe(H.edge));
    if (tr) tr('k.yield', { 'yol veren': RSV.rn(h), bekleyen: RSV.rn(wr), neden: yr ? 'görevli YR' : 'önündeki yolsuz', şerit: D.res_name(map_safe(H.edge)) });
  }
  return k;
}
function deadlock_step(dl, w, info, now, out, tr) {
  for (let r = 1; r <= W_ROBOTS; r++) {
    if (dl.held[r] !== 0 && i32(now - dl.hold_until[r]) >= 0) {
      dl.held[r] = 0;
      if (tr) tr('k.holdend', { robot: RSV.rn(r) });
    }
  }
  const c = deadlock_find(dl, w, now, tr);
  for (let i = 0; i < c.length; i++) {
    if (deadlock_is_new(dl, c[i], now, tr)) emit(out, DLA.CYCLE, c[i].m[0], c[i].n, c[i].m[0]);
    if (dl.resolve_off === 0) deadlock_resolve(dl, w, c[i], info, now, out, tr);
    rescue_check(dl, w, c[i], info, now, out, tr);
  }
  deadlock_yield(dl, w, info, now, out, tr);
  return c.length;
}

const api = { DL_WAIT_MS, DL_HOLD_MS, DL_YIELD_MS, DL_RESCUE_MS, DLA, newOut, deadlock_init, deadlock_note, deadlock_held, deadlock_find,
  deadlock_is_new, deadlock_resolve, deadlock_yield, deadlock_step };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.DLK = api;
})(this);
