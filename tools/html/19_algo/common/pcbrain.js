/* PC tarafı uzak beyin (08_Protokol): depo fiziği (phys.js) robotları yürütür, kararları kart verir. Kart → PC: HELLO_RSP,
   SYNC_REQ, GRANT, ROUTE, STOP, SPEED, ACK, NACK. PC → kart: HELLO, WORLD_SYNC, SENSOR (10 / 50 / 100 Hz, A3), DIAG (10 Hz, A5), EVENT (ENTER, LOADED,
   UNLOADED; deprem fiziğinden OBSTACLE_SEEN, OBSTACLE_CLEARED, RESTOCKED, BLOCKED_AHEAD), RELEASE, JOB. YR'nin görevi
   kartın ROUTE amacından izlenir (CLEAR / INSPECT: rotanın son kenarı engel; RESTOCK: son düğüm raf kavşağı). Güvenilir komutlar ACK / NACK gelene kadar 150 ms'de bir, en çok 3 kez yeniden gönderilir.
   Yerel dünya kartın dünyasının aynasıdır (aynı GRANT'lar ve olaylar uygulanır): fizik konumu ve rota buradan okunur.
   Taşıma dışarıdan: opts.send(baytlar) çerçeveyi gönderir, b.recv(baytlar) gelen baytları işler (SIL: süreç borusu,
   HIL ve PC uygulaması: seri hat). */
(function (root) {
'use strict';
const node = typeof module !== 'undefined' && module.exports;
const FC = node ? require('../../17_01_crc16_frame/fr_core.js') : { frameEncode: root.frameEncode, rxInit: root.rxInit, framePush: root.framePush };
const LSC = node ? require('./linksec.js') : root.LINKSEC;        // K-27: AES-128-GCM bağlantı (link_sec.c eşi)
const KEY = node ? require('./link_key.js').LINK_KEY : root.LINK_KEY;
const LS_SILENT_MS = 2000;                                   // bu kadar doğrulanmış çerçeve gelmezse HELLO yenilenir (kart yeniden başlamış olabilir)
const LS_HELLO_RETRY_MS = 300;                               // HELLO_RSP gelmezse HELLO bu aralıkla yeniden (her seferinde yeni N_pc)
/* H-96 (06.12.2026, FI-07): kartın çıktısı kaybolduysa (2 s sessizlik ya da şifreli sayaçta boşluk) PC bu kadar hiç göndermez.
   Kart PC'yi 500 ms duymayınca SAFE'e geçer (STOP ALL); SAFE 500 ms'den uzun sürdüğü için dönüşte tam senkron ister
   (link_policy.h LP_RX_SILENT_MS 500 + 500 + LP_STABLE_MS 200 = 1 200, HIL-03 yolu; S12'den beri her SAFE dönüşü senkron ister). Senkron kaybolmuş
   ROUTE / GRANT / STOP'u ve iki tarafın dünyasını yeniden kurar. Yoksa kaybolan bir ROUTE ya da 2 s'den uzun kaybolan
   GRANT (kart 10 kez, 200 ms arayla yeniden gönderir) robotu sonsuza dek bekletirdi. */
const RELINK_QUIET_MS = 1200;
const RELINK_AWAIT_MS = 5000;                               // olay kaybından sonra senkron beklemesi: sessizlik 1,2 s + SAFE + LINK; geçerse yeniden susulabilir (SIL-29)
/* PC alıcısının yarım çerçeve süresi (H-96). Kartın alıcısı 20 ms kullanır (FRAME_IDLE_MS): PC'nin gönderdiği çerçeve hatta
   kesintisiz gelir. Kartın çerçevesi de kesintisiz gönderilir ama PC'de USB paketleri, işletim sistemi ve sayfanın / test
   döngüsünün gecikmesiyle parçalanır: 20 ms'lik sınır, döngü 20 ms geride kaldığında sağlam bir çerçeveyi CRC hatası saymadan
   atıyordu (AT-05'te 284 s'de 11 çerçeve). Yarım kalan gerçekten bozuksa CRC ve yeniden eşitleme yine yakalar. */
const PC_RX_IDLE_MS = 250;
const D = node ? require('./depot.js') : root.DEPOT;
const RSV = node ? require('./rsv.js') : root.RSV;
const { NODE_NONE, NODE, NODES, EDGES, EK, W_ROBOTS, YR_FIRST, map_lane, map_safe, map_edge_between } = D;
const P2B = { HELLO: 1, WORLD_SYNC: 2, SENSOR: 3, EVENT: 4, RELEASE: 5, JOB: 6, STOP_REQ: 7, RESUME_REQ: 8, CONFIG: 9, INJECT: 10, MAINT_CLEAR: 11, KEY_SET: 12, DIAG: 13, MOVE: 14, GOTO: 15 };
const RELIABLE = new Set([2, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 15]);
const PUR_STATE = { 1: 3, 2: 4, 3: 2, 11: 5 };              // ROUTE amacı → istasyonda bekleme durumu (DS: TO_PICKUP 3, TO_DROP 4, TO_PARK 2, GOTO 5)
/* A3: SENSOR sıklığı. 230400 baud'da 6 robot × 100 Hz × 47 B şifreli çerçeve hattın %120'si: orada en çok 50 Hz. */
const SENSOR_HZ = [10, 50, 100];
const SENSOR_HZ_SLOW_MAX = 50;
const CM_PER_PX = 10;                                          // MIMARI: 1 px = 0,1 m
const NACKN = ['', 'BAD_LEN', 'UNKNOWN_TYPE', 'STALE_SESSION', 'SEQ_CONFLICT', 'BUSY', 'BAD_STATE', 'BAD_ARG', 'NOT_READY', 'QUEUE_FULL'];

function pcBrain(opts) {
  const w = RSV.world_init();
  for (let r = D.CARRIERS + 1; r < YR_FIRST; r++) RSV.world_set_absent(w, r);   // kartın dünyasının aynası: filo 4 + 2
  const b = {
    w: w, session: 0, txSeq: 0, ready: false, sim: null, now: 0, prevent: 1, taskRes: {}, yrTask: {},
    grants: [], dropGen: new Array(W_ROBOTS + 1).fill(-1), resumedStop: new Array(W_ROBOTS + 1).fill(-1), seenGrant: new Array(W_ROBOTS + 1).fill(0), seenStop: new Array(W_ROBOTS + 1).fill(0), rseq: new Array(W_ROBOTS + 1).fill(0), ld: new Array(W_ROBOTS + 1).fill(0),
    hand: new Array(W_ROBOTS + 1).fill(0),                    // A6: yükünü parkta devreden robot -> iş (yeni robot alana dek kutu üstünde)
    pending: new Map(), jobs: new Map(), stats: { sent: 0, retries: 0, acks: 0, nacks: {}, grants: 0, routes: 0, stops: 0, syncs: 0, lost: 0, staleDropped: 0 },
    dsp: { rb: [] }, fr: Object.assign(FC.rxInit(), { idle: PC_RX_IDLE_MS }), log: opts.log || (() => {}),
    qt: [], reannounce: false,                                // YR görevi (ROUTE amacından), BOOT sonrası engelleri yeniden bildir
    carried: new Array(W_ROBOTS + 1).fill(0),                 // K-24: kurtarıcının platformundaki robot -> YR
    sensorHz: SENSOR_HZ.includes(opts.sensorHz) ? opts.sensorHz : 50, baud: 0, senseAt: 0,
    tp: [], smp: [],                                          // A4: robotun son adım konumu [x, y, ms] ve son örneği {x, y, t, hd}
    ls: { tx: LSC.endInit(opts.key || KEY), rx: LSC.endInit(opts.key || KEY), npc: null, lastAuth: 0, prevSession: 0, hellos: 0, rspBad: 0,
          helloAt: 0, reAt: 0, held: [], conv: [], quietUntil: 0, gapSeen: 0, relinks: 0, ever: false, awaitUntil: 0,
          /* A2: denenecek uzun dönem anahtarlar (geçerli, KEY_SET'i doğrulanmamış yeni, derlenmiş). Cevapsız kalan her HELLO
             sıradakiyle yinelenir: enerji kesilince kart derlenmiş anahtara döner, ACK kaybolduysa kart yenisini kullanır. */
          keys: [], ki: 0, helloOpen: false }
  };
  const sameKey = (a, c) => a.length === c.length && a.every((x, i) => x === c[i]);
  const setKeys = list => {
    b.ls.keys = [];
    for (const k of list.concat([Array.from(KEY)])) if (k && !b.ls.keys.some(c => sameKey(c, k))) b.ls.keys.push(Array.from(k));
    b.ls.ki = 0;
  };
  setKeys([opts.key || KEY]);
  b.key = () => b.ls.keys[b.ls.ki];                          // son HELLO'nun anahtarı (arayüz gösterir)
  /* N_pc: tarayıcıda / Node'da güvenli rastgele; SIL'de (opts.rand) tohumlu, aynı koşu aynı baytları verir (HT-DET-01). */
  const randBytes = n => {
    if (opts.rand) return opts.rand(n);
    if (node) return Array.from(require('crypto').randomBytes(n));
    const a = new Uint8Array(n); root.crypto.getRandomValues(a); return Array.from(a);
  };
  /* Çerçeve baytları: HELLO uzun dönem anahtarla etiketlenir (yük 'P' 1 0 + N_pc); diğerleri oturum anahtarıyla mühürlenir.
     Oturum anahtarı yokken ya da HELLO yenilenirken (kartın alan ucu HELLO'yu alınca yeni anahtara geçer: eski anahtarla
     mühürlenen çerçeveyi reddeder ve sayar) HELLO dışında hiçbir şey gönderilmez (null). */
  const quiet = () => b.ls.quietUntil !== 0 && b.now < b.ls.quietUntil;
  const wire = (type, s, seq, payload) => {
    if (quiet()) return null;                                 // H-96: kart SAFE'e geçsin diye sessizlik (güvenilir komut bekler)
    if (type === P2B.HELLO) {
      if (b.ls.helloOpen) b.ls.ki = (b.ls.ki + 1) % b.ls.keys.length;   // önceki HELLO cevapsız: sıradaki anahtar
      b.ls.helloOpen = true;
      LSC.setMaster(b.ls.tx, b.key());
      LSC.setMaster(b.ls.rx, b.key());                        // HELLO_RSP aynı anahtarla etiketlenir ve maskelenir
      b.ls.npc = randBytes(8);
      b.ls.hellos++;
      b.ls.helloAt = b.now || 1;
      return LSC.helloFrame(b.ls.tx, seq, b.ls.npc);
    }
    if (b.ls.reAt) return null;
    return LSC.sealFrame(b.ls.tx, LSC.LS.DIR_PC, type, s, seq, payload);
  };
  for (let r = 0; r <= W_ROBOTS; r++) b.qt.push({ phase: 0, e: 255, x: NODE_NONE, kind: 0 });
  for (let r = 0; r <= W_ROBOTS; r++) b.dsp.rb.push({ state: 0, job: 0 });
  const send = (type, payload, session) => {
    b.txSeq = (b.txSeq + 1) & 0xFFFF;
    const s = session === undefined ? b.session : session;
    const f = wire(type, s, b.txSeq, payload);
    if (RELIABLE.has(type)) b.pending.set(b.txSeq, { type: type, payload: payload, tries: 0, last: b.now, session: s });
    if (!f) return b.txSeq;                                   // oturum anahtarı yok: gönderilmedi (HELLO bekleniyor)
    b.stats.sent++;
    opts.send(f);
    return b.txSeq;
  };
  b.attach = sim => { b.sim = sim; };
  /* A3: geçerli SENSOR sıklığı; kartın HELLO_RSP'deki hızı 1 Mbaud'dan düşükse 50 Hz'e kırpılır. */
  b.hz = () => (b.baud && b.baud < 1000000) ? Math.min(b.sensorHz, SENSOR_HZ_SLOW_MAX) : b.sensorHz;
  b.setHz = hz => { if (SENSOR_HZ.includes(hz)) b.sensorHz = hz; return b.hz(); };
  b.hello = () => send(P2B.HELLO, [0x50, 1, 0], 0);

  /* ---------- phys.js beyin arayüzü ---------- */
  b.route = r => w.robot[r].route;
  b.goal = r => w.robot[r].goal;
  b.grant = r => {
    const g = b.grants[r];
    if (!g) return { ok: false, g: 11, need: [], owner: 0, gen: w.robot[r].grant_gen };
    b.grants[r] = null;
    return { ok: true, g: 0, need: g.need.slice(), owner: 0, gen: g.gen };
  };
  b.enter = (r, seq, kind, a, bb, gen) => {
    const v = RSV.world_enter(w, r, seq, kind, a, bb, gen);
    send(P2B.EVENT, [r, (seq >> 8) & 0xFF, seq & 0xFF, kind, a, bb, 0, gen & 0xFF]);
    return v;
  };
  b.release = (r, seq, res) => {
    const v = RSV.world_release(w, r, seq, res);
    send(P2B.RELEASE, [r, (seq >> 8) & 0xFF, seq & 0xFF, res]);
    return v;
  };
  b.drop = () => 0;
  b.safetyOk = () => 0;
  b.safetyGrant = () => 0;
  b.invariants = loc => RSV.world_invariants(w, loc);
  b.station = (r, unload) => {
    const B = b.dsp.rb[r], R = w.robot[r], box = R.from;
    const id = B.job;
    send(P2B.EVENT, [r, 0, 0, unload ? 4 : 3, box, 0, (id >> 8) & 0xFF, id & 0xFF]);
    const J = b.jobs.get(id);
    if (J) J.state = unload ? 2 : 1;
    b.ld[r] = unload ? 0 : 1;                       // SENSOR flags b0: yük üstünde (LCD taşınan kutuyu çizer)
    if (!unload) for (let q = 1; q < YR_FIRST; q++) if (b.hand[q] === id) { b.hand[q] = 0; b.ld[q] = 0; }   // devredilen kutu alındı (A6)
    if (unload) b.hand[r] = 0;                      // senkrondan sonra kutuyu kendisi teslim etti
    /* dispatch_loaded kartta durumu hemen TO_DROP yapar; teslim rotası yolsuz kalıp robota sonra deprem kararından DETOUR
       gelse de teslim düğümünde boşaltır (eskiden ROUTE DELIVER beklenirdi, H-73). */
    if (unload) { b.jobs.delete(id); B.state = 2; B.job = 0; } else B.state = 4;
    return { ret: 1, dp: [], dl: [] };
  };
  /* pin: sabit robot (0 seçim kartta), due: son süre s (0 yok). İkisi de yoksa eski 5 B JOB (A9). */
  b.addJob = (id, pickup, drop, prio, ms, pin, due) => {
    b.jobs.set(id, { id: id, pickup: pickup, drop: drop, prio: prio, state: 0 });
    const p = [(id >> 8) & 0xFF, id & 0xFF, pickup, drop, prio];
    send(P2B.JOB, pin || due ? p.concat([pin || 0, (due >> 8) & 0xFF, due & 0xFF]) : p);
    return 0;
  };
  b.move = (from, to) => send(P2B.MOVE, [from, to]);          // A10 DEVRET: to 0xFE en hızlı boştaki robot
  b.goto = (r, n) => send(P2B.GOTO, [r, n]);                  // A9 GIT
  b.obstacle = () => [];
  /* ---------- A-15: deprem fiziğinden kart olayları (EVENT robot, event_seq, kind, a, b, c). Dönüş: [] (kararlar mesajla gelir) */
  const ev = (r, kind, a, bb, cc) => send(P2B.EVENT, [r, 0, 0, kind, a, bb, (cc >> 8) & 0xFF, cc & 0xFF]);
  b.qLevel = () => [];                                        // seviyeyi kartın kendisi (IMU / INJECT) belirler
  b.qSeen = (e, kind, rack, ms, cb, pos) => {                 // OBSTACLE_SEEN: robot 0, b = tür | raf << 4, c alt bayt konum; kimlik ACK info'da
    const seq = ev(0, 5, e, (kind & 0x0F) | (rack << 4), Math.round(255 * (pos || 0)) & 0xFF);
    b.pending.get(seq).cb = cb;
    return [];
  };
  b.qCleared = (by, id, e) => {
    if (by >= YR_FIRST && b.qt[by].phase === 1) b.qt[by] = { phase: 0, e: 255, x: NODE_NONE, kind: 0 };   // kart: görev NONE
    ev(by, 6, e, 0, id);
    return [];
  };
  b.qRestocked = (yr, ms, rack) => {                          // RESTOCKED: a = raf 1..4 (kart görevin rafını kullanır)
    if (b.qt[yr].phase === 3) b.qt[yr] = { phase: 0, e: 255, x: NODE_NONE, kind: 0 };   // bu arada gelen CLEAR görevi korunur (H-71)
    ev(yr, 7, (rack || 0) + 1, 0, 0);
    return [];
  };
  b.qBlocked = (r, ms, e, id, gap) => { ev(r, 8, e || 0, gap || 0, id || 0); return []; };   // BLOCKED_AHEAD: yol, engel uzaklığı px, obs_id
  b.qTask = r => b.qt[r];
  /* K-24 kurtarma: fizik vinci bitirdi / robotu bıraktı. Kartın kararı mesajla gelir (ROUTE RESCUE, GRANT {park}). */
  b.qLifted = (yr, v) => {
    for (let x = 0; x < w.ro.length; x++) if (w.ro[x] === v) { w.rs[x] = D.RS.FREE; w.ro[x] = 0; }   // kartın aynası: şeritten kalktı
    w.robot[v].edge = NODE_NONE;
    b.carried[v] = yr;
    b.qt[yr] = { phase: 4, e: 255, x: NODE_NONE, kind: 0, rescue: v };   // park kavşağı kartın ROUTE'uyla gelir
    ev(yr, 11, v, 0, 0);
    return [];
  };
  b.qDropped = (yr, v) => {
    b.carried[v] = 0;
    if (!b.ld[v]) b.dsp.rb[v].job = 0;                       // kurtarılan yüksüz robotun işi kartta sıraya döndü (dispatch_rescued)
    b.qt[yr] = { phase: 0, e: 255, x: NODE_NONE, kind: 0 };
    ev(yr, 12, v, 0, 0);
    return [];
  };
  /* SENSOR yükü (20 B, A4): ayrık konum (kaynak, ilerleme) + ölçülen x, y (cm), yön (derece), hız (cm/s). */
  function sensorMsg(r, x, y, hd, sp) {
    const p = b.sim.bots[r].pose;
    let kind = 0, loc = p.k === 'node' ? p.n : (p.k === 'spur' ? p.slot : (p.safe ? map_safe(p.e) : map_lane(p.e, p.d)));
    let toward = 0, prog = 0;
    if (p.k === 'lane') {
      kind = p.safe ? 2 : 1;
      toward = p.d === 0 ? EDGES[p.e].b : EDGES[p.e].a;
      prog = Math.min(250, Math.round(250 * p.c / Math.max(1, EDGES[p.e].len - 2 * D.HB)));
    } else if (p.k === 'spur') {                        // yuva bağlantısı: kavşaktan yuvaya 0..250 (LCD yuvadaki robotu yerinde çizer)
      const L = EDGES[p.e].len - D.HB;
      prog = Math.min(250, Math.max(0, Math.round(250 * (p.toSlot ? p.c / L : 1 - p.c / L))));
    } else if (NODES[p.n].type === NODE.PARK || NODES[p.n].type === NODE.BASE) {
      prog = 250;                                       // yuvanın içinde
    }
    b.rseq[r] = (b.rseq[r] + 1) & 0xFFFF;
    const u16 = v => { v = Math.max(0, Math.min(0xFFFF, Math.round(v))); return [v >> 8, v & 0xFF]; };
    return [r, b.rseq[r] >> 8, b.rseq[r] & 0xFF, kind, loc, prog, toward, 0, b.seenGrant[r], b.seenStop[r], Math.round(100 * b.sim.speed), b.ld[r]]
      .concat(u16(x * CM_PER_PX), u16(y * CM_PER_PX), u16(hd), u16(sp * CM_PER_PX));
  }
  /* phys her 20 ms adımda çağırır (A3): SENSOR'ler b.hz() sıklığında. 100 Hz'de adım başına iki örnek; öndekinin konumu
     iki adım arasında doğrusal. Hız ve yön ardışık örneklerden ölçülür (duran robot son yönünü korur). */
  b.sense = ms => {
    b.now = ms;
    if (!b.session || !b.sim) { b.senseAt = 0; return; }
    const per = 1000 / b.hz();
    if (!b.senseAt || ms - b.senseAt > 1000) b.senseAt = ms;
    const due = [];
    for (; b.senseAt <= ms; b.senseAt += per) due.push(b.senseAt);
    for (let r = 1; r <= W_ROBOTS; r++) {
      const bot = b.sim.bots[r], cur = b.sim.pos(r), prev = b.tp[r] || [cur[0], cur[1], ms];
      b.tp[r] = [cur[0], cur[1], ms];
      if (!bot.active || bot.mute) { b.smp[r] = null; continue; }
      for (const ts of due) {
        const f = ms > prev[2] ? Math.max(0, Math.min(1, (ts - prev[2]) / (ms - prev[2]))) : 1;
        const x = prev[0] + (cur[0] - prev[0]) * f, y = prev[1] + (cur[1] - prev[1]) * f;
        const last = b.smp[r] || { x: x, y: y, t: ts, hd: 0 };
        const d = Math.hypot(x - last.x, y - last.y), dt = ts - last.t;
        const hd = d > 0.01 ? (Math.round(Math.atan2(y - last.y, x - last.x) * 180 / Math.PI) + 360) % 360 : last.hd;
        b.smp[r] = { x: x, y: y, t: ts, hd: hd };
        send(P2B.SENSOR, sensorMsg(r, x, y, hd, dt > 0 ? d * 1000 / dt : 0));
      }
    }
  };
  /* phys her 100 ms çağırır: DIAG (10 Hz, A5) ve yeniden gönderimler */
  b.ctrl = ms => {
    b.now = ms;
    if (b.session && b.sim) {
      for (let r = 1; r <= W_ROBOTS; r++) {
        const bot = b.sim.bots[r];
        const v = b.sim.vmax(r);                             // en yüksek hız cm/s (A8)
        if (bot.active && !bot.mute) send(P2B.DIAG, [r, bot.faults || 0, v >> 8, v & 0xFF]);
      }
    }
    if (!b.session && b.ls.helloAt && ms - b.ls.helloAt >= LS_HELLO_RETRY_MS) b.hello();   // HELLO ya da cevabı kayboldu
    b.pending.forEach((p, seq) => {
      if (b.ls.reAt || quiet()) return;                       // HELLO yenileniyor / sessizlik: deneme hakkı harcanmaz, sonra sürer
      if (ms - p.last < 150) return;
      if (p.tries >= 3) {
        b.pending.delete(seq); b.stats.lost++; b.log('PC: ' + seq + ' cevapsız kaldı (3 deneme)', 'cr'); if (p.cb) p.cb(0);
        /* Karta ulaşmayan robot olayı (ENTER, LOADED ...) ya da RELEASE: kartın dünyası PC'ninkinden ayrıldı. Sonraki olaylar kartta
           ihlal sayılırdı (ör. ENTER_NODE kayboldu, robot şeride girdi: 13.12.2026, SIL-23 20 ms gecikmeyle). H-96'daki gibi: robotlar
           durur, PC susar, kart SAFE'e geçip tam senkron ister; bekleyen bayat olaylar senkronda düşer. */
        if (p.type === P2B.EVENT || p.type === P2B.RELEASE) eventLost(seq);
        return;
      }
      p.tries++; p.last = ms; b.stats.retries++;
      const f = wire(p.type, p.session || b.session, seq, p.payload);   // aynı SEQ, yeni sayaç; oturumsuzken yazılan komut bugünkü oturumla (H-96)
      if (f) opts.send(f);
    });
    /* Kart sustu (HEALTH 5 Hz gelir; 2 s hiç doğrulanmış çerçeve yok): yeniden başlamış olabilir. Oturum kapanır, robotlar
       bağlantı STOP'uyla durur, HELLO yenilenir. Bekleyen komutlar ve GRANT aynası silinmez: kart aynı oturumla cevap verirse
       (yalnız bağlantı kesildi) kaldığı yerden sürer; oturum değiştiyse kart yeniden başlamıştır, o zaman silinir (onFrame). */
    if (b.session && b.ls.lastAuth && ms - b.ls.lastAuth > LS_SILENT_MS) {
      b.log('PC: ' + (LS_SILENT_MS / 1000) + ' s doğrulanmış çerçeve yok: ' + (RELINK_QUIET_MS / 1000) + ' s susup HELLO yenileniyor', 'wr');
      b.ls.quietUntil = ms + RELINK_QUIET_MS;                 // H-96: kart PC'yi duyuyor olabilir; SAFE + tam senkron ister
      b.ls.prevSession = b.session;
      b.session = 0;
      b.ls.held = [];
      b.ls.conv = [];
      if (b.sim) for (let r = 1; r <= W_ROBOTS; r++) {
        const bot = b.sim.bots[r];
        if (!bot || !bot.active) continue;
        if (!bot.hold) { bot.hold = true; bot.holdWhy = 2; b.ls.held.push(r); }
        else if (bot.holdWhy !== 1 && bot.holdWhy !== 2) {
          /* kartın STOP'u (SAFE, FAULT, VALIDATE): kart yeniden başladıysa o STOP artık yok, READY'de kalkmalı (bağlantı
             STOP'u gibi); oturum aynıysa eski nedenine döner (FAULT kilidi korunur). Operatör STOP'u (1) hep kalır. */
          b.ls.conv.push([r, bot.holdWhy]);
          bot.holdWhy = 2;
        }
      }
      b.ls.lastAuth = 0;
      b.hello();
      b.ls.reAt = b.now || 1;
    }
    return { dp: [], dl: [] };
  };

  /* ---------- karttan gelen ---------- */
  function syncParts(sid, boot) {
    const recs = [];
    for (let r = 1; r <= W_ROBOTS; r++) {
      const bot = b.sim.bots[r];
      if (!bot.active) continue;
      /* devir sürerken (A6) iş, kutuyu taşıyan eski robotta yüklü bildirilir: kart onu yeniden devreder (arızalıysa) */
      const p = bot.pose, B = b.dsp.rb[r], J = B.job ? b.jobs.get(B.job) : (b.hand[r] ? b.jobs.get(b.hand[r]) : null);
      let kind = 0, loc = p.k === 'node' ? p.n : (p.k === 'spur' ? p.slot : (p.safe ? map_safe(p.e) : map_lane(p.e, p.d))), toward = 0;
      if (p.k === 'lane') { kind = p.safe ? 2 : 1; toward = p.d === 0 ? EDGES[p.e].b : EDGES[p.e].a; }
      const loaded = J && J.state === 1 && b.ld[r] ? 1 : 0;
      recs.push([r, kind, loc, 0, toward, 0, loaded ? (J.id >> 8) & 0xFF : 0, loaded ? J.id & 0xFF : 0, loaded]);
    }
    const jobs = Array.from(b.jobs.values()).filter(J => J.state !== 2);
    /* OBSTACLES: yalnız kartın kimlik verdiği engeller; kart yeniden başladıysa (BOOT) liste boş gider, engeller READY'den
       sonra OBSTACLE_SEEN ile yeniden bildirilir (kart onları kendi kimliğiyle yeniden kaydeder, H-67). */
    const obs = boot || !b.sim.q ? [] : b.sim.q.obs.filter(o => o.id);
    const parts = [];
    for (let i = 0; i < recs.length; i += 8) parts.push([sid, parts.length, 0, 1].concat(...recs.slice(i, i + 8)));
    if (obs.length) parts.push([sid, parts.length, 0, 2].concat(...obs.map(o => [o.id, o.e, o.kind, o.rack, Math.round(255 * o.pos)])));
    for (let i = 0; i < jobs.length; i += 16) parts.push([sid, parts.length, 0, 3].concat(...jobs.slice(i, i + 16).map(J => [(J.id >> 8) & 0xFF, J.id & 0xFF, J.pickup, J.drop, J.prio, J.state])));   // 4 + 16 × 6 = 100 ≤ 101 (şifreli çerçeve)
    parts.push([sid, parts.length, 0, 4, recs.length, obs.length, jobs.length]);   // END: robot, engel, iş sayısı
    parts.forEach(p => { p[2] = parts.length; send(P2B.WORLD_SYNC, p); });
  }
  /* HELLO_RSP yükü (08_Protokol 4.2): mod, RCC_CSR üst baytı (reset bayrakları), önceki reset nedeni, ardışık reset sayısı. */
  const REASON = ['30 s sağlıklı', 'açılış (not düşülmemiş reset)', 'parser sağlığı', 'ctrl sağlığı', 'tx sağlığı', 'HardFault', 'ASSERT',
                  'stack taşması', 'bellek ayırma hatası', 'kesmeler kapalı (IRQ_OFF)', 'açlık (starvation)'];
  function resetText(f) {
    const n = [];
    if (f & 0x20) n.push('bağımsız watchdog (IWDG)');
    if (f & 0x40) n.push('pencere watchdog (WWDG)');
    if (f & 0x10) n.push('yazılım reseti');
    if (f & 0x08) n.push('güç açılışı');
    if ((f & 0x04) && !(f & 0x70)) n.push('RESET düğmesi / ST-LINK');   // iç reset (IWDG / WWDG / yazılım) NRST'yi de sürer: ayrıca yazılmaz
    if (f & 0x02) n.push('düşük gerilim');
    return n.length ? n.join(', ') : 'bayrak yok';
  }
  /* Bağlantı katmanı (K-27): sürüm 2 çerçeve doğrulanır ve açılır; şifresiz (sürüm 1), değiştirilmiş ya da tekrar
     edilen çerçeve atılır (sayaçlar b.ls.rx). HELLO_RSP'nin etiketi N_pc'yi kapsar: başka bir HELLO'nun cevabı reddedilir. */
  /* H-96: kartın şifreli sayacında boşluk: arada mühürlenmiş çerçeve(ler) gelmedi (ROUTE, GRANT, STOP olabilir). Robotlar durur
     (SAFE gibi; kartın READY'deki SPEED'i kaldırır), PC RELINK_QUIET_MS susar, kart SAFE'e geçip dönüşte tam senkron ister. */
  function relink(n, why) {
    b.ls.gapSeen = b.ls.rx.gap;
    if (!b.session || quiet() || b.ls.reAt) return;            // zaten sessizlikte / yenilemede: o yol senkronu getirir
    b.ls.relinks++;
    b.log('PC: ' + (why || ('karttan ' + n + ' çerçeve gelmedi (sayaç boşluğu)')) + ': robotlar durdu, ' + (RELINK_QUIET_MS / 1000) + ' s susup senkron bekleniyor', 'wr');
    b.ls.quietUntil = b.now + RELINK_QUIET_MS;
    if (b.sim) for (let r = 1; r <= W_ROBOTS; r++) {
      const bot = b.sim.bots[r];
      if (bot && bot.active && !bot.hold) { bot.hold = true; bot.holdWhy = 3; }
    }
  }
  /* Olay kaybında kesinti başına tek sessizlik (13.12.2026 akşam, SIL-29). İlk hâlinde aynı kesintide tükenen her olay yeni bir
     1,2 s sessizlik kuruyordu (zincir): sıradaki komutlar (INJECT, JOB) bu sürede hiç denenmiyor, kart READY'den sonra fazladan
     SAFE / senkron yapabiliyordu. O an tükenmiş öteki olaylar da kayıp sayılıp silinir; tam senkron ya da oturum değişimi gelene
     dek (en çok RELINK_AWAIT_MS) yeni sessizlik kurulmaz: gelecek senkronun anlık görüntüsü hepsini kapsar. */
  function eventLost(seq) {
    b.pending.forEach((q, s) => {
      if (q.tries >= 3 && (q.type === P2B.EVENT || q.type === P2B.RELEASE)) {
        b.pending.delete(s); b.stats.lost++; b.log('PC: ' + s + ' cevapsız kaldı (3 deneme, aynı kesinti)', 'cr'); if (q.cb) q.cb(0);
      }
    });
    if (b.now < b.ls.awaitUntil) return;                      // bu kesintinin senkronu zaten bekleniyor
    b.ls.awaitUntil = b.now + RELINK_AWAIT_MS;
    const mute = b.ls.lastAuth && b.now - b.ls.lastAuth > 300;   // kart da susmuş (HEALTH 5 Hz, SCENE 20 Hz): yeniden başlıyor olabilir
    relink(0, 'olay ' + seq + (mute ? ' cevapsız, kart da sessiz (yeniden başlıyor olabilir)' : ' karta ulaşmadı (kartın dünyası ayrıldı)'));
  }
  function onWire(v, res) {
    if (res !== 0) return;
    if (v.ver === 2 && v.type === 0x81) {
      const nb = b.ls.npc ? LSC.helloRspCheck(b.ls.rx, v, b.ls.npc) : null;
      if (!nb) { b.ls.rspBad++; b.log('PC: HELLO_RSP doğrulanamadı (anahtar yanlış ya da eski HELLO)', 'cr'); return; }
      const ks = LSC.sessionKey(b.key(), b.ls.npc, nb);
      LSC.rekey(b.ls.tx, ks);
      LSC.rekey(b.ls.rx, ks);
      LSC.rxMask(b.ls.rx, LSC.LS.DIR_BOARD, b.fr);            // A1: oturumun ilk 8 sayacı
      b.ls.helloOpen = false;
      b.ls.lastAuth = b.now || 1;
      onFrame(Object.assign({}, v, { ver: 1, len: v.len - 8, payload: v.payload.slice(8), tag: null }), 0);
      return;
    }
    const pt = LSC.openFrame(b.ls.rx, LSC.LS.DIR_BOARD, v);
    if (!pt) return;
    LSC.rxMask(b.ls.rx, LSC.LS.DIR_BOARD, b.fr);              // pencere bir kaydı: çoğunlukla tek blok
    b.ls.lastAuth = b.now || 1;
    if (b.ls.rx.gap > b.ls.gapSeen) relink(b.ls.rx.gap - b.ls.gapSeen);
    onFrame(Object.assign({}, v, { ver: 1, payload: pt, tag: null }), 0);
  }
  function onFrame(v, res) {
    if (res !== 0) return;
    const p = v.payload, t = v.type;
    if (t === 0x81 && b.ls.prevSession) {                    // HELLO yenilendi: oturum değiştiyse kart yeniden başlamış
      if (v.session !== b.ls.prevSession) {
        b.log('PC: kart yeniden başladı (oturum 0x' + b.ls.prevSession.toString(16).toUpperCase() + ' → 0x' + v.session.toString(16).toUpperCase() + ')', 'cr');
        b.stats.resets = (b.stats.resets || 0) + 1;
        b.pending.clear();                                    // eski oturumun komutları yeni kartta geçersiz (STALE_SESSION olurdu)
        b.ls.awaitUntil = 0;                                  // açılış senkronu (BOOT) gelecek: olay kaybı beklemesi biter
        b.grants = [];                                        // kart açılış senkronu ister (SYNC_REQ BOOT); robotlar READY'ye kadar durur
        /* Yeni kartın STOP kuşağı 1'den başlar: eski oturumun kayıtları kalırsa ilk operatör STOP'u "RESUME'dan önce yola çıkmış
           tekrar" sayılıp yok sayılabiliyordu (13.12.2026 inceleme bulgusu). LINK / RECOVERY senkronunda sıfırlanmaz: orada kartın
           STOP sayacı sürer. */
        b.resumedStop.fill(-1);
        b.seenStop.fill(0);
        if (opts.boardReset) opts.boardReset();
      } else {
        b.log('PC: bağlantı yenilendi (aynı oturum): kaldığı yerden sürüyor', 'ok');
        for (const r of b.ls.held) {                          // yalnız sessizlikte bizim durdurduklarımız; kartın STOP'ları kalır
          const bot = b.sim && b.sim.bots[r];
          if (bot && bot.hold && bot.holdWhy === 2) bot.hold = false;
        }
        for (const [r, why] of b.ls.conv) {                   // kartın STOP'u sürüyor: eski nedenine
          const bot = b.sim && b.sim.bots[r];
          if (bot && bot.hold && bot.holdWhy === 2) bot.holdWhy = why;
        }
      }
      b.ls.held = [];
      b.ls.conv = [];
      b.ls.prevSession = 0;
    }
    if (t === 0x81) b.ls.reAt = 0;
    if (t === 0x81) {                                         // HELLO_RSP
      b.session = v.session;
      b.baud = ((p[16] << 24) >>> 0) + (p[17] << 16) + (p[18] << 8) + p[19];   // A3: 1 Mbaud altında SENSOR en çok 50 Hz
      const fwName = String.fromCharCode.apply(null, Array.from(p.slice(0, 12))).replace(/\0.*$/, '');
      b.helloInfo = { mode: p[23], resetFlags: p[24], prevReason: p[25], streak: p[26], flags: p[27],
                      fw: fwName + ' ' + p[12] + '.' + p[13] + '.' + p[14], map: p[22],   // S16: dışa aktarılan kayıtta firmware sürümü
                      resetText: resetText(p[24]), reasonText: REASON[p[25]] || ('neden ' + p[25]) };
      b.log('PC: oturum 0x' + v.session.toString(16).toUpperCase() + ' · son reset: ' + b.helloInfo.resetText + ', neden: ' +
            b.helloInfo.reasonText + ', ardışık ' + p[26] + (p[23] === 5 ? ' · BAKIM MODU' : ''), p[23] === 5 ? 'cr' : 'ok');
      /* H-102: bu beynin ilk oturumu ve kart READY: kart başka bir PC'nin (eski sekme, önceki sayfa) dünyasıyla sürüyor. Kart
         READY'de HELLO'yu yalnız anahtar yenilemesi sayar; PC 500 ms'den kısa sustuysa senkron istemez, robotlar eski dünyaya
         göre yönetilir ve yeni sayfanın robotları hiç yürümez (SIL-18). PC RELINK_QUIET_MS susar: kart SAFE'e geçer, dönüşte
         tam senkron (LINK) ister, dünya bu PC'den kurulur (H-96 yolu). */
      if (!b.ls.ever && p[23] === 3) {
        b.ls.quietUntil = b.now + RELINK_QUIET_MS;
        b.log('PC: kart başka bir PC\'nin dünyasıyla READY: ' + (RELINK_QUIET_MS / 1000) + ' s susup tam senkron bekleniyor', 'wr');
      }
      b.ls.ever = true;
      if (opts.hello) opts.hello(b.helloInfo);
    } else if (t === 0x82) {                                  // SYNC_REQ
      b.stats.syncs++;
      const reason = p[0], sid = p[1];
      b.log('PC: SYNC_REQ ' + ['', 'BOOT', 'LINK', 'QUAKE', 'VALIDATE_FAIL', 'RECOVERY'][reason] + ' (' + sid + ')', 'wr');
      if (reason === 1) {                                     // kart yeniden başladı: YR görevleri ve engel kimlikleri kartta yok
        for (let r = YR_FIRST; r <= W_ROBOTS; r++) b.qt[r] = { phase: 0, e: 255, x: NODE_NONE, kind: 0 };
        b.reannounce = !!(b.sim.q && b.sim.q.obs.length);
      }
      if (reason !== 3 && reason !== 4) { b.ls.quietUntil = 0; b.ls.awaitUntil = 0; }   // tam senkron başladı: sessizlik amacına ulaştı (H-96, SIL-29)
      if (reason !== 3 && reason !== 4) {                     // tam senkron: kart eski GRANT'ları siler, ayna da
        /* Senkrondan önce yazılıp cevabı gelmemiş giriş olayları (ENTER_*) ve RELEASE'ler bayattır: robotun yeri ve kaynakları
           senkronun anlık görüntüsünde. Yeniden gönderilirse kart onları sıfırlanmış GRANT kuşağına göre değerlendirip ihlal
           sayıyordu (13.12.2026, SIL-23; kartta SVS-10 / 11). Kuşak 1'den yeniden başlar: eski kuşak numaraları da unutulur. */
        b.pending.forEach((pd, seq) => {
          const enter = pd.type === P2B.EVENT && [RSV.EV.ENTER_LANE, RSV.EV.ENTER_NODE, RSV.EV.ENTER_SAFETY].includes(pd.payload[3]);
          if (enter || pd.type === P2B.RELEASE) { b.pending.delete(seq); b.stats.staleDropped++; }
        });
        b.dropGen.fill(-1);
        b.seenGrant.fill(0);
        b.grants = [];
        w.rs.fill(0); w.ro.fill(0);
        for (let r = 1; r <= W_ROBOTS; r++) {
          const R = w.robot[r], bot = b.sim.bots[r];
          R.grant_gen = 0; R.need = []; R.route = []; R.goal = NODE_NONE; R.ev_seen = 0;
          if (bot.active) { const x = RSV.world_pose_res(w, r); w.rs[x] = 2; w.ro[x] = r; bot.queue = []; }
        }
      }
      syncParts(sid, reason === 1);
    } else if (t === 0x83) {                                  // GRANT
      const r = p[0], gen = p[1], k = p[2], need = p.slice(3, 3 + k);
      if (b.dropGen[r] === gen) {                             // ROUTE ile bırakılmış kuşağın geç gelen tekrarı: kart onu çoktan geri aldı
        b.log('PC: ' + RSV.rn(r) + ' bırakılmış GRANT kuşağı ' + gen + ' yok sayıldı', 'wr');
        return;
      }
      b.dropGen[r] = -1;
      b.stats.grants++;
      const pz0 = b.sim.bots[r].pose;
      if (k === 1 && pz0.k === 'lane' && !pz0.safe && need[0] === map_safe(pz0.e)) {
        RSV.reserve_drop_unentered(w, r);                   // kart engelin önündeki robotun girilmemişlerini bırakıp çekti (H-69)
        b.grants[r] = null;
      }
      if (b.carried[r] && k === 1) {                         // K-24: platformdaki robota park GRANT'ı: kartta yeri park kavşağı
        const R = w.robot[r], E = EDGES.find(e => e.kind === EK.SPUR && (e.a === need[0] || e.b === need[0]));
        Object.assign(R, { edge: NODE_NONE, safe: 0, from: E ? (E.a === need[0] ? E.b : E.a) : R.from, goal: need[0], route: [need[0]] });
      }
      RSV.reserve_commit(w, r, need);
      w.robot[r].grant_gen = gen;
      b.seenGrant[r] = gen;
      const bot = b.sim.bots[r], pz = bot.pose;
      if (bot.holdWhy !== 4 && !(bot.carried && bot.holdWhy === 1)) bot.hold = false;   // STOP'tan sonra yeni GRANT: kart izin veriyor
                                                               // (FAULT kilidi hariç; YR'nin taşıdığı STOP'taki robot STOP'ta kalır, K-26)
      if (k === 1 && pz.k === 'lane' && !pz.safe && need[0] === map_safe(pz.e)) {   // güvenlik şeridine çekil
        if (b.sim.pullOver(r, 0, gen) && b.sim.q && b.sim.q.obsOn(pz.e)) b.sim.q.yielded(r, 0);   // engelli kenar: YR'ye yol (QA_YIELD)
      }
      else b.grants[r] = { gen: gen, need: need };
    } else if (t === 0x84) {                                  // ROUTE
      const r = p[0], pur = p[2], ref = (p[3] << 8) | p[4], n = p[5], nodes = p.slice(6, 6 + n);
      b.stats.routes++;
      const R = w.robot[r], bot = b.sim.bots[r];
      if (pur === 9 && bot.pose.k === 'lane') {              // BACKOFF: aynı şeritte yön değiştir
        const pz = bot.pose; pz.d = 1 - pz.d; pz.c = (EDGES[pz.e].len - 2 * D.HB) - pz.c;
        R.dir = 1 - R.dir; R.from = nodes[0];
        R.route = nodes.slice(1);
      } else {
        /* nodes[0], kartın ROUTE'u gönderdiği andaki karar düğümüdür. Hat gecikmesinde robot o arada ilerlemiş olabilir
           (kart: ROUTE sonra ENTER; PC: ENTER sonra ROUTE). Rota robotun bugünkü karar düğümünden sonrası olarak uygulanır:
           geçilen düğümler atlanır, kart olayları aynı sırayla işleyince aynı rotaya varır (HIL-05, 06.12.2026). */
        const k = nodes.indexOf(R.from);
        R.route = nodes.slice(k >= 0 ? k + 1 : 1);
      }
      R.goal = nodes.length ? nodes[nodes.length - 1] : R.from;
      if (PUR_STATE[pur] !== undefined) {
        b.dsp.rb[r].state = PUR_STATE[pur];
        if (ref) {
          /* İş başka robota geçti (kart onu sıraya döndürüp yeniden atadı: yolsuz, seçimden çıkan ya da kurtarılan yüksüz
             robot). Eski sahibin aynası silinir; yoksa senkronda aynı iş iki robotta görünürdü. */
          for (let q = 1; q < YR_FIRST; q++) {
            if (q === r || b.dsp.rb[q].job !== ref) continue;
            b.dsp.rb[q].job = 0;
            if (b.ld[q] && pur === 1) b.hand[q] = ref;      // A6 devir: kutu yeni robot alana dek eski robotta
          }
          b.dsp.rb[r].job = ref;
        } else if (pur === 3 && !b.ld[r]) {
          b.dsp.rb[r].job = 0;                                // yüksüz robot parka: kartta işi sıraya döndü (K-25)
        }
      }
      if (r >= YR_FIRST && n >= 1) {                         // YR görevi: quake_ctrl assign / restock_or_base (DETOUR, BACKOFF değiştirmez)
        if ((pur === 4 || pur === 6) && n >= 2) b.qt[r] = { phase: 1, e: map_edge_between(nodes[n - 2], nodes[n - 1]), x: nodes[n - 2], kind: pur === 4 ? 0 : 1 };
        else if (pur === 5) b.qt[r] = { phase: 3, e: 255, x: nodes[n - 1], kind: 0 };
        else if (pur === 7) b.qt[r] = { phase: 0, e: 255, x: NODE_NONE, kind: 0 };
        else if (pur === 10) {                               // K-24 kurtarma: ref = kurtarılan; ilk ROUTE vinç noktasına, LIFTED sonrası park kavşağına
          if (b.qt[r].rescue === ref && b.qt[r].phase === 4) b.qt[r].x = nodes[n - 1];
          else b.qt[r] = { phase: 1, e: 255, x: nodes[n - 1], kind: 0, rescue: ref };
        }
      }
      const pend = b.grants[r];                              // fiziğin henüz almadığı GRANT (ROUTE ondan sonra geldi)
      b.grants[r] = null;
      if (pend) {
        pend.need.forEach(x => { if (!bot.queue.includes(x)) bot.queue.push(x); });
        b.dropGen[r] = pend.gen;                             // bu kuşağın yolda olan tekrarı gelirse yok sayılır (08_Protokol kural 2)
      }
      b.sim.rerouted(r);                                     // ayrılmış ama girilmemişleri (alınmamış GRANT'ınkiler dahil) RELEASE eder
      if (b.sim.q) b.sim.q.route(r, pur);
    } else if (t === 0x85) {                                  // STOP: neden 1 OPERATOR, 2 LINK, 3 SAFE, 4 FAULT, 5 VALIDATE, 6 ROBOT_FAULT (A7)
      const target = p[0], gen = p[1];
      b.stats.stops++;
      for (let r = 1; r <= W_ROBOTS; r++) {
        if (target !== 0xFF && target !== r) continue;
        const bot = b.sim.bots[r];
        if (gen === b.resumedStop[r]) continue;                // RESUME'dan önce yola çıkmış tekrar: o STOP kalktı
        if (b.seenStop[r] !== gen || !bot.hold) {
          if (!bot.hold || bot.holdWhy !== 4) bot.holdWhy = p[2];   // yeni STOP; tekrarı nedeni ezmez, FAULT kilidi korunur
        }
        b.seenStop[r] = gen;
        bot.hold = true;
      }
    } else if (t === 0x86) {                                  // SPEED; SAFE dışı neden: kart READY'ye döndü, SAFE kaynaklı STOP'lar kalkar
      b.sim.speed = p[0] / 100;
      if (b.reannounce && p[1] !== 3) { b.reannounce = false; b.sim.q.reannounce(); }
      if (b.reannounceMissing && p[1] !== 3 && b.sim.q) { b.reannounceMissing = false; b.sim.q.reannounceMissing(); }   // NOT_READY almış engeller
      if (p[1] !== 3) {
        for (let r = 1; r <= W_ROBOTS; r++) {
          const bot = b.sim.bots[r];
          if (bot.hold && (bot.holdWhy === 2 || bot.holdWhy === 3 || bot.holdWhy === 5)) bot.hold = false;
        }
      }
    } else if (t === 0x87 || t === 0x88) {                    // ACK / NACK
      const seq = (p[0] << 8) | p[1];
      const cmd = b.pending.get(seq);
      if (t === 0x87 && cmd && cmd.type === P2B.RESUME_REQ) {  // operatörün RESUME'u uygulandı: operatör STOP'u kalkar (14_PC_Simulator)
        for (let r = 1; r <= W_ROBOTS; r++) {
          const bot = b.sim.bots[r];
          if ((cmd.payload[0] === 0xFF || cmd.payload[0] === r) && bot.hold && bot.holdWhy === 1) { bot.hold = false; b.resumedStop[r] = b.seenStop[r]; }
        }
      }
      b.pending.delete(seq);
      // ACK bilgi alanı: engel kimliği (0 reddedildi). İkinci değer NACK kodunun adı: NOT_READY yan etkisizdir (kart senkronda /
      // SAFE'te), çağıran yeniden deneyebilir (13.12.2026); cevapsız kalmada (3 deneme) ikinci değer yoktur.
      if (cmd && cmd.cb) cmd.cb(t === 0x87 ? ((p[4] << 8) | p[5]) : 0, t === 0x87 ? 'ACK' : (NACKN[p[3]] || String(p[3])));
      if (t === 0x87) b.stats.acks++;
      else {
        const n = NACKN[p[3]] || p[3];
        b.stats.nacks[n] = (b.stats.nacks[n] || 0) + 1;
        b.log('PC: NACK ' + n + ' (tip ' + p[2] + ', SEQ ' + seq + ')', 'cr');
        /* kartın reddettiği iş (QUEUE_FULL, BAD_ARG) PC'nin listesinden çıkar: listede kalsaydı WORLD_SYNC kartın senkron
           tamponundan (SYNC_JOB_MAX 32) fazla iş taşır, END tutmaz, kart senkronu sonsuz yeniden isterdi (H-77) */
        if (cmd && cmd.type === P2B.JOB) {
          const id = (cmd.payload[0] << 8) | cmd.payload[1];
          b.jobs.delete(id);
          if (opts.jobRejected) opts.jobRejected(id, n);
        }
      }
    } else if (opts.other) {
      opts.other(v);                                          // telemetri (HEALTH, SCENE_R/S, TRACE, LAT, QUAKE, SEIS): çağırana
    }
  }
  b.recv = bytes => { LSC.rxMask(b.ls.rx, LSC.LS.DIR_BOARD, b.fr); FC.framePush(b.fr, bytes, b.now, 0, onWire); };
  /* A2: yeni uzun dönem anahtarı karta yükler (KEY_SET, oturum anahtarıyla). ACK gelince bu anahtar geçerli olur ve HELLO
     yenilenir (kart READY'de HELLO'yu yalnız anahtar yenilemesi sayar, senkron istemez). cb(1) başarı, cb(0) NACK / cevapsız. */
  b.keySet = (key, cb) => {
    const k = Array.from(key);
    setKeys([b.key(), k]);                                    // ACK kaybolsa da kart yenisini kullanıyor olabilir: o da denenir
    const seq = send(P2B.KEY_SET, k);
    const p = b.pending.get(seq);
    if (!p) { if (cb) cb(0); return; }
    p.cb = ok => {
      if (ok) {
        setKeys([k]);
        b.log('PC: kart yeni anahtarı aldı: HELLO yeni anahtarla yenileniyor', 'ok');
        b.ls.prevSession = b.session;                         // aynı oturum döner: kaldığı yerden sürer (onFrame)
        b.session = 0;
        b.ls.held = [];
        b.ls.conv = [];
        b.hello();
        b.ls.reAt = b.now || 1;
      } else {
        b.log('PC: kart anahtarı almadı (NACK ya da cevapsız): eski anahtar sürüyor', 'cr');
      }
      if (cb) cb(ok ? 1 : 0);
    };
  };
  b.resume = target => send(P2B.RESUME_REQ, [target]);
  /* CONFIG (08_Protokol 4.1): deadlock_prevent ve flags b0 = kartın kilitlenme çözümü kapalı. Yalnız deney / test: önleme ve
     çözüm kapalıyken kilitlenme sürer, 10 s sonra kurtarıcı gelir (K-24, SIL-11). Diğer alanlar kartta kullanılmaz (0). */
  /* fleet (K-25): bit k = robot k+1 çalışsın; verilirse CONFIG 12 bayt, verilmezse 11 bayt (seçim değişmez). */
  b.config = (prevent, resolveOff, fleet) => send(P2B.CONFIG, [0, 0, 0, 0, 0, 0, 2, 0, 0, prevent ? 1 : 0, resolveOff ? 1 : 0]
                                                              .concat(fleet === undefined ? [] : [fleet & 0x3F]));
  b.stopReq = target => send(P2B.STOP_REQ, [target, 1]);
  b.maintClear = () => send(P2B.MAINT_CLEAR, [0x4D, 0x43]);    // 'MC': bakım modundan çıkış (09_Watchdog 8)
  b.inject = (kind, arg, dur) => send(P2B.INJECT, [kind, (arg >> 8) & 0xFF, arg & 0xFF, (dur >> 8) & 0xFF, dur & 0xFF]);
  b.unhold = target => { for (let r = 1; r <= W_ROBOTS; r++) if (target === 0xFF || target === r) b.sim.bots[r].hold = false; };
  return b;
}

const api = { pcBrain };
if (node) module.exports = api;
else root.PCB = api;
})(this);
