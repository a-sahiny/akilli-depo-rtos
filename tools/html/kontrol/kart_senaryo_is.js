// Kart modu sayfası (pc/pc_kart_modu.html) senaryolarının iş sıklığı (PC-K34..K36, 14.12.2026, H-124): senaryonun setJobs değeri
// "Yeni iş" listesinde var mı, senaryo başlayınca iş gelmeye devam ediyor mu. Simülasyon modunda koşar (kart gerekmez).
// Kullanım: node tools/html/kontrol/kart_senaryo_is.js   (PAGE ortam değişkeni başka bir sayfa sürümünü sınar)
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const ROOT = path.resolve(__dirname, '..', '..', '..');
const PAGE = process.env.PAGE || path.join(ROOT, 'pc', 'pc_kart_modu.html');
const WAIT_MS = 10000;                  // senaryo başladıktan sonra beklenen süre: 3 s aralıkla en az 2 iş

// Senaryo kimliği (listedeki sıra) ve beklenen iş aralığı; adlar sayfadaki senaryo listesinden denetlenir.
const AKAN = [[2, 'Deprem M 6,8', 3000], [3, 'Deprem M 7,0', 3000], [5, 'STOP', 3000], [6, 'Robot seçimi', 3000]];
const ESKI = [[0, 'Normal akış', 4000], [1, 'Yoğun yük', 2000], [4, 'Kilitlenme', 2000]];

const sonuc = [];
const yaz = (id, ok, ayrinti) => { sonuc.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + id + ' ' + ayrinti); };

(async () => {
  // PC-K34: kaynaktaki setJobs değerleri listede mi (üretilmiş sayfa, yani kartın kullanıcısının açtığı dosya)
  const html = fs.readFileSync(PAGE, 'utf8');
  const sel = html.match(/<select id="selJobs">([\s\S]*?)<\/select>/);
  const secenek = sel ? [...sel[1].matchAll(/<option value="(\d+)"/g)].map(m => +m[1]) : [];
  const istenen = [...new Set([...html.matchAll(/setJobs\((\d+)\)/g)].map(m => +m[1]))];
  const eksik = istenen.filter(v => !secenek.includes(v));
  yaz('PC-K34', sel !== null && istenen.length > 0 && eksik.length === 0,
      'liste [' + secenek.join(', ') + '], senaryoların istediği [' + istenen.join(', ') + '], eksik [' + eksik.join(', ') + ']');

  const b = await chromium.launch();
  const hatalar = [];
  async function kos(i, ad, bekle) {
    const p = await b.newPage();
    p.on('pageerror', e => hatalar.push(ad + ': ' + e.message));
    await p.goto(pathToFileURL(PAGE).href);
    const varsayilan = await p.$eval('#selJobs', s => s.value);
    const secenekAdi = await p.$eval('#selScen', (s, k) => (s.options[k] ? s.options[k].textContent : ''), i);
    await p.evaluate(() => KM.start());
    await p.waitForFunction(() => !document.getElementById('bScen').disabled, null, { timeout: 5000 });
    await p.selectOption('#selScen', String(i));
    const n0 = await p.evaluate(() => KM.stats().events);
    await p.click('#bScen');
    await p.waitForTimeout(bekle);
    const deger = await p.$eval('#selJobs', s => s.value);
    const yeni = await p.evaluate(n => KM.eventLog(KM.stats().events - n).filter(e => e.txt.startsWith('Yeni iş ')).length, n0);
    await p.close();
    return { varsayilan, secenekAdi, deger, yeni };
  }
  // PC-K35: iş üretimi durmamalı
  let ok35 = true;
  const d35 = [];
  for (const [i, ad, v] of AKAN) {
    const r = await kos(i, ad, WAIT_MS);
    const ok = r.secenekAdi.startsWith(ad) && r.deger === String(v) && r.yeni >= 2;
    ok35 = ok35 && ok;
    d35.push(ad + ': kutu "' + r.deger + '", 10 s\'de yeni iş ' + r.yeni + (ok ? '' : ' (BEKLENEN ' + v + ', ≥ 2)'));
  }
  yaz('PC-K35', ok35, d35.join('; '));
  // PC-K36: eski senaryolar ve varsayılan değişmedi
  let ok36 = true;
  const d36 = [];
  for (const [i, ad, v] of ESKI) {
    const r = await kos(i, ad, 1500);
    const ok = r.secenekAdi.startsWith(ad) && r.deger === String(v) && r.varsayilan === '4000';
    ok36 = ok36 && ok;
    d36.push(ad + ': kutu "' + r.deger + '" (açılışta "' + r.varsayilan + '")' + (ok ? '' : ' (BEKLENEN ' + v + ')'));
  }
  const eskiler = [0, 4000, 2000].every(v => secenek.includes(v));
  ok36 = ok36 && eskiler;
  yaz('PC-K36', ok36, d36.join('; ') + '; eski seçenekler ' + (eskiler ? 'yerinde' : 'EKSİK'));
  await b.close();
  if (hatalar.length) {
    console.log('FAIL sayfa hatası: ' + hatalar.join(' | '));
    sonuc.push(false);
  }
  process.exit(sonuc.every(Boolean) ? 0 : 1);
})();
