/* A-10 sayfası: kilitlenme laboratuvarı. Ortak sürücü common/lab.js; bu dosya iz açıklamaları, göstergeler, robot
   kartları ve harita üstü çizimi (bekleme okları: kim kimi bekliyor) verir. */
(function () {
'use strict';
LAB.run({
  scen: DLSCEN,
  first: 0,
  decide: /^k\.(arrow|cycle|new|order|backoff|detour|detourno|boxbusy|pull|yield|unres|rescue)$/,
  steps: {
    'k.note': 'grant_try sonucu: robot bu nedenle beklemeye başladı (BUSY ise kaynağın sahibi yazılır). Neden değişirse süre yeniden başlar.',
    'k.arrow': 'Bekleme oku: robot 500 ms\'den uzun BUSY bekliyor; ok beklediği kaynağın sahibine.',
    'k.cycle': 'Oklar izlendi: her robotun tek oku olduğu için döngüler ayrık; bulunan döngü üyeleri sıralanır (anahtar).',
    'k.new': 'Yeni döngü: son 500 ms\'de görülmemiş; kilitlenme sayacı bir arttı.',
    'k.seen': 'Aynı döngü 500 ms içinde yeniden görüldü: yeniden sayılmaz.',
    'k.order': 'Adaylar sıralandı: görevli YR en son, yüksüz önce, düşük öncelik önce, beklemesi en yeni önce, büyük numara önce.',
    'k.backoff': 'BACKOFF: aday dar geçitte; tek şerit iki yönlü, güvenlik şeridi yok. Aynı kaynakta yön değiştirir, girdiği uca döner, rota o geçitsiz yeniden planlanır.',
    'k.boxbusy': 'DETOUR denenmez: önündeki kutu başkasında, dolaşma da o kutudan geçmek zorunda.',
    'k.detourno': 'DETOUR işe yaramaz: yeni rotanın ilk adımı da şimdi alınamıyor; rota eski haline döndü.',
    'k.detour': 'DETOUR: çekişilen kaynaklar hariç yeni rota bulundu ve ilk adımı şimdi alınabiliyor.',
    'k.pull': 'PULL_OVER: aday koridor araç şeridinde, güvenlik şeridi boş: oraya çekilir, araç şeridi boşalır; en az 1 s bekletilir.',
    'k.unres': 'Hiçbir aday kaçamadı: çözümsüz döngü bir kez sayılır; 100 ms sonra yeniden denenir.',
    'k.yield': 'Yol verme (döngü olmadan): bekleyen 1 s\'den uzun bekliyor; önündeki araç şeridinde duruyor ve bekleyen görevli YR ya da önündeki yolsuz.',
    'k.rescue': 'Kurtarma isteği (K-24): aynı döngü 10 s kesintisiz sürdü. Kurban: şeritte duran taşıyıcı, vinç noktası (şeridin arka ucu) boş olan önce, sonra aday sırası. DLA_RESCUE bir kez; ctrl en yakın boş YR\'yi gönderir.',
    'k.holdend': 'Bekletme bitti: güvenlik şeridinin ucundan {kavşak, çıkış} ister.'
  },
  readouts: [
    { id: 'roC', get: s => s.brain.dl.deadlocks },
    { id: 'roR', get: s => s.stats.backoffs + ' / ' + s.stats.detours + ' / ' + s.stats.pulls },
    { id: 'roY', get: s => s.brain.dl.yields },
    { id: 'roK', get: s => s.brain.dl.rescues || 0 },
    { id: 'roV', get: s => { const n = s.brain.w.ev_violations + s.inv.length + s.brain.dl.unresolved; return { text: String(n), cls: n ? 'lv2' : '' }; } }
  ],
  card(sim, r) {
    const W = sim.brain.dl.wait[r], now = Math.round(sim.t * 1000);
    const why = ['', '', 'CLOSED', 'BLOCKED', 'BUSY'][W.gc] || '';
    const held = DLK.deadlock_held(sim.brain.dl, r, now);
    let resc = '';                                      // K-24: kurtarıcı ve kurban (yalnız SC-DL-06)
    if (sim.bots[r].carried) resc = RSV.rn(sim.bots[r].carried) + ' platformunda taşınıyor';
    else if (r >= 7 && sim.brain.qc) {
      const T = sim.brain.qTask(r);
      if (T.rescue) resc = 'kurtarma ' + RSV.rn(T.rescue) + ': ' + (['', 'vinç noktasına gidiyor', 'vinçle çekiyor', '', 'park kavşağına taşıyor', 'bırakıyor'][T.phase] || '');
    }
    return { state: resc || (held ? 'güvenlik şeridinde bekletiliyor' : LAB.waitText(sim, r)),
             line: (why ? why + (W.owner ? ' → ' + RSV.rn(W.owner) : '') + ' · ' + ((now - W.since) / 1000).toFixed(1).replace('.', ',') + ' s' : 'beklemiyor') +
                   (sim.brain.yrTask[r] ? ' · görevli YR' : '') };
  },
  overlay(g, sim, k) {
    /* bekleme okları: robot → beklediği kaynağın sahibi; 500 ms'yi geçen ok kırmızı (döngüye girebilir) */
    const dl = sim.brain.dl, now = Math.round(sim.t * 1000);
    for (let r = 1; r <= 8; r++) {
      const W = dl.wait[r];
      if (W.gc !== RSV.GC.BUSY || !W.owner || !sim.bots[r].active || !sim.bots[W.owner].active) continue;
      const a = sim.pos(r), b = sim.pos(W.owner), long = now - W.since > DLK.DL_WAIT_MS;
      const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1, ux = dx / L, uy = dy / L;
      const s = [a[0] + ux * 7, a[1] + uy * 7], e = [b[0] - ux * 8, b[1] - uy * 8];
      g.strokeStyle = long ? '#E07A80' : 'rgba(166,177,196,.6)';
      g.lineWidth = long ? 1.6 : 1;
      if (!long) g.setLineDash([2, 2]);
      g.beginPath(); g.moveTo(s[0], s[1]); g.lineTo(e[0], e[1]); g.stroke();
      g.setLineDash([]);
      g.beginPath(); g.moveTo(e[0], e[1]); g.lineTo(e[0] - ux * 4 - uy * 2.5, e[1] - uy * 4 + ux * 2.5); g.lineTo(e[0] - ux * 4 + uy * 2.5, e[1] - uy * 4 - ux * 2.5);
      g.closePath(); g.fillStyle = g.strokeStyle; g.fill();
      g.lineWidth = 1;
    }
  }
});
})();
