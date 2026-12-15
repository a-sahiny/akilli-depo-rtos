/* A-18 ekran boru hattı sayfasının senaryoları (SC-EK-01..04) ve modelin kaynakla eşliği (HT-EK-01).
   Test koşulları:
   HT-EK-01 sayfa modelinin kararları C ile aynı: CPU / DMA2D kuralı (maske ya da alan ≤ CPU_AREA_MAX 256), periyot
            DISPLAY_PERIOD_MS 33, işlem sınırı GFX_OPS_MAX 1536, VSYNC yoklaması 1 ms (ltdc_show), posta kutusu tek öğe
            ve üzerine yazılır, çizen peek ile alır (silmez); değerler kaynak dosyalardan okunur
   SC-EK-01 PC bağlı, 20 Hz sahne: 30 ± 0,5 kare/s, hiçbir kare 33 ms'yi aşmaz, yayımlanan her sahne en az bir kez çizilir,
            ön tampona hiç çizilmez, sahne kodu reddetmez, düşen işlem 0
   SC-EK-02 PC bağlı değil: her kare varsayılan sahne (206 işlem), 30 kare/s
   SC-EK-03 sarsıntı: kare SC-EK-01'den uzun ama < 33 ms, karede DMA2D işlemi SC-EK-01'den fazla
   SC-EK-04 kalabalık + her 5. sahnede P kayıp: eksik üçlü = gönderilen / 5, yayımlanan her sahne çizilir, işlem ≤ 1536, düşen 0
   Zaman sabitleri modeldir (scen.js başı); bu test modelin kendi içinde tutarlılığını ve C ile ortak kararları sınar,
   kartın kare süresini değil (kartta ölçülen: HEALTH B display_frame_max_us, TASKS). */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const E = require(path.join(ROOT, 'tools', 'html', '19_algo', 'a18_ekran', 'scen.js'));
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

let checks = 0;
function ok(c, msg) {
  checks++;
  if (!c) { console.error('FAIL ' + msg); process.exit(1); }
}
const num = (text, re, what) => { const m = text.match(re); ok(!!m, what + ' kaynakta bulunamadı'); return Number(m[1]); };

/* HT-EK-01 */
const disp = src('App/Display/display.c'), cfg = src('App/Inc/app_config.h'), gfx = src('App/Display/gfx_ops.h');
ok(num(disp, /#define CPU_AREA_MAX\s+(\d+)U/, 'CPU_AREA_MAX') === E.C.CPU_AREA_MAX, 'HT-EK-01 CPU_AREA_MAX');
ok(disp.includes('if ((p.kind == GFX_MASK) || (((uint32_t)p.w * p.h) <= CPU_AREA_MAX))'), 'HT-EK-01 list_run kuralı değişti');
ok(num(cfg, /#define DISPLAY_PERIOD_MS\s+(\d+)U/, 'DISPLAY_PERIOD_MS') * 1000 === E.C.PERIOD_US, 'HT-EK-01 periyot');
ok(num(gfx, /#define GFX_OPS_MAX\s+(\d+)U/, 'GFX_OPS_MAX') === E.C.OPS_MAX, 'HT-EK-01 işlem sınırı');
ok(/static int ltdc_show[\s\S]*?vTaskDelay\(pdMS_TO_TICKS\(1\)\);/.test(disp) && E.C.POLL_US === 1000, 'HT-EK-01 VSYNC yoklaması 1 ms');
ok(disp.includes('scene_mb = xQueueCreateStatic(1U, sizeof(Scene), scene_mb_mem, &scene_mb_obj);') &&
   disp.includes('static uint8_t scene_mb_mem[1U * sizeof(Scene)];') && disp.includes('(void)xQueueOverwrite(scene_mb, &staging);') &&
   disp.includes('xQueuePeek(scene_mb, &draw, 0)'), 'HT-EK-01 posta kutusu (1 öğe, üzerine yaz, peek)');

function run(i) {
  const n = {};
  const s = E.make(i, { tr: id => { n[id] = (n[id] || 0) + 1; } });
  while (!s.done) s.step();
  s.trn = n;
  s.fps = s.frames / (E.SCEN[i].dur / 1e6);
  return s;
}
const fmt = x => (x / 1000).toFixed(1);
const out = [];

/* SC-EK-01 */
const a = run(0);
ok(Math.abs(a.fps - 30) <= 0.5, 'SC-EK-01 kare/s ' + a.fps);
ok(a.framesT.every(t => t < 33000), 'SC-EK-01 33 ms aşan kare var');
const pub1 = new Set(a.arr.filter(x => x.ok).map(x => x.seq));
ok([...pub1].every(q => a.drawnSeq.has(q) || q === Math.max(...pub1)), 'SC-EK-01 çizilmeden üstüne yazılan sahne');
ok(a.frontWrites === 0 && a.decodeErr === 0 && a.dropped === 0, 'SC-EK-01 ön tampon / kod / düşen');
out.push('SC-EK-01 ' + a.frames + ' kare (' + a.fps.toFixed(1) + '/s), ort ' + fmt(a.framesT.reduce((p, q) => p + q, 0) / a.frames) + ' ms, en uzun ' +
         fmt(a.frameMax) + ' ms, işlem ' + a.opsMax + ', sahne ' + a.scenes + ', yeniden çizilen ' + a.redraw);

/* SC-EK-02 */
const b = run(1);
ok(b.trn['e.dflt'] === b.trn['e.build'] && !b.trn['e.peek'], 'SC-EK-02 varsayılan sahne her karede değil');
ok(b.opsMax === 206 && Math.abs(b.fps - 30) <= 0.5, 'SC-EK-02 işlem ' + b.opsMax + ', kare/s ' + b.fps);
out.push('SC-EK-02 varsayılan sahne ' + b.frames + ' kare, işlem ' + b.opsMax + ', en uzun ' + fmt(b.frameMax) + ' ms');

/* SC-EK-03 */
const c = run(2);
ok(c.frameMax > a.frameMax && c.frameMax < 33000, 'SC-EK-03 kare ' + c.frameMax + ' µs');
ok(c.dmaOps / c.frames > a.dmaOps / a.frames, 'SC-EK-03 DMA2D işlemi artmadı');
out.push('SC-EK-03 sarsıntı: en uzun ' + fmt(c.frameMax) + ' ms, karede DMA2D ' + (c.dmaOps / c.frames).toFixed(1) + ' (normal ' + (a.dmaOps / a.frames).toFixed(1) + ')');

/* SC-EK-04 */
const d = run(3);
const sent = d.arr.length;
ok(d.pairMiss === Math.floor(sent / 5), 'SC-EK-04 eksik üçlü ' + d.pairMiss + ' / ' + sent);
const pub4 = d.arr.filter(x => x.ok).map(x => x.seq);
ok(pub4.every(q => d.drawnSeq.has(q) || q === pub4[pub4.length - 1]), 'SC-EK-04 yayımlanan sahne çizilmedi');
ok(d.opsMax <= E.C.OPS_MAX && d.dropped === 0 && d.decodeErr === 0, 'SC-EK-04 işlem ' + d.opsMax + ', düşen ' + d.dropped);
out.push('SC-EK-04 kalabalık: işlem ' + d.opsMax + ', gönderilen ' + sent + ', eksik üçlü ' + d.pairMiss + ', en uzun ' + fmt(d.frameMax) + ' ms');

out.forEach(l => console.log(l));
console.log('PASS a18_sc (HT-EK-01, SC-EK-01..04: ' + checks + ' kontrol)');
