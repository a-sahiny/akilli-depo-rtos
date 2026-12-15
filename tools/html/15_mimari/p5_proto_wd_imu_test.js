
/* ===================== 6 · Protokol ===================== */
function crc16ccitt(bytes) {
  let c = 0xFFFF;
  for (const b of bytes) {
    c ^= b << 8;
    for (let i = 0; i < 8; i++) { c = (c & 0x8000) ? ((c << 1) ^ 0x1021) & 0xFFFF : (c << 1) & 0xFFFF; }
  }
  return c;
}
const PROTO = (function () {
  const SESSION = 0x3C91;
  const TYPES = { 0x01: ['HELLO', 3], 0x03: ['SENSOR', 12], 0x04: ['EVENT', 8], 0x06: ['JOB', 5], 0x07: ['STOP_REQ', 2] };
  const FCOL = { sync: COL.r1, hdr: COL.r2, ses: COL.r3, pay: COL.r4, crc: COL.r5, junk: COL.axis };
  const FNAME = { sync: 'SYNC A5 5A', hdr: 'VER / TYPE / LEN', ses: 'SESSION / SEQ (BE)', pay: 'PAYLOAD', crc: 'CRC16 (BE)', junk: 'çerçeve dışı bayt' };
  function frame(type, session, seq, payload) {
    const body = [1, type, payload.length, session >> 8, session & 255, seq >> 8, seq & 255].concat(payload);
    const c = crc16ccitt(body);
    const bytes = [0xA5, 0x5A].concat(body, [c >> 8, c & 255]);
    const f = bytes.map((b, i) => (i < 2 ? 'sync' : (i < 5 ? 'hdr' : (i < 9 ? 'ses' : (i < 9 + payload.length ? 'pay' : 'crc')))));
    return { b: bytes, f: f };
  }
  const STOP = () => frame(0x07, SESSION, 41, [0xFF, 0x01]);
  const SENS = () => frame(0x03, SESSION, 812, [3, 0x01, 0x02, 1, 5, 120, 10, 3, 7, 0, 100, 1]);
  const JOB = s => frame(0x06, s || SESSION, 57, [0x00, 0x2A, 0, 12, 1]);
  const EVT = () => frame(0x04, SESSION, 58, [2, 0x00, 0x11, 1, 5, 2, 0x00, 0x07]);
  const junk = arr => ({ b: arr, f: arr.map(() => 'junk') });
  function chunks(fr, sizes, gap) {
    const out = [];
    let i = 0;
    let k = 0;
    while (i < fr.b.length) {
      const n = sizes[k % sizes.length];
      out.push({ b: fr.b.slice(i, i + n), f: fr.f.slice(i, i + n), gap: gap });
      i += n;
      k++;
    }
    return out;
  }
  const SC = [
    { n: 'Geçerli STOP_REQ', d: 'Tek parça, 13 B. FRAME_OK → doğrulama → cmd_q.', parts: () => [Object.assign(STOP(), { gap: 0 })] },
    { n: 'Parçalı SENSOR (1–7 B)', d: 'Aynı çerçeve 1–7 baytlık parçalarla, aralarda 3 ms. Sessizlik < 20 ms olduğu için yarım çerçeve korunur.', parts: () => chunks(SENS(), [1, 7, 3, 2, 5, 4, 1], 3) },
    { n: 'CRC bozuk + sağlam', d: 'JOB çerçevesinin yükünde bir bit bozuk; ardından sağlam SENSOR.', parts: () => { const j = JOB(); j.b[11] ^= 0x10; return [Object.assign(j, { gap: 0 }), Object.assign(SENS(), { gap: 1 })]; } },
    { n: 'LEN = 118', d: 'Başlıkta LEN 118 (> 117): kopyalamadan önce reddedilir; sonra sağlam STOP_REQ.', parts: () => [Object.assign({ b: [0xA5, 0x5A, 0x01, 0x04, 118, 0x3C, 0x91], f: ['sync', 'sync', 'hdr', 'hdr', 'hdr', 'ses', 'ses'] }, { gap: 0 }), Object.assign(STOP(), { gap: 1 })] },
    { n: 'Kesik + sağlam bitişik', d: 'Yarıda kesilmiş EVENT başlığının hemen ardından sağlam STOP_REQ ve SENSOR gelir. Parser sağlam çerçeveyi yük sanar; CRC hatasında bir bayt kaydırıp kalan baytları yeniden besler ve iki sağlam çerçeveyi de kurtarır.', parts: () => [Object.assign({ b: [0xA5, 0x5A, 0x01, 0x04, 0x08], f: ['sync', 'sync', 'hdr', 'hdr', 'hdr'] }, { gap: 0 }), Object.assign(STOP(), { gap: 0 }), Object.assign(SENS(), { gap: 0 })] },
    { n: 'Yarım çerçeve + 25 ms sessizlik', d: 'EVENT çerçevesinin ilk 9 baytı gelir, hat 25 ms susar (> FRAME_IDLE_MS 20). Yarım çerçeve atılır, sonra sağlam çerçeve işlenir.', parts: () => { const e = EVT(); return [{ b: e.b.slice(0, 9), f: e.f.slice(0, 9), gap: 0 }, Object.assign(STOP(), { gap: 25 })]; } },
    { n: 'Eski oturumlu JOB', d: 'CRC doğru, fakat SESSION reset öncesinden (0x1A2B). Doğrulama sırası SESSION adımında durur: NACK STALE_SESSION.', parts: () => [Object.assign(JOB(0x1A2B), { gap: 0 })] },
  ];
  const bytesBox = $('pr-bytes');
  const fsmBox = $('pr-fsm');
  const valBox = $('pr-val');
  const cntBox = $('pr-cnt');
  const logBox = $('pr-log');
  const STATES = ['HUNT_A5', 'HUNT_5A', 'HEADER', 'PAYLOAD', 'CRC'];
  const fsmEls = {};
  STATES.forEach((s, i) => {
    if (i) { htmlEl('i', {}, fsmBox, '→'); }
    fsmEls[s] = htmlEl('span', {}, fsmBox, s);
  });
  const VAL = ['LEN ≤ 117', 'CRC', 'VER = 1', 'TYPE bilinir', 'LEN tabloda', 'SESSION', 'kuyruğa'];
  const valEls = VAL.map((v, i) => { if (i) { htmlEl('i', {}, valBox, '→'); } return htmlEl('span', {}, valBox, v); });
  const lg = $('pr-legend');
  for (const k in FCOL) { legendItem(lg, FCOL[k], FNAME[k]); }
  let S = null;
  let playing = false;
  let acc = 0;
  let cnt;
  function resetCnt() { cnt = { ok: 0, crc: 0, len: 0, junk: 0, resync: 0, refeed: 0, timeout: 0, nack: 0 }; }
  function load(sc) {
    const parts = sc.parts();
    const stream = [];
    let t = 0;
    parts.forEach(p => {
      t += p.gap || 0;
      p.b.forEach((b, i) => { stream.push({ b: b, f: p.f[i], t: t, gapBefore: i === 0 ? (p.gap || 0) : 0 }); t += 0.01; });
    });
    S = { sc: sc, stream: stream, p: 0, st: 'HUNT_A5', buf: [], crc: 0xFFFF, now: 0, last: 0, done: false };
    resetCnt();
    bytesBox.innerHTML = '';
    S.els = stream.map((x, i) => {
      if (x.gapBefore >= 20) { htmlEl('span', { style: 'border-style:dashed;color:' + COL.warn }, bytesBox, '⏸ ' + x.gapBefore + ' ms'); }
      else if (x.gapBefore > 0 && i > 0) { htmlEl('span', { style: 'border:0;background:transparent;min-width:6px;padding:0' }, bytesBox, '│'); }
      const e = htmlEl('span', { style: 'border-bottom:3px solid ' + FCOL[x.f] }, bytesBox, x.b.toString(16).toUpperCase().padStart(2, '0'));
      e.addEventListener('mousemove', ev => showTip(ev, '<div class="h">bayt ' + i + ' = 0x' + x.b.toString(16).toUpperCase().padStart(2, '0') + '</div><div class="d">' + FNAME[x.f] + ' · t = ' + fmt(x.t, 2) + ' ms</div>'));
      e.addEventListener('mouseleave', hideTip);
      return e;
    });
    logBox.innerHTML = '';
    logLine(logBox, '<b>' + sc.n + '</b>: ' + sc.d);
    valEls.forEach(v => { v.className = ''; });
    $('pr-valnote').textContent = 'FRAME_OK sonrası sırayla denetlenir; ilk başarısızlık sonucu belirler.';
    paint();
  }
  function paint() {
    STATES.forEach(s => fsmEls[s].classList.toggle('on', S.st === s));
    S.els.forEach((e, i) => {
      e.classList.toggle('cur', i === S.p && !S.done);
      e.classList.toggle('done', i < S.p);
    });
    cntBox.innerHTML = '<div>FRAME_OK</div><div>' + cnt.ok + '</div><div>crc_err / len_err</div><div>' + cnt.crc + ' / ' + cnt.len + '</div>' +
      '<div>frame_timeouts</div><div>' + cnt.timeout + '</div><div>junk (HUNT\'ta atılan)</div><div>' + cnt.junk + '</div>' +
      '<div>yeniden besleme</div><div>' + cnt.resync + ' kez, ' + cnt.refeed + ' bayt</div><div>NACK</div><div>' + cnt.nack + '</div>';
    const st = S.buf.length ? 'Çerçeve tamponu: ' + S.buf.length + ' B' : '';
    $('pr-fsm').title = st;
  }
  function resync(reason) {
    cnt.resync++;
    const idx = S.buf.slice(1).findIndex(q => S.stream[q].b === 0xA5);
    if (idx < 0) {
      logLine(logBox, '↺ ' + reason + ': tamponda başka A5 yok → HUNT_A5');
      S.st = 'HUNT_A5';
      S.buf = [];
      return;
    }
    const from = S.buf[idx + 1];
    cnt.refeed += S.p - from;
    logLine(logBox, '↺ ' + reason + ': bir bayt kaydırıldı, bayt ' + from + '\'den itibaren <b>' + (S.p - from) + ' bayt yeniden beslenir</b>');
    S.st = 'HUNT_A5';
    S.buf = [];
    S.p = from;
  }
  function validate() {
    const b = S.buf.map(q => S.stream[q].b);
    const type = b[3];
    const len = b[4];
    const ses = (b[5] << 8) | b[6];
    const seq = (b[7] << 8) | b[8];
    const T = TYPES[type];
    const res = [true, true, b[2] === 1, !!T, T && T[1] === len, type === 0x01 || ses === SESSION, true];
    let fail = res.findIndex(x => !x);
    valEls.forEach((v, i) => { v.className = (fail < 0 || i < fail) ? 'on' : ''; if (i === fail) { v.style.borderColor = COL.crit; } else { v.style.borderColor = ''; } });
    const name = T ? T[0] : '0x' + type.toString(16);
    if (fail < 0) {
      const q = type === 0x03 ? 'sensor_q' : 'cmd_q';
      $('pr-valnote').innerHTML = '<b>' + name + '</b> SEQ ' + seq + ' → xQueueSend(' + q + ', 0) başarılı → xTaskNotifyIndexed(ctrl, 1, BIT_INPUT)';
      logLine(logBox, '<span class="ok">FRAME_OK ' + name + ' (' + b.length + ' B) → doğrulama geçti → ' + q + '</span>');
    } else {
      cnt.nack++;
      const why = ['', '', 'frame_err_ver++ (NACK yok)', 'NACK UNKNOWN_TYPE', 'NACK BAD_LEN', type === 0x03 ? 'sensor_stale++ (sessizce atılır)' : 'NACK STALE_SESSION (eski izin uygulanmaz)'][fail];
      $('pr-valnote').innerHTML = '<b>' + name + '</b>: ' + VAL[fail] + ' başarısız → ' + why;
      logLine(logBox, '<span class="cr">FRAME_OK ' + name + ' fakat ' + VAL[fail] + ' başarısız → ' + why + '</span>');
    }
    const c = crc16ccitt(b.slice(2, b.length - 2));
    $('pr-crc').innerHTML = crcBase + '<div>Son çerçeve</div><div class="mono">hesap 0x' + c.toString(16).toUpperCase().padStart(4, '0') + ' = alınan 0x' + ((b[b.length - 2] << 8) | b[b.length - 1]).toString(16).toUpperCase().padStart(4, '0') + ' ✓</div>';
  }
  function feedOne() {
    if (S.done) { return; }
    if (S.p >= S.stream.length) {
      S.done = true;
      logLine(logBox, '<b>Akış bitti.</b> ' + (S.st !== 'HUNT_A5' ? 'Yarım çerçeve 20 ms sonra frame_tick ile atılır.' : 'Taşma yok, tampon sınırlı (128 B).'));
      paint();
      return;
    }
    const x = S.stream[S.p];
    S.now = Math.max(S.now, x.t);
    if (S.st !== 'HUNT_A5' && S.now - S.last > 20) {
      cnt.timeout++;
      logLine(logBox, '<span class="wr">frame_tick: ' + fmt(S.now - S.last, 1) + ' ms sessizlik > 20 ms → yarım çerçeve (' + S.buf.length + ' B) atıldı, frame_timeouts++</span>');
      S.st = 'HUNT_A5';
      S.buf = [];
    }
    S.last = S.now;
    const b = x.b;
    const i = S.p;
    S.p++;
    switch (S.st) {
      case 'HUNT_A5':
        if (b === 0xA5) { S.buf = [i]; S.st = 'HUNT_5A'; } else { cnt.junk++; }
        break;
      case 'HUNT_5A':
        if (b === 0x5A) { S.buf.push(i); S.st = 'HEADER'; S.crc = 0xFFFF; } else if (b === 0xA5) { cnt.junk++; S.buf = [i]; } else { cnt.junk += 2; S.st = 'HUNT_A5'; S.buf = []; }  // frame.c ile aynı: A5 A5 5A'da önceki A5 çöp; başka bayt A5 değil, yeniden aranmaz
        break;
      case 'HEADER':
        S.buf.push(i);
        if (S.buf.length === 5 && b > 117) {
          cnt.len++;
          logLine(logBox, '<span class="cr">ERR_LEN: LEN = ' + b + ' > 117 (kopyalamadan önce)</span>');
          valEls.forEach(v => { v.className = ''; v.style.borderColor = ''; });
          valEls[0].style.borderColor = COL.crit;
          resync('LEN hatası');
          break;
        }
        if (S.buf.length === 9) { S.st = S.stream[S.buf[4]].b === 0 ? 'CRC' : 'PAYLOAD'; }
        break;
      case 'PAYLOAD':
        S.buf.push(i);
        if (S.buf.length === 9 + S.stream[S.buf[4]].b) { S.st = 'CRC'; }
        break;
      case 'CRC': {
        S.buf.push(i);
        const len = S.stream[S.buf[4]].b;
        if (S.buf.length === 11 + len) {
          const bb = S.buf.map(q => S.stream[q].b);
          const calc = crc16ccitt(bb.slice(2, 9 + len));
          const got = (bb[9 + len] << 8) | bb[10 + len];
          if (calc !== got) {
            cnt.crc++;
            logLine(logBox, '<span class="cr">ERR_CRC: hesap 0x' + calc.toString(16).toUpperCase().padStart(4, '0') + ' ≠ alınan 0x' + got.toString(16).toUpperCase().padStart(4, '0') + '</span>');
            valEls.forEach(v => { v.className = ''; v.style.borderColor = ''; });
            valEls[0].className = 'on';
            valEls[1].style.borderColor = COL.crit;
            resync('CRC hatası');
          } else {
            cnt.ok++;
            validate();
            S.st = 'HUNT_A5';
            S.buf = [];
          }
        }
        break;
      }
      default: break;
    }
    paint();
  }
  const crcBase = (function () {
    const v = crc16ccitt('123456789'.split('').map(c => c.charCodeAt(0)));
    const e = crc16ccitt([]);
    return '<div>"123456789"</div><div class="mono">0x' + v.toString(16).toUpperCase() + (v === 0x29B1 ? ' <span class="ok">✓ (beklenen 0x29B1)</span>' : ' <span class="cr">✗</span>') + '</div>' +
      '<div>boş girdi</div><div class="mono">0x' + e.toString(16).toUpperCase() + (e === 0xFFFF ? ' <span class="ok">✓</span>' : ' <span class="cr">✗</span>') + '</div>' +
      '<div>Tanım</div><div>poly 0x1021, init 0xFFFF, yansıma yok, xorout 0; kapsam VER…PAYLOAD</div>';
  })();
  $('pr-crc').innerHTML = crcBase;
  const scBox = $('pr-scen');
  const btns = SC.map((sc, k) => button(scBox, sc.n, '', () => { SC.forEach((q, j) => btns[j].classList.toggle('on', j === k)); load(sc); playing = true; $('pr-play').textContent = '❚❚ Duraklat'; }));
  $('pr-play').addEventListener('click', () => {
    if (S.done) { load(S.sc); }
    playing = !playing;
    $('pr-play').textContent = playing ? '❚❚ Duraklat' : '▶ Oynat';
  });
  $('pr-step').addEventListener('click', () => { playing = false; $('pr-play').textContent = '▶ Oynat'; feedOne(); });
  btns[0].classList.add('on');
  load(SC[0]);
  SECTIONS.protokol = {
    tick(dt) {
      if (!playing || S.done) { return; }
      acc += dt * parseFloat($('pr-speed').value);
      while (acc >= 1) { acc -= 1; feedOne(); }
      if (S.done) { playing = false; $('pr-play').textContent = '▶ Oynat'; }
    },
  };
  return { run(k) { btns[k].click(); } };
})();

/* ===================== 7 · Watchdog ===================== */
const WDOG = (function () {
  const TK = [
    { id: 'parser', cls: 'KRİTİK', hb: 600, pr: 600, per: 20, reason: 2 },
    { id: 'ctrl', cls: 'KRİTİK', hb: 600, pr: 600, per: 10, reason: 3 },
    { id: 'tx', cls: 'KRİTİK', hb: 600, pr: 5000, per: 50, reason: 4 },
    { id: 'imu', cls: 'DEGRADE', hb: 600, pr: 600, per: 10 },
    { id: 'display', cls: 'OPSİYONEL', hb: 600, pr: 600, per: 33 },
  ];
  const REC_MS = 500;
  const MAXREC = 2;
  const REASON = ['NONE', 'STARTUP', 'HEALTH_PARSER', 'HEALTH_CTRL', 'HEALTH_TX', 'HARDFAULT', 'ASSERT', 'STACK_OVERFLOW', 'MALLOC_FAILED', 'IRQ_OFF', 'STARVATION'];
  const MODEC = { BOOT: COL.axis, SYNC: COL.r1, VALIDATE: COL.r1, READY: COL.good, SAFE: COL.warn, MAINT: COL.serious, FAULT: COL.crit };
  let S;
  let NV = { streak: 0, prev: 1, resets: 0, reason: 1 };      // yedek SRAM kaydı (sistem resetinden sağ çıkar)
  let paused = false;
  const logBox = $('wd-log');
  function L(msg, cls) { logLine(logBox, '<b>' + fmt(S.t / 1000, 2) + ' s</b> ' + (cls ? '<span class="' + cls + '">' + msg + '</span>' : msg), 200); }
  function boot(kind) {
    const old = S;
    S = {
      t: old ? old.t : 0, bootT: old ? old.t : 0, mode: 'BOOT', modeT: 0, iw: 1000, feeds: 0, firstFeed: -1, lastFeed: -1, fault: false, healthyMarked: false, stableSince: 0,
      rec: TK.map(() => ({ beat: 0, prog: 0, done: 0, st: 'NORMAL', act: 'FEED', attempts: 0, req: 0, ack: 0, t0: 0, base: 0, degraded: false })),
      inj: {}, txq: 0, txFull: 0, txLastDone: 0, rxDrops: 0, hist: old ? old.hist : [], events: old ? old.events : [], imuLost: false, dispLost: false, safeT: -1,
    };
    S.rec.forEach(r => { r.beat = S.t; r.prog = S.t; });
    if (kind === 'POR') {
      NV = { streak: 0, prev: 0, resets: 0, reason: 1 };
      S.hist = [];
      S.events = [];
      S.t = 0;
      S.bootT = 0;
      logBox.innerHTML = '';
      L('POR: güç verildi, reset kaydı başlatıldı (sihirli sayı + CRC yazıldı)');
    } else {
      NV.prev = NV.reason;
      NV.streak = kind === 'IWDG' ? NV.streak + 1 : 0;
      NV.resets++;
      L('Açılış: RCC_CSR IWDGRSTF, prev_reason = ' + NV.prev + ' (' + REASON[NV.prev] + '), streak = ' + NV.streak + ', yeni SESSION', 'wr');
    }
    NV.reason = 1;
    S.maint = NV.streak >= 3;
    if (S.maint) { L('boot_streak ≥ 3 → MAINT: hareket izni yok, yalnız HELLO / HEALTH / TRACE', 'cr'); }
  }
  function setMode(m) {
    if (S.mode !== m) { S.mode = m; S.modeT = S.t; S.events.push({ t: S.t, k: 'mode', m: m }); }
  }
  /* Task tarafı: her task döngüsünde health_pulse(work) ve toparlanma isteğine bakar. */
  function taskStep(i, now) {
    const T = TK[i];
    const R = S.rec[i];
    const since = now - S.bootT;
    if (since < 250) { return; }
    if ((now - S.bootT) % T.per >= 10) { return; }
    const inj = S.inj;
    if (R.req !== R.ack) {
      const noack = inj.noack === T.id;
      if (!noack) {
        if (T.id === 'ctrl') { inj.ctrlHang = 0; S.txq = 0; setMode('SAFE'); S.safeT = now; S.syncReq = now; L('ctrl toparlanır: enjeksiyon temizlendi, kuyruklar boşaltıldı, SAFE + SYNC_REQ(RECOVERY), ack = req', 'ok'); }
        if (T.id === 'parser') { inj.parserHang = 0; S.rxDrops += 1430; L('parser toparlanır: FSM sıfır, xStreamBufferReset (1430 B rx_drops), ack = req', 'ok'); }
        if (T.id === 'tx') { inj.txStall = 0; L('tx toparlanır: HAL_UART_AbortTransmit, DMA yeniden kuruldu, ack = req', 'ok'); }
        if (T.id === 'imu') { L('imu toparlanır: SPI abort + Imu_Init' + (inj.imuOffUntil > now ? ' → WHO_AM_I yok (sensör kopuk), blok gelmiyor' : ''), inj.imuOffUntil > now ? 'wr' : 'ok'); }
        if (T.id === 'display') { inj.dispHang = 0; L('display toparlanır: DMA2D abort, BG yeniden kopyalandı, ack = req', 'ok'); }
        R.ack = R.req;
      }
    }
    let work = 1;
    if (T.id === 'ctrl' && inj.ctrlHang > now) { work = 0; }
    if (T.id === 'parser' && inj.parserHang > now) { work = 0; }
    if (T.id === 'tx' && inj.txStall > now) { work = 0; }
    if (T.id === 'imu' && inj.imuOffUntil > now) { work = 0; }
    if (T.id === 'display' && inj.dispHang > now) { work = 0; }
    R.beat = now;
    if (work) { R.prog = now; R.done++; if (T.id === 'tx') { S.txLastDone = now; S.txq = Math.max(0, S.txq - 8); } }
  }
  /* Saf politika (09_Watchdog 7.4) */
  function healthStep(i, now) {
    const T = TK[i];
    const R = S.rec[i];
    if (R.degraded) { return 'FEED'; }
    const hb = now - R.beat;
    const pr = now - R.prog;
    if (R.st === 'FAULT') { return 'STOP'; }
    if (R.st === 'RECOVERING') {
      if (R.ack === R.req && R.done !== R.base && pr <= T.pr && hb <= T.hb) { R.st = 'NORMAL'; return 'FEED'; }
      if (now - R.t0 >= REC_MS) { R.st = 'FAULT'; return 'STOP'; }
      return 'WAIT';
    }
    if (hb <= T.hb && pr <= T.pr) { return 'FEED'; }
    if (R.attempts >= MAXREC) { R.st = 'FAULT'; return 'STOP'; }
    R.attempts++;
    R.st = 'RECOVERING';
    R.t0 = now;
    R.base = R.done;
    return 'REQUEST';
  }
  function supervisor(now) {
    const acts = TK.map((T, i) => healthStep(i, now));
    let feed = true;
    let faultTask = -1;
    acts.forEach((a, i) => {
      const T = TK[i];
      const R = S.rec[i];
      if (a !== R.act) {
        if (a === 'REQUEST') { R.req++; S.events.push({ t: now, k: 'req', i: i }); L(T.id + ': yaş sınırı aşıldı → REQUEST (#' + R.attempts + '), RecoveryChannel.req++' + (T.cls === 'KRİTİK' ? ', besleme durdu' : ', besleme sürer (' + T.cls + ')'), 'wr'); }
        if (a === 'FEED' && (R.act === 'WAIT' || R.act === 'REQUEST')) { S.events.push({ t: now, k: 'ok', i: i }); L(T.id + ': onay + yeni iş görüldü → NORMAL', 'ok'); }
        if (a === 'STOP') { S.events.push({ t: now, k: 'stop', i: i }); L(T.id + ': pencere (500 ms) doldu ya da bütçe bitti → STOP', 'cr'); }
      }
      R.act = a;
      if (T.cls === 'KRİTİK') {
        if (a === 'STOP') { feed = false; if (faultTask < 0) { faultTask = i; } } else if (a !== 'FEED') { feed = false; }
      } else if (a === 'STOP' && !R.degraded) {
        R.degraded = true;
        if (T.id === 'imu') { S.imuLost = true; L('imu_lost = 1 (kilitli): deprem algılama kapalı, seviye L0; sistem sürer', 'wr'); }
        if (T.id === 'display') { S.dispLost = true; L('display_lost = 1: PC aynası sürer', 'wr'); }
      }
    });
    if (feed && !S.fault) {
      S.iw = 1000;
      S.feeds++;
      S.lastFeed = now;
      S.events.push({ t: now, k: 'feed' });
      if (S.firstFeed < 0) { S.firstFeed = now - S.bootT; L('İlk FEED: açılıştan ' + S.firstFeed + ' ms (hedef ≤ 500)'); }
      if (!S.stable) { S.stable = true; S.stableSince = now; }
      if (!S.maint && !S.healthyMarked && now - S.stableSince >= 30000) { S.healthyMarked = true; NV.streak = 0; NV.reason = 0; L('30 s sağlıklı → boot_mark_healthy: streak = 0, reason = NONE', 'ok'); }
    } else {
      S.stable = false;
    }
    if (faultTask >= 0 && !S.fault) {
      S.fault = true;
      NV.reason = TK[faultTask].reason;
      setMode('FAULT');
      L('FAULT (kilitli): watchdog_note(' + REASON[NV.reason] + '), STOP(ALL, FAULT) denemesi, besleme yok → IWDG reseti bekleniyor', 'cr');
    }
  }
  /* ctrl'ün mod kararları (A-14 ve toparlanma sonrası senkron) */
  function ctrlMode(now) {
    const since = now - S.bootT;
    if (S.fault) { return; }
    if (S.mode === 'BOOT' && since > 400) { setMode(S.maint ? 'MAINT' : 'SYNC'); return; }
    if (S.mode === 'SYNC' && now - S.modeT > 250) { setMode('VALIDATE'); return; }
    if (S.mode === 'VALIDATE' && now - S.modeT > 150) { setMode('READY'); return; }
    const txStuck = S.inj.txStall > now && now - S.txLastDone > 300;
    if (S.mode === 'READY' && txStuck) { setMode('SAFE'); S.safeT = now; L('ctrl: TX tamamlanması > 300 ms önce ve kuyrukta öğe var → SAFE (link_degraded), yeni GRANT yok', 'wr'); return; }
    if (S.mode === 'SAFE' && !(S.inj.txStall > now) && !(S.inj.ctrlHang > now) && now - S.safeT > 500 && now - S.txLastDone < 100) {
      setMode('SYNC');
      L('ctrl: TX ilerliyor, SAFE > 500 ms → SYNC_REQ(' + (S.syncReq ? 'RECOVERY' : 'LINK') + ') → VALIDATE → READY');
      S.syncReq = 0;
    }
  }
  function step(dt) {
    S.t += dt;
    const now = S.t;
    if (S.inj.txStall > now) {
      S.txq = Math.min(32, S.txq + 0.15);            // ~15 kontrol mesajı/s birikir
      if (S.txq >= 32) { S.txFull += 0.15; }         // dolu kuyruğa yazma reddi sayılır
    }
    for (let i = 0; i < TK.length; i++) {
      if (S.mode === 'FAULT' && TK[i].cls === 'KRİTİK' && i === (NV.reason - 2)) { continue; }
      taskStep(i, now);
    }
    if ((now - S.bootT) % 100 === 0 && now - S.bootT >= 300) { supervisor(now); }
    ctrlMode(now);
    const f = parseFloat($('wd-lsi').value) * 1000 / 64;
    S.iw -= f * dt / 1000;
    if (S.iw <= 0) {
      S.iw = 0;
      S.events.push({ t: now, k: 'reset' });
      L('IWDG sayacı 0 → donanım reseti (son FEED\'den ' + fmt((now - S.lastFeed) / 1000, 2) + ' s sonra)', 'cr');
      boot('IWDG');
      return;
    }
    if (now % 50 === 0) { S.hist.push({ t: now, iw: S.iw, mode: S.mode }); }
    while (S.hist.length && S.hist[0].t < now - 8000) { S.hist.shift(); }
    if (now % 500 === 0) {
      const modes = S.events.filter(e => e.k === 'mode').slice(-20);
      S.events = S.events.filter(e => e.k !== 'mode' && e.t >= now - 8000);
      S.events = modes.concat(S.events).sort((a, b) => a.t - b.t);
    }
  }
  const barsBox = $('wd-bars');
  function meter(v, lim) {
    const max = lim * 1.5;
    const w = Math.min(100, v / max * 100);
    const c = v > lim ? COL.crit : (v > lim * 0.5 ? COL.warn : COL.good);
    return '<div class="meter"><i style="width:' + w + '%;background:' + c + '"></i><u style="left:' + (lim / max * 100) + '%"></u><b>' + Math.round(v) + ' ms</b></div>';
  }
  function render() {
    const now = S.t;
    let h = '<div class="hd">Task (sınıf)</div><div class="hd">Heartbeat yaşı (sınır çizgisi)</div><div class="hd">İlerleme yaşı</div><div class="hd">Karar</div><div class="hd">Toparlanma</div>';
    TK.forEach((T, i) => {
      const R = S.rec[i];
      const a = R.degraded ? 'DEGRADED' : R.act;
      const c = a === 'FEED' ? COL.good : (a === 'STOP' || a === 'DEGRADED' ? COL.crit : COL.warn);
      h += '<div><b>' + T.id + '</b><br><span class="src">' + T.cls + '</span></div>' + meter(now - R.beat, T.hb) + meter(now - R.prog, T.pr) +
        '<div><span class="badge" style="border-color:' + c + '">' + a + '</span></div><div class="mono">' + R.attempts + '/' + MAXREC + (R.req !== R.ack ? ' ⏳' : '') + '</div>';
    });
    barsBox.innerHTML = h;
    const lsi = parseFloat($('wd-lsi').value);
    const left = S.iw / (lsi * 1000 / 64) * 1000;
    $('wd-iw').style.width = (S.iw / 10) + '%';
    $('wd-iw').style.background = S.iw < 300 ? COL.crit : (S.iw < 700 ? COL.warn : COL.r1);
    $('wd-iwt').textContent = Math.round(S.iw) + ' / 1000 · resete ' + fmt(left / 1000, 2) + ' s';
    $('wd-state').innerHTML = '<div>Mod</div><div><span class="badge" style="border-color:' + MODEC[S.mode] + '">' + S.mode + '</span></div>' +
      '<div>Son FEED</div><div>' + (S.lastFeed >= 0 ? Math.round(now - S.lastFeed) + ' ms önce' : '—') + '</div>' +
      '<div>Açılış → ilk FEED</div><div>' + (S.firstFeed >= 0 ? S.firstFeed + ' ms (≤ 500)' : '—') + '</div>' +
      '<div>tx_ctrl_q / tx_ctrl_full</div><div>' + Math.round(S.txq) + ' / 32 · ' + Math.floor(S.txFull) + '</div>' +
      '<div>Bayraklar</div><div>' + (S.imuLost ? '<span class="wr">imu_lost</span> ' : '') + (S.dispLost ? '<span class="wr">display_lost</span> ' : '') + (!S.imuLost && !S.dispLost ? '—' : '') + '</div>' +
      '<div>rx_drops</div><div>' + S.rxDrops + '</div>';
    $('wd-rr').innerHTML = '<div>magic / CRC</div><div class="mono">0x57444737 ✓ / ✓</div><div>prev_reason</div><div>' + NV.prev + ' ' + REASON[NV.prev] + '</div>' +
      '<div>reason (şu an)</div><div>' + NV.reason + ' ' + REASON[NV.reason] + '</div><div>boot_streak</div><div>' + NV.streak + (S.maint ? ' → MAINT' : '') + '</div><div>reset sayısı</div><div>' + NV.resets + '</div>';
    drawTl();
  }
  const TW = 1240;
  const TH = 170;
  const cv = $('wd-tl');
  let ctx = setupCanvas(cv, TW, TH);
  let hoverX = -1;
  const X0 = 70;
  const X1 = TW - 10;
  function drawTl() {
    const now = S.t;
    const t0 = now - 8000;
    const tx = t => X0 + (t - t0) / 8000 * (X1 - X0);
    ctx.clearRect(0, 0, TW, TH);
    ctx.fillStyle = COL.plane;
    ctx.fillRect(0, 0, TW, TH);
    ctx.font = '11px system-ui';
    ctx.fillStyle = COL.dim;
    ctx.textAlign = 'right';
    ctx.fillText('Mod', X0 - 8, 22);
    ctx.fillText('FEED', X0 - 8, 52);
    ctx.fillText('IWDG', X0 - 8, 96);
    ctx.fillText('Olay', X0 - 8, 146);
    ctx.textAlign = 'center';
    for (let s = Math.ceil(t0 / 1000) * 1000; s <= now; s += 1000) {
      const x = tx(s);
      ctx.strokeStyle = COL.grid;
      ctx.beginPath(); ctx.moveTo(x + 0.5, 6); ctx.lineTo(x + 0.5, TH - 16); ctx.stroke();
      ctx.fillStyle = COL.dim;
      ctx.fillText(fmt(s / 1000, 0) + ' s', x, TH - 3);
    }
    let curMode = null;
    let segStart = t0;
    const modeEv = S.events.filter(e => e.k === 'mode');
    const before = modeEv.filter(e => e.t <= t0);
    curMode = before.length ? before[before.length - 1].m : (S.hist[0] ? S.hist[0].mode : S.mode);
    const segs = [];
    modeEv.filter(e => e.t > t0).forEach(e => { segs.push([segStart, e.t, curMode]); segStart = e.t; curMode = e.m; });
    segs.push([segStart, now, curMode]);
    segs.forEach(sg => {
      const x = tx(sg[0]);
      const w = Math.max(1, tx(sg[1]) - x - 2);
      ctx.fillStyle = MODEC[sg[2]] || COL.axis;
      ctx.globalAlpha = 0.85;
      ctx.fillRect(x, 10, w, 18);
      ctx.globalAlpha = 1;
      if (w > 50) { ctx.fillStyle = COL.plane; ctx.font = 'bold 11px system-ui'; ctx.textAlign = 'left'; ctx.fillText(sg[2], x + 5, 23); }
    });
    ctx.strokeStyle = COL.text;
    ctx.lineWidth = 1.5;
    S.events.filter(e => e.k === 'feed' && e.t > t0).forEach(e => { const x = tx(e.t); ctx.beginPath(); ctx.moveTo(x, 42); ctx.lineTo(x, 60); ctx.stroke(); });
    ctx.strokeStyle = COL.grid;
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(X0, 120.5); ctx.lineTo(X1, 120.5); ctx.stroke();
    ctx.strokeStyle = COL.r1;
    ctx.lineWidth = 2;
    ctx.beginPath();
    S.hist.forEach((p, i) => { const x = tx(p.t); const y = 120 - p.iw / 1000 * 46; if (i) { ctx.lineTo(x, y); } else { ctx.moveTo(x, y); } });
    ctx.stroke();
    S.events.filter(e => e.t > t0 && e.k !== 'feed' && e.k !== 'mode').forEach(e => {
      const x = tx(e.t);
      if (e.k === 'reset') {
        ctx.strokeStyle = COL.crit; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(x, 6); ctx.lineTo(x, TH - 16); ctx.stroke();
        ctx.fillStyle = COL.crit; ctx.font = 'bold 11px system-ui'; ctx.textAlign = 'left'; ctx.fillText('RESET', x + 4, 140);
        return;
      }
      ctx.fillStyle = e.k === 'req' ? COL.warn : (e.k === 'ok' ? COL.good : COL.crit);
      ctx.beginPath(); ctx.moveTo(x, 134); ctx.lineTo(x - 5, 144); ctx.lineTo(x + 5, 144); ctx.closePath(); ctx.fill();
      ctx.fillStyle = COL.text; ctx.font = '10px system-ui'; ctx.textAlign = 'center';
      ctx.fillText(TK[e.i].id, x, 156);
    });
    if (hoverX >= X0) {
      ctx.strokeStyle = COL.text; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(hoverX + 0.5, 6); ctx.lineTo(hoverX + 0.5, TH - 16); ctx.stroke();
    }
  }
  cv.addEventListener('mousemove', ev => {
    const p = canvasPos(cv, ev, TW, TH);
    if (p.x < X0) { hoverX = -1; hideTip(); return; }
    hoverX = p.x;
    const t = S.t - 8000 + (p.x - X0) / (X1 - X0) * 8000;
    let best = null;
    S.hist.forEach(q => { if (!best || Math.abs(q.t - t) < Math.abs(best.t - t)) { best = q; } });
    const evs = S.events.filter(e => Math.abs(e.t - t) < 60 && e.k !== 'feed');
    if (best) {
      showTip(ev, '<div class="h">t = ' + fmt(best.t / 1000, 2) + ' s</div><div>Mod: ' + best.mode + '</div><div>IWDG sayacı: ' + Math.round(best.iw) + ' / 1000</div>' +
        evs.map(e => '<div class="d">' + (e.k === 'mode' ? 'mod → ' + e.m : (e.k === 'reset' ? 'IWDG RESET' : TK[e.i].id + ' ' + { req: 'REQUEST', ok: 'NORMAL', stop: 'STOP' }[e.k])) + '</div>').join(''));
    }
  });
  cv.addEventListener('mouseleave', () => { hoverX = -1; hideTip(); });
  const lg = $('wd-legend');
  ['READY', 'SAFE', 'SYNC', 'MAINT', 'FAULT', 'BOOT'].forEach(m => legendItem(lg, MODEC[m], m));
  legendItem(lg, COL.text, 'FEED', 'line');
  legendItem(lg, COL.r1, 'IWDG sayacı (1000 → 0)', 'line');
  legendItem(lg, COL.warn, '▲ REQUEST');
  legendItem(lg, COL.good, '▲ toparlandı');
  legendItem(lg, COL.crit, '▲ STOP / RESET');
  const INJ = [
    ['CTRL_HANG 5000', '', () => { S.inj.ctrlHang = S.t + 5000; L('INJECT CTRL_HANG 5000: ctrl yalnız heartbeat atar (sahte heartbeat)', 'wr'); }],
    ['RECOVERY_NOACK ctrl + CTRL_HANG', 'crit', () => { S.inj.noack = 'ctrl'; S.inj.ctrlHang = S.t + 60000; L('INJECT RECOVERY_NOACK ctrl + CTRL_HANG: ctrl toparlanma isteğini onaylamayacak', 'cr'); }],
    ['TX_STALL 3000', 'warn', () => { S.inj.txStall = S.t + 3000; L('INJECT TX_STALL 3000: ACK gönderildi, tx DMA başlatmayı durdurdu', 'wr'); }],
    ['PARSER_HANG 2000', '', () => { S.inj.parserHang = S.t + 2000; L('INJECT PARSER_HANG 2000: parser okumayı durdurdu', 'wr'); }],
    ['IMU_OFF 10000', '', () => { S.inj.imuOffUntil = S.t + 10000; L('INJECT IMU_OFF 10000: DRDY gelmiyor', 'wr'); }],
    ['DISPLAY_HANG 3000', '', () => { S.inj.dispHang = S.t + 3000; L('INJECT DISPLAY_HANG 3000', 'wr'); }],
  ];
  const injBox = $('wd-inj');
  const injBtns = INJ.map(x => button(injBox, x[0], x[1], () => { if (S.mode !== 'READY') { L('Enjeksiyon yalnız READY iken (şu an ' + S.mode + ')'); return; } x[2](); }));
  $('wd-pause').addEventListener('click', () => { paused = !paused; $('wd-pause').textContent = paused ? '▶ Devam' : '❚❚ Duraklat'; });
  $('wd-por').addEventListener('click', () => { S = null; boot('POR'); });
  $('wd-mclr').addEventListener('click', () => {
    if (S.mode !== 'MAINT') { L('MAINT_CLEAR yalnız MAINT modunda kabul edilir (NACK BAD_STATE)'); return; }
    NV.streak = 0;
    NV.reason = 1;
    S.maint = false;
    setMode('BOOT');
    S.bootT = S.t;
    L('MAINT_CLEAR (magic 0x4D43): streak = 0 → BOOT', 'ok');
  });
  S = null;
  boot('POR');
  let acc = 0;
  SECTIONS.watchdog = {
    enter() { ctx = setupCanvas(cv, TW, TH); },
    tick(dt) {
      if (!paused) {
        acc += dt * 1000 * parseFloat($('wd-speed').value);
        while (acc >= 10) { acc -= 10; step(10); }
      }
      render();
    },
  };
  return { inject(k) { showSection('watchdog'); if (S.mode !== 'READY') { boot('POR'); for (let i = 0; i < 120; i++) { step(10); } } INJ[k][2](); } };
})();

/* ===================== 8 · IMU / Deprem ===================== */
(function () {
  const FS = 1000;
  const A0 = 0.01;
  const AFULL = 4.0;
  const Mof = P => clamp(7 * Math.log10(1 + P / A0) / Math.log10(1 + AFULL / A0), 0, 7);
  const Pof = M => A0 * (Math.pow(10, M / 7 * Math.log10(1 + AFULL / A0)) - 1);
  const aDC = (1 / (2 * Math.PI * 0.3)) / ((1 / (2 * Math.PI * 0.3)) + 1 / FS);
  const K = Math.tan(Math.PI * 20 / FS);
  const nrm = 1 / (1 + Math.SQRT2 * K + K * K);
  const b0 = K * K * nrm;
  const b1 = 2 * b0;
  const b2 = b0;
  const a1 = 2 * (K * K - 1) * nrm;
  const a2 = (1 - Math.SQRT2 * K + K * K) * nrm;
  const rng = mulberry32(99);
  let st;
  function reset() {
    st = {
      t: 0, ph: [rng() * 6.28, rng() * 6.28, rng() * 6.28], dc: [0, 0, 0].map(() => ({ x1: 0, y1: 0 })), lp: [0, 0, 0].map(() => ({ x1: 0, x2: 0, y1: 0, y2: 0 })),
      sig: [], bucketPk: 0, n: 0, buckets: [], level: 0, lastEv: '—', onsets: 0, sta: 0, lta: 0.003, armed: true, tap: -1, syn: -1, events: [],
    };
  }
  reset();
  let paused = false;
  function ampNow(t) {
    if (st.syn >= 0) {
      const u = (t - st.syn) / 12;
      if (u > 1) { st.syn = -1; return 0; }
      const M = u < 1 / 3 ? 6.5 * u * 3 : (u < 2 / 3 ? 6.5 : 6.5 * (1 - u) * 3);
      return { A: M > 0.3 ? Pof(M) * 0.95 : 0, M: M };
    }
    return { A: Math.pow(10, parseFloat($('im-a').value)) };
  }
  function sample() {
    const t = st.t;
    const f = parseFloat($('im-f').value);
    const am = ampNow(t);
    const A = am.A || 0;
    const raw = [0, 1, 2].map(k => A * Math.sin(2 * Math.PI * f * t + st.ph[k]) * (k === 2 ? 0.6 : 1) / 1.3 + (rng() - 0.5) * 0.006);
    if (st.tap >= 0) {
      const u = (t - st.tap) * 1000;
      if (u < 6) { raw[2] += 3.0 * Math.sin(Math.PI * u / 6); }
      if (u > 40) { st.tap = -1; }
    }
    let m2 = 0;
    for (let k = 0; k < 3; k++) {
      const d = st.dc[k];
      const y = aDC * (d.y1 + raw[k] - d.x1);
      d.x1 = raw[k];
      d.y1 = y;
      const l = st.lp[k];
      const z = b0 * y + b1 * l.x1 + b2 * l.x2 - a1 * l.y1 - a2 * l.y2;
      l.x2 = l.x1; l.x1 = y; l.y2 = l.y1; l.y1 = z;
      m2 += z * z;
    }
    const mag = Math.sqrt(m2);
    st.sig.push(mag);
    if (st.sig.length > 10000) { st.sig.shift(); }
    st.bucketPk = Math.max(st.bucketPk, mag);
    st.sta += (mag - st.sta) / 500;
    st.lta += (mag - st.lta) / 10000;
    if (st.level === 0 && st.armed && st.sta / Math.max(st.lta, 1e-4) >= 3 && st.sta >= 0.03) {
      st.armed = false;
      st.onsets++;
      st.lastEv = 'ONSET (STA/LTA ' + fmt(st.sta / st.lta, 1) + ')';
      st.events.push({ t: t, txt: 'ONSET' });
    }
    if (st.sta / Math.max(st.lta, 1e-4) < 1.5 && st.level === 0) { st.armed = true; }
    st.n++;
    if (st.n % 100 === 0) {
      const M = am.M !== undefined ? am.M : Mof(st.bucketPk);
      st.buckets.push({ t: t, P: st.bucketPk, M: M, src: am.M !== undefined ? 'INJECT' : 'IMU' });
      if (st.buckets.length > 100) { st.buckets.shift(); }
      st.bucketPk = 0;
      levelStep();
    }
    st.t += 1 / FS;
  }
  function levelStep() {
    const B = st.buckets;
    const last = k => B.length >= k && B.slice(-k).map(b => b.M);
    const L0 = st.level;
    if (L0 === 0 && last(3) && last(3).every(x => x >= 3.5)) { st.level = 1; st.lastEv = 'LEVEL_UP L1'; }
    else if (L0 === 1 && last(3) && last(3).every(x => x >= 5.5)) { st.level = 2; st.lastEv = 'LEVEL_UP L2'; }
    else if (L0 === 2 && last(10) && last(10).every(x => x < 4.5)) { st.level = 1; st.lastEv = 'LEVEL_DOWN L1'; }
    else if (L0 === 1 && last(20) && last(20).every(x => x < 2.5)) { st.level = 0; st.lastEv = 'END'; }
    if (st.level !== L0) { st.events.push({ t: st.t, txt: st.lastEv }); }
    B[B.length - 1].L = st.level;
  }
  const W1 = 1240;
  const H1 = 190;
  const H2 = 210;
  const cvS = $('im-sig');
  const cvM = $('im-m');
  const cvC = $('im-curve');
  let cS = setupCanvas(cvS, W1, H1);
  let cM = setupCanvas(cvM, W1, H2);
  let cC = setupCanvas(cvC, 720, 420);
  const X0 = 60;
  const X1 = W1 - 12;
  let hovS = -1;
  let hovM = -1;
  let hovC = null;
  function drawSig() {
    const c = cS;
    c.clearRect(0, 0, W1, H1);
    c.fillStyle = COL.plane;
    c.fillRect(0, 0, W1, H1);
    const n = st.sig.length;
    let mx = 0.05;
    for (let i = 0; i < n; i++) { if (st.sig[i] > mx) { mx = st.sig[i]; } }
    st.buckets.forEach(b => { if (b.P > mx) { mx = b.P; } });
    const nice = [0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10];
    const top = nice.find(v => v >= mx * 1.1) || 10;
    const Y0 = 12;
    const Yb = H1 - 24;
    const ty = v => Yb - v / top * (Yb - Y0);
    c.font = '11px system-ui';
    c.textAlign = 'right';
    for (let k = 0; k <= 4; k++) {
      const v = top * k / 4;
      const y = ty(v);
      c.strokeStyle = COL.grid;
      c.beginPath(); c.moveTo(X0, y + 0.5); c.lineTo(X1, y + 0.5); c.stroke();
      c.fillStyle = COL.dim;
      c.fillText(fmt(v, v < 1 ? 2 : 1) + ' g', X0 - 6, y + 4);
    }
    c.textAlign = 'center';
    for (let s = 0; s <= 10; s += 2) { c.fillText('−' + (10 - s) + ' s', X0 + s / 10 * (X1 - X0), H1 - 6); }
    const pxN = X1 - X0;
    const per = 10000 / pxN;
    c.strokeStyle = COL.r1;
    c.lineWidth = 1;
    c.beginPath();
    for (let px = 0; px < pxN; px++) {
      const a = Math.floor(n - 10000 + px * per);
      const b = Math.floor(n - 10000 + (px + 1) * per);
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = Math.max(0, a); i < Math.min(n, b); i++) { const v = st.sig[i]; if (v < lo) { lo = v; } if (v > hi) { hi = v; } }
      if (hi < 0) { continue; }
      c.moveTo(X0 + px + 0.5, ty(lo));
      c.lineTo(X0 + px + 0.5, ty(hi) - 0.5);
    }
    c.stroke();
    const nb = st.buckets.length;
    c.strokeStyle = COL.r2;
    c.lineWidth = 2;
    c.beginPath();
    st.buckets.forEach((b, i) => {
      const xa = X1 - (nb - i) * (pxN / 100);
      const y = ty(b.P);
      if (i) { c.lineTo(xa, y); } else { c.moveTo(xa, y); }
      c.lineTo(xa + pxN / 100, y);
    });
    c.stroke();
    if (hovS >= 0) {
      c.strokeStyle = COL.text; c.lineWidth = 1;
      c.beginPath(); c.moveTo(hovS + 0.5, Y0); c.lineTo(hovS + 0.5, Yb); c.stroke();
    }
  }
  function drawM() {
    const c = cM;
    c.clearRect(0, 0, W1, H2);
    c.fillStyle = COL.plane;
    c.fillRect(0, 0, W1, H2);
    const Y0 = 10;
    const Yb = 160;
    const ty = m => Yb - m / 7 * (Yb - Y0);
    c.font = '11px system-ui';
    c.textAlign = 'right';
    for (let m = 0; m <= 7; m++) {
      c.strokeStyle = COL.grid;
      c.beginPath(); c.moveTo(X0, ty(m) + 0.5); c.lineTo(X1, ty(m) + 0.5); c.stroke();
      c.fillStyle = COL.dim;
      c.fillText('M ' + m, X0 - 6, ty(m) + 4);
    }
    const pxN = X1 - X0;
    const bw = pxN / 100;
    const nb = st.buckets.length;
    st.buckets.forEach((b, i) => {
      const x = X1 - (nb - i) * bw;
      c.fillStyle = COL.r1;
      const y = ty(b.M);
      const h = Yb - y;
      c.fillRect(x + 1, y, Math.max(1, bw - 2), h);
      const L = b.L || 0;
      c.fillStyle = L === 2 ? COL.crit : (L === 1 ? COL.warn : COL.axis);
      c.fillRect(x, 170, bw, 14);
    });
    [[3.5, 'L1 3,5', []], [5.5, 'L2 5,5', []], [2.5, 'END < 2,5', [4, 4]], [4.5, 'L2→L1 < 4,5', [4, 4]]].forEach(q => {
      c.strokeStyle = COL.text;
      c.globalAlpha = 0.7;
      c.setLineDash(q[2]);
      c.beginPath(); c.moveTo(X0, ty(q[0]) + 0.5); c.lineTo(X1, ty(q[0]) + 0.5); c.stroke();
      c.setLineDash([]);
      c.globalAlpha = 1;
      c.fillStyle = COL.text;
      c.textAlign = 'left';
      c.fillText(q[1], X0 + 4, ty(q[0]) - 3);
    });
    c.fillStyle = COL.dim;
    c.textAlign = 'right';
    c.fillText('seviye', X0 - 6, 181);
    c.textAlign = 'center';
    for (let s = 0; s <= 10; s += 2) { c.fillText('−' + (10 - s) + ' s', X0 + s / 10 * pxN, H2 - 8); }
    if (hovM >= 0) {
      c.strokeStyle = COL.text;
      c.strokeRect(X1 - (nb - hovM) * bw, Y0, bw, 174);
    }
  }
  const CX0 = 70;
  const CX1 = 700;
  const CY0 = 20;
  const CY1 = 370;
  const lx = P => CX0 + (Math.log10(P) + 3) / 4 * (CX1 - CX0);
  const ly = M => CY1 - M / 7 * (CY1 - CY0);
  function drawCurve() {
    const c = cC;
    c.clearRect(0, 0, 720, 420);
    c.fillStyle = COL.plane;
    c.fillRect(0, 0, 720, 420);
    c.font = '12px system-ui';
    for (let e = -3; e <= 1; e++) {
      const x = lx(Math.pow(10, e));
      c.strokeStyle = COL.grid;
      c.beginPath(); c.moveTo(x + 0.5, CY0); c.lineTo(x + 0.5, CY1); c.stroke();
      c.fillStyle = COL.dim;
      c.textAlign = 'center';
      c.fillText(['0,001', '0,01', '0,1', '1', '10'][e + 3] + ' g', x, CY1 + 18);
    }
    for (let m = 0; m <= 7; m++) {
      c.strokeStyle = COL.grid;
      c.beginPath(); c.moveTo(CX0, ly(m) + 0.5); c.lineTo(CX1, ly(m) + 0.5); c.stroke();
      c.fillStyle = COL.dim;
      c.textAlign = 'right';
      c.fillText(String(m), CX0 - 8, ly(m) + 4);
    }
    c.textAlign = 'center';
    c.fillText('tepe ivme P (log)', (CX0 + CX1) / 2, 410);
    c.strokeStyle = COL.r1;
    c.lineWidth = 2;
    c.beginPath();
    for (let i = 0; i <= 200; i++) {
      const P = Math.pow(10, -3 + 4 * i / 200);
      const x = lx(P);
      const y = ly(Mof(P));
      if (i) { c.lineTo(x, y); } else { c.moveTo(x, y); }
    }
    c.stroke();
    [[0.19, 3.5, 'L1'], [1.1, 5.5, 'L2'], [4, 7, 'A_FULL']].forEach(q => {
      c.fillStyle = COL.text;
      c.beginPath(); c.arc(lx(q[0]), ly(Mof(q[0])), 4, 0, 7); c.fill();
      const full = q[2] === 'A_FULL';
      c.textAlign = full ? 'right' : 'left';    // A_FULL sağ kenarda: yazı noktanın soluna
      c.fillText(q[2] + ' (' + fmt(q[0], 2) + ' g → M ' + fmt(Mof(q[0]), 1) + ')', lx(q[0]) + (full ? -8 : 8), ly(Mof(q[0])) + (full ? 14 : 4));
    });
    const Mv = visM();
    const Pv = Pof(Mv);
    if (Pv > 0.001) {
      c.strokeStyle = COL.warn;
      c.lineWidth = 2;
      c.beginPath(); c.arc(lx(Pv), ly(Mv), 7, 0, 7); c.stroke();
    }
    if (hovC) {
      c.strokeStyle = COL.text; c.lineWidth = 1;
      c.beginPath(); c.moveTo(hovC.x + 0.5, CY0); c.lineTo(hovC.x + 0.5, CY1); c.stroke();
    }
  }
  function visM() {
    const B = st.buckets.slice(-10);
    return B.length ? Math.max.apply(null, B.map(b => b.M)) : 0;
  }
  function readout() {
    const Mv = visM();
    $('im-read').innerHTML = '<div>M (1 s tepe)</div><div><b style="font-size:20px">' + fmt(Mv, 1) + '</b></div>' +
      '<div>PGA</div><div>' + Math.round(Pof(Mv) * 1000) + ' mg</div>' +
      '<div>Seviye</div><div><span class="badge" style="border-color:' + [COL.axis, COL.warn, COL.crit][st.level] + '">L' + st.level + '</span> ' + ['hız 100 %', 'SPEED 60 %', 'SPEED 30 % + Z1/Z2 kapalı'][st.level] + '</div>' +
      '<div>Son olay</div><div>' + st.lastEv + '</div><div>ONSET sayısı</div><div>' + st.onsets + '</div>' +
      '<div>Kaynak</div><div>' + (st.syn >= 0 ? 'INJECT QUAKE (src = INJECT)' : 'IMU ölçümü') + '</div>';
    $('im-av').textContent = fmt(Math.pow(10, parseFloat($('im-a').value)), 3) + ' g';
    $('im-fv').textContent = fmt(parseFloat($('im-f').value), 1) + ' Hz';
  }
  const lg = $('im-legend');
  legendItem(lg, COL.r1, '|a| süzülmüş (1 kHz, min–maks zarf)', 'line');
  legendItem(lg, COL.r2, '100 ms kova tepesi P', 'line');
  legendItem(lg, COL.r1, 'kova M (çubuk)');
  legendItem(lg, COL.warn, 'L1 bandı');
  legendItem(lg, COL.crit, 'L2 bandı');
  cvS.addEventListener('mousemove', ev => {
    const p = canvasPos(cvS, ev, W1, H1);
    if (p.x < X0 || p.x > X1) { hovS = -1; hideTip(); return; }
    hovS = p.x;
    const back = (X1 - p.x) / (X1 - X0) * 10;
    const i = st.sig.length - 1 - Math.round(back * 1000);
    const bi = st.buckets.length - 1 - Math.floor(back * 10);
    const b = st.buckets[bi];
    showTip(ev, '<div class="h">−' + fmt(back, 2) + ' s</div>' + (i >= 0 ? '<div>|a| = ' + fmt(st.sig[i], 3) + ' g</div>' : '') + (b ? '<div>Kova tepesi P = ' + fmt(b.P, 3) + ' g → M ' + fmt(b.M, 2) + '</div>' : ''));
  });
  cvS.addEventListener('mouseleave', () => { hovS = -1; hideTip(); });
  cvM.addEventListener('mousemove', ev => {
    const p = canvasPos(cvM, ev, W1, H2);
    const nb = st.buckets.length;
    const k = nb - 1 - Math.floor((X1 - p.x) / ((X1 - X0) / 100));
    if (p.x < X0 || k < 0 || k >= nb) { hovM = -1; hideTip(); return; }
    hovM = k;
    const b = st.buckets[k];
    showTip(ev, '<div class="h">Kova ' + fmt(b.t, 1) + ' s</div><div>M = ' + fmt(b.M, 2) + ' (P = ' + fmt(b.P, 3) + ' g)</div><div class="d">Seviye L' + (b.L || 0) + ' · kaynak ' + b.src + '</div>');
  });
  cvM.addEventListener('mouseleave', () => { hovM = -1; hideTip(); });
  cvC.addEventListener('mousemove', ev => {
    const p = canvasPos(cvC, ev, 720, 420);
    if (p.x < CX0 || p.x > CX1) { hovC = null; hideTip(); return; }
    hovC = p;
    const P = Math.pow(10, (p.x - CX0) / (CX1 - CX0) * 4 - 3);
    showTip(ev, '<div class="h">P = ' + (P < 0.1 ? fmt(P * 1000, 1) + ' mg' : fmt(P, 2) + ' g') + '</div><div>M = ' + fmt(Mof(P), 2) + '</div><div class="d">' + (Mof(P) >= 5.5 ? 'L2 bölgesi' : (Mof(P) >= 3.5 ? 'L1 bölgesi' : 'eşik altı')) + '</div>');
  });
  cvC.addEventListener('mouseleave', () => { hovC = null; hideTip(); });
  $('im-tap').addEventListener('click', () => { st.tap = st.t; st.events.push({ t: st.t, txt: 'vuruş' }); });
  $('im-syn').addEventListener('click', () => { st.syn = st.t; });
  $('im-pause').addEventListener('click', () => { paused = !paused; $('im-pause').textContent = paused ? '▶ Devam' : '❚❚ Duraklat'; });
  for (let i = 0; i < 3000; i++) { sample(); }
  let acc = 0;
  SECTIONS.imu = {
    enter() { cS = setupCanvas(cvS, W1, H1); cM = setupCanvas(cvM, W1, H2); cC = setupCanvas(cvC, 720, 420); },
    tick(dt) {
      if (!paused) {
        acc += dt * FS;
        let n = 0;
        while (acc >= 1 && n < 200) { acc -= 1; sample(); n++; }
      }
      drawSig();
      drawM();
      drawCurve();
      readout();
    },
  };
})();

/* ===================== 9 · Test koşulları ===================== */
(function () {
  $('t-layers').innerHTML = '<table><tr><th>Katman</th><th>Ortam</th><th>Ne zaman</th></tr>' +
    [['HT · host birim', 'PC, gcc -Wall -Wextra -Werror, assert + PASS', 'Her commit'], ['HW · bring-up', 'Kart + debugger', 'Faz 1'], ['IT · entegrasyon', 'Kart + Python (pyserial)', 'Her faz sonu'],
     ['AT · kabul', 'Kart + HTML sim / Python (şartname slayt 14)', 'Faz 6–7'], ['FI · hata enjeksiyonu', 'Kart + Python (slayt 15)', 'Faz 5–6'], ['DT · deprem', 'Kart + IMU + sim', 'Faz 4–6'], ['ST · soak', 'Kart + sim, tohumlu, otomatik operatör', 'Faz 6–7'],
     ['WD · watchdog', 'Kart + Python, reset sayımı', 'Faz 5'], ['LCD · ekran', 'Kart + foto + PC aynası', 'Faz 3–6'], ['PF · performans', 'LAT, HEALTH, DWT', 'Faz 6'], ['LAB · öncelik deneyi', 'PRIO_LAB firmware', 'Faz 5']]
      .map(r => '<tr><td>' + r[0] + '</td><td>' + r[1] + '</td><td>' + r[2] + '</td></tr>').join('') + '</table><p class="src" style="margin-top:6px">Her testte: invariant_viol = 0, heap en düşük değeri sabit, trace_written = sent + lost + pending, reset sayısı beklenenle aynı. Gecikmelerde N, p50, p95, max; kabul "gözlenen max ≤ sınır".</p>';
  const go = {
    stop: () => { showSection('mimari'); $('arch-scen').children[1].click(); },
    gantt: () => { showSection('zaman'); $('g-zoom').click(); },
    dead: () => { showSection('depo'); DEPO.dead(); },
    quake: () => { showSection('depo'); DEPO.quake(); },
    r3: () => { showSection('depo'); DEPO.r3(); },
    crc: () => { showSection('protokol'); PROTO.run(4); },
    len: () => { showSection('protokol'); PROTO.run(3); },
    stale: () => { showSection('protokol'); PROTO.run(6); },
    txs: () => WDOG.inject(2),
    hang: () => WDOG.inject(0),
    noack: () => WDOG.inject(1),
    phang: () => WDOG.inject(3),
    imuoff: () => WDOG.inject(4),
    seis: () => { showSection('imu'); $('im-syn').click(); },
    tap: () => { showSection('imu'); $('im-tap').click(); },
    mode: () => showSection('durum'),
    dij: () => { showSection('algo'); $('dj-play').click(); },
    aging: () => { showSection('algo'); $('dp-play').click(); },
  };
  const T = [
    ['AT-01', 'AT', '6 robot, robot başına 10 Hz SENSOR, ≤ 128 B, 10 dk', 'Normal yük', 'Çift bölge sahipliği = 0, karşılıklı kenar çakışması = 0', 'invariant_viol + PC bağımsız çakışma denetçisi', 'dead'],
    ['AT-02', 'AT', 'Normal yük', 'STOP_REQ son bayt ISR → STOP tx_ctrl_q', 'Gözlenen max ≤ 50 ms (tasarım ≤ 5 ms)', 'LAT STOP_PATH N, p50, p95, max', 'gantt'],
    ['AT-03', 'AT', 'Normal yük', 'Geçerli çerçeve → karar', 'Gözlenen max ≤ 100 ms', 'LAT FRAME_TO_DECISION', 'stop'],
    ['AT-04', 'AT', 'R1 A2→C2, R2 C2→A2 (Z1–B2–Z2 dar bölgesi)', 'Dairesel bekleme; önleme kapalı ve açık', 'Kapalı: B2\'de karşılaşan iki robotun döngüsü tespit + kurban dar geçitten geri çekilir (TRACE); açık: bölge zinciri atomik, dar bölgede bekleme yok', 'TRACE DEADLOCK / BACKOFF / DETOUR', 'dead'],
    ['AT-05', 'AT', '≥ 20 bekleyen iş', 'Acil iş akışı', 'Hiçbir iş sonsuza kadar beklemez; en eski normal işin bekleme süresi raporlanır', 'dispatch kaydı', 'aging'],
    ['AT-06', 'AT', 'Enjeksiyonsuz, deprem dahil', '30 dk dayanıklılık', 'İhlal 0, reset 0, heap sabit, HWM raporu', 'HEALTH serisi', 'quake'],
    ['FI-01', 'FI', 'READY, 6 robot', '1–7 B parçalar, CRC bozuk, LEN 118 / 255', 'Taşma yok, yeniden senkron, sağlam çerçeve ≤ 500 ms', 'crc_err, len_err + PC zamanı', 'crc'],
    ['FI-02', 'FI', 'READY', 'Aynı JOB aynı SEQ ile 5 kez; aynı SEQ farklı içerik', 'İkinci iş yok (ACK DUPLICATE); NACK SEQ_CONFLICT', 'dispatch sayısı, ACK\'ler', 'stop'],
    ['FI-03', 'FI', 'Reset sonrası yeni oturum', 'Eski SESSION\'lı EVENT/RELEASE/JOB', 'NACK STALE_SESSION, eski izin uygulanmaz', 'NACK sayısı, TRACE', 'stale'],
    ['FI-04', 'FI', 'READY', 'İki robot aynı anda Z1↔Z2 dar bölgesini ister', 'Tek sahiplik; biri bölge dışında, durma çizgisinde bekler', 'TRACE', 'dead'],
    ['FI-05', 'FI', 'READY, 6 robot hareketli', 'R3 SENSOR kesilir', '≤ 500 ms UNKNOWN, kaynakları UNCERTAIN, diğerleri sürer; geri gelince doğrulanır', 'TRACE zamanları, SCENE', 'r3'],
    ['FI-06', 'FI', 'READY', 'INJECT TX_STALL 3000', 'Bellek sınırlı, tx_ctrl_full sayılır, SAFE, reset yok, sonra SYNC → READY', 'HEALTH, mod geçişleri, reset sayacı', 'txs'],
    ['FI-07', 'FI', 'READY', 'PC okumayı 3 s durdurur', 'Kart etkilenmez; PC 500 ms\'de yerel fail-safe', 'PC kaydı', null],
    ['FI-08', 'FI', 'READY', 'INJECT CTRL_HANG 5000', 'Supervisor toparlama ister, ctrl onaylar, SAFE → SYNC → READY, reset yok', 'HEALTH recoveries, TRACE', 'hang'],
    ['FI-09', 'FI', 'READY', 'RECOVERY_NOACK ctrl + CTRL_HANG', 'FAULT, IWDG reseti, yeni oturum, SYNC olmadan izin yok', 'HELLO_RSP prev_reason = HEALTH_CTRL', 'noack'],
    ['FI-10', 'FI', 'READY', 'NRST (hareket sırasında)', 'Yeni oturum, SYNC; PC eski izinlerle hareket etmez', 'PC kaydı', 'mode'],
    ['FI-11', 'FI', 'READY', 'INJECT PARSER_HANG 2000', 'Toparlanma, atılan baytlar sayılır, reset yok', 'HEALTH', 'phang'],
    ['FI-12', 'FI', 'READY', '64 güvenilir komut patlaması', 'NACK BUSY, PC tekrarları başarılı, ikinci yan etki yok', 'Sayaçlar', null],
    ['FI-13', 'FI', 'READY', 'Robot GRANT\'sız kenara girer', 'invariant_viol++, SAFE, STOP(ALL)', 'TRACE', null],
    ['DT-02', 'DT', 'READY', 'Elle orta sallama 5 s', 'L1, SPEED 60 %, robotlar durmaz', 'TRACE QUAKE, SCENE', 'seis'],
    ['DT-03', 'DT', 'READY', 'Elle güçlü sallama 10 s', 'L2, Z1/Z2 kapalı, DETOUR, ≥ 1 düşme, YR temizler, END denetim senkronu çelişkisiz', 'TRACE, SCENE, LCD', 'quake'],
    ['DT-04', 'DT', 'Tohum sabit', 'INJECT QUAKE m10 = 68, 10 s, 3 tekrar', 'Aynı düşme dizisi, aynı olay sırası', 'raw.jsonl karşılaştırması', 'quake'],
    ['DT-05', 'DT', 'READY', 'ONSET → SPEED çerçevesinin TX kuyruğuna girişi', '≤ 330 ms', 'TIM2 damgaları', 'seis'],
    ['HT-SEIS-02', 'DT', 'Host', 'Tek darbe 5 g, 5 ms', 'L0 kalır (tek kova)', 'assert', 'tap'],
    ['DT-06', 'DT', 'Deprem sürerken', 'INJECT IMU_OFF', 'imu_lost, seviye L0, sistem çalışır', 'HEALTH bayrakları', 'imuoff'],
    ['DT-08', 'DT', 'L2', 'Düşme bir robotun önündeki yolu kapatır', 'Önündeki robot güvenlik şeridine çekilir; en yakın YR gelir, kaldırır, aynı şeritte ileri çıkar; rotası geçenlere DETOUR; yol açılır', 'TRACE', 'quake'],
    ['DT-11', 'DT', 'Taşıyıcı YR\'nin çıkış şeridinde (e9) durma çizgisinde bekler', 'YR1\'e görev verilir', 'Taşıyıcı ≤ 1 s içinde güvenlik şeridine çekilir, YR1 üsten çıkar (servis koridoru)', 'TRACE PULL_OVER', null],
    ['ST-01', 'ST', 'Deprem yok, 600 s, tohum 7 / 3 / 99', 'Yük: iş aralığı 5,5–8 s, acil %15', 'İhlal 0; en uzun takılma raporlanır (model: 88–91 iş, kilitlenme 0, takılma ≤ 6 s)', 'soak.py özeti', null],
    ['ST-02', 'ST', '24 tohum, otomatik operatör', 'INJECT QUAKE m10 = 68 (t = 10 s), 400 s', 'İhlal 0; her tohumda engel 0, kutu 0, L0; STALL sayısı raporlanır (model: 24/24 operatörsüz, STALL 0, toparlanma ortanca 58 s, en uzun 133 s)', 'soak.py özeti, TRACE STALL', 'quake'],
    ['WD-02', 'WD', 'Açılış', 'Güç ver', 'Açılış → ilk FEED ≤ 500 ms', 'HEALTH boot_to_first_feed_ms', 'hang'],
    ['WD-03', 'WD', 'READY', 'CTRL_HANG, PARSER_HANG, TX_STALL', 'Başarılı toparlanmada reset yok', 'reset sayacı', 'hang'],
    ['WD-04', 'WD', 'READY', 'RECOVERY_NOACK', 'Reset, doğru neden kodu, yeni oturum', 'HELLO_RSP', 'noack'],
    ['WD-07', 'WD', '3 ardışık IWDG reseti', 'NOACK × 3', 'MAINT; MAINT_CLEAR → BOOT', 'HELLO_RSP flags.b0', 'noack'],
    ['A-08', 'ALG', 'Host', 'Kapalı / engelli kenar', 'Kısa yol ya da "yol yok"', 'HT-PL', 'dij'],
  ];
  const fams = ['Tümü', 'AT', 'FI', 'DT', 'ST', 'WD', 'ALG'];
  const chips = $('t-chips');
  const grid = $('t-grid');
  let cur = 'Tümü';
  function render() {
    grid.innerHTML = '';
    T.filter(t => cur === 'Tümü' || t[1] === cur).forEach(t => {
      const c = htmlEl('div', { cls: 'tcard' }, grid, '<div class="id">' + t[0] + '</div><div class="fl"><div>Ön koşul</div><div>' + t[2] + '</div><div>Hata / uyarı</div><div>' + t[3] + '</div><div>Beklenen</div><div>' + t[4] + '</div><div>Kanıt</div><div>' + t[5] + '</div></div>');
      if (t[6]) {
        const g = htmlEl('div', { cls: 'go' }, c);
        button(g, '▶ Canlandır', '', go[t[6]]);
      } else {
        htmlEl('div', { cls: 'go src' }, c, 'Yalnız kartta / PC\'de (bu sayfada canlandırma yok)');
      }
    });
  }
  const chipBtns = fams.map(f => button(chips, f, f === cur ? 'on' : '', () => { cur = f; chipBtns.forEach((b, i) => b.classList.toggle('on', fams[i] === f)); render(); }));
  render();
})();

requestAnimationFrame(mainLoop);
