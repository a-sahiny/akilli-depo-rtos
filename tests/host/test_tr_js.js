// A-16 / A-17: sayfa senaryolarının ölçütleri (SC-TR-01..04) ve JS = C işlem karşılaştırması (HT-TR-07).
//   node test_tr_js.js gen   <tr_ops.txt> <tr_js_out.txt>
//   node test_tr_js.js check <tr_js_out.txt> <tr_c_out.txt>
'use strict';
const fs = require('fs');
const path = require('path');
const S = require(path.join(__dirname, '..', '..', 'tools', 'html', '19_algo', 'a16_iz', 'scen.js'));

const [mode, f1, f2] = process.argv.slice(2);
if (mode === 'gen') {
  let fails = 0;
  const check = (ok, id, what) => { if (!ok) { console.error('FAIL ' + id + ': ' + what); fails++; } return ok; };
  const rec = { ops: [], outs: [] };
  S.SCEN.forEach((sc, i) => {
    const s = S.make(i, { rec: rec });
    while (!s.done) s.step();
    const r = s.ring, n0 = fails;
    let msg = '';
    if (!sc.lat) {
      check(s.hist.every(h => h.head === h.sent + h.lost + h.pend), sc.id, 'değişmez bozuldu');
      if (sc.id === 'SC-TR-01') { check(r.lost === 0 && s.peak <= 16, sc.id, 'ezilen ' + r.lost + ', tepe ' + s.peak); msg = r.head + ' kayıt, tepe bekleyen ' + s.peak + ', ezilen 0'; }
      if (sc.id === 'SC-TR-02') {
        check(r.lost === 0 && s.peak > 200 && s.peak < 512 && Q(r) <= 16, sc.id, 'ezilen ' + r.lost + ', tepe ' + s.peak + ', son ' + Q(r));
        msg = r.head + ' kayıt, tepe bekleyen ' + s.peak + ' (< 512), ezilen 0, patlamadan sonra boşaldı';
      }
      if (sc.id === 'SC-TR-03') {
        check(r.lost > 0 && Q(r) <= 16, sc.id, 'ezilen ' + r.lost);
        msg = r.head + ' kayıt, tıkanmada ' + r.lost + ' kayıt ezildi ve sayıldı; değişmez her 10 ms tuttu; açılınca boşaldı';
      }
    } else {
      const inv = s.frames.filter(f => f.t_rx === 0xFFFFFFFF).length, jobs = s.lats.filter(l => l.kind === 1), stops = s.lats.filter(l => l.kind === 2);
      check(inv === 0 && s.frames.length > 100, sc.id, 'geçersiz eşleme ' + inv);
      check(jobs.length >= 5 && stops.length === 1 && s.lats.every(l => l.d > 0 && l.d < 1000), sc.id, 'örnekler');
      const half = s.frames.filter(f => f.t_rx < f.t * 1000 + 1500).length;
      msg = s.frames.length + ' çerçeve eşlendi (geçersiz 0), ' + jobs.length + ' JOB + ' + stops.length + ' STOP örneği (model: ' +
            Math.min(...s.lats.map(l => l.d)) + '–' + Math.max(...s.lats.map(l => l.d)) + ' µs)';
    }
    if (fails === n0) console.log('PASS ' + sc.id + ' ' + sc.title + ': ' + msg);
  });
  function Q(r) { return r.head - r.tail; }
  fs.writeFileSync(f1, rec.ops.join('\n') + '\n');
  fs.writeFileSync(f2, rec.outs.join('\n') + '\n');
  console.log('kayıt: ' + rec.ops.length + ' işlem');
  if (fails) process.exit(1);
} else if (mode === 'check') {
  const a = fs.readFileSync(f1, 'utf8').replace(/\r/g, '').trim().split('\n');
  const b = fs.readFileSync(f2, 'utf8').replace(/\r/g, '').trim().split('\n');
  if (a.length !== b.length) { console.error('FAIL HT-TR-07: satır sayısı JS ' + a.length + ', C ' + b.length); process.exit(1); }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) { console.error('FAIL HT-TR-07 satır ' + (i + 1) + '\n  JS: ' + a[i].slice(0, 300) + '\n  C : ' + b[i].slice(0, 300)); process.exit(1); }
  }
  console.log('PASS HT-TR-07 traceq.js = trace.c + lat.c: ' + a.length + ' işlemin sonucu satır satır aynı');
} else {
  console.error('kullanım: node test_tr_js.js gen|check ...');
  process.exit(2);
}
