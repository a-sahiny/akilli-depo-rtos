// 15 animasyonlu_mimari.html: her sekmenin ekran görüntüsü (out/s_<sekme>.png) ve konsol hataları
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
  p.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') errs.push(m.type() + ': ' + m.text()); });
  p.on('pageerror', e => errs.push('pageerror: ' + e.message));
  await p.goto(pathToFileURL(process.env.PAGE || path.join(ROOT, 'docs', '15_Animasyonlu_Mimari', 'animasyonlu_mimari.html')).href);
  await p.waitForTimeout(800);
  const secs = ['mimari','zaman','durum','depo','algo','protokol','watchdog','imu','test'];
  for (const s of secs) {
    await p.click(`#nav button[data-s="${s}"]`);
    if (s === 'mimari') { await p.click('#arch-scen button:nth-child(2)'); await p.waitForTimeout(4000); }
    else if (s === 'depo') { await p.waitForTimeout(6000); }
    else if (s === 'protokol') { await p.click('#pr-scen button:nth-child(5)'); await p.waitForTimeout(6000); }
    else if (s === 'algo') { await p.click('#dj-play'); await p.click('#wf-play'); await p.click('#rs-play'); await p.waitForTimeout(5000); }
    else if (s === 'watchdog') { await p.waitForTimeout(1500); await p.click('#wd-inj button:nth-child(1)'); await p.waitForTimeout(3000); }
    else if (s === 'imu') { await p.click('#im-syn'); await p.waitForTimeout(5000); }
    else { await p.waitForTimeout(1500); }
    await p.screenshot({ path: path.join(OUT, `s_${s}.png`), fullPage: true });
  }
  console.log('ERRORS:', errs.length); errs.slice(0, 30).forEach(e => console.log(e));
  await b.close();
})();
