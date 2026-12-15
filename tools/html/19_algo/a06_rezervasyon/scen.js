/* A-06 / A-07 senaryoları: sayfadaki laboratuvar ve test_rs_js.js aynı tabloyu kullanır (SC-RS-01..10).
   setup(sim, N): robotlar yerleşir, iş döngüleri verilir; events: zamanlı olaylar (bölge, engel, çekilme, enjeksiyon). */
(function (root) {
'use strict';
const D = (typeof module !== 'undefined' && module.exports) ? require('../common/depot.js') : root.DEPOT;
const N = {};
D.NODES.forEach((n, i) => { N[n.name] = i; });
const zone = (w, on) => { w.closed[D.map_lane(D.Z1, 0)] = on; w.closed[D.B2] = on; w.closed[D.map_lane(D.Z2, 0)] = on; };

const SCEN = [
  { id: 'SC-RS-01', title: 'Kavşak + çıkış birlikte', dur: 20,
    note: 'R1 Y1\'den (A0) T1\'e (A4) gidiyor; R2 P1 park yuvasından çıkıp aynı yöne gidecek. İkisi de A1 kavşağını ve A1→A2 şeridini istiyor. Kavşak ve çıkış şeridi birlikte verilir: ilk adımda R2 ikisini birden alır; R1 A0→A1 şeridinin durma çizgisinde BUSY (R2) bekler. Kimse kavşağın içinde beklemez; R2 A1→A2 şeridine geçince R1 aynı ikiliyi alır.',
    setup(sim) { sim.place(1, N.A0, [N.A4, N.A0]); sim.place(2, N.P1, [N.A4, N.P1]); } },
  { id: 'SC-RS-02', title: 'Karşı yönler', dur: 20,
    note: 'R1 A0\'dan A4\'e, R2 A4\'ten A0\'a aynı koridordan. Her yönün kendi şeridi var (A1→A2 ile A2→A1 ayrı kaynak): karşılaşmazlar, yalnız kavşak kutularında sırayla geçerler.',
    setup(sim) { sim.place(1, N.A0, [N.A4, N.A0]); sim.place(2, N.A4, [N.A0, N.A4]); } },
  { id: 'SC-RS-03', title: 'Dar bölge zinciri', dur: 30,
    note: 'R1 Y1\'den T2\'ye, R2 Y2\'den T1\'e; ikisi de Z1–B2–Z2 dar bölgesinden, ters yönde. Bölgeye giren robot bütün zinciri ve bölgeden çıkış şeridini tek GRANT\'ta alır (en çok 6 kaynak). Diğeri bölgenin ağzında bekler: içeride karşılaşma olmaz.',
    setup(sim) { sim.place(1, N.A0, [N.C4, N.A0]); sim.place(2, N.C0, [N.A4, N.C0]); } },
  { id: 'SC-RS-04', title: 'Önleme kapalı (deney)', dur: 20, prevent: 0,
    note: 'Aynı iş, zincir önlemesi kapalı (yalnız AT-04 deneyi için): her robot dar bölgeyi parça parça alır. R1 Z1\'de, R2 Z2\'de B2\'yi ister; ikisi de diğerinin şeridini bekler: kilitlenme. Çözüm A-10 sayfasında (geri çekilme); bu sayfada önlemenin neden gerektiğini gösterir.',
    setup(sim) { sim.place(1, N.A0, [N.C4, N.A0]); sim.place(2, N.C0, [N.A4, N.C0]); } },
  { id: 'SC-RS-05', title: 'L2: dar bölge kapanır', dur: 26,
    note: 'R2 dar bölgenin içinden geçmek üzere zincirini aldı; 1 s\'de deprem L2 olur ve Z1, B2, Z2 yeni girişe kapanır. İçerideki R2 çıkar; dışarıdaki R1 A2\'de CLOSED bekler (A-15\'te ona dolaşma rotası verilir, burada beklemesi gösteriliyor). 12 s\'de bölge açılır, R1 geçer.',
    setup(sim) { sim.place(1, N.A1, [N.C4, N.A0]); sim.place(2, N.C2, [N.A1, N.C2]); },
    events: [{ t: 1.0, f: s => { zone(s.brain.w, 1); s.log_('Deprem L2: Z1, B2, Z2 yeni girişe kapalı', 'cr'); } },
             { t: 12.0, f: s => { zone(s.brain.w, 0); s.log_('LEVEL_DOWN: dar bölge açıldı', 'ok'); } }] },
  { id: 'SC-RS-06', title: 'Engel ve görevli YR', dur: 20,
    note: 'A1–A2 koridoruna malzeme düştü: iki araç şeridi de kapalı. R1 A1\'in durma çizgisinde BLOCKED bekler. YR1\'in görev şeridi (A1→A2) engelli olsa da ona açıktır: GRANT alır (malzemeyi kaldırması A-15\'te). 9 s\'de engel kalkar, R1 geçer.',
    setup(sim) {
      sim.place(1, N.A0, [N.A4, N.A0]);
      sim.place(7, N.A1, [N.A3, N.BK1]);
      sim.brain.taskRes[7] = D.map_hop_res(N.A1, N.A2);
    },
    events: [{ t: 0.04, f: s => { s.brain.w.edge_obs[1] = 1; s.log_('EVENT OBSTACLE_SEEN e1 (A1–A2): iki araç şeridi kapalı', 'cr'); } },
             { t: 9.0, f: s => { s.brain.w.edge_obs[1] = 0; delete s.brain.taskRes[7]; s.log_('EVENT OBSTACLE_CLEARED e1', 'ok'); } }] },
  { id: 'SC-RS-07', title: 'Güvenlik şeridine çekilme', dur: 22,
    note: 'R4 A3 kavşağında duruyor (kutu ona ait). R2 A2→A3 şeridinde durma çizgisinde onu bekliyor, YR1 arkadan aynı şeridi istiyor (BUSY R2). 3 s\'de R2 güvenlik şeridine çekilir: izin + {güvenlik şeridi} GRANT\'ı + ENTER_SAFETY + araç şeridini RELEASE. YR1 şeride girer. 9 s\'de R4 kalkar; R2 güvenlik şeridinin durma çizgisinden devam eder.',
    setup(sim) {
      sim.place(4, N.A3, []);
      sim.place(2, N.A2, [N.A4, N.P2]);
      sim.place(7, N.A1, [N.A4, N.BK2]);
    },
    events: [{ t: 3.0, f: s => { s.pullOver(2, true); } },
             { t: 9.0, f: s => { s.assign(4, [N.C4, N.P4]); s.log_('R4 A3\'ten ayrılıyor'); } }] },
  { id: 'SC-RS-08', title: 'TX kuyruğu dolu', dur: 20, txEvery: 3,
    note: 'Her üçüncü GRANT denemesinde kartın TX kuyruğu dolu (benzetim). GRANT gönderilemeyince rezervasyon da yapılmaz: kaynaklar FREE kalır, grant_gen artmaz, robot 100 ms sonra yeniden ister. Kart "verdim" sanıp robotun bilmediği bir kaynağı tutmaz.',
    setup(sim) { sim.place(1, N.A0, [N.C4, N.A0]); sim.place(2, N.C0, [N.A4, N.C0]); } },
  { id: 'SC-RS-09', title: 'GRANT\'sız giriş (hata)', dur: 12,
    note: 'Hata enjeksiyonu: 1 s\'de R3, GRANT almadan A1→A2 şeridine girer (fizik kuralı çiğner). Kart girişi reddeder (VIOLATION, dünya değişmez) ve SENSOR\'den değişmez denetimi I4 bulur: robot GRANT\'sız kaynakta. Üründe bu an SAFE moda ve STOP ALL\'a, hemen ardından tam senkrona (RECOVERY) götürür; senkron bitince READY (A-07, H-102).',
    setup(sim) { sim.place(1, N.A0, [N.C4, N.A0]); sim.place(3, N.A1, [N.A2, N.P1]); sim.bots[3].hold = true; },
    events: [{ t: 1.0, f: s => { s.forceEnter(3); } }] },
  { id: 'SC-RS-10', title: '6 robot, 90 s', dur: 90,
    note: 'Altı taşıyıcı sürekli iş yapar (yükleme → teslim → park). Bütün kurallar birlikte: 90 s boyunca değişmez ihlali ve kural dışı giriş olmamalı, her robot iş bitirmeli. Kilitlenme çözümü (A-10) bu sayfada yok; senaryo onu gerektirmeyen bir iş düzeniyle seçildi.',
    setup(sim) {
      sim.place(1, N.A0, [N.C4, N.A0]);
      sim.place(2, N.C0, [N.A4, N.C0]);
      sim.place(3, N.P2, [N.A4, N.P2]);
      sim.place(4, N.P3, [N.C0, N.P3]);
      sim.place(5, N.P5, [N.A0, N.P5]);
      sim.place(6, N.P6, [N.C4, N.P6]);
    } }
];

/* Senaryodan sim kurar. brainOpts: tr, rec (sayfa / test). */
function build(PHYS, i, brainOpts) {
  const sc = SCEN[i];
  let tries = 0;
  const brain = PHYS.twinBrain(Object.assign({ prevent: sc.prevent === undefined ? 1 : sc.prevent,
    txFull: sc.txEvery ? () => (++tries % sc.txEvery) === 0 : null }, brainOpts || {}));
  const sim = PHYS.make(brain, { dur: sc.dur, events: sc.events || [] });
  sim.sc = sc;
  sc.setup(sim);
  return sim;
}

const api = { SCEN, build, N };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.RSSCEN = api;
})(this);
