// SIL ve HIL senaryoları (ortak): aynı iş akışı, aynı olaylar, aynı geçme ölçütü. SIL (test_sil.js) kartın kararlarını
// host'ta, HIL (tests/hil/test_hil.js) gerçek kartta koşar. check(sim, st, brain, probe): st kart sayaçlarıdır (SIL: ctrl_sil
// 'S' satırı; HIL: HEALTH sayfa A'dan aynı adlarla). Deprem: SIL 'Q' olaylarıyla, HIL INJECT QUAKE ile (hilQuake).
// SIL-08 deprem fiziğiyle (quake_phys.js) koşar: inject [t0, tepe M×10, süre ms] SIL'de iq_step'in aynısıyla 'Q' olaylarına
// çevrilir (iqEvents), HIL'de INJECT QUAKE olur, JS eşi koşusunda (test_quake_phys.js QP-02) PC fiziği seviyeyi kendi üretir.
'use strict';
const path = require('path');
const ALGO = path.join(__dirname, '..', '..', 'tools', 'html', '19_algo');
const D = require(path.join(ALGO, 'common', 'depot.js'));
const QP = require(path.join(ALGO, 'common', 'quake_phys.js'));
const N = {};
D.NODES.forEach((n, i) => { N[n.name] = i; });

/* İş akışı: 4 s'de bir, sabit tohum (Y1/Y2 → T1/T2, ~%20 acil) */
/* Robot park yuvasında mı; yüklü mü (SIL'de PC beyni b.ld, JS eşinde dağıtıcının işi). */
function atPark(s, r) {
  const P = s.bots[r].pose;
  return P.k === 'node' && D.NODES[P.n].type === D.NODE.PARK;
}
/* Robotun işinin numarası (SIL: ROUTE'taki numara; JS eşi: iş tablosu indeksi + 1) ve iş sürüyor mu. */
function jobOf(b, r) {
  const B = b.dsp ? b.dsp.rb[r] : null;
  if (!B || !B.job) return 0;
  return b.jobs ? B.job : b.dsp.job[B.job - 1].id;
}
function jobOpen(b, id) {
  return b.jobs ? b.jobs.has(id) : b.dsp.job.some(J => J.state !== 0 && J.id === id);
}
function isLoaded(b, r) {
  if (b.ld) return !!b.ld[r];
  const B = b.dsp ? b.dsp.rb[r] : null;
  return !!(B && B.job && b.dsp.job[B.job - 1].state === 3);
}
function jobs(from, to, every, seed) {
  const ev = [];
  let id = 100, x = seed;
  const rnd = () => { x = (x * 1103515245 + 12345) & 0x7fffffff; return x / 0x7fffffff; };
  for (let t = from; t < to; t += every) {
    const p = rnd() < 0.5 ? N.A0 : N.C0, d = rnd() < 0.5 ? N.A4 : N.C4, pr = rnd() < 0.2 ? 1 : 0, k = id++;
    ev.push({ t: t, f: (s, b) => b.addJob(k, p, d, pr) });
  }
  return ev;
}

/* product.c iq_step'in 10 ms'lik eşi: [t, ev, level, m10] listesi (SIL 'Q' satırları) */
function iqEvents(t0, peak, dur) {
  const out = [];
  let level = 0;
  for (let t = 0; t <= dur + 10; t += 10) {
    const m = QP.profile(peak, dur, t);
    if (level < 2 && m >= 55) { level = 2; out.push([t0 + t, 2, 2, m]); }
    else if (level < 1 && m >= 35) { level = 1; out.push([t0 + t, 2, 1, m]); }
    else if (level === 2 && m < 45 && 2 * t > dur) { level = 1; out.push([t0 + t, 3, 1, m]); }
    else if (2 * t > dur && m < 25) { if (level) out.push([t0 + t, 4, 0, m]); break; }
  }
  return out;
}
/* Yürüyen bir taşıyıcının 25 px önüne, bulunduğu koridorun rafından kutu düşürür (düşme kenarı, dar geçit değil). */
function dropAhead(s) {
  for (let r = 1; r <= D.CARRIERS; r++) {
    const P = s.bots[r].pose;
    if (!s.bots[r].active || s.bots[r].hold || P.k !== 'lane' || P.safe || P.e > 7 || s.q.obsOn(P.e)) continue;
    const L = D.EDGES[P.e].len - 2 * D.HB;
    if (P.c < 4 || P.c > L - 40) continue;
    const pd = (P.c + 25 + D.HB) / D.EDGES[P.e].len, pos = P.d === 0 ? pd : 1 - pd;
    const rack = D.RACKS.findIndex(rk => rk.fall.includes(P.e));
    if (s.q.drop(P.e, QP.OBS.ITEM, rack, pos)) return { r: r, e: P.e };
  }
  return null;
}
/* SIL-08 / HIL-08 / QP-02 ölçütleri: kart sayaçları (st) yoksa (JS eşi) PC'ninkiler. */
function quakeCheck(s, st, b, r) {
  const q = s.q, T = ev => (q.trace.find(x => x.ev === ev) || {}).t;
  const clr = e => (q.done.find(x => x.e === e) || {});
  const down = T(3), end = T(4);
  return [[r.minSpeed === 0.3 && s.speed === 1, 'hız ' + r.minSpeed + ' → ' + s.speed],
    [!!r.ahead, 'yürüyen bir taşıyıcının önüne düşme anı bulunamadı'],
    [q.stats.falls === 2 && q.stats.damages === 1 && q.stats.rejected === 0 && r.ids === 3, 'engel: ' + q.stats.falls + ' kutu, ' + q.stats.damages + ' hasar, red ' + q.stats.rejected + ', kimlik ' + r.ids],
    [q.stats.blocked + q.stats.waitSafe >= 1 && q.stats.passed === 0, 'engel önünde duran ' + q.stats.blocked + ' (yanında bekleyen ' + q.stats.waitSafe + '), engelin içinden geçen ' + q.stats.passed],
    [r.ahead && clr(r.ahead.e).by >= 7, 'koridordaki kutuyu YR kaldırmadı'],
    [clr(D.Z1).by >= 7 && down !== undefined && clr(D.Z1).t > down, 'Z1 kutusu: ' + JSON.stringify(clr(D.Z1)) + ', bölge açılışı ' + down],
    [clr(D.Z2).by >= 7 && end !== undefined && clr(D.Z2).t > end, 'Z2 hasarı: ' + JSON.stringify(clr(D.Z2)) + ', deprem bitişi ' + end],
    [q.obs.length === 0 && q.stats.cleared === 3 && q.stats.byOperator === 0, 'kalan engel ' + q.obs.length + ', YR kaldırdı ' + q.stats.cleared],
    [q.stock.every(x => x === QP.STOCK) && q.stats.restocked === 2, 'raf stoğu ' + q.stock.join('/') + ', yerine konan ' + q.stats.restocked],
    [s.bots[7].pose.k === 'node' && s.bots[7].pose.n === 19 && s.bots[8].pose.k === 'node' && s.bots[8].pose.n === 20, 'YR üste değil: ' + JSON.stringify([s.bots[7].pose, s.bots[8].pose])],
    [st.violations === 0 && st.invariant === 0 && s.inv.length === 0, 'ihlal ' + st.violations + ', değişmez ' + st.invariant + ', PC aynası ' + s.inv.length],
    [!b.stats || (b.stats.lost === 0 && Object.keys(b.stats.nacks).length === 0), 'NACK / cevapsız ' + (b.stats ? JSON.stringify(b.stats.nacks) + ' / ' + b.stats.lost : '')],
    [st.jobs_done >= 6, 'biten iş ' + st.jobs_done]];
}
function quakeProbe(t, s, r) {
  r.minSpeed = Math.min(r.minSpeed === undefined ? 1 : r.minSpeed, s.speed);
  if (!r.ahead && t >= 17000 && t < 24000 && s.q.level === 2) r.ahead = dropAhead(s);
  if (t === 18000) s.q.drop(D.Z1, QP.OBS.ITEM, 0);
  if (t === 19000) s.q.drop(D.Z2, QP.OBS.DAMAGE, 2);
  if (t === 26000) r.ids = s.q.obs.filter(o => o.id).length + s.q.done.length;
}

const SIL20_KEY = [0x5A, 0x11, 0xC3, 0x07, 0x9E, 0x42, 0x6B, 0xD0, 0x18, 0xF4, 0x3A, 0x85, 0x2C, 0x71, 0xE6, 0x9B];   // SIL-20: yüklenecek anahtar
const SIL = [
  { id: 'SIL-01', title: 'Açılış, senkron, 120 s iş akışı', dur: 120000, events: jobs(2000, 110000, 4000, 11),
    check: (s, st, b, r) => [[st.mode === 2, 'mod READY'], [st.violations === 0 && st.invariant === 0, 'ihlal ' + st.violations + ', değişmez ' + st.invariant],
      [s.inv.length === 0, 'PC aynası değişmez ihlali ' + s.inv.length], [st.jobs_done >= 15, 'biten iş ' + st.jobs_done], [b.stats.lost === 0, 'cevapsız komut ' + b.stats.lost],
      [Object.keys(b.stats.nacks).length === 0, 'NACK ' + JSON.stringify(b.stats.nacks)]] },
  /* SIL-02: STOP 4 s sürer (06.12.2026'dan beri 5 s'de kurtarıcı yoldan çeker, K-26; bu senaryo STOP / RESUME'u sınar). */
  { id: 'SIL-02', title: 'Operatör STOP ve RESUME', dur: 40000, events: jobs(2000, 30000, 4000, 12).concat([
      { t: 15000, f: (s, b, r) => { r.pos = s.pos(3).join(','); b.stopReq(3); } },
      { t: 19000, f: (s, b, r) => { r.held = s.pos(3).join(','); b.resume(3); } }]),
    check: (s, st, b, r) => [[st.violations === 0 && st.invariant === 0, 'ihlal'], [b.stats.stops >= 1, 'STOP gelmedi'], [r.held === r.after, 'STOP sırasında R3 kıpırdadı'],
      [!(s.bots[3].hold && b.w.robot[3].route.length), 'RESUME sonrası R3 rotası varken tutuluyor (GRANT gelmedi)'],
      [st.jobs_done >= 2, 'biten iş ' + st.jobs_done]],
    probe: (t, s, r) => { if (t === 18990) r.after = s.pos(3).join(','); } },
  { id: 'SIL-03', title: 'Bağlantı kopması 1,2 s', dur: 40000, events: jobs(2000, 30000, 4000, 13), silent: [15000, 16200],
    check: (s, st, b, r) => [[st.safe >= 1, 'SAFE olmadı'], [st.syncs >= 2, 'LINK senkronu olmadı (' + st.syncs + ')'], [st.mode === 2, 'READY\'ye dönmedi'],
      [s.bots.slice(1, 7).every(x => !(x.hold && b.w.robot[x.r].route.length)), 'kesintiden sonra rotası olan robot hâlâ tutuluyor'],
      [st.violations === 0 && st.invariant === 0, 'ihlal ' + st.violations + ', değişmez ' + st.invariant], [st.jobs_done >= 2, 'biten iş ' + st.jobs_done]] },
  { id: 'SIL-04', title: 'Deprem L1 → L2 → bitiş', dur: 45000, events: jobs(2000, 35000, 4000, 14),
    quake: [[10000, 2, 1], [14000, 2, 2], [24000, 3, 1], [30000, 4, 0]], hilQuake: [10000, 60, 20000],
    check: (s, st, b, r) => [[r.minSpeed === 0.3 && s.speed === 1, 'hız ' + r.minSpeed + ' → ' + s.speed], [st.syncs >= 2, 'deprem denetim senkronu yok'],
      [st.violations === 0 && st.invariant === 0, 'ihlal'], [st.quarantines === 0, 'karantina ' + st.quarantines], [st.jobs_done >= 3, 'biten iş ' + st.jobs_done]],   // 4 taşıyıcı: 6 taşıyıcıdaki eşiğin (4) üçte ikisi, yukarı yuvarlandı
    probe: (t, s, r) => { r.minSpeed = Math.min(r.minSpeed === undefined ? 1 : r.minSpeed, s.speed); } },
  { id: 'SIL-06', title: 'STOP, robotun kullanılmamış GRANT\'ı varken', dur: 40000, events: jobs(2000, 30000, 4000, 16),
    check: (s, st, b, r) => [[r.stopped > 0, 'uygun an (GRANT alınmış, girilmemiş) bulunamadı'], [r.frozen === true, 'STOP sırasında R3 kıpırdadı'],
      [r.moved !== undefined, 'RESUME sonrası R3 5 s içinde kıpırdamadı'], [st.violations === 0 && st.invariant === 0, 'ihlal'],
      [st.jobs_done >= 2, 'biten iş ' + st.jobs_done]],
    probe: (t, s, r) => {
      const B = s.bots[3];
      if (!r.stopped && t > 8000 && B.queue.length > 0 && !B.hold) { s.brain.stopReq(3); r.stopped = t; }
      if (r.stopped && t === r.stopped + 1000) r.p0 = s.pos(3).join(',');
      if (r.stopped && t === r.stopped + 3000) { r.frozen = s.pos(3).join(',') === r.p0; s.brain.resume(3); }
      if (r.stopped && r.moved === undefined && t > r.stopped + 3000 && t <= r.stopped + 8000 && s.pos(3).join(',') !== r.p0) r.moved = t - r.stopped - 3000;
    } },
  { id: 'SIL-07', title: 'STOP şerit ortasında, RESUME', dur: 40000, events: jobs(2000, 30000, 4000, 17),
    check: (s, st, b, r) => [[r.stopped > 0, 'R3 şerit ortasında yakalanamadı'], [r.frozen === true, 'STOP sırasında R3 kıpırdadı'],
      [r.moved !== undefined, 'RESUME sonrası R3 5 s içinde kıpırdamadı'], [st.violations === 0 && st.invariant === 0, 'ihlal'],
      [st.jobs_done >= 2, 'biten iş ' + st.jobs_done]],
    probe: (t, s, r) => {
      const B = s.bots[3], P = B.pose;
      if (!r.stopped && t > 8000 && P.k === 'lane' && P.c > 8 && P.c < 30 && !B.hold) { s.brain.stopReq(3); r.stopped = t; }
      if (r.stopped && t === r.stopped + 1000) r.p0 = s.pos(3).join(',');
      if (r.stopped && t === r.stopped + 3000) { r.frozen = s.pos(3).join(',') === r.p0; s.brain.resume(3); }
      if (r.stopped && r.moved === undefined && t > r.stopped + 3000 && t <= r.stopped + 8000 && s.pos(3).join(',') !== r.p0) r.moved = t - r.stopped - 3000;
    } },
  { id: 'SIL-08', title: 'Deprem ve yol açma: düşme, engel, YR, raf', dur: 90000, events: jobs(2000, 60000, 4000, 18), yr: true, qphys: true,
    inject: [10000, 68, 24000], hilQuake: [10000, 68, 24000], check: quakeCheck, probe: quakeProbe },
  { id: 'SIL-09', title: 'Uzun koşu: iki deprem, rastgele düşmeler', dur: 210000, events: jobs(2000, 120000, 4000, 19), yr: true, qphys: true, auto: true,
    injects: [[10000, 68, 24000], [70000, 70, 24000]],
    check: (s, st, b, r) => {
      const q = s.q, x = q.stats;
      const home = s.bots[7].pose.k === 'node' && s.bots[7].pose.n === 19 && s.bots[8].pose.k === 'node' && s.bots[8].pose.n === 20;
      return [[x.falls + x.damages >= 4, 'düşme ' + x.falls + ' + hasar ' + x.damages], [x.passed === 0, 'engelin içinden geçen ' + x.passed],
        [q.obs.length === 0 && x.rejected === 0 && x.byOperator === 0, 'kalan engel ' + q.obs.length + ', red ' + x.rejected],
        [q.stock.every(v => v === QP.STOCK), 'raf stoğu ' + q.stock.join('/')], [home, 'YR üste değil'], [x.stalls === 0, 'STALL ' + x.stalls],
        [st.violations === 0 && st.invariant === 0 && s.inv.length === 0, 'ihlal ' + st.violations + ', değişmez ' + st.invariant + ', PC aynası ' + s.inv.length],
        [b.stats.lost === 0 && Object.keys(b.stats.nacks).length === 0, 'NACK / cevapsız ' + JSON.stringify(b.stats.nacks) + ' / ' + b.stats.lost],
        [st.jobs_done >= 15, 'biten iş ' + st.jobs_done]];
    } },
  /* SIL-10 (H-77): deprem yavaşlatırken yarım saniyede bir iş; kartın iş tablosu (32) dolar, fazlası NACK QUEUE_FULL.
     Reddedilen iş PC listesinde kalsaydı deprem sonu denetim senkronunun WORLD_SYNC'i 32'den fazla iş taşır, END tutmaz,
     kart senkronu sonsuz yeniden isterdi (sayfada ~230 SYNC_REQ görüldü). Ölçüt: senkron 2 (açılış + deprem sonu). */
  { id: 'SIL-10', title: 'İş tablosu dolu iken deprem sonu senkronu', dur: 120000, events: jobs(2000, 60000, 500, 20), yr: true, qphys: true,
    inject: [10000, 68, 24000], hilQuake: [10000, 68, 24000],
    check: (s, st, b, r) => [[(b.stats.nacks.QUEUE_FULL || 0) > 0, 'iş tablosu dolmadı (QUEUE_FULL yok): senaryo sınamıyor'],
      [st.syncs === 2, 'senkron ' + st.syncs + ' (açılış + deprem sonu = 2 beklenir)'], [b.jobs.size <= 32, 'PC iş listesi ' + b.jobs.size + ' > 32'],
      [st.violations === 0 && st.invariant === 0 && s.inv.length === 0, 'ihlal ' + st.violations + ', değişmez ' + st.invariant + ', PC aynası ' + s.inv.length],
      [b.stats.lost === 0, 'cevapsız ' + b.stats.lost], [st.jobs_done >= 15, 'biten iş ' + st.jobs_done]] },
  /* SIL-11 (K-24): kilitlenme kartın kendi yöntemiyle çözülemezse kurtarıcı gelir. Deney anahtarı: CONFIG ile önleme ve kartın
     çözümü kapalı (AT-04'teki gibi); yoğun iş akışında kilitlenme oluşur, 10 s sürünce en yakın YR robotu vinçle şeridinden
     çeker, en yakın boş parka taşır, bırakır, üssüne döner. Ölçüt: kilitlenme ≥ 1, her çekilen bırakıldı, platformda kalan yok,
     YR'ler üste, ihlal / değişmez / PC aynası / cevapsız 0, ≥ 10 iş (kurtarmadan sonra akış sürer). */
  /* drain (06.12.2026, HIL-11): 150 s dolduğunda bir kurtarma sürüyorsa koşu en çok 30 s daha sürer, yeni olay yok;
     ölçütler aynı (her çekilen bırakıldı, YR'ler üste). Kartta ikinci çözülemeyen kilitlenme 138 s'de çıktı, kurtarma 150 s'de
     yoldaydı: kesim kurtarmayı yarıda bırakıyordu. settled: iki YR üssünde ve platformda robot yok. */
  { id: 'SIL-11', title: 'Çözülemeyen kilitlenmede kurtarma', dur: 150000, yr: true, qphys: true, drain: 30000,
    settled: s => s.bots[7].pose.k === 'node' && s.bots[7].pose.n === 19 && s.bots[8].pose.k === 'node' && s.bots[8].pose.n === 20 &&
      s.bots.every(x => !x || !x.carried),
    events: [{ t: 3000, f: (s, b) => b.config(0, 1) }].concat(jobs(4000, 120000, 1500, 31)),
    check: (s, st, b, r) => {
      const q = s.q.stats, home = s.bots[7].pose.k === 'node' && s.bots[7].pose.n === 19 && s.bots[8].pose.k === 'node' && s.bots[8].pose.n === 20;
      return [[st.deadlocks >= 1, 'kilitlenme oluşmadı: senaryo sınamıyor'], [q.lifted >= 1 && q.dropped === q.lifted, 'kurtarma: çekilen ' + q.lifted + ', bırakılan ' + q.dropped],
        [s.bots.every(x => !x || !x.carried), 'platformda kalan robot var'], [home, 'YR üste değil'],
        [st.violations === 0 && st.invariant === 0 && s.inv.length === 0, 'ihlal ' + st.violations + ', değişmez ' + st.invariant + ', PC aynası ' + s.inv.length],
        [b.stats.lost === 0, 'cevapsız ' + b.stats.lost], [st.jobs_done >= 10, 'biten iş ' + st.jobs_done]];
    } },
  /* SIL-12 (K-25): robot seçimi. t = 1,5 s'de R2 ve R4 seçimden çıkar (CONFIG fleet 0x05): iş almazlar, parkta kalırlar.
     R1 yüklüyken (t > 40 s) seçimden çıkar: yüküyle parka gider, yük üstünde kalır; 20 s sonra yeniden seçilince önce yükünü
     teslim eder. Ölçüt: R2 / R4 0 iş ve parkta; R1 parka yüklü vardı; yeniden seçilince 25 s içinde teslim (yeni iş almadan);
     ihlal / değişmez / cevapsız 0; ≥ 8 iş. */
  { id: 'SIL-12', title: 'Robot seçimi: R2, R4 çalışmaz; yüklü R1 parka, sonra önce teslim', dur: 110000,
    events: [{ t: 1500, f: (s, b) => b.config(1, 0, 0x05) }].concat(jobs(3000, 95000, 2500, 41)),
    check: (s, st, b, r) => [[(s.bots[2].jobs || 0) === 0 && (s.bots[4].jobs || 0) === 0, 'seçilmeyen robot iş yaptı: R2 ' + (s.bots[2].jobs || 0) + ', R4 ' + (s.bots[4].jobs || 0)],
      [atPark(s, 2) && atPark(s, 4) && r.r2r4Moved !== true, 'R2 / R4 parktan çıktı'],
      [r.offAt > 0, 'R1 yüklüyken yakalanamadı (senaryo sınamıyor)'], [r.parkLoaded > 0, 'R1 parka yüklü varmadı'],
      [r.delivered > 0 && r.delivered - r.onAt <= 25000, 'yeniden seçilince teslim yok ya da geç (' + (r.delivered - r.onAt) + ' ms)'],
      [r.pickedBeforeDeliver !== true, 'teslimden önce yeni yük aldı'],
      [st.violations === 0 && st.invariant === 0 && s.inv.length === 0, 'ihlal ' + st.violations + ', değişmez ' + st.invariant],
      [b.stats.lost === 0, 'cevapsız ' + b.stats.lost], [st.jobs_done >= 8, 'biten iş ' + st.jobs_done]],
    probe: (t, s, r) => {
      if (t > 3000 && (!atPark(s, 2) || !atPark(s, 4))) r.r2r4Moved = true;
      if (!r.offAt && t > 40000 && isLoaded(s.brain, 1) && s.bots[1].pose.k === 'lane') { s.brain.config(1, 0, 0x04); r.offAt = t; r.jobs1 = s.bots[1].jobs || 0; }
      if (r.offAt && !r.parkLoaded && atPark(s, 1) && isLoaded(s.brain, 1)) r.parkLoaded = t;
      if (r.parkLoaded && !r.onAt && t >= r.offAt + 20000) { s.brain.config(1, 0, 0x05); r.onAt = t; }
      if (r.onAt && !r.delivered && (s.bots[1].jobs || 0) > r.jobs1) r.delivered = t;
      if (r.onAt && !r.delivered && s.bots[1].dwellKind === 'load' && s.bots[1].dwell > 0) r.pickedBeforeDeliver = true;
    } },
  /* SIL-13 (K-26): STOP'taki robot 5 s sonra yoldan çekilir. R1 şerit ortasında STOP; 4,9 s'de hâlâ yerinde ve istek yok;
     5,0–5,3 s'de kurtarma isteği (YR görevi); YR R1'i vinçle alır, en yakın boş parka bırakır; R1 STOP'ta kalır (kendi
     başına iş almaz, kıpırdamaz). 8 s sonra DEVAM: R1 yeniden çalışır. Ölçüt: hepsi + ihlal / değişmez / cevapsız 0, YR'ler üste. */
  { id: 'SIL-13', title: 'STOP 5 s: kurtarıcı yoldan çeker, robot STOP\'ta kalır', dur: 100000, yr: true, qphys: true,
    events: jobs(2000, 85000, 3000, 43),
    check: (s, st, b, r) => {
      const home = s.bots[7].pose.k === 'node' && s.bots[7].pose.n === 19 && s.bots[8].pose.k === 'node' && s.bots[8].pose.n === 20;
      return [[r.stopped > 0, 'R1 şerit ortasında yakalanamadı'], [r.still === true && r.early !== true, '5 s dolmadan kıpırdadı ya da kurtarma istendi'],
        [r.req > 0 && r.req - r.stopped >= 5000 && r.req - r.stopped <= 5300, 'kurtarma isteği ' + (r.req - r.stopped) + ' ms (beklenen 5000–5300)'],
        [r.lift > 0 && r.inPark > 0, 'R1 çekilmedi / parka bırakılmadı'], [r.heldInPark === true, 'R1 parkta STOP\'ta kalmadı'],
        [r.idleWhileStopped !== false, 'STOP\'taki R1 iş aldı ya da kıpırdadı'], [r.resumed > 0 && r.workAfter > 0, 'DEVAM sonrası R1 çalışmadı'],
        [home, 'YR üste değil'], [st.violations === 0 && st.invariant === 0 && s.inv.length === 0, 'ihlal ' + st.violations + ', değişmez ' + st.invariant],
        [b.stats.lost === 0, 'cevapsız ' + b.stats.lost], [st.jobs_done >= 5, 'biten iş ' + st.jobs_done]];
    },
    probe: (t, s, r) => {
      const B = s.bots[1], P = B.pose;
      if (!r.stopped && t > 8000 && P.k === 'lane' && P.c > 8 && P.c < 30 && !B.hold) { s.brain.stopReq(1); r.stopped = t; }
      if (r.stopped && t === r.stopped + 1000) r.p0 = s.pos(1).join(',');
      if (r.stopped && t === r.stopped + 4900) r.still = s.pos(1).join(',') === r.p0;
      const yrT = y => (s.brain.qTask ? s.brain.qTask(y) : { rescue: 0 });
      if (r.stopped && !r.req && (yrT(7).rescue === 1 || yrT(8).rescue === 1)) { r.req = t; if (t < r.stopped + 4900) r.early = true; }
      if (r.stopped && !r.lift && B.carried) r.lift = t;
      if (r.lift && !r.inPark && !B.carried && atPark(s, 1)) { r.inPark = t; r.pPark = s.pos(1).join(','); }
      if (r.inPark && t === r.inPark + 3000) r.heldInPark = !!B.hold && s.pos(1).join(',') === r.pPark;
      if (r.inPark && !r.resumed && t < r.inPark + 8000 && (s.pos(1).join(',') !== r.pPark || (B.dwell > 0))) r.idleWhileStopped = false;
      if (r.inPark && !r.resumed && t >= r.inPark + 8000) { s.brain.resume(1); r.resumed = t; r.pRes = s.pos(1).join(','); }
      if (r.resumed && !r.workAfter && s.pos(1).join(',') !== r.pRes) r.workAfter = t;
    } },
  /* SIL-14 (K-25 / K-26, PC'nin iş aynası, 06.12.2026): yüke giden (yüksüz) bir taşıyıcı seçimden çıkarılır; 15 s sonra
     yeniden seçilir. Sonra yüke giden başka bir yüksüz taşıyıcı şerit ortasında STOP'la durdurulur; 5 s sonra kurtarıcı onu parka
     taşır, 3 s sonra DEVAM. İkisinde de kart işi sıraya döndürür ve başka robota verir. Kart modunda bulunan hata: PC beyni eski
     sahibin aynasındaki işi silmiyordu (senkronda aynı iş iki robotta görünürdü). Ölçüt: PC aynasında hiçbir iş iki robotta
     görünmez (test_sil.js genel değişmezi), kapatılan / kurtarılan robotun aynasında parkta iş kalmaz, seçimden çıkanın işini
     başka robot alır (kurtarılanınki boş robot yoksa DEVAM'dan sonra yine ona verilebilir: bilgi, ölçüt değil);
     ihlal / değişmez / cevapsız 0; YR'ler üste; ≥ 8 iş. */
  { id: 'SIL-14', title: 'Yüksüz robot seçimden çıkar ve STOP\'la kurtarılır: iş başka robota geçer', dur: 110000, yr: true, qphys: true,
    events: jobs(2000, 95000, 2500, 47),
    check: (s, st, b, r) => {
      const home = s.bots[7].pose.k === 'node' && s.bots[7].pose.n === 19 && s.bots[8].pose.k === 'node' && s.bots[8].pose.n === 20;
      return [[r.offAt > 0, 'yüke giden robot seçimden çıkarılamadı (senaryo sınamıyor)'],
        [r.offTaken > 0, 'seçimden çıkan robotun işi (' + r.offJob + ') başka robota geçmedi'],
        [r.offClean === true, 'seçimden çıkan robotun aynasında parkta iş kaldı'],
        [r.stopAt > 0, 'yüke giden robot STOP için yakalanamadı (senaryo sınamıyor)'],
        [r.lift > 0 && r.stopClean === true, 'kurtarılan yüksüz robotun aynasında parkta iş kaldı ya da kurtarılmadı'],
        [st.violations === 0 && st.invariant === 0 && s.inv.length === 0, 'ihlal ' + st.violations + ', değişmez ' + st.invariant + ', PC aynası ' + s.inv.length],
        [b.stats.lost === 0, 'cevapsız ' + b.stats.lost], [home, 'YR üste değil'], [st.jobs_done >= 8, 'biten iş ' + st.jobs_done]];
    },
    probe: (t, s, r) => {
      const M = s.brain.dsp.rb;
      const onLaneUnloaded = q => M[q].state === 3 && M[q].job && s.bots[q].pose.k === 'lane' && s.bots[q].pose.c > 8 && !s.bots[q].hold &&
                                  !isLoaded(s.brain, q);
      if (!r.offAt && t > 6000) {
        for (let q = 1; q <= 4; q++) {
          if (onLaneUnloaded(q)) { r.offR = q; r.offJob = M[q].job; s.brain.config(1, 0, 0x0F & ~(1 << (q - 1))); r.offAt = t; break; }
        }
      }
      if (r.offAt && !r.offTaken) for (let q = 1; q <= 4; q++) if (q !== r.offR && M[q].job === r.offJob) r.offTaken = t;
      if (r.offAt && !r.onAt && r.offClean === undefined && atPark(s, r.offR)) r.offClean = !M[r.offR].job;
      if (r.offAt && !r.onAt && t >= r.offAt + 15000) { s.brain.config(1, 0, 0x0F); r.onAt = t; }
      if (r.onAt && !r.stopAt && t > r.onAt + 3000) {
        for (let q = 1; q <= 4; q++) {
          if (onLaneUnloaded(q)) { r.stopR = q; r.stopJob = M[q].job; s.brain.stopReq(q); r.stopAt = t; break; }
        }
      }
      if (r.stopAt && !r.stopTaken) for (let q = 1; q <= 4; q++) if (q !== r.stopR && M[q].job === r.stopJob) r.stopTaken = t;
      if (r.stopAt && !r.lift && s.bots[r.stopR].carried) r.lift = t;
      if (r.lift && r.stopClean === undefined && !s.bots[r.stopR].carried && atPark(s, r.stopR)) { r.stopClean = !M[r.stopR].job; r.inPark = t; }
      if (r.inPark && !r.resumed && t >= r.inPark + 3000) { s.brain.resume(r.stopR); r.resumed = t; }
    } },
  /* SIL-15 (K-28 watchdog senaryolarının PC tarafı, 06.12.2026): t = 20 s'de supervisor kilidi (FAULT + STOP ALL, neden
     FAULT), 3 s sonra kart yeniden başlar (watchdog reseti gibi: yeni oturum, oturum anahtarı yok, dünya boş). PC 2 s doğrulanmış
     çerçeve görmeyince HELLO'yu yeniler; oturum değiştiği için kartın yeniden başladığını anlar, bekleyen komutları ve GRANT
     aynasını siler, açılış senkronunu yapar; READY'de FAULT STOP'u dahil bütün robotlar bırakılır, işler sürer. Kart modunda
     bulunan gerileme: FAULT STOP'u resetten sonra hiç kalkmıyordu (robotlar "Durduruldu" kaldı). */
  { id: 'SIL-15', title: 'Kart FAULT\'tan sonra yeniden başlar: PC tanır, senkronlar, robotlar sürer', dur: 80000,
    silOps: [[20000, 'X'], [23000, 'R']],
    events: jobs(2000, 70000, 3000, 51),
    check: (s, st, b, r) => [[(b.stats.resets || 0) === 1, 'PC kart resetini tanımadı (' + (b.stats.resets || 0) + ')'],
      [r.allHeld === true, 'FAULT STOP\'u bütün robotları durdurmadı'],
      [r.released > 0, 'resetten sonra robotlar bırakılmadı (FAULT tutması kaldı)'],
      [r.moved === true, 'resetten sonra robot ilerlemedi'],
      [st.jobs_done >= 3, 'resetten sonra biten iş ' + st.jobs_done],
      [st.violations === 0 && st.invariant === 0 && s.inv.length === 0, 'ihlal ' + st.violations + ', değişmez ' + st.invariant + ', PC aynası ' + s.inv.length]],
    probe: (t, s, r) => {
      const act = [1, 2, 3, 4].filter(q => s.bots[q] && s.bots[q].active);
      if (t === 19000) r.sess0 = s.brain.session;
      if (t === 22000) r.allHeld = act.every(q => s.bots[q].hold);
      if (t > 23000 && !r.released && s.brain.session && s.brain.session !== r.sess0 && act.every(q => !s.bots[q].hold)) {
        r.released = t;
        r.p0 = act.map(q => s.pos(q).join(',')).join(';');
      }
      if (r.released && !r.moved && act.map(q => s.pos(q).join(',')).join(';') !== r.p0) r.moved = true;
    } },
  /* SIL-16 (H-96, 06.12.2026; kartta FI-07): PC 3 s kartın çıktısını okumaz, yazmayı sürdürür. Kart PC'yi duyduğu için bir şey
     fark etmez; o arada verdiği ROUTE ve GRANT'lar PC'ye ulaşmaz. Kart ROUTE'u hiç, GRANT'ı 10 kez (200 ms arayla) yeniden
     gönderir: düzeltmeden önce okuma açılınca GRANT ya da ROUTE bekleyen robotlar sonsuza dek durdu (kartta FI-07 kaldı).
     Düzeltme PC'de (pcbrain.js RELINK_QUIET_MS): kartın çıktısı kaybolunca (2 s sessizlik ya da şifreli sayaçta boşluk) PC
     robotları durdurur ve 1,2 s susar; kart SAFE'e geçer, dönüşte tam senkron (LINK) ister, dünya yeniden kurulur.
     Ölçüt: kart SAFE ve LINK senkronu yaptı (senkron ≥ 2), okuma açıldıktan sonra iş akışı sürer (35 s'den sonra ≥ 2 iş),
     ihlal / değişmez / PC aynası 0. */
  { id: 'SIL-16', title: 'PC 3 s okumaz: PC susar, kart senkronlar, akış sürer', dur: 60000, yr: true, qphys: true, hilSkip: true,
    rxMute: [30000, 33000], events: jobs(2000, 50000, 3000, 62),
    check: (s, st, b, r) => {
      const done = [1, 2, 3, 4].reduce((a, q) => a + (s.bots[q].jobs || 0), 0);
      return [[st.safe >= 1 && st.syncs >= 2, 'kart SAFE ' + st.safe + ', senkron ' + st.syncs + ' (SAFE ≥ 1 ve LINK senkronu beklenir)'],
        [done - (r.j35 || 0) >= 2, 'okuma açıldıktan sonra biten iş ' + (done - (r.j35 || 0))],
        [st.violations === 0 && st.invariant === 0 && s.inv.length === 0, 'ihlal ' + st.violations + ', değişmez ' + st.invariant + ', PC aynası ' + s.inv.length]];
    },
    probe: (t, s, r) => { if (t === 35000) r.j35 = [1, 2, 3, 4].reduce((a, q) => a + (s.bots[q].jobs || 0), 0); } },
  /* SIL-17 (H-96, kartta FI-07b): PC 0,6 s okumaz. 2 s sessizlik yolu tetiklenmez; okuma açılınca kartın şifreli sayacında boşluk
     görülür (arada mühürlenen çerçeveler gelmedi). PC robotları durdurur, 1,2 s susar; kart SAFE + LINK senkronu yapar.
     Ölçüt: PC bir kez sayaç boşluğuyla yeniden bağlandı, kart SAFE ≥ 1 ve senkron ≥ 2, akış sürer, ihlal 0. */
  { id: 'SIL-17', title: 'PC 0,6 s okumaz: sayaç boşluğu, PC susar, kart senkronlar', dur: 60000, yr: true, qphys: true, hilSkip: true,
    rxMute: [30000, 30600], events: jobs(2000, 50000, 3000, 64),
    check: (s, st, b, r) => {
      const done = [1, 2, 3, 4].reduce((a, q) => a + (s.bots[q].jobs || 0), 0);
      return [[b.ls.relinks >= 1, 'PC sayaç boşluğunu görmedi (yeniden bağlanma ' + b.ls.relinks + ', boşluk ' + b.ls.rx.gap + ')'],
        [st.safe >= 1 && st.syncs >= 2, 'kart SAFE ' + st.safe + ', senkron ' + st.syncs],
        [done - (r.j35 || 0) >= 2, '35 s\'den sonra biten iş ' + (done - (r.j35 || 0))],
        [st.violations === 0 && st.invariant === 0 && s.inv.length === 0, 'ihlal ' + st.violations + ', değişmez ' + st.invariant + ', PC aynası ' + s.inv.length]];
    },
    probe: (t, s, r) => { if (t === 35000) r.j35 = [1, 2, 3, 4].reduce((a, q) => a + (s.bots[q].jobs || 0), 0); } },
  /* SIL-18 (H-103, 06.12.2026; kartta PC-K26): koşu sürerken PC değişir (sekme devri, sayfa yenileme). Eski PC bir şey demeden
     gider; yenisi aynı 10 ms'de HELLO der. Yeni PC'nin robotları parkta, iş aynası boş, iş kimlikleri yine 100'den başlar.
     Kart 500 ms susma görmediği için senkron istemez (READY'de HELLO yalnız anahtar yenilemesi): düzeltmeden önce eski
     dünyayla sürdü. Düzeltme PC'de (pcbrain.js): taze PC'nin ilk HELLO_RSP'sinde kart READY ise PC 1,2 s susar, kart SAFE'e
     geçer ve dönüşte tam senkron (LINK) ister. Ölçüt: kart yeni PC'den senkron aldı ve READY, yeni PC'yle ≥ 5 iş, ihlal 0. */
  { id: 'SIL-18', title: 'Koşu sürerken yeni PC bağlanır: kart tam senkronla yeni dünyayı alır', dur: 90000, yr: true, qphys: true, hilSkip: true,
    takeover: 30000, events: jobs(2000, 29000, 4000, 66).concat(jobs(31000, 80000, 4000, 67)),
    check: (s, st, b, r) => {
      const done = [1, 2, 3, 4].reduce((a, q) => a + (s.bots[q].jobs || 0), 0);
      return [[st.mode === 2, 'kart modu ' + st.mode + ' (READY = 2 beklenir)'],
        [b.stats.syncs >= 1, 'yeni PC senkron almadı (' + b.stats.syncs + ')'],
        [done >= 5, 'yeni PC ile biten iş ' + done],
        [st.violations === 0 && st.invariant === 0 && s.inv.length === 0, 'ihlal ' + st.violations + ', değişmez ' + st.invariant + ', PC aynası ' + s.inv.length],
        [(b.stats.nacks.QUEUE_FULL || 0) === 0 && (b.stats.nacks.BAD_ARG || 0) === 0, 'iş reddi: ' + JSON.stringify(b.stats.nacks)]];
    } },
  /* SIL-19 (H-102; kartta PC-K29): robot GRANT almadan şeride girer (sim.forceEnter, izni zaten gelmişse giriş yasaldır;
     kart BAD_STATE ile reddedene kadar 0,4 s'de bir başka robot denenir). Kart ihlal sayar, SAFE + STOP ALL verir;
     düzeltmeden önce SAFE'ten hiç çıkmıyordu (robotlar ve kurtarıcılar sonsuza dek durdu, işler birikti). Düzeltme: ihlalden
     sonra tam senkron (RECOVERY). Ölçüt: ihlal ≥ 1, ihlalden sonra ≤ 3 s içinde yeniden GRANT, sonra ≥ 3 iş, son mod READY. */
  { id: 'SIL-19', title: 'Kural dışı giriş: kart durur, tam senkronla toparlanır, akış sürer', dur: 90000, yr: true, qphys: true, hilSkip: true,
    events: jobs(2000, 80000, 4000, 68),
    check: (s, st, b, r) => {
      const done = [1, 2, 3, 4].reduce((a, q) => a + (s.bots[q].jobs || 0), 0);
      return [[st.violations >= 1 && r.tViol, 'ihlal üretilemedi (kart ' + st.violations + ', deneme ' + (r.tries || 0) + ')'],
        [r.tGrant && r.tGrant - r.tViol <= 3000, 'ihlalden sonra GRANT ' + (r.tGrant ? (r.tGrant - r.tViol) + ' ms' : 'gelmedi')],
        [done - (r.doneAtViol || 0) >= 3, 'ihlalden sonra biten iş ' + (done - (r.doneAtViol || 0))],
        [st.mode === 2, 'kart modu ' + st.mode + ' (READY = 2 beklenir)']];
    },
    probe: (t, s, r, b) => {
      const nBad = b.stats.nacks.BAD_STATE || 0;
      if (t === 20000) r.n0 = nBad;
      if (t >= 20000 && !r.tViol) {
        if (nBad > r.n0) {
          r.tViol = t;
          r.doneAtViol = [1, 2, 3, 4].reduce((a, q) => a + (s.bots[q].jobs || 0), 0);
        } else if (t % 400 === 0) {
          for (const q of [1, 2, 3, 4]) if (s.forceEnter(q)) { r.tries = (r.tries || 0) + 1; break; }
        }
      }
      if (r.tViol && t === r.tViol + 200) r.g200 = b.stats.grants;      // STOP ALL'dan önce yola çıkmış GRANT'lar sayılmaz
      if (r.g200 !== undefined && !r.tGrant && b.stats.grants > r.g200) r.tGrant = t;
    } },
  { id: 'SIL-05', title: 'Yoğun yük 4 taşıyıcı, 2 s\'de bir iş', dur: 90000, events: jobs(2000, 80000, 2000, 15),
    check: (s, st, b, r) => [[st.violations === 0 && st.invariant === 0, 'ihlal ' + st.violations + ', değişmez ' + st.invariant], [s.inv.length === 0, 'PC aynası'],
      [st.jobs_done >= 10, 'biten iş ' + st.jobs_done], [b.stats.lost === 0, 'cevapsız ' + b.stats.lost]] },
  /* SIL-20 (A2): koşu sürerken PC karta yeni uzun dönem anahtar yükler (KEY_SET, oturum anahtarıyla). Kart ACK verince PC
     HELLO'yu yeni anahtarla yeniler; kart READY'de HELLO'yu yalnız anahtar yenilemesi sayar, akış durmadan sürer. Sonra kart
     yeniden başlar (watchdog gibi, yedek SRAM'deki anahtar kalır): PC yeni anahtarla yeniden bağlanır. Ölçüt: ACK geldi, PC
     yeni anahtarda, kart READY, anahtar değişiminden sonra ≥ 3 iş, resetten sonra ≥ 2 iş, ihlal 0. */
  { id: 'SIL-20', title: 'Arayüzden anahtar yükleme: KEY_SET, yeni anahtarla HELLO, resetten sonra da yeni anahtar', dur: 90000, yr: true,
    qphys: true, hilSkip: true, silOps: [[50000, 'R']], events: jobs(2000, 80000, 4000, 69),
    check: (s, st, b, r) => {
      const done = [1, 2, 3, 4].reduce((a, q) => a + (s.bots[q].jobs || 0), 0);
      return [[r.keyOk === 1, 'KEY_SET cevabı ' + r.keyOk],
        [b.key().every((x, i) => x === SIL20_KEY[i]), 'PC yeni anahtarda değil'],
        [st.mode === 2, 'kart modu ' + st.mode + ' (READY = 2 beklenir)'],
        [(r.j45 || 0) - (r.j20 || 0) >= 3, 'anahtar değişiminden sonra biten iş ' + ((r.j45 || 0) - (r.j20 || 0))],
        [done - (r.j45 || 0) >= 2, 'resetten sonra biten iş ' + (done - (r.j45 || 0))],
        [st.violations === 0 && st.invariant === 0 && s.inv.length === 0, 'ihlal ' + st.violations + ', değişmez ' + st.invariant + ', PC aynası ' + s.inv.length]];
    },
    probe: (t, s, r, b) => {
      const done = [1, 2, 3, 4].reduce((a, q) => a + (s.bots[q].jobs || 0), 0);
      if (t === 20000) { r.j20 = done; b.keySet(SIL20_KEY, ok => { r.keyOk = ok; }); }
      if (t === 45000) r.j45 = done;
    } },
  /* SIL-21 (A6, A7): t = 15 s'den sonra şeritte yüklü giden robota MOTOR arızası (DIAG). Kart STOP (neden 6) gönderir, robotu
     dağıtıcıda arızalı sayar; yolu kapattığı için YR onu en yakın boş parka taşır, iş parkın kavşağında boştaki robota devredilir
     (yük oradan alınır, teslim edilir). 40 s sonra arıza biter: robot yeniden iş alır. Ölçüt: STOP 6 geldi, robot kurtarıldı,
     iş başka robotça yüklendi ve bitti, arızadan sonra robot yeniden iş bitirdi, ihlal 0, cevapsız 0. */
  { id: 'SIL-21', title: 'Robot arızası: kart durdurur, YR parka taşır, yük boştaki robota devredilir, arıza bitince döner', dur: 110000,
    yr: true, qphys: true, events: jobs(2000, 95000, 4000, 71),
    check: (s, st, b, r) => [[r.fAt > 0, 'şeritte yüklü robot yakalanamadı (senaryo sınamıyor)'],
      [r.why6 === true, 'kart STOP neden 6 (ROBOT_FAULT) göndermedi'],
      [r.lift > 0, 'arızalı robot kurtarılmadı'],
      [r.taker > 0 && r.taker !== r.fR, 'devredilen yük başka robotça alınmadı'],
      [r.fJob && !jobOpen(b, r.fJob), 'devredilen iş (' + r.fJob + ') bitmedi'],
      [r.clrAt > 0 && s.bots[r.fR].jobs > r.jClr, 'arıza bittikten sonra robot iş bitirmedi'],
      [st.violations === 0 && st.invariant === 0 && s.inv.length === 0, 'ihlal ' + st.violations + ', değişmez ' + st.invariant + ', PC aynası ' + s.inv.length],
      [b.stats.lost === 0, 'cevapsız ' + b.stats.lost]],
    probe: (t, s, r) => {
      const b = s.brain;
      if (!r.fAt && t > 15000) {
        for (let q = 1; q <= 4; q++) {
          const P = s.bots[q].pose;
          if (jobOf(b, q) && isLoaded(b, q) && P.k === 'lane' && !P.safe && P.c > 8 && !s.bots[q].hold) {
            r.fR = q; r.fJob = jobOf(b, q); s.fault(q, 0x01); r.fAt = t; break;
          }
        }
      }
      if (!r.fAt) return;
      /* kartta STOP neden 6 robotu tutar; JS eşinde arızalı robotu fizik tutar, ctrl onu durmuş sayar (fault_stop) */
      if ((s.bots[r.fR].hold && s.bots[r.fR].holdWhy === 6) || (b.faultStop && b.faultStop[r.fR])) r.why6 = true;
      if (!r.lift && s.bots[r.fR].carried) r.lift = t;
      if (!r.taker) for (let q = 1; q <= 4; q++) if (q !== r.fR && jobOf(b, q) === r.fJob && isLoaded(b, q)) r.taker = q;
      if (!r.clrAt && t >= r.fAt + 40000) { s.fault(r.fR, 0); r.clrAt = t; r.jClr = s.bots[r.fR].jobs || 0; }
    } },
  /* SIL-22 (A8, A9, A10): robotların en yüksek hızları farklı (R2 %150, R3 %60). R1'e GIT B2; R4'e sabit iş (60 s son süre);
     R3'e sabit iş, sonra DEVRET R3 HIZLI: iş R3'ten hızlı boştaki robota (R2) geçer. B2'de bekleyen R1'e sabit iş; R1 yükü
     alınca (R4 işini bitirmiş, boşta) DEVRET R1 R4: R1 yüküyle parka gider, yük park kavşağında R4'e devredilir. Ölçüt: R1 B2'ye vardı, işler beklenen
     robotlarca alındı ve bitti, NACK yok, ihlal 0. */
  { id: 'SIL-22', title: 'Operatör komutları: robot hızları, GIT, sabit robot ve son süre, DEVRET (boş ve yüklü)', dur: 90000, yr: true, qphys: true,
    events: [
      { t: 1000, f: s => { s.setSpeed(2, 150); s.setSpeed(3, 60); } },
      { t: 2000, f: (s, b) => b.goto(1, N.B2) },
      { t: 4000, f: s => s.addJob(200, N.A0, N.A4, 0, 4, 60) },
      { t: 5000, f: s => s.addJob(201, N.C0, N.C4, 0, 3, 0) },
      { t: 7000, f: (s, b) => b.move(3, 0xFE) }],
    check: (s, st, b, r) => [[r.atB2 > 0, 'R1 B2\'ye varmadı'],
      [r.took[200] === 4, 'iş 200 R4\'te değil (' + r.took[200] + ')'],
      [r.took[201] === 2, 'iş 201 hızlı robota (R2) geçmedi (' + r.took[201] + ')'],
      [r.mv > 0 && r.took[202] === 4, 'yüklü devir: iş 202 R4\'e geçmedi (' + r.took[202] + ')'],
      [[200, 201, 202].every(id => !jobOpen(b, id)), 'bitmeyen iş: ' + [200, 201, 202].filter(id => jobOpen(b, id)).join(', ')],
      [!b.stats.nacks || Object.keys(b.stats.nacks).length === 0, 'NACK ' + JSON.stringify(b.stats.nacks)],
      [st.violations === 0 && st.invariant === 0 && s.inv.length === 0, 'ihlal ' + st.violations + ', değişmez ' + st.invariant + ', PC aynası ' + s.inv.length]],
    probe: (t, s, r) => {
      const b = s.brain;
      r.took = r.took || {};
      for (let q = 1; q <= 4; q++) if (jobOf(b, q) >= 200 && isLoaded(b, q)) r.took[jobOf(b, q)] = q;
      const P = s.bots[1].pose;
      if (!r.atB2 && P.k === 'node' && P.n === N.B2) r.atB2 = t;
      if (r.atB2 && !r.add202 && t > 5000 && !jobOpen(b, 200)) { r.add202 = t; s.addJob(202, N.A0, N.C4, 0, 1, 0); }   // R4 boşalınca
      if (!r.mv && jobOf(b, 1) === 202 && isLoaded(b, 1) && !jobOf(b, 4)) { b.move(1, 4); r.mv = t; }
    } },
  /* SIL-23 (13.12.2026; kartta SVS-10 / 11 ve ikinci turdaki SVS-03): kesintiden sonraki LINK senkronunun hemen ardından PC,
     cevabı gelmemiş bir ENTER'ı aynı SEQ ile yeniden gönderiyordu; kart GRANT kuşağını senkronda sıfırladığı için onu ihlal sayıp
     SAFE + RECOVERY senkronu yapıyordu, deprem bitişi de bu senkronun yerine geçiyordu (M3). Düzeltme PC'de (pcbrain.js): tam
     senkronda bekleyen ENTER_* ve RELEASE'ler düşer, eski kuşak numaraları unutulur. Düzenek: deprem SIL-04'teki gibi (bitiş
     30 000 ms); 27,88–28,56 s bağlantı kopar; PC 29,93–30,15 s kartı okumaz. Ölçüt: kart sonunda READY, deprem sonrası iş biter,
     ihlal ve değişmez 0. Düzeltmeden önce: ihlal 1 (28 810 ms, NACK BAD_STATE tip 4). */
  { id: 'SIL-23', title: 'Deprem sonuna doğru kesinti: senkrondan sonra bayat ENTER ihlal sayılmaz, kart READY\'ye döner', dur: 50000,
    hilSkip: true, events: jobs(2000, 45000, 4000, 71), quake: [[10000, 2, 1], [14000, 2, 2], [24000, 3, 1], [30000, 4, 0]],
    silent: [27880, 28560], rxMute: [29930, 30150],
    check: (s, st, b, r) => {
      const done = [1, 2, 3, 4].reduce((a, q) => a + (s.bots[q].jobs || 0), 0);
      return [[st.mode === 2, 'kart sonunda READY değil (mod ' + st.mode + ', senkron ' + st.syncs + ', SAFE ' + st.safe + ')'],
        [st.safe >= 1, 'kesinti SAFE üretmedi (düzenek): SAFE ' + st.safe],
        [b.stats.staleDropped >= 1, 'tam senkronda düşen bayat olay yok: yol sınanmadı (düzenek)'],
        [done - (r.j35 || 0) >= 1, '35 s\'den sonra biten iş ' + (done - (r.j35 || 0))],
        [st.violations === 0 && st.invariant === 0 && s.inv.length === 0, 'ihlal ' + st.violations + ', değişmez ' + st.invariant + ', PC aynası ' + s.inv.length]];
    },
    probe: (t, s, r) => { if (t === 35000) r.j35 = [1, 2, 3, 4].reduce((a, q) => a + (s.bots[q].jobs || 0), 0); } },
  /* SIL-24 (M3, 13.12.2026): deprem bitişinin denetim senkronu (SR_QUAKE) süren bir tam senkronun (LINK) yerine geçiyordu: mod
     SYNC kalıyor, denetimin END'i READY'ye geçirmiyor, bağlantı politikası SYNC'te SAFE yapmıyor; kart iş, olay ve GRANT kabul
     etmeden SYNC'te kilitli kalıyordu. Düzeltme kartta (ctrl_core.c sync_request): denetim yalnız READY'de başlar. Düzenek:
     deprem bitişi 30 000 ms; 29,10–29,76 s bağlantı kopar (kart 29,6 s'de SAFE, ~29,97 s'de LINK senkronu ister); PC 29,95–30,15 s
     kartı okumaz, LINK isteğini kaçırır: deprem bitişinde kart SYNC'te. Ölçüt: kart sonunda READY, sonra iş biter, ihlal 0. */
  { id: 'SIL-24', title: 'Deprem biterken kart tam senkronda: deprem sonu denetimi senkronu ezmez, kart READY\'ye döner', dur: 50000,
    hilSkip: true, events: jobs(2000, 45000, 4000, 72), quake: [[10000, 2, 1], [14000, 2, 2], [24000, 3, 1], [30000, 4, 0]],
    silent: [29100, 29760], rxMute: [29950, 30150],
    check: (s, st, b, r) => {
      const done = [1, 2, 3, 4].reduce((a, q) => a + (s.bots[q].jobs || 0), 0);
      return [[st.mode === 2, 'kart sonunda READY değil (mod ' + st.mode + ', senkron ' + st.syncs + ', SAFE ' + st.safe + ')'],
        [st.safe >= 1, 'kesinti SAFE üretmedi (düzenek): SAFE ' + st.safe],
        [st.audit_skipped >= 1, 'deprem bitişi kart READY dışındayken gelmedi: yol sınanmadı (düzenek; atlanan denetim ' + st.audit_skipped + ')'],
        [done - (r.j36 || 0) >= 1, '36 s\'den sonra biten iş ' + (done - (r.j36 || 0))],
        [st.violations === 0 && st.invariant === 0 && s.inv.length === 0, 'ihlal ' + st.violations + ', değişmez ' + st.invariant + ', PC aynası ' + s.inv.length]];
    },
    probe: (t, s, r) => { if (t === 36000) r.j36 = [1, 2, 3, 4].reduce((a, q) => a + (s.bots[q].jobs || 0), 0); } },
  /* SIL-25 (13.12.2026): kart SAFE'teyken deprem seviyesi değişince kart SPEED gönderiyordu; PC SAFE dışı nedenli SPEED'i "kart
     READY'ye döndü" okuyup SAFE STOP'larını (holdWhy 3) kaldırıyor, robotlar kart SAFE'teyken yürüyordu. SAFE'te pull_over / YIELD /
     kurtarma yolları GRANT da üretebiliyordu. Düzeltme kartta (ctrl_core.c): SPEED ve GRANT yalnız READY'de. Düzenek: PC 13,3–14,6 s
     karta yazamaz, kartı duyar (txMute): kart ~13,8 s'de SAFE, STOP ALL; 14,0 s'de deprem L2. Ölçüt: kart SAFE'teyken (13,95–14,59 s)
     PC'ye SPEED gelmez (hız değişmez), tutulmayan etkin taşıyıcı ve PC'ye gelen GRANT 0; sonra senkron, READY, iş biter, ihlal 0.
     Not: SIL'de kartın STOP tekrarı (100 ms, PC'nin STOP'u gördüğünü bildiremediği için) SPEED'le aynı 10 ms'lik adımda gelir ve
     robotu yeniden durdurur; serbest kalma anı örneklenemez, kartta en çok ~100 ms sürer. Hatanın vektörü SPEED'dir, o ölçülür. */
  { id: 'SIL-25', title: 'Kart SAFE\'teyken deprem seviyesi değişir: PC\'ye SPEED gelmez, robotlar STOP\'ta kalır', dur: 45000,
    hilSkip: true, events: jobs(2000, 40000, 4000, 73), quake: [[10000, 2, 1], [14000, 2, 2], [24000, 3, 1], [30000, 4, 0]],
    txMute: [13300, 14600],
    check: (s, st, b, r) => {
      const done = [1, 2, 3, 4].reduce((a, q) => a + (s.bots[q].jobs || 0), 0);
      return [[r.sp0 === r.sp1, 'kart SAFE\'teyken PC\'ye SPEED geldi: hız ' + r.sp0 + ' → ' + r.sp1 + ' (SAFE STOP\'larını kaldırır)'],
        [(r.free || 0) === 0, 'kart SAFE\'teyken tutulmayan taşıyıcı örneği ' + (r.free || 0) + ' (ilk: ' + (r.freeAt || '-') + ' ms, R' + (r.freeR || '-') + ')'],
        [(r.g1 - r.g0) === 0, 'kart SAFE\'teyken gelen GRANT ' + (r.g1 - r.g0)],
        [st.safe >= 1 && st.mode === 2, 'SAFE ' + st.safe + ', son mod ' + st.mode],
        [done >= 4, 'biten iş ' + done],
        [st.violations === 0 && st.invariant === 0 && s.inv.length === 0, 'ihlal ' + st.violations + ', değişmez ' + st.invariant + ', PC aynası ' + s.inv.length]];
    },
    probe: (t, s, r, b) => {
      if (t === 13950) { r.g0 = b.stats.grants; r.sp0 = s.speed; }
      if (t === 14590) { r.g1 = b.stats.grants; r.sp1 = s.speed; }
      if (t >= 13950 && t < 14590) {
        for (let q = 1; q <= 4; q++) {
          const x = s.bots[q];
          if (x.active && !x.hold) { r.free = (r.free || 0) + 1; if (!r.freeAt) { r.freeAt = t; r.freeR = q; } }
        }
      }
    } },
  /* SIL-26 (13.12.2026; kartta ikinci turdaki SVS-03: "Kart engeli reddetti" ×6): kart SAFE'te ya da senkrondayken düşen kutunun
     önerisi (OBSTACLE_SEEN) NACK NOT_READY alıyordu; sayfa bunu ret sayıp kutuyu siliyordu. Düzeltme PC'de (pcbrain.js,
     quake_phys.js): NOT_READY'de kutu kimliksiz kalır, kart READY'ye dönünce (SPEED) yeniden bildirilir. Düzenek: SIL-08 depremi
     (10 s'den 24 s); PC 17,0–17,4 s kartı okumaz (sayaç boşluğu, PC 1,2 s susar, kart SAFE'e geçer); 18,0 s'de Z1'e kutu düşer, öneri
     PC'nin sessizliği bitince kart SAFE / senkrondayken gider. Ölçüt: öneri NOT_READY aldı (düzenek), kutu silinmedi, YR kaldırdı,
     ihlal 0, kart sonunda READY. */
  { id: 'SIL-26', title: 'Kart SAFE\'teyken kutu düşer: öneri NOT_READY alır, kutu silinmez, READY\'de yeniden bildirilir, YR kaldırır',
    dur: 70000, hilSkip: true, yr: true, qphys: true, events: jobs(2000, 50000, 4000, 74), inject: [10000, 68, 24000], rxMute: [17000, 17400],
    check: (s, st, b, r) => {
      const nr = s.log.some(l => /READY'de yeniden bildirilecek/.test(l.txt));
      const z1 = s.q.done.find(x => x.e === D.Z1);
      return [[r.dropped, 'kutu düşürülemedi (düzenek)'],
        [nr, 'öneri NOT_READY almadı: yol sınanmadı (düzenek)'],
        [s.q.stats.rejected === 0, 'kutu reddedildi / silindi: ' + s.q.stats.rejected],
        [!!z1 && z1.by >= 7, 'Z1 kutusunu YR kaldırmadı: ' + JSON.stringify(z1 || null)],
        [st.mode === 2, 'son mod ' + st.mode],
        [st.violations === 0 && st.invariant === 0 && s.inv.length === 0, 'ihlal ' + st.violations + ', değişmez ' + st.invariant + ', PC aynası ' + s.inv.length]];
    },
    probe: (t, s, r) => { if (t === 18000) r.dropped = !!s.q.drop(D.Z1, QP.OBS.ITEM, 0); } },
  /* SIL-27 (13.12.2026, inceleme bulgusu): denetim READY'de başlar, PC'nin parçaları kaybolur, kart SAFE'e düşer. M3 düzeltmesinin
     ilk hâlinde yarım denetim aşaması açık kalıyordu: 2 s dolunca ctrl_tick her 10 ms'de yeniden istiyor, istek atlanıyordu (280 zaman
     aşımı, saniyede ~200 iz kaydı). Düzeltme: atlama dalı yarım denetimi kapatır. Düzenek: deprem bitişi 30 000 ms (kart READY'de
     denetim ister); PC 29,99–34,5 s karta yazamaz (txMute): parçalar kaybolur, kart ~30,5 s'de SAFE. Ölçüt: zaman aşımı ≤ 3, kart
     sonunda READY, ihlal 0. */
  { id: 'SIL-27', title: 'Denetim yarımken kart SAFE\'e düşer: zaman aşımı yağmuru olmaz, kart READY\'ye döner', dur: 45000,
    hilSkip: true, events: jobs(2000, 40000, 4000, 75), quake: [[10000, 2, 1], [14000, 2, 2], [24000, 3, 1], [30000, 4, 0]],
    txMute: [29990, 34500],
    check: (s, st, b, r) => [[st.safe >= 1, 'kart SAFE\'e düşmedi (düzenek)'],
      [st.sync_timeouts <= 3, 'senkron zaman aşımı ' + st.sync_timeouts + ' (yağmur)'],
      [st.mode === 2, 'son mod ' + st.mode],
      [st.violations === 0 && st.invariant === 0 && s.inv.length === 0, 'ihlal ' + st.violations + ', değişmez ' + st.invariant + ', PC aynası ' + s.inv.length]] },
  /* SIL-28 (13.12.2026, inceleme bulgusu; değişiklikten önce de vardı): kart yeniden başlayınca STOP kuşağı 1'den başlar, PC'nin
     eski oturumdan kalan RESUME kaydı (resumedStop) yeni kartın ilk STOP'unu "RESUME'dan önce yola çıkmış tekrar" sayıp yok
     sayıyordu: operatör STOP'u etkisiz kalırdı. Düzeltme PC'de (pcbrain.js): oturum değişince STOP kuşak kayıtları sıfırlanır.
     Düzenek: R1'e STOP (8 s) ve RESUME (11 s); kart 20 s'de yeniden başlar (watchdog gibi); R1'e yeniden STOP (35 s). Ölçüt: R1
     durur (36 s) ve 36–38 s arasında kıpırdamaz, ihlal 0. */
  { id: 'SIL-28', title: 'Kart yeniden başladıktan sonra operatör STOP\'u uygulanır', dur: 45000, hilSkip: true,
    silOps: [[20000, 'R']], events: jobs(2000, 40000, 4000, 76).concat([
      { t: 8000, f: (s, b) => { b.stopReq(1); } },
      { t: 11000, f: (s, b) => { b.resume(1); } },
      { t: 35000, f: (s, b) => { b.stopReq(1); } }]),
    check: (s, st, b, r) => [[(b.stats.resets || 0) === 1, 'PC kart resetini görmedi (düzenek): ' + (b.stats.resets || 0)],
      [r.h36 === true, 'R1 STOP\'tan sonra tutulmuyor (36 s)'],
      [r.p36 === r.p38, 'R1 STOP sırasında kıpırdadı: ' + r.p36 + ' → ' + r.p38],
      [st.violations === 0 && st.invariant === 0, 'ihlal ' + st.violations + ', değişmez ' + st.invariant]],
    probe: (t, s, r) => {
      if (t === 36000) { r.h36 = s.bots[1].hold; r.p36 = s.pos(1).join(','); }
      if (t === 38000) r.p38 = s.pos(1).join(',');
    } },
  /* SIL-29 (13.12.2026 akşam; kartta SVS-16 tekrarı ve inceleme bulgusu): H-118b'nin ilk hâlinde aynı kesintide birden çok olay 3
     denemede cevapsız kalırsa her biri yeni bir 1,2 s sessizlik kuruyordu (zincir): PC uzun süre susuyor, sıradaki komutlar
     denenmiyor, kart READY'den sonra fazladan SAFE / senkron yapabiliyordu. Düzenek: 4 robot yürürken PC'nin karta yazdıkları
     1,5 s kaybolur (txMute; PC kartı duyar): bu sürede yazılan olaylar tükenir. Ölçüt: kesinti başına tek sessizlik, kartta tek
     SAFE ve tek senkron, ihlal 0, kart sonunda READY. Ön koşul: aynı kesintide en az 2 olay cevapsız kaldı. */
  { id: 'SIL-29', title: 'Aynı kesintide birden çok olay cevapsız: PC bir kez susar, kart bir kez SAFE / senkron', dur: 40000,
    hilSkip: true, events: jobs(2000, 36000, 3000, 77), txMute: [12000, 13500],
    check: (s, st, b, r) => {
      const done = [1, 2, 3, 4].reduce((a, q) => a + (s.bots[q].jobs || 0), 0);
      return [[(r.lost1 - r.lost0) >= 2, 'düzenek: kesintide cevapsız kalan olay ' + (r.lost1 - r.lost0) + ' (en az 2 gerekir)'],
        [(b.ls.relinks - r.rl0) === 1, 'olay kaybı sessizliği ' + (b.ls.relinks - r.rl0) + ' (1 olmalı)'],
        [st.safe === 1 && st.syncs === 2, 'kart SAFE ' + st.safe + ', senkron ' + st.syncs + ' (1 ve 2 olmalı: açılış + LINK)'],
        [st.mode === 2, 'son mod ' + st.mode],
        [done >= 4, 'biten iş ' + done],
        [st.violations === 0 && st.invariant === 0 && s.inv.length === 0, 'ihlal ' + st.violations + ', değişmez ' + st.invariant + ', PC aynası ' + s.inv.length]];
    },
    probe: (t, s, r, b) => {
      if (t === 11990) { r.lost0 = b.stats.lost; r.rl0 = b.ls.relinks; }
      if (t === 16000) r.lost1 = b.stats.lost;
    } }
];

module.exports = { SIL, jobs, N, iqEvents, quakeCheck, quakeProbe };
