/* İz halkası (trace.c, A-16) ve gecikme eşleme (lat.c, A-17) JS eşi: aynı adlar, aynı sıra. tr(id, vars): kod izi.
   test_tr_js.js sayfa senaryolarının işlemlerini C'de yeniden oynatıp karşılaştırır (HT-TR-07). */
(function (root) {
'use strict';
const TRACE_N = 512, TAKE_MAX = 7, REC_LEN = 14;          // App/Inc/trace.h: 1 + 7 × 14 = 99 B ≤ 101 (şifreli çerçeve, K-27)
const LAT_INVALID = 0xFFFFFFFF, STAMP_N = 16, LAT_N = 64, LAT_TAKE_MAX = 24;   // lat.h: 2 + 24 × 4 = 98 B
const i32 = x => x | 0;

function trace_init() {
  const t = { rec: [], head: 0, tail: 0, sent: 0, lost: 0 };
  for (let i = 0; i < TRACE_N; i++) t.rec.push(null);
  return t;
}
function trace_put(t, t_ms, seq, actor, event, robot, res, result, arg, tr) {
  t.rec[t.head % TRACE_N] = { t_ms: t_ms >>> 0, seq: seq & 0xFFFF, actor: actor, event: event, robot: robot, res: res, result: result,
                              arg: [(arg >>> 16) & 0xFF, (arg >>> 8) & 0xFF, arg & 0xFF] };
  t.head++;
  if (t.head - t.tail > TRACE_N) {
    t.tail++; t.lost++;
    if (tr) tr('t.lost', { yazılan: t.head, ezilen: t.lost, sonuç: 'en eski kayıt aktarılmadan ezildi' });
  }
}
function trace_take(t, tr) {
  const n = t.head - t.tail, k = n < TAKE_MAX ? n : TAKE_MAX, out = [];
  for (let i = 0; i < k; i++) out.push(t.rec[(t.tail + i) % TRACE_N]);
  t.tail += k; t.sent += k;
  if (tr && k) tr('t.take', { alınan: k, bekleyen: t.head - t.tail, gönderilen: t.sent });
  return out;
}
function trace_pending(t) { return t.head - t.tail; }
function trace_encode(r, k) {
  if (k > TAKE_MAX) return [];
  const o = [k];
  for (let i = 0; i < k; i++) {
    const x = r[i];
    o.push((x.t_ms >>> 24) & 0xFF, (x.t_ms >>> 16) & 0xFF, (x.t_ms >>> 8) & 0xFF, x.t_ms & 0xFF, (x.seq >> 8) & 0xFF, x.seq & 0xFF,
           x.actor, x.event, x.robot, x.res, x.result, x.arg[0], x.arg[1], x.arg[2]);
  }
  return o;
}

function stamp_init() { return { s: [], n: 0, dropped: 0 }; }
function lat_stamp_push(q, total, t_us) {
  if (q.n >= STAMP_N) { q.dropped++; return; }
  q.s.push({ total: total >>> 0, t_us: t_us >>> 0 }); q.n++;
}
function lat_match(q, last, tr) {
  let k = 0;
  while (k < q.n && i32(q.s[k].total - last) < 0) k++;
  if (k > 0) { q.s.splice(0, k); q.n -= k; }
  if (q.n === 0) { if (tr) tr('g.invalid', { 'son bayt': last, sonuç: 'damga yok: geçersiz' }); return LAT_INVALID; }
  if (tr) tr('g.match', { 'son bayt': last, 'atılan damga': k, damga: q.s[0].total + ' @ ' + q.s[0].t_us + ' µs', 't_rx_us': q.s[0].t_us });
  return q.s[0].t_us;
}
function lat_init() { return { d: new Array(LAT_N).fill(0), kind: new Array(LAT_N).fill(0), head: 0, tail: 0, lost: 0 }; }
function lat_put(r, kind, d) {
  r.d[r.head % LAT_N] = d >>> 0; r.kind[r.head % LAT_N] = kind; r.head++;
  if (r.head - r.tail > LAT_N) { r.tail++; r.lost++; }
}
function lat_take(r, kind) {
  const out = [];
  while (r.tail !== r.head && out.length < LAT_TAKE_MAX && r.kind[r.tail % LAT_N] === kind) { out.push(r.d[r.tail % LAT_N]); r.tail++; }
  return out;
}
function lat_next_kind(r) { return r.tail === r.head ? 0 : r.kind[r.tail % LAT_N]; }

const api = { TRACE_N, TAKE_MAX, REC_LEN, LAT_INVALID, STAMP_N, LAT_N, trace_init, trace_put, trace_take, trace_pending, trace_encode,
  stamp_init, lat_stamp_push, lat_match, lat_init, lat_put, lat_take, lat_next_kind };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.TRQ = api;
})(this);
