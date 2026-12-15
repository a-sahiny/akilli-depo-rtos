/* Robot inancı (belief.c, A-12 / A-13) ve uzlaşma (reconcile.c, A-11) JS eşi: aynı adlar, aynı sıra. Dünya rsv.js
   biçimindedir. tr(id, vars): kod izi. test_bf_js.js sayfa senaryolarının çağrılarını C'de yeniden oynatıp
   karşılaştırır (HT-RC-09). */
(function (root) {
'use strict';
const D = (typeof module !== 'undefined' && module.exports) ? require('./depot.js') : root.DEPOT;
const RSV = (typeof module !== 'undefined' && module.exports) ? require('./rsv.js') : root.RSV;
const { NODE_NONE, RES_NONE, EK, EDGES, MAP_RES, W_ROBOTS, RS, map_lane } = D;
const MAP_NODES = D.NODES.length, MAP_EDGES = EDGES.length;
const RB = { KNOWN: 0, UNKNOWN: 1, QUARANTINED: 2 };
const RBN = ['KNOWN', 'UNKNOWN', 'QUARANTINED'];
const SA = { APPLIED: 0, OLD: 1, BAD_ARG: 2, RECOVERED: 3, QUARANTINE: 4 };
const SP = { STORED: 0, END_OK: 1, BAD_ID: 2, BAD_REC: 3, FULL: 4, END_MISMATCH: 5 };
const SPN = ['STORED', 'END_OK', 'BAD_ID', 'BAD_REC', 'FULL', 'END_MISMATCH'];
const AGE_UNKNOWN_MS = 400, STOP_RESEND_MS = 100, SYNC_BUDGET_MS = 2000;
const u32 = x => x >>> 0, i16 = x => (x << 16) >> 16;
const rn = r => RSV.rn(r);

function belief_init(boot_unknown) {
  const b = { rb: [], rs_prev: new Array(MAP_RES).fill(0), stop_counter: 0, unknown_events: 0, recovered: 0, quarantines: 0, sensor_old: 0 };
  for (let r = 0; r <= W_ROBOTS; r++) {
    b.rb.push({ state: r && boot_unknown ? RB.UNKNOWN : RB.KNOWN, seen: 0, robot_seq: 0, last_ms: 0, loc_res: r ? RES_NONE : 0, grant_gen_seen: 0,
                stop_gen_seen: 0, flags: 0, stopped: 0, stop_gen: 0, stop_sent_ms: 0 });
  }
  return b;
}
function belief_mark_uncertain(b, w, r) {
  for (let x = 0; x < MAP_RES; x++) {
    if (w.ro[x] === r && (w.rs[x] === RS.RESERVED || w.rs[x] === RS.OCCUPIED)) { b.rs_prev[x] = w.rs[x]; w.rs[x] = RS.UNCERTAIN; }
  }
}
function restore(b, w, r) {
  const pose = RSV.world_pose_res(w, r), need = w.robot[r].need;
  for (let x = 0; x < MAP_RES; x++) {
    if (w.ro[x] !== r || w.rs[x] !== RS.UNCERTAIN) continue;
    if (x === pose || need.indexOf(x) >= 0) w.rs[x] = b.rs_prev[x];
    else { w.rs[x] = RS.FREE; w.ro[x] = 0; }
  }
}
function belief_consistent(w, r, loc) {
  if (loc === RSV.world_pose_res(w, r)) return 1;
  return w.robot[r].need.some(x => x === loc && w.ro[loc] === r) ? 1 : 0;
}
function belief_sensor(b, w, s, now, tr) {
  if (s.robot === 0 || s.robot > W_ROBOTS || s.loc_id >= MAP_RES) return SA.BAD_ARG;
  const B = b.rb[s.robot];
  if (B.seen && i16(s.robot_seq - B.robot_seq) <= 0) {
    b.sensor_old++;
    if (tr) tr('b.old', { robot: rn(s.robot), robot_seq: s.robot_seq, son: B.robot_seq, sonuç: 'eski: atıldı' });
    return SA.OLD;
  }
  B.seen = 1; B.robot_seq = s.robot_seq; B.last_ms = now; B.loc_res = s.loc_id;
  B.grant_gen_seen = s.grant_gen_seen; B.stop_gen_seen = s.stop_gen_seen; B.flags = s.flags || 0;
  if (B.state === RB.KNOWN) return SA.APPLIED;
  if (belief_consistent(w, s.robot, s.loc_id)) {
    restore(b, w, s.robot); B.state = RB.KNOWN; b.recovered++;
    if (tr) tr('b.recover', { robot: rn(s.robot), konum: D.res_name(s.loc_id), sonuç: 'tutarlı: UNCERTAIN kaynaklar eski hâline, KNOWN' });
    return SA.RECOVERED;
  }
  if (B.state === RB.UNKNOWN) {
    B.state = RB.QUARANTINED; b.quarantines++;
    if (tr) tr('b.quar', { robot: rn(s.robot), 'SENSOR konumu': D.res_name(s.loc_id), inanç: D.res_name(RSV.world_pose_res(w, s.robot)), sonuç: 'karantina, SYNC_REQ(VALIDATE_FAIL)' });
    return SA.QUARANTINE;
  }
  return SA.APPLIED;
}
function belief_age_step(b, w, now, tr) {
  let mask = 0;
  for (let r = 1; r <= W_ROBOTS; r++) {
    const B = b.rb[r];
    if (B.state !== RB.KNOWN || !B.seen || u32(now - B.last_ms) <= AGE_UNKNOWN_MS) continue;
    B.state = RB.UNKNOWN; belief_mark_uncertain(b, w, r); b.unknown_events++;
    mask |= 1 << r;
    if (tr) tr('b.unknown', { robot: rn(r), 'SENSOR yaşı': u32(now - B.last_ms) + ' ms', sonuç: 'UNKNOWN, kaynaklar UNCERTAIN' });
  }
  return mask;
}
function belief_can_grant(b, r) { return b.rb[r].state === RB.KNOWN && b.rb[r].stopped === 0 ? 1 : 0; }
function stop_request(b, target, now, tr) {
  b.stop_counter = b.stop_counter === 255 ? 1 : b.stop_counter + 1;
  for (let r = 1; r <= W_ROBOTS; r++) if (target === 0xFF || target === r) { const B = b.rb[r]; B.stopped = 1; B.stop_gen = b.stop_counter; B.stop_sent_ms = now; }
  if (tr) tr('s.stop', { hedef: target === 0xFF ? 'hepsi' : rn(target), kuşak: b.stop_counter });
  return b.stop_counter;
}
function stop_resume(b, target) { for (let r = 1; r <= W_ROBOTS; r++) if (target === 0xFF || target === r) b.rb[r].stopped = 0; }
function stop_due(b, now, tr) {
  let mask = 0;
  for (let r = 1; r <= W_ROBOTS; r++) {
    const B = b.rb[r];
    if (B.stopped && B.seen && B.stop_gen_seen !== B.stop_gen && u32(now - B.stop_sent_ms) >= STOP_RESEND_MS) {
      B.stop_sent_ms = now; mask |= 1 << r;
      if (tr) tr('s.resend', { robot: rn(r), beklenen: B.stop_gen, görülen: B.stop_gen_seen, sonuç: 'STOP yeniden' });
    }
  }
  return mask;
}

/* ---------- reconcile.c ---------- */
function reconcile_begin(reason, sync_id, now) { return { active: 1, ended: 0, sync_id: sync_id, reason: reason, started_ms: now, r: [], o: [], j: [] }; }
function reconcile_part(st, p, tr) {
  const len = p.length;
  if (!st || !st.active || st.ended || len < 4 || p[0] !== st.sync_id) { if (tr) tr('c.badid', { sync_id: len ? p[0] : '-', beklenen: st && st.active ? st.sync_id : 'senkron yok' }); return SP.BAD_ID; }
  const kind = p[3], n = len - 4, q = p.slice(4);
  if (kind === 1) {
    if (n % 9) return SP.BAD_REC;
    for (let i = 0; i < n; i += 9) {
      if (st.r.length >= W_ROBOTS) return SP.FULL;
      st.r.push({ robot: q[i], loc_kind: q[i + 1], loc_id: q[i + 2], progress: q[i + 3], toward: q[i + 4], state: q[i + 5], job_id: (q[i + 6] << 8) | q[i + 7], loaded: q[i + 8] });
    }
    return SP.STORED;
  }
  if (kind === 2) {
    if (n % 5) return SP.BAD_REC;
    for (let i = 0; i < n; i += 5) { if (st.o.length >= 8) return SP.FULL; st.o.push({ obs_id: q[i], edge: q[i + 1], kind: q[i + 2], rack: q[i + 3], pos: q[i + 4] }); }
    return SP.STORED;
  }
  if (kind === 3) {
    if (n % 6) return SP.BAD_REC;
    for (let i = 0; i < n; i += 6) { if (st.j.length >= 32) return SP.FULL; st.j.push({ job_id: (q[i] << 8) | q[i + 1], pickup: q[i + 2], drop: q[i + 3], prio: q[i + 4], state: q[i + 5] }); }
    return SP.STORED;
  }
  if (kind === 4 && n === 3) {
    if (q[0] !== st.r.length || q[1] !== st.o.length || q[2] !== st.j.length) {
      if (tr) tr('c.mismatch', { END: q.slice(0, 3).join('/'), staging: st.r.length + '/' + st.o.length + '/' + st.j.length, sonuç: 'parça kaybı: yeni sync_id ile baştan' });
      return SP.END_MISMATCH;
    }
    st.ended = 1;
    if (tr) tr('c.end', { robot: st.r.length, engel: st.o.length, iş: st.j.length, sonuç: 'toplamlar tuttu' });
    return SP.END_OK;
  }
  return SP.BAD_REC;
}
function reconcile_expired(st, now) { return st && st.active && !st.ended && u32(now - st.started_ms) > SYNC_BUDGET_MS ? 1 : 0; }
function pose_of(s) {
  if (s.loc_id >= MAP_RES) return null;
  if (s.loc_kind === 0) return s.loc_id >= MAP_NODES ? null : { edge: NODE_NONE, dir: 0, from: s.loc_id, safe: 0 };
  if (s.loc_id < MAP_NODES) return null;
  const e = Math.floor((s.loc_id - MAP_NODES) / 3), k = (s.loc_id - MAP_NODES) % 3;
  if (e >= MAP_EDGES || EDGES[e].kind === EK.SPUR || (s.toward !== EDGES[e].a && s.toward !== EDGES[e].b)) return null;
  const d = s.toward === EDGES[e].b ? 0 : 1;
  let safe;
  if (s.loc_kind === 1) { if (k === 2 || map_lane(e, d) !== s.loc_id) return null; safe = 0; }
  else if (s.loc_kind === 2) { if (k !== 2 || EDGES[e].kind !== EK.CORR) return null; safe = 1; }
  else return null;
  return { edge: e, dir: d, from: s.toward, safe: safe };
}
function place(w, r, p) { const R = w.robot[r]; R.edge = p.edge; R.dir = p.dir; R.from = p.from; R.safe = p.safe; }
function reconcile_apply(st, w, b, audit, tr) {
  const out = { conflicts: 0, inconsistent: 0, violations: 0, quarantined: 0, obs_new: [] };
  const quar = r => { b.rb[r].state = RB.QUARANTINED; out.quarantined |= 1 << r; b.quarantines++; };
  if (!audit) {
    w.rs.fill(0); w.ro.fill(0); w.edge_obs.fill(0);
    for (let r = 1; r <= W_ROBOTS; r++) {
      const R = w.robot[r];
      R.grant_gen = 0; R.need = []; R.route = []; R.goal = NODE_NONE; R.ev_seen = 0;
      b.rb[r].state = RB.UNKNOWN; b.rb[r].stopped = 0;
      b.rb[r].seen = 0;                       // SENSOR sırası yeniden başlar: yeni PC robot_seq'i 0'dan sayar (H-76)
    }
  }
  st.o.forEach(o => {
    if (o.edge >= MAP_EDGES || EDGES[o.edge].kind === EK.SPUR || o.obs_id === 0) { out.conflicts++; return; }
    if (w.edge_obs[o.edge] !== 0) { if (!audit) out.conflicts++; return; }
    w.edge_obs[o.edge] = o.obs_id; out.obs_new.push(o);
  });
  let bad = 0, seen = 0;
  st.r.forEach(s => {
    const p = (s.robot === 0 || s.robot > W_ROBOTS || (seen & (1 << s.robot))) ? null : pose_of(s);
    if (!p) {
      out.conflicts++;
      if (s.robot >= 1 && s.robot <= W_ROBOTS) quar(s.robot);
      if (tr) tr('c.invalid', { robot: s.robot, kayıt: 'tür ' + s.loc_kind + ', kaynak ' + s.loc_id + ', yön ' + s.toward, sonuç: 'geçersiz: karantina' });
      return;
    }
    const r = s.robot, x = s.loc_id;
    seen |= 1 << r;
    if (audit) {
      if (belief_consistent(w, r, x)) return;
      bad++; out.inconsistent++;
      belief_mark_uncertain(b, w, r); quar(r);
      if (w.rs[x] === RS.FREE || w.ro[x] === r) { w.rs[x] = RS.OCCUPIED; w.ro[x] = r; place(w, r, p); w.robot[r].need = []; }
      else out.violations++;
      if (tr) tr('c.audit', { robot: rn(r), staging: D.res_name(x), inanç: 'çelişiyor', sonuç: w.ro[x] === r ? 'karantina, yeni konum OCCUPIED' : 'başkasının kaynağı: ihlal (SAFE)' });
      return;
    }
    if (w.rs[x] !== RS.FREE) {
      const other = w.ro[x];
      out.conflicts++; w.rs[x] = RS.UNCERTAIN; quar(r);
      if (other >= 1 && other <= W_ROBOTS) quar(other);
      place(w, r, p);
      if (tr) tr('c.clash', { kaynak: D.res_name(x), robotlar: rn(other) + ', ' + rn(r), sonuç: 'ikisi de karantina, kaynak UNCERTAIN' });
      return;
    }
    w.rs[x] = RS.OCCUPIED; w.ro[x] = r; place(w, r, p); b.rb[r].state = RB.KNOWN;
  });
  st.active = 0;
  if (tr) tr('c.done', { tür: audit ? 'denetim' : 'tam', çelişki: out.conflicts, tutarsız: out.inconsistent, ihlal: out.violations, 'yeni engel': out.obs_new.length });
  return { ret: audit ? bad : out.conflicts, out: out };
}

const api = { RB, RBN, SA, SP, SPN, AGE_UNKNOWN_MS, belief_init, belief_sensor, belief_age_step, belief_can_grant, belief_consistent, belief_mark_uncertain,
  stop_request, stop_resume, stop_due, reconcile_begin, reconcile_part, reconcile_expired, reconcile_apply };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.BLF = api;
})(this);
