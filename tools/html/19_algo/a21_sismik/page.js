/* A-21 sayfası: sismik laboratuvar, seviye makinesi çizimi, kalibrasyon laboratuvarı, ekran benzetimi.
   Hesabı yalnız seismic.js / attcal.js yapar (C ile bit düzeyinde aynı); bu dosya çizer ve adımlar. */
(function () {
'use strict';
const { el, fmt, CodeView, VarView, Recorder, fitCanvas } = ALGO;
const S = SEISMIC, K = ATTCAL;
ALGO.reveal();

const COL = { x: '#6FB8CC', y: '#D88AAE', z: '#E2B65C', m: '#9DBF7E', grid: '#26324A', txt: '#A6B1C4', l0: '#5B6B88',
              l1: '#E2B65C', l2: '#E58A90', sta: '#A398DC', white: '#EEF2F8', mint: '#74C2A4', red: '#E58A90', lime: '#9DBF7E' };
const STEP_TXT = {
  'fb.begin': 'A_FULL ölçümü başlatıldı: sonraki 50 kova (5 s) ölçülür, seviye makinesi kapalı.',
  'p.prime': 'İlk nokta: DC engelleyicinin "önceki girişi" bu nokta olur; giriş basamağı süzgece girmez.',
  'p.dc': 'DC engelleyici: y = x − x₋₁ + R·y₋₁ (R = 0,998115). 0,3 Hz altındaki yavaş değişim silinir.',
  'p.lp': '20 Hz alçak geçiren (H6 lowpass_step biçimi): kısa tepeler bastırılır.',
  'p.mag': 'Büyüklük: |a| = √(x² + y² + z²). Üç eksen birlikte.',
  'p.peak': 'Açık kovanın tepesi ve toplamı güncellendi; kovadaki nokta sayısı arttı.',
  'p.sample': '50 ms doldu: sismograf halkasına bir örnek (değer = 255 × M / 7).',
  'p.close': '100. nokta: kova kapanıyor. Karar satırları bucket_close() içinde.',
  'b.hist': 'Kova tepesi M × 10\'a çevrildi ve geçmişe yazıldı (son 20 kova tutulur).',
  'b.pga': 'Son 1 s\'nin en büyük kova tepesi (PGA) ve onun M\'si: ekranda görünen değer.',
  'b.full': 'A_FULL ölçümü sürüyor: en büyük tepe izleniyor, seviye makinesi ve ONSET kapalı.',
  'b.fulldone': 'Ölçüm bitti: A_FULL = 0,9 × en büyük tepe; M eşik tablosu yeniden kuruldu.',
  'f.thr': 'M eşik tablosu (70 yuvarlama sınırı) bu A_FULL için hesaplandı.',
  'b.stalta': 'STA (son 5 kova = 0,5 s) ve LTA (son 100 kova = 10 s) ortalamaları.',
  'b.end': 'Olay açık ve son 20 kovanın (2 s) hepsinde M < 2,5: olay biter, seviye 0 (END).',
  'b.up2': 'Son 3 kovanın hepsinde M ≥ 5,5: seviye 2 (LEVEL_UP).',
  'b.up1': 'Son 3 kovanın hepsinde M ≥ 3,5: seviye 1 (LEVEL_UP).',
  'b.down': 'Seviye 2 ve son 10 kovanın (1 s) hepsinde M < 4,5: seviye 1 (LEVEL_DOWN).',
  'b.onset': 'Seviye 0, STA ≥ 3 × LTA ve STA ≥ 0,03 g: ONSET. Yalnız başlangıç kaydı, seviye değişmez.',
  'b.none': 'Hiçbir kural tetiklenmedi: bu kovada olay yok.',
  'b.emit': 'Olay dolduruldu; imu_task bunu ctrl\'a iletecek.',
  'c.add': 'Bloğun ortalaması (10 nokta) pencereye eklendi (Welford: ortalama ve kareler toplamı).',
  'c.quiet': 'Pencere doldu (100 çıkış = 1 s): her kanalın sapması ve |a| ≈ 1 g kontrol edildi.',
  'c.gyro': 'Jiro ortalaması 25 °/s\'den büyükse bu sıfır kayması olamaz: kart dönüyor demektir.',
  'c.apply': 'Kalibrasyon uygulandı: ölçülen yer çekimi +z olur, |a| = 1 g, bütün açılar 0.',
  'c.done': 'CAL bitti: açı kilitli (hareketsiz), CAL_DONE bayrağı.',
  'c.retry': 'Pencere sakin değil: temizlenir, ölçüm baştan başlar.',
  'c.giveup': '10 s doldu: kalibrasyondan vazgeçildi, eski hizalama ve jiro sıfırı geçerli kalır.'
};

function sec(t) { return t.toFixed(2).replace('.', ',') + ' s'; }
function m10s(m) { return (m / 10).toFixed(1).replace('.', ','); }
function mg(v) { return v.toLocaleString('tr-TR') + ' mg'; }
function narrow() { return window.innerWidth < 640; }

/* Bir dizinin [k0, k1) aralığında min/maks (adım ve kaymayla) */
function span(a, stride, off, k0, k1) {
  let lo = Infinity, hi = -Infinity;
  for (let k = k0; k < k1; k++) { const v = a[k * stride + off]; if (v < lo) lo = v; if (v > hi) hi = v; }
  return [lo, hi];
}

/* ================= Sismik laboratuvar ================= */
const L = { i: 0, sc: null, st: null, k: 0, cmd: 0, play: false, speed: 1, raf: 0, lastT: 0, acc: 0, mag: null, mpt: null,
            bk: [], evs: [], queue: [], bIds: [], done: false, ymax: 1, lastTr: null };
const code = CodeView(document.getElementById('cvCode'), CODE, ['point', 'bucket', 'm10', 'full', 'fbeg']);
const vars = VarView(document.getElementById('cvVars'));
const cvS = document.getElementById('cvSeis');
const evLog = document.getElementById('evLog');
const bPlay = document.getElementById('bPlay');

const chipBox = document.getElementById('scChips');
SCEN.SEISMIC.forEach((sc, i) => {
  const b = el('button', 'chip', sc.title);
  b.type = 'button';
  b.addEventListener('click', () => load(i));
  chipBox.appendChild(b);
});

function load(i) {
  stop();
  L.i = i;
  L.sc = SCEN.SEISMIC[i];
  L.st = S.seismic_new(L.sc.full_mg);
  L.k = 0; L.cmd = 0; L.acc = 0;
  L.mag = new Float32Array(L.sc.n); L.mpt = new Uint8Array(L.sc.n);
  L.bk = []; L.evs = []; L.queue = []; L.bIds = []; L.done = false; L.lastTr = null;
  Array.from(chipBox.children).forEach((c, j) => c.setAttribute('aria-pressed', j === i ? 'true' : 'false'));
  document.getElementById('scNote').textContent = L.sc.note;
  evLog.textContent = '';
  code.clear();
  code.show(0);
  vars.show('Oynat ya da Adım ile başlayın.', {});
  let mx = 0.05;
  for (let k = 0; k < L.sc.a.length; k++) mx = Math.max(mx, Math.abs(L.sc.a[k]));
  L.ymax = mx * 1.1;
  render();
}

function stepPoint(tr) {
  const sc = L.sc, st = L.st, k = L.k;
  if (k >= sc.n) { L.done = true; return 0; }
  if (L.cmd < sc.cmds.length && sc.cmds[L.cmd][0] === k) {
    const ok = S.seismic_full_begin(st);
    L.cmd++;
    if (tr) tr('fb.begin', { 'dönüş': ok, full_left: st.full_left });
  }
  const ev = { kind: 0, level: 0, m10: 0, pga_mg: 0, dur_ms: 0 };
  const before = st.level;
  const got = S.seismic_point(st, sc.a.subarray(k * 3, k * 3 + 3), ev, tr);
  L.mag[k] = st.mag;
  L.mpt[k] = S.seismic_m10(st, st.mag);
  if (st.pts === 0) {
    L.bk.push({ m10: st.m10_hist[(st.buckets - 1) % S.SEIS.HIST], level: st.level, ratio: st.lta > 0 ? st.sta / st.lta : 0,
                cap: st.full_left > 0 || (got && ev.kind === S.EV.FULL_DONE) });
  }
  if (got) logEvent(k, ev, before);
  L.k = k + 1;
  if (L.k >= sc.n) L.done = true;
  return got;
}

function logEvent(k, ev, before) {
  const e = { k: k, ev: Object.assign({}, ev), from: before };
  L.evs.push(e);
  const name = S.EV_NAME[ev.kind];
  const li = el('li');
  li.innerHTML = '<b>' + sec((k + 1) / 1000) + '</b> ' + name + ' · L' + ev.level + ' · M ' + m10s(ev.m10) + ' · ' +
                 (ev.kind === S.EV.FULL_DONE ? 'A_FULL ' + mg(ev.pga_mg) : 'PGA ' + mg(ev.pga_mg) + ' · süre ' + ev.dur_ms + ' ms');
  evLog.appendChild(li);
  evLog.scrollTop = evLog.scrollHeight;
  const tr = { 1: { 0: 'arUp1' }, 2: { 0: 'arUp02', 1: 'arUp2' } };
  let ar = null;
  if (ev.kind === S.EV.LEVEL_UP) ar = (tr[ev.level] || {})[before];
  else if (ev.kind === S.EV.LEVEL_DOWN) ar = 'arDown';
  else if (ev.kind === S.EV.END && before > 0) ar = before === 2 ? 'arEnd2' : 'arEnd';
  L.lastTr = { ar: ar, k: k, txt: name };
}

function stop() {
  L.play = false;
  cancelAnimationFrame(L.raf);
  bPlay.textContent = 'Oynat';
}

function play() {
  if (L.done) load(L.i);
  L.play = true;
  L.queue = [];
  bPlay.textContent = 'Duraklat';
  L.lastT = performance.now();
  L.raf = requestAnimationFrame(frame);
}

function frame(t) {
  if (!L.play) return;
  const dt = Math.min(0.1, (t - L.lastT) / 1000);
  L.lastT = t;
  L.acc += dt * 1000 * L.speed;
  const n = Math.floor(L.acc);
  L.acc -= n;
  const rec = Recorder();
  for (let i = 0; i < n && !L.done; i++) {
    rec.ev.length = 0;
    stepPoint(rec.tr);
    if (L.st.pts === 0) L.bIds = rec.ev.slice(rec.ev.findIndex(e => e.id === 'p.close'));
  }
  /* Oynarken kova kararı gösterilir (her 100 ms yenilenir); ilk kova kapanana kadar nokta yolu. */
  const path = L.bIds.length ? L.bIds : rec.ev;
  if (path.length) {
    code.clear();
    code.trail(path.map(e => e.id));
    const last = path[path.length - 1];
    code.mark(last.id);
    vars.show(sec(L.k / 1000) + ' · ' + (STEP_TXT[last.id] || last.id), last.vars);
  }
  render();
  if (L.done) {
    stop();
    vars.show('Senaryo bitti (' + sec(L.sc.n / 1000) + '). Sıfırla ya da başka senaryo seçin.', {});
    return;
  }
  L.raf = requestAnimationFrame(frame);
}

function showNext() {
  const e = L.queue.shift();
  if (!e) return;
  code.mark(e.id);
  vars.show(sec(L.k / 1000) + ' · ' + (STEP_TXT[e.id] || e.id) + (L.queue.length ? '  (bu noktada ' + L.queue.length + ' satır daha)' : ''), e.vars);
}

function stepLine() {
  stop();
  if (!L.queue.length) {
    if (L.done) { vars.show('Senaryo bitti. Sıfırla ya da başka senaryo seçin.', {}); return; }
    const rec = Recorder();
    code.clear();
    stepPoint(rec.tr);
    L.queue = rec.ev;
    render();
  }
  showNext();
}

function toBucket(untilEvent) {
  stop();
  L.queue = [];
  for (;;) {
    while (!L.done && L.st.pts !== S.SEIS.BUCKET_PTS - 1) stepPoint(null);
    if (L.done) { render(); vars.show(untilEvent ? 'Senaryonun sonuna kadar başka olay çıkmadı.' : 'Senaryo bitti.', {}); return; }
    const rec = Recorder();
    const got = stepPoint(rec.tr);
    if (!untilEvent || got) {
      code.clear();
      L.queue = rec.ev.slice(Math.max(0, rec.ev.findIndex(e => e.id === 'p.close')));
      render();
      showNext();
      return;
    }
  }
}

bPlay.addEventListener('click', () => (L.play ? stop() : play()));
document.getElementById('bStep').addEventListener('click', stepLine);
document.getElementById('bBucket').addEventListener('click', () => toBucket(false));
document.getElementById('bEvent').addEventListener('click', () => toBucket(true));
document.getElementById('bReset').addEventListener('click', () => load(L.i));
document.getElementById('speed').addEventListener('change', e => { L.speed = parseFloat(e.target.value); });
document.getElementById('bGoFull').addEventListener('click', () => {
  load(SCEN.SEISMIC.findIndex(s => s.name === 'full'));
  document.getElementById('lab').scrollIntoView({ behavior: ALGO.reduced ? 'auto' : 'smooth' });
});

function render() {
  drawSeis();
  readouts();
  drawLevels();
  drawLcd();
}

function drawSeis() {
  const H = narrow() ? 330 : 380;
  const { g, w } = fitCanvas(cvS, H);
  const sc = L.sc, n = sc.n, kmax = L.k;
  const x0 = 40, pw = w - x0 - 8;
  const X = k => x0 + k / n * pw;
  g.clearRect(0, 0, w, H);
  g.font = '11px JetBrains Mono, Consolas, monospace';
  g.textBaseline = 'middle';
  const rows = narrow() ? { a: [6, 70], m: [82, 196], l: [206, 224], r: [236, 290] } : { a: [6, 86], m: [98, 228], l: [240, 260], r: [272, 336] };
  function frameRow(r, label) {
    g.strokeStyle = COL.grid; g.lineWidth = 1;
    g.strokeRect(x0 + 0.5, r[0] + 0.5, pw, r[1] - r[0]);
    g.fillStyle = COL.txt; g.save(); g.translate(12, (r[0] + r[1]) / 2); g.rotate(-Math.PI / 2); g.textAlign = 'center'; g.fillText(label, 0, 0); g.restore();
  }
  /* Giriş: üç eksen (zarf) */
  frameRow(rows.a, 'giriş g');
  const ya = v => (rows.a[0] + rows.a[1]) / 2 - v / L.ymax * (rows.a[1] - rows.a[0]) / 2;
  ['x', 'y', 'z'].forEach((ax, i) => {
    g.strokeStyle = COL[ax]; g.lineWidth = 1; g.beginPath();
    for (let c = 0; c < pw; c++) {
      const k0 = Math.floor(c * n / pw), k1 = Math.min(Math.floor((c + 1) * n / pw), kmax);
      if (k0 >= kmax) break;
      if (k1 <= k0) continue;
      const [lo, hi] = span(sc.a, 3, i, k0, k1);
      g.moveTo(x0 + c + 0.5, ya(hi)); g.lineTo(x0 + c + 0.5, ya(lo) + 0.5);
    }
    g.stroke();
  });
  g.fillStyle = COL.txt; g.textAlign = 'right';
  g.fillText('±' + L.ymax.toFixed(2).replace('.', ','), w - 10, rows.a[0] + 8);
  /* M: eşik çizgileri, anlık M, kova tepesi M */
  frameRow(rows.m, 'M');
  const ym = m => rows.m[1] - m / 7 * (rows.m[1] - rows.m[0]);
  [[2.5, COL.l0, [2, 3]], [3.5, COL.l1, [6, 4]], [4.5, COL.l0, [2, 3]], [5.5, COL.l2, [6, 4]]].forEach(([m, c, d]) => {
    g.strokeStyle = c; g.setLineDash(d); g.beginPath(); g.moveTo(x0, ym(m) + 0.5); g.lineTo(x0 + pw, ym(m) + 0.5); g.stroke();
    g.fillStyle = c; g.textAlign = 'left'; g.fillText(String(m).replace('.', ','), x0 + 4, ym(m) - 7);
  });
  g.setLineDash([]);
  g.strokeStyle = COL.m; g.globalAlpha = 0.55; g.beginPath();
  for (let c = 0; c < pw; c++) {
    const k0 = Math.floor(c * n / pw), k1 = Math.min(Math.floor((c + 1) * n / pw), kmax);
    if (k0 >= kmax) break;
    if (k1 <= k0) continue;
    const [, hi] = span(L.mpt, 1, 0, k0, k1);
    g.moveTo(x0 + c + 0.5, rows.m[1]); g.lineTo(x0 + c + 0.5, ym(hi / 10));
  }
  g.stroke(); g.globalAlpha = 1;
  g.strokeStyle = COL.white; g.lineWidth = 2; g.beginPath();
  L.bk.forEach((b, j) => { const xa = X(j * 100), xb = X((j + 1) * 100); g.moveTo(xa, ym(b.m10 / 10)); g.lineTo(xb, ym(b.m10 / 10)); });
  g.stroke(); g.lineWidth = 1;
  /* Seviye bandı, A_FULL ölçümü, olay işaretleri */
  frameRow(rows.l, 'L');
  L.bk.forEach((b, j) => {
    g.fillStyle = b.cap ? 'rgba(226,182,92,.35)' : [COL.l0, COL.l1, COL.l2][b.level];
    g.fillRect(X(j * 100), rows.l[0] + 1, Math.max(1, X((j + 1) * 100) - X(j * 100)), rows.l[1] - rows.l[0] - 1);
  });
  g.textAlign = 'center';
  let lastX = -1e9;
  let tier = 0;
  L.evs.forEach(e => {
    const x = X(e.k + 1);
    const lab = { 1: 'ONSET', 2: '↑L' + e.ev.level, 3: '↓L' + e.ev.level, 4: 'END', 5: 'A_FULL' }[e.ev.kind];
    g.fillStyle = COL.white; g.beginPath(); g.moveTo(x, rows.l[0] - 1); g.lineTo(x - 5, rows.l[0] - 9); g.lineTo(x + 5, rows.l[0] - 9); g.fill();
    tier = (x - lastX < 46) ? tier + 1 : 0;                 // yakın etiketler alt alta: üst üste binmesin
    lastX = x;
    g.fillText(lab, Math.min(Math.max(x, x0 + 22), x0 + pw - 22), rows.m[0] + 10 + tier * 13);
  });
  /* STA/LTA */
  frameRow(rows.r, 'STA/LTA');
  const yr = v => rows.r[1] - Math.min(v, 10) / 10 * (rows.r[1] - rows.r[0]);
  g.strokeStyle = COL.l1; g.setLineDash([6, 4]); g.beginPath(); g.moveTo(x0, yr(3) + 0.5); g.lineTo(x0 + pw, yr(3) + 0.5); g.stroke(); g.setLineDash([]);
  g.fillStyle = COL.l1; g.textAlign = 'left'; g.fillText('3', x0 + 4, yr(3) - 7);
  g.strokeStyle = COL.sta; g.lineWidth = 2; g.beginPath();
  L.bk.forEach((b, j) => { const x = X((j + 1) * 100); if (j === 0) g.moveTo(x, yr(b.ratio)); else g.lineTo(x, yr(b.ratio)); });
  g.stroke(); g.lineWidth = 1;
  /* Zaman ekseni ve imleç */
  g.fillStyle = COL.txt; g.textAlign = 'center';
  const step = narrow() ? 2 : 1;
  for (let s = 0; s <= n / 1000; s += step) g.fillText(s + ' s', X(s * 1000), H - 10);
  g.strokeStyle = COL.white; g.globalAlpha = 0.6; g.beginPath(); g.moveTo(X(kmax) + 0.5, rows.a[0]); g.lineTo(X(kmax) + 0.5, rows.r[1]); g.stroke(); g.globalAlpha = 1;
}

function readouts() {
  const st = L.st;
  const lv = document.getElementById('roLv');
  lv.textContent = 'L' + st.level;
  lv.className = 'lv' + st.level;
  document.getElementById('roM').textContent = m10s(st.m10_now);
  document.getElementById('roPga').textContent = mg(st.pga_mg);
  document.getElementById('roT').textContent = sec(L.k / 1000);
  document.getElementById('roSta').textContent = st.buckets ? (st.lta > 0 ? (st.sta / st.lta).toFixed(1).replace('.', ',') : '-') : '-';
  document.getElementById('roFull').textContent = mg(st.full_mg) + (st.full_left ? ' · ölçüm ' + (st.full_left / 10).toFixed(1).replace('.', ',') + ' s' : '');
  document.getElementById('roPts').textContent = st.pts + ' / 100';
  const last = L.evs[L.evs.length - 1];
  document.getElementById('roEv').textContent = last ? S.EV_NAME[last.ev.kind] : '-';
}

function drawLevels() {
  const lv = L.st.level;
  [0, 1, 2].forEach(i => {
    const c = document.getElementById('lv' + i);
    c.classList.toggle('on', i === lv);
    c.style.fill = i === lv ? ['#2A3550', '#5A4300', '#5A1A22'][i] : '#131B2C';
  });
  ['arUp1', 'arUp2', 'arUp02', 'arDown', 'arEnd', 'arEnd2'].forEach(id => document.getElementById(id).classList.toggle('on', !!(L.lastTr && L.lastTr.ar === id)));
  const note = document.getElementById('lvNote');
  note.textContent = 'Senaryo: ' + L.sc.title + ' · şu an L' + lv + (L.lastTr ? ' · son olay ' + sec((L.lastTr.k + 1) / 1000) + ' ' + L.lastTr.txt : '');
}

/* LCD deprem paneli benzetimi: 128 örneklik sismograf (en eski solda) */
const cvL = document.getElementById('cvLcd');
function drawLcd() {
  const H = 108;
  const { g, w } = fitCanvas(cvL, H);
  g.fillStyle = '#0A1020'; g.fillRect(0, 0, w, H);
  const st = L.st, n = Math.min(st.samples, S.SEIS.RING), bw = w / S.SEIS.RING;
  for (let i = 0; i < n; i++) {
    const v = st.ring[(st.ring_head - n + i + S.SEIS.RING * 2) % S.SEIS.RING];
    const h = Math.max(1, v / 255 * (H - 8));
    g.fillStyle = v >= 200 ? COL.l2 : v >= 128 ? COL.l1 : COL.mint;
    g.fillRect((S.SEIS.RING - n + i) * bw, H - 4 - h, Math.max(1, bw - 1), h);
  }
  g.strokeStyle = '#2A3550'; g.strokeRect(0.5, 0.5, w - 1, H - 1);
  const lv = ['SAKİN', 'DEPREM L1', 'DEPREM L2'][st.level];
  document.getElementById('lcdTxt').innerHTML = '<b class="lv' + st.level + '">' + lv + '</b> · M ' + m10s(st.m10_now) + ' · PGA ' + mg(st.pga_mg) +
    ' · A_FULL ' + (st.full_mg / 1000).toFixed(1).replace('.', ',') + ' g' + (st.full_left ? ' · <b>A_FULL ölçülüyor ' + (st.full_left / 10).toFixed(1).replace('.', ',') + ' s</b>' : '') +
    '<br>' + calBandText();
}

/* ================= Kalibrasyon laboratuvarı ================= */
const C = { i: 0, sc: null, s: null, k: 0, nOut: 0, play: false, raf: 0, lastT: 0, acc: 0, flags: null, doneAt: -1, endAt: -1, queue: [], ymax: 1, gmax: 1 };
const code2 = CodeView(document.getElementById('calCode'), CODE, ['cupd', 'wq', 'wadd', 'apply', 'calib']);
const vars2 = VarView(document.getElementById('calVars'));
const cvC = document.getElementById('cvCal');
const cPlay = document.getElementById('cPlay');
const calChips = document.getElementById('calChips');
SCEN.CAL.forEach((sc, i) => {
  const b = el('button', 'chip', sc.title);
  b.type = 'button';
  b.addEventListener('click', () => loadCal(i));
  calChips.appendChild(b);
});

const BARS = [
  ['ivme x std', 0, 'acc'], ['ivme y std', 1, 'acc'], ['ivme z std', 2, 'acc'],
  ['jiro x std', 3, 'gyr'], ['jiro y std', 4, 'gyr'], ['jiro z std', 5, 'gyr'], ['| |a| − 1 |', 6, 'one'], ['jiro ort.', 7, 'gzm']
];
const wBars = document.getElementById('wBars');
const barEls = BARS.map(b => {
  const row = el('div', 'wbar');
  row.appendChild(el('span', '', b[0]));
  const tr = el('div', 'tr');
  const fill = el('i');
  tr.appendChild(fill);
  tr.appendChild(el('u'));
  row.appendChild(tr);
  const val = el('span', '', '-');
  row.appendChild(val);
  wBars.appendChild(row);
  return { fill, val };
});

function loadCal(i) {
  stopCal();
  C.i = i;
  C.sc = SCEN.CAL[i];
  C.s = K.cal_new(100);
  K.att_calibrate(C.s);
  C.k = 0; C.acc = 0; C.nOut = C.sc.n / 10;
  C.flags = new Uint8Array(C.nOut); C.doneAt = -1; C.endAt = -1; C.queue = []; C.dIds = null;
  Array.from(calChips.children).forEach((c, j) => c.setAttribute('aria-pressed', j === i ? 'true' : 'false'));
  document.getElementById('calNote').textContent = C.sc.note;
  let am = 0.2, gm = 1;
  for (let k = 0; k < C.sc.n; k++) {
    for (let j = 0; j < 3; j++) am = Math.max(am, Math.abs(C.sc.a[k * 6 + j]));
    for (let j = 3; j < 6; j++) gm = Math.max(gm, Math.abs(C.sc.a[k * 6 + j]) / K.DEG);
  }
  C.ymax = am * 1.1; C.gmax = gm * 1.1;
  code2.clear(); code2.show(0);
  vars2.show('CAL komutu verildi (att_calibrate). Oynat ya da Adım ile başlayın.', {});
  renderCal();
}

function stepOut(tr) {
  if (C.k >= C.nOut) return;
  const pts = [];
  for (let j = 0; j < 10; j++) {
    const o = (C.k * 10 + j) * 6;
    pts.push({ acc: C.sc.a.subarray(o, o + 3), gyro: C.sc.a.subarray(o + 3, o + 6) });
  }
  const fl = K.cal_block(C.s, pts, tr);
  C.flags[C.k] = fl;
  if ((fl & K.FLAG.CAL_DONE) && C.doneAt < 0) C.doneAt = C.k;
  if (!(fl & K.FLAG.CAL_BUSY) && C.endAt < 0) C.endAt = C.k;
  C.k++;
}

function stopCal() { C.play = false; cancelAnimationFrame(C.raf); cPlay.textContent = 'Oynat'; }

function frameCal(t) {
  if (!C.play) return;
  const dt = Math.min(0.1, (t - C.lastT) / 1000);
  C.lastT = t;
  C.acc += dt * 100;
  const n = Math.floor(C.acc);
  C.acc -= n;
  const rec = Recorder();
  let path = null;
  for (let i = 0; i < n && C.k < C.nOut; i++) {
    rec.ev.length = 0;
    stepOut(rec.tr);
    if (rec.ev.some(e => e.id === 'c.quiet' || e.id === 'c.giveup')) C.dIds = { ev: rec.ev.slice(), t: C.k };
    else if (rec.ev.length) path = { ev: rec.ev.slice(), t: C.k };
  }
  /* Oynarken son pencere kararı gösterilir (saniyede bir yenilenir); ilk karara kadar ekleme yolu. */
  const show = C.dIds || path;
  if (show) {
    code2.clear();
    code2.trail(show.ev.map(e => e.id));
    const last = show.ev[show.ev.length - 1];
    code2.mark(last.id);
    vars2.show(sec(show.t / 100) + ' · ' + (STEP_TXT[last.id] || last.id), last.vars);
  }
  renderCal();
  if (C.k >= C.nOut) { stopCal(); return; }
  C.raf = requestAnimationFrame(frameCal);
}

function showNextCal() {
  const e = C.queue.shift();
  if (!e) return;
  code2.mark(e.id);
  vars2.show(sec(C.k / 100) + ' · ' + (STEP_TXT[e.id] || e.id), e.vars);
}

cPlay.addEventListener('click', () => {
  if (C.play) { stopCal(); return; }
  if (C.k >= C.nOut) loadCal(C.i);
  C.play = true; C.queue = []; cPlay.textContent = 'Duraklat'; C.lastT = performance.now();
  C.raf = requestAnimationFrame(frameCal);
});
document.getElementById('cStep').addEventListener('click', () => {
  stopCal();
  if (!C.queue.length) {
    if (C.k >= C.nOut) { vars2.show('Senaryo bitti. Sıfırla ya da başka senaryo seçin.', {}); return; }
    const rec = Recorder();
    code2.clear();
    stepOut(rec.tr);
    C.queue = rec.ev;
    if (!C.queue.length) C.queue = [{ id: 'c.add', vars: { not: 'CAL bitmiş: collect_update hemen döner' } }];
    renderCal();
  }
  showNextCal();
});
document.getElementById('cWin').addEventListener('click', () => {
  stopCal();
  C.queue = [];
  while (C.k < C.nOut && C.s.collect !== K.COLLECT.NONE && C.s.win.n !== C.s.collect_target - 1 && C.s.collect_left !== 1) stepOut(null);
  if (C.k >= C.nOut || C.s.collect === K.COLLECT.NONE) { renderCal(); vars2.show('CAL artık sürmüyor (' + calState().txt + ').', {}); return; }
  const rec = Recorder();
  code2.clear();
  stepOut(rec.tr);
  C.queue = rec.ev;
  renderCal();
  showNextCal();
});
document.getElementById('cReset').addEventListener('click', () => loadCal(C.i));

function calState() {
  if (!C.s) return { st: 'none', txt: '' };
  if (C.doneAt >= 0) return { st: 'done', txt: 'TAMAM' };
  if (C.endAt >= 0) return { st: 'fail', txt: 'VAZGEÇİLDİ' };
  return { st: 'busy', txt: 'SÜRÜYOR' };
}

function calBandText() {
  if (!C.s) return '';
  const cs = calState(), s = C.s;
  if (cs.st === 'busy') {
    const pct = Math.round(s.win.n / s.collect_target * 100);
    return '<b>KALİBRASYON</b> · kartı sabit tutun · pencere %' + pct + ' · vazgeçmeye ' + (s.collect_left / 100).toFixed(1).replace('.', ',') + ' s' +
           '<div class="bar"><i style="width:' + pct + '%"></i></div>';
  }
  if (cs.st === 'done') {
    const gz = Array.from(s.gyro_zero, v => (v / K.DEG).toFixed(2).replace('.', ',')).join(' / ');
    return '<b>KALİBRASYON TAMAM</b> · ölçek ' + s.acc_scale.toFixed(4).replace('.', ',') + ' · jiro sıfırı ' + gz + ' °/s';
  }
  return '<b style="color:#E58A90">KALİBRASYON YAPILAMADI</b> · kart 10 s içinde durmadı · eski ayar geçerli';
}

function renderCal() {
  const s = C.s, w = s.win;
  document.getElementById('wN').textContent = w.n;
  const vals = [];
  for (let i = 0; i < 6; i++) vals.push(w.n ? Math.sqrt(w.m2[i] / w.n) : 0);
  const one = w.n ? Math.abs(Math.hypot(w.mean[0], w.mean[1], w.mean[2]) * s.acc_scale - 1) : 0;
  const gzm = w.n ? Math.max(Math.abs(w.mean[3]), Math.abs(w.mean[4]), Math.abs(w.mean[5])) : 0;
  const lim = { acc: K.STILL_ACC_STD, gyr: K.STILL_GYRO_STD, one: K.ACC_ONE_G_TOL, gzm: K.GYRO_ZERO_MAX };
  BARS.forEach((b, j) => {
    const v = j < 6 ? vals[j] : j === 6 ? one : gzm;
    const r = v / lim[b[2]];
    barEls[j].fill.style.width = Math.min(r / 1.5, 1) * 100 + '%';
    barEls[j].fill.classList.toggle('bad', r > 1);
    const gyro = b[2] === 'gyr' || b[2] === 'gzm';
    barEls[j].val.textContent = gyro ? (v / K.DEG).toFixed(2).replace('.', ',') + ' °/s' : v.toFixed(3).replace('.', ',') + ' g';
  });
  document.getElementById('calLcd').innerHTML = calBandText();
  const res = document.getElementById('calRes');
  if (s.cal_done) {
    res.innerHTML = '';
    res.appendChild(el('p', '', 'CAL ' + sec((C.doneAt + 1) / 100) + '\'de bitti. Ölçek ' + s.acc_scale.toFixed(4).replace('.', ',') + '; montaj matrisi (sensör → gövde):'));
    const m = el('div', 'mat');
    s.mount.forEach(r => r.forEach(v => m.appendChild(el('span', '', (Math.abs(v) < 5e-5 ? 0 : v).toFixed(4).replace('.', ',')))));
    res.appendChild(m);
  } else {
    res.textContent = calState().st === 'fail' ? 'Vazgeçildi (' + sec((C.endAt + 1) / 100) + '): montaj, ölçek ve jiro sıfırı değişmedi.' : 'Henüz yok.';
  }
  drawCal();
  drawLcd();
}

function drawCal() {
  const H = narrow() ? 250 : 280;
  const { g, w } = fitCanvas(cvC, H);
  const sc = C.sc, n = sc.n, kmax = C.k * 10;
  const x0 = 40, pw = w - x0 - 8;
  const X = k => x0 + k / n * pw;
  g.clearRect(0, 0, w, H);
  g.font = '11px JetBrains Mono, Consolas, monospace';
  g.textBaseline = 'middle';
  const rows = { a: [6, (H - 60) / 2], g: [(H - 60) / 2 + 12, H - 54], s: [H - 44, H - 26] };
  [['a', 'ivme g', C.ymax, 0, 1], ['g', 'jiro °/s', C.gmax, 3, 1 / K.DEG]].forEach(([key, label, ymax, off, scale]) => {
    const r = rows[key];
    g.strokeStyle = COL.grid; g.strokeRect(x0 + 0.5, r[0] + 0.5, pw, r[1] - r[0]);
    g.fillStyle = COL.txt; g.save(); g.translate(12, (r[0] + r[1]) / 2); g.rotate(-Math.PI / 2); g.textAlign = 'center'; g.fillText(label, 0, 0); g.restore();
    const y = v => (r[0] + r[1]) / 2 - v * scale / ymax * (r[1] - r[0]) / 2;
    ['x', 'y', 'z'].forEach((ax, i) => {
      g.strokeStyle = COL[ax]; g.beginPath();
      for (let c = 0; c < pw; c++) {
        const k0 = Math.floor(c * n / pw), k1 = Math.min(Math.floor((c + 1) * n / pw), kmax);
        if (k0 >= kmax) break;
        if (k1 <= k0) continue;
        const [lo, hi] = span(sc.a, 6, off + i, k0, k1);
        g.moveTo(x0 + c + 0.5, y(hi)); g.lineTo(x0 + c + 0.5, y(lo) + 0.5);
      }
      g.stroke();
    });
    g.fillStyle = COL.txt; g.textAlign = 'right'; g.fillText('±' + ymax.toFixed(1).replace('.', ','), w - 10, r[0] + 8);
  });
  /* 1 s'lik pencere sınırları */
  g.strokeStyle = COL.white; g.globalAlpha = 0.25; g.setLineDash([3, 4]); g.beginPath();
  for (let k = 1000; k < n; k += 1000) { g.moveTo(X(k) + 0.5, rows.a[0]); g.lineTo(X(k) + 0.5, rows.s[1]); }
  g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
  /* CAL durum bandı */
  for (let k = 0; k < C.k; k++) {
    const fl = C.flags[k];
    g.fillStyle = (fl & K.FLAG.CAL_BUSY) ? COL.mint : (fl & K.FLAG.CAL_DONE) ? COL.lime : COL.red;
    g.fillRect(X(k * 10), rows.s[0], Math.max(1, X((k + 1) * 10) - X(k * 10)), rows.s[1] - rows.s[0]);
  }
  g.fillStyle = COL.txt; g.textAlign = 'center';
  const step = narrow() && n > 6000 ? 2 : 1;
  for (let s = 0; s <= n / 1000; s += step) g.fillText(s + ' s', X(s * 1000), H - 10);
  g.strokeStyle = COL.white; g.globalAlpha = 0.6; g.beginPath(); g.moveTo(X(kmax) + 0.5, rows.a[0]); g.lineTo(X(kmax) + 0.5, rows.s[1]); g.stroke(); g.globalAlpha = 1;
}

window.addEventListener('resize', () => { render(); renderCal(); });
load(3);
loadCal(0);
})();
