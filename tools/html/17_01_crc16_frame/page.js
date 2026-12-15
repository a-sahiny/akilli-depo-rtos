
// ---- Ortak ----
const $ = (id) => document.getElementById(id);
const h2 = (b) => b.toString(16).toUpperCase().padStart(2, '0');
const h4 = (v) => '0x' + v.toString(16).toUpperCase().padStart(4, '0');
const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
function show(id) {
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('on', b.dataset.s === id));
  document.querySelectorAll('main section').forEach((s) => s.classList.toggle('on', s.id === 's-' + id));
  if (location.hash !== '#' + id) { history.replaceState(null, '', '#' + id); }
}
document.querySelectorAll('nav button').forEach((b) => b.addEventListener('click', () => show(b.dataset.s)));
function parseHex(txt) {
  const t = txt.replace(/0x/gi, '').replace(/[\s,]+/g, '');
  if (t.length % 2 !== 0 || /[^0-9a-f]/i.test(t)) { return null; }
  const out = [];
  for (let i = 0; i < t.length; i += 2) { out.push(parseInt(t.substr(i, 2), 16)); }
  return out;
}
// Çerçeve içi konuma göre alan sınıfı
function fieldOf(i, len) {
  if (i < 2) { return 'sync'; }
  if (i === 2) { return 'ver'; }
  if (i === 3) { return 'type'; }
  if (i === 4) { return 'len'; }
  if (i < 7) { return 'ses'; }
  if (i < 9) { return 'seq'; }
  if (len !== undefined && i >= 9 + len) { return 'crc'; }
  return 'pay';
}
const FLD_NAME = { sync: 'SYNC', ver: 'VER', type: 'TYPE', len: 'LEN', ses: 'SESSION', seq: 'SEQ', pay: 'PAYLOAD', crc: 'CRC16' };
const tip = $('tip');
function tipOn(el, html) {
  el.addEventListener('mousemove', (e) => { tip.innerHTML = html(); tip.style.display = 'block'; tip.style.left = Math.min(e.clientX + 14, innerWidth - 370) + 'px'; tip.style.top = (e.clientY + 14) + 'px'; });
  el.addEventListener('mouseleave', () => { tip.style.display = 'none'; });
}

// ---- 2 · Çerçeve kur ----
const TYPES = [
  [0x01, 'HELLO', '50 01 00'], [0x02, 'WORLD_SYNC', '01 01 01 04 08 00 00'], [0x03, 'SENSOR', '01 00 09 01 18 C8 0B 02 03 04 3C 01'],
  [0x04, 'EVENT', '01 00 05 01 15 06 00 03'], [0x05, 'RELEASE', '02 00 1E 1E'], [0x06, 'JOB', '01 07 00 04 00'],
  [0x07, 'STOP_REQ', 'FF 01'], [0x08, 'RESUME_REQ', 'FF'], [0x09, 'CONFIG', '00 00 30 39 00 32 02 0B B8 01 00'],
  [0x0A, 'INJECT', '01 00 00 01 F4'], [0x0B, 'MAINT_CLEAR', '4D 43']];
(function builder() {
  const sel = $('b-type');
  TYPES.forEach(([t, n]) => { const o = document.createElement('option'); o.value = t; o.textContent = h2(t) + ' ' + n; sel.appendChild(o); });
  sel.value = 1; $('b-pay').value = TYPES[0][2];
  sel.addEventListener('change', () => { const r = TYPES.find((x) => x[0] === +sel.value); $('b-pay').value = r[2]; draw(); });
  ['b-ses', 'b-seq', 'b-pay'].forEach((id) => $(id).addEventListener('input', draw));
  let last = null;
  function draw() {
    const err = $('b-err'); err.textContent = '';
    const pl = parseHex($('b-pay').value);
    const ses = parseInt($('b-ses').value, 16); const seq = parseInt($('b-seq').value, 10);
    if (!pl) { err.textContent = 'Yük çift sayıda hex hane olmalı.'; return; }
    if (!(ses >= 0 && ses <= 0xFFFF) || !(seq >= 0 && seq <= 0xFFFF)) { err.textContent = 'SESSION 0000..FFFF (hex), SEQ 0..65535.'; return; }
    const f = frameEncode(128, +sel.value, ses, seq, pl);
    if (!f) { err.textContent = 'LEN = ' + pl.length + ' > 117: frame_encode 0 döndürür, tampona hiçbir bayt yazmaz.'; $('b-bytes').innerHTML = ''; $('b-kv').innerHTML = ''; last = null; return; }
    last = f;
    const box = $('b-bytes'); box.innerHTML = '';
    f.forEach((b, i) => {
      const s = document.createElement('span'); const fl = fieldOf(i, pl.length);
      s.className = 'fld-' + fl; s.textContent = h2(b);
      tipOn(s, () => '<div class="h">' + FLD_NAME[fl] + ' · konum ' + i + '</div><div class="d">0x' + h2(b) + ' = ' + b + (i >= 2 && i < 9 + pl.length ? ' · CRC kapsamında' : '') + '</div>');
      box.appendChild(s);
    });
    const c = (f[f.length - 2] << 8) | f[f.length - 1];
    $('b-kv').innerHTML = '<div>LEN</div><div>' + pl.length + '</div><div>Toplam</div><div>' + f.length + ' B (11 + LEN)</div>' +
      '<div>CRC kapsamı</div><div>konum 2..' + (8 + pl.length) + ' (' + (7 + pl.length) + ' B)</div><div>CRC</div><div><code>' + h4(c) + '</code> (BE: ' + h2(c >> 8) + ' ' + h2(c & 0xFF) + ')</div>';
  }
  draw();
  $('b-go').addEventListener('click', () => { if (last) { loadCustom(last.slice(), 64, 'Çerçeve kur sekmesinden gelen ' + last.length + ' bayt, tek parça.'); show('fsm'); } });
  $('b-flip').addEventListener('click', () => {
    if (!last) { return; }
    const f = last.slice(); const i = 2 + ((Math.random() * (f.length - 2)) | 0); const bit = (Math.random() * 8) | 0; f[i] ^= (1 << bit);
    loadCustom(f, 64, 'Konum ' + i + ' (' + FLD_NAME[fieldOf(i, last.length - 11)] + ') baytının ' + bit + '. biti çevrildi: 0x' + h2(last[i]) + ' → 0x' + h2(f[i]) + '.');
    show('fsm');
  });
})();

// ---- 3 · CRC ----
(function crcCalc() {
  const grid = $('c-grid');
  function draw() {
    const mode = $('c-mode').value; const v = $('c-in').value;
    let bytes = mode === 'txt' ? Array.from(new TextEncoder().encode(v)) : parseHex(v);
    const tb = $('c-steps');
    if (!bytes) { tb.innerHTML = '<tr><td class="cr">Geçersiz hex</td></tr>'; return; }
    const shown = bytes.slice(0, 40);
    let c = 0xFFFF; const used = {};
    let rows = '<tr><th>#</th><th>bayt</th><th>crc &gt;&gt; 8</th><th>indeks = üst ^ bayt</th><th>T[indeks]</th><th>(crc &lt;&lt; 8) &amp; FFFF</th><th>yeni crc</th></tr>';
    rows += '<tr><td></td><td colspan="5" class="src">başlangıç</td><td><code>' + h4(c) + '</code></td></tr>';
    shown.forEach((b, i) => {
      const hi = c >> 8; const idx = (hi ^ b) & 0xFF; const t = CRC_T[idx]; const sh = (c << 8) & 0xFFFF; const n = crcStep(c, b);
      if (!(idx in used)) { used[idx] = i + 1; }
      rows += '<tr><td>' + (i + 1) + '</td><td><code>' + h2(b) + '</code>' + (b >= 32 && b < 127 ? ' <span class="src">' + esc(String.fromCharCode(b)) + '</span>' : '') + '</td><td><code>' + h2(hi) + '</code></td><td><code>' + h2(idx) + '</code></td><td><code>' + h4(t) + '</code></td><td><code>' + h4(sh) + '</code></td><td><code>' + h4(n) + '</code></td></tr>';
      c = n;
    });
    if (bytes.length > shown.length) { rows += '<tr><td colspan="7" class="src">… ilk 40 bayt gösterildi</td></tr>'; c = crcAll(bytes); }
    tb.innerHTML = rows;
    const ref = { '123456789': 0x29B1 };
    $('c-res').innerHTML = 'CRC = <code>' + h4(c) + '</code>' + (mode === 'txt' && ref[v] !== undefined ? (c === ref[v] ? ' <span class="pill ok">kontrol değeri tuttu</span>' : ' <span class="pill cr">beklenen ' + h4(ref[v]) + '</span>') : '');
    let g = '<div class="h"></div>';
    for (let x = 0; x < 16; x++) { g += '<div class="h">' + x.toString(16).toUpperCase() + '</div>'; }
    for (let y = 0; y < 16; y++) {
      g += '<div class="h">' + y.toString(16).toUpperCase() + '_</div>';
      for (let x = 0; x < 16; x++) { const i = y * 16 + x; g += '<div' + (i in used ? ' class="u"' : '') + ' data-i="' + i + '">' + CRC_T[i].toString(16).toUpperCase().padStart(4, '0') + (i in used ? '<b>' + used[i] + '</b>' : '') + '</div>'; }
    }
    grid.innerHTML = g;
  }
  grid.addEventListener('mousemove', (e) => {
    const d = e.target.closest('[data-i]'); if (!d) { tip.style.display = 'none'; return; }
    const i = +d.dataset.i;
    tip.innerHTML = '<div class="h">T[0x' + h2(i) + ']</div><div class="d">' + h4(CRC_T[i]) + ': 0x' + h2(i) + '00 değerinin 8 adımlık bölümünden kalan</div>';
    tip.style.display = 'block'; tip.style.left = Math.min(e.clientX + 14, innerWidth - 370) + 'px'; tip.style.top = (e.clientY + 14) + 'px';
  });
  grid.addEventListener('mouseleave', () => { tip.style.display = 'none'; });
  $('c-in').addEventListener('input', draw); $('c-mode').addEventListener('change', draw);
  draw();
})();

// ---- 4 · Adım adım durum makinesi ----
const SCEN = mkScenarios();
let P = null; let playT = null;
const ROLE_NAME = { 0: 'çöp', 9: 'bozuk çerçeve' };
function sinkFor(p) {
  return (v, r) => {
    p.snap = { buf: Array.from(p.fr.buf.subarray(0, p.fr.n)), len: p.fr.buf[4], r };
    p.log.unshift('<b>' + RES[r] + '</b> type 0x' + h2(v.type) + ' len ' + v.len + (p.fr.n >= 9 ? ' seq ' + v.seq : '') + (r === 0 ? ' · yük ' + v.payload.slice(0, 12).map(h2).join(' ') + (v.payload.length > 12 ? ' …' : '') : ' · payload = NULL'));
  };
}
function load(sc) {
  stop();
  P = { sc, fr: rxInit(), opI: 0, gen: null, cur: null, snap: null, log: [], used: sc.ops.map((o) => (o.p ? new Array(o.p.length).fill(false) : null)), done: false };
  P.sink = sinkFor(P);
  document.querySelectorAll('#f-scen button').forEach((b) => b.classList.toggle('on', b.dataset.id === sc.id));
  $('f-desc').innerHTML = sc.desc;
  render();
}
function stepOnce() {
  if (!P || P.done) { return false; }
  for (;;) {
    if (P.opI >= P.sc.ops.length) { P.done = true; P.cur = { kind: 'end' }; render(); return false; }
    const op = P.sc.ops[P.opI];
    if (op.tick !== undefined) {
      const ex = frameTick(P.fr, op.tick, op.e);
      if (ex) { P.log.unshift(ex.k === 'tmo' ? '<b>atıldı</b> sessizlik ' + ex.gap + ' ms (frame_tick)' : '<b>atıldı</b> kayıp dönemi ' + ex.was + ' → ' + ex.now + ' (frame_tick)'); }
      P.cur = { kind: 'tick', op, ex, opI: P.opI }; P.snap = null; P.opI++; render(); return true;
    }
    if (!P.gen) { P.gen = pushSteps(P.fr, op.p, op.t, op.e, P.sink); }
    P.snap = null;
    const it = P.gen.next();
    if (it.done) { P.gen = null; P.opI++; continue; }
    const st = it.value;
    if (st.kind === 'expire') { P.log.unshift(st.ex.k === 'tmo' ? '<b>atıldı</b> sessizlik ' + st.ex.gap + ' ms (frame_push başı)' : '<b>atıldı</b> kayıp dönemi ' + st.ex.was + ' → ' + st.ex.now + ' (frame_push başı)'); }
    if (st.kind === 'byte' && st.src === 'data') { P.used[P.opI][st.idx] = true; }
    P.cur = { kind: st.kind, op, st, opI: P.opI };
    // Çağrının son baytıysa üreteci bitir (last_ms yazılır); sonraki adım yeni çağrıdan başlar.
    if (P.fr.repI >= P.fr.repN && P.used[P.opI].every(Boolean)) { P.gen.next(); P.gen = null; P.opI++; }
    render(); return true;
  }
}
function stepOp() {
  if (!P || P.done) { return; }
  const start = P.opI;
  while (P.opI === start && stepOnce()) { /* çağrı bitene kadar */ }
}
function stop() { if (playT) { clearInterval(playT); playT = null; } $('f-play').textContent = '▶ Oynat'; }
function play() {
  if (playT) { stop(); return; }
  if (!P || P.done) { load(P ? P.sc : SCEN[0]); }
  $('f-play').textContent = '❚❚ Durdur';
  playT = setInterval(() => { if (!stepOnce()) { stop(); } }, 1000 / +$('f-speed').value);
}
function narrate() {
  const c = P.cur; const fr = P.fr;
  if (!c) { return 'Başlangıç: <code>HUNT_A5</code>, tampon boş. “Bayt ›” bir bayt, “Çağrı ››” bir frame_push/frame_tick çağrısının tamamını işler.'; }
  if (c.kind === 'end') { return 'Senaryo bitti. ' + (fr.state !== 0 ? 'Yarım çerçeve var; 20 ms sessizlikten sonra frame_tick atar.' : 'Makine <code>HUNT_A5</code>\'te, yarım çerçeve yok.'); }
  if (c.kind === 'tick') {
    if (!c.ex) { const gap = (c.op.tick - fr.last) >>> 0; return '<code>frame_tick(' + c.op.tick + ', dönem ' + c.op.e + ')</code>: ' + (fr.state === 0 ? 'yarım çerçeve yok, denetlenecek bir şey yok.' : 'son bayttan beri ' + gap + ' ms ≤ 20 ve dönem aynı: çerçeve sürer.'); }
    return '<code>frame_tick(' + c.op.tick + ')</code>: ' + (c.ex.k === 'tmo' ? 'son bayttan beri ' + c.ex.gap + ' ms &gt; 20 ms. Yarım çerçeve atıldı (<code>frame_timeouts++</code>).' : 'kayıp dönemi ' + c.ex.was + ' → ' + c.ex.now + '. Yarım çerçeve atıldı (<code>frame_loss_drop++</code>).');
  }
  if (c.kind === 'expire') {
    return '<code>frame_push</code> başında <code>expire</code>: ' + (c.st.ex.k === 'tmo' ? 'son bayttan beri ' + c.st.ex.gap + ' ms &gt; 20 ms. Yarım çerçeve, yeni baytlar işlenmeden atıldı (<code>frame_timeouts++</code>).' : 'kayıp dönemi ' + c.st.ex.was + ' → ' + c.st.ex.now + '. Yarım çerçeve atıldı (<code>frame_loss_drop++</code>).');
  }
  const s = c.st; const f = s.f; const b = '<code>' + h2(s.b) + '</code>';
  const pre = s.src === 'rep' ? '<span class="src">[rep\'ten yeniden besleme]</span> ' : '';
  let t = '';
  const n = (s.rs || f.r === 0 || f.r === 1 || f.r === 2) ? (P.snap ? P.snap.buf.length : fr.n) : fr.n;
  switch (f.why) {
    case 'a5': t = b + ': çerçeve başı adayı. <code>buf[0] = A5</code>, o anki kayıp dönemi (' + fr.epoch + ') kaydedildi → <code>HUNT_5A</code>.'; break;
    case 'junk': t = b + ': senkron aranıyor, A5 değil. Atlandı (<code>junk_bytes++</code>).'; break;
    case '5a': t = b + ': senkron tamam → <code>HEADER</code>. CRC = FFFF; kapsam bir sonraki bayttan (VER) başlar.'; break;
    case 'a5a5': t = b + ': 5A yerine yine A5. Önceki A5 çöp sayıldı, bu A5 yeni aday; <code>HUNT_5A</code>\'da kalındı.'; break;
    case 'bad5a': t = b + ': 5A beklenirdi. A5 ve bu bayt çöp (+2). Bu bayt A5 olmadığı için yeniden aranmaz → <code>HUNT_A5</code>.'; break;
    case 'hdr': t = b + ': ' + ['', '', '', 'VER', 'TYPE', 'LEN', 'SESSION üst', 'SESSION alt', 'SEQ üst'][n] + (n === 5 ? ' = ' + s.b + ' ≤ 117: yük için yer var' : '') + '. CRC güncellendi: <code>' + h4(fr.crc) + '</code>.'; break;
    case 'hdrdone': t = b + ': SEQ alt. Başlık tamam (9 B), LEN = ' + fr.buf[4] + ' → <code>' + (fr.buf[4] === 0 ? 'CRC' : 'PAYLOAD') + '</code>.'; break;
    case 'pay': t = b + ': yük baytı ' + (n - 9) + '/' + fr.buf[4] + '. CRC <code>' + h4(fr.crc) + '</code>.'; break;
    case 'paydone': t = b + ': son yük baytı. Hesaplanan CRC <code>' + h4(fr.crc) + '</code> → <code>CRC</code>.'; break;
    case 'crc1': t = b + ': CRC üst baytı.'; break;
    case 'crc2': t = b + ': CRC alt baytı. Gelen <code>' + h4(f.got) + '</code>, hesaplanan <code>' + h4(f.want) + '</code> → ' + (f.r === 0 ? '<b class="ok">FRAME_OK</b>, sink\'e verildi; baştan (<code>HUNT_A5</code>).' : '<b class="cr">FRAME_ERR_CRC</b>.'); break;
    case 'len': t = b + ': LEN = ' + s.b + ' &gt; 117 → <b class="cr">FRAME_ERR_LEN</b>. Hiçbir yük baytı tampona yazılmadı.'; break;
    default: t = b;
  }
  if (s.rs) {
    const r = s.rs;
    if (r.mode === 'none') { t += ' Yeniden senkron: <code>buf[1..' + r.n + ')</code> içinde A5 yok; baytlar atıldı, <code>HUNT_A5</code>.'; }
    if (r.mode === 'copy') { t += ' Yeniden senkron: <code>buf[1..' + r.n + ')</code> içindeki ilk A5 konum ' + r.i + '. ' + r.keep + ' bayt <code>rep</code>\'e kopyalandı; yeni baytlardan önce onlar beslenecek.'; }
    if (r.mode === 'rewind') { t += ' Yeniden senkron <b>yeniden besleme sürerken</b>: ilk A5 konum ' + r.i + '. Baytlar zaten <code>rep</code>\'te; okuma konumu ' + r.keep + ' geri sarıldı (kopya yok).'; }
  }
  return pre + t + ' <span class="src">(' + ST[s.stBefore] + ' → ' + ST[fr.state] + ')</span>';
}
function render() {
  if (!P) { return; }
  const fr = P.fr; const c = P.cur;
  // çağrı listesi
  $('f-ops').innerHTML = P.sc.ops.map((o, i) => {
    const cls = (c && c.opI === i && c.kind !== 'end') ? 'on' : (i < P.opI ? 'done' : '');
    const lbl = o.tick !== undefined ? 'frame_tick(t=' + o.tick + ', e=' + o.e + ')' : 'frame_push(' + o.p.length + ' B, t=' + o.t + ', e=' + o.e + ')';
    return '<span class="' + cls + '">' + (i + 1) + '. ' + lbl + '</span>';
  }).join('');
  // akış
  let html = '';
  P.sc.ops.forEach((o, oi) => {
    const on = c && c.opI === oi && c.kind !== 'end';
    if (o.tick !== undefined) { html += '<span class="tick' + (on ? ' on' : '') + '">⏱ tick ' + o.tick + ' ms</span>'; return; }
    html += '<span class="grp' + (on ? ' on' : '') + '"><em>t=' + o.t + '</em>';
    o.p.forEach((b, i) => {
      const role = o.r ? o.r[i] : -1;
      const cur = on && c.st && c.st.kind === 'byte' && c.st.src === 'data' && c.st.idx === i;
      html += '<span class="' + (role >= 0 ? 'rl' + role : '') + (P.used[oi][i] && !cur ? ' done' : '') + (cur ? ' cur' : '') + '" data-o="' + oi + '" data-i="' + i + '">' + h2(b) + '</span>';
    });
    html += '</span>';
  });
  $('f-stream').innerHTML = html;
  // durum hapları
  $('f-fsm').innerHTML = ST.map((s, i) => '<span class="' + (fr.state === i ? 'on' : '') + '">' + s + '</span>').join('<i>→</i>');
  $('f-say').innerHTML = narrate();
  // tampon
  const snap = P.snap;
  const buf = snap ? snap.buf : Array.from(fr.buf.subarray(0, fr.n));
  const blen = buf.length >= 5 ? buf[4] : undefined;
  $('f-bufnote').textContent = snap ? '· sonuç anındaki içerik (' + RES[snap.r] + ')' : '· n = ' + fr.n;
  $('f-buf').innerHTML = buf.length ? buf.map((b, i) => '<span class="fld-' + fieldOf(i, blen !== undefined && blen <= 117 ? blen : undefined) + '" title="' + i + ' · ' + FLD_NAME[fieldOf(i, blen)] + '">' + h2(b) + '</span>').join('') : '<span class="src" style="border:0;background:none">boş</span>';
  // rep
  if (fr.repI < fr.repN) {
    let r = '';
    for (let i = 0; i < fr.repN; i++) { r += '<span class="' + (i < fr.repI ? 'done' : 'rep') + '">' + h2(fr.rep[i]) + '</span>'; }
    $('f-rep').innerHTML = r + '<span class="src" style="border:0;background:none">okuma konumu rep_i = ' + fr.repI + ' / rep_n = ' + fr.repN + '</span>';
  } else {
    $('f-rep').innerHTML = '<span class="src" style="border:0;background:none">boş (rep_i = rep_n): yeni baytlar doğrudan işleniyor</span>';
  }
  const op = c && c.op ? c.op : null;
  $('f-kv').innerHTML = '<div>durum</div><div><code>' + ST[fr.state] + '</code></div><div>n</div><div>' + fr.n + '</div>' +
    '<div>LEN</div><div>' + (fr.n >= 5 ? fr.buf[4] : '–') + '</div><div>CRC (artımlı)</div><div><code>' + (fr.state >= 2 ? h4(fr.crc) : '–') + '</code></div>' +
    '<div>now (çağrı)</div><div>' + (op ? (op.tick !== undefined ? op.tick : op.t) + ' ms' : '–') + '</div><div>last_ms</div><div>' + fr.last + ' ms</div>' +
    '<div>kayıp dönemi (çağrı)</div><div>' + (op ? op.e : '–') + '</div><div>çerçevenin dönemi</div><div>' + (fr.state !== 0 ? fr.epoch : '–') + '</div>';
  $('f-cnt').innerHTML = [['frames_ok', fr.ok], ['crc_err', fr.crcErr], ['len_err', fr.lenErr], ['frame_timeouts', fr.tmo], ['frame_loss_drop', fr.loss], ['junk_bytes', fr.junk], ['resyncs', fr.resyncs]]
    .map(([k, v]) => '<div><code>' + k + '</code></div><div>' + v + '</div>').join('');
  $('f-log').innerHTML = P.log.join('\n') || 'henüz yok';
  $('f-step').disabled = P.done; $('f-op').disabled = P.done;
}
$('f-stream').addEventListener('mousemove', (e) => {
  const d = e.target.closest('[data-o]'); if (!d) { tip.style.display = 'none'; return; }
  const o = P.sc.ops[+d.dataset.o]; const i = +d.dataset.i; const role = o.r ? o.r[i] : -1;
  tip.innerHTML = '<div class="h">0x' + h2(o.p[i]) + ' · çağrı ' + (+d.dataset.o + 1) + ', bayt ' + i + '</div><div class="d">' + (role < 0 ? 'elle girilen akış' : (ROLE_NAME[role] || ('sağlam çerçeve ' + role))) + '</div>';
  tip.style.display = 'block'; tip.style.left = Math.min(e.clientX + 14, innerWidth - 370) + 'px'; tip.style.top = (e.clientY + 14) + 'px';
});
$('f-stream').addEventListener('mouseleave', () => { tip.style.display = 'none'; });
function loadCustom(bytes, chunk, desc) {
  const ops = [];
  for (let i = 0, t = 0; i < bytes.length; i += chunk, t++) { ops.push({ p: bytes.slice(i, i + chunk), t, e: 0, r: null }); }
  load({ id: 'custom', name: 'Kendi baytların', desc: desc || 'Elle girilen ' + bytes.length + ' bayt, ' + chunk + '\'er baytlık parçalarla, 1 ms arayla.', ops });
}
(function initFsm() {
  const box = $('f-scen');
  SCEN.forEach((s) => { const b = document.createElement('button'); b.className = 'b'; b.dataset.id = s.id; b.textContent = s.name; b.addEventListener('click', () => load(s)); box.appendChild(b); });
  $('f-step').addEventListener('click', () => { stop(); stepOnce(); });
  $('f-op').addEventListener('click', () => { stop(); stepOp(); });
  $('f-reset').addEventListener('click', () => load(P.sc));
  $('f-play').addEventListener('click', play);
  $('f-speed').addEventListener('change', () => { if (playT) { stop(); play(); } });
  $('f-load').addEventListener('click', () => {
    const b = parseHex($('f-custom').value);
    $('f-cerr').textContent = '';
    if (!b || b.length === 0) { $('f-cerr').textContent = 'Çift sayıda hex hane girin.'; return; }
    if (b.length > 600) { $('f-cerr').textContent = 'En çok 600 bayt.'; return; }
    loadCustom(b, +$('f-chunk').value);
  });
  load(SCEN[0]);
})();

// ---- 5 · Yeniden senkron şeması ----
(function resyncSvg() {
  const sc = SCEN.find((s) => s.id === 'swallow');
  const bytes = [].concat(...sc.ops.map((o) => o.p)); const roles = [].concat(...sc.ops.map((o) => o.r));
  const W = 14; const X0 = 40; const N = bytes.length;
  const col = { 9: '#dc3c3d', 2: '#00a888', 3: '#d28e05', 4: '#e24d8b' };
  let s = '<g font-size="11" fill="#9c9c9c">';
  s += '<text x="' + X0 + '" y="22" fill="#efefef" font-size="12">Akış (64 B): bozuk JOB (16 B, LEN baytı 40 okunmuş) + üç sağlam JOB (16\'şar B)</text>';
  for (let i = 0; i < N; i++) {
    const x = X0 + i * W; const c = col[roles[i]] || '#474747';
    s += '<rect x="' + x + '" y="34" width="' + (W - 2) + '" height="22" rx="2" fill="#262626" stroke="' + c + '"/>';
    if (bytes[i] === 0xA5) { s += '<text x="' + (x + 6) + '" y="49" text-anchor="middle" fill="#efefef" font-size="8.5">A5</text>'; }
  }
  const lbl = [[0, 'bozuk (LEN 40)', 9], [16, 'sağlam 1', 2], [32, 'sağlam 2', 3], [48, 'sağlam 3', 4]];
  lbl.forEach(([p, t, r]) => { s += '<text x="' + (X0 + p * W + 2) + '" y="70" fill="' + col[r] + '">' + t + '</text>'; });
  // Parser'ın sandığı çerçeve: 9 + 40 + 2 = 51 B
  const xb = X0; const xe = X0 + 51 * W - 2;
  s += '<path d="M' + xb + ',86 V94 H' + xe + ' V86" stroke="#dc3c3d" fill="none"/><text x="' + ((xb + xe) / 2) + '" y="108" text-anchor="middle" fill="#efefef">parser\'ın sandığı çerçeve: 9 + 40 + 2 = 51 B → CRC tutmaz (FRAME_ERR_CRC)</text>';
  // buf[1..51) içindeki ilk A5 = 16
  const xr = X0 + 16 * W;
  s += '<path d="M' + xr + ',122 V130 H' + xe + ' V122" stroke="#9887ef" fill="none"/><text x="' + ((xr + xe) / 2) + '" y="144" text-anchor="middle" fill="#efefef">buf[1..51) içindeki ilk A5 konum 16 → keep = 35 B rep\'e</text>';
  // yeniden besleme sonucu
  s += '<text x="' + X0 + '" y="176" fill="#efefef" font-size="12">Yeniden besleme: önce rep\'teki 35 B, sonra akışın kalan 13 B\'ı</text>';
  [[16, 32, 'sağlam 1 ✓ (tamamı rep\'ten)', 2], [32, 48, 'sağlam 2 ✓ (tamamı rep\'ten)', 3], [48, 64, 'sağlam 3 ✓ (3 B rep + 13 B akış)', 4]].forEach(([a, b, t, r]) => {
    s += '<rect x="' + (X0 + a * W) + '" y="188" width="' + ((b - a) * W - 2) + '" height="22" rx="3" fill="#1d1d1d" stroke="' + col[r] + '"/><text x="' + (X0 + (a + b) / 2 * W) + '" y="203" text-anchor="middle" fill="#efefef">' + t + '</text>';
  });
  s += '<path d="M' + (X0 + 51 * W - 1) + ',184 V214" stroke="#9887ef" stroke-dasharray="3 3"/><text x="' + (X0 + 51 * W + 4) + '" y="228" fill="#9887ef">rep biter, akış sürer</text>';
  s += '<text x="' + X0 + '" y="240">Sonuç: 1 FRAME_ERR_CRC + 3 FRAME_OK, resyncs = 1. Yeniden besleme olmasaydı üç sağlam çerçevenin üçü de kaybolurdu.</text>';
  s += '</g>';
  $('rs-svg').innerHTML = s;
  $('rs-go1').addEventListener('click', () => { load(SCEN.find((x) => x.id === 'swallow')); show('fsm'); });
  $('rs-go2').addEventListener('click', () => { load(SCEN.find((x) => x.id === 'nested')); show('fsm'); });
})();

// ---- 6 · Zaman çizgisi ----
(function timeline() {
  const X = (ms) => 150 + ms * 26;
  let a = '';
  for (let ms = 0; ms <= 30; ms += 5) { a += '<text x="' + X(ms) + '" y="236">' + ms + ' ms</text><line x1="' + X(ms) + '" y1="30" x2="' + X(ms) + '" y2="222" stroke="#262626"/>'; }
  document.getElementById('zt-axis').innerHTML = a;
  const m = [];
  const box = (ms, y, w, txt, c) => m.push('<rect x="' + X(ms) + '" y="' + (y - 11) + '" width="' + w + '" height="22" rx="4" fill="#262626" stroke="' + c + '"/><text x="' + (X(ms) + w / 2) + '" y="' + (y + 4) + '" text-anchor="middle" font-size="11" fill="#efefef">' + txt + '</text>');
  box(0, 40, 64, '6 bayt', '#338ced'); box(25, 40, 74, '9 bayt', '#338ced');
  box(0, 90, 46, 'veri', '#474747'); box(20, 90, 92, 'boş (20 ms)', '#474747'); box(25, 90, 46, 'veri', '#474747');
  box(0, 140, 90, 'HEADER\'a', '#474747');
  box(25, 140, 150, 'expire: 25 > 20 → at', '#dc3c3d');
  box(0, 190, 46, 'sürer', '#474747'); box(20, 190, 120, '20 > 20 değil: sürer', '#fbb315');
  m.push('<text x="' + X(30) + '" y="216" font-size="11" fill="#9c9c9c" text-anchor="end">25. ms\'de frame_tick, frame_push\'tan SONRA çalışır</text>');
  document.getElementById('zt-marks').innerHTML = m.join('');
})();

// ---- 8 · Test listesi ----
(function testList() {
  const T = [
    ['HT-CRC-1', '"123456789" → 0x29B1', 'Standart kontrol değeri'],
    ['HT-CRC-2', 'Boş girdi → 0xFFFF', 'NULL ve 0 uzunluk; döngüye girilmez'],
    ['HT-CRC-3', '00 → 0xE1F0; tablo 4 başlangıç × 256 bayt', 'Her tablo girişi bit bit referansla aynı'],
    ['HT-CRC-4', 'Python ile ortak vektörler; adım adım = toplu', 'HELLO başlığı 0xE2DD, "A" 0xB915; crc16_step zinciri crc16_ccitt ile aynı'],
    ['HT-FR-01', 'Tek çerçeve 1..7 baytlık parçalarla', 'Her parça boyunda tam bir FRAME_OK, alanlar doğru, hata sayacı 0'],
    ['HT-FR-02', 'LEN 117 (en uzun yük)', '128 B çerçeve kabul edilir'],
    ['HT-FR-03', 'LEN 118', 'FRAME_ERR_LEN; buf[5..127] nöbetçileri bozulmaz (kopya yok); ardındaki 20 bayt çöp'],
    ['HT-FR-04', 'LEN 255 + bitişik sağlam', 'ERR_LEN, ardından sağlam çerçeve; tek parça ve 1..7 parça'],
    ['HT-FR-05', 'CRC baytı ya da yük baytı bozuk', 'FRAME_ERR_CRC, FRAME_OK yok'],
    ['HT-FR-06', 'Yükte A5 5A A5 5A', 'Çerçeve bozulmaz, resyncs = 0, her parçalamada'],
    ['HT-FR-07', 'A5 A5 5A ve A5 A5 A5 5A', 'Son A5 başlangıç; junk = 1 / 2'],
    ['HT-FR-08', 'Bozuk + bitişik sağlam (4 durum)', 'CRC bozuk; LEN büyütülmüş (sağlamları yutar); iç içe iki bozuk (geri sarma); LEN > 117. Sağlamların hepsi sırayla gelir; sonuç tek parça ve 1..7 parçada aynı'],
    ['HT-FR-09', '19 ve 20 ms sessizlik', 'Çerçeve sürer; t0 = 1000 ve sayaç sarması (0xFFFFFFF0); frame_tick ile ve tick olmadan'],
    ['HT-FR-10', '21 ms sessizlik', 'frame_timeouts = 1, olay yok, kalan 9 bayt çöp; hem frame_tick hem frame_push başı; sonra sağlam çerçeve geçer'],
    ['HT-FR-11', 'Kayıp dönemi değişimi', 'Yarım çerçeve atılır (tick ile ve push ile); HUNT\'ta değişim sayılmaz'],
    ['HT-FR-12', '1000 ardışık çerçeve', 'LEN 0..117 döngüsü, sabit tohumlu 1..64 baytlık parçalar; 1000 OK sırayla, hata/çöp/resync 0'],
    ['HT-FR-13', 'frame_encode sınırları', 'LEN 117 → 128 B (alan dizilimi ve CRC), LEN 0 → 11 B, payload NULL; parser kabul eder'],
    ['HT-FR-14', 'frame_encode reddi', 'cap 127 / LEN 118 / cap 10 → 0; 200 B tamponun hiçbir baytı değişmez']];
  $('t-list').innerHTML = '<tr><th>Kimlik</th><th>Koşul</th><th>Doğrulanan</th><th>Sonuç</th></tr>' + T.map((r) => '<tr><td><code>' + r[0] + '</code></td><td>' + esc(r[1]) + '</td><td>' + esc(r[2]) + '</td><td><span class="pill ok">PASS</span></td></tr>').join('');
})();

// URL'deki sekme
if (location.hash && document.getElementById('s-' + location.hash.slice(1))) { show(location.hash.slice(1)); }
