/* A-08 senaryoları: sayfadaki laboratuvar ve test_pl_js.js aynı tabloyu kullanır (SC-PL-01..10).
   Beklenen rota ve maliyet elle hesaplandı (sayfa 03. bölüm); test JS ve C sonucunu buna karşı denetler.
   set: ['occ', kaynak, robot] dolu (OCCUPIED) · ['res', kaynak, robot] ayrılmış · ['unc', kaynak, robot] belirsiz
        ['obs', kenar] engel · ['zone'] L2: Z1 şeridi, B2 kutusu, Z2 şeridi kapalı. Kaynak: kutu = düğüm no, şerit = 21 + 3·kenar + yön. */
(function (root) {
'use strict';
const D = (typeof module !== 'undefined' && module.exports) ? require('../common/depot.js') : root.DEPOT;
const N = {};
D.NODES.forEach((n, i) => { N[n.name] = i; });
const lane = (a, b) => D.map_hop_res(N[a], N[b]);       // a→b yönlü şerit kaynağı

const SCEN = [
  { id: 'SC-PL-01', title: 'Boş depo', robot: 1, from: N.A0, to: N.C4, set: [],
    note: 'R1 Y1\'den (A0) T2\'ye (C4) gidecek, depoda başka robot yok. Üç yol var: dar geçit (424 px), batı sütunu (424 px ama Y2 istasyonundan geçer) ve doğu sütunu (489 px, T1 istasyonundan geçer).',
    expect: { route: 'A0 A1 A2 B2 C2 C3 C4', cost: 424 } },
  { id: 'SC-PL-02', title: 'Dolu şerit (aynı yön)', robot: 1, from: N.A0, to: N.C4, set: [['occ', lane('A1', 'A2'), 2]],
    note: 'R2 A1→A2 şeridinde (OCCUPIED). R1\'in aynı şeridi kullanması 65 × 3 = 195 eder; dar geçit yolu 554\'e çıkar, batı sütunu 506 ile ucuzlar.',
    expect: { route: 'A0 B0 C0 C1 C2 C3 C4', cost: 506 } },
  { id: 'SC-PL-03', title: 'Karşı yön serbest', robot: 1, from: N.A0, to: N.C4, set: [['occ', lane('A2', 'A1'), 2]],
    note: 'R2 aynı koridorda ama ters yönde (A2→A1 şeridi). Koridorun iki araç şeridi ayrı kaynaktır: R1\'in A1→A2 şeridi boş, ceza yok.',
    expect: { route: 'A0 A1 A2 B2 C2 C3 C4', cost: 424 } },
  { id: 'SC-PL-04', title: 'Ayrılmış şerit + dolu kutu', robot: 1, from: N.A0, to: N.A4,
    set: [['occ', N.A2, 3], ['res', lane('A2', 'A3'), 4]],
    note: 'A2 kutusunda R3 duruyor (+1), A2→A3 şeridini R4 ayırmış (+1). Başka yol çok daha uzun (735): rota aynı kalır, maliyet 260 px yerine 390 olur. Maliyet "ne kadar kalabalık" bilgisini taşır.',
    expect: { route: 'A0 A1 A2 A3 A4', cost: 390 } },
  { id: 'SC-PL-05', title: 'İstasyon cezası', robot: 1, from: N.P1, to: N.P3, set: [],
    note: 'R1 P1 park yuvasından P3\'e geçiyor. A1→C1 için iki yol da 294 px: batıdaki Y1 (A0) ve Y2 (C0) istasyonlarından geçer, cezalı 441 olur; dar geçit 294 kalır. Başkasının istasyonunu tıkamamak için.',
    expect: { route: 'P1 A1 A2 B2 C2 C1 P3', cost: 344 } },
  { id: 'SC-PL-06', title: 'L2: dar bölge kapalı', robot: 1, from: N.A0, to: N.C4, set: [['zone']],
    note: 'Deprem L2: Z1 şeridi, B2 kutusu ve Z2 şeridi yeni girişe kapalı (A-15). Planlayıcı bu kaynakları sahibi olmayan robota ∞ sayar; doğu sütunu (T1 cezasıyla 489) seçilir.',
    expect: { route: 'A0 A1 A2 A3 A4 B4 C4', cost: 489 } },
  { id: 'SC-PL-07', title: 'Engel', robot: 2, from: N.C0, to: N.A4, set: [['obs', 2]],
    note: 'RAF2\'den A2–A3 koridoruna malzeme düştü: kenarın iki araç şeridi de kapalı. R2 Y2\'den (C0) T1\'e (A4) gidecek; boş depoda dar geçitten 424 olurdu, şimdi güney ve doğu sütunundan 489.',
    expect: { route: 'C0 C1 C2 C3 C4 B4 A4', cost: 489 } },
  { id: 'SC-PL-08', title: 'YR üssünden çıkış', robot: 7, from: N.BK1, to: N.A3, set: [],
    note: 'YR1 üssünden (BK1) A3\'e gidecek. Üs bağlantısı yalnız kendi YR\'sine açık; rota üs → B0 → Y1 (A0, cezalı) → A3. Park yuvaları YR\'ye kapalı, üsler taşıyıcıya kapalı.',
    expect: { route: 'BK1 B0 A0 A1 A2 A3', cost: 386 } },
  { id: 'SC-PL-09', title: 'Yol yok', robot: 1, from: N.P1, to: N.C4, set: [['obs', 0], ['obs', 1]],
    note: 'RAF1\'den iki malzeme düştü: A0–A1 ve A1–A2. A1 kavşağının bütün koridorları kapalı; P1\'deki R1\'in hiçbir hedefe yolu yok. Planlayıcı 0 döner; ne yapılacağı "Yol yoksa" bölümünde.',
    expect: { route: null, cost: 0 } },
  { id: 'SC-PL-10', title: 'Eşit maliyet', robot: 1, from: N.A2, to: N.C2, set: [['zone']],
    note: 'L2\'de R1 A2\'den C2\'ye gidecek. Batı (Y1, Y2 cezalı) ve doğu (T1, T2 cezalı) yolları ikisi de 571. Dijkstra eşit uzaklıkta küçük indeksli düğümü önce seçer: C1 (9) C3\'ten (11) önce kesinleşir, C2\'ye ilk o ulaşır.',
    expect: { route: 'A2 A1 A0 B0 C0 C1 C2', cost: 571 } }
];

/* Senaryonun dünyası: yalnız planlanan robot (kendi kutusunda) ve listelenen durumlar. */
function build(sc) {
  const w = D.world_new();
  const own = (x, st, r) => { w.rs[x] = st; w.ro[x] = r; };
  for (let r = 1; r <= D.W_ROBOTS; r++) w.robot[r].from = D.NODE_NONE;
  w.robot[sc.robot].from = sc.from;
  own(sc.from, D.RS.OCCUPIED, sc.robot);
  sc.set.forEach(s => {
    if (s[0] === 'occ') own(s[1], D.RS.OCCUPIED, s[2]);
    else if (s[0] === 'res') own(s[1], D.RS.RESERVED, s[2]);
    else if (s[0] === 'unc') own(s[1], D.RS.UNCERTAIN, s[2]);
    else if (s[0] === 'obs') w.edge_obs[s[1]] = 1;
    else if (s[0] === 'zone') { w.closed[D.map_lane(D.Z1, 0)] = 1; w.closed[D.B2] = 1; w.closed[D.map_lane(D.Z2, 0)] = 1; }
  });
  return w;
}

const api = { SCEN, build, N };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.PLSCEN = api;
})(this);
