/* Depo fizik modeli: robotlar şeritlerde ve kutularda ilerler, durma çizgisinde GRANT ister, verilen kaynaklara sırayla
   girer (ENTER) ve arkasındakini bırakır (RELEASE). Karar veren "beyin" takılabilir: sayfada RSV (reserve.c / world.c JS
   eşi, eşzamanlı), PC uygulamasında kart (mesajlarla). Fizik kendi konumunu tutar; beynin dünyası ayrı, SENSOR'den
   değişmez denetimiyle karşılaştırılır (A-07). Tamsayı olmayan tek şey konum (px) ve zaman (s). */
(function (root) {
'use strict';
const D = (typeof module !== 'undefined' && module.exports) ? require('./depot.js') : root.DEPOT;
const RSV = (typeof module !== 'undefined' && module.exports) ? require('./rsv.js') : root.RSV;
const DSP = (typeof module !== 'undefined' && module.exports) ? require('./dispatch.js') : root.DSP;    // A-09 (yalnız gerekirse)
const DLK = (typeof module !== 'undefined' && module.exports) ? require('./deadlock.js') : root.DLK;    // A-10 (yalnız gerekirse)
const QC = (typeof module !== 'undefined' && module.exports) ? require('../a15_deprem/qc.js') : root.QCJS;  // A-15 (yalnız gerekirse)
const { NODE_NONE, RES_NONE, NODE, EK, NODES, EDGES, HB, W_ROBOTS, map_edge_between, map_lane, map_safe, map_hop_res } = D;

const DT = 0.02;                // s: adım
const V = 40;                   // px/s: hız (%100)
const LO = 6;                   // araç şeridinin eksenden uzaklığı (px)
const REQ_S = 0.1;              // GRANT yeniden isteme aralığı (ctrl turu 100 ms)
const BOX_S = (2 * HB) / V;     // kavşak kutusundan geçiş
const DWELL_S = 1.0;            // istasyonda yükleme / boşaltma
const isSlot = n => NODES[n].type === NODE.PARK || NODES[n].type === NODE.BASE;
/* Bulunma eki: düğüm adları rakamla biter (A0'da, A1'de, A3'te, A4'te, P6'da). */
const at = n => NODES[n].name + "'" + ['da', 'de', 'de', 'te', 'te', 'te', 'da', 'de', 'de', 'da'][+NODES[n].name.slice(-1)];
const laneLen = e => EDGES[e].len - 2 * HB;

function lanePt(e, d, c, off) {
  const E = EDGES[e], A = NODES[E.a], B = NODES[E.b];
  const ux = (B.x - A.x) / E.len, uy = (B.y - A.y) / E.len, rx = -uy, ry = ux;
  if (d === 0) return [A.x + (HB + c) * ux + off * rx, A.y + (HB + c) * uy + off * ry];
  return [B.x - (HB + c) * ux - off * rx, B.y - (HB + c) * uy - off * ry];
}

/* Eşzamanlı beyin: RSV (JS eşi). rec: kayıt kancaları (before(fn, r, args, w), after(fn, ret, r, w)). */
function twinBrain(opts) {
  const w = opts.world || RSV.world_init();
  /* carriers: depo filosu (D.CARRIERS); verilmezse 6 taşıyıcı (algoritma sayfaları). Kartın ctrl_init'i gibi
     dispatch_init'ten önce: filoda olmayan robot parkta PARKED sayılmaz, yuvası boşalır. */
  if (opts.carriers) for (let r = opts.carriers + 1; r < D.YR_FIRST; r++) RSV.world_set_absent(w, r);
  const tr = opts.tr || null;
  const rec = opts.rec || null;
  const recDp = opts.recDp || null;            // A-09 kaydı: before(fn, args, w, d) / after(fn, ret, out, w, d)
  const recDl = opts.recDl || null;            // A-10 kaydı: before(fn, args, w, dl, info) / after(fn, ret, out, w, dl)
  const prevent = opts.prevent === undefined ? 1 : opts.prevent;
  const b = {
    w: w, prevent: prevent, txFull: opts.txFull || null, taskRes: {}, yrTask: {},
    dsp: opts.dispatch ? DSP.dispatch_init(w) : null,
    dl: opts.deadlock ? DLK.deadlock_init(prevent) : null,
    qc: opts.quake ? QC.qc_new() : null,       // A-15 deprem / engel / YR kararları (quake_ctrl.c JS eşi)
    yrRes: [0, 0], yrProg: [0, 0], yrMove: [0, 0],   // ctrl_core takılma denetimi (yr_res / yr_prog / yr_move_ms)
    stopped: [], opStop: [], opStopMs: [],    // ctrl_core belief stopped, op_stop / op_stop_ms (K-26)
    faultStop: [], faultPrev: [],             // ctrl_core fault_stop, son DIAG arızası (A7)
    pend: [],                                  // CONFIG fleet kararları: bir sonraki ctrl turunda uygulanır (kartta ROUTE)
    sim: null,
    attach(sim) { b.sim = sim; },
    route: r => w.robot[r].route,
    goal: r => w.robot[r].goal,
    setGoal(r, goal) {
      const R = w.robot[r];
      const rt = R.from === goal ? { node: [goal] } : D.planner_route(w, r, R.from, goal, null);
      R.goal = goal;
      R.route = rt ? rt.node.slice(1) : [];
      return !!rt;
    },
    /* grant_try: need → check → (TX kuyruğu) → commit. Dönüş {ok, need, gen, g, owner}. */
    grant(r, now) {
      const ms = Math.round(now * 1000);
      if (b.dl && DLK.deadlock_held(b.dl, r, ms)) return { ok: false, g: 10, need: [], owner: 0, gen: w.robot[r].grant_gen };
      if (b.qc && QC.qc_rescue_phase(b.qc, r) !== QC.QT.NONE) return { ok: false, g: 10, need: [], owner: 0, gen: w.robot[r].grant_gen };   // kurtarılıyor (K-24)
      const T = b.qc && r >= D.YR_FIRST ? b.qc.task[r - 6] : null;
      const tgo = T && T.phase === QC.QT.GO && T.rescue === 0;   // engel görevi (kurtarmada engel kenarı yok)
      /* ctrl_core grant_pass: görevli YR'nin engelli şeridi yalnız ona açık */
      const tres = tgo ? map_lane(T.e, T.d) : (b.taskRes[r] === undefined ? RES_NONE : b.taskRes[r]);
      const full = b.txFull ? !!b.txFull(r, now) : false;     // GRANT kuyruğa girecek mi (TX doluysa hayır)
      if (rec) rec.before(full ? 7 : 1, r, [b.prevent, tres, 0, 0, 0], w);
      let need = RSV.reserve_need(w, r, b.prevent, tr);
      if (tgo && EDGES[T.e].kind === EK.NARROW && need.indexOf(tres) >= 0) need = need.slice(0, need.indexOf(tres) + 1);   // ctrl_core (H-72)
      const c = RSV.reserve_check(w, r, need, tres, tr);
      const ok = c.g === RSV.GC.OK && !full;
      if (ok) RSV.reserve_commit(w, r, need, tr);
      else if (c.g === RSV.GC.OK && tr) tr('r.txfull', { robot: RSV.rn(r), sonuç: 'rezervasyon yok, 100 ms sonra yeniden' });
      if (rec) rec.after(full ? 7 : 1, c.g * 1000 + c.owner * 10 + need.length, r, w);
      if (b.dl) b.note(r, c.g === RSV.GC.OK ? RSV.GC.OK : c.g, c.owner, ms);
      return { ok: ok, g: c.g === RSV.GC.OK && full ? 9 : c.g, need: need, owner: c.owner, gen: w.robot[r].grant_gen };
    },
    /* Güvenlik şeridine çekilme: izin (fn 6) + {güvenlik şeridi} GRANT'ı (fn 2). */
    safetyGrant(r, yieldYr) {
      if (!b.safetyOk(r, yieldYr)) return 0;
      const R = w.robot[r];
      if (R.need.some(x => w.ro[x] === r && w.rs[x] === D.RS.RESERVED)) {   // ctrl_core pull_over (H-69)
        if (!R.before_obs) return 0;
        b.drop(r);
      }
      const x = map_safe(w.robot[r].edge);
      if (rec) rec.before(2, r, [x, 0, 0, 0, 0], w);
      RSV.reserve_commit(w, r, [x], tr);
      if (rec) rec.after(2, 0, r, w);
      return w.robot[r].grant_gen;
    },
    enter(r, seq, kind, a, bb, gen) {
      if (rec) rec.before(3, r, [kind, a, bb, gen, seq], w);
      const v = RSV.world_enter(w, r, seq, kind, a, bb, gen, tr);
      if (rec) rec.after(3, v, r, w);
      if (b.qc && v === RSV.EVR.APPLIED && kind === RSV.EV.ENTER_NODE && r >= D.YR_FIRST) QC.qc_rescue_at(b.qc, r, a);   // ctrl on_event
      return v;
    },
    release(r, seq, res) {
      if (rec) rec.before(4, r, [res, seq, 0, 0, 0], w);
      const v = RSV.world_release(w, r, seq, res, tr);
      if (rec) rec.after(4, v, r, w);
      return v;
    },
    drop(r) {
      if (rec) rec.before(5, r, [0, 0, 0, 0, 0], w);
      const v = RSV.reserve_drop_unentered(w, r, tr);
      if (rec) rec.after(5, v, r, w);
      return v;
    },
    safetyOk(r, yieldYr) {
      if (rec) rec.before(6, r, [yieldYr, 0, 0, 0, 0], w);
      const v = RSV.reserve_safety_ok(w, r, yieldYr, tr);
      if (rec) rec.after(6, v, r, w);
      return v;
    },
    invariants(loc) { return RSV.world_invariants(w, loc, tr); },
    /* ---------- A-10: bekleme kaydı ---------- */
    note(r, gc, owner, ms) {
      if (recDl) recDl.before(1, [r, gc, owner, ms], w, b.dl, null);
      DLK.deadlock_note(b.dl, r, gc, owner, ms, tr);
      if (recDl) recDl.after(1, 0, null, w, b.dl);
    },
    info() {                                   // DlInfo: yük ve öncelik dağıtıcıdan, görevli YR senaryodan
      const out = [{ loaded: 0, prio: 0, yr_task: 0 }];
      for (let r = 1; r <= W_ROBOTS; r++) {
        const B = b.dsp ? b.dsp.rb[r] : null, J = B && B.job ? b.dsp.job[B.job - 1] : null;
        const yt = b.qc ? (r >= D.YR_FIRST && b.qc.task[r - 6].phase !== QC.QT.NONE) : b.yrTask[r];
        out.push({ loaded: J && J.state === DSP.JOB.LOADED ? 1 : 0, prio: J ? J.prio : 0, yr_task: yt ? 1 : 0,
                   rescue: b.qc && QC.qc_rescue_phase(b.qc, r) !== QC.QT.NONE ? 1 : 0 });
      }
      return out;
    },
    /* ---------- ctrl turu (100 ms): A-09 dispatch_step, A-10 deadlock_step ---------- */
    ctrl(ms) {
      const res = { dp: [], dl: [], qc: [] }, pre = [];
      if (b.dsp && b.sim) {                    // ctrl_core fault_step (A7): arızalı robot durur, dağıtıcıda arızalı; hız (A8)
        b.dsp.blocking = 0;                    // A9: birinin BUSY sahibi olan robot (GIT'te bekliyorsa yoldan çekilir)
        if (b.dl) for (let q = 1; q <= W_ROBOTS; q++) if (b.dl.wait[q].gc === RSV.GC.BUSY && b.dl.wait[q].owner) b.dsp.blocking |= 1 << b.dl.wait[q].owner;
        b.dsp.faulty = 0;
        for (let r = 1; r < D.YR_FIRST; r++) {
          const bot = b.sim.bots[r], f = bot.active ? (bot.faults || 0) : 0;
          b.dsp.vmax[r] = b.sim.vmax(r);         // kartta DIAG'dan
          if (f && !b.faultPrev[r] && b.dsp.fault_n[r] < 255) b.dsp.fault_n[r]++;
          b.faultPrev[r] = f;
          if (f) b.dsp.faulty |= 1 << r;
          if (f && !b.faultStop[r] && !b.stopped[r]) { b.faultStop[r] = 1; b.stopped[r] = 1; b.opStop[r] = 1; b.opStopMs[r] = ms; }
          else if (!f && b.faultStop[r]) { b.faultStop[r] = 0; b.stopped[r] = 0; b.opStop[r] = 0; }
        }
      }
      if (b.dsp) {                             // ctrl_core op_stop_step (K-26): STOP'taki robot duraklatılır, 5 s'de yoldan çekilir
        b.dsp.paused = 0;
        for (let r = 1; r < D.YR_FIRST; r++) {
          if (b.stopped[r]) b.dsp.paused |= 1 << r;
          if (!b.opStop[r]) continue;
          if (!b.stopped[r]) { b.opStop[r] = 0; continue; }
          if (b.opStop[r] !== 1 || (ms - b.opStopMs[r] < QC.QC.STOP_RESCUE_MS && !(b.dsp.faulty & (1 << r))) || !b.qc) continue;
          if (QC.qc_rescue_phase(b.qc, r) !== QC.QT.NONE) { b.opStop[r] = 2; continue; }
          const x = QC.qc_winch_point(w, r);
          if (x === NODE_NONE) { b.opStop[r] = 2; continue; }
          /* ctrl_core: girilmemiş ayrılmış kaynağı olan kurban DETOUR alır, PC onları bırakır (kurtarıcının yolu, SIL-14) */
          if (DLK && w.robot[r].need.some(q => w.ro[q] === r && w.rs[q] === 1)) pre.push({ kind: DLK.DLA.DETOUR, robot: r, a: 0, b: 0 });
          const so = { act: [], lost: 0 };
          if (QC.qc_rescue_request(b.qc, w, r, x, ms, so, tr)) b.opStop[r] = 2;
          res.qc = res.qc.concat(so.act);
        }
      }
      if (b.qc) for (let r = 1; r < D.YR_FIRST; r++) if (w.robot[r].carrier) w.robot[r].cut = QC.qc_rescue_phase(b.qc, r) !== QC.QT.NONE ? 1 : 0;   // ctrl sync_cut (K-24)
      if (b.dsp) {
        const out = DSP.newOut();
        if (recDp) recDp.before(2, [ms], w, b.dsp);
        const n = DSP.dispatch_step(b.dsp, w, ms, out, tr);
        if (recDp) recDp.after(2, n, out, w, b.dsp);
        res.dp = b.pend.concat(out.act);
        b.pend = [];
        if (b.qc && out.act.some(a => a.kind === DSP.DA.DONE)) QC.qc_note_progress(b.qc, ms);   // do_disp: iş bitti
      }
      if (b.dl) {
        const out = DLK.newOut(), info = b.info();
        if (recDl) recDl.before(2, [ms], w, b.dl, info);
        const n = DLK.deadlock_step(b.dl, w, info, ms, out, tr);
        if (recDl) recDl.after(2, n, out, w, b.dl);
        res.dl = pre.concat(out.act);
      } else res.dl = pre;
      if (b.qc) {                              // ctrl_tick sonu: STALL denetimi, takılan YR, görevsiz YR'lere iş (yalnız sahadaki YR)
        const out = { act: [], lost: 0 };
        QC.qc_progress(b.qc, ms, out, tr);
        for (let yr = D.YR_FIRST; yr <= W_ROBOTS; yr++) {
          const k = yr - D.YR_FIRST, res = RSV.world_pose_res(w, yr);
          const prog = b.sim ? Math.round(b.sim.bots[yr].pose.c || 0) : 0;      // kartta SENSOR ilerlemesi
          if (b.qc.task[k + 1].phase !== QC.QT.GO || res !== b.yrRes[k] || prog !== b.yrProg[k]) { b.yrRes[k] = res; b.yrProg[k] = prog; b.yrMove[k] = ms; }
          else if (ms - b.yrMove[k] >= QC.QC.STUCK_MS) { b.yrMove[k] = ms; QC.qc_yr_stuck(b.qc, w, yr, ms, out, tr); }
          if (!b.sim || b.sim.bots[yr].active) QC.qc_helper_step(b.qc, w, yr, ms, out, tr);
        }
        res.qc = res.qc.concat(out.act);
      }
      return res;
    },
    addJob(id, pickup, drop, prio, ms, pin, due) {   // pin / due: A9 sabit robot ve son süre (kartta JOB 8 B)
      const out = DSP.newOut();
      if (recDp) recDp.before(1, [id, pickup, drop, prio, ms], w, b.dsp);
      const v = DSP.dispatch_add(b.dsp, id, pickup, drop, prio, ms, tr);
      if (recDp) recDp.after(1, v, out, w, b.dsp);
      if (v === DSP.JA.ADDED && (pin || due)) DSP.dispatch_terms(b.dsp, w, id, pin || 0, due || 0);
      return v;
    },
    move(from, to) {                           // ctrl_core P2B_MOVE (A10); kararlar sonraki turda (CONFIG gibi)
      const o = DSP.newOut(), v = DSP.dispatch_move(b.dsp, w, from, to, b.sim ? Math.round(b.sim.t * 1000) : 0, o, tr);
      b.pend = b.pend.concat(o.act);
      return v;
    },
    goto(r, node) {                            // ctrl_core P2B_GOTO (A9 GIT)
      const o = DSP.newOut(), v = DSP.dispatch_goto(b.dsp, w, r, node, b.sim ? Math.round(b.sim.t * 1000) : 0, o);
      b.pend = b.pend.concat(o.act);
      return v;
    },
    station(r, unload, ms) {                   // EVENT LOADED / UNLOADED
      const out = DSP.newOut();
      if (recDp) recDp.before(unload ? 4 : 3, [r, ms], w, b.dsp);
      const v = unload ? DSP.dispatch_unloaded(b.dsp, w, r, ms, out, tr) : DSP.dispatch_loaded(b.dsp, w, r, ms, out, tr);
      if (recDp) recDp.after(unload ? 4 : 3, v, out, w, b.dsp);
      if (b.qc && out.act.some(a => a.kind === DSP.DA.DONE)) QC.qc_note_progress(b.qc, ms);
      return { ret: v, dp: out.act, dl: [] };
    },
    kick() {
      if (recDp) recDp.before(5, [], w, b.dsp);
      DSP.dispatch_kick(b.dsp);
      if (recDp) recDp.after(5, 0, DSP.newOut(), w, b.dsp);
    },
    /* Senaryo desteği (A-15'in yerine, sadeleştirilmiş): kenar engellenince o kenarı kullanan ve henüz girmemiş
       robotların rotası yeniden planlanır (yol yoksa boş: A-09 yolsuz kuralı); engel kalkınca dağıtıcı dürtülür. */
    obstacle(e, on, ms) {
      w.edge_obs[e] = on ? 1 : 0;
      const changed = [];
      if (on) {
        for (let r = 1; r <= W_ROBOTS; r++) {
          const R = w.robot[r], path = [R.from].concat(R.route);
          let uses = false;
          for (let i = 1; i < path.length; i++) if (map_edge_between(path[i - 1], path[i]) === e) uses = true;
          if (!uses || R.goal === NODE_NONE) continue;
          const rt = D.planner_route(w, r, R.from, R.goal, null);
          R.route = rt ? rt.node.slice(1) : [];
          changed.push(r);
        }
      } else if (b.dsp) b.kick();
      return changed;
    },
    /* ---------- A-15: deprem, engel, YR (ctrl_core on_event / ctrl_on_quake eşi). Dönüş: QcAct listesi ---------- */
    qLevel(ev, level, ms) {
      const out = { act: [], lost: 0 };
      QC.qc_level(b.qc, w, ev, level, ms, out, tr);
      return out.act;
    },
    qSeen(e, kind, rack, ms, cb) {             // EVENT OBSTACLE_SEEN; cb(kimlik) (kartta ACK bilgi alanı)
      const out = { act: [], lost: 0 };
      const id = QC.qc_obstacle_seen(b.qc, w, e, kind, rack, ms, out, tr);
      cb(id);
      return out.act;
    },
    qCleared(by, id, e, ms) {                  // EVENT OBSTACLE_CLEARED + dispatch_kick
      const out = { act: [], lost: 0 };
      QC.qc_obstacle_cleared(b.qc, w, by, id, ms, out, tr);
      if (b.dsp) DSP.dispatch_kick(b.dsp);
      return out.act;
    },
    qRestocked(yr, ms) {
      QC.qc_restocked(b.qc, w, yr, ms, tr);
      return [];
    },
    qBlocked(r, ms) {                          // EVENT BLOCKED_AHEAD: görevli YR kendi engelinde → WORK
      const T = r >= D.YR_FIRST ? b.qc.task[r - 6] : null;
      if (T && T.phase === QC.QT.GO && w.robot[r].edge === T.e) {
        QC.qc_yr_at_obstacle(b.qc, r, tr);
        return [];
      }
      const out = { act: [], lost: 0 };
      QC.qc_blocked_ahead(b.qc, w, r, ms, out, tr);
      return out.act;
    },
    qTask(r) {
      const T = b.qc.task[r - 6];
      return { phase: T.phase, e: T.e, x: T.x, y: T.y, kind: T.kind, rack: T.rack, rescue: T.rescue };
    },
    config(prevent, resolveOff, fleet, ms) {  // ctrl_core CONFIG eşi: önleme, kartın kilitlenme çözümü, robot seçimi (K-25)
      b.prevent = prevent ? 1 : 0;
      if (b.dl) { b.dl.prevent = b.prevent; b.dl.resolve_off = resolveOff ? 1 : 0; }
      if (fleet !== undefined && b.dsp) {
        const out = DSP.newOut();
        for (let r = 1; r < D.YR_FIRST; r++) {
          if (!w.robot[r].carrier) continue;
          const on = (fleet >> (r - 1)) & 1, o1 = DSP.newOut();
          if (recDp) recDp.before(6, [r, on, ms || 0], w, b.dsp);                // HT-DP-12: C'de yeniden oynatılır
          const v = DSP.dispatch_set_active(b.dsp, w, r, on, ms || 0, o1, tr);
          if (recDp) recDp.after(6, v, o1, w, b.dsp);
          out.act = out.act.concat(o1.act);
        }
        b.pend = b.pend.concat(out.act);
      }
    },
    active: r => !b.dsp || DSP.dispatch_active(b.dsp, r),
    stop(r, ms) {                              // ctrl_core STOP_REQ (operatör, tek robot)
      b.stopped[r] = 1;
      if (!b.opStop[r]) { b.opStop[r] = 1; b.opStopMs[r] = ms; }
    },
    /* pcbrain ile aynı adlar: PC sayfası ve SIL senaryoları iki beyne de aynı çağrıyı yapar. Simülasyonda STOP'u
       kartın yerine PC uygular (robot tutulur). */
    stopReq(r) {                               // r 0xFF: hepsi (A14); kartta olduğu gibi yoldan çekme (K-26) yalnız tek robotta
      const ms = b.sim ? Math.round(b.sim.t * 1000) : 0;
      for (let q = 1; q <= W_ROBOTS; q++) {
        if ((r !== 0xFF && r !== q) || (b.sim && !b.sim.bots[q].active)) continue;
        if (b.sim) { b.sim.bots[q].hold = true; b.sim.bots[q].holdWhy = 1; }
        if (q >= D.YR_FIRST) continue;
        b.faultStop[q] = 0;
        if (r === 0xFF) b.stopped[q] = 1; else b.stop(q, ms);
      }
    },
    resume(r) {                                // RESUME_REQ
      if (r === 0xFF) { for (let q = 1; q <= W_ROBOTS; q++) b.resume(q); return; }
      b.stopped[r] = 0;
      b.opStop[r] = 0;
      if (b.sim && b.sim.bots[r]) b.sim.bots[r].hold = false;
    },
    /* ---------- K-24 kurtarma (ctrl_core do_dl DLA_RESCUE, on_event 11 / 12 eşi). Dönüş: QcAct listesi ---------- */
    rescue(v, x, ms) {
      const out = { act: [], lost: 0 };
      QC.qc_rescue_request(b.qc, w, v, x, ms, out, tr);
      return out.act;
    },
    qLifted(yr, v, ms) {                       // RESCUE_LIFTED: park seçilir, iş sıraya / robotta, park robota ayrılır
      const out = { act: [], lost: 0 };
      const park = QC.qc_rescue_lifted(b.qc, w, yr, v, ms, out, tr);
      if (park === NODE_NONE) return out.act;
      if (b.dsp) DSP.dispatch_rescued(b.dsp, w, v, park, DSP.newOut());
      RSV.reserve_commit(w, v, [park], tr);    // ctrl grant(v, {park})
      return out.act;
    },
    qDropped(yr, v, ms) {                      // RESCUE_DROPPED: görev biter, YR sıradaki işe ya da üsse
      const out = { act: [], lost: 0 };
      QC.qc_rescue_dropped(b.qc, w, yr, v, ms, out, tr);
      return out.act;
    }
  };
  return b;
}

/* Fizik: robotlar. bots[r] = { pose, queue (GRANT'ın girilmemiş kaynakları), gen, seq, cycle, ci, dwell, ... } */
function make(brain, opts) {
  const sim = { t: 0, tick: 0, dt: DT, brain: brain, bots: [null], log: [], inv: [], q: null,
                stats: { grants: 0, waits: 0, enters: 0, releases: 0, viol: 0, jobs: 0, cycles: 0, backoffs: 0, detours: 0, pulls: 0, yields: 0 },
                speed: 1, cheat: null, stuckS: 0, lastMove: 0, done: false, dur: opts.dur || 30 };
  const ms = () => Math.round(sim.t * 1000);
  const log = (txt, cls) => sim.log.push({ t: sim.t, txt: txt, cls: cls || '' });
  for (let r = 1; r <= W_ROBOTS; r++) {
    sim.bots.push({ r: r, active: false, pose: { k: 'node', n: 12 + r }, queue: [], gen: 0, seq: 0, cycle: [], ci: 0, dwell: 0,
                    boxT: BOX_S, lastReq: -1, wait: '', owner: 0, spur: null });
  }
  sim.log_ = log;

  /* Robotu bir düğüme koyar (beynin dünyası da: yuvası boşalır, kutu ona ait). */
  sim.place = function (r, n, cycle) {
    const b = sim.bots[r], w = brain.w, R = w.robot[r];
    const old = RSV.world_pose_res(w, r);
    if (w.ro[old] === r) { w.rs[old] = 0; w.ro[old] = 0; }
    R.from = n; R.edge = NODE_NONE; R.safe = 0;
    w.rs[n] = 2; w.ro[n] = r;
    b.pose = { k: 'node', n: n };
    b.active = true;
    b.cycle = cycle || [];
    b.ci = 0;
    b.boxT = BOX_S;
    if (b.cycle.length) nextGoal(b);
  };
  /* Robota yeni iş döngüsü verir (senaryo olayları). */
  sim.assign = function (r, cycle) {
    const b = sim.bots[r];
    b.cycle = cycle;
    b.ci = 0;
    nextGoal(b);
  };
  function nextGoal(b) {
    if (!b.cycle.length) return;
    const g = b.cycle[b.ci % b.cycle.length];
    b.ci++;
    if (!brain.setGoal(b.r, g)) log(RSV.rn(b.r) + ': ' + NODES[g].name + ' için yol yok', 'wr');
  }
  function resOf(b) {
    const p = b.pose;
    if (p.k === 'node') return p.n;
    if (p.k === 'spur') return p.slot;
    return p.safe ? map_safe(p.e) : map_lane(p.e, p.d);
  }
  sim.resOf = r => resOf(sim.bots[r]);
  function request(b) {
    if (sim.t - b.lastReq < REQ_S - 1e-9) return;
    b.lastReq = sim.t;
    const g = brain.grant(b.r, sim.t);
    if (g.ok) {
      b.queue = g.need.slice();
      b.gen = g.gen;
      b.wait = '';
      sim.stats.grants++;
      log('GRANT ' + RSV.rn(b.r) + ' gen ' + g.gen + ': {' + g.need.map(D.res_name).join(', ') + '}', g.need.length > 2 ? 'ok' : '');
    } else {
      const why = ['', 'yok', 'CLOSED', 'BLOCKED', 'BUSY', '', '', '', '', 'TX dolu', 'bekletme', 'GRANT bekleniyor'][g.g] || String(g.g);
      if (b.wait !== why || b.owner !== g.owner) {
        sim.stats.waits++;
        log(RSV.rn(b.r) + ' bekliyor: ' + why + (g.owner ? ' (' + RSV.rn(g.owner) + ')' : '') + (g.need.length ? ' {' + g.need.map(D.res_name).join(', ') + '}' : ''), 'wr');
      }
      b.wait = why;
      b.owner = g.owner;
    }
  }
  function ev(b, kind, a, bb) {
    const v = brain.enter(b.r, ++b.seq, kind, a, bb, b.gen);
    sim.stats.enters++;
    if (v !== RSV.EVR.APPLIED) { sim.stats.viol++; log('İHLAL ' + RSV.rn(b.r) + ': giriş reddedildi (' + v + ') ' + D.res_name(a), 'cr'); }
    return v;
  }
  function rel(b, x) {
    const v = brain.release(b.r, ++b.seq, x);
    sim.stats.releases++;
    if (v !== RSV.EVR.APPLIED) log('RELEASE ' + RSV.rn(b.r) + ' ' + D.res_name(x) + ' reddedildi (' + v + ')', 'cr');
  }
  function stepBot(b, dt) {
    if (!b.active || ((b.hold || b.faults) && !b.push) || b.carried) return;   // hold: duran robot; faults: arızalı (A7);
                                                                   // carried: kurtarıcının platformunda (K-24); push: STOP'taki robotu YR yuvaya itiyor (K-26)
    if (sim.q && sim.q.busy(b, dt)) return;     // YR engelde çalışıyor ya da rafa koyuyor
    const v = V * sim.speed * (b.vpct || 100) / 100;   // A8: robotun en yüksek hızı (operatör HIZ komutu)
    if (b.dwell > 0) {
      b.dwell -= dt;
      if (b.dwell <= 0 && b.dwellKind) {                  // A-09: istasyonda iş bitti → EVENT LOADED / UNLOADED
        const unload = b.dwellKind === 'unload';
        b.dwellKind = '';
        const res = brain.station(b.r, unload, ms());
        if (res.ret && unload) { sim.stats.jobs++; b.jobs = (b.jobs || 0) + 1; }
        log(RSV.rn(b.r) + (unload ? ' boşalttı' : ' yükledi') + (res.ret ? '' : ' (olay reddedildi)'), res.ret ? '' : 'cr');
        handle(res);
      } else if (b.dwell <= 0) { sim.stats.jobs++; b.jobs = (b.jobs || 0) + 1; nextGoal(b); }
      return;
    }
    const p = b.pose;
    if (p.k === 'lane') {
      const L = laneLen(p.e);
      const lim = sim.q ? sim.q.limit(b, L) : L;           // önde engel: 9 px önünde durur (deprem fiziği)
      if (p.c < lim) { p.c = Math.min(lim, p.c + v * dt); sim.lastMove = sim.t; return; }
      if (lim < L) { sim.q.atLimit(b); return; }
      const Dn = brain.w.robot[b.r].from;
      if (b.queue[0] === Dn) {
        const lr = resOf(b);
        if (ev(b, RSV.EV.ENTER_NODE, Dn, lr) === RSV.EVR.APPLIED) {
          b.queue.shift();
          b.pose = { k: 'node', n: Dn };
          b.boxT = 0;
          rel(b, lr);
        }
      } else request(b);
      return;
    }
    if (p.k === 'spur') {                               // yuva bağlantısı: kaynak yuvanın kendisi
      const E = EDGES[p.e], L = E.len - HB;
      if (p.c < L) { p.c = Math.min(L, p.c + v * dt); sim.lastMove = sim.t; return; }
      if (p.toSlot) { b.pose = { k: 'node', n: p.slot }; b.push = false; arrive(b); return; }
      const M = p.m;                                    // yuvadan çıkış: kavşağa varış
      if (b.queue[0] !== M) {                           // GRANT rota değişince bırakıldı
        if (brain.goal(b.r) === p.slot) { p.toSlot = true; p.c = L - p.c; }     // hedef yine bu yuva: geri döner
        else request(b);                                // bağlantının ucunda yeni GRANT'ı bekler (hâlâ yuvanın içinde)
        return;
      }
      if (ev(b, RSV.EV.ENTER_NODE, M, RES_NONE) === RSV.EVR.APPLIED) {
        b.queue.shift();
        b.pose = { k: 'node', n: M };
        b.boxT = 0;
        rel(b, p.slot);
      }
      return;
    }
    /* kutuda ya da yuvada */
    const n = p.n;
    if (!isSlot(n) && b.boxT < BOX_S) { b.boxT += dt; sim.lastMove = sim.t; return; }
    const route = brain.route(b.r);
    if (!route.length) { arrive(b); return; }
    const nx = route[0];
    if (isSlot(n)) {                                    // yuvadan çıkış: önce {M, çıkış} GRANT'ı
      if (map_edge_between(nx, n) < 0) {                // rota bu yuvaya bağlı değil (kartın yeni ROUTE'u yolda): bekler
        if (b.wait !== 'rota') log(RSV.rn(b.r) + ' bekliyor: rota yuvaya bağlı değil', 'wr');
        b.wait = 'rota';
        return;
      }
      if (b.queue[0] === nx) { b.pose = { k: 'spur', e: map_edge_between(nx, n), c: 0, toSlot: false, slot: n, m: nx }; return; }
      request(b);
      return;
    }
    const x = map_hop_res(n, nx);
    if (b.queue[0] === x) {
      if (ev(b, RSV.EV.ENTER_LANE, x, n) === RSV.EVR.APPLIED) {
        b.queue.shift();
        if (x < NODES.length) b.pose = { k: 'spur', e: map_edge_between(n, x), c: 0, toSlot: true, slot: x, m: n };
        else { const e = map_edge_between(n, nx); b.pose = { k: 'lane', e: e, d: EDGES[e].a === n ? 0 : 1, c: 0, safe: 0 }; }
        rel(b, n);
      }
    } else request(b);
  }
  function arrive(b) {
    const n = b.pose.n;
    if (sim.q && sim.q.arrive(b)) return;               // YR raf kavşağında: rafa koyar
    if (brain.dsp && !b.arrived && b.dwell <= 0 && brain.goal(b.r) === n) {
      const st = brain.dsp.rb[b.r].state, ty = NODES[n].type;
      /* alma noktası istasyon ya da devir kavşağı (A6: arızalı robotun yükü park kavşağından alınır) */
      if ((st === DSP.DS.TO_PICKUP && !isSlot(n)) || (st === DSP.DS.TO_DROP && ty === NODE.DROP)) {
        b.arrived = true;
        b.dwell = DWELL_S;
        b.dwellKind = st === DSP.DS.TO_PICKUP ? 'load' : 'unload';
        log(RSV.rn(b.r) + ' ' + at(n) + (st === DSP.DS.TO_PICKUP ? (ty === NODE.LOAD ? ' yük alıyor' : ' devredilen yükü alıyor') : ' boşaltıyor'));
        return;
      }
    }
    if (b.cycle.length && brain.goal(b.r) === n && b.dwell <= 0 && !b.arrived) {
      b.arrived = true;
      b.dwell = isSlot(n) ? DWELL_S * 2 : DWELL_S;
      log(RSV.rn(b.r) + ' ' + at(n) + (isSlot(n) ? ' (park)' : (NODES[n].type === NODE.LOAD ? ' yük alıyor' : ' boşaltıyor')));
      return;
    }
    b.arrived = false;
  }
  sim.step = function () {
    if (sim.done) return;
    sim.t += DT;
    for (let r = 1; r <= W_ROBOTS; r++) {
      const b = sim.bots[r];
      if (b.dwell <= 0) b.arrived = b.arrived && b.pose.k === 'node' && brain.goal(r) === b.pose.n;
      stepBot(b, DT);
    }
    if (sim.q) sim.q.step();
    if (brain.sense) brain.sense(ms());                                     // SENSOR (A3: 10 / 50 / 100 Hz)
    if (brain.ctrl && (++sim.tick % 5) === 0) handle(brain.ctrl(ms()));     // ctrl turu 100 ms
    if (sim.cheat) sim.cheat(sim);
    const loc = [null];
    for (let r = 1; r <= W_ROBOTS; r++) loc.push({ valid: sim.bots[r].active && !sim.bots[r].carried ? 1 : 0, res: resOf(sim.bots[r]) });
    const inv = brain.invariants(loc);
    if (inv.count) {
      sim.inv.push({ t: sim.t, inv: inv });
      if (sim.inv.length === 1 || sim.t - sim.inv[sim.inv.length - 2].t > 0.5) log('DEĞİŞMEZ I' + inv.code + ': ' + RSV.rn(inv.robot) + ' ' + D.res_name(inv.res), 'cr');
    }
    if (opts.events) opts.events.filter(e => Math.abs(e.t - sim.t) < DT / 2).forEach(e => e.f(sim));
    if (sim.t >= sim.dur - 1e-9) sim.done = true;
  };
  const PURN = ['', 'PICKUP', 'DELIVER', 'PARK'];
  const PURQ = ['', 'PICKUP', 'DELIVER', 'PARK', 'CLEAR', 'RESTOCK', 'INSPECT', 'RETURN_BASE', 'DETOUR', 'BACKOFF', 'RESCUE'];
  const QA = { SPEED: 1, ROUTE: 2, YIELD: 3, SYNC_REQ: 4, TASK: 5, BACKOFF: 6, STALL: 7, DROP: 8 };   // quake_ctrl.h QcActKind
  const LI = ['', 'li', 'li', 'lü', 'lü', 'li', 'lı', 'li', 'li'];       // 2'li, 4'lü, 6'lı
  /* Rota değişti (ROUTE): robot ayrılmış ama girmediği kaynakları RELEASE eder, yeni rotanın ilk adımını ister. */
  function rerouted(r) {
    const b = sim.bots[r], w = brain.w;
    b.queue.forEach(x => { if (w.rs[x] === 1 && w.ro[x] === r && RSV.world_pose_res(w, r) !== x) rel(b, x); });
    b.queue = [];
    b.wait = '';
    b.lastReq = -1;
  }
  /* ctrl kararlarını fiziğe uygular (PC'nin yaptığı iş). */
  function handle(res) {
    const DA = DSP ? DSP.DA : {}, DLA = DLK ? DLK.DLA : {};
    res.dp.forEach(a => {
      const who = RSV.rn(a.robot);
      if (a.kind === DA.ROUTE) {
        rerouted(a.robot);
        log('ROUTE ' + who + ' ' + PURN[a.a] + (a.job ? ' iş ' + a.job : '') + (a.b ? ': ' + [brain.w.robot[a.robot].from].concat(brain.route(a.robot)).map(n => NODES[n].name).join('→') : ': yol yok'), a.b ? '' : 'wr');
      } else if (a.kind === DA.PULL_OVER) { if (sim.pullOver(a.robot, 0)) sim.stats.pulls++; }
      else if (a.kind === DA.REQUEUE) log(who + ': iş ' + a.job + ' sıraya döndü (yaşı korunur)', 'wr');
      else if (a.kind === DA.PARKED) log(who + ' ' + NODES[a.a].name + ' parkında');
      else if (a.kind === DA.DONE) log('iş ' + a.job + ' bitti (' + who + ')' + (a.b ? ': son süre geçti' : ''), a.b ? 'wr' : 'ok');
      else if (a.kind === DA.HANDOVER) log(who + ': iş ' + a.job + ' yükü parkta devrediyor, alma noktası ' + NODES[a.a].name, 'wr');
    });
    res.dl.forEach(a => {
      const who = RSV.rn(a.robot);
      if (a.kind === DLA.CYCLE) { sim.stats.cycles++; log('KİLİTLENME: ' + a.a + "'" + LI[a.a] + ' döngü (' + who + ' …)', 'cr'); }
      else if (a.kind === DLA.BACKOFF) {
        const b = sim.bots[a.robot], p = b.pose;
        if (p.k === 'lane') { p.d = 1 - p.d; p.c = laneLen(p.e) - p.c; }
        rerouted(a.robot);
        sim.stats.backoffs++;
        log('BACKOFF ' + who + ': dar geçitten geri çekiliyor' + (a.b ? '' : ' (yol yok)'), 'ok');
      } else if (a.kind === DLA.DETOUR) { rerouted(a.robot); sim.stats.detours++; log('DETOUR ' + who + ': ' + [brain.w.robot[a.robot].from].concat(brain.route(a.robot)).map(n => NODES[n].name).join('→'), 'ok'); }
      else if (a.kind === DLA.PULL_OVER) { if (sim.pullOver(a.robot, 0)) sim.stats.pulls++; }
      else if (a.kind === DLA.YIELD) { if (sim.pullOver(a.robot, brain.yrTask[a.a] ? 1 : 0)) { sim.stats.yields++; log(who + ', ' + RSV.rn(a.a) + ' için yol verdi', 'ok'); } }
      else if (a.kind === DLA.UNRESOLVED) log('ÇÖZÜMSÜZ döngü (' + a.a + ' robot): 100 ms sonra yeniden', 'cr');
      else if (a.kind === DLA.RESCUE) {                 // K-24: döngü 10 s çözülmedi (kartta ctrl do_dl; JS eşinde burada)
        sim.stats.rescues = (sim.stats.rescues || 0) + 1;
        log('KURTARMA: döngü ' + Math.round(DLK.DL_RESCUE_MS / 1000) + ' s çözülmedi, ' + who + ' kurtarılacak (vinç noktası ' + NODES[a.b].name + ')', 'cr');
        if (brain.rescue) handle({ dp: [], dl: [], qc: brain.rescue(a.robot, a.b, ms()) });
      }
    });
    /* A-15 kararları (JS eşi; kartta aynıları mesaj olarak gelir: SPEED, ROUTE, GRANT {güvenlik şeridi}) */
    (res.qc || []).forEach(a => {
      const who = RSV.rn(a.robot);
      if (a.kind === QA.SPEED) { sim.speed = a.a / 100; log('SPEED %' + a.a + ' (' + ['NORMAL', 'QUAKE_L1', 'QUAKE_L2'][a.b] + ')', a.a < 100 ? 'wr' : 'ok'); }
      else if (a.kind === QA.ROUTE) {
        rerouted(a.robot);                      // kart yolsuz kararı da gönderir: girilmemiş kaynaklar bırakılır (H-70, H-72)
        if (!a.b) { log('ROUTE ' + who + ' ' + PURQ[a.a] + ': yol yok, bekler', 'wr'); if (sim.q) sim.q.route(a.robot, a.a); return; }
        if (a.a === 8) sim.stats.detours++;
        log('ROUTE ' + who + ' ' + PURQ[a.a] + ': ' + [brain.w.robot[a.robot].from].concat(brain.route(a.robot)).map(n => NODES[n].name).join('→'), a.a >= 8 ? 'wr' : '');
        if (sim.q) sim.q.route(a.robot, a.a);
      } else if (a.kind === QA.YIELD) { if (sim.pullOver(a.robot, 1)) { sim.stats.yields++; if (sim.q) sim.q.yielded(a.robot, a.a); } }
      else if (a.kind === QA.BACKOFF) {
        const p = sim.bots[a.robot].pose;
        if (p.k === 'lane') { p.d = 1 - p.d; p.c = laneLen(p.e) - p.c; }
        sim.stats.backoffs++;
      } else if (a.kind === QA.TASK) log('TASK ' + who + ' → engel #' + a.a + ', ' + NODES[a.b].name + ' ucundan', 'ok');
      else if (a.kind === QA.STALL) { log('STALL: operatöre öneri engel #' + a.a, 'cr'); if (sim.q) sim.q.stall(a.a); }
      else if (a.kind === QA.SYNC_REQ) log('SYNC_REQ(QUAKE): denetim senkronu', 'ok');
      else if (a.kind === QA.DROP) log('engel reddedildi (liste dolu ya da kenarda engel var)', 'cr');
      else if (a.kind === QA.RESCUE) log('KURTARMA ' + who + ' → ' + RSV.rn(a.a) + ', vinç noktası ' + NODES[a.b].name, 'wr');
    });
  }
  sim.handle = handle;
  sim.rerouted = rerouted;                            // uzak beyin (kart) ROUTE gönderince
  /* A-09: iş ekle (PC JOB_ADD). */
  sim.addJob = function (id, pickup, drop, prio, pin, due) {
    const v = brain.addJob(id, pickup, drop, prio, ms(), pin, due);
    log('JOB_ADD ' + id + ' ' + NODES[pickup].name + '→' + NODES[drop].name + (prio ? ' acil' : '') + (v ? ' reddedildi (' + ['', 'DUPLICATE', 'FULL', 'BAD_ARG'][v] + ')' : ''), v ? 'cr' : '');
    return v;
  };
  /* A7: robot arızası (DF_* bitleri, 0 bitti). Arızalı robot kıpırdamaz; kart DIAG'dan öğrenip STOP (neden 6) gönderir,
     arıza bitince o STOP PC'de kalkar (operatör STOP'u kalır). */
  sim.fault = function (r, bits) {
    const b = sim.bots[r];
    b.faults = bits;
    if (!bits && b.hold && b.holdWhy === 6) b.hold = false;
    log(RSV.rn(r) + (bits ? ' ARIZA (' + ['MOTOR', 'SENSÖR', 'OTOPİLOT', 'İLETİŞİM', 'BATARYA'].filter((x, i) => bits & (1 << i)).join(', ') + ')' : ' arızası bitti'), bits ? 'cr' : 'ok');
  };
  /* A8: robotun en yüksek hızı, nominalin yüzdesi (10..200). */
  sim.setSpeed = function (r, pct) { sim.bots[r].vpct = Math.max(10, Math.min(200, Math.round(pct))); };
  sim.vmax = r => Math.round(V * (sim.bots[r].vpct || 100) / 100 * 10);   // cm/s (MIMARI: 1 px = 10 cm), DIAG'da gider
  /* Senaryo: kenarda engel aç / kapat (A-15 yerine). */
  sim.obstacle = function (e, on) {
    const ch = brain.obstacle(e, on, ms());
    log((on ? 'ENGEL ' : 'engel kalktı ') + NODES[EDGES[e].a].name + '–' + NODES[EDGES[e].b].name, on ? 'wr' : 'ok');
    ch.forEach(r => { rerouted(r); log('ROUTE ' + RSV.rn(r) + ' DETOUR: ' + (brain.route(r).length ? [brain.w.robot[r].from].concat(brain.route(r)).map(n => NODES[n].name).join('→') : 'yol yok'), brain.route(r).length ? '' : 'wr'); });
  };
  /* Robotu e kenarının d yönlü şeridine, c konumuna koyar (kurgu senaryoları); hedef ve rota elle. */
  sim.placeLane = function (r, e, d, c, route) {
    const b = sim.bots[r], w = brain.w, R = w.robot[r];
    const old = RSV.world_pose_res(w, r);
    if (w.ro[old] === r) { w.rs[old] = 0; w.ro[old] = 0; }
    const x = map_lane(e, d);
    R.edge = e; R.dir = d; R.safe = 0; R.from = d === 0 ? EDGES[e].b : EDGES[e].a;
    w.rs[x] = 2; w.ro[x] = r;
    R.route = route.slice();
    R.goal = route.length ? route[route.length - 1] : R.from;
    b.pose = { k: 'lane', e: e, d: d, c: c, safe: 0 };
    b.active = true;
    b.cycle = [];
  };
  /* Robotu güvenlik şeridine çeker (A-10 PULL_OVER, A-15 yol verme): izin + GRANT + ENTER_SAFETY + araç şeridini bırak. */
  sim.pullOver = function (r, yieldYr, givenGen) {
    const b = sim.bots[r], p = b.pose;
    if (p.k !== 'lane' || p.safe) return false;
    const gen = givenGen || brain.safetyGrant(r, yieldYr ? 1 : 0);   // uzak beyinde GRANT karttan geldi (givenGen)
    if (!gen) { log(RSV.rn(r) + ' güvenlik şeridine çekilemedi (dolu ya da servis koridoru)', 'wr'); return false; }
    b.gen = gen;
    const lr = resOf(b);
    if (ev(b, RSV.EV.ENTER_SAFETY, p.e, p.d) !== RSV.EVR.APPLIED) return false;
    p.safe = 1;
    rel(b, lr);
    b.queue = [];
    b.wait = '';
    log(RSV.rn(r) + ' güvenlik şeridine çekildi: ' + D.res_name(lr) + ' boşaldı', 'ok');
    return true;
  };
  /* Hata enjeksiyonu: robot GRANT almadan önündeki şeride girer (fizik kuralı çiğner); beyin VIOLATION ve I4 görmeli. */
  sim.forceEnter = function (r) {
    const b = sim.bots[r], p = b.pose, route = brain.route(r);
    if (p.k !== 'node' || !route.length || isSlot(p.n)) return false;
    const x = map_hop_res(p.n, route[0]), e = map_edge_between(p.n, route[0]);
    ev(b, RSV.EV.ENTER_LANE, x, p.n);
    b.pose = { k: 'lane', e: e, d: EDGES[e].a === p.n ? 0 : 1, c: 0, safe: 0 };
    b.queue = [];
    log('ENJEKSİYON: ' + RSV.rn(r) + ' GRANT almadan ' + D.res_name(x) + ' şeridine girdi', 'cr');
    return true;
  };
  /* Çizim için robot noktası. */
  sim.pos = function (r) {
    const b = sim.bots[r], p = b.pose;
    if (b.carried) { const c = sim.pos(b.carried); return [c[0] + 3, c[1] - 3]; }   // kurtarıcının platformunda (K-24)
    if (p.k === 'node') return [NODES[p.n].x, NODES[p.n].y];
    if (p.k === 'spur') {
      const A = NODES[p.m], B = NODES[p.slot], E = EDGES[p.e], L = E.len - HB, f = p.toSlot ? p.c / L : 1 - p.c / L;
      return [A.x + (B.x - A.x) * (HB / E.len + f * (1 - HB / E.len)), A.y + (B.y - A.y) * (HB / E.len + f * (1 - HB / E.len))];
    }
    return lanePt(p.e, p.d, p.c, p.safe ? 0 : (EDGES[p.e].kind === EK.CORR ? LO : 0));
  };
  return sim;
}

const api = { DT, V, LO, BOX_S, twinBrain, make, lanePt, laneLen };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.PHYS = api;
})(this);
