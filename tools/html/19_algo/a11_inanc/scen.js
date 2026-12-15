/* A-11 / A-12 / A-13 senaryoları (SC-BF-01..07): kartın robot inancı. Her senaryo zamanlı işlemler dizisidir: SENSOR'ler
   (100 ms'de bir), 10 ms yaş turu, STOP / RESUME ve 100 ms STOP tekrar turu, WORLD_SYNC parçaları ve uygulama. Kararlar
   belief.js'ten (belief.c / reconcile.c ile aynı); hangi SENSOR'ün ne zaman geldiği senaryonun kurgusudur. */
(function (root) {
'use strict';
const node = typeof module !== 'undefined' && module.exports;
const D = node ? require('../common/depot.js') : root.DEPOT;
const RSV = node ? require('../common/rsv.js') : root.RSV;
const B = node ? require('../common/belief.js') : root.BLF;
const N = {};
D.NODES.forEach((n, i) => { N[n.name] = i; });
const lane = (u, v) => D.map_hop_res(u, v);

/* Robotun SENSOR akışı: [t0, t1) aralığında 100 ms'de bir, loc(t) konumuyla; gseen/sseen sabit ya da fonksiyon. */
const stream = (r, t0, t1, loc, sseen) => ({ r: r, t0: t0, t1: t1, loc: loc, sseen: sseen || (() => 0) });
const robotRec = (r, kind, loc, toward) => [r, kind, loc, 0, toward || 0, 0, 0, 0, 0];
const part = (id, kind, recs) => [id, 0, 1, kind].concat(...recs);
const endPart = (id, nr, no, nj) => [id, 0, 1, 4, nr, no, nj];

const SCEN = [
  { id: 'SC-BF-01', title: 'Kablo kopması, tutarlı dönüş', dur: 2600, boot: 0,
    note: "R1 A1→A2 şeridinde, A2'yi ayırmış (GRANT {A2}); arkasındaki A0→A1 şeridinin RELEASE'i henüz gelmedi. R1'in SENSOR'leri 1,0 s'de kesilir. 400 ms sonra (en geç bir 10 ms tik) R1 UNKNOWN: kaynakları UNCERTAIN, sahibi R1 kalır; R2'nin planlayıcısı ve rezervasyonu bu kaynakları geçemez. 1,8 s'de R1 aynı şeritten bildirir: tutarlı, kaynakları eski hâline döner, kesintide çıktığı A0→A1 boşaltılır.",
    setup: [['L', 1, 1, 0], ['V', lane(N.A0, N.A1), 1, 2], ['V', N.A2, 1, 1], ['G', 1, [N.A2]], ['N', 2, N.A3]],
    sensors: [stream(1, 100, 1001, () => lane(N.A1, N.A2)), stream(1, 1800, 2600, () => lane(N.A1, N.A2)), stream(2, 100, 2600, () => N.A3)],
    events: [], expect: { unknown: 1, recovered: 1, quarantines: 0 } },
  { id: 'SC-BF-02', title: 'Tutarsız dönüş, denetim senkronu', dur: 3200, boot: 0,
    note: "Aynı kopma, ama R1 dönüşte A2→A3 şeridinden bildiriyor (PC kesinti boyunca robotu yürütmüş). Konum inançla çelişir: QUARANTINED, ctrl SYNC_REQ(VALIDATE_FAIL). PC dünyayı gönderir; denetim senkronu R1'i bildirdiği yere koyar (yer boşsa), eski kaynakları UNCERTAIN kalır. Bir sonraki tutarlı SENSOR'de R1 normale döner, eski kaynaklar boşaltılır.",
    setup: [['L', 1, 1, 0], ['V', N.A2, 1, 1], ['G', 1, [N.A2]], ['N', 2, N.C3]],
    sensors: [stream(1, 100, 1001, () => lane(N.A1, N.A2)), stream(1, 1800, 3200, () => lane(N.A2, N.A3)), stream(2, 100, 3200, () => N.C3)],
    events: [{ t: 1850, ops: [['B', 4, 21, 1850], ['P', part(21, 1, [robotRec(1, 1, lane(N.A2, N.A3), N.A3), robotRec(2, 0, N.C3)])], ['P', endPart(21, 2, 0, 0)], ['X', 1]] }],
    expect: { unknown: 1, quarantines: 2, recovered: 1 } },
  { id: 'SC-BF-03', title: 'STOP ve tekrarı', dur: 2400, boot: 0,
    note: "Operatör 0,5 s'de R3'ü durdurur: kuşak 1, R3'e GRANT verilmez (rezervasyonları bırakılmaz). STOP mesajları kaybolur (R3'ün SENSOR'ü stop_gen_seen = 0 göstermeye devam eder): kart 100 ms'de bir yeniden gönderir (0,6 / 0,7 / 0,8 s). 0,85 s'deki SENSOR kuşağı gösterir, tekrar biter. 2,0 s'de RESUME: GRANT akışı kaldığı yerden.",
    setup: [['N', 3, N.C1]],
    sensors: [stream(3, 50, 2400, () => N.C1, t => t >= 800 ? 1 : 0)],
    events: [{ t: 500, ops: [['T', 3, 500]] }, { t: 2000, ops: [['U', 3]] }],
    expect: { resends: 3 } },
  { id: 'SC-BF-04', title: 'Açılış senkronu', dur: 1200, boot: 1,
    note: "Kart açıldı: bütün robotlar UNKNOWN, hiçbir kaynağa izin yok. PC HELLO'dan sonra SYNC_REQ(BOOT) alır; WORLD_SYNC parçaları staging'e yazılır (canlı dünyaya değil): 6 robot, 1 engel, END. Toplamlar tutunca uygulanır: robotlar bildirdikleri yerlerde KNOWN, kaynakları OCCUPIED, engel yolu kapatır, önceki oturumun GRANT kuşakları sıfır.",
    setup: [],
    sensors: [],
    events: [{ t: 100, ops: [['B', 1, 1, 100], ['P', part(1, 1, [robotRec(1, 0, N.P1), robotRec(2, 0, N.A3), robotRec(3, 1, lane(N.C1, N.C2), N.C2), robotRec(4, 0, N.P4), robotRec(5, 2, D.map_safe(0), N.A1), robotRec(6, 0, N.P6)])],
                                     ['P', part(1, 2, [[1, 9, 0, 3, 120]])], ['P', endPart(1, 6, 1, 0)], ['X', 0]] }],
    expect: { conflicts: 0, known: 6 } },
  { id: 'SC-BF-05', title: 'Kayıp parça ve bütçe', dur: 4600, boot: 1,
    note: "Senkron 1'in OBSTACLES parçası kaybolur: END toplamı tutmaz (END_MISMATCH), hiçbir şey uygulanmaz; kart yeni sync_id ile baştan ister. Senkron 2 hiç bitmez: 2 s bütçe dolunca kart yeniden ister (senkron 3). Senkron 3 tamamlanır. Yarım kalan senkronların hiçbir izi canlı dünyada yoktur.",
    setup: [],
    sensors: [],
    events: [{ t: 100, ops: [['B', 1, 1, 100], ['P', part(1, 1, [robotRec(1, 0, N.P1)])], ['P', endPart(1, 1, 1, 0)]] },
             { t: 200, ops: [['B', 1, 2, 200], ['P', part(2, 1, [robotRec(1, 0, N.P1)])]] },
             { t: 2400, ops: [['B', 1, 3, 2400], ['P', part(3, 1, [robotRec(1, 0, N.P1)])], ['P', part(3, 2, [[2, 9, 0, 3, 120]])], ['P', endPart(3, 1, 1, 0)], ['X', 0]] }],
    expect: { conflicts: 0, known: 1 } },
  { id: 'SC-BF-06', title: 'Deprem denetim senkronu', dur: 800, boot: 0,
    note: "Deprem bitti (END): kart SYNC_REQ(QUAKE) ister, mod READY kalır, robotlar durmaz. PC'nin bildirdiği dünya inançla karşılaştırılır: R1 ve R2 tutarlı, dokunulmaz; R4 kartın bildiğinden farklı yerde: karantina, eski kaynak UNCERTAIN, yeni yeri OCCUPIED. PC'nin gördüğü ama kartın bilmediği bir engel eklenir (YR görevine verilir); kartın bilip PC'nin bildirmediği engel kalır (YR denetlemeden silinmez).",
    setup: [['N', 1, N.A1], ['N', 2, N.C2], ['N', 4, N.C3], ['O', 4, 3]],
    sensors: [],
    events: [{ t: 100, ops: [['B', 3, 40, 100], ['P', part(40, 1, [robotRec(1, 0, N.A1), robotRec(2, 0, N.C2), robotRec(4, 0, N.C4)])], ['P', part(40, 2, [[7, 1, 0, 1, 100]])], ['P', endPart(40, 3, 1, 0)], ['X', 1]] }],
    expect: { inconsistent: 1, obs_new: 1, violations: 0 } },
  { id: 'SC-BF-07', title: 'Aynı kutuda iki robot', dur: 600, boot: 1,
    note: "Bağlantı senkronunda PC iki robotu aynı kutuda bildiriyor (PC'nin kendi hatası ya da çarpışma). Kart hangisinin doğru olduğunu bilemez: ikisi de karantina, kutu UNCERTAIN (planlamada geçilmez, kimseye GRANT verilmez). Diğer robotlar normal kurulur.",
    setup: [],
    sensors: [],
    events: [{ t: 100, ops: [['B', 2, 5, 100], ['P', part(5, 1, [robotRec(1, 0, N.A2), robotRec(2, 0, N.A2), robotRec(3, 0, N.P3)])], ['P', endPart(5, 3, 0, 0)], ['X', 0]] }],
    expect: { conflicts: 1, known: 1 } }
];

/* Senaryoyu çalıştırır; her işlem kaydedilir (HT-RC-09) ve izlenir. */
function make(i, opts) {
  const sc = SCEN[i], tr = opts && opts.tr, rec = opts && opts.rec;
  const sim = { sc: sc, t: 0, done: false, log: [], w: RSV.world_init(), b: B.belief_init(sc.boot), st: null, stats: { resends: 0, unknown: 0 }, last: null };
  const log = (txt, cls) => sim.log.push({ t: sim.t, txt: txt, cls: cls || '' });
  const w = sim.w, b = sim.b;
  const fx_leave = r => { const x = RSV.world_pose_res(w, r); if (w.ro[x] === r) { w.rs[x] = 0; w.ro[x] = 0; } };
  function dump(ret) {
    const v = [];
    for (let r = 1; r <= 8; r++) { const R = w.robot[r], Bf = b.rb[r]; v.push(Bf.state, Bf.stopped, Bf.stop_gen, R.from, R.edge, R.dir, R.safe); }
    return ret + ' | ' + w.rs.join(' ') + ' | ' + w.ro.join(' ') + ' | ' + v.join(' ') + ' | ' + [b.unknown_events, b.recovered, b.quarantines, b.sensor_old, b.stop_counter].join(' ');
  }
  function op(o) {
    let ret = 0;
    const k = o[0];
    if (k === 'N') { fx_leave(o[1]); const R = w.robot[o[1]]; R.from = o[2]; R.edge = 255; R.safe = 0; w.rs[o[2]] = 2; w.ro[o[2]] = o[1]; }
    else if (k === 'L') { fx_leave(o[1]); const R = w.robot[o[1]], x = D.map_lane(o[2], o[3]); R.edge = o[2]; R.dir = o[3]; R.safe = 0; R.from = o[3] === 0 ? D.EDGES[o[2]].b : D.EDGES[o[2]].a; w.rs[x] = 2; w.ro[x] = o[1]; }
    else if (k === 'V') { w.ro[o[1]] = o[2]; w.rs[o[1]] = o[3]; }
    else if (k === 'O') { w.edge_obs[o[1]] = o[2]; }
    else if (k === 'G') { w.robot[o[1]].need = o[2].slice(); }
    else if (k === 'S') {
      ret = B.belief_sensor(b, w, { robot: o[1], robot_seq: o[2], loc_id: o[3], grant_gen_seen: o[4], stop_gen_seen: o[5], flags: 0 }, o[6], tr);
      if (ret === B.SA.RECOVERED) log(RSV.rn(o[1]) + ' geri döndü: tutarlı, KNOWN', 'ok');
      if (ret === B.SA.QUARANTINE) log(RSV.rn(o[1]) + ' çelişkili konumla döndü: KARANTİNA → SYNC_REQ(VALIDATE_FAIL)', 'cr');
    } else if (k === 'A') { ret = B.belief_age_step(b, w, o[1], tr); for (let r = 1; r <= 8; r++) if (ret & (1 << r)) { sim.stats.unknown++; log(RSV.rn(r) + ' UNKNOWN (SENSOR yaşı > 400 ms): kaynakları UNCERTAIN', 'wr'); } }
    else if (k === 'T') { ret = B.stop_request(b, o[1], o[2], tr); log('STOP ' + (o[1] === 255 ? 'hepsi' : RSV.rn(o[1])) + ', kuşak ' + ret + ' (gönderildi)', 'wr'); }
    else if (k === 'U') { B.stop_resume(b, o[1]); log('RESUME ' + RSV.rn(o[1]), 'ok'); }
    else if (k === 'D') { ret = B.stop_due(b, o[1], tr); for (let r = 1; r <= 8; r++) if (ret & (1 << r)) { sim.stats.resends++; log('STOP ' + RSV.rn(r) + ' yeniden (kuşak ' + b.rb[r].stop_gen + ' henüz görülmedi)', 'wr'); } }
    else if (k === 'B') { sim.st = B.reconcile_begin(o[1], o[2], o[3]); log('SYNC_REQ(' + ['', 'BOOT', 'LINK', 'QUAKE', 'VALIDATE_FAIL', 'RECOVERY'][o[1]] + '), sync_id ' + o[2], 'wr'); }
    else if (k === 'P') { ret = B.reconcile_part(sim.st, o[1], tr); log('WORLD_SYNC ' + o[1][0] + ' tür ' + o[1][3] + ': ' + B.SPN[ret], ret <= 1 ? '' : 'cr'); }
    else if (k === 'X') {
      const r = B.reconcile_apply(sim.st, w, b, o[1], tr);
      sim.last = r.out;
      ret = r.ret * 1000 + r.out.violations * 100 + r.out.obs_new.length * 10 + (r.out.quarantined !== 0 ? 1 : 0);
      log((o[1] ? 'denetim' : 'tam senkron') + ' uygulandı: ' + (o[1] ? 'tutarsız ' + r.out.inconsistent + ', ihlal ' + r.out.violations : 'çelişki ' + r.out.conflicts) + ', yeni engel ' + r.out.obs_new.length, r.ret ? 'wr' : 'ok');
    }
    if (rec) { rec.ops.push(k + ' ' + (k === 'P' ? o[1].length + ' ' + o[1].join(' ') : k === 'G' ? o[1] + ' ' + o[2].length + (o[2].length ? ' ' + o[2].join(' ') : '') : o.slice(1).join(' '))); rec.outs.push(dump(ret)); }
    return ret;
  }
  if (rec) { rec.ops.push('R ' + sc.boot); rec.outs.push(dump(0)); }
  sc.setup.forEach(op);
  const seqs = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  sim.step = function () {
    if (sim.done) return;
    sim.t += 10;
    const t = sim.t;
    sc.events.forEach(e => { if (e.t === t) e.ops.forEach(op); });
    sc.sensors.forEach(s => {
      if (t >= s.t0 && t < s.t1 && (t - s.t0) % 100 === 0) op(['S', s.r, ++seqs[s.r], s.loc(t), 0, s.sseen(t), t]);
    });
    if (sim.st && !sim.st.expLogged && B.reconcile_expired(sim.st, t)) { sim.st.expLogged = 1; log('senkron ' + sim.st.sync_id + ' bütçesi doldu (2 s, END gelmedi): yeniden istenecek', 'cr'); }
    op(['A', t]);
    if (t % 100 === 0) op(['D', t]);
    if (t >= sc.dur) sim.done = true;
  };
  return sim;
}

const api = { SCEN, make, N };
if (node) module.exports = api;
else root.BFSCEN = api;
})(this);
