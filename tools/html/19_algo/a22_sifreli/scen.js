/* A-22 şifreli bağlantı (K-27) laboratuvarı: senaryolar SC-CR-01..07. PC ve kart uçları gerçek linksec.js + aesgcm.js
   (link_sec.c ile bayt bayt aynı: HT-CR-06) ve fr_core.js (frame.c) ile çalışır. Kartın yapıştırıcısı link_sec.c'deki
   ls_board_open / ls_board_hello / ls_board_tx ve product.c'deki parser_task / tx_task sırasıyla burada yazılıdır; PC'nin
   oturum kararları pcbrain.js onWire / onFrame / ctrl ile aynıdır. Anahtar: HT-CR-04/06'nın test anahtarı 00 01 … 0F
   (gösterim; ürün anahtarı tools/link_key.txt). N_pc ve N_kart sabit tohumlu üreteçten (gerçekte PC'de crypto.getRandomValues,
   kartta donanım RNG): sayfa ve test (tests/host/test_cr_sc.js) her koşuda aynı baytları görür.
   w.tr(çapa, değişkenler): kod görünümündeki satır (build.py çapaları link_sec.c, frame.c, product.c, pcbrain.js'te arar).
   A1 hat maskesi: hatta giden baytların ilk 16'sı maskelidir; izlerde ve bağımsız denetimde (test_cr_sc.js) maskesi
   açılmış çerçeve (plainOf) gösterilir. Alıcının maske adaylarında olmayan çerçeve hatta bulunmaz (sonuç "maske"). */
(function (root) {
'use strict';
const node = typeof module !== 'undefined' && module.exports;
const L = node ? require('../common/linksec.js') : root.LINKSEC;
const G = node ? require('../common/aesgcm.js') : root.AESGCM;
const FC = node ? require('../../17_01_crc16_frame/fr_core.js') :
  { frameEncode: root.frameEncode, rxInit: root.rxInit, framePush: root.framePush, crcAll: root.crcAll };

const K = Array.from({ length: 16 }, (_, i) => i);                 // 00 01 … 0F (HT-CR-04 / 06 test anahtarı)
const KBAD = K.slice().reverse();                                   // 0F 0E … 00: anahtarı bilmeyen cihaz
const S1 = 0x4242, S2 = 0x5A17;                                     // kartın oturumu; yeniden başladıktan sonraki
const T = { HELLO: 0x01, SENSOR: 0x03, JOB: 0x06, STOP_REQ: 0x07, RESUME_REQ: 0x08, HELLO_RSP: 0x81, GRANT: 0x83, ACK: 0x87, HEALTH: 0x89 };
const TN = { 1: 'HELLO', 3: 'SENSOR', 6: 'JOB', 7: 'STOP_REQ', 8: 'RESUME_REQ', 0x81: 'HELLO_RSP', 0x83: 'GRANT', 0x87: 'ACK', 0x89: 'HEALTH' };
const RELIABLE = new Set([2, 4, 5, 6, 7, 8, 9, 10, 11]);           // pcbrain.js RELIABLE: kart ACK / NACK ile cevaplar
/* HELLO_RSP bilgi alanı (28 B, 08_Protokol 4.2): ad "akilli-depo", sürüm 1.0.0, kart, baud 1 000 000, tick 1000 Hz, harita 1,
   mod, reset bayrakları (PIN + POR), önceki neden (açılış), ardışık reset, bayrak. */
const INFO = [0x61, 0x6B, 0x69, 0x6C, 0x6C, 0x69, 0x2D, 0x64, 0x65, 0x70, 0x6F, 0, 1, 0, 0, 0x46, 0, 0x0F, 0x42, 0x40, 0x03, 0xE8, 1, 0, 0x0C, 1, 0, 0];
const HEALTH_B = [2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];             // örnek yük (sayfa B, sayaçlar 0)

const hx = a => Array.from(a || []).map(b => (b & 0xFF).toString(16).toUpperCase().padStart(2, '0')).join(' ');
const h16 = v => '0x' + v.toString(16).toUpperCase().padStart(4, '0');
const p32 = v => [(v >>> 24) & 0xFF, (v >>> 16) & 0xFF, (v >>> 8) & 0xFF, v & 0xFF];
const ivOf = (dir, ctr) => [dir, 0, 0, 0, 0, 0, 0, 0].concat(p32(ctr));    // link_sec.c make_iv
const ivHs = (t, n) => [t].concat(Array.from(n), [0, 0, 0]);               // make_iv_hs
const lcg = seed => () => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7FFFFFFF; return (seed >>> 16) & 0xFF; };
const rand8 = r => Array.from({ length: 8 }, () => r());
const job = (id, pick, drop, prio) => [(id >> 8) & 0xFF, id & 0xFF, pick, drop, prio];
const sensor = (r, rseq) => [r, rseq >> 8, rseq & 0xFF, 1, 21 + 3 * r, 120, 1, 2, 1, 0, 100, 0];   // 12 B (08_Protokol 4.1)
const k4 = ks => ks ? hx(ks.slice(0, 4)) + ' …' : 'yok';
const rekey = (e, ks) => { L.rekey(e, ks); e.ksRaw = ks.slice(); };
/* Hattaki maskeli çerçevenin maskesi açılmış hali (k anahtar bağlamı, n: oturumda CTR, el sıkışmada SEQ & 7). */
const plainOf = (f, k, dir, n) => { const m = L.maskBlock(k, dir, n); return f.map((b, i) => (i < 16 ? b ^ m[i] : b)); };

function kart(session) {
  return { rx: L.endInit(K), tx: L.endInit(K), mb: null, seq: 0, session: session, seen: new Set() };
}
function world(trf) {
  return {
    tr: trf || (() => {}), t: 0,
    pc: { key: K, tx: L.endInit(K), rx: L.endInit(K), npc: null, session: 0, prev: 0, seq: 0, ks: null, rspBad: 0 },
    kb: kart(S1),
    dev: { key: KBAD, tx: L.endInit(KBAD), rx: L.endInit(KBAD), seq: 0, rspBad: 0 },
    kfr: FC.rxInit(), pfr: FC.rxInit(), dfr: FC.rxInit(),
    pr: lcg(0x2EED), kr: lcg(0x6B21), dr: lcg(0x0BAD),
    rec: { hellos: [] }, sealed: [], hs: []
  };
}

/* ---------- uç işlemleri (linksec.js) ve kod izi ---------- */

function sealT(w, e, who, dir, type, session, seq, pt) {
  const ctr = e.ctr + 1;
  const m = L.sealFrame(e, dir, type, session, seq, pt);
  if (!m) {
    w.tr('ls.sealnokey', { uç: who, tip: TN[type], sonuç: 'oturum anahtarı yok: çerçeve yazılmaz', nokey: e.nokey });
    return null;
  }
  const f = plainOf(m, e.sess, dir, ctr);
  const n = pt.length;
  w.tr('ls.ctr', { uç: who, tip: TN[type], 'CTR (bir artar)': ctr, 'IV (12 B)': hx(ivOf(dir, ctr)) });
  w.tr('ls.seal', { uç: who, 'AAD (11 B)': hx(f.slice(2, 13)), 'düz yük': hx(pt), 'şifreli yük': hx(f.slice(13, 13 + n)), 'etiket (12 B)': hx(f.slice(13 + n, 25 + n)) });
  w.sealed.push({ f: f, ks: e.ksRaw, dir: dir, pt: pt.slice() });
  return m;
}

function openT(w, e, who, dir, v) {
  const c = { plain: e.plain, nokey: e.nokey, replay: e.replay, last: e.ctr };
  const pt = L.openFrame(e, dir, v);
  if (e.plain > c.plain) {
    w.tr('ls.plain', { uç: who, VER: v.ver, sonuç: 'sürüm 1 (şifresiz) çerçeve: açılmadan atılır', plain: e.plain });
    return { kind: 'plain' };
  }
  if (e.nokey > c.nokey) {
    w.tr('ls.nokey', { uç: who, 'gelen CTR': v.ctr, sonuç: 'oturum anahtarı yok: açılamaz, atılır', nokey: e.nokey });
    return { kind: 'nokey' };
  }
  if (e.replay > c.replay) {
    w.tr('ls.replay', { uç: who, 'gelen CTR': v.ctr, 'son kabul edilen CTR': c.last, sonuç: 'büyük değil: tekrar, atılır', replay: e.replay });
    return { kind: 'replay' };
  }
  const aad = [2, v.type, v.len, v.session >> 8, v.session & 0xFF, v.seq >> 8, v.seq & 0xFF].concat(p32(v.ctr));
  w.tr('ls.open', { uç: who, 'gelen CTR': v.ctr, 'IV (12 B)': hx(ivOf(dir, v.ctr)), 'AAD (11 B)': hx(aad), 'gelen etiket': hx(v.tag) });
  if (!pt) {
    w.tr('ls.authfail', { uç: who, sonuç: 'hesaplanan etiket gelenle aynı değil: düz yük verilmez', 'son kabul edilen CTR (değişmedi)': e.ctr, auth_fail: e.authFail });
    return { kind: 'auth_fail' };
  }
  w.tr('ls.openok', { uç: who, 'düz yük': hx(pt), 'son kabul edilen CTR': e.ctr, açılan: e.ok });
  return { kind: 'açıldı', pt: pt };
}

/* Çerçeve katmanı (frame.c feed / finish): sürüm başlık boyunu seçer, CRC VER'den etiketin sonuna. */
function frameIn(w, who, lines, next) {
  return (v, r) => {
    lines.hit = true;
    w.tr('ls.ver2', { uç: who, VER: v.ver, başlık: v.ver === 2 ? '13 B (CTR dahil)' : '9 B', kuyruk: v.ver === 2 ? '12 B etiket + 2 B CRC' : '2 B CRC' });
    w.tr('ls.crc', { uç: who, CRC: r === 0 ? 'tuttu' : 'tutmadı', kapsam: v.ver === 2 ? 'VER … ETİKET' : 'VER … yük' });
    if (r !== 0) {
      lines.push({ at: who, kind: 'crc', text: 'CRC tutmadı: çerçeve katmanı attı (crc_err); şifre çözmeye hiç gelmedi' });
      return;
    }
    next(w, v, lines);
  };
}

/* ---------- kart: parser_task (ls_board_open, ls_board_hello) ve tx_task (ls_board_tx) ---------- */

function kbTx(w, type, p) {
  const B = w.kb;
  if (type === T.HELLO_RSP) {
    const hp = B.mb;
    B.mb = null;
    w.tr('ls.txmb', { ls_mb: hp ? 'son doğrulanan HELLO alındı (N_pc, N_kart, K_s)' : 'boş' });
    rekey(B.tx, hp.ks);
    w.tr('ls.txrekey', { 'gönderen uç': 'K_s ' + k4(hp.ks), 'CTR': 0, not: 'bundan sonraki her çerçeve yeni anahtarla' });
    const seq = ++B.seq & 0xFFFF;
    const m = L.helloRspFrame(B.tx, B.session, seq, hp.npc, hp.nb, INFO), f = plainOf(m, B.tx.master, L.LS.DIR_BOARD, seq & 7);
    w.tr('ls.rsp', { 'IV': hx(ivHs(0x52, hp.nb)), 'AAD': 'başlık ‖ N_pc ‖ gövde', 'N_kart (açık)': hx(hp.nb), 'etiket (GMAC, K)': hx(f.slice(f.length - 14, f.length - 2)) });
    w.hs.push({ f: f, key: K, kind: 'R', npc: hp.npc.slice() });
    w.rec.rsp = m.slice();
    w.rec.rspNpc = hp.npc.slice();
    return m;
  }
  w.tr('ls.btxseal', { tip: TN[type], yön: "'K' 0x4B (kart → PC)" });
  return sealT(w, B.tx, 'kart', L.LS.DIR_BOARD, type, B.session, ++B.seq & 0xFFFF, p);
}

function kbFrame(w, v, lines) {
  const B = w.kb;
  if (v.ver === 2 && v.type === T.HELLO) {
    const npc = L.helloCheck(B.rx, v);
    if (!npc) {
      w.tr('ls.hellobad', { 'gelen etiket': hx(v.tag), sonuç: 'uzun dönem anahtarla hesaplanan etiket tutmadı', auth_fail: B.rx.authFail });
      w.tr('ls.parserdrop', { sonuç: 'yan etki yok, cevap yok (NACK da yok)' });
      lines.push({ at: 'kart', kind: 'auth_fail', text: 'HELLO etiketi tutmadı: cevap yok, oturum ve anahtarlar değişmedi' });
      return;
    }
    w.tr('ls.hellook', { 'N_pc': hx(npc), sonuç: 'etiket doğru: gönderen K\'yi biliyor' });
    w.tr('ls.bhello', { dönüş: 'LS_RX_HELLO', 'iç görünüm': "3 B ('P' 1 0)" });
    const nb = rand8(w.kr);
    w.tr('ls.nonce', { 'N_kart': hx(nb), kaynak: 'kartta donanım RNG (sayfada sabit tohum)' });
    w.tr('ls.bskey', { girdi: 'K, N_pc, N_kart' });
    const ks = L.sessionKey(K, npc, nb);
    w.tr('ls.ecb', { uç: 'kart', 'blok (16 B)': hx(npc) + ' ‖ ' + hx(nb), 'K_s = AES(K, blok)': hx(ks) });
    rekey(B.rx, ks);
    w.tr('ls.rxrekey', { 'alan uç': 'K_s ' + k4(ks), 'son kabul edilen CTR': 0 });
    B.mb = { npc: npc, nb: nb, ks: ks };
    w.tr('ls.parsermb', { ls_mb: 'N_pc, N_kart, K_s (1 yer, üzerine yazılır)' });
    lines.push({ at: 'kart', kind: 'hello', text: 'HELLO doğrulandı; N_kart üretildi, K_s hesaplandı, alan uç K_s\'e geçti' });
    const f = kbTx(w, T.HELLO_RSP, INFO);
    lines.push({ at: 'kart', kind: 'tx', text: 'HELLO_RSP gönderildi (gönderen uç K_s\'e geçti); gövde N_kart + 28 B bilgi, açık', bytes: f });
    pcRecv(w, f, lines);
    return;
  }
  w.tr('ls.bopen', { yön: "'P' 0x50 (PC → kart)", tip: TN[v.type] || v.type });
  const o = openT(w, B.rx, 'kart', L.LS.DIR_PC, v);
  if (o.kind !== 'açıldı') {
    w.tr('ls.parserdrop', { sonuç: 'yan etki yok, cevap yok (NACK da yok)', sayaç: o.kind });
    lines.push({ at: 'kart', kind: o.kind, text: WHY[o.kind] });
    return;
  }
  w.tr('ls.bframe', { dönüş: 'LS_RX_FRAME', 'iç görünüm': 'sürüm 1, düz yük → protocol_route' });
  if (!RELIABLE.has(v.type)) {
    lines.push({ at: 'kart', kind: 'açıldı', text: TN[v.type] + ' açıldı → sensor_q (cevap yok)', pt: o.pt });
    return;
  }
  const dup = B.seen.has(v.seq);
  B.seen.add(v.seq);
  lines.push({ at: 'kart', kind: 'açıldı', text: TN[v.type] + ' açıldı → ctrl' + (dup ? ' (aynı SEQ: iç protokolün tekrar algılaması A-04, ikinci yan etki yok)' : ' uyguladı'), pt: o.pt });
  const ack = [v.seq >> 8, v.seq & 0xFF, v.type, dup ? 1 : 0, 0, 0];
  const f = kbTx(w, T.ACK, ack);
  lines.push({ at: 'kart', kind: 'tx', text: 'ACK' + (dup ? ' DUPLICATE' : '') + ' mühürlendi (CTR ' + B.tx.ctr + ')', bytes: f, pt: ack });
  pcRecv(w, f, lines);
}

const WHY = {
  auth_fail: 'etiket tutmadı (auth_fail): değiştirilmiş ya da başka anahtarla mühürlenmiş; atıldı, CTR ilerlemedi',
  replay: 'CTR son kabul edilenden büyük değil (replay): tekrar edilen çerçeve, atıldı',
  nokey: 'oturum anahtarı yok (nokey): açılamaz, atıldı',
  plain: 'şifresiz sürüm 1 çerçeve (plain): ürün firmware\'i almaz, atıldı',
  maske: 'maskesi alıcının adaylarında yok (A1): hatta çerçeve olarak bulunmadı, çöp bayt sayıldı; açılmaya hiç gelmedi'
};
/* Alıcı: maske adayları kurulur, baytlar çerçeve katmanına verilir; hiç çerçeve bulunmadıysa sonuç "maske". */
function recvAt(w, who, e, dir, fr, next, bytes, lines) {
  L.rxMask(e, dir, fr);
  lines.hit = false;
  FC.framePush(fr, bytes, w.t, 0, frameIn(w, who, lines, next));
  if (!lines.hit) lines.push({ at: who, kind: 'maske', text: WHY.maske });
}

function kbRecv(w, bytes, lines) { recvAt(w, 'kart', w.kb.rx, L.LS.DIR_PC, w.kfr, kbFrame, bytes, lines); }

/* ---------- PC: pcbrain.js onWire / onFrame ---------- */

function pcFrame(w, v, lines) {
  const P = w.pc;
  if (v.ver === 2 && v.type === T.HELLO_RSP) {
    const nb = P.npc ? L.helloRspCheck(P.rx, v, P.npc) : null;
    if (!nb) {
      P.rspBad++;
      w.tr('ls.rspbad', { uç: 'PC', 'beklenen N_pc': hx(P.npc), sonuç: 'etiket tutmadı: başka HELLO\'nun cevabı ya da yanlış anahtar' });
      w.tr('ls.pcrspbad', { rspBad: P.rspBad, sonuç: 'oturum açılmadı, anahtarlar değişmedi' });
      lines.push({ at: 'PC', kind: 'rspbad', text: 'HELLO_RSP doğrulanamadı (N_pc bu PC\'nin son HELLO\'su değil): yok sayıldı, PC eski anahtarda kaldı' });
      return;
    }
    w.tr('ls.rspok', { uç: 'PC', 'N_kart': hx(nb), oturum: h16(v.session) });
    w.tr('ls.pcrsp', { uç: 'PC', girdi: 'K, N_pc, N_kart' });
    const ks = L.sessionKey(P.key, P.npc, nb);
    w.tr('ls.ecb', { uç: 'PC', 'blok (16 B)': hx(P.npc) + ' ‖ ' + hx(nb), 'K_s = AES(K, blok)': hx(ks) });
    rekey(P.tx, ks);
    rekey(P.rx, ks);
    P.ks = ks.slice();
    let text = 'HELLO_RSP doğrulandı; PC aynı K_s\'i hesapladı, iki ucu K_s\'e geçti; oturum ' + h16(v.session);
    if (P.prev) {
      if (v.session === P.prev) {
        w.tr('ls.samesess', { 'önceki oturum': h16(P.prev), 'yeni': h16(v.session), sonuç: 'yalnız bağlantı kesilmişti: kaldığı yerden' });
        text += ' (öncekiyle aynı: kaldığı yerden sürer)';
      } else {
        w.tr('ls.newsess', { 'önceki oturum': h16(P.prev), 'yeni': h16(v.session), sonuç: 'kart yeniden başlamış: bekleyen komutlar ve GRANT aynası silinir' });
        text += ' (oturum değişti ' + h16(P.prev) + ' → ' + h16(v.session) + ': kart yeniden başlamış)';
      }
      P.prev = 0;
    }
    P.session = v.session;
    lines.push({ at: 'PC', kind: 'oturum', text: text });
    return;
  }
  w.tr('ls.pcopen', { uç: 'PC', yön: "'K' 0x4B (kart → PC)" });
  const o = openT(w, P.rx, 'PC', L.LS.DIR_BOARD, v);
  lines.push({ at: 'PC', kind: o.kind, text: o.kind === 'açıldı' ? (TN[v.type] || v.type) + ' açıldı' : WHY[o.kind], pt: o.pt });
}

function pcRecv(w, bytes, lines) { recvAt(w, 'PC', w.pc.rx, L.LS.DIR_BOARD, w.pfr, pcFrame, bytes, lines); }

/* Anahtarı bilmeyen cihaz: yalnız dinler ve HELLO gönderir. */
function devFrame(w, v, lines) {
  const D = w.dev;
  if (v.ver === 2 && v.type === T.HELLO_RSP) {
    const nb = L.helloRspCheck(D.rx, v, w.rec.rspNpc);
    if (!nb) {
      D.rspBad++;
      w.tr('ls.rspbad', { uç: 'yanlış anahtarlı cihaz', 'N_pc (dinledi)': hx(w.rec.rspNpc), 'N_kart (dinledi)': hx(v.payload.slice(0, 8)), sonuç: 'etiket tutmadı: K bilinmeden doğrulanamaz' });
      lines.push({ at: 'cihaz', kind: 'rspbad', text: 'etiket tutmadı: cihaz cevabın gerçek olduğunu bile doğrulayamaz. N_pc ve N_kart hatta açık gitti ama K olmadan K_s = AES(K, N_pc ‖ N_kart) hesaplanamaz' });
    }
  }
}

function devRecv(w, bytes, lines) { recvAt(w, 'cihaz', w.dev.rx, L.LS.DIR_BOARD, w.dfr, devFrame, bytes, lines); }

/* ---------- gönderenler ---------- */

function pcHello(w, o, renew) {
  const P = w.pc;
  if (renew) {
    w.tr('ls.silent', { 'son doğrulanmış çerçeve': '2 s\'den eski', 'oturum (kapandı)': h16(P.session), sonuç: 'robotlar bağlantı STOP\'unda, HELLO yenileniyor' });
    P.prev = P.session;
    P.session = 0;
  }
  P.npc = rand8(w.pr);
  const seq = ++P.seq & 0xFFFF, m = L.helloFrame(P.tx, seq, P.npc), f = plainOf(m, P.tx.master, L.LS.DIR_PC, seq & 7);
  w.tr('ls.hello', { uç: 'PC', 'N_pc (rastgele)': hx(P.npc), 'IV': hx(ivHs(0x48, P.npc)), 'gövde (açık)': hx(f.slice(13, 24)), 'etiket (GMAC, K)': hx(f.slice(24, 36)) });
  w.hs.push({ f: f, key: P.key, kind: 'H' });
  w.rec.hellos.push(m.slice());
  o.plainBody = true;
  return m;
}
function devHello(w, o) {
  const D = w.dev, npc = rand8(w.dr);
  const seq = ++D.seq & 0xFFFF, m = L.helloFrame(D.tx, seq, npc), f = plainOf(m, D.tx.master, L.LS.DIR_PC, seq & 7);
  w.tr('ls.hello', { uç: 'yanlış anahtarlı cihaz', 'N_pc': hx(npc), 'etiket (GMAC, yanlış K)': hx(f.slice(24, 36)) });
  o.plainBody = true;
  return m;
}
function pcSeal(w, o, type, p, seq) {
  const P = w.pc;
  const s = seq === undefined ? (++P.seq & 0xFFFF) : seq;
  o.pt = p.slice();
  return sealT(w, P.tx, 'PC', L.LS.DIR_PC, type, P.session, s, p);
}
function kbSend(w, o, type, p) {
  o.pt = p.slice();
  const f = kbTx(w, type, p);
  if (!f) o.lines.push({ at: 'kart', kind: 'nokey', text: 'oturum anahtarı yok: ' + TN[type] + ' gönderilmedi (ls_tx.nokey); tx yine "işlendi" sayar, sağlık izlemesi takılmaz' });
  return f;
}
/* Saldırgan: baytları değiştirir ve CRC'yi düzeltir. CRC gizli değildir ve affindir (crc(a ⊕ d) = crc(a) ⊕ crc(d) ⊕ crc(0)):
   maskeyi bilmeden de düzeltilir. */
function tamper(o, f, idx, mask) {
  const g = f.slice(), d = new Array(f.length - 4).fill(0);
  idx.forEach(i => { g[i] ^= mask; d[i - 2] = mask; });
  const old = (f[f.length - 2] << 8) | f[f.length - 1];
  const c = old ^ FC.crcAll(d) ^ FC.crcAll(d.map(() => 0));
  g[g.length - 2] = (c >> 8) & 0xFF;
  g[g.length - 1] = c & 0xFF;
  o.mod = idx.concat([g.length - 2, g.length - 1]);
  return g;
}
function noise(o, f, i, mask) {
  const g = f.slice();
  g[i] ^= mask;
  o.mod = [i];
  return g;
}

function handshake(w) {
  const o = { lines: [] };
  kbRecv(w, pcHello(w, o, false), o.lines);
}
const PRE = {
  hs: handshake,
  kreset: w => { w.kb = kart(S2); w.kfr = FC.rxInit(); }    // RESET: RAM'deki anahtarlar ve sayaçlar silinir, yeni oturum
};
const PRE_TEXT = { hs: 'el sıkışma yapıldı (oturum 0x4242)', kreset: 'kart yeniden başladı (oturum anahtarı silindi, yeni oturum 0x5A17)' };

const SCEN = [
  { id: 'SC-CR-01', title: 'El sıkışma', pre: [],
    note: 'Bağlantı yeni kuruluyor, iki uçta da oturum anahtarı yok. PC rastgele N_pc ile HELLO gönderir; gövde açıktır ama uzun dönem anahtar K ile etiketlenir. Kart etiketi doğrular, kendi N_kart\'ını üretir, K_s = AES(K, N_pc ‖ N_kart) hesaplar ve HELLO_RSP ile cevap verir. PC cevabı doğrular, aynı K_s\'i hesaplar. Sonra iki yönde ilk şifreli çerçeveler (CTR 1).',
    items: [
      { who: 'pc', label: 'HELLO: rastgele N_pc, K ile etiket', make: (w, o) => pcHello(w, o, false), expect: 'kart:hello pc:oturum' },
      { who: 'pc', label: 'SENSOR R1: PC\'nin ilk şifreli çerçevesi (CTR 1)', make: (w, o) => pcSeal(w, o, T.SENSOR, sensor(1, 1)), expect: 'kart:açıldı' },
      { who: 'kb', label: 'GRANT R1: kartın ilk şifreli çerçevesi (CTR 1)', make: (w, o) => kbSend(w, o, T.GRANT, [1, 1, 2, 21, 22]), expect: 'pc:açıldı' }
    ] },
  { id: 'SC-CR-02', title: 'JOB: mühürle ve aç', pre: ['hs'],
    note: 'El sıkışma yapılmış. PC iş emri JOB 501\'i (Y1 → T1) mühürler: başlık açık kalır ama etikete girer (AAD), 5 baytlık yük şifrelenir, sonuna 12 B etiket eklenir. Kart açar ve ACK\'i mühürleyerek cevaplar. Sonra aynı JOB aynı SEQ ile yeniden gönderilir (ACK kaybolsaydı PC böyle yapardı): düz yük aynı, CTR farklı olduğu için şifreli yük de etiket de bambaşka.',
    items: [
      { who: 'pc', label: 'JOB 501: Y1 → T1 (SEQ 10, CTR 1)', make: (w, o) => pcSeal(w, o, T.JOB, job(501, 0, 4, 0), 10), expect: 'kart:açıldı pc:açıldı' },
      { who: 'pc', t: 150, label: 'Aynı JOB 501 yeniden: aynı SEQ 10, aynı yük, yeni CTR 2', make: (w, o) => pcSeal(w, o, T.JOB, job(501, 0, 4, 0), 10), expect: 'kart:açıldı pc:açıldı' }
    ] },
  { id: 'SC-CR-03', title: 'Bir bit değiştirilmiş', pre: ['hs'],
    note: 'Saldırgan hattın ortasında. PC\'nin JOB 502\'sini yakalar ve şifreli yükün tek bitini çevirir. CTR kipinde şifreli bitin çevrilmesi düz yükte aynı biti çevirir (alım noktası Y1 → Y2 olurdu); CRC gizli olmadığı için onu da yeniden hesaplar: çerçeve katmanı kabul eder. Etiket ise tutmaz. Sonra başlıktaki SEQ değiştirilir (başlık şifreli değil ama AAD), sonra hat gürültüsü (CRC düzeltilmemiş). En sonda asıl çerçeve ulaşır: değiştirilmiş kopyalar CTR\'yi ilerletmediği için kabul edilir.',
    items: [
      { who: 'att', label: 'PC JOB 502 gönderir; saldırgan şifreli yükün 1 bitini (alım noktası baytı) çevirir, CRC\'yi yeniden hesaplar', make: (w, o) => { const f = pcSeal(w, o, T.JOB, job(502, 0, 4, 0), 20); w.rec.orig = f.slice(); return tamper(o, f, [15], 0x01); }, expect: 'kart:auth_fail' },
      { who: 'att', label: 'Aynı çerçevede bu kez başlıktaki SEQ\'in 1 biti çevrilir (AAD), CRC yeniden hesaplanır', make: (w, o) => { o.pt = job(502, 0, 4, 0); return tamper(o, w.rec.orig, [8], 0x01); }, expect: 'kart:auth_fail' },
      { who: 'hat', label: 'Hat gürültüsü: etiketin 1 biti bozulur, CRC düzeltilmez', make: (w, o) => { o.pt = job(502, 0, 4, 0); return noise(o, w.rec.orig, 22, 0x10); }, expect: 'kart:crc' },
      { who: 'pc', label: 'Asıl çerçeve (değişmemiş) ulaşır', make: (w, o) => { o.pt = job(502, 0, 4, 0); return w.rec.orig.slice(); }, expect: 'kart:açıldı pc:açıldı' }
    ] },
  { id: 'SC-CR-04', title: 'Tekrar (replay)', pre: ['hs'],
    note: 'Saldırgan çerçeveleri okuyamaz ama kaydedip yeniden gönderebilir. Operatör önce RESUME_REQ (robotlar yürüsün), sonra STOP_REQ (dursun) gönderir. Saldırgan kaydettiği RESUME\'u yeniden gönderir: maskesi doğru anahtardan (A1: kart onu hatta bulur) ama CTR\'si son kabul edilenden küçük, kart açmadan atar, robotlar durmaya devam eder. Sonra saldırgan bir SENSOR\'ü tutar (karta ulaşmaz); sonraki SENSOR sayacı bir atlamış olsa da kabul edilir (kayıp normaldir); tutulan çerçeve geç gelince tekrar sayılır.',
    items: [
      { who: 'pc', label: 'RESUME_REQ (bütün robotlar): operatör devam ettirir · saldırgan kaydeder', make: (w, o) => { const f = pcSeal(w, o, T.RESUME_REQ, [0xFF]); w.rec.resume = f.slice(); return f; }, expect: 'kart:açıldı pc:açıldı' },
      { who: 'pc', t: 3000, label: 'STOP_REQ (bütün robotlar): operatör durdurur', make: (w, o) => pcSeal(w, o, T.STOP_REQ, [0xFF, 1]), expect: 'kart:açıldı pc:açıldı' },
      { who: 'att', t: 1000, label: 'Saldırgan kaydettiği RESUME_REQ\'i aynen yeniden gönderir', make: (w, o) => { o.pt = [0xFF]; return w.rec.resume.slice(); }, expect: 'kart:replay' },
      { who: 'pc', label: 'SENSOR R2 (CTR 3) · saldırgan hatta tutar, karta ulaşmaz', lost: 'saldırgan tuttu: karta ulaşmadı', make: (w, o) => { const f = pcSeal(w, o, T.SENSOR, sensor(2, 7)); w.rec.held = f.slice(); return f; }, expect: 'hat:kayıp' },
      { who: 'pc', label: 'SENSOR R2 (CTR 4): sayaç bir atladı', make: (w, o) => pcSeal(w, o, T.SENSOR, sensor(2, 8)), expect: 'kart:açıldı' },
      { who: 'att', label: 'Saldırgan tuttuğu CTR 3\'ü şimdi gönderir (geç gelen eski çerçeve)', make: (w, o) => { o.pt = sensor(2, 7); return w.rec.held.slice(); }, expect: 'kart:replay' }
    ] },
  { id: 'SC-CR-05', title: 'Anahtarsız ve şifresiz', pre: ['hs', 'kreset'],
    note: 'Kart RESET ile yeniden başladı: oturum anahtarları RAM\'deydi, silindi; yeni oturum 0x5A17. Kart HEALTH göndermek ister ama anahtarı yok: gönderilmez. PC durumu henüz fark etmedi, eski anahtarla gönderir: kartın yalnız HELLO adayları var, çerçeve hatta bulunmaz. Şifresiz sürüm 1 bir JOB (bring-up aracı ya da saldırgan) CRC\'si doğru olsa da reddedilir. 2 s doğrulanmış çerçeve gelmeyince PC HELLO\'yu yeniler; cevaptaki oturum farklı olduğu için kartın yeniden başladığını anlar.',
    items: [
      { who: 'kb', label: 'Kart (yeni açıldı) HEALTH göndermek ister: oturum anahtarı yok', make: (w, o) => kbSend(w, o, T.HEALTH, HEALTH_B), expect: 'kart:nokey' },
      { who: 'pc', label: 'PC yeniden başlamayı henüz fark etmedi: SENSOR R1 eski K_s ile', make: (w, o) => pcSeal(w, o, T.SENSOR, sensor(1, 30)), expect: 'kart:maske' },
      { who: 'att', label: 'Şifresiz sürüm 1 JOB 777 (CRC doğru; bring-up aracı ya da saldırgan)', make: (w, o) => { o.pt = job(777, 0, 4, 0); o.v1 = true; return FC.frameEncode(128, T.JOB, S1, 77, o.pt); }, expect: 'kart:plain' },
      { who: 'pc', t: 2000, label: '2 s doğrulanmış çerçeve yok: PC HELLO\'yu yeniler (yeni N_pc)', make: (w, o) => pcHello(w, o, true), expect: 'kart:hello pc:oturum' },
      { who: 'pc', label: 'JOB 778: yeni oturumda, yeni K_s ile', make: (w, o) => pcSeal(w, o, T.JOB, job(778, 8, 12, 0), 31), expect: 'kart:açıldı pc:açıldı' }
    ] },
  { id: 'SC-CR-06', title: 'Yanlış anahtarlı HELLO', pre: ['hs'],
    note: 'Asıl PC ile kart arasında oturum var. Anahtarı bilmeyen bir cihaz HELLO gönderir: maskesi yanlış anahtardan, kart onu hatta çerçeve olarak bile bulmaz (A1); bulsa da etiketi tutmazdı. Cevap vermez, mevcut oturumu bozmaz (anahtarlar yalnız doğrulanmış HELLO\'da değişir). 300 ms sonra yeni N_pc ile denemesi de aynı sonucu alır. Asıl PC\'nin çerçeveleri açılmaya devam eder. Cihaz asıl el sıkışmayı dinlemiş olsa bile kartın cevabını bulamaz, oturum anahtarını hesaplayamaz.',
    items: [
      { who: 'dev', label: 'Anahtarı bilmeyen cihaz HELLO gönderir (etiket yanlış K ile)', make: (w, o) => devHello(w, o), expect: 'kart:maske' },
      { who: 'dev', t: 300, label: '300 ms sonra yeniden (yeni N_pc)', make: (w, o) => devHello(w, o), expect: 'kart:maske' },
      { who: 'pc', label: 'Asıl PC: SENSOR R1 (oturum bozuldu mu?)', make: (w, o) => pcSeal(w, o, T.SENSOR, sensor(1, 40)), expect: 'kart:açıldı' },
      { who: 'kb', to: 'dev', label: 'Cihaz asıl el sıkışmayı dinlemişti: kartın HELLO_RSP\'sini doğrulamayı dener', make: (w, o) => { o.plainBody = true; return w.rec.rsp.slice(); }, expect: 'cihaz:maske' }
    ] },
  { id: 'SC-CR-07', title: 'Eski HELLO tekrarı (sınır)', pre: ['hs', 'hs'],
    note: 'Dürüst sınır: HELLO\'nun sayacı yoktur, etiketi gerçektir. Saldırgan önceki bir el sıkışmanın HELLO\'sunu yeniden gönderirse kart onu kabul eder, yeni N_kart ile yeni anahtara geçer. PC\'nin son N_pc\'si o değil: cevabı reddeder, eski anahtarda kalır. İki uç birbirinin çerçevesini bulamaz (maske adayları farklı anahtardan). Saldırgan hiçbir şey okuyamaz ve değiştiremez ama bağlantıyı kesmiş olur: PC 2 s sonra HELLO\'yu yeniler, aynı oturumla kaldığı yerden sürer. Bu bir hizmet engellemedir; önlenmez (bölüm 09).',
    items: [
      { who: 'att', label: 'Saldırgan önceki el sıkışmanın HELLO\'sunu (eski N_pc) yeniden gönderir', make: (w, o) => { o.plainBody = true; return w.rec.hellos[0].slice(); }, expect: 'kart:hello pc:rspbad' },
      { who: 'pc', label: 'PC (hâlâ önceki K_s) SENSOR R1 gönderir', make: (w, o) => pcSeal(w, o, T.SENSOR, sensor(1, 50)), expect: 'kart:maske' },
      { who: 'kb', label: 'Kart (yeni K_s ile) GRANT R1 gönderir', make: (w, o) => kbSend(w, o, T.GRANT, [1, 2, 1, 22]), expect: 'pc:maske' },
      { who: 'pc', t: 2000, label: '2 s doğrulanmış çerçeve yok: PC HELLO\'yu yeniler', make: (w, o) => pcHello(w, o, true), expect: 'kart:hello pc:oturum' },
      { who: 'pc', label: 'SENSOR R1: yeni K_s ile', make: (w, o) => pcSeal(w, o, T.SENSOR, sensor(1, 51)), expect: 'kart:açıldı' }
    ] }
];

/* Bir gönderim: gönderen baytları üretir, alıcı işler (cevaplar aynı adımda karşı uca gider). */
function step(w, it) {
  w.t += it.t || 50;
  const o = { label: it.label, who: it.who, to: it.to || (it.who === 'kb' ? 'pc' : 'kb'), t: w.t, bytes: null, pt: null, mod: [], lines: [], plainBody: false, v1: false };
  o.bytes = it.make(w, o) || null;
  if (o.bytes && it.lost) o.lines.push({ at: 'hat', kind: 'kayıp', text: it.lost });
  else if (o.bytes) ({ kb: kbRecv, pc: pcRecv, dev: devRecv })[o.to](w, o.bytes, o.lines);
  o.sum = o.lines.filter(l => l.kind !== 'tx').map(l => l.at.toLowerCase() + ':' + l.kind).join(' ');
  return o;
}

/* Senaryo dünyası: hazırlık adımları izsiz koşar, sonra w.next() her çağrıda bir gönderim. */
function make(i, trf) {
  const sc = SCEN[i], w = world(null);
  (sc.pre || []).forEach(p => PRE[p](w));
  w.tr = trf || (() => {});
  w.t = 0;
  w.sc = sc;
  w.idx = 0;
  w.next = () => (w.idx < sc.items.length ? step(w, sc.items[w.idx++]) : null);
  return w;
}

/* Bölüm 01 ve 02'nin canlı hesapları: SC-CR-02'nin JOB'u. CTR kipinin içi elle (AES bloğu + XOR) ve nonce tekrarı. */
function demo() {
  const w = make(1);
  const o = w.next();
  const f = w.sealed[0].f, ks = w.kb.rx.ksRaw, n = o.pt.length;
  const iv = ivOf(L.LS.DIR_PC, 1), cb = iv.concat([0, 0, 0, 2]);      // ilk veri bloğu: J0 = IV ‖ 00000001, veri J0 + 1
  const stream = Array.from(G.encBlock(G.expandKey(ks), cb));
  const ct = o.pt.map((b, i) => b ^ stream[i]);
  const k = G.gcmKey(ks), aad = f.slice(2, 13);
  const pA = job(501, 0, 4, 0), pB = job(502, 8, 12, 1);
  const cA = G.gcmSeal(k, iv, aad, pA, 12).ct, cB = G.gcmSeal(k, iv, aad, pB, 12).ct;
  const cB2 = G.gcmSeal(k, ivOf(L.LS.DIR_PC, 2), aad, pB, 12).ct;
  const x = (a, b) => a.map((v, i) => v ^ b[i]);
  return { frame: f, ks: ks, iv: iv, cb: cb, stream: stream, pt: o.pt, ct: ct, ctFrame: f.slice(13, 13 + n), tag: f.slice(13 + n, 25 + n),
           pA: pA, pB: pB, cA: cA, cB: cB, cB2: cB2, xC: x(cA, cB), xP: x(pA, pB), xC2: x(cA, cB2) };
}

const api = { SCEN, PRE_TEXT, K, KBAD, S1, S2, T, TN, L, hx, ivOf, ivHs, plainOf, make, demo };
if (node) module.exports = api;
else root.CRSCEN = api;
})(this);
