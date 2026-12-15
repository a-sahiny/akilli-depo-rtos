/* IMU kalibrasyonunun (H6 CAL) JS eşi: App/Src/attitude.c içindeki window_add, window_quiet,
   apply_calibration, collect_update (CAL yolu), att_calibrate ve att_dynamic_acc ile aynı işlem sırası.
   Yalnız kalibrasyonun gözlenen sonucu taşınır (bayraklar, montaj matrisi, ölçek, jiro sıfırı); Kalman ve
   açı süzgeci taşınmaz. test_seis_js.js bunu C'nin att_update çıktısıyla birebir karşılaştırır. */
(function (root) {
'use strict';
const f = Math.fround;
const DEG = f(f(3.14159265) / 180);
const COLLECT_WINDOW_S = f(1.0);
const COLLECT_LIMIT_S = f(10.0);
const STILL_GYRO_STD = f(f(0.6) * DEG);
const STILL_ACC_STD = f(0.020);
const GYRO_ZERO_MAX = f(f(25.0) * DEG);
const ACC_ONE_G_TOL = f(0.10);
const COLLECT = { NONE: 0, START: 1, CAL: 2 };
const FLAG = { BIAS_READY: 0x01, CAL_BUSY: 0x08, CAL_DONE: 0x10 };

function cal_new(out_hz) {
  const s = {
    q: new Float32Array([1, 0, 0, 0]),
    mount: [new Float32Array([1, 0, 0]), new Float32Array([0, 1, 0]), new Float32Array([0, 0, 1])],
    gyro_zero: new Float32Array(3), acc_scale: 1,
    win: { n: 0, mean: new Float32Array(6), m2: new Float32Array(6) },
    collect_target: Math.trunc(f(COLLECT_WINDOW_S * out_hz)), collect_left: 0, collect: COLLECT.NONE,
    bias_ready: 0, cal_done: 0,
    last: null                                  // yalnız sayfa için: son pencere kararı
  };
  return s;
}

function window_clear(w) { w.n = 0; w.mean.fill(0); w.m2.fill(0); }

function window_add(w, acc, gyro) {
  ++w.n;
  for (let i = 0; i < 6; i++) {
    const x = i < 3 ? acc[i] : gyro[i - 3];
    const d = f(x - w.mean[i]);
    w.mean[i] = f(w.mean[i] + f(d / w.n));
    w.m2[i] = f(w.m2[i] + f(d * f(x - w.mean[i])));
  }
}

function norm3(v) { return f(Math.sqrt(f(f(f(v[0] * v[0]) + f(v[1] * v[1])) + f(v[2] * v[2])))); }

/* Sayfa için ayrıntılı karar: her kanalın sapması, |a| sapması; sonuç C'deki window_quiet ile aynı. */
function window_quiet(s, w, tr) {
  const v = f(1 / w.n);
  const std = [];
  let ok = 1;
  for (let i = 0; i < 6; i++) {
    const limit = i < 3 ? STILL_ACC_STD : STILL_GYRO_STD;
    const var_i = f(w.m2[i] * v);
    std.push(Math.sqrt(var_i));
    if (ok && var_i > f(limit * limit)) ok = 0;
  }
  const dev = Math.abs(f(f(norm3(w.mean) * s.acc_scale) - 1));
  const quiet = ok ? (dev < ACC_ONE_G_TOL ? 1 : 0) : 0;
  s.last = { std: std, dev: dev, quiet: quiet };
  if (tr) tr('c.quiet', { 'ivme std (g)': std.slice(0, 3), 'jiro std (°/s)': std.slice(3).map(x => x / DEG), '| |a|−1 | (g)': dev, sonuç: quiet });
  return quiet;
}

function set_gyro_zero(s, mean) {
  s.gyro_zero[0] = mean[0]; s.gyro_zero[1] = mean[1]; s.gyro_zero[2] = mean[2];
  s.bias_ready = 1;
}

function apply_calibration(s, acc, tr) {
  const g = norm3(acc);
  const x = f(acc[0] / g), y = f(acc[1] / g), z = f(acc[2] / g);
  s.acc_scale = f(1 / g);
  if (z < f(-0.9999)) {
    s.mount = [new Float32Array([1, 0, 0]), new Float32Array([0, -1, 0]), new Float32Array([0, 0, -1])];
  } else {
    const k = f(1 / f(1 + z));
    const kx = f(-k * x);
    s.mount = [
      new Float32Array([f(1 - f(f(k * x) * x)), f(kx * y), -x]),
      new Float32Array([f(kx * y), f(1 - f(f(k * y) * y)), -y]),
      new Float32Array([x, y, z])
    ];
  }
  s.q.set([1, 0, 0, 0]);
  s.cal_done = 1;
  if (tr) tr('c.apply', { g: g, acc_scale: s.acc_scale, 'montaj z satırı': [x, y, z] });
}

/* CAL yolu: COLLECT_START taşınmaz (bu sayfada yalnız CAL). */
function collect_update(s, acc, gyro, tr) {
  if (s.collect === COLLECT.NONE) return;
  window_add(s.win, acc, gyro);
  --s.collect_left;
  if (tr) tr('c.add', { 'pencere n': s.win.n, collect_left: s.collect_left });
  if (s.win.n >= s.collect_target) {
    let ok = window_quiet(s, s.win, tr);
    for (let i = 0; i < 3; i++) if (Math.abs(s.win.mean[3 + i]) > GYRO_ZERO_MAX) ok = 0;
    if (tr) tr('c.gyro', { 'jiro ortalaması (°/s)': [s.win.mean[3] / DEG, s.win.mean[4] / DEG, s.win.mean[5] / DEG], ok: ok });
    if (ok !== 0) {
      set_gyro_zero(s, s.win.mean.subarray(3, 6));
      apply_calibration(s, s.win.mean, tr);
      s.collect = COLLECT.NONE;
      if (tr) tr('c.done', {});
      return;
    }
    window_clear(s.win);
    if (tr) tr('c.retry', {});
  }
  if (s.collect_left === 0) {
    s.collect = COLLECT.NONE;
    if (tr) tr('c.giveup', {});
  }
}

function att_calibrate(s) {
  s.cal_done = 0;
  s.bias_ready = 0;
  s.collect = COLLECT.CAL;
  s.collect_left = Math.trunc(f(COLLECT_LIMIT_S / COLLECT_WINDOW_S)) * s.collect_target;
  window_clear(s.win);
}

/* att_update'in kalibrasyona giden kısmı: bloğun sensör eksenindeki ortalaması (acc_sum, gyro_sum). */
function cal_block(s, pts, tr) {
  const n = pts.length;
  const k = f(1 / n);
  const acc = new Float32Array(3), gyro = new Float32Array(3);
  for (let j = 0; j < n; j++) for (let i = 0; i < 3; i++) {
    acc[i] = f(acc[i] + pts[j].acc[i]);
    gyro[i] = f(gyro[i] + pts[j].gyro[i]);
  }
  for (let i = 0; i < 3; i++) { acc[i] = f(acc[i] * k); gyro[i] = f(gyro[i] * k); }
  collect_update(s, acc, gyro, tr);
  return (s.bias_ready ? FLAG.BIAS_READY : 0) | (s.collect === COLLECT.CAL ? FLAG.CAL_BUSY : 0) | (s.cal_done ? FLAG.CAL_DONE : 0);
}

function att_dynamic_acc(s, acc_sensor) {
  const a = [0, 1, 2].map(i => f(acc_sensor[i] * s.acc_scale));
  const b = [0, 1, 2].map(i => f(f(f(s.mount[i][0] * a[0]) + f(s.mount[i][1] * a[1])) + f(s.mount[i][2] * a[2])));
  const q = s.q;
  const up = [f(2 * f(f(q[1] * q[3]) - f(q[0] * q[2]))), f(2 * f(f(q[2] * q[3]) + f(q[0] * q[1]))),
              f(1 - f(2 * f(f(q[1] * q[1]) + f(q[2] * q[2]))))];
  return [f(b[0] - up[0]), f(b[1] - up[1]), f(b[2] - up[2])];
}

const api = { DEG, FLAG, COLLECT, cal_new, att_calibrate, cal_block, att_dynamic_acc, STILL_ACC_STD, STILL_GYRO_STD, ACC_ONE_G_TOL, GYRO_ZERO_MAX };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.ATTCAL = api;
})(this);
