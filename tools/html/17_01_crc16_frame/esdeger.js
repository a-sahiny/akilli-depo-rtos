// C (App/Src/frame.c) ile sayfadaki JS kopyasının (fr_core.js) eşdeğerlik testi.
// node esdeger.js [senaryo_sayısı]  -> rastgele akışlar üretir, JS ile koşar, C sürücüsünü gcc ile derleyip koşar, çıktıları karşılaştırır.
// Gerekenler: node, gcc. Çıktılar out/ altında.
const path = require('path');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..', '..', '..');
const OUT = path.join(__dirname, 'out');
require('fs').mkdirSync(OUT, { recursive: true });
const m = require('./fr_core.js'); const fs = require('fs');
let s = 987654321 >>> 0; const rnd = (k) => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s % k; };
const out = [], js = [];
const N = +process.argv[2] || 3000;
for (let sc = 0; sc < N; sc++) {
  // akış: sağlam çerçeveler + çöp + bozulmalar
  let st = [];
  const parts = 1 + rnd(8);
  for (let p = 0; p < parts; p++) {
    const k = rnd(10);
    if (k < 6) {
      const len = rnd(5) === 0 ? rnd(118) : rnd(12);
      const pl = Array.from({ length: len }, () => rnd(4) === 0 ? 0xA5 : rnd(256));
      const f = m.frameEncode(128, rnd(256), rnd(65536), rnd(65536), pl);
      const c = rnd(6);
      if (c === 0) { f[rnd(f.length)] ^= (1 << rnd(8)); }       // bit bozulması
      if (c === 1) { f[4] = rnd(256); }                          // LEN bozulması
      st.push(...f);
    } else if (k < 8) {
      const n = rnd(6); for (let i = 0; i < n; i++) { st.push([0xA5, 0x5A, rnd(256)][rnd(3)]); }
    } else {
      st.push(0xA5);
    }
  }
  out.push('I'); const fr = m.rxInit(); const ev = [];
  const sink = (v, r) => ev.push('EV ' + r + ' ' + v.ver + ' ' + v.type + ' ' + v.len + ' ' + v.session + ' ' + v.seq + (r === 0 ? ' ' + v.payload.map(x => x.toString(16).padStart(2, '0')).join('') : ''));
  let now = (rnd(3) === 0) ? (0xFFFFFFFF - rnd(60)) >>> 0 : rnd(1000), ep = rnd(3) === 0 ? 0xFFFFFFFF : rnd(5);
  let pos = 0;
  while (pos < st.length) {
    const k = Math.min(st.length - pos, 1 + rnd(rnd(2) ? 7 : 64));
    const ch = st.slice(pos, pos + k); pos += k;
    const g = rnd(10); now = (now + (g < 7 ? rnd(3) : 18 + rnd(6))) >>> 0;
    if (rnd(12) === 0) { ep = (ep + 1) >>> 0; }
    if (rnd(3) === 0) { out.push('T ' + now + ' ' + ep); m.frameTick(fr, now, ep); now = (now + rnd(4)) >>> 0; }
    out.push('P ' + now + ' ' + ep + ' ' + ch.map(x => x.toString(16).padStart(2, '0')).join(''));
    m.framePush(fr, ch, now, ep, sink);
  }
  out.push('E');
  ev.push('CNT ' + [fr.ok, fr.crcErr, fr.lenErr, fr.tmo, fr.loss, fr.junk, fr.resyncs].join(' ') + ' st' + fr.state + ' n' + fr.n);
  js.push(...ev);
}
fs.writeFileSync(path.join(OUT, 'scen.txt'), out.join('\n') + '\n');
fs.writeFileSync(path.join(OUT, 'js.txt'), js.join('\n') + '\n');
const exe = path.join(OUT, process.platform === 'win32' ? 'drv.exe' : 'drv');
execFileSync('gcc', ['-std=c11', '-Wall', '-Wextra', '-Werror', '-O2', '-I' + path.join(ROOT, 'App', 'Inc'), '-o', exe,
  path.join(__dirname, 'esdeger_drv.c'), path.join(ROOT, 'App', 'Src', 'frame.c'), path.join(ROOT, 'App', 'Src', 'crc16.c')], { stdio: 'inherit' });
const c = execFileSync(exe, { input: fs.readFileSync(path.join(OUT, 'scen.txt')), maxBuffer: 1 << 28 }).toString().replace(/\r\n/g, '\n');
fs.writeFileSync(path.join(OUT, 'c.txt'), c);
const jsOut = js.join('\n') + '\n';
const tot = [0, 0, 0, 0, 0, 0];
for (const l of c.split('\n')) { if (l.startsWith('CNT')) { const v = l.split(' '); [1, 2, 3, 4, 5, 7].forEach((k, i) => { tot[i] += +v[k]; }); } }
console.log(N + ' senaryo · toplam OK ' + tot[0] + ', CRC ' + tot[1] + ', LEN ' + tot[2] + ', zaman aşımı ' + tot[3] + ', kayıp ' + tot[4] + ', resync ' + tot[5]);
if (c === jsOut) { console.log('PASS C == JS'); } else { console.log('FAIL C ve JS farklı (out/c.txt, out/js.txt)'); process.exit(1); }
