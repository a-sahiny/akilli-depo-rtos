// A-15 JS eşi = C denetimi ve senaryo testleri (sayfadaki depo modeli).
//   node test_qc_js.js gen   <qc_calls.txt> <qc_js_out.txt>   5 senaryoyu koşar; her karar çağrısını (dünya anlık görüntüsüyle)
//                                                           ve JS sonucunu yazar; SC-QC-01..05 denetimleri; HT-QC-13 (qc.js
//                                                           kurtarma fonksiyonları HT-QC-12'nin adımları ve beklenenleriyle)
//   node test_qc_js.js check <qc_js_out.txt> <qc_c_out.txt>   C'nin yeniden oynatma sonucunu JS ile satır satır karşılaştırır
'use strict';
const fs = require('fs');
const path = require('path');
const DIR = path.join(__dirname, '..', '..', 'tools', 'html', '19_algo', 'a15_deprem');
const Q = require(path.join(DIR, 'qc.js'));
const SIM = require(path.join(DIR, 'sim.js'));

function worldInts(w) {
  const v = [];
  for (let i = 0; i < 63; i++) v.push(w.rs[i]);
  for (let i = 0; i < 63; i++) v.push(w.ro[i]);
  for (let i = 0; i < 63; i++) v.push(w.closed[i]);
  for (let i = 0; i < 22; i++) v.push(w.edge_obs[i]);
  for (let r = 1; r <= 8; r++) {
    const R = w.robot[r];
    v.push(R.carrier, R.home, R.cut, R.from, R.edge, R.dir, R.safe, R.before_obs, R.goal, R.route.length);
    for (let i = 0; i < 24; i++) v.push(i < R.route.length ? R.route[i] : 0);
  }
  return v.join(' ');
}

/* qc_test.c dump() ile aynı sıra */
function dump(fn, ret, out, s, w) {
  const v = [fn, ret, out.act.length];
  out.act.forEach(a => v.push(a.kind, a.robot, a.a, a.b));
  v.push('|', s.level, s.speed_pct, s.obs.length);
  s.obs.forEach(o => v.push(o.id, o.e, o.kind, o.rack));
  v.push(s.queue.length);
  s.queue.forEach(x => v.push(x));
  for (let k = 1; k <= 2; k++) {
    const T = s.task[k];
    v.push(T.phase, T.obs, T.e, T.d, T.x, T.y, T.kind, T.rack, s.bin[k].length);
    s.bin[k].forEach(x => v.push(x));
    v.push(s.tabu_obs[k], s.tabu_until[k]);
  }
  for (let r = 1; r <= 8; r++) v.push(s.yield_to[r]);
  v.push(s.progress_ms, s.stalls, s.dropped, s.detours, '|', w.closed[Q.map_lane(12, 0)], w.closed[Q.B2], w.closed[Q.map_lane(13, 0)]);
  for (let e = 0; e < 22; e++) v.push(w.edge_obs[e]);
  for (let r = 1; r <= 8; r++) {
    const R = w.robot[r];
    v.push(R.from, R.dir, R.goal, R.route.length);
    R.route.forEach(x => v.push(x));
  }
  return v.join(' ');
}

let fails = 0;
function check(ok, id, what) {
  if (!ok) { console.error('FAIL ' + id + ': ' + what); fails++; }
}

/* Bir senaryoyu baştan sona koşar; kararları ve bölgeye girişleri toplar. */
function run(si, rec) {
  const acts = [];
  const sim = SIM.make(si, { rec: rec });
  const origAfter = rec.after;
  rec.after = (fn, ret, out, s, w) => { out.act.forEach(a => acts.push({ t: sim.t, fn: fn, a: a })); origAfter(fn, ret, out, s, w); };
  const inZone = b => (b.pose.k === 'node' && b.pose.n === Q.B2) || (b.pose.k === 'lane' && (b.pose.e === 12 || b.pose.e === 13));
  const zoneEntries = [];
  let prev = sim.bots.map(b => b && inZone(b));
  while (!sim.done) {
    sim.step();
    for (let r = 1; r <= 8; r++) {
      const z = inZone(sim.bots[r]);
      if (z && !prev[r] && sim.w.closed[Q.B2]) zoneEntries.push({ t: sim.t, r: r });
      prev[r] = z;
    }
  }
  rec.after = origAfter;
  return { sim, acts, zoneEntries };
}

const [mode, f1, f2] = process.argv.slice(2);
if (mode === 'gen') {
  const calls = [], jsOut = [];
  const rec = {
    before: (fn, now, a, b, c, w) => calls.push(fn + ' ' + now + ' ' + a + ' ' + b + ' ' + c + ' ' + worldInts(w)),
    after: (fn, ret, out, s, w) => jsOut.push(dump(fn, ret, out, s, w))
  };
  const R = [];
  SIM.SCEN.forEach((sc, si) => {
    calls.push('0 0 ' + si + ' 0 0');
    R.push(run(si, rec));
  });
  fs.writeFileSync(f1, calls.join('\n') + '\n');
  fs.writeFileSync(f2, jsOut.join('\n') + '\n');

  const kinds = (r, k) => r.acts.filter(x => x.a.kind === k);
  const summary = (r) => r.sim.log.filter(l => l.cls).length;
  R.forEach((r, si) => {
    check(r.sim.inv.length === 0, 'SC-QC-0' + (si + 1), 'değişmez: ' + r.sim.inv.slice(0, 3).join('; '));
    check(r.acts.every(x => x.a.kind !== Q.QA.DROP), 'SC-QC-0' + (si + 1), 'engel reddedilmedi');
  });
  /* SC-QC-01 seviyeler */
  {
    const r = R[0];
    const sp = kinds(r, Q.QA.SPEED).map(x => x.a.a).join(',');
    check(sp === '60,30,60,100', 'SC-QC-01', 'hız sırası ' + sp);
    check(kinds(r, Q.QA.SYNC_REQ).length === 1, 'SC-QC-01', 'SYNC_REQ bir kez');
    check(kinds(r, Q.QA.ROUTE).some(x => x.a.a === Q.PUR.DETOUR && x.a.b === 1), 'SC-QC-01', 'L2\'de DETOUR');
    check(r.zoneEntries.length === 0, 'SC-QC-01', 'kapalı bölgeye yeni giriş: ' + JSON.stringify(r.zoneEntries));
    const jobs = r.sim.log.filter(l => /SPEED/.test(l.txt)).length;
    console.log('PASS SC-QC-01 seviyeler: hız ' + sp + ' %, ' + kinds(r, Q.QA.ROUTE).filter(x => x.a.a === Q.PUR.DETOUR).length +
                ' DETOUR, kapalı bölgeye yeni giriş 0, SYNC_REQ 1' + (jobs ? '' : ''));
  }
  /* SC-QC-02 koridor */
  {
    const r = R[1], s = r.sim;
    const task = kinds(r, Q.QA.TASK)[0];
    const yld = kinds(r, Q.QA.YIELD)[0];
    const clr = s.log.find(l => /kaldırdı/.test(l.txt));
    check(task && task.a.robot === 8 && task.a.b === 4, 'SC-QC-02', 'YR2 A4 ucundan');
    check(yld && yld.a.robot === 2 && yld.a.a === 8, 'SC-QC-02', 'R2 YR2\'ye yol verir');
    check(clr && clr.t < 12000, 'SC-QC-02', 'engel 12 s içinde kalktı');
    check(s.rack[1] === 6, 'SC-QC-02', 'RAF2 dolduruldu');
    check(s.bots[8].pose.k === 'node' && s.bots[8].pose.n === 20, 'SC-QC-02', 'YR2 üssünde');
    check(s.s.stalls === 0, 'SC-QC-02', 'STALL yok');
    console.log('PASS SC-QC-02 koridorda düşme: YR2 A4 ucundan, R2 güvenlik şeridine çekildi, engel ' + (clr.t / 1000).toFixed(1) +
                ' s\'de kalktı, RAF2 dolduruldu, YR2 üssünde');
  }
  /* SC-QC-03 dar geçit */
  {
    const r = R[2], s = r.sim;
    const task = kinds(r, Q.QA.TASK)[0];
    const clr = s.log.find(l => /kaldırdı/.test(l.txt));
    check(kinds(r, Q.QA.BACKOFF).some(x => x.a.robot === 3), 'SC-QC-03', 'R3 geri çekildi');
    check(task && task.a.robot === 7 && task.a.b === 2, 'SC-QC-03', 'YR1 A2 (dış uç) ucundan');
    check(clr && clr.t < 16000, 'SC-QC-03', 'engel 16 s içinde kalktı');
    check(s.rack[0] === 6, 'SC-QC-03', 'RAF1 dolduruldu');
    check(s.bots[7].pose.k === 'node' && s.bots[7].pose.n === 19, 'SC-QC-03', 'YR1 üssünde');
    check(!r.acts.some(x => x.a.kind === Q.QA.ROUTE && x.a.robot === 3 && x.a.b === 0), 'SC-QC-03', 'R3 yolsuz kalmadı');
    console.log('PASS SC-QC-03 dar geçitte düşme: R3 BACKOFF, YR1 A2\'den girdi, engel ' + (clr.t / 1000).toFixed(1) + ' s\'de kalktı, YR1 geri çıkıp RAF1\'i doldurdu');
  }
  /* SC-QC-04 hasar */
  {
    const r = R[3], s = r.sim;
    const tasks = kinds(r, Q.QA.TASK);
    const clr = s.log.find(l => /denetledi/.test(l.txt));
    check(tasks.length === 1 && tasks[0].t >= 14000, 'SC-QC-04', 'hasar görevi yalnız END\'den sonra');
    check(kinds(r, Q.QA.ROUTE).some(x => x.a.a === Q.PUR.INSPECT), 'SC-QC-04', 'INSPECT rotası');
    check(clr && clr.t < 30000, 'SC-QC-04', 'denetim bitti');
    check([7, 8].every(k => s.bots[k].pose.k === 'node' && s.bots[k].pose.n === 12 + k), 'SC-QC-04', 'YR\'ler üssünde');
    console.log('PASS SC-QC-04 hasar: deprem sürerken görev yok, END\'den sonra ' + Q.rname(tasks[0].a.robot) + ' denetledi (' + (clr.t / 1000).toFixed(1) + ' s)');
  }
  /* SC-QC-05 STALL */
  {
    const r = R[4], s = r.sim;
    const st = kinds(r, Q.QA.STALL);
    const op = s.log.find(l => /Operatör/.test(l.txt));
    check(st.length === 1 && st[0].t >= 32000 && st[0].t <= 32100 && st[0].a.a === 1, 'SC-QC-05', 'tek STALL ~32 s, engel #1');
    check(op && op.t >= 34000 && op.t <= 34200, 'SC-QC-05', 'operatör 2 s sonra kaldırdı');
    check(s.s.obs.length === 0, 'SC-QC-05', 'engel kalmadı');
    console.log('PASS SC-QC-05 uzun deprem: ilk engelden 30 s sonra tek STALL (' + (st[0].t / 1000).toFixed(1) + ' s, engel #1), operatör kaldırdı');
  }
  { /* HT-QC-13 (K-24): qc.js'in kurtarma fonksiyonları, qc_test.c HT-QC-12 ile aynı dünya, aynı adımlar, aynı beklenen
       değerler. HT-QC-11 senaryolarında kurtarma olmadığı için kurtarma yolunun JS = C kanıtı budur. */
    const id = 'HT-QC-13', RS = Q.RS, QT = Q.QT, QA = Q.QA, f0 = fails;
    const D = require(path.join(DIR, '..', 'common', 'depot.js'));
    const reset = () => {                              // qc_test.c world_reset: 1..6 taşıyıcı yuvalarında, YR'ler üste
      const w = D.world_new();
      for (let r = 1; r <= 8; r++) { const R = w.robot[r]; R.carrier = r <= 6 ? 1 : 0; w.rs[R.home] = RS.OCCUPIED; w.ro[R.home] = r; }
      return { w: w, s: Q.qc_new() };
    };
    const putLane = (w, r, e, d) => {                  // put_lane: karar düğümü şeridin sonu
      const R = w.robot[r], L = Q.map_lane(e, d);
      w.rs[R.from] = RS.FREE; w.ro[R.from] = 0;
      R.edge = e; R.dir = d; R.from = d === 0 ? Q.EDGES[e].b : Q.EDGES[e].a;
      w.rs[L] = RS.OCCUPIED; w.ro[L] = r;
    };
    const putBox = (w, r, n) => {
      const R = w.robot[r];
      w.rs[R.from] = RS.FREE; w.ro[R.from] = 0;
      R.from = n; R.edge = Q.NODE_NONE; w.rs[n] = RS.OCCUPIED; w.ro[n] = r;
    };
    const cnt = (out, k, r) => out.act.filter(a => a.kind === k && a.robot === r).length;
    const newOut = () => ({ act: [], lost: 0 });
    let { w, s } = reset();
    putLane(w, 3, 5, 0);                               // C1→C2: vinç noktası C1 (9)
    let out = newOut();
    check(Q.qc_rescue_request(s, w, 3, 9, 1000, out) === 1, id, 'istek kabul');
    check(s.task[1].phase === QT.GO && s.task[1].rescue === 3 && s.task[1].x === 9 && w.robot[7].goal === 9, id, 'en yakın YR1 vinç noktasına');
    check(cnt(out, QA.RESCUE, 7) === 1 && cnt(out, QA.ROUTE, 7) === 1 && s.task[2].phase === QT.NONE, id, 'QA_RESCUE + ROUTE, YR2 boşta');
    out = newOut();
    check(Q.qc_rescue_request(s, w, 3, 9, 1100, out) === 0, id, 'aynı robot için ikinci istek yok');
    check(Q.qc_rescue_phase(s, 3) === QT.GO, id, 'faz GO');
    putBox(w, 7, 9);
    Q.qc_rescue_at(s, 7, 9);
    check(s.task[1].phase === QT.WORK, id, 'vinç noktasında WORK');
    out = newOut();
    const park = Q.qc_rescue_lifted(s, w, 7, 3, 2000, out);
    check(park === 15, id, 'tek boş park P3 (' + park + ')');
    const L = Q.map_lane(5, 0), R3 = w.robot[3];
    check(w.rs[L] === RS.FREE && w.ro[L] === 0, id, "R3'ün şeridi boşaldı");
    check(R3.edge === Q.NODE_NONE && R3.from === 9 && R3.goal === 15 && R3.route.length === 1, id, 'R3 platformda, park kavşağında, hedef P3');
    check(s.task[1].phase === QT.DROP && s.task[1].x === 9 && s.task[1].y === 15, id, 'YR zaten kavşakta: DROP');
    check(Q.qc_rescue_lifted(s, w, 7, 3, 2100, out) === Q.NODE_NONE, id, 'faz uymayan ikinci LIFTED reddedilir');
    out = newOut();
    check(Q.qc_rescue_dropped(s, w, 7, 3, 3000, out) === 1, id, 'DROPPED');
    check(s.task[1].phase === QT.NONE && s.task[1].rescue === 0 && Q.qc_rescue_phase(s, 3) === QT.NONE, id, 'görev bitti');
    check(w.robot[7].goal === 19 && cnt(out, QA.ROUTE, 7) === 1, id, 'YR1 üsse dönüyor');
    ({ w, s } = reset());                              // iki YR meşgul: istek kuyrukta
    putLane(w, 3, 5, 0);
    s.task[1].phase = QT.RACK;
    s.task[2].phase = QT.RACK;
    out = newOut();
    check(Q.qc_rescue_request(s, w, 3, 9, 1000, out) === 1, id, 'meşgulken istek kuyrukta');
    check(s.rq.length === 1 && Q.qc_rescue_phase(s, 3) === QT.GO, id, 'kuyrukta: robot yerinde bekletilir');
    s.task[2].phase = QT.NONE;
    out = newOut();
    Q.qc_helper_step(s, w, 8, 1500, out);
    check(s.rq.length === 0 && s.task[2].rescue === 3 && s.task[2].phase === QT.GO, id, 'YR2 boşalınca kurtarma ona');
    if (fails === f0) console.log('PASS HT-QC-13 qc.js kurtarma = HT-QC-12 adımları: en yakın YR, tek istek, vinç, park P3, DROP, üsse dönüş, kuyruk (17 kontrol)');
    /* HT-QC-15 (K-26): qc.js qc_winch_point, qc_test.c HT-QC-14 ile aynı dünyalar. */
    const f1 = fails;
    ({ w, s } = reset());
    putLane(w, 3, 5, 0);
    check(Q.qc_winch_point(w, 3) === 9, 'HT-QC-15', 'şeritte arka uç');
    putBox(w, 4, 9);
    check(Q.qc_winch_point(w, 3) === 10, 'HT-QC-15', 'arka dolu: karar düğümü');
    putBox(w, 5, 10);
    check(Q.qc_winch_point(w, 3) === 9, 'HT-QC-15', 'ikisi dolu: arka uç');
    ({ w, s } = reset());
    putBox(w, 3, 1);
    const xw = Q.qc_winch_point(w, 3);
    check(xw !== Q.NODE_NONE && xw !== 1 && Q.map_edge_between(1, xw) >= 0 && w.rs[xw] === RS.FREE, 'HT-QC-15', 'kutuda boş komşu');
    check(Q.qc_winch_point(w, 1) === Q.NODE_NONE && Q.qc_winch_point(w, 7) === Q.NODE_NONE, 'HT-QC-15', 'yuvada çekilmez');
    if (fails === f1) console.log('PASS HT-QC-15 qc.js qc_winch_point = HT-QC-14');
  }
  console.log('senaryo kaydı: ' + calls.length + ' satır, ' + jsOut.length + ' karar çağrısı');
  if (fails) process.exit(1);
} else if (mode === 'check') {
  const js = fs.readFileSync(f1, 'utf8').replace(/\r/g, '').trim().split('\n');
  const c = fs.readFileSync(f2, 'utf8').replace(/\r/g, '').trim().split('\n');
  if (js.length !== c.length) { console.error('FAIL HT-QC-11: satır sayısı JS ' + js.length + ', C ' + c.length); process.exit(1); }
  for (let i = 0; i < js.length; i++) {
    if (js[i] !== c[i]) { console.error('FAIL HT-QC-11 çağrı ' + (i + 1) + '\n  JS: ' + js[i].slice(0, 400) + '\n  C : ' + c[i].slice(0, 400)); process.exit(1); }
  }
  console.log('PASS HT-QC-11 qc.js = quake_ctrl.c + planner.c: ' + js.length + ' karar çağrısının sonucu satır satır aynı');
} else {
  console.error('kullanım: node test_qc_js.js gen|check ...');
  process.exit(2);
}
