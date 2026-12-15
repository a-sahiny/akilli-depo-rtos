/* İş dağıtıcı (dispatch.c, A-09) JS eşi: aynı adlar, aynı sıra, tamsayı ms. Dünya rsv.js biçimindedir (R.route dizi).
   tr(id, vars): kod görünümü izi (code.json çapaları). test_dp_js.js sayfa senaryolarının her çağrısını C'de yeniden
   oynatıp sonuçları satır satır karşılaştırır (HT-DP-12). */
(function (root) {
'use strict';
const D = (typeof module !== 'undefined' && module.exports) ? require('./depot.js') : root.DEPOT;
const RSV = (typeof module !== 'undefined' && module.exports) ? require('./rsv.js') : root.RSV;
const { NODE_NONE, NODE, NODES, EDGES, EK, W_ROBOTS } = D;
const JOB_MAX = 32, DP_PRIO_BONUS = 10, DP_AGE_CAP_S = 60, DP_NOROUTE_MS = 2000, DP_RETRY_MS = 1000, DP_ACT_MAX = 24;
const DP_VMAX_DEF = 400, DP_PIN_FAST = 0xFE;                 // cm/s (A8); dispatch_move: boştaki en hızlı
const JOB = { FREE: 0, PENDING: 1, ASSIGNED: 2, LOADED: 3 };
const JA = { ADDED: 0, DUPLICATE: 1, FULL: 2, BAD_ARG: 3 };
const DS = { NONE: 0, PARKED: 1, TO_PARK: 2, TO_PICKUP: 3, TO_DROP: 4, GOTO: 5 };
const DA = { ROUTE: 1, PULL_OVER: 2, REQUEUE: 3, PARKED: 4, DONE: 5, HANDOVER: 6 };
const PUR = { PICKUP: 1, DELIVER: 2, PARK: 3, GOTO: 11 };
const u32 = x => x >>> 0;
const nm = n => n === NODE_NONE ? '-' : NODES[n].name;

function newJob() { return { id: 0, pickup: 0, drop: 0, prio: 0, state: JOB.FREE, robot: 0, pin: 0, due_s: 0, enq_ms: 0 }; }
function newRb() { return { state: DS.NONE, job: 0, park: NODE_NONE, resume: 0, nr: 0, pulled: 0, hand: 0, give: 0, nr_since: 0, nr_try: 0 }; }
function newOut() { return { n: 0, lost: 0, act: [] }; }
function emit(out, kind, r, a, b, job) {
  if (out.n >= DP_ACT_MAX) { out.lost++; return; }
  out.act.push({ kind: kind, robot: r, a: a, b: b, job: job });
  out.n++;
}
const is_park = n => n < NODES.length && NODES[n].type === NODE.PARK;
function purpose_of(state) { return state === DS.TO_PICKUP ? PUR.PICKUP : (state === DS.TO_DROP ? PUR.DELIVER : (state === DS.GOTO ? PUR.GOTO : PUR.PARK)); }

function set_route(w, r, goal, tr) {
  const R = w.robot[r];
  const rt = D.planner_route(w, r, R.from, goal, null, tr);
  if (!rt) return 0;
  R.goal = goal;
  R.route = rt.node.slice(1);
  return 1;
}
function no_route_start(B, R, goal, now) {
  R.goal = goal;
  R.route = [];
  if (B.nr === 0) { B.nr = 1; B.nr_since = now; }
  B.nr_try = now;
}
function stuck(R, B) {
  if (R.goal === NODE_NONE) return B.state === DS.TO_PARK;
  return R.from !== R.goal && R.route.length === 0;
}

function dispatch_pick_park(d, w, r, tr) {
  const R = w.robot[r];
  let best = NODE_NONE, best_cost = 0;
  for (let p = 0; p < NODES.length; p++) {
    if (!is_park(p) || (w.ro[p] !== 0 && w.ro[p] !== r)) continue;
    let claimed = 0;
    for (let q = 1; q <= W_ROBOTS; q++) if (q !== r && d.rb[q].park === p) claimed = 1;
    if (claimed) continue;
    const rt = D.planner_route(w, r, R.from, p, null);
    if (!rt) continue;
    if (best === NODE_NONE || rt.cost < best_cost) { best = p; best_cost = rt.cost; }
  }
  if (tr) tr('d.park', { robot: RSV.rn(r), park: nm(best), maliyet: best === NODE_NONE ? '-' : best_cost });
  return best;
}
function park_return(d, w, r, now, out, tr) {
  const B = d.rb[r], R = w.robot[r];
  const p = dispatch_pick_park(d, w, r, tr);
  B.state = DS.TO_PARK;
  B.park = p;
  if (tr) tr('d.parkret', { robot: RSV.rn(r), park: nm(p) });
  if (p !== NODE_NONE && set_route(w, r, p)) { B.nr = 0; emit(out, DA.ROUTE, r, PUR.PARK, 1, 0); return; }
  const first = B.nr === 0;
  no_route_start(B, R, p, now);
  if (first) emit(out, DA.ROUTE, r, PUR.PARK, 0, 0);
}

function dispatch_init(w) {
  const d = { job: [], rb: [], assigned: 0, done: 0, requeued: 0, no_path_skips: 0, kick: 0, off: 0, paused: 0,   // off / paused: K-25 / K-26
              faulty: 0, vmax: new Array(W_ROBOTS + 1).fill(0), fault_n: new Array(W_ROBOTS + 1).fill(0), late: 0, handovers: 0, blocking: 0 };   // A6..A9
  for (let j = 0; j < JOB_MAX; j++) d.job.push(newJob());
  for (let r = 0; r <= W_ROBOTS; r++) d.rb.push(newRb());
  for (let r = 1; r <= W_ROBOTS; r++) {
    if (w.robot[r].carrier !== 0 && is_park(w.robot[r].home)) { d.rb[r].state = DS.PARKED; d.rb[r].park = w.robot[r].home; }
  }
  return d;
}
function dispatch_add(d, id, pickup, drop, prio, now, tr) {
  if (pickup >= NODES.length || drop >= NODES.length || NODES[pickup].type !== NODE.LOAD || NODES[drop].type !== NODE.DROP || prio > 1) {
    if (tr) tr('d.bad', { iş: id });
    return JA.BAD_ARG;
  }
  let slot = -1;
  for (let j = 0; j < JOB_MAX; j++) {
    if (d.job[j].state !== JOB.FREE && d.job[j].id === id) { if (tr) tr('d.dup', { iş: id }); return JA.DUPLICATE; }
    if (d.job[j].state === JOB.FREE && slot < 0) slot = j;
  }
  if (slot < 0) { if (tr) tr('d.full', { iş: id, tablo: JOB_MAX + ' dolu' }); return JA.FULL; }
  Object.assign(d.job[slot], { id: id, pickup: pickup, drop: drop, prio: prio, state: JOB.PENDING, robot: 0, pin: 0, due_s: 0, enq_ms: now });
  if (tr) tr('d.add', { iş: id, alma: nm(pickup), teslim: nm(drop), öncelik: prio ? 'acil' : 'normal' });
  return JA.ADDED;
}
function dispatch_score(j, now) {
  let age_s = Math.floor(u32(now - j.enq_ms) / 1000);
  if (age_s > DP_AGE_CAP_S) age_s = DP_AGE_CAP_S;
  return DP_PRIO_BONUS * j.prio + age_s;
}

const is_off = (d, r) => ((d.off || 0) & (1 << r)) !== 0;
const is_out = (d, r) => (((d.off || 0) | (d.faulty || 0)) & (1 << r)) !== 0;   // kapalı (K-25) ya da arızalı (A7)
const is_faulty = (d, r) => ((d.faulty || 0) & (1 << r)) !== 0;
const vmax_of = (d, r) => (d.vmax && d.vmax[r]) ? d.vmax[r] : DP_VMAX_DEF;
const is_paused = (d, r) => ((d.paused || 0) & (1 << r)) !== 0;
const is_idle = (d, w, r) => { const B = d.rb[r];
  return w.robot[r].carrier !== 0 && w.robot[r].cut === 0 && B.job === 0 && B.hand === 0 && !is_out(d, r) && !is_paused(d, r) &&
         (B.state === DS.PARKED || B.state === DS.TO_PARK || B.state === DS.GOTO); };
/* dispatch.c park_gate: yuva bağlantısının a ucu (devredilen yükün alma noktası, A6). */
function park_gate(p) { for (const E of EDGES) if (E.kind === EK.SPUR && E.b === p) return E.a; return NODE_NONE; }
/* dispatch.c hand_over (A6 / A10): yük parkta devredilir, iş sıraya, alma noktası park kavşağı. */
function hand_over(d, r, out, tr) {
  const B = d.rb[r], J = d.job[B.job - 1];
  J.pickup = park_gate(B.park); J.state = JOB.PENDING; J.robot = 0;
  B.hand = B.job; B.job = 0; B.resume = 0; B.give = 0;
  d.handovers++;
  emit(out, DA.HANDOVER, r, J.pickup, 0, J.id);
  if (tr) tr('d.hand', { robot: RSV.rn(r), iş: J.id, 'yeni alma': nm(J.pickup) });
}
/* dispatch.c apply_off (K-25): yüksüzse iş sıraya, yüklüyse yük robotta; ikisinde de robot parka. */
function apply_off(d, w, r, now, out, tr) {
  const B = d.rb[r];
  if (B.state === DS.TO_PICKUP && B.job !== 0) {
    const J = d.job[B.job - 1];
    J.state = JOB.PENDING; J.robot = 0; B.job = 0; d.requeued++;
    emit(out, DA.REQUEUE, r, 0, 0, J.id);
    if (tr) tr('d.off', { robot: RSV.rn(r), iş: J.id, sonuç: 'yüksüz: iş sıraya, robot parka' });
    park_return(d, w, r, now, out, tr);
  } else if (B.state === DS.TO_DROP) {
    B.resume = 1;
    if (tr) tr('d.off', { robot: RSV.rn(r), iş: d.job[B.job - 1].id, sonuç: 'yüklü: yük robotta, parka' });
    park_return(d, w, r, now, out, tr);
  }
}
function robot_step(d, w, r, now, kick, out, tr) {
  const R = w.robot[r], B = d.rb[r];
  if (R.carrier === 0 || R.cut !== 0 || B.state === DS.NONE) return;
  if (is_out(d, r)) apply_off(d, w, r, now, out, tr);
  if (B.state === DS.TO_PARK && R.edge === NODE_NONE && R.goal !== NODE_NONE && R.from === R.goal) {
    if (R.from === B.park) {
      B.state = DS.PARKED;
      emit(out, DA.PARKED, r, R.from, 0, 0);
      if (tr) tr('d.parked', { robot: RSV.rn(r), park: nm(R.from) });
    } else park_return(d, w, r, now, out, tr);
  }
  if (B.state === DS.GOTO && R.edge === NODE_NONE && R.from === R.goal && ((d.blocking || 0) >> r) & 1) {
    if (tr) tr('d.goto', { robot: RSV.rn(r), düğüm: nm(R.from), sonuç: 'başkasının yolunu kapatıyor: parka' });
    park_return(d, w, r, now, out, tr);         // GIT'te bekleyen robot başkasının yolunu kapatıyor (A9)
    return;
  }
  if (B.resume !== 0 && B.state === DS.PARKED) {
    if (is_faulty(d, r) || B.give !== 0) { hand_over(d, r, out, tr); return; }   // A6 / A10
    if (is_off(d, r) || is_paused(d, r)) return;   // kapalı ya da STOP'ta: yük robotta bekler (K-25, K-26)
    if (kick || u32(now - B.nr_try) >= DP_RETRY_MS) {
      const J = d.job[B.job - 1];
      B.nr_try = now;
      if (set_route(w, r, J.drop)) {
        B.park = NODE_NONE; B.resume = 0; B.state = DS.TO_DROP; B.nr = 0;
        emit(out, DA.ROUTE, r, PUR.DELIVER, 1, J.id);
        if (tr) tr('d.resumeok', { robot: RSV.rn(r), iş: J.id, teslim: nm(J.drop) });
      }
    }
    return;
  }
  if (!stuck(R, B)) { B.nr = 0; B.pulled = 0; return; }
  if (B.nr === 0) {
    B.nr = 1; B.nr_since = now; B.nr_try = now;
    if (tr) tr('d.nrstart', { robot: RSV.rn(r), hedef: nm(R.goal) });
    return;
  }
  if (kick || u32(now - B.nr_try) >= DP_RETRY_MS) {
    B.nr_try = now;
    if (B.state === DS.TO_PARK) park_return(d, w, r, now, out, tr);
    else if (set_route(w, r, R.goal)) {
      B.nr = 0;
      emit(out, DA.ROUTE, r, purpose_of(B.state), 1, B.job !== 0 ? d.job[B.job - 1].id : 0);
      if (tr) tr('d.retryok', { robot: RSV.rn(r), hedef: nm(R.goal) });
    }
    if (!stuck(R, B)) return;
  }
  if (u32(now - B.nr_since) <= DP_NOROUTE_MS) return;
  if (B.state === DS.TO_PICKUP) {
    const J = d.job[B.job - 1];
    J.state = JOB.PENDING; J.robot = 0; B.job = 0;
    d.requeued++;
    emit(out, DA.REQUEUE, r, 0, 0, J.id);
    if (tr) tr('d.requeue', { robot: RSV.rn(r), iş: J.id, 'yolsuz (ms)': u32(now - B.nr_since) });
    park_return(d, w, r, now, out, tr);
  } else if (B.state === DS.TO_DROP) {
    B.resume = 1;
    if (tr) tr('d.resume', { robot: RSV.rn(r), iş: d.job[B.job - 1].id, 'yolsuz (ms)': u32(now - B.nr_since) });
    park_return(d, w, r, now, out, tr);
  } else if (B.state === DS.GOTO) park_return(d, w, r, now, out, tr);   // GIT hedefine yol yok: parka
  if (stuck(R, B) && R.edge !== NODE_NONE && R.safe === 0 && B.pulled === 0 && RSV.reserve_safety_ok(w, r, 0)) {
    B.pulled = 1;
    emit(out, DA.PULL_OVER, r, 0, 0, 0);
    if (tr) tr('d.pull', { robot: RSV.rn(r), şerit: D.res_name(RSV.world_pose_res(w, r)) });
  }
}

/* dispatch.c job_before (A9): süreli iş önce, en erken son süre; süresizler skorla. */
function job_before(a, b, now) {
  if ((a.due_s !== 0) !== (b.due_s !== 0)) return a.due_s !== 0;
  if (a.due_s !== 0) {
    const dt = ((a.enq_ms + a.due_s * 1000) - (b.enq_ms + b.due_s * 1000)) | 0;
    return dt < 0 || (dt === 0 && a.id < b.id);
  }
  const sa = dispatch_score(a, now), sb = dispatch_score(b, now);
  return sa > sb || (sa === sb && a.id < b.id);
}
function best_pending(d, now, seen) {
  let best = -1;
  for (let j = 0; j < JOB_MAX; j++) {
    const J = d.job[j];
    if (J.state !== JOB.PENDING || seen[j]) continue;
    if (best < 0 || job_before(J, d.job[best], now)) best = j;
  }
  return best;
}
function assign(d, w, now, out, tr) {
  const idle = [], seen = new Array(JOB_MAX).fill(0);
  let n_as = 0;
  for (let r = 1; r <= W_ROBOTS; r++) if (is_idle(d, w, r)) idle.push(r);
  while (idle.length > 0) {
    const j = best_pending(d, now, seen);
    if (j < 0) break;
    seen[j] = 1;
    const J = d.job[j];
    if (tr) tr('d.pick', { iş: J.id, skor: dispatch_score(J, now), 'yaş (s)': Math.floor(u32(now - J.enq_ms) / 1000), öncelik: J.prio ? 'acil' : 'normal',
                           'boş robot': idle.map(RSV.rn).join(', ') });
    if (!D.planner_route(w, idle[0], J.pickup, J.drop, null)) {
      d.no_path_skips++;
      if (tr) tr('d.nopath', { iş: J.id, yol: nm(J.pickup) + ' → ' + nm(J.drop) + ' yok' });
      continue;
    }
    let bi = -1, bc = 0;
    const costs = [];
    for (let i = 0; i < idle.length; i++) {
      const q = idle[i];
      const rt = (J.pin !== 0 && J.pin !== q) ? null : D.planner_route(w, q, w.robot[q].from, J.pickup, null);
      costs.push(RSV.rn(q) + ' ' + (rt ? rt.cost + ' / ' + vmax_of(d, q) + ' cm/s' : '∞'));
      if (!rt) continue;
      const lhs = rt.cost * vmax_of(d, idle[bi < 0 ? i : bi]), rhs = bc * vmax_of(d, q);   // A9: maliyet / hız, çapraz çarpım
      if (bi < 0 || lhs < rhs || (lhs === rhs && (d.fault_n ? d.fault_n[q] : 0) < (d.fault_n ? d.fault_n[idle[bi]] : 0))) { bi = i; bc = rt.cost; }
    }
    if (bi < 0) { if (tr) tr('d.nocand', { iş: J.id, adaylar: costs.join(', ') }); continue; }
    const r = idle[bi], B = d.rb[r];
    set_route(w, r, J.pickup);
    B.park = NODE_NONE; B.job = j + 1; B.state = DS.TO_PICKUP; B.nr = 0; B.pulled = 0;
    J.state = JOB.ASSIGNED; J.robot = r;
    d.assigned++; n_as++;
    emit(out, DA.ROUTE, r, PUR.PICKUP, 1, J.id);
    if (tr) tr('d.assign', { iş: J.id, robot: RSV.rn(r), adaylar: costs.join(', '), rota: [w.robot[r].from].concat(w.robot[r].route).map(nm).join('→') });
    idle.splice(bi, 1);
  }
  return n_as;
}
function dispatch_step(d, w, now, out, tr) {
  const kick = d.kick !== 0;
  d.kick = 0;
  for (let r = 1; r <= W_ROBOTS; r++) robot_step(d, w, r, now, kick, out, tr);
  return assign(d, w, now, out, tr);
}
function dispatch_loaded(d, w, r, now, out, tr) {
  if (r === 0 || r > W_ROBOTS || d.rb[r].job === 0 || d.rb[r].state !== DS.TO_PICKUP) return 0;
  const B = d.rb[r], R = w.robot[r], J = d.job[B.job - 1];
  if (R.edge !== NODE_NONE || R.from !== J.pickup) return 0;
  J.state = JOB.LOADED;
  B.state = DS.TO_DROP;
  B.nr = 0;
  for (let q = 1; q <= W_ROBOTS; q++) if (d.rb[q].hand === B.job) d.rb[q].hand = 0;   // A6: devreden robot serbest
  if (tr) tr('d.loaded', { robot: RSV.rn(r), iş: J.id, teslim: nm(J.drop) });
  if (set_route(w, r, J.drop)) emit(out, DA.ROUTE, r, PUR.DELIVER, 1, J.id);
  else { no_route_start(B, R, J.drop, now); emit(out, DA.ROUTE, r, PUR.DELIVER, 0, J.id); }
  return 1;
}
function dispatch_unloaded(d, w, r, now, out, tr) {
  if (r === 0 || r > W_ROBOTS || d.rb[r].job === 0 || d.rb[r].state !== DS.TO_DROP) return 0;
  const B = d.rb[r], R = w.robot[r], J = d.job[B.job - 1];
  if (R.edge !== NODE_NONE || R.from !== J.drop) return 0;
  const id = J.id;
  const late = J.due_s !== 0 && u32(now - J.enq_ms) > J.due_s * 1000 ? 1 : 0;
  Object.assign(J, newJob());
  B.job = 0;
  d.done++;
  d.late = (d.late || 0) + late;
  emit(out, DA.DONE, r, 0, late, id);
  if (tr) tr('d.unloaded', { robot: RSV.rn(r), iş: id, biten: d.done });
  park_return(d, w, r, now, out, tr);
  return 1;
}
function dispatch_kick(d) { d.kick = 1; }
function dispatch_resync(d, w, now, out, tr) {
  d.job.forEach(J => Object.assign(J, newJob()));
  for (let r = 1; r <= W_ROBOTS; r++) {
    Object.assign(d.rb[r], newRb());
    const R = w.robot[r];
    if (R.carrier === 0) continue;
    if (R.edge === NODE_NONE && is_park(R.from)) { d.rb[r].state = DS.PARKED; d.rb[r].park = R.from; }
  }
  for (let r = 1; r <= W_ROBOTS; r++) if (w.robot[r].carrier !== 0 && d.rb[r].state === DS.NONE) park_return(d, w, r, now, out, tr);
}
function dispatch_adopt(d, w, id, pickup, drop, prio, r, now, out) {
  if (r === 0 || r > W_ROBOTS || w.robot[r].carrier === 0 || dispatch_add(d, id, pickup, drop, prio, now) !== JA.ADDED) return 0;
  const B = d.rb[r];
  let j = -1;
  for (let k = 0; k < JOB_MAX; k++) if (d.job[k].state === JOB.PENDING && d.job[k].id === id) j = k;
  const J = d.job[j];
  J.state = JOB.LOADED; J.robot = r; B.job = j + 1; B.state = DS.TO_DROP; B.park = NODE_NONE; B.nr = 0;
  if (is_out(d, r)) { B.resume = 1; park_return(d, w, r, now, out); return 1; }   // kapalı / arızalı robot (K-25, A7)
  if (set_route(w, r, drop)) emit(out, DA.ROUTE, r, PUR.DELIVER, 1, id);
  else { no_route_start(B, w.robot[r], drop, now); emit(out, DA.ROUTE, r, PUR.DELIVER, 0, id); }
  return 1;
}
function dispatch_pending(d) { return d.job.filter(J => J.state === JOB.PENDING).length; }
/* dispatch.c dispatch_rescued (K-24): kurtarıcı robotu parka taşıyor. */
function dispatch_rescued(d, w, r, park, out) {
  if (r === 0 || r > W_ROBOTS || w.robot[r].carrier === 0 || !is_park(park)) return 0;
  const B = d.rb[r], R = w.robot[r];
  if (B.state === DS.TO_PICKUP && B.job !== 0) {
    const J = d.job[B.job - 1];
    J.state = JOB.PENDING; J.robot = 0; B.job = 0; d.requeued++;
    emit(out, DA.REQUEUE, r, 0, 0, J.id);
  } else if (B.state === DS.TO_DROP) B.resume = 1;
  B.state = DS.TO_PARK; B.park = park; B.nr = 0;
  R.goal = park; R.route = [park];
  return 1;
}

/* dispatch.c dispatch_set_active (K-25): operatör seçimi. */
function dispatch_set_active(d, w, r, on, now, out, tr) {
  if (r === 0 || r > W_ROBOTS || w.robot[r].carrier === 0) return 0;
  const bit = 1 << r, B = d.rb[r];
  d.off = d.off || 0;
  if (!on) {
    if (d.off & bit) return 1;
    d.off |= bit;
    if (w.robot[r].cut === 0) apply_off(d, w, r, now, out, tr);
    return 1;
  }
  if (!(d.off & bit)) return 1;
  d.off &= ~bit;
  if (B.resume !== 0 && B.job !== 0 && w.robot[r].cut === 0 && !is_paused(d, r) && (B.state === DS.TO_PARK || B.state === DS.PARKED)) {
    const J = d.job[B.job - 1];
    B.nr_try = now;
    if (set_route(w, r, J.drop)) {
      B.park = NODE_NONE; B.resume = 0; B.state = DS.TO_DROP; B.nr = 0;
      emit(out, DA.ROUTE, r, PUR.DELIVER, 1, J.id);
      if (tr) tr('d.on', { robot: RSV.rn(r), iş: J.id, sonuç: 'önce teslim: ' + nm(J.drop) });
    }
  }
  return 1;
}
function dispatch_active(d, r) { return r <= W_ROBOTS && !is_off(d, r); }
/* dispatch.c dispatch_terms (A9): sabit robot ve son süre. */
function dispatch_terms(d, w, id, pin, due_s) {
  if (pin !== 0 && (pin > W_ROBOTS || w.robot[pin].carrier === 0)) return 0;
  for (const J of d.job) if (J.state === JOB.PENDING && J.id === id) { J.pin = pin; J.due_s = due_s; return 1; }
  return 0;
}
/* dispatch.c dispatch_move (A10): from'un işi to'ya (0 en uygun, DP_PIN_FAST daha hızlı boş robot). */
function dispatch_move(d, w, from, to, now, out, tr) {
  if (from === 0 || from > W_ROBOTS || d.rb[from].job === 0 || to === from) return 0;
  if (to === DP_PIN_FAST) {
    let bv = vmax_of(d, from);
    to = 0;
    for (let q = 1; q <= W_ROBOTS; q++) if (q !== from && is_idle(d, w, q) && vmax_of(d, q) > bv) { to = q; bv = vmax_of(d, q); }
    if (to === 0) return 0;
  } else if (to !== 0 && (to > W_ROBOTS || w.robot[to].carrier === 0 || is_out(d, to))) return 0;
  const B = d.rb[from], J = d.job[B.job - 1], loaded = J.state === JOB.LOADED ? 1 : 0;
  J.pin = to;
  apply_off(d, w, from, now, out, tr);
  B.give = loaded;
  if (tr) tr('d.move', { iş: J.id, kimden: RSV.rn(from), kime: to ? RSV.rn(to) : 'en uygun', sonuç: loaded ? 'yüklü: parkta devreder' : 'iş sıraya' });
  return 1;
}
/* dispatch.c dispatch_goto (A9 GIT): boştaki robot düğüme gider, orada bekler. */
function dispatch_goto(d, w, r, node, now, out) {
  if (r === 0 || r > W_ROBOTS || node >= NODES.length || NODES[node].type === NODE.BASE || !is_idle(d, w, r)) return 0;
  const B = d.rb[r];
  if (is_park(node)) for (let q = 1; q <= W_ROBOTS; q++) if (q !== r && d.rb[q].park === node) return 0;
  if ((w.ro[node] !== 0 && w.ro[node] !== r) || !set_route(w, r, node)) return 0;
  B.state = is_park(node) ? DS.TO_PARK : DS.GOTO;
  B.park = is_park(node) ? node : NODE_NONE;
  B.nr = 0;
  emit(out, DA.ROUTE, r, is_park(node) ? PUR.PARK : PUR.GOTO, 1, 0);
  return 1;
}

const api = { JOB_MAX, DP_NOROUTE_MS, DP_RETRY_MS, DP_VMAX_DEF, DP_PIN_FAST, JOB, JA, DS, DA, PUR, newOut, dispatch_init, dispatch_add, dispatch_score,
  dispatch_step, dispatch_loaded, dispatch_unloaded, dispatch_pick_park, dispatch_kick, dispatch_pending, dispatch_resync, dispatch_adopt,
  dispatch_rescued, dispatch_set_active, dispatch_active, dispatch_terms, dispatch_move, dispatch_goto, park_gate };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.DSP = api;
})(this);
