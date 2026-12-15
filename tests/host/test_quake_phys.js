// PC depo fiziğinde deprem zinciri, kartın JS eşiyle (kart yok; PC uygulamasının "Simülasyon" kaynağı): quake_phys.js
// (düşme, engel, YR'nin eli) + phys.js twinBrain (rsv, dispatch, deadlock, a15_deprem/qc.js). Kart karşılığı SIL-08 / HIL-08.
//   QP-01 düşme modeli: 20 tohum, M 6,8 · 24 s; kural ve sayı (docs/16 formülünden beklenen)
//   QP-02 SIL-08 senaryosu JS eşiyle (aynı ölçütler: sil_scen.js quakeCheck)
//   QP-03 uzun koşu: 3 tohum, 180 s (iş akışı 120 s), iki rastgele düşmeli deprem
//   QP-04 sayfadaki koşu: Başlat, 4 s sonra M 7,0; 8 düşme tohumu (B2'de kapana kısılan robot, H-72)
//   QP-05 düşme yerleri (14 yol), QP-06 SIL-11 kurtarma senaryosu JS eşiyle (K-24)
'use strict';
const path = require('path');
const ALGO = path.join(__dirname, '..', '..', 'tools', 'html', '19_algo');
const D = require(path.join(ALGO, 'common', 'depot.js'));
const PHYS = require(path.join(ALGO, 'common', 'phys.js'));
const QP = require(path.join(ALGO, 'common', 'quake_phys.js'));
const { SIL, jobs, quakeCheck, quakeProbe } = require('./sil_scen.js');

let fails = 0;
const report = (id, ok, txt) => { console.log((ok ? 'PASS ' : 'FAIL ') + id + ' ' + txt); if (!ok) fails++; };

/* Kartın JS eşiyle bir koşu: robotlar parkta, YR'ler üste; olaylar ms cinsinden (20 ms adım). */
function run(opt) {
  const brain = PHYS.twinBrain({ prevent: 1, dispatch: true, deadlock: true, quake: true, carriers: D.CARRIERS });
  const sim = PHYS.make(brain, { dur: (opt.dur + (opt.drain || 0)) / 1000 + 1, events: [] });
  brain.attach(sim);
  for (let r = 1; r <= D.CARRIERS; r++) sim.place(r, 12 + r, []);
  sim.place(7, 19, []);
  sim.place(8, 20, []);
  const evlog = [];
  sim.q = QP.attach(sim, brain, { auto: opt.auto, remote: false, seed: opt.seed || 5, event: (r, txt, kind) => evlog.push({ t: Math.round(sim.t * 1000), r: r, txt: txt, kind: kind }) });
  const probe = {};
  const adder = { addJob: (k, p, d, pr) => sim.addJob(k, p, d, pr), config: (p, ro, f) => brain.config(p, ro, f, Math.round(sim.t * 1000)),   // SIL olayları: iş, CONFIG,
                  goto: (r, n) => brain.goto(r, n), move: (f, to) => brain.move(f, to) };                                                       // GIT, DEVRET (A9, A10)
  const falls = [];
  const drop0 = sim.q.drop;
  sim.q.drop = function (e, kind, rack, pos) {                  // her düşmenin anını ve M'sini kaydet (QP-01 kuralları)
    const o = drop0(e, kind, rack, pos);
    if (o) falls.push({ t: Math.round(sim.t * 1000), e: e, kind: kind, rack: rack, M: sim.q.M, n: sim.q.obs.length });
    return o;
  };
  for (let t = 20; t <= opt.dur || (opt.drain && t <= opt.dur + opt.drain && !opt.settled(sim)); t += 20) {   // drain: SIL-11 ile aynı
    (opt.quakes || []).forEach(q => { if (q[0] === t) sim.q.start(q[1], q[2]); });
    (opt.events || []).forEach(e => { if (e.t === t) e.f(sim, adder, probe); });
    sim.step();
    if (opt.probe) opt.probe(t, sim, probe);
  }
  const st = { violations: sim.stats.viol, invariant: sim.inv.length, jobs_done: sim.stats.jobs };
  return { sim: sim, brain: brain, st: st, probe: probe, falls: falls, evlog: evlog };
}

/* ---------- QP-01: düşme modeli ---------- */
(function () {
  const counts = [], bad = [];
  const perEdge = new Array(14).fill(0);                      // QP-05: kutunun düştüğü yollar (20 tohum toplamı)
  let expect = 0;
  for (let t = 0; t < 24000; t += 20) {                      // docs/16: saniyede bir deneme, raf başına p(M)
    const m = QP.profile(68, 24000, t) / 10;
    if (m >= 5.5) expect += 4 * QP.pFall(m) * 0.02;
  }
  for (let seed = 1; seed <= 20; seed++) {
    const r = run({ dur: 40000, auto: true, seed: seed, quakes: [[1000, 68, 24000]] });
    const items = r.falls.filter(f => f.kind === QP.OBS.ITEM);
    counts.push(items.length);
    r.falls.forEach(f => {
      if (f.kind === QP.OBS.ITEM && !D.RACKS[f.rack].fall.includes(f.e)) bad.push('s' + seed + ': RAF' + (f.rack + 1) + ' e' + f.e + ' düşme kenarı değil');
      if (D.EDGES[f.e].kind === D.EK.SPUR) bad.push('s' + seed + ': park / üs bağlantısı e' + f.e);
      if (f.kind === QP.OBS.DAMAGE && (f.e !== D.Z1 && f.e !== D.Z2)) bad.push('s' + seed + ': hasar dar geçit dışında e' + f.e);
      if (f.kind === QP.OBS.DAMAGE && f.M < 6.5) bad.push('s' + seed + ': hasar M ' + f.M);
      if (f.kind === QP.OBS.ITEM && f.M < 5.5) bad.push('s' + seed + ': düşme M ' + f.M);
      if (f.n > 8) bad.push('s' + seed + ': 8\'den çok engel');
    });
    r.falls.forEach(f => { if (f.kind === QP.OBS.ITEM) perEdge[f.e]++; });
    if (r.sim.q.stats.rejected) bad.push('s' + seed + ': red ' + r.sim.q.stats.rejected);
  }
  counts.sort((a, b) => a - b);
  const med = (counts[9] + counts[10]) / 2;
  report('QP-01', bad.length === 0 && med >= expect * 0.5 && med <= expect * 1.5,
    'düşme modeli, 20 tohum M 6,8 · 24 s: kutu düşmesi ' + counts[0] + '–' + counts[19] + ', ortanca ' + med + ' (formülden beklenen ' + expect.toFixed(1) +
    '); kural dışı ' + bad.length + (bad.length ? ': ' + bad.slice(0, 4).join('; ') : ''));
  /* QP-05 (kullanıcı isteği): raf dört yanındaki yollardan birine düşer; 20 tohumda 14 yolun her birine en az bir kutu
     (kenar sütunlar e8–e11 dahil, önceden hiç düşmüyordu). Dağılım raporlanır. */
  const zero = perEdge.map((n, e) => (n ? -1 : e)).filter(e => e >= 0);
  const tot = perEdge.reduce((a, b) => a + b, 0), mid = perEdge[D.Z1] + perEdge[D.Z2], side = perEdge[8] + perEdge[9] + perEdge[10] + perEdge[11];
  report('QP-05', zero.length === 0, 'düşme yerleri, 20 tohum: ' + tot + ' kutu, 14 yolun ' + (14 - zero.length) + "'ine düştü" +
    (zero.length ? ' (hiç düşmeyen: e' + zero.join(', e') + ')' : '') + '; kenar sütunlar ' + side + ', dar geçitler ' + mid +
    ', üst / alt sıra ' + (tot - side - mid) + ' · yol başına: ' + perEdge.join(' '));
})();

/* ---------- QP-06: SIL-11 senaryosu JS eşiyle (K-24 kurtarma; aynı ölçütler) ---------- */
(function () {
  const sc = SIL.find(s => s.id === 'SIL-11');
  const r = run({ dur: sc.dur, drain: sc.drain, settled: sc.settled, auto: false, events: sc.events });
  const st = Object.assign({}, r.st, { deadlocks: r.sim.stats.cycles || 0, jobs_done: r.st.jobs_done });
  const bad = sc.check(r.sim, st, { stats: { lost: 0 } }, r.probe).filter(c => !c[0]);
  const q = r.sim.q.stats;
  report('QP-06', bad.length === 0, 'SIL-11 senaryosu JS eşiyle: kilitlenme ' + st.deadlocks + ', kurtarma ' + (r.sim.stats.rescues || 0) + ', çekilen ' + q.lifted +
    ', bırakılan ' + q.dropped + ', ' + st.jobs_done + ' iş' + (bad.length ? ' — ' + bad.map(c => c[1]).join('; ') : '') +
    ' · ' + r.evlog.filter(e => /vinç|platform|bırakıldı/.test(e.txt)).map(e => (e.t / 1000).toFixed(1) + ' s ' + e.txt).join(' | '));
})();

/* ---------- QP-07 / QP-08: SIL-13 (STOP 5 s, K-26) ve SIL-12 (robot seçimi, K-25) JS eşiyle (aynı ölçütler) ---------- */
[['QP-07', 'SIL-13'], ['QP-08', 'SIL-12']].forEach(([id, sid]) => {
  const sc = SIL.find(s => s.id === sid);
  const r = run({ dur: sc.dur, auto: false, events: sc.events, probe: sc.probe });
  const bad = sc.check(r.sim, r.st, { stats: { lost: 0 } }, r.probe).filter(c => !c[0]);
  const p = r.probe;
  report(id, bad.length === 0, sid + ' senaryosu JS eşiyle: ' + r.st.jobs_done + ' iş' +
    (sid === 'SIL-13' ? ', STOP ' + (p.stopped / 1000).toFixed(2) + ' s, istek +' + (p.req - p.stopped) + ' ms, vinç ' + (p.lift / 1000).toFixed(1) + ' s, park ' + (p.inPark / 1000).toFixed(1) + ' s'
                      : ', R1 kapatıldı ' + (p.offAt / 1000).toFixed(1) + ' s, parka yüklü ' + (p.parkLoaded / 1000).toFixed(1) + ' s, açıldı ' + (p.onAt / 1000).toFixed(1) + ' s, teslim +' + (p.delivered - p.onAt) + ' ms') +
    (bad.length ? ' — ' + bad.map(c => c[1]).join('; ') : ''));
});

/* ---------- QP-09: SIL-14 (yüksüz robot seçimden çıkar / STOP'la kurtarılır; kurbanın girilmemiş ayrılmışları bırakılır) JS eşiyle ---------- */
(function () {
  const sc = SIL.find(s => s.id === 'SIL-14');
  const r = run({ dur: sc.dur, auto: false, events: sc.events, probe: sc.probe });
  const bad = sc.check(r.sim, r.st, { stats: { lost: 0 } }, r.probe).filter(c => !c[0]);
  const p = r.probe;
  report('QP-09', bad.length === 0, 'SIL-14 senaryosu JS eşiyle: ' + r.st.jobs_done + ' iş, R' + p.offR + ' kapatıldı ' + (p.offAt / 1000).toFixed(1) +
    ' s (işi başka robota ' + ((p.offTaken - p.offAt) / 1000).toFixed(1) + ' s sonra), R' + p.stopR + ' STOP ' + (p.stopAt / 1000).toFixed(1) + ' s, vinç ' +
    (p.lift / 1000).toFixed(1) + ' s, parkta ' + (p.inPark / 1000).toFixed(1) + ' s' + (bad.length ? ' — ' + bad.map(c => c[1]).join('; ') : ''));
  if (bad.length) r.evlog.slice(-15).forEach(e => console.log('   ' + e.t + ' ' + e.txt));
})();

/* ---------- QP-10 / QP-11: SIL-21 (robot arızası, A6 / A7) ve SIL-22 (operatör komutları, A8 / A9 / A10) JS eşiyle ---------- */
[['QP-10', 'SIL-21'], ['QP-11', 'SIL-22']].forEach(([id, sid]) => {
  const sc = SIL.find(s => s.id === sid);
  const r = run({ dur: sc.dur, auto: false, events: sc.events, probe: sc.probe });
  const bad = sc.check(r.sim, r.st, Object.assign(Object.create(r.brain), { stats: { lost: 0 } }), r.probe).filter(c => !c[0]);   // JS eşinde hat yok
  const p = r.probe;
  report(id, bad.length === 0, sid + ' senaryosu JS eşiyle: ' + r.st.jobs_done + ' iş' +
    (sid === 'SIL-21' ? ', R' + p.fR + ' arıza ' + (p.fAt / 1000).toFixed(1) + ' s, vinç ' + (p.lift / 1000).toFixed(1) + ' s, yükü R' + p.taker + ' aldı'
                      : ', R1 B2\'de ' + (p.atB2 / 1000).toFixed(1) + ' s, işler ' + JSON.stringify(p.took) + ', yüklü devir ' + (p.mv / 1000).toFixed(1) + ' s') +
    (bad.length ? ' — ' + bad.map(c => c[1]).join('; ') : ''));
  if (bad.length) r.evlog.slice(-15).forEach(e => console.log('   ' + e.t + ' ' + e.txt));
});

/* ---------- QP-02: SIL-08 senaryosu JS eşiyle ---------- */
(function () {
  const sc = SIL.find(s => s.id === 'SIL-08');
  const r = run({ dur: sc.dur, auto: false, quakes: [sc.inject], events: sc.events, probe: quakeProbe });
  const bad = quakeCheck(r.sim, r.st, r.brain, r.probe).filter(c => !c[0]);
  const q = r.sim.q.stats;
  report('QP-02', bad.length === 0, 'SIL-08 senaryosu JS eşiyle: ' + (bad.length ? bad.map(c => c[1]).join('; ') :
    r.st.jobs_done + ' iş bitti; engel 3 (YR kaldırdı ' + q.cleared + '), önünde duran ' + q.blocked + ', yanında bekleyen ' + q.waitSafe +
    ', yol veren ' + q.yields + ', dolaşan ' + q.detours + ', geri çekilen ' + q.backoffs + ', rafa konan ' + q.restocked + ', ihlal 0, değişmez 0'));
  if (bad.length) r.evlog.slice(-15).forEach(e => console.log('   ' + e.t + ' ' + e.txt));
})();

/* ---------- QP-03: uzun koşu, rastgele düşmeler ---------- */
(function () {
  const out = [];
  let ok = true;
  for (const seed of [3, 11, 29]) {
    const r = run({ dur: 180000, auto: true, seed: seed, events: jobs(2000, 120000, 4000, 40 + seed), quakes: [[10000, 68, 24000], [70000, 70, 24000]] });
    const s = r.sim, q = s.q, st = q.stats;
    const home = s.bots[7].pose.k === 'node' && s.bots[7].pose.n === 19 && s.bots[8].pose.k === 'node' && s.bots[8].pose.n === 20;
    const good = s.stats.viol === 0 && s.inv.length === 0 && st.passed === 0 && q.obs.length === 0 && q.stock.every(x => x === QP.STOCK) &&
      home && st.stalls === 0 && st.rejected === 0 && s.stats.jobs >= 15;
    if (!good) ok = false;
    out.push('tohum ' + seed + ': düşme ' + st.falls + ' + hasar ' + st.damages + ', YR kaldırdı ' + st.cleared + ', rafa konan ' + st.restocked +
      ', kalan engel ' + q.obs.length + ', stok ' + q.stock.join('/') + ', YR üste ' + (home ? 'evet' : 'hayır') + ', STALL ' + st.stalls +
      ', ihlal ' + s.stats.viol + ', değişmez ' + s.inv.length + ', engelden geçen ' + st.passed + ', iş ' + s.stats.jobs);
    if (!good) r.evlog.slice(-12).forEach(e => out.push('   ' + e.t + ' ' + e.txt));
  }
  report('QP-03', ok, 'uzun koşu 180 s (iş akışı 120 s), iki deprem (M 6,8 ve 7,0): ' + out.join(' | '));
})();

/* ---------- QP-04: sayfadaki koşu (Başlat, 4 s sonra M 7,0), 8 düşme tohumu ---------- */
(function () {
  const out = [];
  let ok = true;
  for (let seed = 12; seed <= 19; seed++) {
    const r = run({ dur: 160000, auto: true, seed: seed, events: jobs(2000, 130000, 4000, 7), quakes: [[4000, 70, 24000]] });
    const s = r.sim, q = s.q, st = q.stats;
    const home = s.bots[7].pose.k === 'node' && s.bots[7].pose.n === 19 && s.bots[8].pose.k === 'node' && s.bots[8].pose.n === 20;
    const good = s.stats.viol === 0 && s.inv.length === 0 && st.passed === 0 && q.obs.length === 0 && q.stock.every(x => x === QP.STOCK) &&
      home && st.stalls === 0 && st.rejected === 0 && s.stats.jobs >= 10;
    if (!good) ok = false;
    out.push(seed + ': ' + (st.falls + st.damages) + ' engel, iş ' + s.stats.jobs + (good ? '' : ' [kalan ' + q.obs.length + ', stok ' + q.stock.join('/') + ', YR üste ' + home + ', STALL ' + st.stalls + ', ihlal ' + s.stats.viol + ']'));
  }
  report('QP-04', ok, 'sayfa koşusu M 7,0, 8 tohum, 160 s (iş akışı 130 s): hepsinde engel 0, raflar 8/8, YR üste, STALL 0, ihlal 0 · ' + out.join(', '));
})();

if (fails) process.exit(1);
