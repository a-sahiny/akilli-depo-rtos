// A-11 / A-12 / A-13: sayfa senaryolarının ölçütleri (SC-BF-01..07) ve JS = C çağrı karşılaştırması (HT-RC-09).
//   node test_bf_js.js gen   <bf_calls.txt> <bf_js_out.txt>
//   node test_bf_js.js check <bf_js_out.txt> <bf_c_out.txt>
'use strict';
const fs = require('fs');
const path = require('path');
const ALGO = path.join(__dirname, '..', '..', 'tools', 'html', '19_algo');
const S = require(path.join(ALGO, 'a11_inanc', 'scen.js'));
const D = require(path.join(ALGO, 'common', 'depot.js'));
const N = S.N;

const [mode, f1, f2] = process.argv.slice(2);
if (mode === 'gen') {
  let fails = 0;
  const check = (ok, id, what) => { if (!ok) { console.error('FAIL ' + id + ': ' + what); fails++; } return ok; };
  const rec = { ops: [], outs: [] };
  const at = (s, re) => { const l = s.log.find(x => re.test(x.txt)); return l ? l.t : -1; };
  S.SCEN.forEach((sc, i) => {
    const s = S.make(i, { rec: rec });
    while (!s.done) s.step();
    const b = s.b, w = s.w, e = sc.expect, id = sc.id, n0 = fails;
    let msg = '';
    const known = b.rb.slice(1).filter(x => x.state === 0).length;
    if (id === 'SC-BF-01') {
      const tu = at(s, /R1 UNKNOWN/), tr = at(s, /R1 geri döndü/);
      check(tu === 1410 && tr === 1800 && b.recovered === 1 && b.quarantines === 0, id, 'UNKNOWN ' + tu + ', dönüş ' + tr);
      const L = D.map_hop_res(N.A1, N.A2), B0 = D.map_hop_res(N.A0, N.A1);
      check(w.rs[L] === 2 && w.rs[N.A2] === 1 && w.rs[B0] === 0, id, 'kaynaklar: şerit ' + w.rs[L] + ', A2 ' + w.rs[N.A2] + ', A0→A1 ' + w.rs[B0]);
      msg = 'son SENSOR 1,0 s, UNKNOWN 1,41 s (400 ms + tik), 1,8 s tutarlı dönüş: şerit OCCUPIED, A2 RESERVED, A0→A1 boşaltıldı';
    } else if (id === 'SC-BF-02') {
      const L2 = D.map_hop_res(N.A2, N.A3), L1 = D.map_hop_res(N.A1, N.A2);
      check(at(s, /KARANTİNA/) === 1800 && b.rb[1].state === 0 && w.ro[L2] === 1 && w.rs[L1] === 0 && w.rs[N.A2] === 0, id,
            'karantina ' + at(s, /KARANTİNA/) + ', durum ' + b.rb[1].state);
      msg = '1,8 s çelişkili dönüş → karantina; denetim R1\'i A2→A3\'e koydu; sonraki tutarlı SENSOR\'de normal, eski kaynaklar boş';
    } else if (id === 'SC-BF-03') {
      check(s.stats.resends === e.resends && b.rb[3].stopped === 0, id, 'tekrar ' + s.stats.resends);
      msg = 'STOP 0,5 s; görülene kadar ' + s.stats.resends + ' tekrar (0,6 / 0,7 / 0,8 s), 0,85 s SENSOR kuşağı gösterdi, tekrar bitti; RESUME 2,0 s';
    } else if (id === 'SC-BF-04') {
      check(known === 6 && s.last.conflicts === 0 && w.edge_obs[9] === 1 && b.rb[7].state === 1, id, 'bilinen ' + known);
      msg = '6 robot KNOWN (YR\'ler staging\'de yok: UNKNOWN), engel kuruldu, çelişki 0';
    } else if (id === 'SC-BF-05') {
      check(at(s, /END_MISMATCH/) > 0 && at(s, /senkron 2 bütçesi doldu/) === 2210 && known === 1 && w.edge_obs[9] === 2, id, 'bütçe ' + at(s, /bütçesi doldu/));
      msg = 'senkron 1 END_MISMATCH (uygulanmadı), senkron 2 bütçesi 2,21 s\'de doldu, senkron 3 uygulandı';
    } else if (id === 'SC-BF-06') {
      check(s.last.inconsistent === 1 && s.last.obs_new.length === 1 && s.last.violations === 0 && w.edge_obs[4] === 3 && w.ro[N.C4] === 4 && w.rs[N.C3] === 3, id,
            'tutarsız ' + s.last.inconsistent);
      msg = 'R1, R2 tutarlı; R4 karantina (C3 UNCERTAIN, C4 OCCUPIED); yeni engel eklendi, bilinen engel kaldı';
    } else if (id === 'SC-BF-07') {
      check(s.last.conflicts === 1 && w.rs[N.A2] === 3 && b.rb[1].state === 2 && b.rb[2].state === 2 && b.rb[3].state === 0, id, 'çelişki ' + s.last.conflicts);
      msg = 'A2\'de iki robot: ikisi karantina, A2 UNCERTAIN; R3 normal kuruldu';
    }
    if (fails === n0) console.log('PASS ' + id + ' ' + sc.title + ': ' + msg);
  });
  fs.writeFileSync(f1, rec.ops.join('\n') + '\n');
  fs.writeFileSync(f2, rec.outs.join('\n') + '\n');
  console.log('kayıt: ' + rec.ops.length + ' çağrı');
  if (fails) process.exit(1);
} else if (mode === 'check') {
  const a = fs.readFileSync(f1, 'utf8').replace(/\r/g, '').trim().split('\n');
  const b = fs.readFileSync(f2, 'utf8').replace(/\r/g, '').trim().split('\n');
  if (a.length !== b.length) { console.error('FAIL HT-RC-09: satır sayısı JS ' + a.length + ', C ' + b.length); process.exit(1); }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) { console.error('FAIL HT-RC-09 satır ' + (i + 1) + '\n  JS: ' + a[i].slice(0, 400) + '\n  C : ' + b[i].slice(0, 400)); process.exit(1); }
  }
  console.log('PASS HT-RC-09 belief.js = belief.c + reconcile.c: ' + a.length + ' çağrının sonucu satır satır aynı');
} else {
  console.error('kullanım: node test_bf_js.js gen|check ...');
  process.exit(2);
}
