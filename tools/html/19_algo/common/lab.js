/* Depo laboratuvarı (A-09, A-10 sayfaları): senaryo seçimi, oynatma, karar izinin kod görünümünde gösterimi, harita.
   Fizik phys.js, kararlar rsv.js / dispatch.js / deadlock.js (C ile aynı). Sayfa LAB.run(cfg) ile yapılandırır:
   cfg = { scen, steps: {izId: açıklama}, decide: RegExp (Sonraki karar'ın durduğu iz), first: senaryo no,
           readouts: [{id, get(sim)}], card(sim, r) → {state, line}, overlay(g, sim) (harita üstü çizim) } */
(function (root) {
'use strict';
const { el, CodeView, VarView, fitCanvas } = ALGO;
const D = DEPOT;
ALGO.reveal();

const COL = { bg: '#070A12', lane: '#2E3A55', safe: '#3A4866', box: '#1A2438', boxL: '#4A5878', txt: '#A6B1C4', rack: '#1B2840',
              item: '#E2B65C', dmg: '#E07A80', zone: 'rgba(224,122,128,.18)' };
const RCOL = [null, '#6FB8CC', '#D88AAE', '#E2B65C', '#A398DC', '#74C2A4', '#9DBF7E', '#C9A27A', '#8FA8C9'];
const RACKS = [[52, 46, 158, 104], [182, 46, 288, 104], [52, 128, 158, 186], [182, 128, 288, 186]];
const sec = s => s.toFixed(1).replace('.', ',') + ' s';

function run(cfg) {
  let sim = null, si = cfg.first || 0, play = false, raf = 0, lastT = 0, acc = 0, speed = 1, buf = [], shown = null, queue = [], logN = 0;
  const code = CodeView(document.getElementById('cvCode'), CODE, CODE.blocks.map(b => b.id));
  const vars = VarView(document.getElementById('cvVars'));
  const cv = document.getElementById('cvMap');
  const bPlay = document.getElementById('bPlay');
  const evLog = document.getElementById('evLog');
  const chipBox = document.getElementById('scChips');
  cfg.scen.SCEN.forEach((sc, i) => {
    const b = el('button', 'chip', sc.title);
    b.type = 'button';
    b.addEventListener('click', () => load(i));
    chipBox.appendChild(b);
  });

  function load(i) {
    stop();
    si = i;
    buf = [];
    queue = [];
    shown = null;
    logN = 0;
    /* yalnız bu sayfanın çapası olan izler (code.json scope); altyapı izleri (rezervasyon, planlayıcı) kendi sayfalarında */
    sim = cfg.scen.build(PHYS, i, { tr: (id, v) => { if (CODE.anchors[id] !== undefined) buf.push({ id: id, vars: v, t: sim ? sim.t : 0 }); } });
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
    vars.show(sec(last.t) + ' · ' + (cfg.steps[last.id] || last.id), last.vars);
  }
  function frame(t) {
    if (!play) return;
    const dt = Math.min(100, t - lastT);
    lastT = t;
    acc += dt * speed;
    while (acc >= PHYS.DT * 1000 && !sim.done) {
      acc -= PHYS.DT * 1000;
      const tr = tick();
      if (tr && tr.some(e => cfg.decide.test(e.id))) shown = tr;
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
    vars.show(sec(e.t) + ' · ' + (cfg.steps[e.id] || e.id) + (queue.length ? '  (bu kararda ' + queue.length + ' satır daha)' : ''), e.vars);
  }
  /* Bir sonraki karar izine kadar ilerler (any: herhangi bir iz). */
  function runTo(any) {
    stop();
    queue = [];
    while (!sim.done) {
      const tr = tick();
      if (tr && (any || tr.some(e => cfg.decide.test(e.id)))) {
        code.clear();
        queue = any ? tr : tr.filter(e => cfg.decide.test(e.id) || /^d\.|^k\./.test(e.id));
        if (!queue.length) queue = tr;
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
  document.getElementById('bStep').addEventListener('click', () => { if (queue.length) { stop(); showNext(); } else runTo(true); });
  document.getElementById('bNext').addEventListener('click', () => runTo(false));
  document.getElementById('bReset').addEventListener('click', () => load(si));
  document.getElementById('speed').addEventListener('change', e => { speed = parseFloat(e.target.value); });

  /* ---------- çizim ---------- */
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
        g.strokeStyle = '#0B0F1A'; g.beginPath(); g.moveTo((A.x + B.x) / 2 - 3, (A.y + B.y) / 2 - 3); g.lineTo((A.x + B.x) / 2 + 3, (A.y + B.y) / 2 + 3); g.stroke();
      }
    });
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
    if (cfg.overlay) cfg.overlay(g, sim, { RCOL: RCOL });
    for (let r = 1; r <= 8; r++) {
      const b = sim.bots[r];
      if (!b.active) continue;
      const p = sim.pos(r);
      g.fillStyle = RCOL[r];
      if (r >= 7) g.fillRect(p[0] - 5, p[1] - 5, 10, 10); else { g.beginPath(); g.arc(p[0], p[1], 5, 0, Math.PI * 2); g.fill(); }
      if (b.wait) { g.strokeStyle = b.wait === 'BUSY' ? '#E2B65C' : (b.wait === 'bekletme' ? '#74C2A4' : COL.dmg); g.lineWidth = 2; g.strokeRect(p[0] - 7, p[1] - 7, 14, 14); g.lineWidth = 1; }
      g.fillStyle = '#0B0F1A'; g.font = 'bold 6px JetBrains Mono, Consolas, monospace';
      g.fillText(r >= 7 ? 'Y' + (r - 6) : String(r), p[0], p[1] + 0.5);
      g.font = '7px JetBrains Mono, Consolas, monospace';
    }
  }
  function readouts() {
    document.getElementById('roT').textContent = sec(sim.t);
    cfg.readouts.forEach(ro => {
      const e = document.getElementById(ro.id), v = ro.get(sim);
      e.textContent = String(v.text === undefined ? v : v.text);
      e.className = v.cls || '';
    });
    const box = document.getElementById('robots');
    box.textContent = '';
    for (let r = 1; r <= 8; r++) {
      const b = sim.bots[r];
      if (!b.active) continue;
      const c = cfg.card(sim, r);
      const d = el('div');
      d.style.borderLeft = '4px solid ' + RCOL[r];
      d.appendChild(el('b', '', RSV.rn(r) + ' · ' + c.state));
      d.appendChild(el('span', 'mu', c.line));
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
  load(si);
}
/* Robotun bekleme durumu (A-06 kart satırının ortak kısmı). */
function waitText(sim, r) {
  const b = sim.bots[r];
  if (b.dwell > 0) return 'istasyonda';
  if (b.wait) return 'bekliyor: ' + b.wait + (b.owner ? ' (' + RSV.rn(b.owner) + ')' : '');
  return 'ilerliyor';
}
root.LAB = { run: run, waitText: waitText, RCOL: RCOL };
})(this);
