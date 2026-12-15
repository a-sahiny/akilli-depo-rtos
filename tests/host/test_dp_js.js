// A-09: sayfadaki depo modelinin senaryo testleri (SC-DP-01..07) ve JS = C kayıt karşılaştırması (HT-DP-12).
//   node test_dp_js.js gen   <dp_calls.txt> <dp_js_out.txt>   7 senaryoyu koşar, her dispatch çağrısını dünya ve dağıtıcı
//                                                           durumuyla kaydeder, JS sonucunu yazar, senaryo ölçütlerini denetler
//   node test_dp_js.js check <dp_js_out.txt> <dp_c_out.txt>   dispatch_test.c'nin yeniden oynatma sonucunu karşılaştırır
'use strict';
const fs = require('fs');
const path = require('path');
const ALGO = path.join(__dirname, '..', '..', 'tools', 'html', '19_algo');
const PHYS = require(path.join(ALGO, 'common', 'phys.js'));
const DSP = require(path.join(ALGO, 'common', 'dispatch.js'));
const S = require(path.join(ALGO, 'a09_dagitim', 'scen.js'));
const IO = require('./world_io.js');
const N = S.N;

let fails = 0;
function check(ok, id, what) {
  if (!ok) { console.error('FAIL ' + id + ': ' + what); fails++; }
  return ok;
}
const has = (sim, re, t0, t1) => sim.log.some(l => re.test(l.txt) && (t0 === undefined || l.t >= t0) && (t1 === undefined || l.t <= t1));
const firstT = (sim, re) => { const l = sim.log.find(x => re.test(x.txt)); return l ? l.t : -1; };

const [mode, f1, f2] = process.argv.slice(2);
if (mode === 'gen') {
  const rec = IO.dpRecorder();
  const R = S.SCEN.map((sc, i) => {
    const sim = S.build(PHYS, i, { recDp: rec });
    const parks = [];                                   // her ctrl turunda tutulan parklar (aynı park iki robotta mı)
    const cheat = sim.cheat;
    sim.cheat = s => {
      if (cheat) cheat(s);
      const p = s.brain.dsp.rb.slice(1).map(B => B.park).filter(x => x !== 255);
      if (new Set(p).size !== p.length) parks.push(s.t);
    };
    while (!sim.done) sim.step();
    sim.parkClash = parks;
    return sim;
  });
  const base = (sim, id) => {
    check(sim.brain.w.ev_violations === 0, id, 'kural dışı giriş ' + sim.brain.w.ev_violations);
    check(sim.inv.length === 0, id, 'değişmez ihlali ' + sim.inv.length);
    check(sim.parkClash.length === 0, id, 'iki robot aynı parka yöneldi (' + sim.parkClash[0] + ' s)');
  };
  const order = sim => sim.log.filter(l => /ROUTE R\d PICKUP iş \d+/.test(l.txt)).map(l => +l.txt.match(/iş (\d+)/)[1]);
  const who = (sim, job) => { const l = sim.log.find(x => new RegExp('ROUTE (R\\d) PICKUP iş ' + job + ':').test(x.txt)); return l ? l.txt.match(/ROUTE (R\d)/)[1] : '-'; };
  { const s = R[0], id = 'SC-DP-01';
    base(s, id);
    const o = order(s), i1 = o.indexOf(1);
    check(i1 > o.indexOf(11) && i1 > o.indexOf(12), id, 'normal iş 10 s içinde gelen acillerden önce atandı: ' + o.join(','));
    check(i1 < o.indexOf(13) && i1 < o.indexOf(14), id, 'normal iş 10 s sonra gelen acillerden sonra kaldı: ' + o.join(','));
    check(s.brain.dsp.done === 6, id, 'altı iş bitmeli: ' + s.brain.dsp.done);
    if (!fails) console.log('PASS ' + id + ' yaşlandırma: atama sırası ' + o.join(', ') + ' (normal iş 1, 10 s içinde gelen 11 ve 12\'den sonra, 13 ve 14\'ten önce)'); }
  { const s = R[1], id = 'SC-DP-02';
    base(s, id);
    const w = [1, 2, 3, 4].map(j => who(s, j));
    check(w.join(',') === 'R1,R3,R5,R4', id, 'en yakın robotlar R1,R3,R5,R4 beklenirdi: ' + w.join(','));
    check(s.brain.dsp.done === 4, id, 'dört iş bitmeli');
    const parked = [1, 3, 4, 5].every(r => s.brain.dsp.rb[r].state === DSP.DS.PARKED);
    check(parked, id, 'dört robot parka dönmeli');
    if (!fails) console.log('PASS ' + id + ' en yakın robot: 1→R1, 2→R3, 3→R5, 4→R4; işler bitti, robotlar ayrı parklarda'); }
  { const s = R[2], id = 'SC-DP-03';
    base(s, id);
    const t1 = firstT(s, /PICKUP iş 1:/);
    check(!has(s, /PICKUP iş 1:/, 0, 7.99), id, 'yolu kapalı iş atandı');
    check(has(s, /PICKUP iş 2:/, 0, 1.2), id, 'iş 2 bu sırada atanmadı');
    check(t1 >= 8 && t1 <= 8.2, id, 'engel kalkınca iş 1 hemen atanmadı (' + t1 + ')');
    check(s.brain.dsp.done === 2, id, 'iki iş bitmeli');
    if (!fails) console.log('PASS ' + id + ' yolu kapalı iş: iş 2 1,1 s\'de atandı, iş 1 engel kalkınca ' + t1.toFixed(1).replace('.', ',') + ' s\'de; ikisi bitti'); }
  { const s = R[3], id = 'SC-DP-04';
    base(s, id);
    const tq = firstT(s, /R\d: iş 1 sıraya döndü/);
    check(tq >= 2.7 && tq <= 3.0, id, 'iş 2 s yolsuzluktan sonra sıraya dönmedi (' + tq + ')');
    check(s.brain.dsp.requeued === 1 && s.brain.dsp.done === 1, id, 'iş sıraya dönüp sonra bitmeli');
    check(has(s, /PICKUP iş 1:/, 9.0, 9.2), id, 'yol açılınca yeniden atanmadı');
    if (!fails) console.log('PASS ' + id + ' yüksüz yolsuz: ' + tq.toFixed(1).replace('.', ',') + ' s\'de iş sıraya döndü (0,7 s + 2 s), robot parka; yol açılınca 9,1 s\'de yeniden atandı, bitti'); }
  { const s = R[4], id = 'SC-DP-05';
    base(s, id);
    const tp = firstT(s, /ROUTE R1 PARK/), td = firstT(s, /DELIVER iş 1: P1/);
    check(tp > 0 && tp < 14, id, 'yüklü robot parka gitmedi');
    check(td >= 14 && td <= 15.1, id, 'yol açılınca 1 s içinde teslime gitmedi (' + td + ')');
    check(s.brain.dsp.done === 1 && s.brain.dsp.requeued === 0, id, 'iş sıraya dönmeden bitmeli');
    if (!fails) console.log('PASS ' + id + ' yüklü yolsuz: ' + tp.toFixed(1).replace('.', ',') + ' s\'de parka (iş LOADED kaldı), yol açılınca ' + td.toFixed(1).replace('.', ',') + ' s\'de parktan teslime; bitti'); }
  { const s = R[5], id = 'SC-DP-06';
    base(s, id);
    const ty = firstT(s, /R1, R2 için yol verdi/), R2 = s.brain.w.robot[2];
    check(ty > 1.0 && ty < 1.3, id, 'yol verme 1 s beklemeden sonra olmadı (' + ty + ')');
    check(R2.edge === 255 && R2.from === N.A4, id, 'R2 hedefine (A4) varmalı');
    check(s.brain.dsp.requeued === 1 && s.brain.dsp.rb[1].state === DSP.DS.PARKED, id, 'R1\'in işi sıraya dönmeli, R1 parkta');
    if (!fails) console.log('PASS ' + id + ' yolsuz robot yol verdi (' + ty.toFixed(1).replace('.', ',') + ' s), R2 A4\'e vardı, R1\'in işi sıraya döndü ve R1 parka gitti'); }
  { const s = R[6], id = 'SC-DP-07';
    base(s, id);
    const d = s.brain.dsp, now = Math.round(s.t * 1000);
    const oldest = Math.max(0, ...d.job.filter(J => J.state === DSP.JOB.PENDING).map(J => (now - J.enq_ms) / 1000));
    const per = [1, 2, 3, 4, 5, 6].map(r => s.bots[r].jobs || 0);
    check(oldest < 60, id, 'en yaşlı bekleyen iş ' + oldest.toFixed(0) + ' s');
    check(per.every(n => n >= 1), id, 'her robot iş bitirmeli: ' + per.join(','));
    check(s.brain.dl.unresolved === 0, id, 'çözümsüz kilitlenme');
    if (!fails) console.log('PASS ' + id + ' 6 robot 120 s: ' + d.done + ' iş bitti (' + per.join(', ') + '), ' + d.assigned + ' atama, bekleyen ' +
                            DSP.dispatch_pending(d) + ' (en yaşlısı ' + oldest.toFixed(0) + ' s), kilitlenme ' + s.brain.dl.deadlocks + ', değişmez ihlali 0'); }
  { const s = R[7], id = 'SC-DP-08', k = s.k25, d = s.brain.dsp;
    base(s, id);
    const tq = firstT(s, /R1: iş 1 sıraya döndü/);
    check(k.offR1 > 0 && tq >= k.offR1 && tq - k.offR1 <= 0.15, id, 'R1 kapatılınca iş 1 hemen sıraya dönmedi (' + tq + ')');
    check(!k.r1Loaded, id, 'R1 seçili değilken yük aldı');
    check(k.offR2 > 0 && k.r2AtOn && k.r2AtOn.state === DSP.DS.PARKED && k.r2AtOn.resume === 1 && k.r2AtOn.job === 2, id,
          'R2 yüküyle parkta beklemedi: ' + JSON.stringify(k.r2AtOn));
    check(!has(s, /R2: iş 2 sıraya döndü/), id, 'yüklü robotun işi sıraya döndü');
    check(k.r2Deliver > 0 && k.r2Deliver - k.on <= 0.15 && !k.r2PickFirst, id, 'yeniden seçilince R2 önce teslime gitmedi (' + (k.r2Deliver - k.on) + ' s)');
    check(d.done === 2, id, 'iki iş bitmeli (' + d.done + ')');
    if (!fails) console.log('PASS ' + id + ' robot seçimi: R1 ' + k.offR1.toFixed(1).replace('.', ',') + ' s\'de kapatıldı, iş 1 aynı turda sıraya döndü, R1 yük almadı; R2 yüklüyken ' +
                            k.offR2.toFixed(1).replace('.', ',') + ' s\'de kapatıldı, yüküyle parkta bekledi (iş LOADED); ' + k.on.toFixed(0) + ' s\'de açılınca R2 ' +
                            ((k.r2Deliver - k.on) * 1000).toFixed(0) + ' ms içinde teslime çıktı; iki iş bitti'); }
  { /* HT-DP-16 (K-24): dispatch.js'in dispatch_rescued'ı, dispatch_test.c HT-DP-15 ile aynı dünya, adımlar ve beklenenler
       (A-09 senaryolarında kurtarma olmadığı için HT-DP-12 kaydı bu yolu kapsamaz). */
    const id = 'HT-DP-16', f0 = fails;
    const RSV = require(path.join(ALGO, 'common', 'rsv.js'));
    const fresh = () => {                              // dispatch_test.c reset() + only(1, 1)
      const w = RSV.world_init(), d = DSP.dispatch_init(w);
      for (let r = 2; r <= 6; r++) w.robot[r].cut = 1;
      return { w: w, d: d };
    };
    const toNode = (w, r, n) => {                      // fx_node
      const x = RSV.world_pose_res(w, r);
      if (w.ro[x] === r) { w.rs[x] = 0; w.ro[x] = 0; }
      Object.assign(w.robot[r], { from: n, edge: 255, safe: 0 });
      w.rs[n] = 2; w.ro[n] = r;
    };
    const hasA = (out, k, r) => out.act.some(a => a.kind === k && a.robot === r);
    const job = (d, jid) => d.job.find(J => J.state !== DSP.JOB.FREE && J.id === jid);
    let { w, d } = fresh();
    const P = w.robot[5].home;                         // P5
    let out = DSP.newOut();
    DSP.dispatch_add(d, 21, N.A0, N.A4, 0, 50);
    DSP.dispatch_step(d, w, 100, out);
    check(d.rb[1].state === DSP.DS.TO_PICKUP && d.rb[1].job !== 0, id, 'R1 işe atandı');
    out = DSP.newOut();
    check(DSP.dispatch_rescued(d, w, 1, P, out) === 1, id, 'yüksüz kurban kabul');
    let J = job(d, 21);
    check(J && J.state === DSP.JOB.PENDING && J.robot === 0 && J.enq_ms === 50 && hasA(out, DSP.DA.REQUEUE, 1) && d.requeued === 1, id,
          'yüksüz: iş sıraya döndü, yaşı korundu');
    check(d.rb[1].state === DSP.DS.TO_PARK && d.rb[1].job === 0 && d.rb[1].park === P && w.robot[1].goal === P &&
          w.robot[1].route.length === 1 && w.robot[1].route[0] === P, id, 'yüksüz: robot parka');
    ({ w, d } = fresh());
    out = DSP.newOut();
    DSP.dispatch_add(d, 22, N.A0, N.A4, 0, 0);
    DSP.dispatch_step(d, w, 100, out);
    toNode(w, 1, N.A0);
    DSP.dispatch_loaded(d, w, 1, 200, out);
    check(d.rb[1].state === DSP.DS.TO_DROP, id, 'R1 yüklü, teslime gidiyor');
    out = DSP.newOut();
    check(DSP.dispatch_rescued(d, w, 1, P, out) === 1, id, 'yüklü kurban kabul');
    J = job(d, 22);
    check(J && J.state === DSP.JOB.LOADED && J.robot === 1 && d.rb[1].resume === 1 && d.rb[1].state === DSP.DS.TO_PARK &&
          !hasA(out, DSP.DA.REQUEUE, 1) && w.robot[1].goal === P, id, 'yüklü: iş robotta, parka');
    toNode(w, 1, P);
    out = DSP.newOut();
    for (let t = 300; t <= 1500; t += 100) DSP.dispatch_step(d, w, t, out);
    check(hasA(out, DSP.DA.PARKED, 1) && hasA(out, DSP.DA.ROUTE, 1) && d.rb[1].state === DSP.DS.TO_DROP && d.rb[1].resume === 0 &&
          w.robot[1].goal === N.A4, id, 'yüklü: parkta PARKED, sonra teslim rotası');
    check(DSP.dispatch_rescued(d, w, 7, P, out) === 0 && DSP.dispatch_rescued(d, w, 2, N.A0, out) === 0, id, 'YR ve park olmayan düğüm reddedilir');
    if (fails === f0) console.log('PASS HT-DP-16 dispatch.js kurtarılan robot = HT-DP-15 adımları (yüksüz iş sıraya, yüklü iş robotta, parktan teslime)');
  }
  { /* HT-DP-18 (K-25 / K-26): dispatch.js'in seçim ve duraklatma yolu, dispatch_test.c HT-DP-17 ile aynı adımlar. */
    const id = 'HT-DP-18', f0 = fails;
    const RSV = require(path.join(ALGO, 'common', 'rsv.js'));
    const fresh = (a, b2) => {
      const w = RSV.world_init(), d = DSP.dispatch_init(w);
      for (let r = 1; r <= 6; r++) w.robot[r].cut = (r === a || r === b2) ? 0 : 1;
      return { w: w, d: d };
    };
    const toNode = (w, r, n) => {
      const x = RSV.world_pose_res(w, r);
      if (w.ro[x] === r) { w.rs[x] = 0; w.ro[x] = 0; }
      Object.assign(w.robot[r], { from: n, edge: 255, safe: 0 });
      w.rs[n] = 2; w.ro[n] = r;
    };
    const hasA = (out, k, r) => out.act.some(a => a.kind === k && a.robot === r);
    const job = (d, jid) => d.job.find(J => J.state !== DSP.JOB.FREE && J.id === jid);
    const run = (d, w, t0, t1, out) => { for (let t = t0; t <= t1; t += 100) DSP.dispatch_step(d, w, t, out); };
    let { w, d } = fresh(1, 1);
    let out = DSP.newOut();
    DSP.dispatch_add(d, 31, N.A0, N.A4, 0, 0);
    DSP.dispatch_step(d, w, 100, out);
    check(d.rb[1].state === DSP.DS.TO_PICKUP && d.rb[1].job !== 0, id, 'R1 işe atandı');
    out = DSP.newOut();
    check(DSP.dispatch_set_active(d, w, 1, 0, 200, out) === 1, id, 'kapatma kabul');
    check(job(d, 31).state === DSP.JOB.PENDING && job(d, 31).robot === 0 && hasA(out, DSP.DA.REQUEUE, 1) && d.rb[1].state === DSP.DS.TO_PARK &&
          !DSP.dispatch_active(d, 1), id, 'yüksüz kapatma');
    out = DSP.newOut();
    run(d, w, 300, 2000, out);
    check(job(d, 31).state === DSP.JOB.PENDING && d.rb[1].job === 0, id, 'kapalı robota iş verilmez');
    w.robot[2].cut = 0;
    run(d, w, 2100, 2100, out);
    check(job(d, 31).state === DSP.JOB.ASSIGNED && job(d, 31).robot === 2, id, 'iş R2ye');
    ({ w, d } = fresh(1, 1));
    out = DSP.newOut();
    DSP.dispatch_add(d, 32, N.A0, N.A4, 0, 0);
    DSP.dispatch_step(d, w, 100, out);
    toNode(w, 1, N.A0);
    DSP.dispatch_loaded(d, w, 1, 200, out);
    out = DSP.newOut();
    DSP.dispatch_set_active(d, w, 1, 0, 300, out);
    check(job(d, 32).state === DSP.JOB.LOADED && job(d, 32).robot === 1 && d.rb[1].resume === 1 && d.rb[1].state === DSP.DS.TO_PARK &&
          !out.act.some(a => a.kind === DSP.DA.REQUEUE) && w.robot[1].goal === d.rb[1].park, id, 'yüklü kapatma');
    toNode(w, 1, d.rb[1].park);
    out = DSP.newOut();
    run(d, w, 400, 3000, out);
    check(d.rb[1].state === DSP.DS.PARKED && d.rb[1].resume === 1 && !hasA(out, DSP.DA.ROUTE, 1), id, 'kapalıyken parkta bekler');
    out = DSP.newOut();
    DSP.dispatch_set_active(d, w, 1, 1, 3100, out);
    check(hasA(out, DSP.DA.ROUTE, 1) && d.rb[1].state === DSP.DS.TO_DROP && d.rb[1].resume === 0 && w.robot[1].goal === N.A4, id, 'açılınca önce teslim');
    ({ w, d } = fresh(1, 1));
    d.paused = 1 << 1;
    out = DSP.newOut();
    DSP.dispatch_add(d, 33, N.A0, N.A4, 0, 0);
    run(d, w, 100, 1000, out);
    check(d.rb[1].job === 0 && job(d, 33).state === DSP.JOB.PENDING, id, 'STOPa iş yok');
    d.paused = 0;
    run(d, w, 1100, 1100, out);
    check(job(d, 33).robot === 1, id, 'STOP kalkınca iş');
    check(DSP.dispatch_set_active(d, w, 7, 0, 0, out) === 0 && DSP.dispatch_set_active(d, w, 0, 0, 0, out) === 0, id, 'YR ve 0 reddedilir');
    ({ w, d } = fresh(1, 2));
    for (let r = 1; r <= 6; r++) w.robot[r].cut = 0;
    out = DSP.newOut();
    DSP.dispatch_set_active(d, w, 1, 0, 0, out);
    toNode(w, 1, N.A2);
    out = DSP.newOut();
    check(DSP.dispatch_adopt(d, w, 40, N.A0, N.A4, 0, 1, 100, out) === 1, id, 'senkronda yüklü iş');
    check(d.rb[1].resume === 1 && d.rb[1].state === DSP.DS.TO_PARK && w.robot[1].goal === d.rb[1].park, id, 'kapalı robotun yükü parka');
    ({ w, d } = fresh(1, 1));
    out = DSP.newOut();
    DSP.dispatch_add(d, 34, N.A0, N.A4, 0, 0);
    DSP.dispatch_step(d, w, 100, out);
    w.robot[1].cut = 1;
    out = DSP.newOut();
    DSP.dispatch_set_active(d, w, 1, 0, 200, out);
    check(job(d, 34).robot === 1 && out.act.length === 0, id, 'kesikken karar bekler');
    w.robot[1].cut = 0;
    run(d, w, 300, 300, out);
    check(job(d, 34).state === DSP.JOB.PENDING && d.rb[1].job === 0 && (d.rb[1].state === DSP.DS.TO_PARK || d.rb[1].state === DSP.DS.PARKED), id, 'geri gelince uygulanır');
    if (fails === f0) console.log('PASS HT-DP-18 dispatch.js seçim ve STOP duraklatması = HT-DP-17 adımları');
  }
  { /* HT-DP-20 (A6..A10): dispatch.js, dispatch_test.c HT-DP-19 ile aynı adımlar. */
    const id = 'HT-DP-20', f0 = fails;
    const RSV = require(path.join(ALGO, 'common', 'rsv.js'));
    const D = require(path.join(ALGO, 'common', 'depot.js'));
    const fresh = (a, b2) => {
      const w = RSV.world_init(), d = DSP.dispatch_init(w);
      for (let r = 1; r <= 6; r++) w.robot[r].cut = (r === a || r === b2) ? 0 : 1;
      return { w: w, d: d };
    };
    const toNode = (w, r, n) => {
      const x = RSV.world_pose_res(w, r);
      if (w.ro[x] === r) { w.rs[x] = 0; w.ro[x] = 0; }
      Object.assign(w.robot[r], { from: n, edge: 255, safe: 0 });
      w.rs[n] = 2; w.ro[n] = r;
    };
    const hasA = (out, k, r) => out.act.some(a => a.kind === k && a.robot === r);
    const job = (d, jid) => d.job.find(J => J.state !== DSP.JOB.FREE && J.id === jid);
    const run = (d, w, t0, t1, out) => { for (let t = t0; t <= t1; t += 100) DSP.dispatch_step(d, w, t, out); };
    let { w, d } = fresh(1, 3), out = DSP.newOut();
    DSP.dispatch_add(d, 50, N.A0, N.A4, 0, 0);
    d.vmax[3] = 4000;
    DSP.dispatch_step(d, w, 100, out);
    check(job(d, 50).robot === 3, id, 'uzak ama hızlı R3');
    ({ w, d } = fresh(1, 3));
    d.vmax[1] = D.planner_route(w, 1, w.robot[1].from, N.A0, null).cost;
    d.vmax[3] = D.planner_route(w, 3, w.robot[3].from, N.A0, null).cost;
    d.fault_n[1] = 2;
    DSP.dispatch_add(d, 51, N.A0, N.A4, 0, 0);
    DSP.dispatch_step(d, w, 100, out);
    check(job(d, 51).robot === 3, id, 'eşit sürede az arızalı R3');
    ({ w, d } = fresh(1, 1));
    DSP.dispatch_add(d, 52, N.A0, N.A4, 1, 0);
    DSP.dispatch_add(d, 53, N.A0, N.A4, 0, 0);
    DSP.dispatch_add(d, 54, N.A0, N.A4, 0, 0);
    check(DSP.dispatch_terms(d, w, 53, 0, 60) === 1 && DSP.dispatch_terms(d, w, 54, 0, 1) === 1, id, 'son süreler');
    check(DSP.dispatch_terms(d, w, 99, 0, 5) === 0 && DSP.dispatch_terms(d, w, 53, 7, 5) === 0, id, 'iş yok / YR sabitlenmez');
    DSP.dispatch_step(d, w, 100, out);
    check(job(d, 54).robot === 1, id, 'en erken son süreli iş önce');
    toNode(w, 1, N.A0);
    DSP.dispatch_loaded(d, w, 1, 200, out);
    toNode(w, 1, N.A4);
    out = DSP.newOut();
    DSP.dispatch_unloaded(d, w, 1, 1500, out);
    check(d.late === 1 && out.act[0].kind === DSP.DA.DONE && out.act[0].b === 1, id, 'geç teslim');
    ({ w, d } = fresh(1, 3));
    DSP.dispatch_add(d, 55, N.A0, N.A4, 0, 0);
    DSP.dispatch_terms(d, w, 55, 3, 0);
    DSP.dispatch_step(d, w, 100, out);
    check(job(d, 55).robot === 3, id, 'sabit iş R3');
    ({ w, d } = fresh(1, 3));
    DSP.dispatch_add(d, 60, N.A0, N.A4, 0, 0);
    DSP.dispatch_step(d, w, 100, out);
    toNode(w, 1, N.A0);
    DSP.dispatch_loaded(d, w, 1, 200, out);
    d.faulty = 1 << 1;
    run(d, w, 300, 300, out);
    check(d.rb[1].resume === 1 && d.rb[1].state === DSP.DS.TO_PARK && job(d, 60).state === DSP.JOB.LOADED, id, 'arızalı yüklü parka');
    const park = d.rb[1].park;
    toNode(w, 1, park);
    out = DSP.newOut();
    run(d, w, 400, 400, out);
    let J = job(d, 60);
    check(hasA(out, DSP.DA.HANDOVER, 1) && d.rb[1].hand !== 0 && d.rb[1].job === 0 && J.state === DSP.JOB.ASSIGNED && J.robot === 3 &&
          D.NODES[J.pickup].type === D.NODE.CORR && D.EDGES[D.map_edge_between(J.pickup, park)].kind === D.EK.SPUR, id, 'parkta devir');
    toNode(w, 3, J.pickup);
    check(DSP.dispatch_loaded(d, w, 3, 500, out) === 1 && d.rb[1].hand === 0 && d.handovers === 1, id, 'R3 yükledi, R1 serbest');
    d.faulty = 0;
    DSP.dispatch_add(d, 61, N.A0, N.A4, 0, 0);
    run(d, w, 600, 600, out);
    check(job(d, 61).robot === 1, id, 'arıza bitince R1 iş alır');
    ({ w, d } = fresh(1, 3));
    DSP.dispatch_add(d, 70, N.A0, N.A4, 0, 0);
    DSP.dispatch_step(d, w, 100, out);
    check(DSP.dispatch_move(d, w, 1, 3, 200, out) === 1 && job(d, 70).state === DSP.JOB.PENDING && job(d, 70).pin === 3, id, 'yüksüz devir');
    run(d, w, 300, 300, out);
    check(job(d, 70).robot === 3, id, 'devredilen iş R3te');
    check(DSP.dispatch_move(d, w, 3, DSP.DP_PIN_FAST, 400, out) === 0, id, 'daha hızlı yok');
    d.vmax[1] = 800;
    check(DSP.dispatch_move(d, w, 3, DSP.DP_PIN_FAST, 400, out) === 1 && job(d, 70).pin === 1, id, 'en hızlı R1');
    check(DSP.dispatch_move(d, w, 2, 1, 400, out) === 0 && DSP.dispatch_move(d, w, 1, 7, 400, out) === 0, id, 'geçersiz devir');
    ({ w, d } = fresh(1, 3));
    DSP.dispatch_add(d, 71, N.A0, N.A4, 0, 0);
    DSP.dispatch_step(d, w, 100, out);
    toNode(w, 1, N.A0);
    DSP.dispatch_loaded(d, w, 1, 200, out);
    check(DSP.dispatch_move(d, w, 1, 0, 300, out) === 1 && d.rb[1].give === 1 && d.rb[1].state === DSP.DS.TO_PARK, id, 'yüklü devir');
    toNode(w, 1, d.rb[1].park);
    run(d, w, 400, 400, out);
    check(job(d, 71).robot === 3 && d.rb[1].hand !== 0, id, 'parkta devretti');
    ({ w, d } = fresh(1, 3));
    out = DSP.newOut();
    check(DSP.dispatch_goto(d, w, 1, N.B2, 100, out) === 1 && d.rb[1].state === DSP.DS.GOTO && w.robot[1].goal === N.B2 &&
          out.act[0].a === DSP.PUR.GOTO, id, 'GIT R1 B2');
    toNode(w, 1, N.B2);
    run(d, w, 200, 3000, out);
    check(d.rb[1].state === DSP.DS.GOTO && w.robot[1].from === N.B2, id, 'B2de bekler');
    DSP.dispatch_add(d, 72, N.A0, N.A4, 0, 0);
    DSP.dispatch_terms(d, w, 72, 1, 0);
    run(d, w, 3100, 3100, out);
    check(job(d, 72).robot === 1, id, 'GITteki robot iş alır');
    check(DSP.dispatch_goto(d, w, 1, N.C2, 3200, out) === 0 && DSP.dispatch_goto(d, w, 3, N.BK1, 3200, out) === 0, id, 'meşgul ve üs ret');
    ({ w, d } = fresh(1, 3));
    out = DSP.newOut();
    DSP.dispatch_goto(d, w, 1, N.B2, 100, out);
    toNode(w, 1, N.B2);
    run(d, w, 200, 400, out);
    d.blocking = 1 << 1;                       // biri R1'i bekliyor
    run(d, w, 500, 500, out);
    check(d.rb[1].state === DSP.DS.TO_PARK && w.robot[1].goal === d.rb[1].park, id, 'yol kapatan GIT robotu parka');
    if (fails === f0) console.log('PASS HT-DP-20 dispatch.js A6..A10 = HT-DP-19 adımları (en erken varış, son süre, sabit iş, devir, GIT)');
  }
  fs.writeFileSync(f1, rec.calls.join('\n') + '\n');
  fs.writeFileSync(f2, rec.outs.join('\n') + '\n');
  console.log('kayıt: ' + rec.calls.length + ' dağıtıcı çağrısı');
  if (fails) process.exit(1);
} else if (mode === 'check') {
  IO.compare('HT-DP-12', 'dispatch.js = dispatch.c', f1, f2);
} else {
  console.error('kullanım: node test_dp_js.js gen|check ...');
  process.exit(2);
}
