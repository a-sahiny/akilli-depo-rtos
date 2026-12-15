/* A-03 / A-04 sayfası: komut yolu laboratuvarı. PC'nin gönderdiği her çerçeve kartın çerçeve katmanından (fr_core.js =
   frame.c), doğrulamadan (protocol_route) ve tekrar algılamadan (dedup) geçer; kararın kod satırları sağda yanar. */
(function () {
'use strict';
const { el, CodeView, VarView } = ALGO;
const P = PROTO;
ALGO.reveal();

const STEP = {
  'pr.frameerr': 'Çerçeve katmanı (A-02) hata verdi (CRC ya da LEN): cevap yok; PC 150 ms içinde cevap alamayınca tekrar gönderir.',
  'pr.ver': 'VER 1 değil: başlığın biçimine güvenilmez, NACK de gönderilmez (alanları yanlış olabilir).',
  'pr.type': 'TYPE bilinen bir PC → Kart tipi değil: NACK UNKNOWN_TYPE.',
  'pr.len': 'LEN bu tipin izinli aralığında değil (08_Protokol bölüm 6): NACK BAD_LEN. Yük okunmadı.',
  'pr.stalesensor': 'Eski oturumlu SENSOR ya da DIAG: sessizce atılır (50 Hz × 8 robot NACK hattı doldururdu).',
  'pr.stale': 'Oturum kartınki değil: NACK STALE_SESSION. Reset öncesi izinler uygulanmaz; PC HELLO ile yeni oturumu öğrenir.',
  'pr.sensor': 'SENSOR ayrıştırıldı (büyük endian; 20 B\'de x, y, yön, hız da), sensor_q\'ya: cevap yok, en yeni konum geçerli. Kuyruk doluysa robotun bekleyen yuvasına (A19).',
  'pr.diag': 'DIAG (A5) ayrıştırıldı: robot ve arıza bitleri diag_q\'ya. Konumdan önemsiz (A19): kuyruk doluysa atılır, 100 ms sonra yenisi gelir.',
  'pr.cmd': 'Komut doğrulandı ve değerle kopyalandı; parmak izi = CRC16(TYPE + yük). HELLO\'yu parser cevaplar, diğerleri cmd_q\'ya, ctrl\'a.',
  'dd.new': 'Bu SEQ halkada yok: yeni komut, ctrl uygular (alan aralıkları burada denetlenir).',
  'dd.replay': 'Aynı SEQ, aynı tip, aynı parmak izi: tekrar. Önceki cevap gönderilir, ikinci yan etki yok (ACK ise ACK DUPLICATE).',
  'dd.conflict': 'Aynı SEQ, farklı içerik: hangisinin doğru olduğu bilinemez. NACK SEQ_CONFLICT, yan etki yok.',
  'dd.store': 'Cevap halkaya yazıldı (en eski kaydın üzerine); tekrar gelirse aynısı gönderilir.'
};

let sc = 0, k = null, idx = 0, trace = [], queue = [];
const code = CodeView(document.getElementById('cvCode'), CODE, CODE.blocks.map(b => b.id));
const vars = VarView(document.getElementById('cvVars'));
const chipBox = document.getElementById('scChips');
const list = document.getElementById('items');
PRSCEN.SCEN.forEach((s, i) => {
  const b = el('button', 'chip', s.title);
  b.type = 'button';
  b.addEventListener('click', () => load(i));
  chipBox.appendChild(b);
});

/* Baytları alanlarına göre renklendirir: gürültü, SYNC, başlık (VER TYPE LEN SESSION SEQ), yük, CRC. */
function bytesEl(bytes) {
  const box = el('div', 'bytes');
  let s = -1;
  for (let i = 0; i + 1 < bytes.length; i++) if (bytes[i] === 0xA5 && bytes[i + 1] === 0x5A) { s = i; break; }
  const len = s >= 0 && bytes.length > s + 4 ? bytes[s + 4] : 0;
  bytes.forEach((b, i) => {
    let c = 'jk', o = i - s;
    if (s >= 0 && o >= 0) c = o < 2 ? 'sy' : (o < 9 ? 'hd' : (o < 9 + len ? 'pl' : (o < 11 + len ? 'cr' : 'jk')));
    const sp = el('span', c, b.toString(16).toUpperCase().padStart(2, '0'));
    box.appendChild(sp);
  });
  return box;
}
function load(i) {
  sc = i;
  idx = 0;
  queue = [];
  k = PRSCEN.card((id, v) => trace.push({ id: id, vars: v }));
  Array.from(chipBox.children).forEach((c, j) => c.setAttribute('aria-pressed', j === i ? 'true' : 'false'));
  document.getElementById('scNote').textContent = PRSCEN.SCEN[i].note;
  list.textContent = '';
  PRSCEN.SCEN[i].items.forEach((it, j) => {
    const li = el('li');
    li.appendChild(el('b', '', (j + 1) + '. ' + it.label + (it.t ? '  (+' + it.t + ' ms)' : '')));
    li.appendChild(bytesEl(it.bytes));
    li.appendChild(el('div', 'res mu', 'gönderilmedi'));
    list.appendChild(li);
  });
  code.clear();
  code.show(0);
  vars.show('Sonraki gönderim ya da Adım ile başlayın.', {});
  counters();
}
function counters() {
  const f = k.fr, d = k.dd;
  const set = (id, v) => { document.getElementById(id).textContent = String(v); };
  set('cOk', f.ok); set('cCrc', f.crcErr + f.lenErr); set('cJunk', f.junk); set('cTmo', f.tmo);
  set('cRep', d.replays); set('cCon', d.conflicts); set('cSen', k.q.sensor); set('cCmd', k.q.cmd); set('cAck', k.ack); set('cNack', k.nack);
}
function showNext() {
  const e = queue.shift();
  if (!e) return false;
  code.mark(e.id);
  vars.show((STEP[e.id] || e.id) + (queue.length ? '  (bu gönderimde ' + queue.length + ' satır daha)' : ''), e.vars);
  return true;
}
/* Bir gönderimi işler: kartın sonucu listeye, izin satırları kuyruğa. */
function sendOne() {
  const items = PRSCEN.SCEN[sc].items;
  if (idx >= items.length) { vars.show('Senaryonun bütün gönderimleri işlendi. Sıfırla ya da başka senaryo seçin.', {}); return false; }
  trace = [];
  const res = k.send(items[idx]);
  const li = list.children[idx];
  li.classList.add('done');
  const r = li.querySelector('.res');
  r.textContent = '';
  res.forEach(x => {
    const line = el('div', x.kind === '-' || x.kind === 'sensor_q' ? 'mu' : (x.kind.indexOf('NACK') === 0 ? 'nk' : 'ok'));
    line.appendChild(el('b', '', '→ ' + x.kind));
    if (x.why) line.appendChild(document.createTextNode('  ' + x.why));
    r.appendChild(line);
    if (x.bytes) r.appendChild(bytesEl(x.bytes));
  });
  li.scrollIntoView({ block: 'nearest' });
  idx++;
  counters();
  code.clear();
  code.trail(trace.map(e => e.id));
  queue = trace.slice();
  if (!showNext()) vars.show('Bu gönderimde tamamlanan çerçeve yok (yarım çerçeve çerçeve katmanında bekliyor ya da atıldı).', {});
  return true;
}
document.getElementById('bNext').addEventListener('click', () => { queue = []; sendOne(); });
document.getElementById('bStep').addEventListener('click', () => { if (!showNext()) sendOne(); });
document.getElementById('bAll').addEventListener('click', () => { while (sendOne()) { /* hepsi */ } });
document.getElementById('bReset').addEventListener('click', () => load(sc));
load(0);
})();
