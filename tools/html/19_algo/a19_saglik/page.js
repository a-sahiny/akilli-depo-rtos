/* A-19 / A-14 sayfası: zaman çizelgesi laboratuvarı. Model a19_saglik/scen.js, kararlar health.js (C ile aynı).
   Çizim: mod ve PC şeritleri, IWDG (son beslemeden geçen süre), her task için kalp atışı ve ilerleme yaşı. */
(function () {
'use strict';
const { el, CodeView, VarView, fitCanvas } = ALGO;
ALGO.reveal();

const STEP = {
  'h.req': 'Kalp atışı ya da ilerleme yaşı sınırı aştı: toparlanma istendi. Baz done yazıldı; onaydan sonra bundan farklı done görülmeli (sahte kalp atışı yetmez). Besleme bu turdan itibaren yok.',
  'h.wait': 'Toparlanma penceresi sürüyor: onay ya da yeni iş henüz yok. Besleme yapılmaz (IWDG geri sayıyor).',
  'h.ok': 'Onay geldi, istekten sonra yeni iş görüldü, yaşlar taze: NORMAL, besleme sürer.',
  'h.window': 'Pencere (500 ms) doldu: task FAULT. Kritikse besleme biter; bozulabilir / isteğe bağlıysa bayrak.',
  'h.budget': 'Toparlanma bütçesi (açılıştan beri 2) bitti: doğrudan FAULT.',
  'h.comb': 'Birleştirme: kritik task REQUEST / WAIT / STOP ise besleme yok; bozulabilir / isteğe bağlı STOP yalnız bayrak.',
  'l.safe': 'Ctrl: TX birikmesi (> 300 ms) ya da PC sessizliği (> 500 ms): READY → SAFE, yeni GRANT yok.',
  'l.stable': 'Neden kalktı: SAFE\'ten çıkmadan önce 200 ms kararlılık sayılıyor.',
  'l.sync': 'Kararlı: SYNC_REQ(LINK), dünya yeniden uzlaştırılır. S12: kısa kesintide de (PC fail-safe\'e girmiş, GRANT kaybolmuş olabilir); eski GRANT\'lar kendiliğinden sürmez.'
};
const MODEC = { READY: '#74C2A4', SAFE: '#E2B65C', SYNC: '#6FB8CC', FAULT: '#E07A80', RESET: '#4A5878' };
const TC = ['#6FB8CC', '#A398DC', '#E2B65C', '#74C2A4', '#D88AAE'];

let si = 0, sim = null, play = false, raf = 0, lastT = 0, acc = 0, speed = 1, buf = [], queue = [], logN = 0;
const code = CodeView(document.getElementById('cvCode'), CODE, CODE.blocks.map(b => b.id));
const vars = VarView(document.getElementById('cvVars'));
const cv = document.getElementById('cvTl');
const bPlay = document.getElementById('bPlay');
const evLog = document.getElementById('evLog');
const chipBox = document.getElementById('scChips');
HPSCEN.SCEN.forEach((s, i) => {
  const b = el('button', 'chip', s.title);
  b.type = 'button';
  b.addEventListener('click', () => load(i));
  chipBox.appendChild(b);
});
const sec = ms => (ms / 1000).toFixed(2).replace('.', ',') + ' s';

function load(i) {
  stop();
  si = i;
  queue = [];
  logN = 0;
  sim = HPSCEN.make(i, { tr: (id, v) => { if (CODE.anchors[id] !== undefined) buf.push({ id: id, vars: v, t: sim ? sim.t : 0 }); } });
  Array.from(chipBox.children).forEach((c, j) => c.setAttribute('aria-pressed', j === i ? 'true' : 'false'));
  document.getElementById('scNote').textContent = sim.sc.note;
  evLog.textContent = '';
  code.clear();
  code.show(0);
  vars.show('Oynat, Sonraki karar ya da Adım ile başlayın.', {});
  render();
}
function tick() { buf = []; sim.step(); return buf.length ? buf.slice() : null; }
function stop() { play = false; cancelAnimationFrame(raf); bPlay.textContent = 'Oynat'; }
function showNext() {
  const e = queue.shift();
  if (!e) return false;
  code.mark(e.id);
  vars.show(sec(e.t) + ' · ' + (STEP[e.id] || e.id) + (queue.length ? '  (bu turda ' + queue.length + ' satır daha)' : ''), e.vars);
  return true;
}
function frame(t) {
  if (!play) return;
  const dt = Math.min(100, t - lastT);
  lastT = t;
  acc += dt * speed;
  let shown = null;
  while (acc >= 10 && !sim.done) { acc -= 10; const tr = tick(); if (tr) shown = tr; }
  if (shown) { code.clear(); code.trail(shown.map(e => e.id)); queue = shown.slice(); showNext(); queue = []; }
  render();
  if (sim.done) { stop(); vars.show('Senaryo bitti. Sıfırla ya da başka senaryo seçin.', {}); return; }
  raf = requestAnimationFrame(frame);
}
function runTo() {
  stop();
  while (!sim.done) {
    const tr = tick();
    if (tr) { code.clear(); code.trail(tr.map(e => e.id)); queue = tr; render(); showNext(); return; }
  }
  render();
  vars.show('Senaryonun sonuna kadar başka karar yok.', {});
}
bPlay.addEventListener('click', () => {
  if (play) { stop(); return; }
  if (sim.done) load(si);
  play = true;
  bPlay.textContent = 'Duraklat';
  lastT = performance.now();
  raf = requestAnimationFrame(frame);
});
document.getElementById('bStep').addEventListener('click', () => { if (!showNext()) runTo(); });
document.getElementById('bNext').addEventListener('click', () => { queue = []; runTo(); });
document.getElementById('bReset').addEventListener('click', () => load(si));
document.getElementById('speed').addEventListener('change', e => { speed = parseFloat(e.target.value); });

function render() { draw(); readouts(); }
/* Zaman çizelgesi: x = zaman (senaryo süresi), şeritler yukarıdan aşağı. */
function draw() {
  const W = Math.max(340, cv.clientWidth || 340), lanes = 8, LH = 44, top = 18;
  const { g } = fitCanvas(cv, top + LH * lanes + 22);
  const dur = sim.sc.dur, x0 = 84, x1 = W - 10, X = t => x0 + (x1 - x0) * t / dur;
  g.fillStyle = '#070A12'; g.fillRect(0, 0, W, top + LH * lanes + 22);
  g.font = '11px JetBrains Mono, Consolas, monospace'; g.textBaseline = 'middle';
  for (let s = 0; s <= dur; s += 1000) {                      // saniye çizgileri
    g.strokeStyle = 'rgba(166,177,196,.12)'; g.beginPath(); g.moveTo(X(s), top); g.lineTo(X(s), top + LH * lanes); g.stroke();
    g.fillStyle = '#7F8AA0'; g.textAlign = 'center'; g.fillText((s / 1000) + ' s', X(s), top + LH * lanes + 11);
  }
  const H = sim.hist, label = (y, txt, c) => { g.fillStyle = c || '#A6B1C4'; g.textAlign = 'left'; g.fillText(txt, 6, y); };
  /* 0: mod, 1: PC */
  label(top + LH * 0.5, 'ctrl modu');
  label(top + LH * 1.5, 'PC');
  H.forEach((h, k) => {
    const xa = X(h.t - 10), xb = X(h.t);
    g.fillStyle = MODEC[h.mode] || '#4A5878'; g.fillRect(xa, top + 10, xb - xa + 0.6, LH - 20);
    g.fillStyle = h.pc ? '#E07A80' : '#2E3A55'; g.fillRect(xa, top + LH + 14, xb - xa + 0.6, LH - 28);
  });
  /* 2: IWDG */
  const yW = top + LH * 2, sc = v => yW + LH - 6 - (LH - 12) * Math.min(v, 4000) / 4000;
  label(yW + LH / 2, 'IWDG');
  [[1362, '#E07A80'], [2000, '#E2B65C'], [3765, '#7F8AA0']].forEach(([v, c]) => { g.strokeStyle = c; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(x0, sc(v)); g.lineTo(x1, sc(v)); g.stroke(); g.setLineDash([]); });
  g.strokeStyle = '#E6EBF2'; g.beginPath(); H.forEach((h, k) => { const x = X(h.t), y = sc(h.wd); if (k) g.lineTo(x, y); else g.moveTo(x, y); }); g.stroke();
  /* 3..7: task'lar: kalp atışı (ince) ve ilerleme (kalın) yaşı, 0..1000 ms ölçek; sınır 600 */
  HPSCEN.TASKS.forEach((n, i) => {
    const y0 = top + LH * (3 + i), lim = i === 2 ? 5000 : 600, full = i === 2 ? 6000 : 1000;
    const sy = v => y0 + LH - 6 - (LH - 12) * Math.min(v, full) / full;
    label(y0 + LH / 2, n, TC[i]);
    g.strokeStyle = 'rgba(224,122,128,.7)'; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(x0, sy(lim)); g.lineTo(x1, sy(lim)); g.stroke(); g.setLineDash([]);
    H.forEach((h, k) => {                                     // durum arka planı: toparlanıyor amber, FAULT kırmızı
      if (h.st[i] === 0 && !(h.deg & (1 << i))) return;
      g.fillStyle = (h.st[i] === 2 || (h.deg & (1 << i))) ? 'rgba(224,122,128,.22)' : 'rgba(226,182,92,.22)';
      g.fillRect(X(h.t - 10), y0 + 4, X(h.t) - X(h.t - 10) + 0.6, LH - 8);
    });
    [['hb', 1, 0.55], ['pg', 2, 1]].forEach(([key, lw, al]) => {
      g.strokeStyle = TC[i]; g.globalAlpha = al; g.lineWidth = lw;
      g.beginPath(); H.forEach((h, k) => { const x = X(h.t), y = sy(h[key][i]); if (k) g.lineTo(x, y); else g.moveTo(x, y); }); g.stroke();
      g.globalAlpha = 1; g.lineWidth = 1;
    });
  });
  g.strokeStyle = '#E6EBF2'; g.beginPath(); g.moveTo(X(sim.t), top); g.lineTo(X(sim.t), top + LH * lanes); g.stroke();
}
function readouts() {
  const set = (id, v, cls) => { const e = document.getElementById(id); e.textContent = String(v); e.className = cls || ''; };
  set('roT', sec(sim.t));
  set('roM', sim.mode, sim.mode === 'READY' ? '' : (sim.mode === 'SAFE' || sim.mode === 'SYNC' ? 'lv1' : 'lv2'));
  set('roW', (sim.reset >= 0 ? 'reset' : (sim.t - sim.lastFeed) + ' ms'), sim.t - sim.lastFeed > 300 && sim.reset < 0 ? 'lv1' : '');
  set('roF', sim.feeds);
  set('roD', sim.degraded ? ((sim.degraded & 8) ? 'imu_lost ' : '') + ((sim.degraded & 16) ? 'display_lost' : '') : '-', sim.degraded ? 'lv1' : '');
  for (; logN < sim.log.length; logN++) {
    const l = sim.log[logN];
    const li = el('li', l.cls);
    li.innerHTML = '<b>' + sec(l.t) + '</b> ';
    li.appendChild(document.createTextNode(l.txt));
    evLog.appendChild(li);
  }
  evLog.scrollTop = evLog.scrollHeight;
}
window.addEventListener('resize', render);
load(0);
})();
