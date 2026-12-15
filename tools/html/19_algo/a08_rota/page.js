/* A-08 sayfası: rota laboratuvarı. Planlayıcıyı depot.js (= planner.c) çalıştırır; log dizisindeki her Dijkstra adımı
   haritada ve kod görünümünde aynı anda gösterilir. Haritaya tıklayarak şerit/kutu durumu değiştirilebilir. */
(function () {
'use strict';
const { el, CodeView, VarView, fitCanvas, reduced } = ALGO;
const D = DEPOT, S = PLSCEN;
ALGO.reveal();

/* Adım türü → planner.c çapası (build.py bu tabloyu tarar: tanımsız ya da kullanılmayan çapa sayfayı durdurur). */
const A = {
  init: { a: 'pl.init' }, min: { a: 'pl.min' }, pick: { a: 'pl.pick' }, empty: { a: 'pl.empty' }, stop: { a: 'pl.stop' },
  call: { a: 'pl.call' }, keep: { a: 'pl.keep' }, relax: { a: 'pl.relax' }, none: { a: 'pl.none' }, done: { a: 'pl.done' },
  spend: { a: 'pl.spend' }, base: { a: 'pl.base' }, park: { a: 'pl.park' }, exs: { a: 'pl.exs' }, spur: { a: 'pl.spur' },
  x: { a: 'pl.x' }, obs: { a: 'pl.obs' }, ex: { a: 'pl.ex' }, closed: { a: 'pl.closed' }, unc: { a: 'pl.unc' },
  lane: { a: 'pl.lane' }, box: { a: 'pl.box' }, st: { a: 'pl.st' }, cost: { a: 'pl.cost' }
};
const COL = { bg: '#070A12', lane: '#34405A', safe: '#2A3550', box: '#1A2438', boxL: '#4A5878', txt: '#A6B1C4', rack: '#1B2840',
              occ: '#E07A80', res: '#E2B65C', unc: '#8A93A6', item: '#E2B65C', zone: 'rgba(224,122,128,.18)', done: '#2F4A3A',
              tree: '#6FB8CC', route: '#6FB8CC', cur: '#E2B65C', ok: '#9DBF7E', inf: '#E07A80', car: '#6FB8CC', yr: '#74C2A4' };
const LO = 6;
const nm = i => D.NODES[i].name;
const big = v => (v === Infinity ? '∞' : String(v));

let w = null;            // düzenlenebilir dünya
let robot = 1, from = 0, to = 12;
let steps = [], si = -1, result = null;
let play = false, timer = 0, anim = null, raf = 0;
let custom = false, scIdx = 0;

const code = CodeView(document.getElementById('cvCode'), CODE, CODE.blocks.map(b => b.id));
const vars = VarView(document.getElementById('cvVars'));
const cv = document.getElementById('cvMap');
const bPlay = document.getElementById('bPlay');
const chipBox = document.getElementById('scChips');
const selR = document.getElementById('selRobot'), selF = document.getElementById('selFrom'), selT = document.getElementById('selTo');
const bZone = document.getElementById('bZone');

S.SCEN.forEach((sc, i) => {
  const b = el('button', 'chip', sc.title);
  b.type = 'button';
  b.addEventListener('click', () => loadScen(i));
  chipBox.appendChild(b);
});
D.NODES.forEach((n, i) => { selF.appendChild(new Option(n.name, i)); selT.appendChild(new Option(n.name, i)); });

/* ---------- planlama ve adımlar ---------- */
function plan() {
  stop();
  const log = [];
  result = D.planner_route(w, robot, from, to, null, null, log);
  steps = buildSteps(log);
  si = -1;
  anim = null;
  code.clear();
  code.show(0);
  vars.show('Oynat ya da Adım ile Dijkstra\'yı izleyin. "Sonuca git" bütün adımları uygular.', {});
  document.getElementById('roRes').textContent = result ? result.cost + ' (' + D.route_len(result.node) + ' px)' : 'yol yok';
  document.getElementById('roSteps').textContent = '0 / ' + steps.length;
  render();
}

function hopVars(L) {
  const E = D.EDGES[L.e];
  const v = { 'u → v': nm(L.u) + ' → ' + nm(L.v), kenar: 'e' + L.e + ' (' + ['koridor', 'dar geçit', 'park/üs bağlantısı'][E.kind] + ', ' + E.len + ' px)' };
  if (L.x !== undefined) v['şerit x'] = D.res_name(L.x);
  return v;
}
function costText(L) {
  const parts = [];
  if (L.lane) parts.push(L.lane + ' (şerit başkasında ' + (L.lane === 2 ? 'dolu' : 'ayrılmış') + ')');
  if (L.box) parts.push('1 (' + nm(L.v) + ' kutusu başkasında)');
  if (L.st) parts.push('1 (' + nm(L.v) + ' istasyon, hedef değil)');
  return L.len + ' × (1' + (parts.length ? ' + ' + parts.join(' + ') : '') + ') = ' + L.c;
}

function buildSteps(log) {
  const out = [];
  for (const L of log) {
    if (L.k === 'init') {
      out.push({ L, mark: A.init.a, trail: [], txt: 'Başlangıç: dist[' + nm(L.from) + '] = 0, diğer bütün düğümler ∞. Hedef ' + nm(L.to) + '.',
                 v: { robot: rn(robot), başlangıç: nm(L.from), hedef: nm(L.to) } });
    } else if (L.k === 'pick') {
      out.push({ L, mark: A.pick.a, trail: [A.min.a], txt: 'Kesinleşmemiş düğümler arasında dist\'i en küçük olan seçildi: ' + nm(L.u) + ' (' + L.d + '). Bundan sonra değeri değişmez (eşitlikte küçük indeksli).',
                 v: { u: nm(L.u) + ' (indeks ' + L.u + ')', 'dist[u]': L.d } });
    } else if (L.k === 'stop') {
      out.push({ L, mark: A.stop.a, trail: [], txt: 'Seçilen düğüm hedef: en ucuz yol bulundu, arama durur.', v: { u: nm(L.u) } });
    } else if (L.k === 'empty') {
      out.push({ L, mark: A.empty.a, trail: [], txt: 'Ulaşılabilir, kesinleşmemiş düğüm kalmadı: hedefe yol yok.', v: {} });
    } else if (L.k === 'none') {
      out.push({ L, mark: A.none.a, trail: [], txt: 'dist[hedef] = ∞: planlayıcı 0 döner (yol yok). Ne yapılacağı "Yol yoksa" bölümünde.', v: { sonuç: 'yol yok' } });
    } else if (L.k === 'done') {
      out.push({ L, mark: A.done.a, trail: [], txt: 'Rota önceki düğümler (prev) geriye izlenerek çıkarıldı. Robot rotayı izliyor.',
                 v: { rota: L.node.map(nm).join(' → '), maliyet: L.cost, uzunluk: D.route_len(L.node) + ' px' } });
    } else if (L.k === 'hop') {
      const v = hopVars(L);
      const res = (txt, mark, trail) => out.push({ L, mark, trail: [A.call.a].concat(trail || []), txt, v });
      v['dist[v] önce'] = big(L.old);
      switch (L.why) {
        case 'spur_end': res(nm(L.v) + ' yuvasının bağlantısı: yuva ne başlangıç ne hedef → ∞. Rotalar başka yuvadan geçmez.', A.spend.a); break;
        case 'base': res(nm(L.v) + ' başka YR\'nin üssü → ∞.', A.base.a, [A.spend.a]); break;
        case 'park': res(nm(L.v) + ' park yuvası, YR park yuvasına girmez → ∞.', A.park.a, [A.spend.a]); break;
        case 'ex_slot': res(nm(L.v) + ' dışlama listesinde → ∞.', A.exs.a, [A.spend.a]); break;
        case 'obs': res('e' + L.e + ' kenarında engel: iki araç şeridi de kapalı → ∞ (görevli YR\'nin son adımı rotaya planlayıcı dışında eklenir).', A.obs.a, [A.x.a]); break;
        case 'ex': res('Şerit ya da kutu dışlama listesinde → ∞.', A.ex.a, [A.x.a]); break;
        case 'closed': v.kaynak = D.res_name(L.at); res(D.res_name(L.at) + ' kapalı (L2) ve sahibi bu robot değil → ∞.', A.closed.a, [A.x.a, A.ex.a]); break;
        case 'uncertain': v.kaynak = D.res_name(L.at); res(D.res_name(L.at) + ' belirsiz (konumu bilinmeyen robotun) → ∞.', A.unc.a, [A.x.a, A.ex.a]); break;
        default: {
          const trail = L.why === 'spur' ? [A.spur.a] : [A.x.a].concat(L.lane ? [A.lane.a] : [], L.box ? [A.box.a] : [], L.st ? [A.st.a] : [], [A.cost.a]);
          v['adım maliyeti c'] = L.why === 'spur' ? L.len + ' (bağlantı, ceza yok)' : costText(L);
          v['dist[u] + c'] = L.du + ' + ' + L.c + ' = ' + (L.du + L.c);
          if (L.upd) {
            res(nm(L.v) + ' için daha ucuz yol: dist = ' + L.nd + ', önceki = ' + nm(L.u) + '.', A.relax.a, trail);
          } else {
            res(L.done ? nm(L.v) + ' zaten kesinleşti, değişmez.' : nm(L.v) + ' için bu yol ucuz değil (' + big(L.old) + ' kalır).', A.keep.a, trail);
          }
        }
      }
    }
  }
  return out;
}
const rn = r => (r >= 7 ? 'YR' + (r - 6) : 'R' + r);

/* i. adıma kadar Dijkstra durumu. */
function stateAt(i) {
  const n = D.NODES.length;
  const st = { dist: new Array(n).fill(Infinity), prev: new Array(n).fill(-1), done: new Array(n).fill(0), cur: -1, hop: null, route: null };
  for (let k = 0; k <= i && k < steps.length; k++) {
    const L = steps[k].L;
    if (L.k === 'init') st.dist[L.from] = 0;
    else if (L.k === 'pick') { st.done[L.u] = 1; st.cur = L.u; }
    else if (L.k === 'hop') { if (L.upd) { st.dist[L.v] = L.nd; st.prev[L.v] = L.u; } }
    else if (L.k === 'done') st.route = L.node;
    st.hop = L.k === 'hop' ? L : null;
  }
  return st;
}

function showStep(i) {
  si = i;
  const s = steps[i];
  code.clear();
  code.trail(s.trail);
  code.mark(s.mark);
  vars.show((i + 1) + '/' + steps.length + ' · ' + s.txt, s.v);
  document.getElementById('roSteps').textContent = (i + 1) + ' / ' + steps.length;
  if (s.L.k === 'done') startAnim(s.L.node);
  render();
}

function stepOnce() {
  if (si + 1 >= steps.length) { stop(); return false; }
  showStep(si + 1);
  return true;
}
function stop() {
  play = false;
  clearTimeout(timer);
  bPlay.textContent = 'Oynat';
}
function loop() {
  if (!play) return;
  if (!stepOnce()) return;
  const sp = parseFloat(document.getElementById('speed').value);
  timer = setTimeout(loop, 700 / sp);
}

/* ---------- robot animasyonu ---------- */
function startAnim(node) {
  cancelAnimationFrame(raf);
  const pts = routePts(node);
  if (reduced || pts.length < 2) { anim = { pts, p: 1 }; return; }
  let len = 0;
  for (let k = 1; k < pts.length; k++) len += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
  anim = { pts, len, p: 0, t0: performance.now() };
  const tick = t => {
    anim.p = Math.min(1, (t - anim.t0) / 1000 * 70 / anim.len);
    drawMap();
    if (anim.p < 1) raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
}
function routePts(node) {
  const pts = [[D.NODES[node[0]].x, D.NODES[node[0]].y]];
  for (let k = 1; k < node.length; k++) {
    const u = node[k - 1], v = node[k], e = D.map_edge_between(u, v), E = D.EDGES[e];
    if (E.kind === D.EK.CORR) {
      const d = E.a === u ? 0 : 1;
      pts.push(lanePt(e, d, 0, LO), lanePt(e, d, E.len - 2 * D.HB, LO));
    }
    pts.push([D.NODES[v].x, D.NODES[v].y]);
  }
  return pts;
}
function along(pts, p) {
  let len = 0;
  const seg = [];
  for (let k = 1; k < pts.length; k++) { const l = Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]); seg.push(l); len += l; }
  let d = p * len;
  for (let k = 0; k < seg.length; k++) {
    if (d <= seg[k] || k === seg.length - 1) {
      const f = seg[k] ? Math.min(1, d / seg[k]) : 1;
      return [pts[k][0] + (pts[k + 1][0] - pts[k][0]) * f, pts[k][1] + (pts[k + 1][1] - pts[k][1]) * f];
    }
    d -= seg[k];
  }
  return pts[pts.length - 1];
}

/* ---------- çizim ---------- */
function lanePt(e, d, c, off) {
  const E = D.EDGES[e], P = D.NODES[E.a], Q = D.NODES[E.b];
  const ux = (Q.x - P.x) / E.len, uy = (Q.y - P.y) / E.len, rx = -uy, ry = ux;
  if (d === 0) return [P.x + (D.HB + c) * ux + off * rx, P.y + (D.HB + c) * uy + off * ry];
  return [Q.x - (D.HB + c) * ux - off * rx, Q.y - (D.HB + c) * uy - off * ry];
}
function laneSeg(e, d) {
  const E = D.EDGES[e], off = E.kind === D.EK.CORR ? LO : 0;
  return [lanePt(e, d, 0, off), lanePt(e, d, E.len - 2 * D.HB, off)];
}
function line(g, p, q) { g.beginPath(); g.moveTo(p[0], p[1]); g.lineTo(q[0], q[1]); g.stroke(); }
function arrow(g, p, q, col, wdt) {
  g.strokeStyle = col; g.fillStyle = col; g.lineWidth = wdt; line(g, p, q);
  const a = Math.atan2(q[1] - p[1], q[0] - p[0]);
  g.beginPath(); g.moveTo(q[0], q[1]);
  g.lineTo(q[0] - 6 * Math.cos(a - 0.45), q[1] - 6 * Math.sin(a - 0.45));
  g.lineTo(q[0] - 6 * Math.cos(a + 0.45), q[1] - 6 * Math.sin(a + 0.45));
  g.closePath(); g.fill(); g.lineWidth = 1;
}

let K = 1;
const RACKS = [[52, 46, 158, 104], [182, 46, 288, 104], [52, 128, 158, 186], [182, 128, 288, 186]];
function drawMap() {
  const W = Math.max(340, cv.clientWidth || 340);
  K = W / 352;
  const { g } = fitCanvas(cv, Math.round(250 * K));
  const r0 = g.getTransform().a;
  g.setTransform(r0 * K, 0, 0, r0 * K, 6 * r0 * K, 6 * r0 * K);
  g.fillStyle = COL.bg; g.fillRect(-6, -6, 352, 250);
  g.textAlign = 'center'; g.textBaseline = 'middle';
  const st = si >= 0 ? stateAt(si) : stateAt(-1);
  RACKS.forEach((r, i) => {
    g.fillStyle = COL.rack; g.fillRect(r[0], r[1], r[2] - r[0], r[3] - r[1]);
    g.fillStyle = '#56627A'; g.font = '7px JetBrains Mono, Consolas, monospace'; g.fillText('RAF' + (i + 1), (r[0] + r[2]) / 2, (r[1] + r[3]) / 2);
  });
  if (w.closed[D.B2]) {
    g.fillStyle = COL.zone; g.fillRect(158, 40, 24, 164);
    g.strokeStyle = COL.occ; g.setLineDash([3, 2]); g.strokeRect(158, 40, 24, 164); g.setLineDash([]);
  }
  /* şeritler ve durumları */
  D.EDGES.forEach((E, e) => {
    if (E.kind === D.EK.SPUR) {
      const P = D.NODES[E.a], Q = D.NODES[E.b], ux = (Q.x - P.x) / E.len, uy = (Q.y - P.y) / E.len;
      g.strokeStyle = COL.lane; g.lineWidth = 1;
      line(g, [P.x + D.HB * ux, P.y + D.HB * uy], [Q.x - D.HB * ux, Q.y - D.HB * uy]);
      return;
    }
    const dirs = E.kind === D.EK.CORR ? [0, 1] : [0];
    if (E.kind === D.EK.CORR) { g.strokeStyle = COL.safe; g.setLineDash([2, 3]); line(g, lanePt(e, 0, 0, 0), lanePt(e, 0, E.len - 2 * D.HB, 0)); g.setLineDash([]); }
    dirs.forEach(d => {
      const x = D.map_lane(e, d), s = laneSeg(e, d);
      const other = w.ro[x] !== 0 && w.ro[x] !== robot;
      g.lineWidth = E.kind === D.EK.NARROW ? 2 : 1.2;
      g.strokeStyle = E.kind === D.EK.NARROW ? '#7A6A4A' : COL.lane;
      if (other && w.rs[x] === D.RS.OCCUPIED) { g.strokeStyle = COL.occ; g.lineWidth = 3; }
      else if (other && w.rs[x] === D.RS.RESERVED) { g.strokeStyle = COL.res; g.lineWidth = 2.5; g.setLineDash([4, 2]); }
      else if (w.rs[x] === D.RS.UNCERTAIN && w.ro[x] !== robot) { g.strokeStyle = COL.unc; g.lineWidth = 2.5; g.setLineDash([1, 2]); }
      line(g, s[0], s[1]);
      g.setLineDash([]); g.lineWidth = 1;
    });
    if (w.edge_obs[e]) {
      const P = D.NODES[E.a], Q = D.NODES[E.b], cx = (P.x + Q.x) / 2, cy = (P.y + Q.y) / 2;
      g.fillStyle = COL.item; g.fillRect(cx - 5, cy - 5, 10, 10);
      g.strokeStyle = '#0B0F1A'; g.strokeRect(cx - 4.5, cy - 4.5, 9, 9);
    }
  });
  /* kısa yol ağacı (prev) */
  g.strokeStyle = COL.tree; g.globalAlpha = 0.55; g.lineWidth = 1.5;
  st.prev.forEach((u, v) => { if (u >= 0) { const s = hopPts(u, v); line(g, s[0], s[1]); } });
  g.globalAlpha = 1; g.lineWidth = 1;
  /* incelenen adım */
  if (st.hop) {
    const s = hopPts(st.hop.u, st.hop.v);
    if (st.hop.c === Infinity) {
      g.strokeStyle = COL.inf; g.lineWidth = 2; g.setLineDash([3, 2]); line(g, s[0], s[1]); g.setLineDash([]);
      const m = [(s[0][0] + s[1][0]) / 2, (s[0][1] + s[1][1]) / 2];
      g.beginPath(); g.moveTo(m[0] - 4, m[1] - 4); g.lineTo(m[0] + 4, m[1] + 4); g.moveTo(m[0] + 4, m[1] - 4); g.lineTo(m[0] - 4, m[1] + 4); g.stroke(); g.lineWidth = 1;
    } else {
      arrow(g, s[0], s[1], st.hop.upd ? COL.ok : '#8A93A6', 2.5);
      const m = [(s[0][0] + s[1][0]) / 2, (s[0][1] + s[1][1]) / 2];
      pill(g, m[0], m[1] - 9, '+' + st.hop.c, st.hop.upd ? COL.ok : '#8A93A6');
    }
  }
  /* rota */
  if (st.route) {
    const pts = routePts(st.route);
    g.strokeStyle = COL.route; g.lineWidth = 3; g.globalAlpha = 0.9;
    g.beginPath(); g.moveTo(pts[0][0], pts[0][1]); pts.forEach(p => g.lineTo(p[0], p[1])); g.stroke();
    g.globalAlpha = 1; g.lineWidth = 1;
  }
  /* kutular, mesafeler */
  D.NODES.forEach((n, i) => {
    const other = w.ro[i] !== 0 && w.ro[i] !== robot;
    g.fillStyle = st.done[i] ? COL.done : COL.box;
    g.fillRect(n.x - 9, n.y - 9, 18, 18);
    let edge = w.closed[i] ? COL.occ : COL.boxL;
    if (other && w.rs[i] === D.RS.OCCUPIED) edge = COL.occ;
    if (w.rs[i] === D.RS.UNCERTAIN && w.ro[i] !== robot) edge = COL.unc;
    g.strokeStyle = edge; g.lineWidth = other ? 2 : 1; g.strokeRect(n.x - 8.5, n.y - 8.5, 17, 17); g.lineWidth = 1;
    if (i === st.cur) { g.strokeStyle = COL.cur; g.lineWidth = 2; g.strokeRect(n.x - 11, n.y - 11, 22, 22); g.lineWidth = 1; }
    if (i === to) { g.strokeStyle = COL.ok; g.setLineDash([2, 2]); g.strokeRect(n.x - 12.5, n.y - 12.5, 25, 25); g.setLineDash([]); }
    g.fillStyle = COL.txt; g.font = '6.5px JetBrains Mono, Consolas, monospace';
    g.fillText(n.name, n.x, n.y + 0.5);
    if (si >= 0 && st.dist[i] !== Infinity) {
      const right = n.x < 315;
      pill(g, n.x + (right ? 17 : -17), n.y - 12, String(st.dist[i]), st.done[i] ? COL.ok : '#8A93A6');
    }
  });
  /* robotlar: planlanan + başka robotların dolu kaynakları */
  for (let x = 0; x < D.MAP_RES; x++) {
    if (w.ro[x] === 0 || w.ro[x] === robot || w.rs[x] !== D.RS.OCCUPIED) continue;
    let p;
    if (x < 21) p = [D.NODES[x].x, D.NODES[x].y];
    else { const e = Math.floor((x - 21) / 3), d = (x - 21) % 3; if (d === 2) continue; const E = D.EDGES[e]; p = lanePt(e, d, (E.len - 2 * D.HB) / 2, E.kind === D.EK.CORR ? LO : 0); }
    bot(g, p, w.ro[x]);
  }
  let rp = [D.NODES[from].x, D.NODES[from].y];
  if (anim) rp = along(anim.pts, anim.p);
  bot(g, rp, robot, true);
}
function hopPts(u, v) {
  const e = D.map_edge_between(u, v), E = D.EDGES[e];
  if (E.kind === D.EK.SPUR) {
    const P = D.NODES[u], Q = D.NODES[v], l = Math.hypot(Q.x - P.x, Q.y - P.y), ux = (Q.x - P.x) / l, uy = (Q.y - P.y) / l;
    return [[P.x + D.HB * ux, P.y + D.HB * uy], [Q.x - D.HB * ux, Q.y - D.HB * uy]];
  }
  return laneSeg(e, E.a === u ? 0 : 1);
}
function pill(g, x, y, t, col) {
  g.font = 'bold 7px JetBrains Mono, Consolas, monospace';
  const wd = g.measureText(t).width + 6;
  g.fillStyle = 'rgba(7,10,18,.85)'; g.fillRect(x - wd / 2, y - 5, wd, 10);
  g.fillStyle = col; g.fillText(t, x, y + 0.5);
}
function bot(g, p, r, main) {
  g.fillStyle = r >= 7 ? COL.yr : (main ? COL.car : COL.occ);
  if (r >= 7) g.fillRect(p[0] - 5, p[1] - 5, 10, 10);
  else { g.beginPath(); g.arc(p[0], p[1], 5, 0, Math.PI * 2); g.fill(); }
  g.fillStyle = '#0B0F1A'; g.font = 'bold 6px JetBrains Mono, Consolas, monospace';
  g.fillText(r >= 7 ? 'Y' + (r - 6) : String(r), p[0], p[1] + 0.5);
}

function render() {
  drawMap();
  const st = si >= 0 ? stateAt(si) : stateAt(-1);
  const box = document.getElementById('distTbl');
  box.textContent = '';
  D.NODES.forEach((n, i) => {
    const d = el('div', st.done[i] ? 'dn' : (st.dist[i] !== Infinity ? 'fr' : ''));
    d.appendChild(el('b', '', n.name));
    d.appendChild(el('span', '', big(st.dist[i]) + (st.prev[i] >= 0 ? ' ← ' + nm(st.prev[i]) : '')));
    box.appendChild(d);
  });
}

/* ---------- senaryo ve düzenleme ---------- */
function loadScen(i) {
  scIdx = i;
  custom = false;
  const sc = S.SCEN[i];
  w = S.build(sc);
  robot = sc.robot; from = sc.from; to = sc.to;
  syncControls();
  document.getElementById('scNote').textContent = sc.note;
  document.getElementById('scExp').textContent = 'Beklenen (elle hesap, ' + sc.id + '): ' + (sc.expect.route ? sc.expect.route.replace(/ /g, ' → ') + ' · maliyet ' + sc.expect.cost : 'yol yok');
  Array.from(chipBox.children).forEach((c, j) => c.setAttribute('aria-pressed', j === i ? 'true' : 'false'));
  plan();
}
function syncControls() {
  selR.value = String(robot); selF.value = String(from); selT.value = String(to);
  bZone.setAttribute('aria-pressed', w.closed[D.B2] ? 'true' : 'false');
}
function edited(what) {
  custom = true;
  Array.from(chipBox.children).forEach(c => c.setAttribute('aria-pressed', 'false'));
  document.getElementById('scNote').textContent = 'Kendi dünyanız: ' + what + '. Haritada şeride ya da kutuya tıklayarak durumunu değiştirin.';
  document.getElementById('scExp').textContent = '';
  plan();
}
function moveRobot(r, f) {
  if (w.ro[from] === robot) { w.rs[from] = 0; w.ro[from] = 0; }
  robot = r; from = f;
  w.rs[from] = D.RS.OCCUPIED; w.ro[from] = robot;
}
selR.addEventListener('change', () => { moveRobot(parseInt(selR.value, 10), from); edited(rn(robot) + ' planlanıyor'); });
selF.addEventListener('change', () => { moveRobot(robot, parseInt(selF.value, 10)); edited('başlangıç ' + nm(from)); });
selT.addEventListener('change', () => { to = parseInt(selT.value, 10); edited('hedef ' + nm(to)); });
bZone.addEventListener('click', () => {
  const on = w.closed[D.B2] ? 0 : 1;
  w.closed[D.map_lane(D.Z1, 0)] = on; w.closed[D.B2] = on; w.closed[D.map_lane(D.Z2, 0)] = on;
  syncControls();
  edited(on ? 'L2: dar bölge kapalı' : 'dar bölge açık');
});

/* Tıklama: en yakın kutu (10 px) ya da şerit (5 px). Şerit: boş → dolu (R2) → ayrılmış (R2) → belirsiz (R2) → engel → boş.
   Kutu: boş → dolu (R3) → belirsiz (R3) → boş. */
cv.addEventListener('click', ev => {
  const b = cv.getBoundingClientRect();
  const px = (ev.clientX - b.left) / K - 6, py = (ev.clientY - b.top) / K - 6;
  let best = null;
  D.NODES.forEach((n, i) => { const d = Math.hypot(n.x - px, n.y - py); if (d < 11 && (!best || d < best.d)) best = { d, node: i }; });
  if (!best) {
    D.EDGES.forEach((E, e) => {
      if (E.kind === D.EK.SPUR) return;
      (E.kind === D.EK.CORR ? [0, 1] : [0]).forEach(dd => {
        const s = laneSeg(e, dd), d = segDist(px, py, s[0], s[1]);
        if (d < 5 && (!best || d < best.d)) best = { d, e, dd };
      });
    });
  }
  if (!best) return;
  if (best.node !== undefined) {
    const x = best.node;
    if (x === from) return;
    if (w.ro[x] === 0) { w.rs[x] = D.RS.OCCUPIED; w.ro[x] = 3; }
    else if (w.rs[x] === D.RS.OCCUPIED) w.rs[x] = D.RS.UNCERTAIN;
    else { w.rs[x] = 0; w.ro[x] = 0; }
    edited(nm(x) + ' kutusu değişti');
    return;
  }
  const x = D.map_lane(best.e, best.dd), e = best.e;
  if (w.edge_obs[e]) { w.edge_obs[e] = 0; }
  else if (w.ro[x] === 0) { w.rs[x] = D.RS.OCCUPIED; w.ro[x] = 2; }
  else if (w.rs[x] === D.RS.OCCUPIED) w.rs[x] = D.RS.RESERVED;
  else if (w.rs[x] === D.RS.RESERVED) w.rs[x] = D.RS.UNCERTAIN;
  else { w.rs[x] = 0; w.ro[x] = 0; w.edge_obs[e] = 1; }
  edited(D.res_name(x) + ' değişti');
});
function segDist(px, py, p, q) {
  const dx = q[0] - p[0], dy = q[1] - p[1], l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((px - p[0]) * dx + (py - p[1]) * dy) / l)) : 0;
  return Math.hypot(px - (p[0] + t * dx), py - (p[1] + t * dy));
}

bPlay.addEventListener('click', () => {
  if (play) { stop(); return; }
  if (si + 1 >= steps.length) plan();
  play = true;
  bPlay.textContent = 'Duraklat';
  loop();
});
document.getElementById('bStep').addEventListener('click', () => { stop(); stepOnce(); });
document.getElementById('bEnd').addEventListener('click', () => { stop(); if (steps.length) showStep(steps.length - 1); });
document.getElementById('bReset').addEventListener('click', () => { if (custom) plan(); else loadScen(scIdx); });
window.addEventListener('resize', () => drawMap());
loadScen(0);
})();
