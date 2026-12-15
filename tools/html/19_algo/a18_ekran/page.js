/* A-18 sayfası: ekran boru hattı laboratuvarı. Model a18_ekran/scen.js; çizim ve pikseller kartın JS eşinden (p7_kart.js). */
(function () {
'use strict';
const { el, CodeView, VarView, fitCanvas } = ALGO;
ALGO.reveal();

const STEP = {
  'e.pub': 'display_feed: R, S ve P aynı seq\'i taşıyor; sahne tek öğelik posta kutusunun üstüne yazıldı (xQueueOverwrite). Eski sahne çizilmediyse kaybolur: ekran her zaman en yenisini çizer.',
  'e.miss': 'Üçlü eksik (P gelmedi): sahne yayımlanmadı, pair_miss sayıldı. Ekran bir önceki sahneyi çizmeyi sürdürür.',
  'e.peek': 'display_task uyandı (33 ms periyot): posta kutusundaki sahneyi kopyaladı (peek: silmez). Yeni sahne gelmediyse aynısı yeniden çizilir.',
  'e.dflt': 'Posta kutusu boş: PC bağlı değil. Statik varsayılan sahne çizilir.',
  'e.build': 'scene_build: sahneden işlem listesi kuruldu (FILL, COPY, MASK; her biri kırpılmış). Bekleme yok, yalnız liste doldurma.',
  'e.back': 'Arka tampon seçildi: LTDC ön tamponu okurken çizim hep öbürüne yapılır (yırtılma yok).',
  'l.cpu': 'Maske (glif) ya da ≤ 256 piksellik işlem CPU ile: DMA2D kurma + kesme + uyanma bundan pahalı. SDRAM önbelleksiz olduğu için doğrudan yazılır.',
  'c.mask': 'Maske: atlas baytı 0 değilse piksel rengi yazılır (yalnız 0 / 255, sonuç yazılım çiziciyle piksel piksel aynı).',
  'l.dma': 'Büyük FILL / COPY DMA2D ile: yazmaçlar kurulur, task bitiş kesmesini bekler (bu sürede CPU başka task\'lara).',
  'd.r2m': 'DMA2D R2M (yazmaç → bellek): OCOLR rengiyle dikdörtgen doldurulur.',
  'd.m2m': 'DMA2D M2M (bellek → bellek): statik arka plandan (BG) arka tampona kopya; karenin en büyük işi tam ekran BG kopyası.',
  'd.wait': 'Bitiş kesmesi (öncelik 5) task\'a bildirim bırakır; 20 ms içinde gelmezse işlem durdurulur, kare atlanır.',
  'e.show': 'Bütün işlemler bitti: ltdc_show arka tamponun adresini katmana yazar.',
  'v.vbr': 'SRCR VBR: yeni adres bir sonraki dikey boşlukta (VSYNC, 59,3 Hz) yüklenir; o ana kadar ekran eski kareyi gösterir.',
  'v.poll': 'Task 1 ms uyur, sonra VBR bitine bakar: henüz yüklenmedi.',
  'v.ok': 'VBR 0: dikey boşlukta yeni adres yüklendi. Kare ekranda.',
  'e.swap': 'Ön ve arka tampon yer değiştirdi; kare sayıldı. Kare süresi = kurma + işlemler + VSYNC beklemesi.',
  'e.fmax': 'Yeni en uzun kare: frame_us_max (kartta HEALTH B ile PC\'ye gider).',
  'e.wait': 'Tur bitti: vTaskDelayUntil sonraki 33 ms sınırına kadar uyutur.'
};
const SPEEDS = { 0.02: 0.2, 0.05: 0.5, 0.2: 2, 1: 10 };    // hız → ms başına 100 µs'lik adım
let si = 0, sim = null, play = false, raf = 0, lastT = 0, acc = 0, rate = 0.5, buf = [], queue = [], logN = 0, lastFront = -1, drawnFrames = -1;
const code = CodeView(document.getElementById('cvCode'), CODE, CODE.blocks.map(b => b.id));
const vars = VarView(document.getElementById('cvVars'));
const cvT = document.getElementById('cvTl');
const cvF = document.getElementById('cvFront');
const cvB = document.getElementById('cvBack');
const bPlay = document.getElementById('bPlay');
const evLog = document.getElementById('evLog');
const chipBox = document.getElementById('scChips');
EKSCEN.SCEN.forEach((s, i) => {
  const b = el('button', 'chip', s.title);
  b.type = 'button';
  b.addEventListener('click', () => load(i));
  chipBox.appendChild(b);
});
const ms = us => (us / 1000).toFixed(1).replace('.', ',') + ' ms';
const sec = us => (us / 1e6).toFixed(3).replace('.', ',') + ' s';

function load(i) {
  stop();
  si = i; queue = []; logN = 0; lastFront = -1; drawnFrames = -1;
  sim = EKSCEN.make(i, { tr: (id, v) => { if (CODE.anchors[id] !== undefined) buf.push({ id: id, vars: v, t: sim ? sim.t : 0 }); } });
  Array.from(chipBox.children).forEach((c, j) => c.setAttribute('aria-pressed', j === i ? 'true' : 'false'));
  document.getElementById('scNote').textContent = sim.sc.note;
  evLog.textContent = '';
  code.clear(); code.show(0);
  vars.show('Oynat, Sonraki kare ya da Adım ile başlayın.', {});
  render(true);
}
function tick() { buf = []; sim.step(); return buf.length ? buf.slice() : null; }
function stop() { play = false; cancelAnimationFrame(raf); bPlay.textContent = 'Oynat'; }
function showNext() {
  const e = queue.shift();
  if (!e) return false;
  code.mark(e.id);
  vars.show(sec(e.t) + ' · ' + (STEP[e.id] || e.id) + (queue.length ? '  (' + queue.length + ' satır daha)' : ''), e.vars);
  return true;
}
function frame(t) {
  if (!play) return;
  const dt = Math.min(100, t - lastT);
  lastT = t; acc += dt * rate;
  let shown = null;
  while (acc >= 1 && !sim.done) { acc -= 1; const tr = tick(); if (tr) shown = tr; }
  if (shown) { code.clear(); code.trail(shown.map(e => e.id)); queue = shown.slice(); showNext(); queue = []; }
  render(false);
  if (sim.done) { stop(); vars.show('Senaryo bitti. Sıfırla ya da başka senaryo seçin.', {}); return; }
  raf = requestAnimationFrame(frame);
}
/* Sonraki kare: bir sonraki tampon çevrilmesine (e.swap) kadar */
function runToSwap() {
  stop();
  const seen = [];
  while (!sim.done) {
    const tr = tick();
    if (tr) seen.push(...tr);
    if (tr && tr.some(e => e.id === 'e.swap')) break;
  }
  code.clear(); code.trail(seen.map(e => e.id));
  queue = seen.filter(e => e.id !== 'l.cpu' && e.id !== 'c.mask').slice(-6);
  render(true); showNext();
}
/* Adım: kuyruktaki sonraki satır; kuyruk boşsa bir sonraki iz olayına kadar */
function stepOnce() {
  if (showNext()) return;
  stop();
  while (!sim.done) {
    const tr = tick();
    if (tr) { code.clear(); code.trail(tr.map(e => e.id)); queue = tr; render(true); showNext(); return; }
  }
  vars.show('Senaryonun sonuna kadar başka olay yok.', {});
}
bPlay.addEventListener('click', () => {
  if (play) { stop(); return; }
  if (sim.done) load(si);
  play = true; bPlay.textContent = 'Duraklat'; lastT = performance.now(); raf = requestAnimationFrame(frame);
});
document.getElementById('bStep').addEventListener('click', stepOnce);
document.getElementById('bNext').addEventListener('click', () => { queue = []; runToSwap(); });
document.getElementById('bReset').addEventListener('click', () => load(si));
document.getElementById('speed').addEventListener('change', e => { rate = SPEEDS[e.target.value] || 0.5; });

/* RGB565 tamponu kanvasa (480 × 272) */
function blit(cv, fb) {
  const g = cv.getContext('2d');
  if (cv.width !== 480) { cv.width = 480; cv.height = 272; }
  const img = g.createImageData(480, 272), d = img.data;
  for (let i = 0; i < fb.length; i++) {
    const v = fb[i], o = 4 * i;
    d[o] = ((v >> 11) & 31) * 255 / 31; d[o + 1] = ((v >> 5) & 63) * 255 / 63; d[o + 2] = (v & 31) * 255 / 31; d[o + 3] = 255;
  }
  g.putImageData(img, 0, 0);
}
let lastBackDraw = 0;
function render(force) {
  drawTimeline();
  if (force || sim.front !== lastFront || sim.frames !== drawnFrames) {
    blit(cvF, sim.fb[sim.front]);
    lastFront = sim.front; drawnFrames = sim.frames;
  }
  const now = performance.now();
  if (force || now - lastBackDraw > 120) { blit(cvB, sim.fb[sim.front ^ 1]); lastBackDraw = now; }
  document.getElementById('lblFront').textContent = 'Ön tampon FB' + sim.front + ' (LTDC okuyor)';
  document.getElementById('lblBack').textContent = 'Arka tampon FB' + (sim.front ^ 1) + (sim.state === 'run' ? ' (çiziliyor: işlem ' + sim.op + ' / ' + sim.ops + ')' :
    sim.state === 'wait' ? ' (çizildi, VSYNC bekleniyor)' : ' (bekliyor)');
  readouts();
}
const LANES = [['SAHNE (20 Hz)', 'arr'], ['display_task', 'task'], ['CPU işlemleri', 'cpu'], ['DMA2D', 'dma'], ['VSYNC bekleme', 'wait'], ['VSYNC (59,3 Hz)', 'vs']];
const COL = { build: '#9B88FF', show: '#E2B65C', mask: '#6FB8CC', small: '#88C9A8', fill: '#D88AAE', copy: '#E58A90', vsync: '#4A5368' };
function drawTimeline() {
  const W = Math.max(340, cvT.clientWidth || 340), H = 236;
  const { g } = fitCanvas(cvT, H);
  const win = 100000, t1 = Math.max(win, sim.t), t0 = t1 - win;
  const x0 = 112, x1 = W - 10, X = t => x0 + (x1 - x0) * (t - t0) / win, LH = 30, y0 = 18;
  g.fillStyle = '#070A12'; g.fillRect(0, 0, W, H);
  g.font = '11px JetBrains Mono, Consolas, monospace'; g.textBaseline = 'middle';
  LANES.forEach((l, k) => {
    const y = y0 + k * LH;
    g.fillStyle = 'rgba(166,177,196,.06)'; g.fillRect(x0, y, x1 - x0, LH - 6);
    g.fillStyle = '#A6B1C4'; g.textAlign = 'right'; g.fillText(l[0], x0 - 6, y + (LH - 6) / 2);
  });
  /* 33 ms sınırları */
  for (let t = Math.ceil(t0 / 33000) * 33000; t <= t1; t += 33000) {
    g.strokeStyle = 'rgba(226,182,92,.35)'; g.setLineDash([3, 3]);
    g.beginPath(); g.moveTo(X(t), y0 - 4); g.lineTo(X(t), y0 + LANES.length * LH - 4); g.stroke(); g.setLineDash([]);
  }
  const laneY = { task: 1, cpu: 2, dma: 3, wait: 4 };
  sim.seg.forEach(s => {
    if (s.b < t0 || s.a > t1) return;
    const k = laneY[s.lane], y = y0 + k * LH, xa = X(Math.max(s.a, t0)), xb = Math.max(xa + 1, X(Math.min(s.b, t1)));
    g.fillStyle = COL[s.kind] || '#6FB8CC'; g.fillRect(xa, y + 2, xb - xa, LH - 10);
  });
  sim.arr.forEach(a => {
    if (a.t < t0) return;
    const x = X(a.t), y = y0;
    g.fillStyle = a.ok ? '#9DBF7E' : '#E07A80'; g.fillRect(x - 1, y + 2, 3, LH - 10);
    g.fillStyle = '#E6EBF2'; g.textAlign = 'left'; g.fillText((a.ok ? '' : '✕ ') + a.seq, x + 4, y + (LH - 6) / 2);
  });
  sim.vs.forEach(v => {
    if (v < t0) return;
    const x = X(v), y = y0 + 5 * LH;
    g.fillStyle = '#E2B65C'; g.fillRect(x - 1, y + 2, 2, LH - 10);
  });
  g.fillStyle = '#E6EBF2'; g.textAlign = 'right'; g.fillText(sec(sim.t), x1, 8);
  g.textAlign = 'left'; g.fillStyle = '#7F8AA0'; g.fillText('son 100 ms · kesikli çizgi: 33 ms periyot', x0, 8);
}
function readouts() {
  const set = (id, v) => { document.getElementById(id).textContent = String(v); };
  set('roT', sec(sim.t));
  set('roK', sim.frames);
  set('roL', sim.frameLast ? ms(sim.frameLast) : '-');
  set('roM', sim.frameMax ? ms(sim.frameMax) : '-');
  set('roO', sim.ops);
  set('roC', sim.cpuOps + ' / ' + sim.dmaOps);
  set('roS', sim.scenes + (sim.pairMiss ? ' (eksik ' + sim.pairMiss + ')' : ''));
  set('roR', sim.redraw);
  for (; logN < sim.log.length; logN++) {
    const l = sim.log[logN], li = el('li', l.cls);
    li.innerHTML = '<b>' + sec(l.t) + '</b> ';
    li.appendChild(document.createTextNode(l.txt));
    evLog.appendChild(li);
  }
  evLog.scrollTop = evLog.scrollHeight;
}
window.addEventListener('resize', () => render(false));
load(0);
})();
