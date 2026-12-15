/* A-09 senaryoları: sayfadaki laboratuvar ve test_dp_js.js aynı tabloyu kullanır (SC-DP-01..08).
   Beyin: rsv.js (A-06/A-07) + dispatch.js (A-09) + deadlock.js (A-10), ctrl turu 100 ms. setup(sim): hangi taşıyıcılar
   çalışıyor (diğerleri iletişimsiz: kararlar dokunmaz); events: zamanlı iş ekleme ve engeller (A-15 yerine). */
(function (root) {
'use strict';
const D = (typeof module !== 'undefined' && module.exports) ? require('../common/depot.js') : root.DEPOT;
const N = {};
D.NODES.forEach((n, i) => { N[n.name] = i; });

/* Yalnız listedeki taşıyıcılar çalışır; diğerleri park yuvasında, iletişimsiz (cut). */
function fleet(sim, list) {
  for (let r = 1; r <= 6; r++) {
    if (list.indexOf(r) >= 0) sim.place(r, sim.brain.w.robot[r].home, []);
    else sim.brain.w.robot[r].cut = 1;
  }
}
const job = (t, id, p, d, prio) => ({ t: t, f: s => { s.addJob(id, p, d, prio || 0); } });
const obs = (t, edges, on) => ({ t: t, f: s => { edges.forEach(e => s.obstacle(e, on)); } });

/* SC-DP-07 iş akışı: 5 s'de bir iş, sabit tohumlu sözde rastgele (alma Y1/Y2, teslim T1/T2, %20 acil). */
function stream(dur, every, seed) {
  const ev = [];
  let id = 1, x = seed;
  const rnd = () => { x = (x * 1103515245 + 12345) & 0x7fffffff; return x / 0x7fffffff; };
  for (let t = every; t < dur - 1e-9; t += every) {
    const p = rnd() < 0.5 ? N.A0 : N.C0, d = rnd() < 0.5 ? N.A4 : N.C4, pr = rnd() < 0.2 ? 1 : 0;
    ev.push(job(Math.round(t * 50) / 50, id++, p, d, pr));
  }
  return ev;
}

const SCEN = [
  { id: 'SC-DP-01', title: 'Yaşlandırma', dur: 110,
    note: 'Tek robot (R1), sürekli acil iş akışı. Normal iş 1, 0,5 s\'de geliyor; acil işler 0, 4, 8, 12 ve 16 s\'de. Skor = 10·acil + yaş (s): acil iş 10 s öne geçer. Normal iş, kendisinden 10 s içinde gelen acillerden (11, 12) sonra, 10 s\'den fazla sonra gelenlerden (13, 14) önce atanır: hiçbir iş sonsuza dek beklemez.',
    setup(sim) { fleet(sim, [1]); },
    events: [job(0.02, 10, N.C0, N.C4, 1), job(0.5, 1, N.A0, N.A4, 0), job(4.0, 11, N.C0, N.C4, 1), job(8.0, 12, N.C0, N.C4, 1),
             job(12.0, 13, N.C0, N.C4, 1), job(16.0, 14, N.C0, N.C4, 1)] },
  { id: 'SC-DP-02', title: 'En yakın robot ve park', dur: 45,
    note: 'Altı robot parkta. Dört iş: 1 (Y1→T2), 2 (Y2→T1), 3 (Y1→T1), 4 (Y2→T2). Her işe alma noktasına planlayıcı maliyeti en küçük boş robot verilir: 1 → R1 (P1, 90), 2 → R3 (P3, 90), 3 → R5 (P5, 134), 4 → R4 (P4, 220). Teslimden sonra her robot en yakın boş parka döner; iki robot aynı parka yönelmez.',
    setup(sim) { fleet(sim, [1, 2, 3, 4, 5, 6]); },
    events: [job(0.5, 1, N.A0, N.C4), job(0.5, 2, N.C0, N.A4), job(1.0, 3, N.A0, N.A4), job(1.0, 4, N.C0, N.C4)] },
  { id: 'SC-DP-03', title: 'Yolu kapalı iş', dur: 30,
    note: 'Y2\'nin (C0) iki kenarına malzeme düşmüş: Y2\'ye ne girilir ne çıkılır. İş 1 (Y2→T2) atanmaz: alma → teslim yolu yok, robot yükü alıp teslim edemeden yolu kapatırdı. İş 2 (Y1→T1) bu sırada atanır. 8 s\'de engel kalkar: iş 1 biriken yaşıyla hemen atanır.',
    setup(sim) { fleet(sim, [1, 3]); },
    events: [obs(0.02, [4, 9], 1), job(0.5, 1, N.C0, N.C4), job(1.0, 2, N.A0, N.A4), obs(8.0, [4, 9], 0)] },
  { id: 'SC-DP-04', title: 'Yüksüz robot yolsuz', dur: 30,
    note: 'R1, Y1\'deki işe gidiyor. 0,7 s\'de Y1\'in iki kenarı kapanır; rotası yeniden planlanır, yol yok. R1 kavşağa girmez, bekler; 1 s\'de bir yeniden dener. 2 s sonunda yüksüz olduğu için iş sıraya döner (yaşı korunur) ve R1 parka gider. 9 s\'de yol açılır: iş yeniden atanır ve biter.',
    setup(sim) { fleet(sim, [1]); },
    events: [job(0.5, 1, N.A0, N.A4), obs(0.7, [0, 8], 1), obs(9.0, [0, 8], 0)] },
  { id: 'SC-DP-05', title: 'Yüklü robot yolsuz', dur: 40,
    note: 'R1 Y1\'de yükü aldı, T1\'e gidecek. Yük alındığı anda T1\'in iki kenarı kapanır. Yük robotta kalır, iş LOADED kalır; 2 s sonra R1 parka gider ve orada 1 s\'de bir teslim yolunu dener. 14 s\'de yol açılır: R1 parktan teslime gider.',
    setup(sim) {
      fleet(sim, [1]);
      let fired = false;
      sim.cheat = s => {
        if (!fired && s.brain.dsp.rb[1].state === 4) { fired = true; s.obstacle(3, 1); s.obstacle(10, 1); }
      };
    },
    events: [job(0.5, 1, N.A0, N.A4), obs(14.0, [3, 10], 0)] },
  { id: 'SC-DP-06', title: 'Yolsuz robot yol verir', dur: 25,
    note: "R1 A0→A1 şeridinin başında; 0,2 s'de Y2'deki işi alır. 0,5 s'de Y2'nin iki kenarı kapanır: R1 yolsuz kalır, kavşağa girmeyecek. Arkada R2 (B0→A0 şeridinin ucunda, T1'e gidiyor) R1'in şeridini bekliyor (BUSY R1). R2 1 s'den uzun bekleyince A-10 yol verme kuralı: önündeki yolsuzsa güvenlik şeridine çekilir. R2 geçer; 2 s dolunca R1'in işi sıraya döner, R1 güvenlik şeridinden parka gider.",
    setup(sim) {
      fleet(sim, [1, 2]);
      sim.placeLane(1, 0, 0, 0, [N.A2]);
      sim.placeLane(2, 8, 1, 64, [N.A1, N.A2, N.A3, N.A4]);
      sim.brain.dsp.rb[2].state = 0;              // R2 senaryodan sürülüyor: dağıtıcı dokunmaz
      sim.brain.dsp.rb[1].park = 255;
      sim.brain.dsp.rb[2].park = 255;
    },
    events: [job(0.1, 1, N.C0, N.C4), obs(0.5, [4, 9], 1)] },
  { id: 'SC-DP-07', title: '6 robot, 120 s iş akışı', dur: 120,
    note: 'Altı robot, 5 s\'de bir iş (Y1/Y2 → T1/T2, yaklaşık %20 acil, sabit tohum). Bütün kurallar birlikte (A-06 rezervasyon, A-07 olaylar, A-08 rota, A-09 dağıtım, A-10 kilitlenme). Ölçüt: değişmez ihlali 0, kural dışı giriş 0, sondaki en yaşlı bekleyen iş < 60 s, her robot en az bir iş bitirir.',
    setup(sim) { fleet(sim, [1, 2, 3, 4, 5, 6]); },
    events: stream(120, 5, 7) },
  { id: 'SC-DP-08', title: 'Robot seçimi (K-25)', dur: 60,
    note: 'İki robot (R1, R2), iki iş. R1 yüke giderken (yüksüz) operatör onu "çalışmasın" yapar: iş 1 sıraya döner, R1 en yakın boş parka gider. R2 yükünü alınca o da çalışmaz yapılır: yük üstünde kalır, iş sıraya dönmez, R2 yüküyle parka gider. 25 s\'de ikisi yeniden seçilir: R2 önce yükünü teslim eder, iş 1\'i yeniden atanan robot bitirir.',
    setup(sim) {
      fleet(sim, [1, 2]);
      const k = sim.k25 = { ph: 0, offR1: 0, offR2: 0, on: 0, r1Loaded: false, r2AtOn: null, r2Deliver: 0, r2PickFirst: false };
      sim.cheat = s => {
        const d = s.brain.dsp, ms = Math.round(s.t * 1000);
        if (k.ph === 0 && d.rb[1].state === 3) { s.brain.config(1, 0, 0x02, ms); k.offR1 = s.t; k.ph = 1; }            // R1 seçimden çıkar
        else if (k.ph === 1 && d.rb[2].state === 4) { s.brain.config(1, 0, 0x00, ms); k.offR2 = s.t; k.ph = 2; }       // R2 yüklü: o da
        else if (k.ph === 2 && s.t >= 25) {
          k.r2AtOn = { state: d.rb[2].state, resume: d.rb[2].resume, job: d.rb[2].job };
          s.brain.config(1, 0, 0x03, ms); k.on = s.t; k.ph = 3;                                                         // ikisi yeniden
        }
        if (k.ph >= 1 && k.ph < 3 && d.rb[1].state === 4) k.r1Loaded = true;                                           // kapalıyken yük almamalı
        if (k.ph === 3 && !k.r2Deliver && d.rb[2].state === 4) k.r2Deliver = s.t;
        if (k.ph === 3 && !k.r2Deliver && d.rb[2].state === 3) k.r2PickFirst = true;
      };
    },
    events: [job(0.5, 1, N.A0, N.A4), job(0.5, 2, N.C0, N.C4)] }
];

/* Senaryodan sim kurar. brainOpts: tr, rec, recDp, recDl (sayfa / test). */
function build(PHYS, i, brainOpts) {
  const sc = SCEN[i];
  const brain = PHYS.twinBrain(Object.assign({ prevent: 1, dispatch: true, deadlock: true }, brainOpts || {}));
  const sim = PHYS.make(brain, { dur: sc.dur, events: sc.events || [] });
  sim.sc = sc;
  sc.setup(sim);
  return sim;
}

const api = { SCEN, build, N };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.DPSCEN = api;
})(this);
