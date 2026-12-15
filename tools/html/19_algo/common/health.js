/* Sağlık politikası (health_policy.c, A-19) ve bağlantı politikası (link_policy.c, A-14) JS eşi: aynı adlar, aynı sıra,
   uint32 ms. tr(id, vars): kod görünümü izi. test_hp_js.js sayfa senaryolarındaki her çağrıyı C'de yeniden oynatıp
   karşılaştırır (HT-HP-21). */
(function (root) {
'use strict';
const ST = { NORMAL: 0, RECOVERING: 1, FAULT: 2 };
const ACT = { FEED: 0, REQUEST: 1, WAIT: 2, STOP: 3 };
const CLS = { CRITICAL: 0, DEGRADABLE: 1, OPTIONAL: 2 };
const LA = { NONE: 0, ENTER_SAFE: 1, SYNC: 2 };                 // S12: READY yolu yok, SAFE'ten dönüş hep SYNC
const LC = { TX: 1, RX: 2 };
const LP = { TX_STUCK_MS: 300, RX_SILENT_MS: 500, STABLE_MS: 200 };
const ACTN = ['FEED', 'REQUEST', 'WAIT', 'STOP'];
const u32 = x => x >>> 0;
const age = (now, t) => u32(now - t);

function health_step(p, lim, i, tr, name) {
  if (p.state === ST.FAULT) return ACT.STOP;
  if (p.state === ST.RECOVERING) {
    if (i.recovery_ack && i.done !== p.baseline_done && age(i.now, i.progress_at) <= lim.progress_ms && age(i.now, i.heartbeat_at) <= lim.heartbeat_ms) {
      p.state = ST.NORMAL;
      if (tr) tr('h.ok', { task: name, onay: 'var', 'yeni iş': (i.done - p.baseline_done) + ' adım', sonuç: 'NORMAL, FEED' });
      return ACT.FEED;
    }
    if (age(i.now, p.requested_at) >= lim.recovery_ms) {
      p.state = ST.FAULT;
      if (tr) tr('h.window', { task: name, 'istekten beri': age(i.now, p.requested_at) + ' ms', onay: i.recovery_ack ? 'var' : 'yok', sonuç: 'FAULT, STOP' });
      return ACT.STOP;
    }
    if (tr) tr('h.wait', { task: name, 'istekten beri': age(i.now, p.requested_at) + ' ms', onay: i.recovery_ack ? 'var' : 'yok',
                           'yeni iş': i.done !== p.baseline_done ? 'var' : 'yok', sonuç: 'WAIT (besleme yok)' });
    return ACT.WAIT;
  }
  if (age(i.now, i.heartbeat_at) <= lim.heartbeat_ms && age(i.now, i.progress_at) <= lim.progress_ms) return ACT.FEED;
  if (p.attempts >= lim.max_recoveries) {
    p.state = ST.FAULT;
    if (tr) tr('h.budget', { task: name, deneme: p.attempts, sonuç: 'bütçe bitti: FAULT' });
    return ACT.STOP;
  }
  p.attempts++;
  p.state = ST.RECOVERING;
  p.requested_at = i.now;
  p.baseline_done = i.done;
  if (tr) tr('h.req', { task: name, 'kalp atışı yaşı': age(i.now, i.heartbeat_at) + ' ms', 'ilerleme yaşı': age(i.now, i.progress_at) + ' ms',
                        sınır: lim.heartbeat_ms + ' / ' + lim.progress_ms + ' ms', deneme: p.attempts });
  return ACT.REQUEST;
}
function health_combine(act, cls, n, tr) {
  const d = { feed: true, fault: false, fault_task: n, request_mask: 0, degraded_mask: 0 };
  for (let i = 0; i < n; i++) {
    if (act[i] === ACT.REQUEST) d.request_mask |= 1 << i;
    if (cls[i] === CLS.CRITICAL) {
      if (act[i] === ACT.STOP) { d.fault = true; d.feed = false; if (d.fault_task === n) d.fault_task = i; }
      else if (act[i] !== ACT.FEED) d.feed = false;
    } else if (act[i] === ACT.STOP) d.degraded_mask |= 1 << i;
  }
  if (tr && (!d.feed || d.degraded_mask)) tr('h.comb', { kararlar: act.map(a => ACTN[a]).join(' '), besleme: d.feed ? 'var' : 'YOK', fault: d.fault ? 'var' : 'yok',
                                                         bozulmuş: d.degraded_mask ? '0x' + d.degraded_mask.toString(16) : '-' });
  return d;
}

function link_policy_init() { return { safe: 0, cause: 0, stable: 0, safe_since: 0, stable_since: 0, safe_count: 0 }; }
function link_policy_step(p, i, tr) {
  let now_cause = 0;
  if (i.tx_pending !== 0 && age(i.now, i.tx_last_done_ms) > LP.TX_STUCK_MS) now_cause |= LC.TX;
  if (age(i.now, i.last_rx_ms) > LP.RX_SILENT_MS) now_cause |= LC.RX;
  const cn = c => [(c & LC.TX) ? 'TX birikmesi' : '', (c & LC.RX) ? 'PC sessiz' : ''].filter(Boolean).join(' + ') || '-';
  if (p.safe === 0) {
    if (i.mode_ready === 0 || now_cause === 0) return LA.NONE;
    p.safe = 1; p.cause = now_cause; p.stable = 0; p.safe_since = i.now; p.safe_count++;
    if (tr) tr('l.safe', { neden: cn(now_cause), 'son TX': age(i.now, i.tx_last_done_ms) + ' ms önce', 'son PC çerçevesi': age(i.now, i.last_rx_ms) + ' ms önce' });
    return LA.ENTER_SAFE;
  }
  if (now_cause !== 0) { p.cause |= now_cause; p.stable = 0; return LA.NONE; }
  if (p.stable === 0) {
    p.stable = 1; p.stable_since = i.now;
    if (tr) tr('l.stable', { 'SAFE süresi': age(i.now, p.safe_since) + ' ms', sonuç: 'neden kalktı, 200 ms kararlılık sayılıyor' });
    return LA.NONE;
  }
  if (age(i.now, p.stable_since) < LP.STABLE_MS) return LA.NONE;
  p.safe = 0; p.stable = 0;
  if (tr) tr('l.sync', { 'SAFE süresi': age(i.now, p.safe_since) + ' ms', neden: cn(p.cause), sonuç: 'SYNC_REQ(LINK)' });
  return LA.SYNC;
}

const api = { ST, ACT, CLS, LA, LC, LP, ACTN, health_step, health_combine, link_policy_init, link_policy_step };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.HLTH = api;
})(this);
