// 16 öğretici: node ekran_16.js genel yol:3 acma:9 ...  (sekme[:adım]) -> out/tut_<sekme><adım>.png
const { chromium } = require('playwright');
const path = require('path');
const { pathToFileURL } = require('url');
const ROOT = path.resolve(__dirname, '..', '..', '..');
const OUT = path.join(__dirname, 'out');
require('fs').mkdirSync(OUT, { recursive: true });
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 1 });
  const errs = [];
  p.on('pageerror', e => errs.push('pageerror: ' + e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  await p.goto(pathToFileURL(process.env.PAGE || path.join(ROOT, 'docs', '16_Deprem_Yol_Acma', 'deprem_yol_acma.html')).href);
  await p.waitForTimeout(500);
  const secs = process.argv.slice(2);
  for (const s of secs) {
    const [id, steps] = s.split(':');
    await p.click('#nav button[data-s="' + id + '"]');
    await p.waitForTimeout(300);
    for (let i = 0; i < (+steps || 0); i++) { await p.click('#ct-' + id + ' button:nth-child(3)'); await p.click('#ct-' + id + ' button:nth-child(3)'); }
    await p.waitForTimeout(300);
    await p.screenshot({ path: path.join(OUT, 'tut_' + id + (steps || '') + '.png'), fullPage: true });
  }
  console.log('ERR', errs.length, errs.join('\n'));
  await b.close();
})();
