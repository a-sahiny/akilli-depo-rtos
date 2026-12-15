/* PC aynası (tools/html/15_mimari/p7_kart.js) ile kartın sahne kodu (App/Display/scene.c) eşdeğer mi (HT-SC-02).
   Test koşulları:
   01 atlas: JS'in çözdüğü atlas, C'nin build/atlas.bin dökümüyle bayt bayt aynı; harita sayıları 21 / 22 / 63
   02 varsayılan sahne: JS çizimi C görüntüsüyle bayt bayt aynı
   03 vektör dizisi: build/scene_vec.bin'deki her R/S/P üçlüsü JS'de sırayla çözülür (aynı alıcı sahnesi, sismograf
      geçmişi dahil), çizilir ve C görüntüsüyle bayt bayt aynıdır; JS kodlayıcı aynı baytları geri üretir
   04 JS kodlama -> JS çözme: alanlar korunur; bozuk uzunluk reddedilir
   Çalıştırma: node tests/host/test_scene_js.js (önce build/scene_test çalışmış olmalı) */
'use strict';
const fs = require('fs');
const path = require('path');
const K = require(path.join(__dirname, '..', '..', 'tools', 'html', '15_mimari', 'p7_kart.js'));

const B = path.join(__dirname, 'build');
const FB_BYTES = 480 * 272 * 2;

function fbEqual(js, cBuf, off, what) {
  const c = new Uint16Array(cBuf.buffer.slice(cBuf.byteOffset + off, cBuf.byteOffset + off + FB_BYTES));
  let diff = 0;
  let first = -1;
  for (let i = 0; i < c.length; i++) {
    if (c[i] !== js[i]) { diff++; if (first < 0) { first = i; } }
  }
  if (diff) {
    throw new Error(what + ': ' + diff + ' piksel farklı, ilk (' + (first % 480) + ', ' + Math.floor(first / 480) + ') C=0x' +
      c[first].toString(16) + ' JS=0x' + js[first].toString(16));
  }
}

/* 01 */
const atlasC = fs.readFileSync(path.join(B, 'atlas.bin'));
if (atlasC.length !== K.ATLAS.length || !atlasC.equals(Buffer.from(K.ATLAS))) { throw new Error('atlas farklı'); }
if (K.NNODES !== 21 || K.EDGES.length !== 22 || K.NRES !== 63) { throw new Error('harita sayıları'); }

/* 02, 03 */
const vec = fs.readFileSync(path.join(B, 'scene_vec.bin'));
const R = K.renderer();
const rx = K.sceneDefault();
let o = 0;
let cases = 0;
let maxOps = 0;
while (o < vec.length) {
  const n = vec[o];
  o += 1;
  for (let k = 0; k < n; k++) {
    const type = vec[o];
    const len = vec[o + 1];
    const p = new Uint8Array(vec.buffer, vec.byteOffset + o + 2, len);
    const ok = type === 0x0D ? K.decodeR(rx, p, len) : (type === 0x0E ? K.decodeS(rx, p, len) : K.decodeP(rx, p, len));
    if (!ok) { throw new Error('vaka ' + cases + ': JS çözme reddetti, tip 0x' + type.toString(16)); }
    const back = type === 0x0D ? K.encodeR(rx) : (type === 0x0E ? K.encodeS(rx) : K.encodeP(rx));
    if (Buffer.compare(Buffer.from(back), Buffer.from(p)) !== 0) { throw new Error('vaka ' + cases + ': JS yeniden kodlama farklı, tip 0x' + type.toString(16)); }
    o += 2 + len;
  }
  maxOps = Math.max(maxOps, R.render(rx));
  fbEqual(R.fb, vec, o, 'vaka ' + cases);
  o += FB_BYTES;
  cases++;
}
if (cases !== 25) { throw new Error('vaka sayısı ' + cases); }

/* 04 */
const s = K.sceneDefault();
s.seq = 77; s.m10 = 61; s.quake = 2; s.res[30] = 0x82 | (3 << 2); s.session = 0x3C91;
const s2 = K.sceneDefault();
const r = K.encodeR(s);
if (!K.decodeR(s2, r, r.length) || s2.m10 !== 61 || s2.quake !== 2) { throw new Error('R gidiş-dönüş'); }
if (K.decodeR(s2, r, r.length - 1)) { throw new Error('kısa R kabul edildi'); }
const ss = K.encodeS(s);
if (!K.decodeS(s2, ss, ss.length) || s2.res[30] !== (0x82 | (3 << 2))) { throw new Error('S gidiş-dönüş'); }
const pp = K.encodeP(s);
if (!K.decodeP(s2, pp, pp.length) || s2.session !== 0x3C91) { throw new Error('P gidiş-dönüş'); }

/* Filo tek kaynaktan: app_config.h APP_CARRIERS -> gen_display.py -> p6_kart_gen.js; PC fiziği depot.js CARRIERS */
const G = require(path.join(__dirname, '..', '..', 'tools', 'html', '15_mimari', 'p6_kart_gen.js'));
const DEP = require(path.join(__dirname, '..', '..', 'tools', 'html', '19_algo', 'common', 'depot.js'));
if (G.carriers !== DEP.CARRIERS) {
  console.log('FAIL HT-SC-06 filo: app_config.h APP_CARRIERS ' + G.carriers + ', depot.js CARRIERS ' + DEP.CARRIERS);
  process.exit(1);
}
console.log('PASS scene_js (HT-SC-02: ' + cases + ' sahne C ile bayt bayt aynı, en çok ' + maxOps + ' işlem; HT-SC-06 filo ' + G.carriers + ' taşıyıcı: kart = PC)');
