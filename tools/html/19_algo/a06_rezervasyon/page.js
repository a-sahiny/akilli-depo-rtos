/* A-06 / A-07 sayfası: rezervasyon laboratuvarı. Hareketi phys.js, kararları rsv.js (= reserve.c + world.c) verir;
   bu dosya çizer, oynatır ve her kararın iz satırlarını kod görünümünde gösterir. */
(function () {
'use strict';
const { el, CodeView, VarView, fitCanvas } = ALGO;
const D = DEPOT;
ALGO.reveal();

const STEP_TXT = {
  'r.line': 'Robot şeritte, durma çizgisinde: önce karar kutusu D, sonra zincir (D\'den çıkış şeridi).',
  'r.none': 'Gidecek yer yok: istenecek kaynak yok.',
  'r.noroute': 'Robotun rotası yok (yolsuz): kavşağa girmez, şeridin durma çizgisinde bekler; A-09 2 s sonra karar verir.',
  'r.slot': 'Robot yuvada: önce bağlantının kavşağı M, sonra M\'den çıkış.',
  'r.box': 'Robot istasyon kutusunda: kutu zaten onun, yalnız çıkış şeridi istenir.',
  'r.chain': 'Çıkış dar geçit: dar bölge bitene kadar kutu ve sonraki çıkış da kümeye girer (önleme).',
  'r.closed': 'Kümedeki kaynak kapalı (L2) ve robot bölgenin içinde değil: CLOSED.',
  'r.blocked': 'Kümedeki şeritte engel var (görevli YR\'nin görev şeridi değil): BLOCKED.',
  'r.busy': 'Kümedeki kaynak başka robotta: BUSY. Hiçbir parça ayrılmaz (ya hepsi ya hiçbiri).',
  'r.ok': 'Kümenin hepsi alınabilir.',
  'r.commit': 'GRANT kuyruğa girdi: kaynaklar RESERVED, grant_gen bir arttı.',
  'r.txfull': 'TX kuyruğu dolu: GRANT gönderilemedi, rezervasyon da yapılmadı (100 ms sonra yeniden).',
  'r.drop': 'Girilmemiş (RESERVED) kaynaklar bırakıldı.',
  'r.service': 'Servis koridorunda güvenlik şeridine yalnız görevli YR\'ye yol verirken çekilinir.',
  'r.safety': 'Güvenlik şeridi izni: robot koridor araç şeridinde, güvenlik şeridi boş mu.',
  'w.old': 'Bu event_seq daha önce uygulandı: tekrar uygulanmaz (PC yeniden gönderse de).',
  'w.slot': 'ENTER_LANE (yuvaya): robot yuvada, kaynak OCCUPIED.',
  'w.lane': 'ENTER_LANE: robot şeritte; karar düğümü artık şeridin vardığı kutu, rota bir düğüm ilerledi.',
  'w.node': 'ENTER_NODE: robot kutuda, kaynak OCCUPIED.',
  'w.safe': 'ENTER_SAFETY: robot güvenlik şeridinde; araç şeridini ardından RELEASE eder.',
  'w.viol': 'Kural dışı giriş: GRANT yok ya da konum tutmuyor. Dünya değişmez, ihlal sayılır (üründe SAFE + STOP ALL, ardından tam senkron ve READY, H-102).',
  'w.rel': 'RELEASE: robot kaynaktan çıktı, kaynak FREE.',
  'w.inv': 'Değişmez denetimi ihlal buldu (SENSOR konumu ile dünya uyuşmuyor).',
  'pl.obs': 'Planlayıcı: engelli kenar kullanılmaz.',
  'pl.done': 'Planlayıcı (A-08) rotayı buldu.'
};

const COL = { bg: '#070A12', lane: '#2E3A55', safe: '#3A4866', box: '#1A2438', boxL: '#4A5878', txt: '#A6B1C4', rack: '#1B2840',
              item: '#E2B65C', dmg: '#E07A80', zone: 'rgba(224,122,128,.18)' };
const RCOL = [null, '#6FB8CC', '#D88AAE', '#E2B65C', '#A398DC', '#74C2A4', '#9DBF7E', '#C9A27A', '#8FA8C9'];

let sim = null, si = 0, play = false, raf = 0, lastT = 0, acc = 0, speed = 1, buf = [], shown = null, queue = [], logN = 0;
const code = CodeView(document.getElementById('cvCode'), CODE, CODE.blocks.map(b => b.id));
const vars = VarView(document.getElementById('cvVars'));
const cv = document.getElementById('cvMap');
const bPlay = document.getElementById('bPlay');
const evLog = document.getElementById('evLog');
const chipBox = document.getElementById('scChips');
RSSCEN.SCEN.forEach((sc, i) => {
  const b = el('button', 'chip', sc.title);
  b.type = 'button';
  b.addEventListener('click', () => load(i));
  chipBox.appendChild(b);
});
const sec = s => s.toFixed(1).replace('.', ',') + ' s';

function load(i) {
  stop();
  si = i;
  buf = [];
  queue = [];
  shown = null;
  logN = 0;
  sim = RSSCEN.build(PHYS, i, { tr: (id, v) => buf.push({ id: id, vars: v, t: sim ? sim.t : 0 }) });
  Array.from(chipBox.children).forEach((c, j) => c.setAttribute('aria-pressed', j === i ? 'true' : 'false'));
  document.getElementById('scNote').textContent = sim.sc.note;
  evLog.textContent = '';
  code.clear();
  code.show(0);
  vars.show('Oynat, Sonraki karar ya da Adım ile başlayın.', {});
  render();
}

function tick() {
  buf = [];
  sim.step();
  return buf.length ? buf.slice() : null;
}
function showTrail(tr) {
  code.clear();
  code.trail(tr.map(e => e.id));
  const last = tr[tr.length - 1];
  code.mark(last.id);
  vars.show(sec(last.t) + ' · ' + (STEP_TXT[last.id] || last.id), last.vars);
}
function frame(t) {
  if (!play) return;
  const dt = Math.min(100, t - lastT);
  lastT = t;
  acc += dt * speed;
  while (acc >= PHYS.DT * 1000 && !sim.done) {
    acc -= PHYS.DT * 1000;
    const tr = tick();
    if (tr) shown = tr;
  }
  if (shown) showTrail(shown);
  render();
  if (sim.done) { stop(); vars.show('Senaryo bitti (' + sec(sim.t) + '). Sıfırla ya da başka senaryo seçin.', {}); return; }
  raf = requestAnimationFrame(frame);
}
function stop() {
  play = false;
  cancelAnimationFrame(raf);
  bPlay.textContent = 'Oynat';
}
function showNext() {
  const e = queue.shift();
  if (!e) return;
  code.mark(e.id);
  vars.show(sec(e.t) + ' · ' + (STEP_TXT[e.id] || e.id) + (queue.length ? '  (bu kararda ' + queue.length + ' satır daha)' : ''), e.vars);
}
/* Bir sonraki karar izine kadar ilerler (wantGrant: yalnız GRANT / bekleme / ihlal içeren). */
function runTo(wantGrant) {
  stop();
  queue = [];
  while (!sim.done) {
    const tr = tick();
    if (tr && (!wantGrant || tr.some(e => /^r\.(commit|busy|closed|blocked|txfull)$|^w\.(viol|inv)$/.test(e.id)))) {
      code.clear();
      queue = tr;
      render();
      showNext();
      return;
    }
  }
  render();
  vars.show('Senaryonun sonuna kadar başka karar yok.', {});
}
bPlay.addEventListener('click', () => {
  if (play) { stop(); return; }
  if (sim.done) load(si);
  play = true;
  queue = [];
  bPlay.textContent = 'Duraklat';
  lastT = performance.now();
  raf = requestAnimationFrame(frame);
});
document.getElementById('bStep').addEventListener('click', () => { if (queue.length) { stop(); showNext(); } else runTo(false); });
document.getElementById('bNext').addEventListener('click', () => runTo(true));
document.getElementById('bReset').addEventListener('click', () => load(si));
document.getElementById('speed').addEventListener('change', e => { speed = parseFloat(e.target.value); });

/* ---------- çizim ---------- */
const RACKS = [[52, 46, 158, 104], [182, 46, 288, 104], [52, 128, 158, 186], [182, 128, 288, 186]];
function render() { drawMap(); readouts(); }

function seg(g, p, q) { g.beginPath(); g.moveTo(p[0], p[1]); g.lineTo(q[0], q[1]); g.stroke(); }
function laneEnds(e, d, off) { const L = PHYS.laneLen(e); return [PHYS.lanePt(e, d, 0, off), PHYS.lanePt(e, d, L, off)]; }

function drawMap() {
  const W = Math.max(340, cv.clientWidth || 340);
  const k = W / 352;
  const { g } = fitCanvas(cv, Math.round(250 * k));
  const r0 = g.getTransform().a;
  g.setTransform(r0 * k, 0, 0, r0 * k, 6 * r0 * k, 6 * r0 * k);
  g.fillStyle = COL.bg; g.fillRect(-6, -6, 352, 250);
  g.font = '7px JetBrains Mono, Consolas, monospace';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  const w = sim.brain.w;
  RACKS.forEach((r, i) => {
    g.fillStyle = COL.rack; g.fillRect(r[0], r[1], r[2] - r[0], r[3] - r[1]);
    g.fillStyle = '#56627A'; g.fillText('RAF' + (i + 1), (r[0] + r[2]) / 2, (r[1] + r[3]) / 2);
  });
  if (w.closed[D.B2]) {
    g.fillStyle = COL.zone; g.fillRect(158, 40, 24, 164);
    g.strokeStyle = COL.dmg; g.setLineDash([3, 2]); g.strokeRect(158, 40, 24, 164); g.setLineDash([]);
  }
  /* şeritler: sahibinin renginde; RESERVED kesikli ince, OCCUPIED kalın */
  D.EDGES.forEach((E, e) => {
    if (E.kind === D.EK.SPUR) {
      const A = D.NODES[E.a], B = D.NODES[E.b], ux = (B.x - A.x) / E.len, uy = (B.y - A.y) / E.len;
      g.strokeStyle = COL.lane; g.lineWidth = 1; seg(g, [A.x + D.HB * ux, A.y + D.HB * uy], [B.x - D.HB * ux, B.y - D.HB * uy]);
      return;
    }
    const lanes = E.kind === D.EK.CORR ? [[0, PHYS.LO], [1, PHYS.LO], [2, 0]] : [[0, 0]];
    lanes.forEach(([d, off]) => {
      const x = d === 2 ? D.map_safe(e) : D.map_lane(e, d);
      const ends = laneEnds(e, d === 2 ? 0 : d, off);
      const own = w.ro[x];
      g.lineWidth = E.kind === D.EK.NARROW ? 2 : 1;
      g.strokeStyle = d === 2 ? COL.safe : (E.kind === D.EK.NARROW ? '#7A6A4A' : COL.lane);
      if (d === 2) g.setLineDash([2, 3]);
      if (own && w.rs[x] === D.RS.RESERVED) { g.strokeStyle = RCOL[own]; g.lineWidth = 1.6; g.setLineDash([4, 2]); }
      if (own && w.rs[x] === D.RS.OCCUPIED) { g.strokeStyle = RCOL[own]; g.lineWidth = 3; g.setLineDash([]); }
      seg(g, ends[0], ends[1]);
      g.setLineDash([]); g.lineWidth = 1;
    });
    if (w.edge_obs[e]) {
      const A = D.NODES[E.a], B = D.NODES[E.b];
      g.fillStyle = COL.item; g.fillRect((A.x + B.x) / 2 - 5, (A.y + B.y) / 2 - 5, 10, 10);
    }
  });
  /* kutular: sahibinin rengiyle çerçeve */
  D.NODES.forEach((n, i) => {
    const own = w.ro[i];
    g.fillStyle = COL.box; g.fillRect(n.x - 9, n.y - 9, 18, 18);
    g.strokeStyle = own ? RCOL[own] : (w.closed[i] ? COL.dmg : COL.boxL);
    g.lineWidth = own ? (w.rs[i] === D.RS.OCCUPIED ? 2.5 : 1.5) : 1;
    if (own && w.rs[i] === D.RS.RESERVED) g.setLineDash([3, 2]);
    g.strokeRect(n.x - 8.5, n.y - 8.5, 17, 17);
    g.setLineDash([]); g.lineWidth = 1;
    const lab = { 0: 'Y1', 4: 'T1', 8: 'Y2', 12: 'T2' }[i] || n.name;
    g.fillStyle = COL.txt;
    const slot = n.type === D.NODE.PARK || n.type === D.NODE.BASE;
    g.fillText(lab, n.x, slot ? n.y : n.y - 13 + (n.y > 200 ? 26 : 0));
  });
  /* robotlar */
  for (let r = 1; r <= 8; r++) {
    const b = sim.bots[r];
    if (!b.active) continue;
    const p = sim.pos(r);
    g.fillStyle = RCOL[r];
    if (r >= 7) g.fillRect(p[0] - 5, p[1] - 5, 10, 10); else { g.beginPath(); g.arc(p[0], p[1], 5, 0, Math.PI * 2); g.fill(); }
    if (b.wait) { g.strokeStyle = b.wait === 'BUSY' ? '#E2B65C' : COL.dmg; g.lineWidth = 2; g.strokeRect(p[0] - 7, p[1] - 7, 14, 14); g.lineWidth = 1; }
    g.fillStyle = '#0B0F1A'; g.font = 'bold 6px JetBrains Mono, Consolas, monospace';
    g.fillText(r >= 7 ? 'Y' + (r - 6) : String(r), p[0], p[1] + 0.5);
    g.font = '7px JetBrains Mono, Consolas, monospace';
  }
}

function readouts() {
  document.getElementById('roT').textContent = sec(sim.t);
  document.getElementById('roG').textContent = String(sim.stats.grants);
  document.getElementById('roW').textContent = String(sim.stats.waits);
  const vi = sim.brain.w.ev_violations, iv = sim.inv.length;
  const ro = document.getElementById('roV');
  ro.textContent = vi + ' / ' + iv;
  ro.className = vi || iv ? 'lv2' : '';
  const box = document.getElementById('robots');
  box.textContent = '';
  for (let r = 1; r <= 8; r++) {
    const b = sim.bots[r];
    if (!b.active) continue;
    const R = sim.brain.w.robot[r];
    const d = el('div');
    d.style.borderLeft = '4px solid ' + RCOL[r];
    const st = b.dwell > 0 ? 'iş başında' : (b.wait ? 'bekliyor: ' + b.wait + (b.owner ? ' (' + RSV.rn(b.owner) + ')' : '') : 'ilerliyor');
    d.appendChild(el('b', '', RSV.rn(r) + ' · ' + st));
    d.appendChild(el('span', 'mu', 'GRANT gen ' + R.grant_gen + ': ' + (b.queue.length ? '{' + b.queue.map(D.res_name).join(', ') + '}' : '-')));
    box.appendChild(d);
  }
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
load(2);
})();
