// A-08 planlayıcı: senaryo testleri (SC-PL-01..10), rastgele dünyalarda özellik testleri ve JS = C girdisi.
//   node test_pl_js.js gen   <pl_in.txt> <pl_js_out.txt>   10 senaryo + 5000 rastgele sorgu; JS sonucunu yazar, denetler
//   node test_pl_js.js check <pl_js_out.txt> <pl_c_out.txt>  planner_test.c'nin sonucunu satır satır karşılaştırır (HT-PL-08)
'use strict';
const fs = require('fs');
const path = require('path');
const ALGO = path.join(__dirname, '..', '..', 'tools', 'html', '19_algo');
const D = require(path.join(ALGO, 'common', 'depot.js'));
const P = require(path.join(ALGO, 'a08_rota', 'scen.js'));

const RANDOM_N = 5000;
let fails = 0;
function check(ok, id, what) {
  if (!ok) { console.error('FAIL ' + id + ': ' + what); fails++; }
  return ok;
}

/* Sorgu satırı: robot from to n_ex ex... rs[63] ro[63] closed[63] edge_obs[22] (carrier home)×8 */
function queryLine(w, robot, from, to, ex) {
  const v = [robot, from, to, ex.length].concat(ex, w.rs, w.ro, w.closed, w.edge_obs);
  for (let r = 1; r <= D.W_ROBOTS; r++) v.push(w.robot[r].carrier, w.robot[r].home);
  return Array.from(v).join(' ');
}
const resultLine = rt => (rt ? ['1', rt.node.length].concat(rt.node, rt.cost).join(' ') : '0');
const names = node => node.map(i => D.NODES[i].name).join(' ');

/* Bağımsız en küçük maliyet: aynı adım maliyetiyle Bellman-Ford (Dijkstra'nın arama doğruluğu). */
function bellmanFord(w, robot, from, to, ex) {
  const n = D.NODES.length, dist = new Array(n).fill(Infinity);
  dist[from] = 0;
  for (let it = 0; it < n - 1; it++) {
    let changed = false;
    D.EDGES.forEach((E, e) => {
      [[E.a, E.b], [E.b, E.a]].forEach(([u, v]) => {
        if (dist[u] === Infinity) return;
        const c = D.hop_cost_why(w, robot, e, u, v, from, to, ex).c;
        if (c !== Infinity && dist[u] + c < dist[v]) { dist[v] = dist[u] + c; changed = true; }
      });
    });
    if (!changed) break;
  }
  return dist[to];
}

/* Rota geçerli mi: uçlar, bağlı kenarlar, sonlu adımlar, maliyet = adımların toplamı, yuva yalnız uçta. */
function validRoute(w, robot, from, to, ex, rt) {
  const nd = rt.node;
  if (nd[0] !== from || nd[nd.length - 1] !== to || nd.length > D.ROUTE_MAX) return 'uçlar/uzunluk';
  let sum = 0;
  for (let i = 1; i < nd.length; i++) {
    const e = D.map_edge_between(nd[i - 1], nd[i]);
    if (e < 0) return 'bağlı değil ' + nd[i - 1] + '-' + nd[i];
    const c = D.hop_cost_why(w, robot, e, nd[i - 1], nd[i], from, to, ex).c;
    if (c === Infinity) return '∞ adım';
    sum += c;
    const t = D.NODES[nd[i]].type;
    if (i < nd.length - 1 && (t === D.NODE.PARK || t === D.NODE.BASE)) return 'yuvadan geçiş';
  }
  return sum === rt.cost ? '' : 'maliyet ' + sum + ' != ' + rt.cost;
}

/* Tohumlu üreteç (mulberry32): her koşu aynı dünyaları üretir. */
function rng(seed) {
  return function () {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* Gerçekçi rastgele dünya: her robot bir konum + en çok 5 ayrılmış kaynak; %5 robot belirsiz; L2 %30;
   engel yalnız koridor ve dar geçitlerde (e0..e13); planlanan robot from kutusunda. */
function randomQuery(R) {
  const w = D.world_new();
  const ri = n => Math.floor(R() * n);
  const robot = 1 + ri(8);
  /* Yalnız gerçekte istenen uçlar: taşıyıcı üsse, YR park yuvasına ve başkasının üssüne planlanmaz. */
  const ok = n => { const t = D.NODES[n].type; return robot < D.YR_FIRST ? t !== D.NODE.BASE : (t !== D.NODE.PARK && (t !== D.NODE.BASE || n === w.robot[robot].home)); };
  const pick = () => { let n; do { n = ri(21); } while (!ok(n)); return n; };
  const from = pick(), to = pick();
  const lanes = [];
  for (let e = 0; e < 14; e++) { lanes.push(D.map_lane(e, 0)); if (D.EDGES[e].kind === D.EK.CORR) lanes.push(D.map_lane(e, 1)); }
  const pool = [...Array(21).keys()].concat(lanes);
  w.rs[from] = D.RS.OCCUPIED;
  w.ro[from] = robot;
  for (let r = 1; r <= 8; r++) {
    if (r === robot) continue;
    const unc = R() < 0.05;
    const k = ri(6);
    for (let j = 0; j <= k; j++) {
      const x = pool[ri(pool.length)];
      if (w.ro[x] !== 0) continue;
      w.ro[x] = r;
      w.rs[x] = unc ? D.RS.UNCERTAIN : (j === 0 ? D.RS.OCCUPIED : D.RS.RESERVED);
    }
  }
  if (R() < 0.3) { w.closed[D.map_lane(D.Z1, 0)] = 1; w.closed[D.B2] = 1; w.closed[D.map_lane(D.Z2, 0)] = 1; }
  let id = 1;
  for (let e = 0; e < 14; e++) if (R() < 0.08) w.edge_obs[e] = id++;
  const ex = [];
  if (R() < 0.2) { const m = 1 + ri(2); for (let j = 0; j < m; j++) ex.push(pool[ri(pool.length)]); }
  return { w, robot, from, to, ex };
}

const [mode, f1, f2] = process.argv.slice(2);
if (mode === 'gen') {
  const qs = [], outs = [];
  P.SCEN.forEach(sc => {
    const w = P.build(sc);
    const rt = D.planner_route(w, sc.robot, sc.from, sc.to, null);
    const got = rt ? names(rt.node) : null;
    const ok = check(got === sc.expect.route && (rt ? rt.cost : 0) === sc.expect.cost, sc.id,
                     'beklenen ' + sc.expect.route + ' / ' + sc.expect.cost + ', bulunan ' + got + ' / ' + (rt ? rt.cost : 0));
    const bf = bellmanFord(w, sc.robot, sc.from, sc.to, null);
    check((rt ? rt.cost : Infinity) === bf, sc.id, 'Bellman-Ford ' + bf);
    if (ok) {
      console.log('PASS ' + sc.id + ' ' + sc.title + ': ' + (rt ? got + ', maliyet ' + rt.cost + ', uzunluk ' + D.route_len(rt.node) : 'yol yok (0)'));
    }
    qs.push(queryLine(w, sc.robot, sc.from, sc.to, []));
    outs.push(resultLine(rt));
  });
  const R = rng(20261205);
  let found = 0, none = 0, worse = 0, maxN = 0;
  for (let i = 0; i < RANDOM_N; i++) {
    const q = randomQuery(R);
    const rt = D.planner_route(q.w, q.robot, q.from, q.to, q.ex);
    const bf = bellmanFord(q.w, q.robot, q.from, q.to, q.ex);
    if (rt) {
      found++;
      maxN = Math.max(maxN, rt.node.length);
      const bad = validRoute(q.w, q.robot, q.from, q.to, q.ex, rt);
      check(bad === '', 'HT-PL-08', 'sorgu ' + i + ': geçersiz rota (' + bad + ')');
      if (!check(rt.cost === bf, 'HT-PL-08', 'sorgu ' + i + ': Dijkstra ' + rt.cost + ', Bellman-Ford ' + bf)) worse++;
    } else {
      none++;
      check(bf === Infinity, 'HT-PL-08', 'sorgu ' + i + ': Dijkstra yol bulamadı, Bellman-Ford ' + bf);
    }
    qs.push(queryLine(q.w, q.robot, q.from, q.to, q.ex));
    outs.push(resultLine(rt));
  }
  if (worse === 0 && fails === 0) {
    console.log('PASS HT-PL-08a ' + RANDOM_N + ' rastgele sorgu: ' + found + ' rota geçerli ve en ucuz (Bellman-Ford ile aynı), ' +
                none + ' yolsuz sorguda Bellman-Ford da yol bulmadı; en uzun rota ' + maxN + ' düğüm (sınır ' + D.ROUTE_MAX + ')');
  }
  fs.writeFileSync(f1, qs.join('\n') + '\n');
  fs.writeFileSync(f2, outs.join('\n') + '\n');
  if (fails) process.exit(1);
} else if (mode === 'check') {
  const js = fs.readFileSync(f1, 'utf8').replace(/\r/g, '').trim().split('\n');
  const c = fs.readFileSync(f2, 'utf8').replace(/\r/g, '').trim().split('\n');
  if (js.length !== c.length) { console.error('FAIL HT-PL-08: satır sayısı JS ' + js.length + ', C ' + c.length); process.exit(1); }
  for (let i = 0; i < js.length; i++) {
    if (js[i] !== c[i]) { console.error('FAIL HT-PL-08 sorgu ' + (i + 1) + '\n  JS: ' + js[i] + '\n  C : ' + c[i]); process.exit(1); }
  }
  console.log('PASS HT-PL-08b depot.js = planner.c: ' + js.length + ' sorgunun rotası ve maliyeti satır satır aynı');
} else {
  console.error('kullanım: node test_pl_js.js gen|check ...');
  process.exit(2);
}
