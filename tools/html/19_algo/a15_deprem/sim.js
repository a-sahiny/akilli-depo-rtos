/* A-15 sayfasının depo modeli: robotların şeritte ilerlemesi, kavşaktan geçişi, engel önünde durması, güvenlik
   şeridine çekilmesi ve dar geçitten geri çekilmesi (görselleştirme modeli, JS'de kalır). Bütün deprem / engel /
   YR kararları qc.js'ten (= quake_ctrl.c) gelir: her çağrı call() içinden geçer, test kaydı C'de yeniden oynatılır.
   Sadeleştirmeler: rezervasyon (A-06) yerine doluluk kuralı; dar bölge (Z1–B2–Z2) tek robota (zincir); iş dağıtımı
   (A-09) yerine sabit iş döngüsü. Zaman 20 ms adımla, tamsayı ms. */
(function (root) {
'use strict';
const Q = (typeof module !== 'undefined' && module.exports) ? require('./qc.js') : root.QCJS;
const { NODES, EDGES, NODE_NONE, EK, HB, RS, QT, QA, OBS, QE, PUR } = Q;
const V0 = 40;                  // px/s, tam hız
const GAP = 16;                 // aynı şeritte iki robot arası (px)
const OBS_GAP = 9;              // engelin önünde durma payı (px)
const DT = 20;                  // ms
const LO = 6;                   // araç şeridinin eksenden uzaklığı (px)
const ZONE_E = [12, 13];

const laneLen = e => (EDGES[e].kind === EK.SPUR ? EDGES[e].len - HB : EDGES[e].len - 2 * HB);
const obsC = (e, d, pos) => (d === 0 ? pos : 1 - pos) * EDGES[e].len - HB;
const endNode = (e, d) => (d === 0 ? EDGES[e].b : EDGES[e].a);

/* Şerit üzerindeki nokta (çizim) */
function lanePt(e, d, c, off) {
  const E = EDGES[e], A = NODES[E.a], B = NODES[E.b];
  const len = E.len, ux = (B.x - A.x) / len, uy = (B.y - A.y) / len, rx = -uy, ry = ux;
  if (d === 0) return [A.x + (HB + c) * ux + off * rx, A.y + (HB + c) * uy + off * ry];
  return [B.x - (HB + c) * ux - off * rx, B.y - (HB + c) * uy - off * ry];
}

/* ---------- senaryolar ---------- */
const lv = (sim, ev, level) => sim.call(1, ev, level, 0);
const SCEN = [
  { name: 'seviye', title: 'L1 → L2 → L1 → bitiş', dur: 26000,
    note: 'İki taşıyıcı dar bölgeden (Z1–B2–Z2) geçen işler yapıyor. 2 s L1 (hız %60), 5 s L2 (hız %30, bölge kapanır, dışarıdakilere DETOUR), 14 s L1 (bölge açılır), 19 s bitiş (hız %100, SYNC_REQ).',
    setup: sim => { sim.place(1, 0, [12, 0]); sim.place(2, 8, [4, 8]); },
    ev: [[2000, s => lv(s, QE.LEVEL_UP, 1)], [5000, s => lv(s, QE.LEVEL_UP, 2)], [14000, s => lv(s, QE.LEVEL_DOWN, 1)], [19000, s => lv(s, QE.END, 0)]] },
  { name: 'koridor', title: 'Koridorda düşme ve yol açma', dur: 28000,
    note: 'RAF2\'den e3 (A3–A4) koridoruna malzeme düşer; iki yöndeki robotlar engelin önünde durur. En yakın YR (YR2) A4 ucundan gelir, öndeki R2 güvenlik şeridine çekilir, YR2 kaldırır, ileri devam eder, malzemeyi RAF2\'ye koyar, üssüne döner.',
    setup: sim => { sim.placeLane(1, 3, 0, 0, [4, 0]); sim.place(2, 4, [0, 4]); },
    ev: [[300, s => s.call(2, 3, OBS.ITEM, 1, 0.5)]] },
  { name: 'dar', title: 'Dar geçitte düşme (Z1)', dur: 30000,
    note: 'R3 Z1\'in içindeyken RAF1\'den Z1\'e malzeme düşer. Dar geçitte güvenlik şeridi yok: R3 geri çekilir (BACKOFF) ve başka yoldan gider. YR1 yalnız dış uçtan (A2) girer, kaldırır, geri çıkar, malzemeyi RAF1\'e koyar.',
    setup: sim => { sim.place(3, 2, [12, 2]); },
    ev: [[500, s => s.call(2, 12, OBS.ITEM, 0, 0.5)]] },
  { name: 'hasar', title: 'Hasar denetimi (deprem bitince)', dur: 38000,
    note: 'L2\'de Z2\'de hasar görülür. Deprem sürerken YR gönderilmez (bölge kapalı, hasar denetimi bekler). 10 s iniş, 14 s bitiş: en yakın YR Z2\'ye C2 ucundan girer, 4 s denetler (INSPECT), geri çıkar, üssüne döner.',
    setup: sim => { sim.place(1, 0, [4, 0]); },
    ev: [[1000, s => lv(s, QE.LEVEL_UP, 2)], [3000, s => s.call(2, 13, OBS.DAMAGE, 2, 0.5)], [10000, s => lv(s, QE.LEVEL_DOWN, 1)], [14000, s => lv(s, QE.END, 0)]] },
  { name: 'stall', title: 'Uzun deprem ve STALL', dur: 48000,
    note: 'L2 uzun sürer; Z1\'e düşen malzemeye kapalı bölge yüzünden YR gidemez ve iş de yok: 30 s ilerleme olmayınca kart operatöre engeli önerir (STALL). Operatör 2 s sonra kaldırır. 40 s iniş, 44 s bitiş.',
    setup: () => {},
    ev: [[1000, s => lv(s, QE.LEVEL_UP, 2)], [2000, s => s.call(2, 12, OBS.ITEM, 1, 0.4)], [40000, s => lv(s, QE.LEVEL_DOWN, 1)], [44000, s => lv(s, QE.END, 0)]] }
];

const FN_NAME = ['', 'qc_level', 'qc_obstacle_seen', 'qc_helper_step', 'qc_yr_at_obstacle', 'qc_obstacle_cleared', 'qc_restocked',
  'qc_blocked_ahead', 'qc_yr_stuck', 'qc_progress', 'qc_note_progress'];

function make(si, opt) {
  opt = opt || {};
  const sc = SCEN[si];
  const w = { rs: new Uint8Array(63), ro: new Uint8Array(63), closed: new Uint8Array(63), edge_obs: new Uint8Array(22), robot: [null] };
  const s = Q.qc_new();
  const bots = [null];
  for (let r = 1; r <= 8; r++) {
    const home = 12 + r;
    w.robot.push({ carrier: r <= 6 ? 1 : 0, home: home, cut: 0, from: home, edge: NODE_NONE, dir: 0, safe: 0, before_obs: 0, goal: NODE_NONE, route: [] });
    bots.push({ id: r, pose: { k: 'node', n: home }, jobs: null, ji: 0, timer: 0, timerKind: '', transit: 0, wait: 0, retry: 0, blocked: 0, state: r <= 6 ? 'PARK' : 'ÜS', backoffs: 0 });
  }
  const sim = { sc: sc, si: si, w: w, s: s, bots: bots, t: 0, ev: sc.ev.slice(), log: [], obsPos: {}, rack: [6, 6, 6, 6], done: false,
    stallT: -1, opClear: null, calls: 0, inv: [], tr: opt.tr || null, rec: opt.rec || null, lastActs: [] };

  /* ---------- dünya görünümü (C World ile aynı alanlar) ---------- */
  function sync() {
    w.rs.fill(0); w.ro.fill(0);
    const hold = (x, r, c) => { if (w.ro[x] === 0 || c > (w.rs[x] === RS.OCCUPIED ? hold.c[x] : -1)) { w.rs[x] = RS.OCCUPIED; w.ro[x] = r; hold.c[x] = c; } };
    hold.c = {};
    for (let r = 1; r <= 8; r++) {
      const b = bots[r], R = w.robot[r], p = b.pose;
      if (p.k === 'node') { R.from = p.n; R.edge = NODE_NONE; R.safe = 0; R.before_obs = 0; hold(p.n, r, 1e9); continue; }
      R.from = endNode(p.e, p.d); R.edge = p.e; R.dir = p.d; R.safe = p.safe ? 1 : 0; R.before_obs = b.blocked && !p.safe ? 1 : 0;
      const E = EDGES[p.e];
      if (E.kind === EK.SPUR) hold(E.b, r, 1e9);
      else hold(p.safe ? Q.map_safe(p.e) : Q.map_lane(p.e, p.d), r, p.c);
    }
  }
  sim.sync = sync;

  /* ---------- karar çağrısı: kayıt + iz + günlük ---------- */
  sim.call = function (fn, a, b, c, pos) {
    sync();
    const out = { act: [], lost: 0 };
    const tr = sim.tr;
    if (sim.rec) sim.rec.before(fn, sim.t, a, b, c, w);
    let ret = 0;
    switch (fn) {
      case 1: Q.qc_level(s, w, a, b, sim.t, out, tr); break;
      case 2: ret = Q.qc_obstacle_seen(s, w, a, b, c, sim.t, out, tr); if (ret) { sim.obsPos[ret] = { e: a, pos: pos, kind: b, rack: c }; if (b === OBS.ITEM) sim.rack[c]--; } break;
      case 3: Q.qc_helper_step(s, w, a, sim.t, out, tr); break;
      case 4: Q.qc_yr_at_obstacle(s, a, tr); break;
      case 5: Q.qc_obstacle_cleared(s, w, a, b, sim.t, out, tr); delete sim.obsPos[b]; break;
      case 6: Q.qc_restocked(s, w, a, sim.t, tr); break;
      case 7: Q.qc_blocked_ahead(s, w, a, sim.t, out, tr); break;
      case 8: Q.qc_yr_stuck(s, w, a, sim.t, out, tr); break;
      case 9: ret = Q.qc_progress(s, sim.t, out, tr); break;
      case 10: Q.qc_note_progress(s, sim.t); break;
    }
    if (sim.rec) sim.rec.after(fn, ret, out, s, w);
    sim.calls++;
    out.act.forEach(x => note(fn, x));
    if (fn !== 9 || ret) sim.lastActs = { fn: fn, act: out.act, t: sim.t };
    return { ret: ret, out: out };
  };

  function logT(txt, cls) { sim.log.push({ t: sim.t, txt: txt, cls: cls || '' }); }
  sim.logT = logT;
  const RN = Q.rname, NN = n => (n === NODE_NONE ? '-' : NODES[n].name);
  function note(fn, x) {
    if (x.kind === QA.SPEED) logT('SPEED ' + x.a + ' % (' + ['NORMAL', 'QUAKE_L1', 'QUAKE_L2'][x.b] + ')', x.a < 100 ? 'wr' : 'ok');
    else if (x.kind === QA.ROUTE) logT('ROUTE ' + RN(x.robot) + ' ' + Object.keys(PUR).find(k => PUR[k] === x.a) + (x.b ? ': ' + [NN(w.robot[x.robot].from)].concat(w.robot[x.robot].route.map(NN)).join('→') : ': yol yok, bekler'), x.a === PUR.DETOUR || x.a === PUR.BACKOFF ? 'wr' : '');
    else if (x.kind === QA.TASK) logT('TASK ' + RN(x.robot) + ' → engel #' + x.a + ', ' + NN(x.b) + ' ucundan', 'ok');
    else if (x.kind === QA.YIELD) logT('YIELD ' + RN(x.robot) + ' güvenlik şeridine çekilir (' + RN(x.a) + ' geçecek)', 'wr');
    else if (x.kind === QA.BACKOFF) logT('BACKOFF ' + RN(x.robot) + ' dar geçitten geri çekilir', 'wr');
    else if (x.kind === QA.SYNC_REQ) logT('SYNC_REQ(QUAKE): denetim senkronu', 'ok');
    else if (x.kind === QA.STALL) logT('STALL: 30 s ilerleme yok, operatöre öneri: engel #' + x.a, 'cr');
    else if (x.kind === QA.DROP) logT('engel reddedildi (liste dolu ya da kenarda engel var)', 'cr');
  }

  /* ---------- yerleştirme ---------- */
  sim.place = function (r, n, jobs) {
    bots[r].pose = { k: 'node', n: n };
    bots[r].jobs = jobs || null;
    bots[r].ji = 0;
    if (jobs) setGoal(r, jobs[0]);
  };
  sim.placeLane = function (r, e, d, c, jobs) {
    bots[r].pose = { k: 'lane', e: e, d: d, c: c, safe: 0 };
    bots[r].jobs = jobs;
    bots[r].ji = 0;
    w.robot[r].goal = jobs[0];
    w.robot[r].route = [];
    sync();
    if (w.robot[r].from !== jobs[0]) setGoal(r, jobs[0]);
  };

  function setGoal(r, g) {
    const R = w.robot[r];
    R.goal = g;
    sync();
    plan(r);
  }
  function plan(r) {
    const R = w.robot[r];
    if (R.goal === NODE_NONE) return false;
    if (R.from === R.goal) { R.route = []; return true; }
    const rt = Q.planner_route(w, r, R.from, R.goal, null);
    R.route = rt ? rt.node.slice(1) : [];
    return !!rt;
  }

  /* ---------- hareket ---------- */
  const isYR = r => r >= 7;
  const task = r => s.task[r - 6];
  const speed = () => V0 * s.speed_pct / 100;
  const inZone = b => (b.pose.k === 'node' && b.pose.n === Q.B2) || (b.pose.k === 'lane' && ZONE_E.indexOf(b.pose.e) >= 0);
  const zoneBusy = r => bots.some((b, i) => i > 0 && i !== r && inZone(b));
  const boxFree = (n, r) => !bots.some((b, i) => i > 0 && i !== r && ((b.pose.k === 'node' && b.pose.n === n) || (b.pose.k === 'lane' && EDGES[b.pose.e].kind === EK.SPUR && EDGES[b.pose.e].b === n)));
  function laneEntryFree(e, d, r) {
    for (let i = 1; i <= 8; i++) {
      if (i === r) continue;
      const p = bots[i].pose;
      if (p.k !== 'lane' || p.e !== e || p.safe) continue;
      if (EDGES[e].kind !== EK.CORR) return false;           // dar geçit ve bağlantı: tek robot
      if (p.d === d && p.c < GAP) return false;
    }
    return true;
  }
  /* n kutusundan v'ye çıkış izni (rezervasyonun sadeleştirilmiş hâli) */
  function canExit(r, n, v) {
    const e = Q.map_edge_between(n, v);
    const E = EDGES[e], d = E.a === n ? 0 : 1;
    const T = isYR(r) ? task(r) : null;
    const mine = T && T.phase === QT.GO && T.e === e && T.d === d;
    if (w.edge_obs[e] && !mine) return false;
    if (E.kind === EK.SPUR && d === 0 && !boxFree(E.b, r)) return false;
    if (E.kind === EK.NARROW && n !== Q.B2 && zoneBusy(r)) return false;   // bölgeye dış uçtan: bölge boş olmalı
    const x = E.kind === EK.SPUR ? E.b : Q.map_lane(e, d);
    if (w.closed[x] && !inZone(bots[r])) return false;
    return laneEntryFree(e, d, r);
  }
  function exitTo(r, n, v) {
    const e = Q.map_edge_between(n, v);
    bots[r].pose = { k: 'lane', e: e, d: EDGES[e].a === n ? 0 : 1, c: 0, safe: 0 };
    w.robot[r].route.shift();
    bots[r].wait = 0;
  }

  function arrived(r) {
    const b = bots[r], R = w.robot[r], n = b.pose.n;
    if (isYR(r)) {
      const T = task(r);
      if (T.phase === QT.RACK && T.x === n) {
        const cnt = s.bin[r - 6].filter(k => k === T.rack).length;
        b.timer = 2000 * Math.max(1, cnt); b.timerKind = 'restock'; b.state = 'RAF';
        logT(RN(r) + ' RAF' + (T.rack + 1) + '\'e ' + cnt + ' malzeme koyuyor (' + 2 * cnt + ' s)');
        return;
      }
      if (n === R.home) { R.goal = NODE_NONE; b.state = 'ÜS'; return; }
      sim.call(3, r, 0, 0);
      return;
    }
    if (!b.jobs) { R.goal = NODE_NONE; b.state = 'PARK'; return; }
    const tp = NODES[n].type;
    b.timer = 1500; b.timerKind = tp === Q.NODE.DROP ? 'unload' : 'load'; b.state = tp === Q.NODE.DROP ? 'BOŞALTIYOR' : 'YÜKLÜYOR';
  }
  function onTimer(r) {
    const b = bots[r];
    if (b.timerKind === 'work') {
      const T = task(r), id = T.obs, e = T.e, narrow = EDGES[e].kind === EK.NARROW;
      logT(RN(r) + (T.kind === OBS.ITEM ? ' kaldırdı' : ' denetledi') + ': engel #' + id + ' (e' + e + ')', 'ok');
      sim.call(5, r, id, 0);
      if (narrow) { const p = b.pose; b.pose = { k: 'lane', e: p.e, d: 1 - p.d, c: laneLen(p.e) - p.c, safe: 0 }; }   // dar geçitten geri çıkar
      b.state = 'DÖNÜŞ';
      sim.call(3, r, 0, 0);
      return;
    }
    if (b.timerKind === 'restock') {
      const T = task(r);
      sim.rack[T.rack] += s.bin[r - 6].filter(k => k === T.rack).length;
      sim.call(6, r, 0, 0);
      sim.call(3, r, 0, 0);
      return;
    }
    if (b.timerKind === 'unload') sim.call(10, 0, 0, 0);       // iş bitti: ilerleme
    b.ji = (b.ji + 1) % b.jobs.length;
    b.state = 'YOLDA';
    setGoal(r, b.jobs[b.ji]);
  }

  function stepBot(r, dt) {
    const b = bots[r], R = w.robot[r], p = b.pose;
    if (b.timer > 0) { b.timer -= dt; if (b.timer <= 0) { b.timer = 0; onTimer(r); } return; }
    if (p.k === 'node') {
      if (b.transit > 0) { b.transit -= dt; return; }
      if (R.route.length === 0) {
        if (R.goal !== NODE_NONE && p.n !== R.goal) { b.retry += dt; if (b.retry >= 1000) { b.retry = 0; sync(); plan(r); } }
        return;
      }
      if (canExit(r, p.n, R.route[0])) exitTo(r, p.n, R.route[0]);
      else b.wait += dt;
      return;
    }
    const e = p.e, ll = laneLen(e), v = speed() * dt / 1000;
    if (p.safe) {
      if (s.yield_to[r]) return;                               // YR geçip engeli kaldırana kadar bekler
    }
    let lim = ll;
    const id = w.edge_obs[e];
    if (id && !p.safe && sim.obsPos[id]) {
      const oc = obsC(e, p.d, sim.obsPos[id].pos);
      if (p.c < oc) lim = Math.min(lim, oc - OBS_GAP);
    }
    for (let i = 1; i <= 8; i++) {
      const q = bots[i].pose;
      if (i !== r && q.k === 'lane' && q.e === e && q.d === p.d && !!q.safe === !!p.safe && q.c > p.c) lim = Math.min(lim, q.c - GAP);
    }
    if (p.c < lim) { p.c = Math.min(p.c + v, lim); b.blocked = 0; }
    if (id && !p.safe && sim.obsPos[id] && p.c >= lim - 0.01 && lim < ll) {
      const oc = obsC(e, p.d, sim.obsPos[id].pos);
      if (p.c >= oc - OBS_GAP - 0.01) {                         // engelin tam önünde
        const T = isYR(r) ? task(r) : null;
        if (T && T.phase === QT.GO && T.obs === id) {
          sim.call(4, r, 0, 0);
          b.timer = T.kind === OBS.ITEM ? 3000 : 4000; b.timerKind = 'work'; b.state = T.kind === OBS.ITEM ? 'CLEAR' : 'INSPECT';
          logT(RN(r) + (T.kind === OBS.ITEM ? ' CLEAR' : ' INSPECT') + ' #' + id + ' başladı', '');
          return;
        }
        if (!b.blocked) {
          b.blocked = 1;
          const res = sim.call(7, r, 0, 0);
          if (res.out.act.some(x => x.kind === QA.BACKOFF)) {
            b.pose = { k: 'lane', e: e, d: 1 - p.d, c: ll - p.c, safe: 0 };
            b.blocked = 0; b.state = 'GERİ ÇEKİLME'; b.backoffs++;
            return;
          }
          b.state = 'ENGEL ÖNÜNDE';
        }
        if (s.yield_to[r] && EDGES[e].kind === EK.CORR && sim.safeFree(e, r)) {
          p.safe = 1; b.blocked = 0; b.state = 'YOL VERİYOR';
          logT(RN(r) + ' güvenlik şeridine çekildi', 'wr');
        }
      }
      return;
    }
    if (p.c < ll - 0.01) return;
    /* durma çizgisi: kutuya giriş */
    const n = endNode(e, p.d);
    if (EDGES[e].kind === EK.SPUR && p.d === 0) {               // yuvaya vardı
      b.pose = { k: 'node', n: n }; b.wait = 0;
      if (R.route.length === 0) arrived(r);
      return;
    }
    if (R.route.length === 0) {
      if (n === R.goal) {
        if (boxFree(n, r)) { b.pose = { k: 'node', n: n }; b.wait = 0; arrived(r); } else b.wait += dt;
        return;
      }
      if (isYR(r) && task(r).phase === QT.NONE && R.goal === NODE_NONE) { sim.call(3, r, 0, 0); return; }
      b.retry += dt;
      if (b.retry >= 1000) { b.retry = 0; sync(); plan(r); }
      return;
    }
    const nx = R.route[0];
    const T = isYR(r) ? task(r) : null;
    if (boxFree(n, r) && canExit(r, n, nx) && !(w.closed[n] && !inZone(b))) {
      b.pose = { k: 'node', n: n }; b.transit = 2 * HB / Math.max(speed(), 1) * 1000; b.wait = 0;
      return;
    }
    b.wait += dt;
    if (T && T.phase === QT.GO && b.wait > Q.QC.STUCK_MS) { b.wait = 0; logT(RN(r) + ' 5 s ilerleyemedi', 'wr'); sim.call(8, r, 0, 0); }
    else if (!T && b.wait > 8000) { b.wait = 0; sync(); plan(r); }
  }
  sim.safeFree = (e, r) => !bots.some((b, i) => i > 0 && i !== r && b.pose.k === 'lane' && b.pose.e === e && b.pose.safe);

  /* ---------- değişmezler (test) ---------- */
  function invariants() {
    for (let r = 1; r <= 8; r++) {
      const p = bots[r].pose;
      if (p.k === 'lane' && !p.safe) {
        const id = w.edge_obs[p.e];
        if (id && sim.obsPos[id]) {
          const oc = obsC(p.e, p.d, sim.obsPos[id].pos);
          if (p.c > oc - OBS_GAP + 0.01 && p.c < oc + OBS_GAP) sim.inv.push(sim.t + ' ' + RN(r) + ' engelin içinden geçti');
        }
      }
      for (let i = r + 1; i <= 8; i++) {
        const q = bots[i].pose;
        if (p.k === 'node' && q.k === 'node' && p.n === q.n) sim.inv.push(sim.t + ' ' + RN(r) + ' ve ' + RN(i) + ' aynı kutuda');
      }
    }
  }

  /* ---------- bir adım (20 ms) ---------- */
  sim.step = function () {
    if (sim.done) return;
    while (sim.ev.length && sim.ev[0][0] <= sim.t) { const f = sim.ev.shift()[1]; f(sim); }
    if (sim.opClear && sim.t >= sim.opClear.t) {
      const id = sim.opClear.id;
      sim.opClear = null;
      logT('Operatör engel #' + id + '\'i kaldırdı (OBSTACLE_CLEARED, robot = 0)', 'ok');
      sim.call(5, 0, id, 0);
    }
    for (let r = 1; r <= 8; r++) stepBot(r, DT);
    if (sim.t % 100 === 0) {
      const res = sim.call(9, 0, 0, 0);
      if (res.ret) { const a = res.out.act.find(x => x.kind === QA.STALL); if (a && a.a) sim.opClear = { t: sim.t + 2000, id: a.a }; sim.stallT = sim.t; }
    }
    invariants();
    sim.t += DT;
    if (sim.t >= sc.dur) sim.done = true;
  };
  sim.lanePt = lanePt;
  sim.laneLen = laneLen;
  sim.obsC = obsC;

  sc.setup(sim);
  return sim;
}

const api = { SCEN, make, lanePt, laneLen, obsC, FN_NAME, DT, LO };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.SIM = api;
})(this);
