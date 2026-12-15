/* A-11 / A-12 / A-13 sayfası: robot inancı laboratuvarı. Model a11_inanc/scen.js, kararlar belief.js (C ile aynı).
   Çizim: kaynak şeridi (63 kaynak, duruma ve sahibine göre), robot tablosu, olaylar, kod. */
(function () {
'use strict';
const { el, CodeView, VarView, fitCanvas } = ALGO;
const D = DEPOT;
ALGO.reveal();

const STEP = {
  'b.old': 'robot_seq eski ya da aynı: SENSOR atıldı (eski bilgi yenisini geçersizleştiremez).',
  'b.unknown': 'SENSOR yaşı 400 ms\'yi geçti: robot UNKNOWN. Kaynakları UNCERTAIN olur (sahibi kalır, iş robotta kalır); planlayıcı başkası için geçmez, yeni GRANT yok.',
  'b.recover': 'Dönen SENSOR inançla tutarlı (bulunduğu kaynak ya da GRANT\'ında kalan kaynak): bulunduğu yer ve GRANT\'ı eski durumuna, kesintide çıktığı kaynaklar boşaltılır.',
  'b.quar': 'Dönen SENSOR inançla çelişiyor: karantina. Kaynaklar UNCERTAIN kalır; ctrl SYNC_REQ(VALIDATE_FAIL) ister.',
  's.stop': 'STOP: kuşak sayacı arttı, hedef robotlar durduruldu (yeni şerit / kavşak izni yok; rezervasyonlar bırakılmaz).',
  's.resend': 'Robotun SENSOR\'ü beklenen STOP kuşağını henüz göstermiyor: 100 ms sonra STOP yeniden (aynı kuşak, idempotent).',
  'c.badid': 'Parça senkron yokken ya da eski sync_id ile geldi: reddedilir (NACK BAD_STATE).',
  'c.mismatch': 'END toplamları staging ile tutmadı: bir parça kaybolmuş. Hiçbir şey uygulanmaz, yeni sync_id ile baştan.',
  'c.end': 'END toplamları tuttu: staging uygulanabilir.',
  'c.invalid': 'Kayıttaki konum geçersiz (tür / kaynak / yön tutmuyor) ya da robot iki kez bildirilmiş: karantina.',
  'c.audit': 'Denetim: robot inançla çelişiyor. Karantina; eski kaynakları UNCERTAIN, bildirdiği yer boşsa oraya konur (eski GRANT düşer), başkasınınsa ihlal (ctrl SAFE, ardından tam senkron RECOVERY, H-102).',
  'c.clash': 'Tam senkron: aynı kaynakta iki robot. Hangisinin doğru olduğu bilinemez: ikisi de karantina, kaynak UNCERTAIN.',
  'c.done': 'Senkron uygulandı. Tam senkronda önceki oturumun GRANT kuşakları sıfırlandı, staging\'de olmayan robotlar UNKNOWN; SENSOR sıraları yeniden başlar (yeni PC 0\'dan sayar).'
};
const RCOL = [null, '#6FB8CC', '#D88AAE', '#E2B65C', '#A398DC', '#74C2A4', '#9DBF7E', '#C9A27A', '#8FA8C9'];
const RBC = ['', 'lv1', 'lv2'];

let si = 0, sim = null, play = false, raf = 0, lastT = 0, acc = 0, speed = 1, buf = [], queue = [], logN = 0;
const code = CodeView(document.getElementById('cvCode'), CODE, CODE.blocks.map(b => b.id));
const vars = VarView(document.getElementById('cvVars'));
const cv = document.getElementById('cvRes');
const bPlay = document.getElementById('bPlay');
const evLog = document.getElementById('evLog');
const chipBox = document.getElementById('scChips');
BFSCEN.SCEN.forEach((s, i) => {
  const b = el('button', 'chip', s.title);
  b.type = 'button';
  b.addEventListener('click', () => load(i));
  chipBox.appendChild(b);
});
const sec = ms => (ms / 1000).toFixed(2).replace('.', ',') + ' s';

function load(i) {
  stop();
  si = i; queue = []; logN = 0;
  sim = BFSCEN.make(i, { tr: (id, v) => { if (CODE.anchors[id] !== undefined) buf.push({ id: id, vars: v, t: sim ? sim.t : 0 }); } });
  Array.from(chipBox.children).forEach((c, j) => c.setAttribute('aria-pressed', j === i ? 'true' : 'false'));
  document.getElementById('scNote').textContent = sim.sc.note;
  evLog.textContent = '';
  code.clear(); code.show(sim.sc.events.some(e => e.ops.some(o => o[0] === 'B')) ? 6 : 0);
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

function render() { drawRes(); table(); logs(); }
/* 63 kaynak: kutular/yuvalar (0-20), sonra her kenarın a→b, b→a, güvenlik şeridi. Renk sahibin; RESERVED kesikli,
   UNCERTAIN amber taralı, engelli kenar kırmızı çizgi. */
function drawRes() {
  const W = Math.max(340, cv.clientWidth || 340), cols = W < 560 ? 11 : 21, cw = (W - 12) / cols, ch = 34, rows = Math.ceil(63 / cols);
  const { g } = fitCanvas(cv, rows * (ch + 6) + 10);
  g.fillStyle = '#070A12'; g.fillRect(0, 0, W, rows * (ch + 6) + 10);
  g.font = '10px JetBrains Mono, Consolas, monospace'; g.textAlign = 'center'; g.textBaseline = 'middle';
  const w = sim.w;
  for (let x = 0; x < 63; x++) {
    const c = x % cols, r = Math.floor(x / cols), px = 6 + c * cw, py = 6 + r * (ch + 6), st = w.rs[x], own = w.ro[x];
    g.fillStyle = '#121A2B'; g.fillRect(px + 1, py, cw - 2, ch);
    if (st === 2) { g.fillStyle = RCOL[own] || '#56627A'; g.fillRect(px + 1, py, cw - 2, ch); }
    if (st === 1) { g.strokeStyle = RCOL[own] || '#56627A'; g.setLineDash([3, 2]); g.lineWidth = 2; g.strokeRect(px + 2, py + 1, cw - 4, ch - 2); g.setLineDash([]); g.lineWidth = 1; }
    if (st === 3) {
      g.fillStyle = 'rgba(226,182,92,.35)'; g.fillRect(px + 1, py, cw - 2, ch);
      g.strokeStyle = '#E2B65C'; for (let k = -ch; k < cw; k += 6) { g.beginPath(); g.moveTo(px + k, py + ch); g.lineTo(px + k + ch, py); g.stroke(); }
    }
    if (x >= 21 && (x - 21) % 3 !== 2 && w.edge_obs[Math.floor((x - 21) / 3)]) { g.strokeStyle = '#E07A80'; g.lineWidth = 2; g.strokeRect(px + 1, py, cw - 2, ch); g.lineWidth = 1; }
    const name = D.res_name(x).replace('güvenlik ', 'g ').replace('Z1 ', '').replace('Z2 ', '');
    g.fillStyle = st === 2 ? '#0B0F1A' : '#A6B1C4';
    g.fillText(name.length > 7 ? name.slice(0, 7) : name, px + cw / 2, py + ch / 2 - (own ? 6 : 0));
    if (own) g.fillText(RSV.rn(own), px + cw / 2, py + ch / 2 + 8);
  }
}
function table() {
  const tb = document.getElementById('rbTab');
  tb.textContent = '';
  for (let r = 1; r <= 8; r++) {
    const B = sim.b.rb[r], R = sim.w.robot[r], tr = el('tr');
    const age = B.seen ? (sim.t - B.last_ms) + ' ms' : '-';
    const own = []; for (let x = 0; x < 63; x++) if (sim.w.ro[x] === r) own.push(D.res_name(x) + (sim.w.rs[x] === 3 ? '?' : (sim.w.rs[x] === 1 ? '·' : '')));
    [RSV.rn(r), BLF.RBN[B.state], age, D.res_name(RSV.world_pose_res(sim.w, r)), B.stopped ? 'STOP ' + B.stop_gen + ' (görülen ' + B.stop_gen_seen + ')' : '-', own.join(', ') || '-']
      .forEach((v, k) => { const td = el('td', k === 1 ? RBC[B.state] : '', String(v)); tr.appendChild(td); });
    tb.appendChild(tr);
  }
  document.getElementById('roT').textContent = sec(sim.t);
  document.getElementById('roU').textContent = String(sim.b.unknown_events);
  document.getElementById('roR').textContent = String(sim.b.recovered);
  document.getElementById('roQ').textContent = String(sim.b.quarantines);
}
function logs() {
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
