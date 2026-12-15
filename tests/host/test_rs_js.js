// A-06 / A-07: sayfadaki depo modelinin senaryo testleri (SC-RS-01..10) ve JS = C kayıt karşılaştırması (HT-RS-16).
//   node test_rs_js.js gen   <rs_calls.txt> <rs_js_out.txt>   10 senaryoyu koşar; her rezervasyon / olay çağrısını dünya
//                                                           anlık görüntüsüyle ve JS sonucunu yazar, senaryo ölçütlerini denetler
//   node test_rs_js.js check <rs_js_out.txt> <rs_c_out.txt>   reserve_test.c'nin yeniden oynatma sonucunu satır satır karşılaştırır
'use strict';
const fs = require('fs');
const path = require('path');
const ALGO = path.join(__dirname, '..', '..', 'tools', 'html', '19_algo');
const D = require(path.join(ALGO, 'common', 'depot.js'));
const PHYS = require(path.join(ALGO, 'common', 'phys.js'));
const S = require(path.join(ALGO, 'a06_rezervasyon', 'scen.js'));

function worldInts(w) {
  const v = [].concat(Array.from(w.rs), Array.from(w.ro), Array.from(w.closed), Array.from(w.edge_obs));
  for (let r = 1; r <= 8; r++) {
    const R = w.robot[r];
    v.push(R.carrier, R.home, R.from, R.edge, R.dir, R.safe, R.goal, R.ev_seq, R.ev_seen, R.grant_gen, R.need.length,
           R.route.length, R.need.length + R.route.length);
    R.need.forEach(x => v.push(x));
    R.route.forEach(x => v.push(x));
  }
  v.push(w.ev_violations);
  return v.join(' ');
}
/* reserve_test.c dump() ile aynı biçim. */
function dump(fn, ret, r, w) {
  const R = w.robot[r];
  return fn + ' ' + ret + ' | ' + Array.from(w.rs).join(' ') + ' | ' + Array.from(w.ro).join(' ') + ' | ' +
    [R.from, R.edge, R.dir, R.safe, R.grant_gen, R.need.length, R.route.length, R.ev_seq].concat(R.need, [w.ev_violations]).join(' ');
}

let fails = 0;
function check(ok, id, what) {
  if (!ok) { console.error('FAIL ' + id + ': ' + what); fails++; }
  return ok;
}
const has = (sim, re, t0, t1) => sim.log.some(l => re.test(l.txt) && (t0 === undefined || l.t >= t0) && (t1 === undefined || l.t <= t1));

const [mode, f1, f2] = process.argv.slice(2);
if (mode === 'gen') {
  const calls = [], outs = [];
  const rec = {
    before: (fn, r, args, w) => calls.push([fn, r].concat(args).join(' ') + ' ' + worldInts(w)),
    after: (fn, ret, r, w) => outs.push(dump(fn, ret, r, w))
  };
  const R = S.SCEN.map((sc, i) => { const sim = S.build(PHYS, i, { rec: rec }); while (!sim.done) sim.step(); return sim; });
  const base = (sim, id) => {
    check(sim.brain.w.ev_violations === 0, id, 'kural dışı giriş ' + sim.brain.w.ev_violations);
    check(sim.inv.length === 0, id, 'değişmez ihlali ' + sim.inv.length + (sim.inv.length ? ' (I' + sim.inv[0].inv.code + ')' : ''));
  };
  const jobs = (sim, r) => sim.bots[r].jobs || 0;
  { const s = R[0], id = 'SC-RS-01';
    base(s, id);
    check(has(s, /R1 bekliyor: BUSY \(R2\) \{A1, A1→A2\}/), id, 'R1 durma çizgisinde {A1, A1→A2} için R2 yüzünden beklemedi');
    check(jobs(s, 1) >= 2 && jobs(s, 2) >= 1, id, 'işler: R1 ' + jobs(s, 1) + ', R2 ' + jobs(s, 2));
    if (!fails) console.log('PASS ' + id + ' kavşak + çıkış: R2 {A1, A1→A2} ikilisini aldı, R1 durma çizgisinde BUSY (R2) bekledi, kavşakta beklenmedi; ihlal 0'); }
  { const s = R[1], id = 'SC-RS-02';
    base(s, id);
    check(!has(s, /bekliyor: BUSY.*\{A\d→A\d\}/), id, 'karşı yönde şerit beklemesi oldu');
    check(jobs(s, 1) >= 1 && jobs(s, 2) >= 1, id, 'iki robot da varmalı');
    if (!fails) console.log('PASS ' + id + ' karşı yönler: ayrı şeritler, şerit beklemesi yok; ihlal 0'); }
  { const s = R[2], id = 'SC-RS-03';
    base(s, id);
    check(has(s, /GRANT R\d gen \d+: \{[^}]*Z1[^}]*B2[^}]*Z2/) || has(s, /GRANT R\d gen \d+: \{[^}]*Z2[^}]*B2[^}]*Z1/), id, 'dar bölge zinciri tek GRANT\'ta verilmedi');
    check(jobs(s, 1) >= 1 && jobs(s, 2) >= 1, id, 'iki robot da bölgeden geçmeli');
    if (!fails) console.log('PASS ' + id + ' dar bölge zinciri: tek GRANT (≤ 6 kaynak), içeride karşılaşma yok, ihlal 0'); }
  { const s = R[3], id = 'SC-RS-04';
    base(s, id);
    check(s.lastMove < 10 && jobs(s, 1) === 0 && jobs(s, 2) === 0, id, 'önleme kapalıyken kilitlenme beklenirdi (son hareket ' + s.lastMove.toFixed(1) + ' s)');
    if (!fails) console.log('PASS ' + id + ' önleme kapalı: ' + s.lastMove.toFixed(1) + ' s\'de kilitlendi (A-10 gerekir), ihlal 0'); }
  { const s = R[4], id = 'SC-RS-05';
    base(s, id);
    check(has(s, /R1 bekliyor: CLOSED/, 1, 12), id, 'R1 kapalı bölgede CLOSED beklemedi');
    check(jobs(s, 2) >= 1, id, 'içerideki R2 çıkmalı');
    check(jobs(s, 1) >= 1, id, 'bölge açılınca R1 geçmeli');
    if (!fails) console.log('PASS ' + id + ' L2: içerideki R2 çıktı, R1 CLOSED bekledi, açılınca geçti; ihlal 0'); }
  { const s = R[5], id = 'SC-RS-06';
    base(s, id);
    check(has(s, /R1 bekliyor: BLOCKED/, 0, 9), id, 'R1 engelde BLOCKED beklemedi');
    check(has(s, /GRANT YR1 gen \d+: \{[^}]*A1→A2/, 0, 9), id, 'YR1 engelli görev şeridini almadı');
    check(jobs(s, 1) >= 1, id, 'engel kalkınca R1 varmalı');
    if (!fails) console.log('PASS ' + id + ' engel: R1 BLOCKED, görevli YR1 engelli şeridi aldı, kalkınca R1 geçti; ihlal 0'); }
  { const s = R[6], id = 'SC-RS-07';
    base(s, id);
    check(has(s, /R2 güvenlik şeridine çekildi/), id, 'R2 çekilmedi');
    check(has(s, /GRANT YR1 gen \d+: \{A2, A2→A3\}/, 3, 9), id, 'YR1 boşalan şeridi almadı');
    check(jobs(s, 2) >= 1, id, 'R2 güvenlik şeridinden devam etmeli');
    if (!fails) console.log('PASS ' + id + ' güvenlik şeridi: R2 çekildi, YR1 boşalan şeride girdi, R2 sonra devam etti; ihlal 0'); }
  { const s = R[7], id = 'SC-RS-08';
    base(s, id);
    check(has(s, /bekliyor: TX dolu/), id, 'TX dolu beklemesi yok');
    check(jobs(s, 1) >= 1 && jobs(s, 2) >= 1, id, 'yeniden istekle iş bitmeli');
    if (!fails) console.log('PASS ' + id + ' TX dolu: rezervasyon yapılmadı, 100 ms sonra yeniden istendi; ihlal 0'); }
  { const s = R[8], id = 'SC-RS-09';
    check(s.brain.w.ev_violations === 1, id, 'kural dışı giriş 1 olmalı: ' + s.brain.w.ev_violations);
    check(s.inv.length > 0 && s.inv[0].inv.code === 4 && s.inv[0].inv.robot === 3, id, 'I4 (R3 GRANT\'sız şeritte) görülmedi');
    if (!fails) console.log('PASS ' + id + ' GRANT\'sız giriş: VIOLATION (dünya değişmedi) ve I4 değişmez ihlali bulundu'); }
  { const s = R[9], id = 'SC-RS-10';
    base(s, id);
    const js = [1, 2, 3, 4, 5, 6].map(r => jobs(s, r));
    check(js.every(n => n >= 4), id, 'her robot ≥ 4 iş: ' + js.join(','));
    check(s.lastMove >= 89, id, 'sonuna kadar hareket');
    if (!fails) console.log('PASS ' + id + ' 6 robot 90 s: ' + s.stats.jobs + ' iş (' + js.join(', ') + '), ' + s.stats.grants + ' GRANT, ' +
                            s.stats.enters + ' giriş, değişmez ihlali 0'); }
  { // HT-RS-15 JS eşi: kendi kaynağı OCCUPIED kalır (C birim testiyle aynı kurgu)
    const RSV = require(path.join(ALGO, 'common', 'rsv.js'));
    const w = RSV.world_init();
    w.rs[13] = 0; w.ro[13] = 0; w.robot[1].from = 1; w.rs[1] = 2; w.ro[1] = 1;
    RSV.reserve_commit(w, 1, [1, D.map_hop_res(1, 2)]);
    check(w.rs[1] === 2 && w.rs[D.map_hop_res(1, 2)] === 1, 'HT-RS-15', 'JS: kendi kutusu OCCUPIED kalmalı');
    if (!fails) console.log('PASS HT-RS-15 JS eşi: kendi kaynağı OCCUPIED kaldı (C ile aynı)');
  }
  { // HT-WO-16 JS eşi (13.12.2026): kendi GRANT'ındaki UNCERTAIN şeride aynı kuşakla giriş izinli, başkasınınkine ihlal (C ile aynı)
    const RSV = require(path.join(ALGO, 'common', 'rsv.js'));
    const x = D.map_hop_res(1, 2);
    const kur = () => { const w = RSV.world_init(); w.robot[1].from = 1; w.rs[1] = 2; w.ro[1] = 1; RSV.reserve_commit(w, 1, [x]); return w; };
    const w1 = kur();
    w1.rs[x] = 3;                                                 // UNCERTAIN, sahip R1
    const r1 = RSV.world_enter(w1, 1, 1, RSV.EV.ENTER_LANE, x, 1, w1.robot[1].grant_gen);
    check(r1 === RSV.EVR.APPLIED && w1.rs[x] === 2 && w1.ev_violations === 0, 'HT-WO-16', 'JS: kendi UNCERTAIN şeridine giriş kabul edilmeli: ' + r1);
    const w2 = kur();
    w2.rs[x] = 3; w2.ro[x] = 2;                                   // başkasının UNCERTAIN kaynağı
    const r2 = RSV.world_enter(w2, 1, 1, RSV.EV.ENTER_LANE, x, 1, w2.robot[1].grant_gen);
    check(r2 === RSV.EVR.VIOLATION, 'HT-WO-16', 'JS: başkasının UNCERTAIN kaynağı ihlal olmalı: ' + r2);
    if (!fails) console.log('PASS HT-WO-16 JS eşi: kendi UNCERTAIN şeridine izinli giriş kabul, başkasınınkine ihlal (C ile aynı)');
  }
  fs.writeFileSync(f1, calls.join('\n') + '\n');
  fs.writeFileSync(f2, outs.join('\n') + '\n');
  console.log('kayıt: ' + calls.length + ' rezervasyon / olay çağrısı');
  if (fails) process.exit(1);
} else if (mode === 'check') {
  const js = fs.readFileSync(f1, 'utf8').replace(/\r/g, '').trim().split('\n');
  const c = fs.readFileSync(f2, 'utf8').replace(/\r/g, '').trim().split('\n');
  if (js.length !== c.length) { console.error('FAIL HT-RS-16: satır sayısı JS ' + js.length + ', C ' + c.length); process.exit(1); }
  for (let i = 0; i < js.length; i++) {
    if (js[i] !== c[i]) { console.error('FAIL HT-RS-16 çağrı ' + (i + 1) + '\n  JS: ' + js[i].slice(0, 300) + '\n  C : ' + c[i].slice(0, 300)); process.exit(1); }
  }
  console.log('PASS HT-RS-16 rsv.js = reserve.c + world.c: ' + js.length + ' çağrının sonucu satır satır aynı');
} else {
  console.error('kullanım: node test_rs_js.js gen|check ...');
  process.exit(2);
}
