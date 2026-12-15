// A-22 (K-27): şifreli bağlantı sayfasının senaryoları (SC-CR-01..07). Her senaryo gerçek linksec.js + aesgcm.js +
// fr_core.js ile koşar (tools/html/19_algo/a22_sifreli/scen.js); her gönderimin sonucu beklenenle, uçların sayaçları ve
// anahtarları senaryonun ölçütüyle karşılaştırılır. Ayrıca senaryolarda mühürlenen her çerçeve Node'un kendi AES-GCM'iyle
// (OpenSSL) bağımsız açılır, her el sıkışma etiketi ve oturum anahtarı bağımsız hesaplanır: sayfadaki baytlar gerçek
// AES-128-GCM'dir. Hata varsa çıkış kodu 1.
//   node test_cr_sc.js
'use strict';
const path = require('path');
const crypto = require('crypto');
const S = require(path.join(__dirname, '..', '..', 'tools', 'html', '19_algo', 'a22_sifreli', 'scen.js'));

let fails = 0, checks = 0, sends = 0, indep = 0;
const check = (ok, id, what) => { checks++; if (!ok) { console.error('FAIL ' + id + ': ' + what); fails++; } return ok; };
const H = a => Buffer.from(a).toString('hex').toUpperCase();
const B = a => Buffer.from(a);

/* Mühürlenmiş çerçeve (sürüm 2) Node ile açılır: anahtar K_s, IV yön ‖ 0 ‖ CTR, AAD VER..CTR, etiket 12 B. */
function nodeOpen(s) {
  const f = s.f, n = f[4], ctr = ((f[9] << 24) | (f[10] << 16) | (f[11] << 8) | f[12]) >>> 0;
  try {
    const d = crypto.createDecipheriv('aes-128-gcm', B(s.ks), B(S.ivOf(s.dir, ctr)), { authTagLength: 12 });
    d.setAAD(B(f.slice(2, 13)));
    d.setAuthTag(B(f.slice(13 + n, 25 + n)));
    const pt = Buffer.concat([d.update(B(f.slice(13, 13 + n))), d.final()]);
    return H(pt) === H(s.pt);
  } catch (e) {
    return false;
  }
}
/* El sıkışma etiketi: GMAC = boş düz metinli GCM, anahtar K; HELLO AAD = başlık ‖ gövde, HELLO_RSP AAD = başlık ‖ N_pc ‖ gövde. */
function nodeGmac(h) {
  const f = h.f, n = f[4], body = f.slice(13, 13 + n);
  const iv = h.kind === 'H' ? S.ivHs(0x48, body.slice(3, 11)) : S.ivHs(0x52, body.slice(0, 8));
  const aad = f.slice(2, 13).concat(h.kind === 'H' ? [] : h.npc, body);
  const c = crypto.createCipheriv('aes-128-gcm', B(h.key), B(iv), { authTagLength: 12 });
  c.setAAD(B(aad));
  c.update(Buffer.alloc(0));
  c.final();
  return H(c.getAuthTag()) === H(f.slice(13 + n, 25 + n));
}
const ecb = (key, block) => { const c = crypto.createCipheriv('aes-128-ecb', B(key), null); c.setAutoPadding(false); return Array.from(Buffer.concat([c.update(B(block)), c.final()])); };
const zero = e => e.authFail === 0 && e.replay === 0 && e.nokey === 0 && e.plain === 0;

/* Senaryoya özgü ölçütler; dönüş PASS satırının açıklaması. */
const CRIT = {
  'SC-CR-01': (w, o, id) => {
    const P = w.pc, K = w.kb, nb = w.hs.filter(h => h.kind === 'R').pop().f.slice(13, 21);   // maskesi açılmış HELLO_RSP
    check(H(P.ks) === H(K.rx.ksRaw) && H(P.ks) === H(K.tx.ksRaw), id, 'PC ve kart farklı K_s');
    check(H(P.ks) === H(ecb(S.K, P.npc.concat(nb))), id, 'K_s Node AES-ECB(K, N_pc ‖ N_kart) ile aynı değil');
    check(P.tx.ctr === 1 && K.rx.ctr === 1 && K.tx.ctr === 1 && P.rx.ctr === 1, id, 'CTR 1 değil');
    check(zero(P.tx) && zero(P.rx) && zero(K.rx) && zero(K.tx) && w.kfr.crcErr === 0, id, 'reddedilen var');
    check(o[0].bytes.length === 38 && w.rec.rsp.length === 63 && P.session === S.S1, id, 'HELLO / HELLO_RSP boyu ya da oturum');
    return 'HELLO 38 B, HELLO_RSP 63 B; iki uçta aynı K_s (Node AES-ECB ile aynı); dört uçta CTR 1, reddedilen yok';
  },
  'SC-CR-02': (w, o, id) => {
    const pcs = w.sealed.filter(x => x.dir === S.L.LS.DIR_PC), a = pcs[0].f, b = pcs[1].f, d = S.demo();   // maskesi açılmış
    check(H(o[0].pt) === H(o[1].pt) && a[8] === b[8], id, 'iki gönderimin düz yükü ya da SEQ\'i farklı');
    check(H(a.slice(13, 18)) !== H(b.slice(13, 18)) && H(a.slice(18, 30)) !== H(b.slice(18, 30)), id, 'aynı yük aynı şifreli metni verdi');
    check(H(a.slice(13, 18)) !== H(o[0].pt), id, 'yük hatta düz görünüyor');
    check(H(d.ct) === H(d.ctFrame), id, 'elle CTR (AES(K_s, IV ‖ 2) ⊕ yük) çerçevedekiyle aynı değil');
    check(H(d.xC) === H(d.xP) && H(d.xC2) !== H(d.xP), id, 'nonce tekrarı gösterimi');
    const ack2 = o[1].lines.find(l => l.kind === 'tx');
    check(ack2 && ack2.pt[3] === 1 && w.kb.rx.ctr === 2 && w.pc.rx.ctr === 2, id, 'ikinci ACK DUPLICATE değil ya da CTR');
    return 'aynı düz yük CTR 1 ve 2 ile iki farklı şifreli yük ve etiket; elle hesaplanan AES(K_s, IV ‖ 2) ⊕ yük çerçevedekiyle aynı; aynı IV\'de C1 ⊕ C2 = P1 ⊕ P2';
  },
  'SC-CR-03': (w, o, id) => {
    const K = w.kb;
    check(K.rx.authFail === 2 && w.kfr.crcErr === 1 && K.rx.ctr === 1 && K.rx.ok === 1, id, 'auth_fail ' + K.rx.authFail + ', crc ' + w.kfr.crcErr + ', CTR ' + K.rx.ctr);
    check(o[0].mod.length === 3 && o[1].mod.length === 3 && o[2].mod.length === 1, id, 'değişen bayt işaretleri');
    return 'yükte ve başlıkta çevrilen bit etiketle yakalandı (auth_fail 2), gürültü CRC ile (crc_err 1); CTR yalnız asıl çerçeveyle 1 oldu';
  },
  'SC-CR-04': (w, o, id) => {
    const K = w.kb;
    check(K.rx.replay === 2 && K.rx.ctr === 4 && K.rx.authFail === 0 && K.rx.ok === 3, id, 'replay ' + K.rx.replay + ', CTR ' + K.rx.ctr);
    return 'kaydedilen RESUME_REQ ve geç gelen CTR 3 tekrar sayıldı (replay 2); atlayan sayaç (3 → 4) kabul edildi';
  },
  'SC-CR-05': (w, o, id) => {
    const K = w.kb;
    check(K.tx.nokey === 1 && K.rx.nokey === 0 && K.rx.plain === 1 && K.rx.ok === 1, id, 'nokey / plain sayaçları');
    check(w.pc.session === S.S2 && /oturum değişti/.test(o[3].lines.map(l => l.text).join(' ')), id, 'PC kartın yeniden başladığını anlamadı');
    return 'anahtarsız kart göndermedi (tx nokey 1), eski anahtarlı çerçeve hatta bulunmadı (maske), sürüm 1 JOB atıldı (plain 1); PC oturum değişimini (0x4242 → 0x5A17) gördü';
  },
  'SC-CR-06': (w, o, id) => {
    const K = w.kb;
    check(K.rx.authFail === 0 && K.rx.ctr === 1 && K.rx.ok === 1 && K.mb === null, id, 'kart sayaçları ya da oturum bozuldu');
    check(H(K.rx.ksRaw) === H(w.pc.ks) && w.dev.rspBad === 0, id, 'asıl oturum anahtarı değişti ya da cihaz cevabı doğruladı');
    return 'yanlış anahtarlı HELLO iki kez hatta bulunmadı (maske), asıl oturum bozulmadı; cihaz dinlediği HELLO_RSP\'yi hatta bulamadı';
  },
  'SC-CR-07': (w, o, id) => {
    const K = w.kb, P = w.pc;
    check(P.rspBad === 1 && K.rx.authFail === 0 && P.rx.authFail === 1 && P.session === S.S1, id, 'rspBad ' + P.rspBad + ', kart auth_fail ' + K.rx.authFail + ', PC auth_fail ' + P.rx.authFail);
    check(/aynı/.test(o[3].lines.map(l => l.text).join(' ')) && K.rx.ctr === 1 && H(K.rx.ksRaw) === H(P.ks), id, 'yenileme aynı oturumla bitmedi');
    return 'eski HELLO kabul edildi (sayacı yok): iki yönde birer çerçeve bulunamadı (maske); PC 2 s sonra yeniden el sıkıştı, oturum aynı (0x4242): kayıp yalnız süre';
  }
};

S.SCEN.forEach((sc, i) => {
  const w = S.make(i), outs = [], n0 = fails;
  for (let o = w.next(); o; o = w.next()) outs.push(o);
  sends += outs.length;
  check(outs.length === sc.items.length, sc.id, 'gönderim sayısı');
  outs.forEach((o, k) => check(o.sum === sc.items[k].expect, sc.id, (k + 1) + '. gönderim "' + o.sum + '", beklenen "' + sc.items[k].expect + '"'));
  w.sealed.forEach(s => { indep++; check(nodeOpen(s), sc.id, 'Node crypto açamadı: ' + H(s.f)); });
  w.hs.forEach(h => { indep++; check(nodeGmac(h), sc.id, 'el sıkışma etiketi Node ile tutmadı: ' + H(h.f)); });
  const msg = CRIT[sc.id](w, outs, sc.id);
  if (fails === n0) console.log('PASS ' + sc.id + ' ' + sc.title + ': ' + msg);
});
if (fails) process.exit(1);
console.log('PASS SC-CR-01..07: ' + S.SCEN.length + ' senaryo, ' + sends + ' gönderim; ' + indep + ' çerçeve Node crypto ile bağımsız doğrulandı (' + checks + ' kontrol)');
