"""Bring-up kart testleri HW-01..08 (13_Test_Plani 4, docs/18_Bringup).

Kullanım (PC'de, kart ST-LINK USB ile bağlı ve bring-up firmware'i yüklü):
  python tests/hil/bringup.py --port COM5
  python tests/hil/bringup.py --port COM5 --test HW-01,HW-03 --soak-s 60 --no-prompt

Kartı programlamaz. Her kontrol için "PASS <ad>" ya da "FAIL <ad>: neden" basar; bütün çerçeveleri
results/<tarih>_bringup/raw.jsonl dosyasına, özetini summary.json'a yazar. Bir kontrol bile kalırsa çıkış kodu 1.
Sonda kartı yazılım reseti ile temiz bırakır (ardışık IWDG sayacı 0).
"""
import argparse
import datetime
import json
import os
import queue
import random
import struct
import sys
import threading
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
from pc import protocol as P  # noqa: E402

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(errors="replace")   # Windows konsolu (cp1254) '≤' gibi karakterde betiği durdurmasın

TESTS = ["HW-01", "HW-02", "HW-03", "HW-04", "HW-05", "HW-06", "HW-07", "HW-08"]
CLOCKS = {"sysclk": 216000000, "hclk": 216000000, "pclk1": 54000000, "pclk2": 108000000}
WHO_OK = (0x70, 0x71, 0x73, 0x74)
IWDG_MIN_S = 1.362          # LSI 47 kHz (09_Watchdog 4.1)
IWDG_MAX_S = 3.765          # LSI 17 kHz
BOOT_MARGIN_S = 0.6         # resetten ilk HELLO_RSP'ye kadar açılış + yoklama aralığı payı


class Link:
    """Seri bağlantı üzerinde çerçeve alışverişi. transport: read(n) / write(b) / close() olan nesne.

    secure=True (ürün firmware'i, K-27): HELLO uzun dönem anahtarla etiketlenir, HELLO_RSP doğrulanınca iki uç yeni oturum
    anahtarına geçer, diğer bütün çerçeveler AES-128-GCM ile mühürlenir / açılır (pc/linksec.py). Kuyruğa düz (sürüm 1
    görünümlü) çerçeveler girer; doğrulanamayan, şifresiz ya da tekrar edilen çerçeve atılır (sayaçlar ls_rx).
    Bring-up firmware'i şifresizdir: secure=False."""

    def __init__(self, transport, raw_path, secure=False, key=None):
        self.t = transport
        self.reader = P.FrameReader()
        self.q = queue.Queue()
        self.seq = 0
        self.session = 0
        self.raw = open(raw_path, "a", encoding="utf-8")
        self.lock = threading.Lock()
        self.secure = secure
        if secure:
            from pc import linksec as LSM
            from pc.link_key import LINK_KEY
            self.LSM = LSM
            self.key = key or LINK_KEY
            self.ls_tx = LSM.End(self.key)
            self.ls_rx = LSM.End(self.key)
            self.npc = None
            self.slock = threading.Lock()       # gönderen uç ve yeniden anahtarlama iki iş parçacığından
            self.rsp = threading.Event()        # HELLO_RSP geldi: yeni anahtarla mühürlemek güvenli
            self.rsp.set()
        self.stop = False
        self.th = threading.Thread(target=self._rx, daemon=True)
        self.th.start()

    def _log(self, direction, f):
        rec = {"t": time.time(), "dir": direction, "type": f.type, "session": f.session, "seq": f.seq,
               "payload": f.payload.hex()}
        with self.lock:
            self.raw.write(json.dumps(rec) + "\n")

    def _rx(self):
        while not self.stop:
            # İlk bayt gelince hemen döner; read(256) 256 bayt ya da 50 ms beklediği için her cevap 50 ms gecikiyordu.
            data = self.t.read(1)
            if not data:
                continue
            waiting = self.t.in_waiting
            if waiting > 0:
                data += self.t.read(waiting)
            self._consume(data)

    def _consume(self, data):
        """Okunan parçayı çerçeve çerçeve işler: her çerçeveden önce maske adayları güncellenir. HELLO_RSP aynı parçadaki
        sonraki çerçevelerin anahtarını değiştirir; parça tek seferde çözülseydi onlar eski maskeyle aranıp atılırdı (H-111)."""
        self.reader.push(data)
        while True:
            if self.secure:
                self.ls_rx.rx_mask(self.LSM.DIR_BOARD, self.reader)   # A1: maske adayları (yalnız anahtar değişince kurulur)
            f = self.reader.pop()
            if f is None:
                return
            if self.secure:
                f = self._unwrap(f)
                if f is None:
                    continue
            self._log("rx", f)
            self.q.put((time.monotonic(), f))

    def _unwrap(self, f):
        """Sürüm 2 çerçeveyi doğrular ve açar; HELLO_RSP'de iki uç yeni anahtara geçer. Düz Frame ya da None."""
        L = self.LSM
        if f.ver == P.VER2 and f.type == P.MSG_HELLO_RSP:
            npc = self.npc
            nb = self.ls_rx.hello_rsp_check(f, npc) if npc else None
            if nb is None:
                return None
            ks = L.session_key(self.key, npc, nb)
            with self.slock:
                self.ls_tx.rekey(ks)
                self.ls_rx.rekey(ks)
            self.ls_rx.rx_mask(L.DIR_BOARD, self.reader)   # sıradaki pop yeni anahtarın maskesiyle arar (_consume, H-111)
            self.rsp.set()
            return P.Frame(P.VER, f.type, f.session, f.seq, f.payload[L.NONCE:])
        pt = self.ls_rx.open(L.DIR_BOARD, f)
        if pt is None:
            return None
        return P.Frame(P.VER, f.type, f.session, f.seq, pt)

    def seal_raw(self, msg_type, payload, session, seq):
        """Gönderilmeden mühürlenmiş çerçeve baytları (FI testleri: aynı SEQ ile yeniden gönderim, değiştirme, tekrar)."""
        if msg_type != P.MSG_HELLO:
            self.rsp.wait(0.3)                  # HELLO gönderildiyse kart alan ucu yeni anahtara geçti: cevabı bekle
        with self.slock:
            if msg_type == P.MSG_HELLO:
                self.npc = os.urandom(8)
                self.rsp.clear()
                return self.ls_tx.hello(seq, self.npc)
            return self.ls_tx.seal(self.LSM.DIR_PC, msg_type, session, seq, bytes(payload))

    def send(self, msg_type, payload=b"", session=None):
        s = self.session if session is None else session
        self.seq = (self.seq + 1) & 0xFFFF
        b = self.seal_raw(msg_type, payload, s, self.seq) if self.secure else P.encode(msg_type, s, self.seq, payload)
        if b is None:
            return                              # oturum anahtarı yok (HELLO cevabı gelmedi): gönderilmez
        self._log("tx", P.Frame(P.VER, msg_type, s, self.seq, bytes(payload)))
        try:
            self.t.write(b)
        except Exception as e:  # pyserial SerialTimeoutException (main'de write_timeout): sınırsız beklememek için
            if type(e).__name__ != "SerialTimeoutException":
                raise
            raise WriteStalled("PC -> kart yazma 2 s'de bitmedi") from e

    def wait(self, pred, timeout):
        """pred(frame) doğru olan ilk çerçeve (zaman, çerçeve); yoksa (None, None). Diğerleri atılır."""
        end = time.monotonic() + timeout
        while True:
            left = end - time.monotonic()
            if left <= 0:
                return None, None
            try:
                t, f = self.q.get(timeout=left)
            except queue.Empty:
                return None, None
            if pred(f):
                return t, f

    def drain(self):
        while not self.q.empty():
            self.q.get_nowait()

    def hello(self, timeout=0.5):
        """HELLO gönderir; cevap gelirse (sözlük, kart oturumu), gelmezse (None, None)."""
        self.send(P.MSG_HELLO, b"P\x01\x00", session=0)
        _, f = self.wait(lambda x: x.type == P.MSG_HELLO_RSP, timeout)
        if f is None:
            return None, None
        self.session = f.session
        return P.parse_hello_rsp(f.payload), f.session

    def test(self, test, op=0, arg=b"", timeout=2.0, final_timeout=None):
        """TEST_REQ gönderir; (durum, veri sözlüğü) döner. STARTED gelirse sonucu final_timeout kadar bekler."""
        self.send(P.MSG_TEST_REQ, P.test_req(test, op, arg))
        match = lambda x: x.type == P.MSG_TEST_RSP and x.payload[0] == test and x.payload[1] == op  # noqa: E731
        _, f = self.wait(match, timeout)
        if f is None:
            return None, None
        _, _, status, data = P.parse_test_rsp(f.payload)
        if status == P.TST_STARTED:
            _, f = self.wait(match, final_timeout or timeout)
            if f is None:
                return None, None
            _, _, status, data = P.parse_test_rsp(f.payload)
        if status in (P.TST_OK, P.TST_FAIL, P.TST_NO_DEVICE) and (test, op) in P.LAYOUTS:
            return status, P.parse_data(test, op, data)
        return status, {"raw": data.hex()}

    def close(self):
        self.stop = True
        self.th.join(timeout=1.0)
        self.t.close()
        self.raw.close()


class WriteStalled(Exception):
    """ST-LINK VCP PC'den veri kabul etmiyor (H-25: 04.12 soak'ta yazma sonsuza kadar bekledi)."""


class Report:
    def __init__(self):
        self.items = []

    def check(self, name, ok, why="", data=None):
        self.items.append({"name": name, "pass": bool(ok), "why": why, "data": data})
        print(("PASS %s" % name) if ok else ("FAIL %s: %s" % (name, why)), flush=True)
        return ok

    def skip(self, name, why):
        self.items.append({"name": name, "pass": None, "why": why})
        print("SKIP %s: %s" % (name, why), flush=True)

    def failed(self):
        return any(i["pass"] is False for i in self.items)


def ask(prompt, interactive):
    if not interactive:
        return None
    try:
        return input(prompt + " [e/h]: ").strip().lower().startswith("e")
    except EOFError:
        return None


def hw01(L, R, window_s):
    # PC referansı perf_counter: Windows'ta monotonic 15,6 ms adımlı, 10 s'de %0,16 hata verir.
    s1, a = L.test(P.TEST_CLOCK)
    t1 = time.perf_counter()
    if s1 is None:
        return R.check("HW-01", False, "CLOCK cevabı yok")
    for k, v in CLOCKS.items():
        R.check("HW-01 %s" % k, a[k] == v, "%d, beklenen %d" % (a[k], v))
    R.check("HW-01 flash_latency", a["flash_latency"] == 7, "%d" % a["flash_latency"])
    R.check("HW-01 overdrive", a["overdrive"] == 1, "over-drive kapalı")
    time.sleep(window_s)
    s2, b = L.test(P.TEST_CLOCK)
    t2 = time.perf_counter()
    if s2 is None:
        return R.check("HW-01 TIM2", False, "ikinci CLOCK cevabı yok")
    tim = ((b["tim2"] - a["tim2"]) & 0xFFFFFFFF) / 1e6
    pc = t2 - t1
    err = (tim - pc) / pc
    R.check("HW-01 TIM2 = PC saati ± %0,1", abs(err) < 0.001, "sapma %.4f %%" % (err * 100),
            {"tim2_s": tim, "pc_s": pc, "err_pct": err * 100})


def link_stats(L):
    s, d = L.test(P.TEST_LINK)
    return d if s == P.TST_OK else None


def hw02(L, R, n):
    crc0 = L.reader.crc_err                 # kart SEIS'i sürekli yollar: oturum başındaki yarım çerçeve sayılmasın
    before = link_stats(L)
    if before is None:
        return R.check("HW-02", False, "LINK cevabı yok")
    got = 0
    rnd = random.Random(2)
    for _ in range(n):
        d, _ = L.hello(timeout=0.5)
        if d is not None:
            got += 1
        time.sleep(rnd.uniform(0.0, 0.005))
    after = link_stats(L)
    if after is None:
        return R.check("HW-02", False, "ikinci LINK cevabı yok")
    diff = {k: (after[k] - before[k]) & 0xFFFFFFFF for k in after if k != "rx_stream_max"}
    R.check("HW-02 HELLO_RSP sayısı", got == n, "%d / %d" % (got, n))
    R.check("HW-02 kart HELLO sayısı", diff["hello"] == n, "%d" % diff["hello"])
    for k in ("crc_err", "len_err", "rx_drops", "rx_errors", "frame_timeouts", "frame_loss_drop", "tx_timeouts", "tx_q_full"):
        R.check("HW-02 %s = 0" % k, diff[k] == 0, "%d" % diff[k])
    R.check("HW-02 PC tarafında CRC hatası 0", L.reader.crc_err == crc0, "%d" % (L.reader.crc_err - crc0),
            {"diff": diff, "rx_stream_max": after["rx_stream_max"]})


def hw03(L, R):
    s, d = L.test(P.TEST_SDRAM, timeout=2.0, final_timeout=60.0)
    if s is None:
        return R.check("HW-03", False, "SDRAM sonucu gelmedi")
    R.check("HW-03 SDRAM 0 hata", s == P.TST_OK and d["errors"] == 0,
            "faz %d, %d hata, ilk 0x%08X (beklenen 0x%08X, okunan 0x%08X)" % (d["phase"], d["errors"], d["first_addr"], d["expect"], d["got"]), d)


def hw04(L, R, interactive):
    s, d = L.test(P.TEST_LTDC, timeout=2.0, final_timeout=10.0)
    if s is None:
        return R.check("HW-04", False, "LTDC sonucu gelmedi")
    hz = d["frames"] / (d["window_us"] / 1e6) if d["window_us"] else 0.0
    R.check("HW-04 VSYNC 59 ± 1 Hz", 58.0 <= hz <= 60.0, "%.2f Hz" % hz, d)
    seen = ask("HW-04: LCD'de 8 renk çubuğu ve 16 piksellik beyaz/siyah ızgara kaymasız görünüyor mu?", interactive)
    if seen is None:
        R.skip("HW-04 görüntü", "göz kontrolü yapılmadı (--no-prompt); fotoğrafla kanıtlanmalı")
    else:
        R.check("HW-04 görüntü", seen, "kullanıcı desenin bozuk olduğunu söyledi")


def hw05(L, R):
    s, d = L.test(P.TEST_DMA2D, timeout=2.0, final_timeout=10.0)
    if s is None:
        return R.check("HW-05", False, "DMA2D sonucu gelmedi")
    R.check("HW-05 hata 0", d["errors"] == 0 and d["chain_n"] == 300, "hata %d, zincir %d" % (d["errors"], d["chain_n"]))
    R.check("HW-05 FILL < 3 ms", d["fill_us"] < 3000, "%d us" % d["fill_us"])
    # 06.12.2026: SDRAM 108 -> 72 MHz (H-92) kopyayı 1,5 kat uzattı (4,07 -> 6,02 ms). 522 KB okuma + yazma, 144 MB/s tepe:
    # en az 3,6 ms; ölçülen verimle 6,0 ms. Sınır %15 payla 7 ms; ekranın asıl gereği 30 kare/s (LCD-D2) ayrıca ölçülür.
    R.check("HW-05 COPY < 7 ms", d["copy_us"] < 7000, "%d us" % d["copy_us"])
    R.check("HW-05 300 karıştırma < 4 ms", d["chain_us"] < 4000, "%d us" % d["chain_us"], d)
    # 0 µs olamaz: DWT saymıyor demektir (H-27, enerji sonrası kilitli DWT); üst sınırlar tek başına bunu geçirir
    R.check("HW-05 süreler ölçüldü (DWT)", min(d["fill_us"], d["copy_us"], d["chain_us"]) > 0,
            "FILL %d, COPY %d, karıştırma %d us" % (d["fill_us"], d["copy_us"], d["chain_us"]))


def hw06(L, R):
    s, d = L.test(P.TEST_IMU, timeout=2.0, final_timeout=20.0)
    if s is None:
        return R.check("HW-06", False, "IMU sonucu gelmedi")
    R.check("HW-06 WHO_AM_I", d["who_am_i"] in WHO_OK, "0x%02X" % d["who_am_i"])
    if d["init_ok"] == 0:
        return R.check("HW-06 IMU başlatma", False, "IMU yok ya da geri okuma tutmadı")
    per10 = d["drdy"] * 10e6 / d["window_us"] if d["window_us"] else 0.0
    R.check("HW-06 10 s'de 10000 ± 50 DRDY", 9950 <= per10 <= 10050, "%.0f" % per10, d)


def hw07(L, R, seconds):
    crc0 = L.reader.crc_err
    L.send(P.MSG_TEST_REQ, P.test_req(P.TEST_SOAK, 0, struct.pack(">H", seconds)))
    match0 = lambda x: x.type == P.MSG_TEST_RSP and x.payload[0] == P.TEST_SOAK and x.payload[1] == 0  # noqa: E731
    _, f = L.wait(match0, 2.0)
    if f is None or f.payload[2] != P.TST_STARTED:
        return R.check("HW-07", False, "SOAK başlamadı (%s)" % (P.STATUS_NAME.get(f.payload[2]) if f else "cevap yok"))
    rnd = random.Random(7)
    sent = ok = bad = 0
    final = None
    end = time.monotonic() + seconds + 10.0
    while time.monotonic() < end and final is None:
        payload = bytes(rnd.getrandbits(8) for _ in range(rnd.randint(1, 114)))
        L.send(P.MSG_TEST_REQ, P.test_req(P.TEST_SOAK, 1, payload))
        sent += 1
        while True:
            _, g = L.wait(lambda x: x.type == P.MSG_TEST_RSP and x.payload[0] == P.TEST_SOAK, 1.0)
            if g is None:
                break
            if g.payload[1] == 0:
                final = g
                break
            if g.payload[3:] == payload:
                ok += 1
            else:
                bad += 1
            break
    if final is None:
        return R.check("HW-07", False, "SOAK sonucu gelmedi")
    if len(final.payload) == 3:             # BUSY (SPI2 devralınamadı) ya da hata: veri yok
        return R.check("HW-07", False, "SOAK sonucu veri taşımıyor: %s" % P.STATUS_NAME.get(final.payload[2], final.payload[2]))
    d = P.parse_data(P.TEST_SOAK, 0, final.payload[3:])
    st = final.payload[2]
    R.check("HW-07 IMU var", st != P.TST_NO_DEVICE, "IMU başlatılamadı: SPI kısmı sınanmadı")
    R.check("HW-07 SPI hata 0", d["spi_errors"] == 0, "%d" % d["spi_errors"])
    jump = ""
    if d["temp_jumps"] > 0:
        pv, cu = d["jump_prev"], d["jump_cur"]
        diff = [i for i in range(14) if pv[i] != cu[i]]
        t_pv = int.from_bytes(pv[6:8], "big", signed=True)
        t_cu = int.from_bytes(cu[6:8], "big", signed=True)
        bits = [bin(pv[i] ^ cu[i]).count("1") for i in range(6, 8)]
        jump = (" · ilk sıçrama blok %d: sıcaklık %d -> %d (fark %d), sıcaklık baytlarında değişen bit %s; önceki %s, sıçrama %s"
                % (d["jump_block"], t_pv, t_cu, t_cu - t_pv, bits, pv.hex(" "), cu.hex(" ")))   # H-28
    R.check("HW-07 sıcaklık sıçraması 0", d["temp_jumps"] == 0, "%d%s" % (d["temp_jumps"], jump))
    R.check("HW-07 SPI blok sayısı", d["blocks"] >= seconds * 500, "%d blok / %d s" % (d["blocks"], seconds))
    R.check("HW-07 yankı bozulması 0", bad == 0 and ok > 0, "%d bozuk, %d doğru, %d gönderilen" % (bad, ok, sent))
    R.check("HW-07 PC CRC hatası 0", L.reader.crc_err == crc0, "%d" % (L.reader.crc_err - crc0),
            dict(d, echo_ok=ok, echo_bad=bad, echo_sent=sent, jump_prev=d["jump_prev"].hex(), jump_cur=d["jump_cur"].hex(),
                 rx_buf="0x%08X" % d["rx_buf"], tx_buf="0x%08X" % d["tx_buf"], spi_buf="0x%08X" % d["spi_buf"]))


def reset_info(L):
    s, d = L.test(P.TEST_RESET, 0)
    return d if s == P.TST_OK else None


def wait_reboot(L, old_session, t0, timeout):
    """Oturum değişene kadar 20 ms'de bir HELLO; (yeni HELLO_RSP, geçen s) ya da (None, None)."""
    end = t0 + timeout
    while time.monotonic() < end:
        d, s = L.hello(timeout=0.05)
        if d is not None and s != old_session:
            return d, time.monotonic() - t0
        time.sleep(0.02)
    return None, None


def hw08(L, R, interactive):
    h, sess = L.hello()
    info0 = reset_info(L)
    if h is None or info0 is None:
        return R.check("HW-08", False, "HELLO / RESET_INFO cevabı yok")
    flags0 = P.csr_names(info0["reset_flags"])
    if info0["was_valid"] == 1:
        R.check("HW-08 kayıt geçerli", True, "")
    elif ("POR" in flags0) or ("BOR" in flags0):
        # Enerji yeni geldi: yedek SRAM pilsiz silinir, kayıt bu açılışta kuruldu (beklenen). Sonraki adımlar
        # yazılım/IWDG resetinde kaydın sağ çıktığını sınar.
        R.check("HW-08 kayıt geçerli", info0["boot_count"] == 1,
                "enerji sonrası ilk açılış: sayaç %d, beklenen 1" % info0["boot_count"])
    else:
        R.check("HW-08 kayıt geçerli", False, "enerji kesilmeden kayıt geçersiz çıktı (bayraklar %s)" % flags0)
    # WD-02: IWDG başlangıcından ilk beslemeye; IWDG en kısa 1,36 s. 0 ise DWT saymıyor (H-27)
    R.check("HW-08 ilk besleme süresi 0-1360 ms", 0 < info0["first_feed_ms"] < 1360, "%d ms" % info0["first_feed_ms"])
    count = info0["boot_count"]

    def step(name, op, flag, reason_ok, timing):
        nonlocal sess, count
        L.drain()
        st, _ = L.test(P.TEST_RESET, op)
        t0 = time.monotonic()
        if st != P.TST_OK:
            return R.check(name, False, "komut kabul edilmedi")
        h2, dt = wait_reboot(L, sess, t0, IWDG_MAX_S + 3.0)
        if h2 is None:
            return R.check(name, False, "kart yeniden açılmadı")
        sess = L.session
        info = reset_info(L)
        flags = P.csr_names(h2["reset_flags"])
        R.check(name + " bayrak " + flag, flag in flags, "bayraklar %s" % flags)
        R.check(name + " açılış sayacı +1", info["boot_count"] == count + 1, "%d -> %d" % (count, info["boot_count"]))
        R.check(name + " önceki neden", h2["prev_reason"] in reason_ok,
                P.REASON_NAME[h2["prev_reason"]] if h2["prev_reason"] < len(P.REASON_NAME) else str(h2["prev_reason"]))
        if timing:
            # son besleme komuttan en çok 100 ms önce olabilir: alt sınır SUP periyodu kadar gevşek
            R.check(name + " süre 1,36-3,77 s", IWDG_MIN_S - 0.1 <= dt <= IWDG_MAX_S + BOOT_MARGIN_S, "%.3f s" % dt)
        count = info["boot_count"]
        return info

    step("HW-08 yazılım reseti", 2, "SFT", (P.REASON_NAME.index("STARTUP"), P.REASON_NAME.index("NONE")), False)
    step("HW-08 IWDG (besleme kesildi)", 1, "IWDG", (P.REASON_NAME.index("STARTUP"), P.REASON_NAME.index("NONE")), True)
    info = step("HW-08 fatal", 3, "IWDG", (P.REASON_NAME.index("ASSERT"),), False)
    if info:
        R.check("HW-08 fatal dosya adı", info["fault_file"].endswith("bringup.c"), info["fault_file"])
    info = step("HW-08 HardFault", 4, "IWDG", (P.REASON_NAME.index("HARDFAULT"),), False)
    if info:
        R.check("HW-08 HardFault CFSR", info["cfsr"] != 0, "CFSR 0x%08X" % info["cfsr"], info)
        R.check("HW-08 ardışık IWDG 3 -> MAINT", info["iwdg_streak"] >= 3, "streak %d" % info["iwdg_streak"])

    pressed = ask("HW-08: karttaki siyah RESET düğmesine bas, sonra Enter'a basıp 'e' yaz", interactive)
    if pressed is None:
        R.skip("HW-08 NRST", "düğme testi yapılmadı (--no-prompt)")
        return
    h3, _ = wait_reboot(L, sess, time.monotonic(), 10.0)
    if h3 is None:
        return R.check("HW-08 NRST", False, "kart yeniden açılmadı")
    sess = L.session
    R.check("HW-08 NRST bayrak PIN", "PIN" in P.csr_names(h3["reset_flags"]) and "IWDG" not in P.csr_names(h3["reset_flags"]),
            str(P.csr_names(h3["reset_flags"])))
    R.check("HW-08 NRST streak 0", h3["boot_streak"] == 0, "%d" % h3["boot_streak"])


def leave_clean(L):
    """Ardışık IWDG sayacını sıfırlamak için yazılım reseti; kart bring-up'ta kalır."""
    h, sess = L.hello()
    if h is None:
        return
    st, _ = L.test(P.TEST_RESET, 2)
    if st == P.TST_OK:
        wait_reboot(L, sess, time.monotonic(), 3.0)


def run(transport, args, out_dir):
    os.makedirs(out_dir, exist_ok=True)
    if hasattr(transport, "reset_input_buffer"):
        transport.reset_input_buffer()      # port açılmadan önce biriken çerçeveler (SEIS akışı) atılır
    L = Link(transport, os.path.join(out_dir, "raw.jsonl"))
    R = Report()
    try:
        h, sess = L.hello(timeout=1.0)
        if h is None:
            R.check("HELLO", False, "kart cevap vermiyor (port, baud, firmware?)")
            return R
        print("Kart: %s %s, oturum 0x%04X, önceki neden %s, bayraklar %s" % (
            h["fw_name"], h["fw_ver"], sess, P.REASON_NAME[h["prev_reason"]] if h["prev_reason"] < len(P.REASON_NAME) else h["prev_reason"],
            P.csr_names(h["reset_flags"])))
        R.check("HELLO bring-up firmware'i", (h["flags"] & 0x10) != 0, "HELLO_RSP flags.b4 yok: ürün firmware'i yüklü olabilir", h)
        wanted = TESTS if args.test == "all" else [t.strip().upper() for t in args.test.split(",")]
        for t in wanted:
            if t == "HW-01":
                hw01(L, R, args.clock_s)
            elif t == "HW-02":
                hw02(L, R, args.hello_n)
            elif t == "HW-03":
                hw03(L, R)
            elif t == "HW-04":
                hw04(L, R, not args.no_prompt)
            elif t == "HW-05":
                hw05(L, R)
            elif t == "HW-06":
                hw06(L, R)
            elif t == "HW-07":
                hw07(L, R, args.soak_s)
            elif t == "HW-08":
                hw08(L, R, not args.no_prompt)
            else:
                R.check(t, False, "bilinmeyen test")
        if "HW-08" in wanted:
            leave_clean(L)
    except WriteStalled as e:
        R.check("VCP yazma", False, "%s: ST-LINK sanal seri portu takıldı; USB kablosunu çıkarıp tak" % e)
    finally:
        L.close()
        with open(os.path.join(out_dir, "summary.json"), "w", encoding="utf-8") as f:
            json.dump(R.items, f, ensure_ascii=False, indent=1, default=str)
    return R


def main(argv=None):
    ap = argparse.ArgumentParser(description="STM32F746G-DISCO bring-up testleri HW-01..08")
    ap.add_argument("--port", required=True, help="ST-LINK sanal seri portu, ör. COM5")
    ap.add_argument("--baud", type=int, default=1000000)
    ap.add_argument("--test", default="all", help="all ya da virgüllü liste: HW-01,HW-03")
    ap.add_argument("--soak-s", type=int, default=600, help="HW-07 süresi (s), 1..3600")
    ap.add_argument("--clock-s", type=float, default=10.0, help="HW-01 iki ölçüm arası (s)")
    ap.add_argument("--hello-n", type=int, default=10000, help="HW-02 HELLO sayısı")
    ap.add_argument("--no-prompt", action="store_true", help="göz ve düğme kontrollerini atla")
    ap.add_argument("--out", default="results", help="sonuç klasörünün üst klasörü")
    args = ap.parse_args(argv)
    import serial  # noqa: E402  (yalnız gerçek kartta gerekir)
    tr = serial.Serial(args.port, args.baud, timeout=0.05, write_timeout=2.0)
    out_dir = os.path.join(args.out, datetime.datetime.now().strftime("%Y%m%d_%H%M%S") + "_bringup")
    R = run(tr, args, out_dir)
    print("Sonuçlar: %s" % out_dir)
    sys.exit(1 if R.failed() else 0)


if __name__ == "__main__":
    main()
