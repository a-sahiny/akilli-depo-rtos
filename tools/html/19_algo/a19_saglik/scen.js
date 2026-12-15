/* A-19 / A-14 senaryoları (SC-HP-01..07, 09_Watchdog 9): beş denetlenen task, 100 ms supervisor (health_step +
   health_combine), IWDG, ctrl'un 10 ms bağlantı politikası (link_policy_step) ve PC'nin 500 ms fail-safe'i. Kararlar
   health.js'ten (C ile aynı); task davranışı ve enjeksiyonların etkisi bu dosyadaki modeldir (09_Watchdog 5 ve 4.1.3). */
(function (root) {
'use strict';
const H = (typeof module !== 'undefined' && module.exports) ? require('../common/health.js') : root.HLTH;
const TASKS = ['parser', 'ctrl', 'tx', 'imu', 'display'];
const CLS = [H.CLS.CRITICAL, H.CLS.CRITICAL, H.CLS.CRITICAL, H.CLS.DEGRADABLE, H.CLS.OPTIONAL];
const LIMS = TASKS.map((n, i) => ({ heartbeat_ms: 600, progress_ms: i === 2 ? 5000 : 600, recovery_ms: 500, max_recoveries: 2 }));
const PERIOD = [10, 10, 50, 20, 40];             // ms: iş çıkışı (parser bayt/boş bekleme, ctrl turu, SCENE, IMU bloğu, kare)
const T_IWDG = 2000;                             // nominal (LSI 32 kHz); en kısa 1362, en uzun 3765 ms
const REASON = ['', '', 'HEALTH_PARSER', 'HEALTH_CTRL', 'HEALTH_TX'];

const SCEN = [
  { id: 'SC-HP-01', title: 'TX 3 s tıkanması', dur: 6000, inject: [{ t: 1000, k: 'tx', d: 3000 }],
    note: "INJECT TX_STALL 3000: tx döngüsü döner (kalp atışı taze) ama çerçeve tamamlanmaz. 300 ms sonra ctrl TX birikmesini görür: SAFE, yeni GRANT yok. 500 ms sonra PC karttan çerçeve alamaz: yerel fail-safe. Supervisor TX'e dokunmaz (ilerleme sınırı 5000 ms): besleme sürer, reset yok. Tıkanma bitince SAFE 500 ms'den uzun sürdüğü için SYNC_REQ(LINK) → READY.",
    expect: { reset: false, safe: true, sync: true, degraded: 0 } },
  { id: 'SC-HP-02', title: 'Ctrl sahte kalp atışı', dur: 4000, inject: [{ t: 1000, k: 'ctrl', d: 5000 }],
    note: "INJECT CTRL_HANG 5000: ctrl yalnız kalp atışı verir, tur işini yapmaz. Supervisor ilerleme yaşı 600'ü geçince toparlanma ister (besleme durur). Ctrl isteği bir sonraki turda görür: enjeksiyonu temizler, kuyrukları boşaltır, SAFE ve SYNC_REQ(RECOVERY), onay verir. Yeni iş görülünce FEED. Reset yok.",
    expect: { reset: false, safe: true, sync: true, degraded: 0 } },
  { id: 'SC-HP-03', title: 'Ctrl onaylamaz: reset', dur: 6000, inject: [{ t: 1000, k: 'ctrl', d: 99999 }, { t: 1000, k: 'noack', task: 1 }],
    note: "INJECT RECOVERY_NOACK ctrl + CTRL_HANG: istek gelir ama onay gelmez. 500 ms pencere boyunca besleme yok, sonra STOP: kritik task FAULT, supervisor kilitlenir, neden HEALTH_CTRL yedek SRAM'e yazılır, besleme hiç yapılmaz. Son beslemeden IWDG süresi sonra reset (nominal 2 s; en kısa 1,36, en uzun 3,77 s). Açılışta yeni oturum: SYNC olmadan izin yok.",
    expect: { reset: true, reason: 'HEALTH_CTRL', degraded: 0 } },
  { id: 'SC-HP-04', title: 'IMU kopması', dur: 4000, inject: [{ t: 1000, k: 'imu', d: 10000 }],
    note: "INJECT IMU_OFF 10000: DRDY gelmez, imu döngüsü 20 ms zaman aşımıyla döner (kalp atışı taze) ama blok işlenmez. Toparlanma istenir, yeniden başlatma enjeksiyon sürdüğü için yeni blok getirmez: pencere sonunda STOP. IMU bozulabilir sınıfta: imu_lost bayrağı, deprem algılama kapalı, besleme hiç kesilmez.",
    expect: { reset: false, degraded: 0x08 } },
  { id: 'SC-HP-05', title: 'Ekran donması', dur: 4000, inject: [{ t: 1000, k: 'display', d: 10000 }],
    note: "INJECT DISPLAY_HANG: kare sunulmaz. Ekran isteğe bağlı sınıfta: toparlanamazsa display_lost, PC aynası sürer, besleme sürer.",
    expect: { reset: false, degraded: 0x10 } },
  { id: 'SC-HP-06', title: 'Parser durması', dur: 4000, inject: [{ t: 1000, k: 'parser', d: 2000 }],
    note: "INJECT PARSER_HANG 2000: parser akıştan okumaz (PC'nin SENSOR'leri birikir). Toparlanma isteği: çerçeve durum makinesi ve akış sıfırlanır (atılan baytlar sayılır), enjeksiyon temizlenir, onay. Yeni bayt tüketilince FEED.",
    expect: { reset: false, degraded: 0 } },
  { id: 'SC-HP-07', title: 'PC sessizliği', dur: 4000, inject: [{ t: 1000, k: 'pc', d: 1200 }],
    note: "PC 1,2 s hiç çerçeve göndermez (kablo, PC uygulaması). Ctrl 500 ms sessizlikte SAFE. PC dönünce neden kalkar, 200 ms kararlılıktan sonra SYNC_REQ(LINK): PC'nin bu arada ne yaptığı bilinmediği için dünya yeniden uzlaştırılır (kısa SAFE'te de).",
    expect: { reset: false, safe: true, sync: true, degraded: 0 } }
];

function make(i, opts) {
  const sc = SCEN[i], tr = opts && opts.tr, rec = opts && opts.rec;
  const sim = { sc: sc, t: 0, done: false, log: [], hist: [], feeds: 0, lastFeed: 0, reset: -1, boot: -1, reason: '', mode: 'READY',
                syncUntil: -1, pcFail: false, degraded: 0, supFault: false, stats: { safe: 0, sync: 0, req: 0 } };
  const T = TASKS.map(() => ({ hb: 0, prog: 0, done: 0, req: 0, ack: 0, next: 0 }));
  const P = TASKS.map(() => ({ state: 0, requested_at: 0, baseline_done: 0, attempts: 0 }));
  const lp = H.link_policy_init();
  const inj = { parser: 0, ctrl: 0, tx: 0, imu: 0, display: 0, pc: 0, noack: [0, 0, 0, 0, 0] };
  let txLast = 0, rxLast = 0;
  sim.T = T; sim.P = P; sim.lp = lp; sim.inj = inj;
  const log = (txt, cls) => sim.log.push({ t: sim.t, txt: txt, cls: cls || '' });
  const live = k => inj[k] > sim.t;

  /* C'deki çağrılarla aynı girdiler; kayıt (HT-HP-21) ve iz burada */
  function step(i, inp) {
    const lim = LIMS[i], p = P[i];
    if (rec) rec.calls.push(['1', lim.heartbeat_ms, lim.progress_ms, lim.recovery_ms, lim.max_recoveries, p.state, p.requested_at, p.baseline_done, p.attempts,
                             inp.now, inp.heartbeat_at, inp.progress_at, inp.done, inp.recovery_ack ? 1 : 0].join(' '));
    const a = H.health_step(p, lim, inp, tr, TASKS[i]);
    if (rec) rec.outs.push(['1', a, p.state, p.requested_at, p.baseline_done, p.attempts].join(' '));
    return a;
  }
  function combine(act) {
    if (rec) rec.calls.push(['2', act.length].concat(act, CLS).join(' '));
    const d = H.health_combine(act, CLS, act.length, tr);
    if (rec) rec.outs.push(['2', d.feed ? 1 : 0, d.fault ? 1 : 0, d.fault_task, d.request_mask, d.degraded_mask].join(' '));
    return d;
  }
  function link(inp) {
    if (rec) rec.calls.push(['3', lp.safe, lp.cause, lp.stable, lp.safe_since, lp.stable_since, lp.safe_count,
                             inp.now, inp.tx_last_done_ms, inp.last_rx_ms, inp.tx_pending, inp.mode_ready].join(' '));
    const a = H.link_policy_step(lp, inp, tr);
    if (rec) rec.outs.push(['3', a, lp.safe, lp.cause, lp.stable, lp.safe_since, lp.stable_since, lp.safe_count].join(' '));
    return a;
  }
  function setMode(m, why) { if (sim.mode !== m) { sim.mode = m; log('mod ' + m + (why ? ': ' + why : ''), m === 'READY' ? 'ok' : (m === 'FAULT' ? 'cr' : 'wr')); } }

  sim.step = function () {
    if (sim.done) return;
    sim.t += 10;
    const t = sim.t;
    sc.inject.forEach(e => {
      if (e.t !== t) return;
      if (e.k === 'noack') { inj.noack[e.task] = 1; log('INJECT RECOVERY_NOACK ' + TASKS[e.task], 'wr'); }
      else { inj[e.k] = t + e.d; log('INJECT ' + { tx: 'TX_STALL', ctrl: 'CTRL_HANG', imu: 'IMU_OFF', display: 'DISPLAY_HANG', parser: 'PARSER_HANG', pc: 'PC sessiz' }[e.k] + ' ' + e.d + ' ms', 'wr'); }
    });
    if (sim.reset >= 0) {                                       // reset sonrası: açılış
      if (t === sim.reset + 400) { log('açılış: prev_reason ' + sim.reason + ', streak 1, yeni SESSION; HELLO → SYNC_REQ(BOOT)', 'wr'); setMode('SYNC', 'açılış senkronu'); }
      if (t === sim.reset + 700) { setMode('READY', 'SYNC tamam: yeni izinler'); sim.pcFail = false; log('PC fail-safe bitti', 'ok'); }
      if (t >= sim.sc.dur) sim.done = true;
      record();
      return;
    }
    /* görevler: kalp atışı, toparlanma isteğine cevap, iş */
    TASKS.forEach((name, i) => {
      const k = T[i];
      k.hb = t;                                                 // döngü döner (zaman aşımıyla bile)
      if (k.req !== k.ack && !inj.noack[i]) {
        k.ack = k.req;
        if (name !== 'imu' && name !== 'display') inj[name] = 0;   // parser/ctrl/tx enjeksiyonu toparlanmayla temizlenir
        log(name + ' toparlanma isteğini gördü: ' + ({ parser: 'FSM ve akış sıfırlandı', ctrl: 'kuyruklar boşaltıldı, SAFE, SYNC_REQ(RECOVERY)', tx: 'TX DMA yeniden kuruldu',
                                                       imu: 'yeniden başlatma (DRDY hâlâ yok)', display: 'DMA2D/LTDC sıfırlandı (kare hâlâ yok)' }[name]) + '; onay', 'ok');
        if (name === 'ctrl') { setMode('SAFE', 'toparlanma'); setMode('SYNC', 'SYNC_REQ(RECOVERY)'); sim.syncUntil = t + 200; sim.stats.sync++; }
      }
      if (t < k.next) return;
      k.next = t + PERIOD[i];
      if (live(name)) return;                                   // enjeksiyon: iş çıkmaz
      k.done++; k.prog = t;
      if (name === 'tx') txLast = t;
    });
    /* PC: 100 ms'de bir SENSOR; karttan 500 ms çerçeve gelmezse fail-safe */
    if (!live('pc') && t % 100 === 0) rxLast = t;
    const pcF = t - txLast > 500;
    if (pcF !== sim.pcFail) { sim.pcFail = pcF; log(pcF ? 'PC: karttan 500 ms çerçeve yok → yerel fail-safe (robotlar düğümde durur)' : 'PC fail-safe bitti', pcF ? 'cr' : 'ok'); }
    /* ctrl turu (asılı değilse): bağlantı politikası ve senkron */
    if (!live('ctrl') && !sim.supFault) {
      const a = link({ now: t, tx_last_done_ms: txLast, last_rx_ms: rxLast, tx_pending: 1, mode_ready: sim.mode === 'READY' ? 1 : 0 });
      if (a === H.LA.ENTER_SAFE) { setMode('SAFE', (lp.cause & 1) ? 'TX birikmesi' : 'PC sessiz'); sim.stats.safe++; }
      else if (a === H.LA.SYNC) { setMode('SYNC', 'SYNC_REQ(LINK)'); sim.syncUntil = t + 200; sim.stats.sync++; }
      if (sim.mode === 'SYNC' && sim.syncUntil >= 0 && t >= sim.syncUntil) { sim.syncUntil = -1; setMode('READY', 'SYNC tamam'); }
    }
    /* supervisor 100 ms */
    if (t % 100 === 0) {
      const before = P.map(p => p.state);
      const act = TASKS.map((n, i) => (sim.degraded & (1 << i)) ? H.ACT.FEED
        : step(i, { now: t, heartbeat_at: T[i].hb, progress_at: T[i].prog, done: T[i].done, recovery_ack: T[i].ack === T[i].req }));
      TASKS.forEach((n, i) => { if (before[i] === H.ST.RECOVERING && P[i].state === H.ST.NORMAL) log('supervisor: ' + n + ' toparlandı (onay + yeni iş), besleme sürüyor', 'ok'); });
      const d = combine(act);
      TASKS.forEach((n, i) => { if (d.request_mask & (1 << i)) { T[i].req++; sim.stats.req++; log('supervisor: ' + n + ' toparlanma isteği (deneme ' + P[i].attempts + ')', 'wr'); } });
      const nd = d.degraded_mask & ~sim.degraded;
      if (nd) { sim.degraded |= nd; TASKS.forEach((n, i) => { if (nd & (1 << i)) log(n === 'imu' ? 'imu_lost: deprem algılama kapalı, besleme sürüyor' : 'display_lost: PC aynası sürüyor, besleme sürüyor', 'cr'); }); }
      if (d.feed && !sim.supFault) { sim.lastFeed = t; sim.feeds++; }
      if (d.fault && !sim.supFault) {
        sim.supFault = true;
        sim.reason = REASON[2 + d.fault_task] || 'HEALTH';
        log('supervisor FAULT: ' + TASKS[d.fault_task] + ' toparlanamadı; neden ' + sim.reason + ' yedek SRAM\'e; STOP(ALL); besleme yok', 'cr');
        setMode('FAULT', 'kritik task');
      }
    }
    if (t - sim.lastFeed >= T_IWDG) { sim.reset = t; log('IWDG RESET (son beslemeden ' + (t - sim.lastFeed) + ' ms)', 'cr'); setMode('RESET'); sim.pcFail = true; }
    if (t >= sc.dur) sim.done = true;
    record();
  };
  function record() {
    sim.hist.push({ t: sim.t, hb: T.map(k => sim.reset >= 0 ? 0 : sim.t - k.hb), pg: T.map(k => sim.reset >= 0 ? 0 : sim.t - k.prog), st: P.map(p => p.state),
                    wd: sim.reset >= 0 ? 0 : sim.t - sim.lastFeed, mode: sim.mode, pc: sim.pcFail ? 1 : 0, deg: sim.degraded });
  }
  return sim;
}

const api = { SCEN, TASKS, CLS, LIMS, T_IWDG, make };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.HPSCEN = api;
})(this);
