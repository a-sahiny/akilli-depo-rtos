/* ===================== 1 · Mimari ===================== */
(function () {
  const svg = $('arch');
  const KIND = {
    task: { c: COL.r1, n: 'Task (öncelik)', d: 'Kendi döngüsü olan iş parçacığı; her döngüde en az bir bloklayan çağrı' },
    queue: { c: COL.r2, n: 'Queue', d: 'Sabit boy kayıt, değerle kopya, 0 tick gönderim; dolunca sayaç' },
    stream: { c: COL.r3, n: 'StreamBuffer', d: 'Bayt akışı; tek yazar (ISR) / tek okur (parser)' },
    mbox: { c: COL.r4, n: 'Mailbox (1 öğe Queue)', d: 'xQueueOverwrite / xQueuePeek: her zaman en son anlık görüntü' },
    isr: { c: COL.r5, n: 'ISR', d: 'Yalnız FromISR çağrıları; ayrıştırma, bekleme, malloc yok' },
    hw: { c: COL.axis, n: 'Donanım / DMA', d: 'CPU çalışmadan veri taşır' },
  };
  const N = {
    pc: { x: 70, y: 315, w: 100, h: 330, k: 'hw', t: 'PC', s: 'HTML sim + test aracı' },
    imu_hw: { x: 240, y: 70, k: 'hw', t: 'MPU-6515', s: 'SPI2 + DMA1, 1 kHz FIFO' },
    exti: { x: 420, y: 70, k: 'isr', t: 'EXTI6 ISR', s: '10 darbede 1 bildirim' },
    imu: { x: 600, y: 70, k: 'task', t: 'imu_task · P5', s: 'attitude + seismic' },
    smb: { x: 780, y: 70, k: 'mbox', t: 'seismic_mb', s: 'SeismicView ~150 B' },
    disp: { x: 960, y: 70, k: 'task', t: 'display_task · P1', s: 'LTDC/DMA2D sahibi' },
    lcd: { x: 1140, y: 70, k: 'hw', t: 'DMA2D + LTDC', s: 'LCD 480×272, 30 fps' },
    rx_hw: { x: 240, y: 190, k: 'hw', t: 'USART1 RX', s: 'DMA2 S2 dairesel 1024 B' },
    rx_ts: { x: 420, y: 190, k: 'queue', t: 'rx_ts_q', s: '32 × 8 B (zaman damgası)' },
    wv: { x: 960, y: 180, k: 'mbox', t: 'world_view_mb', s: 'WorldView ~136 B' },
    rx_isr: { x: 240, y: 290, k: 'isr', t: 'uart_rx_drain()', s: 'ISR: HT / TC / IDLE' },
    rx_st: { x: 420, y: 290, k: 'stream', t: 'rx_stream', s: 'StreamBuffer 2048 B' },
    parser: { x: 600, y: 290, k: 'task', t: 'parser_task · P4', s: 'çerçeve FSM + doğrulama' },
    cmd_q: { x: 780, y: 240, k: 'queue', t: 'cmd_q', s: '16 × 128 B' },
    sens_q: { x: 780, y: 340, k: 'queue', t: 'sensor_q', s: '24 × 20 B' },
    ctrl: { x: 960, y: 290, k: 'task', t: 'ctrl_task · P3', s: 'dünyanın tek sahibi' },
    sup: { x: 1140, y: 290, k: 'task', t: 'supervisor · P6', s: '100 ms, tek besleyici' },
    tx_hw: { x: 240, y: 440, k: 'hw', t: 'USART1 TX', s: 'DMA2 S7, TC kesmesi' },
    tx: { x: 600, y: 440, k: 'task', t: 'tx_task · P2', s: 'UART TX sahibi' },
    txq: { x: 960, y: 440, k: 'queue', t: 'tx_ctrl_q', s: '32 × 128 B' },
    iwdg: { x: 1140, y: 440, k: 'hw', t: 'IWDG', s: 'LSI, nominal 2 s' },
  };
  for (const id in N) {
    if (!N[id].w) { N[id].w = 140; N[id].h = 50; }
  }
  const L = id => [N[id].x - N[id].w / 2, N[id].y];
  const R = id => [N[id].x + N[id].w / 2, N[id].y];
  const T = id => [N[id].x, N[id].y - N[id].h / 2];
  const B = id => [N[id].x, N[id].y + N[id].h / 2];
  const E = {
    imu_exti: { p: [R('imu_hw'), L('exti')], to: 'exti', lab: 'INT' },
    exti_imu: { p: [R('exti'), L('imu')], to: 'imu', lab: 'bildirim idx1', dash: true },
    imu_smb: { p: [R('imu'), L('smb')], to: 'smb', lab: 'Overwrite' },
    smb_disp: { p: [R('smb'), L('disp')], to: 'disp', lab: 'Peek' },
    disp_lcd: { p: [R('disp'), L('lcd')], to: 'lcd', lab: 'zincir' },
    imu_cq: { p: [B('imu'), [600, 150], [780, 150], T('cmd_q')], to: 'cmd_q', lab: 'QuakeEvent' },
    pc_rx: { p: [[120, 190], L('rx_hw')], to: 'rx_hw' },
    rx_isr: { p: [B('rx_hw'), T('rx_isr')], to: 'rx_isr', lab: 'IDLE' },
    isr_st: { p: [R('rx_isr'), L('rx_st')], to: 'rx_st', lab: 'FromISR' },
    isr_ts: { p: [[310, 278], [330, 278], [330, 190], L('rx_ts')], to: 'rx_ts' },
    st_p: { p: [R('rx_st'), L('parser')], to: 'parser', lab: '≤ 64 B' },
    ts_p: { p: [R('rx_ts'), [600, 190], T('parser')], to: 'parser' },
    p_cq: { p: [[670, 280], [690, 280], [690, 240], L('cmd_q')], to: 'cmd_q' },
    p_sq: { p: [[670, 300], [690, 300], [690, 340], L('sens_q')], to: 'sens_q' },
    cq_c: { p: [R('cmd_q'), [870, 240], [870, 280], [890, 280]], to: 'ctrl' },
    sq_c: { p: [R('sens_q'), [870, 340], [870, 300], [890, 300]], to: 'ctrl' },
    c_wv: { p: [T('ctrl'), B('wv')], to: 'wv', lab: 'Overwrite' },
    wv_disp: { p: [T('wv'), B('disp')], to: 'disp', lab: 'Peek' },
    c_txq: { p: [B('ctrl'), T('txq')], to: 'txq', lab: 'Send(0)' },
    txq_tx: { p: [L('txq'), R('tx')], to: 'tx', lab: 'BIT_CTRL' },
    tx_hw: { p: [L('tx'), R('tx_hw')], to: 'tx_hw', lab: 'DMA + TC (idx2)' },
    hw_pc: { p: [L('tx_hw'), [120, 440]], to: 'pc' },
    c_sup: { p: [R('ctrl'), L('sup')], to: 'sup', lab: 'health', dash: true },
    sup_iw: { p: [B('sup'), T('iwdg')], to: 'iwdg', lab: 'FEED' },
  };
  function plen(p) {
    let s = 0;
    for (let i = 1; i < p.length; i++) { s += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]); }
    return s;
  }
  function pointAt(p, d) {
    for (let i = 1; i < p.length; i++) {
      const l = Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
      if (d <= l) {
        const f = l > 0 ? d / l : 0;
        return [p[i - 1][0] + (p[i][0] - p[i - 1][0]) * f, p[i - 1][1] + (p[i][1] - p[i - 1][1]) * f];
      }
      d -= l;
    }
    return p[p.length - 1];
  }
  const defs = svgEl('defs', {}, svg);
  const mk = svgEl('marker', { id: 'arr', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, defs);
  svgEl('path', { d: 'M0,0 L10,5 L0,10 z', fill: COL.dim }, mk);
  const mkh = svgEl('marker', { id: 'arrh', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, defs);
  svgEl('path', { d: 'M0,0 L10,5 L0,10 z', fill: COL.text }, mkh);
  const gE = svgEl('g', {}, svg);
  const gN = svgEl('g', {}, svg);
  const gL = svgEl('g', {}, svg);    // etiketler kutuların üstünde çizilir
  const edgeEls = {};
  for (const id in E) {
    const e = E[id];
    e.len = plen(e.p);
    const d = 'M' + e.p.map(q => q[0] + ',' + q[1]).join(' L');
    edgeEls[id] = svgEl('path', { d: d, fill: 'none', stroke: COL.axis, 'stroke-width': 1.6, 'marker-end': 'url(#arr)', 'stroke-dasharray': e.dash ? '5 4' : 'none' }, gE);
    if (e.lab) {
      const m = pointAt(e.p, e.len / 2);
      const vertical = Math.abs(e.p[e.p.length - 1][0] - e.p[0][0]) < 2;
      // Kısa yatay okta yazı iki kutu arasına sığmazsa kutuların üst kenarının üstüne alınır.
      const raise = !vertical && e.p.length === 2 && e.lab.length * 5.8 > e.len - 6;
      svgEl('text', { x: m[0] + (vertical ? 6 : 0), y: m[1] - (vertical ? 0 : raise ? 31 : 5), 'font-size': 10.5, fill: COL.dim, 'text-anchor': vertical ? 'start' : 'middle',
        stroke: COL.plane, 'stroke-width': 3, 'paint-order': 'stroke' }, gL, e.lab);
    }
  }
  const nodeEls = {};
  for (const id in N) {
    const n = N[id];
    const g = svgEl('g', { style: 'cursor:default' }, gN);
    const k = KIND[n.k];
    const r = svgEl('rect', { x: n.x - n.w / 2, y: n.y - n.h / 2, width: n.w, height: n.h, rx: n.k === 'queue' || n.k === 'mbox' || n.k === 'stream' ? 14 : 7,
      fill: COL.card, stroke: k.c, 'stroke-width': 1.6, 'stroke-dasharray': n.k === 'isr' ? '5 3' : 'none' }, g);
    svgEl('text', { x: n.x, y: n.y - (id === 'pc' ? 6 : 3), 'text-anchor': 'middle', 'font-size': 12.5, 'font-weight': 600, fill: COL.text }, g, n.t);
    svgEl('text', { x: n.x, y: n.y + 13, 'text-anchor': 'middle', 'font-size': 10.5, fill: COL.dim }, g, n.s);
    nodeEls[id] = r;
    g.addEventListener('mousemove', ev => showTip(ev, '<div class="h">' + n.t + '</div><div class="d">' + k.n + ': ' + k.d + '</div>'));
    g.addEventListener('mouseleave', hideTip);
  }
  const lg = $('arch-legend');
  for (const k in KIND) { legendItem(lg, KIND[k].c, KIND[k].n, null, '<div class="h">' + KIND[k].n + '</div><div class="d">' + KIND[k].d + '</div>'); }
  legendItem(lg, COL.dim, 'kesikli ok = task bildirimi / sağlık kaydı', 'line');
  const pkt = svgEl('circle', { r: 7, fill: COL.text, stroke: COL.plane, 'stroke-width': 2, opacity: 0 }, svg);

  const S = (t, who, copy, wait, fail) => ({ t, who, copy, wait, fail });
  const SCEN = [
    { id: 'sensor', name: 'SENSOR (robot konumu)', segs: [['pc_rx', 'rx_isr', 'isr_st', 'st_p', 'p_sq', 'sq_c']], steps: [
      S('USART1 RX + DMA2 S2', 'Donanım; CPU çalışmaz', 'Baytlar DMA ile 1024 B dairesel tampona (DTCM)', 'Kimse; DMA kendiliğinden yazar', 'Hat hatası (ORE/FE) sayılır; ISR geç kalırsa dairesel tampon üzerine yazılır, kayıp rx_drops ile sayılır'),
      S('uart_rx_drain() — ISR', 'USART1 IDLE / DMA HT-TC ISR (NVIC 5, FromISR izinli)', 'Yalnız yeni baytlar → rx_stream; {toplam bayt, t_us} → rx_ts_q', 'parser rx_stream üzerinde bloklu', 'StreamBuffer dolu → sığmayan bayt rx_drops, kayıp dönemi artar, parser yarım çerçeveyi atar'),
      S('rx_stream (StreamBuffer 2048 B)', '—', 'Bayt akışı; tek yazar (ISR) / tek okur (parser)', 'parser: xStreamBufferReceive(≤ 64 B, 20 ms)', '20 ms sessizlikte yarım çerçeve iptal (frame_timeouts)'),
      S('parser_task (P4)', 'parser', '≤ 64 B okur; A-02 durum makinesi, CRC artımlı', 'ctrl bildirim idx1 bekliyor', 'CRC/LEN hatası → sayaç + bir bayt kaydırıp yeniden besleme (sağlam çerçeve kaçmaz)'),
      S('sensor_q (24 × 20 B)', 'parser: xQueueSend(…, 0)', 'SensorMsg 20 B değerle kopya; gönderimden sonra BIT_INPUT', 'ctrl idx1 BIT_INPUT ile uyanır', 'Dolu → bu örnek düşer, sensor_q_drop++ (SENSOR güvenilir değil, 10 Hz tazelenir)'),
      S('ctrl_task (P3) — dünyanın tek sahibi', 'ctrl', 'Önce cmd_q tamamen, sonra sensor_q en çok 32 öğe; robot yaşı sıfırlanır', '—', 'Değişmez ihlali (I1–I4) → SAFE + STOP(ALL); 400 ms veri yoksa robot UNKNOWN'),
    ] },
    { id: 'stop', name: 'STOP_REQ → STOP (≤ 50 ms kabul)', segs: [['pc_rx', 'rx_isr', 'isr_st', 'st_p', 'p_cq', 'cq_c', 'c_txq', 'txq_tx', 'tx_hw', 'hw_pc']], steps: [
      S('STOP_REQ hatta (13 B = 0,13 ms @ 1 Mbaud)', 'Donanım', 'DMA dairesel tampon', '—', 'Bozuk bayt → CRC hatası, PC 150 ms sonra aynı SEQ ile tekrar'),
      S('IDLE kesmesi: ölçüm başlar (t = 0)', 'ISR', 'rx_stream + rx_ts_q {bayt sayısı, TIM2 µs}', 'parser', 'rx_ts_q dolu → gecikme örneği yok sayılır (ölçüm kaybı, karar değil)'),
      S('rx_stream', '—', '13 bayt', 'parser hemen uyanır (P4)', '—'),
      S('parser: LEN ≤ 117 → CRC → VER → TYPE → LEN → SESSION', 'parser (≤ 2 ms tasarım)', 'CmdMsg hazırlanır, t_rx_us eşlenir', 'ctrl', 'Eski oturum → NACK STALE_SESSION (reset sonrası eski komut uygulanmaz)'),
      S('cmd_q (16 × 128 B)', 'parser: xQueueSend(…, 0)', 'CmdMsg 128 B değerle', 'ctrl BIT_INPUT', 'Dolu → NACK BUSY; PC aynı SEQ ile tekrar eder, dedup ikinci yan etkiyi önler'),
      S('ctrl: dedup → STOP uygulanır → ACK', 'ctrl (tur ≤ 1 ms)', 'Dedup kaydı (SEQ + CRC16(yük) + sonuç)', '—', 'Aynı SEQ farklı içerik → NACK SEQ_CONFLICT'),
      S('tx_ctrl_q: STOP + ACK kuyrukta — ölçüm biter', 'ctrl: xQueueSend(…, 0) + BIT_CTRL', 'OutMsg 128 B değerle', 'tx idx1', 'Dolu → tx_ctrl_full++, stop_pending ile sonraki turda tekrar; mod SAFE'),
      S('tx_task (P2): kontrol mesajı telemetriden önce', 'tx', 'Çerçeve kodlanır → DMA', 'TC bildirimi idx2 (5 ms)', 'TC gelmezse tx_timeouts; 5 s ilerleme yoksa supervisor toparlar'),
      S('USART1 TX DMA2 S7', 'Donanım', 'STOP çerçevesi hatta', 'tx TC bekliyor', 'En kötü: önünde tek telemetri çerçevesi (128 B = 1,28 ms)'),
      S('PC: robot durur', 'PC simülatörü', 'stop_gen_seen SENSOR ile geri bildirilir', 'Kart 100 ms aralıkla teyide kadar STOP tekrarlar (idempotent)', 'PC 500 ms karttan çerçeve almazsa yerel fail-safe'),
    ] },
    { id: 'imu', name: 'IMU → deprem kararı', segs: [['imu_exti', 'exti_imu', 'imu_cq', 'cq_c', 'c_txq', 'txq_tx', 'tx_hw', 'hw_pc'], ['imu_smb', 'smb_disp', 'disp_lcd']], steps: [
      S('MPU-6515 INT → EXTI6 ISR', 'ISR', 'Yalnız sayaç; 10 darbede bir vTaskNotifyGiveIndexedFromISR(imu, 1) + DWT damgası', 'imu idx1 (20 ms)', 'Bildirim gelmezse 20 ms sonra heartbeat; FIFO 36 noktada (36 ms) taşar'),
      S('imu_task (P5)', 'imu (blok ≤ 100 µs CPU)', 'SPI2 DMA ile 10 noktalık FIFO bloğu (DTCM) → attitude (H6) → seismic_step', 'SPI_DONE idx2 (5 ms)', '3 ardışık hata → yeniden init; ilerleme yoksa supervisor toparlar, olmazsa imu_lost (reset yok)'),
      S('cmd_q: QuakeEvent (LEVEL_UP L2)', 'imu: xQueueSend(…, 0) + BIT_QUAKE', 'Yalnız olaylar; sürekli veri kuyruğa girmez', 'ctrl', 'Dolu → quake_pending, quake_report_retry++ (sonraki blokta tekrar)'),
      S('ctrl: quake_ctrl', 'ctrl', 'SPEED 30 %, Z1/Z2/B2 yeni girişe kapalı, rotası geçen robotlara ROUTE DETOUR', '—', 'İçerideki robot çıkışa kadar devam eder'),
      S('tx_ctrl_q: SPEED + ROUTE', 'ctrl', 'OutMsg değerle', 'tx', 'Dolu → SAFE'),
      S('tx_task', 'tx', 'Çerçeveler sırayla', 'TC', '—'),
      S('USART1 TX', 'Donanım', '—', '—', '—'),
      S('PC: hız sınırı ve düşme modeli', 'PC', 'M (SCENE m10) ile tohumlu düşme modeli', '—', 'Düşen malzeme → EVENT OBSTACLE_SEEN(robot = 0)'),
      S('seismic_mb (1 öğe, Overwrite 20 Hz)', 'imu: xQueueOverwrite', 'SeismicView: M, PGA, seviye, sismograf halkası', 'Kimse beklemez; okuyan Peek yapar', 'Eski görüntü yenisiyle ezilir (telemetri birleştirilebilir)'),
      S('display_task (P1)', 'display (33 ms)', 'Peek → sarsıntı ofsetli arka plan + M göstergesi', 'DMA2D idx1, VSYNC idx2', 'Zaman aşımı sayılır; 600 ms ilerleme yoksa toparlanma, olmazsa display_lost'),
      S('DMA2D + LTDC', 'Donanım (CPU boşta)', 'Kare VSYNC\'te değişir, yırtılma yok', '—', '—'),
    ] },
    { id: 'disp', name: 'Ekran karesi', segs: [['c_wv', 'wv_disp', 'disp_lcd']], steps: [
      S('world_view_mb (Overwrite)', 'ctrl, her tur sonunda', 'WorldView ~136 B: robot konumları, kaynak durumları, engeller, mod', 'Kimse; display ve tx Peek yapar', 'Display yavaşsa ara görüntüler atlanır; ctrl hiç beklemez'),
      S('display_task (P1)', 'display', 'Peek + scene_build ≤ 512 işlemlik liste (≤ 0,3 ms CPU)', 'DMA2D bitti idx1 (20 ms), VSYNC idx2 (25 ms)', 'dma2d_timeouts / vsync_timeouts; ilerleme yoksa toparlama, olmazsa display_lost (PC aynası sürer)'),
      S('DMA2D zinciri + LTDC', 'DMA2D ISR zinciri (~300 × 1 µs)', 'Arka tampona çizim; kare sonunda tek bildirim', 'display', 'DMA2D hata callback → zincir biter, dma2d_errors++'),
    ] },
    { id: 'health', name: 'Sağlık → IWDG', segs: [['c_sup', 'sup_iw']], steps: [
      S('health_pulse(CTRL, work) → supervisor', 'Her task yalnız kendi HealthRecord\'unu yazar (kısa kritik bölge)', 'supervisor 100 ms\'de kayıtları kritik bölgede kopyalar', 'supervisor xTaskDelayUntil(100 ms)', 'İlerleme > 600 ms → REQUEST (RecoveryChannel.req++), besleme durur'),
      S('health_combine → watchdog_feed()', 'supervisor (tek besleyici)', '—', 'IWDG LSI ile bağımsız sayar (1,36–3,77 s)', 'KRİTİK STOP → FAULT, besleme yok → IWDG reseti, neden yedek SRAM (BKPSRAM) kaydında'),
    ] },
  ];

  let scen = null;
  let segI = 0;
  let edgeI = 0;
  let dist = 0;
  let dwell = 0;
  let stepNo = 0;
  let playing = false;
  const panel = $('arch-panel');
  const logBox = $('arch-log');
  const playBtn = $('arch-play');
  const scenBox = $('arch-scen');
  const scenBtns = {};

  function highlight() {
    for (const id in edgeEls) { edgeEls[id].setAttribute('stroke', COL.axis); edgeEls[id].setAttribute('marker-end', 'url(#arr)'); edgeEls[id].setAttribute('stroke-width', 1.6); }
    for (const id in nodeEls) { nodeEls[id].setAttribute('stroke-width', 1.6); }
    if (!scen) { return; }
    scen.segs.forEach(sg => sg.forEach(id => { edgeEls[id].setAttribute('stroke', COL.text); edgeEls[id].setAttribute('marker-end', 'url(#arrh)'); edgeEls[id].setAttribute('stroke-width', 2.2); }));
  }
  function showStep(i) {
    const s = scen.steps[i];
    if (!s) { return; }
    panel.innerHTML = '<div class="t">' + (i + 1) + '/' + scen.steps.length + ' · ' + s.t + '</div><div class="q">' +
      '<div>Kim çalışıyor</div><div>' + s.who + '</div><div>Ne kopyalanıyor</div><div>' + s.copy + '</div>' +
      '<div>Kim bekliyor</div><div>' + s.wait + '</div><div>Hata yolunda</div><div>' + s.fail + '</div></div>';
    logLine(logBox, '<b>' + (i + 1) + '.</b> ' + s.t);
    const nodeId = E[curEdge()].to;
    for (const id in nodeEls) { nodeEls[id].setAttribute('stroke-width', id === nodeId ? 3.5 : 1.6); }
  }
  function curEdge() { return scen.segs[segI][edgeI]; }
  function start(s) {
    scen = s;
    segI = 0;
    edgeI = 0;
    dist = 0;
    dwell = 0;
    stepNo = 0;
    logBox.innerHTML = '';
    panel.innerHTML = '<div class="src">' + s.name + ': oynatılıyor…</div>';
    for (const id in scenBtns) { scenBtns[id].classList.toggle('on', id === s.id); }
    highlight();
    playing = true;
    playBtn.textContent = '❚❚ Duraklat';
    pkt.setAttribute('opacity', 1);
  }
  function arrive() {
    showStep(stepNo);
    stepNo++;
    dwell = 1.6;
  }
  function advance() {
    edgeI++;
    dist = 0;
    if (edgeI >= scen.segs[segI].length) {
      segI++;
      edgeI = 0;
      if (segI >= scen.segs.length) {
        playing = false;
        playBtn.textContent = '▶ Oynat';
        logLine(logBox, '<b>Bitti.</b>');
        segI = scen.segs.length - 1;
        edgeI = scen.segs[segI].length - 1;
        dist = E[curEdge()].len;
        return false;
      }
    }
    return true;
  }
  function draw() {
    if (!scen) { return; }
    const e = E[curEdge()];
    const p = pointAt(e.p, Math.min(dist, e.len));
    pkt.setAttribute('cx', p[0]);
    pkt.setAttribute('cy', p[1]);
  }
  function stepOnce() {
    if (!scen) { start(SCEN[0]); playing = false; playBtn.textContent = '▶ Oynat'; }
    if (stepNo >= scen.steps.length) { return; }
    if (dist < E[curEdge()].len) {
      dist = E[curEdge()].len;
      arrive();
    } else if (advance()) {
      dist = E[curEdge()].len;
      arrive();
    }
    dwell = 0;
    draw();
  }
  SCEN.forEach(s => { scenBtns[s.id] = button(scenBox, s.name, '', () => start(s)); });
  playBtn.addEventListener('click', () => {
    if (!scen || (stepNo >= scen.steps.length && !playing)) { start(scen || SCEN[0]); return; }
    playing = !playing;
    playBtn.textContent = playing ? '❚❚ Duraklat' : '▶ Oynat';
  });
  $('arch-step').addEventListener('click', () => { playing = false; playBtn.textContent = '▶ Oynat'; stepOnce(); });
  SECTIONS.mimari = {
    tick(dt) {
      if (!scen || !playing) { return; }
      dt *= parseFloat($('arch-speed').value);
      if (dwell > 0) {
        dwell -= dt;
        if (dwell <= 0 && !advance()) { return; }
        draw();
        return;
      }
      const e = E[curEdge()];
      dist += 230 * dt;
      if (dist >= e.len) { dist = e.len; arrive(); }
      draw();
    },
  };
})();

/* ===================== 2 · Zamanlama (Gantt) ===================== */
(function () {
  const W = 1280;
  const H = 380;
  const cv = $('gantt');
  let ctx = setupCanvas(cv, W, H);
  const TASKS = [
    { id: 'sup', n: 'supervisor', p: 6, c: COL.r1 },
    { id: 'imu', n: 'imu', p: 5, c: COL.r2 },
    { id: 'parser', n: 'parser', p: 4, c: COL.r3 },
    { id: 'ctrl', n: 'ctrl', p: 3, c: COL.r4 },
    { id: 'tx', n: 'tx', p: 2, c: COL.r5 },
    { id: 'disp', n: 'display', p: 1, c: COL.r6 },
  ];
  const TOTAL = 100000;           // µs
  const VSYNC = 16863;            // 59,3 Hz
  function simulate() {
    const tk = {};
    TASKS.forEach(t => { tk[t.id] = { def: t, jobs: [], seg: 0, left: 0, until: -1, isrEnd: '', iv: [] }; });
    const isr = [];
    const ev = [];
    let curT = 0;
    let isrBusy = 0;
    const at = (t, f) => { ev.push({ t: t, f: f }); };
    const fireIsr = (t, name, d) => { isr.push({ t: t, n: name, d: d }); isrBusy = Math.max(isrBusy, t + d); };
    function enterSeg(T, t) {
      const sg = T.jobs[0].segs[T.seg];
      if (sg.k === 'run') { T.left = sg.d; return; }
      if (sg.k === 'blk') { T.until = t + sg.d; T.isrEnd = sg.isr; return; }
      T.until = Math.ceil((t + 1) / VSYNC) * VSYNC;
      T.isrEnd = 'LTDC VSYNC (tampon değişti)';
    }
    const rel = (id, label, segs, done) => {
      const T = tk[id];
      T.jobs.push({ label: label, segs: segs, done: done });
      if (T.jobs.length === 1) { T.seg = 0; enterSeg(T, curT); }
    };
    const run = d => ({ k: 'run', d: d });
    const blk = (d, isrName) => ({ k: 'blk', d: d, isr: isrName });
    let stopIsrT = 0;
    let stopDoneT = 0;
    const txCtrl = (what, lineUs) => rel('tx', what, [run(15), blk(lineUs, 'USART1 TC'), run(5)]);
    at(2000, () => rel('sup', 'health_step × 5 + FEED', [run(50)]));
    for (let k = 0; k < 10; k++) {
      at(5000 + k * 10000, t => {
        fireIsr(t, 'EXTI6 (10. DRDY)', 2);
        rel('imu', 'FIFO bloğu ' + (k + 1) + (k % 5 === 4 ? ' + seismic_mb' : ''), [run(30), blk(170, 'SPI2 DMA bitti'), run(k % 5 === 4 ? 85 : 70)]);
      });
    }
    for (let k = 0; k < 10; k++) {
      at(1000 + k * 10000, () => rel('ctrl', k === 0 ? '10 ms tur + dispatch (100 ms)' : '10 ms tur (grant_try, yaş)', [run(k === 0 ? 270 : 120)], () => {
        if (k === 3 || k === 8) { txCtrl('GRANT gönder', 400); }
      }));
    }
    const frames = [[8000, 'SENSOR R1'], [15500, 'SENSOR R2'], [23000, 'SENSOR R3'], [31000, 'EVENT ARRIVE_NODE'], [39000, 'SENSOR R4'],
      [52000, 'SENSOR R5'], [61000, 'EVENT ENTER_EDGE'], [67400, 'SENSOR R6'], [88000, 'SENSOR R1']];
    frames.forEach(f => at(f[0], t => {
      fireIsr(t, 'USART1 IDLE (' + f[1] + ')', 3);
      rel('parser', 'çerçeve: ' + f[1], [run(35)], () => rel('ctrl', 'uygula: ' + f[1], [run(f[1].startsWith('EVENT') ? 55 : 40)], () => {
        if (f[1].startsWith('EVENT')) { txCtrl('ACK APPLIED', 160); }
      }));
    }));
    at(66750, t => {
      fireIsr(t, 'USART1 IDLE (STOP_REQ)', 3);
      stopIsrT = t;
      rel('parser', 'çerçeve: STOP_REQ', [run(35)], () => rel('ctrl', 'STOP uygula + ACK', [run(60)], t3 => { stopDoneT = t3; txCtrl('STOP + ACK gönder', 260); }));
    });
    [20000, 70000].forEach(t0 => at(t0, () => rel('tx', 'SCENE (128 B)', [run(40), blk(1280, 'USART1 TC'), run(5)])));
    at(45000, () => rel('tx', 'HEALTH (90 B)', [run(30), blk(900, 'USART1 TC'), run(5)]));
    [0, 33333, 66667].forEach((t0, i) => at(t0, () => rel('disp', 'kare ' + (i + 1), [run(300), blk(7000, 'DMA2D zinciri bitti'), { k: 'vsync' }, run(20)])));
    ev.sort((a, b) => a.t - b.t);
    let ei = 0;
    const setState = (T, t, st, label) => {
      const last = T.iv[T.iv.length - 1];
      if (last && last.st === st && last.e === t && last.l === label) { last.e = t + 1; return; }
      T.iv.push({ s: t, e: t + 1, st: st, l: label });
    };
    const idle = [];
    for (let t = 0; t < TOTAL; t++) {
      curT = t;
      while (ei < ev.length && ev[ei].t === t) { ev[ei].f(t); ei++; }
      for (const d of TASKS) {
        const T = tk[d.id];
        if (!T.jobs.length) { continue; }
        const sg = T.jobs[0].segs[T.seg];
        if (sg.k !== 'run' && t >= T.until) {
          fireIsr(t, T.isrEnd, 2);
          T.seg++;
          enterSeg(T, t);
        }
      }
      let runId = null;
      if (t >= isrBusy) {
        for (const d of TASKS) {
          const T = tk[d.id];
          if (T.jobs.length && T.jobs[0].segs[T.seg].k === 'run') { runId = d.id; break; }
        }
      }
      for (const d of TASKS) {
        const T = tk[d.id];
        if (!T.jobs.length) { continue; }
        const job = T.jobs[0];
        const st = job.segs[T.seg].k === 'run' ? (d.id === runId ? 'run' : 'ready') : 'blk';
        setState(T, t, st, job.label);
      }
      if (runId) {
        const T = tk[runId];
        T.left--;
        if (T.left <= 0) {
          const job = T.jobs[0];
          T.seg++;
          curT = t + 1;
          if (T.seg >= job.segs.length) {
            T.jobs.shift();
            T.seg = 0;
            if (T.jobs.length) { enterSeg(T, t + 1); }
            if (job.done) { job.done(t + 1); }
          } else {
            enterSeg(T, t + 1);
          }
        }
      } else if (t >= isrBusy) {
        const last = idle[idle.length - 1];
        if (last && last.e === t) { last.e = t + 1; } else { idle.push({ s: t, e: t + 1, st: 'run', l: 'Idle (WFI)' }); }
      }
    }
    const runSum = {};
    TASKS.forEach(d => { runSum[d.id] = tk[d.id].iv.filter(v => v.st === 'run').reduce((a, v) => a + v.e - v.s, 0); });
    return { tk: tk, isr: isr, idle: idle, stopIsrT: stopIsrT, stopDoneT: stopDoneT, runSum: runSum };
  }
  const R = simulate();
  const X0 = 112;
  const X1 = W - 16;
  const ROWS = [{ id: 'isr', n: 'ISR', c: COL.yr }].concat(TASKS).concat([{ id: 'idle', n: 'Idle (P0)', c: COL.axis }]);
  const RH = 38;
  const Y0 = 14;
  let view = { a: 0, b: TOTAL };
  let playT = -1;
  let playing = false;
  let hover = null;
  const tx = t => X0 + (t - view.a) / (view.b - view.a) * (X1 - X0);
  function ivsOf(id) { return id === 'idle' ? R.idle : R.tk[id].iv; }
  function draw() {
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = COL.plane;
    ctx.fillRect(0, 0, W, H);
    // ızgara + eksen
    const span = view.b - view.a;
    const stepUs = span > 20000 ? 10000 : (span > 5000 ? 1000 : 250);
    ctx.font = '11px system-ui';
    ctx.textAlign = 'center';
    for (let t = Math.ceil(view.a / stepUs) * stepUs; t <= view.b; t += stepUs) {
      const x = tx(t);
      ctx.strokeStyle = COL.grid;
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x + 0.5, Y0); ctx.lineTo(x + 0.5, Y0 + ROWS.length * RH); ctx.stroke();
      ctx.fillStyle = COL.dim;
      ctx.fillText(fmt(t / 1000, span > 20000 ? 0 : 2) + ' ms', x, Y0 + ROWS.length * RH + 16);
    }
    ROWS.forEach((r, i) => {
      const y = Y0 + i * RH;
      ctx.fillStyle = COL.text;
      ctx.textAlign = 'right';
      ctx.font = '12px system-ui';
      ctx.fillText(r.n + (r.p ? ' · P' + r.p : ''), X0 - 10, y + RH / 2 + 4);
      ctx.strokeStyle = COL.grid;
      ctx.beginPath(); ctx.moveTo(X0, y + RH - 0.5); ctx.lineTo(X1, y + RH - 0.5); ctx.stroke();
      if (r.id === 'isr') {
        ctx.fillStyle = r.c;
        R.isr.forEach(m => {
          if (m.t < view.a || m.t > view.b) { return; }
          const x = tx(m.t);
          const w = Math.max(2, tx(m.t + m.d) - x);
          ctx.fillRect(x, y + 8, w, RH - 16);
        });
        return;
      }
      ivsOf(r.id).forEach(v => {
        if (v.e < view.a || v.s > view.b) { return; }
        const x = tx(Math.max(v.s, view.a));
        const w = Math.max(v.st === 'run' ? 2 : 1, tx(Math.min(v.e, view.b)) - x);
        if (v.st === 'run') {
          ctx.fillStyle = r.c;
          ctx.fillRect(x, y + 7, w, RH - 14);
        } else if (v.st === 'ready') {
          ctx.strokeStyle = r.c;
          ctx.lineWidth = 1;
          ctx.save();
          ctx.beginPath(); ctx.rect(x, y + 12, w, RH - 24); ctx.clip();
          for (let hx = x - RH; hx < x + w + RH; hx += 5) { ctx.beginPath(); ctx.moveTo(hx, y + RH - 12); ctx.lineTo(hx + 10, y + 12); ctx.stroke(); }
          ctx.restore();
          ctx.strokeRect(x + 0.5, y + 12.5, w, RH - 25);
        } else {
          ctx.strokeStyle = COL.axis;
          ctx.lineWidth = 1;
          ctx.setLineDash([2, 3]);
          ctx.beginPath(); ctx.moveTo(x, y + RH / 2 + 0.5); ctx.lineTo(x + w, y + RH / 2 + 0.5); ctx.stroke();
          ctx.setLineDash([]);
        }
      });
    });
    if (view.b - view.a < 5000) {
      const a = tx(R.stopIsrT);
      const b = tx(R.stopDoneT);
      const yb = Y0 + ROWS.length * RH - 4;
      ctx.strokeStyle = COL.text;
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(a, Y0); ctx.lineTo(a, yb); ctx.moveTo(b, Y0); ctx.lineTo(b, yb); ctx.stroke();
      ctx.fillStyle = COL.text;
      ctx.textAlign = 'left';
      ctx.font = '12px system-ui';
      ctx.fillText('STOP yolu: son bayt ISR → tx_ctrl_q = ' + (R.stopDoneT - R.stopIsrT) + ' µs (model)', b + 6, Y0 + 12);
    }
    if (playT >= 0) {
      const x = tx(playT);
      ctx.strokeStyle = COL.text;
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x + 0.5, Y0); ctx.lineTo(x + 0.5, Y0 + ROWS.length * RH); ctx.stroke();
    }
    if (hover) {
      ctx.strokeStyle = COL.text;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(hover.x - 1, hover.y - 1, hover.w + 2, hover.h + 2);
    }
  }
  function info(t) {
    let who = 'Idle';
    let lab = '';
    TASKS.forEach(d => {
      const v = R.tk[d.id].iv.find(q => q.s <= t && t < q.e && q.st === 'run');
      if (v) { who = d.n; lab = v.l; }
    });
    const ready = TASKS.filter(d => R.tk[d.id].iv.some(q => q.s <= t && t < q.e && q.st === 'ready')).map(d => d.n);
    return { who: who, lab: lab, ready: ready };
  }
  function renderInfo(t) {
    const tot = TOTAL;
    let h = '<h3>Model özeti (100 ms)</h3><table><tr><th>Task</th><th>CPU</th><th>Not</th></tr>';
    TASKS.forEach(d => { h += '<tr><td><i class="sw" style="background:' + d.c + '"></i> ' + d.n + '</td><td>' + fmt(100 * R.runSum[d.id] / tot, 2) + ' %</td><td>' + (d.id === 'disp' ? 'DMA2D çizerken CPU boşta' : '') + '</td></tr>'; });
    const idle = R.idle.reduce((a, v) => a + v.e - v.s, 0);
    h += '<tr><td>Idle</td><td>' + fmt(100 * idle / tot, 1) + ' %</td><td>Bütçe hedefi: ortalama CPU ≈ %7 (12_Performans)</td></tr></table>';
    h += '<p class="src" style="margin-top:8px">STOP yolu (model): son bayt ISR → STOP tx_ctrl_q\'da = <b>' + (R.stopDoneT - R.stopIsrT) + ' µs</b>. Tasarım ≤ 5 ms, kabul ≤ 50 ms (AT-02).</p>';
    if (t >= 0) {
      const i = info(t);
      h += '<p>t = <b>' + fmt(t / 1000, 3) + ' ms</b> · çalışan: <b>' + i.who + '</b> ' + (i.lab ? '(' + i.lab + ')' : '') + (i.ready.length ? ' · hazır bekleyen: ' + i.ready.join(', ') : '') + '</p>';
    }
    $('gantt-info').innerHTML = h;
  }
  const lg = $('gantt-legend');
  legendItem(lg, COL.yr, 'ISR (EXTI, USART, SPI DMA, DMA2D, LTDC)');
  TASKS.forEach(d => legendItem(lg, d.c, d.n));
  htmlEl('span', {}, lg, 'dolu = çalışıyor · taralı = hazır, kesildi · noktalı = bloklu (bildirim/DMA bekliyor)');
  cv.addEventListener('mousemove', ev => {
    const p = canvasPos(cv, ev, W, H);
    const ri = Math.floor((p.y - Y0) / RH);
    hover = null;
    if (ri >= 0 && ri < ROWS.length && p.x >= X0) {
      const r = ROWS[ri];
      const t = view.a + (p.x - X0) / (X1 - X0) * (view.b - view.a);
      const tol = (view.b - view.a) / (X1 - X0) * 3;
      let hit = null;
      if (r.id === 'isr') {
        hit = R.isr.find(m => Math.abs(m.t - t) <= tol + m.d);
        if (hit) { hit = { s: hit.t, e: hit.t + hit.d, st: 'isr', l: hit.n }; }
      } else {
        hit = ivsOf(r.id).find(v => v.s - tol <= t && t <= v.e + tol && (v.st !== 'blk' || (v.s <= t && t <= v.e)));
      }
      if (hit) {
        const stN = { run: 'çalışıyor', ready: 'hazır (kesildi / sıra bekliyor)', blk: 'bloklu', isr: 'kesme' }[hit.st];
        showTip(ev, '<div class="h">' + r.n + ' · ' + stN + '</div><div>' + hit.l + '</div><div class="d">' + fmt(hit.s / 1000, 3) + ' – ' + fmt(hit.e / 1000, 3) + ' ms (' + (hit.e - hit.s) + ' µs)</div>');
        const x = tx(Math.max(hit.s, view.a));
        hover = { x: x, y: Y0 + ri * RH + 6, w: Math.max(2, tx(Math.min(hit.e, view.b)) - x), h: RH - 12 };
      } else {
        hideTip();
      }
    } else {
      hideTip();
    }
    draw();
  });
  cv.addEventListener('mouseleave', () => { hover = null; hideTip(); draw(); });
  function setView(zoom) {
    view = zoom ? { a: 66400, b: 69400 } : { a: 0, b: TOTAL };
    $('g-full').classList.toggle('on', !zoom);
    $('g-zoom').classList.toggle('on', zoom);
    playT = -1;
    draw();
    renderInfo(-1);
  }
  $('g-full').addEventListener('click', () => setView(false));
  $('g-zoom').addEventListener('click', () => setView(true));
  $('g-play').addEventListener('click', () => {
    playing = !playing;
    if (playing && playT < 0) { playT = view.a; }
    $('g-play').textContent = playing ? '❚❚ Durdur' : '▶ Oynatma çizgisi';
  });
  SECTIONS.zaman = {
    enter() { ctx = setupCanvas(cv, W, H); draw(); renderInfo(playT); },
    tick(dt) {
      if (!playing) { return; }
      playT += dt * (view.b - view.a) / 10;
      if (playT > view.b) { playT = view.a; }
      draw();
      renderInfo(playT);
    },
  };
})();
