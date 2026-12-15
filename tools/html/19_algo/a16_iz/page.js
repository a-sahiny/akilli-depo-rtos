/* A-16 / A-17 sayfası: iz halkası ve gecikme eşleme laboratuvarı. Model a16_iz/scen.js, kararlar traceq.js (C ile aynı). */
(function () {
'use strict';
const { el, CodeView, VarView, fitCanvas } = ALGO;
ALGO.reveal();

const STEP = {
  't.take': 'tx turu: halkadan en çok 7 kayıt kopyalandı (kritik bölgede), TRACE çerçevesine yazılacak; gönderilen sayacı arttı.',
  't.lost': 'Halka dolu (512): yeni kayıt yazıldı, en eskisi aktarılmadan ezildi ve sayıldı. Bellek büyümez.',
  'g.match': 'Çerçevenin son baytının sırası damgalarla eşlendi: toplamı ≥ son bayt olan ilk damga o baytı getiren boşaltmadır; önceki damgalar atıldı, bu damga kalır (aynı boşaltmadaki sonraki çerçeveler de kullanır).',
  'g.invalid': 'Damga yok (rx_ts_q düşmüş): bu çerçevenin gecikmesi geçersiz sayılır (lat_invalid).'
};
let si = 0, sim = null, play = false, raf = 0, lastT = 0, acc = 0, speed = 1, buf = [], queue = [], logN = 0;
const code = CodeView(document.getElementById('cvCode'), CODE, CODE.blocks.map(b => b.id));
const vars = VarView(document.getElementById('cvVars'));
const cv = document.getElementById('cvTr');
const bPlay = document.getElementById('bPlay');
const evLog = document.getElementById('evLog');
const chipBox = document.getElementById('scChips');
TRSCEN.SCEN.forEach((s, i) => {
  const b = el('button', 'chip', s.title);
  b.type = 'button';
  b.addEventListener('click', () => load(i));
  chipBox.appendChild(b);
});
const sec = ms => (ms / 1000).toFixed(2).replace('.', ',') + ' s';

function load(i) {
  stop();
  si = i; queue = []; logN = 0;
  sim = TRSCEN.make(i, { tr: (id, v) => { if (CODE.anchors[id] !== undefined) buf.push({ id: id, vars: v, t: sim ? sim.t : 0 }); } });
  Array.from(chipBox.children).forEach((c, j) => c.setAttribute('aria-pressed', j === i ? 'true' : 'false'));
  document.getElementById('scNote').textContent = sim.sc.note;
  evLog.textContent = '';
  code.clear(); code.show(sim.sc.lat ? 3 : 0);
  vars.show('Oynat, Sonraki karar ya da Adım ile başlayın.', {});
  render();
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
  lastT = t; acc += dt * speed;
  let shown = null;
  while (acc >= 1 && !sim.done) { acc -= 1; const tr = tick(); if (tr) shown = tr; }
  if (shown) { code.clear(); code.trail(shown.map(e => e.id)); queue = shown.slice(); showNext(); queue = []; }
  render();
  if (sim.done) { stop(); vars.show('Senaryo bitti. Sıfırla ya da başka senaryo seçin.', {}); return; }
  raf = requestAnimationFrame(frame);
}
/* Sonraki karar: ezilme, eşleme ya da (çok sık olduğu için) her 10. alma */
let takes = 0;
function runTo() {
  stop();
  while (!sim.done) {
    const tr = tick();
    if (tr && tr.some(e => e.id !== 't.take' || (++takes % 10) === 0)) { code.clear(); code.trail(tr.map(e => e.id)); queue = tr; render(); showNext(); return; }
  }
  render(); vars.show('Senaryonun sonuna kadar başka karar yok.', {});
}
bPlay.addEventListener('click', () => {
  if (play) { stop(); return; }
  if (sim.done) load(si);
  play = true; bPlay.textContent = 'Duraklat'; lastT = performance.now(); raf = requestAnimationFrame(frame);
});
document.getElementById('bStep').addEventListener('click', () => { if (!showNext()) runTo(); });
document.getElementById('bNext').addEventListener('click', () => { queue = []; runTo(); });
document.getElementById('bReset').addEventListener('click', () => load(si));
document.getElementById('speed').addEventListener('change', e => { speed = parseFloat(e.target.value); });

function render() { if (sim.sc.lat) drawLat(); else drawTrace(); readouts(); }
function drawTrace() {
  const W = Math.max(340, cv.clientWidth || 340), H = 260;
  const { g } = fitCanvas(cv, H);
  const x0 = 46, x1 = W - 12, y0 = 16, y1 = H - 28, dur = sim.sc.dur;
  const X = t => x0 + (x1 - x0) * t / dur, Y = v => y1 - (y1 - y0) * Math.min(v, 700) / 700;
  g.fillStyle = '#070A12'; g.fillRect(0, 0, W, H);
  g.font = '11px JetBrains Mono, Consolas, monospace'; g.textBaseline = 'middle';
  if (sim.sc.stall) { g.fillStyle = 'rgba(224,122,128,.14)'; g.fillRect(X(sim.sc.stall[0]), y0, X(sim.sc.stall[1]) - X(sim.sc.stall[0]), y1 - y0); }
  [0, 100, 200, 300, 400, 512, 600].forEach(v => {
    g.strokeStyle = v === 512 ? 'rgba(224,122,128,.8)' : 'rgba(166,177,196,.12)'; if (v === 512) g.setLineDash([4, 3]);
    g.beginPath(); g.moveTo(x0, Y(v)); g.lineTo(x1, Y(v)); g.stroke(); g.setLineDash([]);
    g.fillStyle = '#7F8AA0'; g.textAlign = 'right'; g.fillText(String(v), x0 - 6, Y(v));
  });
  for (let s = 0; s <= dur; s += 1000) { g.fillStyle = '#7F8AA0'; g.textAlign = 'center'; g.fillText((s / 1000) + ' s', X(s), H - 12); }
  const line = (key, col, w) => { g.strokeStyle = col; g.lineWidth = w; g.beginPath(); sim.hist.forEach((h, k) => { const x = X(h.t), y = Y(h[key]); if (k) g.lineTo(x, y); else g.moveTo(x, y); }); g.stroke(); g.lineWidth = 1; };
  line('pend', '#6FB8CC', 2);
  line('lost', '#E07A80', 2);
  g.textAlign = 'left'; g.fillStyle = '#6FB8CC'; g.fillText('bekleyen', x0 + 6, y0 + 4); g.fillStyle = '#E07A80'; g.fillText('ezilen (toplam)', x0 + 86, y0 + 4);
  g.fillStyle = '#E2B65C'; g.fillText('512 sınır', x1 - 70, Y(512) - 8);
}
function drawLat() {
  const W = Math.max(340, cv.clientWidth || 340), H = 260;
  const { g } = fitCanvas(cv, H);
  g.fillStyle = '#070A12'; g.fillRect(0, 0, W, H);
  g.font = '11px JetBrains Mono, Consolas, monospace'; g.textBaseline = 'middle'; g.textAlign = 'left';
  /* son paket: baytlar (çerçeveler) ve damgalar */
  const tmax = sim.frames.length ? sim.frames[sim.frames.length - 1].t : -1;
  const last = sim.frames.filter(f => f.t === tmax);           // son paketin çerçeveleri
  const x0 = 20, x1 = W - 20;
  if (last.length) {
    const L0 = last[0].L - 23, L1 = last[last.length - 1].L, X = L => x0 + (x1 - x0) * (L - L0) / Math.max(1, L1 - L0);
    let prev = L0;
    last.forEach((f, k) => {
      g.fillStyle = f.name === 'JOB' || f.name === 'STOP_REQ' ? '#4A3A1E' : '#253247';
      g.fillRect(X(prev) + 1, 40, X(f.L) - X(prev) - 2, 30);
      g.fillStyle = '#E6EBF2'; g.fillText(f.name.replace('SENSOR ', 'S'), X(prev) + 4, 55);
      g.fillStyle = '#7F8AA0'; g.fillText(String(f.L), X(f.L) - 20, 82);
      prev = f.L;
    });
    g.fillStyle = '#A6B1C4'; g.fillText('son paket: çerçeveler ve son baytlarının akıştaki sırası (L)', x0, 22);
    g.fillStyle = '#E2B65C'; g.fillText('IDLE damgası: toplam ' + L1 + ' bayt @ ' + last[last.length - 1].t_rx + ' µs  →  hepsi bu damgayla eşlendi', x0, 104);
  }
  /* gecikme örnekleri */
  const ys = 130, hs = 110, d = sim.lats;
  g.fillStyle = '#A6B1C4'; g.fillText('karar gecikmesi örnekleri d = t_karar − t_rx (µs, model)', x0, ys);
  d.forEach((s, k) => {
    const x = x0 + 10 + k * 34, h = (hs - 30) * Math.min(s.d, 300) / 300;
    g.fillStyle = s.kind === 2 ? '#E07A80' : '#6FB8CC';
    g.fillRect(x, ys + hs - h, 24, h);
    g.fillStyle = '#E6EBF2'; g.fillText(String(s.d), x, ys + hs - h - 8);
  });
}
function readouts() {
  const set = (id, v) => { document.getElementById(id).textContent = String(v); };
  const r = sim.ring;
  set('roT', sec(sim.t));
  set('roW', r.head); set('roS', r.sent); set('roL', r.lost); set('roP', r.head - r.tail);
  set('roI', r.head === r.sent + r.lost + (r.head - r.tail) ? 'tutuyor' : 'BOZUK');
  for (; logN < sim.log.length; logN++) {
    const l = sim.log[logN], li = el('li', l.cls);
    li.innerHTML = '<b>' + sec(l.t) + '</b> ';
    li.appendChild(document.createTextNode(l.txt));
    evLog.appendChild(li);
  }
  evLog.scrollTop = evLog.scrollHeight;
}
window.addEventListener('resize', render);
load(0);
})();
