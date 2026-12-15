/* A-21 sismik dedektörün JS eşi: App/Src/seismic.c ile aynı işlem sırası, aynı adlar.
   Her float işlemi Math.fround ile float32'ye yuvarlanır; test_seis_js.js çıktıyı C ile birebir karşılaştırır.
   tr(id, vars): sayfadaki kod görünümü için iz (id = anchors.json'daki çapa); testte verilmez. */
(function (root) {
'use strict';
const f = Math.fround;
const SEIS = { BUCKET_PTS: 100, SAMPLE_PTS: 50, RING: 128, M10_MAX: 70, HIST: 20, STA_N: 5, LTA_N: 100, PGA_N: 10,
               FULL_BUCKETS: 50, FULL_DEFAULT_MG: 4000, FULL_MIN_MG: 500, FULL_MAX_MG: 16000 };
const EV = { NONE: 0, ONSET: 1, LEVEL_UP: 2, LEVEL_DOWN: 3, END: 4, FULL_DONE: 5 };
const EV_NAME = ['NONE', 'ONSET', 'LEVEL_UP', 'LEVEL_DOWN', 'END', 'FULL_DONE'];
const A0_G = Math.fround(0.01);                 // C: 0.01f (kartta tek duyarlıklı sabit)
const DC_R = f(0.998115);
const LP_B0 = f(0.00362168159);
const LP_A1 = f(-1.8226949);
const LP_A2 = f(0.837181628);
const STA_MIN_G = f(0.03);
const STA_RATIO = f(3.0);

function seismic_set_full(st, full_mg, tr) {
  if (full_mg < SEIS.FULL_MIN_MG) full_mg = SEIS.FULL_MIN_MG;
  else if (full_mg > SEIS.FULL_MAX_MG) full_mg = SEIS.FULL_MAX_MG;
  st.full_mg = full_mg;
  const span = Math.log(1.0 + (full_mg / 1000.0) / A0_G);
  for (let k = 0; k < SEIS.M10_MAX; k++) st.thr[k] = A0_G * (Math.exp(span * (2 * k + 1) / 140) - 1.0);  // Float32Array = (float)
  if (tr) tr('f.thr', { full_mg: full_mg, 'thr[34]': st.thr[34], 'thr[54]': st.thr[54], 'thr[69]': st.thr[69] });
}

function seismic_new(full_mg) {
  const st = {
    dc_in: new Float32Array(3), dc_out: new Float32Array(3), z1: new Float32Array(3), z2: new Float32Array(3),
    peak: 0, sum: 0, sample_peak: 0, sta: 0, lta: 0, full_peak: 0,
    bucket_peak: new Float32Array(SEIS.PGA_N), bucket_mean: new Float32Array(SEIS.LTA_N), thr: new Float32Array(SEIS.M10_MAX),
    pts: 0, buckets: 0, since: 0, event_start: 0, full_left: 0, samples: 0, full_mg: 0, pga_mg: 0,
    m10_hist: new Uint8Array(SEIS.HIST), ring: new Uint8Array(SEIS.RING), ring_head: 0, m10_now: 0, level: 0,
    event_open: 0, primed: 0,
    mag: 0, filt: new Float32Array(3), hp: new Float32Array(3)   // yalnız sayfa için: son noktanın ara değerleri
  };
  seismic_set_full(st, full_mg);
  return st;
}

function seismic_rebase(st) { st.primed = 0; }

function seismic_full_begin(st) {
  if (st.full_left !== 0 || st.event_open !== 0 || st.level !== 0) return 0;
  st.full_left = SEIS.FULL_BUCKETS;
  st.full_peak = 0;
  return 1;
}

function seismic_m10(st, peak_g) {
  let m = 0;
  while (m < SEIS.M10_MAX && peak_g >= st.thr[m]) m++;
  return m;
}

function to_mg(g) {
  const mg = f(f(g * 1000) + 0.5);
  if (mg >= 65535) return 65535;
  return Math.trunc(mg);
}

function last_at_least(st, n, limit) {
  if (st.buckets - st.since < n) return 0;
  for (let i = 1; i <= n; i++) if (st.m10_hist[(st.buckets - i) % SEIS.HIST] < limit) return 0;
  return 1;
}

function last_below(st, n, limit) {
  if (st.buckets - st.since < n) return 0;
  for (let i = 1; i <= n; i++) if (st.m10_hist[(st.buckets - i) % SEIS.HIST] >= limit) return 0;
  return 1;
}

function mean_last(st, n) {
  let sum = 0;
  if (n === 0) return 0;
  for (let i = 1; i <= n; i++) sum = f(sum + st.bucket_mean[(st.buckets - i) % SEIS.LTA_N]);
  return f(sum / n);
}

function bucket_close(st, ev, tr) {
  let pga = 0;
  let kind = EV.NONE;
  const peak = st.peak;
  st.bucket_peak[st.buckets % SEIS.PGA_N] = st.peak;
  st.bucket_mean[st.buckets % SEIS.LTA_N] = f(st.sum / SEIS.BUCKET_PTS);
  st.m10_hist[st.buckets % SEIS.HIST] = seismic_m10(st, st.peak);
  if (tr) tr('b.hist', { peak: peak, m10: st.m10_hist[st.buckets % SEIS.HIST], ortalama: st.bucket_mean[st.buckets % SEIS.LTA_N] });
  if (st.full_left !== 0 && st.peak > st.full_peak) st.full_peak = st.peak;
  st.buckets++;
  st.pts = 0;
  st.peak = 0;
  st.sum = 0;

  const n_pga = st.buckets < SEIS.PGA_N ? st.buckets : SEIS.PGA_N;
  for (let i = 1; i <= n_pga; i++) {
    const p = st.bucket_peak[(st.buckets - i) % SEIS.PGA_N];
    if (p > pga) pga = p;
  }
  st.m10_now = seismic_m10(st, pga);
  st.pga_mg = to_mg(pga);
  if (tr) tr('b.pga', { pga: pga, m10_now: st.m10_now, pga_mg: st.pga_mg });

  if (st.full_left !== 0) {
    st.full_left--;
    if (tr) tr('b.full', { full_left: st.full_left, full_peak: st.full_peak });
    if (st.full_left !== 0) return 0;
    seismic_set_full(st, to_mg(f(f(0.9) * st.full_peak)));
    st.since = st.buckets;
    st.m10_now = seismic_m10(st, pga);
    ev.kind = EV.FULL_DONE; ev.level = 0; ev.m10 = st.m10_now; ev.pga_mg = st.full_mg; ev.dur_ms = 0;
    if (tr) tr('b.fulldone', { full_mg: st.full_mg });
    return 1;
  }

  const valid = st.buckets - st.since;
  st.sta = mean_last(st, valid < SEIS.STA_N ? valid : SEIS.STA_N);
  st.lta = mean_last(st, valid < SEIS.LTA_N ? valid : SEIS.LTA_N);
  if (tr) tr('b.stalta', { sta: st.sta, lta: st.lta, oran: st.lta > 0 ? st.sta / st.lta : 0 });

  if (st.event_open !== 0 && last_below(st, 20, 25)) {
    kind = EV.END; st.level = 0; if (tr) tr('b.end', { level: 0 });
  } else if (st.level < 2 && last_at_least(st, 3, 55)) {
    kind = EV.LEVEL_UP; st.level = 2; if (tr) tr('b.up2', { level: 2 });
  } else if (st.level < 1 && last_at_least(st, 3, 35)) {
    kind = EV.LEVEL_UP; st.level = 1; if (tr) tr('b.up1', { level: 1 });
  } else if (st.level === 2 && last_below(st, 10, 45)) {
    kind = EV.LEVEL_DOWN; st.level = 1; if (tr) tr('b.down', { level: 1 });
  } else if (st.level === 0 && st.event_open === 0 && valid >= SEIS.STA_N &&
             st.sta >= STA_MIN_G && st.sta >= f(STA_RATIO * st.lta)) {
    kind = EV.ONSET; st.event_open = 1; st.event_start = st.buckets;
    if (tr) tr('b.onset', { sta: st.sta, lta: st.lta });
  }

  if (kind === EV.NONE) { if (tr) tr('b.none', { level: st.level }); return 0; }
  if (kind === EV.LEVEL_UP && st.event_open === 0) { st.event_open = 1; st.event_start = st.buckets - 3; }
  ev.kind = kind; ev.level = st.level; ev.m10 = st.m10_now; ev.pga_mg = st.pga_mg;
  ev.dur_ms = (st.buckets - st.event_start) * 100;
  if (tr) tr('b.emit', { olay: EV_NAME[kind], level: ev.level, m10: ev.m10, pga_mg: ev.pga_mg, dur_ms: ev.dur_ms });
  if (kind === EV.END) st.event_open = 0;
  return 1;
}

function seismic_point(st, a, ev, tr) {
  let s2 = 0;
  if (st.primed === 0) {
    st.dc_in[0] = a[0]; st.dc_in[1] = a[1]; st.dc_in[2] = a[2];
    st.primed = 1;
    if (tr) tr('p.prime', { x: a[0], y: a[1], z: a[2] });
  }
  for (let i = 0; i < 3; i++) {
    const y = f(f(a[i] - st.dc_in[i]) + f(DC_R * st.dc_out[i]));
    const x = f(LP_B0 * y);
    const fv = f(x + st.z1[i]);
    st.dc_in[i] = a[i];
    st.dc_out[i] = y;
    st.z1[i] = f(f(f(2 * x) - f(LP_A1 * fv)) + st.z2[i]);
    st.z2[i] = f(x - f(LP_A2 * fv));
    s2 = f(s2 + f(fv * fv));
    st.hp[i] = y; st.filt[i] = fv;
  }
  if (tr) tr('p.dc', { 'giriş x,y,z': [a[0], a[1], a[2]], 'DC sonrası': [st.hp[0], st.hp[1], st.hp[2]] });
  if (tr) tr('p.lp', { '20 Hz sonrası': [st.filt[0], st.filt[1], st.filt[2]] });
  const mag = f(Math.sqrt(s2));
  st.mag = mag;
  if (tr) tr('p.mag', { mag: mag });
  st.sum = f(st.sum + mag);
  if (mag > st.peak) st.peak = mag;
  if (mag > st.sample_peak) st.sample_peak = mag;
  st.pts++;
  if (tr) tr('p.peak', { pts: st.pts, peak: st.peak, sum: st.sum });

  if (st.pts === SEIS.SAMPLE_PTS || st.pts === SEIS.BUCKET_PTS) {
    st.ring[st.ring_head] = Math.floor((seismic_m10(st, st.sample_peak) * 255 + 35) / 70);
    if (tr) tr('p.sample', { sample_peak: st.sample_peak, 'ring değeri': st.ring[st.ring_head] });
    st.ring_head = (st.ring_head + 1) % SEIS.RING;
    st.samples++;
    st.sample_peak = 0;
  }
  if (st.pts < SEIS.BUCKET_PTS) return 0;
  if (tr) tr('p.close', { buckets: st.buckets });
  return bucket_close(st, ev, tr);
}

const api = { SEIS, EV, EV_NAME, seismic_new, seismic_set_full, seismic_rebase, seismic_full_begin, seismic_m10, seismic_point, to_mg };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.SEISMIC = api;
})(this);
