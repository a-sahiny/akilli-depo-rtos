// A-21 JS eşi = C denetimi. Sayfadaki animasyonu süren seismic.js / attcal.js, C taslağıyla birebir aynı mı?
//   node test_seis_js.js gen   <seis_in.bin>                               senaryoları (scen.js) dosyaya yazar
//   node test_seis_js.js check <seis_in.bin> <seis_out.txt> <cal_out.txt>  aynı girdiyle JS çıktısını C çıktısıyla karşılaştırır
'use strict';
const fs = require('fs');
const path = require('path');
const DIR = path.join(__dirname, '..', '..', 'tools', 'html', '19_algo', 'a21_sismik');
const SEISMIC = require(path.join(DIR, 'seismic.js'));
const ATTCAL = require(path.join(DIR, 'attcal.js'));
const SCEN = require(path.join(DIR, 'scen.js'));
const f = Math.fround;

function gen(file) {
  const all = SCEN.SEISMIC.concat(SCEN.CAL);
  const parts = [Buffer.from('SEI1'), u32(all.length)];
  for (const s of all) {
    const name = Buffer.from(s.name, 'utf8');
    parts.push(Buffer.from([s.type, name.length]), name, u16(s.full_mg), u32(s.n), u32(s.cmds.length));
    for (const c of s.cmds) parts.push(u32(c[0]), Buffer.from([c[1]]));
    parts.push(Buffer.from(s.a.buffer, s.a.byteOffset, s.a.byteLength));
  }
  fs.writeFileSync(file, Buffer.concat(parts));
  console.log('senaryo dosyası: ' + all.length + ' senaryo, ' + fs.statSync(file).size + ' B');
}
function u32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; }
function u16(v) { const b = Buffer.alloc(2); b.writeUInt16LE(v); return b; }

function load(file) {
  const b = fs.readFileSync(file);
  if (b.toString('latin1', 0, 4) !== 'SEI1') throw new Error('senaryo dosyası bozuk');
  let o = 4;
  const count = b.readUInt32LE(o); o += 4;
  const out = [];
  for (let s = 0; s < count; s++) {
    const type = b[o], len = b[o + 1]; o += 2;
    const name = b.toString('utf8', o, o + len); o += len;
    const full_mg = b.readUInt16LE(o); o += 2;
    const n = b.readUInt32LE(o); o += 4;
    const ncmd = b.readUInt32LE(o); o += 4;
    const cmds = [];
    for (let c = 0; c < ncmd; c++) { cmds.push([b.readUInt32LE(o), b[o + 4]]); o += 5; }
    const w = type === 0 ? 3 : 6;
    const a = new Float32Array(n * w);
    for (let k = 0; k < n * w; k++) { a[k] = b.readFloatLE(o); o += 4; }
    out.push({ type, name, full_mg, n, cmds, a });
  }
  return out;
}

const dv = new DataView(new ArrayBuffer(4));
function hx(x) { dv.setFloat32(0, x, true); return dv.getUint32(0, true).toString(16).padStart(8, '0'); }

function run_seis(v) {
  const st = SEISMIC.seismic_new(v.full_mg), lines = [];
  let c = 0;
  for (let k = 0; k < v.n; k++) {
    if (c < v.cmds.length && v.cmds[c][0] === k) { SEISMIC.seismic_full_begin(st); c++; }
    const ev = { kind: 0, level: 0, m10: 0, pga_mg: 0, dur_ms: 0 };
    SEISMIC.seismic_point(st, v.a.subarray(k * 3, k * 3 + 3), ev);
    if (st.pts !== 0) continue;
    const r1 = st.ring[(st.ring_head + 126) % 128], r2 = st.ring[(st.ring_head + 127) % 128];
    lines.push(['S', v.name, st.buckets, st.level, st.m10_now, st.pga_mg, hx(st.sta), hx(st.lta), r1, r2,
                ev.kind, ev.level, ev.m10, ev.pga_mg, ev.dur_ms, st.full_mg, st.full_left].join(' '));
  }
  lines.push(['T', v.name, st.full_mg].concat(Array.from(st.thr, hx)).join(' '));
  return lines;
}

const PROBES = [[0, 0, 1], [f(0.3), f(-0.2), f(0.95)], [f(-0.17), f(0.41), f(0.89)]];
function run_cal(v) {
  const s = ATTCAL.cal_new(100), lines = [];
  ATTCAL.att_calibrate(s);
  let last = -1, done = false;
  for (let k = 0; k < v.n / 10; k++) {
    const pts = [];
    for (let j = 0; j < 10; j++) {
      const o = (k * 10 + j) * 6;
      pts.push({ acc: v.a.subarray(o, o + 3), gyro: v.a.subarray(o + 3, o + 6) });
    }
    const fl = ATTCAL.cal_block(s, pts);
    if (fl !== last) { lines.push('C ' + v.name + ' ' + k + ' ' + fl.toString(16).padStart(2, '0')); last = fl; }
    if ((fl & ATTCAL.FLAG.CAL_DONE) && !done) {
      done = true;
      const parts = ['D', v.name, k];
      for (const p of PROBES) for (const x of ATTCAL.att_dynamic_acc(s, p)) parts.push(hx(x));
      lines.push(parts.join(' '));
    }
  }
  return lines;
}

function compare(label, js, cfile) {
  const c = fs.readFileSync(cfile, 'utf8').replace(/\r/g, '').trim().split('\n');
  if (c.length !== js.length) { console.error('FAIL ' + label + ': satır sayısı C ' + c.length + ', JS ' + js.length); process.exit(1); }
  for (let i = 0; i < c.length; i++) {
    if (c[i] !== js[i]) { console.error('FAIL ' + label + ' satır ' + (i + 1) + '\n  C : ' + c[i] + '\n  JS: ' + js[i]); process.exit(1); }
  }
  return c.length;
}

const [mode, inFile, seisOut, calOut] = process.argv.slice(2);
if (mode === 'gen') {
  gen(inFile);
} else if (mode === 'check') {
  const vecs = load(inFile);
  let js = [];
  for (const v of vecs) if (v.type === 0) js = js.concat(run_seis(v));
  const ns = compare('HT-SEIS-10', js, seisOut);
  js = [];
  for (const v of vecs) if (v.type === 1) js = js.concat(run_cal(v));
  const nc = compare('HT-CAL-05', js, calOut);
  console.log('PASS HT-SEIS-10 seismic.js = seismic.c: ' + ns + ' kova/eşik satırı bit düzeyinde aynı');
  console.log('PASS HT-CAL-05 attcal.js = attitude.c (CAL): ' + nc + ' bayrak/montaj satırı bit düzeyinde aynı');
} else {
  console.error('kullanım: node test_seis_js.js gen|check ...');
  process.exit(2);
}
