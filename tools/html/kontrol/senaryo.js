// Depo senaryoları (15 animasyonlu_mimari.html): AT-04 dar bölge kilitlenmesi (önleme açık/kapalı), R3 sensör kesme, orta deprem
const { chromium } = require('playwright');
const path = require('path');
const { pathToFileURL } = require('url');
const ROOT = path.resolve(__dirname, '..', '..', '..');
const OUT = path.join(__dirname, 'out');
require('fs').mkdirSync(OUT, { recursive: true });
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push('pageerror: ' + e.message));
  await p.goto(pathToFileURL(process.env.PAGE || path.join(ROOT, 'docs', '15_Animasyonlu_Mimari', 'animasyonlu_mimari.html')).href);
  const out = await p.evaluate(() => {
    const res = {};
    const logs = () => [...document.querySelectorAll('#d-log div')].map(d => d.textContent).reverse();
    function demo(prev) {
      document.getElementById('d-prevent').checked = prev;
      document.getElementById('d-dead').click();
      const W = DEPO.world();
      let boxWait = 0;
      for (let i = 0; i < 30 / 0.02; i++) {
        DEPO.step(1);
        for (let k = 1; k <= 2; k++) { const r = W.robots[k]; if (!r.move && r.pose.k === 'lane' && (r.pose.e === 12 || r.pose.e === 13) && r.waitT > 0) { boxWait += 0.02; } }
      }
      return { dl: W.stats.deadlocks, unres: W.stats.unresolved, pulls: W.stats.pulls, det: W.stats.detours, viol: W.stats.viol, boxWait: +boxWait.toFixed(2),
        at: [1, 2, 3, 4].map(k => { const r = W.robots[k]; return 'R' + k + ':' + r.state + '@' + (r.pose.k === 'node' ? MAP.nodes[r.pose.n].n : r.pose.k + r.pose.e); }).join(' '),
        log: logs().filter(l => /DEADLOCK|kurban|çekildi|DETOUR|AT-04/.test(l)).slice(0, 8) };
    }
    res.prevent_on = demo(true);
    res.prevent_off = demo(false);
    document.getElementById('d-prevent').checked = true;
    // R3 sensör kesme
    document.getElementById('d-reset').click();
    let W = DEPO.world();
    W.rng = mulberry32(5);
    for (let i = 0; i < 120 / 0.02; i++) { if (i === 500 || i === 1500) { document.getElementById('d-r3').click(); } DEPO.step(1); }
    res.r3cut = { done: W.stats.done, viol: W.stats.viol, dl: W.stats.deadlocks, log: logs().filter(l => /R3/.test(l)).slice(0, 4) };
    // orta deprem
    document.getElementById('d-reset').click();
    W = DEPO.world();
    W.rng = mulberry32(9);
    let maxL = 0;
    for (let i = 0; i < 200 / 0.02; i++) { if (i === 500) { document.getElementById('d-quake2').click(); } DEPO.step(1); maxL = Math.max(maxL, W.level); }
    res.mid = { done: W.stats.done, viol: W.stats.viol, maxL: maxL, obs: W.stats.obsTotal };
    return res;
  });
  for (const k in out) { console.log(k, JSON.stringify(out[k], null, 0)); }
  console.log('ERRORS', errs.length, errs.join('\n'));
  await b.close();
})();
