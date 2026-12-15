"""PC tarafı çerçeve katmanı (08_Protokol 2) ve bring-up mesajları (docs/18_Bringup).

Kartla aynı kuralı izler: A5 5A | VER | TYPE | LEN | SESSION(BE) | SEQ(BE) | YÜK | CRC16(BE),
CRC-16/CCITT-FALSE (poly 0x1021, başlangıç 0xFFFF), kapsam VER'den yükün sonuna kadar.
Saf modül: seri port bilmez; tests/hil/bringup.py kullanır, tests/host/test_pc_protocol.py sınar.
"""
import binascii
import math
import struct

SYNC = b"\xA5\x5A"
VER = 0x01
HDR_LEN = 9
CRC_LEN = 2
LEN_MAX = 117
VER2 = 0x02                    # şifreli zarf (K-27, pc/linksec.py): başlık 13 B (CTR 4 B), yükten sonra 12 B etiket
HDR2_LEN = 13
TAG_LEN = 12
LEN2_MAX = 101
MASK_LEN = 16                  # A1 hat maskesi: sürüm 2 çerçevenin ilk 16 baytı (SYNC dahil) XOR'lanır (pc/linksec.py)
MSG_KEY_SET = 0x0C             # A2: yeni uzun dönem anahtar (ürün firmware'i; bring-up'ta 0x0C TEST_REQ)
MSG_DIAG = 0x0D                # A5: robot arıza bitleri + en yüksek hız (ürün; bring-up'ta 0x0D..0x0F DEMO_*)
MSG_MOVE = 0x0E                # A10: işi başka robota devret (ürün)
MSG_GOTO = 0x0F                # A9: boştaki robotu düğüme gönder (ürün)

MSG_HELLO = 0x01
MSG_TEST_REQ = 0x0C
MSG_HELLO_RSP = 0x81
MSG_TEST_RSP = 0x8F
MSG_DEMO_SCENE_R = 0x0D        # PC -> Kart, yalnız bring-up: SCENE_R düzeni (ekran demosu, display_api.h)
MSG_DEMO_SCENE_S = 0x0E        # SCENE_S düzeni
MSG_DEMO_PANEL = 0x0F          # panel eki (10_Ekran 5)

TEST_CLOCK, TEST_LINK, TEST_SDRAM, TEST_LTDC, TEST_DMA2D, TEST_IMU, TEST_SOAK, TEST_RESET, TEST_DISPLAY = range(1, 10)
TEST_SEIS = 10                 # A-21: op 0 CAL, 1 A_FULL, 2 IMU sayaçları, 3 eşik tablosu parçası (arg: 0..2)
TEST_TASKS = 11                # ARCH-03, PF-06: stack boşlukları ve heap
MSG_QUAKE = 0x8B               # Kart -> PC: deprem olayı (08_Protokol 4.3)
MSG_SEIS = 0x90                # Kart -> PC: 20 Hz sismik özet
QUAKE_EVENTS = {1: "ONSET", 2: "LEVEL_UP", 3: "LEVEL_DOWN", 4: "END", 5: "FULL_DONE"}
SEIS_CAL_BUSY, SEIS_CAL_DONE, SEIS_CAL_FAIL, SEIS_CAL_BIAS = 0x01, 0x02, 0x04, 0x08
TST_OK, TST_FAIL, TST_BAD_ARG, TST_BUSY, TST_NO_DEVICE, TST_STARTED = range(6)
STATUS_NAME = {0: "OK", 1: "FAIL", 2: "BAD_ARG", 3: "BUSY", 4: "NO_DEVICE", 5: "STARTED"}

REASON_NAME = ["NONE", "STARTUP", "HEALTH_PARSER", "HEALTH_CTRL", "HEALTH_TX", "HARDFAULT", "ASSERT",
               "STACK_OVERFLOW", "MALLOC_FAILED", "IRQ_OFF", "STARVATION"]

# RCC_CSR üst baytındaki bayraklar (HELLO_RSP reset_flags = CSR >> 24)
CSR_FLAGS = {0x02: "BOR", 0x04: "PIN", 0x08: "POR", 0x10: "SFT", 0x20: "IWDG", 0x40: "WWDG", 0x80: "LPWR"}


def crc16(data):
    """CRC-16/CCITT-FALSE; binascii.crc_hqx aynı değişkeni hesaplar."""
    return binascii.crc_hqx(bytes(data), 0xFFFF)


def encode(msg_type, session, seq, payload=b""):
    """Tam çerçeve baytları; LEN > 117 ise ValueError."""
    payload = bytes(payload)
    if len(payload) > LEN_MAX:
        raise ValueError("LEN > 117")
    body = struct.pack(">BBBHH", VER, msg_type, len(payload), session & 0xFFFF, seq & 0xFFFF) + payload
    return SYNC + body + struct.pack(">H", crc16(body))


def encode2(msg_type, session, seq, ctr, body, tag):
    """Sürüm 2 çerçeve: SYNC VER=2 TYPE LEN SESSION SEQ CTR | gövde | etiket | CRC (VER'den etiketin sonuna)."""
    body = bytes(body)
    if len(body) > LEN2_MAX or len(tag) != TAG_LEN:
        raise ValueError("LEN > 101 ya da etiket 12 B değil")
    head = struct.pack(">BBBHHI", VER2, msg_type, len(body), session & 0xFFFF, seq & 0xFFFF, ctr & 0xFFFFFFFF)
    data = head + body + bytes(tag)
    return SYNC + data + struct.pack(">H", crc16(data))


class Frame:
    """Çözülmüş çerçeve. Sürüm 2'de ctr ve tag dolu, payload şifreli gövdedir (pc/linksec.py açar)."""

    def __init__(self, ver, msg_type, session, seq, payload, ctr=0, tag=None, masked=False):
        self.ver = ver
        self.masked = masked
        self.type = msg_type
        self.session = session
        self.seq = seq
        self.payload = payload
        self.ctr = ctr
        self.tag = tag

    def __repr__(self):
        return "Frame(type=0x%02X, len=%d, session=0x%04X, seq=%d)" % (self.type, len(self.payload), self.session, self.seq)


class FrameReader:
    """Bayt akışından çerçeve çıkarır. Bozuk çerçevede bir bayt kaydırıp yeniden arar (kartın A-02 kuralı).

    A1: mask, alıcının maske adaylarıdır (pc/linksec.py End.rx_mask doldurur): (blok, CTR maskesi, CTR değeri, SEQ & 7 ya
    da None); başlıktaki CTR & maske == değer olmalı.
    Aday senkronu düz A5 5A'dan önce bakılır; maskeli başlık adayla uyuşmazsa sessizce atlanır (mask_miss).
    H-110: aynı konumda senkronu tutan birden çok aday olabilir (iki adayın maskeli senkronu aynı): hepsi dizin sırasıyla,
    sonra düz A5 5A denenir; maskeli aday CRC'de kalır ve sırada başka yorum varsa CRC hatası sayılmaz (frame.c ile aynı).
    H-111: pop() çerçeveleri tek tek verir; çağıran iki pop arasında mask'i değiştirebilir (HELLO_RSP'den sonra yeni anahtar).
    feed() eski arayüzdür: bütün parçayı tek mask'le çözer."""

    def __init__(self):
        self.buf = bytearray()
        self.crc_err = 0
        self.len_err = 0
        self.junk = 0
        self.mask_miss = 0
        self.mask = []

    def _find(self):
        """İlk senkronun yeri ve o konumdaki yorumlar sırayla (-1: yok; aday None: düz A5 5A)."""
        syncs = {}
        for c in filter(None, self.mask):
            syncs.setdefault(bytes([c[0][0] ^ 0xA5, c[0][1] ^ 0x5A]), []).append(c)
        for i in range(len(self.buf) - 1):
            two = bytes(self.buf[i:i + 2])
            cands = list(syncs.get(two, ()))
            if two == SYNC:
                cands.append(None)
            if cands:
                return i, cands
        return -1, []

    def _try(self, cand, last):
        """Tampon başındaki çerçeveyi cand ile çözer: Frame, "wait" (bayt eksik), "miss" (bu aday değil) ya da "bad" (atıldı)."""
        f = bytearray(self.buf[:128])
        if cand is not None:
            for k in range(min(MASK_LEN, len(f))):
                f[k] ^= cand[0][k]
            if f[2] != VER2 or f[4] > LEN2_MAX:
                return "miss"
        v2 = f[2] == VER2
        hlen, tlen, lmax = (HDR2_LEN, TAG_LEN, LEN2_MAX) if v2 else (HDR_LEN, 0, LEN_MAX)
        if len(self.buf) < hlen:
            return "wait"
        if cand is not None and ((struct.unpack(">I", f[9:13])[0] & cand[1]) != cand[2] or (cand[3] is not None and (f[8] & 7) != cand[3])):
            return "miss"
        n = f[4]
        if n > lmax:
            self.len_err += 1
            del self.buf[:1]
            return "bad"
        total = hlen + n + tlen + CRC_LEN
        if len(self.buf) < total:
            return "wait"
        body = bytes(f[2:hlen + n + tlen])
        got = struct.unpack(">H", f[hlen + n + tlen:total])[0]
        if crc16(body) != got:
            if cand is not None and not last:
                return "crcmiss"                # H-110: yanlış aday başlığı rastlantıyla geçmiş olabilir; sıradaki yorum
            self.crc_err += 1
            del self.buf[:1]
            return "bad"
        ver, msg_type, _, session, seq = struct.unpack(">BBBHH", body[:7])
        del self.buf[:total]
        if v2:
            ctr = struct.unpack(">I", body[7:11])[0]
            return Frame(ver, msg_type, session, seq, body[11:11 + n], ctr, body[11 + n:11 + n + tlen], cand is not None)
        return Frame(ver, msg_type, session, seq, body[7:])

    def push(self, data):
        """Gelen baytları tampona ekler."""
        self.buf += data

    def pop(self):
        """Sıradaki tam çerçeve ya da None (bayt eksik)."""
        while True:
            i, cands = self._find()
            if i < 0:
                starts = {0xA5} | {c[0][0] ^ 0xA5 for c in filter(None, self.mask)}
                keep = 1 if self.buf and self.buf[-1] in starts else 0
                self.junk += len(self.buf) - keep
                del self.buf[:len(self.buf) - keep]
                return None
            if i > 0:
                self.junk += i
                del self.buf[:i]
            if len(self.buf) < HDR_LEN:
                return None
            miss = 0                            # bu konumda uymayan aday; konum kesinleşince sayılır (parça boyundan bağımsız)
            crc_held = False                    # CRC'de kalıp sıradakine geçilen aday var (frame.c crc_held)
            for k, cand in enumerate(cands):
                r = self._try(cand, k == len(cands) - 1)
                if r == "wait":
                    return None                 # bayt eksik: konum sonra baştan denenir, sayım yok
                if isinstance(r, Frame):
                    self.mask_miss += miss
                    return r
                if r == "bad":
                    self.mask_miss += miss
                    break                       # bir bayt atıldı (hata _try'da bir kez sayıldı): arama baştan
                miss += 1
                crc_held = crc_held or r == "crcmiss"
            else:
                self.mask_miss += miss
                if crc_held:
                    self.crc_err += 1           # gerçek bozulma görünmez olmasın: tek CRC hatası
                del self.buf[:1]                # hiçbir yorum uymadı: rastgele bayt çifti

    def feed(self, data):
        """Baytları ekler, çıkan bütün çerçeveleri döndürür (mask parça boyunca değişmez)."""
        self.push(data)
        out = []
        while True:
            f = self.pop()
            if f is None:
                return out
            out.append(f)


def parse_hello_rsp(p):
    """HELLO_RSP yükü (28 B) -> sözlük."""
    if len(p) != 28:
        raise ValueError("HELLO_RSP LEN %d" % len(p))
    name = p[0:12].split(b"\0", 1)[0].decode("ascii", "replace")
    baud, tick_hz = struct.unpack(">IH", p[16:22])
    return {
        "fw_name": name, "fw_ver": "%d.%d.%d" % (p[12], p[13], p[14]), "board": p[15], "baud": baud,
        "tick_hz": tick_hz, "map_ver": p[22], "mode": p[23], "reset_flags": p[24], "prev_reason": p[25],
        "boot_streak": p[26], "flags": p[27],
    }


def csr_names(flags):
    """reset_flags baytındaki bayrak adları."""
    return [name for bit, name in sorted(CSR_FLAGS.items()) if flags & bit]


def test_req(test, op, arg=b""):
    """TEST_REQ yükü."""
    return bytes([test, op]) + bytes(arg)


def parse_test_rsp(p):
    """TEST_RSP yükü -> (test, op, status, veri)."""
    if len(p) < 3:
        raise ValueError("TEST_RSP LEN %d" % len(p))
    return p[0], p[1], p[2], bytes(p[3:])


# TEST_RSP veri düzenleri (bringup.c ile aynı sıra, büyük endian)
LAYOUTS = {
    (TEST_CLOCK, 0): (">IIIIIIBB", ["sysclk", "hclk", "pclk1", "pclk2", "tim2", "tick_ms", "flash_latency", "overdrive"]),
    (TEST_LINK, 0): (">IIIIIIIIIIIIIIIH", ["rx_bytes", "frames_ok", "crc_err", "len_err", "frame_timeouts",
                                           "frame_loss_drop", "junk", "resyncs", "rx_drops", "rx_errors",
                                           "rx_rearm_fail", "tx_frames", "tx_timeouts", "tx_q_full", "hello",
                                           "rx_stream_max"]),
    (TEST_SDRAM, 0): (">BIIIII", ["phase", "errors", "first_addr", "expect", "got", "dur_ms"]),
    (TEST_LTDC, 0): (">II", ["frames", "window_us"]),
    (TEST_DMA2D, 0): (">IIIHB", ["fill_us", "copy_us", "chain_us", "chain_n", "errors"]),
    (TEST_IMU, 0): (">BBII", ["init_ok", "who_am_i", "drdy", "window_us"]),
    (TEST_SOAK, 0): (">IIIIIIIII14s14s", ["blocks", "spi_errors", "temp_jumps", "echo", "dur_ms", "rx_buf", "tx_buf", "spi_buf",
                                          "jump_block", "jump_prev", "jump_cur"]),   # H-28: ilk sıçramanın ham baytları
    (TEST_RESET, 0): (">BBBIIHIIII24s", ["was_valid", "reset_flags", "prev_reason", "boot_count", "iwdg_streak",
                                         "first_feed_ms", "cfsr", "hfsr", "stacked_pc", "fault_line", "fault_file"]),
    (TEST_SEIS, 2): (">IIIIIIIIIIIIIIIIIIBB", ["blocks", "points", "drdy_timeouts", "spi_errors", "fifo_resyncs", "fifo_slips",
                                              "block_us_max", "block_us_last", "quake_events", "quake_drops", "full_busy",
                                              "cal_ok", "cal_fail", "pauses", "pause_us_max", "restarts", "pause_us_last",
                                              "stack_free_words", "imu_ok", "who_am_i"]),
    (TEST_TASKS, 0): (">IHIHIHIHIHIHII", ["sup_free", "sup_size", "link_free", "link_size", "tx_free", "tx_size",
                                          "worker_free", "worker_size", "imu_free", "imu_size", "display_free",
                                          "display_size", "heap_free", "heap_min"]),
    (TEST_DISPLAY, 0): (">IIIIIIIHHHHIIII", ["frames", "scenes", "decode_err", "pair_miss", "dma2d_err", "vsync_timeouts",
                                         "pause_timeouts", "fps10", "last_seq", "ops_max", "ops_dropped", "front_addr",
                                         "frame_us_max", "stack_free", "flags"]),
}


def parse_quake(p):
    """QUAKE yükü (8 B) -> sözlük."""
    if len(p) != 8:
        raise ValueError("QUAKE LEN %d" % len(p))
    ev, level, m10, pga, dur, src = struct.unpack(">BBBHHB", p)
    return {"event": QUAKE_EVENTS.get(ev, ev), "level": level, "m10": m10, "pga_mg": pga, "dur_ms": dur, "src": src}


def parse_seis(p):
    """SEIS yükü (19 B) -> sözlük; v son dört sismograf örneği (eski -> yeni)."""
    if len(p) != 19:
        raise ValueError("SEIS LEN %d" % len(p))
    (level, m10, pga, sta, lta, full, full_left, cal, cal_pct, cal_left, samples) = struct.unpack(">BBHHHHBBBBB", p[:15])
    return {"level": level, "m10": m10, "pga_mg": pga, "sta_mg": sta, "lta_mg": lta, "full_mg": full,
            "full_left_ds": full_left, "cal": cal, "cal_busy": bool(cal & SEIS_CAL_BUSY), "cal_done": bool(cal & SEIS_CAL_DONE),
            "cal_fail": bool(cal & SEIS_CAL_FAIL), "bias_ready": bool(cal & SEIS_CAL_BIAS), "cal_pct": cal_pct,
            "cal_left_ds": cal_left, "samples": samples, "v": list(p[15:19])}


def parse_thr(data):
    """TEST_SEIS op 3 verisi -> (parça, A_FULL mg, float32 eşikler)."""
    part, full, n = struct.unpack(">BHB", data[:4])
    if len(data) != 4 + 4 * n:
        raise ValueError("eşik parçası: %d bayt, n %d" % (len(data), n))
    bits = struct.unpack(">%dI" % n, data[4:])
    return part, full, [struct.unpack("<f", struct.pack("<I", b))[0] for b in bits]


def seis_thresholds(full_mg):
    """seismic_set_full ile aynı hesap (double, sonra float32): kart = host denetimi (IMU-M1)."""
    a0 = struct.unpack("<f", struct.pack("<f", 0.01))[0]
    full_mg = min(max(full_mg, 500), 16000)
    span = math.log(1 + (full_mg / 1000) / a0)
    return [struct.unpack("<f", struct.pack("<f", a0 * (math.exp(span * (2 * k + 1) / 140) - 1)))[0] for k in range(70)]


def parse_data(test, op, data):
    """Bilinen düzende veriyi sözlüğe çevirir; düzen yoksa ham bayt döner."""
    lay = LAYOUTS.get((test, op))
    if lay is None:
        return {"raw": data.hex()}
    fmt, names = lay
    size = struct.calcsize(fmt)
    if len(data) != size:
        raise ValueError("test %d op %d: %d bayt beklenirdi, %d geldi" % (test, op, size, len(data)))
    vals = struct.unpack(fmt, data)
    d = dict(zip(names, vals))
    if "fault_file" in d:
        d["fault_file"] = d["fault_file"].split(b"\0", 1)[0].decode("ascii", "replace")
    return d


MSG_HEALTH = 0x89               # Kart -> PC, 5 Hz, sayfa A/B dönüşümlü (08_Protokol 4.2.2)
MSG_SCENE_R = 0x8A
MSG_TRACE = 0x8C
MSG_LAT = 0x8D
MSG_SCENE_S = 0x8E
MSG_SYNC_REQ = 0x82
MSG_ACK = 0x87
MSG_NACK = 0x88
MSG_STOP = 0x85
MSG_WORLD_SYNC = 0x02
MSG_JOB = 0x06
MSG_INJECT = 0x0A
MSG_MAINT_CLEAR = 0x0B
WIRE_MODES = {0: "BOOT", 1: "SYNC", 2: "VALIDATE", 3: "READY", 4: "SAFE", 5: "MAINT", 6: "FAULT"}

_HEALTH_A = (">BBBBIIBBBIHHHHHHHHBHHHHHBBHHBBBBBHBHBB", [
    "page", "mode", "overlay", "sup_state", "uptime_ms", "feeds", "m10", "imu_state", "fps", "rx_bytes", "crc_err",
    "frame_err", "rx_drops", "rx_errors", "sensor_drop", "cmd_full", "tx_full", "tx_timeouts", "jobs_pending",
    "jobs_done", "grants", "replans", "deadlocks", "invariant_viol", "unknown_robots", "obstacles", "trace_lost",
    "heap_min", "boot_streak", "prev_reason", "sync_count", "recoveries", "degraded", "boot_to_first_feed_ms",
    "stalls", "violations", "safe_entries", "quarantines"])
_HEALTH_B = (">B6HHBBBBIIHHHHHBBBBBBBHHHHH", [
    "page", "hwm_parser", "hwm_ctrl", "hwm_tx", "hwm_imu", "hwm_display", "hwm_sup", "rx_stream_max", "rx_ts_max",
    "cmd_q_max", "sensor_q_max", "tx_ctrl_max", "frame_to_decision_max_us", "stop_path_max_us", "imu_block_max_us",
    "display_frame_max_us", "ctrl_turn_max_us", "ls_seal_max_us", "ls_open_max_us", "ls_auth_fail", "ls_replay", "ls_plain",
    "cmd_q_now", "sensor_q_now", "diag_q_now", "tx_ctrl_now", "diag_q_drop", "trace_lock_to", "lat_lock_to",   # S16, A18
    "lat_lost", "lat_rx_lost"])   # H-114: ezilen gecikme örnekleri (karar halkası, rx halkası)


def parse_health(p):
    """HEALTH yükü -> sözlük (sayfa A 64 B ya da sayfa B 54 B)."""
    fmt, names = _HEALTH_A if p[0] == 1 else _HEALTH_B
    if p[0] != 1 and len(p) == struct.calcsize(fmt) - 4:
        fmt, names = fmt[:-2], names[:-2]       # H-114 öncesi firmware: sayfa B 50 B (gecikme kaybı alanları yok)
    if len(p) != struct.calcsize(fmt):
        raise ValueError("HEALTH sayfa %d: %d bayt" % (p[0], len(p)))
    return dict(zip(names, struct.unpack(fmt, p)))
