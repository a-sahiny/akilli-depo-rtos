/* A-09 sayfası: iş dağıtıcı laboratuvarı. Ortak sürücü common/lab.js; bu dosya iz açıklamaları, göstergeler, robot
   kartları ve harita üstü çizimi (istasyonlarda bekleyen iş, tutulan park) verir. */
(function () {
'use strict';
const D = DEPOT;
const DSN = ['-', 'parkta', 'parka gidiyor', 'yüke gidiyor', 'teslime gidiyor'];
LAB.run({
  scen: DPSCEN,
  first: 0,
  decide: /^d\.(pick|assign|nopath|nocand|requeue|resume|resumeok|retryok|pull|loaded|unloaded|parked|park)$/,
  steps: {
    'd.add': 'JOB_ADD: iş tabloya girdi, giriş anı (enq_ms) yazıldı; yaşı buradan sayılır.',
    'd.bad': 'JOB_ADD reddedildi: alma yükleme istasyonu, teslim teslim istasyonu olmalı; öncelik 0 ya da 1.',
    'd.dup': 'JOB_ADD reddedildi: aynı kimlikli iş tabloda.',
    'd.full': 'JOB_ADD reddedildi: 32 iş dolu.',
    'd.pick': 'Sıradaki en yüksek skorlu iş seçildi: skor = 10·acil + min(yaş s, 60); eşitlikte küçük kimlik.',
    'd.nopath': 'Bu işin alma → teslim yolu yok: atanmaz, sırada yaşlanmaya devam eder (robot yükü alıp teslim edemeden yolu kapatmasın).',
    'd.nocand': 'Hiçbir boş robot alma noktasına ulaşamıyor: sonraki iş denenir.',
    'd.assign': 'İş, alma noktasına planlayıcı maliyeti en küçük boş robota verildi; robotun parkı bırakıldı, ROUTE PICKUP gönderilir.',
    'd.loaded': 'EVENT LOADED: yük robotta, teslim rotası verildi.',
    'd.unloaded': 'EVENT UNLOADED: iş bitti, kayıt boşaldı; robot en yakın boş parka.',
    'd.park': 'Park seçimi: boş (içinde robot yok, başkası yönelmemiş) yuvalardan planlayıcı maliyeti en küçük olanı.',
    'd.parkret': 'Robot parka gönderildi; seçilen yuva tutuldu (iki robot aynı parka yönelmez).',
    'd.parked': 'Robot tuttuğu park yuvasında: PARKED (yalnız tutulan yuvada; kavşakta PARKED olunmaz).',
    'd.nrstart': 'Robotun hedefi var ama rotası yok (yolsuz): süre başladı. 1 s\'de bir yeniden plan denenir.',
    'd.retryok': 'Yeniden deneme: yol açılmış, rota verildi.',
    'd.requeue': '2 s yolsuz ve yüksüz: iş sıraya döndü (giriş anı korunur, yaşı kaybolmaz), robot parka.',
    'd.resume': '2 s yolsuz ve yüklü: yük robotta kalır, iş LOADED; robot parka, orada teslim yolunu bekler.',
    'd.resumeok': 'Parkta bekleyen yüklü robot: teslim yolu açıldı, park bırakıldı, ROUTE DELIVER.',
    'd.off': 'Operatör robotu seçimden çıkardı (K-25): yüksüzse iş sıraya döner, yüklüyse yük robotta kalır; robot parka gider.',
    'd.on': 'Robot yeniden seçildi: yük üstündeyse önce teslim (ROUTE DELIVER), sonra yeni iş alabilir.',
    'd.pull': 'Şeritte yolsuz ve parka da yolu yok: güvenlik şeridine çekilir, araç şeridini kapatmaz.'
  },
  readouts: [
    { id: 'roQ', get: s => DSP.dispatch_pending(s.brain.dsp) },
    { id: 'roD', get: s => s.brain.dsp.done },
    { id: 'roA', get: s => {
      const d = s.brain.dsp, now = Math.round(s.t * 1000);
      const ages = d.job.filter(J => J.state === DSP.JOB.PENDING).map(J => (now - J.enq_ms) / 1000);
      return ages.length ? Math.max(...ages).toFixed(0) + ' s' : '-';
    } },
    { id: 'roV', get: s => { const n = s.brain.w.ev_violations + s.inv.length; return { text: String(n), cls: n ? 'lv2' : '' }; } }
  ],
  card(sim, r) {
    const B = sim.brain.dsp.rb[r], J = B.job ? sim.brain.dsp.job[B.job - 1] : null;
    const st = B.state === 0 ? 'senaryodan sürülüyor' : DSN[B.state] + (B.resume ? ' (yüklü, bekliyor)' : '');
    return { state: st, line: (J ? 'iş ' + J.id + ' ' + D.NODES[J.pickup].name + '→' + D.NODES[J.drop].name + (J.prio ? ' acil' : '') + ' · ' : '') +
             (B.park !== 255 ? 'park ' + D.NODES[B.park].name + ' · ' : '') + LAB.waitText(sim, r) + (B.nr ? ' · yolsuz' : '') };
  },
  overlay(g, sim, k) {
    const d = sim.brain.dsp, now = Math.round(sim.t * 1000);
    /* istasyonlarda bekleyen işler: alma noktasının yanında kimlik ve yaş */
    [[0, -1], [8, 1]].forEach(([n, side]) => {
      const list = d.job.filter(J => J.state === DSP.JOB.PENDING && J.pickup === n).sort((a, b) => a.enq_ms - b.enq_ms);
      list.slice(0, 4).forEach((J, i) => {
        const x = D.NODES[n].x - 30, y = D.NODES[n].y + side * (16 + i * 9);
        g.fillStyle = J.prio ? '#E2B65C' : '#56627A';
        g.fillRect(x - 12, y - 4, 24, 8);
        g.fillStyle = '#0B0F1A';
        g.fillText(J.id + ' ' + Math.floor((now - J.enq_ms) / 1000) + 's', x, y + 0.5);
      });
    });
    /* tutulan parklar: robot renginde kesikli çerçeve */
    for (let r = 1; r <= 6; r++) {
      const p = d.rb[r].park;
      if (p === 255) continue;
      const n = D.NODES[p];
      g.strokeStyle = k.RCOL[r]; g.setLineDash([2, 2]); g.strokeRect(n.x - 11.5, n.y - 11.5, 23, 23); g.setLineDash([]);
    }
  }
});
})();
