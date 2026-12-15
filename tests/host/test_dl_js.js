// A-10: sayfadaki depo modelinin senaryo testleri (SC-DL-01..06) ve JS = C kayıt karşılaştırması (HT-DL-12).
//   node test_dl_js.js gen   <dl_calls.txt> <dl_js_out.txt>   6 senaryoyu koşar; SC-DL-01..04 ve 06'daki her deadlock çağrısını
//                                                           (bekleme kaydı ve 100 ms turu) kaydeder, senaryo ölçütlerini denetler
//   node test_dl_js.js check <dl_js_out.txt> <dl_c_out.txt>   deadlock_test.c'nin yeniden oynatma sonucunu karşılaştırır
'use strict';
const fs = require('fs');
const path = require('path');
const ALGO = path.join(__dirname, '..', '..', 'tools', 'html', '19_algo');
const PHYS = require(path.join(ALGO, 'common', 'phys.js'));
const S = require(path.join(ALGO, 'a10_kilitlenme', 'scen.js'));
const IO = require('./world_io.js');
const N = S.N;

let fails = 0;
function check(ok, id, what) {
  if (!ok) { console.error('FAIL ' + id + ': ' + what); fails++; }
  return ok;
}
const has = (sim, re, t0, t1) => sim.log.some(l => re.test(l.txt) && (t0 === undefined || l.t >= t0) && (t1 === undefined || l.t <= t1));
const firstT = (sim, re) => { const l = sim.log.find(x => re.test(x.txt)); return l ? l.t : -1; };
const f1d = x => x.toFixed(1).replace('.', ',');

const [mode, f1, f2] = process.argv.slice(2);
if (mode === 'gen') {
  const rec = IO.dlRecorder();
  const R = S.SCEN.map((sc, i) => {
    const sim = S.build(PHYS, i, sc.dispatch ? {} : { recDl: rec });   // uzun koşu kaydedilmez (dosya boyu); ölçütleri denetlenir
    while (!sim.done) sim.step();
    return sim;
  });
  const base = (sim, id) => {
    check(sim.brain.w.ev_violations === 0, id, 'kural dışı giriş ' + sim.brain.w.ev_violations);
    check(sim.inv.length === 0, id, 'değişmez ihlali ' + sim.inv.length);
    check(sim.brain.dl.unresolved === 0, id, 'çözümsüz döngü ' + sim.brain.dl.unresolved);
  };
  const back = (sim, r, n) => sim.brain.w.robot[r].from === n && sim.brain.w.robot[r].edge === 255;
  { const s = R[0], id = 'SC-DL-01', k = s.brain.dl;
    base(s, id);
    const t = firstT(s, /KİLİTLENME: 2'li döngü/);
    check(k.deadlocks >= 1 && k.resolved === k.deadlocks, id, 'döngü bulunup çözülmeli: ' + k.deadlocks + '/' + k.resolved);
    check(s.stats.backoffs === k.deadlocks && s.stats.detours === 0, id, 'çözüm BACKOFF olmalı');
    check((s.bots[1].jobs || 0) >= 1 && (s.bots[2].jobs || 0) >= 1, id, 'ikisi de bölgeden geçmeli');
    if (!fails) console.log('PASS ' + id + ' önleme kapalı: ilk 2\'li döngü ' + f1d(t) + ' s\'de; 40 s\'de ' + k.deadlocks + ' döngü, hepsi BACKOFF ile çözüldü; işler ' +
                            (s.bots[1].jobs || 0) + ' + ' + (s.bots[2].jobs || 0)); }
  { const s = R[1], id = 'SC-DL-02', k = s.brain.dl;
    base(s, id);
    check(k.deadlocks === 0, id, 'önleme açıkken döngü ' + k.deadlocks);
    check((s.bots[1].jobs || 0) >= 1 && (s.bots[2].jobs || 0) >= 1, id, 'ikisi de geçmeli');
    if (!fails) console.log('PASS ' + id + ' önleme açık: 40 s\'de döngü 0; işler ' + (s.bots[1].jobs || 0) + ' + ' + (s.bots[2].jobs || 0)); }
  { const s = R[2], id = 'SC-DL-03', k = s.brain.dl;
    base(s, id);
    const t = firstT(s, /KİLİTLENME: 6'lı döngü/);
    check(t > 0.5 && t < 0.8, id, '6\'lı döngü 500 ms sonra bulunmalı (' + t + ')');
    check(has(s, /DETOUR R6/) && k.deadlocks === 1, id, 'R6 DETOUR ile tek döngü');
    const goals = [[1, N.C1], [2, N.C0], [3, N.B0], [4, N.A0], [5, N.A1], [6, N.A2]];
    check(goals.every(g => back(s, g[0], g[1])), id, 'herkes hedefine varmalı');
    if (!fails) console.log('PASS ' + id + ' çember: 6\'lı döngü ' + f1d(t) + ' s\'de bulundu, R6 DETOUR, herkes hedefine vardı (son hareket ' + f1d(s.lastMove) + ' s)'); }
  { const s = R[3], id = 'SC-DL-04', k = s.brain.dl;
    base(s, id);
    const t = firstT(s, /R2, YR1 için yol verdi/), tw = firstT(s, /YR1 bekliyor: BUSY \(R2\)/);
    check(tw > 0 && t - tw > 1.0 && t - tw <= 1.2 && k.yields === 1, id, 'YR1 1 s bekleyince R2 yol vermeli (bekleme ' + tw + ', yol verme ' + t + ')');
    check(has(s, /GRANT YR1 gen \d+: \{A2, A2→A3\}/, t, t + 0.3), id, 'YR1 boşalan şeride girmeli');
    check((s.bots[2].jobs || 0) >= 1 && (s.bots[7].jobs || 0) >= 1, id, 'R2 ve YR1 hedeflerine varmalı');
    if (!fails) console.log('PASS ' + id + ' görevli YR: ' + f1d(tw) + " s'den beri bekliyor, R2 " + f1d(t) + " s'de yol verdi, YR1 hemen şeride girdi, ikisi de hedefine vardı"); }
  { const s = R[4], id = 'SC-DL-05', k = s.brain.dl, d = s.brain.dsp;
    base(s, id);
    const per = [1, 2, 3, 4, 5, 6].map(r => s.bots[r].jobs || 0);
    check(per.every(n => n >= 1), id, 'her robot iş bitirmeli: ' + per.join(','));
    if (!fails) console.log('PASS ' + id + ' 6 robot 300 s: ' + d.done + ' iş (' + per.join(', ') + '), döngü ' + k.deadlocks + ', çözümsüz 0, yol verme ' + k.yields +
                            ', değişmez ihlali 0'); }
  { const s = R[5], id = 'SC-DL-06', k = s.brain.dl, q = s.q.stats;
    base(s, id);
    const tc = firstT(s, /KİLİTLENME: 2'li döngü/), tr = firstT(s, /KURTARMA: döngü/), tl = firstT(s, /platformuna aldı/);
    const tp = firstT(s, /parkına bırakıldı/);
    check(k.deadlocks === 1 && k.rescues === 1, id, 'tek döngü, tek kurtarma: ' + k.deadlocks + '/' + k.rescues);
    check(s.stats.backoffs === 0 && s.stats.detours === 0 && s.stats.pulls === 0 && k.resolved === 0, id, 'çözüm kapalı: kartın kendi kararı olmamalı');
    check(tc > 0 && Math.abs(tr - tc - 10.0) < 0.15, id, 'istek döngüden 10 s sonra (' + tc + ' → ' + tr + ')');
    check(q.lifted === 1 && q.dropped === 1 && tl > tr && tp > tl, id, 'vinç ve bırakma birer kez: ' + q.lifted + '/' + q.dropped);
    check(has(s, /GRANT R1 gen \d+: \{B2, Z2 B2–C2\}/, tl, tl + 0.3), id, 'kurban kalkınca R1 hemen Z2\'ye girmeli');
    check((s.bots[1].jobs || 0) >= 1, id, 'R1 işini bitirmeli');
    const home = r => s.bots[r].pose.k === 'node' && s.bots[r].pose.n === s.brain.w.robot[r].home;
    check(home(7) && home(8) && !has(s, /ROUTE YR2/), id, 'YR1 üsse dönmeli, YR2 hiç hareket etmemeli');
    check(s.bots.slice(1).every(b => !b.carried), id, 'taşınan robot kalmamalı');
    if (!fails) console.log('PASS ' + id + ' kurtarma: döngü ' + f1d(tc) + ' s, istek ' + f1d(tr) + ' s (10 s sonra), YR1 vinç ' + f1d(tl) + ' s, park ' + f1d(tp) +
                            ' s; R1 devam etti, YR1 üste, YR2 kıpırdamadı, BACKOFF / DETOUR / PULL_OVER 0'); }
  fs.writeFileSync(f1, rec.calls.join('\n') + '\n');
  fs.writeFileSync(f2, rec.outs.join('\n') + '\n');
  console.log('kayıt: ' + rec.calls.length + ' kilitlenme çağrısı');
  if (fails) process.exit(1);
} else if (mode === 'check') {
  IO.compare('HT-DL-12', 'deadlock.js = deadlock.c', f1, f2);
} else {
  console.error('kullanım: node test_dl_js.js gen|check ...');
  process.exit(2);
}
