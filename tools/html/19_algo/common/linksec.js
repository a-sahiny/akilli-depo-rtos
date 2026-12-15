/* link_sec.c'nin JS eşi (K-27): sürüm 2 çerçeve mühürleme / açma ve el sıkışma. PC beyni (pcbrain.js) kullanır.
   Aynı AAD, aynı nonce düzeni, aynı etiket boyu (12 B); HT-CR-06 C ile aynı baytları üretir.
   A1 hat maskesi: çerçevenin ilk 16 baytı maske bloğuyla XOR'lanır (link_sec.c mask_block); alıcı adayları rxMask kurar.
   A2: setMaster uzun dönem anahtarı değiştirir (KEY_SET'ten sonra). */
(function (root) {
'use strict';
const node = typeof module !== 'undefined' && module.exports;
const G = node ? require('./aesgcm.js') : root.AESGCM;
const FC = node ? require('../../17_01_crc16_frame/fr_core.js') : { frameEncode2: root.frameEncode2 };

const LS = { KEY: 16, TAG: 12, NONCE: 8, AAD: 11, DIR_PC: 0x50, DIR_BOARD: 0x4B, HELLO_LEN: 11, LENMAX: 101, MASK_IV: 0x4D, MASK_HS: 8, MASK_SESS: 64 };
const p16 = v => [(v >> 8) & 0xFF, v & 0xFF];
const p32 = v => [(v >>> 24) & 0xFF, (v >>> 16) & 0xFF, (v >>> 8) & 0xFF, v & 0xFF];
const aadOf = (type, len, session, seq, ctr) => [0x02, type & 0xFF, len & 0xFF].concat(p16(session), p16(seq), p32(ctr));
const ivOf = (dir, ctr) => [dir, 0, 0, 0, 0, 0, 0, 0].concat(p32(ctr));
const ivHs = (t, n) => [t].concat(n.slice(0, 8), [0, 0, 0]);

/* Bir uç: uzun dönem anahtar + oturum anahtarı + sayaç ve sayaçlar (link_sec.h LsEnd). */
function endInit(master) {
  return { master: G.gcmKey(Array.from(master)), masterRaw: Array.from(master), sess: null, ready: false, ctr: 0,
           ok: 0, authFail: 0, replay: 0, nokey: 0, plain: 0, gap: 0, maskDirty: true };
}
function setMaster(e, master) { e.master = G.gcmKey(Array.from(master)); e.masterRaw = Array.from(master); e.maskDirty = true; }
/* Maske bloğu: k altında 16 sıfır baytın GCM anahtar akışı, IV = yön + 'M' + 6 sıfır + n (oturum: CTR & 63, el sıkışma: SEQ & 7). */
function maskBlock(k, dir, n) {
  const iv = ivOf(dir, n);
  iv[1] = LS.MASK_IV;
  return G.gcmSeal(k, iv, [], new Array(16).fill(0), 4).ct;
}
function maskOut(k, dir, n, f) {
  if (!f) return null;
  const m = maskBlock(k, dir, n);
  for (let i = 0; i < 16; i++) f[i] ^= m[i];
  return f;
}
/* Alıcının maske adayları (fr: fr_core alıcısı): 8 el sıkışma + oturum varsa 64 (CTR & 63); anahtar değişince bir kez. */
function rxMask(e, dir, fr) {
  if (!e.maskDirty) return;
  for (let i = 0; i < LS.MASK_HS; i++) {
    const m = fr.mask[i];
    m.blk.set(maskBlock(e.master, dir, i)); m.cmask = 0xFFFFFFFF; m.cval = 0; m.seq7 = i; m.on = true;
  }
  for (let i = 0; i < LS.MASK_SESS; i++) {
    const m = fr.mask[LS.MASK_HS + i];
    m.cmask = LS.MASK_SESS - 1; m.cval = i; m.seq7 = 0xFF; m.on = e.ready;
    if (e.ready) m.blk.set(maskBlock(e.sess, dir, i));
  }
  e.maskDirty = false;
}
function sessionKey(master, npc, nb) {
  return Array.from(G.encBlock(G.expandKey(Array.from(master)), Array.from(npc).concat(Array.from(nb))));
}
function rekey(e, ks) { e.sess = G.gcmKey(ks); e.ready = true; e.ctr = 0; e.maskDirty = true; }

/* Dönüş: çerçeve baytları (dizi) ya da null. */
function sealFrame(e, dir, type, session, seq, pt) {
  if (!e.ready) { e.nokey++; return null; }
  if (pt.length > LS.LENMAX) return null;
  const ctr = (e.ctr + 1) >>> 0;
  const r = G.gcmSeal(e.sess, ivOf(dir, ctr), aadOf(type, pt.length, session, seq, ctr), Array.from(pt), LS.TAG);
  e.ctr = ctr;
  e.ok++;
  return maskOut(e.sess, dir, ctr & (LS.MASK_SESS - 1), FC.frameEncode2(128, type, session, seq, ctr, r.ct, r.tag));
}
/* v: fr_core görünümü (ver 2, payload, tag, ctr). Dönüş: düz yük ya da null (sayaçlar artar). */
function openFrame(e, dir, v) {
  if (v.ver !== 2 || !v.masked) { e.plain++; return null; }
  if (!e.ready) { e.nokey++; return null; }
  if (v.ctr <= e.ctr) { e.replay++; return null; }
  const pt = G.gcmOpen(e.sess, ivOf(dir, v.ctr), aadOf(v.type, v.len, v.session, v.seq, v.ctr), v.payload, v.tag);
  if (!pt) { e.authFail++; return null; }
  e.gap += v.ctr - e.ctr - 1;                                // H-96: karşı ucun mühürleyip göndermediği / yolda kaybolan çerçeveler
  e.ctr = v.ctr;
  e.ok++;
  return pt;
}
function hsTag(e, iv, aad, extra, body) {
  return G.gcmSeal(e.master, iv, aad.concat(extra, body), [], LS.TAG).tag;
}
const same = (a, b) => { let d = a.length ^ b.length; for (let i = 0; i < a.length && i < b.length; i++) d |= a[i] ^ b[i]; return d === 0; };

function helloFrame(e, seq, npc) {
  const body = [0x50, 1, 0].concat(Array.from(npc));
  const tag = hsTag(e, ivHs(0x48, npc), aadOf(0x01, body.length, 0, seq, 0), [], body);
  return maskOut(e.master, LS.DIR_PC, seq & 7, FC.frameEncode2(128, 0x01, 0, seq, 0, body, tag));
}
function helloCheck(e, v) {
  if (v.ver !== 2 || !v.masked || v.type !== 0x01 || v.len !== LS.HELLO_LEN || v.ctr !== 0) { e.authFail++; return null; }
  const npc = v.payload.slice(3, 11);
  if (!same(hsTag(e, ivHs(0x48, npc), aadOf(v.type, v.len, v.session, v.seq, 0), [], v.payload), v.tag)) { e.authFail++; return null; }
  return npc;
}
function helloRspFrame(e, session, seq, npc, nb, info) {
  const body = Array.from(nb).concat(Array.from(info));
  const tag = hsTag(e, ivHs(0x52, nb), aadOf(0x81, body.length, session, seq, 0), Array.from(npc), body);
  return maskOut(e.master, LS.DIR_BOARD, seq & 7, FC.frameEncode2(128, 0x81, session, seq, 0, body, tag));
}
/* Dönüş: N_kart (8 B) ya da null (yanlış anahtar ya da başka HELLO'nun cevabı). */
function helloRspCheck(e, v, npc) {
  if (v.ver !== 2 || !v.masked || v.type !== 0x81 || v.len < LS.NONCE || v.ctr !== 0) { e.authFail++; return null; }
  const nb = v.payload.slice(0, 8);
  if (!same(hsTag(e, ivHs(0x52, nb), aadOf(v.type, v.len, v.session, v.seq, 0), Array.from(npc), v.payload), v.tag)) { e.authFail++; return null; }
  return nb;
}

const api = { LS, endInit, setMaster, maskBlock, rxMask, sessionKey, rekey, sealFrame, openFrame, helloFrame, helloCheck, helloRspFrame, helloRspCheck };
if (node) module.exports = api;
else root.LINKSEC = api;
})(this);
