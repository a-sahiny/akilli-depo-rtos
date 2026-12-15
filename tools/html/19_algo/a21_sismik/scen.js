/* A-21 senaryoları: sayfadaki animasyon ve host testi aynı üreticiyi kullanır (tohumlu, belirlenimci).
   Sismik senaryolar: 1 kHz gövde ivmesi (g), yer çekimi çıkarılmış (egim_ham hariç).
   Kalibrasyon senaryoları: 1 kHz sensör noktası (ivme g, jiro rad/s); CAL t = 0'da verilir. */
(function (root) {
'use strict';
const DEGR = Math.PI / 180;

/* mulberry32: tamsayı işlemleri her JS motorunda aynı sonucu verir */
function rng(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gauss(r) {
  const u = Math.max(r(), 1e-12), v = r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/* Yumuşak başlangıç/bitiş (50 ms): gerçek el sallaması anında başlamaz */
function env(t, t0, t1) {
  if (t < t0 || t >= t1) return 0;
  const r = 0.05;
  if (t < t0 + r) return 0.5 - 0.5 * Math.cos(Math.PI * (t - t0) / r);
  if (t > t1 - r) return 0.5 - 0.5 * Math.cos(Math.PI * (t1 - t) / r);
  return 1;
}

function seis(name, title, note, secs, seed, fn, cmds) {
  const n = secs * 1000, r = rng(seed), a = new Float32Array(n * 3);
  for (let k = 0; k < n; k++) {
    const t = k / 1000, v = fn(t);
    for (let i = 0; i < 3; i++) a[k * 3 + i] = v[i] + 0.003 * gauss(r);
  }
  return { type: 0, name, title, note, full_mg: 4000, n, a, cmds: cmds || [] };
}

const SEISMIC = [
  seis('sessiz', 'Masada duruyor', 'Yalnız sensör gürültüsü (σ = 0,003 g). Seviye 0 kalmalı, olay çıkmamalı.', 12, 1,
       t => [0, 0, 0]),
  seis('darbe', 'Masaya vuruş', '4,0 s\'de 30 ms süren 2,5 g\'lik tek darbe. Tek kova yükselir; seviye değişmemeli (ONSET olabilir, 2 s sonra END).', 12, 2,
       t => [0, 0, (t >= 4 && t < 4.03) ? 2.5 * Math.sin(Math.PI * (t - 4) / 0.03) : 0]),
  seis('orta', 'Orta sallama', '3–8 s arası 4 Hz, yatayda 0,35 g. L1\'e 0,5 s içinde çıkmalı, L2 olmamalı; durduktan 2,0–2,3 s sonra END.', 12, 3,
       t => { const e = env(t, 3, 8), w = 2 * Math.PI * 4 * t; return [0.35 * e * Math.sin(w), 0.12 * e * Math.sin(w + 1), 0]; }),
  seis('guclu', 'Güçlü sallama', '3–8 s arası 5 Hz, 2 g. Doğrudan L2; durunca 1 s sonra L1, 2 s sonra END.', 12, 4,
       t => { const e = env(t, 3, 8), w = 2 * Math.PI * 5 * t; return [2.0 * e * Math.sin(w), 1.2 * e * Math.cos(w), 0.4 * e * Math.sin(2 * w)]; }),
  seis('esik', 'Eşikte salınan sallama', '2–9 s arası 4 Hz; genlik 0,14 ↔ 0,26 g arasında yavaşça salınıyor (M 3,2 ↔ 3,9). Seviye bir kez L1 olmalı, sallama sürerken inip çıkmamalı (histerezis).', 12, 7,
       t => { const e = env(t, 2, 9), amp = 0.20 + 0.06 * Math.sin(2 * Math.PI * 0.5 * t); return [amp * e * Math.sin(2 * Math.PI * 4 * t), 0, 0]; }),
  seis('egim_ham','Eğilme (yer çekimi çıkarılmasaydı)', 'Ham ivme: kart 3 s\'de 1 s içinde 60° eğiliyor. Yer çekimi çıkarılmazsa bu sahte bir sarsıntıdır (L1). Gerçek yolda att_dynamic_acc bunu siler (ATT-DYN-01).', 12, 5,
       t => { const th = 60 * DEGR * Math.min(Math.max(t - 3, 0), 1); return [0, Math.sin(th), Math.cos(th)]; }),
  seis('full', 'A_FULL ölçümü', '2,0 s\'de ölçüm başlar (5 s); 2,2–6,7 s arası 5 Hz, 3 g sallama. Ölçüm sırasında seviye olayı çıkmamalı; 7,0 s\'de yeni A_FULL ≈ 0,9 × tepe.', 12, 6,
       t => { const e = env(t, 2.2, 6.7); return [3.0 * e * Math.sin(2 * Math.PI * 5 * t), 0, 0]; }, [[2000, 1]])
];

function cal(name, title, note, secs, seed, fn) {
  const n = secs * 1000, r = rng(seed), p = new Float32Array(n * 6);
  for (let k = 0; k < n; k++) {
    const t = k / 1000, v = fn(t);
    for (let i = 0; i < 3; i++) p[k * 6 + i] = v[i] + 0.003 * gauss(r);
    for (let i = 0; i < 3; i++) p[k * 6 + 3 + i] = v[3 + i] + 0.15 * DEGR * gauss(r);
  }
  return { type: 1, name, title, note, full_mg: 0, n, a: p, cmds: [] };
}

const BIAS = [0.5 * DEGR, -0.3 * DEGR, 0.2 * DEGR];   // duran jironun sıfır kayması (datasheet ±5 °/s içinde)
function still(g) { return t => [g[0], g[1], g[2], BIAS[0], BIAS[1], BIAS[2]]; }
function shaking(t) {
  const w = 2 * Math.PI * 3 * t;
  return [0.3 * Math.sin(w), 0.2 * Math.cos(w), 1 + 0.1 * Math.sin(2 * w), 30 * DEGR * Math.sin(w) + BIAS[0], 20 * DEGR * Math.cos(w) + BIAS[1], BIAS[2]];
}
const TILT = (() => { const ax = 25 * DEGR, ay = 10 * DEGR, s = 1.02;   // 25° x, 10° y eğik, ölçek hatası %2
  return [-Math.sin(ay) * s, Math.sin(ax) * Math.cos(ay) * s, Math.cos(ax) * Math.cos(ay) * s]; })();

const CAL = [
  cal('kal_duz', 'Düz masada', 'Kart düz ve hareketsiz. 1 s\'lik ilk pencere sakin: CAL 1,0 s\'de biter.', 3, 11, still([0, 0, 1])),
  cal('kal_egik', 'Eğik montaj', 'Kart 25° / 10° eğik, ivme ölçeği %2 büyük. CAL bu duruşu "düz" kabul eder: montaj matrisi ve ölçek.', 3, 12, still(TILT)),
  cal('kal_sallama', 'CAL sırasında sallama', 'İlk 2,5 s elde sallanıyor, sonra duruyor. Sakin bir 1 s penceresi gelene kadar pencere baştan başlar: 4,0 s\'de biter.', 6, 13,
      t => t < 2.5 ? shaking(t) : still([0, 0, 1])(t)),
  cal('kal_vazgec', 'Hiç durmuyor', 'Kart 12 s boyunca sallanıyor. 10 s sonra kalibrasyondan vazgeçilir; eski ayar geçerli kalır.', 12, 14, shaking)
];

const api = { SEISMIC, CAL, rng };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.SCEN = api;
})(this);
