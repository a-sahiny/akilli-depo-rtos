/* A-22 sayfası: şifreli bağlantı laboratuvarı (SC-CR-01..07) ve bölüm 01 / 02'nin canlı hesapları. Senaryolar
   a22_sifreli/scen.js'te (gerçek linksec.js + aesgcm.js + fr_core.js); her kararın satırı sağdaki kod görünümünde yanar. */
(function () {
'use strict';
const { el, CodeView, VarView } = ALGO;
const C = CRSCEN;
const hx = C.hx;
ALGO.reveal();

const STEP = {
  'ls.hello': "HELLO hazırlanır: gövde 'P' 1 0 + N_pc (8 B rastgele) açık gider. Etiket uzun dönem anahtar K ile GMAC'tir (şifrelenecek veri boş, yalnız doğrulama). IV = 'H' ‖ N_pc ‖ 000: her HELLO'da farklı.",
  'ls.ver2': 'Çerçeve katmanı (frame.c): VER baytı başlığın ve kuyruğun boyunu seçer. Sürüm 2: başlık 13 B (CTR dahil), yükten sonra 12 B etiket.',
  'ls.crc': 'CRC16 karşılaştırılır (sürüm 2\'de VER\'den etiketin sonuna kadar). Hat gürültüsü burada yakalanır ve şifre çözmeye hiç gelmez. CRC gizli değildir: saldırgan yeniden hesaplayabilir, kasıtlı değişikliği etiket yakalar.',
  'ls.hellook': "Kart HELLO'nun etiketini K ile yeniden hesapladı: tuttu. Gönderen K'yi biliyor. N_pc alınır.",
  'ls.hellobad': "HELLO'nun etiketi tutmadı: gönderen K'yi bilmiyor. Oturum açılmaz, anahtarlar değişmez, cevap verilmez (auth_fail).",
  'ls.bhello': "ls_board_open doğrulanmış HELLO'yu bildirir; iç protokole 3 baytlık düz HELLO görünümü gider (N_pc bağlantı katmanında kalır).",
  'ls.nonce': "parser_task kartın rastgele sayısını üretir: N_kart (8 B, kartta donanım rastgele sayı üreteci).",
  'ls.bskey': 'Oturum anahtarı hesaplanır: K_s = AES(K, N_pc ‖ N_kart). İki sayı da hatta açık gider; K gizli olduğu için K_s\'i yalnız iki uç bilir.',
  'ls.ecb': 'AES-128 ile tek blok şifreleme (ECB): 16 baytlık N_pc ‖ N_kart bloğu K ile şifrelenir; çıkan 16 B oturum anahtarıdır. AES bağlamı yığında, heap yok.',
  'ls.rxrekey': 'Kartın alan ucu hemen K_s\'e geçer, son kabul edilen CTR 0 olur: PC\'nin bundan sonraki çerçeveleri yeni anahtarla gelir.',
  'ls.parsermb': 'N_pc, N_kart ve K_s 1 yerlik posta kutusuna (ls_mb) yazılır; ardışık HELLO\'da sonuncusu geçerli (üzerine yazılır). Gönderen uç tx_task\'ındır, parser ona dokunmaz.',
  'ls.txmb': 'tx_task HELLO_RSP\'yi gönderirken posta kutusundan son doğrulanan HELLO\'yu alır (beklemeden).',
  'ls.txrekey': 'Kartın gönderen ucu K_s\'e geçer, CTR 0: HELLO_RSP\'den sonraki her kart çerçevesi yeni anahtarla mühürlenir.',
  'ls.rsp': "HELLO_RSP: gövde N_kart + 28 B bilgi, açık. Etiket K ile GMAC, IV = 'R' ‖ N_kart ‖ 000, AAD = başlık ‖ N_pc ‖ gövde. N_pc etikete girdiği için cevap yalnız o HELLO'ya aittir.",
  'ls.rspok': "PC HELLO_RSP'nin etiketini kendi son N_pc'siyle doğruladı: kart K'yi biliyor ve cevap bu HELLO'ya ait. N_kart alınır.",
  'ls.rspbad': "HELLO_RSP'nin etiketi tutmadı: yanlış anahtar ya da başka bir HELLO'nun cevabı (N_pc farklı). Oturum açılmaz.",
  'ls.pcrsp': 'PC (pcbrain.js onWire) aynı K_s\'i hesaplar ve iki ucunu (gönderen, alan) yeni anahtara geçirir; sayaçlar 0\'dan başlar.',
  'ls.pcrspbad': 'PC cevabı yok sayar ve sayar (rspBad); anahtarları değişmez.',
  'ls.ctr': 'Gönderen uç sayacı bir artırır (ilk çerçeve 1). IV = yön ‖ 7 sıfır ‖ CTR: aynı anahtarla aynı IV hiç tekrar etmez.',
  'ls.seal': 'AES-128-GCM: yük sayaç kipiyle şifrelenir (boy değişmez); başlığın 11 baytı (AAD) ve şifreli yük GHASH\'ten geçer, 12 B etiket çıkar. Çerçeve = başlık ‖ şifreli yük ‖ etiket ‖ CRC.',
  'ls.sealnokey': 'Gönderen ucun oturum anahtarı yok: çerçeve yazılmaz, nokey sayılır.',
  'ls.btxseal': "Kartın çerçevesi (HELLO_RSP dışında) gönderen uçla mühürlenir; yön baytı 'K'.",
  'ls.bopen': "ls_board_open: HELLO değil; sürüm 2 çerçeve olarak açılmaya çalışılır (yön 'P').",
  'ls.pcopen': "PC (pcbrain.js onWire) karttan gelen çerçeveyi alan ucuyla açar (yön 'K').",
  'ls.plain': 'Sürüm 1 (şifresiz) çerçeve: ürün firmware\'i iç protokole şifresiz komut almaz. Açılmadan atılır (plain).',
  'ls.nokey': 'Alan ucun oturum anahtarı yok: çerçeve açılamaz, atılır (nokey).',
  'ls.replay': 'Gelen CTR son kabul edilenden büyük değil: tekrar edilen ya da geç gelen eski çerçeve. Açılmadan atılır (replay); şifre çözmeye işlemci harcanmaz.',
  'ls.open': 'Etiket yeniden hesaplanır (aynı IV, aynı AAD, gelen şifreli yük) ve gelenle sabit zamanda karşılaştırılır; tutarsa yük çözülür.',
  'ls.authfail': 'Etiket tutmadı: başlıkta, yükte ya da etikette değişiklik var ya da başka anahtar. Düz yük verilmez, CTR ilerlemez (auth_fail).',
  'ls.openok': 'Etiket tuttu, yük çözüldü. Son kabul edilen CTR bu çerçevenin sayacı olur: sayacı yalnız doğrulanmış çerçeve ilerletir.',
  'ls.bframe': 'Açılan çerçeve iç protokole sürüm 1 görünümüyle verilir (protocol_route, A-03): bundan sonrası şifresiz sistemle aynı.',
  'ls.parserdrop': 'parser_task çerçeveyi atar: yan etki yok, cevap yok (NACK da yok: saldırgana bilgi verilmez). Sayaç HEALTH B\'de.',
  'ls.silent': "PC 2 s doğrulanmış çerçeve görmedi (kart HEALTH'i 5 Hz gönderir): oturumu kapatır, kendi robotlarını bağlantı STOP'uyla durdurur, önceki oturumu not eder, HELLO'yu yeniler.",
  'ls.samesess': 'Cevaptaki oturum öncekiyle aynı: kart yeniden başlamamış, yalnız bağlantı kesilmişti. Bekleyen komutlar ve GRANT aynası korunur, PC\'nin durdurduğu robotlar bırakılır.',
  'ls.newsess': 'Oturum değişti: kart yeniden başlamış. Bekleyen komutlar (yeni kartta STALE_SESSION olurdu) ve GRANT aynası silinir; kart açılış senkronu ister.'
};

/* Baytları alanlarına göre renklendirir. Sürüm 2: SYNC | başlık = AAD | şifreli yük (el sıkışmada açık gövde) | etiket | CRC.
   Sürüm 1: SYNC | başlık | yük | CRC. mod: değiştirilmiş baytlar. */
function bytesEl(bytes, mod) {
  const box = el('div', 'bytes');
  const v2 = bytes[2] === 2, len = bytes[4], hdr = v2 ? 13 : 9, tag = v2 ? 12 : 0;
  const hs = v2 && (bytes[3] === 0x01 || bytes[3] === 0x81);
  const ms = new Set(mod || []);
  bytes.forEach((b, i) => {
    let c = i < 2 ? 'sy' : (i < hdr ? (v2 ? 'ad' : 'v1') : (i < hdr + len ? (v2 ? (hs ? 'hb' : 'ct') : 'pl') : (i < hdr + len + tag ? 'tg' : 'cr')));
    if (ms.has(i)) c += ' x';
    box.appendChild(el('span', c, b.toString(16).toUpperCase().padStart(2, '0')));
  });
  return box;
}
function plainEl(bytes) {
  const box = el('div', 'bytes');
  bytes.forEach(b => box.appendChild(el('span', 'pt', b.toString(16).toUpperCase().padStart(2, '0'))));
  return box;
}

/* ---------- laboratuvar ---------- */

let sc = 0, w = null, trace = [], queue = [], prevEnds = {};
const code = CodeView(document.getElementById('cvCode'), CODE, CODE.blocks.map(b => b.id));
const vars = VarView(document.getElementById('cvVars'));
const chipBox = document.getElementById('scChips');
const list = document.getElementById('items');
const WHO = { pc: 'PC', kb: 'kart', att: 'saldırgan', hat: 'hat (gürültü)', dev: 'yanlış anahtarlı cihaz' };
const WHO_TO = { kb: 'kart', pc: 'PC', dev: 'cihaz' };
C.SCEN.forEach((s, i) => {
  const b = el('button', 'chip', s.title);
  b.type = 'button';
  b.addEventListener('click', () => load(i));
  chipBox.appendChild(b);
});

function load(i) {
  sc = i;
  queue = [];
  trace = [];
  prevEnds = {};
  w = C.make(i, (id, v) => { if (CODE.anchors[id] !== undefined) trace.push({ id: id, vars: v }); });
  const S = C.SCEN[i];
  Array.from(chipBox.children).forEach((c, j) => c.setAttribute('aria-pressed', j === i ? 'true' : 'false'));
  document.getElementById('scNote').textContent = S.note;
  document.getElementById('scPre').textContent = S.pre.length ? 'Hazırlık (izsiz): ' + S.pre.map(p => C.PRE_TEXT[p]).join(' → ') + '.' : 'Hazırlık yok: iki uçta da oturum anahtarı yok.';
  list.textContent = '';
  S.items.forEach((it, j) => {
    const li = el('li');
    const to = it.to || (it.who === 'kb' ? 'pc' : 'kb');
    li.appendChild(el('b', '', (j + 1) + '. ' + WHO[it.who] + ' → ' + WHO_TO[to] + ' · ' + it.label + (it.t ? '  (+' + it.t + ' ms)' : '')));
    li.appendChild(el('div', 'res mu', 'gönderilmedi'));
    list.appendChild(li);
  });
  wire(null);
  code.clear();
  code.show(0);
  vars.show('Sonraki gönderim ya da Adım ile başlayın.', {});
  ends();
}

/* Hat şeridi: gönderen ve alan vurgulanır. */
function wire(it) {
  const mid = document.getElementById('wMid'), pc = document.getElementById('wPc'), kb = document.getElementById('wKb');
  [pc, mid, kb].forEach(n => n.classList.remove('on', 'rx'));
  mid.textContent = 'hat';
  if (!it) return;
  const to = it.to || (it.who === 'kb' ? 'pc' : 'kb');
  if (it.who === 'pc') pc.classList.add('on');
  if (it.who === 'kb') kb.classList.add('on');
  if (it.who === 'att' || it.who === 'hat' || it.who === 'dev') { mid.textContent = WHO[it.who]; mid.classList.add('on'); }
  if (to === 'dev') { mid.textContent = WHO.dev; mid.classList.add('rx'); }
  if (it.lost) { mid.textContent = 'saldırgan tutar'; mid.classList.add('rx'); return; }
  (to === 'pc' ? pc : (to === 'kb' ? kb : mid)).classList.add('rx');
}

/* Uçların durumu: oturum, anahtar, sayaçlar (değişen hücre vurgulanır). */
function ends() {
  const P = w.pc, B = w.kb, k4 = k => (k ? hx(k.slice(0, 4)) + ' …' : 'yok');
  const kbKey = B.rx.ksRaw && B.tx.ksRaw && hx(B.rx.ksRaw) !== hx(B.tx.ksRaw) ? 'alan ' + k4(B.rx.ksRaw) + ' · gönderen ' + k4(B.tx.ksRaw) : k4(B.rx.ksRaw || B.tx.ksRaw);
  const h16 = v => (v ? '0x' + v.toString(16).toUpperCase() : 'yok');
  const rows = [
    ['Oturum', h16(P.session), h16(B.session)],
    ['Oturum anahtarı K_s (ilk 4 B)', k4(P.ks), kbKey],
    ['Gönderen uç: son CTR', P.tx.ctr, B.tx.ctr],
    ['Alan uç: son kabul edilen CTR', P.rx.ctr, B.rx.ctr],
    ['Açılan çerçeve', P.rx.ok, B.rx.ok],
    ['auth_fail · etiket tutmadı', P.rx.authFail, B.rx.authFail],
    ['replay · tekrar', P.rx.replay, B.rx.replay],
    ['nokey · anahtar yok (alan + gönderen)', P.rx.nokey + P.tx.nokey, B.rx.nokey + B.tx.nokey],
    ['plain · şifresiz', P.rx.plain, B.rx.plain],
    ['CRC hatası · çerçeve katmanı', w.pfr.crcErr, w.kfr.crcErr],
    ['HELLO_RSP reddedildi', P.rspBad, '-']
  ];
  const tb = document.getElementById('endsBody');
  tb.textContent = '';
  const now = {};
  rows.forEach((r, k) => {
    const tr = el('tr');
    tr.appendChild(el('td', '', r[0]));
    [1, 2].forEach(c => {
      const key = k + ':' + c, v = String(r[c]);
      now[key] = v;
      tr.appendChild(el('td', prevEnds[key] !== undefined && prevEnds[key] !== v ? 'chg' : '', v));
    });
    tb.appendChild(tr);
  });
  prevEnds = now;
}

function showNext() {
  const e = queue.shift();
  if (!e) return false;
  code.mark(e.id);
  vars.show((STEP[e.id] || e.id) + (queue.length ? '  (bu gönderimde ' + queue.length + ' satır daha)' : ''), e.vars);
  return true;
}
const CLS = { 'açıldı': 'ok', hello: 'ok', oturum: 'ok', tx: 'ok', 'kayıp': 'mu' };
function sendOne() {
  const S = C.SCEN[sc];
  if (w.idx >= S.items.length) { vars.show('Senaryonun bütün gönderimleri işlendi. Sıfırla ya da başka senaryo seçin.', {}); return false; }
  const it = S.items[w.idx];
  trace = [];
  const o = w.next();
  const li = list.children[w.idx - 1];
  Array.from(list.children).forEach(x => x.classList.remove('cur'));
  li.classList.add('done', 'cur');
  const r = li.querySelector('.res');
  r.textContent = '';
  r.className = 'res';
  if (o.bytes) {
    r.appendChild(el('div', 'lbl2', o.bytes.length + ' B hatta' + (o.mod.length ? ' · kırmızı çerçeveli baytlar değiştirildi' : '')));
    r.appendChild(bytesEl(o.bytes, o.mod));
  }
  if (o.pt) {
    r.appendChild(el('div', 'lbl2', o.v1 ? 'yük (şifresiz, hatta herkes okur)' : 'düz yük (yalnız uçlar görür)'));
    r.appendChild(plainEl(o.pt));
  }
  o.lines.forEach(x => {
    const line = el('div', CLS[x.kind] || 'nk');
    line.appendChild(el('b', '', '→ ' + x.at + ': ' + (x.kind === 'tx' ? 'gönderir' : x.kind)));
    line.appendChild(document.createTextNode('  ' + x.text));
    r.appendChild(line);
    if (x.bytes) r.appendChild(bytesEl(x.bytes));
    if (x.pt && x.kind === 'tx') { r.appendChild(el('div', 'lbl2', 'düz yük')); r.appendChild(plainEl(x.pt)); }
  });
  li.scrollIntoView({ block: 'nearest' });
  wire(it);
  ends();
  code.clear();
  code.trail(trace.map(e => e.id));
  queue = trace.slice();
  if (!showNext()) vars.show('Bu gönderimde kod satırı yok.', {});
  return true;
}
document.getElementById('bNext').addEventListener('click', () => { queue = []; sendOne(); });
document.getElementById('bStep').addEventListener('click', () => { if (!showNext()) sendOne(); });
document.getElementById('bAll').addEventListener('click', () => { queue = []; while (sendOne()) { /* hepsi */ } });
document.getElementById('bReset').addEventListener('click', () => load(sc));
load(0);

/* ---------- bölüm 01 ve 02: canlı hesaplar (SC-CR-02'nin JOB çerçevesi) ---------- */

const d = C.demo();
/* Satır: [etiket, değer (metin ya da bayt dizisi), bayt sınıfı, rozet]. */
function kv(id, rows) {
  const tb = document.getElementById(id);
  if (!tb) return;
  rows.forEach(r => {
    const tr = el('tr');
    tr.appendChild(el('td', '', r[0]));
    const td = el('td');
    if (Array.isArray(r[1])) {
      const box = el('div', 'bytes');
      r[1].forEach(b => box.appendChild(el('span', r[2] || 'pt', b.toString(16).toUpperCase().padStart(2, '0'))));
      td.appendChild(box);
    } else td.textContent = r[1];
    if (r[3]) td.appendChild(el('span', 'b ' + (r[3] === 'aynı' ? 'b-ok' : 'b-no'), r[3]));
    tr.appendChild(td);
    tb.appendChild(tr);
  });
}
const same = (a, b) => hx(a) === hx(b);
kv('ctrDemo', [
  ['Oturum anahtarı K_s (bu örnekte)', hx(d.ks)],
  ['IV (12 B) = \'P\' ‖ 7 sıfır ‖ CTR 1', hx(d.iv)],
  ['Sayaç bloğu (16 B) = IV ‖ 00 00 00 02 (ilk veri bloğu)', hx(d.cb)],
  ['Anahtar akışı = AES(K_s, sayaç bloğu), 16 B', hx(d.stream)],
  ['Düz yük: JOB 501, Y1 → T1 (5 B)', d.pt],
  ['Şifreli yük = düz yük XOR akışın ilk 5 baytı', d.ct, 'ct'],
  ['Çerçevedeki şifreli yük (linksec.js ile mühürlendi)', d.ctFrame, 'ct', same(d.ct, d.ctFrame) ? 'aynı' : 'FARKLI']
]);
kv('nonceDemo', [
  ['P1: JOB 501, Y1 → T1', d.pA],
  ['P2: JOB 502, Y2 → T2', d.pB],
  ['C1 (aynı K_s, aynı IV)', d.cA, 'ct'],
  ['C2 (aynı K_s, aynı IV)', d.cB, 'ct'],
  ['C1 XOR C2', d.xC, 'ad'],
  ['P1 XOR P2', d.xP, 'ad', same(d.xC, d.xP) ? 'aynı' : 'FARKLI'],
  ['C1 XOR C2 (C2 bizdeki gibi yeni CTR ile)', d.xC2, 'ad', same(d.xC2, d.xP) ? 'aynı' : 'ilişkisiz']
]);
const fx = document.getElementById('frameEx');
if (fx) {
  fx.appendChild(bytesEl(d.frame));
  const f = d.frame;
  kv('frameKv', [
    ['SYNC (bayt 0..1)', f.slice(0, 2), 'sy'],
    ['VER (2) · 2 = şifreli zarf', [f[2]], 'ad'],
    ['TYPE (3) · 06 = JOB', [f[3]], 'ad'],
    ['LEN (4) · şifreli yükün boyu = düz yükün boyu', [f[4]], 'ad'],
    ['SESSION (5..6) · kartın oturumu 0x4242', f.slice(5, 7), 'ad'],
    ['SEQ (7..8) · 10: iç protokolün tekrar algılama anahtarı', f.slice(7, 9), 'ad'],
    ['CTR (9..12) · bu yönde 1. çerçeve', f.slice(9, 13), 'ad'],
    ['Şifreli yük (13..17)', f.slice(13, 18), 'ct'],
    ['Etiket (18..29), 12 B', f.slice(18, 30), 'tg'],
    ['CRC16 (30..31) · VER..etiket', f.slice(30, 32), 'cr']
  ]);
}
})();
