/* A-16 / A-17 senaryoları (SC-TR-01..04). İz: görevler kayıt yazar, tx her 50 ms'lik turunda en çok 2 TRACE (2 × 7 kayıt)
   alır; TX tıkanınca alınmaz. Gecikme: PC 100 ms'de bir SENSOR paketi ve ara sıra JOB / STOP_REQ gönderir; 1 Mbaud'da
   bayt 10 µs; ISR hat boşalınca (IDLE, son bayttan 10 µs sonra) ve 512 baytlık yarı tampon sınırında damga verir;
   parser çerçevenin son baytını damgayla eşler; ctrl kararı bir sonraki turda. Zamanlar MODELDİR (ölçüm değil).
   Kararlar traceq.js'ten (trace.c / lat.c ile aynı). */
(function (root) {
'use strict';
const Q = (typeof module !== 'undefined' && module.exports) ? require('../common/traceq.js') : root.TRQ;

const SCEN = [
  { id: 'SC-TR-01', title: 'Normal akış', dur: 4000, rate: t => 40, stall: null,
    note: 'Görevler saniyede yaklaşık 40 kayıt yazar (GRANT, ENTER, RELEASE, ROUTE …). tx her 50 ms\'lik turunda en çok 2 TRACE çerçevesi (14 kayıt) gönderir: kapasite 280 kayıt/s. Bekleyen birkaç kayıtta kalır, ezilen 0.' },
  { id: 'SC-TR-02', title: 'Deprem patlaması', dur: 5000, rate: t => (t >= 1000 && t < 2000) ? 640 : 40, stall: null,
    note: '1 s boyunca saniyede 640 kayıt (deprem: SPEED, ROUTE, REPLAN, GRANT, olaylar). tx 280/s alabildiği için halka dolmaya başlar ama 512\'ye ulaşmaz; patlama bitince birikim boşalır. Ezilen 0: kapasite bu patlamaya göre seçildi.' },
  { id: 'SC-TR-03', title: 'TX tıkanırken yoğun iz', dur: 7000, rate: t => (t < 4000 ? 200 : 40), stall: [1000, 4000],
    note: 'INJECT TX_STALL 3000 ve saniyede 200 kayıt: 3 s boyunca hiçbir TRACE gönderilmez. 600 kayıt 512\'lik halkaya sığmaz: en eskiler ezilir ve sayılır (trace_lost). Bellek büyümez; değişmez her an tutar: yazılan = gönderilen + ezilen + bekleyen.' },
  { id: 'SC-TR-04', title: 'Gecikme eşleme', dur: 2000, lat: true,
    note: 'PC her 100 ms 6 SENSOR (138 B) gönderir, 300 ms\'de bir JOB, 1,5 s\'de STOP_REQ. ISR hat boşalınca damga verir {toplam bayt, t_us}; uzun pakette 512 baytlık yarı tampon sınırında da. Parser her çerçevenin son baytının sırasını damgalarla eşler: damga toplamı ≥ son bayt olan ilk damga o baytı getiren boşaltmadır. Ctrl JOB\'a ve STOP_REQ\'e karar verince d = t_karar − t_rx örneği yazılır; tx 200 ms\'de bir LAT çerçevesiyle alır.' }
];

function make(i, opts) {
  const sc = SCEN[i], tr = opts && opts.tr, rec = opts && opts.rec;
  const sim = { sc: sc, t: 0, done: false, log: [], hist: [], ring: Q.trace_init(), q: Q.stamp_init(), lr: Q.lat_init(), frames: [], lats: [], peak: 0 };
  const log = (txt, cls) => sim.log.push({ t: sim.t, txt: txt, cls: cls || '' });
  let acc = 0, seed = 12345, lastTake = 0;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const out = (s) => { if (rec) rec.outs.push(s); };
  if (rec) { rec.ops.push('R'); out('R'); }              // her senaryo boş halkalarla başlar
  function put(ev, robot) {
    if (rec) rec.ops.push('P ' + [sim.t, 0, 3, ev, robot, 0, 0, 0].join(' '));
    Q.trace_put(sim.ring, sim.t, 0, 3, ev, robot, 0, 0, 0, tr);
    out('P ' + [sim.ring.head, sim.ring.tail, sim.ring.sent, sim.ring.lost].join(' '));
  }
  function take() {
    if (rec) rec.ops.push('T');
    const r = Q.trace_take(sim.ring, tr), b = Q.trace_encode(r, r.length);
    out('T ' + r.length + ' ' + b.length + (b.length ? ' ' + b.join(' ') : ''));
    return r.length;
  }
  /* gecikme modeli: baytlar, ISR damgaları, çerçeve sonları */
  let total = 0, lastHalf = 0;
  const pend = [];                                       // ctrl kararı bekleyen {kind, t_rx}
  function stamp(t_us) {
    if (rec) rec.ops.push('S ' + total + ' ' + t_us);
    Q.lat_stamp_push(sim.q, total, t_us);
    out('S ' + sim.q.n + ' ' + sim.q.dropped);
  }
  function burst(t_ms, frames) {                         // frames: [{name, len, kind}]
    let tus = t_ms * 1000;
    const ends = [];
    frames.forEach(f => {
      for (let b = 0; b < f.len; b++) {
        total++; tus += 10;
        if (Math.floor(total / 512) !== Math.floor(lastHalf / 512)) { lastHalf = total; stamp(tus + 5); }   // yarı tampon kesmesi
      }
      ends.push({ f: f, L: total });
    });
    stamp(tus + 10);                                     // IDLE: son bayttan bir bayt süresi sonra
    const parseAt = tus + 10 + 30;                       // parser bildirimle uyanır (model: 30 µs)
    ends.forEach((e, k) => {
      if (rec) rec.ops.push('M ' + e.L);
      const t_rx = Q.lat_match(sim.q, e.L, tr);
      out('M ' + t_rx + ' ' + sim.q.n);
      sim.frames.push({ t: sim.t, name: e.f.name, L: e.L, t_rx: t_rx, parse: parseAt + 8 * k });
      if (e.f.kind) pend.push({ kind: e.f.kind, t_rx: t_rx, at: parseAt + 8 * k + 60 + Math.floor(rnd() * 80) });   // ctrl turu (model)
    });
  }
  sim.step = function () {
    if (sim.done) return;
    sim.t += 1;
    const t = sim.t;
    if (!sc.lat) {
      acc += sc.rate(t) / 1000;
      while (acc >= 1) { acc -= 1; put([8, 10, 11, 13, 17, 18][Math.floor(rnd() * 6)], 1 + Math.floor(rnd() * 6)); }
      const stalled = sc.stall && t >= sc.stall[0] && t < sc.stall[1];
      if (sc.stall && t === sc.stall[0]) log('TX tıkandı: TRACE gönderilmiyor', 'wr');
      if (sc.stall && t === sc.stall[1]) log('TX açıldı', 'ok');
      if (t % 50 === 0 && !stalled) { take(); take(); }
      sim.peak = Math.max(sim.peak, Q.trace_pending(sim.ring));
      if (t % 10 === 0) sim.hist.push({ t: t, pend: Q.trace_pending(sim.ring), lost: sim.ring.lost, sent: sim.ring.sent, head: sim.ring.head });
    } else {
      if (t % 100 === 0) {
        const fr = [];
        for (let r = 1; r <= 6; r++) fr.push({ name: 'SENSOR R' + r, len: 23 });
        if (t % 300 === 0) fr.push({ name: 'JOB', len: 16, kind: 1 });
        if (t === 1500) fr.push({ name: 'STOP_REQ', len: 13, kind: 2 });
        burst(t, fr);
      }
      for (let k = pend.length - 1; k >= 0; k--) {
        if (pend[k].at <= t * 1000 + 999) {
          const p = pend.splice(k, 1)[0], d = p.t_rx === Q.LAT_INVALID ? 0 : p.at - p.t_rx;
          if (rec) rec.ops.push('L ' + p.kind + ' ' + d);
          Q.lat_put(sim.lr, p.kind, d);
          out('L ' + [sim.lr.head, sim.lr.tail, sim.lr.lost].join(' '));
          sim.lats.push({ kind: p.kind, d: d });
        }
      }
      if (t % 200 === 0) {
        const kind = Q.lat_next_kind(sim.lr);
        if (kind) {
          if (rec) rec.ops.push('K ' + kind);
          const v = Q.lat_take(sim.lr, kind);
          out('K ' + v.length + (v.length ? ' ' + v.join(' ') : ''));
          log('LAT çerçevesi: tür ' + kind + ', ' + v.length + ' örnek');
        }
      }
    }
    if (t >= sc.dur) sim.done = true;
  };
  return sim;
}

const api = { SCEN, make };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.TRSCEN = api;
})(this);
