/* A-03 / A-04 senaryoları (SC-PR-01..07): PC'nin gönderdikleri ve kartın cevabı. Kart tarafı: fr_core.js (A-02) →
   proto.js protocol_route (A-03) → dedup (A-04) → ctrl yerine sabit karar (JOB önceliği > 1 → NACK BAD_ARG, diğerleri
   uygulanır). Sayfa laboratuvarı ve test_pr_js.js aynı tabloyu kullanır. */
(function (root) {
'use strict';
const node = typeof module !== 'undefined' && module.exports;
const FC = node ? require('../../17_01_crc16_frame/fr_core.js') : { frameEncode: root.frameEncode, rxInit: root.rxInit, framePush: root.framePush, crcAll: root.crcAll };
const P = node ? require('../common/proto.js') : root.PROTO;
const SESSION = 0x4242, OLD = 0x1111;

const enc = (type, session, seq, p) => FC.frameEncode(128, type, session, seq, p);
const job = (id, pick, drop, prio) => [id >> 8, id & 0xFF, pick, drop, prio];
const ev = (robot, eseq, kind, a, b, gen) => [robot, eseq >> 8, eseq & 0xFF, kind, a, b, 0, gen];
const sensor = (robot, rseq) => [robot, rseq >> 8, rseq & 0xFF, 1, 21 + 3 * robot, 120, 1, 2, 1, 0, 100, 0];   // 12 B (08_Protokol 4.1)
const item = (label, bytes, t) => ({ label: label, bytes: bytes, t: t || 0 });

/* Bilinmeyen sürüm: VER 3 (2, şifreli zarfa ayrıldı: K-27, link_sec.h; bu sayfa zarfın içindeki protokolü gösterir). */
function verTwo() {
  const f = enc(P.P2B.EVENT, SESSION, 30, ev(1, 9, 2, 1, 21, 1));
  f[2] = 3;
  const c = FC.crcAll(f.slice(2, f.length - 2));
  f[f.length - 2] = c >> 8; f[f.length - 1] = c & 0xFF;
  return f;
}
function badCrc() { const f = enc(P.P2B.JOB, SESSION, 33, job(7, 0, 4, 0)); f[f.length - 1] ^= 0x40; return f; }
const rel = enc(P.P2B.RELEASE, SESSION, 41, [2, 0, 5, 24]);

const SCEN = [
  { id: 'SC-PR-01', title: 'Komut ve tekrarı',
    note: "PC HELLO ile oturumu öğrenir, JOB 10'u gönderir. Kartın ACK'i kaybolur (hat gürültüsü): PC 150 ms sonra aynı SEQ ve aynı yükle tekrar gönderir. Kart parmak izini tanır: iş ikinci kez eklenmez, önceki cevap ACK DUPLICATE olarak döner. Sonra yeni SEQ ile EVENT.",
    items: [item('HELLO (oturum 0)', enc(P.P2B.HELLO, 0, 1, [0x50, 1, 0])),
            item('JOB 10: Y1→T1', enc(P.P2B.JOB, SESSION, 10, job(501, 0, 4, 0))),
            item('JOB 10 tekrar (ACK kayboldu)', enc(P.P2B.JOB, SESSION, 10, job(501, 0, 4, 0)), 150),
            item('EVENT 11: R1 A1 kutusuna girdi', enc(P.P2B.EVENT, SESSION, 11, ev(1, 1, 2, 1, 21, 1)))],
    expect: ['HELLO_RSP', 'ACK', 'ACK DUPLICATE', 'ACK'] },
  { id: 'SC-PR-02', title: 'Aynı SEQ, farklı yük',
    note: "PC'de bir hata: SEQ 20 iki farklı komut için kullanılıyor. İlki uygulanır; ikincisi aynı SEQ ile farklı parmak izi taşıdığı için tekrar sayılamaz: NACK SEQ_CONFLICT, yan etki yok. Kart hangisinin doğru olduğunu tahmin etmez.",
    items: [item('JOB 20: Y1→T1', enc(P.P2B.JOB, SESSION, 20, job(502, 0, 4, 0))),
            item('JOB 20: Y2→T2 (aynı SEQ)', enc(P.P2B.JOB, SESSION, 20, job(503, 8, 12, 0)))],
    expect: ['ACK', 'NACK SEQ_CONFLICT'] },
  { id: 'SC-PR-03', title: 'Reset sonrası eski oturum',
    note: "Kart yeniden başladı, yeni oturum 0x4242 üretti. PC hâlâ eski oturumla (0x1111) gönderiyor: EVENT reddedilir (STALE_SESSION, eski izinler uygulanmaz), SENSOR sessizce atılır (10 Hz × 8 robot NACK hattı doldururdu). PC HELLO ile yeni oturumu öğrenir; sonraki EVENT uygulanır.",
    items: [item('EVENT (eski oturum)', enc(P.P2B.EVENT, OLD, 5, ev(1, 3, 2, 1, 21, 1))),
            item('SENSOR R1 (eski oturum)', enc(P.P2B.SENSOR, OLD, 6, sensor(1, 50))),
            item('HELLO', enc(P.P2B.HELLO, 0, 7, [0x50, 1, 0])),
            item('EVENT (yeni oturum)', enc(P.P2B.EVENT, SESSION, 8, ev(1, 3, 2, 1, 21, 1)))],
    expect: ['NACK STALE_SESSION', '-', 'HELLO_RSP', 'ACK'] },
  { id: 'SC-PR-04', title: 'Biçim hataları',
    note: "Sürümü yanlış çerçeve (VER 3; 2 şifreli zarfa ayrıldı) cevapsız atılır: başlığa güvenilemez. Bilinmeyen tip NACK UNKNOWN_TYPE, tipe uymayan uzunluk NACK BAD_LEN. CRC'si bozuk çerçeve çerçeve katmanında düşer (cevap yok); PC 150 ms sonra tekrar gönderir ve komut uygulanır.",
    items: [item('EVENT, VER 3', verTwo()),
            item('TYPE 0x55', enc(0x55, SESSION, 31, [1, 2])),
            item('JOB, LEN 6', enc(P.P2B.JOB, SESSION, 32, [0, 7, 0, 4, 0, 0])),
            item('JOB 33, CRC bozuk', badCrc()),
            item('JOB 33 tekrar', enc(P.P2B.JOB, SESSION, 33, job(7, 0, 4, 0)), 150)],
    expect: ['-', 'NACK UNKNOWN_TYPE', 'NACK BAD_LEN', '-', 'ACK'] },
  { id: 'SC-PR-05', title: 'Gürültü, yükte A5 5A, yarım çerçeve',
    note: "Hatta gürültü baytları var; ardından yükünde A5 5A geçen bir EVENT: çerçeve katmanı yeniden senkronla doğru çerçeveyi bulur. RELEASE'in ilk yarısı gelir, kalanı 25 ms gecikir: 20 ms sessizlikte yarım çerçeve atılır (eski parçaya yeni bayt eklenmez); geç gelen yarı gürültü sayılır. PC tekrar gönderir, uygulanır.",
    items: [item('gürültü + EVENT (yükte A5 5A)', [0x13, 0xA5, 0x00, 0xA5].concat(enc(P.P2B.EVENT, SESSION, 40, [3, 0xA5, 0x5A, 2, 4, 21, 0, 1]))),
            item('RELEASE ilk 7 bayt', rel.slice(0, 7)),
            item('RELEASE kalanı (25 ms sonra)', rel.slice(7), 25),
            item('RELEASE tekrar', rel, 150)],
    expect: ['ACK', '-', '-', 'ACK'] },
  { id: 'SC-PR-06', title: 'Tekrar penceresi (32 kayıt)',
    note: "Kart son 32 güvenilir komutu hatırlar. 33 komuttan sonra en eskisi (SEQ 100) halkadan düşmüştür: aynı SEQ tekrar gelirse yeni sayılır. Pencere neden yeterli: PC en çok 3 kez 150 ms arayla tekrar eder (450 ms); en kötü komut hızı ~30/s ile 32 kayıt ≥ 1 s. SEQ 102 hâlâ halkada: tekrarı ACK DUPLICATE.",
    items: Array.from({ length: 33 }, (_, i) => item('EVENT ' + (100 + i), enc(P.P2B.EVENT, SESSION, 100 + i, ev(1, 100 + i, 2, 1, 21, 1)))).concat(
           [item('EVENT 100 tekrar (pencere dışı)', enc(P.P2B.EVENT, SESSION, 100, ev(1, 100, 2, 1, 21, 1))),
            item('EVENT 102 tekrar', enc(P.P2B.EVENT, SESSION, 102, ev(1, 102, 2, 1, 21, 1)))]),
    expect: Array(33).fill('ACK').concat(['ACK', 'ACK DUPLICATE']) },
  { id: 'SC-PR-07', title: 'SENSOR akışı ve ctrl reddi',
    note: "SENSOR güvenilir değildir: cevap yok, sensor_q'ya gider (dolarsa en yenisi atılır, sayılır). JOB'da öncelik 2 biçim olarak geçerlidir (LEN doğru) ama alan aralığı ctrl'da denetlenir: NACK BAD_ARG. Bu cevap da halkaya yazılır: tekrarı aynı NACK'i alır.",
    items: [1, 2, 3, 4].map(r => item('SENSOR R' + r, enc(P.P2B.SENSOR, SESSION, 60 + r, sensor(r, 200 + r)))).concat(
           [item('JOB 70, öncelik 2', enc(P.P2B.JOB, SESSION, 70, job(9, 0, 4, 2))),
            item('JOB 70 tekrar', enc(P.P2B.JOB, SESSION, 70, job(9, 0, 4, 2)), 150)]),
    expect: ['sensor_q', 'sensor_q', 'sensor_q', 'sensor_q', 'NACK BAD_ARG', 'NACK BAD_ARG'] }
];

/* Kart: bir senaryoyu çalıştırır. Her gönderim için çerçeve katmanının ve kararların sonucu (cevap yoksa '-'). */
function card(tr) {
  const k = { fr: FC.rxInit(), dd: P.dedup_init(), t: 0, txSeq: 0, out: [], q: { sensor: 0, cmd: 0 }, nack: 0, ack: 0 };
  const reply = (type, payload) => FC.frameEncode(128, type, SESSION, ++k.txSeq & 0xFFFF, payload);
  k.sink = (v, r) => {
    if (r !== 0) { k.out.push({ kind: '-', why: r === 1 ? 'LEN > 117: çerçeve hatası' : 'CRC tutmadı: çerçeve hatası', bytes: null }); if (tr) tr('pr.frameerr', { sonuç: r === 1 ? 'FRAME_ERR_LEN' : 'FRAME_ERR_CRC', cevap: 'yok' }); return; }
    const o = P.protocol_route(v, SESSION, 0, tr);
    if (o.route === P.PR.DROP_VER || o.route === P.PR.DROP_STALE) { k.out.push({ kind: '-', why: o.route === P.PR.DROP_VER ? 'VER yanlış: atıldı' : 'eski oturumlu SENSOR: atıldı', bytes: null }); return; }
    if (o.route === P.PR.SENSOR) { k.q.sensor++; k.out.push({ kind: 'sensor_q', why: 'R' + o.sensor.robot + ' konumu ctrl\'a', bytes: null }); return; }
    if (o.route === P.PR.NACK) { k.nack++; k.out.push({ kind: 'NACK ' + P.NACKN[o.nack], bytes: reply(0x88, [v.seq >> 8, v.seq & 0xFF, v.type, o.nack]) }); return; }
    if (o.route === P.PR.HELLO) { k.out.push({ kind: 'HELLO_RSP', why: 'oturum 0x' + SESSION.toString(16).toUpperCase(), bytes: reply(0x81, [0x61, 0x6B, 0x69, 0x6C, 0x6C, 0x69, 0x2D, 0x64, 0x65, 0x70, 0x6F, 0, 1, 0, 0, 0x46, 0, 0x0F, 0x42, 0x40, 0x03, 0xE8, 1, 0, 0, 0, 0, 0]) }); return; }
    k.q.cmd++;
    const c = o.cmd, d = P.dedup_check(k.dd, c.seq, c.type, c.fp, tr);
    if (d.r === P.DD.NEW) {
      const nack = c.type === P.P2B.JOB && c.p[4] > 1 ? 1 : 0, code = nack ? P.NACK.BAD_ARG : 0;
      P.dedup_store(k.dd, c.seq, c.type, c.fp, nack, code, 0, tr);
      if (nack) { k.nack++; k.out.push({ kind: 'NACK BAD_ARG', why: 'ctrl: öncelik aralık dışı', bytes: reply(0x88, [c.seq >> 8, c.seq & 0xFF, c.type, code]) }); }
      else { k.ack++; k.out.push({ kind: 'ACK', why: 'ctrl uyguladı', bytes: reply(0x87, [c.seq >> 8, c.seq & 0xFF, c.type, 0, 0, 0]) }); }
    } else if (d.r === P.DD.REPLAY) {
      if (d.hit.nack) { k.nack++; k.out.push({ kind: 'NACK ' + P.NACKN[d.hit.code], why: 'önceki cevap aynen', bytes: reply(0x88, [c.seq >> 8, c.seq & 0xFF, c.type, d.hit.code]) }); }
      else { k.ack++; k.out.push({ kind: 'ACK DUPLICATE', why: 'yan etki yok', bytes: reply(0x87, [c.seq >> 8, c.seq & 0xFF, c.type, 1, 0, 0]) }); }
    } else { k.nack++; k.out.push({ kind: 'NACK SEQ_CONFLICT', why: 'yan etki yok', bytes: reply(0x88, [c.seq >> 8, c.seq & 0xFF, c.type, 4]) }); }
  };
  /* Bir gönderim: t ms sonra baytlar gelir; sonuç yoksa '-' */
  k.send = it => {
    k.t += it.t || 1;
    const n0 = k.out.length;
    FC.framePush(k.fr, it.bytes, k.t, 0, k.sink);
    if (k.out.length === n0) k.out.push({ kind: '-', why: 'tamamlanan çerçeve yok', bytes: null, partial: true });
    return k.out.slice(n0);
  };
  return k;
}
function run(sc, tr) {
  const k = card(tr);
  sc.items.forEach(it => k.send(it));
  return { replies: k.out, card: k };
}

const api = { SCEN, SESSION, card, run };
if (node) module.exports = api;
else root.PRSCEN = api;
})(this);
