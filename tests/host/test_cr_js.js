// HT-CR-06 (K-27): linksec.js + aesgcm.js, crypto_test.c'nin sabit anahtar ve nonce'larla yazdığı çerçevelerin aynısını
// üretmeli ve C'nin çerçevelerini açabilmeli. Ayrıca aesgcm.js, Node'un kendi AES-GCM'iyle 300 rastgele durumda aynı.
//   node test_cr_js.js build/cr_vec.txt
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ALGO = path.join(__dirname, '..', '..', 'tools', 'html', '19_algo');
const LS = require(path.join(ALGO, 'common', 'linksec.js'));
const G = require(path.join(ALGO, 'common', 'aesgcm.js'));
const FC = require(path.join(ALGO, '..', '17_01_crc16_frame', 'fr_core.js'));

let fails = 0, checks = 0;
const check = (ok, what) => { checks++; if (!ok) { console.error('FAIL HT-CR-06: ' + what); fails++; } };
const H = a => Buffer.from(a).toString('hex').toUpperCase();
const lines = fs.readFileSync(process.argv[2], 'utf8').replace(/\r/g, '').trim().split('\n');
const K = Array.from(Buffer.from('000102030405060708090A0B0C0D0E0F', 'hex'));
const npc = [1, 2, 3, 4, 5, 6, 7, 8], nb = [0xA1, 0xB2, 0xC3, 0xD4, 0xE5, 0xF6, 0x07, 0x18];
const info = Array.from({ length: 28 }, (_, i) => (i * 3) & 0xFF);
const sensor = [3, 0, 9, 1, 25, 120, 10, 0, 4, 1, 100, 1];
// Alıcı e'nin maske adaylarıyla (A1; dir gönderenin yönü) ayrıştırır: aday tutmazsa null.
const parse = (e, dir, bytes) => {
  let v = null; const fr = FC.rxInit(); e.maskDirty = true; LS.rxMask(e, dir, fr);
  FC.framePush(fr, bytes, 0, 0, (x, r) => { if (r === 0) v = x; }); return v;
};

const a = LS.endInit(K), b = LS.endInit(K), c = LS.endInit(K), d = LS.endInit(K);
check(H(LS.helloFrame(a, 7, npc)) === lines[0], 'HELLO baytları C ile aynı');
check(H(LS.helloRspFrame(b, 0x1234, 1, npc, nb, info)) === lines[1], 'HELLO_RSP baytları C ile aynı');
const ks = LS.sessionKey(K, npc, nb);
check(H(ks) === lines[2], 'oturum anahtarı C ile aynı');
LS.rekey(c, ks); LS.rekey(d, ks);
check(H(LS.sealFrame(c, LS.LS.DIR_PC, 0x03, 0x1234, 100, sensor)) === lines[3], 'PC → kart SENSOR çerçevesi C ile aynı');
check(H(LS.sealFrame(d, LS.LS.DIR_BOARD, 0x87, 0x1234, 5, Array.from(Buffer.from('ACK!!!')))) === lines[4], 'kart → PC çerçevesi C ile aynı');

// C'nin çerçevelerini JS açar
const kb = LS.endInit(K), pc = LS.endInit(K);
const vh = parse(kb, LS.LS.DIR_PC, Array.from(Buffer.from(lines[0], 'hex')));
check(vh && H(LS.helloCheck(kb, vh)) === H(npc), 'C HELLO doğrulandı');
const vr = parse(pc, LS.LS.DIR_BOARD, Array.from(Buffer.from(lines[1], 'hex')));
check(vr && H(LS.helloRspCheck(pc, vr, npc)) === H(nb), 'C HELLO_RSP doğrulandı');
LS.rekey(kb, ks); LS.rekey(pc, ks);
const vs = parse(kb, LS.LS.DIR_PC, Array.from(Buffer.from(lines[3], 'hex')));
check(vs && H(LS.openFrame(kb, LS.LS.DIR_PC, vs)) === H(sensor), 'C SENSOR çerçevesi açıldı');
const va = parse(pc, LS.LS.DIR_BOARD, Array.from(Buffer.from(lines[4], 'hex')));
check(parse(pc, LS.LS.DIR_BOARD, Array.from(Buffer.from(lines[4], 'hex'))) !== null, 'maskeli çerçeve alıcının adaylarıyla bulunur');
check(va && Buffer.from(LS.openFrame(pc, LS.LS.DIR_BOARD, va)).toString() === 'ACK!!!', 'C ACK çerçevesi açıldı');
check(LS.openFrame(pc, LS.LS.DIR_BOARD, va) === null && pc.replay === 1, 'aynı çerçeve ikinci kez: tekrar');
const wrong = LS.endInit(Array.from(Buffer.from('0F0E0D0C0B0A09080706050403020100', 'hex')));
check(LS.helloRspCheck(wrong, vr, npc) === null, 'yanlış anahtarlı PC HELLO_RSP reddeder');
check(parse(wrong, LS.LS.DIR_BOARD, Array.from(Buffer.from(lines[1], 'hex'))) === null, 'yanlış anahtarlı PC HELLO_RSP\'yi hatta bulamaz (A1)');
check(!/^A55A/.test(lines[3]) && !/^A55A/.test(lines[4]) && !/^A55A/.test(lines[0]), 'hatta A5 5A yok (A1)');

// HT-CR-10 (H-110): C'nin bulduğu çakışan adaylı oturum. JS aynı aday çiftini bulmalı ve 128 çerçevenin hepsini açmalı.
{
  const ksC = Array.from(Buffer.from(lines[5], 'hex')), pair = Array.from(Buffer.from(lines[6], 'hex'));
  const rx = LS.endInit(K); LS.rekey(rx, ksC);
  const fr = FC.rxInit(); rx.maskDirty = true; LS.rxMask(rx, LS.LS.DIR_PC, fr);
  let ci = -1, cj = -1;
  for (let j = LS.LS.MASK_HS; j < FC.F.MASKN && cj < 0; j++) {
    for (let i = 0; i < j; i++) {
      const A = fr.mask[i], B = fr.mask[j];
      if (A.on && B.on && A.blk[0] === B.blk[0] && A.blk[1] === B.blk[1]) { ci = i; cj = j; break; }
    }
  }
  check(ci === pair[0] && cj === pair[1], 'HT-CR-10 çakışan aday çifti C ile aynı (' + ci + '-' + cj + ')');
  const line = Array.from(Buffer.from(lines[7], 'hex'));
  let opened = 0, errs = 0;
  for (let p = 0; p < line.length; p += 7) {
    FC.framePush(fr, line.slice(p, p + 7), 0, 0, (v, r) => {
      if (r === 0 && LS.openFrame(rx, LS.LS.DIR_PC, v) !== null) { opened++; LS.rxMask(rx, LS.LS.DIR_PC, fr); } else { errs++; }
    });
  }
  check(opened === 128 && errs === 0 && fr.crcErr === 0, 'HT-CR-10 çakışan adaylı oturumda 128 / 128 açıldı (açılan ' + opened + ', hata ' + errs + ')');
}
// HT-CR-11 (H-110): yanlış aday CRC'de kalınca sıradaki aday denenir; CRC hatası sayılmaz.
{
  const fr = FC.rxInit();
  [Buffer.from(lines[8], 'hex'), Buffer.from(lines[9], 'hex')].forEach((blk, k) => {
    const m = fr.mask[LS.LS.MASK_HS + k];
    m.blk = new Uint8Array(blk); m.cmask = LS.LS.MASK_SESS - 1; m.cval = 3 + k; m.seq7 = FC.F.ANY; m.on = true;
  });
  let got = null;
  FC.framePush(fr, Array.from(Buffer.from(lines[10], 'hex')), 0, 0, (v, r) => { if (r === 0) got = v; });
  check(got !== null && got.ctr === 4 && fr.crcErr === 0 && H(got.payload) === '0102030405', 'HT-CR-11 sıradaki aday çerçeveyi buldu, CRC hatası 0');
}

// HT-CR-12 (H-110): doğru adayın bozuk çerçevesi, sırada çakışan aday: sıradaki denenir, tek CRC hatası sayılır.
{
  const fr = FC.rxInit();
  [Buffer.from(lines[11], 'hex'), Buffer.from(lines[12], 'hex')].forEach((blk, k) => {
    const m = fr.mask[LS.LS.MASK_HS + k];
    m.blk = new Uint8Array(blk); m.cmask = LS.LS.MASK_SESS - 1; m.cval = 3 + k; m.seq7 = FC.F.ANY; m.on = true;
  });
  let ok = 0;
  FC.framePush(fr, Array.from(Buffer.from(lines[13], 'hex')), 0, 0, (v, r) => { if (r === 0) ok++; });
  check(ok === 0 && fr.crcErr === 1, 'HT-CR-12 bozuk çerçeve tek CRC hatası (crcErr ' + fr.crcErr + ')');
}

// aesgcm.js = Node crypto (rastgele)
let bad = 0;
for (let t = 0; t < 300; t++) {
  const key = crypto.randomBytes(16), iv = crypto.randomBytes(12), aad = crypto.randomBytes(t % 45), pt = crypto.randomBytes(t % 110);
  const e = crypto.createCipheriv('aes-128-gcm', key, iv, { authTagLength: 12 });
  e.setAAD(aad);
  const ct = Buffer.concat([e.update(pt), e.final()]), tag = e.getAuthTag();
  const m = G.gcmSeal(G.gcmKey(Array.from(key)), Array.from(iv), Array.from(aad), Array.from(pt), 12);
  if (H(m.ct) !== H(ct) || H(m.tag) !== H(tag)) bad++;
}
check(bad === 0, 'aesgcm.js ile Node crypto 300 durumda farklı: ' + bad);
if (fails) process.exit(1);
console.log('PASS HT-CR-06 JS (linksec.js) = C (link_sec.c): HELLO, HELLO_RSP, oturum anahtarı, iki yön çerçeve bayt bayt aynı; C çerçeveleri açıldı; aesgcm.js = Node crypto 300/300 (' + checks + ' kontrol)');
