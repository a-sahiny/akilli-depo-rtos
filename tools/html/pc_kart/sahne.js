/* PC sahne çizicisi (yeniden tasarım 1. aşama, kullanıcının 05.12 örnek görseli ve "Yalnız görsel" kararı): koyu saha, yollar,
   kutulu raflar, YÜKLEME / TESLİM alanları, park yuvaları, YR üsleri, çizgili dar geçitler, araç simgeli robotlar (kimlik
   etiketi, yük kutusu, bekleme / STOP / istasyon işi işareti), robotların rotası ve iş etiketi, kartın ayırdığı şeritler.
   Deprem (2. aşama): raflar M ile sallanır, düşen kutular ve zemin hasarı yolda engel olarak çizilir, engel önünde duran
   robot sarı halkalı, YR'nin kaldırma / denetim / rafa koyma işi ilerleme halkasıyla; üstte deprem şeridi (seviye, M, hız).
   Yalnız çizer: veriyi model nesnesinden okur, fizik ve karar kodu bilmez (kart modu ve simülasyon aynı çiziciyi kullanır).
   Koordinatlar depo haritasının birimleridir (depot.js); kanvasa ölçeklenir. */
const SAHNE = (function () {
  'use strict';
  const D = DEPOT;
  const LW = 364, LH = 266, OX = 12, OY = 18;            // mantıksal tuval ve harita kayması (etiketler sığsın)
  const C = {
    ground: '#0B1422', saha: '#102033', sahaLine: '#2C4260', grid: 'rgba(130,160,200,.06)',
    road: '#08101B', laneDash: '#3E5677', arrow: '#56719A', safe: '#2F425B', narrow: '#10251F', haz: '#E2B65C',
    shelf: '#1C2D43', shelfLine: '#46607F', shelfBar: '#5C7494', box: '#B58A57', boxTop: '#D3A874', boxTape: '#7E5E3B',
    empty: '#15243A', text: '#D6DEEA', mute: '#8597AF', zone: '#3FB8A8', zoneBg: 'rgba(63,184,168,.10)', park: '#5E7697',
    body: '#E3E9F1', body2: '#C2CCD8', line: '#0B0F1A', eye: '#22E4FF', stop: '#E07A80', wait: '#F2F5F9', work: '#4FD1A0',
    crack: '#3A1E24', crackLine: '#E07A80', blocked: '#E2B65C', yrWork: '#E2B65C'
  };
  const RCOL = [null, '#6FB8CC', '#D88AAE', '#E2B65C', '#A398DC', '#74C2A4', '#9DBF7E', '#C9A27A', '#8FA8C9'];
  const RACK_R = [[52, 46, 158, 104], [182, 46, 288, 104], [52, 128, 158, 186], [182, 128, 288, 186]];
  const ZONE = { 0: ['YÜKLEME', 'Y1', -1], 8: ['YÜKLEME', 'Y2', 1], 4: ['TESLİM', 'T1', -1], 12: ['TESLİM', 'T2', 1] };
  const SANS = 'IBM Plex Sans, Segoe UI, sans-serif';
  const MONO = 'JetBrains Mono, Consolas, monospace';

  function rr(g, x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r);
    g.arcTo(x, y, x + w, y, r);
    g.closePath();
  }
  function seg(g, a, b) { g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); }
  function pill(g, x, y, text, bg, fg, size) {
    g.font = '700 ' + size + 'px ' + MONO;
    const w = g.measureText(text).width + size * 1.1, h = size * 1.6;
    g.fillStyle = bg;
    rr(g, x - w / 2, y - h / 2, w, h, h / 2);
    g.fill();
    g.fillStyle = fg;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, x, y + 0.3);
  }

  function ground(g) {
    g.fillStyle = C.ground;
    g.fillRect(-OX, -OY, LW, LH);
    g.fillStyle = C.saha;
    rr(g, -6, -13, 352, 259, 12);
    g.fill();
    g.save();
    g.clip();
    g.strokeStyle = C.grid;
    g.lineWidth = 0.5;
    for (let x = 0; x <= 340; x += 20) seg(g, [x, -13], [x, 246]);
    for (let y = -10; y <= 246; y += 20) seg(g, [-6, y], [346, y]);
    g.restore();
    g.strokeStyle = C.sahaLine;
    g.lineWidth = 1;
    rr(g, -6, -13, 352, 259, 12);
    g.stroke();
  }

  /* Yollar: koridor bandı, iki tek yönlü şerit (kesikli, yön okları), ortada güvenlik şeridi; dar geçit çizgili. */
  function roads(g, m) {
    D.EDGES.forEach((E, e) => {
      const A = D.NODES[E.a], B = D.NODES[E.b];
      g.lineCap = 'butt';
      if (E.kind === D.EK.SPUR) {
        g.strokeStyle = C.road; g.lineWidth = 9; seg(g, [A.x, A.y], [B.x, B.y]);
        return;
      }
      if (E.kind === D.EK.NARROW) {
        const closed = m.closed && (m.closed[D.map_lane(e, 0)] || m.closed[D.B2]);
        g.strokeStyle = closed ? 'rgba(224,122,128,.30)' : C.narrow; g.lineWidth = 13; seg(g, [A.x, A.y], [B.x, B.y]);
        const ux = (B.x - A.x) / E.len, uy = (B.y - A.y) / E.len, nx = -uy * 7, ny = ux * 7;
        [1, -1].forEach(s => {
          const p = [A.x + nx * s + ux * D.HB, A.y + ny * s + uy * D.HB], q = [B.x + nx * s - ux * D.HB, B.y + ny * s - uy * D.HB];
          g.lineWidth = 1.6;
          g.setLineDash([3, 3]); g.strokeStyle = C.haz; seg(g, p, q);
          g.lineDashOffset = 3; g.strokeStyle = '#0B0F1A'; seg(g, p, q);
          g.setLineDash([]); g.lineDashOffset = 0;
        });
        g.strokeStyle = C.laneDash; g.lineWidth = 0.6; g.setLineDash([2, 3]); seg(g, [A.x, A.y], [B.x, B.y]); g.setLineDash([]);
        g.save();
        g.translate((A.x + B.x) / 2 + 12, (A.y + B.y) / 2);
        g.fillStyle = closed ? C.stop : C.haz; g.font = '700 5.5px ' + MONO; g.textAlign = 'left'; g.textBaseline = 'middle';
        g.fillText(closed ? 'KAPALI' : (e === 12 ? 'Z1' : 'Z2'), 0, 0);
        g.restore();
        return;
      }
      g.strokeStyle = C.road; g.lineWidth = 2 * PHYS.LO + 9; seg(g, [A.x, A.y], [B.x, B.y]);
      [0, 1].forEach(d => {
        const L = PHYS.laneLen(e);
        g.strokeStyle = C.laneDash; g.lineWidth = 0.6; g.setLineDash([3, 3]);
        seg(g, PHYS.lanePt(e, d, 0, PHYS.LO), PHYS.lanePt(e, d, L, PHYS.LO));
        g.setLineDash([]);
        const p = PHYS.lanePt(e, d, L / 2 - 2, PHYS.LO), q = PHYS.lanePt(e, d, L / 2 + 2, PHYS.LO);   // yön oku: şeridin ortasında
        const ang = Math.atan2(q[1] - p[1], q[0] - p[0]);
        g.fillStyle = C.arrow;
        g.beginPath();
        g.moveTo(q[0] + 1.2 * Math.cos(ang), q[1] + 1.2 * Math.sin(ang));
        g.lineTo(q[0] - 2.6 * Math.cos(ang) + 1.8 * Math.sin(ang), q[1] - 2.6 * Math.sin(ang) - 1.8 * Math.cos(ang));
        g.lineTo(q[0] - 2.6 * Math.cos(ang) - 1.8 * Math.sin(ang), q[1] - 2.6 * Math.sin(ang) + 1.8 * Math.cos(ang));
        g.closePath();
        g.fill();
      });
      g.strokeStyle = C.safe; g.lineWidth = 0.5; g.setLineDash([1, 3]);
      seg(g, PHYS.lanePt(e, 0, 0, 0), PHYS.lanePt(e, 0, PHYS.laneLen(e), 0));
      g.setLineDash([]);
    });
  }

  /* Kartın ayırdığı (kesikli) ve robotun içinde olduğu (dolu) şeritler, robot renginde ve soluk. */
  function reservations(g, m) {
    if (!m.rs) return;
    D.EDGES.forEach((E, e) => {
      if (E.kind === D.EK.SPUR) return;
      const lanes = E.kind === D.EK.CORR ? [[0, PHYS.LO], [1, PHYS.LO]] : [[0, 0]];
      lanes.forEach(([d, off]) => {
        const x = D.map_lane(e, d), own = m.ro[x];
        if (!own || !m.rs[x]) return;
        g.strokeStyle = RCOL[own];
        g.globalAlpha = m.rs[x] === D.RS.OCCUPIED ? 0.55 : 0.4;
        g.lineWidth = m.rs[x] === D.RS.OCCUPIED ? 3 : 2;
        if (m.rs[x] === D.RS.RESERVED) g.setLineDash([4, 3]);
        seg(g, PHYS.lanePt(e, d, 0, off), PHYS.lanePt(e, d, PHYS.laneLen(e), off));
        g.setLineDash([]);
        g.globalAlpha = 1;
      });
    });
  }

  /* Raflar: çerçeve, başlık şeridi (ad ve stok), iki sıra × dört kutu; boş göz koyu. */
  /* Deprem sallantısı: M 3,5 üstünde genlik M ile artar (en çok 1,6 birim); hareket azaltma tercihinde sallanmaz. */
  function shake(m, t, i) {
    const M = m.quake ? m.quake.M : 0;
    if (M < 3.5 || m.reduce) return [0, 0];
    const a = Math.min(1, (M - 3) / 4) * 1.6;
    return [a * Math.sin(t / 37 + i * 1.7), a * 0.6 * Math.cos(t / 29 + i * 2.3)];
  }
  function racks(g, m, t) {
    RACK_R.forEach((R, i) => {
      const sh = shake(m, t, i);
      const x = R[0] + sh[0], y = R[1] + sh[1], w = R[2] - R[0], h = R[3] - R[1];
      const stock = m.stock ? m.stock[i] : 8;
      g.fillStyle = 'rgba(0,0,0,.35)'; rr(g, x + 1.5, y + 2, w, h, 4); g.fill();
      g.fillStyle = C.shelf; rr(g, x, y, w, h, 4); g.fill();
      g.strokeStyle = sh[0] || (m.quake && m.quake.M >= 3.5) ? C.haz : C.shelfLine; g.lineWidth = 0.8; rr(g, x, y, w, h, 4); g.stroke();
      g.fillStyle = C.mute; g.font = '600 6px ' + MONO; g.textAlign = 'left'; g.textBaseline = 'middle';
      g.fillText('RAF ' + (i + 1), x + 5, y + 6);
      g.textAlign = 'right';
      g.fillStyle = stock < 8 ? C.haz : C.mute;
      g.fillText('STOK ' + stock + '/8', x + w - 5, y + 6);
      const top = y + 12, rowH = (h - 16) / 2, cw = (w - 12) / 4;
      for (let row = 0; row < 2; row++) {
        const by = top + row * rowH;
        g.strokeStyle = C.shelfBar; g.lineWidth = 1;
        seg(g, [x + 4, by + rowH - 1], [x + w - 4, by + rowH - 1]);          // raf tahtası
        for (let col = 0; col < 4; col++) {
          const k = row * 4 + col, bx = x + 6 + col * cw + 1, bw = cw - 4, bh = rowH - 5;
          if (k >= stock) { g.fillStyle = C.empty; rr(g, bx, by + 1.5, bw, bh, 1.5); g.fill(); continue; }
          g.fillStyle = C.box; rr(g, bx, by + 1.5, bw, bh, 1.5); g.fill();
          g.fillStyle = C.boxTop; g.fillRect(bx + 1, by + 2.2, bw - 2, 2.2);
          g.strokeStyle = C.boxTape; g.lineWidth = 0.8; seg(g, [bx + bw / 2, by + 1.5], [bx + bw / 2, by + 1.5 + bh]);
        }
      }
    });
  }

  /* Kavşaklar yol rengi; YÜKLEME / TESLİM istasyonu, park yuvası ve YR üssü kendi simgesiyle. */
  function nodes(g, m) {
    D.NODES.forEach((n, i) => {
      if (n.type === D.NODE.CORR) {
        g.fillStyle = C.road; g.fillRect(n.x - 10, n.y - 10, 20, 20);
        if (m && m.closed && m.closed[i]) { g.fillStyle = 'rgba(224,122,128,.22)'; g.fillRect(n.x - 10, n.y - 10, 20, 20); }   // deprem L2: B2 kapalı
        g.fillStyle = 'rgba(133,151,175,.55)'; g.font = '500 4.6px ' + MONO; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(n.name, n.x, n.y + (n.y < 100 ? -7 : 7));
        return;
      }
      if (n.type === D.NODE.LOAD || n.type === D.NODE.DROP) {
        const z = ZONE[i];
        g.fillStyle = C.road; g.fillRect(n.x - 10, n.y - 10, 20, 20);
        g.fillStyle = C.zoneBg; rr(g, n.x - 13, n.y - 13, 26, 26, 4); g.fill();
        g.strokeStyle = C.zone; g.lineWidth = 1.2; rr(g, n.x - 13, n.y - 13, 26, 26, 4); g.stroke();
        g.strokeStyle = C.zone; g.lineWidth = 0.8;                               // istasyon çizgileri (referanstaki ||| simgesi)
        for (let k = -1; k <= 1; k++) seg(g, [n.x + k * 3.2, n.y - 13 + 2.5], [n.x + k * 3.2, n.y - 13 + 6]);
        const ly = n.y + z[2] * 21;
        g.fillStyle = '#0B1422'; rr(g, n.x - 26, ly - 6, 52, 12, 3); g.fill();
        g.strokeStyle = C.zone; g.lineWidth = 0.8; rr(g, n.x - 26, ly - 6, 52, 12, 3); g.stroke();
        g.fillStyle = C.zone; g.font = '700 5.6px ' + MONO; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(z[0] + ' ' + z[1], n.x, ly + 0.3);
        return;
      }
      if (n.type === D.NODE.PARK) {
        g.fillStyle = C.road; rr(g, n.x - 8, n.y - 8, 16, 16, 2); g.fill();
        g.strokeStyle = C.park; g.lineWidth = 0.7; g.setLineDash([2, 1.5]); rr(g, n.x - 8, n.y - 8, 16, 16, 2); g.stroke(); g.setLineDash([]);
        g.fillStyle = C.park; g.font = '600 4.6px ' + MONO; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(n.name, n.x, n.y + (n.y < 50 ? -11.5 : 11.5));                  // yuvanın dışında: robot örtmesin
        return;
      }
      g.fillStyle = C.road; rr(g, n.x - 9, n.y - 9, 18, 18, 3); g.fill();                    // YR üssü
      g.strokeStyle = '#8FA8C9'; g.lineWidth = 0.8; rr(g, n.x - 9, n.y - 9, 18, 18, 3); g.stroke();
      g.fillStyle = '#8FA8C9'; g.font = '700 5px ' + MONO; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText((i === 19 ? 'YR1' : 'YR2') + ' ÜSSÜ', n.x, n.y - 14);
    });
  }

  /* Engel: raftan düşen kutu kümesi (iki araç şeridini keser) ya da dar geçitte zemin hasarı (çatlak). Kart kimliği verene
     kadar soluk; YR üzerinde çalışırken ilerleme halkası. */
  function obstacles(g, m, t) {
    (m.obs || []).forEach(o => {
      g.save();
      g.translate(o.x, o.y);
      g.rotate(o.ang);
      g.globalAlpha = o.id ? 1 : 0.55;
      if (o.kind === 1) {                                            // hasar: koyu kırmızı zemin, kırık çizgiler
        g.fillStyle = C.crack; rr(g, -7, -6.5, 14, 13, 2); g.fill();
        g.strokeStyle = C.crackLine; g.lineWidth = 0.8;
        g.beginPath(); g.moveTo(-6, -4); g.lineTo(-2, -1); g.lineTo(-3.5, 2); g.lineTo(1.5, 4.5); g.lineTo(5.5, 3); g.stroke();
        g.beginPath(); g.moveTo(-2, -1); g.lineTo(2.5, -3.5); g.lineTo(6, -5); g.stroke();
      } else {                                                       // düşen kutular: iki-üç kutu, yana yatık
        let sd = o.seed || 1;
        const rnd = () => { sd = (sd * 1103515245 + 12345) & 0x7fffffff; return sd / 0x7fffffff; };
        [[-3.5, -4], [2.8, 0.8], [-1.6, 4.4]].forEach((p, k) => {
          if (k === 2 && rnd() < 0.4) return;
          g.save();
          g.translate(p[0] + (rnd() - 0.5) * 1.5, p[1] + (rnd() - 0.5) * 1.5);
          g.rotate((rnd() - 0.5) * 1.4);
          g.fillStyle = 'rgba(0,0,0,.4)'; rr(g, -2.6, -2.2, 5.6, 5, 0.8); g.fill();
          g.fillStyle = C.box; rr(g, -3, -2.6, 5.6, 5, 0.8); g.fill();
          g.fillStyle = C.boxTop; g.fillRect(-2.6, -2.2, 4.8, 1.3);
          g.strokeStyle = C.boxTape; g.lineWidth = 0.6; seg(g, [-0.2, -2.6], [-0.2, 2.4]);
          g.restore();
        });
      }
      g.restore();
      g.globalAlpha = 1;
      if (o.work > 0) {                                              // YR kaldırıyor / denetliyor
        g.strokeStyle = C.yrWork; g.lineWidth = 1.6;
        g.beginPath(); g.arc(o.x, o.y, 10.5, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * Math.min(1, o.work)); g.stroke();
      } else {
        g.strokeStyle = o.kind === 1 ? C.stop : C.blocked; g.lineWidth = 0.9; g.setLineDash([2, 2]);
        g.globalAlpha = m.reduce ? 0.9 : 0.6 + 0.3 * Math.sin(t / 260);
        g.beginPath(); g.arc(o.x, o.y, 10.5, 0, Math.PI * 2); g.stroke();
        g.setLineDash([]); g.globalAlpha = 1;
      }
      pill(g, o.x, o.y + (o.y < 120 ? -14 : 14), o.kind === 1 ? 'HASAR' : 'ENGEL', o.kind === 1 ? C.stop : C.blocked, '#0B0F1A', 4.6);
    });
  }

  /* Deprem şeridi: sahanın üstünde seviye, M ve hız sınırı. */
  function banner(g, m, t) {
    const q = m.quake;
    if (!q || (q.level === 0 && !q.active && !q.obs)) return;
    const Ms = 'M ' + q.M.toFixed(1).replace('.', ',');
    const txt = q.level > 0 ? 'DEPREM L' + q.level + ' · ' + Ms + ' · HIZ %' + q.speed
      : (q.active ? (q.rising ? 'SARSINTI BAŞLADI · ' : 'SARSINTI SÖNÜYOR · ') + Ms : 'DEPREM BİTTİ · ' + q.obs + ' ENGEL KALDIRILIYOR');
    const bg = q.level === 2 ? C.stop : (q.level === 1 ? C.haz : '#8597AF');
    g.globalAlpha = q.level === 2 && !m.reduce ? 0.85 + 0.15 * Math.sin(t / 180) : 1;
    pill(g, 170, -6.5, txt, bg, '#0B0F1A', 6);
    g.globalAlpha = 1;
  }

  /* Rota: robotun bulunduğu yerden hedefe kesikli çizgi; hedefte iş bayrağı. Seçili robot kalın, diğerleri ince. */
  function routes(g, m) {
    m.robots.forEach(R => {
      if (!R.path || R.path.length < 2) return;
      const sel = m.selected === R.r;
      if (m.selected && !sel) return;
      g.strokeStyle = RCOL[R.r]; g.globalAlpha = sel ? 0.95 : 0.5; g.lineWidth = sel ? 1.6 : 0.9; g.setLineDash([3, 2.5]);
      g.beginPath();
      R.path.forEach((p, k) => { if (k === 0) g.moveTo(p[0], p[1]); else g.lineTo(p[0], p[1]); });
      g.stroke();
      g.setLineDash([]); g.globalAlpha = 1;
      const end = R.path[R.path.length - 1];
      if (R.flag) {
        g.fillStyle = RCOL[R.r]; g.beginPath(); g.arc(end[0], end[1], sel ? 2.4 : 1.8, 0, Math.PI * 2); g.fill();
        if (sel) pill(g, end[0], end[1] + (end[1] < 120 ? 26 : -26), R.flag, RCOL[R.r], '#0B0F1A', 5.4);
      }
    });
  }

  /* Araç: üstten görünüm, gidiş yönüne dönük; arka şerit robot renginde, önde sensör gözü; yüklüyse üstünde kutu. */
  function vehicle(g, R, t) {
    const col = RCOL[R.r];
    g.save();
    g.translate(R.x, R.y);
    if (R.selected) { g.strokeStyle = col; g.lineWidth = 1.4; g.globalAlpha = 0.9; g.beginPath(); g.arc(0, 0, 12.5, 0, Math.PI * 2); g.stroke(); g.globalAlpha = 1; }
    if (R.dwell > 0) {                                                  // istasyonda iş / YR rafa koyuyor: ilerleme halkası
      g.strokeStyle = R.yr ? C.yrWork : C.work; g.lineWidth = 1.6;
      g.beginPath(); g.arc(0, 0, 10.5, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * Math.min(1, R.dwell)); g.stroke();
    } else if (R.blocked) {                                             // önünde engel: sarı halka
      g.strokeStyle = C.blocked; g.lineWidth = 1.4; g.beginPath(); g.arc(0, 0, 10.5, 0, Math.PI * 2); g.stroke();
    } else if (R.hold) {
      g.strokeStyle = C.stop; g.lineWidth = 1.6; g.beginPath(); g.arc(0, 0, 10.5, 0, Math.PI * 2); g.stroke();
    } else if (R.wait) {
      g.strokeStyle = C.wait; g.globalAlpha = 0.55 + 0.35 * Math.sin(t / 220); g.lineWidth = 1; g.setLineDash([2, 2]);
      g.beginPath(); g.arc(0, 0, 10.5, 0, Math.PI * 2); g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
    }
    g.rotate(R.ang);
    const L = R.yr ? 13 : 15, W = R.yr ? 12 : 10;
    g.fillStyle = 'rgba(0,0,0,.45)'; rr(g, -L / 2 + 0.8, -W / 2 + 1.2, L, W, 2.6); g.fill();
    const grd = g.createLinearGradient(0, -W / 2, 0, W / 2);
    grd.addColorStop(0, R.yr ? '#D6CDB8' : C.body); grd.addColorStop(1, R.yr ? '#AFA58F' : C.body2);
    g.fillStyle = grd; rr(g, -L / 2, -W / 2, L, W, 2.6); g.fill();
    g.strokeStyle = C.line; g.lineWidth = 0.7; rr(g, -L / 2, -W / 2, L, W, 2.6); g.stroke();
    g.fillStyle = col; rr(g, -L / 2 + 0.8, -W / 2 + 1, 2.4, W - 2, 1); g.fill();            // arka: kimlik rengi
    g.fillStyle = '#1B2A3D'; rr(g, L / 2 - 3.6, -W / 2 + 1.8, 2.2, W - 3.6, 1); g.fill();     // ön sensör camı
    g.fillStyle = C.eye; g.beginPath(); g.arc(L / 2 - 2.5, 0, 0.8, 0, Math.PI * 2); g.fill();
    if (R.loaded) {
      g.fillStyle = C.box; rr(g, -3.6, -3.4, 6.6, 6.8, 1); g.fill();
      g.fillStyle = C.boxTop; g.fillRect(-3.1, -2.9, 5.6, 1.6);
      g.strokeStyle = C.boxTape; g.lineWidth = 0.7; seg(g, [-0.3, -3.4], [-0.3, 3.4]);
    } else if (R.yr) {
      g.strokeStyle = '#6B6352'; g.lineWidth = 0.7; for (let k = -1; k <= 1; k++) seg(g, [-3 + k * 2.2, -3.5], [-3 + k * 2.2, 3.5]);
      if (R.bin > 0) {                                                  // kaldırdığı kutular (rafa götürecek)
        g.fillStyle = C.box; rr(g, -4.6, -3.2, 5, 6.4, 0.8); g.fill();
        g.fillStyle = C.boxTop; g.fillRect(-4.2, -2.8, 4.2, 1.4);
      }
    } else {
      g.strokeStyle = '#8D9AAC'; g.lineWidth = 0.6; rr(g, -3.6, -3.4, 6.6, 6.8, 1); g.stroke();      // boş yük yatağı
    }
    g.restore();
    pill(g, R.x, R.y - 12.5, R.yr ? 'YR' + (R.r - 6) + (R.bin > 0 ? ' · ' + R.bin : '') : 'R' + R.r, col, '#0B0F1A', 5.6);
    if (R.hold) pill(g, R.x, R.y + 12.5, 'STOP', C.stop, '#0B0F1A', 4.8);
  }

  /* Kanvası kapsayıcı genişliğine göre boyutlar ve modeli çizer. */
  function draw(cv, m, t) {
    const W = Math.max(300, cv.clientWidth || 600);
    const H = Math.round(W * LH / LW);
    const dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
      cv.style.height = H + 'px';
    }
    const g = cv.getContext('2d');
    const k = W / LW * dpr;
    g.setTransform(k, 0, 0, k, OX * k, OY * k);
    ground(g);
    roads(g, m);
    reservations(g, m);
    racks(g, m, t);
    nodes(g, m);
    obstacles(g, m, t);
    routes(g, m);
    m.robots.forEach(R => { if (!R.selected) vehicle(g, R, t); });
    m.robots.forEach(R => { if (R.selected) vehicle(g, R, t); });   // seçili en üstte
    banner(g, m, t);
  }

  /* Kanvas noktasından (CSS px) en yakın robot (seçim için); yoksa 0. */
  function pick(cv, m, px, py) {
    const W = cv.clientWidth, k = W / LW;
    const x = px / k - OX, y = py / k - OY;
    let best = 0, bd = 14 * 14;
    m.robots.forEach(R => { const d = (R.x - x) * (R.x - x) + (R.y - y) * (R.y - y); if (d < bd) { bd = d; best = R.r; } });
    return best;
  }

  return { draw, pick, RCOL, LW, LH };
})();
