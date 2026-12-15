// HIL (donanım-döngüde): SIL senaryoları gerçek kartta, ürün firmware'iyle. PC tarafı SIL ile aynı (phys.js robotları +
// pcbrain.js uzak beyin, tests/host/sil_scen.js senaryo ve ölçütleri); taşıma seri köprü (serial_bridge.py, 1 Mbaud).
// Zaman gerçek: 10 ms'lik sanal saat duvar saatini izler, geride kalırsa adımlar art arda işlenir. Her senaryodan önce kart
// ST-LINK ile resetlenir (temiz dünya, yeni oturum). Kart sayaçları HEALTH sayfa A'dan, SIL'deki adlarla okunur.
//   node tests/hil/test_hil.js --port COM6 [--only HIL-01,HIL-04] [--out results/hil] [--baud 1000000] [--set sil|kabul]
// --set kabul: kabul, hata enjeksiyonu ve soak senaryoları (tests/hil/kabul_scen.js; FI-05/07/10, AT-01/05/06, ST-01..03).
// Senaryo ek alanları: rxMute [t0, t1] (PC okumaz, gelen baytlar atılır), hardRstAt (ST-LINK NRST, kart yeniden başlar),
// expectReset (beklenen reset sayısı), cutFrames (kasıtlı kesilen çerçeve: PC CRC sayısı bilgi), qseed (deprem fiziği tohumu),
// snap [t...] (o anda kart sayaçlarının kopyası), report(r) (rapora giren ölçümler).
// Ek ölçütler (her senaryo): koşu boyunca reset yok (oturum ve uptime), HEALTH ≥ 4 Hz, SCENE_R ≥ 18 Hz, PC'de CRC hatası
// yok, çerçeve→karar en büyük < 100 ms, STOP yolu < 50 ms (örnek varsa).
'use strict';
const path = require('path');
const fs = require('fs');
const { spawn, spawnSync } = require('child_process');
const readline = require('readline');
const ROOT = path.join(__dirname, '..', '..');
const ALGO = path.join(ROOT, 'tools', 'html', '19_algo');
const PHYS = require(path.join(ALGO, 'common', 'phys.js'));
const D = require(path.join(ALGO, 'common', 'depot.js'));
const PCB = require(path.join(ALGO, 'common', 'pcbrain.js'));
const QPHYS = require(path.join(ALGO, 'common', 'quake_phys.js'));
const { SIL } = require(path.join(ROOT, 'tests', 'host', 'sil_scen.js'));
const CLI = 'C:\\Program Files\\STMicroelectronics\\STM32Cube\\STM32CubeProgrammer\\bin\\STM32_Programmer_CLI.exe';
const WIRE_TO_MODE = { 0: 0, 1: 1, 3: 2, 4: 3, 6: 4, 5: 5 };          // kablo modu → ctrl_core CtrlMode (SIL ölçütleri)

const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const PORT = arg('--port', 'COM6');
const BAUD = arg('--baud', '1000000');                      // PF-08: firmware APP_UART_BAUD ile aynı olmalı
const SET = arg('--set', 'sil');
const ONLY = arg('--only', '') ? arg('--only', '').split(',') : null;
const OUT = path.join(ROOT, arg('--out', path.join('results', 'hil')));
const sleep = ms => new Promise(r => setTimeout(r, ms));
/* p50 / p95 / en büyük (AT-02, AT-03: N ve dağılım) */
const pct = a => {
  if (!a.length) return { n: 0 };
  const s = a.slice().sort((x, y) => x - y), q = f => s[Math.min(s.length - 1, Math.floor(f * s.length))];
  return { n: s.length, p50: q(0.5), p95: q(0.95), max: s[s.length - 1] };
};

function bridge(port) {
  const p = spawn('python', ['-I', path.join(__dirname, 'serial_bridge.py'), '--port', port, '--baud', BAUD], { stdio: ['pipe', 'pipe', 'inherit'] });
  const rl = readline.createInterface({ input: p.stdout });
  const b = { onData: null, up: 0, down: 0, close: () => { p.stdin.write('Q\n'); p.stdin.end(); } };   // up / down: PC→kart / kart→PC bayt (PF-08)
  b.write = f => { b.up += f.length; b.upMax = Math.max(b.upMax || 0, f.length); p.stdin.write('W ' + Buffer.from(f).toString('hex') + '\n'); };
  rl.on('line', l => {
    if (!l.startsWith('R ')) return;
    const bytes = Array.from(Buffer.from(l.slice(2), 'hex'));
    b.down += bytes.length;
    if (b.onData) b.onData(bytes);
  });
  return b;
}

function resetBoard() {
  const r = spawnSync(CLI, ['-c', 'port=SWD', 'mode=HOTPLUG', '-rst'], { encoding: 'utf8', timeout: 30000 });
  if (r.status !== 0) throw new Error('ST-LINK reset başarısız: ' + (r.stdout || '') + (r.stderr || ''));
}

const u16 = (p, i) => (p[i] << 8) | p[i + 1];
const u32 = (p, i) => ((p[i] << 24) >>> 0) + (p[i + 1] << 16) + (p[i + 2] << 8) + p[i + 3];
function pageA(p) {
  return { wire_mode: p[1], mode: WIRE_TO_MODE[p[1]], overlay: p[2], sup: p[3], uptime: u32(p, 4), feeds: u32(p, 8), m10: p[12], imu: p[13],
    fps: p[14], rx_bytes: u32(p, 15), crc_err: u16(p, 19), frame_err: u16(p, 21), rx_drops: u16(p, 23), rx_errors: u16(p, 25),
    sensor_drop: u16(p, 27), cmd_full: u16(p, 29), tx_full: u16(p, 31), tx_timeouts: u16(p, 33), pending: p[35], jobs_done: u16(p, 36),
    grants: u16(p, 38), routes: u16(p, 40), deadlocks: u16(p, 42), invariant: u16(p, 44), unknown: p[46], obstacles: p[47],
    trace_lost: u16(p, 48), heap_min: u16(p, 50), streak: p[52], prev_reason: p[53], syncs: p[54], recoveries: p[55], degraded: p[56],
    first_feed_ms: u16(p, 57), stalls: p[59], violations: u16(p, 60), safe: p[62], quarantines: p[63] };
}
function pageB(p) {
  const hwm = [];
  for (let i = 0; i < 6; i++) hwm.push(u16(p, 1 + 2 * i));
  return { hwm_parser: hwm[0], hwm_ctrl: hwm[1], hwm_tx: hwm[2], hwm_imu: hwm[3], hwm_display: hwm[4], hwm_sup: hwm[5],
    rx_stream_max: u16(p, 13), rx_ts_max: p[15], cmd_q_max: p[16], sensor_q_max: p[17], tx_ctrl_max: p[18],
    f2d_max_us: u32(p, 19), stop_max_us: u32(p, 23), imu_block_max_us: u16(p, 27), display_frame_max_us: u16(p, 29), ctrl_turn_max_us: u16(p, 31),
    ls_seal_max_us: u16(p, 33), ls_open_max_us: u16(p, 35), ls_auth_fail: p[37], ls_replay: p[38], ls_plain: p[39],   // K-27
    q_now: [p[40], p[41], p[42], p[43]], diag_q_drop: u16(p, 44), trace_lock_to: u16(p, 46), lat_lock_to: u16(p, 48),   // S16, A18
    lat_lost: p.length >= 54 ? u16(p, 50) : null, lat_rx_lost: p.length >= 54 ? u16(p, 52) : null };   // H-114
}

async function run(br, sc) {
  resetBoard();
  await sleep(1500);                                         // açılış: SDRAM, ekran arka planı, IMU kurulumu
  const tel = { A: null, B: null, n: {}, lat: { 1: [], 2: [], 3: [] }, trace: 0, uptime: 0, resets: 0, sessions: new Set(), syncReasons: [], timeline: [],
                tasks: [], healthT: [], pendMax: 0, trRing: [], trViol: null };         // TASKS (0x91, U3): her pencerenin çözülmüş hali; healthT: HEALTH A'nın PC zamanı
  const up0 = br.up, down0 = br.down;
  br.upMax = 0;                                              // AT-01: PC'nin bu koşudaki en büyük çerçevesi
  const logs = [];
  const silent = t => sc.silent && t >= sc.silent[0] && t < sc.silent[1];
  const rxMuted = t => sc.rxMute && t >= sc.rxMute[0] && t < sc.rxMute[1];   // FI-07: PC okumaz, baytlar atılır (VCP akış denetimsiz)
  let brain = null;
  let sim = null;
  const other = v => {
    const p = v.payload;
    tel.n[v.type] = (tel.n[v.type] || 0) + 1;
    if (v.type === 0x89 && p[0] === 1) {
      const a = pageA(p);
      if (tel.A && a.uptime < tel.uptime) tel.resets++;
      tel.uptime = a.uptime;
      tel.A = a;
      tel.healthT.push(brain.now);
      tel.pendMax = Math.max(tel.pendMax, a.pending);
    } else if (v.type === 0x89 && p[0] === 2) tel.B = pageB(p);
    else if (v.type === 0x8D) { for (let i = 0; i < p[1]; i++) tel.lat[p[0]].push(u32(p, 2 + 4 * i)); }
    else if (v.type === 0x8C) {                                  // TRACE: 1 + k × 14 B (A-16); son 400 kayıt, ihlalde öncesiyle saklanır
      tel.trace += p[0];
      for (let i = 0; i < p[0]; i++) {
        const o = 1 + 14 * i;
        const rec = { t: u32(p, o), seq: u16(p, o + 4), actor: p[o + 6], ev: p[o + 7], robot: p[o + 8], res: p[o + 9], result: p[o + 10],
                      arg: (p[o + 11] << 16) | (p[o + 12] << 8) | p[o + 13] };
        tel.trRing.push(rec);
        if (tel.trRing.length > 400) tel.trRing.shift();
        if (rec.ev === 27 && !tel.trViol) tel.trViol = tel.trRing.slice(-150);   // TE_VIOLATION: değişmez / kural dışı giriş
      }
    }
    else if (v.type === 0x8B && sim && sim.q) sim.q.onQuake(p[0], p[1], p[2]);   // QUAKE: kartın seviye kararı (deprem fiziği)
    else if (v.type === 0x90 && sim && sim.q) sim.q.onSeis(p[0], p[1]);
    else if (v.type === 0x91) {                                  // TASKS: pencere, heap, task satırları (12 B)
      const rows = [];
      for (let i = 0; i < p[4]; i++) {
        const o = 5 + 12 * i, g = k => (p[o + k] << 8) | p[o + k + 1];
        rows.push({ id: p[o], cpu: g(1), loops: g(3), avg: g(5), max: g(7), jit: g(9), miss: p[o + 11] });
      }
      tel.tasks.push({ t: brain ? brain.now : 0, win: (p[0] << 8) | p[1], heapFree: (p[2] << 8) | p[3], heapMin: tel.A ? tel.A.heap_min : null, rows: rows });
    }
  };
  brain = PCB.pcBrain({ send: f => { if (!silent(brain.now)) br.write(f); }, log: (txt, cls) => logs.push({ t: brain.now, txt: txt, cls: cls }), other: other });
  sim = PHYS.make(brain, { dur: (sc.dur + (sc.drain || 0)) / 1000 + 1, events: [] });
  brain.attach(sim);
  for (let r = 1; r <= D.CARRIERS; r++) sim.place(r, 12 + r, []);          // filo: 4 taşıyıcı (app_config.h APP_CARRIERS)
  if (sc.yr) { sim.place(7, 19, []); sim.place(8, 20, []); }              // YR1 / YR2 üslerinde
  if (sc.qphys) sim.q = QPHYS.attach(sim, brain, { auto: !!sc.auto, remote: true, seed: sc.qseed || 5, event: (r, txt) => logs.push({ t: brain.now, txt: 'DEPREM ' + txt }) });
  sim.tel = tel;                                             // kabul senaryolarının probe'u kart sayaçlarını okur (FI-05 unknown, AT-05 pending)
  const injects = sc.injects || (sc.hilQuake ? [sc.hilQuake] : []);
  const probe = { snap: {} };
  br.onData = bytes => { if (!silent(brain.now) && !rxMuted(brain.now)) brain.recv(bytes); };
  const t0 = Date.now();
  let t = 0;
  let behindMax = 0;
  brain.hello();
  /* sc.drain: süre dolunca sürmekte olan kurtarma bitene kadar en çok drain ms daha (SIL-11; ölçüt aynı). */
  while (t < sc.dur || (sc.drain && t < sc.dur + sc.drain && !sc.settled(sim))) {
    const real = Date.now() - t0;
    if (real < t + 10) { await sleep(2); continue; }
    behindMax = Math.max(behindMax, real - t - 10);
    t += 10;
    brain.now = t;
    if (!brain.session && t % 300 === 0) brain.hello();       // kart açılıyorsa HELLO kaybolmuş olabilir
    if (brain.session) tel.sessions.add(brain.session);
    injects.forEach(j => { if (t === j[0]) { brain.inject(1, j[1], j[2]); if (sim.q) sim.q.start(j[1], j[2]); } });   // INJECT QUAKE; PC fiziği aynı M(t)
    sc.events.forEach(e => { if (e.t === t) e.f(sim, brain, probe); });
    if (sc.hardRstAt === t) {                                // FI-10: NRST (ST-LINK), beklemeden; koşu sürer
      probe.hardRst = { t: t };
      const h = spawn(CLI, ['-c', 'port=SWD', 'mode=HOTPLUG', '-hardRst'], { stdio: 'ignore' });
      h.on('exit', code => { probe.hardRst.code = code; probe.hardRst.doneAt = brain.now; });
    }
    if (sc.snap && sc.snap.includes(t)) {
      probe.snap[t] = { A: Object.assign({}, tel.A || {}), B: Object.assign({}, tel.B || {}), pc_inv: sim.inv.length, lost: brain.stats.lost,
                        nacks: Object.assign({}, brain.stats.nacks), lat_n: { f2d: tel.lat[1].length, stop: tel.lat[2].length },
                        lat_max: { f2d: tel.lat[1].length ? Math.max.apply(null, tel.lat[1]) : 0, stop: tel.lat[2].length ? Math.max.apply(null, tel.lat[2]) : 0 } };
    }
    if (sc.probe) sc.probe(t, sim, probe);
    if (t % 20 === 0) sim.step();
    if (t % 5000 === 0 && tel.A) tel.timeline.push({ t: t, done: tel.A.jobs_done, grants: tel.A.grants, pending: tel.A.pending,
      waits: sim.bots.slice(1, 7).map(x => x.wait || (x.hold ? 'HOLD' : '-')) });
  }
  const tEnd = Date.now();
  probe.drainMs = Math.max(0, t - sc.dur);                    // süre sonrası bekleme (rapor)
  probe.upMax = br.upMax;
  /* Ölçütler koşu bitimindeki robot durumuna bakar: PC burada SENSOR'ü keser, kart 500 ms sessizlikte SAFE'e geçip
     STOP ALL gönderir; bu STOP aşağıdaki 500 ms beklemede gelirse rotası olan robot "tutuluyor" görünürdü (SIL-03
     ölçütü; iki 500 ms arasında yarış, H-80). Bekleme yalnız son HEALTH A ve B için. */
  const holds = sim.bots.map(x => (x ? x.hold : false));            // bots[0] boş (robot 1..8)
  await sleep(500);                                          // son HEALTH A ve B
  sim.bots.forEach((x, i) => { if (x) x.hold = holds[i]; });
  const durS = (tEnd - t0) / 1000;
  const st = Object.assign({}, tel.A || {});
  let gap = 0;
  for (let i = 1; i < tel.healthT.length; i++) gap = Math.max(gap, tel.healthT[i] - tel.healthT[i - 1]);
  const bytes = { up: br.up - up0, down: br.down - down0 };
  bytes.up_Bps = Math.round(bytes.up / durS);
  bytes.down_Bps = Math.round(bytes.down / durS);
  return { sim: sim, st: st, brain: brain, probe: probe, logs: logs, tel: tel, durS: durS, behindMax: behindMax, sc: sc, healthGap: gap, bytes: bytes };
}

/* TASKS denetimleri (U3, determinizm): ~1 Hz geliyor; ilk pencere (açılış) dışında 6 uygulama task'ı her pencerede tur
   atıyor (tıkanma yok); ctrl'de kaçan tik yok ve tik sapması < 1 ms (CPU_HOG senaryosu hariç: sc.hog); boş heap koşu
   boyunca hiç değişmiyor (çalışırken bellek ayrılmıyor, HT-DET-02). */
function taskChecks(r) {
  const T = r.tel.tasks.slice(1).filter(w => !(r.sc.expectReset && w.win <= 1)), d = r.durS;   // reset sonrası açılış penceresi de atlanır
  const ctrl = T.map(w => w.rows.find(x => x.id === 2)).filter(Boolean);
  const stalled = T.filter(w => w.rows.some(x => x.id <= 6 && x.loops === 0)).length;
  const miss = ctrl.reduce((a, x) => a + x.miss, 0), jit = ctrl.reduce((a, x) => Math.max(a, x.jit), 0);
  const heaps = new Set(r.tel.tasks.map(w => w.heapFree));
  const out = [[r.tel.tasks.length / d >= 0.8, 'TASKS ' + (r.tel.tasks.length / d).toFixed(2) + ' Hz'],
    [stalled === 0, 'tur atmayan task penceresi ' + stalled], [heaps.size <= 1, 'boş heap koşuda değişti: ' + [...heaps].join(', ')]];
  /* ctrl tiki tick kancasından gelir (TICK-01 çözümü, 06.12.2026): uyanma yalnız daha öncelikli task'ların (parser, imu,
     supervisor) ve kesmelerin süresi kadar gecikir, bir tick'e ulaşmaz. Ölçüt: kaçan tik yok ve hiçbir pencerede sapma bir
     tick'in altında (< 1000 µs). Bir tick ve üstü sapmalı pencereler ayrıca sayılır (rapor; çözümden önce 13 koşunun 5'inde vardı). */
  const late = ctrl.filter(x => x.jit >= 1000).length;
  r.lateTicks = late;
  if (!r.sc.hog) out.push([miss === 0 && jit < 1000, 'ctrl kaçan tik ' + miss + ', en büyük sapma ' + jit + ' µs (bir tick ve üstü sapmalı pencere ' + late + ')']);
  return out;
}

function hilChecks(r) {
  const n = r.tel.n, d = r.durS;
  const max = a => a.reduce((x, y) => (y > x ? y : x), 0);   // apply değil: 50 Hz SENSOR'de dizi argüman sınırını aşıyor
  const f2d = max(r.tel.lat[1]), stop = max(r.tel.lat[2]);
  const crcPc = r.brain.fr.crcErr || 0;
  const nr = r.sc.expectReset || 0;
  /* Kasıtlı kesinti (rxMute, NRST): kesintinin iki yanındaki yarım çerçeve PC'de CRC hatası olur; reset sonrası kart eski oturumun
     şifreli çerçevelerini açamaz (ls_auth_fail). Bunlar o senaryoda ölçüt değil bilgi (r.info), sınırı cutFrames. */
  r.info = [];
  const cut = r.sc.cutFrames || 0;
  const linkOk = (ok, msg) => { if (nr || cut) { r.info.push(msg); return [true, msg]; } return [ok, msg]; };
  return [[r.tel.resets === nr && r.tel.sessions.size === 1 + nr, 'kart koşu sırasında resetlendi (oturum ' + r.tel.sessions.size + ', uptime geri ' + r.tel.resets + ', beklenen ' + nr + ')'],
    [r.st.sup === 0, 'supervisor FAULT'], [(n[0x89] || 0) / d >= 4, 'HEALTH ' + ((n[0x89] || 0) / d).toFixed(1) + ' Hz'],
    [(n[0x8A] || 0) / d >= 18, 'SCENE_R ' + ((n[0x8A] || 0) / d).toFixed(1) + ' Hz'], [crcPc <= cut, 'PC CRC hatası ' + crcPc + (cut ? ' (kasıtlı kesinti, sınır ' + cut + ')' : '')],
    linkOk(r.st.crc_err === 0 && r.st.rx_drops === 0, 'kart RX: CRC ' + r.st.crc_err + ', kayıp ' + r.st.rx_drops),
    [f2d < 100000, 'çerçeve→karar en büyük ' + f2d + ' µs'], [stop < 50000, 'STOP yolu en büyük ' + stop + ' µs'],
    linkOk(!r.tel.B || (r.tel.B.ls_auth_fail === 0 && r.tel.B.ls_replay === 0), 'şifreli bağlantı: doğrulanamayan ' + (r.tel.B ? r.tel.B.ls_auth_fail : '?') +
      ', tekrar ' + (r.tel.B ? r.tel.B.ls_replay : '?')),   // K-27: saldırısız koşuda 0
    [!r.tel.B || r.tel.B.lat_lost === 0, 'gecikme ölçümü: ezilen karar örneği ' + (r.tel.B ? r.tel.B.lat_lost : '?') + ' (H-114)']].concat(taskChecks(r));
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const br = bridge(PORT);
  let fails = 0;
  const summary = [];
  const LIST = SET === 'kabul' ? require(path.join(__dirname, 'kabul_scen.js')).KABUL : SIL;
  for (const sc0 of LIST) {
    const id = SET === 'kabul' ? sc0.id : sc0.id.replace('SIL', 'HIL');
    if (ONLY && !ONLY.includes(id)) continue;
    if (sc0.silOps) continue;                  // kart tarafı olayı yalnız SIL'de benzetilir (SIL-15: FAULT + reset); kartta karşılığı WD-04, sayfa senaryosu
    if (sc0.hilSkip) continue;                 // kartta başka kimlikle koşulur (SIL-16 → kabul seti FI-07)
    const sc = Object.assign({}, sc0, { id: id });
    const r = await run(br, sc);
    const bad = sc.check(r.sim, r.st, r.brain, r.probe).concat(hilChecks(r)).filter(c => !c[0]);
    const lat = k => { const a = r.tel.lat[k]; return a.length ? { n: a.length, max_us: a.reduce((x, y) => (y > x ? y : x), 0), mean_us: Math.round(a.reduce((x, y) => x + y, 0) / a.length) } : { n: 0 }; };
    const tsum = {};                                         // task başına koşu özeti (U3): CPU ortalama / en çok, en uzun tur, sapma, kaçan
    r.tel.tasks.slice(1).forEach(w => w.rows.forEach(x => {
      const o = tsum[x.id] || (tsum[x.id] = { n: 0, cpu_sum: 0, cpu_max: 0, avg_max: 0, max_us: 0, jit_max: 0, miss: 0 });
      o.n++; o.cpu_sum += x.cpu; o.cpu_max = Math.max(o.cpu_max, x.cpu); o.avg_max = Math.max(o.avg_max, x.avg);
      o.max_us = Math.max(o.max_us, x.max); o.jit_max = Math.max(o.jit_max, x.jit); o.miss += x.miss;
    }));
    Object.values(tsum).forEach(o => { o.cpu_avg_pm = Math.round(o.cpu_sum / o.n); delete o.cpu_sum; });
    const rec = { id: id, title: sc.title, pass: bad.length === 0, fails: bad.map(c => c[1]), dur_s: r.durS, behind_max_ms: r.behindMax,
      drain_ms: r.probe.drainMs || 0, baud: Number(BAUD), bytes: r.bytes, health_gap_max_ms: r.healthGap, pending_max: r.tel.pendMax,
      scene_missing: Math.max(0, Math.round(r.durS * 20 - (r.tel.n[0x8A] || 0))), info: r.info, snap: r.probe.snap,
      hello: r.brain.helloInfo, report: sc.report ? sc.report(r) : undefined,
      trace_viol: r.tel.trViol, pc_fr: { ok: r.brain.fr.ok, crc: r.brain.fr.crcErr, len: r.brain.fr.lenErr, tmo: r.brain.fr.tmo, junk: r.brain.fr.junk },   // PC çerçeve ayrıştırıcısı
      pc_ls: { gap: r.brain.ls.rx.gap, relinks: r.brain.ls.relinks, auth_fail: r.brain.ls.rx.authFail, replay: r.brain.ls.rx.replay },
      tasks: tsum, heap_free: r.tel.tasks.length ? r.tel.tasks[r.tel.tasks.length - 1].heapFree : null,
      heap_min: r.tel.tasks.length ? r.tel.tasks[r.tel.tasks.length - 1].heapMin : null,
      board: r.st, boardB: r.tel.B, frames: r.tel.n, trace_records: r.tel.trace, lat: { frame_to_decision: lat(1), stop_path: lat(2), rx_to_parse: lat(3) },
      pc: r.brain.stats, pc_inv: r.sim.inv.length, logs: r.logs.slice(-40), timeline: r.tel.timeline, phys_log: r.sim.log.slice(-150).map(l => (l.t.toFixed(2) + ' ' + l.txt)),
      lat_all: SET === 'kabul' ? { f2d_p: pct(r.tel.lat[1]), stop_p: pct(r.tel.lat[2]) } : undefined,
      bots: r.sim.bots.slice(1).map(x => ({ r: x.r, active: x.active, pose: x.pose, wait: x.wait, owner: x.owner, hold: !!x.hold, queue: x.queue,
        goal: r.brain.w.robot[x.r].goal, route: r.brain.w.robot[x.r].route, dsp: r.brain.dsp.rb[x.r] })) };
    summary.push(rec);
    fs.writeFileSync(path.join(OUT, id + '.json'), JSON.stringify(rec, null, 1));
    if (bad.length) {
      fails++;
      console.error('FAIL ' + id + ' ' + sc.title + ': ' + bad.map(c => c[1]).join('; '));
      console.error('  kart: ' + JSON.stringify(r.st));
      console.error('  PC: ' + JSON.stringify(r.brain.stats));
      r.logs.slice(-12).forEach(l => console.error('   ' + l.t + ' ' + l.txt));
      if (rec.report) console.error('  ölçüm: ' + JSON.stringify(rec.report));
      continue;
    }
    const s = r.st;
    if (rec.report) console.log('  ölçüm ' + id + ': ' + JSON.stringify(rec.report));
    console.log('PASS ' + id + ' ' + sc.title + ': ' + s.jobs_done + ' iş bitti, ' + s.grants + ' GRANT, ' + s.routes + ' ROUTE, senkron ' + s.syncs +
                ', SAFE ' + s.safe + ', kilitlenme ' + s.deadlocks + ', ihlal 0, değişmez 0; HEALTH ' + ((r.tel.n[0x89] || 0) / r.durS).toFixed(1) +
                ' Hz, SCENE ' + ((r.tel.n[0x8A] || 0) / r.durS).toFixed(1) + ' Hz, çerçeve→karar en büyük ' + rec.lat.frame_to_decision.max_us +
                ' µs, iz ' + r.tel.trace + ' kayıt (kayıp ' + s.trace_lost + ')');
  }
  fs.writeFileSync(path.join(OUT, 'hil_ozet.json'), JSON.stringify(summary, null, 1));
  br.close();
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
