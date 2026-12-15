"""Ürün firmware'i: hata enjeksiyonu (FI-) ve watchdog (WD-) kart testleri (13_Test_Plani 7 ve 9, 09_Watchdog 9 ve 11).
Kart ürün profiliyle yüklü, USB'den bağlı olmalı. Robot fiziği yok: kart boş (FI-13'te tek robotlu) bir WORLD_SYNC ile
READY'ye alınır, hata verilir, HEALTH (sayfa A/B), SYNC_REQ, HELLO_RSP, STOP ve ACK/NACK izlenir. PC 200 ms'de bir HELLO
gönderir (bağlantı canlı; reset sonrası yeni oturum öğrenilir) ve gelen her SYNC_REQ'i cevaplar. Reset kaydı (BKPSRAM,
80 B) ST-LINK ile okunur.

Sıra: FI-01, 02, 03, 06, 08, 11, 12, 13, 14, WD-02, WD-05a, WD-05b, WD-03c (her biri ST-LINK yazılım reseti ile temiz
başlar), sonra resetsiz zincir WD-04 -> WD-06a -> WD-06b -> WD-07 (üç ardışık watchdog reseti bakım modunu açar), sonra
WD-06c (+ WD-09 süre) ve WD-10 (30 s sağlıklı). Plandaki FI-04, FI-05 robot fiziği ister (HIL/SIL), FI-07 ve FI-10 PC ve
NRST düğmesi ister: bu betikte yok.
Kullanım: python tests/hil/product_fi.py --port COM6 [--test FI-01,WD-04] [--out results/fi]
Her test PASS/FAIL satırı basar; sonuçlar --out altında JSON (fi_ozet.json, ham çerçeveler fi_raw.jsonl)."""
import argparse
import collections
import json
import os
import queue
import struct
import subprocess
import sys
import time

import serial

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pc import protocol as P  # noqa: E402
import bringup as B  # noqa: E402

CLI = r"C:\Program Files\STMicroelectronics\STM32Cube\STM32CubeProgrammer\bin\STM32_Programmer_CLI.exe"
INJ = {"QUAKE": 1, "TX_STALL": 2, "CTRL_HANG": 3, "PARSER_HANG": 4, "IMU_OFF": 5, "DISPLAY_HANG": 6, "RECOVERY_NOACK": 7,
       "CPU_HOG": 8, "IRQ_OFF": 9, "HARDFAULT": 10, "ASSERT": 11}
H_CTRL = 1                      # sağlık kimliği (health.h)
R_NONE, R_HEALTH_CTRL, R_HARDFAULT, R_ASSERT, R_IRQ_OFF = 0, 3, 5, 6, 9     # reset_record.h
IWDG_FLAG = 0x20                # RCC_CSR üst baytı: IWDGRSTF
BKPSRAM = 0x40024000
CONFIG = bytes([0, 0, 0, 7, 0, 100, 2, 0x0F, 0xA0, 1, 0])   # tohum 7, 100 cm/s, harita 2, A_FULL 4000, önleme açık


def reset_board():
    r = subprocess.run([CLI, "-c", "port=SWD", "mode=HOTPLUG", "-rst"], capture_output=True, text=True, timeout=60)
    if r.returncode != 0:
        raise RuntimeError("ST-LINK reset başarısız: " + r.stdout[-300:])
    time.sleep(1.5)


def read_record():
    """BKPSRAM'deki reset kaydı (09_Watchdog 6, 80 B) SWD ile; çalışan karta dokunmaz (HOTPLUG)."""
    out = subprocess.run([CLI, "-c", "port=SWD", "mode=HOTPLUG", "-r32", "0x%08X" % BKPSRAM, "80"],
                         capture_output=True, text=True, timeout=60).stdout
    words = []
    for line in out.splitlines():
        if line.startswith("0x4002"):
            words += [int(x, 16) for x in line.split(":")[1].split()]
    if len(words) < 20:
        return None
    raw = struct.pack("<20I", *words[:20])
    return {"magic": words[0], "boot_count": words[2], "iwdg_streak": words[3], "reason": words[4], "fault_line": words[6],
            "fault_file": raw[28:52].split(b"\0", 1)[0].decode("ascii", "replace"), "cfsr": words[13], "hfsr": words[14],
            "stacked_pc": words[17]}


class Mon:
    """Gelen çerçeveleri sınıflar; SYNC_REQ'leri cevaplar; 200 ms'de bir HELLO (canlılık + yeni oturum)."""

    def __init__(self, L):
        self.L = L
        self.A = None
        self.B = None
        self.As = []
        self.sync = []
        self.answers = []               # (t, seq, tip, yük)
        self.hello = []
        self.stops = []
        self.n = collections.Counter()
        self.last_hello = 0.0
        self.last_rx = 0.0              # son gelen çerçevenin anı (gözlem)
        self.keepalive = True           # 200 ms'de bir HELLO (canlılık). Şifreli bağlantıda her HELLO oturum anahtarını yeniler:
                                        # önceden mühürlenip sonra yeniden yazılacak çerçeve varsa (FI-15 tekrarı) o aralıkta kapatılır
        self.world = None               # sid -> WORLD_SYNC parçaları; None: boş dünya
        self.t_mark = 0.0

    def on(self, t, f):
        self.n[f.type] += 1
        self.last_rx = t
        p = bytes(f.payload)
        if f.type == P.MSG_HEALTH:
            h = P.parse_health(p)
            h["t"] = t
            if p[0] == 1:
                self.A = h
                self.As.append(h)
            else:
                self.B = h
        elif f.type == P.MSG_SYNC_REQ:
            self.sync.append({"t": t, "reason": p[0], "sid": p[1]})
            parts = self.world(p[1]) if self.world else [bytes([p[1], 0, 1, 4, 0, 0, 0])]   # boş dünya: END 0/0/0
            for part in parts:
                self.L.send(P.MSG_WORLD_SYNC, part)
        elif f.type in (P.MSG_ACK, P.MSG_NACK):
            self.answers.append((t, (p[0] << 8) | p[1], f.type, p))
        elif f.type == P.MSG_STOP:
            self.stops.append((t, p))
        elif f.type == P.MSG_HELLO_RSP:
            h = P.parse_hello_rsp(p)
            if self.L.session != f.session:
                self.hello.append({"t": t, "session": f.session, **h})
            self.L.session = f.session

    def pump(self, dur, until=None):
        end = time.monotonic() + dur
        while time.monotonic() < end:
            now = time.monotonic()
            if self.keepalive and now - self.last_hello >= 0.2:   # kart PC'den 500 ms çerçeve görmezse SAFE'e geçer
                self.last_hello = now
                self.L.send(P.MSG_HELLO, b"P\x01\x00", session=0)
            try:
                t, f = self.L.q.get(timeout=0.02)
                self.on(t, f)
            except queue.Empty:
                pass
            if until is not None and until():
                return True
        return until() if until is not None else True

    def answer(self, seq, t0=0.0):
        xs = [a for a in self.answers if a[1] == seq and a[0] >= t0]
        return (xs[-1][2], xs[-1][3]) if xs else None

    def cmd(self, msg_type, payload, timeout=1.0, session=None):
        """Güvenilir komut; cevap (tip, yük) ya da None."""
        seq = (self.L.seq + 1) & 0xFFFF
        t0 = time.monotonic()
        self.L.send(msg_type, payload, session=session)
        self.pump(timeout, lambda: self.answer(seq, t0) is not None)
        return self.answer(seq, t0)

    def inject(self, kind, arg=0, dur=0, timeout=1.0):
        return self.cmd(P.MSG_INJECT, bytes([INJ[kind], arg >> 8, arg & 0xFF, dur >> 8, dur & 0xFF]), timeout=timeout)

    def health_after(self, t0, timeout=1.0):
        """t0'dan sonra gelen ilk HEALTH A."""
        self.pump(timeout, lambda: self.A is not None and self.A["t"] > t0)
        return self.A

    def ready(self, timeout=4.0):
        return self.pump(timeout, lambda: self.A is not None and self.A["mode"] == 3 and self.A["t"] > self.t_mark)

    def mark(self):
        self.t_mark = time.monotonic()
        return self.t_mark


def connect(L, M, need_ready=True, timeout=6.0):
    """Yeni oturumu öğrenir, senkronla READY'ye alır (bakım modunda READY beklenmez). HELLO_RSP sözlüğü ya da None."""
    L.session = 0
    M.mark()
    M.hello = []
    if not M.pump(timeout, lambda: len(M.hello) > 0):
        return None
    if need_ready and not M.ready():
        return None
    return M.hello[-1]


def acked(r, result=None):
    return r is not None and r[0] == P.MSG_ACK and (result is None or r[1][3] == result)


def nacked(r, reason):
    return r is not None and r[0] == P.MSG_NACK and r[1][3] == reason


def no_reset(M, t0):
    """t0'dan sonra yeni oturum yok ve uptime geri gitmedi."""
    if any(h["t"] >= t0 for h in M.hello):
        return False
    ups = [a["uptime_ms"] for a in M.As if a["t"] > t0]
    return all(b > a for a, b in zip(ups, ups[1:]))


def raw_frame(L, msg_type, payload, session=None, seq=None):
    """Mühürlenmiş (K-27) çerçeve baytları; seq verilirse aynı SEQ yeni sayaçla (PC'nin yeniden gönderimi gibi)."""
    if seq is None:
        L.seq = (L.seq + 1) & 0xFFFF
        seq = L.seq
    return seq, L.seal_raw(msg_type, payload, L.session if session is None else session, seq)


# ---------- FI-15: şifreli bağlantı kartta (K-27) ----------

def fi15(L, M):
    """Mühürlü JOB'un bayt bayt tekrarı yan etkisiz (HEALTH B ls_replay +1); yükü değiştirilmiş çerçeve (CRC doğrusal
    düzeltildi: gürültü değil, kasıt; maske bilinmeden) cevapsız (ls_auth_fail +1); şifresiz sürüm 1 JOB reddedilir
    (ls_plain +1); yanlış anahtarlı HELLO'ya cevap yok (A1: maskesi yanlış anahtardan, kart onu hatta bulmaz); reset yok,
    READY sürer, sağlam komut cevaplanır, yalnız sağlam işler eklenir."""
    t0 = M.mark()
    M.pump(0.6, lambda: M.B is not None and M.B["t"] > t0)
    b0 = dict(M.B)
    a0 = M.health_after(t0)
    M.keepalive = False                                            # f aynı anahtarla yeniden yazılacak: araya HELLO girmesin
    seq, f = raw_frame(L, 0x06, bytes([0x01, 0xF6, 0, 4, 0]))      # iş 502
    t_sent = time.monotonic()
    L.t.write(f)
    M.pump(0.3, lambda: M.answer(seq, t_sent) is not None)
    first = M.answer(seq, t_sent)
    t1 = time.monotonic()
    n1 = len(M.answers)                                            # Windows'ta monotonic ~15 ms adımlı: zamanla değil sırayla ayır
    L.t.write(f)                                                    # aynı baytlar: tekrar saldırısı
    seq2, g = raw_frame(L, 0x06, bytes([0x01, 0xF7, 0, 4, 0]))     # iş 503: yükün bir biti değiştirilir
    g = bytearray(g)
    g[P.HDR2_LEN + 1] ^= 0x01
    dz = bytearray(len(g) - 4)
    dz[P.HDR2_LEN + 1 - 2] = 0x01                                  # CRC affin: crc(a ^ d) = crc(a) ^ crc(d) ^ crc(0)
    g[-2:] = (int.from_bytes(g[-2:], "big") ^ P.crc16(bytes(dz)) ^ P.crc16(bytes(len(dz)))).to_bytes(2, "big")
    L.t.write(bytes(g))
    L.seq = (L.seq + 1) & 0xFFFF
    L.t.write(P.encode(0x06, L.session, L.seq, bytes([0x01, 0xF8, 0, 4, 0])))   # iş 504, şifresiz
    L.t.write(L.LSM.End(bytes(16)).hello(0x7777, os.urandom(8)))   # yanlış (sıfır) anahtarla HELLO
    M.keepalive = True
    M.pump(1.0)
    replay_ans = [a for a in M.answers[n1:] if a[1] == seq]
    tamper_ans = M.answer(seq2, t1)
    t2 = time.monotonic()
    M.pump(1.0, lambda: M.B is not None and M.B["t"] > t2)
    b1 = dict(M.B)
    good = M.cmd(0x06, bytes([0x01, 0xF9, 0, 4, 0]))              # iş 505: sağlam komut
    a1 = M.health_after(time.monotonic())
    d = lambda k: b1[k] - b0[k]  # noqa: E731
    return [(acked(first), "ilk JOB ACK"),
            (not replay_ans, "bayt tekrarına cevap yok" + ("" if not replay_ans else " (gelen: %s)" % [("%+.3f s" % (a[0] - t1), a[2]) for a in replay_ans])),
            (d("ls_replay") >= 1, "ls_replay +%d" % d("ls_replay")), (tamper_ans is None, "değiştirilmiş çerçeveye cevap yok"),
            (d("ls_auth_fail") >= 1, "ls_auth_fail +%d (değiştirilmiş çerçeve; yanlış anahtarlı HELLO hatta bulunmaz)" % d("ls_auth_fail")),
            (d("ls_plain") >= 1, "şifresiz çerçeve ls_plain +%d" % d("ls_plain")),
            (no_reset(M, t0), "reset yok, oturum değişmedi"), (a1["mode"] == 3, "READY sürüyor"), (acked(good), "sağlam komut ACK"),
            (a1["jobs_pending"] == a0["jobs_pending"] + 2, "bekleyen iş +%d (yalnız 502 ve 505)" % (a1["jobs_pending"] - a0["jobs_pending"]))], \
        {"before": {k: b0[k] for k in ("ls_seal_max_us", "ls_open_max_us", "ls_auth_fail", "ls_replay", "ls_plain")},
         "after": {k: b1[k] for k in ("ls_seal_max_us", "ls_open_max_us", "ls_auth_fail", "ls_replay", "ls_plain")}}


# ---------- FI: hata enjeksiyonu (13_Test_Plani 7) ----------

def fi01(L, M):
    """Parçalı çerçeve, bozuk CRC, LEN 118 ve 255: taşma yok, yeniden eşitlenir, sağlam çerçeve ≤ 500 ms'de cevaplanır."""
    a0 = M.health_after(M.mark())
    seq, f = raw_frame(L, 0x09, CONFIG)
    i = 0
    while i < len(f):                                   # 1..7 baytlık parçalar, aralarında 2 ms
        k = 1 + (i % 7)
        L.t.write(f[i:i + k])
        i += k
        time.sleep(0.002)
    M.pump(0.5, lambda: M.answer(seq) is not None)
    frag = M.answer(seq)
    _, bad = raw_frame(L, 0x09, CONFIG)
    bad = bad[:-1] + bytes([bad[-1] ^ 0xFF])            # CRC bozuk
    junk = b"\xA5\x5A\x01\x09\x76" + bytes(20) + b"\xA5\x5A\x01\x09\xFF" + bytes(30)   # LEN 118 ve 255
    L.t.write(bad + junk)
    t1 = time.monotonic()
    seq2, good = raw_frame(L, 0x09, CONFIG)
    L.t.write(good)
    M.pump(0.5, lambda: M.answer(seq2) is not None)
    dt = next((a[0] - t1 for a in M.answers if a[1] == seq2), None)
    a1 = M.health_after(time.monotonic())
    return [(acked(frag), "parçalı CONFIG ACK"), (a1["crc_err"] >= a0["crc_err"] + 1, "crc_err +%d" % (a1["crc_err"] - a0["crc_err"])),
            (a1["frame_err"] >= a0["frame_err"] + 2, "uzunluk/çerçeve hatası +%d" % (a1["frame_err"] - a0["frame_err"])),
            (dt is not None and dt <= 0.5, "sağlam çerçeve cevabı %s ms" % ("yok" if dt is None else ("< 16 (PC saat adımı)" if dt == 0 else "%.0f" % (dt * 1000)))), (a1["mode"] == 3, "READY sürüyor")], \
        {"crc_err": a1["crc_err"], "frame_err": a1["frame_err"], "good_ms": None if dt is None else dt * 1000}


def fi02(L, M):
    """Aynı JOB aynı SEQ ile 5 kez: ilk APPLIED, sonra DUPLICATE, tek iş; aynı SEQ farklı içerik: SEQ_CONFLICT."""
    job = bytes([0x01, 0xF4, 0, 4, 0])                  # iş 500, Y1 -> T1, normal
    seq, f = raw_frame(L, 0x06, job)
    t0 = time.monotonic()
    for k in range(5):                                  # aynı SEQ, her seferinde yeni sayaçla mühür (bayt tekrarı FI-15'te)
        L.t.write(f if k == 0 else raw_frame(L, 0x06, job, seq=seq)[1])
        time.sleep(0.03)
    M.pump(0.6)
    res = [a[3][3] for a in M.answers if a[1] == seq and a[0] >= t0 and a[2] == P.MSG_ACK]
    conflict = raw_frame(L, 0x06, bytes([0x01, 0xF5, 0, 4, 0]), seq=seq)[1]
    t1 = time.monotonic()
    L.t.write(conflict)
    M.pump(0.6, lambda: any(a[1] == seq and a[0] >= t1 for a in M.answers))
    rc = M.answer(seq, t1)
    a = M.health_after(time.monotonic())
    return [(res[:1] == [0] and res[1:] == [1, 1, 1, 1], "cevaplar %s (0 APPLIED, 1 DUPLICATE)" % res),
            (nacked(rc, 4), "farklı içerik NACK SEQ_CONFLICT"), (a["jobs_pending"] == 1, "bekleyen iş %d" % a["jobs_pending"])], \
        {"results": res}


def fi03(L, M):
    """Eski (yanlış) oturumlu JOB ve RELEASE: NACK STALE_SESSION, iş eklenmez."""
    old = L.session ^ 0x1111
    r1 = M.cmd(P.MSG_JOB, bytes([0x02, 0x00, 0, 4, 0]), session=old)
    r2 = M.cmd(0x05, bytes([1, 0, 9, 13]), session=old)
    a = M.health_after(time.monotonic())
    return [(nacked(r1, 3), "JOB NACK STALE_SESSION"), (nacked(r2, 3), "RELEASE NACK STALE_SESSION"),
            (a["jobs_pending"] == 0, "iş eklenmedi")], {}


def health_gap(M, t0):
    """t0'dan önceki son HEALTH A dahil, art arda iki HEALTH A arasındaki en uzun süre (s)."""
    xs = [a for a in M.As if a["t"] >= t0]
    before = [a for a in M.As if a["t"] < t0]
    xs = before[-1:] + xs
    return max([b["t"] - a["t"] for a, b in zip(xs, xs[1:])] or [0])


def fi06(L, M):
    """TX_STALL 3000: reset yok, SAFE, sonra SYNC_REQ(LINK) ve READY; toparlanma isteği yok (TX ilerleme sınırı 5 s).
    INJECT'in ACK'i tıkanma bitince gelir (TX duruyor): cevap 4 s beklenir."""
    t0 = M.mark()
    r = M.inject("TX_STALL", 0, 3000, timeout=4.0)
    M.pump(6.0)
    gaps = [health_gap(M, t0)]
    A = M.A
    return [(acked(r), "INJECT ACK"), (no_reset(M, t0), "reset olmadı"), (A["safe_entries"] >= 1, "SAFE'e girdi (%d)" % A["safe_entries"]),
            (any(s["reason"] == 2 and s["t"] >= t0 for s in M.sync), "SYNC_REQ(LINK)"), (A["mode"] == 3, "READY'ye döndü"),
            (A["recoveries"] == 0 and A["sup_state"] == 0, "toparlanma/FAULT yok"),
            (max(gaps or [0]) >= 2.5, "HEALTH boşluğu %.1f s (tıkanma görünür)" % max(gaps or [0]))], \
        {"tx_full": A["tx_full"], "tx_timeouts": A["tx_timeouts"], "max_gap_s": max(gaps or [0])}


def fi08(L, M):
    """CTRL_HANG 5000 (sahte heartbeat): ≤ 1,5 s'de toparlanma, ctrl SYNC_REQ(RECOVERY), READY, reset yok (WD-03a).
    Tek takılma tek toparlanma ister: takılma boyunca biriken kaçan periyotlar A17 penceresinde ikinci istek doğurmamalı (H-113)."""
    t0 = M.mark()
    r = M.inject("CTRL_HANG", 0, 5000)
    M.pump(4.0)
    rec = [s for s in M.sync if s["reason"] == 5 and s["t"] >= t0]
    dt = (rec[0]["t"] - t0) if rec else None
    A = M.A
    return [(acked(r), "INJECT ACK"), (no_reset(M, t0), "reset olmadı"), (A["recoveries"] == 1, "tek toparlanma isteği (%d)" % A["recoveries"]),
            (dt is not None and dt <= 1.5, "SYNC_REQ(RECOVERY) %.2f s" % (dt if dt is not None else -1)), (A["mode"] == 3, "READY'ye döndü"),
            (A["sup_state"] == 0, "FAULT yok")], {"recovery_sync_s": dt}


def fi11(L, M):
    """PARSER_HANG 2000: parser toparlanır, bağlantı SAFE -> SYNC_REQ(LINK) -> READY, reset yok (WD-03b)."""
    t0 = M.mark()
    r = M.inject("PARSER_HANG", 0, 2000)
    M.pump(5.0)
    A = M.A
    return [(acked(r), "INJECT ACK"), (no_reset(M, t0), "reset olmadı"), (A["recoveries"] >= 1, "toparlanma isteği (%d)" % A["recoveries"]),
            (A["mode"] == 3, "READY'ye döndü"), (A["sup_state"] == 0, "FAULT yok"),
            (any(s["reason"] == 2 and s["t"] >= t0 for s in M.sync), "SYNC_REQ(LINK)")], {"safe": A["safe_entries"]}


def fi12(L, M):
    """64 güvenilir komut patlaması (CONFIG, ayrı SEQ'ler, tek yazma): her SEQ'e tek cevap; BUSY olanlar aynı SEQ ile
    yeniden gönderilince ACK; BUSY sayısı kartın cmd_full sayacıyla aynı."""
    a0 = M.health_after(M.mark())
    frames = [raw_frame(L, 0x09, CONFIG) for _ in range(64)]
    t0 = time.monotonic()
    L.t.write(b"".join(f for _, f in frames))
    M.pump(1.5, lambda: all(M.answer(s, t0) is not None for s, _ in frames))
    ans = {s: M.answer(s, t0) for s, _ in frames}
    busy = [s for s, a in ans.items() if nacked(a, 5)]
    once = all(len([x for x in M.answers if x[1] == s and x[0] >= t0]) == 1 for s, _ in frames)
    t1 = time.monotonic()
    for s, f in frames:
        if s in busy:
            L.t.write(f)
            time.sleep(0.002)
    M.pump(1.0, lambda: all(M.answer(s, t1) is not None for s in busy))
    retry_ok = all(acked(M.answer(s, t1)) for s in busy)
    a1 = M.health_after(time.monotonic())
    return [(all(a is not None for a in ans.values()), "her SEQ cevaplandı"), (once, "her SEQ'e tek cevap"),
            (retry_ok, "BUSY'ler yeniden gönderilince ACK (%d)" % len(busy)),
            (a1["cmd_full"] - a0["cmd_full"] == len(busy), "cmd_full farkı %d = BUSY %d" % (a1["cmd_full"] - a0["cmd_full"], len(busy)))], \
        {"busy": len(busy), "acks": sum(1 for a in ans.values() if acked(a))}


def fi16(L, M):
    """SW-BUSY: ctrl takılıyken (CTRL_HANG, sahte heartbeat) cmd_q boşalmaz; 24 komutun 16'sı kuyruğa girer (CMD_Q_LEN),
    8'i parser'dan hemen NACK BUSY alır, kartın cmd_full sayacı 8 artar. Toparlanma cmd_q'yu sıfırlar (kuyruktakiler
    cevapsız kalır); READY'den sonra 24'ü aynı SEQ ile yeniden gönderilince hepsi ACK. Firmware değişmez (yalnız INJECT)."""
    a0 = M.health_after(M.mark())
    t_inj = time.monotonic()
    r = M.inject("CTRL_HANG", 0, 5000)
    M.keepalive = False                 # canlılık HELLO'su da cmd_q'ya girer: kuyruk sayımı bozulmasın
    M.pump(0.05)
    frames = [raw_frame(L, 0x09, CONFIG) for _ in range(24)]
    t0 = time.monotonic()
    L.t.write(b"".join(f for _, f in frames))
    M.pump(0.25)                        # BUSY'ler parser'dan hemen; kuyruktakilere ctrl takılıyken cevap yok
    busy = [s for s, _ in frames if nacked(M.answer(s, t0), 5)]
    quiet = [s for s, _ in frames if M.answer(s, t0) is None]
    busy_ms = max([(a[0] - t0) * 1000.0 for a in M.answers if a[0] >= t0 and a[1] in busy] or [-1.0])
    rec = M.pump(2.5, lambda: any(x["reason"] == 5 and x["t"] >= t_inj for x in M.sync))
    M.keepalive = True                  # toparlanmadan önce açılsaydı HELLO dolu kuyrukta düşer, cmd_full'u şişirirdi
    M.mark()
    rdy = M.ready(4.0)
    t1 = time.monotonic()
    for s, _ in frames:
        _, f = raw_frame(L, 0x09, CONFIG, seq=s)
        L.t.write(f)
        time.sleep(0.004)               # yeniden gönderim tek tek: kuyruk taşmasın
    M.pump(2.0, lambda: all(M.answer(s, t1) is not None for s, _ in frames))
    retry = all(acked(M.answer(s, t1)) for s, _ in frames)
    a1 = M.health_after(time.monotonic())
    full = a1["cmd_full"] - a0["cmd_full"]
    return [(acked(r), "INJECT ACK"), (no_reset(M, t_inj), "reset olmadı"),
            (len(busy) == 8 and len(quiet) == 16, "NACK BUSY %d, cevapsız (kuyrukta) %d" % (len(busy), len(quiet))),
            (0 <= busy_ms <= 100, "BUSY cevapları en geç %.0f ms" % busy_ms),
            (full == len(busy), "cmd_full farkı %d = BUSY %d" % (full, len(busy))),
            (rec, "toparlanma: SYNC_REQ(RECOVERY)"), (rdy, "READY'ye döndü"),
            (retry, "24 SEQ yeniden gönderilince hepsi ACK"), (a1["sup_state"] == 0, "FAULT yok")],         {"busy": len(busy), "queued": len(quiet), "cmd_full": full, "busy_ms": busy_ms}


def world_one_robot(sid):
    """FI-13 dünyası: R1 kendi yuvasında (düğüm 13), iş yok."""
    rec = bytes([1, 0, 13, 0, 13, 0, 0, 0, 0])
    return [bytes([sid, 0, 2, 1]) + rec, bytes([sid, 1, 2, 4, 1, 0, 0])]


def sensor(seq, kind, loc, prog=0, toward=13):
    return bytes([1, seq >> 8, seq & 0xFF, kind, loc, prog, toward, 0, 0, 0, 100, 0])


def fi13(L, M):
    """GRANT'sız şerit: R1'in SENSOR'ü izinsiz bir şeritte -> değişmez ihlali, SAFE + STOP(ALL), ardından tam senkron
    (RECOVERY) ve READY. H-102'den önce kart SAFE'te kalıyordu (çıkış yoktu); ölçüt o zaman "mod SAFE" idi."""
    for i in range(1, 6):                               # tutarlı SENSOR: R1 bilinir (yaş < 400 ms)
        L.send(0x03, sensor(i, 0, 13))
        M.pump(0.1)
    a0 = M.A
    t0 = time.monotonic()
    L.send(0x03, sensor(6, 1, 21, 100, 0))              # kaynak 21: ilk koridor şeridi, kimseye verilmedi
    M.pump(1.0, lambda: any(s[0] >= t0 for s in M.stops))     # Windows monotonic ~15 ms adımlı: aynı adımda gelebilir
    ready = M.pump(3.0, lambda: M.A is not None and M.A["t"] > t0 + 0.2 and M.A["mode"] == 3)   # Mon senkronu cevaplar
    a1 = M.A
    st = [s[1] for s in M.stops if s[0] >= t0]
    sy = [s for s in M.sync if s["t"] >= t0]
    rec = any(s["reason"] == 5 for s in sy)             # 5: RECOVERY (tam senkron)
    return [(a1["invariant_viol"] >= a0["invariant_viol"] + 1, "değişmez ihlali +%d" % (a1["invariant_viol"] - a0["invariant_viol"])),
            (any(p[0] == 0xFF for p in st), "STOP(ALL) geldi"),
            (rec, "SYNC_REQ(RECOVERY) geldi (%s)" % [s["reason"] for s in sy]),
            (ready, "3 s içinde READY (mod %s)" % P.WIRE_MODES.get(a1["mode"]))], {"sync": [s["reason"] for s in sy]}


def fi14(L, M):
    """CPU_HOG 5000 µs × 3000 ms: ctrl turu ≥ 5 ms ölçülür, reset/FAULT yok, READY sürer."""
    t0 = M.mark()
    r = M.inject("CPU_HOG", 5000, 3000)
    M.pump(4.5)
    b = M.B or {}
    A = M.A
    return [(acked(r), "INJECT ACK"), (no_reset(M, t0), "reset olmadı"), (b.get("ctrl_turn_max_us", 0) >= 5000, "ctrl turu %d µs" % b.get("ctrl_turn_max_us", 0)),
            (A["sup_state"] == 0 and A["mode"] == 3, "FAULT yok, READY")], {"ctrl_turn_max_us": b.get("ctrl_turn_max_us")}


# ---------- WD: watchdog (09_Watchdog 11) ----------

def wd02(L, M):
    """Açılıştan (IWDG başlangıcı) ilk beslemeye ≤ 500 ms."""
    a = M.health_after(M.mark())
    return [(0 < a["boot_to_first_feed_ms"] <= 500, "ilk besleme %d ms" % a["boot_to_first_feed_ms"])], {"ms": a["boot_to_first_feed_ms"]}


def wd03c(L, M):
    """TX_STALL 6000: TX ilerleme sınırı (5 s) aşılır, supervisor tx'i toparlar; reset yok, READY'ye döner."""
    t0 = M.mark()
    r = M.inject("TX_STALL", 0, 6000, timeout=7.0)
    M.pump(5.0)
    A = M.A
    g = health_gap(M, t0)
    return [(acked(r), "INJECT ACK"), (no_reset(M, t0), "reset olmadı"), (A["recoveries"] >= 1, "toparlanma isteği (%d)" % A["recoveries"]),
            (4.5 <= g < 6.5, "HEALTH boşluğu %.1f s (5 s sınırında toparlandı)" % g), (A["mode"] == 3, "READY'ye döndü"),
            (A["sup_state"] == 0, "FAULT yok")], {"max_gap_s": g}


def wd05a(L, M):
    """IMU_OFF 10000: imu_lost (degraded b0, imu_state 2), besleme hiç kesilmez, reset yok."""
    t0 = M.mark()
    r = M.inject("IMU_OFF", 0, 10000)
    M.pump(6.0)
    xs = [a for a in M.As if a["t"] > t0]
    rates = [(b["feeds"] - a["feeds"]) / max(b["t"] - a["t"], 1e-3) for a, b in zip(xs, xs[1:])]
    A = M.A
    return [(acked(r), "INJECT ACK"), (no_reset(M, t0), "reset olmadı"), (A["degraded"] & 1 == 1, "imu_lost"),
            (A["imu_state"] == 2, "imu_state %d" % A["imu_state"]), (min(rates or [0]) >= 5.0, "besleme hızı en az %.1f/s" % min(rates or [0])),
            (A["sup_state"] == 0, "FAULT yok")], {"min_feed_rate": min(rates or [0])}


def wd05b(L, M):
    """DISPLAY_HANG 2000: display toparlanır (bozulmuş sayılmaz), kare hızı geri gelir, reset yok."""
    t0 = M.mark()
    r = M.inject("DISPLAY_HANG", 0, 2000)
    M.pump(5.0)
    A = M.A
    return [(acked(r), "INJECT ACK"), (no_reset(M, t0), "reset olmadı"), (A["recoveries"] >= 1, "toparlanma isteği (%d)" % A["recoveries"]),
            (A["degraded"] & 2 == 0, "display_lost yok"), (A["fps"] >= 20, "fps %d" % A["fps"]), (A["sup_state"] == 0, "FAULT yok")], {}


def expect_reset(M, t0, reason, streak, timeout=9.0):
    """Reset sonrası ilk HELLO_RSP: önceki neden, ardışık watchdog sayısı ve IWDG bayrağı."""
    M.pump(timeout, lambda: any(h["t"] >= t0 for h in M.hello))
    hs = [h for h in M.hello if h["t"] >= t0]
    if not hs:
        return [(False, "reset sonrası HELLO_RSP gelmedi")], {}
    h = hs[0]
    return [(h["prev_reason"] == reason, "önceki neden %s" % P.REASON_NAME[h["prev_reason"]]),
            (h["boot_streak"] == streak, "ardışık watchdog %d" % h["boot_streak"]),
            ((h["reset_flags"] & IWDG_FLAG) != 0, "IWDG bayrağı (%s)" % ",".join(P.csr_names(h["reset_flags"])))], \
        {"reset_after_s": h["t"] - t0, "hello": h}


def wd04(L, M):
    """RECOVERY_NOACK ctrl + CTRL_HANG: toparlanma onaylanmaz -> FAULT, STOP(ALL) -> besleme biter -> IWDG reseti; yeni
    oturumda SYNC'siz izin yok (ilk iş BOOT senkronu)."""
    t0 = M.mark()
    r1 = M.inject("RECOVERY_NOACK", H_CTRL, 0)
    r2 = M.inject("CTRL_HANG", 0, 5000)
    c, d = expect_reset(M, t0, R_HEALTH_CTRL, 1)
    st = [s for s in M.stops if s[0] > t0 and s[1][0] == 0xFF and s[1][2] == 4]
    boot_sync = M.pump(1.0, lambda: any(s["reason"] == 1 and s["t"] >= t0 for s in M.sync))
    return [(acked(r1) and acked(r2), "INJECT ACK"), (len(st) >= 1, "FAULT STOP(ALL)")] + c + \
        [(boot_sync, "yeni oturumda SYNC_REQ(BOOT)")], d


def wd06(kind, reason, streak, check_rec):
    def fn(L, M):
        t0 = M.mark()
        r = M.inject(kind)
        c, d = expect_reset(M, t0, reason, streak)
        rec = read_record()
        d["record"] = rec
        extra = check_rec(rec, d) if rec else [(False, "reset kaydı okunamadı")]
        return [(acked(r), "INJECT ACK")] + c + extra, d
    return fn


def rec_assert(rec, d):
    return [(rec["fault_file"].endswith("product.c") and rec["fault_line"] > 0, "kayıt: %s:%d" % (rec["fault_file"], rec["fault_line"]))]


def rec_hardfault(rec, d):
    h = d.get("hello") or {}
    return [(rec["cfsr"] != 0, "kayıt: CFSR 0x%08X, PC 0x%08X" % (rec["cfsr"], rec["stacked_pc"])),
            ((h.get("flags", 0) & 1) == 1 and h.get("mode") == 5, "3. ardışık watchdog: bakım modu (MAINT) açıldı")]


def rec_irq(rec, d):
    s = d.get("reset_after_s", 0)
    return [(1.36 <= s <= 3.77 + 1.5, "IRQ_OFF'tan yeni oturuma %.2f s (IWDG 1,36-3,77 s + açılış, WD-09)" % s)]


def wd07(L, M):
    """Bakım modu: iş reddedilir, yanlış sihirli sayı reddedilir, MAINT_CLEAR -> SYNC_REQ(BOOT) -> READY; kayıt streak 0."""
    t0 = M.mark()
    rj = M.cmd(P.MSG_JOB, bytes([0, 99, 0, 4, 0]))
    rb = M.cmd(P.MSG_MAINT_CLEAR, b"\x12\x34")
    rc = M.cmd(P.MSG_MAINT_CLEAR, b"\x4D\x43")
    ok_sync = M.pump(2.0, lambda: any(s["reason"] == 1 and s["t"] >= t0 for s in M.sync))
    M.mark()
    rd = M.ready()
    rec = read_record() or {}
    return [(nacked(rj, 6), "MAINT'te JOB -> NACK BAD_STATE"), (nacked(rb, 7), "yanlış sihirli sayı -> NACK BAD_ARG"),
            (acked(rc), "MAINT_CLEAR ACK"), (ok_sync, "SYNC_REQ(BOOT)"), (rd, "READY"),
            (rec.get("iwdg_streak") == 0, "kayıt streak %s" % rec.get("iwdg_streak"))], {"record": rec}


def wd10(L, M):
    """IWDG resetinden sonra 30 s kesintisiz sağlıklı çalışma: kayıtta streak 0, neden NONE."""
    before = read_record() or {}
    M.pump(32.0)
    after_ = read_record() or {}
    return [(before.get("iwdg_streak", 0) >= 1, "başta streak %s" % before.get("iwdg_streak")),
            (after_.get("iwdg_streak") == 0 and after_.get("reason") == R_NONE,
             "32 s sonra streak %s, neden %s" % (after_.get("iwdg_streak"), after_.get("reason")))], {"before": before, "after": after_}


# ---------- FI-17: zorlanmış maske adayı çakışması (H-110) ----------
def first_collision(LSM, master, sess, direction):
    """Alıcı adaylarında maskeli senkronu aynı olan ilk çift (i < j, j oturum adayı) ya da None; sıra frame.c ile aynı."""
    blk = [LSM.mask_block(master, direction, i) for i in range(LSM.MASK_HS)] + \
          [LSM.mask_block(sess, direction, i) for i in range(LSM.MASK_SESS)]
    for j in range(LSM.MASK_HS, len(blk)):
        for i in range(j):
            if blk[i][:2] == blk[j][:2]:
                return i, j
    return None


def rehello_until(L, M, direction, limit=600):
    """HELLO'yu yeniler (kart READY'de bunu anahtar yenilemesi sayar, senkron istemez) ve alıcı tarafın adaylarında çakışma olan bir
    oturum anahtarı bulunana kadar sürer. Oturum başına olasılık ~%3,8: beklenen ~26 deneme. Dönüş: (deneme, çift ya da None)."""
    for n in range(1, limit + 1):
        L.send(P.MSG_HELLO, b"P\x01\x00", session=0)
        if not M.pump(1.0, lambda: L.rsp.is_set()):
            continue
        pair = first_collision(L.LSM, L.key, L.ls_tx.sess, direction)
        if pair is not None:
            return n, pair
    return limit, None


def fi17(L, M):
    """H-110 kartta: iki maske adayının senkronu aynı olan oturumlar zorlanır. 1) Kartın alıcısında (PC → kart) çakışma: 160 CONFIG
    gider, 64 sayaç sınıfının her biri en az iki kez; hepsi cevaplanmalı. 2) PC'nin alıcısında (kart → PC) çakışma: 6 s boyunca
    kartın akışından hiç çerçeve kaybolmamalı. Canlılık HELLO'su anahtarı yenileyeceği için kapatılır; bağlantıyı CONFIG'ler canlı
    tutar."""
    M.keepalive = False
    try:
        LSM = L.LSM
        t1, pair1 = rehello_until(L, M, LSM.DIR_PC)
        ok1 = 0
        lost1 = []
        if pair1 is not None:
            for _ in range(160):
                r = M.cmd(0x09, CONFIG, timeout=0.3)
                if acked(r):
                    ok1 += 1
                else:
                    lost1.append(L.ls_tx.ctr & (LSM.MASK_SESS - 1))
        t2, pair2 = rehello_until(L, M, LSM.DIR_BOARD)
        got2 = gap2 = 0
        if pair2 is not None:
            c0, k0 = L.ls_rx.ctr, L.ls_rx.ok
            end = time.monotonic() + 6.0
            while time.monotonic() < end:
                M.cmd(0x09, CONFIG, timeout=0.2)
            got2 = L.ls_rx.ok - k0
            gap2 = (L.ls_rx.ctr - c0) - got2           # sayaç ilerlemesi - açılan: kaybolan kart çerçevesi
        A = M.health_after(time.monotonic())
        B_ = M.B or {}
        return [(pair1 is not None, "kart alıcısında çakışan oturum (%d deneme, aday %s)" % (t1, pair1)),
                (ok1 == 160, "PC → kart 160 CONFIG'in %d'i cevaplandı%s" % (ok1, (", kaybolan sınıflar %s" % sorted(set(lost1))) if lost1 else "")),
                (pair2 is not None, "PC alıcısında çakışan oturum (%d deneme, aday %s)" % (t2, pair2)),
                (got2 >= 200 and gap2 == 0, "kart → PC 6 s'de %d çerçeve açıldı, kayıp %d" % (got2, gap2)),
                (B_.get("ls_auth_fail", 0) == 0 and B_.get("ls_replay", 0) == 0, "kartta doğrulanamayan / tekrar 0"),
                (A is not None and A["mode"] == 3, "READY sürüyor")], \
            {"pair_board_rx": pair1, "tries_board_rx": t1, "acked": ok1, "lost_classes": sorted(set(lost1)),
             "pair_pc_rx": pair2, "tries_pc_rx": t2, "board_frames": got2, "board_gap": gap2}
    finally:
        M.keepalive = True


# (kimlik, başlık, fonksiyon, önce ST-LINK reseti, READY bekle, dünya)
TESTS = [
    ("FI-01", "parçalı / bozuk / uzun çerçeve", fi01, True, True, None),
    ("FI-02", "aynı SEQ tekrarı ve çakışma", fi02, True, True, None),
    ("FI-03", "eski oturum", fi03, True, True, None),
    ("FI-06", "TX_STALL 3 s: SAFE, reset yok", fi06, True, True, None),
    ("FI-08", "CTRL_HANG: toparlanma (WD-03a)", fi08, True, True, None),
    ("FI-11", "PARSER_HANG: toparlanma (WD-03b)", fi11, True, True, None),
    ("FI-12", "cmd_q patlaması", fi12, True, True, None),
    ("FI-13", "GRANT'sız şerit: ihlal, SAFE, STOP, tam senkron, READY", fi13, True, True, world_one_robot),
    ("FI-14", "CPU_HOG: tur süresi", fi14, True, True, None),
    ("FI-15", "şifreli bağlantı: tekrar, değiştirme, şifresiz, yanlış anahtar (K-27)", fi15, True, True, None),
    ("FI-16", "cmd_q dolu: NACK BUSY yolu (SW-BUSY)", fi16, True, True, None),
    ("FI-17", "maske adayı çakışması zorlanır: iki yönde bütün sayaç sınıfları (H-110)", fi17, True, True, None),
    ("WD-02", "ilk besleme ≤ 500 ms", wd02, True, True, None),
    ("WD-05a", "IMU_OFF: bozulmuş çalışma", wd05a, True, True, None),
    ("WD-05b", "DISPLAY_HANG: toparlanma", wd05b, True, True, None),
    ("WD-03c", "TX_STALL 6 s: tx toparlanır", wd03c, True, True, None),
    ("WD-04", "toparlanma onaysız: watchdog reseti", wd04, True, True, None),
    ("WD-06a", "ASSERT: reset ve kayıt", wd06("ASSERT", R_ASSERT, 2, rec_assert), False, True, None),
    ("WD-06b", "HARDFAULT: reset, kayıt, 3. ardışık -> MAINT", wd06("HARDFAULT", R_HARDFAULT, 3, rec_hardfault), False, True, None),
    ("WD-07", "MAINT_CLEAR: bakımdan çıkış", wd07, False, False, None),
    ("WD-06c", "IRQ_OFF: watchdog reseti (WD-09 süre)", wd06("IRQ_OFF", R_IRQ_OFF, 1, rec_irq), True, True, None),
    ("WD-10", "30 s sağlıklı: streak 0", wd10, False, True, None),
]


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")     # Türkçe ve ≤ karakterleri (konsol cp1254)
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", default="COM6")
    ap.add_argument("--test", default="")
    ap.add_argument("--out", default=os.path.join("results", "fi"))
    a = ap.parse_args()
    only = a.test.split(",") if a.test else None
    os.makedirs(a.out, exist_ok=True)
    tr = serial.Serial(a.port, 1000000, timeout=0.05, write_timeout=2.0)
    L = B.Link(tr, os.path.join(a.out, "fi_raw.jsonl"), secure=True)
    M = Mon(L)
    fails = 0
    results = []
    for tid, title, fn, fresh, need_ready, world in TESTS:
        if only and tid not in only:
            continue
        if fresh:
            reset_board()
        L.drain()
        M.world = world
        h = connect(L, M, need_ready=need_ready)
        if h is None:
            checks, data = [(False, "bağlantı / READY kurulamadı")], {}
        else:
            try:
                checks, data = fn(L, M)
            except Exception as e:  # bir testin hatası diğerlerini durdurmasın; FAIL olarak raporlanır
                checks, data = [(False, "betik hatası: %r" % e)], {}
        M.world = None
        bad = [c[1] for c in checks if not c[0]]
        results.append({"id": tid, "title": title, "pass": not bad, "checks": [[bool(c[0]), c[1]] for c in checks], "data": data,
                        "last_health_a": M.A, "last_health_b": M.B})
        print(("PASS " if not bad else "FAIL ") + tid + " " + title + ": " + "; ".join(c[1] for c in checks))
        sys.stdout.flush()
        fails += 1 if bad else 0
    reset_board()                                              # kart temiz bırakılır (streak 0, yeni oturum)
    L.close()
    with open(os.path.join(a.out, "fi_ozet.json"), "w", encoding="utf-8") as f:
        json.dump(results, f, ensure_ascii=False, indent=1, default=str)
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
