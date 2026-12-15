/* Depo fiziğinde deprem (PC tarafı, docs/16 modeli): M(t) profili, raf düşmeleri, engelin fiziği ve yardımcı robotun
   (YR) eli. Kararlar beyinden gelir: simülasyonda kartın JS eşi (twinBrain + a15_deprem/qc.js), kart modunda kartın
   kendisi (quake_ctrl.c, mesajlarla; pcbrain.js). Bu modül yalnız dünyanın fiziğidir:
     - deprem: product.c iq_step ile aynı yamuk M(t) ve aynı seviye eşikleri (simülasyonda seviye olaylarını da üretir);
     - düşme: saniyede bir, raf başına p(M) = 0,15 × sınır((M − 5,5) / 1,5); M ≥ 6,5'te Z1 / Z2'de hasar
       0,25 × sınır((M − 6,5) / 0,5). Malzeme rafın dört yanındaki yollardan birine (14 yolun hepsi; tut_map.js), robotun 14 px yakınına değil;
     - engel: önündeki robot 9 px önünde durur, geçmez, bir kez BLOCKED_AHEAD bildirir; güvenlik şeridine çekilmiş
       robot engelin yanında bekler;
     - YR: kendi engelinin önünde CLEAR 3 s / INSPECT 4 s çalışır, OBSTACLE_CLEARED bildirir; raf kavşağında malzeme
       başına 2 s koyar, RESTOCKED bildirir, raf stoğu geri dolar.
   phys.js kancaları: limit (şeritte gidilebilecek en uzak nokta), atLimit, busy (çalışma süresi), arrive, step. */
(function (root) {
'use strict';
const node = typeof module !== 'undefined' && module.exports;
const D = node ? require('./depot.js') : root.DEPOT;
const { NODE_NONE, NODES, EDGES, EK, RACKS, HB, YR_FIRST } = D;

const OBS_GAP = 9;              // px: engelin önünde durma payı (A-15 sim.js, docs/16)
const NEAR = 14;                // px: düşme noktası robota bu kadar yakın olmaz
const CLEAR_S = 3.0;            // s: malzeme kaldırma (docs/11 5)
const INSPECT_S = 4.0;          // s: hasar denetimi
const RESTOCK_S = 2.0;          // s: rafa malzeme başına
const WINCH_S = 4.0;            // s: kurtarıcı takılı robotu vinçle şeridinden çekip platformuna alır (K-24)
const DROP_S = 2.0;             // s: kurtarıcı robotu park kavşağında yuva bağlantısına bırakır
const STOCK = 8;                // raf başına kutu (sahne: STOK s/8)
const OBS_MAX = 8;              // aynı anda en çok engel (QC_OBS_MAX)
const QE = { LEVEL_UP: 2, LEVEL_DOWN: 3, END: 4 };
const OBS = { ITEM: 0, DAMAGE: 1 };
const QT = { NONE: 0, GO: 1, WORK: 2, RACK: 3, TOW: 4, DROP: 5 };
const PUR = { CLEAR: 4, RESTOCK: 5, INSPECT: 6, RETURN_BASE: 7, DETOUR: 8, BACKOFF: 9, RESCUE: 10 };
const clamp01 = x => Math.min(1, Math.max(0, x));
const pFall = M => clamp01((M - 5.5) / 1.5) * 0.15;
const pDamage = M => clamp01((M - 6.5) / 0.5) * 0.25;
const laneLen = e => EDGES[e].len - 2 * HB;
const obsC = (e, d, pos) => (d === 0 ? pos : 1 - pos) * EDGES[e].len - HB;          // engel noktası, d yönlü şerit koordinatında
const edgeName = e => NODES[EDGES[e].a].name + '–' + NODES[EDGES[e].b].name;
const RN = r => (r >= YR_FIRST ? 'YR' + (r - 6) : 'R' + r);
const RAF_ABL = ["RAF1'den", "RAF2'den", "RAF3'ten", "RAF4'ten"];         // ayrılma hâli (bir, iki, üç, dört)
const RAF_DAT = ["RAF1'e", "RAF2'ye", "RAF3'e", "RAF4'e"];                  // yönelme hâli

/* product.c iq_step ile aynı tamsayı yamuk: süre/3 yükselir, süre/3 tepede, süre/3 iner (m10 = M × 10). */
function profile(peak10, durMs, t) {
  if (t < 0 || t >= durMs) return 0;
  const third = Math.floor(durMs / 3);
  if (t < third) return Math.floor(peak10 * t / third);
  if (t < durMs - third) return peak10;
  return Math.floor(peak10 * (durMs - t) / third);
}

function attach(sim, brain, opts) {
  opts = opts || {};
  let seed = opts.seed || 1;
  const rng = opts.rng || (() => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; });
  const say = opts.event || (() => {});
  const q = {
    M: 0, m10: 0, level: 0, quake: null, auto: opts.auto !== false, remote: !!opts.remote, suggest: 0,   // suggest: STALL önerisi (engel kimliği)
    stock: [STOCK, STOCK, STOCK, STOCK], obs: [], bin: {}, trace: [], done: [],      // done: kaldırılan engeller {t, e, kind, by}
    stats: { quakes: 0, falls: 0, damages: 0, rejected: 0, cleared: 0, byOperator: 0, restocked: 0, blocked: 0, waitSafe: 0, yields: 0,
             backoffs: 0, detours: 0, passed: 0, stalls: 0, lifted: 0, dropped: 0 }
  };
  for (let r = YR_FIRST; r <= D.W_ROBOTS; r++) q.bin[r] = [];
  let fallAcc = 0;
  const ms = () => Math.round(sim.t * 1000);
  const apply = acts => { if (acts && acts.length) sim.handle({ dp: [], dl: [], qc: acts }); };
  const obsOn = e => q.obs.find(o => o.e === e) || null;
  q.obsOn = obsOn;

  /* ---------- deprem ---------- */
  /* Yapay deprem: simülasyonda seviye olaylarını da üretir (kartta bunu iq_step yapar, PC yalnız M'yi izler). */
  q.start = function (peak10, durMs) {
    q.quake = { peak: peak10, dur: durMs, t0: ms(), level: 0 };
    q.stats.quakes++;
    fallAcc = 0;
    say(0, 'Deprem başladı: tepe M ' + (peak10 / 10).toFixed(1).replace('.', ',') + ', ' + Math.round(durMs / 1000) + ' s', 'quake');
  };
  function levelEvent(ev, level) {
    q.quake.level = level;
    q.level = level;
    q.trace.push({ t: ms(), ev: ev, level: level });
    note(ev, level);
    if (!q.remote) apply(brain.qLevel(ev, level, ms()));
  }
  function note(ev, level) {
    if (ev === QE.LEVEL_UP && level === 1) say(0, 'Deprem L1: hız %60\'a iniyor', 'quake');
    else if (ev === QE.LEVEL_UP && level === 2) say(0, 'Deprem L2: hız %30, dar geçitler (Z1, B2, Z2) kapandı, raflardan kutu düşebilir', 'quake');
    else if (ev === QE.LEVEL_DOWN) say(0, 'Deprem L1\'e indi: dar geçitler açıldı, hız %60', 'quake');
    else if (ev === QE.END) say(0, 'Deprem bitti: hız %100, kart denetim senkronu istiyor', 'quake');
  }
  /* Kart modu: kartın QUAKE çerçevesi (seviye kartın kararı). */
  q.onQuake = function (ev, level, m10) {
    if (ev === 1 || ev === 5) return;                                  // ONSET / FULL_DONE: seviye değişmez
    q.level = level;
    if (!q.quake) q.m10 = m10;
    q.trace.push({ t: ms(), ev: ev, level: level, m10: m10 });
    note(ev, level);
  };
  /* Kart modu, gerçek IMU depremi: 20 Hz SEIS özeti (yapay deprem sürerken M profilden). */
  q.onSeis = function (level, m10) {
    if (!q.quake) { q.m10 = m10; q.M = m10 / 10; }
  };

  /* ---------- düşme ---------- */
  function freePos(e) {
    for (let k = 0; k < 6; k++) {
      const pos = 0.3 + 0.4 * rng();
      let near = false;
      for (let r = 1; r <= D.W_ROBOTS; r++) {
        const p = sim.bots[r].pose;
        if (!sim.bots[r].active || p.k !== 'lane' || p.e !== e) continue;
        if (Math.abs(p.c - obsC(e, p.d, pos)) < NEAR) near = true;
      }
      if (!near) return pos;
    }
    return -1;
  }
  /* Engel düşer (rastgele model ya da senaryo): kart / JS eşi kimlik verir; reddedilirse fiziksel engel de kalkar. */
  q.drop = function (e, kind, rack, pos) {
    if (q.obs.length >= OBS_MAX || obsOn(e) || EDGES[e].kind === EK.SPUR) return null;
    if (kind === OBS.ITEM && q.stock[rack] <= 0) return null;
    if (pos === undefined) pos = freePos(e);
    if (pos < 0) return null;
    const o = { id: 0, e: e, kind: kind, rack: rack, pos: pos, t: sim.t, by: 0, seed: Math.floor(rng() * 1e6) };
    q.obs.push(o);
    if (kind === OBS.ITEM) { q.stock[rack]--; q.stats.falls++; } else q.stats.damages++;
    say(0, kind === OBS.ITEM ? RAF_ABL[rack] + ' kutu düştü: ' + edgeName(e) + ' yolu kapandı' : (e === D.Z1 ? 'Z1' : 'Z2') + '\'de zemin hasarı: deprem bitince denetlenecek', 'fall');
    apply(brain.qSeen(e, kind, rack, ms(), (id, kod) => {   // kimliği kart verir (ACK info), JS eşi aynı anda
      if (id) { o.id = id; return; }
      if (kod === 'NOT_READY') {                    // kart senkronda / SAFE'te: öneri işlenmedi, engel kimliksiz kalır (13.12.2026)
        brain.reannounceMissing = true;             // kart READY'ye dönünce (SPEED) yeniden bildirilir
        say(0, 'Kart şu an senkronda: ' + edgeName(e) + ' engeli READY\'de yeniden bildirilecek', 'wr');
        return;
      }
      q.stats.rejected++;
      q.obs.splice(q.obs.indexOf(o), 1);
      if (kind === OBS.ITEM) q.stock[rack]++;
      say(0, 'Kart engeli reddetti (' + edgeName(e) + '): fiziksel engel geri alındı', 'cr');
    }, pos));
    return o;
  };
  function falls() {
    RACKS.forEach((rk, i) => {
      if (q.stock[i] > 0 && rng() < pFall(q.M)) {
        const free = rk.fall.filter(e => !obsOn(e));
        if (free.length) q.drop(free[Math.floor(rng() * free.length)], OBS.ITEM, i);
      }
    });
    if (q.M >= 6.5) [D.Z1, D.Z2].forEach(e => { if (rng() < pDamage(q.M)) q.drop(e, OBS.DAMAGE, e === D.Z1 ? 0 : 2); });
  }

  /* ---------- fizik kancaları (phys.js) ---------- */
  /* Şeritte gidilebilecek en uzak nokta: önde engel varsa 9 px önü. Engeli geçmiş robot (c > nokta − pay) etkilenmez. */
  q.limit = function (b, L) {
    const p = b.pose;
    if (p.k !== 'lane') return L;
    const o = obsOn(p.e);
    if (!o) { b.qBlocked = 0; return L; }
    const lim = obsC(p.e, p.d, o.pos) - OBS_GAP;
    return p.c > lim + 0.01 ? L : Math.max(0, lim);
  };
  /* Robot engelin önüne vardı: görevli YR çalışmaya başlar; diğerleri bir kez BLOCKED_AHEAD bildirir. */
  q.atLimit = function (b) {
    const p = b.pose, o = obsOn(p.e);
    if (!o || !o.id || b.qWork > 0) return;
    const T = b.r >= YR_FIRST && !p.safe ? brain.qTask(b.r) : null;
    if (T && T.phase === QT.GO && T.e === o.e) {
      b.qWork = o.kind === OBS.ITEM ? CLEAR_S : INSPECT_S;
      b.qWorkMax = b.qWork;
      o.by = b.r;
      apply(brain.qBlocked(b.r, ms(), o.e, o.id, OBS_GAP));           // kart: qc_yr_at_obstacle (görev WORK)
      say(b.r, RN(b.r) + (o.kind === OBS.ITEM ? ' kutuyu kaldırıyor (' : ' hasarı denetliyor (') + edgeName(o.e) + ', ' +
          (o.kind === OBS.ITEM ? CLEAR_S : INSPECT_S) + ' s)', 'yr');
      return;
    }
    if (b.qBlocked === o.id) return;
    b.qBlocked = o.id;
    if (p.safe) {                                                     // YR'ye yol vermiş: engelin yanında bekler, kart olayı yok
      q.stats.waitSafe++;
      say(b.r, RN(b.r) + ' güvenlik şeridinde, engelin yanında bekliyor (' + edgeName(o.e) + ')', 'block');
      return;
    }
    q.stats.blocked++;
    say(b.r, RN(b.r) + ' ' + (o.kind === OBS.ITEM ? 'kutunun' : 'hasarın') + ' önünde durdu (' + edgeName(o.e) + ')', 'block');
    apply(brain.qBlocked(b.r, ms(), o.e, o.id, OBS_GAP));             // dar geçitte kart BACKOFF ROUTE'u gönderir
  };
  /* YR çalışıyor / rafa koyuyor: robot yerinden kıpırdamaz. */
  q.busy = function (b, dt) {
    if (b.qWinch > 0) {
      b.qWinch -= dt;
      const vb = sim.bots[b.qVictim];
      if (vb.qTow && vb.pose.k === 'lane') vb.pose.c = Math.max(0, vb.qTow.c0 * Math.max(0, b.qWinch) / b.qWinchMax);
      if (b.qWinch <= 0) finishWinch(b);
      return true;
    }
    if (b.qDrop > 0) {
      b.qDrop -= dt;
      if (b.qDrop <= 0) finishDrop(b);
      return true;
    }
    if (b.qWork > 0) {
      b.qWork -= dt;
      if (b.qWork <= 0) finishWork(b);
      return true;
    }
    if (b.qStock > 0) {
      b.qStock -= dt;
      if (b.qStock <= 0) finishRestock(b);
      return true;
    }
    return false;
  };
  function finishWork(b) {
    b.qWork = 0;
    const o = obsOn(b.pose.e);
    if (!o) return;                                                   // operatör ya da başka YR kaldırdı
    q.obs.splice(q.obs.indexOf(o), 1);
    if (o.kind === OBS.ITEM) q.bin[b.r].push(o.rack);
    q.stats.cleared++;
    q.done.push({ t: ms(), e: o.e, kind: o.kind, by: b.r, id: o.id });
    say(b.r, RN(b.r) + (o.kind === OBS.ITEM ? ' kutuyu kaldırdı: ' : ' hasarı denetledi: ') + edgeName(o.e) + ' açıldı', 'clear');
    apply(brain.qCleared(b.r, o.id, o.e, ms()));
  }
  /* ---------- K-24 kurtarma: vinç noktasında çek, park kavşağında bırak ---------- */
  function rescueArrive(b, T) {
    const n = b.pose.n, v = T.rescue, vb = sim.bots[v];
    if ((T.phase === QT.GO || T.phase === QT.WORK) && n === T.x && !b.qWinch) {
      b.qWinch = WINCH_S;
      b.qWinchMax = WINCH_S;
      b.qVictim = v;
      vb.qTow = { c0: vb.pose.k === 'lane' ? vb.pose.c : 0 };    // vinç robotu şeridinde geri çeker (çizim)
      say(b.r, RN(b.r) + ', ' + RN(v) + "'" + (v === 2 || v === 6 ? 'yi' : (v === 3 || v === 4 ? 'ü' : 'i')) + ' vinçle şeridinden çekiyor (' + WINCH_S + ' s)', 'yr');
      return true;
    }
    if ((T.phase === QT.TOW || T.phase === QT.DROP) && T.x !== NODE_NONE && n === T.x && !b.qDrop && vb.carried === b.r) {
      b.qDrop = DROP_S;
      b.qDropMax = DROP_S;
      b.qVictim = v;
      say(b.r, RN(b.r) + ', ' + RN(v) + ' ile ' + NODES[n].name + ' kavşağında: park bağlantısına bırakıyor (' + DROP_S + ' s)', 'yr');
      return true;
    }
    return false;
  }
  function finishWinch(b) {
    b.qWinch = 0;
    const v = b.qVictim, vb = sim.bots[v];
    vb.qTow = null;
    vb.carried = b.r;                          // platformda: fizik onu taşır, SENSOR'ü susar (kartta yeri biliniyor)
    vb.mute = true;
    vb.queue = [];
    vb.wait = '';
    vb.pose = { k: 'node', n: b.pose.n };
    q.stats.lifted++;
    say(b.r, RN(b.r) + ' ' + RN(v) + "'" + (v === 2 || v === 6 ? 'yi' : (v === 3 || v === 4 ? 'ü' : 'i')) + ' platformuna aldı; ' +
        (vb.hold ? 'yol açıldı' : 'kilitlenme çözüldü') + ', en yakın boş parka taşıyor', 'clear');
    apply(brain.qLifted(b.r, v, ms()));
  }
  function finishDrop(b) {
    b.qDrop = 0;
    const v = b.qVictim, vb = sim.bots[v], J = b.pose.n;
    apply(brain.qDropped(b.r, v, ms()));       // önce görev biter (kartta da olay sırası bu)
    vb.carried = 0;
    vb.pose = { k: 'node', n: J };
    const g = brain.grant(v, sim.t);           // park GRANT'ı (kartta platformdayken geldi; JS eşinde şimdi)
    if (g.ok) { vb.queue = g.need.slice(); vb.gen = g.gen; }
    const P = vb.queue[0], e = P !== undefined ? D.map_edge_between(J, P) : -1;
    if (e >= 0 && EDGES[e].kind === EK.SPUR) {
      const r = brain.enter(v, ++vb.seq, 1, P, J, vb.gen);       // ENTER_LANE: yuva bağlantısı (kaynak yuvanın kendisi)
      if (r === 0) { vb.queue.shift(); vb.pose = { k: 'spur', e: e, c: 0, toSlot: true, slot: P, m: J }; }
    }
    if (vb.hold || vb.faults) vb.push = true;  // STOP'taki (K-26) ya da arızalı (A7) robot: YR onu yuvaya iter, durur kalır
    vb.mute = false;
    q.stats.dropped++;
    say(b.r, RN(v) + ' ' + (P !== undefined ? NODES[P].name + ' parkına bırakıldı' : 'bırakıldı') + '; ' + RN(b.r) + ' görevi bitti', 'clear');
  }

  /* Raf kavşağına varış: kutudaki o rafın malzemeleri yerine konur. */
  q.arrive = function (b) {
    if (b.r < YR_FIRST || b.qStock > 0 || b.pose.k !== 'node') return false;
    const n = b.pose.n, T = brain.qTask(b.r);
    if (T.rescue) return rescueArrive(b, T);
    if (T.phase !== QT.RACK || T.x !== n) return false;
    const k = RACKS.findIndex(rk => rk.restock === n);
    const cnt = q.bin[b.r].filter(x => x === k).length;
    b.qStock = RESTOCK_S * Math.max(1, cnt);
    b.qStockMax = b.qStock;
    b.qRack = k;
    say(b.r, RN(b.r) + ' ' + RAF_DAT[k] + ' ' + cnt + ' kutu koyuyor (' + b.qStock + ' s)', 'yr');
    return true;
  };
  function finishRestock(b) {
    b.qStock = 0;
    const k = b.qRack, cnt = q.bin[b.r].filter(x => x === k).length;
    q.bin[b.r] = q.bin[b.r].filter(x => x !== k);
    q.stock[k] = Math.min(STOCK, q.stock[k] + cnt);
    q.stats.restocked += cnt;
    say(b.r, 'RAF' + (k + 1) + ' dolduruldu (' + q.stock[k] + '/' + STOCK + ')', 'stock');
    apply(brain.qRestocked(b.r, ms(), k));
  }
  /* Beyin bir ROUTE kararı verdi (kart mesajı ya da JS eşi): olay satırı. */
  q.route = function (r, pur) {
    if (pur === PUR.DETOUR && r < YR_FIRST) { q.stats.detours++; say(r, RN(r) + ' başka yoldan gidiyor (kapalı yol)', 'detour'); }
    else if (pur === PUR.BACKOFF) { q.stats.backoffs++; say(r, RN(r) + ' dar geçitten geri çekiliyor', 'detour'); }
    else if (pur === PUR.CLEAR || pur === PUR.INSPECT) {
      const T = brain.qTask(r);
      say(r, RN(r) + (pur === PUR.CLEAR ? ' kutuyu kaldırmaya gidiyor' : ' hasarı denetlemeye gidiyor') + (T.e !== undefined && T.e < EDGES.length ? ' (' + edgeName(T.e) + ', ' + NODES[T.x].name + ' ucundan)' : ''), 'yr');
    } else if (pur === PUR.RESTOCK) {
      const T = brain.qTask(r), k = RACKS.findIndex(rk => rk.restock === T.x);
      say(r, RN(r) + ' kutuları ' + RAF_DAT[k] + ' götürüyor', 'yr');
    } else if (pur === PUR.RETURN_BASE) say(r, RN(r) + ' üssüne dönüyor', 'yr');
    else if (pur === PUR.RESCUE) {
      const T = brain.qTask(r);
      if (T.rescue && (T.phase === QT.GO || T.phase === QT.WORK)) say(r, RN(r) + (sim.bots[T.rescue].hold ? " STOP'taki " : ' kilitlenmede takılan ') + RN(T.rescue) +
        ' için yola çıktı (vinç noktası ' + NODES[T.x].name + ')', 'yr');
      else if (T.rescue && T.x !== NODE_NONE) say(r, RN(r) + ', ' + RN(T.rescue) + ' platformunda ' + NODES[T.x].name + ' kavşağına gidiyor', 'yr');
    }
  };
  q.yielded = function (r, yr) { q.stats.yields++; say(r, RN(r) + ', ' + (yr ? RN(yr) + (yr === 7 ? '\'e' : '\'ye') : 'YR\'ye') + ' yol verdi (güvenlik şeridine çekildi)', 'yield'); };
  q.stall = function (id) { q.stats.stalls++; q.suggest = id; say(0, 'Kart 30 s ilerleme görmedi: engel #' + id + ' operatöre önerildi (STALL)', 'cr'); };
  /* Operatör engeli elle kaldırır (OBSTACLE_CLEARED, robot 0). */
  q.operatorClear = function (o) {
    if (!o || !o.id || q.obs.indexOf(o) < 0) return;
    q.obs.splice(q.obs.indexOf(o), 1);
    q.stats.byOperator++;
    if (o.id === q.suggest) q.suggest = 0;
    q.done.push({ t: ms(), e: o.e, kind: o.kind, by: 0, id: o.id });
    if (o.kind === OBS.ITEM) q.stock[o.rack] = Math.min(STOCK, q.stock[o.rack] + 1);
    say(0, 'Operatör ' + edgeName(o.e) + ' engelini kaldırdı', 'clear');
    apply(brain.qCleared(0, o.id, o.e, ms()));
  };
  /* Kart yeniden başladı (BOOT senkronu): kartın engel listesi boş; bilinen engeller OBSTACLE_SEEN ile yeniden bildirilir
     (WORLD_SYNC OBSTACLES yalnız kartın kimliğini bildiği engeller içindir, docs/08 2.3). */
  q.reannounce = function () {
    q.obs.forEach(o => {
      o.id = 0;
      apply(brain.qSeen(o.e, o.kind, o.rack, ms(), id => { o.id = id; }, o.pos));
    });
  };
  /* Kart senkronda / SAFE'teyken NOT_READY almış engeller (kimliği 0): kart READY'ye dönünce yeniden bildirilir; yine NOT_READY
     alırsa bir sonraki READY'yi bekler (13.12.2026). */
  q.reannounceMissing = function () {
    q.obs.forEach(o => {
      if (o.id) return;
      apply(brain.qSeen(o.e, o.kind, o.rack, ms(), (id, kod) => {
        if (id) o.id = id;
        else if (kod === 'NOT_READY') brain.reannounceMissing = true;
      }, o.pos));
    });
  };

  /* ---------- adım (her fizik adımı, 20 ms) ---------- */
  q.step = function () {
    const Q = q.quake;
    if (Q) {
      const t = ms() - Q.t0;
      q.m10 = profile(Q.peak, Q.dur, t);
      q.M = q.m10 / 10;
      if (!q.remote) {
        /* product.c iq_step ile aynı eşikler: L2 ≥ 5,5; L1 ≥ 3,5; ikinci yarıda L2→L1 < 4,5, bitiş < 2,5 */
        if (Q.level < 2 && q.m10 >= 55) levelEvent(QE.LEVEL_UP, 2);
        else if (Q.level < 1 && q.m10 >= 35) levelEvent(QE.LEVEL_UP, 1);
        else if (Q.level === 2 && q.m10 < 45 && 2 * t > Q.dur) levelEvent(QE.LEVEL_DOWN, 1);
        else if (2 * t > Q.dur && q.m10 < 25) { if (Q.level !== 0) levelEvent(QE.END, 0); q.quake = null; }
      } else if (t >= Q.dur) q.quake = null;
      if (!q.quake) { q.m10 = 0; q.M = 0; }                         // deprem bitti: gösterge sıfır (gerçek IMU'da SEIS günceller)
    }
    if (q.auto && q.M >= 5.5) {
      fallAcc += sim.dt || 0.02;
      if (fallAcc >= 1) { fallAcc -= 1; falls(); }
    } else fallAcc = 0;
    for (let r = 1; r <= D.W_ROBOTS; r++) {                          // engelin içinden geçen robot: olmamalı (test ölçütü)
      const b = sim.bots[r], p = b.pose;
      if (!b.active || p.k !== 'lane' || p.safe) continue;
      const o = obsOn(p.e);
      if (o && Math.abs(p.c - obsC(p.e, p.d, o.pos)) < OBS_GAP - 0.5) { q.stats.passed++; }
    }
  };
  /* Çizim için engel noktası (yolun ekseni). */
  q.obsPt = o => { const E = EDGES[o.e], A = NODES[E.a], B = NODES[E.b], f = (HB + obsC(o.e, 0, o.pos)) / E.len; return [A.x + (B.x - A.x) * f, A.y + (B.y - A.y) * f]; };
  q.yrTask = r => brain.qTask(r);
  return q;
}

const api = { attach, profile, pFall, pDamage, obsC, OBS_GAP, CLEAR_S, INSPECT_S, RESTOCK_S, STOCK, QE, OBS, QT, PUR };
if (node) module.exports = api;
else root.QPHYS = api;
})(this);
