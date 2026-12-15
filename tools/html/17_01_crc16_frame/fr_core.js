// frame.c / crc16.c ile birebir aynı mantık (C ile eşdeğerliği s17/equiv testi doğrular).
const F = { SYNC0: 0xA5, SYNC1: 0x5A, VER: 0x01, HDR: 9, CRCL: 2, LENMAX: 117, MAX: 128, IDLE: 20,
            VER2: 0x02, HDR2: 13, TAG: 12, LENMAX2: 101,     // sürüm 2: şifreli zarf (K-27, link_sec.h)
            MASKL: 16, MASKN: 72, ANY: 0xFF, PLAIN: 0xFE, NONE: 0xFF };   // A1 hat maskesi (frame.h)
const ST = ['HUNT_A5', 'HUNT_5A', 'HEADER', 'PAYLOAD', 'CRC'];
const RES = ['FRAME_OK', 'FRAME_ERR_LEN', 'FRAME_ERR_CRC'];
const CRC_T = (() => {
  const t = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i << 8;
    for (let k = 0; k < 8; k++) { c = (c & 0x8000) ? ((c << 1) ^ 0x1021) & 0xFFFF : (c << 1) & 0xFFFF; }
    t[i] = c;
  }
  return t;
})();
function crcStep(c, b) { return ((c << 8) ^ CRC_T[((c >> 8) ^ b) & 0xFF]) & 0xFFFF; }
function crcAll(bytes) { let c = 0xFFFF; for (const b of bytes) { c = crcStep(c, b); } return c; }

function frameEncode(cap, type, session, seq, payload) {
  const len = payload.length;
  const total = F.HDR + len + F.CRCL;
  if (len > F.LENMAX || cap < total) { return null; }
  const o = [F.SYNC0, F.SYNC1, F.VER, type & 0xFF, len, (session >> 8) & 0xFF, session & 0xFF, (seq >> 8) & 0xFF, seq & 0xFF, ...payload];
  const c = crcAll(o.slice(2));
  o.push((c >> 8) & 0xFF, c & 0xFF);
  return o;
}

/* frame.c frame_encode2: SYNC VER=2 TYPE LEN SESSION SEQ CTR | gövde | etiket(12) | CRC (VER'den etiketin sonuna). */
function frameEncode2(cap, type, session, seq, ctr, body, tag) {
  const len = body.length;
  const total = F.HDR2 + len + F.TAG + F.CRCL;
  if (len > F.LENMAX2 || cap < total || tag.length !== F.TAG) { return null; }
  const o = [F.SYNC0, F.SYNC1, F.VER2, type & 0xFF, len, (session >> 8) & 0xFF, session & 0xFF, (seq >> 8) & 0xFF, seq & 0xFF,
    (ctr >>> 24) & 0xFF, (ctr >>> 16) & 0xFF, (ctr >>> 8) & 0xFF, ctr & 0xFF, ...body, ...tag];
  const c = crcAll(o.slice(2));
  o.push((c >> 8) & 0xFF, c & 0xFF);
  return o;
}

function rxInit() {
  const mask = [];
  for (let i = 0; i < F.MASKN; i++) mask.push({ blk: new Uint8Array(F.MASKL), cmask: 0, cval: 0, seq7: F.ANY, on: false });
  return { state: 0, buf: new Uint8Array(F.MAX), n: 0, crc: 0, last: 0, epoch: 0, rep: new Uint8Array(F.MAX), repN: 0, repI: 0, hlen: F.HDR, tlen: 0,
    cand: F.NONE, candFrom: 0, crcHeld: false, mask: mask, ok: 0, crcErr: 0, lenErr: 0, tmo: 0, loss: 0, junk: 0, resyncs: 0, maskMiss: 0 };
}
/* A1 hat maskesi (frame.c): ilk bayt adayı, senkron çifti, i. baytın maskesi, başlığın adayla uyumu. */
function startByte(fr, b) {
  if (b === F.SYNC0) return true;
  for (const m of fr.mask) if (m.on && (b ^ m.blk[0]) === F.SYNC0) return true;
  return false;
}
function syncPair(fr, b0, b1, from) {                       // from: aramanın başladığı aday (H-110)
  for (let i = from || 0; i < F.MASKN; i++) {
    const m = fr.mask[i];
    if (m.on && (b0 ^ m.blk[0]) === F.SYNC0 && (b1 ^ m.blk[1]) === F.SYNC1) return i;
  }
  return b0 === F.SYNC0 && b1 === F.SYNC1 ? F.PLAIN : F.NONE;
}
function maskAt(fr, i) { return fr.cand < F.MASKN && i < F.MASKL ? fr.mask[fr.cand].blk[i] : 0; }
function candFits(fr) {
  const m = fr.mask[fr.cand], b = fr.buf;
  const ctr = ((b[9] << 24) | (b[10] << 16) | (b[11] << 8) | b[12]) >>> 0;
  return ((ctr & m.cmask) >>> 0) === m.cval && (m.seq7 === F.ANY || (b[8] & 7) === m.seq7);
}
/* H-110: maskeli çerçeve kalınca aynı konumda senkronu tutan sıradaki yorum (sonraki aday ya da maskesiz), yoksa NONE. */
function nextCand(fr) {
  if (fr.cand >= F.MASKN) return F.NONE;
  const m = fr.mask[fr.cand];
  return syncPair(fr, F.SYNC0 ^ m.blk[0], F.SYNC1 ^ m.blk[1], fr.cand + 1);
}
/* Sıradaki aday denenirken bekletilen CRC hatası (H-110): zincir sağlam çerçeveyle bitmediyse bir kez sayılır. */
function crcSettle(fr) { if (fr.crcHeld) { fr.crcErr++; fr.crcHeld = false; } }
function restart(fr) { fr.state = 0; fr.n = 0; fr.candFrom = 0; }
// Dönüş: olay açıklaması ya da null
function expire(fr, now, epoch) {
  if (fr.state === 0) { return null; }
  const gap = (now - fr.last) >>> 0;
  if (gap > (fr.idle || F.IDLE)) { fr.tmo++; crcSettle(fr); restart(fr); return { k: 'tmo', gap }; }   // fr.idle: PC alıcısı daha geniş (pcbrain.js, H-96)
  if (epoch !== fr.epoch) { fr.loss++; crcSettle(fr); restart(fr); return { k: 'loss', was: fr.epoch, now: epoch }; }
  return null;
}
function resync(fr) {
  const from = nextCand(fr) !== F.NONE ? fr.cand + 1 : 0;   // H-110: aynı senkronu tutan sıradaki aday önce denenir
  if (from === 0) crcSettle(fr);                            // aynı konumda denenecek aday kalmadı
  for (let k = 0; k < fr.n; k++) fr.buf[k] ^= maskAt(fr, k);   // maskeli çerçeve: hattaki baytlar geri gelir
  let i = 0;
  if (from === 0) { i = 1; while (i < fr.n && !startByte(fr, fr.buf[i])) { i++; } }
  const keep = fr.n - i;
  const n = fr.n;
  restart(fr);
  fr.candFrom = from;                                         // aynı konumda ilk iki bayt yeniden gelince buradan aranır
  if (keep === 0) { return { i, keep, n, mode: 'none', from }; }
  if (fr.repI < fr.repN) { fr.repI -= keep; return { i, keep, n, mode: 'rewind', from }; }
  fr.rep.set(fr.buf.subarray(i, i + keep), 0);
  fr.repN = keep;
  fr.repI = 0;
  return { i, keep, n, mode: 'copy', from };
}
// Dönüş: { r: -1 | 0 | 1 | 2, why } — why yalnız anlatım içindir
function feed(fr, b, epoch) {
  if (fr.state >= 2) b ^= maskAt(fr, fr.n);                   // maskeli çerçevenin ilk 16 baytı açılır
  const mk = fr.cand < F.MASKN;
  switch (fr.state) {
    case 0:
      if (startByte(fr, b)) { fr.buf[0] = b; fr.n = 1; fr.epoch = epoch; fr.hlen = F.HDR; fr.tlen = 0; fr.cand = F.NONE; fr.state = 1; return { r: -1, why: 'a5' }; }
      fr.junk++; return { r: -1, why: 'junk' };
    case 1: {
      const c = syncPair(fr, fr.buf[0], b, fr.candFrom);
      fr.candFrom = 0;                                          // yalnız bu konum için
      if (c !== F.NONE) { fr.cand = c; fr.buf[0] = F.SYNC0; fr.buf[fr.n++] = F.SYNC1; fr.crc = 0xFFFF; fr.state = 2; return { r: -1, why: c === F.PLAIN ? '5a' : 'mask' }; }
      if (startByte(fr, b)) { fr.junk++; fr.buf[0] = b; return { r: -1, why: 'a5a5' }; }
      fr.junk += 2; restart(fr); return { r: -1, why: 'bad5a' };
    }
    case 2:
      fr.buf[fr.n++] = b; fr.crc = crcStep(fr.crc, b);
      if (fr.n === 3) {
        fr.hlen = b === F.VER2 ? F.HDR2 : F.HDR; fr.tlen = b === F.VER2 ? F.TAG : 0;   // sürüm başlık / kuyruk boyunu belirler
        if (mk && b !== F.VER2) return { r: -2, why: 'miss' };
      }
      if (fr.n === 5 && b > (fr.hlen === F.HDR2 ? F.LENMAX2 : F.LENMAX)) { return { r: mk ? -2 : 1, why: mk ? 'miss' : 'len' }; }
      if (fr.n === fr.hlen) {
        if (mk && !candFits(fr)) return { r: -2, why: 'miss' };
        fr.state = (fr.buf[4] === 0) ? 4 : 3; return { r: -1, why: 'hdrdone' };
      }
      return { r: -1, why: 'hdr' };
    case 3:
      fr.buf[fr.n++] = b; fr.crc = crcStep(fr.crc, b);
      if (fr.n === fr.hlen + fr.buf[4]) { fr.state = 4; return { r: -1, why: 'paydone' }; }
      return { r: -1, why: 'pay' };
    case 4: {
      fr.buf[fr.n++] = b;
      if (fr.n <= fr.hlen + fr.buf[4] + fr.tlen) { fr.crc = crcStep(fr.crc, b); return { r: -1, why: 'tag' }; }
      if (fr.n < fr.hlen + fr.buf[4] + fr.tlen + F.CRCL) { return { r: -1, why: 'crc1' }; }
      const got = (fr.buf[fr.n - 2] << 8) | fr.buf[fr.n - 1];
      return { r: got === fr.crc ? 0 : 2, why: 'crc2', got, want: fr.crc };
    }
  }
  return { r: -1, why: '' };
}
function viewOf(fr, r) {
  const full = fr.n >= F.HDR;
  const v2 = fr.hlen === F.HDR2;
  return { ver: fr.buf[2], type: fr.buf[3], len: fr.buf[4],
    session: full ? (fr.buf[5] << 8) | fr.buf[6] : 0, seq: full ? (fr.buf[7] << 8) | fr.buf[8] : 0,
    ctr: v2 && fr.n >= F.HDR2 ? ((fr.buf[9] << 24) | (fr.buf[10] << 16) | (fr.buf[11] << 8) | fr.buf[12]) >>> 0 : 0,
    masked: fr.cand < F.MASKN,
    payload: r === 0 ? Array.from(fr.buf.subarray(fr.hlen, fr.hlen + fr.buf[4])) : null,
    tag: r === 0 && v2 ? Array.from(fr.buf.subarray(fr.hlen + fr.buf[4], fr.hlen + fr.buf[4] + F.TAG)) : null };
}
function finish(fr, r, sink) {
  const v = viewOf(fr, r);
  fr.crcHeld = false;                                       // sağlam: bekletilen CRC yanlış adaydandı; hata: bir kez sayılır
  if (r === 0) { fr.ok++; } else if (r === 1) { fr.lenErr++; } else { fr.crcErr++; }
  sink(v, r);
  if (r === 0) { restart(fr); return null; }
  fr.resyncs++;
  return resync(fr);
}
// frame_push'un adım adım sürümü: her bayttan sonra durumu anlatan bir kayıt verir.
function* pushSteps(fr, data, now, epoch, sink) {
  const ex = expire(fr, now, epoch);
  if (ex) { yield { kind: 'expire', ex }; }
  let pos = 0;
  while (fr.repI < fr.repN || pos < data.length) {
    let b, src, idx;
    if (fr.repI < fr.repN) { idx = fr.repI; b = fr.rep[fr.repI++]; src = 'rep'; } else { idx = pos; b = data[pos++]; src = 'data'; }
    const stBefore = fr.state;
    const f = feed(fr, b, epoch);
    let rs = null;
    const retry = f.r === 2 && nextCand(fr) !== F.NONE;       // H-110: CRC'de kalan yanlış aday olabilir
    if (retry) fr.crcHeld = true;
    if (f.r === -2 || retry) { fr.maskMiss++; rs = resync(fr); }
    else if (f.r !== -1) { rs = finish(fr, f.r, sink); }
    yield { kind: 'byte', b, src, idx, stBefore, f, rs };
  }
  if (data.length > 0) { fr.last = now >>> 0; }
}
function framePush(fr, data, now, epoch, sink) { for (const _ of pushSteps(fr, data, now, epoch, sink)) { /* tüket */ } }
function frameTick(fr, now, epoch) { return expire(fr, now, epoch); }
if (typeof module !== 'undefined') { module.exports = { F, ST, RES, CRC_T, crcStep, crcAll, frameEncode, frameEncode2, rxInit, framePush, frameTick, pushSteps }; }
