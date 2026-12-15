// Depo modeli soak testi (15 animasyonlu_mimari.html): node soak.js <normal|quake|mid> <saniye> <tohum...>
// Örnek: node soak.js quake 400 1 2 3   -> her tohum için JSON satırı + hata sayısı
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
  p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  await p.goto(pathToFileURL(process.env.PAGE || path.join(ROOT, 'docs', '15_Animasyonlu_Mimari', 'animasyonlu_mimari.html')).href);
  const mode = process.argv[2];
  const secs = +process.argv[3];
  const seeds = process.argv.slice(4).map(Number);
  const out = await p.evaluate(([mode, secs, seeds]) => {
    const res = [];
    for (const seed of seeds) {
      document.getElementById('d-reset').click();
      const W = DEPO.world();
      W.rng = mulberry32(seed);
      let clearT = -1, doneAtClear = 0, maxStuck = 0, who = '';
      const last = {};
      for (let i = 0; i < secs / 0.02; i++) {
        if (i === 500 && mode === 'quake') { document.getElementById('d-quake').click(); }
        if (i === 500 && mode === 'mid') { document.getElementById('d-quake2').click(); }
        DEPO.step(1);
        const bins = W.robots[7].bin.length + W.robots[8].bin.length;
        if (mode === 'quake' && i > 1500 && clearT < 0 && !W.obst.length && !bins && W.level === 0) { clearT = W.t; doneAtClear = W.stats.done; }
        if (i % 50 === 0) {
          for (let k = 1; k <= 8; k++) {
            const r = W.robots[k];
            const q = DEPO.posOf(r);
            const key = Math.round(q[0]) + '|' + Math.round(q[1]) + '|' + r.state;
            const busy = r.state !== 'PARKED' && r.state !== 'BASE' && !r.resume;
            if (!last[k] || last[k].key !== key || !busy) { last[k] = { key, t: W.t }; }
            const s = W.t - last[k].t;
            if (s > maxStuck) { maxStuck = s; who = (k > 6 ? 'YR' + (k - 6) : 'R' + k) + ' ' + r.state + ' ' + r.pose.k + (r.pose.k === 'node' ? r.pose.n : 'e' + r.pose.e) + ' t' + W.t.toFixed(0); }
          }
        }
      }
      const bins = W.robots[7].bin.length + W.robots[8].bin.length;
      res.push({ seed, done: W.stats.done, obs: W.stats.obsTotal, clearT: +clearT.toFixed(1), after: W.stats.done - doneAtClear, viol: W.stats.viol, dl: W.stats.deadlocks,
        unres: W.stats.unresolved, pulls: W.stats.pulls, det: W.stats.detours, stalls: W.stats.stalls, maxStuck: +maxStuck.toFixed(1), who, obstLeft: W.obst.length, bins });
    }
    return res;
  }, [mode, secs, seeds]);
  out.forEach(o => console.log(JSON.stringify(o)));
  console.log('ERRORS', errs.length, errs.slice(0, 5).join('\n'));
  await b.close();
})();
