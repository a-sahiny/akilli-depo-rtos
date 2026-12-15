/* Mimari sayfası: task / nesne şeması, senaryo adımları, adım başına kod satırı (a: çapa).
   Çapalar code.json'da depodaki gerçek kaynakta aranır; bir satır değişip çapa kaybolursa sayfa üretilmez. */
(function () {
'use strict';
const { el, CodeView } = ALGO;
ALGO.reveal();

const NS = 'http://www.w3.org/2000/svg';
const W = 160, H = 54;
const NODES = {
  pc:     [20, 40, 'PC uygulaması', 'Web Serial, 1 Mbaud', 'hw'],
  urx:    [210, 40, 'USART1 RX', 'DMA2 S2, dairesel 1 KB', 'hw'],
  drain:  [400, 40, 'uart_rx_drain()', 'ISR: HT / TC / IDLE', 'isr'],
  rxs:    [590, 40, 'rx_stream', 'StreamBuffer 2 KB', 'obj'],
  link:   [780, 40, 'link_task · P4', 'çerçeve → yönlendirme', 'task'],
  utx:    [210, 170, 'USART1 TX', 'DMA + TC kesmesi', 'hw'],
  tx:     [400, 170, 'tx_task · P2', 'UART TX\'in tek sahibi', 'task'],
  txq:    [590, 170, 'tx_q', 'Queue, 8 çerçeve', 'obj'],
  scenemb: [780, 170, 'scene_mb', '1 sahne, üzerine yaz', 'obj'],
  sup:    [20, 300, 'supervisor · P6', '100 ms', 'task'],
  iwdg:   [210, 300, 'IWDG', 'bağımsız watchdog', 'hw'],
  workq:  [590, 300, 'work_q', 'Queue, 1 iş', 'obj'],
  disp:   [780, 300, 'display_task · P1', '33 ms, 30 kare/s', 'task'],
  imu:    [20, 430, 'IMU (MPU-6515)', '1 kHz DRDY, FIFO', 'hw'],
  imut:   [210, 430, 'imu_task · P5', 'att_update → seismic', 'task'],
  seismb: [400, 430, 'seismic_mb', '1 özet, 20 Hz', 'obj'],
  worker: [590, 430, 'worker_task · P1', 'uzun testler, SPI2', 'task'],
  lcd:    [780, 430, 'LCD 480×272', 'LTDC + DMA2D', 'hw']
};
const EDGES = {
  'pc-urx': 'M180,67 H210', 'urx-drain': 'M370,67 H400', 'drain-rxs': 'M560,67 H590', 'rxs-link': 'M750,67 H780',
  'link-txq': 'M810,94 V132 H690 V170', 'link-scenemb': 'M900,94 V170', 'link-workq': 'M850,94 V146 H575 V327 H590',
  'txq-tx': 'M590,197 H560', 'tx-utx': 'M400,197 H370', 'utx-pc': 'M210,197 H100 V94',
  'scenemb-disp': 'M860,224 V300', 'disp-lcd': 'M860,354 V430', 'sup-iwdg': 'M180,327 H210',
  'workq-worker': 'M670,354 V430', 'worker-txq': 'M750,457 H765 V210 H750',
  'imu-imut': 'M180,457 H210', 'imut-seismb': 'M370,457 H400',
  'seismb-disp': 'M480,430 V395 H800 V354', 'seismb-tx': 'M440,430 V224', 'imut-txq': 'M300,430 V250 H620 V224',
  'link-imut': 'M920,40 V16 H985 V515 H290 V484', 'worker-imut': 'M640,484 V500 H330 V484'
};
const PLAN_EDGES = new Set([]);                 // imu_task kartta (05.12.2026): kesikli (eklenecek) ok kalmadı

/* Senaryolar: n = yanan kutular, e = verinin geçtiği oklar, a = kod çapası, t = açıklama, p = eklenecek */
const RX = [
  { n: ['pc'], e: ['pc-urx'], t: 'PC çerçeveyi gönderir: SYNC, başlık, yük, CRC. Baytlar 1 Mbaud ile USART1\'e gelir.' },
  { n: ['urx'], e: ['urx-drain'], a: 'isr.cb', t: 'DMA baytları dairesel tampona yazar. Yarı dolu, dolu ya da hat boşta kesmesi bu callback\'i çağırır.' },
  { n: ['drain'], a: 'drain.pos', t: 'DMA\'nın yazdığı yer canlı NDTR yazmacından okunur (H-24: HAL\'in verdiği sabit boy geç işlenince eski veri yeniden veriliyordu).' },
  { n: ['drain', 'rxs'], e: ['drain-rxs'], a: 'drain.send', t: 'Yeni baytlar xStreamBufferSendFromISR ile rx_stream\'e. Akış doluysa kayıp sayılır, ayrıştırıcı yarım çerçeveyi atar.' },
  { n: ['rxs', 'link'], e: ['rxs-link'], a: 'link.recv', t: 'link_task akıştan en çok 64 B okur; 20 ms bekler (yarım çerçeve denetimi bu periyotta).' },
  { n: ['link'], a: 'link.push', t: 'frame_push: durum makinesi SYNC → başlık → yük → CRC. Tam ve doğru çerçeve on_frame\'e gider.' },
  { n: ['link'], a: 'onf.sess', t: 'Oturum numarası kartınki değilse çerçeve uygulanmaz (eski oturumun isteği).' }
];
const TX = [
  { n: ['txq', 'tx'], e: ['txq-tx'], a: 'tx.wait', t: 'tx_task bildirimle uyanır (en geç bir sonraki 50 ms SEIS anında yine bakar) ve tx_q\'yu boşaltır.' },
  { n: ['tx'], a: 'tx.encode', t: 'frame_encode: SEQ burada, tek yerde atanır; çerçeve CRC ile kapanır.' },
  { n: ['tx', 'utx'], e: ['tx-utx'], a: 'tx.start', t: 'DMA ile gönderim başlar; TC kesmesi 5 ms içinde gelmezse aktarım iptal edilir ve sayılır.' },
  { n: ['utx', 'pc'], e: ['utx-pc'], t: 'PC cevabı alır.' }
];
const SCENARIOS = [
  { name: 'PC sahnesi → LCD', steps: RX.concat([
    { n: ['link', 'scenemb'], e: ['link-scenemb'], a: 'onf.feed', t: 'Sahne çerçevesi (0x0D/0x0E/0x0F) display_feed\'e verilir.' },
    { n: ['scenemb'], a: 'feed.pub', t: 'R, S ve P parçaları aynı seq\'i taşıyorsa sahne xQueueOverwrite ile yayımlanır: eskisi silinir, en son sahne yeter.' },
    { n: ['scenemb', 'disp'], e: ['scenemb-disp'], a: 'disp.peek', t: 'display_task her 33 ms\'de son sahneyi xQueuePeek ile okur (PC yoksa varsayılan sahne).' },
    { n: ['disp'], a: 'disp.build', t: 'scene_build: sahne çizim işlemleri listesine çevrilir; büyük işlemler DMA2D, küçükler CPU ile arka tampona.' },
    { n: ['disp', 'lcd'], e: ['disp-lcd'], a: 'disp.show', t: 'ltdc_show: ön/arka tampon dikey boşlukta değişir; LCD yeni kareyi gösterir.' }
  ]) },
  { name: 'Test isteği → cevap', steps: RX.concat([
    { n: ['link'], a: 'onf.test', t: 'TEST_REQ çözülür, handle_test\'e gider. Kısa testler hemen cevaplanır.' },
    { n: ['link', 'workq'], e: ['link-workq'], a: 'onf.test', t: 'Uzun test (SDRAM, LTDC, IMU, soak) work_q\'ya; kuyruk doluysa BUSY cevabı.' },
    { n: ['workq', 'worker'], e: ['workq-worker'], a: 'work.recv', t: 'worker_task işi alır (sonlu bekleme: 1000 ms).' },
    { n: ['worker', 'disp'], a: 'work.pause', t: 'Grafik testlerinde ekran duraklatılır: display_task katmanı FB0\'a alır ve pause_ack verir.' },
    { n: ['worker'], a: 'work.run', t: 'Test koşar; sonuç TEST_RSP olarak hazırlanır.' },
    { n: ['worker', 'txq'], e: ['worker-txq'], a: 'work.run', t: 'Sonuç tx_q\'ya değerle kopyalanır, tx_task\'a bildirim gider.' }
  ]).concat(TX) },
  { name: 'IMU sarsıntısı → deprem', steps: [
    { n: ['imu', 'imut'], e: ['imu-imut'], a: 'imu.drdy', t: 'IMU her noktada (1 kHz) DRDY verir; EXTI6 ISR 10 noktada bir imu_task\'a DRDY biti gönderir (FreeRTOS 10.2: tek bildirim değeri, bitler).' },
    { n: ['imut'], a: 'imu.read', t: 'Biriken noktalar FIFO\'dan tek SPI2 DMA ile okunur; bitiş SPI_DONE biti (5 ms sınır). Sayım bozulursa FIFO boşaltılıp eşitlenir.' },
    { n: ['imut'], a: 'imu.att', t: 'att_update: H6 yönelim süzgeci (quaternion + Kalman).' },
    { n: ['imut'], a: 'imu.seis', t: 'Her noktadan yer çekimi çıkarılır ve seismic_point\'e verilir (A-21 sayfası).' },
    { n: ['imut', 'txq'], e: ['imut-txq'], a: 'imu.ev', t: 'Olay (ONSET, LEVEL_UP, LEVEL_DOWN, END) QUAKE çerçevesi olarak tx_q\'ya: 0 bekleme, doluysa sayaç.' },
    { n: ['txq', 'tx', 'utx', 'pc'], e: ['txq-tx', 'tx-utx', 'utx-pc'], a: 'tx.start', t: 'tx_task olayı PC\'ye gönderir; depo simülasyonu deprem tepkisini uygular (A-15).' },
    { n: ['imut', 'seismb'], e: ['imut-seismb'], a: 'imu.view', t: 'Her 50 ms özet (seviye, M, PGA, sismograf, CAL) seismic_mb\'ye yazılır; eskisi üzerine yazılır.' },
    { n: ['seismb', 'disp'], e: ['seismb-disp'], a: 'imu.peek', t: 'display_task her karede özeti okur (seis_overlay): deprem paneli PC bağlı olmasa da canlı.' },
    { n: ['seismb', 'tx'], e: ['seismb-tx'], a: 'imu.tx', t: 'tx_task 50 ms\'de bir özeti SEIS çerçevesiyle PC\'ye yollar (kuyruktaki çerçeveler önce).' }
  ] },
  { name: 'CAL / A_FULL komutu', steps: RX.concat([
    { n: ['link', 'imut'], e: ['link-imut'], a: 'imu.link', t: 'TEST_REQ test 10 op 0: link_task imu_task\'a CAL bitini verir ve STARTED cevaplar (IMU yoksa NO_DEVICE).' },
    { n: ['imut'], a: 'imu.cmd', t: 'imu_task her blokta komut bitlerine bakar; bitler yerel birikimde tutulduğu için hiçbiri kaybolmaz.' },
    { n: ['imut'], a: 'imu.cal', t: 'att_calibrate: kart 1 s dururken pencere ölçülür; durmazsa 10 s\'de vazgeçilir (A-21, bölüm 04).' },
    { n: ['imut'], a: 'imu.full', t: 'op 1 (A_FULL ölç) gelseydi: seismic_full_begin, 5 s ölçüm. Deprem sürüyorsa başlamaz, BUSY sayılır (A-21, bölüm 05).' },
    { n: ['imut', 'seismb', 'disp'], e: ['imut-seismb', 'seismb-disp'], a: 'imu.disp', t: 'CAL durumu özette: LCD\'nin alt şeridinde kalibrasyon bandı (pencere %, kalan süre), bitince 3 s TAMAM ya da OLMADI.' },
    { n: ['seismb', 'tx', 'utx', 'pc'], e: ['seismb-tx', 'tx-utx', 'utx-pc'], a: 'imu.tx', t: 'Aynı durum SEIS çerçevesiyle PC\'de de görünür.' }
  ]) },
  { name: 'Worker IMU testi', steps: RX.concat([
    { n: ['link', 'workq', 'worker'], e: ['link-workq', 'workq-worker'], a: 'work.recv', t: 'HW-06 (IMU testi) worker\'a gelir.' },
    { n: ['worker', 'imut'], e: ['worker-imut'], a: 'imu.wpause', t: 'SPI2\'nin sahibi imu_task: worker imu_pause() ile PAUSE biti verir, pause_ack semaforunu bekler (≤ 50 ms); gelmezse test BUSY.' },
    { n: ['imut'], a: 'imu.pause', t: 'imu_task IMU kesmesini kapatır, SPI bildirimlerini worker\'a yönlendirir, onaylar ve RESUME bekler.' },
    { n: ['worker'], a: 'work.run', t: 'Test SPI2\'yi tek başına kullanır.' },
    { n: ['worker', 'imut'], e: ['worker-imut'], a: 'imu.resume', t: 'imu_resume(): imu_task IMU\'yu baştan kurar (test onu sıfırladı), sismik süzgeci rebase eder (sıçrama olmasın).' }
  ]) },
  { name: 'Watchdog besleme', steps: [
    { n: ['sup'], a: 'sup.delay', t: 'supervisor_task 100 ms\'de bir uyanır (vTaskDelayUntil: kayma birikmez).' },
    { n: ['sup', 'iwdg'], e: ['sup-iwdg'], a: 'sup.feed', t: 'watchdog_feed: IWDG\'nin tek besleyicisi. Faz 6\'da sağlık kararına bağlanacak.' }
  ] }
];

/* ---------- şema ---------- */
const svg = document.getElementById('flow');
const nodeEl = {};
const edgeEl = {};
Object.keys(EDGES).forEach(id => {
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', EDGES[id]);
  p.setAttribute('class', 'edge' + (PLAN_EDGES.has(id) ? ' plan' : ''));
  svg.appendChild(p);
  edgeEl[id] = p;
});
Object.keys(NODES).forEach(id => {
  const [x, y, title, sub, kind, plan] = NODES[id];
  const g = document.createElementNS(NS, 'g');
  g.setAttribute('class', 'node ' + kind + (plan ? ' plan' : ''));
  const r = document.createElementNS(NS, 'rect');
  r.setAttribute('x', x); r.setAttribute('y', y); r.setAttribute('width', W); r.setAttribute('height', H); r.setAttribute('rx', 10);
  const t1 = document.createElementNS(NS, 'text');
  t1.setAttribute('x', x + 10); t1.setAttribute('y', y + 22); t1.textContent = title;
  const t2 = document.createElementNS(NS, 'text');
  t2.setAttribute('x', x + 10); t2.setAttribute('y', y + 41); t2.setAttribute('class', 's'); t2.textContent = sub;
  g.appendChild(r); g.appendChild(t1); g.appendChild(t2);
  svg.appendChild(g);
  nodeEl[id] = g;
});
const tok = document.createElementNS(NS, 'circle');
tok.setAttribute('r', 7);
tok.setAttribute('class', 'tok');
tok.style.display = 'none';
svg.appendChild(tok);

/* ---------- oynatıcı ---------- */
const code = CodeView(document.getElementById('cvCode'), CODE, CODE.blocks.map(b => b.id));
const S = { sc: 0, i: -1, play: false, timer: 0, anim: 0 };
const chipBox = document.getElementById('scChips');
const list = document.getElementById('stepList');
const txt = document.getElementById('stepTxt');
const bPlay = document.getElementById('bPlay');
SCENARIOS.forEach((sc, k) => {
  const b = el('button', 'chip', sc.name + (sc.plan ? ' (eklenecek)' : ''));
  b.type = 'button';
  b.addEventListener('click', () => load(k));
  chipBox.appendChild(b);
});

function load(k) {
  stop();
  S.sc = k;
  S.i = -1;
  Array.from(chipBox.children).forEach((c, j) => c.setAttribute('aria-pressed', j === k ? 'true' : 'false'));
  list.textContent = '';
  SCENARIOS[k].steps.forEach((s, j) => {
    const li = el('li', s.p ? 'plan' : '');
    li.appendChild(el('span', '', s.t));
    li.tabIndex = 0;
    li.addEventListener('click', () => { stop(); go(j); });
    li.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); stop(); go(j); } });
    list.appendChild(li);
  });
  code.clear();
  paint(null);
  txt.textContent = SCENARIOS[k].steps.length + ' adım. Adım ya da Oynat ile başlayın.';
}

function paint(step) {
  Object.keys(nodeEl).forEach(id => nodeEl[id].classList.toggle('on', !!(step && step.n && step.n.includes(id))));
  Object.keys(edgeEl).forEach(id => edgeEl[id].classList.toggle('on', !!(step && step.e && step.e.includes(id))));
}

/* Token: adımdaki okların üzerinden sırayla geçer (hareket azaltılmışsa yalnız vurgu) */
function fly(edges) {
  cancelAnimationFrame(S.anim);
  tok.style.display = 'none';
  if (!edges || !edges.length || ALGO.reduced) return;
  const paths = edges.map(id => edgeEl[id]);
  const lens = paths.map(p => p.getTotalLength());
  const total = lens.reduce((a, b) => a + b, 0);
  const t0 = performance.now();
  const dur = 500 + edges.length * 250;
  tok.style.display = '';
  function f(t) {
    let d = Math.min(1, (t - t0) / dur) * total;
    let k = 0;
    while (k < paths.length - 1 && d > lens[k]) { d -= lens[k]; k++; }
    const pt = paths[k].getPointAtLength(Math.min(d, lens[k]));
    tok.setAttribute('cx', pt.x);
    tok.setAttribute('cy', pt.y);
    if (t - t0 < dur) S.anim = requestAnimationFrame(f);
  }
  S.anim = requestAnimationFrame(f);
}

function go(j) {
  const steps = SCENARIOS[S.sc].steps;
  if (j < 0 || j >= steps.length) return;
  S.i = j;
  const s = steps[j];
  paint(s);
  fly(s.e);
  Array.from(list.children).forEach((li, k) => li.classList.toggle('on', k === j));
  if (s.a) {
    code.clear();
    code.mark(s.a);
  }
  txt.textContent = (j + 1) + ' / ' + steps.length + ' · ' + s.t + (s.p ? '  (eklenecek)' : '');
}

function stop() {
  S.play = false;
  clearTimeout(S.timer);
  bPlay.textContent = 'Oynat';
}

function tick() {
  if (!S.play) return;
  if (S.i >= SCENARIOS[S.sc].steps.length - 1) { stop(); return; }
  go(S.i + 1);
  S.timer = setTimeout(tick, 2200);
}

bPlay.addEventListener('click', () => {
  if (S.play) { stop(); return; }
  if (S.i >= SCENARIOS[S.sc].steps.length - 1) S.i = -1;
  S.play = true;
  bPlay.textContent = 'Duraklat';
  tick();
});
document.getElementById('bStep').addEventListener('click', () => { stop(); go(S.i + 1); });
document.getElementById('bPrev').addEventListener('click', () => { stop(); go(S.i - 1); });
document.getElementById('bReset').addEventListener('click', () => load(S.sc));
load(0);
})();
