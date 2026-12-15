// Kayıt biçimi (world_fix.h ile aynı): dünya, dağıtıcı (A-09) ve kilitlenme (A-10) durumu tek satırda tamsayı listesi.
// test_dp_js.js ve test_dl_js.js kullanır; C tarafı dispatch_test.c / deadlock_test.c bu satırları okur.
'use strict';

function worldFull(w) {
  const v = [].concat(Array.from(w.rs), Array.from(w.ro), Array.from(w.closed), Array.from(w.edge_obs));
  for (let r = 1; r <= 8; r++) {
    const R = w.robot[r];
    v.push(R.carrier, R.home, R.cut, R.from, R.edge, R.dir, R.safe, R.before_obs, R.goal, R.ev_seq, R.ev_seen, R.grant_gen,
           R.need.length, R.route.length, R.need.length + R.route.length);
    R.need.forEach(x => v.push(x));
    R.route.forEach(x => v.push(x));
  }
  v.push(w.ev_violations);
  return v.join(' ');
}
function robotsDump(w) {
  let s = '';
  for (let r = 1; r <= 8; r++) {
    const R = w.robot[r];
    s += ' | ' + [R.from, R.edge, R.dir, R.goal, R.route.length].join(' ') + ' :' + R.route.map(x => ' ' + x).join('');
  }
  return s;
}
function dspSnap(d) {
  const v = [];
  d.job.forEach(J => v.push(J.id, J.pickup, J.drop, J.prio, J.state, J.robot, J.enq_ms, J.pin || 0, J.due_s || 0));
  d.rb.forEach(B => v.push(B.state, B.job, B.park, B.resume, B.nr, B.pulled, B.nr_since, B.nr_try, B.hand || 0, B.give || 0));
  v.push(d.assigned, d.done, d.requeued, d.no_path_skips, d.kick, d.off || 0, d.paused || 0, d.faulty || 0, d.late || 0, d.handovers || 0, d.blocking || 0);
  for (let r = 0; r <= 8; r++) v.push(d.vmax ? d.vmax[r] : 0, d.fault_n ? d.fault_n[r] : 0);   // A8 / A9
  return v.join(' ');
}
function dlSnap(dl) {
  const v = [dl.prevent, dl.resolve_off || 0];
  for (let r = 0; r <= 8; r++) v.push(dl.wait[r].gc, dl.wait[r].owner, dl.wait[r].since, dl.held[r], dl.hold_until[r]);
  v.push(dl.seen.length);
  dl.seen.forEach(s => { v.push(s.c.n); s.c.m.forEach(x => v.push(x)); v.push(s.first, s.last, s.unres, s.rescue || 0); });
  v.push(dl.deadlocks, dl.resolved, dl.unresolved, dl.yields, dl.rescues || 0);
  return v.join(' ');
}
function infoSnap(info) {
  const v = [];
  for (let r = 0; r <= 8; r++) {
    const I = info ? info[r] : null;
    v.push(I ? I.loaded : 0, I ? I.prio : 0, I ? I.yr_task : 0, I && I.rescue ? 1 : 0);
  }
  return v.join(' ');
}
const args6 = (fn, a) => [fn].concat(a, [0, 0, 0, 0, 0]).slice(0, 6).join(' ');

/* A-09 kaydedici: dispatch_test.c dump() biçimi. */
function dpRecorder() {
  const calls = [], outs = [];
  return {
    calls, outs,
    before: (fn, a, w, d) => calls.push(args6(fn, a) + ' ' + worldFull(w) + ' ' + dspSnap(d)),
    after: (fn, ret, out, w, d) => outs.push(fn + ' ' + ret + ' | ' + out.n + ' ' + out.lost + ' :' +
      out.act.map(x => ' ' + [x.kind, x.robot, x.a, x.b, x.job].join(' ')).join('') + ' | ' + dspSnap(d) + robotsDump(w))
  };
}
/* A-10 kaydedici: deadlock_test.c dump() biçimi. */
function dlRecorder() {
  const calls = [], outs = [];
  return {
    calls, outs,
    before: (fn, a, w, dl, info) => calls.push(args6(fn, a) + ' ' + worldFull(w) + ' ' + dlSnap(dl) + ' ' + infoSnap(info)),
    after: (fn, ret, out, w, dl) => outs.push(fn + ' ' + ret + ' | ' + (out ? out.n + ' ' + out.lost + ' :' +
      out.act.map(x => ' ' + [x.kind, x.robot, x.a, x.b].join(' ')).join('') : '0 0 :') + ' | ' + dlSnap(dl) + robotsDump(w))
  };
}
/* İki kayıt dosyasını satır satır karşılaştırır. */
function compare(id, what, f1, f2) {
  const fs = require('fs');
  const js = fs.readFileSync(f1, 'utf8').replace(/\r/g, '').trim().split('\n');
  const c = fs.readFileSync(f2, 'utf8').replace(/\r/g, '').trim().split('\n');
  if (js.length !== c.length) { console.error('FAIL ' + id + ': satır sayısı JS ' + js.length + ', C ' + c.length); process.exit(1); }
  for (let i = 0; i < js.length; i++) {
    if (js[i] !== c[i]) { console.error('FAIL ' + id + ' çağrı ' + (i + 1) + '\n  JS: ' + js[i].slice(0, 400) + '\n  C : ' + c[i].slice(0, 400)); process.exit(1); }
  }
  console.log('PASS ' + id + ' ' + what + ': ' + js.length + ' çağrının sonucu satır satır aynı');
}

module.exports = { worldFull, robotsDump, dspSnap, dlSnap, infoSnap, dpRecorder, dlRecorder, compare };
