/* AES-128-GCM (K-27), saf JS: tarayıcıda ve Node'da aynı, eşzamanlı (PC beyninin çerçeve akışı eşzamanlı). Kart tarafı
   mbedTLS (App/Vendor/mbedtls); eşdeğerlik HT-CR-01 (NIST test vektörleri) ve HT-CR-06 (C = JS = Node crypto = Python)
   ile denetlenir. Yalnız şifreleme yönü gerekir: GCM'de çözme de AES şifrelemesiyle yapılır.
   Hız önemli değil (saniyede ~150 çerçeve × ~100 B); okunurluk için bayt düzeyinde yazıldı. */
(function (root) {
'use strict';

/* S-kutusu: GF(2^8) tersi + afin dönüşüm, açılışta üretilir (256 sabiti elle yazmamak için). */
const SBOX = new Uint8Array(256);
(function () {
  let p = 1, q = 1;
  const rotl = (x, s) => ((x << s) | (x >>> (8 - s))) & 0xFF;
  do {
    p = (p ^ ((p << 1) & 0xFF) ^ ((p & 0x80) ? 0x1B : 0)) & 0xFF;      // p × 3
    q ^= q << 1; q ^= q << 2; q ^= q << 4; q &= 0xFF;                      // q / 3
    if (q & 0x80) q ^= 0x09;
    SBOX[p] = (q ^ rotl(q, 1) ^ rotl(q, 2) ^ rotl(q, 3) ^ rotl(q, 4) ^ 0x63) & 0xFF;
  } while (p !== 1);
  SBOX[0] = 0x63;
})();
const xt = b => ((b << 1) ^ ((b & 0x80) ? 0x1B : 0)) & 0xFF;

/* Anahtar genişletme: 11 tur anahtarı × 16 B. */
function expandKey(key) {
  const w = new Uint8Array(176);
  w.set(key.slice(0, 16), 0);
  let rcon = 1;
  for (let i = 16; i < 176; i += 4) {
    let t0 = w[i - 4], t1 = w[i - 3], t2 = w[i - 2], t3 = w[i - 1];
    if (i % 16 === 0) {
      const a = t0;
      t0 = SBOX[t1] ^ rcon; t1 = SBOX[t2]; t2 = SBOX[t3]; t3 = SBOX[a];
      rcon = xt(rcon);
    }
    w[i] = w[i - 16] ^ t0; w[i + 1] = w[i - 15] ^ t1; w[i + 2] = w[i - 14] ^ t2; w[i + 3] = w[i - 13] ^ t3;
  }
  return w;
}

/* Bir blok şifreleme (16 B → 16 B). */
function encBlock(rk, inp) {
  const s = new Uint8Array(16);
  for (let i = 0; i < 16; i++) s[i] = inp[i] ^ rk[i];
  const t = new Uint8Array(16);
  for (let round = 1; round <= 10; round++) {
    for (let i = 0; i < 16; i++) t[i] = SBOX[s[(i + 4 * (i % 4)) % 16]];   // SubBytes + ShiftRows (sütun ana düzen)
    if (round < 10) {
      for (let c = 0; c < 4; c++) {                                       // MixColumns
        const a0 = t[4 * c], a1 = t[4 * c + 1], a2 = t[4 * c + 2], a3 = t[4 * c + 3];
        s[4 * c] = xt(a0) ^ xt(a1) ^ a1 ^ a2 ^ a3;
        s[4 * c + 1] = a0 ^ xt(a1) ^ xt(a2) ^ a2 ^ a3;
        s[4 * c + 2] = a0 ^ a1 ^ xt(a2) ^ xt(a3) ^ a3;
        s[4 * c + 3] = xt(a0) ^ a0 ^ a1 ^ a2 ^ xt(a3);
      }
    } else s.set(t);
    for (let i = 0; i < 16; i++) s[i] ^= rk[16 * round + i];
  }
  return s;
}

/* GF(2^128) çarpımı (GCM bit sırası), 4 × 32 bit büyük endian kelime. */
function gfmul(x, y) {
  const z = [0, 0, 0, 0], v = y.slice();
  for (let i = 0; i < 128; i++) {
    if ((x[i >>> 5] >>> (31 - (i & 31))) & 1) { z[0] ^= v[0]; z[1] ^= v[1]; z[2] ^= v[2]; z[3] ^= v[3]; }
    const lsb = v[3] & 1;
    v[3] = ((v[3] >>> 1) | (v[2] << 31)) >>> 0;
    v[2] = ((v[2] >>> 1) | (v[1] << 31)) >>> 0;
    v[1] = ((v[1] >>> 1) | (v[0] << 31)) >>> 0;
    v[0] = (v[0] >>> 1) >>> 0;
    if (lsb) v[0] = (v[0] ^ 0xE1000000) >>> 0;
  }
  return z.map(a => a >>> 0);
}
const toW = b => [0, 4, 8, 12].map(i => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0);
const fromW = w => { const o = []; w.forEach(x => o.push((x >>> 24) & 0xFF, (x >>> 16) & 0xFF, (x >>> 8) & 0xFF, x & 0xFF)); return o; };

function ghash(h, aad, ct) {
  let y = [0, 0, 0, 0];
  const absorb = data => {
    for (let i = 0; i < data.length; i += 16) {
      const blk = new Array(16).fill(0);
      for (let k = 0; k < 16 && i + k < data.length; k++) blk[k] = data[i + k];
      const b = toW(blk);
      y = gfmul([y[0] ^ b[0], y[1] ^ b[1], y[2] ^ b[2], y[3] ^ b[3]].map(a => a >>> 0), h);
    }
  };
  absorb(aad);
  absorb(ct);
  const al = aad.length * 8, cl = ct.length * 8;                         // bit uzunlukları (64 bit, burada < 2^32)
  y = gfmul([y[0], (y[1] ^ al) >>> 0, y[2], (y[3] ^ cl) >>> 0], h);
  return y;
}

/* Bir anahtar bağlamı: tur anahtarları ve H = E_K(0). */
function gcmKey(key) {
  const rk = expandKey(key);
  return { rk: rk, h: toW(encBlock(rk, new Uint8Array(16))) };
}

/* Şifrele + etiket. iv 12 B. Dönüş { ct, tag } (etiket tagLen bayt). */
function gcmSeal(k, iv, aad, pt, tagLen) {
  const j0 = iv.concat([0, 0, 0, 1]);
  const ct = [];
  const ctr = j0.slice();
  for (let i = 0; i < pt.length; i += 16) {
    for (let p = 15; p >= 12; p--) { ctr[p] = (ctr[p] + 1) & 0xFF; if (ctr[p] !== 0) break; }   // inc32
    const ks = encBlock(k.rk, ctr);
    for (let b = 0; b < 16 && i + b < pt.length; b++) ct.push(pt[i + b] ^ ks[b]);
  }
  const s = ghash(k.h, aad, ct), e = encBlock(k.rk, j0), sb = fromW(s);
  const tag = [];
  for (let i = 0; i < (tagLen || 16); i++) tag.push(sb[i] ^ e[i]);
  return { ct: ct, tag: tag };
}

/* Doğrula + çöz. Etiket tutmazsa null (düz metin verilmez). */
function gcmOpen(k, iv, aad, ct, tag) {
  const j0 = iv.concat([0, 0, 0, 1]);
  const s = ghash(k.h, aad, ct), e = encBlock(k.rk, j0), sb = fromW(s);
  let d = 0;
  for (let i = 0; i < tag.length; i++) d |= (sb[i] ^ e[i]) ^ tag[i];      // sabit zamanlı karşılaştırma
  if (d !== 0 || tag.length < 12) return null;
  const pt = [];
  const ctr = j0.slice();
  for (let i = 0; i < ct.length; i += 16) {
    for (let p = 15; p >= 12; p--) { ctr[p] = (ctr[p] + 1) & 0xFF; if (ctr[p] !== 0) break; }
    const ks = encBlock(k.rk, ctr);
    for (let b = 0; b < 16 && i + b < ct.length; b++) pt.push(ct[i + b] ^ ks[b]);
  }
  return pt;
}

const api = { SBOX, expandKey, encBlock, gcmKey, gcmSeal, gcmOpen };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.AESGCM = api;
})(this);
