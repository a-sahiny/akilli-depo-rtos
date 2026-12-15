/* A-18 ekran boru hattı senaryoları (SC-EK-01..04). Zaman 100 µs adımlıdır. Sahneler kartın çerçeve yolundan geçer:
   gönderen sahne R / S / P olarak kodlanır, alıcı (display_feed eşi) çözer, üçü aynı seq'i taşıyorsa posta kutusuna yazar.
   Çizim listesi ve pikseller kartın JS eşinden (15_mimari/p7_kart.js; C ile bayt bayt aynı, HT-SC-02).
   Zaman sabitleri MODELDİR (ölçülen kare süreleri kartın HEALTH B ve TASKS kayıtlarındadır):
   - display_task 33 ms'de bir (app_config.h DISPLAY_PERIOD_MS), sahne 50 ms'de bir (ctrl 20 Hz), VSYNC 59,3 Hz (16 863 µs);
   - DMA2D: FILL 16,2 ns/piksel, COPY 46,1 ns/piksel (HW-05, kartta, SDRAM 72 MHz: tam ekran 2 118 / 6 016 µs); işlem başına
     kurma + kesme + uyanma 15 µs;
   - CPU (maske ve ≤ 256 piksel): 60 ns/piksel + 0,5 µs/işlem; scene_build 100 µs + 0,4 µs/işlem;
   - ltdc_show: adres yazılır, yükleme bir sonraki VSYNC'te olur, task 1 ms'de bir yoklar (vTaskDelay(1)).
   CPU / DMA2D kararı display.c list_run ile aynıdır (maske ya da alan ≤ CPU_AREA_MAX 256: CPU); host testi kaynaktan denetler. */
(function (root) {
'use strict';
const K = (typeof KART !== 'undefined') ? KART : require('../../15_mimari/p7_kart.js');

const C = {
  PERIOD_US: 33000, SCENE_US: 50000, VSYNC_US: 16863, POLL_US: 1000, STEP_US: 100,
  FILL_NS: 16.2, COPY_NS: 46.1, DMA_OVH_US: 15, CPU_NS: 60, CPU_OVH_US: 0.5, BUILD_US: 100, BUILD_OP_US: 0.4,
  CPU_AREA_MAX: 256, FILL: 1, COPY: 2, MASK: 3, OPS_MAX: 1536
};
const LANE = e => 21 + 3 * e;                                 // kaynak kimliği: kenar e, a → b yönü (04_Mimari 2.1)
const enc = new TextEncoder();

/* Gönderen tarafın sahnesi (ctrl'un WorldView'ünün eşi): k. sahne. */
function senderScene(sc, k) {
  const s = K.newScene();
  s.seq = (k + 1) & 0xFFFF;
  s.mode = sc.pc ? 3 : 7;                                     // READY
  s.session = 0x27D8;
  s.t_ds = 1200 + 5 * k / 10 | 0;
  s.jobs_pending = sc.busy ? 14 : 3;
  s.jobs_done = 21 + (k >> 4);
  s.q_cap = [16, 24, 32];
  s.q_level = [1, 0, sc.busy ? 9 : 2];
  s.q_hwm = [3, 2, sc.busy ? 14 : 5];
  s.stock = [8, 8, sc.quake ? 6 : 8, 8];
  const lanes = sc.busy ? [0, 1, 4, 5] : [0, 4, 8, 11];
  for (let i = 0; i < 8; i++) {
    const r = s.robot[i];
    if (i < 4) {
      const e = lanes[i], E = K.EDGES[e];
      r.loc = LANE(e);
      r.progress = (k * 9 + i * 57) % (K.PROG_MAX + 1);
      r.toward = E.b;
      r.state = i % 2 ? 3 : 1;                                // TO_DROP / TO_PICK
      r.job_low = (100 + 4 * i + (k >> 5)) & 0xFF;
      r.flags = i % 2 ? 1 : 0;                                // b0: yük üstünde
      s.res[r.loc] = 2 | ((i + 1) << 2);                      // OCCUPIED, sahibi
    } else if (i < 6) {
      r.loc = 13 + i; r.progress = K.PROG_MAX; r.toward = r.loc; r.flags = 0x20;   // R5, R6 filoda yok
    } else {
      r.loc = 19 + i - 6; r.progress = K.PROG_MAX; r.toward = r.loc; r.state = 7; // YR üste
    }
  }
  if (sc.quake) {
    s.quake = 2; s.m10 = 62; s.shake_px = 3;
    s.seis_seq = k; s.seis_val = 40 + (k * 37) % 60;
    s.obs_count = 2;
    s.obs[0] = { edge: 1, kind_rack: 0x00, pos: 90 };         // b7 tür (1 hasar), b0..6 raf
    s.obs[1] = { edge: 5, kind_rack: 0x82, pos: 160 };
  } else {
    s.seis_seq = k; s.seis_val = 2 + (k % 3);
  }
  if (sc.busy) {
    s.obs_count = 8;
    for (let j = 0; j < 8; j++) { s.obs[j] = { edge: j, kind_rack: (j % 4) | ((j % 2) << 7), pos: 40 + 20 * j }; }
  }
  const msg = enc.encode(sc.ticker);
  s.ticker.set(msg.subarray(0, Math.min(msg.length, K.TICKER_MAX)));
  s.ticker_len = Math.min(msg.length, K.TICKER_MAX);
  return s;
}

const SCEN = [
  { id: 'SC-EK-01', title: 'PC bağlı, 20 Hz sahne', dur: 1000000, pc: true, ticker: 'READY · 4 TAŞIYICI · İŞ AKIŞI SÜRÜYOR',
    note: 'ctrl 50 ms\'de bir sahne üretir (R, S, P çerçeveleri). display_feed üçünü çözer, aynı seq\'i taşıyorsa tek öğelik posta kutusunun üstüne yazar. display_task 33 ms\'de bir uyanır, posta kutusundakine bakar (silmez), listeyi kurar, arka tampona çizer, LTDC adresini VSYNC\'te çevirir. 30 kare/s, 20 sahne/s: her üç karenin birinde aynı sahne yeniden çizilir.' },
  { id: 'SC-EK-02', title: 'PC bağlı değil', dur: 400000, pc: false, ticker: '',
    note: 'Posta kutusu boş: display_task her karede statik varsayılan sahneyi (scene_default) çizer. Ekran açılışta da bu görüntüyle gelir; panel ilk kare çizildikten sonra açılır (çöp görüntü görünmez).' },
  { id: 'SC-EK-03', title: 'Güçlü deprem: sarsıntı', dur: 600000, pc: true, quake: true, ticker: 'DEPREM L2 · HIZ %30 · ENGEL 2',
    note: 'L2 depremde sahne haritayı her karede 3 piksele kadar kaydırır (shake_px). Harita alanı önce düz renkle doldurulur, sonra arka plandan kaydırılmış kopyalanır: iki büyük DMA2D işlemi daha. Kare uzar ama 33 ms\'lik periyodun içinde kalır.' },
  { id: 'SC-EK-04', title: 'Kalabalık sahne, eksik üçlü', dur: 600000, pc: true, busy: true, lossP: 5, ticker: 'YOĞUN YÜK · 8 ENGEL · KUYRUK 14 · ÇEKİLEN R2 · KİLİTLENME 0',
    note: 'Sekiz engel, dolu kuyruklar, uzun alt şerit: işlem sayısı artar (sınır 1 536; host testinin en kötü sahnesi 966). Ayrıca her beşinci sahnenin P çerçevesi kayboluyor: üçlü tamamlanmadığı için o sahne yayımlanmaz (pair_miss), ekran bir önceki sahneyi çizmeyi sürdürür.' }
];

function make(i, opts) {
  const sc = SCEN[i], tr = (opts && opts.tr) || (() => {});
  const bgList = K.newList(), list = K.newList();
  const bg = new Uint16Array(K.W * K.H);
  K.buildBg(bgList);
  K.run(bgList, bg, bg);
  const fb = [new Uint16Array(K.W * K.H), new Uint16Array(K.W * K.H)];
  const staging = K.newScene();
  const sim = { sc: sc, t: 0, done: false, log: [], seg: [], vs: [], arr: [], front: 0, fb: fb, mb: null,
    frames: 0, frameMax: 0, frameLast: 0, framesT: [], scenes: 0, pairMiss: 0, redraw: 0, ops: 0, opsMax: 0, cpuOps: 0, dmaOps: 0,
    cpuUs: 0, dmaUs: 0, dropped: 0, decodeErr: 0, drawnSeq: new Set(), lastSeq: -1, lastBack: -1, frontWrites: 0, state: 'idle', op: -1, opsList: null };
  const log = (txt, cls) => sim.log.push({ t: sim.t, txt: txt, cls: cls || '' });
  const us = x => Math.round(x);
  let nextWake = 0, nextScene = sc.pc ? 5000 : -1, k = 0, busyUntil = 0, frameT0 = 0, back = 1, reloadPending = false, pollAt = 0;
  let segStart = 0;
  const seg = (lane, a, b, kind) => { sim.seg.push({ lane: lane, a: a, b: b, kind: kind }); if (sim.seg.length > 4000) sim.seg.splice(0, 1000); };

  /* display_feed: R, S, P çözülür; üçlü tamamsa posta kutusuna (xQueueOverwrite) */
  function feed() {
    const src = senderScene(sc, k);
    const R = K.encodeR(src), S = K.encodeS(src), P = K.encodeP(src);
    const lostP = sc.lossP && (k % sc.lossP) === sc.lossP - 1;
    const ok = K.decodeR(staging, R, R.length) && K.decodeS(staging, S, S.length) && (lostP || K.decodeP(staging, P, P.length));
    if (!ok) sim.decodeErr++;                                 // senaryo hatası: sahne kodu reddetti (test 0 bekler)
    sim.arr.push({ t: sim.t, seq: src.seq, ok: !lostP });
    if (sim.arr.length > 200) sim.arr.shift();
    if (staging.s_seq === staging.seq && staging.p_seq === staging.seq) {
      sim.mb = cloneScene(staging);
      sim.scenes++;
      tr('e.pub', { seq: src.seq, R: R.length + ' B', S: S.length + ' B', P: P.length + ' B' });
    } else {
      sim.pairMiss++;
      tr('e.miss', { seq: staging.seq, s_seq: staging.s_seq, p_seq: staging.p_seq, pair_miss: sim.pairMiss });
      log('Sahne ' + src.seq + ': P çerçevesi yok, üçlü eksik → yayımlanmadı (pair_miss ' + sim.pairMiss + ')', 'wr');
    }
    k++;
  }
  function cloneScene(s) {
    const c = Object.assign({}, s);
    c.robot = s.robot.map(r => Object.assign({}, r));
    c.obs = s.obs.map(o => Object.assign({}, o));
    ['res', 'ticker', 'seis', 'hd', 'hd_loc', 'hd_prog'].forEach(f => { c[f] = s[f].slice(); });
    c.q_level = s.q_level.slice(); c.q_cap = s.q_cap.slice(); c.q_hwm = s.q_hwm.slice(); c.stock = s.stock.slice(); c.yr_bin = s.yr_bin.slice();
    return c;
  }
  /* bir işlemin süresi (µs) ve yürütücüsü */
  function opCost(o) {
    const a = o.w * o.h;
    if (o.kind === C.MASK || a <= C.CPU_AREA_MAX) return { cpu: true, us: C.CPU_OVH_US + a * C.CPU_NS / 1000 };
    return { cpu: false, us: C.DMA_OVH_US + a * (o.kind === C.FILL ? C.FILL_NS : C.COPY_NS) / 1000 };
  }
  function drawOp(o, dst) { K.run({ op: [o], n: 1 }, dst, bg); }

  /* display_task'ın bir karesi: kurma → işlemler → ltdc_show (bekleme yoklaması) → kare sayılır */
  function frameStart() {
    frameT0 = sim.t;
    let s = sim.mb;
    if (s) {
      tr('e.peek', { seq: s.seq, mod: 'posta kutusunda sahne var (silinmez)' });
      if (s.seq === sim.lastSeq) sim.redraw++;
    } else {
      s = K.sceneDefault();
      tr('e.dflt', { neden: 'posta kutusu boş (PC bağlı değil)' });
    }
    K.build(s, list);
    sim.drawSeq = s.seq;
    sim.ops = list.n; sim.opsMax = Math.max(sim.opsMax, list.n); sim.dropped += list.dropped;
    sim.opsList = list.op.slice(0, list.n);
    const bu = C.BUILD_US + C.BUILD_OP_US * list.n;
    tr('e.build', { islem: list.n, dusen: list.dropped, sure_us: us(bu) });
    back = sim.front ^ 1;
    tr('e.back', { front: 'FB' + sim.front, back: 'FB' + back });
    if (back === sim.front) sim.frontWrites++;
    seg('task', sim.t, sim.t + bu, 'build');
    busyUntil = sim.t + bu;
    sim.op = 0; sim.state = 'run'; sim.runCpu = 0; sim.runCpuUs = 0;
  }
  function runOp() {
    const o = sim.opsList[sim.op], c = opCost(o), t0 = busyUntil;   // işlem bir öncekinin bittiği an başlar (adım içinde)
    drawOp(o, fb[back]);
    if (c.cpu) {
      sim.cpuOps++; sim.cpuUs += c.us; sim.runCpu++; sim.runCpuUs += c.us;
      seg('cpu', t0, t0 + c.us, o.kind === C.MASK ? 'mask' : 'small');
      const nx = sim.opsList[sim.op + 1];
      if (!nx || !opCost(nx).cpu) {                          // ardışık CPU işlemlerinin sonu: tek iz satırı
        tr('l.cpu', { islem: sim.runCpu, sure_us: us(sim.runCpuUs), tur: 'maske / küçük (≤ 256 piksel)' });
        tr('c.mask', { piksel: 'atlas 0 değilse renk' });
        sim.runCpu = 0; sim.runCpuUs = 0;
      }
    } else {
      sim.dmaOps++; sim.dmaUs += c.us;
      tr('l.dma', { tur: o.kind === C.FILL ? 'FILL' : 'COPY', alan: o.w + '×' + o.h, sure_us: us(c.us) });
      const regs = { OMAR: 'FB' + back + ' + (' + o.x + ', ' + o.y + ')', NLR: o.w + ' × ' + o.h };
      if (o.kind === C.FILL) tr('d.r2m', regs);              // FILL: yazmaç → bellek (renk)
      else tr('d.m2m', regs);                                // COPY: BG → arka tampon
      tr('d.wait', { bekleme: 'kesme → bildirim', sure_us: us(c.us) });
      seg('dma', t0, t0 + c.us, o.kind === C.FILL ? 'fill' : 'copy');
    }
    busyUntil = t0 + c.us;
    sim.op++;
    if (sim.op >= sim.opsList.length) sim.state = 'show';
  }
  function show() {
    seg('task', busyUntil, busyUntil + 2, 'show');
    tr('e.show', { adres: 'FB' + back });
    tr('v.vbr', { SRCR: 'VBR: yükleme bir sonraki dikey boşlukta' });
    reloadPending = true;
    sim.state = 'wait';
    pollAt = busyUntil + C.POLL_US;
    segStart = busyUntil;
  }
  function polled() {                                         // vTaskDelay(1) sonrası SRCR okundu
    if (reloadPending) { tr('v.poll', { SRCR: 'VBR hâlâ 1: VSYNC gelmedi' }); pollAt = sim.t + C.POLL_US; return; }
    tr('v.ok', { SRCR: 'VBR 0: yeni adres yüklendi' });
    seg('wait', segStart, sim.t, 'vsync');
    sim.front = back;
    sim.frames++;
    sim.lastSeq = sim.drawSeq;
    sim.drawnSeq.add(sim.drawSeq);
    const ft = Math.round(sim.t - frameT0);
    sim.frameLast = ft;
    sim.framesT.push(ft);
    tr('e.swap', { front: 'FB' + sim.front, kare: sim.frames, kare_us: ft });
    if (ft > sim.frameMax) { sim.frameMax = ft; tr('e.fmax', { frame_us_max: ft }); }
    tr('e.wait', { sonraki: 'vTaskDelayUntil (33 ms periyot)' });
    sim.state = 'idle';
  }

  sim.step = function () {
    if (sim.done) return;
    if (nextScene >= 0 && sim.t >= nextScene) { feed(); nextScene += C.SCENE_US; }
    if (sim.t % C.VSYNC_US < C.STEP_US) {                     // dikey boşluk
      sim.vs.push(sim.t);
      if (sim.vs.length > 200) sim.vs.shift();
      if (reloadPending) reloadPending = false;
    }
    if (sim.state === 'idle' && sim.t >= nextWake) { nextWake += C.PERIOD_US; frameStart(); }
    else if (sim.state === 'run' && busyUntil < sim.t + C.STEP_US) {
      while (sim.state === 'run' && busyUntil < sim.t + C.STEP_US) runOp();   // bu 100 µs'de başlayan işlemler
    } else if (sim.state === 'show' && busyUntil < sim.t + C.STEP_US) show();
    else if (sim.state === 'wait' && sim.t >= pollAt) polled();
    sim.t += C.STEP_US;
    if (sim.t >= sc.dur) {
      sim.done = true;
      const n = sim.framesT.length;
      log('Bitti: ' + sim.frames + ' kare, en uzun ' + (sim.frameMax / 1000).toFixed(1) + ' ms, işlem en çok ' + sim.opsMax +
          ', yayımlanan sahne ' + sim.scenes + (sim.pairMiss ? ', eksik üçlü ' + sim.pairMiss : '') + (n ? '' : ''), 'ok');
    }
  };
  log(sc.title + ': başladı', 'ok');
  return sim;
}

const api = { SCEN, C, make, senderScene };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.EKSCEN = api;
})(this);
