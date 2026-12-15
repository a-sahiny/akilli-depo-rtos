// 17/01 sayfası: sekme görüntüleri, her senaryoyu sonuna kadar sürüp sayaçları yazar, konsol hataları
const { chromium } = require('playwright');
const path = require('path');
const { pathToFileURL } = require('url');
const ROOT = path.resolve(__dirname, '..', '..', '..');
const OUT = path.join(__dirname, 'out');
require('fs').mkdirSync(OUT, { recursive: true });
(async () => {
  const b = await chromium.launch(); const pg = await b.newPage({ viewport: { width: 1360, height: 900 }, deviceScaleFactor: 1 });
  const errs = []; pg.on('console', m => { if (m.type() === 'error') errs.push(m.text()); }); pg.on('pageerror', e => errs.push(String(e)));
  await pg.goto(pathToFileURL(process.env.PAGE || path.join(ROOT, 'docs', '17_Yazilim', '01_crc16_frame', 'crc16_frame.html')).href);
  const tabs = ['genel', 'bicim', 'crc', 'fsm', 'resync', 'zaman', 'encode', 'test', 'kod'];
  for (const t of tabs) { await pg.click(`nav button[data-s="${t}"]`); await pg.waitForTimeout(150); await pg.screenshot({ path: path.join(OUT, `17_${t}.png`), fullPage: true }); }
  // her senaryoyu sonuna kadar sür, sayaçları oku
  await pg.click('nav button[data-s="fsm"]');
  const ids = await pg.$$eval('#f-scen button', bs => bs.map(b => b.dataset.id));
  for (const id of ids) {
    await pg.click(`#f-scen button[data-id="${id}"]`);
    let guard = 0; while (!(await pg.$eval('#f-step', e => e.disabled)) && guard++ < 400) { await pg.click('#f-op'); }
    const cnt = await pg.$eval('#f-cnt', e => e.innerText.replace(/\n/g, ' '));
    const log = await pg.$eval('#f-log', e => e.innerText.split('\n').reverse().map(l => l.split(' ').slice(0, 1).join('')).join(','));
    console.log(id.padEnd(8), cnt, '|', log);
  }
  // bayt bayt: swallow senaryosunda rewind/copy anlatımı ve bir ara ekran
  await pg.click('#f-scen button[data-id="nested"]');
  for (let i = 0; i < 200; i++) { await pg.click('#f-step'); const t = await pg.$eval('#f-say', e => e.innerText); if (/geri sarıldı/.test(t)) { console.log('rewind adımı', i, t.slice(0, 160)); break; } }
  await pg.screenshot({ path: path.join(OUT, '17_fsm_nested.png'), fullPage: true });
  // oluşturucudan bit bozma
  await pg.click('nav button[data-s="bicim"]'); await pg.click('#b-flip'); await pg.click('#f-op');
  console.log('flip:', await pg.$eval('#f-desc', e => e.innerText));
  console.log('hatalar:', errs.length ? errs : 'yok');
  await b.close();
})();
