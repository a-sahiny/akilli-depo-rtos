/* ===================== 7 · Kart Ekranı: LCD ile piksel piksel aynı ayna (10_Ekran 6) =====================
   Çekirdek (KART): App/Display/gfx_ops.c ve scene.c'nin satır satır karşılığı; aynı sahne aynı RGB565 baytlarını verir
   (HT-SC-02, tests/host/test_scene_js.js). Arayüz: simülasyondan SCENE_R/S + panel çerçevesi kurar, kendi kanvasına
   çizer ve Web Serial ile karta gönderir (bring-up demo: 0x0D/0x0E/0x0F). Node'da yalnız çekirdek yüklenir. */
const KART = (function (G) {
  const W = G.W;
  const H = G.H;
  const OPS_MAX = 1536;
  const FILL = 1;
  const COPY = 2;
  const MASK = 3;
  const C = G.C;
  const GM = G.G;
  const HB = GM.hb;
  const LO = GM.lo;
  const NNODES = G.nodes.length;
  const NEDGES = G.edges.length;
  const NRACKS = G.racks.length;
  const NRES = NNODES + 3 * 14;
  const R_LEN = 86;                                  // 83 + raf stoğu 2 + YR kutusu 1 (06.12.2026)
  const S_MAX_N = 32;
  const P_HDR = 23;
  const TICKER_MAX = 60;
  const SEIS_N = 128;
  const PROG_MAX = 250;
  const RF_LOADED = 0x01;
  const RF_WAIT = 0x02;
  const RF_UNKNOWN = 0x04;
  const RF_STOPPED = 0x08;
  const RF_ABSENT = 0x20;                       // filoda yok (app_config.h APP_CARRIERS): çizilmez
  const RF_CARRIED = 0x40;                      // kurtarıcının platformunda (K-24): ayrı çizilmez
  const RACK_TOP = 14;
  const RACK_ROWH = 21;
  const RACK_CW = 23;
  const BOX_W = 19;
  const BOX_H = 16;
  const LANE_H = 47;
  const LANE_V = 64;
  const ST_BLOCKED = 19;
  const ST_WORK = 0x1614;
  const OV_IMU_LOST = 0x04;
  const OV_LINK_DEGRADED = 0x10;
  const OV_STALL = 0x20;
  const MAP_OY = G.MAP[1];
  const FONT_GLYPH = 6 * 13;
  const BIG_GLYPH = 12 * 26;
  const TOP_Y = 4;
  const PX = 344;
  const PR = 476;
  const PITCH = 11;
  const SYS_Y = 25;
  const BIG_Y = 60;
  const SEIS_X = 346;
  const SEIS_Y = 84;
  const SEIS_H = 36;
  const SEIS_MID = 101;
  const SEIS_AMP = 17;
  const ROW0 = 123;
  const QLBL_Y = 214;
  const QBAR_X = 386;
  const QBAR_W = 90;
  const node = n => ({ x: G.nodes[n][0], y: G.nodes[n][1], type: G.nodes[n][2], name: G.nodes[n][3], label: G.nodes[n][4] });
  const NODES = G.nodes.map((_, i) => node(i));
  const EDGES = G.edges.map(e => ({ a: e[0], b: e[1], narrow: e[2], corr: e[3], ux: e[4], uy: e[5], len: e[6], ll: e[7] }));
  const RACKS = G.racks.map(r => ({ x0: r[0], y0: r[1], x1: r[2], y1: r[3], name: r[4] }));
  const div = (a, b) => Math.floor(a / b);           // C'deki bölmeler hep negatif olmayan sayılarla
  const ATLAS = (function () {
    const bin = (typeof atob === 'function') ? atob(G.atlas_b64) : Buffer.from(G.atlas_b64, 'base64').toString('binary');
    const a = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) { a[i] = bin.charCodeAt(i); }
    return a;
  })();
  const FONT_IX = new Map(G.font_cp.map((cp, i) => [cp, i]));
  const BIG_IX = new Map(G.big_cp.map((cp, i) => [cp, i]));
  const enc = new TextEncoder();
  const T_SLOT = [3, 4];

  /* ---------- işlem listesi (gfx_ops.c) ---------- */
  function newList() {
    return { op: [], n: 0, dropped: 0, cx0: 0, cy0: 0, cx1: W, cy1: H };
  }
  function reset(l) { l.op.length = 0; l.n = 0; l.dropped = 0; clip(l, 0, 0, W, H); }
  function clip(l, x, y, w, h) {
    l.cx0 = Math.max(x, 0); l.cy0 = Math.max(y, 0); l.cx1 = Math.min(x + w, W); l.cy1 = Math.min(y + h, H);
  }
  function clipRect(l, x, y, w, h) {
    const x0 = Math.max(x, l.cx0);
    const y0 = Math.max(y, l.cy0);
    const x1 = Math.min(x + w, l.cx1);
    const y1 = Math.min(y + h, l.cy1);
    if (x1 <= x0 || y1 <= y0) { return null; }
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0, dx: x0 - x, dy: y0 - y };
  }
  function push(l, o) {
    if (l.n >= OPS_MAX) { l.dropped++; return; }
    l.op.push(o); l.n++;
  }
  function fill(l, x, y, w, h, color) {
    const r = clipRect(l, x, y, w, h);
    if (!r) { return; }
    push(l, { kind: FILL, color: color, x: r.x, y: r.y, w: r.w, h: r.h, src: 0, stride: 0 });
  }
  function copy(l, x, y, sx, sy, w, h) {
    const r = clipRect(l, x, y, w, h);
    if (!r) { return; }
    sx += r.dx; sy += r.dy;
    if (sx < 0 || sy < 0 || sx + r.w > W || sy + r.h > H) { return; }
    push(l, { kind: COPY, color: 0, x: r.x, y: r.y, w: r.w, h: r.h, src: sy * W + sx, stride: W });
  }
  function mask(l, off, mw, mh, x, y, color) {
    const r = clipRect(l, x, y, mw, mh);
    if (!r) { return; }
    push(l, { kind: MASK, color: color, x: r.x, y: r.y, w: r.w, h: r.h, src: off + r.dy * mw + r.dx, stride: mw });
  }
  /* Yazılım yürütücüsü: kartın DMA2D + CPU yürütücüsüyle aynı anlam. */
  function run(l, dst, bg) {
    for (let i = 0; i < l.n; i++) {
      const o = l.op[i];
      for (let r = 0; r < o.h; r++) {
        const row = (o.y + r) * W + o.x;
        for (let c = 0; c < o.w; c++) {
          if (o.kind === FILL) { dst[row + c] = o.color; }
          else if (o.kind === COPY) { dst[row + c] = bg[o.src + r * o.stride + c]; }
          else if (ATLAS[o.src + r * o.stride + c] !== 0) { dst[row + c] = o.color; }
        }
      }
    }
  }

  /* ---------- yazı ---------- */
  function utf8Next(b, len, st) {
    const c = b[st.i];
    if (c < 0x80) { st.i += 1; return c; }
    if ((c & 0xE0) === 0xC0 && st.i + 1 < len) { const cp = ((c & 0x1F) << 6) | (b[st.i + 1] & 0x3F); st.i += 2; return cp; }
    if ((c & 0xF0) === 0xE0 && st.i + 2 < len) { const cp = ((c & 0x0F) << 12) | ((b[st.i + 1] & 0x3F) << 6) | (b[st.i + 2] & 0x3F); st.i += 3; return cp; }
    st.i += 1;
    return 0x3F;
  }
  const bytesOf = s => (typeof s === 'string' ? enc.encode(s) : s);
  function textLen(b, len, l, x, y, color) {
    const st = { i: 0 };
    let cx = x;
    while (st.i < len) {
      const cp = utf8Next(b, len, st);
      if (cp !== 0x20) {
        let g = FONT_IX.has(cp) ? FONT_IX.get(cp) : -1;
        if (g < 0) { g = FONT_IX.get(0x3F); }
        mask(l, G.font_off + g * FONT_GLYPH, 6, 13, cx, y, color);
      }
      cx += 6;
    }
    return cx - x;
  }
  function text(l, x, y, s, color) { const b = bytesOf(s); return textLen(b, b.length, l, x, y, color); }
  function textW(b, len) { const st = { i: 0 }; let n = 0; while (st.i < len) { utf8Next(b, len, st); n++; } return n * 6; }
  function textRight(l, xr, y, s, color) { const b = bytesOf(s); textLen(b, b.length, l, xr - textW(b, b.length), y, color); }
  function bigText(l, x, y, s, color) {
    const b = bytesOf(s);
    const st = { i: 0 };
    let cx = x;
    while (st.i < b.length) {
      const cp = utf8Next(b, b.length, st);
      const g = BIG_IX.has(cp) ? BIG_IX.get(cp) : -1;
      if (cp !== 0x20 && g >= 0) { mask(l, G.big_off + g * BIG_GLYPH, 12, 26, cx, y, color); }
      cx += 12;
    }
  }
  function frame(l, x, y, w, h, t, color) {
    fill(l, x, y, w, t, color);
    fill(l, x, y + h - t, w, t, color);
    fill(l, x, y + t, t, h - 2 * t, color);
    fill(l, x + w - t, y + t, t, h - 2 * t, color);
  }
  const isSlot = n => T_SLOT.includes(NODES[n].type);
  function axisFill(l, e, a0, a1, o0, o1, ox, oy, color) {
    const E = EDGES[e];
    const A = NODES[E.a];
    const lo = Math.min(a0, a1);
    const hi = Math.max(a0, a1);
    if (E.uy === 0) { fill(l, lo + ox, A.y + o0 + oy, hi - lo + 1, o1 - o0 + 1, color); }
    else { fill(l, A.x + o0 + ox, lo + oy, o1 - o0 + 1, hi - lo + 1, color); }
  }
  function axisAt(e, s) { const E = EDGES[e]; const A = NODES[E.a]; return E.uy === 0 ? A.x + E.ux * s : A.y + E.uy * s; }
  function axisDash(l, e, a0, a1, o0, o1, ox, oy, color) {
    const lo = Math.min(a0, a1);
    const hi = Math.max(a0, a1);
    const E = EDGES[e];
    for (let p = lo; p <= hi; p += 6) {
      const q = p + 2 < hi ? p + 2 : hi;
      if (E.uy === 0) { fill(l, p + ox, NODES[E.a].y + o0 + oy, q - p + 1, o1 - o0 + 1, color); }
      else { fill(l, NODES[E.a].x + o0 + ox, p + oy, o1 - o0 + 1, q - p + 1, color); }
    }
  }

  /* Araç yerel dikdörtgeni -> ekran: u ileri, v sağa (uçlar dahil); h 0 doğu, 1 güney, 2 batı, 3 kuzey. */
  const HX = [1, 0, -1, 0];
  const HY = [0, 1, 0, -1];
  function vrect(l, x, y, h, u0, u1, v0, v1, color) {
    const hx = HX[h];
    const hy = HY[h];
    const xa = x + u0 * hx - v0 * hy;
    const ya = y + u0 * hy + v0 * hx;
    const xb = x + u1 * hx - v1 * hy;
    const yb = y + u1 * hy + v1 * hx;
    const x0 = Math.min(xa, xb);
    const y0 = Math.min(ya, yb);
    fill(l, x0, y0, Math.max(xa, xb) - x0 + 1, Math.max(ya, yb) - y0 + 1, color);
  }
  function textV(l, x, y, str, color) { for (let i = 0; i < str.length; i++) { text(l, x, y + 10 * i, str[i], color); } }
  function rackBox(i, k) { const r = RACKS[i]; return [r.x0 + 9 + RACK_CW * (k % 4), r.y0 + RACK_TOP + 1 + RACK_ROWH * div(k, 4)]; }
  const dirOf = (ux, uy) => (ux > 0 ? 0 : (uy > 0 ? 1 : (ux < 0 ? 2 : 3)));
  /* Araç yönü (alıcı durumu), scene.c heading_update ile aynı. */
  function headingUpdate(s, i) {
    const r = s.robot[i];
    const loc = r.loc;
    if (loc >= NNODES) {
      const e = div(loc - 21, 3);
      const k = (loc - 21) % 3;
      const E = EDGES[e];
      const fw = dirOf(E.ux, E.uy);
      const bk = dirOf(-E.ux, -E.uy);
      if (E.narrow) { s.hd[i] = r.toward === E.b ? fw : bk; }
      else if (k === 2) { s.hd[i] = s.hd[i] === bk ? bk : fw; }
      else { s.hd[i] = k === 1 ? bk : fw; }
    } else if (isSlot(loc)) {
      for (let e = 14; e < NEDGES; e++) {
        const E = EDGES[e];
        if (E.b !== loc) { continue; }
        const inn = dirOf(E.ux, E.uy);
        const out = dirOf(-E.ux, -E.uy);
        if (s.hd_loc[i] !== loc) { s.hd[i] = s.hd_loc[i] === E.a ? inn : out; }
        else if (r.progress > s.hd_prog[i]) { s.hd[i] = inn; }
        else if (r.progress < s.hd_prog[i]) { s.hd[i] = out; }
      }
    } else if (s.hd_loc[i] === 0xFF) {
      s.hd[i] = 0;
    }
    s.hd_loc[i] = loc;
    s.hd_prog[i] = r.progress;
  }

  /* ---------- sahne verisi (scene.c) ---------- */
  function newScene() {
    const s = {
      seq: 0, mode: 0, quake: 0, m10: 0, shake_px: 0, seis_seq: 0, seis_val: 0,
      robot: [], obs_count: 0, obs: [], overlay: 0, s_seq: 0, res: new Uint8Array(NRES),
      p_seq: 0, session: 0, t_ds: 0, jobs_pending: 0, jobs_done: 0, deadlocks: 0,
      q_level: [0, 0, 0], q_cap: [0, 0, 0], q_hwm: [0, 0, 0], ticker_len: 0, ticker: new Uint8Array(TICKER_MAX),
      seis: new Uint8Array(SEIS_N), seis_last: 0, seis_valid: 0,
      stock: [0, 0, 0, 0], yr_bin: [0, 0], hd: new Uint8Array(8), hd_loc: new Uint8Array(8), hd_prog: new Uint8Array(8),
    };
    for (let i = 0; i < 8; i++) { s.robot.push({ loc: 0, progress: 0, toward: 0, state: 0, job_low: 0, flags: 0 }); }
    for (let i = 0; i < 8; i++) { s.obs.push({ edge: 0, kind_rack: 0, pos: 0 }); }
    return s;
  }
  function sceneDefault() {
    const s = newScene();
    s.mode = 7;
    for (let i = 0; i < 8; i++) {
      const r = s.robot[i];
      r.loc = i < 6 ? 13 + i : 19 + i - 6;
      r.progress = PROG_MAX;
      r.toward = r.loc;
      r.state = i < 6 ? 0 : 7;
      r.flags = i >= G.carriers && i < 6 ? RF_ABSENT : 0;   // R5, R6 filoda yok
    }
    const m = enc.encode('PC BAĞLI DEĞİL: STATİK GÖRÜNÜM');
    s.ticker.set(m);
    s.ticker_len = m.length;
    s.q_cap = [16, 24, 32];
    s.stock = [8, 8, 8, 8];
    s.hd_loc.fill(0xFF);
    for (let i = 0; i < 8; i++) { headingUpdate(s, i); }
    return s;
  }
  const g16 = (p, o) => (p[o] << 8) | p[o + 1];
  const g32 = (p, o) => ((p[o] << 24) >>> 0) + (p[o + 1] << 16) + (p[o + 2] << 8) + p[o + 3];
  function seisPush(s, v) { s.seis.copyWithin(0, 1); s.seis[SEIS_N - 1] = v; }
  function decodeR(s, p, len) {
    if (len !== R_LEN || p[2] >= G.modes.length || p[5] > 6 || p[57] > 8) { return 0; }
    for (let i = 83; i <= 85; i++) { if ((p[i] >> 4) > 8 || (p[i] & 15) > 8) { return 0; } }
    for (let i = 0; i < 8; i++) {
      const o = 9 + 6 * i;
      if (p[o] >= NRES || p[o + 1] > PROG_MAX || p[o + 2] >= NNODES || p[o + 3] >= G.states.length) { return 0; }
    }
    for (let i = 0; i < p[57]; i++) {
      const o = 58 + 3 * i;
      if (p[o] >= 14 || (p[o + 1] & 0x7F) >= NRACKS) { return 0; }
    }
    s.seq = g16(p, 0); s.mode = p[2]; s.quake = p[3]; s.m10 = p[4]; s.shake_px = p[5];
    s.seis_seq = g16(p, 6); s.seis_val = p[8];
    for (let i = 0; i < 8; i++) {
      const o = 9 + 6 * i;
      const r = s.robot[i];
      r.loc = p[o]; r.progress = p[o + 1]; r.toward = p[o + 2]; r.state = p[o + 3]; r.job_low = p[o + 4]; r.flags = p[o + 5];
    }
    s.obs_count = p[57];
    for (let i = 0; i < 8; i++) { s.obs[i] = { edge: 0, kind_rack: 0, pos: 0 }; }
    for (let i = 0; i < s.obs_count; i++) { s.obs[i] = { edge: p[58 + 3 * i], kind_rack: p[59 + 3 * i], pos: p[60 + 3 * i] }; }
    s.overlay = p[82];
    s.stock = [p[83] >> 4, p[83] & 15, p[84] >> 4, p[84] & 15];
    s.yr_bin = [p[85] >> 4, p[85] & 15];
    for (let i = 0; i < 8; i++) { headingUpdate(s, i); }
    if (!s.seis_valid) { seisPush(s, s.seis_val); s.seis_valid = 1; }
    else {
      const gap = (s.seis_seq - s.seis_last) & 0xFFFF;
      if (gap > SEIS_N) { s.seis.fill(0); seisPush(s, s.seis_val); }
      else if (gap > 0) { for (let k = 1; k < gap; k++) { seisPush(s, 0); } seisPush(s, s.seis_val); }
    }
    s.seis_last = s.seis_seq;
    return 1;
  }
  function decodeS(s, p, len) {
    if (len < 3 || p[2] > S_MAX_N || len !== 3 + 2 * p[2]) { return 0; }
    for (let i = 0; i < p[2]; i++) {
      const id = p[3 + 2 * i];
      const st = p[4 + 2 * i];
      if (id >= NRES || ((st & 3) === 0 && (st & 0x80) === 0) || ((st >> 2) & 15) > 8 || (st & 0x40) !== 0) { return 0; }
    }
    s.s_seq = g16(p, 0);
    s.res.fill(0);
    for (let i = 0; i < p[2]; i++) { s.res[p[3 + 2 * i]] = p[4 + 2 * i]; }
    return 1;
  }
  function decodeP(s, p, len) {
    if (len < P_HDR || p[22] > TICKER_MAX || len !== P_HDR + p[22]) { return 0; }
    s.p_seq = g16(p, 0); s.session = g16(p, 2); s.t_ds = g32(p, 4); s.jobs_pending = p[8];
    s.jobs_done = g16(p, 9); s.deadlocks = g16(p, 11);
    for (let q = 0; q < 3; q++) { s.q_level[q] = p[13 + q]; s.q_cap[q] = p[16 + q]; s.q_hwm[q] = p[19 + q]; }
    s.ticker_len = p[22];
    s.ticker.set(p.subarray(23, 23 + p[22]));
    return 1;
  }
  function p16(o, i, v) { o[i] = (v >> 8) & 255; o[i + 1] = v & 255; }
  function encodeR(s) {
    const o = new Uint8Array(R_LEN);
    p16(o, 0, s.seq); o[2] = s.mode; o[3] = s.quake; o[4] = s.m10; o[5] = s.shake_px; p16(o, 6, s.seis_seq); o[8] = s.seis_val;
    for (let i = 0; i < 8; i++) {
      const r = s.robot[i];
      const b = 9 + 6 * i;
      o[b] = r.loc; o[b + 1] = r.progress; o[b + 2] = r.toward; o[b + 3] = r.state; o[b + 4] = r.job_low; o[b + 5] = r.flags;
    }
    o[57] = s.obs_count;
    for (let i = 0; i < s.obs_count; i++) { o[58 + 3 * i] = s.obs[i].edge; o[59 + 3 * i] = s.obs[i].kind_rack; o[60 + 3 * i] = s.obs[i].pos; }
    o[82] = s.overlay;
    o[83] = (s.stock[0] << 4) | s.stock[1];
    o[84] = (s.stock[2] << 4) | s.stock[3];
    o[85] = (s.yr_bin[0] << 4) | s.yr_bin[1];
    return o;
  }
  function encodeS(s) {
    const ids = [];
    for (let i = 0; i < NRES && ids.length < S_MAX_N; i++) { if (s.res[i]) { ids.push(i); } }
    const o = new Uint8Array(3 + 2 * ids.length);
    p16(o, 0, s.seq); o[2] = ids.length;
    ids.forEach((id, k) => { o[3 + 2 * k] = id; o[4 + 2 * k] = s.res[id]; });
    return o;
  }
  function encodeP(s) {
    const o = new Uint8Array(P_HDR + s.ticker_len);
    p16(o, 0, s.seq); p16(o, 2, s.session);
    o[4] = (s.t_ds >>> 24) & 255; o[5] = (s.t_ds >>> 16) & 255; o[6] = (s.t_ds >>> 8) & 255; o[7] = s.t_ds & 255;
    o[8] = s.jobs_pending; p16(o, 9, s.jobs_done); p16(o, 11, s.deadlocks);
    for (let q = 0; q < 3; q++) { o[13 + q] = s.q_level[q]; o[16 + q] = s.q_cap[q]; o[19 + q] = s.q_hwm[q]; }
    o[22] = s.ticker_len;
    o.set(s.ticker.subarray(0, s.ticker_len), 23);
    return o;
  }

  /* ---------- konumlar ---------- */
  function robotXY(s, i) {
    const r = s.robot[i];
    const loc = r.loc;
    if (loc < NNODES) {
      let x = NODES[loc].x;
      let y = NODES[loc].y;
      if (isSlot(loc) && r.progress < PROG_MAX) {
        for (let e = 14; e < NEDGES; e++) {
          if (EDGES[e].b === loc) {
            const E = EDGES[e];
            const sd = HB + div(E.ll * r.progress, PROG_MAX);
            x = NODES[E.a].x + E.ux * sd;
            y = NODES[E.a].y + E.uy * sd;
          }
        }
      }
      return [x, y];
    }
    const e = div(loc - 21, 3);
    const k = (loc - 21) % 3;
    const E = EDGES[e];
    let d;
    let off;
    if (E.narrow) { d = r.toward === E.b ? 0 : 1; off = 0; } else { d = k === 1 ? 1 : 0; off = k === 2 ? 0 : LO; }
    const c = HB + div(E.ll * r.progress, PROG_MAX);
    const rx = -E.uy;
    const ry = E.ux;
    if (d === 0) { return [NODES[E.a].x + c * E.ux + off * rx, NODES[E.a].y + c * E.uy + off * ry]; }
    return [NODES[E.b].x - c * E.ux - off * rx, NODES[E.b].y - c * E.uy - off * ry];
  }
  function shakeOf(seq, px) {
    if (px === 0) { return [0, 0]; }
    let v = (seq * 40503 + 12345) & 0xFFFF;
    v ^= v >> 7;
    v ^= (v << 9) & 0xFFFF;
    v ^= v >> 13;
    const span = 2 * px + 1;
    return [(v % span) - px, ((v >> 8) % span) - px];
  }

  /* ---------- statik arka plan ---------- */
  function buildBg(l) {
    reset(l);
    fill(l, 0, 0, W, H, C.SURFACE);
    fill(l, 0, 0, W, 22, C.PLANE);
    text(l, 4, TOP_Y, 'AKILLI DEPO', C.TEXT);
    clip(l, G.MAP[0], G.MAP[1], G.MAP[2], G.MAP[3]);
    fill(l, G.MAP[0], G.MAP[1], G.MAP[2], G.MAP[3], C.SAHA);
    for (let x = 10; x < G.MAP[2]; x += 20) { fill(l, G.MAP[0] + x, G.MAP[1], 1, G.MAP[3], C.MAP_GRID); }
    for (let y = 10; y < G.MAP[3]; y += 20) { fill(l, G.MAP[0], G.MAP[1] + y, G.MAP[2], 1, C.MAP_GRID); }
    RACKS.forEach((r, i) => {
      const y0 = r.y0 + MAP_OY;
      fill(l, r.x0, y0, r.x1 - r.x0, r.y1 - r.y0, C.RACK);
      frame(l, r.x0, y0, r.x1 - r.x0, r.y1 - r.y0, 1, C.SHELF_LINE);
      text(l, r.x0 + 4, y0 + 1, r.name, C.RACK_TEXT);
      for (let row = 0; row < 2; row++) { fill(l, r.x0 + 4, y0 + RACK_TOP + RACK_ROWH * row + RACK_ROWH - 1, r.x1 - r.x0 - 8, 1, C.SHELF_BAR); }
      for (let k = 0; k < 8; k++) {
        const [bx, by0] = rackBox(i, k);
        const by = by0 + MAP_OY;
        fill(l, bx, by, BOX_W, BOX_H, C.BOX);
        fill(l, bx + 1, by + 1, BOX_W - 2, 2, C.BOX_TOP);
        fill(l, bx + div(BOX_W, 2), by, 1, BOX_H, C.BOX_TAPE);
      }
    });
    for (let e = 0; e < NEDGES; e++) {
      const E = EDGES[e];
      const A = NODES[E.a];
      const a0 = axisAt(e, 0);
      const a1 = axisAt(e, E.len);
      if (!E.corr) { axisFill(l, e, axisAt(e, HB), a1, -GM.spur_half, GM.spur_half, 0, MAP_OY, C.CORRIDOR); continue; }
      const horiz = E.uy === 0;
      const sx = horiz ? A.x + HB : A.x;
      const sy = (horiz ? A.y : A.y + HB) + MAP_OY;
      if (E.narrow) {
        axisFill(l, e, a0, a1, -6, 6, 0, MAP_OY, C.NARROW);
        mask(l, G.spr.DASH_V64[0], 1, LANE_V, sx - 6, sy, C.HAZ);
        mask(l, G.spr.DASH_V64[0], 1, LANE_V, sx + 6, sy, C.HAZ);
        mask(l, G.spr.DOT_V64[0], 1, LANE_V, sx, sy, C.SAFE_LINE);
        continue;
      }
      axisFill(l, e, a0, a1, -GM.corr_half, GM.corr_half - 1, 0, MAP_OY, C.CORRIDOR);
      if (horiz) {
        mask(l, G.spr.DASH_H47[0], LANE_H, 1, sx, sy - LO, C.SAFE_LINE);
        mask(l, G.spr.DASH_H47[0], LANE_H, 1, sx, sy + LO, C.SAFE_LINE);
        mask(l, G.spr.DOT_H47[0], LANE_H, 1, sx, sy, C.SAFE);
        mask(l, G.spr.ARR_E[0], 5, 5, sx + div(LANE_H, 2) - 2, sy + LO - 2, C.ARROW);
        mask(l, G.spr.ARR_W[0], 5, 5, sx + div(LANE_H, 2) - 2, sy - LO - 2, C.ARROW);
      } else {
        mask(l, G.spr.DASH_V64[0], 1, LANE_V, sx - LO, sy, C.SAFE_LINE);
        mask(l, G.spr.DASH_V64[0], 1, LANE_V, sx + LO, sy, C.SAFE_LINE);
        mask(l, G.spr.DOT_V64[0], 1, LANE_V, sx, sy, C.SAFE);
        mask(l, G.spr.ARR_S[0], 5, 5, sx - LO - 2, sy + div(LANE_V, 2) - 2, C.ARROW);
        mask(l, G.spr.ARR_N[0], 5, 5, sx + LO - 2, sy + div(LANE_V, 2) - 2, C.ARROW);
      }
    }
    for (let n = 0; n < NNODES; n++) {
      const N = NODES[n];
      const x = N.x;
      const y = N.y + MAP_OY;
      if (N.type === 3) {
        fill(l, x - 8, y - 8, 16, 16, C.CORRIDOR);
        mask(l, G.spr.PARK16[0], 16, 16, x - 8, y - 8, C.PARK);
      } else if (N.type === 4) {
        fill(l, x - 9, y - 9, 18, 18, C.CORRIDOR);
        frame(l, x - 9, y - 9, 18, 18, 1, C.BASE);
      } else if (N.type === 0 || N.type === 2) {
        fill(l, x - 13, y - 13, 26, 26, C.ZONE_BG);
        frame(l, x - 13, y - 13, 26, 26, 1, C.ZONE);
        for (let k = -1; k <= 1; k++) { fill(l, x + 3 * k, y - 11, 1, 4, C.ZONE); }
        const b = bytesOf((N.type === 0 ? 'YÜKLEME ' : 'TESLİM ') + N.label);
        const tw = textW(b, b.length);
        const ly = N.y < 100 ? y - 21 : y + 21;
        fill(l, x - div(tw, 2) - 3, ly - 6, tw + 6, 13, C.SURFACE);
        frame(l, x - div(tw, 2) - 3, ly - 6, tw + 6, 13, 1, C.ZONE);
        textLen(b, b.length, l, x - div(tw, 2), ly - 7, C.ZONE);
      } else {
        fill(l, x - HB, y - HB, 2 * HB, 2 * HB, C.CORRIDOR);
      }
    }
    textV(l, 168, 63 + MAP_OY, 'Z1', C.HAZ);
    textV(l, 168, 145 + MAP_OY, 'Z2', C.HAZ);
    text(l, 4, 127 + MAP_OY, 'YR1', C.BASE);
    text(l, 318, 127 + MAP_OY, 'YR2', C.BASE);
    clip(l, 0, 0, W, H);
    fill(l, 340, 22, 140, 232, C.PLANE);
    fill(l, 340, 22, 1, 232, C.GRID);
    fill(l, 340, 22, 140, 1, C.GRID);
    fill(l, 340, 59, 140, 1, C.GRID);
    fill(l, 340, 122, 140, 1, C.GRID);
    fill(l, 340, 212, 140, 1, C.GRID);
    fill(l, SEIS_X, SEIS_Y, SEIS_N, SEIS_H, C.SEIS_BG);
    fill(l, SEIS_X, SEIS_MID, SEIS_N, 1, C.GRID);
    for (let q = 0; q < 3; q++) {
      text(l, PX, QLBL_Y + PITCH * q, G.queues[q], C.DIM);
      fill(l, QBAR_X, QLBL_Y + PITCH * q + 4, QBAR_W, 5, C.SEIS_BG);
    }
    fill(l, 0, 254, W, 18, C.PLANE);
  }

  /* ---------- dinamik sahne ---------- */
  const resColor = st => ((st & 3) === 3 ? C.WARN : G.robot_col[(st >> 2) & 15]);
  function lanes(s, l, ox, oy) {
    for (let e = 0; e < 14; e++) {
      const E = EDGES[e];
      if ((s.res[21 + 3 * e] & 0x80) === 0) { continue; }
      const a0 = axisAt(e, 0);
      const a1 = axisAt(e, E.len);
      if (E.narrow) { axisDash(l, e, a0, a1, -6, -5, ox, oy, C.CRIT); axisDash(l, e, a0, a1, 5, 6, ox, oy, C.CRIT); }
      else { axisDash(l, e, a0, a1, -9, -8, ox, oy, C.CRIT); axisDash(l, e, a0, a1, 7, 8, ox, oy, C.CRIT); }
    }
    for (let e = 0; e < 14; e++) {
      const E = EDGES[e];
      const b0 = axisAt(e, HB);
      const b1 = axisAt(e, E.len - HB - 1);
      for (let k = 0; k < 3; k++) {
        const st = s.res[21 + 3 * e + k];
        if ((st & 3) === 0 || (E.narrow && k !== 0)) { continue; }
        const side = E.uy === 0 ? E.ux : -E.uy;
        let o = 0;
        if (!E.narrow && k !== 2) { o = k === 0 ? LO * side : -LO * side; }
        const t = (st & 3) === 1 ? 0 : 1;
        axisFill(l, e, b0, b1, o - t, o + t, ox, oy, resColor(st));
      }
    }
    for (let n = 0; n < NNODES; n++) {
      const st = s.res[n];
      if (st === 0) { continue; }
      let c = C.CRIT;
      let t = 1;
      if ((st & 3) !== 0) { c = resColor(st); t = (st & 3) === 1 ? 1 : 2; }
      const N = NODES[n];
      const sh = GM.slot_half;
      if (isSlot(n)) { frame(l, N.x - sh + 1 + ox, N.y - sh + 1 + oy, 2 * sh - 1, 2 * sh - 1, t, c); }
      else { frame(l, N.x - HB + 1 + ox, N.y - HB + 1 + oy, 2 * HB - 2, 2 * HB - 2, t, c); }
    }
  }
  function zoneClosed(s, l, ox, oy) {
    for (let z = 0; z < 2; z++) {
      if ((s.res[21 + 3 * (12 + z)] & 0x80) === 0) { continue; }
      const y0 = z === 0 ? 43 : 125;
      fill(l, 165 + ox, y0 + oy, 11, LANE_V, C.NARROW);
      textV(l, 168 + ox, y0 + oy, 'KAPALI', C.CRIT);
    }
  }
  function racksDyn(s, l, ox, oy) {
    RACKS.forEach((r, i) => {
      const st = s.stock[i];
      for (let k = st; k < 8; k++) { const [bx, by] = rackBox(i, k); fill(l, bx + ox, by + oy, BOX_W, BOX_H, C.EMPTY); }
      textRight(l, r.x1 - 4 + ox, r.y0 + 1 + oy, st + '/8', st < 8 ? C.WARN : C.RACK_TEXT);
    });
  }
  const OBX = [-5, 0, -3];
  const OBY = [-5, -1, 2];
  function obstacles(s, l, ox, oy) {
    for (let i = 0; i < s.obs_count; i++) {
      const o = s.obs[i];
      const E = EDGES[o.edge];
      const d = div(E.len * o.pos + 127, 255);
      const px = NODES[E.a].x + E.ux * d + ox;
      const py = NODES[E.a].y + E.uy * d + oy;
      const damage = (o.kind_rack & 0x80) !== 0;
      if (damage) {
        fill(l, px - 7, py - 6, 14, 13, C.CRACK);
        mask(l, G.spr.CRACK[0], 14, 13, px - 7, py - 6, C.CRIT);
      } else {
        for (let k = 0; k < 3; k++) {
          fill(l, px + OBX[k], py + OBY[k], 5, 5, C.BOX);
          fill(l, px + OBX[k], py + OBY[k], 5, 1, C.BOX_TOP);
        }
      }
      mask(l, G.spr.RING21[0], 21, 21, px - 10, py - 10, damage ? C.CRIT : C.WARN);
    }
  }
  function robots(s, l, ox, oy) {
    for (let i = 0; i < 8; i++) {
      const r = s.robot[i];
      if ((r.flags & (RF_ABSENT | RF_CARRIED)) !== 0) { continue; }
      let [x, y] = robotXY(s, i);
      const top = y < 20;
      x += ox;
      y += oy;
      const unk = (r.flags & RF_UNKNOWN) !== 0;
      const yr = i >= 6;
      const h = s.hd[i];
      const horiz = (h & 1) === 0;
      const hw = horiz ? 7 : 5;
      const hh = horiz ? 5 : 7;
      const col = unk ? C.UNKNOWN : G.robot_col[i + 1];
      let ring = 0;
      let rt = 1;
      if (r.flags & RF_STOPPED) { ring = C.CRIT; rt = 2; }
      else if (r.state === ST_BLOCKED) { ring = C.WARN; }
      else if ((ST_WORK >> r.state) & 1) { ring = C.GOOD; }
      else if (r.flags & RF_WAIT) { ring = C.TEXT; }
      if (ring !== 0) { frame(l, x - hw - 2, y - hh - 2, 2 * hw + 4, 2 * hh + 4, rt, ring); }
      mask(l, horiz ? G.spr.VEH_H[0] : G.spr.VEH_V[0], 2 * hw, 2 * hh, x - hw, y - hh, unk ? C.UNKNOWN : (yr ? C.YR_BODY : C.BODY));
      vrect(l, x, y, h, -6, -5, -4, 3, col);
      vrect(l, x, y, h, 3, 4, -3, 2, C.WINDOW);
      vrect(l, x, y, h, 5, 5, -1, 0, C.EYE);
      if (yr) {
        for (let k = -3; k <= 1; k += 2) { vrect(l, x, y, h, k, k, -3, 3, C.YR_STRIPE); }
        if (s.yr_bin[i - 6] > 0) { vrect(l, x, y, h, -3, 1, -3, 2, C.BOX); vrect(l, x, y, h, -3, 1, -3, -3, C.BOX_TOP); }
      } else if (r.flags & RF_LOADED) {
        vrect(l, x, y, h, -3, 2, -3, 2, C.BOX);
        vrect(l, x, y, h, -3, 2, -3, -3, C.BOX_TOP);
        vrect(l, x, y, h, -1, -1, -3, 2, C.BOX_TAPE);
      }
      const ty = top ? y + 8 : y - 18;
      if (yr) {
        mask(l, G.spr.PILL15[0], 15, 11, x - 7, ty, col);
        text(l, x - 6, ty - 1, 'Y' + (unk ? '?' : String.fromCharCode(0x31 + i - 6)), C.PLANE);
      } else {
        mask(l, G.spr.PILL9[0], 9, 11, x - 4, ty, col);
        text(l, x - 3, ty - 1, unk ? '?' : String.fromCharCode(0x31 + i), C.PLANE);
      }
    }
  }
  const pad = (v, w) => String(v).padStart(w, '0');
  function topBand(s, l) {
    const mname = G.modes[s.mode];
    const mb = bytesOf(mname);
    fill(l, 74, 5, 50, 12, G.mode_col[s.mode]);
    text(l, 74 + div(50 - textW(mb, mb.length), 2), TOP_Y, mname, C.PLANE);
    text(l, 128, TOP_Y, 'S:' + (s.session === 0 ? '----' : s.session.toString(16).toUpperCase().padStart(4, '0')), C.DIM);
    const ds = s.t_ds;
    text(l, 168, TOP_Y, pad(div(ds, 600) % 100, 2) + ':' + pad(div(ds, 10) % 60, 2) + '.' + (ds % 10), C.TEXT);
    text(l, 216, TOP_Y, 'RX', C.DIM);
    mask(l, G.spr.DOT5[0], 5, 5, 229, 8, (s.seq & 1) !== 0 ? C.GOOD : C.AXIS);
    text(l, 237, TOP_Y, 'TX', C.DIM);
    mask(l, G.spr.DOT5[0], 5, 5, 250, 8, (s.seq & 1) === 0 ? C.GOOD : C.AXIS);
    text(l, 260, TOP_Y, 'DEMO', C.DIM);
    if (s.overlay & OV_STALL) { text(l, 290, TOP_Y, 'STALL', C.SERIOUS); }
    const lv = s.quake & 3;
    const b = 'L' + lv + ' M' + div(s.m10, 10) + '.' + (s.m10 % 10);
    if (lv > 0) {
      fill(l, 400, 4, 76, 14, lv >= 2 ? C.CRIT : C.WARN);
      const bb = bytesOf(b);
      text(l, 400 + div(76 - textW(bb, bb.length), 2), TOP_Y, b, C.PLANE);
    } else {
      textRight(l, 476, TOP_Y, b, C.DIM);
    }
  }
  function panel(s, l) {
    text(l, PX, SYS_Y, 'MOD ' + G.modes[s.mode], C.TEXT);
    text(l, PX, SYS_Y + PITCH, 'İŞ B' + s.jobs_pending + ' T' + s.jobs_done + ' DL' + s.deadlocks, C.DIM);
    const imuLost = (s.overlay & OV_IMU_LOST) !== 0;
    const linkBad = (s.overlay & OV_LINK_DEGRADED) !== 0;
    text(l, PX, SYS_Y + 2 * PITCH, (imuLost ? 'IMU YOK' : 'IMU OK') + (linkBad ? ' BAĞ ZAYIF' : ' BAĞ OK'), imuLost || linkBad ? C.WARN : C.DIM);
    const lv = s.quake & 3;
    bigText(l, PX, BIG_Y, 'M ' + div(s.m10, 10) + '.' + (s.m10 % 10), C.TEXT);
    fill(l, 412, 66, 22, 12, lv >= 2 ? C.CRIT : (lv === 1 ? C.WARN : C.AXIS));
    text(l, 417, 65, 'L' + lv, lv > 0 ? C.PLANE : C.TEXT);
    textRight(l, PR, 65, String(G.pga[s.m10 < G.pga.length ? s.m10 : G.pga.length - 1]), C.DIM);
    const sc = lv >= 2 ? C.CRIT : (lv === 1 ? C.WARN : C.R3);
    for (let i = 0; i < SEIS_N; i++) {
      const a = div(s.seis[i] * SEIS_AMP + 127, 255);
      if (a > 0) { fill(l, SEIS_X + i, SEIS_MID - a, 1, 2 * a + 1, sc); }
    }
    let row = 0;
    for (let i = 0; i < 8; i++) {
      const r = s.robot[i];
      if ((r.flags & RF_ABSENT) !== 0) { continue; }
      const y = ROW0 + PITCH * row;
      row++;
      const unk = (r.flags & RF_UNKNOWN) !== 0;
      const c = unk ? C.UNKNOWN : G.robot_col[i + 1];
      if (i >= 6) { fill(l, PX, y + 4, 5, 5, c); } else { mask(l, G.spr.DOT5[0], 5, 5, PX, y + 4, c); }
      const nm = i >= 6 ? 'YR' + (i - 5) : 'R' + (i + 1);
      text(l, PX + 7, y, nm + ' ' + (unk ? 'UNKNOWN' : G.states[r.state]), unk ? C.WARN : C.TEXT);
      if (r.job_low !== 0) { textRight(l, PR, y, 'J' + r.job_low, C.DIM); }
    }
    for (let q = 0; q < 3; q++) {
      const y = QLBL_Y + PITCH * q + 4;
      const cap = s.q_cap[q];
      if (cap === 0) { continue; }
      const lvl = s.q_level[q] > cap ? cap : s.q_level[q];
      const hw = s.q_hwm[q] > cap ? cap : s.q_hwm[q];
      const w = div(QBAR_W * lvl, cap);
      if (w > 0) { fill(l, QBAR_X, y, w, 5, C.BLUE); }
      const hx = div(QBAR_W * hw, cap);
      fill(l, QBAR_X + (hx > QBAR_W - 1 ? QBAR_W - 1 : hx), y - 1, 1, 7, C.TEXT);
    }
    textLen(s.ticker, s.ticker_len, l, 4, 256, C.TEXT);
  }
  function build(s, l) {
    reset(l);
    copy(l, 0, 0, 0, 0, W, H);
    const [dx, dy] = shakeOf(s.seq, s.shake_px);
    clip(l, G.MAP[0], G.MAP[1], G.MAP[2], G.MAP[3]);
    if (dx !== 0 || dy !== 0) {
      fill(l, G.MAP[0], G.MAP[1], G.MAP[2], G.MAP[3], C.PLANE);
      const sx = G.MAP[0] + (dx < 0 ? -dx : 0);
      const sy = G.MAP[1] + (dy < 0 ? -dy : 0);
      const w = G.MAP[2] - Math.abs(dx);
      const h = G.MAP[3] - Math.abs(dy);
      copy(l, sx + dx, sy + dy, sx, sy, w, h);
    }
    zoneClosed(s, l, dx, dy + MAP_OY);
    lanes(s, l, dx, dy + MAP_OY);
    racksDyn(s, l, dx, dy + MAP_OY);
    obstacles(s, l, dx, dy + MAP_OY);
    robots(s, l, dx, dy + MAP_OY);
    clip(l, 0, 0, W, H);
    topBand(s, l);
    panel(s, l);
  }

  /* Tek tampon çizici: BG bir kez, sonra her sahne. */
  function renderer() {
    const l = newList();
    const bg = new Uint16Array(W * H);
    const fb = new Uint16Array(W * H);
    buildBg(l);
    run(l, bg, bg);
    return {
      fb: fb,
      render(s) { build(s, l); fb.fill(0); run(l, fb, bg); return l.n; },
    };
  }

  return { W, H, NRES, NNODES, NODES, EDGES, HB, LO, PROG_MAX, TICKER_MAX, ATLAS, newScene, sceneDefault, decodeR, decodeS, decodeP,
    encodeR, encodeS, encodeP, buildBg, build, run, newList, renderer, robotXY };
})(typeof KART_GEN !== 'undefined' ? KART_GEN : require('./p6_kart_gen.js'));
if (typeof module !== 'undefined') { module.exports = KART; }

/* ---------- Sayfa: simülasyondan sahne, kanvas, Web Serial (yalnız tarayıcıda) ---------- */
if (typeof document !== 'undefined' && typeof DEPO !== 'undefined' && document.getElementById('kart')) {
  (function () {
    const G = KART_GEN;
    const cv = $('kart');
    const ctx = cv.getContext('2d');
    const img = ctx.createImageData(KART.W, KART.H);
    const R = KART.renderer();
    const rx = KART.sceneDefault();            // ayna da kart gibi alıcı sahnesine çözer
    const toward = new Array(9).fill(-1);
    const enc = new TextEncoder();
    let seq = 0;
    let port = null;
    let writer = null;
    let reader = null;
    let session = 0;
    let txSeq = 0;
    let sendChain = Promise.resolve();
    let lastHello = 0;
    let lastStats = 0;
    let rxCount = 0;

    function paint() {
      const fb = R.fb;
      const d = img.data;
      for (let i = 0; i < fb.length; i++) {
        const v = fb[i];
        const r = (v >> 11) & 31;
        const g = (v >> 5) & 63;
        const b = v & 31;
        d[4 * i] = (r << 3) | (r >> 2);
        d[4 * i + 1] = (g << 2) | (g >> 4);
        d[4 * i + 2] = (b << 3) | (b >> 2);
        d[4 * i + 3] = 255;
      }
      ctx.putImageData(img, 0, 0);
    }
    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

    /* Simülasyondaki sürekli konumu protokolün (kaynak, ilerleme, yön) alanlarına çevirir (geometrik). */
    function locate(i, r) {
      const p = DEPO.posOf(r);
      const px = p[0];
      const py = p[1];
      for (let n = 0; n < KART.NNODES; n++) {
        const N = KART.NODES[n];
        const h = (N.type === 3 || N.type === 4) ? G.G.slot_half : KART.HB;
        if (Math.abs(px - N.x) <= h && Math.abs(py - N.y) <= h) { return { loc: n, progress: 250, toward: n, safe: 0 }; }
      }
      let best = null;
      for (let e = 0; e < KART.EDGES.length; e++) {
        const E = KART.EDGES[e];
        const A = KART.NODES[E.a];
        const s = E.uy === 0 ? (px - A.x) * E.ux : (py - A.y) * E.uy;       // a'dan eksen boyunca
        const oR = E.uy === 0 ? (py - A.y) * E.ux : (px - A.x) * -E.uy;     // a->b'nin sağına dik ofset
        const half = e < 14 ? (E.narrow ? 5 : 9) : 4;
        if (s < 0 || s > E.len || Math.abs(oR) > half) { continue; }
        const dist = Math.abs(oR);
        if (best && best.dist <= dist) { continue; }
        if (e >= 14) {
          best = { dist: dist, loc: E.b, progress: clamp(Math.round((s - KART.HB) * 250 / E.ll), 0, 249), toward: E.b, safe: 0 };
          continue;
        }
        let k = 0;
        let tw;
        if (E.narrow) {
          let dir = 0;
          if (r.move) { const g = r.move.segs[r.move.i]; dir = E.uy === 0 ? (g.b[0] - g.a[0]) * E.ux : (g.b[1] - g.a[1]) * E.uy; }
          tw = dir > 0 ? E.b : (dir < 0 ? E.a : (toward[i] === E.a || toward[i] === E.b ? toward[i] : E.b));
        } else {
          k = oR >= 3 ? 0 : (oR <= -3 ? 1 : 2);
          tw = k === 1 ? E.a : E.b;
        }
        const d = E.narrow ? (tw === E.b ? 0 : 1) : (k === 1 ? 1 : 0);
        const c = d === 0 ? s - KART.HB : E.len - KART.HB - s;
        best = { dist: dist, loc: 21 + 3 * e + k, progress: clamp(Math.round(c * 250 / E.ll), 0, 250), toward: tw, safe: k === 2 ? 1 : 0 };
      }
      if (best) { return best; }
      let nn = 0;
      let nd = 1e9;
      KART.NODES.forEach((N, n) => { const dd = Math.hypot(px - N.x, py - N.y); if (dd < nd) { nd = dd; nn = n; } });
      return { loc: nn, progress: 250, toward: nn, safe: 0 };
    }
    const RS = { FREE: 0, RESERVED: 1, OCCUPIED: 2, UNCERTAIN: 3 };
    function utf8Cut(str, max) {
      let out = enc.encode(str);
      while (out.length > max) { str = str.slice(0, -1); out = enc.encode(str); }
      return out;
    }
    function sceneFromWorld(W) {
      const s = KART.newScene();
      s.seq = seq;
      s.mode = 3;                                   // READY
      s.quake = W.level & 3;
      s.m10 = clamp(Math.round(W.Mvis * 10), 0, 255);
      s.shake_px = clamp(Math.round((W.Mvis - 3.0) * 1.5), 0, 6);
      s.seis_seq = Math.floor(W.t / 0.05) & 0xFFFF;
      s.seis_val = clamp(Math.round(Math.abs(W.seis[W.seis.length - 1]) * 255), 0, 255);
      for (let i = 1; i <= 8; i++) {
        const r = W.robots[i];
        const L = locate(i, r);
        toward[i] = L.toward;
        const name = DEPO.rState(r);
        let st = G.states.indexOf(name.startsWith('WAIT') ? 'WAIT' : name);
        if (st < 0) { st = G.states.indexOf('MOVING'); }
        const rr = s.robot[i - 1];
        rr.loc = L.loc; rr.progress = L.progress; rr.toward = L.toward; rr.state = st;
        rr.job_low = r.job ? (r.job.id & 255) : 0;
        rr.flags = (r.loaded ? 1 : 0) | (name.startsWith('WAIT') ? 2 : 0) | (r.unknown ? 4 : 0) | (L.safe ? 16 : 0);
      }
      const obs = W.obst.filter(o => o.e < 14).slice(0, 8);
      s.obs_count = obs.length;
      obs.forEach((o, k) => { s.obs[k] = { edge: o.e, kind_rack: (o.kind === 'item' ? 0 : 0x80) | ((o.rack | 0) & 3), pos: clamp(Math.round(o.pos * 255), 0, 255) }; });
      /* raf stoğu kartla aynı kuralla: 8 - yerdeki malzeme - YR kutusundaki (telemetry.c scene_r_encode) */
      for (let k = 0; k < 4; k++) {
        const miss = W.obst.filter(o => o.kind === 'item' && (o.rack | 0) === k).length + W.robots[7].bin.filter(b => b === k).length + W.robots[8].bin.filter(b => b === k).length;
        s.stock[k] = clamp(8 - miss, 0, 8);
      }
      s.yr_bin = [Math.min(8, W.robots[7].bin.length), Math.min(8, W.robots[8].bin.length)];
      s.overlay = (W.obst.length && W.t - W.progT > DEPO.stallS - 10 ? 0x20 : 0) | (W.robots[3].cut ? 0x10 : 0);
      for (let x = 0; x < KART.NRES; x++) {
        const c = RS[W.rs[x]] || 0;
        s.res[x] = (c ? (c | ((W.ro[x] & 15) << 2)) : 0) | (W.rcl[x] ? 0x80 : 0);
      }
      s.session = session;
      s.t_ds = Math.floor(W.t * 10) >>> 0;
      s.jobs_pending = W.jobs.filter(j => j.state === 'PENDING').length & 255;
      s.jobs_done = W.stats.done & 0xFFFF;
      s.deadlocks = W.stats.deadlocks & 0xFFFF;
      s.q_cap = [16, 24, 32];
      s.q_level = [Math.round(W.q.cmd), Math.round(W.q.sens), Math.round(W.q.tx)].map((v, q) => clamp(v, 0, s.q_cap[q]));
      s.q_hwm = [Math.round(W.hwm.cmd), Math.round(W.hwm.sens), Math.round(W.hwm.tx)].map((v, q) => clamp(v, 0, s.q_cap[q]));
      const t = utf8Cut(W.ticker || '', KART.TICKER_MAX);
      s.ticker.set(t);
      s.ticker_len = t.length;
      return s;
    }

    /* ---------- çerçeve (08_Protokol 2): A5 5A | VER TYPE LEN SESSION SEQ | yük | CRC-16/CCITT-FALSE (VER..yük) ---------- */
    function crc16(b) {
      let c = 0xFFFF;
      for (let i = 0; i < b.length; i++) {
        c ^= b[i] << 8;
        for (let k = 0; k < 8; k++) { c = (c & 0x8000) ? ((c << 1) ^ 0x1021) & 0xFFFF : (c << 1) & 0xFFFF; }
      }
      return c;
    }
    function frameOf(type, sess, payload) {
      txSeq = (txSeq + 1) & 0xFFFF;
      const body = new Uint8Array(7 + payload.length);
      body[0] = 1; body[1] = type; body[2] = payload.length;
      body[3] = (sess >> 8) & 255; body[4] = sess & 255; body[5] = (txSeq >> 8) & 255; body[6] = txSeq & 255;
      body.set(payload, 7);
      const c = crc16(body);
      const out = new Uint8Array(2 + body.length + 2);
      out[0] = 0xA5; out[1] = 0x5A; out.set(body, 2); out[out.length - 2] = c >> 8; out[out.length - 1] = c & 255;
      return out;
    }
    function send(type, sess, payload) {
      if (!writer) { return; }
      const f = frameOf(type, sess, payload);
      sendChain = sendChain.then(() => writer.write(f)).catch(err => { status('Yazma hatası: ' + err.message); });
    }
    function status(t) { $('k-status').textContent = t; }
    /* Kartın IMU özeti (SEIS, 20 Hz): seviye, M, PGA, A_FULL ve CAL durumu. Panel yoksa (15. sayfa) yazılmaz. */
    function imuPanel(s) {
      const box = $('k-imu');
      if (!box) { return; }
      const calTxt = (s.cal & 1) ? 'sürüyor %' + s.calPct + ', vazgeçmeye ' + (s.calLeft / 10).toFixed(1).replace('.', ',') + ' s'
        : (s.cal & 4) ? 'olmadı (kart durmadı)' : (s.cal & 2) ? 'tamam' : 'yapılmadı';
      box.innerHTML = '<div>Kart IMU seviyesi</div><div><b>L' + s.level + '</b> · M ' + (s.m10 / 10).toFixed(1).replace('.', ',') +
        ' · PGA ' + s.pga + ' mg</div><div>A_FULL</div><div>' + s.full + ' mg' + (s.fullLeft ? ' · ölçülüyor ' + (s.fullLeft / 10).toFixed(1).replace('.', ',') + ' s' : '') +
        '</div><div>Kalibrasyon</div><div>' + calTxt + ((s.cal & 8) ? ' · jiro hazır' : '') + '</div>';
    }
    function stats(d) {
      $('k-stats').innerHTML = '<div>Karttaki kare / sahne</div><div>' + d.frames + ' / ' + d.scenes + '</div>' +
        '<div>Kart kare/s</div><div>' + (d.fps10 / 10).toFixed(1) + '</div>' +
        '<div>Çözme hatası / eşleşmeyen</div><div>' + d.decode + ' / ' + d.pair + '</div>' +
        '<div>Gönderilen sahne</div><div>' + rxCount + '</div>';
    }
    function onFrame(type, sess, p) {
      if (type === 0x81) {
        if (session !== sess) { session = sess; status('Bağlı: oturum ' + sess.toString(16).toUpperCase().padStart(4, '0') + ', sahne gönderiliyor (20 Hz)'); }
      } else if (type === 0x90 && p.length === 19) {
        const s = { level: p[0], m10: p[1], pga: (p[2] << 8) | p[3], full: (p[8] << 8) | p[9], fullLeft: p[10], cal: p[11],
                    calPct: p[12], calLeft: p[13], samples: p[14], v: [p[15], p[16], p[17], p[18]] };
        DEPO.boardSeis(s);
        imuPanel(s);
      } else if (type === 0x8B && p.length === 8) {
        DEPO.boardQuake({ event: ['', 'ONSET', 'LEVEL_UP', 'LEVEL_DOWN', 'END', 'FULL_DONE'][p[0]] || String(p[0]), level: p[1],
                          m10: p[2], pga: (p[3] << 8) | p[4], dur: (p[5] << 8) | p[6] });
      } else if (type === 0x8F && p[0] === 10 && p[1] <= 1 && p.length >= 3) {
        const what = p[1] === 0 ? 'Kalibrasyon (CAL)' : 'A_FULL ölçümü';
        const st = { 5: 'başladı: ' + (p[1] === 0 ? 'kartı masada sabit tutun' : 'LCD\'de bant çıkınca en güçlü sallayın'),
                     3: 'başlamadı: deprem sürüyor, kart sakinleşince yeniden deneyin', 4: 'başlamadı: IMU yok' }[p[2]] || ('durum ' + p[2]);
        status(what + ' ' + st);
      } else if (type === 0x8F && p[0] === 9 && p[1] === 0 && p[2] === 0 && p.length >= 3 + 40) {
        const u32 = o => ((p[o] << 24) >>> 0) + (p[o + 1] << 16) + (p[o + 2] << 8) + p[o + 3];
        stats({ frames: u32(3), scenes: u32(7), decode: u32(11), pair: u32(15), fps10: (p[31] << 8) | p[32] });
      }
    }
    async function readLoop() {
      let buf = new Uint8Array(0);
      reader = port.readable.getReader();
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) { break; }
          const nb = new Uint8Array(buf.length + value.length);
          nb.set(buf); nb.set(value, buf.length);
          buf = nb;
          for (;;) {
            let i = 0;
            while (i + 1 < buf.length && !(buf[i] === 0xA5 && buf[i + 1] === 0x5A)) { i++; }
            buf = buf.slice(i);
            if (buf.length < 9) { break; }
            const n = buf[4];
            if (n > 117) { buf = buf.slice(1); continue; }
            if (buf.length < 9 + n + 2) { break; }
            const body = buf.slice(2, 9 + n);
            if (crc16(body) !== ((buf[9 + n] << 8) | buf[10 + n])) { buf = buf.slice(1); continue; }
            onFrame(body[1], (body[3] << 8) | body[4], body.slice(7));
            buf = buf.slice(11 + n);
          }
        }
      } catch (err) {
        status('Okuma bitti: ' + err.message);
      } finally {
        reader.releaseLock();
      }
    }
    async function connect() {
      if (!('serial' in navigator)) { status('Bu tarayıcıda Web Serial yok: sayfayı Chrome ya da Edge ile aç.'); return; }
      try {
        port = await navigator.serial.requestPort();
        await port.open({ baudRate: 1000000 });
        writer = port.writable.getWriter();
        session = 0;
        status('Port açık, HELLO gönderiliyor…');
        $('k-connect').disabled = true;
        $('k-stop').disabled = false;
        if ($('k-cal')) { $('k-cal').disabled = false; $('k-full').disabled = false; }
        readLoop();
      } catch (err) {
        status('Bağlanamadı: ' + err.message);
      }
    }
    async function disconnect() {
      try {
        if (reader) { await reader.cancel(); }
        if (writer) { await sendChain; writer.releaseLock(); }
        if (port) { await port.close(); }
      } catch (err) {
        status('Kapatma: ' + err.message);
      }
      writer = null; reader = null; port = null; session = 0;
      status('Bağlı değil.');
      $('k-connect').disabled = false;
      $('k-stop').disabled = true;
      if ($('k-cal')) { $('k-cal').disabled = true; $('k-full').disabled = true; }
    }
    $('k-connect').addEventListener('click', connect);
    if ($('k-cal')) {
      $('k-cal').addEventListener('click', () => { if (session) { send(0x0C, session, new Uint8Array([10, 0])); } });
      $('k-full').addEventListener('click', () => { if (session) { send(0x0C, session, new Uint8Array([10, 1])); } });
    }
    $('k-stop').addEventListener('click', disconnect);

    function tick() {
      if (activeSection !== 'depo') { return; }
      seq = (seq + 1) & 0xFFFF;
      const s = sceneFromWorld(DEPO.world());
      const r = KART.encodeR(s);
      const ss = KART.encodeS(s);
      const pp = KART.encodeP(s);
      KART.decodeR(rx, r, r.length);
      KART.decodeS(rx, ss, ss.length);
      KART.decodeP(rx, pp, pp.length);
      R.render(rx);
      paint();
      const now = performance.now();
      if (writer) {
        if (session === 0 || now - lastHello > 2000) { send(0x01, 0, new Uint8Array([0x50, 1, 0])); lastHello = now; }
        if (session !== 0) {
          send(0x0D, session, r);
          send(0x0E, session, ss);
          send(0x0F, session, pp);
          rxCount++;
          if (now - lastStats > 1000) { send(0x0C, session, new Uint8Array([9, 0])); lastStats = now; }
        }
      }
    }
    R.render(rx);
    paint();
    KART.mirror = rx;                          // inceleme için: aynanın en son çözdüğü sahne (yalnız okunur)
    setInterval(tick, 50);
  })();
}
