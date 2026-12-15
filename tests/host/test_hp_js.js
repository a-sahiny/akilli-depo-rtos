// A-19 / A-14: zaman çizelgesi senaryolarının ölçütleri (SC-HP-01..07) ve JS = C kayıt karşılaştırması (HT-HP-21).
//   node test_hp_js.js gen   <hp_calls.txt> <hp_js_out.txt>
//   node test_hp_js.js check <hp_js_out.txt> <hp_c_out.txt>
'use strict';
const fs = require('fs');
const path = require('path');
const S = require(path.join(__dirname, '..', '..', 'tools', 'html', '19_algo', 'a19_saglik', 'scen.js'));

const [mode, f1, f2] = process.argv.slice(2);
if (mode === 'gen') {
  let fails = 0;
  const check = (ok, id, what) => { if (!ok) { console.error('FAIL ' + id + ': ' + what); fails++; } return ok; };
  const rec = { calls: [], outs: [] };
  const at = (s, re) => { const l = s.log.find(x => re.test(x.txt)); return l ? l.t : -1; };
  const maxGap = s => { let g = 0, last = 0; s.hist.forEach(h => { if (h.wd > g) g = h.wd; }); return g; };
  S.SCEN.forEach((sc, i) => {
    const s = S.make(i, { rec: rec });
    while (!s.done) s.step();
    const e = sc.expect, id = sc.id;
    const n0 = fails;
    check((s.reset >= 0) === e.reset, id, 'reset ' + (s.reset >= 0) + ' beklenen ' + e.reset);
    if (e.reason) check(s.reason === e.reason, id, 'neden ' + s.reason);
    check(s.degraded === e.degraded, id, 'bozulmuş ' + s.degraded);
    if (e.safe) check(s.stats.safe + (at(s, /SAFE: toparlanma/) > 0 ? 1 : 0) >= 1, id, 'SAFE olmadı');
    if (e.sync) check(s.stats.sync >= 1 && s.mode === 'READY', id, 'SYNC → READY olmadı (mod ' + s.mode + ')');
    let msg = '';
    if (id === 'SC-HP-01') {
      const ts = at(s, /mod SAFE/), tp = at(s, /PC: karttan/), ty = at(s, /SYNC_REQ\(LINK\)/);
      check(ts - 1000 > 250 && ts - 1000 <= 320 && tp - 1000 <= 520 && s.stats.req === 0, id, 'SAFE ' + ts + ', PC ' + tp + ', istek ' + s.stats.req);
      check(maxGap(s) <= 100, id, 'besleme aralığı ' + maxGap(s));
      msg = 'SAFE ' + (ts - 1000) + ' ms, PC fail-safe ' + (tp - 1000) + ' ms sonra; supervisor TX\'e dokunmadı, besleme aralığı en çok ' + maxGap(s) + ' ms; bitişte SYNC_REQ(LINK) ' + (ty - 4000) + ' ms sonra';
    } else if (id === 'SC-HP-02') {
      const tq = at(s, /ctrl toparlanma isteği/), tok = at(s, /ctrl toparlandı/);
      check(tq - 1000 <= 700 && tok > tq && tok - tq <= 200, id, 'istek ' + tq + ', toparlanma ' + tok);
      check(maxGap(s) < S.T_IWDG && maxGap(s) <= 300, id, 'en uzun beslemesiz ' + maxGap(s));
      msg = 'istek ' + (tq - 1000) + ' ms sonra, toparlanma ' + (tok - tq) + ' ms sonra; en uzun beslemesiz aralık ' + maxGap(s) + ' ms (< 1362)';
    } else if (id === 'SC-HP-03') {
      const tf = at(s, /supervisor FAULT/);
      check(tf - at(s, /ctrl toparlanma isteği/) === 500 && s.reset - s.lastFeed === S.T_IWDG, id, 'FAULT ' + tf + ', reset ' + s.reset);
      msg = 'istekten 500 ms sonra FAULT, son beslemeden ' + S.T_IWDG + ' ms sonra IWDG reseti; açılışta neden ' + s.reason;
    } else if (id === 'SC-HP-04' || id === 'SC-HP-05') {
      check(maxGap(s) <= 100, id, 'besleme kesildi: ' + maxGap(s));
      msg = (id === 'SC-HP-04' ? 'imu_lost' : 'display_lost') + ' ' + (at(s, /_lost/) - 1000) + ' ms sonra; besleme hiç kesilmedi';
    } else if (id === 'SC-HP-06') {
      check(at(s, /parser toparlandı/) > 0, id, 'parser toparlanmadı');
      msg = 'parser ' + (at(s, /parser toparlandı/) - 1000) + ' ms sonra toparlandı';
    } else if (id === 'SC-HP-07') {
      const ts = at(s, /mod SAFE/), ty = at(s, /SYNC_REQ\(LINK\)/);
      check(ts - 900 > 500 && ts - 900 <= 520 && ty - 2200 >= 200 && ty - 2200 <= 220, id, 'SAFE ' + ts + ', SYNC ' + ty);
      msg = 'son PC çerçevesinden ' + (ts - 900) + ' ms sonra SAFE; PC dönünce ' + (ty - 2200) + ' ms kararlılık, SYNC_REQ(LINK)';
    }
    if (fails === n0) console.log('PASS ' + id + ' ' + sc.title + ': ' + msg);
  });
  fs.writeFileSync(f1, rec.calls.join('\n') + '\n');
  fs.writeFileSync(f2, rec.outs.join('\n') + '\n');
  console.log('kayıt: ' + rec.calls.length + ' politika çağrısı');
  if (fails) process.exit(1);
} else if (mode === 'check') {
  const a = fs.readFileSync(f1, 'utf8').replace(/\r/g, '').trim().split('\n');
  const b = fs.readFileSync(f2, 'utf8').replace(/\r/g, '').trim().split('\n');
  if (a.length !== b.length) { console.error('FAIL HT-HP-21: satır sayısı JS ' + a.length + ', C ' + b.length); process.exit(1); }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) { console.error('FAIL HT-HP-21 satır ' + (i + 1) + '\n  JS: ' + a[i] + '\n  C : ' + b[i]); process.exit(1); }
  }
  console.log('PASS HT-HP-21 health.js = health_policy.c + link_policy.c: ' + a.length + ' çağrının sonucu satır satır aynı');
} else {
  console.error('kullanım: node test_hp_js.js gen|check ...');
  process.exit(2);
}
