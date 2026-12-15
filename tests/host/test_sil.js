// SIL (yazılım-döngüde) testleri: kartın ürün kararları (ctrl_core.c, gerçek frame.c ve protocol.c ile host'ta, ctrl_sil)
// ↔ PC simülatörü (phys.js robotları + pcbrain.js uzak beyin). İki taraf yalnız protokol çerçeveleriyle konuşur; 10 ms adım.
//   node test_sil.js <ctrl_sil yolu> [--lat ms] [--only SIL-05]
//   SIL-01..05'i koşar, her birinin ölçütünü denetler. --lat: iki yönde de çerçeveler ms gecikmeyle teslim edilir (USB/seri
//   hattın gecikmesi; HIL'de görülen zamanlama farklarını host'ta yeniden üretmek için, 10 ms'nin katına yuvarlanır).
'use strict';
const path = require('path');
const { spawn } = require('child_process');
const readline = require('readline');
const ALGO = path.join(__dirname, '..', '..', 'tools', 'html', '19_algo');
const PHYS = require(path.join(ALGO, 'common', 'phys.js'));
const D = require(path.join(ALGO, 'common', 'depot.js'));
const PCB = require(path.join(ALGO, 'common', 'pcbrain.js'));
const QPHYS = require(path.join(ALGO, 'common', 'quake_phys.js'));
const { SIL, iqEvents } = require('./sil_scen.js');

function silProc(bin) {
  const p = spawn(bin, [], { stdio: ['pipe', 'pipe', 'inherit'] });
  const rl = readline.createInterface({ input: p.stdout });
  const waiters = [];
  let cur = [];
  rl.on('line', line => {
    if (line === '.') { const w = waiters.shift(); const c = cur; cur = []; w(c); }
    else cur.push(line);
  });
  return { req: line => new Promise(res => { waiters.push(res); p.stdin.write(line + '\n'); }), end: () => p.stdin.end() };
}
const stats = lines => { const o = {}; lines.filter(l => l[0] === 'S').forEach(l => l.split(' ').slice(1).forEach(kv => { const [k, v] = kv.split('='); o[k] = +v; })); return o; };

async function run(bin, sc) {
  const sil = silProc(bin);
  let outq = [];
  const logs = [];
  let firstBad = 0;
  let rx = 12345;                                            // N_pc tohumlu (SIL tekrarlanabilir, HT-DET-01); kartta / sayfada güvenli rastgele
  const rand = n => Array.from({ length: n }, () => { rx = (rx * 1103515245 + 12345) & 0x7fffffff; return rx & 0xFF; });
  let brain = null;
  let sim = null;
  /* PC tarafı (beyin + fizik). sc.takeover anında yenisi kurulur: taze bir sayfa gibi robotlar parkta, iş aynası boş (SIL-18). */
  const pcSide = () => {
    const b = PCB.pcBrain({ rand: rand, send: f => { outq = outq.concat(f); }, log: (txt, cls) => { logs.push({ t: b.now, txt: txt, cls: cls }); if (!firstBad && /BAD_STATE/.test(txt)) firstBad = b.now; } });
    const s = PHYS.make(b, { dur: (sc.dur + (sc.drain || 0)) / 1000 + 1, events: [] });
    b.attach(s);
    for (let r = 1; r <= D.CARRIERS; r++) s.place(r, 12 + r, []);          // filo: 4 taşıyıcı (app_config.h APP_CARRIERS)
    if (sc.yr) { s.place(7, 19, []); s.place(8, 20, []); }                // YR1 / YR2 üslerinde
    if (sc.qphys) s.q = QPHYS.attach(s, b, { auto: !!sc.auto, remote: true, seed: sc.qseed || 5, event: (r, txt) => s.log_('DEPREM ' + txt) });   // auto: rastgele düşme (docs/16)
    brain = b;
    sim = s;
  };
  pcSide();
  const injects = sc.injects || (sc.inject ? [sc.inject] : []);
  const quake = injects.length ? [].concat(...injects.map(j => iqEvents(j[0], j[1], j[2]))) : (sc.quake || []);
  const probe = {};
  const LAT = sc.lat || 0;
  const inq = [];                                            // kart → PC, teslim anıyla (gecikme modelinde)
  const outLog = [];                                         // HT-DET-01: kartın bütün çıktısı (sıra, zaman, bayt)
  const handle = lines => lines.forEach(l => {
    if (l[0] === 'O') outLog.push(l);
    if (l[0] !== 'O' || silent(brain.now) || rxMuted(brain.now)) return;
    const f = l.split(' ').slice(2).map(Number);
    if (LAT) inq.push({ at: brain.now + LAT, f: f }); else brain.recv(f);
  });
  const pcq = [];                                            // PC → kart, teslim anıyla
  const silent = t => sc.silent && t >= sc.silent[0] && t < sc.silent[1];
  const rxMuted = t => sc.rxMute && t >= sc.rxMute[0] && t < sc.rxMute[1];   // SIL-16: PC kartın çıktısını okumaz (atılır)
  const txMuted = t => sc.txMute && t >= sc.txMute[0] && t < sc.txMute[1];   // SIL-25: PC'nin karta yazdıkları kaybolur (PC kartı duyar)
  brain.hello();
  /* sc.drain: süre dolunca sürmekte olan iş (kurtarma) bitene kadar en çok drain ms daha; yeni olay yok (SIL-11). */
  let tLast = 0;
  for (let t = 10; t <= sc.dur || (sc.drain && t <= sc.dur + sc.drain && !sc.settled(sim)); t += 10) {
    tLast = t;
    if (sc.takeover && t === sc.takeover) {     // eski PC hiç bir şey demeden gider, yenisi aynı 10 ms'de HELLO der (sekme devri)
      outq = [];
      pcSide();
      brain.now = t;
      brain.hello();
      probe.takeoverAt = t;
    }
    brain.now = t;
    if (outq.length) {
      const bytes = outq; outq = [];
      if (!silent(t) && !txMuted(t)) pcq.push({ at: t + LAT, b: bytes });
    }
    while (pcq.length && pcq[0].at <= t) {
      const x = pcq.shift();
      handle(await sil.req('F ' + t + ' ' + x.b.length + ' ' + x.b.join(' ')));
    }
    while (inq.length && inq[0].at <= t) brain.recv(inq.shift().f);
    if (sc.dump && firstBad && firstBad > 0) {
      firstBad = -1;
      console.error('İLK BAD_STATE t=' + t);
      (await sil.req('D 25')).forEach(l => console.error(l));
      sim.log.slice(-25).forEach(l => console.error('LOG ' + l.t.toFixed(2) + ' ' + l.txt));
    }
    injects.forEach(j => { if (t === j[0] && sim.q) sim.q.start(j[1], j[2]); });   // PC fiziği M(t)'yi izler
    for (const o of (sc.silOps || [])) if (o[0] === t) handle(await sil.req(o[1] + ' ' + t));   // kart tarafı olayı: X (FAULT), R (reset)
    quake.forEach(q => {
      if (q[0] !== t) return;
      sil.req('Q ' + q[1] + ' ' + q[2] + ' ' + t).then(handle);
      if (sim.q) sim.q.onQuake(q[1], q[2], q[3] || 0);                    // kartta QUAKE çerçevesi; SIL'de doğrudan
    });
    handle(await sil.req('T ' + t));
    sc.events.forEach(e => { if (e.t === t) e.f(sim, brain, probe); });
    if (sc.probe) sc.probe(t, sim, probe, brain);
    if (t % 100 === 0) {                        // değişmez: PC'nin iş aynasında bir iş iki taşıyıcıda aynı anda görünmez
      const seen = {};
      for (let r = 1; r < 7; r++) {
        const j = brain.dsp.rb[r] ? brain.dsp.rb[r].job : 0;
        if (j && seen[j] && !probe.dupJob) probe.dupJob = 'iş ' + j + ': R' + seen[j] + ' ve R' + r + ' (t = ' + t + ' ms)';
        if (j) seen[j] = r;
      }
    }
    if (t % 20 === 0) {
      try { sim.step(); } catch (e) {
        const NL = String.fromCharCode(10);
        require('fs').writeFileSync('build/sil_crash.txt', sc.id + ' t=' + t + NL + e.stack + NL + sim.bots.slice(1).map(x => JSON.stringify({ r: x.r, pose: x.pose,
          queue: x.queue, route: brain.w.robot[x.r].route, from: brain.w.robot[x.r].from })).join(NL) + NL + sim.log.slice(-30).map(l => l.t.toFixed(2) + ' ' + l.txt).join(NL));
        throw e;
      }
    }
  }
  probe.drainMs = Math.max(0, tLast - sc.dur);              // süre sonrası bekleme (rapor)
  if (sc.dump) {
    (await sil.req('W')).forEach(l => console.error(l));
    const w = brain.w, res = [];
    for (let x = 0; x < w.rs.length; x++) if (w.rs[x]) res.push(x + ':' + w.rs[x] + '/' + w.ro[x]);
    console.error('PC res=' + res.join(' '));
    if (sim.q) console.error('PC engel=' + JSON.stringify(sim.q.obs.map(o => ({ id: o.id, e: o.e, kind: o.kind, pos: +o.pos.toFixed(2), t: o.t }))) + ' görev=' + JSON.stringify(brain.qt.slice(7)));
    (await sil.req('D 60')).forEach(l => console.error(l));
  }
  const st = stats(await sil.req('S'));
  sil.end();
  return { sim: sim, st: st, brain: brain, probe: probe, logs: logs, out: outLog };
}

(async () => {
  const bin = process.argv[2];
  const opt = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
  const lat = Math.round((+opt('--lat') || 0) / 10) * 10, only = opt('--only'), seed = opt('--seed');
  let fails = 0;
  if (process.argv.includes('--det')) {        // HT-DET-01: aynı senaryo iki kez; kartın çıktısı bayt bayt aynı mı (determinizm)
    const crypto = require('crypto');
    const ids = only ? only.split(',') : ['SIL-01'];
    for (const id of ids) {
      const sc = Object.assign({}, SIL.find(x => x.id === id), { lat: lat, dump: false, qseed: 0 });
      const a = await run(bin, sc), b = await run(bin, sc);
      const ha = crypto.createHash('sha256').update(a.out.join(String.fromCharCode(10))).digest('hex'), hb = crypto.createHash('sha256').update(b.out.join(String.fromCharCode(10))).digest('hex');
      const pa = a.sim.log.map(l => l.t.toFixed(2) + l.txt).join(String.fromCharCode(10)), pb = b.sim.log.map(l => l.t.toFixed(2) + l.txt).join(String.fromCharCode(10));
      let first = -1;
      for (let i = 0; i < Math.max(a.out.length, b.out.length) && first < 0; i++) if (a.out[i] !== b.out[i]) first = i;
      if (ha !== hb || pa !== pb) {
        fails++;
        console.error('FAIL HT-DET-01 ' + id + ': iki koşu farklı (kart çıktısı ' + a.out.length + ' / ' + b.out.length + ' satır, ilk fark satır ' + first +
                      (first >= 0 ? ': ' + String(a.out[first]).slice(0, 80) + ' | ' + String(b.out[first]).slice(0, 80) : '') + '; PC günlüğü ' + (pa === pb ? 'aynı' : 'farklı') + ')');
        continue;
      }
      const bytes = a.out.reduce((x, l) => x + l.split(' ').length - 2, 0);
      console.log('PASS HT-DET-01 ' + id + ' iki kez: kartın ' + a.out.length + ' çıktı satırı (' + bytes + ' bayt) ve PC günlüğü bayt bayt aynı (sha256 ' + ha.slice(0, 12) + ')');
    }
    process.exit(fails ? 1 : 0);
  }
  for (const sc0 of SIL) {
    if (only && !only.split(',').includes(sc0.id)) continue;
    const sc = Object.assign({}, sc0, { lat: lat, dump: !!opt('--dump'), qseed: +seed || 0 }, opt('--until') ? { dur: +opt('--until') } : {});   // --until: hata ayıklamada erken dur
    const r = await run(bin, sc);
    const bad = sc.check(r.sim, r.st, r.brain, r.probe).concat([[!r.probe.dupJob, 'PC iş aynasında aynı iş iki robotta: ' + r.probe.dupJob]]).filter(c => !c[0]);
    if (opt('--dump')) {
      r.sim.bots.slice(1, 9).forEach(x => console.error('BOT ' + JSON.stringify({ r: x.r, pose: x.pose, wait: x.wait, owner: x.owner, hold: !!x.hold, queue: x.queue,
        goal: r.brain.w.robot[x.r].goal, route: r.brain.w.robot[x.r].route, gen: r.brain.w.robot[x.r].grant_gen, dsp: r.brain.dsp.rb[x.r] })));
      r.sim.log.slice(-+opt('--dump')).forEach(l => console.error('LOG ' + l.t.toFixed(2) + ' ' + l.txt));
    }
    if (opt('--grep')) {                       // hata ayıklama: fizik ve PC günlüğünden desene uyan satırlar
      const re = new RegExp(opt('--grep'));
      r.sim.log.filter(l => re.test(l.txt)).forEach(l => console.error('LOG ' + l.t.toFixed(2) + ' ' + l.txt));
      r.logs.filter(l => re.test(l.txt)).forEach(l => console.error('PC  ' + (l.t / 1000).toFixed(2) + ' ' + l.txt));
      r.sim.inv.slice(0, 5).forEach(i => console.error('INV ' + i.t.toFixed(2) + ' ' + JSON.stringify(i.inv)));
    }
    if (bad.length) { fails++; console.error('FAIL ' + sc.id + ' ' + sc.title + ': ' + bad.map(c => c[1]).join('; ')); console.error('  kart: ' + JSON.stringify(r.st)); console.error('  PC: ' + JSON.stringify(r.brain.stats)); r.logs.slice(-12).forEach(l => console.error('   ' + l.t + ' ' + l.txt)); continue; }
    console.log('PASS ' + sc.id + ' ' + sc.title + ': ' + r.st.jobs_done + ' iş bitti, ' + r.st.grants + ' GRANT, ' + r.st.routes + ' ROUTE, ' + r.st.cmds + ' komut (' +
                r.st.dups + ' tekrar), senkron ' + r.st.syncs + ', SAFE ' + r.st.safe + ', kilitlenme ' + r.st.deadlocks + ', ihlal ' + r.st.violations + ', değişmez ' + r.st.invariant + '; PC ' + r.brain.stats.sent + ' çerçeve, ' + r.brain.stats.retries + ' yeniden' +
                (r.st.grant_blocked || r.st.audit_skipped ? '; READY dışında engellenen GRANT ' + r.st.grant_blocked + ', atlanan denetim ' + r.st.audit_skipped : ''));
  }
  if (fails) process.exit(1);
})();
