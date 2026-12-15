/* Parser doğrulaması (protocol.c, A-03) ve tekrar algılama (dedup.c, A-04) JS eşi: aynı adlar, aynı sıra.
   CRC fr_core.js'ten (frame.c / crc16.c eşi). tr(id, vars): kod görünümü izi (code.json çapaları).
   test_pr_js.js rastgele bayt akışlarında çerçeve → doğrulama → tekrar algılama zincirini C ile karşılaştırır (HT-PR-12). */
(function (root) {
'use strict';
const FC = (typeof module !== 'undefined' && module.exports) ? require('../../17_01_crc16_frame/fr_core.js') : { crcStep: root.crcStep };
const P2B = { HELLO: 0x01, WORLD_SYNC: 0x02, SENSOR: 0x03, EVENT: 0x04, RELEASE: 0x05, JOB: 0x06, STOP_REQ: 0x07, RESUME_REQ: 0x08,
              CONFIG: 0x09, INJECT: 0x0A, MAINT_CLEAR: 0x0B, KEY_SET: 0x0C, DIAG: 0x0D, MOVE: 0x0E, GOTO: 0x0F };
const NAME = ['?', 'HELLO', 'WORLD_SYNC', 'SENSOR', 'EVENT', 'RELEASE', 'JOB', 'STOP_REQ', 'RESUME_REQ', 'CONFIG', 'INJECT', 'MAINT_CLEAR', 'KEY_SET', 'DIAG', 'MOVE', 'GOTO'];
const NACK = { BAD_LEN: 1, UNKNOWN_TYPE: 2, STALE_SESSION: 3, SEQ_CONFLICT: 4, BUSY: 5, BAD_STATE: 6, BAD_ARG: 7, NOT_READY: 8, QUEUE_FULL: 9 };
const NACKN = ['', 'BAD_LEN', 'UNKNOWN_TYPE', 'STALE_SESSION', 'SEQ_CONFLICT', 'BUSY', 'BAD_STATE', 'BAD_ARG', 'NOT_READY', 'QUEUE_FULL'];
const PR = { SENSOR: 0, CMD: 1, HELLO: 2, NACK: 3, DROP_VER: 4, DROP_STALE: 5, DIAG: 6 };
const DD = { NEW: 0, REPLAY: 1, CONFLICT: 2 };
const DEDUP_N = 32;
const LEN = [null, [3, 3], [7, 117], [12, 20], [8, 8], [4, 4], [5, 8], [2, 2], [1, 1], [11, 12], [5, 5], [2, 2], [16, 16], [4, 4], [2, 2], [2, 2]];   // CONFIG 11..12: fleet (K-25); SENSOR 20: konum (A4); JOB 8 (A9)
const hex = v => '0x' + v.toString(16).toUpperCase().padStart(2, '0');
const tname = t => (t >= 1 && t <= 15) ? NAME[t] : hex(t);

function proto_len_ok(type, len) {
  if (type === 0 || type > P2B.GOTO) return -1;
  if (type === P2B.SENSOR || type === P2B.JOB) return len === LEN[type][0] || len === LEN[type][1] ? 1 : 0;   // iki biçim (A4, A9)
  return len >= LEN[type][0] && len <= LEN[type][1] ? 1 : 0;
}
function proto_fp(type, p, len) {
  let c = FC.crcStep(0xFFFF, type);
  for (let i = 0; i < len; i++) c = FC.crcStep(c, p[i]);
  return c;
}
const be16 = (p, i) => ((p[i] << 8) | p[i + 1]) & 0xFFFF;
function protocol_route(v, session, t_rx_us, tr) {
  const out = { route: 0, nack: 0, cmd: null, sensor: null, diag: null };
  if (v.ver !== 1) { out.route = PR.DROP_VER; if (tr) tr('pr.ver', { VER: v.ver, sonuç: 'at, cevap yok' }); return out; }
  const ok = proto_len_ok(v.type, v.len);
  if (ok < 0) { out.route = PR.NACK; out.nack = NACK.UNKNOWN_TYPE; if (tr) tr('pr.type', { TYPE: hex(v.type), sonuç: 'NACK UNKNOWN_TYPE' }); return out; }
  if (ok === 0) {
    out.route = PR.NACK; out.nack = NACK.BAD_LEN;
    if (tr) tr('pr.len', { TYPE: tname(v.type), LEN: v.len, izinli: LEN[v.type][0] + '..' + LEN[v.type][1], sonuç: 'NACK BAD_LEN' });
    return out;
  }
  if (v.type !== P2B.HELLO && v.session !== session) {
    if (v.type === P2B.SENSOR || v.type === P2B.DIAG) { out.route = PR.DROP_STALE; if (tr) tr('pr.stalesensor', { SESSION: hex(v.session), kart: hex(session), sonuç: 'sessizce at' }); return out; }
    out.route = PR.NACK; out.nack = NACK.STALE_SESSION;
    if (tr) tr('pr.stale', { TYPE: tname(v.type), SESSION: hex(v.session), kart: hex(session), sonuç: 'NACK STALE_SESSION' });
    return out;
  }
  if (v.type === P2B.SENSOR) {
    const p = v.payload;
    out.sensor = { robot: p[0], robot_seq: be16(p, 1), loc_kind: p[3], loc_id: p[4], progress: p[5], toward: p[6], state: p[7],
                   grant_gen_seen: p[8], stop_gen_seen: p[9], speed_pct: p[10], flags: p[11], x_cm: 0, y_cm: 0, heading_deg: 0, speed_cmps: 0 };
    if (v.len === 20) Object.assign(out.sensor, { x_cm: be16(p, 12), y_cm: be16(p, 14), heading_deg: be16(p, 16), speed_cmps: be16(p, 18) });
    out.route = PR.SENSOR;
    if (tr) tr('pr.sensor', { robot: p[0], robot_seq: out.sensor.robot_seq, kuyruk: 'sensor_q' });
    return out;
  }
  if (v.type === P2B.DIAG) {
    out.diag = { robot: v.payload[0], faults: v.payload[1], vmax_cmps: be16(v.payload, 2) };
    out.route = PR.DIAG;
    if (tr) tr('pr.diag', { robot: v.payload[0], arıza: hex(v.payload[1]), kuyruk: 'diag_q' });
    return out;
  }
  out.cmd = { type: v.type, len: v.len, seq: v.seq, fp: proto_fp(v.type, v.payload, v.len), t_rx_us: t_rx_us, p: v.payload.slice(0, v.len) };
  out.route = v.type === P2B.HELLO ? PR.HELLO : PR.CMD;
  if (tr) tr('pr.cmd', { TYPE: tname(v.type), SEQ: v.seq, 'parmak izi': hex(out.cmd.fp), kuyruk: out.route === PR.HELLO ? 'HELLO_RSP (parser)' : 'cmd_q' });
  return out;
}

/* ---------- dedup.c ---------- */
function dedup_init() {
  const d = { e: [], head: 0, replays: 0, conflicts: 0 };
  for (let i = 0; i < DEDUP_N; i++) d.e.push({ seq: 0, type: 0, used: 0, fp: 0, nack: 0, code: 0, info: 0 });
  return d;
}
function dedup_check(d, seq, type, fp, tr) {
  for (let k = 1; k <= DEDUP_N; k++) {
    const e = d.e[(d.head + DEDUP_N - k) % DEDUP_N];
    if (e.used === 0 || e.seq !== seq) continue;
    if (e.type === type && e.fp === fp) {
      d.replays++;
      if (tr) tr('dd.replay', { SEQ: seq, kayıt: k + '. en yeni', 'önceki cevap': e.nack ? 'NACK ' + NACKN[e.code] : 'ACK', gönderilen: e.nack ? 'aynı NACK' : 'ACK DUPLICATE' });
      return { r: DD.REPLAY, hit: e };
    }
    d.conflicts++;
    if (tr) tr('dd.conflict', { SEQ: seq, kayıtlı: tname(e.type) + ' ' + hex(e.fp), gelen: tname(type) + ' ' + hex(fp), sonuç: 'NACK SEQ_CONFLICT' });
    return { r: DD.CONFLICT, hit: null };
  }
  if (tr) tr('dd.new', { SEQ: seq, sonuç: 'yeni: ctrl uygular' });
  return { r: DD.NEW, hit: null };
}
function dedup_store(d, seq, type, fp, nack, code, info, tr) {
  Object.assign(d.e[d.head], { seq: seq, type: type, used: 1, fp: fp, nack: nack, code: code, info: info });
  if (tr) tr('dd.store', { SEQ: seq, yuva: d.head, cevap: nack ? 'NACK ' + NACKN[code] : 'ACK' });
  d.head = (d.head + 1) % DEDUP_N;
}

const api = { P2B, NAME, NACK, NACKN, PR, DD, DEDUP_N, LEN, tname, hex, proto_len_ok, proto_fp, protocol_route, dedup_init, dedup_check, dedup_store };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.PROTO = api;
})(this);
