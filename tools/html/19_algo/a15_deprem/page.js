/* A-15 sayfası: depo laboratuvarı. Hareketi sim.js, kararları qc.js (= quake_ctrl.c) verir; bu dosya çizer,
   oynatır ve her kararın iz satırlarını kod görünümünde gösterir. */
(function () {
'use strict';
const { el, CodeView, VarView, fitCanvas } = ALGO;
const Q = QCJS;
ALGO.reveal();

const STEP_TXT = {
  'l.l1': 'LEVEL_UP L1: hız sınırı %60 (SPEED, QUAKE_L1). Bölge açık, rotalar değişmez.',
  'l.l2': 'LEVEL_UP L2: hız sınırı %30 (SPEED, QUAKE_L2).',
  'l.zone': 'Dar bölge (Z1 şeridi, B2 kutusu, Z2 şeridi) yeni girişe kapandı.',
  'l.inside': 'Rotası bölgeden geçen robot: bölgenin içinde mi? İçerideki çıkışa kadar devam eder.',
  'l.detour': 'Dışarıdaki robota yeni rota (ROUTE DETOUR): planlayıcı kapalı kaynakları kullanmaz.',
  'l.down': 'LEVEL_DOWN: bölge açıldı, hız %60.',
  'q.opt': 'Kapanma kalktı: rotası olan robot bir sonraki karar düğümünden yeniden planlandı; rota kısaldı, ROUTE gitti.',
  'l.end': 'END: hız %100, denetim senkronu istenir (SYNC_REQ QUAKE).',
  'l.wake': 'Bekleyen engeller (hasar denetimi dahil) boştaki YR\'lere dağıtılır.',
  'o.drop': 'Engel reddedildi: liste dolu (8) ya da bu kenarda zaten engel var.',
  'o.reg': 'Engel kaydedildi: kenarın iki araç şeridi kapalı, YR kuyruğuna eklendi.',
  'o.detour': 'Rotası bu kenardan geçen ve henüz girmemiş robota yeni rota (DETOUR).',
  'o.assign': 'Boştaki YR\'ler arasında en yakın olan engeli alır.',
  'i.pick': 'İki boş YR\'nin en iyi seçenekleri karşılaştırıldı: en düşük maliyetli YR seçildi (eşitlikte YR1).',
  'h.elig': 'Bu engel şimdi uygun değil (hasar: deprem sürüyor; ya da kapalı bölgede).',
  'h.end': 'Yaklaşma ucu deneniyor (koridorda iki uç, dar geçitte yalnız dış uç).',
  'h.skip': 'Bu uçtan girilen şeritte öndeki robot var ama güvenlik şeridi dolu: uç aday değil.',
  'h.cost': 'Maliyet = yol uzunluğu + (öndeki robot çekilecekse 40).',
  'a.task': 'Görev verildi (TASK): rota = yaklaşma ucu + engelli şerit (yalnız görevli YR girer).',
  'a.yield': 'Öndeki robot güvenlik şeridine çekilecek (YIELD): şerit YR\'ye boşalır.',
  'r.rack': 'Erişilebilir engel yok: kutudaki malzeme rafına (ROUTE RESTOCK).',
  'r.base': 'İş yok: üsse dönüş (ROUTE RETURN_BASE).',
  'w.work': 'YR engelin önüne vardı: CLEAR 3 s / INSPECT 4 s (süreyi PC sayar).',
  'c.open': 'Engel kalktı: kenar açıldı.',
  'c.yield': 'Güvenlik şeridindeki robotun yol verme bitti: kendiliğinden devam eder.',
  'c.bin': 'Malzeme YR\'nin kutusunda; raf sonra doldurulur.',
  'c.replan': 'Yolsuz bekleyen robota hemen yeni rota.',
  'r.rest': 'Raf dolduruldu: o rafın malzemeleri kutudan düştü.',
  'b.wait': 'Koridorda engel önünde: robot şeridi tutar ve bekler (YR gelirse yol verir).',
  'b.back': 'Dar geçitte engel önünde: güvenlik şeridi yok, robot geri çekilir (BACKOFF).',
  's.tabu': 'YR 5 s ilerleyemedi: görev kuyruğa döndü, bu engel ona 10 s yasak.',
  'p.stall': 'Engel varken 30 s ilerleme yok: operatöre bir engel önerildi (STALL).',
  'v.go': 'Kurtarma (K-24): kilitlenme 10 s çözülmedi; en yakın boş YR takılı robotun vinç noktasına gidiyor (ROUTE RESCUE).',
  'v.lift': 'YR robotu platforma aldı (RESCUE_LIFTED): robotun şeridi boşaldı; en yakın boş park seçildi, YR parkın kavşağına taşıyor.',
  'v.drop': 'Robot park kavşağında bırakıldı (RESCUE_DROPPED): kendi GRANT\'ıyla parka girer; YR üsse döner.',
  'pl.obs': 'Planlayıcı: engelli kenar kullanılmaz.',
  'pl.done': 'Planlayıcı (A-08) rotayı buldu.'
};

const COL = { bg: '#070A12', lane: '#2E3A55', safe: '#3A4866', box: '#1A2438', boxL: '#4A5878', txt: '#A6B1C4', car: '#6FB8CC',
              yr: '#74C2A4', item: '#E2B65C', dmg: '#E07A80', zone: 'rgba(224,122,128,.22)', rack: '#20304A', stock: '#A398DC' };

let sim = null;
let si = 1;
let play = false;
let raf = 0;
let lastT = 0;
let acc = 0;
let speed = 1;
let buf = [];
let shown = null;
let queue = [];
let logN = 0;

const code = CodeView(document.getElementById('cvCode'), CODE, CODE.blocks.map(b => b.id));
const vars = VarView(document.getElementById('cvVars'));
const cv = document.getElementById('cvMap');
const bPlay = document.getElementById('bPlay');
const evLog = document.getElementById('evLog');
const chipBox = document.getElementById('scChips');
SIM.SCEN.forEach((sc, i) => {
  const b = el('button', 'chip', sc.title);
  b.type = 'button';
  b.addEventListener('click', () => load(i));
  chipBox.appendChild(b);
});

function sec(ms) { return (ms / 1000).toFixed(1).replace('.', ',') + ' s'; }

function load(i) {
  stop();
  si = i;
  buf = [];
  queue = [];
  shown = null;
  logN = 0;
  sim = SIM.make(i, { tr: (id, v) => buf.push({ id: id, vars: v, t: sim ? sim.t : 0 }) });
  Array.from(chipBox.children).forEach((c, j) => c.setAttribute('aria-pressed', j === i ? 'true' : 'false'));
  document.getElementById('scNote').textContent = sim.sc.note;
  evLog.textContent = '';
  code.clear();
  code.show(0);
  vars.show('Oynat, Sonraki karar ya da Adım ile başlayın.', {});
  render();
}

/* Bir 20 ms adımı; o adımda karar izi çıktıysa döner. */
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
  while (acc >= SIM.DT && !sim.done) {
    acc -= SIM.DT;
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

/* Bir sonraki iz (wantAct: yalnız karar üreten çağrı) çıkana kadar ilerler. */
function runTo(wantAct) {
  stop();
  queue = [];
  while (!sim.done) {
    const before = sim.lastActs;
    const tr = tick();
    if (tr && (!wantAct || (sim.lastActs !== before && sim.lastActs.act && sim.lastActs.act.length))) {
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
function render() {
  drawMap();
  readouts();
}

function drawMap() {
  const W = Math.max(340, cv.clientWidth || 340);
  const k = W / 352;
  const H = Math.round(262 * k);
  const { g } = fitCanvas(cv, H);
  const r0 = g.getTransform().a;                                // fitCanvas'ın piksel yoğunluğu
  g.setTransform(r0 * k, 0, 0, r0 * k, 6 * r0 * k, 6 * r0 * k);
  g.fillStyle = COL.bg; g.fillRect(-6, -6, 352, 262);
  g.font = '7px JetBrains Mono, Consolas, monospace';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  /* raflar ve stok */
  RACKS.forEach((r, i) => {
    g.fillStyle = COL.rack; g.fillRect(r[0], r[1], r[2] - r[0], r[3] - r[1]);
    g.fillStyle = COL.txt; g.fillText('RAF' + (i + 1), (r[0] + r[2]) / 2, r[1] + 8);
    for (let j = 0; j < 6; j++) {
      const x = r[0] + 22 + (j % 3) * 22, y = r[1] + 20 + Math.floor(j / 3) * 16;
      g.fillStyle = j < sim.rack[i] ? COL.stock : '#2A3550';
      g.fillRect(x, y, 14, 10);
    }
  });
  /* kapalı bölge */
  if (sim.w.closed[Q.B2]) {
    g.fillStyle = COL.zone; g.fillRect(158, 40, 24, 164);
    g.strokeStyle = COL.dmg; g.setLineDash([3, 2]); g.strokeRect(158, 40, 24, 164); g.setLineDash([]);
  }
  /* yollar */
  Q.EDGES.forEach((E, e) => {
    const A = Q.NODES[E.a], B = Q.NODES[E.b];
    const ux = (B.x - A.x) / E.len, uy = (B.y - A.y) / E.len, rx = -uy, ry = ux;
    const seg = off => { g.beginPath(); g.moveTo(A.x + Q.HB * ux + off * rx, A.y + Q.HB * uy + off * ry); g.lineTo(B.x - Q.HB * ux + off * rx, B.y - Q.HB * uy + off * ry); g.stroke(); };
    if (E.kind === Q.EK.CORR) {
      g.strokeStyle = COL.lane; g.lineWidth = 1; seg(SIM.LO); seg(-SIM.LO);
      g.strokeStyle = COL.safe; g.setLineDash([2, 3]); seg(0); g.setLineDash([]);
    } else {
      g.strokeStyle = E.kind === Q.EK.NARROW ? '#7A5A2A' : COL.lane; g.lineWidth = E.kind === Q.EK.NARROW ? 2 : 1; seg(0); g.lineWidth = 1;
    }
  });
  /* kutular, yuvalar */
  Q.NODES.forEach((n, i) => {
    const slot = n.type === Q.NODE.PARK || n.type === Q.NODE.BASE;
    g.fillStyle = COL.box; g.strokeStyle = sim.w.closed[i] ? COL.dmg : COL.boxL;
    g.fillRect(n.x - 9, n.y - 9, 18, 18); g.strokeRect(n.x - 9 + 0.5, n.y - 9 + 0.5, 17, 17);
    g.fillStyle = COL.txt;
    const lab = { 0: 'Y1', 4: 'T1', 8: 'Y2', 12: 'T2' }[i] || n.name;
    g.fillText(lab, n.x, slot ? n.y : n.y - 13 + (n.y > 200 ? 26 : 0));
  });
  /* engeller */
  Object.keys(sim.obsPos).forEach(id => {
    const o = sim.obsPos[id], E = Q.EDGES[o.e], A = Q.NODES[E.a], B = Q.NODES[E.b];
    const x = A.x + (B.x - A.x) * o.pos, y = A.y + (B.y - A.y) * o.pos;
    if (o.kind === Q.OBS.ITEM) { g.fillStyle = COL.item; g.fillRect(x - 5, y - 5, 10, 10); }
    else { g.strokeStyle = COL.dmg; g.lineWidth = 2.5; g.beginPath(); g.moveTo(x - 5, y - 5); g.lineTo(x + 5, y + 5); g.moveTo(x + 5, y - 5); g.lineTo(x - 5, y + 5); g.stroke(); g.lineWidth = 1; }
    g.fillStyle = '#fff'; g.fillText('#' + id, x + 11, y - 7);
  });
  /* YR görev çizgisi */
  for (let r = 7; r <= 8; r++) {
    const T = sim.s.task[r - 6];
    if (T.phase === Q.QT.GO && sim.obsPos[T.obs]) {
      const p = pos(r), o = sim.obsPos[T.obs], E = Q.EDGES[o.e], A = Q.NODES[E.a], B = Q.NODES[E.b];
      g.strokeStyle = COL.yr; g.setLineDash([2, 3]); g.beginPath(); g.moveTo(p[0], p[1]);
      g.lineTo(A.x + (B.x - A.x) * o.pos, A.y + (B.y - A.y) * o.pos); g.stroke(); g.setLineDash([]);
    }
  }
  /* robotlar */
  for (let r = 1; r <= 8; r++) {
    const b = sim.bots[r], p = pos(r);
    const ring = b.pose.k === 'lane' && b.pose.safe ? '#A398DC' : (b.blocked ? COL.item : null);
    if (r >= 7) { g.fillStyle = COL.yr; g.fillRect(p[0] - 5, p[1] - 5, 10, 10); }
    else { g.fillStyle = COL.car; g.beginPath(); g.arc(p[0], p[1], 5, 0, Math.PI * 2); g.fill(); }
    if (ring) { g.strokeStyle = ring; g.lineWidth = 2; g.strokeRect(p[0] - 7, p[1] - 7, 14, 14); g.lineWidth = 1; }
    g.fillStyle = '#0B0F1A'; g.font = 'bold 6px JetBrains Mono, Consolas, monospace';
    g.fillText(r >= 7 ? 'Y' + (r - 6) : String(r), p[0], p[1] + 0.5);
    g.font = '7px JetBrains Mono, Consolas, monospace';
  }
  /* seviye şeridi */
  const lv = sim.s.level;
  const band = (lv ? 'DEPREM L' + lv : 'SAKİN') + ' · hız %' + sim.s.speed_pct + (sim.w.closed[Q.B2] ? ' · Z1–B2–Z2 kapalı' : '');
  g.font = 'bold 8px JetBrains Mono, Consolas, monospace';
  g.fillStyle = ['rgba(157,191,126,.85)', 'rgba(226,182,92,.9)', 'rgba(224,122,128,.9)'][lv];
  g.fillRect(-4, 238, g.measureText(band).width + 10, 14);
  g.fillStyle = '#0B0F1A'; g.textAlign = 'left';
  g.fillText(band, 1, 245.5);
  g.textAlign = 'center';
}

function pos(r) {
  const p = sim.bots[r].pose;
  if (p.k === 'node') return [Q.NODES[p.n].x, Q.NODES[p.n].y];
  const E = Q.EDGES[p.e];
  const off = p.safe || E.kind !== Q.EK.CORR ? 0 : SIM.LO;
  return SIM.lanePt(p.e, p.d, p.c, off);
}

function readouts() {
  document.getElementById('roT').textContent = sec(sim.t);
  const lv = document.getElementById('roLv');
  lv.textContent = 'L' + sim.s.level;
  lv.className = 'lv' + sim.s.level;
  document.getElementById('roSp').textContent = sim.s.speed_pct + ' %';
  document.getElementById('roObs').textContent = sim.s.obs.length + (sim.s.stalls ? ' · STALL ' + sim.s.stalls : '');
  const box = document.getElementById('robots');
  box.textContent = '';
  for (let r = 1; r <= 8; r++) {
    const b = sim.bots[r], R = sim.w.robot[r];
    const d = el('div');
    const T = r >= 7 ? sim.s.task[r - 6] : null;
    const tk = T && T.phase ? ' · ' + ['', 'GÖREV #' + T.obs, 'ÇALIŞIYOR #' + T.obs, 'RAF' + (T.rack + 1)][T.phase] : '';
    d.appendChild(el('b', '', Q.rname(r) + ' · ' + b.state + tk));
    const route = [R.from].concat(R.route).map(n => Q.NODES[n].name).join('→');
    d.appendChild(el('span', 'mu', R.route.length ? route : (R.goal === Q.NODE_NONE ? '-' : 'hedef ' + Q.NODES[R.goal].name)));
    if (r >= 7 && sim.s.bin[r - 6].length) d.appendChild(el('span', 'mu', ' · kutu ' + sim.s.bin[r - 6].length));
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
load(1);
})();
