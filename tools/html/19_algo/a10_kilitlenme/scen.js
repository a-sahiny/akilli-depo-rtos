/* A-10 senaryoları: sayfadaki laboratuvar ve test_dl_js.js aynı tabloyu kullanır (SC-DL-01..06).
   Beyin: rsv.js (A-06/A-07) + deadlock.js (A-10), uzun koşuda dispatch.js (A-09) de; ctrl turu 100 ms.
   SC-DL-06 (K-24 kurtarma) ayrıca qc.js (A-15) ve quake_phys.js (YR'nin vinci ve platformu) kullanır. */
(function (root) {
'use strict';
const node = typeof module !== 'undefined' && module.exports;
const D = node ? require('../common/depot.js') : root.DEPOT;
const N = {};
D.NODES.forEach((n, i) => { N[n.name] = i; });

/* SC-DL-05 iş akışı: 5 s'de bir iş, sabit tohum (A-09 SC-DP-07 ile aynı üreteç). */
function stream(dur, every, seed) {
  const ev = [];
  let id = 1, x = seed;
  const rnd = () => { x = (x * 1103515245 + 12345) & 0x7fffffff; return x / 0x7fffffff; };
  for (let t = every; t < dur - 1e-9; t += every) {
    const p = rnd() < 0.5 ? N.A0 : N.C0, d = rnd() < 0.5 ? N.A4 : N.C4, pr = rnd() < 0.2 ? 1 : 0, k = id++;
    ev.push({ t: Math.round(t * 50) / 50, f: s => { s.addJob(k, p, d, pr); } });
  }
  return ev;
}

const SCEN = [
  { id: 'SC-DL-01', title: 'Önleme kapalı: BACKOFF', dur: 40, prevent: 0,
    note: "R1 Y1↔T2, R2 Y2↔T1 arasında gidip geliyor; ikisi de Z1–B2–Z2 dar bölgesinden, ters yönde. Önleme kapalı (yalnız AT-04 deneyi): bölge parça parça alınır. R1 Z1'de B2'yi alır, Z2'yi bekler; R2 Z2'de B2'yi bekler: R1 → R2 → R1 döngüsü. 500 ms sonra döngü bulunur; adaylardan dar geçitteki geri çekilir (BACKOFF): aynı şeritte yön değiştirir, girdiği uca döner, rotası o geçitsiz yeniden planlanır.",
    setup(sim) { sim.place(1, N.A0, [N.C4, N.A0]); sim.place(2, N.C0, [N.A4, N.C0]); } },
  { id: 'SC-DL-02', title: 'Önleme açık: döngü yok', dur: 40, prevent: 1,
    note: 'Aynı iş, önleme açık (varsayılan). Bölgeye giren robot bütün zinciri ve çıkış şeridini tek GRANT\'ta alır; diğeri bölgenin ağzında bekler. Döngü oluşmaz: kilitlenme sayacı 0 kalır.',
    setup(sim) { sim.place(1, N.A0, [N.C4, N.A0]); sim.place(2, N.C0, [N.A4, N.C0]); } },
  { id: 'SC-DL-03', title: 'Çember trafiği: DETOUR', dur: 25, prevent: 1,
    note: "Kurgu: altı robot sol çemberde (A0→A1→A2→Z1→B2→Z2→C2→C1→C0→B0→A0) saat yönünde, her biri bir sonrakinin şeridinin ucunda, rotalar elle verildi. Her robot bir sonrakinin tuttuğu şeridi bekliyor: 6'lı döngü. Adaylar sırayla denenir (eşitlikte büyük numara önce): R6 B0→A0 şeridinde, A0 kutusu boş; çekişilen şerit (A0→A1) hariç yeni rota bulunur ve ilk adımı alınabilir: DETOUR. R6 A0'dan geri döner, çember açılır.",
    setup(sim) {
      const L = e => D.EDGES[e].len - 2 * D.HB;
      sim.placeLane(1, 0, 0, L(0), [N.A2, N.B2, N.C2, N.C1]);
      sim.placeLane(2, 1, 0, L(1), [N.B2, N.C2, N.C1, N.C0]);
      sim.placeLane(3, 5, 1, L(5), [N.C0, N.B0]);
      sim.placeLane(4, 4, 1, L(4), [N.B0, N.A0]);
      sim.placeLane(5, 9, 1, L(9), [N.A0, N.A1]);
      sim.placeLane(6, 8, 1, L(8), [N.A1, N.A2]);
    } },
  { id: 'SC-DL-04', title: 'Görevli YR\'ye yol verme', dur: 22, prevent: 1,
    note: "R4 A3 kavşağında duruyor. R2 A2→A3 şeridinde onu bekliyor; arkadan görevli YR1 aynı şeridi istiyor (BUSY R2). YR1 1 s'den uzun bekleyince yol verme kuralı: önündeki araç şeridinde duruyorsa güvenlik şeridine çekilir (görevli YR için servis koridorunda da). R2 çekilir, YR1 geçer; 9 s'de R4 kalkar, R2 güvenlik şeridinden devam eder. A-06 sayfasındaki aynı durumda çekilme elle verilmişti; burada kararı A-10 veriyor.",
    setup(sim) {
      sim.place(4, N.A3, []);
      sim.place(2, N.A2, [N.A4, N.P2]);
      sim.place(7, N.A1, [N.A4, N.BK2]);
      sim.brain.yrTask[7] = 1;
    },
    events: [{ t: 9.0, f: s => { s.assign(4, [N.C4, N.P4]); s.log_("R4 A3'ten ayrılıyor"); } }] },
  { id: 'SC-DL-05', title: '6 robot, 300 s, iş akışıyla', dur: 300, prevent: 1, dispatch: true,
    note: "Altı taşıyıcı, A-09 iş akışı (5 s'de bir iş, sabit tohum), bütün kurallar birlikte. Ölçüt: değişmez ihlali 0, kural dışı giriş 0, çözümsüz döngü 0; bulunan döngü sayısı raporlanır.",
    setup(sim) { for (let r = 1; r <= 6; r++) sim.place(r, sim.brain.w.robot[r].home, []); },
    events: stream(300, 5, 7) },
  { id: 'SC-DL-06', title: 'Kurtarma: çözüm kapalı, YR gelir', dur: 45, prevent: 0, resolveOff: 1, rescue: true,
    note: "SC-DL-01'in işi; önleme kapalı ve kartın kendi çözümü (BACKOFF / DETOUR / PULL_OVER) deney anahtarıyla kapalı " +
          "(CONFIG flags b0). Döngü bulunur ama çözülmez. 10 s sürünce kart kurtarma ister (K-24): takılı robotlardan biri " +
          "kurban seçilir (yüksüz önce; şeridinin arka ucu boş olan önce), en yakın boş YR o uca gider, robotu vinçle 4 s'de " +
          "platformuna alır, en yakın boş parkın kavşağına taşır, 2 s'de bırakır; robot kendi GRANT'ıyla parka girer, YR üsse döner. " +
          "Kurban şeridini bırakınca diğer robot yoluna devam eder. YR'ler yalnız bu iş için hareket eder.",
    setup(sim) {
      sim.place(1, N.A0, [N.C4, N.A0]);
      sim.place(2, N.C0, [N.A4, N.C0]);
      sim.place(7, N.BK1, []);
      sim.place(8, N.BK2, []);
    } }
];

/* Senaryodan sim kurar. brainOpts: tr, rec, recDp, recDl (sayfa / test). */
function build(PHYS, i, brainOpts) {
  const sc = SCEN[i];
  const brain = PHYS.twinBrain(Object.assign({ prevent: sc.prevent, deadlock: true, dispatch: !!sc.dispatch, quake: !!sc.rescue }, brainOpts || {}));
  if (sc.resolveOff) brain.config(sc.prevent, 1);          // CONFIG flags b0: kartın çözümü kapalı (deney)
  const sim = PHYS.make(brain, { dur: sc.dur, events: sc.events || [] });
  sim.sc = sc;
  if (sc.rescue) {                                         // K-24: YR'nin vinci ve platformu (deprem fiziği, deprem yok)
    const QP = node ? require('../common/quake_phys.js') : root.QPHYS;
    brain.attach(sim);
    sim.q = QP.attach(sim, brain, { auto: false, remote: false, seed: 1, event: (r, txt) => sim.log_(txt, 'ok') });
  }
  sc.setup(sim);
  return sim;
}

const api = { SCEN, build, N };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.DLSCEN = api;
})(this);
