// A-02 → A-03 → A-04 zinciri: JS eşi (fr_core.js + proto.js) ile C'nin (frame.c + protocol.c + dedup.c) aynı bayt akışında
// aynı sonucu verdiği (HT-PR-12) ve sayfa senaryolarının ölçütleri (SC-PR-01..07).
//   node test_pr_js.js gen   <pr_stream.txt> <pr_js_out.txt>   sabit tohumla akış üretir, JS zincirinden geçirir
//   node test_pr_js.js check <pr_js_out.txt> <pr_c_out.txt>    proto_test.c'nin sonucunu satır satır karşılaştırır
'use strict';
const fs = require('fs');
const path = require('path');
const ALGO = path.join(__dirname, '..', '..', 'tools', 'html', '19_algo');
const FC = require(path.join(ALGO, '..', '17_01_crc16_frame', 'fr_core.js'));
const P = require(path.join(ALGO, 'common', 'proto.js'));
const S = require(path.join(ALGO, 'a03_komut', 'scen.js'));

/* proto_test.c chain_sink ile aynı: ctrl yerine sabit karar (JOB önceliği > 1 → NACK BAD_ARG). */
function chain(session) {
  const c = { session: session, dd: P.dedup_init(), lines: [], frames: 0 };
  c.sink = (v, r) => {
    c.frames++;
    if (r !== 0) { c.lines.push('E ' + r); return; }
    const o = P.protocol_route(v, c.session, 0);
    let s = 'F ' + o.route + ' ' + o.nack + ' ' + v.type + ' ' + v.seq;
    if (o.route === P.PR.CMD) {
      const d = P.dedup_check(c.dd, o.cmd.seq, o.cmd.type, o.cmd.fp);
      if (d.r === P.DD.NEW) {
        const nack = o.cmd.type === P.P2B.JOB && o.cmd.p[4] > 1 ? 1 : 0, code = nack ? P.NACK.BAD_ARG : 0;
        P.dedup_store(c.dd, o.cmd.seq, o.cmd.type, o.cmd.fp, nack, code, 0);
        s += ' N ' + nack + ' ' + code;
      } else if (d.r === P.DD.REPLAY) s += ' R ' + d.hit.nack + ' ' + (d.hit.nack === 0 ? 1 : d.hit.code);
      else s += ' C';
    } else if (o.route === P.PR.SENSOR) s += ' S ' + o.sensor.robot + ' ' + o.sensor.robot_seq;
    c.lines.push(s);
  };
  return c;
}

/* Sabit tohumlu akış: her tür çerçeve ve hata, rastgele parçalara bölünmüş, ara sıra 25 ms boşluk. */
function stream(seed, nFrames, session) {
  let x = seed;
  const rnd = () => { x = (x * 1103515245 + 12345) & 0x7fffffff; return x / 0x7fffffff; };
  const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));
  const bytes = [], sent = [];
  let seq = 1;
  const lens = { 2: () => 4 + 3 * ri(1, 30), 4: () => 8, 5: () => 4, 6: () => 5, 7: () => 2, 8: () => 1, 9: () => 11, 10: () => 5, 11: () => 2 };
  const pay = n => Array.from({ length: n }, () => (rnd() < 0.05 ? 0xA5 : ri(0, 255)));
  const put = arr => arr.forEach(b => bytes.push(b));
  for (let i = 0; i < nFrames; i++) {
    const k = rnd();
    if (k < 0.35) {
      const t = [2, 4, 5, 6, 7, 8, 9, 10, 11][ri(0, 8)], p = pay(lens[t]());
      if (t === 6) p[4] = ri(0, 2);                          // JOB önceliği bazen 2 (ctrl NACK BAD_ARG)
      sent.push({ t: t, seq: seq, p: p });
      put(FC.frameEncode(128, t, session, seq++, p));
    } else if (k < 0.45 && sent.length) {
      const m = sent[ri(Math.max(0, sent.length - 40), sent.length - 1)];
      put(FC.frameEncode(128, m.t, session, m.seq, m.p));    // tekrar (bazen 32'lik pencerenin dışından)
    } else if (k < 0.50 && sent.length) {
      const m = sent[ri(Math.max(0, sent.length - 10), sent.length - 1)], p = m.p.slice();
      p[0] ^= 0x5A;
      put(FC.frameEncode(128, m.t, session, m.seq, p));      // aynı SEQ, farklı yük
    } else if (k < 0.65) put(FC.frameEncode(128, 3, session, seq++, pay(12)));
    else if (k < 0.70) put(FC.frameEncode(128, 3, session ^ 0x0F0F, seq++, pay(12)));
    else if (k < 0.75) put(FC.frameEncode(128, 4, session ^ 0x00FF, seq++, pay(8)));
    else if (k < 0.80) put(FC.frameEncode(128, 1, ri(0, 1) ? 0 : 0x7777, seq++, [0x50, 1, 0]));
    else if (k < 0.85) put(FC.frameEncode(128, [4, 6, 9][ri(0, 2)], session, seq++, pay(ri(0, 13))));
    else if (k < 0.88) put(FC.frameEncode(128, [0, 0x10, 0x55, 0x81, 0xFF][ri(0, 4)], session, seq++, pay(ri(0, 6))));
    else if (k < 0.91) {
      const f = FC.frameEncode(128, 4, session, seq++, pay(8));
      f[2] = 3;                                                 // VER 3 (2 şifreli zarf: başlık 13 B), CRC yeniden
      const c = FC.crcAll(f.slice(2, f.length - 2));
      f[f.length - 2] = c >> 8; f[f.length - 1] = c & 0xFF;
      put(f);
    } else if (k < 0.96) {
      const f = FC.frameEncode(128, 5, session, seq++, pay(4));
      f[ri(2, f.length - 1)] ^= 1 << ri(0, 7);                  // tek bit hatası
      put(f);
    } else put(pay(ri(1, 20)));                                 // gürültü
    seq &= 0xFFFF;
  }
  const chunks = [];
  let i = 0, t = 0;
  while (i < bytes.length) {
    const n = Math.min(bytes.length - i, ri(1, 40));
    t += rnd() < 0.03 ? 25 : 1;
    chunks.push({ t: t, b: bytes.slice(i, i + n) });
    i += n;
  }
  return chunks;
}

const [mode, f1, f2] = process.argv.slice(2);
if (mode === 'gen') {
  let fails = 0;
  const check = (ok, id, what) => { if (!ok) { console.error('FAIL ' + id + ': ' + what); fails++; } return ok; };
  /* sayfa senaryoları */
  S.SCEN.forEach(sc => {
    const r = S.run(sc);
    const got = r.replies.map(x => x.kind).join(',');
    check(got === sc.expect.join(','), sc.id, 'cevaplar ' + got + ' beklenen ' + sc.expect.join(','));
    if (!fails) console.log('PASS ' + sc.id + ' ' + sc.title + ': ' + got);
  });
  /* HT-PR-12 akışı */
  const session = 0x4242, ch = stream(20261205, 1500, session);
  const c = chain(session);
  const fr = FC.rxInit();
  ch.forEach(k => FC.framePush(fr, k.b, k.t, 0, c.sink));
  c.lines.push('Z ' + [fr.ok, fr.crcErr, fr.lenErr, fr.tmo, fr.junk, fr.resyncs, c.dd.replays, c.dd.conflicts].join(' '));
  fs.writeFileSync(f1, session + '\n' + ch.map(k => k.t + ' ' + k.b.length + ' ' + k.b.join(' ')).join('\n') + '\n');
  fs.writeFileSync(f2, c.lines.join('\n') + '\n');
  const cnt = re => c.lines.filter(l => re.test(l)).length;
  console.log('akış: ' + ch.length + ' parça, ' + c.frames + ' çerçeve sonucu (yeni ' + cnt(/ N /) + ', tekrar ' + cnt(/ R /) + ', çakışma ' + cnt(/ C$/) +
              ', NACK ' + cnt(/^F 3 /) + ', SENSOR ' + cnt(/^F 0 /) + ', eski oturum SENSOR ' + cnt(/^F 5 /) + ', VER ' + cnt(/^F 4 /) +
              ', çerçeve hatası ' + cnt(/^E /) + ', zaman aşımı ' + fr.tmo + ')');
  if (fails) process.exit(1);
} else if (mode === 'check') {
  const a = fs.readFileSync(f1, 'utf8').replace(/\r/g, '').trim().split('\n');
  const b = fs.readFileSync(f2, 'utf8').replace(/\r/g, '').trim().split('\n');
  if (a.length !== b.length) { console.error('FAIL HT-PR-12: satır sayısı JS ' + a.length + ', C ' + b.length); process.exit(1); }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) { console.error('FAIL HT-PR-12 satır ' + (i + 1) + '\n  JS: ' + a[i] + '\n  C : ' + b[i]); process.exit(1); }
  }
  console.log('PASS HT-PR-12 fr_core.js + proto.js = frame.c + protocol.c + dedup.c: ' + (a.length - 1) + ' çerçeve sonucu ve sayaçlar satır satır aynı');
} else {
  console.error('kullanım: node test_pr_js.js gen|check ...');
  process.exit(2);
}
