
/* ===================== 4 · Depo + LCD (şerit modeli: yön başına bir araç şeridi + orta güvenlik şeridi) ===================== */
const DEPO = (function () {
  const LW = 480;
  const LH = 272;
  const MAPY = 22;
  const SPEED = 32;                 // px/s (canlandırma hızı)
  const NR = MAP.NR;
  const LR = MAP.LR;
  const NROB = 8;                   // 1..6 taşıyıcı, 7 YR1 (BK1), 8 YR2 (BK2)
  const HOLD_S = 1.0;               // kilitlenme için güvenlik şeridine çekilen robot en az 1 s orada kalır
  const STALL_S = 30;               // engel varken bu kadar ilerleme yoksa operatör çağrılır (A-15)
  const ZONE = [LR(12, 0), LR(13, 0), MAP.B2];   // Z1–B2–Z2 dar bölgesi: L2'de yeni girişe kapanır
  const isNarrow = x => x === LR(12, 0) || x === LR(13, 0);
  const isYR = r => r.id >= 7;
  const rname = i => (i >= 7 ? 'YR' + (i - 6) : 'R' + i);
  const laneEdge = x => Math.floor((x - 21) / 3);
  const laneK = x => (x - 21) % 3;
  const cv = $('lcd');
  let ctx = null;
  function fit() {
    const w = cv.clientWidth || 960;
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const s = w / LW * dpr;
    cv.width = Math.round(LW * s);
    cv.height = Math.round(LH * s);
    ctx = cv.getContext('2d');
    ctx.setTransform(s, 0, 0, s, 0, 0);
  }
  let W = null;
  let running = true;
  let hoverR = 0;
  const logBox = $('d-log');
  function logT(msg, cls) {
    logLine(logBox, '<b>' + fmt(W.t, 1) + ' s</b> ' + (cls ? '<span class="' + cls + '">' + msg + '</span>' : msg), 300);
  }
  function ticker(msg) { W.ticker = fmtClock(W.t) + ' ' + msg; }
  function fmtClock(t) {
    const m = Math.floor(t / 60);
    const s = t - m * 60;
    return String(m).padStart(2, '0') + ':' + s.toFixed(3).padStart(6, '0');
  }
  const prevent = () => $('d-prevent').checked;

  function newWorld(opt) {
    const w = {
      t: 0, rng: mulberry32(opt.seed || 7), rs: new Array(NR).fill('FREE'), ro: new Array(NR).fill(0), rcl: new Array(NR).fill(false), eobs: new Array(MAP.edges.length).fill(0),
      robots: [null], jobs: [], jobSeq: 1, obst: [], obsSeq: 1, yrTasks: [], level: 0, mHist: [], Mvis: 0, speedF: 1, quake: null,
      stats: { done: 0, deadlocks: 0, unresolved: 0, stalls: 0, detours: 0, pulls: 0, backoffs: 0, yields: 0, viol: 0, obsTotal: 0, cleared: 0, grants: 0 }, dlSeen: {}, progT: 0,
      parkClaim: {}, ticker: '', jobT: 0.5, dlT: 0, dpT: 0, bucketAcc: 0, fallAcc: 0, seis: new Array(128).fill(0), seisAcc: 0,
      demo: !!opt.demo, act: { cmd: 0, tx: 0 }, q: { cmd: 0, sens: 0, tx: 0 }, hwm: { cmd: 0, sens: 0, tx: 0 }, violMsg: {}, saved: null,
    };
    for (let i = 1; i <= NROB; i++) {
      const home = i <= 6 ? MAP.PARKS[i - 1] : MAP.BASES[i - 7];
      w.robots[i] = {
        id: i, carrier: i <= 6, state: i <= 6 ? 'PARKED' : 'BASE', pose: { k: 'node', n: home }, move: null, path: [], goal: home,
        job: null, loaded: false, timer: 0, hold: 0, noRouteT: 0, resume: false, resumeT: 0, waitT: 0, waitOwner: 0, waitReason: '', waitNeed: null, lastReplan: -9,
        park: i <= 6 ? home : -1, base: i <= 6 ? -1 : home, cut: false, cutT: -1, unknown: false, task: null, tabu: null, bin: [], noRoute: false, retryT: 0,
        blockedAhead: false, pulled: null, yieldTo: 0,
      };
      w.rs[home] = 'OCCUPIED';
      w.ro[home] = i;
      if (i <= 6) { w.parkClaim[home] = i; }
    }
    return w;
  }
  /* ---------- Konum ---------- */
  const ctr = n => [MAP.nodes[n].x, MAP.nodes[n].y];
  const isSlot = n => MAP.nodes[n].type === 'park' || MAP.nodes[n].type === 'base';
  const poseRes = p => (p.k === 'node' ? p.n : (p.k === 'lane' ? MAP.LX(p.e, p.d) : LR(p.e, 2)));
  const laneOff = (e, safe) => (safe || MAP.edges[e].narrow ? 0 : MAP.LO);   // dar geçitte tek şerit eksende
  const posePt = p => (p.k === 'node' ? ctr(p.n) : MAP.lanePt(p.e, p.d, p.c, laneOff(p.e, p.k === 'safe')));
  // Karar düğümü: robotun bir sonraki kararını verdiği kavşak (şeritteyse şeridin sonundaki kutu).
  function declOf(p) {
    if (p.k === 'node') { return p.n; }
    const E = MAP.edges[p.e];
    return p.d === 0 ? E.b : E.a;
  }
  const routeFrom = r => declOf(r.move ? r.move.end : r.pose);
  function posOf(r) {
    const m = r.move;
    if (!m) { return posePt(r.pose); }
    const g = m.segs[m.i];
    const f = g.len > 0 ? clamp((m.s - g.s0) / g.len, 0, 1) : 1;
    return [g.a[0] + (g.b[0] - g.a[0]) * f, g.a[1] + (g.b[1] - g.a[1]) * f];
  }
  // Durma çizgisi: araç şeridinin ya da güvenlik şeridinin kavşağa değdiği uç (güvenlik şeridi de kavşağa açılır).
  const atStopLine = r => !r.move && r.pose.k !== 'node' && r.pose.c >= MAP.edges[r.pose.e].ll - 0.01;
  // Robotun duruyorken atacağı bir adım var mı: rotası ya da durma çizgisindeki hedef kutusu.
  const hasStep = r => r.path.length > 0 || (atStopLine(r) && r.goal === declOf(r.pose));
  const holdOf = r => (r.move ? r.move.segs[r.move.i].hold : [poseRes(r.pose)]);
  /* ---------- A-08: planlayıcı (yönlü şeritler üzerinde Dijkstra) ---------- */
  function passable(r, x) {
    if (W.rcl[x] && W.ro[x] !== r.id) { return false; }
    if (W.rs[x] === 'UNCERTAIN' && W.ro[x] !== r.id) { return false; }
    return true;
  }
  /* maliyet = uzunluk × (1 + 2·dolu şerit + 1·ayrılmış şerit + 1·dolu kutu + 1·hedef olmayan yükleme/teslim) */
  function plan(r, from, to, exRes) {
    if (to < 0) { return null; }
    const res = dijkstra(from, to, (e, u, v) => {
      const E = MAP.edges[e];
      if (!E.corr) {
        // Park/üs bağlantısı yalnız uç yuvasıysa; üs yalnız kendi YR'sine, park yalnız taşıyıcıya.
        const slot = E.b;
        if (slot !== from && slot !== to) { return null; }
        if (MAP.nodes[slot].type === 'base' && r.base !== slot) { return null; }
        if (MAP.nodes[slot].type === 'park' && !r.carrier) { return null; }
        if (exRes && exRes.includes(v)) { return null; }
        return E.len;
      }
      const x = MAP.LX(e, E.a === u ? 0 : 1);
      if (W.eobs[e]) { return null; }                                   // engel yolu keser (iki araç şeridi)
      if (exRes && (exRes.includes(x) || exRes.includes(v))) { return null; }
      if (!passable(r, x) || !passable(r, v)) { return null; }
      const other = y => W.ro[y] !== 0 && W.ro[y] !== r.id;
      let k = 1;
      if (other(x)) { k += W.rs[x] === 'OCCUPIED' ? 2 : 1; }
      if (other(v)) { k += 1; }
      const tp = MAP.nodes[v].type;
      if ((tp === 'load' || tp === 'drop') && v !== to) { k += 1; }
      return E.len * k;
    });
    return res ? res.path : null;
  }
  function pathLen(p) {
    let s = 0;
    for (let i = 1; i < p.length; i++) { s += MAP.edges[MAP.edgeBetween(p[i - 1], p[i])].len; }
    return s;
  }
  function goTo(r, goal, state, exRes) {
    r.goal = goal;
    r.state = state;
    const from = routeFrom(r);
    const p = from === goal ? [from] : plan(r, from, goal, exRes);
    if (!p) { r.path = []; r.noRoute = true; r.retryT = 0; return false; }
    r.noRoute = false;
    r.noRouteT = 0;
    r.path = p.slice(1);
    r.lastReplan = W.t;
    return true;
  }
  // YR görev rotası: engel kenarının yaklaşma ucu X'e kadar plan + son adım X → Y (engelli şerit, yalnız görevli YR'ye açık).
  function yrRoute(r, exRes) {
    const T = r.task;
    const from = routeFrom(r);
    const p = from === T.X ? [T.X] : plan(r, from, T.X, exRes);
    if (!p) { r.path = []; r.noRoute = true; r.retryT = 0; return false; }
    r.noRoute = false;
    r.path = p.slice(1).concat([T.Y]);
    r.lastReplan = W.t;
    return true;
  }
  function replan(r, exRes) {
    if (isYR(r) && r.task && r.task.phase === 'go') { return yrRoute(r, exRes); }
    if (r.goal < 0) { return false; }
    return goTo(r, r.goal, r.state, exRes);
  }
  function pathUses(r, e) {
    const seq = [routeFrom(r)].concat(r.path);
    for (let i = 1; i < seq.length; i++) { if (MAP.edgeBetween(seq[i - 1], seq[i]) === e) { return true; } }
    return false;
  }
  /* ---------- A-06: rezervasyon (şerit modeli) ----------
     Durma çizgisinde (araç ya da güvenlik şeridi) {kavşak, çıkış şeridi} atomik; kutudan {çıkış}; yuvadan {kavşak, çıkış}.
     Dar bölge (Z1–B2–Z2): önleme açıkken bölgeye giren robot bütün zinciri ve bölgeden sonraki çıkış şeridini birlikte alır,
     bölgenin içinde hiç beklemez. Önleme kapalıyken zincir parça parça alınır; robotlar B2'de karşılaşabilir (AT-04). */
  function hopRes(u, v) {
    const e = MAP.edgeBetween(u, v);
    const E = MAP.edges[e];
    if (E.corr) { return MAP.LX(e, E.a === u ? 0 : 1); }
    return E.b === v ? v : null;    // bağlantı yuvanın parçası
  }
  // D kutusundan path boyunca: çıkış kaynağı; dar şeride giriliyorsa (önleme açık) bölge bitene kadar kutu + şerit eklenir.
  function chain(D, path, withBox) {
    const need = withBox ? [D] : [];
    let cur = D;
    for (let i = 0; i < path.length; i++) {
      const X = hopRes(cur, path[i]);
      need.push(X);
      if (X === null || !(prevent() && isNarrow(X))) { break; }
      need.push(path[i]);
      cur = path[i];
    }
    return need;
  }
  function needOf(r, path) {
    const p = r.pose;
    const D = declOf(p);
    if (p.k !== 'node') { return chain(D, path, true); }
    if (isSlot(D)) { return path.length > 1 ? chain(path[0], path.slice(1), true) : [path[0]]; }
    return chain(D, path, false);
  }
  // Araç şeridi engelli mi: düşen malzeme iki araç şeridini de keser; güvenlik şeridine çekilmeye izin vardır.
  const laneBlocked = x => x >= 21 && laneK(x) !== 2 && W.eobs[laneEdge(x)] !== 0;
  const yrAllowed = (r, x) => isYR(r) && r.task && r.task.phase === 'go' && x === MAP.LX(r.task.e, r.task.d);
  function waitFor(r, reason, owner, need, dt) {
    if (r.waitReason !== reason || r.waitOwner !== owner) { r.waitT = 0; }
    r.waitT += dt;
    r.waitReason = reason;
    r.waitOwner = owner;
    r.waitNeed = need;
    const fast = reason !== 'OWNED';
    if ((fast && r.waitT > 0.3 && W.t - r.lastReplan > 1) || (r.waitT > 2 && W.t - r.lastReplan > 2)) {
      const before = r.path.join(',');
      replan(r);
      r.lastReplan = W.t;
      if (r.path.join(',') !== before && r.path.length) {
        W.stats.detours++;
        logT(rname(r.id) + ' yeniden plan (' + (fast ? reason : '2 s bekleme') + ') → ROUTE DETOUR');
      }
    }
  }
  function grantTry(r, dt) {
    const need = needOf(r, r.path);
    const inside = W.rcl[poseRes(r.pose)];   // kapalı bölgenin içindeki robot çıkışa kadar sürer
    for (const x of need) {
      if (x === null || x === undefined) { r.path = []; return; }
      if (W.rcl[x] && W.ro[x] !== r.id && !inside) { return waitFor(r, 'CLOSED', 0, need, dt); }
      if (laneBlocked(x) && !yrAllowed(r, x)) { return waitFor(r, 'BLOCKED', 0, need, dt); }
      if (W.rs[x] !== 'FREE' && W.ro[x] !== r.id) { return waitFor(r, W.rs[x] === 'UNCERTAIN' ? 'UNCERTAIN' : 'OWNED', W.ro[x], need, dt); }
    }
    for (const x of need) {
      if (W.ro[x] !== r.id) { W.rs[x] = 'RESERVED'; W.ro[x] = r.id; }
    }
    startMove(r, buildMove(r, need));
    r.waitT = 0;
    r.waitReason = '';
    r.waitOwner = 0;
    r.waitNeed = null;
    W.stats.grants++;
    W.act.tx++;
    ticker(rname(r.id) + ' GRANT ' + need.map(MAP.resName).join(' + '));
  }
  /* ---------- Hareket: segment listesi; her segment robotun fiziksel olarak içinde bulunduğu kaynakları (hold) taşır ---------- */
  function seg(a, b, hold, lane) { return { a: a, b: b, len: Math.hypot(b[0] - a[0], b[1] - a[1]), hold: hold, lane: lane || null }; }
  /* Kutu merkezinden başlayıp need listesindeki kaynaklar boyunca segmentler: yuva, şerit, (dar bölgede) kutu, şerit, ...
     Bitiş: son kaynak şeritse durma çizgisi, kutuysa kutu merkezi, yuvaysa yuva. */
  function walk(cur, rest, segs) {
    let end = { k: 'node', n: cur };
    for (let i = 0; i < rest.length; i++) {
      const X = rest[i];
      if (X < 21) {
        const sb = MAP.spurBoxPt(MAP.edgeBetween(cur, X));
        segs.push(seg(ctr(cur), sb, [cur, X]));
        segs.push(seg(sb, ctr(X), [X]));
        return { k: 'node', n: X };
      }
      const e = laneEdge(X);
      const E = MAP.edges[e];
      const d = E.a === cur ? 0 : 1;
      const off = laneOff(e, false);
      const p0 = MAP.lanePt(e, d, 0, off);
      const p1 = MAP.lanePt(e, d, E.ll, off);
      segs.push(seg(ctr(cur), p0, [cur, X]));
      segs.push(seg(p0, p1, [X], { e: e, d: d, c0: 0, res: X, safe: false }));
      end = { k: 'lane', e: e, d: d, c: E.ll };
      const B = rest[i + 1];
      if (B !== undefined && B < 21 && !isSlot(B)) {
        segs.push(seg(p1, ctr(B), [X, B]));
        cur = B;
        end = { k: 'node', n: B };
        i++;
      }
    }
    return end;
  }
  function buildMove(r, need) {
    const p = r.pose;
    const R0 = poseRes(p);
    const here = posePt(p);
    const segs = [];
    let end;
    if (p.k !== 'node') {
      segs.push(seg(here, ctr(need[0]), [R0, need[0]]));
      end = walk(need[0], need.slice(1), segs);
    } else if (isSlot(p.n)) {
      const M = need[0];
      const sb = MAP.spurBoxPt(MAP.edgeBetween(M, p.n));
      segs.push(seg(here, sb, [R0]));
      segs.push(seg(sb, ctr(M), [M]));
      end = walk(M, need.slice(1), segs);
    } else {
      end = walk(p.n, need, segs);
    }
    return { segs: segs, end: end };
  }
  function occupy(r, x) { W.rs[x] = W.rs[x] === 'UNCERTAIN' ? 'UNCERTAIN' : 'OCCUPIED'; W.ro[x] = r.id; }
  function release(r, x) { if (W.ro[x] === r.id) { W.rs[x] = 'FREE'; W.ro[x] = 0; } }
  function startMove(r, m) {
    let s = 0;
    m.segs.forEach(g => { g.s0 = s; s += g.len; });
    m.total = s;
    m.i = 0;
    m.s = 0;
    m.segs[0].hold.forEach(x => occupy(r, x));
    r.move = m;
    r.blockedAhead = false;
  }
  function stepMove(r, dt) {
    const m = r.move;
    const v = SPEED * W.speedF * dt;
    // Önündeki engelin 9 px gerisinde durur (görevli YR de: orada çalışır). Robot şeride tam girer, kutuda durmaz.
    let lim = m.total;
    m.segs.forEach(g => {
      if (!g.lane || !W.eobs[g.lane.e]) { return; }
      const o = W.obst.find(q => q.id === W.eobs[g.lane.e]);
      const sObs = g.s0 + (MAP.obsC(g.lane.e, g.lane.d, o.pos) - g.lane.c0);
      if (sObs > m.s && sObs <= g.s0 + g.len + 0.01) { lim = Math.min(lim, Math.max(m.s, g.s0, sObs - 9)); }
    });
    const ns = Math.min(m.s + v, lim);
    while (m.i < m.segs.length - 1 && ns >= m.segs[m.i + 1].s0) {
      const later = [];
      for (let j = m.i + 1; j < m.segs.length; j++) { later.push.apply(later, m.segs[j].hold); }
      m.segs[m.i].hold.forEach(x => { if (!later.includes(x)) { release(r, x); } });
      m.i++;
      m.segs[m.i].hold.forEach(x => occupy(r, x));
      W.act.cmd++;
    }
    m.s = ns;
    if (m.s >= m.total - 1e-6) { finishMove(r); return; }
    if (ns >= lim && lim < m.total) { stopAtObstacle(r); }
  }
  function stopAtObstacle(r) {
    const m = r.move;
    const g = m.segs[m.i];
    if (!g.lane) { return; }
    // Yalnız içinde durduğu şerit kalır; bu ve sonraki segmentlerde ayrılmış ama girilmemiş kaynaklar (dar bölge zinciri) bırakılır.
    const L = g.lane.res;
    for (let j = m.i; j < m.segs.length; j++) { m.segs[j].hold.forEach(x => { if (x !== L) { release(r, x); } }); }
    r.pose = { k: g.lane.safe ? 'safe' : 'lane', e: g.lane.e, d: g.lane.d, c: g.lane.c0 + (m.s - g.s0) };
    r.move = null;
    if (!r.blockedAhead && !(isYR(r) && r.task && r.task.e === g.lane.e)) {
      logT(rname(r.id) + ' BLOCKED_AHEAD e' + g.lane.e + ': önünde düşen malzeme, şeritte durdu', 'wr');
    }
    r.blockedAhead = true;
  }
  function finishMove(r) {
    const m = r.move;
    const R = poseRes(m.end);
    m.segs[m.segs.length - 1].hold.forEach(x => { if (x !== R) { release(r, x); } });
    occupy(r, R);
    r.pose = m.end;
    r.move = null;
    const D = declOf(r.pose);
    const k = r.path.indexOf(D);
    if (k >= 0) { r.path = r.path.slice(k + 1); }
  }
  function obstacleAhead(r) {
    const id = W.eobs[r.pose.e];
    if (!id) { return false; }
    const o = W.obst.find(q => q.id === id);
    return MAP.obsC(r.pose.e, r.pose.d, o.pos) > r.pose.c;
  }
  // Şerit ortasında duran robot (engel kalktı, YR işini bitirdi ya da güvenlik şeridinde bekleme bitti): aynı şeritte durma çizgisine devam.
  function startContinue(r) {
    const p = r.pose;
    const ll = MAP.edges[p.e].ll;
    const safe = p.k === 'safe';
    const X = poseRes(p);
    startMove(r, { segs: [seg(posePt(p), MAP.lanePt(p.e, p.d, ll, laneOff(p.e, safe)), [X], { e: p.e, d: p.d, c0: p.c, res: X, safe: safe })], end: { k: p.k, e: p.e, d: p.d, c: ll } });
  }
  /* ---------- Güvenlik şeridine çekilme (A-10 / A-15) ----------
     Neden: YR'ye yol açmak ('YR'), kilitlenmeyi kırmak ('deadlock'), rotasız robotun şeridi kapatmaması ('noroute', 'yield').
     Servis koridorlarının (e8–e11) güvenlik şeridi yalnız YR'ye yol açmak için kullanılır: YR çıkışı her zaman açık kalır. */
  function tryPullOver(v, why, tag) {
    if (v.move || v.cut || v.pose.k !== 'lane' || v.timer > 0 || MAP.edges[v.pose.e].narrow) { return false; }   // dar geçitte güvenlik şeridi yok
    const e = v.pose.e;
    const S = LR(e, 2);
    if (MAP.SERVICE.includes(e) && why !== 'YR') { return false; }
    if (W.rs[S] !== 'FREE') { return false; }
    const ll = MAP.edges[e].ll;
    const c1 = Math.min(v.pose.c + 4, ll);
    W.rs[S] = 'RESERVED';
    W.ro[S] = v.id;
    startMove(v, { segs: [seg(posePt(v.pose), MAP.lanePt(e, v.pose.d, c1, 0), [LR(e, v.pose.d), S])], end: { k: 'safe', e: e, d: v.pose.d, c: c1 } });
    v.pulled = { why: why, t: W.t };
    v.hold = why === 'deadlock' ? HOLD_S : 0;
    v.waitT = 0;
    v.waitReason = '';
    v.yieldTo = 0;
    W.stats.pulls++;
    const txt = { YR: 'YR\'ye yol açmak için', deadlock: 'kilitlenmeyi kırmak için', noroute: 'rotası yok, şeridi kapatmamak için', yield: 'bekleyene yol vermek için' }[why];
    logT((tag || '') + rname(v.id) + ' güvenlik şeridine çekildi (e' + e + ', ' + txt + ')', 'ok');
    return true;
  }
  /* Şeritte ya da güvenlik şeridinde durma çizgisinden önce duran robot: engel önündeyse bekler, değilse durma çizgisine ilerler.
     Güvenlik şeridindeki robot kendi şeridine geri birleşmez: güvenlik şeridi de kavşağa açılır, oradan {kavşak, çıkış} ister. */
  function midStep(r, dt) {
    if (r.hold > 0) { r.hold -= dt; return; }
    if (obstacleAhead(r)) {
      if (r.pose.k === 'lane' && MAP.edges[r.pose.e].narrow) { reverseNarrow(r, 'önünde düşen malzeme'); return; }
      if (r.pose.k === 'lane' && r.yieldTo) { tryPullOver(r, 'YR'); }
      return;
    }
    r.blockedAhead = false;
    startContinue(r);
  }
  /* Dar geçitte geri çekilme: tek şerit iki yönlü olduğundan robot aynı kaynakta yön değiştirir, geldiği uca döner,
     orada bölge dışına çıkış için normal {kavşak, çıkış} ister. Rota çekişilen kaynaklar hariç yeniden planlanır. */
  function reverseNarrow(r, why, exRes) {
    const p = r.pose;
    const ll = MAP.edges[p.e].ll;
    r.pose = { k: 'lane', e: p.e, d: 1 - p.d, c: ll - p.c };
    r.blockedAhead = false;
    r.waitT = 0;
    r.waitReason = '';
    if (isYR(r) && r.task && r.task.phase === 'go' && r.task.e === p.e) { W.yrTasks.push(r.task.obs); r.task = null; r.goal = -1; r.path = []; }
    else { replan(r, exRes); }
    W.stats.backoffs++;
    logT(rname(r.id) + ' BACKOFF: ' + MAP.resName(poseRes(r.pose)) + ' dar geçidinden geri çekiliyor (' + why + ')', 'ok');
  }
  /* ---------- Taşıyıcı ---------- */
  function parkReturn(r) {
    let best = null;
    const from = routeFrom(r);
    MAP.PARKS.forEach(p => {
      const c = W.parkClaim[p];
      if (c && c !== r.id) { return; }
      if (W.rs[p] !== 'FREE' && W.ro[p] !== r.id) { return; }
      const path = from === p ? [p] : plan(r, from, p);
      if (path && (!best || pathLen(path) < best.d)) { best = { p: p, d: pathLen(path) }; }
    });
    if (!best) { r.state = 'TO_PARK'; r.noRoute = true; r.goal = -1; r.path = []; r.retryT = 0; return; }
    if (r.park >= 0 && r.park !== best.p) { delete W.parkClaim[r.park]; }
    W.parkClaim[best.p] = r.id;
    r.park = best.p;
    goTo(r, best.p, 'TO_PARK');
  }
  function onGoal(r) {
    const n = r.pose.n;
    switch (r.state) {
      case 'TO_PICKUP': if (n === r.job.pickup) { r.state = 'LOADING'; r.timer = 1.0; } else { replan(r); } break;
      case 'TO_DROP': if (n === r.job.drop) { r.state = 'UNLOADING'; r.timer = 1.0; } else { replan(r); } break;
      case 'TO_PARK': if (r.park >= 0 && n === r.park) { r.state = 'PARKED'; } else { parkReturn(r); } break;   // kavşakta PARKED olunmaz
      case 'DEMO': parkReturn(r); break;
      default: break;
    }
  }
  function onTimer(r) {
    if (r.state === 'LOADING') {
      r.loaded = true;
      r.job.state = 'LOADED';
      goTo(r, r.job.drop, 'TO_DROP');
      ticker(rname(r.id) + ' LOADED J' + r.job.id);
    } else if (r.state === 'UNLOADING') {
      r.loaded = false;
      const j = r.job;
      j.state = 'DONE';
      W.jobs = W.jobs.filter(x => x !== j);
      W.stats.done++;
      W.progT = W.t;
      W.stats.lastWait = W.t - j.enq;
      ticker(rname(r.id) + ' UNLOADED J' + j.id);
      r.job = null;
      parkReturn(r);
    }
  }
  function stepCarrier(r, dt) {
    if (r.cut) { return; }
    if (r.move) { stepMove(r, dt); return; }
    if (r.timer > 0) { r.timer -= dt; if (r.timer <= 0) { onTimer(r); } return; }
    if (r.pose.k !== 'node' && !atStopLine(r)) { midStep(r, dt); return; }
    if (r.hold > 0) { r.hold -= dt; return; }
    if (hasStep(r)) { grantTry(r, dt); return; }
    if (r.resume) {
      r.resumeT += dt;
      if (r.resumeT > 1) {
        r.resumeT = 0;
        if (plan(r, routeFrom(r), r.job.drop)) {
          r.resume = false;
          if (r.park >= 0) { delete W.parkClaim[r.park]; r.park = -1; }
          goTo(r, r.job.drop, 'TO_DROP');
          logT(rname(r.id) + ' teslim yolu açıldı → J' + r.job.id + ' devam');
          return;
        }
      }
    }
    if (r.noRoute) {
      r.retryT += dt;
      r.noRouteT += dt;
      if (r.noRouteT > 2 && r.job && !r.resume && (r.state === 'TO_PICKUP' || r.state === 'TO_DROP')) { stall(r); return; }
      if (r.noRouteT > 2 && r.pose.k === 'lane') { tryPullOver(r, 'noroute'); }   // rotasız robot şeridi kapatmaz
      if (r.retryT > 1) {
        r.retryT = 0;
        if (r.state === 'TO_PARK' && r.park < 0) { parkReturn(r); } else { replan(r); }
      }
      return;
    }
    if (r.pose.k === 'node') { onGoal(r); } else { replan(r); if (!r.path.length && r.goal !== declOf(r.pose)) { r.noRoute = true; } }
  }
  /* Yolsuz taşıyıcı koridoru tıkamaz (A-08): yüksüzse işi kuyruğa döner; yüklüyse parkta teslim yolunu bekler. */
  function stall(r) {
    r.noRouteT = 0;
    const j = r.job;
    if (!r.loaded) {
      j.state = 'PENDING';
      j.robot = 0;
      r.job = null;
      logT(rname(r.id) + ' 2 s yolsuz: J' + j.id + ' kuyruğa döndü, park yerine çekiliyor', 'wr');
    } else {
      r.resume = true;
      r.resumeT = 0;
      logT(rname(r.id) + ' yüklü, 2 s teslim yolu yok: park yerinde bekler (J' + j.id + ')', 'wr');
    }
    parkReturn(r);
  }
  /* ---------- Yardımcı robotlar (A-15, 11_IMU_Deprem 5.3) ---------- */
  function yrEligible(o) {
    if (o.kind === 'damage' && W.level > 0) { return false; }    // hasar denetimi deprem bittikten sonra
    if (W.rcl[LR(o.e, 0)]) { return false; }
    return true;
  }
  function yrNext(r) {
    if (r.move && r.move.end.k !== 'lane') { return; }
    const from = routeFrom(r);
    let best = null;
    W.yrTasks.forEach(id => {
      const o = W.obst.find(q => q.id === id);
      if (!o || !yrEligible(o) || (r.tabu && r.tabu.obs === id && W.t < r.tabu.until)) { return; }
      if (o.kind === 'item' && r.bin.length >= 8) { return; }
      const E = MAP.edges[o.e];
      // Dar geçitteki engele YR yalnız bölgenin dış ucundan (A2 ya da C2) girer, işini bitirince geri çıkar.
      (E.narrow ? [E.a === MAP.B2 ? 1 : 0] : [0, 1]).forEach(d => {
        const X = d === 0 ? E.a : E.b;
        const L = MAP.LX(o.e, d);
        if (W.rs[L] === 'UNCERTAIN') { return; }
        const h = W.ro[L] && W.ro[L] !== r.id ? W.robots[W.ro[L]] : null;
        // Engelin önünde duran robot ancak güvenlik şeridi boşsa yol açabilir (dar geçitte kendiliğinden geri çekilir).
        if (h && !E.narrow && !h.move && h.pose.k === 'lane' && h.pose.c < MAP.obsC(o.e, d, o.pos) && W.rs[LR(o.e, 2)] !== 'FREE') { return; }
        const p = from === X ? [X] : plan(r, from, X);
        if (!p) { return; }
        const cost = pathLen(p) + (h ? 40 : 0);
        if (!best || cost < best.cost) { best = { o: o, d: d, X: X, Y: d === 0 ? E.b : E.a, p: p, cost: cost, h: h }; }
      });
    });
    if (best) {
      W.yrTasks = W.yrTasks.filter(id => id !== best.o.id);
      r.task = { obs: best.o.id, e: best.o.e, d: best.d, X: best.X, Y: best.Y, kind: best.o.kind, rack: best.o.rack, phase: 'go' };
      r.goal = -1;
      r.state = 'TO_SITE';
      r.noRoute = false;
      r.path = best.p.slice(1).concat([best.Y]);
      r.lastReplan = W.t;
      if (best.h) { best.h.yieldTo = r.id; }
      logT(rname(r.id) + ' görev: ' + (best.o.kind === 'item' ? 'CLEAR' : 'INSPECT') + ' #' + best.o.id + ' (e' + best.o.e + ', ' + MAP.nodes[best.X].n + ' ucundan, ' +
        MAP.resName(MAP.LX(best.o.e, best.d)) + ' şeridi' + (best.h ? '; ' + rname(best.h.id) + (MAP.edges[best.o.e].narrow ? ' geri çekilecek' : ' güvenlik şeridine çekilecek') : '') + ')');
      return;
    }
    // Erişilebilir engel kalmadı: kutudaki malzemeler, yerine koyma düğümüne yolu olan rafa.
    for (const k of Array.from(new Set(r.bin))) {
      const n = MAP.racks[k].restock;
      const p = from === n ? [n] : plan(r, from, n);
      if (p) {
        r.task = { kind: 'restock', rack: k, node: n, phase: 'rack' };
        r.goal = n;
        r.state = 'TO_RACK';
        r.noRoute = false;
        r.path = p.slice(1);
        return;
      }
    }
    if (from !== r.base) {
      if (r.state !== 'TO_BASE' || r.noRoute) { goTo(r, r.base, 'TO_BASE'); }
    } else if (!r.move && r.pose.k === 'node' && r.pose.n === r.base) {
      r.state = 'BASE';
    }
  }
  function clearObstacle(id, by) {
    const o = W.obst.find(q => q.id === id);
    if (!o) { return; }
    W.eobs[o.e] = 0;
    W.obst = W.obst.filter(q => q.id !== id);
    W.yrTasks = W.yrTasks.filter(x => x !== id);
    W.stats.cleared++;
    W.progT = W.t;
    for (let i = 1; i <= NROB; i++) {
      const q = W.robots[i];
      if (q.noRoute) { q.retryT = 1; }
      if (q.yieldTo && W.robots[q.yieldTo].task && W.robots[q.yieldTo].task.obs === id) { q.yieldTo = 0; }
      if (isYR(q) && q !== by && q.task && q.task.obs === id) { q.task = null; q.path = []; q.goal = -1; }
    }
  }
  function yrTimer(r) {
    const T = r.task;
    if (r.state === 'CLEARING' || r.state === 'INSPECTING') {
      clearObstacle(T.obs, r);
      logT('EVENT OBSTACLE_CLEARED #' + T.obs + ' e' + T.e + ' (' + rname(r.id) + ') → yol açıldı; ' + rname(r.id) + (MAP.edges[T.e].narrow ? ' dar geçitten geri çıkar' : ' aynı şeritte ileri devam eder'), 'ok');
      if (T.kind === 'item') { r.bin.push(T.rack); }      // malzeme YR kutusunda; raf sonra (yolu açıksa)
      r.task = null;
      r.goal = -1;
      r.path = [];
      r.state = 'TO_EXIT';
      if (MAP.edges[T.e].narrow) {
        // dar geçitte ileri gidilmez (bölge zinciri ayrılmadı): geldiği dış uca geri döner
        const p = r.pose;
        r.pose = { k: 'lane', e: p.e, d: 1 - p.d, c: MAP.edges[p.e].ll - p.c };
      }
      return;
    }
    if (r.state === 'RESTOCKING') {
      const n = r.bin.filter(k => k === T.rack).length;
      r.bin = r.bin.filter(k => k !== T.rack);
      W.progT = W.t;
      logT('EVENT RESTOCKED ' + MAP.racks[T.rack].n + ' (' + n + ' malzeme, ' + rname(r.id) + ')', 'ok');
      r.task = null;
      r.goal = -1;
      r.state = 'IDLE';
    }
  }
  function stepYR(r, dt) {
    if (r.cut) { return; }
    if (r.move) { stepMove(r, dt); return; }
    const T = r.task;
    if (r.timer > 0) { r.timer -= dt; if (r.timer <= 0) { yrTimer(r); } return; }
    if (r.pose.k === 'lane' && !atStopLine(r)) {
      if (T && T.phase === 'go' && T.e === r.pose.e && T.d === r.pose.d && W.eobs[T.e] === T.obs) {
        T.phase = 'work';
        r.timer = T.kind === 'item' ? 3 : 4;
        r.state = T.kind === 'item' ? 'CLEARING' : 'INSPECTING';
        ticker(rname(r.id) + (T.kind === 'item' ? ' CLEAR' : ' INSPECT') + ' #' + T.obs);
        return;
      }
      midStep(r, dt);
      return;
    }
    if (r.pose.k === 'safe' && !atStopLine(r)) { midStep(r, dt); return; }
    if (r.hold > 0) { r.hold -= dt; return; }
    if (hasStep(r)) {
      if (T && T.phase === 'go' && r.waitT > 5) {
        // 5 s ilerleyemedi: görev kuyruğa döner, engel 10 s bu YR için ertelenir, erişilebilen başka engel seçilir.
        W.yrTasks.push(T.obs);
        r.tabu = { obs: T.obs, until: W.t + 10 };
        for (let i = 1; i <= 6; i++) { if (W.robots[i].yieldTo === r.id) { W.robots[i].yieldTo = 0; } }
        r.task = null;
        r.path = [];
        r.waitT = 0;
        logT(rname(r.id) + ' #' + T.obs + ' ucuna 5 s ilerleyemedi → başka görev');
        yrNext(r);
        return;
      }
      grantTry(r, dt);
      return;
    }
    if (r.noRoute) {
      r.retryT += dt;
      if (r.retryT > 1) {
        r.retryT = 0;
        if (T && T.phase === 'go') { W.yrTasks.push(T.obs); }   // seçilen uca yol kalmadı: görev kuyruğa
        r.task = null;
        r.noRoute = false;
        yrNext(r);
      }
      return;
    }
    if (T && T.phase === 'rack' && r.pose.k === 'node' && r.pose.n === T.node) {
      r.state = 'RESTOCKING';
      r.timer = 2 * r.bin.filter(k => k === T.rack).length;   // malzeme başına 2 s
      return;
    }
    if (!T) { yrNext(r); }
  }
  /* ---------- Deprem: kova makinesi (11_IMU_Deprem 3.4) ve depo tepkisi (4) ---------- */
  function quakeM(t) {
    const q = W.quake;
    if (!q) { return 0; }
    const u = (t - q.t0) / q.dur;
    if (u < 0 || u > 1) { if (u > 1.6) { W.quake = null; } return 0; }
    return u < 1 / 3 ? q.peak * u * 3 : (u < 2 / 3 ? q.peak : q.peak * (1 - u) * 3);   // üçgen profil, üçte birler (11_IMU_Deprem 3.7)
  }
  function setClosed(on) {
    ZONE.forEach(x => { W.rcl[x] = on; });
    if (on) {
      let n = 0;
      for (let i = 1; i <= NROB; i++) {
        const r = W.robots[i];
        if (r.cut || (r.task && r.task.phase !== 'go')) { continue; }
        const inside = W.rcl[poseRes(r.move ? r.move.end : r.pose)];
        const uses = pathUses(r, 12) || pathUses(r, 13) || r.path.includes(MAP.B2);
        if (!inside && uses) { replan(r); n++; }
      }
      W.stats.detours += n;
      logT('Z1 (e12), Z2 (e13) ve B2 kavşağı yeni girişe kapalı; ' + n + ' robota ROUTE DETOUR', 'cr');
    } else {
      logT('Z1/Z2 yeniden açıldı');
    }
  }
  /* Kart IMU'su (A-21): Web Serial ile SEIS gelirken (son 1 s) PC'nin sentetik deprem profili ve kova makinesi devre
     dışı; M, seviye ve sismograf karttan gelir, depo tepkisi (hız, dar bölge, düşme, YR) aynı kurallarla uygulanır. */
  function boardOn() { return !!W.board && (Date.now() - W.board.wall) < 1000; }
  function applyLevel(L) {
    const prev = W.level;
    if (L === prev) { return; }
    W.level = L;
    W.speedF = [1, 0.6, 0.3][L];
    if (L > prev) {
      logT('Kart QUAKE LEVEL_UP L' + L + ' (M ' + fmt(W.Mvis, 1) + ') → SPEED ' + [100, 60, 30][L] + ' %', L >= 2 ? 'cr' : 'wr');
    } else if (L > 0) {
      logT('Kart QUAKE LEVEL_DOWN L' + L + ' → SPEED 60 %', 'wr');
    } else {
      logT('Kart QUAKE END → SPEED 100 %, SYNC_REQ(QUAKE) denetim senkronu', 'ok');
    }
    if (L === 2) { setClosed(true); }
    if (prev === 2 && L < 2) { setClosed(false); }
    if (L === 0) { for (let i = 7; i <= NROB; i++) { if (!W.robots[i].task) { yrNext(W.robots[i]); } } }
  }
  function boardSeis(s) {
    const first = !boardOn();
    W.board = { wall: Date.now(), m: s.m10 / 10 };
    W.quake = null;                                  // sentetik profil karttan gelen ölçümle yarışmasın
    W.Mvis = s.m10 / 10;
    const n = W.boardSamples === undefined ? 1 : ((s.samples - W.boardSamples) & 255);
    W.boardSamples = s.samples;
    for (let k = Math.max(0, 4 - Math.min(n, 4)); k < 4; k++) {   // kaçan SEIS'lerin son dört örneği telafi edilir
      W.seis.push(s.v[k] / 255 * (W.seis.length % 2 ? 1 : -1));
      W.seis.shift();
    }
    if (first) { logT('Kart IMU bağlı: deprem seviyesi ve M artık karttan (SEIS 20 Hz)', 'ok'); }
    applyLevel(s.level);
  }
  function boardQuake(q) {
    if (q.event === 'ONSET') { logT('Kart QUAKE ONSET (M ' + fmt(q.m10 / 10, 1) + '): ölçüm başladı, karar yok'); }
    if (q.event === 'FULL_DONE') { logT('Kart A_FULL ölçümü bitti: ' + q.pga + ' mg (yeni ölçek)', 'ok'); }
  }
  function quakeBucket() {
    if (boardOn()) {
      W.mHist.push(W.board.m);
      if (W.mHist.length > 40) { W.mHist.shift(); }
      return;                                        // seviye boardSeis'te, karttan
    }
    const base = 0.35 + W.rng() * 0.5;
    const m = Math.max(base, quakeM(W.t) + (W.quake ? (W.rng() - 0.5) * 0.35 : 0));
    W.mHist.push(m);
    if (W.mHist.length > 40) { W.mHist.shift(); }
    W.Mvis = Math.max.apply(null, W.mHist.slice(-10));
    const last = k => W.mHist.length >= k && W.mHist.slice(-k);
    const L = W.level;
    if (L === 0 && last(3) && last(3).every(x => x >= 3.5)) {
      W.level = 1; W.speedF = 0.6;
      logT('QuakeEvent LEVEL_UP L1 (M ' + fmt(W.Mvis, 1) + ') → SPEED 60 %', 'wr');
    } else if (L === 1 && last(3) && last(3).every(x => x >= 5.5)) {
      W.level = 2; W.speedF = 0.3;
      logT('QuakeEvent LEVEL_UP L2 (M ' + fmt(W.Mvis, 1) + ') → SPEED 30 %', 'cr');
      setClosed(true);
    } else if (L === 2 && last(10) && last(10).every(x => x < 4.5)) {
      W.level = 1; W.speedF = 0.6;
      logT('QuakeEvent LEVEL_DOWN L1 → SPEED 60 %', 'wr');
      setClosed(false);
    } else if (L === 1 && last(20) && last(20).every(x => x < 2.5)) {
      W.level = 0; W.speedF = 1;
      logT('QuakeEvent END → SPEED 100 %, SYNC_REQ(QUAKE) denetim senkronu: çelişki 0, mod READY kalır', 'ok');
      for (let i = 7; i <= NROB; i++) { if (!W.robots[i].task) { yrNext(W.robots[i]); } }   // bekleyen hasar denetimleri
    }
  }
  function addObstacle(e, kind, rack) {
    if (W.obst.length >= 8 || W.eobs[e]) { return; }
    const id = W.obsSeq++;
    W.obst.push({ id: id, e: e, pos: 0.3 + 0.4 * W.rng(), kind: kind, rack: rack });
    W.eobs[e] = id;
    W.stats.obsTotal++;
    W.yrTasks.push(id);
    logT('EVENT OBSTACLE_SEEN(robot = 0) e' + e + ' ' + (kind === 'item' ? 'malzeme (' + MAP.racks[rack].n + ')' : 'hasar') + ' #' + id + ': iki araç şeridi kapandı', 'cr');
    let n = 0;
    for (let i = 1; i <= NROB; i++) {
      const r = W.robots[i];
      if (r.cut || (isYR(r) && r.task && r.task.phase !== 'rack')) { continue; }
      if (pathUses(r, e)) { replan(r); n++; }
    }
    if (n) { W.stats.detours += n; logT(n + ' robota ROUTE DETOUR (e' + e + ' hariç)'); }
    for (let i = 7; i <= NROB; i++) {
      const r = W.robots[i];
      if (r.cut || r.timer > 0) { continue; }
      if (r.task && r.task.phase === 'rack') { r.task = null; }      // raf doldurmaya gidiyorsa önce yol açılır
      if (!r.task) { yrNext(r); }
    }
  }
  function falls() {
    const M = W.Mvis;
    const p = clamp((M - 5.5) / 1.5, 0, 1) * 0.15;
    MAP.racks.forEach((rk, i) => {
      if (p > 0 && W.rng() < p) {
        const free = rk.fall.filter(e => !W.eobs[e]);
        if (free.length) { addObstacle(free[Math.floor(W.rng() * free.length)], 'item', i); }
      }
    });
    if (M >= 6.5) {
      const pd = clamp((M - 6.5) / 0.5, 0, 1) * 0.25;
      [12, 13].forEach(e => { if (W.rng() < pd) { addObstacle(e, 'damage', e === 12 ? 0 : 2); } });
    }
  }
  /* ---------- A-09: iş dağıtıcı ---------- */
  function dispatch() {
    const idle = [];
    for (let i = 1; i <= 6; i++) {
      const r = W.robots[i];
      if (!r.cut && !r.job && (r.state === 'PARKED' || r.state === 'TO_PARK')) { idle.push(r); }
    }
    const pend = W.jobs.filter(j => j.state === 'PENDING').sort((a, b) => (10 * b.prio + Math.min(W.t - b.enq, 60)) - (10 * a.prio + Math.min(W.t - a.enq, 60)) || a.id - b.id);
    for (const j of pend) {
      if (!idle.length) { break; }
      if (!plan(idle[0], j.pickup, j.drop)) { continue; }   // alma→teslim yolu yoksa atanmaz (engel/kapalı bölge)
      let best = null;
      idle.forEach(r => {
        const from = routeFrom(r);
        const p = from === j.pickup ? [from] : plan(r, from, j.pickup);
        if (p && (!best || pathLen(p) < best.d)) { best = { r: r, d: pathLen(p) }; }
      });
      if (!best) { break; }
      const r = best.r;
      j.state = 'ASSIGNED';
      j.robot = r.id;
      r.job = j;
      r.resume = false;
      if (r.park >= 0) { delete W.parkClaim[r.park]; r.park = -1; }
      goTo(r, j.pickup, 'TO_PICKUP');
      idle.splice(idle.indexOf(r), 1);
      logT('ROUTE ' + rname(r.id) + ' PICKUP J' + j.id + ' ' + MAP.nodes[j.pickup].lab + '→' + MAP.nodes[j.drop].lab + (j.prio ? ' (acil)' : '') + ', bekleme ' + fmt(W.t - j.enq, 1) + ' s');
    }
  }
  function addJob(prio) {
    if (W.jobs.filter(j => j.state === 'PENDING').length >= 20) { return; }
    const pickup = W.rng() < 0.5 ? 0 : 8;
    const drop = W.rng() < 0.5 ? 4 : 12;
    W.jobs.push({ id: W.jobSeq++, pickup: pickup, drop: drop, prio: prio, state: 'PENDING', enq: W.t });
  }
  /* ---------- A-10: wait-for grafiği, kurban, DETOUR / güvenlik şeridine çekilme ---------- */
  function detectDeadlock() {
    const wf = {};
    for (let i = 1; i <= NROB; i++) {
      const r = W.robots[i];
      if (!r.cut && !r.move && r.waitReason === 'OWNED' && r.waitT > 0.5 && r.waitOwner && hasStep(r)) { wf[i] = r.waitOwner; }
    }
    // Her robotun tek bekleme oku var: döngüler ayrıktır, hepsi aynı turda ele alınır.
    const cycles = [];
    for (const s in wf) {
      const seen = [];
      let x = +s;
      while (wf[x] && !seen.includes(x)) { seen.push(x); x = wf[x]; }
      if (!seen.includes(x)) { continue; }
      const cyc = seen.slice(seen.indexOf(x));
      const key = cyc.slice().sort().join('-');
      if (!cycles.some(c => c.key === key)) { cycles.push({ cyc: cyc, key: key }); }
    }
    cycles.forEach(c => resolve(c.cyc, c.key));
    // Yol verme (1 s'den uzun bekleme): görevli YR'yi bekleten şeritteki robot ve rotasız duran robot güvenlik şeridine çekilir.
    for (const s in wf) {
      const w = W.robots[+s];
      const h = W.robots[wf[s]];
      if (w.waitT <= 1 || h.move || h.cut || h.timer > 0 || h.pose.k !== 'lane') { continue; }
      if (isYR(w) && w.task) { if (tryPullOver(h, 'YR', 'yol ver: ')) { W.stats.yields++; } continue; }
      if (!hasStep(h) && h.hold <= 0 && tryPullOver(h, 'yield', 'yol ver: ')) { W.stats.yields++; }
    }
  }
  function tryDetour(v, tag) {
    if (v.move || !v.waitNeed || (v.pose.k === 'lane' && MAP.edges[v.pose.e].narrow)) { return false; }
    const D = declOf(v.pose);
    const contested = v.waitNeed.filter(x => W.rs[x] !== 'FREE' && W.ro[x] !== v.id);
    if (v.pose.k !== 'node' && contested.includes(D)) { return false; }   // önündeki kutu çekişmeli: başka çıkış yok
    const ex = contested.filter(x => x !== D);
    let p = null;
    if (isYR(v) && v.task && v.task.phase === 'go') {
      const q = v.task.X === D ? [D] : plan(v, D, v.task.X, ex);
      p = q ? q.concat([v.task.Y]) : null;
    } else if (v.goal >= 0) {
      p = plan(v, D, v.goal, ex);
    }
    if (!p || p.length < 2) { return false; }
    const path = p.slice(1);
    const need = needOf(v, path);
    const ok = need.every(x => x !== null && (W.rs[x] === 'FREE' || W.ro[x] === v.id) && !(W.rcl[x] && W.ro[x] !== v.id) && !(laneBlocked(x) && !yrAllowed(v, x)));
    if (!ok) { return false; }
    v.path = path;
    v.waitT = 0;
    v.lastReplan = W.t;
    W.stats.detours++;
    logT(tag + rname(v.id) + ' ROUTE DETOUR: ' + [D].concat(path).map(n => MAP.nodes[n].n).join('→'), 'ok');
    return true;
  }
  function resolve(cyc, key) {
    // Aynı döngü 100 ms'de bir yeniden görülür; yalnız ilk görülüşü sayılır.
    const fresh = !(W.dlSeen[key] > W.t - 0.5);
    W.dlSeen[key] = W.t;
    const rs = cyc.map(i => W.robots[i]);
    const prio = r => (r.job ? r.job.prio : 0);
    // Aday sırası: görevli YR en sona; yüksüz > düşük öncelik > en yeni bekleyen; ilki kaçamazsa sıradaki denenir.
    const yrLast = r => (isYR(r) && r.task ? 1 : 0);
    const order = rs.slice().sort((a, b) => (yrLast(a) - yrLast(b)) || (a.loaded - b.loaded) || (prio(a) - prio(b)) || (a.waitT - b.waitT) || (b.id - a.id));
    if (fresh) {
      W.stats.deadlocks++;
      logT('DEADLOCK ' + cyc.concat([cyc[0]]).map(rname).join(' → '), 'cr');
    }
    for (const v of order) {
      const tag = 'kurban ' + (v === order[0] ? '' : '(önceki aday kaçamadı) ');
      const narrowIn = !v.move && !v.cut && v.timer <= 0 && v.pose.k === 'lane' && MAP.edges[v.pose.e].narrow;
      if (narrowIn) {
        const contested = (v.waitNeed || []).filter(x => W.rs[x] !== 'FREE' && W.ro[x] !== v.id);
        logT(tag + rname(v.id) + ' seçildi');
        reverseNarrow(v, 'kilitlenmeyi kırmak için', contested);
        delete W.dlSeen[key];
        return;
      }
      if (tryDetour(v, tag) || tryPullOver(v, 'deadlock', tag)) {
        delete W.dlSeen[key];
        return;
      }
    }
    if (fresh) { W.stats.unresolved++; logT('deadlock_unresolved: kaçış yok, 100 ms\'de bir yeniden denenir', 'wr'); }
  }
  /* ---------- FI-05: sensör kesilmesi ---------- */
  function sensorCut() {
    const r = W.robots[3];
    if (!r.cut) {
      r.cut = true;
      r.cutT = W.t;
      logT('PC: R3 SENSOR akışı kesildi (FI-05)', 'wr');
      $('d-r3').textContent = 'R3 sensörünü geri ver';
    } else {
      r.cut = false;
      if (r.unknown) {
        for (const x in W.saved) { W.rs[x] = W.saved[x]; }
        W.saved = null;
        r.unknown = false;
        logT('R3 SENSOR geri → doğrulama: konum inançla tutarlı, kaynaklar geri, R3 devam', 'ok');
      }
      $('d-r3').textContent = 'R3 sensörünü kes (FI-05)';
    }
  }
  function checkUnknown() {
    const r = W.robots[3];
    if (r.cut && !r.unknown && W.t - r.cutT >= 0.4) {
      r.unknown = true;
      W.saved = {};
      for (let x = 0; x < NR; x++) {
        if (W.ro[x] === 3) { W.saved[x] = W.rs[x]; W.rs[x] = 'UNCERTAIN'; }
      }
      logT('R3 UNKNOWN (' + Math.round((W.t - r.cutT) * 1000) + ' ms ≤ 500): kaynakları UNCERTAIN, yeni giriş yok; diğerleri sürüyor', 'wr');
    }
  }
  function viol(msg) {
    W.stats.viol++;
    if (!W.violMsg[msg] || W.t - W.violMsg[msg] > 1) { W.violMsg[msg] = W.t; logT('DEĞİŞMEZ İHLALİ: ' + msg, 'cr'); }
  }
  // I1–I4: robotun fiziksel olarak içinde bulunduğu her kaynak (kutu, şerit, güvenlik şeridi, yuva) yalnız ona ait.
  function checkInv() {
    const seen = {};
    for (let i = 1; i <= NROB; i++) {
      const r = W.robots[i];
      for (const x of holdOf(r)) {
        if (W.ro[x] !== i) { viol('I2/I4 ' + rname(i) + ' ' + MAP.resName(x) + ' kendine ait değil'); }
        if (seen[x]) { viol('I1/I3 ' + MAP.resName(x) + ' iki robot'); }
        seen[x] = i;
      }
    }
  }
  function stepWorld(dt) {
    W.t += dt;
    checkUnknown();
    W.bucketAcc += dt;
    while (W.bucketAcc >= 0.1) {
      W.bucketAcc -= 0.1;
      quakeBucket();
      W.q.sens = Math.round(W.rng() * 2);
      W.q.cmd = Math.max(0, Math.round(W.act.cmd * 0.8 + W.rng()));
      W.q.tx = Math.min(32, Math.round(W.act.tx * 1.5 + W.rng() * 2));
      W.act.cmd = 0;
      W.act.tx = 0;
      ['cmd', 'sens', 'tx'].forEach(k => { W.hwm[k] = Math.max(W.hwm[k], W.q[k]); });
    }
    W.seisAcc += dt;
    while (!boardOn() && W.seisAcc >= 0.05) {
      W.seisAcc -= 0.05;
      const m = W.mHist.length ? W.mHist[W.mHist.length - 1] : 0;
      W.seis.push(m / 7 * (0.55 + 0.45 * W.rng()) * (W.rng() < 0.5 ? -1 : 1));
      W.seis.shift();
    }
    W.fallAcc += dt;
    if (W.fallAcc >= 1) { W.fallAcc -= 1; if (W.quake || (boardOn() && W.level > 0)) { falls(); } }
    if (!W.demo) {
      W.jobT -= dt;
      if (W.jobT <= 0 && $('d-auto').checked) { W.jobT = 5.5 + W.rng() * 2.5; addJob(W.rng() < 0.15 ? 1 : 0); }   // ≈ 9 iş/dk: 6 robotun kapasitesine yakın
      W.dpT += dt;
      if (W.dpT >= 0.1) { W.dpT = 0; dispatch(); }
    }
    for (let i = 1; i <= 6; i++) { stepCarrier(W.robots[i], dt); }
    for (let i = 7; i <= NROB; i++) { stepYR(W.robots[i], dt); }
    W.dlT += dt;
    if (W.dlT >= 0.1) { W.dlT = 0; detectDeadlock(); }
    if (W.obst.length && W.t - W.progT > STALL_S) { stallAlarm(); }
    if (!W.obst.length) { W.progT = W.t; }
    checkInv();
  }
  /* İlerleme denetimi: engel varken 30 s ne iş bitti, ne engel kalktı, ne raf dolduruldu.
     Yerel kurallar her yoğun düzende çözüm garanti etmez; kart STALL bildirir, PC operatörü önerilen engeli elle kaldırır. */
  function stallAlarm() {
    W.progT = W.t;
    W.stats.stalls++;
    const yrs = [W.robots[7], W.robots[8]];
    // Bir YR'nin üzerinde çalıştığı engele dokunulmaz; önce YR'lerin gidemediği (görev/ertelenmiş) engel kalkar.
    const busy = yrs.filter(y => y.task && y.task.phase === 'work').map(y => y.task.obs);
    const want = yrs.map(y => (y.task && y.task.phase === 'go' ? y.task.obs : (y.tabu && W.t < y.tabu.until ? y.tabu.obs : 0))).filter(x => x);
    const o = W.obst.find(q => want.includes(q.id) && !busy.includes(q.id)) || W.obst.find(q => !busy.includes(q.id));
    logT('STALL: 30 s ilerleme yok → HEALTH uyarısı, operatör çağrıldı', 'cr');
    if (!o) { return; }
    clearObstacle(o.id, null);
    logT('EVENT OBSTACLE_CLEARED(robot = 0, operatör) #' + o.id + ' e' + o.e + ' → yol açıldı', 'ok');
  }
  function reset(opt) {
    W = newWorld(opt || { seed: 7 });
    logBox.innerHTML = '';
    hoverR = 0;
    $('d-r3').textContent = 'R3 sensörünü kes (FI-05)';
    if (!W.demo) { for (let i = 0; i < 4; i++) { addJob(i === 3 ? 1 : 0); } }
    logT('Açılış: BOOT → HELLO → SYNC → VALIDATE → READY (oturum 0x3C91)');
  }
  /* AT-04: R1 kuzeyden (A1→A2) güneye, R2 güneyden (C1→C2) kuzeye; ikisinin rotası da Z1–B2–Z2 dar bölgesinden geçer.
     Önleme açıkken bölgeye giren bütün zinciri alır, öteki dışarıda bekler. Kapalıyken ikisi de girer, B2'de karşılaşır:
     R1 Z2'yi, R2 Z1'i bekler → dairesel bekleme; kurban dar geçitten geri çekilir (BACKOFF) ve başka yoldan gider. */
  function deadlockDemo() {
    reset({ seed: 11, demo: true });
    const place = (r, e, d, c, path, goal) => {
      W.rs[r.pose.n] = 'FREE';
      W.ro[r.pose.n] = 0;
      r.pose = { k: 'lane', e: e, d: d, c: c };
      W.rs[MAP.LX(e, d)] = 'OCCUPIED';
      W.ro[MAP.LX(e, d)] = r.id;
      r.state = 'DEMO';
      r.goal = goal;
      r.path = path;
      if (r.park >= 0) { delete W.parkClaim[r.park]; r.park = -1; }
    };
    place(W.robots[1], 1, 0, 40, [6, 10, 9], 9);     // A1→A2 şeridinde; rota A2→Z1→B2→Z2→C2→C1
    place(W.robots[2], 5, 0, 40, [6, 2, 1], 1);      // C1→C2 şeridinde; rota C2→Z2→B2→Z1→A2→A1
    logT('AT-04 deneyi: R1 A2→C2, R2 C2→A2 (Z1–B2–Z2 dar bölgesi) · önleme ' + (prevent() ? 'AÇIK (bölge zinciri + çıkış şeridi atomik)' : 'KAPALI (zincir parça parça)'), 'wr');
  }
  /* ---------- Çizim (10_Ekran 2) ---------- */
  const F = s => s + 'px ui-monospace, Menlo, Consolas, monospace';
  function txt(s, x, y, col, size, align, bold) {
    ctx.font = (bold ? 'bold ' : '') + F(size);
    ctx.fillStyle = col;
    ctx.textAlign = align || 'left';
    ctx.fillText(s, x, y);
  }
  function line(a, b) { ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); }
  const STN = { PARKED: 'PARKED', TO_PICKUP: 'TO_PICK', LOADING: 'LOADING', TO_DROP: 'TO_DROP', UNLOADING: 'UNLOAD', TO_PARK: 'TO_PARK', DEMO: 'MOVING',
    BASE: 'BASE', TO_SITE: 'TO_SITE', CLEARING: 'CLEAR', INSPECTING: 'INSPECT', TO_RACK: 'TO_RACK', RESTOCKING: 'RESTOCK', TO_BASE: 'TO_BASE', TO_EXIT: 'EXIT', IDLE: 'IDLE' };
  function rState(r) {
    if (r.unknown) { return 'UNKNOWN'; }
    if (r.pose.k === 'safe' && !r.move) { return 'G.SERIT'; }
    if (!r.move && hasStep(r) && r.waitT > 0.25) { return 'WAIT ' + ({ OWNED: rname(r.waitOwner), CLOSED: 'KAPALI', BLOCKED: 'ENGEL', UNCERTAIN: '?' }[r.waitReason] || ''); }
    if (r.blockedAhead && !r.move) { return 'BLK_AHEAD'; }
    return STN[r.state] || r.state;
  }
  function draw() {
    if (!ctx) { fit(); }
    const L = W.level;
    ctx.fillStyle = COL.surface;
    ctx.fillRect(0, 0, LW, LH);
    const sh = clamp(Math.round((W.Mvis - 3.0) * 1.5), 0, 6);
    const dx = sh ? Math.round((Math.random() * 2 - 1) * sh) : 0;
    const dy = sh ? Math.round((Math.random() * 2 - 1) * sh) : 0;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, MAPY, 340, 232);
    ctx.clip();
    ctx.fillStyle = COL.plane;
    ctx.fillRect(0, MAPY, 340, 232);
    ctx.translate(dx, MAPY + dy);
    ctx.fillStyle = COL.surface;
    ctx.fillRect(0, 0, 340, 232);
    MAP.racks.forEach(rk => {
      ctx.fillStyle = COL.rack;
      ctx.fillRect(rk.r[0], rk.r[1], rk.r[2] - rk.r[0], rk.r[3] - rk.r[1]);
      txt(rk.n, (rk.r[0] + rk.r[2]) / 2, (rk.r[1] + rk.r[3]) / 2 + 3, '#d8c8b0', 8, 'center');
    });
    /* yollar: koridor = iki araç şeridi + ortada güvenlik şeridi (sarı kenar çizgili); park/üs bağlantısı tek şerit */
    ctx.lineCap = 'butt';
    MAP.edges.forEach(E => {
      const a = ctr(E.a);
      const b = ctr(E.b);
      if (!E.corr) {
        ctx.strokeStyle = '#2c2c2c';
        ctx.lineWidth = 7;
        line(MAP.spurBoxPt(E.id), b);
        return;
      }
      if (E.narrow) {
        // Z1/Z2 dar geçit: tek şerit, iki yönlü, güvenlik şeridi yok
        ctx.strokeStyle = '#2c2c2c';
        ctx.lineWidth = 9;
        line(a, b);
        if (W.rcl[LR(E.id, 0)]) { ctx.strokeStyle = COL.crit; ctx.setLineDash([3, 3]); ctx.lineWidth = 2; [-5.5, 5.5].forEach(o => line([a[0] + o * E.rx, a[1] + o * E.ry], [b[0] + o * E.rx, b[1] + o * E.ry])); ctx.setLineDash([]); }
        const x = LR(E.id, 0);
        if (W.rs[x] !== 'FREE') {
          ctx.strokeStyle = W.rs[x] === 'UNCERTAIN' ? COL.warn : ROBOT_COL[W.ro[x]];
          ctx.lineWidth = W.rs[x] === 'RESERVED' ? 1 : 2.4;
          line(MAP.lanePt(E.id, 0, 0, 0), MAP.lanePt(E.id, 0, E.ll, 0));
        }
        return;
      }
      ctx.strokeStyle = '#2c2c2c';
      ctx.lineWidth = 18;
      line(a, b);
      ctx.strokeStyle = '#1e1e1e';
      ctx.lineWidth = 5;
      line(a, b);
      ctx.strokeStyle = 'rgba(251,179,21,0.38)';
      ctx.lineWidth = 0.6;
      [-2.8, 2.8].forEach(o => line([a[0] + o * E.rx, a[1] + o * E.ry], [b[0] + o * E.rx, b[1] + o * E.ry]));
      if (W.rcl[LR(E.id, 0)]) {
        ctx.strokeStyle = COL.crit;
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 2;
        [-7, 7].forEach(o => line([a[0] + o * E.rx, a[1] + o * E.ry], [b[0] + o * E.rx, b[1] + o * E.ry]));
        ctx.setLineDash([]);
      }
      for (let k = 0; k < 3; k++) {
        const x = LR(E.id, k);
        const st = W.rs[x];
        if (st === 'FREE') { continue; }
        const d = k === 1 ? 1 : 0;
        const off = k === 2 ? 0 : MAP.LO;
        ctx.strokeStyle = st === 'UNCERTAIN' ? COL.warn : ROBOT_COL[W.ro[x]];
        ctx.lineWidth = st === 'RESERVED' ? 1 : 2.4;
        line(MAP.lanePt(E.id, d, 0, off), MAP.lanePt(E.id, d, E.ll, off));
      }
    });
    txt('Z1', 184, 76, COL.dim, 7);
    txt('Z2', 184, 158, COL.dim, 7);
    MAP.nodes.forEach(n => {
      const slot = isSlot(n.id);
      const h = slot ? 5.5 : MAP.HB;
      ctx.fillStyle = slot ? COL.surface : '#2c2c2c';
      ctx.fillRect(n.x - h, n.y - h, 2 * h, 2 * h);
      ctx.strokeStyle = slot ? COL.axis : '#3a3a3a';
      ctx.lineWidth = 1;
      ctx.strokeRect(n.x - h + 0.5, n.y - h + 0.5, 2 * h - 1, 2 * h - 1);
      const st = W.rs[n.id];
      let c = null;
      if (W.rcl[n.id]) { c = COL.crit; }
      if (st === 'RESERVED' || st === 'OCCUPIED') { c = ROBOT_COL[W.ro[n.id]]; }
      if (st === 'UNCERTAIN') { c = COL.warn; }
      if (c) {
        ctx.strokeStyle = c;
        ctx.lineWidth = st === 'RESERVED' ? 1 : 2;
        ctx.strokeRect(n.x - h + 1.5, n.y - h + 1.5, 2 * h - 3, 2 * h - 3);
      }
      if (n.lab) { txt(n.lab, n.x + (n.x > 200 ? 12 : -12), n.y + (n.y < 100 ? -12 : 20), COL.text, 8, n.x > 200 ? 'left' : 'right'); }
    });
    txt('BK1', 13, 104, COL.dim, 6.5, 'center');
    txt('BK2', 327, 104, COL.dim, 6.5, 'center');
    W.obst.forEach(o => {
      const E = MAP.edges[o.e];
      const a = ctr(E.a);
      const x = a[0] + E.ux * E.len * o.pos;
      const y = a[1] + E.uy * E.len * o.pos;
      const w = Math.abs(E.ux) > 0.5 ? 5 : 16;
      const hh = Math.abs(E.ux) > 0.5 ? 16 : 5;
      ctx.fillStyle = o.kind === 'item' ? COL.rack : COL.plane;
      ctx.fillRect(x - w / 2, y - hh / 2, w, hh);
      ctx.strokeStyle = COL.crit;
      ctx.lineWidth = 1;
      ctx.strokeRect(x - w / 2 - 0.5, y - hh / 2 - 0.5, w + 1, hh + 1);
      if (o.kind !== 'item') { ctx.beginPath(); ctx.moveTo(x - w / 2, y - hh / 2); ctx.lineTo(x + w / 2, y + hh / 2); ctx.moveTo(x + w / 2, y - hh / 2); ctx.lineTo(x - w / 2, y + hh / 2); ctx.stroke(); }
    });
    if (hoverR) {
      const r = W.robots[hoverR];
      const seq = [posOf(r), ctr(routeFrom(r))].concat(r.path.map(ctr));
      ctx.strokeStyle = ROBOT_COL[hoverR];
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      seq.forEach((p, i) => { if (i) { ctx.lineTo(p[0], p[1]); } else { ctx.moveTo(p[0], p[1]); } });
      ctx.stroke();
      ctx.setLineDash([]);
    }
    for (let i = 1; i <= NROB; i++) {
      const r = W.robots[i];
      const p = posOf(r);
      const c = r.unknown ? '#6a6a6a' : ROBOT_COL[i];
      ctx.fillStyle = c;
      ctx.strokeStyle = COL.plane;
      ctx.lineWidth = 1.2;
      if (isYR(r)) {
        ctx.fillRect(p[0] - 5, p[1] - 5, 10, 10);
        ctx.strokeRect(p[0] - 5, p[1] - 5, 10, 10);
      } else {
        ctx.beginPath(); ctx.arc(p[0], p[1], 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
      txt(r.unknown ? '?' : String(isYR(r) ? i - 6 : i), p[0], p[1] + 2.5, COL.plane, 7, 'center', true);
      if (r.loaded) { ctx.fillStyle = COL.text; ctx.fillRect(p[0] + 3, p[1] - 6, 3, 3); }
      if (i === hoverR) { ctx.strokeStyle = COL.text; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(p[0], p[1], 8, 0, Math.PI * 2); ctx.stroke(); }
    }
    ctx.restore();
    /* üst bant */
    ctx.fillStyle = COL.plane;
    ctx.fillRect(0, 0, LW, 22);
    txt('AKILLI DEPO', 4, 14, COL.text, 9, 'left', true);
    ctx.fillStyle = COL.good;
    ctx.fillRect(76, 5, 40, 12);
    txt('READY', 96, 14, COL.plane, 8, 'center', true);
    txt('S:3C91', 122, 14, COL.dim, 8);
    txt(fmtClock(W.t).slice(0, 7), 160, 14, COL.text, 8);
    const blink = Math.floor(W.t * 8) % 2;
    txt('RX', 208, 14, COL.dim, 8);
    ctx.fillStyle = blink ? COL.good : COL.axis; ctx.beginPath(); ctx.arc(224, 11, 2.5, 0, 7); ctx.fill();
    txt('TX', 230, 14, COL.dim, 8);
    ctx.fillStyle = !blink ? COL.good : COL.axis; ctx.beginPath(); ctx.arc(246, 11, 2.5, 0, 7); ctx.fill();
    txt('30fps', 254, 14, COL.dim, 8);
    if (W.obst.length && W.t - W.progT > STALL_S - 10) { txt('STALL?', 300, 14, COL.serious, 8); }
    if (L > 0) {
      ctx.fillStyle = L === 2 ? COL.crit : COL.warn;
      ctx.fillRect(400, 4, 76, 14);
      txt('L' + L + ' M' + W.Mvis.toFixed(1), 438, 14, COL.plane, 9, 'center', true);
    } else {
      txt('L0 M' + W.Mvis.toFixed(1), 476, 14, COL.dim, 8, 'right');
    }
    /* sağ panel */
    ctx.fillStyle = COL.plane;
    ctx.fillRect(340, 22, 140, 232);
    ctx.strokeStyle = COL.grid;
    ctx.lineWidth = 1;
    [22, 62, 140, 214, 254].forEach(y => { ctx.beginPath(); ctx.moveTo(340, y + 0.5); ctx.lineTo(480, y + 0.5); ctx.stroke(); });
    ctx.beginPath(); ctx.moveTo(340.5, 22); ctx.lineTo(340.5, 254); ctx.stroke();
    txt('SISTEM', 344, 31, COL.dim, 7);
    txt('MOD READY', 344, 42, COL.text, 8);
    const r3 = W.robots[3];
    txt('IMU OK  EKRAN OK  ' + (r3.unknown ? 'R3 ?' : 'BAG OK'), 344, 51, r3.unknown ? COL.warn : COL.dim, 7);
    const pend = W.jobs.filter(j => j.state === 'PENDING').length;
    txt('IS bek ' + pend + ' bit ' + W.stats.done + ' DL ' + W.stats.deadlocks, 344, 60, COL.dim, 7);
    txt('DEPREM', 344, 71, COL.dim, 7);
    txt('M ' + W.Mvis.toFixed(1), 344, 90, COL.text, 16, 'left', true);
    ctx.fillStyle = L === 2 ? COL.crit : (L === 1 ? COL.warn : COL.axis);
    ctx.fillRect(410, 79, 22, 12);
    txt('L' + L, 421, 88, L ? COL.plane : COL.text, 8, 'center', true);
    const pga = Math.round(10 * (Math.pow(10, W.Mvis / 7 * Math.log10(1 + 400)) - 1));
    txt(pga + ' mg', 476, 88, COL.dim, 7, 'right');
    ctx.fillStyle = '#121212';
    ctx.fillRect(346, 97, 128, 40);
    ctx.strokeStyle = COL.grid;
    ctx.beginPath(); ctx.moveTo(346, 117.5); ctx.lineTo(474, 117.5); ctx.stroke();
    ctx.strokeStyle = L === 2 ? COL.crit : (L === 1 ? COL.warn : COL.r3);
    ctx.beginPath();
    W.seis.forEach((v, i) => { const x = 346.5 + i; ctx.moveTo(x, 117 - v * 19); ctx.lineTo(x, 117 + v * 19); });
    ctx.stroke();
    txt('ROBOTLAR', 344, 148, COL.dim, 7);
    for (let i = 1; i <= NROB; i++) {
      const r = W.robots[i];
      const y = 148 + i * 7.9;
      ctx.fillStyle = r.unknown ? '#6a6a6a' : ROBOT_COL[i];
      if (isYR(r)) { ctx.fillRect(344, y - 5, 5, 5); } else { ctx.beginPath(); ctx.arc(346.5, y - 2.5, 2.6, 0, 7); ctx.fill(); }
      txt(rname(i) + ' ' + rState(r), 352, y, r.unknown ? COL.warn : COL.text, 7);
      const j = r.job ? 'J' + r.job.id + (r.job.prio ? '!' : '') : (r.task ? (r.task.kind === 'restock' ? 'RAF' + (r.task.rack + 1) : '#' + r.task.obs) : (r.bin.length ? 'k' + r.bin.length : ''));
      txt(j, 476, y, COL.dim, 7, 'right');
    }
    txt('KUYRUK (model)', 344, 222, COL.dim, 7);
    [['cmd_q', 'cmd', 16], ['sens_q', 'sens', 24], ['tx_q', 'tx', 32]].forEach((q, k) => {
      const y = 227 + k * 8.5;
      txt(q[0], 344, y + 5, COL.dim, 6.5);
      ctx.fillStyle = '#121212';
      ctx.fillRect(374, y, 100, 5);
      ctx.fillStyle = COL.r1;
      ctx.fillRect(374, y, 100 * W.q[q[1]] / q[2], 5);
      ctx.fillStyle = COL.text;
      ctx.fillRect(374 + 100 * W.hwm[q[1]] / q[2], y - 1, 1, 7);
    });
    ctx.fillStyle = COL.plane;
    ctx.fillRect(0, 254, LW, 18);
    txt(W.ticker, 4, 266, COL.text, 8);
    renderStats();
  }
  function renderStats() {
    const s = W.stats;
    $('d-stats').innerHTML = '<div>Süre</div><div>' + fmt(W.t, 1) + ' s</div><div>Biten iş / bekleyen</div><div>' + s.done + ' / ' + W.jobs.filter(j => j.state === 'PENDING').length + '</div>' +
      '<div>GRANT</div><div>' + s.grants + '</div><div>Kilitlenme (çözülen / çözümsüz)</div><div>' + s.deadlocks + ' / ' + s.unresolved + '</div>' +
      '<div>DETOUR / güvenlik şeridi / BACKOFF</div><div>' + s.detours + ' / ' + s.pulls + ' / ' + s.backoffs + '</div>' +
      '<div>Engel (aktif / toplam / temizlenen)</div><div>' + W.obst.length + ' / ' + s.obsTotal + ' / ' + s.cleared + '</div>' +
      '<div>YR kutusu (YR1 / YR2) · STALL</div><div>' + W.robots[7].bin.length + ' / ' + W.robots[8].bin.length + ' · ' + s.stalls + '</div>' +
      '<div>Değişmez ihlali (I1–I4)</div><div class="' + (s.viol ? 'cr' : 'ok') + '">' + s.viol + (s.viol ? '' : ' ✓') + '</div>';
  }
  const lg = $('lcd-legend');
  for (let i = 1; i <= 6; i++) { legendItem(lg, ROBOT_COL[i], 'R' + i); }
  legendItem(lg, COL.yr, 'YR1 / YR2 yardımcı (kare)');
  legendItem(lg, COL.warn, 'orta şerit = güvenlik şeridi', 'line');
  legendItem(lg, COL.dim, 'ince = RESERVED, kalın = OCCUPIED', 'line');
  legendItem(lg, COL.crit, 'kapalı (L2, kesikli) / engel çerçevesi', 'line');
  legendItem(lg, COL.rack, 'raf / düşen malzeme');
  cv.addEventListener('mousemove', ev => {
    const p = canvasPos(cv, ev, LW, LH);
    hoverR = 0;
    for (let i = 1; i <= NROB; i++) {
      const q = posOf(W.robots[i]);
      if (Math.hypot(q[0] - p.x, q[1] + MAPY - p.y) < 8) { hoverR = i; }
    }
    if (hoverR) {
      const r = W.robots[hoverR];
      const j = r.job;
      const where = r.move ? 'hareket halinde' : (r.pose.k === 'node' ? MAP.nodes[r.pose.n].n : (r.pose.k === 'safe' ? 'güvenlik şeridi e' + r.pose.e : 'şerit ' + MAP.resName(poseRes(r.pose))));
      showTip(ev, '<div class="h">' + rname(hoverR) + ' · ' + rState(r) + '</div><div>Konum: ' + where + '</div>' +
        (j ? '<div>İş J' + j.id + ': ' + MAP.nodes[j.pickup].lab + ' → ' + MAP.nodes[j.drop].lab + (j.prio ? ' (acil)' : '') + (r.loaded ? ', yüklü' : '') + '</div>' : '') +
        (r.task ? '<div>Görev ' + (r.task.kind === 'restock' ? 'RESTOCK ' + MAP.racks[r.task.rack].n : '#' + r.task.obs + ' e' + r.task.e + ' (' + (r.task.kind === 'item' ? 'CLEAR' : 'INSPECT') + ')') + '</div>' : '') +
        (isYR(r) && r.bin.length ? '<div>Kutuda ' + r.bin.length + ' malzeme</div>' : '') +
        '<div class="d">Rota: ' + ([routeFrom(r)].concat(r.path).map(v => MAP.nodes[v].n).join(' → ') || '—') + '</div>' +
        (!r.move && hasStep(r) && r.waitT > 0.25 ? '<div class="d">Bekliyor: ' + r.waitReason + (r.waitOwner ? ' (sahibi ' + rname(r.waitOwner) + ')' : '') + ', ' + fmt(r.waitT, 1) + ' s</div>' : ''));
    } else {
      hideTip();
    }
  });
  cv.addEventListener('mouseleave', () => { hoverR = 0; hideTip(); });
  $('d-run').addEventListener('click', () => { running = !running; $('d-run').textContent = running ? '❚❚ Duraklat' : '▶ Devam'; });
  $('d-reset').addEventListener('click', () => reset());
  $('d-job').addEventListener('click', () => addJob(0));
  $('d-urgent').addEventListener('click', () => addJob(1));
  $('d-quake').addEventListener('click', () => { W.quake = { t0: W.t, peak: 6.8, dur: 12 }; logT('INJECT QUAKE m10 = 68, 12 s (sentetik üçgen profil, DT-04 ile aynı yol)', 'wr'); });
  $('d-quake2').addEventListener('click', () => { W.quake = { t0: W.t, peak: 4.5, dur: 9 }; logT('INJECT QUAKE m10 = 45, 9 s (orta sallama, DT-02 benzeri)', 'wr'); });
  $('d-dead').addEventListener('click', deadlockDemo);
  $('d-r3').addEventListener('click', sensorCut);
  window.addEventListener('resize', () => { if (activeSection === 'depo') { fit(); } });
  reset();
  let acc = 0;
  SECTIONS.depo = {
    enter() { fit(); draw(); },
    tick(dt) {
      if (running) {
        acc += dt * parseFloat($('d-speed').value);
        let n = 0;
        while (acc >= 0.02 && n < 400) { acc -= 0.02; stepWorld(0.02); n++; }
      }
      draw();
    },
  };
  return {
    quake() { if (!running) { $('d-run').click(); } $('d-quake').click(); },
    dead() { if (!running) { $('d-run').click(); } deadlockDemo(); },
    r3() { if (!running) { $('d-run').click(); } if (!W.robots[3].cut) { sensorCut(); } },
    world() { return W; },
    step(n) { for (let i = 0; i < n; i++) { stepWorld(0.02); } },
    posOf: posOf,
    boardSeis: boardSeis,              // Kart Ekranı (p7_kart.js): karttan SEIS / QUAKE (A-21)
    boardQuake: boardQuake,
    boardOn: boardOn,
    rState: rState,                    // Kart Ekranı (p7_kart.js) sahne kodlayıcısı için
    stallS: STALL_S,
  };
})();
