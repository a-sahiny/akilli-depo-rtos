/* PC uygulaması (kart modu + simülasyon): depo fiziği (phys.js) tarayıcıda; kararları ya kart verir (pcbrain.js, ürün
   firmware'i, Web Serial ya da yerel köprü pc/kart_kopru.py) ya da kartın JS eşi (twinBrain: rsv, dispatch, deadlock; kart
   yokken). HIL sürücüsüyle aynı döngü: 10 ms'lik sanal saat duvar saatini izler, 20 ms'de bir fizik adımı. Sahne SAHNE
   çizicisiyle (sahne.js); robot kartları, iş listesi ve olaylar aynı veriden. Kart Ekranı: kartın SCENE_R / SCENE_S
   çerçeveleri KART çizicisiyle (LCD ile aynı). Deprem (2. aşama): quake_phys.js sahanın fiziği (M(t), raflardan düşme,
   engel önünde durma, YR'nin kaldırması ve rafa koyması); YR1 / YR2 sahada, deprem paneli ve YR kartları aynı veriden.
   window.KM test için okunur. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const D = DEPOT;
  const DS = DSP.DS;
  const RCOL = SAHNE.RCOL;
  const WIRE_MODES = { 0: 'BOOT', 1: 'SYNC', 2: 'VALIDATE', 3: 'READY', 4: 'SAFE', 5: 'MAINT', 6: 'FAULT' };
  const STN = { 0: 'Y1', 8: 'Y2', 4: 'T1', 12: 'T2' };
  const DAT = { Y1: "Y1'e", Y2: "Y2'ye", T1: "T1'e", T2: "T2'ye" };           // yönelme hâli
  const LOC = { Y1: "Y1'de", Y2: "Y2'de", T1: "T1'de", T2: "T2'de" };         // bulunma hâli
  const RDAT = [null, "R1'e", "R2'ye", "R3'e", "R4'e", "R5'e", "R6'ya", "YR1'e", "YR2'ye"];
  /* Filo (depot.js CARRIERS = app_config.h APP_CARRIERS): 4 taşıyıcı iş alır; YR1, YR2 (robot 7, 8) yalnız yol açar.
     Robot 5, 6 yuvaları filoda yok: sahada ve kartlarda görünmez. */
  const CARR = [];
  for (let r = 1; r <= D.CARRIERS; r++) CARR.push(r);
  const FLEET = D.FLEET;
  const isYR = r => r >= D.YR_FIRST;
  const RAF_DAT = ["RAF1'e", "RAF2'ye", "RAF3'e", "RAF4'e"];
  const edgeName = e => D.NODES[D.EDGES[e].a].name + '–' + D.NODES[D.EDGES[e].b].name;
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const nameOf = n => STN[n] || (D.NODES[n] ? D.NODES[n].name : '?');
  const sec = ms => (ms / 1000).toFixed(1).replace('.', ',') + ' s';
  const u16 = (p, i) => (p[i] << 8) | p[i + 1];
  const u32 = (p, i) => ((p[i] << 24) >>> 0) + (p[i + 1] << 16) + (p[i + 2] << 8) + p[i + 3];

  let mode = 'sim';               // 'sim': kart yok, kararlar JS eşinde; 'kart': kararlar karttan
  let tr = null;                  // taşıma: { kind, write(bytes), close() }
  let bridgeGen = '';             // köprünün bu sekmeye verdiği kuşak; /tx ve /reset bununla (H-91)
  let brain = null;
  let sim = null;
  let running = false;
  let t = 0;                      // sanal saat (ms)
  let t0 = 0;
  let nextJob = 0;
  let jobId = 100;
  let seed = 7;
  let behind = 0;
  let txq = [];
  let dlSent = 0;                 // karta son giden kilitlenme ayarı (0: önler ve çözer, 1: deney, K-24)
  let fleetWant = (1 << D.CARRIERS) - 1;   // çalışacak taşıyıcılar (bit r-1, K-25); operatör kartlardan seçer
  let fleetSent = fleetWant;               // karta son giden seçim (açılışta hepsi çalışır)
  const stopAt = [];                       // operatörün STOP bastığı an (ms): 5 s sonra YR yoldan çeker (K-26)
  let txChain = Promise.resolve();
  let selected = 0;               // haritada rotası vurgulanan robot (0: hepsi ince)
  const diag = { stepGapMax: 0, lastStep: 0, postMax: 0, postPendingMax: 0, rxGapMax: 0, lastRx: 0 };
  const st = { A: null, B: null, n: {}, scenes: 0, decErr: 0, f2d: 0, stop: 0, lastScenes: [], speedMin: 100, speed: 100 };
  const jobs = new Map();         // iş numarası → { id, pickup, drop, prio, state: bekliyor|yolda|yüklü|bitti, robot, t0, tDone }
  const loaded = new Array(9).fill(false);
  const heading = new Array(9).fill(0);
  const lastPos = new Array(9).fill(null);
  const dwellMax = new Array(9).fill(0);
  const counts = { picked: 0, dropped: 0, loadErr: 0, assigned: 0, rejected: 0, late: 0 };
  /* A11: kutular K1..K16; K1–K8 Y1'de (düğüm 0), K9–K16 Y2'de (düğüm 8). Adet yükte azalır, 0'da yeniden dolar; taşınan teslimde artar. */
  const BOX_N = 16, BOX_FULL = 20;
  const boxes = [];
  const boxAt = k => (k <= 8 ? 0 : 8);
  const faultEnd = new Array(9).fill(0);   // A7: arızanın biteceği an (ms, 0: süresiz)
  const FAULT = { MOTOR: 0x01, SENSOR: 0x02, OTOPILOT: 0x04, ILETISIM: 0x08, BATARYA: 0x10 };   // protocol.h DF_*
  const FAULT_TR = ['motor', 'sensör', 'otopilot', 'iletişim', 'batarya'];
  const faultName = f => FAULT_TR.filter((x, i) => f & (1 << i)).join(', ');
  const events = [];
  const mHist = [];               // deprem paneli: son 40 s'nin M değeri (200 ms'de bir)
  /* S3 / S16: koşu kaydı. Tohum ve yük profili Başlat'ta alınır; operatörün adımları (komut, iş, deprem, senaryo, STOP…) sanal
     saatle kaydedilir. Oynatma aynı tohum ve profille başlatır, her adımı kaydedildiği 10 ms'lik tikte uygular. İz: kartın TRACE kayıtları. */
  const REC_FORMAT = 'akilli-depo-kosu';
  let runSeed = 7;
  let profile = null;
  let fwInfo = null;              // HELLO_RSP: firmware adı ve sürümü, harita sürümü
  const steps = [];
  let replay = null;              // { steps, i }
  const traceRecs = [];
  const TRACE_KEEP = 20000;       // sayfada tutulan en çok iz kaydı; eskisi atılır ve sayılır
  let traceDrop = 0;
  const speedPct = new Array(9).fill(100);   // A8: en yüksek hız (%); kartlar yeniden kurulunca da kalır
  const QUEUE_EMPTY = $('queues').innerHTML;
  /* trace.h TA_* ve TE_* sırası */
  const ACTOR = ['', 'ISR_RX', 'PARSER', 'CTRL', 'TX', 'IMU', 'DISPLAY', 'SUPERVISOR'];
  const TE_NAME = ['', 'BOOT', 'HELLO', 'SYNC_REQ', 'SYNC_PART', 'SYNC_DONE', 'SYNC_TIMEOUT', 'MODE', 'GRANT', 'GRANT_RESEND',
    'ENTER_LANE', 'ENTER_NODE', 'ENTER_SAFETY', 'RELEASE', 'JOB_NEW', 'JOB_ASSIGN', 'JOB_DONE', 'ROUTE', 'REPLAN',
    'DEADLOCK', 'BACKOFF', 'PULL_OVER', 'UNKNOWN', 'RECOVERED', 'QUARANTINE', 'STOP', 'RESUME', 'VIOLATION',
    'NACK', 'DUP', 'QUAKE', 'SPEED', 'OBSTACLE', 'CLEARED', 'RESTOCKED', 'STALL', 'SAFE', 'RECOVERY_REQ',
    'DEGRADED', 'FAULT', 'INJECT', 'CONFIG_FLEET', 'ROBOT_FAULT', 'HANDOVER', 'MOVE', 'GOTO'];

  /* ---------- Kart Ekranı (KART çizicisi, p7_kart.js çekirdeği) ---------- */
  const kc = $('cvKart').getContext('2d');
  const kimg = kc.createImageData(KART.W, KART.H);
  const KR = KART.renderer();
  const rx = KART.sceneDefault();
  let rSeq = -1;
  let sSeq = -2;
  function paintKart() {
    KR.render(rx);
    const fb = KR.fb;
    const d = kimg.data;
    for (let i = 0; i < fb.length; i++) {
      const v = fb[i];
      const r = (v >> 11) & 31;
      const g = (v >> 5) & 63;
      const b = v & 31;
      d[4 * i] = (r << 3) | (r >> 2);
      d[4 * i + 1] = (g << 2) | (g >> 4);
      d[4 * i + 2] = (b << 3) | (b >> 2);
      d[4 * i + 3] = 255;
    }
    kc.putImageData(kimg, 0, 0);
  }
  /* Panel kartın UART'a göndermediği bir ek: HEALTH'ten doldurulur (aynı alanlar). */
  function panelFromHealth() {
    const A = st.A;
    const B = st.B;
    if (!A) return;
    rx.session = brain ? brain.session : 0;
    rx.t_ds = Math.floor(A.uptime / 100);
    rx.jobs_pending = A.pending;
    rx.jobs_done = A.jobs_done;
    rx.deadlocks = A.deadlocks;
    const cap = [16, 64, 32];                                // app_config.h CMD_Q_LEN, SENSOR_Q_LEN, TX_CTRL_Q_LEN
    for (let q = 0; q < 3; q++) {
      rx.q_cap[q] = cap[q];
      rx.q_level[q] = 0;                                     // anlık doluluk UART'tan gelmez
      if (B) rx.q_hwm[q] = [B.cmd_q_max, B.sensor_q_max, B.tx_ctrl_max][q];
    }
    const tick = new TextEncoder().encode('GRANT ' + A.grants + '  ROUTE ' + A.routes + '  SYNC ' + A.syncs + '  SAFE ' + A.safe);
    const n = Math.min(tick.length, rx.ticker.length);
    rx.ticker.fill(0);
    rx.ticker.set(tick.subarray(0, n));
    rx.ticker_len = n;
  }

  /* ---------- karttan gelen telemetri ---------- */
  function onTel(v) {
    const p = v.payload;
    st.n[v.type] = (st.n[v.type] || 0) + 1;
    if (v.type === 0x89 && p[0] === 1) {
      st.A = { mode: p[1], uptime: u32(p, 4), feeds: u32(p, 8), crc_err: u16(p, 19), sensor_drop: u16(p, 27), cmd_full: u16(p, 29), tx_full: u16(p, 31),
        pending: p[35], jobs_done: u16(p, 36), grants: u16(p, 38), routes: u16(p, 40), deadlocks: u16(p, 42), invariant: u16(p, 44), unknown: p[46],
        trace_lost: u16(p, 48), heap_min: u16(p, 50),
        syncs: p[54], recoveries: p[55], violations: u16(p, 60), safe: p[62] };
    } else if (v.type === 0x89 && p[0] === 2) {
      st.B = { cmd_q_max: p[16], sensor_q_max: p[17], tx_ctrl_max: p[18], f2d: u32(p, 19), stop: u32(p, 23),
               seal: u16(p, 33), open: u16(p, 35), authFail: p[37], replay: p[38], plain: p[39],   // K-27 şifreli bağlantı
               q_now: p.length >= 50 ? [p[40], p[41], p[42], p[43]] : null, diag_drop: u16(p, 44), tlock: u16(p, 46), llock: u16(p, 48),   // S16, A18
               latLost: p.length >= 54 ? u16(p, 50) : null, latRxLost: p.length >= 54 ? u16(p, 52) : null };   // H-114
    } else if (v.type === 0x8A) {
      if (KART.decodeR(rx, p, p.length)) rSeq = u16(p, 0); else st.decErr++;
    } else if (v.type === 0x8E) {
      if (KART.decodeS(rx, p, p.length)) sSeq = u16(p, 0); else st.decErr++;
    } else if (v.type === 0x8D) {
      for (let i = 0; i < p[1]; i++) {
        const us = u32(p, 2 + 4 * i);
        if (p[0] === 1) st.f2d = Math.max(st.f2d, us);
        if (p[0] === 2) st.stop = Math.max(st.stop, us);
      }
    } else if (v.type === 0x8C) {
      for (let i = 0; i < p[0]; i++) {                          // S16: kartın iz kayıtları (trace.c trace_encode, 14 B)
        const o = 1 + 14 * i;
        if (traceRecs.length >= TRACE_KEEP) { traceRecs.shift(); traceDrop++; }
        traceRecs.push({ s: brain.session, ms: u32(p, o), seq: u16(p, o + 4), a: p[o + 6], e: p[o + 7], r: p[o + 8], x: p[o + 9], res: p[o + 10],
                         arg: (p[o + 11] << 16) | (p[o + 12] << 8) | p[o + 13] });
      }
    } else if (v.type === 0x8B) {
      if (sim && sim.q) sim.q.onQuake(p[0], p[1], p[2]);     // seviye kartın kararı; olay satırını deprem fiziği yazar
    } else if (v.type === 0x90) {
      if (sim && sim.q) sim.q.onSeis(p[0], p[1]);            // gerçek IMU depremi: M (yapay deprem sürerken profilden)
    } else if (v.type === 0x91) {
      onTasks(p);                                             // task süreleri, 1 Hz (U3)
    }
    if ((v.type === 0x8A || v.type === 0x8E) && rSeq === sSeq) {
      panelFromHealth();
      paintKart();
      st.scenes++;
      st.lastScenes.push(performance.now());
      rSeq = -1;
    }
  }

  /* ---------- Task'lar (TASKS 0x91, U3): kartın task'larının süresi, CPU payı, periyot sapması, kaçan periyot ---------- */
  const TASK_INFO = {
    1: ['parser', 4, 0, 'olay (RX, en geç 20 ms)'], 2: ['ctrl', 3, 10, '10 ms tik + olay'], 3: ['tx', 2, 50, '50 ms telemetri + olay'],
    4: ['imu', 5, 10, '10 ms blok'], 5: ['display', 1, 33, '33 ms kare'], 6: ['supervisor', 6, 100, '100 ms'], 7: ['IDLE', 0, 0, '-'],
    8: ['Tmr Svc', 2, 0, 'olay']
  };
  const taskMaxAll = {};
  let heapFirst = null;
  function onTasks(p) {
    const n = p[4], rows = [];
    st.tasks = { win: u16(p, 0), heapFree: u16(p, 2), heapMin: st.A ? st.A.heap_min : 0, rows: rows, n: (st.tasks ? st.tasks.n : 0) + 1 };
    for (let i = 0; i < n; i++) {
      const o = 5 + 12 * i;
      const r = { id: p[o], cpu: u16(p, o + 1), loops: u16(p, o + 3), avg: u16(p, o + 5), max: u16(p, o + 7), jit: u16(p, o + 9), miss: p[o + 11] };
      taskMaxAll[r.id] = Math.max(taskMaxAll[r.id] || 0, r.max);
      rows.push(r);
    }
    if (heapFirst === null) heapFirst = st.tasks.heapFree;
    const tb = $('tasks');
    tb.textContent = '';
    let busy = 0;
    rows.forEach(r => {
      const I = TASK_INFO[r.id] || ['?', '?', 0, '?'];
      if (r.id !== 7) busy += r.cpu;
      const per = I[2], perS = st.tasks.win / 1000;
      const stalled = r.id <= 6 && r.loops === 0;
      const state = stalled ? ['TIKALI: pencerede hiç tur yok', 'cr'] : (r.miss > 0 ? ['kaçan periyot ' + r.miss, 'wr'] :
                    (per && r.jit > per * 500 ? ['sapma yüksek', 'wr'] : ['normal', 'ok']));
      const tr = document.createElement('tr');
      const cells = [I[0], 'P' + I[1], I[3], '<span class="bar" style="width:' + Math.max(1, Math.round(r.cpu / 10)) + 'px"></span>' + (r.cpu / 10).toFixed(1) + ' %',
        r.id <= 6 ? (r.loops / perS).toFixed(0) : '-', r.id <= 6 ? r.avg + ' µs' : '-', r.id <= 6 ? r.max + ' µs' : '-',
        r.id <= 6 ? taskMaxAll[r.id] + ' µs' : '-', per ? r.jit + ' µs' : '-', per ? String(r.miss) : '-', state[0]];
      cells.forEach((c, k) => { const td = document.createElement('td'); td.innerHTML = c; if (k === 10) td.className = state[1]; tr.appendChild(td); });
      tb.appendChild(tr);
    });
    $('tasksNote').textContent = 'pencere ' + st.tasks.win + ' ms · CPU (IDLE dışı) %' + (busy / 10).toFixed(1) + ' · ' + st.tasks.n + '. ölçüm';
    /* H-108: RTOS nesneleri statik; heap'ten hiç bellek alınmazsa heap_4 sayaçları 0 / 0 kalır (tükenme değil) */
    $('heapNote').textContent = (st.tasks.heapFree === 0 && st.tasks.heapMin === 0) ?
      'Heap kullanılmıyor: bütün RTOS nesneleri statik, heap\'ten hiç bellek alınmadı' :
      'Heap boş ' + st.tasks.heapFree + ' B, en az ' + st.tasks.heapMin + ' B · ' +
      (st.tasks.heapFree === heapFirst ? 'çalışırken bellek ayrılmadı (ilk ölçümden beri değişmedi)' : 'DİKKAT: boş heap değişti (' + heapFirst + ' → ' + st.tasks.heapFree + ' B)');
  }

  /* ---------- Senaryolar (PC sayfasının üst satırı) ----------
     Her senaryo bir zaman çizelgesidir: adımlar senaryo başladıktan sonraki ms'de çalışır; "bekle" adımı koşulu tutana kadar
     her 10 ms'de yeniden dener (ör. robot şeritteyken STOP). kart: true olanlar kartın kendi hata enjeksiyonunu (INJECT,
     08_Protokol 4.1.3) kullanır: simülasyonda kart task'ı yoktur, bu yüzden yalnız kart modunda çalışır. */
  const INJ = { TX_STALL: 2, CTRL_HANG: 3, PARSER_HANG: 4, RECOVERY_NOACK: 7, CPU_HOG: 8, IRQ_OFF: 9, HARDFAULT: 10, ASSERT: 11 };
  const H_CTRL = 1;                          // sağlık kimliği (health.h): RECOVERY_NOACK hedefi
  const setJobs = v => { $('selJobs').value = String(v); };
  const inject = (k, a, d) => () => { brain.inject(k, a || 0, d || 0); return true; };
  const firstOnLane = () => { for (const r of CARR) { const b = sim.bots[r]; if (b.pose.k === 'lane' && !b.hold && b.pose.c > 8) return r; } return 0; };
  /* Kilitlenme sayacı: kartta HEALTH A (kartın sayacı), simülasyonda JS eşinin sayacı; bilinmiyorsa -1 */
  const dlCount = () => (mode === 'kart' ? (st.A ? st.A.deadlocks : -1) : (brain && brain.dl ? brain.dl.deadlocks : -1));
  let dlAt = 0;                              // kilitdeprem: senaryo başındaki kilitlenme sayacı
  const SCEN = [
    { id: 'normal', name: 'Normal akış: 4 s\'de bir iş', desc: 'Dört taşıyıcı iş taşır. <b>Beklenen:</b> işler biter, ihlal 0, Task\'lar panelinde kaçan periyot 0.',
      steps: [[0, () => { setJobs(4000); return true; }]] },
    { id: 'yogun', name: 'Yoğun yük: 2 s\'de bir iş', desc: 'İş tablosu dolabilir (32). <b>Beklenen:</b> fazla işler "alınmadı" sayılır, sistem tıkanmaz.',
      steps: [[0, () => { setJobs(2000); return true; }]] },
    { id: 'deprem68', name: 'Deprem M 6,8: raflardan kutu düşer, kurtarıcılar kaldırır',
      desc: '4 s sonra 24 s deprem. <b>Beklenen:</b> hız %60 → %30, dar geçitler kapanır, düşen kutuları YR\'ler kaldırıp rafına koyar, sonra üsse döner.',
      steps: [[0, () => { setJobs(3000); $('selQuake').value = '68'; return true; }], [4000, () => { startQuake(); return true; }]] },
    { id: 'deprem70', name: 'Deprem M 7,0: dar geçitte zemin hasarı da',
      desc: '4 s sonra 24 s deprem. <b>Beklenen:</b> kutular ve Z1 / Z2 hasarı; hasar deprem bitince denetlenir.',
      steps: [[0, () => { setJobs(3000); $('selQuake').value = '70'; return true; }], [4000, () => { startQuake(); return true; }]] },
    { id: 'kilit', name: 'Kilitlenme: kart çözemez, 10 s sonra kurtarıcı gelir (deney)',
      desc: 'Önleme ve kartın kendi çözümü kapatılır, yoğun iş verilir. <b>Beklenen:</b> iki robot birbirini bekler; 10 s sonra en yakın YR birini vinçle alır, parka bırakır. Senaryo bitince normal ayara dönmek için "Kilitlenme"yi "kart önler ve çözer" yap.',
      steps: [[0, () => { $('selDl').value = '1'; setJobs(2000); return true; }]] },
    { id: 'stop', name: 'STOP: robot yolda durur, 5 s sonra kurtarıcı yoldan çeker',
      desc: 'Şeritteki ilk taşıyıcıya STOP verilir. <b>Beklenen:</b> robot yerinde kalır, 5 s sonra en yakın YR gelir, onu parka bırakır; robot "Durduruldu · parkta" kalır, DEVAM ile çalışır.',
      steps: [[0, () => { setJobs(3000); return true; }], [6000, () => { const r = firstOnLane(); if (!r) return false; haltRobot(r); return true; }, 'bekle']] },
    { id: 'secim', name: 'Robot seçimi: R2 ve R4 60 s çalışmaz',
      desc: 'R2 ve R4 seçimden çıkar. <b>Beklenen:</b> yüksüzse işleri sıraya döner, yüklüyse yükleriyle parka gider; 60 s sonra yeniden seçilir, yüklü olan önce teslim eder.',
      steps: [[0, () => { setJobs(3000); [2, 4].forEach(r => { if ((fleetWant >> (r - 1)) & 1) toggleRobot(r); }); return true; }],
              [60000, () => { [2, 4].forEach(r => { if (!((fleetWant >> (r - 1)) & 1)) toggleRobot(r); }); return true; }]] },
    { id: 'kopma', name: 'Sistemi kilitler: bağlantı 1,5 s kopar → kart SAFE, sonra senkron', kart: true,
      desc: 'PC 1,5 s hiçbir şey göndermez ve almaz. <b>Beklenen:</b> kart 500 ms sonra SAFE (bütün robotlar STOP), bağlantı dönünce LINK senkronu, READY, işler sürer.',
      steps: [[3000, () => { silentUntil = t + 1500; addEvent(0, 'Senaryo: bağlantı 1,5 s kesildi', 'stop'); return true; }]] },
    { id: 'txstall', name: 'Sistemi kilitler: kartın gönderimi 2 s tıkanır (TX_STALL)', kart: true,
      desc: 'Kartın tx task\'ı 2 s DMA başlatmaz. <b>Beklenen:</b> kart kuyruğu dolar, 300 ms sonra SAFE; tıkanma bitince toparlanır, senkron, READY. Reset yok.',
      steps: [[3000, inject(INJ.TX_STALL, 0, 2000)]] },
    { id: 'ctrlhang', name: 'Sistemi kilitler: ctrl task\'ı 1 s takılır (supervisor toparlar)', kart: true,
      desc: 'ctrl tur işini yapmaz, yalnız sahte heartbeat atar. <b>Beklenen:</b> supervisor ilerleme olmadığını görür, toparlanma ister (SAFE + RECOVERY senkronu); watchdog reseti yok.',
      steps: [[3000, inject(INJ.CTRL_HANG, 0, 1000)]] },
    { id: 'parserhang', name: 'Sistemi kilitler: parser 1 s okumaz', kart: true,
      desc: 'parser task\'ı alım akışını okumaz. <b>Beklenen:</b> akış dolar, supervisor parser\'ı toparlar; komutlar 150 ms\'de bir yeniden gönderilir.',
      steps: [[3000, inject(INJ.PARSER_HANG, 0, 1000)]] },
    { id: 'cpuhog', name: 'CPU yükü: ctrl turuna 8 ms meşgul döngü (5 s)', kart: true,
      desc: 'ctrl her turunda 8 ms boşa çalışır. <b>Beklenen:</b> Task\'lar panelinde ctrl\'nin tur süresi ve kaçan tikleri artar, IDLE payı düşer; bitince normale döner. Reset yok. A17: ctrl 1 s\'de 3+ periyot kaçırırsa supervisor toparlanma ister; IDLE 3 pencere binde 50\'nin altında kalırsa SAFE (yeni iş yok), yük kalkınca SAFE de kalkar.',
      steps: [[3000, inject(INJ.CPU_HOG, 8000, 5000)]] },
    { id: 'wd_ctrl', name: 'WATCHDOG: ctrl takılır, toparlanma onaylanmaz → reset', kart: true,
      desc: 'ctrl toparlanma isteğine cevap vermez ve 5 s takılır. <b>Beklenen:</b> supervisor FAULT der (bütün robotlar STOP), beslemeyi keser; bağımsız watchdog kartı yeniden başlatır. Sayfa yeniden bağlanır, nedeni yazar ("ctrl sağlığı"), dünyayı yeniden gönderir.',
      steps: [[2000, inject(INJ.RECOVERY_NOACK, H_CTRL, 0)], [2100, inject(INJ.CTRL_HANG, 0, 5000)]] },
    { id: 'wd_irq', name: 'WATCHDOG: kesmeler kapanır (IRQ_OFF) → reset', kart: true,
      desc: 'Kart bütün kesmeleri kapatıp sonsuz döngüye girer: hiçbir task çalışamaz. <b>Beklenen:</b> watchdog besleme göremez, kartı yeniden başlatır; neden "kesmeler kapalı".',
      steps: [[2000, inject(INJ.IRQ_OFF, 0, 0)]] },
    { id: 'wd_hf', name: 'HardFault: geçersiz adres → kayıt ve reset', kart: true,
      desc: 'Geçersiz adrese okuma. <b>Beklenen:</b> hata kaydı yazılır, kart yeniden başlar; neden "HardFault". Üç kez arka arkaya olursa kart bakım moduna geçer (aşağıda "Bakımdan çıkar").',
      steps: [[2000, inject(INJ.HARDFAULT, 0, 0)]] },
    { id: 'wd_assert', name: 'ASSERT: configASSERT(0) → kayıt ve reset', kart: true,
      desc: 'Kodda bir doğrulama tutmaz. <b>Beklenen:</b> dosya ve satır kaydedilir, kart yeniden başlar; neden "ASSERT".',
      steps: [[2000, inject(INJ.ASSERT, 0, 0)]] },
    { id: 'yogundeprem', name: 'Yoğun yükte deprem: 2 s\'de bir iş, 8 s sonra M 6,8',
      desc: 'İş akışı yoğunken 24 s deprem. <b>Beklenen:</b> hız %60 → %30, dar geçitler kapanır, raflardan kutu düşer, YR\'ler kutuları kaldırıp rafına koyar; fazla işler "alınmadı" sayılır, ihlal 0, sistem tıkanmaz.',
      steps: [[0, () => { setJobs(2000); $('selQuake').value = '68'; return true; }], [8000, () => { startQuake(); return true; }]] },
    { id: 'kilitdeprem', name: 'Kilitlenmede deprem: robotlar kilitlenince M 6,8 (deney)',
      desc: 'Önleme ve kartın kendi çözümü kapatılır, 2 s\'de bir iş verilir; kilitlenme sayılınca (en çok 120 s beklenir) 24 s deprem başlar. <b>Beklenen:</b> kilitlenme sürerken deprem tepkisi çalışır: kutular düşer, YR\'ler kaldırır; kilitlenme 10 s sürerse en yakın YR robotu vinçle alır; ihlal 0. Senaryo bitince normal ayara dönmek için "Kilitlenme"yi "kart önler ve çözer" yap.',
      steps: [[0, () => { $('selDl').value = '1'; setJobs(2000); $('selQuake').value = '68'; dlAt = dlCount(); return true; }],
              [1000, () => {
                const n = dlCount();
                if (n < 0 || n <= dlAt) return false;
                addEvent(0, 'Senaryo: kilitlenme sayıldı (' + n + '), deprem başlıyor', 'job');
                startQuake();
                return true;
              }, 'bekle', 120000]] }
  ];
  let scenRun = null;                        // { sc, t0, i }
  let silentUntil = 0;                       // bağlantı kopması senaryosu: bu ana kadar gönderme / alma yok
  function fillScen() {
    const s = $('selScen');
    s.textContent = '';
    SCEN.forEach((sc, i) => {
      const o = document.createElement('option');
      o.value = String(i);
      o.textContent = sc.name + (sc.kart ? ' (kart gerekir)' : '');
      s.appendChild(o);
    });
    showScen();
  }
  function showScen() {
    const sc = SCEN[+$('selScen').value];
    if (!sc) return;                              // liste henüz dolmadı
    $('scenDesc').innerHTML = '<b>Ne olur?</b> ' + sc.desc + (sc.kart && mode !== 'kart' ? ' <b>Kart gerekir:</b> simülasyonda kartın task\'ları yoktur.' : '');
    $('bScen').disabled = !running || (sc.kart && mode !== 'kart');
  }
  function runScen() {
    const sc = SCEN[+$('selScen').value];
    if (!running || (sc.kart && mode !== 'kart')) return;
    if (sc.kart && !brain.session) { status('Kart henüz hazır değil: oturum açılınca yeniden dene.'); return; }
    scenRun = { sc: sc, t0: t, i: 0 };
    addEvent(0, 'Senaryo başladı: ' + sc.name, 'job');
  }
  function scenStep() {
    if (!scenRun) return;
    const R = scenRun;
    while (R.i < R.sc.steps.length) {
      const st0 = R.sc.steps[R.i];
      if (t - R.t0 < st0[0]) return;
      if (!st0[1]() && st0[2] === 'bekle' && t - R.t0 < st0[0] + (st0[3] || 30000)) return;   // koşul tutmadı: st0[3] ms'ye (yoksa 30 s) kadar yeniden dene
      R.i++;
    }
    addEvent(0, 'Senaryonun adımları bitti: ' + R.sc.name, 'job');
    scenRun = null;
  }
  /* Kart yeniden başladı (oturum değişti): kartın ayarları açılış değerine döndü; istenen ayarlar yeniden gönderilir.
     Neden HELLO_RSP'den gelir (onHello). */
  function onBoardReset() {
    dlSent = 0;
    fleetSent = (1 << D.CARRIERS) - 1;
    addEvent(0, 'KART YENİDEN BAŞLADI: yeni oturum; sayfa yeniden bağlanıyor ve dünyayı gönderecek', 'cr');
    status('Kart yeniden başladı: HELLO, ardından açılış senkronu.');
  }
  function onHello(h) {
    if (!h) return;
    fwInfo = { fw: h.fw, map: h.map };
    const maint = h.mode === 5;
    addEvent(0, 'Kart oturumu açıldı · son reset: ' + h.resetText + ' · neden: ' + h.reasonText + ' · ardışık reset ' + h.streak +
                (maint ? ' · BAKIM MODU: iş kabul etmez, "Bakımdan çıkar"' : ''), maint ? 'cr' : 'go');
    $('bMaint').hidden = !maint;
    if (brain.hz && brain.hz() < brain.sensorHz) addEvent(0, 'Kart ' + brain.baud + ' baud: konum (SENSOR) en çok 50 Hz', 'job');
    if (running && tr) status('Koşuyor: kararlar karttan (' + tr.kind + ') · kart yeniden başladı, neden: ' + h.reasonText + (maint ? ' · BAKIM MODU' : ''));
  }

  /* ---------- taşıma (yalnız kart modu) ---------- */
  function onBytes(arr) {
    const now = performance.now();
    if (running && diag.lastRx) diag.rxGapMax = Math.max(diag.rxGapMax, now - diag.lastRx);
    diag.lastRx = now;
    if (brain && mode === 'kart' && t >= silentUntil) brain.recv(arr);   // kopma senaryosunda gelen de kaybolur
  }
  function flushTx() {
    if (!txq.length || !tr) return;
    if (t < silentUntil) { txq = []; return; }               // bağlantı kopması senaryosu: gönderilen kaybolur
    const bytes = txq;
    txq = [];
    tr.write(bytes);
  }
  async function connectSerial() {
    if (!('serial' in navigator)) { status('Bu tarayıcıda Web Serial yok: Chrome ya da Edge kullan, ya da köprüyü.'); return; }
    try {
      const port = await navigator.serial.requestPort();
      await port.open({ baudRate: 1000000 });
      const writer = port.writable.getWriter();
      const reader = port.readable.getReader();
      let open = true;
      tr = {
        kind: 'Web Serial',
        write: b => { txChain = txChain.then(() => writer.write(new Uint8Array(b))).catch(() => {}); },
        close: async () => { open = false; try { await reader.cancel(); } catch (e) { /* kapanıyor */ } reader.releaseLock(); writer.releaseLock(); await port.close(); }
      };
      (async () => {
        while (open) {
          const r = await reader.read().catch(() => ({ done: true }));
          if (r.done) break;
          onBytes(Array.from(r.value));
        }
      })();
      connected();
    } catch (e) {
      status('Bağlanılamadı: ' + e.message);
    }
  }
  function connectBridge() {
    const es = new EventSource('/rx');
    /* H-91: köprü her /rx bağlantısına kuşak verir, yalnız son kuşağın gönderimini karta yazar. Başka sekme bağlanınca bu
       sekmeye "devralindi" gelir: akış kapanır, bekleyen baytlar atılır (iki sekme hattı kapışmaz). */
    es.addEventListener('gen', e => { bridgeGen = e.data; if (bridgeBuf.length && !bridgeBusy) bridgePost(); });
    es.addEventListener('devralindi', () => { es.close(); bridgeStale(); });
    es.onmessage = e => {
      const h = e.data;
      const a = new Array(h.length / 2);
      for (let i = 0; i < a.length; i++) a[i] = parseInt(h.substr(2 * i, 2), 16);
      onBytes(a);
    };
    es.onerror = () => { if (tr && tr.kind === 'köprü' && es.readyState === 2) { status('Köprü bağlantısı koptu'); } };
    const hex = b => b.map(x => (x < 16 ? '0' : '') + x.toString(16)).join('');
    let bridgeBuf = [];
    let bridgeBusy = false;
    function bridgeStale() {
      bridgeGen = '';
      bridgeBuf = [];
      status('Köprüyü başka bir sekme aldı: bu sekme karta artık bir şey göndermiyor. Bu sekmede yeniden bağlanmak için sayfayı yenile.');
    }
    function bridgePost() {
      if (!bridgeBuf.length || !bridgeGen) { bridgeBusy = false; return; }   // kuşak gelmeden gönderilmez
      bridgeBusy = true;
      const body = hex(bridgeBuf);
      bridgeBuf = [];
      const t1 = performance.now();
      fetch('/tx', { method: 'POST', body: body, headers: { 'X-Kopru-Gen': bridgeGen } })
        .then(r => { if (r.status === 409) { es.close(); bridgeStale(); } })
        .catch(() => {})
        .then(() => { diag.postMax = Math.max(diag.postMax, performance.now() - t1); bridgePost(); });
    }
    tr = {
      kind: 'köprü',
      /* Uçuşta tek POST: o sürerken gelen baytlar birikir, bitince hepsi tek POST'la gider (H-65). */
      write: b => { bridgeBuf = bridgeBuf.concat(b); diag.postPendingMax = Math.max(diag.postPendingMax, bridgeBuf.length); if (!bridgeBusy) bridgePost(); },
      /* "Bağlantıyı kes": önce köprüye ayrıldığı bildirilir, sonra akış kapanır; köprü akışın kopmasını sayfa kapanması
         saymaz, açık kalır (yeniden "Kart · köprü" ile bağlanılır). Köprü yoksa fetch hemen düşer, akış yine kapanır. */
      close: () => fetch('/ayril', { method: 'POST', body: '', headers: { 'X-Kopru-Gen': bridgeGen } }).catch(() => {}).then(() => { es.close(); })
    };
    connected();
  }
  function setMode(m) {
    if (running) stop();
    mode = m;
    $('bSim').classList.toggle('on', m === 'sim');
    $('bSim').setAttribute('aria-pressed', String(m === 'sim'));
    $('modeBadge').textContent = m === 'sim' ? 'SİMÜLASYON' : 'KART';
    showScen();                                   // kart gerektiren senaryolar modla açılır / kapanır
  }
  function connected() {
    setMode('kart');
    status('Karta bağlı (' + tr.kind + '). Kartı sıfırla ya da karttaki RESET düğmesine bas, sonra Başlat.');
    $('bClose').disabled = false;
    $('bReset').disabled = tr.kind !== 'köprü';
    $('bSerial').disabled = true;
    $('bBridge').disabled = true;
    $('bSerial').classList.toggle('on', tr.kind === 'Web Serial');
    $('bBridge').classList.toggle('on', tr.kind === 'köprü');
  }
  async function disconnect() {
    stop();
    if (tr) await tr.close();
    tr = null;
    ['bClose', 'bReset'].forEach(id => { $(id).disabled = true; });
    ['bSerial', 'bBridge'].forEach(id => { $(id).disabled = false; $(id).classList.remove('on'); });
    setMode('sim');
    status('Karttan ayrıldı. Simülasyon hazır.');
  }
  async function resetBoard() {
    status('Kart ST-LINK ile yeniden başlatılıyor…');
    const r = await fetch('/reset', { method: 'POST', body: '', headers: { 'X-Kopru-Gen': bridgeGen } }).catch(() => null);
    status(r && r.ok ? 'Kart yeniden başladı (yeni oturum). Başlat.' : 'Reset başarısız (ST-LINK bağlı mı?)');
  }
  function status(s) { $('sConn').textContent = s; }

  /* ---------- A2: bağlantı anahtarı (sağ üst) ----------
     Kart bağlı ve oturum açıkken "Anahtarı yükle" yeni anahtarı karta KEY_SET ile gönderir (oturum anahtarıyla şifreli); ACK
     gelince PC bu anahtara geçer ve HELLO'yu yeniler. Kart anahtarı yedek SRAM'de tutar: reset ve watchdog'dan sağ çıkar, enerji
     kesilince derlenmiş anahtara döner (PC HELLO cevapsız kalınca derlenmiş anahtarı da dener). Bağlı değilken anahtar yalnız
     PC'de kaydedilir, sonraki bağlantı onunla açılır. Sayfa yenilense de kalsın diye tarayıcıda (localStorage) saklanır. */
  const KEY_STORE = 'akilliDepo.linkKey';
  const hexKey = k => Array.from(k).map(b => b.toString(16).toUpperCase().padStart(2, '0')).join('');
  const parseKey = s => (/^[0-9a-fA-F]{32}$/.test(s) ? Array.from({ length: 16 }, (_, i) => parseInt(s.substr(2 * i, 2), 16)) : null);
  let uiKey = (() => { try { return parseKey(window.localStorage.getItem(KEY_STORE) || ''); } catch (e) { return null; } })() || Array.from(window.LINK_KEY);
  function keyShow(msg) {
    $('inKey').value = hexKey(uiKey);
    $('sKey').textContent = msg || ('geçerli: ' + hexKey(uiKey).slice(0, 8) + '…');
  }
  function keyKeep(k) {
    uiKey = k;
    try { window.localStorage.setItem(KEY_STORE, hexKey(k)); } catch (e) { /* saklanamadı: yalnız bu sayfa */ }
  }
  function keyLoad() {
    const k = parseKey($('inKey').value.trim());
    if (!k) { $('sKey').textContent = '32 onaltılık hane girin (16 bayt)'; return; }
    if (mode === 'kart' && brain && brain.session) {
      $('bKey').disabled = true;
      $('sKey').textContent = 'karta gönderiliyor…';
      brain.keySet(k, ok => {
        $('bKey').disabled = false;
        if (ok) { keyKeep(k); keyShow('kart ve PC yeni anahtarda'); } else { keyShow('kart almadı: eski anahtar sürüyor'); }
      });
      return;
    }
    keyKeep(k);
    keyShow(mode === 'kart' ? 'kart bağlı değil: sonraki bağlantı bu anahtarla' : 'kaydedildi (simülasyonda şifreli hat yok)');
  }

  /* ---------- iki beyni tek görünüme çeviren yardımcılar ---------- */
  function jobIdOf(r) {
    if (!brain || !brain.dsp) return 0;
    const B = brain.dsp.rb[r];
    if (!B || !B.job) return 0;
    /* karar kaynağının türüne bakılır, moda değil: "Bağlantıyı kes"ten sonra mod simülasyona döner ama yeni koşuya
       (Başlat) kadar beyin kartın beynidir; önceden her karede TypeError atıyordu (H-79) */
    if (Array.isArray(brain.dsp.job)) {
      const J = brain.dsp.job[B.job - 1];                 // twinBrain: iş tablosu indeksi + 1
      return J ? J.id : 0;
    }
    return B.job;                                         // pcBrain: ROUTE'taki iş numarası
  }
  function dspState(r) { return brain && brain.dsp && brain.dsp.rb[r] ? brain.dsp.rb[r].state : 0; }

  /* İstasyon olayı (yükü aldı / bıraktı): fizik brain.station'ı çağırır; araya girip yük bayrağını ve iş durumunu tutar. */
  function hookStation() {
    const orig = brain.station;
    brain.station = function (r, unload, ms) {
      const id = jobIdOf(r);                              // pcBrain boşaltmada işi siler: çağrıdan önce okunur
      const at = nameOf(brain.w.robot[r].from);
      const res = orig.call(brain, r, unload, ms);
      if (!res || !res.ret) {
        addEvent(r, 'R' + r + ' ' + (unload ? 'boşaltma' : 'yükleme') + ' olayı reddedildi', 'cr');
        return res;
      }
      const J = jobs.get(id);
      if (unload) {
        if (!loaded[r]) counts.loadErr++;
        loaded[r] = false;
        counts.dropped++;
        const late = J && J.due && t - J.t0 > J.due * 1000;
        if (J) { J.state = 'bitti'; J.robot = r; J.tDone = t; J.late = late; }
        if (J && J.box) boxes[J.box].used++;
        if (late) counts.late++;
        addEvent(r, 'R' + r + ' yükü ' + (DAT[at] || at) + ' bıraktı · iş ' + id + ' bitti' + (late ? ' (son süre geçti)' : ''), late ? 'cr' : 'drop');
      } else {
        if (loaded[r]) counts.loadErr++;
        const from = J && J.robot !== r && loaded[J.robot] ? J.robot : 0;   // A6: devredilen kutu eski robottan alındı
        if (from) loaded[from] = false;
        loaded[r] = true;
        counts.picked++;
        if (J && J.box && !J.picked) takeBox(J.box);
        if (J) { J.state = 'yüklü'; J.robot = r; J.picked = true; }
        addEvent(r, 'R' + r + ' ' + (LOC[at] || at) + (from ? ' ' + rname(from) + "'in yükünü" : ' yükü') + ' aldı · iş ' + id +
                 (J ? (J.box ? ' · K' + J.box : '') + ' → ' + nameOf(J.drop) : ''), 'pick');
      }
      return res;
    };
  }
  /* Kart / dağıtıcı bir işi robota verince iş listesinde "yolda" olur. */
  function trackJobs() {
    for (const r of CARR) {
      const id = jobIdOf(r);
      const J = jobs.get(id);
      if (J && J.state === 'bekliyor') {
        J.state = 'yolda';
        J.robot = r;
        counts.assigned++;
        addEvent(r, 'İş ' + id + ' ' + RDAT[r] + ' verildi: ' + nameOf(J.pickup) + ' → ' + nameOf(J.drop), 'assign');
      }
    }
  }

  /* ---------- koşu ---------- */
  function newRun() {
    Object.assign(st, { A: null, B: null, n: {}, scenes: 0, decErr: 0, f2d: 0, stop: 0, lastScenes: [], speedMin: 100, speed: 100 });
    Object.assign(counts, { picked: 0, dropped: 0, loadErr: 0, assigned: 0, rejected: 0, late: 0 });
    for (let k = 1; k <= BOX_N; k++) boxes[k] = { n: BOX_FULL, used: 0, fills: 0 };
    faultEnd.fill(0);
    jobs.clear();
    events.length = 0;
    steps.length = 0;
    traceRecs.length = 0;
    traceDrop = 0;
    fwInfo = null;
    replay = null;
    seed = runSeed;                                                                // S3: iş dizisi tohumdan
    if (mode === 'sim') jobId = 100;                                               // aynı tohum + adımlar aynı numaraları verir; kartta sürer (eski oturumun işiyle çakışmasın)
    $('queues').innerHTML = QUEUE_EMPTY;
    $('queueCnt').textContent = '';
    dlSent = 0;                                                                    // kart açılışta önler ve çözer
    fleetSent = (1 << D.CARRIERS) - 1;                                             // kart açılışta hepsi çalışır
    stopAt.length = 0;
    scenRun = null;
    silentUntil = 0;
    $('bMaint').hidden = true;
    heapFirst = null;                                                              // TASKS: yeni koşu, yeni taban
    Object.keys(taskMaxAll).forEach(k => { delete taskMaxAll[k]; });
    loaded.fill(false);
    lastPos.fill(null);
    dwellMax.fill(0);
    $('log').textContent = '';
    $('events').textContent = '';
    if (mode === 'kart') {
      brain = PCB.pcBrain({ send: f => { txq = txq.concat(f); }, log: (txt, cls) => addLog(txt, cls), other: onTel, key: uiKey, sensorHz: +$('selHz').value,
                            jobRejected: (id, why) => jobRejected(id, why), boardReset: onBoardReset, hello: onHello });
    } else {
      brain = PHYS.twinBrain({ prevent: 1, dispatch: true, deadlock: true, quake: true, carriers: D.CARRIERS });
    }
    sim = PHYS.make(brain, { dur: 36000, events: [] });
    for (const r of CARR) sim.setSpeed(r, speedPct[r]);                           // A8: operatörün seçtiği hız
    if (brain.attach) brain.attach(sim);
    sim.q = QPHYS.attach(sim, brain, { remote: mode === 'kart', seed: runSeed + 5, event: (r, txt, kind) => addEvent(r, txt, kind) });   // tohum 7: eski ilk koşunun deprem tohumu (12)
    mHist.length = 0;
    $('bOpClear').disabled = true;
    for (const r of FLEET) {                                                       // P1..P4, YR1 / YR2 üsleri (BK1, BK2)
      sim.place(r, 12 + r, []);
      const n = 12 + r, E = D.EDGES.find(e => e.kind === D.EK.SPUR && (e.a === n || e.b === n));
      const j = E ? (E.a === n ? E.b : E.a) : n;                                   // park yuvasından bağlı kavşağa bakar
      heading[r] = Math.atan2(D.NODES[j].y - D.NODES[n].y, D.NODES[j].x - D.NODES[n].x);
    }
    hookStation();
    t = 0;
    t0 = performance.now();
    nextJob = 2000;
    behind = 0;
    brain.now = 0;
    if (mode === 'kart') {
      brain.hello();
      flushTx();
    }
    buildRobotCards();
  }
  function rnd() { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; }
  function newJob() {
    if (!sim || (mode === 'kart' && !brain.session)) return;
    const p = rnd() < 0.5 ? 0 : 8;
    const d = rnd() < 0.5 ? 4 : 12;
    const pr = rnd() < 0.2 ? 1 : 0;
    addJob(p, d, pr, (jobId % 8) + (p ? 9 : 1), 0, 0);   // kutu sıradan: rastgele dizi eskisiyle aynı kalır
  }
  /* İş: kutu k, sabit robot pin (0 seçim kartta), son süre due s (0 yok). Kartta 8 B JOB (A9). */
  function addJob(p, d, pr, k, pin, due) {
    const id = jobId++;
    jobs.set(id, { id: id, pickup: p, drop: d, prio: pr, box: k, pin: pin, due: due, picked: false, late: false, state: 'bekliyor', robot: 0, t0: t, tDone: 0 });
    const v = sim.addJob(id, p, d, pr, pin, due);
    addEvent(0, 'Yeni iş ' + id + ': K' + k + ' ' + nameOf(p) + ' → ' + nameOf(d) + (pr ? ' (acil)' : '') + (pin ? ' · ' + rname(pin) : '') +
             (due ? ' · son süre ' + due + ' s' : ''), 'job');
    if (v) jobRejected(id, ['', 'DUPLICATE', 'FULL', 'BAD_ARG'][v] || v);   // simülasyonda ret hemen döner
    return id;
  }
  function takeBox(k) {
    const B = boxes[k];
    B.n--;
    if (B.n > 0) return;
    B.n = BOX_FULL;
    B.fills++;
    addEvent(0, 'K' + k + ' boşaldı, yeniden dolduruldu (' + BOX_FULL + ' adet)', 'job');
  }

  /* ---------- komut konsolu (A9, A10, A7, A8, A14): komutlar ; ile ayrılır ---------- */
  const trUp = s => s.toLocaleUpperCase('tr').replace(/Ş/g, 'S').replace(/İ/g, 'I').replace(/Ğ/g, 'G').replace(/Ü/g, 'U').replace(/Ö/g, 'O').replace(/Ç/g, 'C');
  const robotArg = s => { const m = /^R([1-9])$/.exec(s || ''); return m && CARR.includes(+m[1]) ? +m[1] : 0; };
  const nodeArg = s => { for (let n = 0; n < D.NODES.length; n++) if (nameOf(n) === s || D.NODES[n].name === s) return n; return -1; };
  const secArg = s => { const m = /^(\d+)(S|SN|DK)$/.exec(s || ''); return m ? +m[1] * (m[2] === 'DK' ? 60 : 1) : 0; };
  /* Tek komut; dönüş: sonuç metni. Hata olursa Error atar (metni operatöre gösterilir). */
  function command(txt) {
    const a = trUp(txt).trim().split(/\s+/), c = a[0];
    const need = (ok, msg) => { if (!ok) throw new Error(msg); };
    const sent = v => (mode === 'kart' ? 'karta gönderildi' : (v ? 'uygulandı' : 'reddedildi (robot uygun değil)'));
    if (c === 'TASI') {
      const k = /^K(\d+)$/.exec(a[1] || ''), d = { T1: 4, T2: 12 }[a[2]];
      need(k && +k[1] >= 1 && +k[1] <= BOX_N, 'kutu K1–K' + BOX_N + ' olmalı');
      need(d !== undefined, 'hedef T1 ya da T2 olmalı');
      let pin = 0, due = 0;
      for (const x of a.slice(3)) {
        if (robotArg(x)) pin = robotArg(x);
        else if (secArg(x)) due = secArg(x);
        else need(false, 'anlaşılmadı: ' + x);
      }
      need(due <= 65535, 'son süre en çok 65535 s');
      const id = addJob(boxAt(+k[1]), d, 0, +k[1], pin, due);
      return 'iş ' + id + ' eklendi';
    }
    if (c === 'GIT') {
      const r = robotArg(a[1]), n = nodeArg(a[2]);
      need(r && n >= 0, 'kullanım: GIT R3 B2');
      return rname(r) + ' → ' + a[2] + ': ' + sent(brain.goto(r, n));
    }
    if (c === 'DEVRET') {
      const r = robotArg(a[1]), q = a[2] === 'HIZLI' ? 0xFE : robotArg(a[2]);
      need(r && q && q !== r, 'kullanım: DEVRET R3 R2 ya da DEVRET R3 HIZLI');
      return rname(r) + ' işi → ' + (q === 0xFE ? 'daha hızlı robot' : rname(q)) + ': ' + sent(brain.move(r, q));
    }
    if (c === 'HIZ') {
      const r = robotArg(a[1]), v = +a[2];
      need(r && v >= 10 && v <= 200, 'kullanım: HIZ R2 120 (yüzde 10–200)');
      setSpeed(r, v);
      return rname(r) + ' en yüksek hız %' + v;
    }
    if (c === 'ARIZA') {
      const r = robotArg(a[1]);
      need(r && a[2], 'kullanım: ARIZA R3 MOTOR 60s ya da ARIZA R3 YOK');
      if (a[2] === 'YOK') { clearFault(r); return rname(r) + ' arızası kaldırıldı'; }
      let f = 0, dur = 0;
      for (const x of a.slice(2)) {
        if (FAULT[x]) f |= FAULT[x];
        else if (secArg(x)) dur = secArg(x);
        else need(false, 'anlaşılmadı: ' + x);
      }
      need(f, 'arıza türü: MOTOR, SENSOR, OTOPILOT, ILETISIM, BATARYA');
      sim.fault(r, f);
      faultEnd[r] = dur ? t + dur * 1000 : 0;
      addEvent(r, rname(r) + ' ARIZA: ' + faultName(f) + (dur ? ' · ' + dur + ' s' : ' · süresiz') + '; kart DIAG\'dan görür, işi boştaki robota geçer', 'cr');
      return rname(r) + ' arızalı (' + faultName(f) + ')';
    }
    if (c === 'DUR') { stopAll(); return 'bütün robotlar durduruldu'; }
    if (c === 'DEVAM') {
      CARR.forEach(r => { stopAt[r] = undefined; });
      brain.resume(0xFF);
      addEvent(0, 'Bütün robotlar için devam istendi', 'go');
      return 'devam istendi';
    }
    throw new Error('bilinmeyen komut: ' + (c || '(boş)'));
  }
  function runCmd() {
    if (!running || (mode === 'kart' && !brain.session)) { cmdShow('önce Başlat (kartta oturum açılmalı)', true); return; }
    const out = [];
    let bad = false;
    for (const part of $('inCmd').value.split(';').map(s => s.trim()).filter(Boolean)) {
      try { out.push(command(part)); rec('komut', part); } catch (e) { out.push(part + ': ' + e.message); bad = true; }
    }
    cmdShow(out.join(' · ') || 'komut yok', bad);
    if (!bad) $('inCmd').value = '';
  }
  function cmdShow(s, bad) { $('sCmd').textContent = s; $('sCmd').className = 'stat cmdst' + (bad ? ' cr' : ''); }
  function clearFault(r) {
    faultEnd[r] = 0;
    if (!sim.bots[r].faults) return;
    sim.fault(r, 0);
    addEvent(r, rname(r) + ' arızası bitti: kart onu yeniden iş alabilir sayar', 'go');
  }
  function setSpeed(r, v) {
    speedPct[r] = v;
    if (sim) sim.setSpeed(r, v);
    const s = cardEls[r] && cardEls[r].spd;
    if (s) { if (!s.querySelector('option[value="' + v + '"]')) s.add(new Option(v + ' %', v)); s.value = String(v); }
  }
  /* Robot kartındaki hız seçimi (A8). */
  function cardSpeed(r, v) {
    setSpeed(r, v);
    addEvent(r, rname(r) + ' en yüksek hız %' + v, 'job');
  }
  function stopAll() {
    if (!running) return;
    brain.stopReq(0xFF);                       // kartta STOP_REQ 0xFF; yoldan çekme (K-26) yalnız tek robot STOP'unda
    addEvent(0, 'Operatör bütün robotları durdurdu (STOP ALL); DEVAM komutu ya da kartlardaki DEVAM sürdürür', 'stop');
  }
  /* Karar kaynağı işi almadı (iş tablosu 32 dolu: kartta NACK QUEUE_FULL, simülasyonda FULL). İş bekleyenlerde kalmaz,
     reddedilen sayılır; yoğun iş akışında deprem yavaşlatınca olur (H-77). */
  function jobRejected(id, why) {
    const J = jobs.get(id);
    if (!J || J.state !== 'bekliyor') return;
    J.state = 'red';
    counts.rejected++;
    const full = why === 'QUEUE_FULL' || why === 'FULL';
    addEvent(0, 'İş ' + id + ' alınmadı: ' + (full ? 'iş tablosu dolu (32)' : String(why)), 'cr');
  }
  function step() {
    if (!running) return;
    const pnow = performance.now();
    if (diag.lastStep) diag.stepGapMax = Math.max(diag.stepGapMax, pnow - diag.lastStep);
    diag.lastStep = pnow;
    const real = pnow - t0;
    let n = 0;
    while (t + 10 <= real && n < 300) {
      replayStep();                                                            // S3: kaydedilmiş adımlar kaydedildikleri tikte
      t += 10;
      n++;
      brain.now = t;
      const dlWant = +$('selDl').value;                                        // K-24 deneyi: önleme ve kartın çözümü kapalı
      if ((dlWant !== dlSent || fleetWant !== fleetSent) && (mode !== 'kart' || brain.session)) {
        brain.config(dlWant ? 0 : 1, dlWant, fleetWant, t);                    // CONFIG: önleme, flags b0 resolve_off, fleet (K-25)
        if (dlWant !== dlSent) addEvent(0, dlWant ? 'Deney: önleme ve kartın kilitlenme çözümü kapalı; kilitlenme 10 s sürerse YR kurtarır' :
                                                   'Kilitlenme: kart önler ve çözer (normal)', 'job');
        dlSent = dlWant;
        fleetSent = fleetWant;
      }
      scenStep();
      for (const r of CARR) if (faultEnd[r] && t >= faultEnd[r]) clearFault(r);   // A7: süreli arıza
      const every = +$('selJobs').value;
      if (every && t >= nextJob) {
        nextJob = t + every;
        newJob();
      }
      if (t % 20 === 0) {
        sim.step();
        trackJobs();
        if (t % 200 === 0) { mHist.push(sim.q.M); if (mHist.length > 200) mHist.shift(); }
        st.speed = Math.round(sim.speed * 100);
        st.speedMin = Math.min(st.speedMin, st.speed);
      }
    }
    behind = Math.max(0, real - t);
    flushTx();
  }
  function start() {
    const s = Math.floor(+$('inSeed').value);
    runSeed = s >= 1 && s <= 2147483646 ? s : 7;
    $('inSeed').value = String(runSeed);
    profile = { isAraligiMs: +$('selJobs').value, depremM10: +$('selQuake').value, kilitlenmeDeneyi: +$('selDl').value, sensorHz: +$('selHz').value,
                hizYuzde: CARR.map(r => speedPct[r]), filo: fleetWant };
    newRun();
    running = true;
    $('bStart').disabled = true;
    $('bJson').disabled = false;
    $('bCsv').disabled = false;
    ['bStop', 'bJob', 'bStopAll', 'bCmd'].forEach(id => { $(id).disabled = false; });
    $('bQuake').disabled = false;
    showScen();
    status(mode === 'kart' ? 'Koşuyor: kararlar karttan (' + tr.kind + ').' : 'Koşuyor: simülasyon, kararlar kartın JS eşinden (kart yok).');
  }
  function stop() {
    running = false;
    $('bStart').disabled = false;
    ['bStop', 'bJob', 'bQuake', 'bScen', 'bStopAll', 'bCmd'].forEach(id => { $(id).disabled = true; });
    scenRun = null;
    if (mode === 'kart' && tr) status('Durdu: kart 500 ms sonra güvenli moda (SAFE) geçer. Yeni koşu için Kartı sıfırla / RESET, sonra Başlat.');
    else status('Durdu. Başlat yeni bir koşu açar.');
  }
  /* Deprem: simülasyonda PC üretir; kart modunda karta INJECT QUAKE gider (seviyeyi kart verir), PC aynı M(t)'yi izler. */
  function startQuake() {
    if (!running || !sim || sim.q.quake) return;
    const peak = +$('selQuake').value, dur = 24000;
    if (mode === 'kart') {
      if (!brain.session) { status('Kart henüz hazır değil: oturum açılınca yeniden dene.'); return; }
      brain.inject(1, peak, dur);
    }
    sim.q.start(peak, dur);
  }
  /* Robot seçimi (K-25): seçilmeyen taşıyıcı iş almaz; yüksüzse işi sıraya döner ve parka gider, yüklüyse yüküyle
     parka gider; yeniden seçilince önce yükü teslim eder. Karar kartta (CONFIG fleet), simülasyonda JS eşinde. */
  function toggleRobot(r) {
    fleetWant ^= 1 << (r - 1);
    const on = (fleetWant >> (r - 1)) & 1;
    if (cardEls[r] && cardEls[r].sel) {
      cardEls[r].sel.setAttribute('aria-pressed', on ? 'true' : 'false');
      cardEls[r].sel.textContent = on ? 'Çalışsın' : 'Çalışmıyor';
    }
    addEvent(r, rname(r) + (on ? ' yeniden çalışıyor' + (loaded[r] ? ': önce yükünü teslim edecek' : '') :
                             ' seçimden çıkarıldı: ' + (loaded[r] ? 'yüküyle parka gidiyor, yük üstünde kalır' : 'işi sıraya döner, parka gidiyor')), on ? 'go' : 'stop');
  }
  function haltRobot(r) {
    if (!running) return;
    brain.stopReq(r);                          // kartta STOP_REQ; simülasyonda JS eşi robotu tutar ve 5 s sayar (K-26)
    if (r < D.YR_FIRST) stopAt[r] = t;
    addEvent(r, rname(r) + ' operatör tarafından durduruldu' + (r < D.YR_FIRST ? '; yolu kapatıyorsa 5 s sonra kurtarıcı yoldan çeker' : ''), 'stop');
  }
  function resumeRobot(r) {
    if (!running) return;
    stopAt[r] = undefined;
    brain.resume(r);                           // kartta RESUME_REQ; simülasyonda JS eşi
    addEvent(r, rname(r) + ' için devam istendi', 'go');
  }
  function rname(r) { return r >= 7 ? 'YR' + (r - 6) : 'R' + r; }
  /* K-24: r'yi kurtarmaya giden ya da taşıyan YR (yoksa 0). */
  function rescuerOf(r) {
    for (const y of [7, 8]) { const T = sim.q.yrTask(y); if (T && T.rescue === r) return y; }
    return 0;
  }
  function addLog(txt, cls) {
    const li = document.createElement('li');
    li.className = cls || '';
    li.textContent = sec(t) + '  ' + txt;
    const ol = $('log');
    ol.appendChild(li);
    while (ol.children.length > 80) ol.removeChild(ol.firstChild);
  }
  function addEvent(r, txt, kind) {
    events.push({ t: t, r: r, txt: txt, kind: kind });
    const li = document.createElement('li');
    li.className = 'ev-' + kind;
    li.style.setProperty('--rc', r ? RCOL[r] : '#8597AF');
    const tm = document.createElement('time');
    tm.textContent = sec(t);
    li.appendChild(tm);
    li.appendChild(document.createTextNode(txt));
    const ol = $('events');
    ol.insertBefore(li, ol.firstChild);
    while (ol.children.length > 14) ol.removeChild(ol.lastChild);
  }

  /* ---------- koşu kaydı, dışa aktarma ve oynatma (S3, S16) ---------- */
  function rec(a, v) { if (running) steps.push({ t: t, a: a, v: v }); }
  function recShow(s, bad) { $('sRec').textContent = s; $('sRec').className = 'stat' + (bad ? ' cr' : ''); }
  const OPT_IDS = ['selJobs', 'selDl', 'selHz', 'selQuake'];
  /* Kayıttaki ayarı listeye yazar; listede olmayan değer ya da alan yok sayılır (dosya başka bir sürümden olabilir). */
  function setOpt(id, v) {
    if (!OPT_IDS.includes(id) || !Array.from($(id).options).some(o => +o.value === +v)) return false;
    $(id).value = String(v);
    return true;
  }
  /* A3: SENSOR sıklığı koşu sırasında da değişir. */
  function hzChange() {
    if (!brain || !brain.setHz) return;
    const want = +$('selHz').value, hz = brain.setHz(want);
    addEvent(0, 'Konum (SENSOR) ' + hz + ' Hz' + (hz < want ? ' · kart 1 Mbaud\'dan yavaş: en çok 50 Hz' : ''), 'job');
  }
  function opClear() { if (sim && sim.q) sim.q.operatorClear(sim.q.obs.find(o => o.id === sim.q.suggest)); }
  /* Kaydedilmiş adımı uygular: kaydederken çağrılan işlevlerin aynısı. */
  function doStep(s) {
    const v = s.v;
    if (s.a === 'komut') {
      try { command(String(v)); } catch (e) { addEvent(0, 'Oynatma: "' + v + '" uygulanamadı: ' + e.message, 'cr'); }
    } else if (s.a === 'is') newJob();
    else if (s.a === 'deprem') { setOpt('selQuake', v); startQuake(); }
    else if (s.a === 'senaryo') { if (SCEN[v]) { $('selScen').value = String(v); showScen(); runScen(); } }
    else if (s.a === 'stop') { if (FLEET.includes(v)) haltRobot(v); }
    else if (s.a === 'devam') { if (FLEET.includes(v)) resumeRobot(v); }
    else if (s.a === 'stopall') stopAll();
    else if (s.a === 'secim') { if (CARR.includes(v)) toggleRobot(v); }
    else if (s.a === 'hiz') { if (CARR.includes(v[0]) && v[1] >= 10 && v[1] <= 200) cardSpeed(v[0], v[1]); }
    else if (s.a === 'ayar') { if (setOpt(v[0], v[1]) && v[0] === 'selHz') hzChange(); }
    else if (s.a === 'engel') opClear();
  }
  function replayStep() {
    if (!replay) return;
    while (replay.i < replay.steps.length && replay.steps[replay.i].t <= t) {
      const s = replay.steps[replay.i++];
      steps.push(s);                                       // oynatılan koşunun kaydı da aynı adımları taşır
      doStep(s);
    }
    if (replay.i >= replay.steps.length) {
      replay = null;
      recShow('Oynatma bitti: kaydın ' + steps.length + ' adımı uygulandı. Koşu sürüyor; aynı anda dışa aktarılan kayıt aslıyla karşılaştırılabilir.');
    }
  }
  /* Kayıt: tohum ve profille yeniden başlatır, adımları sırayla uygular. Simülasyonda koşu aynısıdır; kartta zamanlama değişebilir. */
  function startReplay(K) {
    if (!K || K.bicim !== REC_FORMAT || !Array.isArray(K.adimlar) || !K.profil) { recShow('Bu dosya bir koşu kaydı değil (bicim: ' + REC_FORMAT + ')', true); return false; }
    const P = K.profil;
    if (running) stop();
    $('inSeed').value = String(K.tohum);
    setOpt('selJobs', P.isAraligiMs);
    setOpt('selQuake', P.depremM10);
    setOpt('selDl', P.kilitlenmeDeneyi);
    setOpt('selHz', P.sensorHz);
    CARR.forEach((r, i) => { const v = P.hizYuzde ? +P.hizYuzde[i] : 100; speedPct[r] = v >= 10 && v <= 200 ? v : 100; });
    fleetWant = (P.filo >>> 0) & ((1 << D.CARRIERS) - 1);
    start();
    const ok = s => s && typeof s.t === 'number' && typeof s.a === 'string';
    replay = { steps: K.adimlar.filter(ok).sort((a, b) => a.t - b.t), i: 0 };
    recShow('Oynatılıyor: tohum ' + runSeed + ', ' + replay.steps.length + ' adım' + (K.kaynak !== (mode === 'kart' ? 'kart' : 'simulasyon') ? ' (kayıt ' + K.kaynak + ' kaynağından)' : '') + '.');
    return true;
  }
  function loadReplay(file) {
    const fr = new FileReader();
    fr.onload = () => {
      let K = null;
      try { K = JSON.parse(fr.result); } catch (e) { recShow('Kayıt okunamadı: dosya JSON değil', true); return; }
      startReplay(K);
    };
    fr.readAsText(file);
  }
  function traceRow(r) {
    return { oturum: r.s, seq: r.seq, tick_ms: r.ms, aktor: ACTOR[r.a] || r.a, olay: TE_NAME[r.e] || r.e, robot: r.r, kaynak: r.x, sonuc: r.res, arg: r.arg };
  }
  /* Koşu kaydı: firmware sürümü, tohum, yük profili, adımlar, olaylar, işler ve kartın iz kayıtları. */
  function record() {
    return {
      bicim: REC_FORMAT, surum: 1, disaAktarma: new Date().toISOString(), kaynak: mode === 'kart' ? 'kart' : 'simulasyon',
      firmware: mode === 'kart' ? (fwInfo ? fwInfo.fw : 'bilinmiyor (HELLO_RSP gelmedi)') : 'yok (kararlar kartın JS eşinde)',
      harita: { surum: fwInfo ? fwInfo.map : null, dugum: D.NODES.length, kenar: D.EDGES.length, tasiyici: D.CARRIERS },
      oturum: brain && brain.session ? brain.session : 0, tohum: runSeed, profil: profile, sure_ms: t, adimlar: steps.slice(),
      olaylar: events.map(e => ({ t: e.t, robot: e.r, tur: e.kind, metin: e.txt })),
      isler: Array.from(jobs.values()).map(J => ({ id: J.id, kutu: J.box, yukleme: nameOf(J.pickup), teslim: nameOf(J.drop), acil: J.prio, sabitRobot: J.pin,
        sonSure_s: J.due, durum: J.state, robot: J.robot, t0: J.t0, bitis: J.tDone, gec: J.late })),
      sayaclar: Object.assign({}, counts), saglik: { A: st.A, B: st.B },
      iz: { kayitlar: traceRecs.map(traceRow), sayfadaAtilan: traceDrop, halkadaEzilen: st.A ? st.A.trace_lost : null }
    };
  }
  /* CSV (; ayraçlı, Excel için BOM): önce meta satırları, sonra adımlar ve olaylar zamana göre, en sonda kartın izi. */
  function csvText() {
    const K = record();
    const q = x => '"' + String(x === undefined || x === null ? '' : x).replace(/"/g, '""') + '"';
    const rows = [['tur', 't_ms', 'robot', 'ad', 'deger']];
    [['bicim', K.bicim], ['kaynak', K.kaynak], ['firmware', K.firmware], ['harita_surum', K.harita.surum], ['oturum', K.oturum], ['tohum', K.tohum],
     ['sure_ms', K.sure_ms]].forEach(m => rows.push(['meta', '', '', m[0], m[1]]));
    Object.keys(K.profil || {}).forEach(k => rows.push(['profil', '', '', k, JSON.stringify(K.profil[k])]));
    const tl = K.adimlar.map((s, i) => ({ t: s.t, k: 0, i: i, row: ['adim', s.t, '', s.a, s.v === undefined ? '' : JSON.stringify(s.v)] }))
      .concat(K.olaylar.map((e, i) => ({ t: e.t, k: 1, i: i, row: ['olay', e.t, e.robot || '', e.tur, e.metin] })));
    tl.sort((a, b) => a.t - b.t || a.k - b.k || a.i - b.i).forEach(x => rows.push(x.row));
    K.iz.kayitlar.forEach(r => rows.push(['iz', '', r.robot, r.olay, 'oturum=' + r.oturum + ' seq=' + r.seq + ' tick_ms=' + r.tick_ms + ' aktor=' + r.aktor +
      ' kaynak=' + r.kaynak + ' sonuc=' + r.sonuc + ' arg=' + r.arg]));
    return '\ufeff' + rows.map(r => r.map(q).join(';')).join('\r\n') + '\r\n';
  }
  function download(kind) {
    if (!sim) return;
    const d = new Date(), p2 = x => String(x).padStart(2, '0');
    const name = 'kosu_tohum' + runSeed + '_' + d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) + '_' + p2(d.getHours()) + p2(d.getMinutes()) + p2(d.getSeconds());
    const text = kind === 'json' ? JSON.stringify(record(), null, 1) : csvText();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: kind === 'json' ? 'application/json' : 'text/csv;charset=utf-8' }));
    a.download = name + '.' + kind;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    recShow(a.download + ' indirildi: ' + steps.length + ' adım, ' + events.length + ' olay' + (mode === 'kart' ? ', ' + traceRecs.length + ' iz kaydı' : '') + '.');
  }

  /* ---------- rezervasyon tablosu ve kuyruklar (S16) ---------- */
  const RS_TR = [['boş', ''], ['ayrıldı', 'wr'], ['dolu', 'ok'], ['belirsiz', 'cr']];
  function cellRow(tb, cells, cls) {
    const tr = document.createElement('tr');
    cells.forEach((c, k) => { const td = document.createElement('td'); td.innerHTML = c; if (cls && cls[k]) td.className = cls[k]; tr.appendChild(td); });
    tb.appendChild(tr);
  }
  /* Boş olmayan kaynaklar: simülasyonda JS eşinin tablosu, kartta kartın GRANT ve olaylarından tutulan ayna. */
  function updateRsv() {
    const w = brain && sim ? brain.w : null;
    if (!w) return;
    const tb = $('rsv'), busy = [];
    for (let x = 0; x < w.rs.length; x++) if (w.rs[x]) busy.push(x);
    $('rsvNote').textContent = busy.length + ' / ' + w.rs.length + ' kaynak dolu · ' + (mode === 'kart' ? 'kartın izinlerinin PC aynası' : 'JS eşinin tablosu');
    tb.textContent = '';
    if (!busy.length) cellRow(tb, ['Bütün kaynaklar boş', '', '']);
    busy.forEach(x => { const S = RS_TR[w.rs[x]] || [String(w.rs[x]), '']; cellRow(tb, [D.res_name(x), S[0], w.ro[x] ? rname(w.ro[x]) : '-'], ['', S[1], '']); });
  }
  const QUEUES = [['cmd_q', 16, 'cmd_q_max'], ['sensor_q', 64, 'sensor_q_max'], ['diag_q', 16, ''], ['tx_ctrl_q', 32, 'tx_ctrl_max']];   // app_config.h *_LEN
  function updateQueues() {
    const A = st.A, B = st.B;
    if (mode !== 'kart' || !B) return;                      // simülasyonda kartın kuyrukları yok: ilk metin kalır
    const tb = $('queues');
    tb.textContent = '';
    QUEUES.forEach((Q, i) => {
      const now = B.q_now ? B.q_now[i] : null, pc = now === null ? 0 : Math.round(100 * now / Q[1]);
      cellRow(tb, [Q[0], now === null ? '-' : String(now), Q[2] ? String(B[Q[2]]) : '-', String(Q[1]),
        '<span class="bar" style="width:' + Math.max(1, pc) + 'px"></span>' + pc + ' %'], ['', '', '', '', pc >= 75 ? 'cr' : (pc >= 50 ? 'wr' : '')]);
    });
    $('queueNote').textContent = B.q_now ? 'HEALTH B, 400 ms\'de bir' : 'kartın firmware\'i anlık doluluğu göndermiyor (eski HEALTH B)';
    $('queueCnt').textContent = (A ? 'birleştirilen SENSOR ' + A.sensor_drop + ' · cmd_q dolu ' + A.cmd_full + ' · tx dolu ' + A.tx_full + ' · iz halkasında ezilen ' + A.trace_lost + ' · ' : '') +
      'atılan DIAG ' + B.diag_drop + ' · iz kilidi zaman aşımı ' + B.tlock + ' · gecikme kilidi zaman aşımı ' + B.llock +
      (B.latLost !== null ? ' · ezilen gecikme örneği ' + B.latLost + ' karar / ' + B.latRxLost + ' rx' : '') + ' · sayfaya gelen iz ' + traceRecs.length +
      (traceDrop ? ' (sayfada atılan ' + traceDrop + ')' : '');
  }

  /* ---------- sahne modeli ---------- */
  /* Robot şeritte, önündeki engelin dibinde mi (deprem fiziğinin sınırına varmış): engel ya da null. */
  function blockedObs(b) {
    const p = b.pose;
    if (p.k !== 'lane' || !sim.q) return null;
    const o = sim.q.obsOn(p.e);
    if (!o) return null;
    const lim = QPHYS.obsC(p.e, p.d, o.pos) - QPHYS.OBS_GAP;
    return p.c <= lim + 0.01 && p.c >= lim - 0.5 ? o : null;
  }
  /* YR'nin görevi (kartın ya da JS eşinin kararı) ve kutusu. */
  function yrState(r) {
    const b = sim.bots[r], T = sim.q.yrTask(r), nb = sim.q.bin[r].length;
    if (T.rescue) {                                   // K-24 kurtarma: vinç noktası → vinç → park kavşağı → bırakma
      const v = rname(T.rescue);
      if (b.qWinch > 0) return ['Vinçle çekiyor: ' + v + ' · ' + Math.ceil(b.qWinch) + ' s', 'work'];
      if (b.qDrop > 0) return ['Parka bırakıyor: ' + v + ' · ' + Math.ceil(b.qDrop) + ' s', 'work'];
      if (T.phase === 4 || T.phase === 5) return ['Taşıyor: ' + v + (T.x < D.NODES.length ? ' → ' + D.NODES[T.x].name + ' kavşağı' : ''), 'go'];
      return ['Kurtarmaya gidiyor: ' + v + (T.x < D.NODES.length ? ' (' + D.NODES[T.x].name + ')' : ''), 'go'];
    }
    if ((T.phase === 1 || T.phase === 2) && T.e < D.EDGES.length) return [edgeName(T.e) + ' engeline gidiyor (' + D.NODES[T.x].name + ' ucundan)', 'go'];
    if (T.phase === 3) { const k = D.RACKS.findIndex(rk => rk.restock === T.x); return ['Kutuları ' + RAF_DAT[k] + ' götürüyor' + (nb ? ' (' + nb + ' kutu)' : ''), 'go']; }
    if (b.pose.k === 'node' && b.pose.n === 12 + r) return [nb ? 'Üste, ' + nb + ' kutu taşıyor' : 'Üste, hazır', 'idle'];
    return ['Üssüne dönüyor', 'go'];
  }
  function robotState(r) {
    const b = sim.bots[r];
    const R = brain.w.robot[r];
    const ds = dspState(r);
    const J = jobs.get(jobIdOf(r));
    const at = nameOf(R.from);
    if (!isYR(r)) {                                   // K-24 / K-26: kurban
      const y = b.carried || rescuerOf(r);
      const rs = b.carried ? rname(b.carried) + ' platformunda taşınıyor' :
                 (y ? (sim.bots[y].qWinch > 0 ? rname(y) + ' vinçle platformuna alıyor' : rname(y) + ' kurtarmaya geliyor') : '');
      if (b.faults) {                               // A7: arızalı robot kıpırdamaz, yolu kapatıyorsa YR parka taşır
        const left = faultEnd[r] ? ' · ' + Math.max(0, Math.ceil((faultEnd[r] - t) / 1000)) + ' s' : '';
        return ['ARIZA: ' + faultName(b.faults) + left + (rs ? ' · ' + rs : (b.push ? ' · YR yuvaya itiyor' : '')), 'stop'];
      }
      if (b.hold) {
        const left = stopAt[r] !== undefined ? Math.ceil((5000 - (t - stopAt[r])) / 1000) : 0;
        const inPark = b.pose.k === 'node' && D.NODES[b.pose.n].type === D.NODE.PARK;
        return ['Durduruldu' + (rs ? ' · ' + rs : (b.push ? ' · YR yuvaya itiyor' : (inPark ? ' · parkta (DEVAM ile çalışır)' :
                (left > 0 ? ' · ' + left + ' s sonra yoldan çekilir' : '')))), 'stop'];
      }
      if (rs) return [(b.carried ? '' : 'Kilitlendi, ') + rs + (b.carried ? ' (kurtarma)' : ''), b.carried ? 'work' : 'wait'];
      if (!((fleetWant >> (r - 1)) & 1)) {
        const atPark = b.pose.k === 'node' && D.NODES[b.pose.n].type === D.NODE.PARK;
        return ['Seçili değil · ' + (atPark ? 'parkta' : 'parka gidiyor') + (loaded[r] ? ', yük üstünde' : ''), atPark ? 'idle' : 'go'];
      }
    }
    if (b.hold) return ['Durduruldu', 'stop'];
    if (b.qWork > 0) { const o = sim.q.obsOn(b.pose.e); return [(o && o.kind === 1 ? 'Hasarı denetliyor' : 'Kutuyu kaldırıyor') + ' · ' + Math.ceil(b.qWork) + ' s', 'work']; }
    if (b.qStock > 0) return [RAF_DAT[b.qRack] + ' kutu koyuyor · ' + Math.ceil(b.qStock) + ' s', 'work'];
    if (b.dwell > 0) return [b.dwellKind === 'unload' ? (LOC[at] || at) + ' boşaltıyor' : (LOC[at] || at) + ' yükleniyor', 'work'];
    const ob = blockedObs(b);
    if (ob) return [b.pose.safe ? 'Güvenlik şeridinde, YR geçsin diye bekliyor' : (ob.kind === 1 ? 'Önünde zemin hasarı, bekliyor' : 'Önüne kutu düştü, bekliyor'), 'wait'];
    if (isYR(r)) {
      const y = yrState(r);
      return b.wait && y[1] !== 'idle' ? [y[0] + ' · yol izni bekliyor', 'wait'] : y;
    }
    let s = null;
    if (ds === DS.TO_PICKUP && J) s = (DAT[nameOf(J.pickup)] || nameOf(J.pickup)) + ' gidiyor';
    else if (ds === DS.TO_DROP && J) s = (DAT[nameOf(J.drop)] || nameOf(J.drop)) + ' götürüyor';
    else if (loaded[r] && J) s = (DAT[nameOf(J.drop)] || nameOf(J.drop)) + ' götürecek';
    else if (ds === DS.TO_PARK) s = 'Parka dönüyor';
    else if (b.pose.k === 'node' && D.NODES[b.pose.n].type === D.NODE.PARK) s = 'Parkta, boşta';
    else s = 'Boşta';
    if (b.wait && s !== 'Parkta, boşta') {
      if (b.wait === 'BUSY' && b.owner) return [s + ' · ' + rname(b.owner) + ' geçsin diye bekliyor', 'wait'];
      return [s + ' · yol izni bekliyor', 'wait'];
    }
    return [s, 'go'];
  }
  /* Araç açısı yolun yönünden: şeritte gidiş yönü, yuva bağlantısında yuvaya / kavşağa doğru; kutuda son yön korunur
     (hareketten hesaplanınca şeritten kutuya geçişte çapraz duruyordu). */
  function poseHeading(p, prev) {
    if (p.k === 'lane') {
      const E = D.EDGES[p.e], A = D.NODES[E.a], B = D.NODES[E.b];
      const a = Math.atan2(B.y - A.y, B.x - A.x);
      return p.d === 0 ? a : a + Math.PI;
    }
    if (p.k === 'spur') {
      const M = D.NODES[p.m], S = D.NODES[p.slot];
      return p.toSlot ? Math.atan2(S.y - M.y, S.x - M.x) : Math.atan2(M.y - S.y, M.x - S.x);
    }
    return prev;
  }
  function model() {
    const w = brain ? brain.w : null;
    const robots = [];
    if (sim) {
      for (const r of FLEET) {
        const b = sim.bots[r];
        if (!b.active) continue;
        const p = sim.pos(r);
        heading[r] = poseHeading(b.pose, heading[r]);
        const R = w.robot[r];
        const path = [p];
        if (R.goal !== D.NODE_NONE || R.route.length) {
          if (b.pose.k !== 'node' || b.pose.n !== R.from) path.push([D.NODES[R.from].x, D.NODES[R.from].y]);
          R.route.forEach(n => path.push([D.NODES[n].x, D.NODES[n].y]));
        }
        if (b.dwell > 0) dwellMax[r] = Math.max(dwellMax[r], b.dwell); else dwellMax[r] = 0;
        const id = jobIdOf(r), J = jobs.get(id);
        let flag = J ? 'İş ' + id + ' · ' + nameOf(J.pickup) + ' → ' + nameOf(J.drop) : (dspState(r) === DS.TO_PARK ? 'Parka' : null);
        if (isYR(r)) {
          const T = sim.q.yrTask(r);                  // kurtarma görevinde e = 255 (engel yok): edgeName çağrılmaz
          flag = T.rescue ? 'Kurtarma · ' + rname(T.rescue) :
                 ((T.phase === 1 || T.phase === 2) && T.e < D.EDGES.length ? 'Engel · ' + edgeName(T.e) : (T.phase === 3 ? 'Rafa koy' : 'Üs'));
        }
        const dw = b.qStock > 0 ? 1 - b.qStock / b.qStockMax : (b.dwell > 0 ? 1 - b.dwell / Math.max(dwellMax[r], 0.001) : 0);
        robots.push({ r: r, x: p[0], y: p[1], ang: heading[r], loaded: loaded[r], yr: isYR(r), hold: !!b.hold,
          wait: !!b.wait && b.dwell <= 0 && !(b.qStock > 0) && !(b.qWork > 0), dwell: dw, blocked: !!blockedObs(b) && !b.pose.safe,
          bin: isYR(r) ? sim.q.bin[r].length : 0, path: path, flag: flag, selected: selected === r });
      }
    } else {
      for (const r of FLEET) {
        const n = D.NODES[12 + r];
        robots.push({ r: r, x: n.x, y: n.y, ang: heading[r], loaded: false, yr: isYR(r), path: null, selected: selected === r });
      }
    }
    const q = sim ? sim.q : null;
    const obs = q ? q.obs.map(o => {
      const pt = q.obsPt(o), E = D.EDGES[o.e], A = D.NODES[E.a], B = D.NODES[E.b];
      let work = 0;
      for (let r = D.YR_FIRST; r <= D.W_ROBOTS; r++) {
        const b = sim.bots[r];
        if (b.qWork > 0 && b.pose.k === 'lane' && b.pose.e === o.e) work = 1 - b.qWork / b.qWorkMax;
      }
      return { x: pt[0], y: pt[1], kind: o.kind, id: o.id, seed: o.seed, ang: Math.atan2(B.y - A.y, B.x - A.x), work: work };
    }) : [];
    return { robots: robots, rs: w ? w.rs : null, ro: w ? w.ro : null, closed: w ? w.closed : null, stock: q ? q.stock.slice() : [8, 8, 8, 8], obs: obs,
      quake: q ? { M: q.M, level: q.level, speed: st.speed, obs: q.obs.length, active: !!q.quake, rising: !!q.quake && sim.t * 1000 - q.quake.t0 < q.quake.dur / 2 } : null,
      reduce: reduceMotion, selected: selected };
  }

  /* ---------- robot kartları ve iş listesi ---------- */
  const cardEls = [];
  function buildRobotCards() {
    const box = $('robots');
    box.textContent = '';
    cardEls.length = 0;
    for (const r of FLEET) {
      const c = document.createElement('div');
      c.className = 'rc';
      c.style.setProperty('--rc', RCOL[r]);
      c.innerHTML = '<button type="button" class="rc-head" aria-label="' + rname(r) + ' rotasını haritada göster"><i></i><b>' + rname(r) + '</b><span class="st"></span></button>' +
        '<div class="rc-job"></div><div class="rc-btn"><button type="button" class="mini stop">STOP</button><button type="button" class="mini go">DEVAM</button>' +
        (isYR(r) ? '' : '<button type="button" class="mini sel" aria-pressed="true" title="Bu robot iş alsın mı (K-25)">Çalışsın</button>') + '</div>' +
        (isYR(r) ? '' : '<label class="spd">En yüksek hız <select aria-label="' + rname(r) + ' en yüksek hızı">' +
          [50, 75, 100, 125, 150].concat([50, 75, 100, 125, 150].includes(speedPct[r]) ? [] : [speedPct[r]]).sort((x, y) => x - y)
            .map(v => '<option value="' + v + '"' + (v === speedPct[r] ? ' selected' : '') + '>' + v + ' %</option>').join('') + '</select></label>');
      c.querySelector('.rc-head').addEventListener('click', () => { selected = selected === r ? 0 : r; });
      c.querySelector('.stop').addEventListener('click', () => { rec('stop', r); haltRobot(r); });
      c.querySelector('.go').addEventListener('click', () => { rec('devam', r); resumeRobot(r); });
      const sb = c.querySelector('.sel'), sp = c.querySelector('.spd select');
      if (sb) {
        const on = (fleetWant >> (r - 1)) & 1;
        sb.setAttribute('aria-pressed', on ? 'true' : 'false');
        sb.textContent = on ? 'Çalışsın' : 'Çalışmıyor';
        sb.addEventListener('click', () => { rec('secim', r); toggleRobot(r); });
      }
      if (sp) sp.addEventListener('change', () => { rec('hiz', [r, +sp.value]); cardSpeed(r, +sp.value); });   // A8
      box.appendChild(c);
      cardEls[r] = ({ el: c, st: c.querySelector('.st'), job: c.querySelector('.rc-job'), stop: c.querySelector('.stop'), go: c.querySelector('.go'), sel: sb, spd: sp });
    }
  }
  function updateCards() {
    if (!cardEls.length) return;
    for (const r of FLEET) {
      const E = cardEls[r];
      E.el.classList.toggle('sel', selected === r);
      if (!sim) { E.st.textContent = isYR(r) ? 'Üste' : 'Parkta'; E.job.textContent = isYR(r) ? 'Kurtarıcı: yalnız acil durumda' : 'İş yok'; continue; }
      const s = robotState(r);
      E.st.textContent = s[0];
      E.el.dataset.state = s[1];
      E.stop.disabled = !running || sim.bots[r].hold;
      E.go.disabled = !running || !sim.bots[r].hold;
      if (isYR(r)) {
        const nb = sim.q.bin[r].length, T = sim.q.yrTask(r);
        E.job.innerHTML = T.rescue ? '<span class="cargo' + (sim.bots[T.rescue].carried ? ' on' : '') + '"></span><b>Kurtarma</b> · ' + rname(T.rescue) :
          '<span class="cargo' + (nb ? ' on' : '') + '"></span>' + (nb ? '<b>' + nb + ' kutu üstünde</b> · rafına götürecek' : 'Kurtarıcı · kutu yok');
        continue;
      }
      const id = jobIdOf(r), J = jobs.get(id);
      E.job.innerHTML = J ? '<span class="cargo' + (loaded[r] ? ' on' : '') + '"></span>İş ' + id + ' · ' + nameOf(J.pickup) + ' → ' + nameOf(J.drop) +
        (loaded[r] ? ' · <b>yük üstünde</b>' : '') : '<span class="cargo"></span>İş yok';
      E.stop.disabled = !running || sim.bots[r].hold;
      E.go.disabled = !running || !sim.bots[r].hold;
    }
  }
  function updateBoxes() {
    const el = $('boxes');
    if (!boxes.length) return;
    el.textContent = '';
    for (let k = 1; k <= BOX_N; k++) {
      const B = boxes[k], d = document.createElement('div');
      d.className = B.n <= 3 ? 'low' : '';
      d.innerHTML = '<b>K' + k + ' · ' + nameOf(boxAt(k)) + '</b>' + B.n + ' adet · ' + B.used + ' taşındı' + (B.fills ? ' · ' + B.fills + ' dolum' : '');
      el.appendChild(d);
    }
  }
  const STATE_TR = { bekliyor: 'bekliyor', yolda: 'robot yolda', yüklü: 'yük taşınıyor', bitti: 'bitti', red: 'alınmadı' };
  function updateJobs() {
    const all = Array.from(jobs.values());
    const c = { bekliyor: 0, yolda: 0, yüklü: 0, bitti: 0, red: 0 };
    all.forEach(J => { c[J.state]++; });
    $('jobsNote').textContent = 'bekleyen ' + c.bekliyor + ' · yolda ' + (c.yolda + c.yüklü) + ' · biten ' + c.bitti +
      (c.red ? ' · alınmayan ' + c.red : '') + (counts.late ? ' · geç ' + counts.late : '');
    const ol = $('jobs');
    const open = all.filter(J => J.state !== 'bitti' && J.state !== 'red');   // alınmayan iş listeyi doldurmaz, yalnız sayılır
    const show = open.concat(all.filter(J => J.state === 'bitti').slice(-4).reverse()).slice(0, 10);
    ol.textContent = '';
    show.forEach(J => {
      const li = document.createElement('li');
      li.className = 'job-' + J.state;
      if (J.robot) li.style.setProperty('--rc', RCOL[J.robot]);
      li.innerHTML = '<b>İş ' + J.id + '</b> <span>' + (J.box ? 'K' + J.box + ' ' : '') + nameOf(J.pickup) + ' → ' + nameOf(J.drop) + (J.prio ? ' · acil' : '') +
        (J.due ? ' · ' + J.due + ' s' : '') + '</span>' + '<em>' + (J.robot ? 'R' + J.robot + ' · ' : '') + STATE_TR[J.state] + (J.late ? ' · geç' : '') + '</em>';
      ol.appendChild(li);
    });
  }

  /* ---------- göstergeler ---------- */
  const RO = [
    ['Karar kaynağı', () => (mode === 'kart' ? 'Kart' + (st.A ? ' · ' + (WIRE_MODES[st.A.mode] || st.A.mode) : '') : 'Simülasyon')],
    ['Biten iş', () => counts.dropped],
    ['Yük alınan / bırakılan', () => counts.picked + ' / ' + counts.dropped],
    ['İhlal / değişmez', () => (mode === 'kart' ? (st.A ? st.A.violations + ' / ' + st.A.invariant : '-') : (sim ? sim.stats.viol + ' / ' + sim.inv.length : '-')),
      () => ((mode === 'kart' && st.A && (st.A.violations || st.A.invariant)) || (mode === 'sim' && sim && (sim.stats.viol || sim.inv.length)) ? 'cr' : '')],
    ['NACK / cevapsız', () => (mode === 'kart' && brain && brain.stats ? Object.values(brain.stats.nacks).reduce((a, b) => a + b, 0) + ' / ' + brain.stats.lost : '-')],
    ['Hız sınırı', () => (sim ? st.speed + ' %' : '-'), () => (st.speed < 100 ? 'wr' : '')],
    ['Kart sahnesi / s', () => (mode === 'kart' ? sceneRate().toFixed(1) : '-')],
    ['Çerçeve→karar en büyük', () => (st.f2d ? st.f2d + ' µs' : '-')],
    ['Sanal saat / geride', () => sec(t) + ' / ' + Math.round(behind) + ' ms'],
    ['Şifreli bağlantı (AES-128-GCM)', () => (mode === 'kart' && st.B ? 'mühür ≤ ' + st.B.seal + ' µs, çözme ≤ ' + st.B.open + ' µs' : '-')],
    ['Reddedilen çerçeve', () => (mode === 'kart' && st.B ? 'doğrulanamayan ' + st.B.authFail + ' · tekrar ' + st.B.replay + ' · şifresiz ' + st.B.plain : '-'),
     () => (st.B && (st.B.authFail || st.B.replay) ? 'wr' : '')]
  ];
  function sceneRate() {
    const now = performance.now();
    st.lastScenes = st.lastScenes.filter(x => now - x < 2000);
    return st.lastScenes.length / 2;
  }
  const roEls = RO.map(([name]) => {
    const d = document.createElement('div');
    const s = document.createElement('span');
    s.textContent = name;
    const b = document.createElement('b');
    d.appendChild(s);
    d.appendChild(b);
    $('ro').appendChild(d);
    return b;
  });
  function readouts() {
    RO.forEach((ro, i) => { roEls[i].textContent = String(ro[1]()); roEls[i].className = ro[2] ? ro[2]() : ''; });
  }

  /* ---------- deprem paneli ---------- */
  const sc = $('cvSeis').getContext('2d');
  function drawSeis() {
    const W = 260, H = 56, y = M => H - 4 - (H - 8) * Math.min(8, M) / 8;
    sc.clearRect(0, 0, W, H);
    sc.strokeStyle = 'rgba(226,182,92,.55)'; sc.setLineDash([3, 3]); sc.lineWidth = 1;
    sc.beginPath(); sc.moveTo(0, y(3.5)); sc.lineTo(W, y(3.5)); sc.stroke();                  // L1 eşiği
    sc.strokeStyle = 'rgba(224,122,128,.6)';
    sc.beginPath(); sc.moveTo(0, y(5.5)); sc.lineTo(W, y(5.5)); sc.stroke();                  // L2 eşiği / düşme başlar
    sc.setLineDash([]);
    sc.fillStyle = '#8597AF'; sc.font = '10px JetBrains Mono, Consolas, monospace';
    sc.fillText('L2 5,5', 4, y(5.5) - 3); sc.fillText('L1 3,5', 4, y(3.5) - 3);
    if (mHist.length < 2) return;
    sc.strokeStyle = '#E2B65C'; sc.lineWidth = 1.6;
    sc.beginPath();
    mHist.forEach((M, i) => { const x = W - (mHist.length - 1 - i) * (W / 200); if (i === 0) sc.moveTo(x, y(M)); else sc.lineTo(x, y(M)); });
    sc.stroke();
  }
  function updateQuake() {
    const q = sim ? sim.q : null, lv = q ? q.level : 0, M = q ? q.M : 0, x = q ? q.stats : null;
    $('quakePanel').dataset.level = String(lv);
    $('qLevel').textContent = lv ? 'L' + lv : (q && q.quake ? 'başladı' : 'yok');
    $('qSpeed').textContent = 'hız %' + (sim ? st.speed : 100);
    $('qM').textContent = M.toFixed(1).replace('.', ',');
    $('qFalls').textContent = x ? x.falls : 0;
    $('qDmg').textContent = x ? x.damages : 0;
    $('qClr').textContent = x ? x.cleared : 0;
    $('qRst').textContent = x ? x.restocked : 0;
    $('qObs').textContent = q ? q.obs.length : 0;
    $('bOpClear').disabled = !(running && q && q.suggest && q.obs.some(o => o.id === q.suggest));
    $('bQuake').disabled = !running || !!(q && q.quake);
    drawSeis();
  }

  /* ---------- çizim döngüsü ---------- */
  const cv = $('cvScene');
  let lastUi = 0;
  function frame(now) {
    SAHNE.draw(cv, model(), now);
    if (now - lastUi > 120) {
      lastUi = now;
      updateCards();
      updateJobs();
      updateBoxes();
      readouts();
      updateQuake();
      updateRsv();
      updateQueues();
      $('fleet').textContent = (running ? D.CARRIERS + ' taşıyıcı + 2 kurtarıcı robot çalışıyor' : D.CARRIERS + ' taşıyıcı + 2 kurtarıcı robot (Başlat bekleniyor)');
    }
    requestAnimationFrame(frame);
  }
  cv.addEventListener('click', e => {
    const b = cv.getBoundingClientRect();
    const r = SAHNE.pick(cv, model(), e.clientX - b.left, e.clientY - b.top);
    selected = r === selected ? 0 : r;
  });

  /* ---------- düğmeler ve gezinme ---------- */
  $('bKey').addEventListener('click', keyLoad);
  $('inKey').addEventListener('keydown', e => { if (e.key === 'Enter') keyLoad(); });
  keyShow();
  $('bSim').addEventListener('click', () => { if (tr) disconnect(); else { setMode('sim'); status('Simülasyon hazır. Başlat\'a bas.'); } });
  $('bSerial').addEventListener('click', connectSerial);
  $('bBridge').addEventListener('click', connectBridge);
  $('bClose').addEventListener('click', disconnect);
  $('bReset').addEventListener('click', resetBoard);
  /* Sekme, pencere ya da tarayıcı kapanınca port bırakılır. Köprü: sendBeacon sayfa kapanırken de gider; bu sekme köprüyü
     tutuyorsa (ya da köprüye hiç bağlanılmadıysa) köprü COM portu kapatıp çıkar, yenilemede (F5) çıkmaz. Web Serial: port
     burada kapatılmaya başlanır; tarayıcı da sayfa yok olunca portu kapatır. */
  window.addEventListener('pagehide', () => {
    if (location.protocol === 'http:' && navigator.sendBeacon) navigator.sendBeacon('/kapat', bridgeGen);
    if (tr && tr.kind === 'Web Serial') tr.close().catch(() => {});
  });
  /* Geri düğmesiyle önbellekten dönüldü: port kapanış sırasında bırakılmıştı, arayüz de karttan ayrılır */
  window.addEventListener('pageshow', e => { if (e.persisted && tr) disconnect(); });
  $('bStart').addEventListener('click', start);
  $('bStop').addEventListener('click', stop);
  $('bJob').addEventListener('click', () => { rec('is'); newJob(); });
  $('bStopAll').addEventListener('click', () => { rec('stopall'); stopAll(); });
  $('bCmd').addEventListener('click', runCmd);
  $('inCmd').addEventListener('keydown', e => { if (e.key === 'Enter') runCmd(); });
  $('bQuake').addEventListener('click', () => { rec('deprem', +$('selQuake').value); startQuake(); });
  $('bScen').addEventListener('click', () => { rec('senaryo', +$('selScen').value); runScen(); });
  $('selScen').addEventListener('change', showScen);
  ['selJobs', 'selDl'].forEach(id => $(id).addEventListener('change', () => rec('ayar', [id, +$(id).value])));
  $('selHz').addEventListener('change', () => { rec('ayar', ['selHz', +$('selHz').value]); hzChange(); });
  $('bJson').addEventListener('click', () => download('json'));
  $('bCsv').addEventListener('click', () => download('csv'));
  $('inReplay').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) loadReplay(f); });
  $('bMaint').addEventListener('click', () => { if (brain && brain.maintClear && brain.session) { brain.maintClear(); addEvent(0, 'MAINT_CLEAR gönderildi: kart bakımdan çıkıp açılış senkronu ister', 'go'); } });
  fillScen();
  $('bOpClear').addEventListener('click', () => { rec('engel'); opClear(); });
  const nav = $('navWrap');
  [].slice.call(document.querySelectorAll('section[data-name]')).forEach((s, i) => {
    const a = document.createElement('a');
    a.className = 'pill';
    a.href = '#' + s.id;
    a.style.setProperty('--c', getComputedStyle(s).getPropertyValue('--acc').trim() || '#9DBF7E');
    a.innerHTML = '<i></i>' + s.getAttribute('data-name') + ' <small>' + String(i + 1).padStart(2, '0') + '</small>';
    nav.appendChild(a);
  });
  buildRobotCards();
  setMode('sim');
  setInterval(step, 5);
  paintKart();
  requestAnimationFrame(frame);
  window.KM = {
    stats: () => ({ mode: mode, t: t, behind: Math.round(behind), session: brain && brain.session ? brain.session : 0, A: st.A, scenes: st.scenes,
      sceneRate: sceneRate(), decErr: st.decErr, f2d: st.f2d, stop: st.stop, speed: st.speed, speedMin: st.speedMin,
      pcInv: sim ? sim.inv.length : null, viol: sim ? sim.stats.viol : null, pc: brain && brain.stats ? brain.stats : null, counts: Object.assign({}, counts),
      jobs: Array.from(jobs.values()).map(J => ({ id: J.id, state: J.state, robot: J.robot })), events: events.length,
      dropEvents: events.filter(e => e.kind === 'drop').length, pickEvents: events.filter(e => e.kind === 'pick').length,
      bots: sim ? sim.bots.slice(1, D.W_ROBOTS + 1).map(b => ({ pose: b.pose, hold: !!b.hold, wait: b.wait })) : null, frames: st.n,
      quake: sim && sim.q ? { M: sim.q.M, level: sim.q.level, active: !!sim.q.quake, stock: sim.q.stock.slice(), obs: sim.q.obs.map(o => ({ id: o.id, e: o.e, kind: o.kind })),
        bin: [sim.q.bin[7].length, sim.q.bin[8].length], stats: Object.assign({}, sim.q.stats), done: sim.q.done.slice() } : null }),
    diag: () => Object.assign({}, diag),
    dl: () => dlCount(),                                     // test (15.12.2026): kilitlenme sayacı (kart ya da JS eşi)
    /* test (13.12.2026, bağlantı kesintisi deneyi): PC'nin bağlantı katmanı sayaçları ve kartın HEALTH B ret sayaçları */
    link: () => {
      const L = brain && brain.ls ? brain.ls : null;
      const e = x => (x ? { ctr: x.ctr, ok: x.ok, authFail: x.authFail, replay: x.replay, plain: x.plain, gap: x.gap, ready: !!x.ready } : null);
      return { pcTx: L ? e(L.tx) : null, pcRx: L ? e(L.rx) : null, relinks: L ? L.relinks : null, quiet: L ? Math.max(0, L.quietUntil - t) : null,
               reAt: L ? L.reAt : null, hellos: L ? L.hellos : null, rspBad: L ? L.rspBad : null, now: t,
               B: st.B ? { authFail: st.B.authFail, replay: st.B.replay, plain: st.B.plain, seal: st.B.seal, open: st.B.open } : null,
               A: st.A ? { crc_err: st.A.crc_err, tx_full: st.A.tx_full, cmd_full: st.A.cmd_full, sensor_drop: st.A.sensor_drop } : null,
               cmd: brain && brain.stats ? { sent: brain.stats.sent, retries: brain.stats.retries, acks: brain.stats.acks, lost: brain.stats.lost,
                                             staleDropped: brain.stats.staleDropped, nacks: Object.assign({}, brain.stats.nacks) } : null };
    },
    resetDiag: () => { diag.stepGapMax = 0; diag.postMax = 0; diag.postPendingMax = 0; diag.rxGapMax = 0; },
    connectBridge: connectBridge, resetBoard: resetBoard, start: start, stop: stop, setMode: setMode, newJob: newJob,
    halt: haltRobot, resume: resumeRobot, select: r => { selected = r; }, pos: r => sim.pos(r),
    command: s => { $('inCmd').value = s; runCmd(); return $('sCmd').textContent; },   // test: konsol komutu (A9)
    forceEnter: r => (sim ? sim.forceEnter(r) : false),   // test: robot GRANT almadan şeride girer (kural ihlali, H-102)
    /* test (H-102): kavşakta duran bir taşıyıcı için karta izinsiz bir ENTER_LANE gider (boş bir şeride, GRANT yok). Fizikte robot
       yerinden oynamaz: kartın ihlal yolu ve toparlanması sınanır, sahne bozulmaz. Dönüş: robot, uygun robot yoksa 0. */
    violate: () => {
      if (!sim || !brain || !brain.w || mode !== 'kart') return 0;
      for (const r of CARR) {
        const b = sim.bots[r], p = b.pose;
        if (p.k !== 'node' || D.NODES[p.n].type === D.NODE.PARK) continue;
        for (let e = 0; e < D.EDGES.length; e++) {
          const E = D.EDGES[e];
          if (E.kind === D.EK.SPUR || (E.a !== p.n && E.b !== p.n)) continue;
          const x = D.map_lane(e, E.a === p.n ? 0 : 1);
          if (brain.w.rs[x] !== 0) continue;
          brain.enter(r, ++b.seq, 1, x, p.n, b.gen);      // 1: EV_ENTER_LANE (world.h)
          return r;
        }
      }
      return 0;
    },
    eventLog: n => events.slice(-n),                      // test: olay günlüğünün son n kaydı (ekranda yalnız 14'ü görünür)
    quake: peak => { if (peak) $('selQuake').value = String(peak); startQuake(); },
    drop: (e, kind, rack, pos) => (sim && sim.q ? !!sim.q.drop(e, kind, rack, pos) : false),
    state: r => (sim ? robotState(r) : null), model: () => model(),
    loaded: r => loaded[r],
    record: () => record(), csv: () => csvText(), replay: K => startReplay(K)   // test: koşu kaydı ve oynatma (S3, S16)
  };
})();
