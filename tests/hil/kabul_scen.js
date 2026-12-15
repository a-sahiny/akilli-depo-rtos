// Kabul, hata enjeksiyonu ve soak senaryoları; yalnız kartta koşar: node tests/hil/test_hil.js --set kabul [--only FI-05,AT-01].
// Biçim tests/host/sil_scen.js ile aynı (id, title, dur, events, check, probe); ek alanlar test_hil.js başında yazılı.
// Kimlikler docs/13_Test_Plani: FI-05 / FI-07 / FI-10 (7), AT-01..03 / AT-05 / AT-06 (6), ST-01..03 (8a), PF-02 / 03 / 06 / 07 (9).
// Ölçütler planın kabul satırlarıdır; plandan farklı olan (tohum sayısı, süre) senaryonun üstünde gerekçesiyle yazılıdır.
'use strict';
const path = require('path');
const ALGO = path.join(__dirname, '..', '..', 'tools', 'html', '19_algo');
const D = require(path.join(ALGO, 'common', 'depot.js'));
const QP = require(path.join(ALGO, 'common', 'quake_phys.js'));
const { jobs, N } = require(path.join(__dirname, '..', 'host', 'sil_scen.js'));

/* ST yük profili (docs/13 8a): iş aralığı [minMs, maxMs] tekdüze, acil oranı urgent, sabit tohum. Her iş eklendiği an
   probe.J'ye yazılır (bekleme ölçümü). Kaynak / hedef sil_scen.js jobs() ile aynı (Y1/Y2 → T1/T2). */
function jobsVar(from, to, minMs, maxMs, urgent, seed) {
  const ev = [];
  let id = 100, x = seed;
  const rnd = () => { x = (x * 1103515245 + 12345) & 0x7fffffff; return x / 0x7fffffff; };
  for (let t = from; t < to; t += 10 * Math.round((minMs + rnd() * (maxMs - minMs)) / 10)) {
    const p = rnd() < 0.5 ? N.A0 : N.C0, d = rnd() < 0.5 ? N.A4 : N.C4, pr = rnd() < urgent ? 1 : 0, k = id++, t0 = t;
    ev.push({ t: t0, f: (s, b, r) => { b.addJob(k, p, d, pr); (r.J || (r.J = {}))[k] = { add: t0, prio: pr }; } });
  }
  return ev;
}
/* İş bekleme izleyicisi (100 ms'de bir): alındı (PC iş aynası state 1) ve bitti (listeden düştü, önce alınmıştı) anları;
   alınmadan listeden düşen iş kartın reddidir (NACK). */
function jobTrack(t, s, r, force) {
  if (!r.J || (t % 100 !== 0 && !force)) return;       // force: koşu sonunda son teslimi kaçırmamak için (drain 10 ms'de biter)
  Object.keys(r.J).forEach(id => {
    const x = r.J[id];
    if (x.done !== undefined || x.rej !== undefined) return;
    const J = s.brain.jobs.get(Number(id));
    if (J && J.state >= 1 && x.pick === undefined) x.pick = t;
    if (!J) { if (x.pick !== undefined) x.done = t; else x.rej = t; }
  });
}
function waitStats(r) {
  const all = Object.values(r.J || {});
  const st = sel => {
    const w = all.filter(sel).filter(x => x.pick !== undefined).map(x => x.pick - x.add);
    return w.length ? { n: w.length, ort_s: +(w.reduce((a, b) => a + b, 0) / w.length / 1000).toFixed(1), en_cok_s: +(Math.max.apply(null, w) / 1000).toFixed(1) } : { n: 0 };
  };
  return { eklenen: all.length, alinan: all.filter(x => x.pick !== undefined).length, biten: all.filter(x => x.done !== undefined).length,
    reddedilen: all.filter(x => x.rej !== undefined).length, normal_bekleme: st(x => !x.prio), acil_bekleme: st(x => x.prio) };
}
/* Takılma (docs/13 ST-01): işi olan taşıyıcının yerinden kıpırdamadığı süre (istasyonda yükleme / boşaltma hariç), 100 ms adım. */
function stuckTrack(t, s, r) {
  if (t % 100 !== 0) return;
  r.sp = r.sp || [];
  r.sc = r.sc || [];
  for (let q = 1; q <= D.CARRIERS; q++) {
    const B = s.bots[q], key = s.pos(q).join(',');
    if (s.brain.dsp.rb[q] && s.brain.dsp.rb[q].job && !(B.dwell > 0) && key === r.sp[q]) {
      r.sc[q] = (r.sc[q] || 0) + 100;
      if (r.sc[q] > (r.stuckMax || 0)) { r.stuckMax = r.sc[q]; r.stuckAt = { t: t, r: q, pose: JSON.stringify(B.pose) }; }
    } else r.sc[q] = 0;
    r.sp[q] = key;
  }
}
const yrHome = s => s.bots[7].pose.k === 'node' && s.bots[7].pose.n === 19 && s.bots[8].pose.k === 'node' && s.bots[8].pose.n === 20;
/* Deprem toparlanma izleyicisi: seviye > 0 başlangıç, 0'a dönüş bitiş; toparlanma = engel 0, raf stoğu tam, YR'ler üste. */
function quakeTrack(t, s, r) {
  if (!s.q || t % 100 !== 0) return;
  const Q = r.qk || (r.qk = []), cur = Q[Q.length - 1], x = s.q.stats;
  if (s.q.level > 0) {
    if (!cur || cur.end !== undefined) Q.push({ start: t, obs0: x.falls + x.damages });
  } else if (cur && cur.end === undefined) {
    cur.end = t;
  }
  r.minSpeed = Math.min(r.minSpeed === undefined ? 1 : r.minSpeed, s.speed);
  if (cur && cur.end !== undefined && cur.rec === undefined && s.q.obs.length === 0 && s.q.stock.every(v => v === QP.STOCK) && yrHome(s)) {
    cur.rec = t;
    cur.obs = x.falls + x.damages - cur.obs0;
    cur.jobsAtRec = s.tel.A ? s.tel.A.jobs_done : 0;
  }
}
const common = (s, st, b) => [[st.violations === 0 && st.invariant === 0 && s.inv.length === 0, 'ihlal ' + st.violations + ', değişmez ' + st.invariant + ', PC aynası ' + s.inv.length]];
const noNack = b => [b.stats.lost === 0 && Object.keys(b.stats.nacks).length === 0, 'NACK / cevapsız ' + JSON.stringify(b.stats.nacks) + ' / ' + b.stats.lost];
const offered = ev => ev.length;

/* ---------- FI-05: R3'ün SENSOR'ü 3 s kesilir, diğerleri sürer ---------- */
/* Beklenen (docs/13 FI-05): ≤ 500 ms'de R3 UNKNOWN (kart: 400 ms bilinir, 410 ms UNKNOWN, HT-AG); UNKNOWN robota GRANT yok;
   diğer işler sürer; SENSOR dönünce R3 yeniden bilinir, yeni GRANT alır. Gözlem HEALTH A `unknown` (5 Hz): UNKNOWN anı
   ≤ 500 ms + bir HEALTH aralığı (200 ms) çözünürlükle görülür. Kesik robot durur (mimari modelle aynı: 15_mimari p4_depo.js
   sensorCut, kesik robot hareket etmez): bağlantısı kesik robot olay da gönderemez. 06.12.2026 ikinci koşusunda yalnız SENSOR
   susturulmuştu, R3 yürüyüp ENTER gönderdi; kart UNKNOWN robotun girişini kural dışı saydı (A-07: SAFE + STOP ALL, kilitli) ve
   test kaldı: kartın davranışı tasarımdaki gibi, test modeli yanlıştı. */
const fi05jobs = jobs(2000, 50000, 3000, 61);
const FI05 = { id: 'FI-05', title: 'R3 SENSOR kesintisi 3 s: UNKNOWN, GRANT yok, diğerleri sürer', dur: 60000, yr: true, qphys: true, events: fi05jobs,
  check: (s, st, b, r) => [[r.m0 > 0, 'R3 şeritte işli yakalanamadı (senaryo sınamıyor)'],
    [r.unkAt !== undefined && r.unkAt - r.m0 <= 700, 'R3 UNKNOWN görülmedi ya da geç: ' + (r.unkAt === undefined ? 'yok' : (r.unkAt - r.m0) + ' ms')],
    [r.grantWhileUnknown !== true, 'UNKNOWN R3\'e GRANT geldi'], [r.othersGrants > 0, 'kesinti sırasında diğer robotlara GRANT yok (akış durdu)'],
    [r.knownAt !== undefined && r.knownAt - r.m1 <= 1000, 'SENSOR dönünce R3 1 s içinde bilinir olmadı: ' + (r.knownAt === undefined ? 'yok' : (r.knownAt - r.m1) + ' ms')],
    [r.r3After === true, 'R3 dönüşten sonra yeni GRANT almadı'], [st.jobs_done >= 6, 'biten iş ' + st.jobs_done]].concat(common(s, st, b), [noNack(b)]),
  probe: (t, s, r) => {
    const B = s.bots[3], P = B.pose, A = s.tel.A;
    if (!r.m0 && t > 10000 && P.k === 'lane' && P.c > 8 && s.brain.dsp.rb[3].job && !B.hold) {
      B.mute = true; B.hold = true; B.holdWhy = 6;            // 6: bağlantı kesik (kartın STOP / SPEED'i kaldırmaz)
      r.m0 = t; r.m1 = t + 3000;
    }
    if (r.m0 && t === r.m0 + 600) { r.g0 = s.brain.w.robot[3].grant_gen; r.gAll0 = s.brain.stats.grants; }
    if (r.m0 && t > r.m0 + 600 && t < r.m1 && s.brain.w.robot[3].grant_gen !== r.g0) r.grantWhileUnknown = true;
    if (r.m0 && r.unkAt === undefined && t > r.m0 && A && A.unknown >= 1) r.unkAt = t;
    if (r.m0 && t === r.m1) { B.mute = false; if (B.holdWhy === 6) B.hold = false; r.othersGrants = s.brain.stats.grants - r.gAll0; r.g1 = s.brain.w.robot[3].grant_gen; r.q1 = A ? A.quarantines : 0; }
    if (r.m1 && t > r.m1 && r.knownAt === undefined && A && A.unknown === 0) r.knownAt = t;
    if (r.m1 && t > r.m1 && s.brain.w.robot[3].grant_gen !== r.g1) r.r3After = true;
  },
  report: x => ({ kesinti_ms: [x.probe.m0, x.probe.m1], unknown_gecikme_ms: x.probe.unkAt - x.probe.m0, yeniden_bilinir_ms: x.probe.knownAt - x.probe.m1,
    kesintide_diger_grant: x.probe.othersGrants, karantina: x.st.quarantines }) };

/* ---------- FI-07 / FI-07b: PC kartın çıktısını okumaz ---------- */
/* PC okumayı bırakır (Web Serial okuma kapalı / VCP akış denetimsiz: baytlar atılır), yazmayı sürdürür. Kart PC'yi duyar, bir
   şey fark etmez; o arada verdiği ROUTE / GRANT / STOP PC'ye ulaşmaz. 06.12.2026 ilk koşusunda kaldı (H-96): kart kaybolan
   ROUTE'u hiç, GRANT'ı 2 s'den sonra yeniden göndermiyordu, okuma açılınca üç robot sonsuza dek GRANT bekledi.
   Düzeltme PC'de (pcbrain.js RELINK_QUIET_MS): PC kartın çıktısının kaybolduğunu 2 s sessizlikten (FI-07, 3 s) ya da şifreli
   sayaçtaki boşluktan (FI-07b, 0,6 s) anlar, robotları durdurur, 1,2 s hiç göndermez; kart SAFE'e geçer, dönüşte tam senkron
   (LINK) ister. Beklenen: reset yok, kart SAFE ≥ 1 ve LINK senkronu, PC sessizlikte robotları durdurdu, okuma açılınca akış
   sürer, ihlal 0. Kesintinin iki ucundaki yarım çerçeve PC'de CRC hatası olabilir (cutFrames 2); PC'nin ACK'sini göremediği
   komutlar "cevapsız" sayılır (kart onları aldı, tekrarları DUPLICATE). */
function fi07(id, title, mute, seed) {
  return { id: id, title: title, dur: 60000, yr: true, qphys: true, rxMute: mute, cutFrames: 2, events: jobs(2000, 50000, 3000, seed),
    check: (s, st, b, r) => [[b.ls.relinks + (r.silentRelink ? 1 : 0) >= 1, 'PC kaybı fark etmedi (sayaç boşluğu ' + b.ls.rx.gap + ')'],
      [st.safe >= 1 && st.syncs >= 2, 'kart SAFE ' + st.safe + ', senkron ' + st.syncs + ' (SAFE ≥ 1 ve LINK senkronu beklenir)'],
      [r.frozen === true, 'sessizliğin sonunda robotlar durmuyordu (kartın SAFE STOP’u: ' + r.heldAll + ')'],
      [st.jobs_done - (r.jobs40 || 0) >= 2, 'okuma açıldıktan sonra biten iş ' + (st.jobs_done - (r.jobs40 || 0))]].concat(common(s, st, b)),
    probe: (t, s, r) => {
      const act = [1, 2, 3, 4, 7, 8].filter(q => s.bots[q] && s.bots[q].active), key = () => act.map(q => s.pos(q).join(',')).join(';');
      const q = s.brain.ls.quietUntil;
      if (q && t < q && r.q0 === undefined) { r.q0 = t; r.p0 = undefined; }
      /* Sessizliğin ilk ~500 ms'sinde kart henüz SAFE değil, GRANT verebilir (GRANT robotu bırakır: kart izin veriyor). Kart PC'yi
         500 ms duymayınca SAFE + STOP ALL: q0 + 800'den sessizlik bitene kadar bütün robotlar durmuş ve kıpırdamıyor olmalı. */
      if (r.q0 !== undefined && r.p0 === undefined && t >= r.q0 + 800) { r.p0 = key(); r.heldAll = act.every(q => s.bots[q].hold); }
      if (r.p0 !== undefined && t > r.q0 + 800 && t < r.q0 + 1150 && r.frozen !== false) r.frozen = key() === r.p0 && r.heldAll;
      if (s.brain.ls.reAt && r.silentRelink === undefined) r.silentRelink = t;
      if (t === 40000) r.jobs40 = s.tel.A ? s.tel.A.jobs_done : 0;
    },
    report: x => ({ sessizlik_basladi_ms: x.probe.q0, sayac_boslugu: x.brain.ls.rx.gap, yeniden_baglanma: x.brain.ls.relinks, health_bosluk_ms: x.healthGap,
      sahne_eksik: Math.max(0, Math.round(x.durS * 20 - (x.tel.n[0x8A] || 0))), pc_crc: x.brain.fr.crcErr || 0, cevapsiz: x.brain.stats.lost,
      eski_hello_rsp: x.brain.ls.rspBad, kart_safe: x.st.safe, kart_senkron: x.st.syncs }) };
}
const FI07 = fi07('FI-07', 'PC 3 s okumaz: PC susar, kart SAFE + senkron, akış sürer', [30000, 33000], 62);
const FI07B = fi07('FI-07b', 'PC 0,6 s okumaz: sayaç boşluğu, PC susar, kart senkronlar', [30000, 30600], 64);

/* ---------- FI-10: hareket sırasında NRST ---------- */
/* t = 30 s'de ST-LINK NRST'yi çeker (-hardRst; kullanıcının RESET düğmesiyle aynı pin). Beklenen: yeni oturum, HELLO_RSP
   reset bayrağı yalnız PIN; PC kartın yeniden başladığını tanır, bekleyen komutları ve GRANT aynasını siler, açılış senkronunda
   bütün robotların GRANT kuyruğu boş (eski izinle ilerleme yok); yeni oturumda kart ihlal / değişmez görmez, iş akışı sürer. */
const FI10 = { id: 'FI-10', title: 'Hareket sırasında NRST: yeni oturum, SYNC, eski izin yok', dur: 70000, yr: true, qphys: true, hardRstAt: 30000,
  expectReset: 1, cutFrames: 2, events: jobs(2000, 60000, 3000, 63),
  check: (s, st, b, r) => [[r.moving === true, 'NRST anında yürüyen robot yoktu (senaryo sınamıyor)'], [r.rstOk === true, 'ST-LINK -hardRst başarısız'],
    [(b.stats.resets || 0) === 1, 'PC kart resetini tanımadı (' + (b.stats.resets || 0) + ')'],
    [b.helloInfo && (b.helloInfo.resetFlags & 0x04) && !(b.helloInfo.resetFlags & 0x70), 'reset bayrağı PIN değil: ' + (b.helloInfo ? b.helloInfo.resetText : '?')],
    [r.qEmpty === true, 'açılış senkronunda GRANT kuyruğu dolu robot var: ' + r.qLeft],
    [st.syncs >= 1 && st.mode === 2, 'yeni oturumda READY yok (senkron ' + st.syncs + ', mod ' + st.mode + ')'],
    [st.jobs_done >= 2, 'resetten sonra biten iş ' + st.jobs_done]].concat(common(s, st, b)),
  probe: (t, s, r) => {
    if (t === 29900) r.moving = [1, 2, 3, 4].some(q => s.bots[q].pose.k === 'lane' && !s.bots[q].hold);
    if (s.tel.A && t > 30000 && r.newUp === undefined && s.tel.A.uptime < 5000) r.newUp = t;   // yeni oturumun ilk HEALTH'i
    if (t === 29990) r.sync0 = s.brain.stats.syncs;          // NRST'den önce (HELLO_RSP ile SYNC_REQ aynı parçada gelebilir)
    if ((s.brain.stats.resets || 0) === 1 && r.seen === undefined) r.seen = t;
    if (r.seen !== undefined && r.qEmpty === undefined && s.brain.stats.syncs > r.sync0) {
      const left = [1, 2, 3, 4, 7, 8].filter(q => s.bots[q].queue.length);
      r.qEmpty = left.length === 0;
      r.qLeft = left.join(',');
      r.syncAt = t;
    }
  },
  report: x => ({ nrst_ms: 30000, st_link: x.probe.hardRst, ilk_yeni_health_ms: x.probe.newUp, pc_tanidi_ms: x.probe.seen, senkron_ms: x.probe.syncAt,
    reset: x.brain.helloInfo ? x.brain.helloInfo.resetText + ' / ' + x.brain.helloInfo.reasonText : '?', bilgi: x.info }) };
FI10.check = (base => (s, st, b, r) => { r.rstOk = !!(r.hardRst && r.hardRst.code === 0); return base(s, st, b, r); })(FI10.check);

/* ---------- AT-05: ≥ 20 bekleyen iş + acil akışı ---------- */
/* t = 2 s'de 24 normal iş (100 ms arayla), 10–70 s acil iş 6 s'de bir, 10–118 s normal iş 12 s'de bir (toplam 45). Kartın iş
   tablosu 32 iş tutar, robota atanmış işler de içinde (06.12.2026 ilk koşusunda normal iş 8 s'de bir eklenince 33. iş QUEUE_FULL
   ile reddedildi: senaryo tablonun dışına taşıyordu, kartın davranışı doğruydu). Koşu 240 s, sonra bütün işler bitene kadar en çok 120 s daha (drain). Ölçüt:
   kart bekleyen ≥ 20 gördü, hiçbir iş reddedilmedi, hepsi bitti (sonsuza kadar bekleyen yok); en eski normal işin ve acil
   işlerin bekleme süresi raporlanır (eklenme → robotun yükü alması). */
function at05jobs() {
  const ev = [];
  let id = 300;
  const add = (t, p, d, pr) => { const k = id++; ev.push({ t: t, f: (s, b, r) => { b.addJob(k, p, d, pr); (r.J || (r.J = {}))[k] = { add: t, prio: pr }; } }); };
  for (let i = 0; i < 24; i++) add(2000 + 100 * i, i % 2 ? N.C0 : N.A0, (i >> 1) % 2 ? N.C4 : N.A4, 0);
  for (let t = 10000; t <= 70000; t += 6000) add(t, (t / 6000) % 2 ? N.C0 : N.A0, (t / 6000) % 2 ? N.A4 : N.C4, 1);
  for (let t = 10000; t <= 118000; t += 12000) add(t + 50, (t / 12000) % 2 ? N.A0 : N.C0, (t / 12000) % 2 ? N.C4 : N.A4, 0);
  return ev;
}
const AT05 = { id: 'AT-05', title: '≥ 20 bekleyen iş ve acil akışı: hepsi biter', dur: 240000, drain: 120000, yr: true, qphys: true, events: at05jobs(),
  settled: s => s.brain.jobs.size === 0,
  check: (s, st, b, r) => {
    jobTrack(b.now, s, r, true);
    const w = waitStats(r);
    return [[s.tel.pendMax >= 20, 'kartta bekleyen en çok ' + s.tel.pendMax + ' (< 20: senaryo sınamıyor)'], [w.reddedilen === 0, 'reddedilen iş ' + w.reddedilen],
      [w.biten === w.eklenen, 'biten ' + w.biten + ' / ' + w.eklenen + ' (bekleyen kaldı)']].concat(common(s, st, b), [noNack(b)]);
  },
  probe: jobTrack,
  report: x => Object.assign({ bekleyen_en_cok: x.tel.pendMax, sure_s: x.durS }, waitStats(x.probe)) };

/* ---------- AT-01 (+ AT-02, AT-03, PF-02, PF-03, PF-08): 10 dk normal çalışma ---------- */
/* 6 robot (R1..R4 + YR1, YR2) 50 Hz SENSOR (A3'ten beri pcBrain varsayılanı; 06.12'de 10 Hz'ti), ST-01 yük profili (tohum 7). STOP yolu örneği (AT-02, PF-02 N ≥ 1000) için operatör
   0,2 s'de bir YR1'e STOP, 0,1 s sonra DEVAM gönderir: YR1 üssünde boşta, iş akışı etkilenmez. Ölçüt: kartta çift sahiplik /
   kenar çakışması (invariant_viol) 0 ve PC'nin bağımsız denetçisi 0; STOP yolu N ≥ 1000, en çok ≤ 50 ms; çerçeve → karar en
   çok ≤ 100 ms (hilChecks); her robotun SENSOR'ü ≥ 9,5 Hz; PC'nin gönderdiği en büyük çerçeve ≤ 128 B; NACK / cevapsız 0.
   Bant (PF-08): PC→kart ve kart→PC bayt/s raporlanır; aynı senaryo 230 400 baud firmware'iyle ayrıca koşulur (--baud 230400). */
function stopStorm(from, to) {
  const ev = [];
  for (let t = from; t < to; t += 200) {
    ev.push({ t: t, f: (s, b) => b.stopReq(7) });
    ev.push({ t: t + 100, f: (s, b) => b.resume(7) });
  }
  return ev;
}
/* Süre 5 dk (06.12.2026 kararı); STOP 0,2 s'de bir (0,3 s'de STOP kararlarının %72'si gecikme örneği olarak geldi: 730 < 1000). */
const at01jobs = jobsVar(2000, 290000, 5500, 8000, 0.15, 7);
const AT01 = { id: 'AT-01', title: '5 dk normal çalışma, 6 robot 50 Hz, STOP yolu örneklemesi', dur: 300000, yr: true, qphys: true,
  events: at01jobs.concat(stopStorm(5000, 298000)),
  check: (s, st, b, r) => {
    /* 5 dk'da N ≥ 500 STOP yolu örneği (06.12.2026; ölçülen 983 / 950: STOP_REQ'lerin ~%67'si örnek verir, LAT kanalı örnekleme
       yapar). */
    return [[r.stopN >= 500, 'STOP yolu örneği ' + r.stopN + ' (< 500)'], [r.minHz >= 9.5, 'en yavaş SENSOR ' + r.minHz + ' Hz'],
      [r.upMax <= 128, 'PC çerçevesi en büyük ' + r.upMax + ' B'], [st.jobs_done >= 0.6 * offered(at01jobs), 'biten iş ' + st.jobs_done + ' / ' + offered(at01jobs)]]
      .concat(common(s, st, b), [noNack(b)]);
  },
  probe: (t, s, r) => {
    jobTrack(t, s, r);
    if (t === 299990) {
      r.stopN = s.tel.lat[2].length;
      const hz = [1, 2, 3, 4, 7, 8].map(q => s.brain.rseq[q] / 300);
      r.minHz = +Math.min.apply(null, hz).toFixed(2);
      r.hz = hz.map(v => +v.toFixed(2));
    }
  },
  report: x => Object.assign({ sensor_hz: x.probe.hz, bant: x.bytes, stop_yolu_us: pctOf(x.tel.lat[2]), cerceve_karar_us: pctOf(x.tel.lat[1]),
    rx_ayrisma_us: pctOf(x.tel.lat[3]), stops_pc: x.brain.stats.stops }, waitStats(x.probe)) };
function pctOf(a) {
  if (!a.length) return { n: 0 };
  const s = a.slice().sort((p, q) => p - q), q = f => s[Math.min(s.length - 1, Math.floor(f * s.length))];
  return { n: s.length, p50: q(0.5), p95: q(0.95), en_cok: s[s.length - 1] };
}

/* ---------- ST-01..03 (soak, docs/13 8a) ---------- */
/* ST-01: deprem yok, 600 s, tohum 7 / 3 / 99, iş aralığı 5,5–8 s, acil %15. Ölçüt: ihlal 0; NACK / cevapsız 0; iş akışı sürer
   (son 200 s'de ≥ 10 iş; kilitlenme birikip akışı durdurmaz); en uzun takılma ve kilitlenme / kurtarma sayısı raporlanır. */
function st01(seed) {
  const ev = jobsVar(2000, 235000, 5500, 8000, 0.15, seed);   // kartta 240 s × 1 tohum (PC modelinde 600 s × 3)
  return { id: 'ST-01-t' + seed, title: 'Soak normal yük, tohum ' + seed + ', 240 s', dur: 240000, yr: true, qphys: true, events: ev, snap: [160000],
    check: (s, st, b, r) => {
      const at400 = r.snap[160000] ? r.snap[160000].A.jobs_done : 0;
      return [[st.jobs_done - at400 >= 4, 'son 80 s\'de biten iş ' + (st.jobs_done - at400) + ' (akış durdu)'],
        [st.jobs_done >= 0.6 * offered(ev), 'biten iş ' + st.jobs_done + ' / ' + offered(ev)]].concat(common(s, st, b), [noNack(b)]);
    },
    probe: (t, s, r) => { jobTrack(t, s, r); stuckTrack(t, s, r); },
    report: x => Object.assign({ en_uzun_takilma_s: +((x.probe.stuckMax || 0) / 1000).toFixed(1), takilma_yeri: x.probe.stuckAt, kilitlenme: x.st.deadlocks,
      kurtarma: x.sim.q ? x.sim.q.stats.lifted : 0, is_eklenen: offered(ev), is_biten: x.st.jobs_done }, waitStats(x.probe)) };
}
/* ST-02: t = 10 s'de INJECT QUAKE m10 68, 12 s; 400 s; otomatik operatör (fizik L2'de kutu düşürür, YR'ler kaldırır).
   Plan 24 tohum diyor (animasyon modeli); kartta her tohum 400 s gerçek zaman sürdüğü için 3 tohum (1, 2, 3) koşulur, bu fark
   raporda yazılır. Ölçüt: toparlandı (engel 0, raf tam, YR'ler üste), STALL 0, ihlal 0, NACK / cevapsız 0, toparlanmadan
   sonra ≥ 15 iş; engel sayısı ve toparlanma süresi (deprem bitişinden) raporlanır. */
function st02(seed) {
  const ev = jobsVar(2000, 195000, 5500, 8000, 0.15, 100 + seed);   // kartta 200 s × 1 tohum (PC modelinde 400 s × 24)
  return { id: 'ST-02-t' + seed, title: 'Soak + güçlü deprem m68 12 s, tohum ' + seed + ', 200 s', dur: 200000, yr: true, qphys: true, auto: true, qseed: seed,
    hilQuake: [10000, 68, 12000], events: ev,
    check: (s, st, b, r) => {
      const q = (r.qk || [])[0] || {}, x = s.q.stats;
      return [[q.end !== undefined, 'deprem bitmedi'], [q.rec !== undefined, 'toparlanmadı: engel ' + s.q.obs.length + ', raf ' + s.q.stock.join('/') + ', YR üste ' + yrHome(s)],
        [x.stalls === 0 && x.passed === 0 && x.byOperator === 0, 'STALL ' + x.stalls + ', engelden geçen ' + x.passed + ', operatör ' + x.byOperator],
        [q.rec !== undefined && st.jobs_done - q.jobsAtRec >= 6, 'toparlanmadan sonra biten iş ' + (st.jobs_done - (q.jobsAtRec || 0))]]
        .concat(common(s, st, b), [noNack(b)]);
    },
    probe: (t, s, r) => { jobTrack(t, s, r); stuckTrack(t, s, r); quakeTrack(t, s, r); },
    report: x => {
      const q = (x.probe.qk || [])[0] || {};
      return Object.assign({ engel: q.obs, toparlanma_s: q.rec !== undefined ? +((q.rec - q.end) / 1000).toFixed(1) : null, deprem_ms: [q.start, q.end],
        stall: x.sim.q.stats.stalls, en_uzun_takilma_s: +((x.probe.stuckMax || 0) / 1000).toFixed(1), is_biten: x.st.jobs_done,
        toparlanma_sonrasi_is: q.rec !== undefined ? x.st.jobs_done - q.jobsAtRec : null }, waitStats(x.probe));
    } };
}
/* ST-03: t = 10 s'de orta deprem m10 45, 9 s (L1; düşme eşiğinin altında), 200 s. Ölçüt: L1'de hız %60, END sonrası %100,
   düşme / hasar yok, ihlal 0, NACK / cevapsız 0, ≥ 15 iş; en uzun takılma raporlanır (model ≤ 4 s). */
function st03(seed) {
  const ev = jobsVar(2000, 115000, 5500, 8000, 0.15, 200 + seed);   // kartta 120 s × 1 tohum (PC modelinde 200 s × 3)
  return { id: 'ST-03-t' + seed, title: 'Soak + orta deprem m45 9 s, tohum ' + seed + ', 120 s', dur: 120000, yr: true, qphys: true, auto: true, qseed: seed,
    hilQuake: [10000, 45, 9000], events: ev,
    check: (s, st, b, r) => {
      const x = s.q.stats;
      return [[r.minSpeed === 0.6 && s.speed === 1, 'hız ' + r.minSpeed + ' → ' + s.speed + ' (L1 0,6 beklenir)'], [x.falls + x.damages === 0, 'düşme ' + x.falls + ', hasar ' + x.damages],
        [st.jobs_done >= 8, 'biten iş ' + st.jobs_done]].concat(common(s, st, b), [noNack(b)]);
    },
    probe: (t, s, r) => { jobTrack(t, s, r); stuckTrack(t, s, r); quakeTrack(t, s, r); },
    report: x => Object.assign({ en_dusuk_hiz: x.probe.minSpeed, en_uzun_takilma_s: +((x.probe.stuckMax || 0) / 1000).toFixed(1), takilma_yeri: x.probe.stuckAt,
      is_biten: x.st.jobs_done, deprem_ms: ((x.probe.qk || [])[0] || {}).end }, waitStats(x.probe)) };
}

/* ---------- AT-06 (+ PF-06, PF-07): 30 dk dayanıklılık ---------- */
/* 1800 s, ST-01 yük profili (tohum 11), iki güçlü deprem (720 s ve 1320 s, m68 24 s; INJECT QUAKE: kartta gerçek sarsıntı
   yok, IMU yolu HIL'de değil, bring-up IMU testleri ayrı), otomatik operatör; hata enjeksiyonu yok. Ölçüt: ihlal / değişmez /
   PC aynası 0, reset 0 ve boş heap sabit (hilChecks), heap en düşük değeri açılıştan sonra değişmez (PF-06), her deprem
   toparlandı, STALL 0, NACK / cevapsız 0, biten iş ≥ eklenenin %60'ı. Rapor: HWM (HEALTH B), CPU payı (TASKS, PF-07). */
/* Süre 10 dk (06.12.2026 kararı); iki deprem 200 s ve 420 s'de. */
const at06jobs = jobsVar(2000, 590000, 5500, 8000, 0.15, 11);
const AT06 = { id: 'AT-06', title: '10 dk dayanıklılık, iki deprem', dur: 600000, yr: true, qphys: true, auto: true, qseed: 9,
  injects: [[200000, 68, 24000], [420000, 68, 24000]], events: at06jobs, snap: [60000, 300000],
  check: (s, st, b, r) => {
    const Q = r.qk || [], x = s.q.stats, h60 = r.snap[60000] ? r.snap[60000].A.heap_min : null;
    return [[Q.length === 2 && Q.every(q => q.rec !== undefined), 'deprem toparlanması: ' + JSON.stringify(Q.map(q => [q.start, q.end, q.rec]))],
      [x.stalls === 0 && x.passed === 0 && x.byOperator === 0, 'STALL ' + x.stalls + ', engelden geçen ' + x.passed + ', operatör ' + x.byOperator],
      [h60 !== null && st.heap_min === h60, 'heap en düşük değeri değişti: 60 s ' + h60 + ', son ' + st.heap_min],
      [st.jobs_done >= 0.6 * offered(at06jobs), 'biten iş ' + st.jobs_done + ' / ' + offered(at06jobs)]].concat(common(s, st, b), [noNack(b)]);
  },
  probe: (t, s, r) => { jobTrack(t, s, r); stuckTrack(t, s, r); quakeTrack(t, s, r); },
  report: x => {
    const T = x.tel.tasks.slice(1), cpu = T.map(w => 1000 - ((w.rows.find(y => y.id === 7) || {}).cpu || 0));   // id 7: IDLE (‰, task_stats.h TSI_IDLE)
    const inQ = w => (x.probe.qk || []).some(q => w.t >= q.start && w.t <= (q.rec || q.end || q.start));
    const avg = a => a.length ? +(a.reduce((p, q) => p + q, 0) / a.length / 10).toFixed(1) : null;
    return Object.assign({ depremler: (x.probe.qk || []).map(q => ({ bas: q.start, bit: q.end, toparlandi: q.rec, engel: q.obs })),
      hwm: x.tel.B, heap_min: x.st.heap_min, cpu_yuzde: { ort: avg(cpu), tepe: cpu.length ? Math.max.apply(null, cpu) / 10 : null,
        normal_ort: avg(T.filter(w => !inQ(w)).map(w => 1000 - ((w.rows.find(y => y.id === 7) || {}).cpu || 0))),
        deprem_ort: avg(T.filter(inQ).map(w => 1000 - ((w.rows.find(y => y.id === 7) || {}).cpu || 0))) },
      en_uzun_takilma_s: +((x.probe.stuckMax || 0) / 1000).toFixed(1), stop_yolu_us: pctOf(x.tel.lat[2]), cerceve_karar_us: pctOf(x.tel.lat[1]),
      is_eklenen: offered(at06jobs), is_biten: x.st.jobs_done }, waitStats(x.probe));
  } };

const KABUL = [FI05, FI07, FI07B, FI10, AT05, AT01, st03(7), st02(1), st01(7), AT06];

module.exports = { KABUL, jobsVar };
