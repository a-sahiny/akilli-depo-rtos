/* ===================== 3 · Durum makineleri ===================== */
function rectEdgePoint(cx, cy, w, h, tx, ty) {
  const dx = tx - cx;
  const dy = ty - cy;
  if (dx === 0 && dy === 0) { return [cx, cy]; }
  const sx = Math.abs(dx) > 0 ? (w / 2) / Math.abs(dx) : Infinity;
  const sy = Math.abs(dy) > 0 ? (h / 2) / Math.abs(dy) : Infinity;
  const s = Math.min(sx, sy);
  return [cx + dx * s, cy + dy * s];
}
function makeSM(svg, cfg) {
  const defs = svgEl('defs', {}, svg);
  const mid = 'smarr' + Math.random().toString(36).slice(2, 7);
  const mk = svgEl('marker', { id: mid, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, defs);
  svgEl('path', { d: 'M0,0 L10,5 L0,10 z', fill: COL.dim }, mk);
  const gT = svgEl('g', {}, svg);
  const gS = svgEl('g', {}, svg);
  const gL = svgEl('g', {}, svg);    // geçiş etiketleri durum kutularının üstünde
  const SW = cfg.w || 118;
  const SH = cfg.h || 40;
  const tEls = [];
  cfg.trans.forEach(tr => {
    const A = cfg.states[tr.f];
    const Bs = cfg.states[tr.t];
    const mx = (A.x + Bs.x) / 2;
    const my = (A.y + Bs.y) / 2;
    const dx = Bs.x - A.x;
    const dy = Bs.y - A.y;
    const l = Math.hypot(dx, dy) || 1;
    const c = tr.c || 0;
    const qx = mx - dy / l * c;
    const qy = my + dx / l * c;
    const p0 = rectEdgePoint(A.x, A.y, SW + 6, SH + 6, qx, qy);
    const p1 = rectEdgePoint(Bs.x, Bs.y, SW + 8, SH + 8, qx, qy);
    const d = 'M' + p0[0] + ',' + p0[1] + ' Q' + qx + ',' + qy + ' ' + p1[0] + ',' + p1[1];
    const path = svgEl('path', { d: d, fill: 'none', stroke: COL.axis, 'stroke-width': 1.5, 'marker-end': 'url(#' + mid + ')' }, gT);
    const lx = 0.25 * p0[0] + 0.5 * qx + 0.25 * p1[0];
    const ly = 0.25 * p0[1] + 0.5 * qy + 0.25 * p1[1];
    const tx = lx + (tr.lx || 0);
    const txt = svgEl('text', { x: tx, y: ly + (tr.ly || -4), 'font-size': 10.5, fill: COL.dim, 'text-anchor': tr.anchor || 'middle',
      stroke: COL.plane, 'stroke-width': 3, 'paint-order': 'stroke' }, gL);
    // Dizi verilen etiket alt alta satırlara bölünür.
    (Array.isArray(tr.lab) ? tr.lab : [tr.lab]).forEach((line, i) => { svgEl('tspan', { x: tx, dy: i ? 12 : 0 }, txt, line); });
    tEls.push({ tr: tr, path: path, txt: txt });
  });
  const sEls = {};
  for (const id in cfg.states) {
    const s = cfg.states[id];
    const g = svgEl('g', {}, gS);
    const r = svgEl('rect', { x: s.x - SW / 2, y: s.y - SH / 2, width: SW, height: SH, rx: 9, fill: COL.card, stroke: s.c || COL.axis, 'stroke-width': 1.5 }, g);
    svgEl('text', { x: s.x, y: s.y + 4.5, 'text-anchor': 'middle', 'font-size': 13, 'font-weight': 600, fill: COL.text }, g, s.label || id);
    if (s.tip) {
      g.addEventListener('mousemove', ev => showTip(ev, '<div class="h">' + (s.label || id) + '</div><div class="d">' + s.tip + '</div>'));
      g.addEventListener('mouseleave', hideTip);
    }
    sEls[id] = r;
  }
  const dot = svgEl('circle', { r: 6, fill: COL.text, opacity: 0 }, svg);
  const sm = { cur: cfg.initial, anim: null, btns: {} };
  function paint() {
    for (const id in sEls) {
      const on = id === sm.cur;
      const s = cfg.states[id];
      sEls[id].setAttribute('fill', on ? (s.c || COL.r1) : COL.card);
      sEls[id].setAttribute('fill-opacity', on ? 0.32 : 1);
      sEls[id].setAttribute('stroke-width', on ? 3 : 1.5);
    }
    for (const ev of cfg.events) {
      const ok = ev.always ? ev.always(sm.cur) : !!find(ev.id);
      sm.btns[ev.id].disabled = !ok;
    }
    if (cfg.onPaint) { cfg.onPaint(sm.cur); }
  }
  function find(evId) {
    const cands = tEls.filter(t => t.tr.ev === evId && t.tr.f === sm.cur && (!t.tr.guard || t.tr.guard()));
    if (cands.length) { return cands[0]; }
    const any = cfg.anyTrans && cfg.anyTrans.find(a => a.ev === evId && a.from(sm.cur));
    return any ? { any: any } : null;
  }
  function fire(evId) {
    const t = find(evId);
    if (cfg.onEvent) { cfg.onEvent(evId, sm.cur); }
    if (!t) { paint(); return; }
    if (t.any) { sm.cur = t.any.to; paint(); return; }
    tEls.forEach(x => x.path.setAttribute('stroke', x === t ? COL.text : COL.axis));
    sm.anim = { path: t.path, k: 0, to: t.tr.t, len: t.path.getTotalLength() };
    dot.setAttribute('opacity', 1);
  }
  const box = $(cfg.btnBox);
  cfg.events.forEach(ev => { sm.btns[ev.id] = button(box, ev.label, ev.cls || '', () => fire(ev.id)); });
  sm.tick = dt => {
    if (!sm.anim) { return; }
    sm.anim.k += dt / 0.6;
    const k = Math.min(1, sm.anim.k);
    const p = sm.anim.path.getPointAtLength(k * sm.anim.len);
    dot.setAttribute('cx', p.x);
    dot.setAttribute('cy', p.y);
    if (k >= 1) {
      sm.cur = sm.anim.to;
      sm.anim = null;
      dot.setAttribute('opacity', 0);
      paint();
    }
  };
  sm.paint = paint;
  sm.set = s => { sm.cur = s; paint(); };
  paint();
  return sm;
}
(function () {
  let streak = 0;
  const MODES = {
    BOOT: { x: 75, y: 50, c: COL.axis, tip: 'Yeni oturum kimliği (RNG), hareket izni kapalı' },
    SYNC: { x: 265, y: 50, c: COL.r1, tip: 'SYNC_REQ gönderildi; WORLD_SYNC parçaları bekleniyor (2000 ms bütçe)' },
    VALIDATE: { x: 465, y: 50, c: COL.r1, tip: 'Çelişkili robot/kaynak karantinaya' },
    READY: { x: 665, y: 50, c: COL.good, tip: 'Normal: GRANT ve iş ataması açık' },
    SAFE: { x: 665, y: 200, c: COL.warn, tip: 'Mevcut izinler geçerli; yeni GRANT / iş yok; düzelince SYNC' },
    MAINT: { x: 75, y: 200, c: COL.serious, tip: '≥ 3 ardışık IWDG reseti; yalnız HELLO / HEALTH / TRACE; MAINT_CLEAR ile BOOT' },
    FAULT: { x: 370, y: 258, c: COL.crit, tip: 'Kilitli; besleme kesildi, IWDG reseti bekleniyor' },
  };
  const sm = makeSM($('sm-mode'), {
    states: MODES, initial: 'BOOT', btnBox: 'sm-mode-ev', w: 112,
    trans: [
      { f: 'BOOT', t: 'SYNC', ev: 'HELLO', lab: 'HELLO alındı' },
      { f: 'SYNC', t: 'VALIDATE', ev: 'SYNCD', lab: 'WORLD_SYNC tamam', ly: -26 },
      { f: 'VALIDATE', t: 'READY', ev: 'VALID', lab: 'çelişki yok' },
      { f: 'READY', t: 'SAFE', ev: 'SAFEC', lab: ['TX > 300 ms /', 'ihlal / bağlantı'], anchor: 'start', lx: 8, ly: -6, c: 0 },
      { f: 'SAFE', t: 'SYNC', ev: 'RECOV', lab: 'düzeldi → SYNC_REQ', c: 40 },
      { f: 'READY', t: 'FAULT', ev: 'SUPSTOP', lab: '', c: 30 },
      { f: 'SAFE', t: 'FAULT', ev: 'SUPSTOP', lab: 'supervisor STOP (her moddan)', ly: 16 },
      { f: 'FAULT', t: 'BOOT', ev: 'IWDG', lab: 'IWDG reseti', guard: () => streak < 2, c: -30 },
      { f: 'FAULT', t: 'MAINT', ev: 'IWDG', lab: '3. ardışık reset', guard: () => streak >= 2, ly: 16 },
      { f: 'MAINT', t: 'BOOT', ev: 'MCLR', lab: 'MAINT_CLEAR', lx: -40, ly: 0 },
    ],
    anyTrans: [{ ev: 'SUPSTOP', from: s => s !== 'FAULT' && s !== 'READY' && s !== 'SAFE', to: 'FAULT' }],
    events: [
      { id: 'HELLO', label: 'HELLO' }, { id: 'SYNCD', label: 'WORLD_SYNC END' }, { id: 'VALID', label: 'Doğrulama tamam' },
      { id: 'SAFEC', label: 'TX birikmesi > 300 ms', cls: 'warn' }, { id: 'RECOV', label: 'Düzeldi (> 500 ms)' },
      { id: 'SUPSTOP', label: 'Supervisor STOP', cls: 'crit' }, { id: 'IWDG', label: 'IWDG reseti' }, { id: 'MCLR', label: 'MAINT_CLEAR' },
      { id: 'HEALTHY', label: '30 s sağlıklı', always: s => s === 'READY' },
    ],
    onEvent(ev, cur) {
      if (ev === 'IWDG' && cur === 'FAULT') { streak++; }
      if (ev === 'HEALTHY') { streak = 0; }
      if (ev === 'MCLR' && cur === 'MAINT') { streak = 0; }
    },
    onPaint(cur) {
      const rows = [['BOOT', 'Hayır', 'Hayır', 'Yeni oturum, hareket izni kapalı'], ['SYNC', 'Hayır', 'Hayır', 'WORLD_SYNC bekleniyor'], ['VALIDATE', 'Hayır', 'Hayır', 'Çelişki → karantina'],
        ['READY', 'Evet', 'Evet', 'Normal; deprem END denetim senkronunda da READY kalır'], ['SAFE', 'Hayır', 'Hayır', 'Mevcut izinler geçerli'], ['MAINT', 'Hayır', 'Hayır', 'Operatör temizleyene kadar'], ['FAULT', 'Hayır', 'Hayır', 'Besleme kesildi']];
      let h = '<table><tr><th>Mod</th><th>Yeni GRANT</th><th>Yeni iş</th><th>Not</th></tr>';
      rows.forEach(r => { h += '<tr class="' + (r[0] === cur ? 'on' : '') + '"><td>' + r[0] + '</td><td>' + r[1] + '</td><td>' + r[2] + '</td><td>' + r[3] + '</td></tr>'; });
      h += '</table><p class="src" style="margin-top:6px">Ardışık IWDG reseti (boot_streak): <b>' + streak + '</b> · 3. ardışık resetten sonra açılış MAINT olur · 30 s sağlıklı çalışma sayacı sıfırlar (boot_mark_healthy).</p>';
      $('sm-mode-tab').innerHTML = h;
    },
  });
  const RS = {
    FREE: { x: 120, y: 50, c: COL.axis, tip: 'Boş' },
    RESERVED: { x: 360, y: 50, c: COL.r1, tip: 'GRANT verildi, robot henüz girmedi (kavşak + çıkış şeridi birlikte)' },
    OCCUPIED: { x: 360, y: 160, c: COL.r1, tip: 'Robot içinde' },
    UNCERTAIN: { x: 360, y: 262, c: COL.warn, tip: 'Sahibi UNKNOWN; karantina. Zaman aşımıyla boşaltılmaz' },
    BLOCKED: { x: 120, y: 205, c: COL.crit, tip: 'Düşen malzeme / hasar: yolun iki araç şeridi kapalı (güvenlik şeridine çekilme serbest); YR temizleyene kadar' },
  };
  const smr = makeSM($('sm-res'), {
    states: RS, initial: 'FREE', btnBox: 'sm-res-ev', w: 104, h: 36,
    trans: [
      { f: 'FREE', t: 'RESERVED', ev: 'GRANT', lab: 'GRANT' },
      { f: 'RESERVED', t: 'OCCUPIED', ev: 'ENTER', lab: 'ENTER / ARRIVE', lx: 44, ly: 4 },
      { f: 'OCCUPIED', t: 'FREE', ev: 'RELEASE', lab: 'RELEASE', ly: 14 },
      { f: 'RESERVED', t: 'UNCERTAIN', ev: 'UNK', lab: '', c: -60 },
      { f: 'OCCUPIED', t: 'UNCERTAIN', ev: 'UNK', lab: 'sahip UNKNOWN', lx: 48, ly: 4 },
      { f: 'UNCERTAIN', t: 'OCCUPIED', ev: 'SYNCH', lab: '', c: -22 },
      { f: 'UNCERTAIN', t: 'FREE', ev: 'SYNCG', lab: 'SYNC: robot yok', c: -30, ly: 10 },
      { f: 'FREE', t: 'BLOCKED', ev: 'OBS', lab: 'OBSTACLE_SEEN', c: 24, anchor: 'end', lx: -4, ly: 4 },
      { f: 'BLOCKED', t: 'FREE', ev: 'CLR', lab: 'CLEARED', c: 24, anchor: 'start', lx: 4, ly: 4 },
    ],
    events: [
      { id: 'GRANT', label: 'GRANT' }, { id: 'ENTER', label: 'ENTER' }, { id: 'RELEASE', label: 'RELEASE' }, { id: 'UNK', label: 'Sahip 400 ms sessiz', cls: 'warn' },
      { id: 'SYNCH', label: 'SYNC: robot burada' }, { id: 'SYNCG', label: 'SYNC: robot yok' }, { id: 'OBS', label: 'Düşen malzeme', cls: 'crit' }, { id: 'CLR', label: 'YR temizledi + RELEASE' },
    ],
  });
  /* Deprem seviye makinesi */
  const QS = {
    L0: { x: 110, y: 70, c: COL.axis, label: 'L0 · sakin', tip: 'Normal hız' },
    L1: { x: 380, y: 70, c: COL.warn, label: 'L1 · M ≥ 3,5', tip: 'SPEED 60 %' },
    L2: { x: 650, y: 70, c: COL.crit, label: 'L2 · M ≥ 5,5', tip: 'SPEED 30 %, Z1/Z2/B2 yeni girişe kapalı, DETOUR' },
  };
  const smq = makeSM($('sm-quake'), {
    states: QS, initial: 'L0', btnBox: 'sm-mode-ev', w: 140, h: 40,
    trans: [
      { f: 'L0', t: 'L1', ev: 'UP1', lab: '3 kova ≥ 3,5' },
      { f: 'L1', t: 'L2', ev: 'UP2', lab: '3 kova ≥ 5,5' },
      { f: 'L2', t: 'L1', ev: 'DN', lab: '10 kova < 4,5', c: 46, ly: -8 },
      { f: 'L1', t: 'L0', ev: 'END', lab: '20 kova < 2,5 → END + denetim senkronu', c: 46, ly: -8 },
    ],
    events: [],
  });
  const hist = [];
  let level = 0;
  let qRun = false;
  let acc = 0;
  const ACT = ['Hız 100 %. Normal çalışma.', 'SPEED(60 %, QUAKE_L1). Ekranda sarı bant. Robotlar yavaşlar, devam eder.',
    'SPEED(30 %, QUAKE_L2). Z1 (e12), Z2 (e13) ve B2 yeni girişe kapalı; rotası geçenlere ROUTE DETOUR. İçerideki robot çıkışa kadar sürer.'];
  function qPaint(msg) {
    const n = hist.length;
    const run = pred => { let c = 0; for (let i = n - 1; i >= 0 && pred(hist[i]); i--) { c++; } return c; };
    $('q-cnt').innerHTML = '<div>Akan kova</div><div>' + n + '</div>' +
      '<div>Ardışık ≥ 3,5</div><div>' + Math.min(3, run(m => m >= 3.5)) + ' / 3</div>' +
      '<div>Ardışık ≥ 5,5</div><div>' + Math.min(3, run(m => m >= 5.5)) + ' / 3</div>' +
      '<div>Ardışık < 4,5</div><div>' + Math.min(10, run(m => m < 4.5)) + ' / 10</div>' +
      '<div>Ardışık < 2,5</div><div>' + Math.min(20, run(m => m < 2.5)) + ' / 20</div>';
    $('q-act').innerHTML = (msg ? '<b>' + msg + '</b><br>' : '') + ACT[level];
  }
  function bucket(m) {
    hist.push(m);
    if (hist.length > 40) { hist.shift(); }
    const last = k => hist.length >= k && hist.slice(-k);
    let msg = '';
    if (level === 0 && last(3) && last(3).every(x => x >= 3.5)) { level = 1; msg = 'LEVEL_UP → L1'; smq.set('L1'); }
    else if (level === 1 && last(3) && last(3).every(x => x >= 5.5)) { level = 2; msg = 'LEVEL_UP → L2'; smq.set('L2'); }
    else if (level === 2 && last(10) && last(10).every(x => x < 4.5)) { level = 1; msg = 'LEVEL_DOWN → L1'; smq.set('L1'); }
    else if (level === 1 && last(20) && last(20).every(x => x < 2.5)) { level = 0; msg = 'END → L0, SYNC_REQ(QUAKE) denetim senkronu (mod READY kalır)'; smq.set('L0'); }
    qPaint(msg);
  }
  $('q-m').addEventListener('input', () => { $('q-mv').textContent = fmt(parseFloat($('q-m').value), 1); });
  $('q-run').addEventListener('click', () => { qRun = !qRun; $('q-run').textContent = qRun ? '❚❚ Durdur' : '▶ Kovaları akıt'; });
  $('q-reset').addEventListener('click', () => { hist.length = 0; level = 0; smq.set('L0'); qPaint(''); });
  qPaint('');
  SECTIONS.durum = {
    tick(dt) {
      sm.tick(dt);
      smr.tick(dt);
      smq.tick(dt);
      if (qRun) {
        acc += dt;
        while (acc >= 0.1) { acc -= 0.1; bucket(parseFloat($('q-m').value)); }
      }
    },
  };
})();

/* ===================== 5 · Algoritmalar ===================== */
function drawMapSvg(svg, opt) {
  svg.innerHTML = '';
  MAP.racks.forEach(r => {
    svgEl('rect', { x: r.r[0], y: r.r[1], width: r.r[2] - r.r[0], height: r.r[3] - r.r[1], fill: COL.rack, opacity: 0.55, rx: 2 }, svg);
    svgEl('text', { x: (r.r[0] + r.r[2]) / 2, y: (r.r[1] + r.r[3]) / 2 + 4, 'text-anchor': 'middle', 'font-size': 10, fill: COL.text, opacity: 0.8 }, svg, r.n);
  });
  const eEls = MAP.edges.map(e => {
    const A = MAP.nodes[e.a];
    const B = MAP.nodes[e.b];
    return svgEl('line', { x1: A.x, y1: A.y, x2: B.x, y2: B.y, stroke: COL.axis, 'stroke-width': e.corr && !e.narrow ? 6 : 2.5, 'stroke-linecap': 'round' }, svg);   // koridor: 2+1 şerit; dar geçit ve bağlantı: tek şerit
  });
  const nEls = MAP.nodes.map(n => {
    const g = svgEl('g', {}, svg);
    const c = svgEl('rect', { x: n.x - 5, y: n.y - 5, width: 10, height: 10, rx: 2, fill: COL.card, stroke: COL.dim, 'stroke-width': 1 }, g);
    // Park düğümünün adı yanına yazılır (üstü komşu koridor düğümünün adıyla çakışır); P6'nın sağında kenar var.
    const park = n.type === 'park';
    const left = n.n === 'P6';
    const halo = { stroke: COL.plane, 'stroke-width': 2.5, 'paint-order': 'stroke' };
    const t = svgEl('text', Object.assign({ x: park ? n.x + (left ? -8 : 8) : n.x, y: park ? n.y + 3 : n.y - 8, 'text-anchor': park ? (left ? 'end' : 'start') : 'middle',
      'font-size': 8.5, fill: COL.dim }, halo), g, n.n);
    const d = svgEl('text', Object.assign({ x: n.x + 8, y: n.y + 12, 'font-size': 8.5, fill: COL.text }, halo), g, '');
    return { c: c, t: t, d: d };
  });
  return { eEls: eEls, nEls: nEls };
}
(function () {
  const svg = $('dj');
  const selF = $('dj-from');
  const selT = $('dj-to');
  MAP.nodes.forEach(n => {
    htmlEl('option', { value: n.id }, selF, n.n + (n.lab ? ' / ' + n.lab : ''));
    htmlEl('option', { value: n.id }, selT, n.n + (n.lab ? ' / ' + n.lab : ''));
  });
  selF.value = 0;
  selT.value = 12;
  let G = null;
  let st = null;
  let playing = false;
  let acc = 0;
  function costOf(e, from, to) {
    if ($('dj-l2').checked && (e === 12 || e === 13)) { return null; }
    if ($('dj-obs').checked && e === 1) { return null; }
    if (!specialOk(e, from, to)) { return null; }
    return MAP.edges[e].len;
  }
  function reset() {
    G = drawMapSvg(svg);
    const f = +selF.value;
    const t = +selT.value;
    const n = MAP.nodes.length;
    st = { f: f, t: t, dist: new Array(n).fill(Infinity), prev: new Array(n).fill(-1), done: new Array(n).fill(false), cmp: 0, k: 0, fin: false };
    st.dist[f] = 0;
    if ($('dj-l2').checked) { [12, 13].forEach(e => { G.eEls[e].setAttribute('stroke', COL.crit); G.eEls[e].setAttribute('stroke-dasharray', '3 3'); }); }
    if ($('dj-obs').checked) {
      G.eEls[1].setAttribute('stroke', COL.crit);
      const A = MAP.nodes[1];
      svgEl('rect', { x: (A.x + MAP.nodes[2].x) / 2 - 3, y: A.y - 3, width: 6, height: 6, fill: COL.rack, stroke: COL.crit }, svg);
    }
    paint();
    $('dj-info').innerHTML = 'Başlangıç: d(' + MAP.nodes[f].n + ') = 0, diğerleri ∞. Her adımda ziyaret edilmemiş en küçük d seçilir (dizi taraması, öncelik kuyruğu yok). Maliyet = yol uzunluğu (px, 1 px = 0,1 m); her yolun iki yönü ayrı şerittir (gidiş ve dönüş aynı uzunluk); kapalı / engelli yol ∞; park ve üs bağlantıları yalnız uçtaysa.';
  }
  function paint(lastU, relaxed) {
    MAP.nodes.forEach((n, i) => {
      const E = G.nEls[i];
      E.d.textContent = st.dist[i] < Infinity ? st.dist[i] : '';
      E.c.setAttribute('fill', st.done[i] ? COL.r1 : (st.dist[i] < Infinity ? COL.card2 : COL.card));
      E.c.setAttribute('stroke', i === lastU ? COL.text : (i === st.t ? COL.warn : COL.dim));
      E.c.setAttribute('stroke-width', i === lastU || i === st.t ? 2 : 1);
    });
    MAP.edges.forEach((e, i) => {
      if (($('dj-l2').checked && (i === 12 || i === 13)) || ($('dj-obs').checked && i === 1)) { return; }
      G.eEls[i].setAttribute('stroke', relaxed && relaxed.includes(i) ? COL.dim : COL.axis);
    });
  }
  function step() {
    if (st.fin) { return; }
    const n = MAP.nodes.length;
    let u = -1;
    for (let i = 0; i < n; i++) {
      st.cmp++;
      if (!st.done[i] && st.dist[i] < Infinity && (u < 0 || st.dist[i] < st.dist[u])) { u = i; }
    }
    st.k++;
    if (u < 0) {
      st.fin = true;
      $('dj-info').innerHTML = '<b>Yol yok.</b> Robot 1 s\'de bir yeniden dener; 2 s sonra yüksüzse işi kuyruğa döner, yüklüyse park yerinde teslim yolunu bekler; şeritte duruyorsa güvenlik şeridine çekilip şeridi açar. YR engeli kaldırınca yeniden denenir (A-08).';
      paint();
      return;
    }
    st.done[u] = true;
    const relaxed = [];
    const upd = [];
    if (u !== st.t) {
      for (const q of MAP.adj[u]) {
        const c = costOf(q.e, st.f, st.t);
        if (c === null || st.done[q.to]) { continue; }
        relaxed.push(q.e);
        if (st.dist[u] + c < st.dist[q.to]) {
          st.dist[q.to] = st.dist[u] + c;
          st.prev[q.to] = u;
          upd.push(MAP.nodes[q.to].n + ' = ' + st.dist[q.to]);
        }
      }
    }
    paint(u, relaxed);
    if (u === st.t) {
      st.fin = true;
      const path = [];
      for (let v = st.t; v >= 0; v = st.prev[v]) { path.unshift(v); }
      for (let i = 1; i < path.length; i++) {
        const e = MAP.edgeBetween(path[i - 1], path[i]);
        G.eEls[e].setAttribute('stroke', COL.warn);
        G.eEls[e].setAttribute('stroke-width', MAP.edges[e].corr ? 7 : 4);
      }
      $('dj-info').innerHTML = '<b>Hedef seçildi, rota hazır:</b> ' + path.map(v => MAP.nodes[v].n).join(' → ') + ' · uzunluk ' + st.dist[st.t] + ' px (' + fmt(st.dist[st.t] / 10, 1) + ' m) · ' + st.k + ' adım, ' + st.cmp + ' karşılaştırma (üst sınır 21 × 21 = 441). ROUTE mesajı en çok 24 düğüm taşır.';
      return;
    }
    $('dj-info').innerHTML = 'Adım ' + st.k + ': <b>' + MAP.nodes[u].n + '</b> seçildi (d = ' + st.dist[u] + '). ' + (upd.length ? 'Güncellenen: ' + upd.join(', ') : 'Daha kısa yol bulunmadı.');
  }
  [selF, selT, $('dj-l2'), $('dj-obs')].forEach(x => x.addEventListener('change', () => { playing = false; reset(); }));
  $('dj-step').addEventListener('click', () => { playing = false; step(); });
  $('dj-play').addEventListener('click', () => { if (st.fin) { reset(); } playing = true; });
  $('dj-reset').addEventListener('click', () => { playing = false; reset(); });
  reset();
  /* Wait-for grafiği: AT-04 deneyindeki döngü (önleme kapalı: R1 Z1'de, R2 Z2'de, ikisi de B2'nin durma çizgisinde) */
  const wsvg = $('wf');
  const RB = [{ id: 1, x: 95, y: 60 }, { id: 2, x: 285, y: 60 }, { id: 3, x: 95, y: 195 }, { id: 4, x: 285, y: 195 }, { id: 5, x: 190, y: 195 }];
  const WE = [[1, 2, 'Z2 (R2)'], [2, 1, 'Z1 (R1)'], [3, 1, 'Z1 (R1)'], [4, 2, 'Z2 (R2)']];
  const wdefs = svgEl('defs', {}, wsvg);
  const wmk = svgEl('marker', { id: 'wfa', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto' }, wdefs);
  svgEl('path', { d: 'M0,0 L10,5 L0,10 z', fill: COL.dim }, wmk);
  const weEls = WE.map((w, i) => {
    const A = RB[w[0] - 1];
    const B = RB[w[1] - 1];
    const l = Math.hypot(B.x - A.x, B.y - A.y);
    const ux = (B.x - A.x) / l;
    const uy = (B.y - A.y) / l;
    const sh = i < 2 ? -9 : 0;                      // karşılıklı iki ok üst üste binmesin: her ok kendi solunda
    const line = svgEl('line', { x1: A.x + ux * 20 - uy * sh, y1: A.y + uy * 20 + ux * sh, x2: B.x - ux * 22 - uy * sh, y2: B.y - uy * 22 + ux * sh, stroke: COL.axis, 'stroke-width': 2, 'marker-end': 'url(#wfa)' }, wsvg);
    const side = i < 2 ? -22 : 13;
    svgEl('text', { x: (A.x + B.x) / 2 - uy * side, y: (A.y + B.y) / 2 + ux * side + 3, 'font-size': 10, fill: COL.dim, 'text-anchor': 'middle',
      stroke: COL.plane, 'stroke-width': 3, 'paint-order': 'stroke' }, wsvg, w[2]);
    return line;
  });
  const rbEls = RB.map(r => {
    const c = svgEl('circle', { cx: r.x, cy: r.y, r: 17, fill: COL.card, stroke: ROBOT_COL[r.id], 'stroke-width': 3 }, wsvg);
    svgEl('text', { x: r.x, y: r.y + 4.5, 'text-anchor': 'middle', 'font-size': 13, 'font-weight': 600, fill: COL.text }, wsvg, 'R' + r.id);
    return c;
  });
  const WSTEPS = [
    { txt: 'Her 100 ms: 500 ms\'den uzun GRANT bekleyen r için, need kümesindeki ilk dolu kaynağın sahibi s ise r → s kenarı eklenir. Her robotun en çok bir oku vardır, döngüler ayrıktır. (Önleme kapalı: R1 Z1\'e, R2 Z2\'ye girdi; ikisi de B2\'nin durma çizgisinde. R5 beklemiyor.)', col: {}, ed: [] },
    { txt: 'R1\'den ok izlenir: R1 ziyaret listesinde (gri).', col: { 1: 'gray' }, ed: [] },
    { txt: 'R1 → R2: R1 need = {B2, Z2}; Z2 R2\'de.', col: { 1: 'gray', 2: 'gray' }, ed: [0] },
    { txt: '<b>R2 → R1: R2 need = {B2, Z1}; Z1 R1\'de, R1 zaten listede → döngü: R1 → R2 → R1.</b> Aynı döngü 500 ms içinde yeniden görülürse bir kez sayılır. deadlocks++, TRACE DEADLOCK.', col: { 1: 'cyc', 2: 'cyc' }, ed: [0, 1], cyc: true },
    { txt: 'Aday sırası: görevli YR en son > yüksüz > iş önceliği düşük > beklemesi en yeni > büyük kimlik. İkisi de yüksüz ve normal işte; en yeni bekleyen <b>R2</b> ilk aday.', col: { 1: 'cyc', 2: 'victim' }, ed: [0, 1], cyc: true },
    { txt: 'Dar geçitte güvenlik şeridi yoktur ama şerit iki yönlüdür: kurban <b>geri çekilir</b> (BACKOFF): Z2\'de yön değiştirir, C2\'ye döner, çekişilen Z1 hariç yeniden planlanır (batı döngüsünden gider). Z2 boşalınca R1 {B2, Z2} alır. Normal koridordaki bir kurban ise önce DETOUR, olmazsa güvenlik şeridine çekilme dener; hiçbiri olmazsa 100 ms sonra tekrar.', col: { 1: 'gray', 2: 'free' }, ed: [0], gone: [1] },
    { txt: 'R3 → R1 ve R4 → R2 döngü değildir: yalnız beklerler. Önleme açıkken R1 A2\'nin durma çizgisinde {A2, Z1, B2, Z2, C2, çıkış şeridi} zincirini birlikte ister: R2 bölgeye girmişse R1 dışarıda bekler, bu döngü hiç kurulmaz. Fiziksel olarak işgal edilmiş kaynak zaman aşımıyla boşaltılmaz.', col: {}, ed: [2, 3], gone: [1] },
  ];
  let wi = 0;
  let wplay = false;
  let wacc = 0;
  function wpaint() {
    const s = WSTEPS[wi];
    RB.forEach((r, i) => {
      const k = s.col[r.id];
      rbEls[i].setAttribute('fill', k === 'gray' ? '#3a3a3a' : (k === 'cyc' ? 'rgba(220,60,61,.28)' : (k === 'victim' ? 'rgba(251,179,21,.35)' : COL.card)));
    });
    weEls.forEach((l, i) => {
      const gone = s.gone && s.gone.includes(i);
      l.setAttribute('opacity', gone ? 0.15 : 1);
      l.setAttribute('stroke', s.ed.includes(i) ? (s.cyc && i < 2 ? COL.crit : COL.text) : COL.axis);
    });
    $('wf-info').innerHTML = '<b>' + (wi + 1) + '/' + WSTEPS.length + '</b> · ' + s.txt;
  }
  $('wf-step').addEventListener('click', () => { wplay = false; wi = Math.min(WSTEPS.length - 1, wi + 1); wpaint(); });
  $('wf-play').addEventListener('click', () => { if (wi >= WSTEPS.length - 1) { wi = 0; } wplay = true; wacc = 0; wpaint(); });
  $('wf-reset').addEventListener('click', () => { wplay = false; wi = 0; wpaint(); });
  wpaint();
  /* Dispatcher yaşlandırma */
  const dpBox = $('dp');
  let dpT = 0;
  let dpPlay = false;
  let dpJobs;
  let dpLog;
  function dpReset() {
    dpT = 0;
    dpJobs = [{ id: 1, prio: 0, enq: 0, st: 'P' }];
    dpLog = [];
    dpRender();
  }
  function dpScore(j, t) { return 10 * j.prio + Math.min(t - j.enq, 60); }
  function dpStep(t0, t1) {
    for (let t = Math.floor(t0) + 1; t <= Math.floor(t1); t++) {
      if (t % 3 === 1) { dpJobs.push({ id: dpJobs.length + 1, prio: 1, enq: t, st: 'P' }); }
      if (t === 2) { dpJobs.push({ id: dpJobs.length + 1, prio: 0, enq: t, st: 'P' }); }
      if (t % 3 === 0) {
        const pend = dpJobs.filter(j => j.st === 'P').sort((a, b) => dpScore(b, t) - dpScore(a, t) || a.id - b.id);
        if (pend.length) {
          pend[0].st = 'A';
          pend[0].at = t;
          dpLog.push('t = ' + t + ' s: robot boşaldı → <b>' + (pend[0].prio ? 'A' : 'N') + pend[0].id + '</b> (skor ' + dpScore(pend[0], t) + (pend[1] ? ', ikinci ' + (pend[1].prio ? 'A' : 'N') + pend[1].id + ' = ' + dpScore(pend[1], t) : '') + ')');
        }
      }
    }
  }
  function dpRender() {
    const pend = dpJobs.filter(j => j.st === 'P').sort((a, b) => dpScore(b, dpT) - dpScore(a, dpT) || a.id - b.id);
    let h = '<div class="src">t = ' + fmt(dpT, 1) + ' s · bekleyen ' + pend.length + '</div><div style="display:grid;grid-template-columns:54px 1fr 40px;gap:4px 8px;align-items:center;margin:6px 0">';
    pend.slice(0, 8).forEach(j => {
      const sc = dpScore(j, dpT);
      h += '<div class="mono">' + (j.prio ? 'A' : 'N') + j.id + '</div><div class="meter"><i style="width:' + Math.min(100, sc / 25 * 100) + '%;background:' + (j.prio ? COL.r2 : COL.r1) + '"></i></div><div class="mono">' + fmt(sc, 1) + '</div>';
    });
    h += '</div>';
    dpBox.innerHTML = h + '<div class="legend"><span><i class="sw" style="background:' + COL.r1 + '"></i>N = normal iş</span><span><i class="sw" style="background:' + COL.r2 + '"></i>A = acil iş (+10)</span></div>';
    const n1 = dpJobs[0];
    $('dp-info').innerHTML = dpLog.slice(-4).join('<br>') + (n1.st === 'A' ? '<br><b>N1 ' + n1.at + ' s bekledi ve atandı</b>: eşit skorda küçük id kazanır. Yaşlandırma olmasaydı acil akış sürdükçe N1 hiç atanmazdı (açlık).' : '');
  }
  $('dp-play').addEventListener('click', () => { if (dpT >= 18) { dpReset(); } dpPlay = !dpPlay; $('dp-play').textContent = dpPlay ? '❚❚ Durdur' : '▶ Oynat'; });
  $('dp-reset').addEventListener('click', () => { dpPlay = false; $('dp-play').textContent = '▶ Oynat'; dpReset(); });
  dpReset();
  /* A-06: şerit modeli. Koridor = iki araç şeridi (sağdan trafik) + ortada güvenlik şeridi; kavşak tek kapasiteli. */
  const rsvg = $('rs');
  const RY = 72;                      // yol ekseni
  const NX = { X: 40, M: 190, Y: 340 };
  const LN = { E: RY + 9, W: RY - 9, S: RY };   // doğuya giden şerit (güney), batıya giden (kuzey), güvenlik (orta)
  svgEl('rect', { x: 20, y: RY - 15, width: 340, height: 30, fill: '#2c2c2c' }, rsvg);
  svgEl('rect', { x: 20, y: RY - 4, width: 340, height: 8, fill: '#1e1e1e' }, rsvg);
  [RY - 4, RY + 4].forEach(y => svgEl('line', { x1: 20, y1: y, x2: 360, y2: y, stroke: COL.warn, 'stroke-opacity': 0.45, 'stroke-width': 0.8 }, rsvg));
  const SEGS = {
    XMe: [[58, LN.E], [172, LN.E]], MYe: [[208, LN.E], [322, LN.E]], YMw: [[322, LN.W], [208, LN.W]], MXw: [[172, LN.W], [58, LN.W]],
    XMs: [[58, LN.S], [172, LN.S]], MYs: [[208, LN.S], [322, LN.S]],
  };
  const sgEls = {};
  for (const k in SEGS) {
    const g = SEGS[k];
    sgEls[k] = svgEl('line', { x1: g[0][0], y1: g[0][1], x2: g[1][0], y2: g[1][1], stroke: 'transparent', 'stroke-width': 3 }, rsvg);
  }
  const bxEls = {};
  for (const k in NX) {
    bxEls[k] = svgEl('rect', { x: NX[k] - 15, y: RY - 15, width: 30, height: 30, rx: 2, fill: '#333', stroke: '#444', 'stroke-width': 2 }, rsvg);
    svgEl('text', { x: NX[k], y: RY - 22, 'text-anchor': 'middle', 'font-size': 11, fill: COL.dim }, rsvg, k);
  }
  svgEl('text', { x: 115, y: RY + 32, 'text-anchor': 'middle', 'font-size': 9.5, fill: COL.dim }, rsvg, '→ doğu şeridi (güney) · orta: güvenlik');
  svgEl('text', { x: 265, y: RY - 22, 'text-anchor': 'middle', 'font-size': 9.5, fill: COL.dim }, rsvg, '← batı şeridi (kuzey)');
  const RIDS = [1, 2, 3, 7];
  const rr = {};
  RIDS.forEach(id => {
    const g = svgEl('g', { opacity: 0 }, rsvg);
    if (id === 7) { svgEl('rect', { x: -8, y: -8, width: 16, height: 16, fill: ROBOT_COL[7], stroke: COL.plane, 'stroke-width': 2 }, g); }
    else { svgEl('circle', { r: 8, fill: ROBOT_COL[id], stroke: COL.plane, 'stroke-width': 2 }, g); }
    svgEl('text', { y: 3.5, 'text-anchor': 'middle', 'font-size': 9, 'font-weight': 700, fill: COL.plane }, g, id === 7 ? 'Y1' : String(id));
    rr[id] = g;
  });
  const P = {
    xe: [58, LN.E], me: [172, LN.E], mye: [208, LN.E], ye: [322, LN.E], yw: [322, LN.W], mw: [208, LN.W], mxw: [172, LN.W], xw: [58, LN.W],
    s1: [312, LN.S], Yc: [NX.Y, RY], offE: [372, LN.E], offW: [8, LN.W], offY: [372, LN.S], in0: [8, LN.E],
  };
  // Her adım: süre, robotların başlangıç → bitiş konumu, ayrılmış kaynaklar (segment / kutu → robot), açıklama
  const SC = [
    { d: 1.4, mv: { 1: ['xe', 'xe'], 2: ['yw', 'yw'] }, res: { XMe: 1, YMw: 2 }, t: 'Her yolun iki yönü ayrı şerittir (sağdan trafik), ortada güvenlik şeridi vardır; yolda aynı anda en çok 3 robot olur. R1 doğuya, R2 batıya gidiyor.' },
    { d: 1.8, mv: { 1: ['xe', 'me'], 2: ['yw', 'mw'] }, res: { XMe: 1, YMw: 2 }, t: 'Aynı yolda karşılıklı ama ayrı şeritlerde: çatışma yok. İkisi de kendi şeridinin <b>durma çizgisinde</b> durur; kavşağın içinde beklenmez.' },
    { d: 1.6, mv: { 1: ['me', 'me'], 2: ['mw', 'mw'] }, res: { XMe: 1, YMw: 2, M: 1, MYe: 1 }, t: 'R1: need = {M kutusu, M→Y şeridi} ikisi de boş → <b>GRANT</b>, ikisi birlikte (atomik). R2: need = {M, M→X} → M R1\'de → WAIT, durma çizgisinde.' },
    { d: 1.4, mv: { 1: ['me', 'mye'], 2: ['mw', 'mw'] }, res: { YMw: 2, M: 1, MYe: 1 }, t: 'R1 kavşağı geçer; X→M şeridini kavşağa girince, M kutusunu M→Y şeridine geçince bırakır.' },
    { d: 1.6, mv: { 1: ['mye', 'ye'], 2: ['mw', 'mxw'] }, res: { MYe: 1, M: 2, MXw: 2 }, t: 'M boşaldı → R2 {M, M→X} alır, geçer. R1 Y\'nin durma çizgisine varır; Y\'den sonraki şerit dolu olduğundan bekler.' },
    { d: 1.6, mv: { 1: ['ye', 'ye'], 2: ['mxw', 'offW'], 7: ['in0', 'me'] }, res: { MYe: 1, XMe: 7, Y: 9 }, t: 'Arkadan <b>YR1</b> geliyor: görevi Y\'nin ötesindeki düşen malzeme. YR1: need = {M, M→Y}; M→Y şeridi duran R1\'de.' },
    { d: 1.4, mv: { 1: ['ye', 's1'], 7: ['me', 'me'] }, res: { MYe: 1, MYs: 1, XMe: 7, Y: 9 }, t: 'YR1 1 s\'den uzun bekledi ve önündeki robot duruyor → <b>yol verme</b>: R1 güvenlik şeridine çekilir ({güvenlik şeridi} ayrılır, M→Y şeridi bırakılır).' },
    { d: 1.8, mv: { 1: ['s1', 's1'], 7: ['me', 'ye'] }, res: { MYs: 1, M: 7, MYe: 7, Y: 9 }, t: 'Şerit boşaldı → YR1 {M, M→Y} alır, R1\'in yanından geçer. Hiçbir an iki robot aynı şeritte ya da kutuda değildir (I1).' },
    { d: 1.6, mv: { 1: ['s1', 's1'], 7: ['ye', 'offE'] }, res: { MYs: 1, Y: 7 }, t: 'Y boşalınca YR1 {Y, çıkış} alır ve görevine gider.' },
    { d: 1.8, mv: { 1: ['s1', 'offY'] }, res: { MYs: 1, Y: 1 }, t: 'R1 kendi şeridine geri dönmez: güvenlik şeridi de kavşağa açılır, R1 oradan {Y, çıkış} alıp devam eder. Bitti: çarpışma yok, kavşakta bekleme yok.' },
  ];
  let ri = 0;
  let rk = 0;
  let rplay = false;
  function rsPaint() {
    const s = SC[ri];
    const f = Math.min(1, rk / s.d);
    const ease = f < 0.5 ? 2 * f * f : 1 - Math.pow(-2 * f + 2, 2) / 2;
    RIDS.forEach(id => {
      const m = s.mv[id];
      if (!m) { rr[id].setAttribute('opacity', 0); return; }
      const a = P[m[0]];
      const b = P[m[1]];
      rr[id].setAttribute('opacity', 1);
      rr[id].setAttribute('transform', 'translate(' + (a[0] + (b[0] - a[0]) * ease) + ',' + (a[1] + (b[1] - a[1]) * ease) + ')');
    });
    for (const k in sgEls) { sgEls[k].setAttribute('stroke', s.res[k] ? ROBOT_COL[s.res[k]] : 'transparent'); }
    for (const k in bxEls) {
      const o = s.res[k];
      bxEls[k].setAttribute('stroke', o === 9 ? COL.dim : (o ? ROBOT_COL[o] : '#444'));
      bxEls[k].setAttribute('stroke-dasharray', o === 9 ? '3 2' : '');
    }
    $('rs-info').innerHTML = '<b>' + (ri + 1) + '/' + SC.length + '</b> · ' + s.t + '<br><span class="src">Renkli şerit / kutu çerçevesi = o robota ayrılmış kaynak; kesikli çerçeve = başka bir robotun işi (Y meşgul).</span>';
  }
  $('rs-play').addEventListener('click', () => { if (ri >= SC.length - 1 && rk >= SC[ri].d) { ri = 0; } rk = 0; rplay = true; rsPaint(); });
  $('rs-step').addEventListener('click', () => { rplay = false; ri = (ri + 1) % SC.length; rk = SC[ri].d; rsPaint(); });
  rsPaint();
  SECTIONS.algo = {
    tick(dt) {
      if (playing) {
        acc += dt;
        if (acc > 0.55) { acc = 0; step(); if (st.fin) { playing = false; } }
      }
      if (wplay) {
        wacc += dt;
        if (wacc > 2.2) { wacc = 0; if (wi < WSTEPS.length - 1) { wi++; wpaint(); } else { wplay = false; } }
      }
      if (dpPlay) {
        const t0 = dpT;
        dpT = Math.min(18, dpT + dt * 1.5);
        dpStep(t0, dpT);
        dpRender();
        if (dpT >= 18) { dpPlay = false; $('dp-play').textContent = '▶ Oynat'; }
      }
      if (rplay) {
        rk += dt;
        if (rk >= SC[ri].d) {
          if (ri < SC.length - 1) { ri++; rk = 0; } else { rplay = false; rk = SC[ri].d; }
        }
        rsPaint();
      }
    },
  };
})();
