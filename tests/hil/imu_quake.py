"""IMU deprem yolu kart testleri (A-21, docs/11 7, docs/19_Algoritmalar/00_mimari ve A21_sismik).
Kullanım (PC'de, kart ST-LINK USB ile bağlı, imu_task'lı bring-up firmware'i yüklü):
  python tests/hil/imu_quake.py --port COM6                       otomatik testler (kart masada, dokunmayın)
  python tests/hil/imu_quake.py --port COM6 --test IMU-Q1         etkileşimli: betiğin yazdığını yapın
Otomatik: IMU-S0 akış, IMU-Q0 sakin, IMU-M1 eşik tablosu, PF-04 + ARCH-01 (60 s), ARCH-02, ARCH-03, IMU-C1.
Etkileşimli (elle): IMU-Q1 sallama, IMU-Q2 vurma, IMU-T1 eğme, DT-01 A_FULL ölçümü.
Kartı programlamaz. Her kontrol "PASS <ad>" ya da "FAIL <ad>: neden"; çerçeveler results/<tarih>_imu/raw.jsonl,
özet summary.json. Bir kontrol kalırsa çıkış kodu 1.
"""
import argparse
import datetime
import json
import os
import struct
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", ".."))
sys.path.insert(0, HERE)
from pc import protocol as P  # noqa: E402
import bringup as B  # noqa: E402

AUTO = ["IMU-S0", "IMU-M1", "PF-04", "ARCH-02", "ARCH-03", "IMU-C1", "IMU-Q0"]
MANUAL = ["IMU-Q1", "IMU-Q2", "IMU-T1", "DT-01"]


class ImuLink(B.Link):
    """Link + SEIS ve QUAKE çerçevelerinin zaman damgalı kaydı (bekleme sırasında atılan çerçeveler de kaybolmaz)."""

    def __init__(self, transport, raw_path):
        self.seis = []
        self.quakes = []
        transport.reset_input_buffer()          # port açılmadan önce biriken eski SEIS'ler bu koşuya karışmasın
        super().__init__(transport, raw_path)

    def _log(self, direction, f):
        if direction == "rx" and f.type == P.MSG_SEIS:
            self.seis.append((time.monotonic(), P.parse_seis(f.payload)))
            return                                  # 20 Hz: ham kayda yazılmaz (özet summary.json'da)
        if direction == "rx" and f.type == P.MSG_QUAKE:
            self.quakes.append((time.monotonic(), P.parse_quake(f.payload)))
        super()._log(direction, f)

    def request(self, test, op, arg=b"", timeout=2.0):
        """TEST_REQ gönderir, ilk TEST_RSP'nin durumunu döner (STARTED sonrası ayrı sonuç beklenmez)."""
        self.send(P.MSG_TEST_REQ, P.test_req(test, op, arg))
        _, f = self.wait(lambda x: x.type == P.MSG_TEST_RSP and x.payload[0] == test and x.payload[1] == op, timeout)
        if f is None:
            return None, b""
        _, _, status, data = P.parse_test_rsp(f.payload)
        return status, data


def stats(L):
    s, d = L.test(P.TEST_SEIS, 2)
    return d if s == P.TST_OK else None


def seis_since(L, t0):
    return [s for t, s in L.seis if t >= t0]


def imu_s0(L, R):
    """Akış: 5 s'de ~100 SEIS, blok hızı ~100/s, hata sayaçları artmaz."""
    a = stats(L)
    t0 = time.monotonic()
    time.sleep(5.0)
    b = stats(L)
    ts = [t for t, _ in L.seis if t >= t0 + 0.5]       # ilk 0,5 s: bekleyen çerçeveler toplu gelebilir
    n = len(ts)
    hz = (n - 1) / (ts[-1] - ts[0]) if n > 2 and ts[-1] > ts[0] else 0.0
    if a is None or b is None:
        return R.check("IMU-S0", False, "IMU sayaçları okunamadı")
    R.check("IMU-S0 IMU var", b["imu_ok"] == 1 and b["who_am_i"] in B.WHO_OK, "imu_ok %d WHO_AM_I 0x%02X" % (b["imu_ok"], b["who_am_i"]))
    R.check("IMU-S0 SEIS 20 Hz", 19.0 <= hz <= 21.0, "%.2f Hz (%d çerçeve)" % (hz, n), {"seis_hz": hz})
    last = L.seis[-1][1] if L.seis else {}
    R.check("IMU-S0 jiro bias hazır (yer çekimi quaternion ile)", bool(last.get("bias_ready")),
            "SEIS bias biti yok: yer çekimini yalnız DC engelleyici siliyor (eğme sarsıntı sayılır)")
    rate = (b["blocks"] - a["blocks"]) / 5.0
    R.check("IMU-S0 blok 100/s", 97 <= rate <= 103, "%.1f blok/s" % rate, {"blocks_per_s": rate})
    pts = (b["points"] - a["points"]) / 5.0
    R.check("IMU-S0 nokta 1000/s", 970 <= pts <= 1030, "%.0f nokta/s" % pts, {"points_per_s": pts})
    for k in ("drdy_timeouts", "spi_errors", "fifo_slips", "quake_drops"):
        R.check("IMU-S0 %s artmadı" % k, b[k] == a[k], "%d -> %d" % (a[k], b[k]))
    return True


def imu_m1(L, R):
    """Kartın M eşik tablosu host hesabıyla aynı mı (kartta -fsingle-precision-constant ve ARM libm)."""
    vals = []
    full = None
    for part in range(3):
        s, data = L.request(P.TEST_SEIS, 3, bytes([part]))
        if s != P.TST_OK:
            return R.check("IMU-M1", False, "eşik parçası %d okunamadı (durum %s)" % (part, s))
        p, full, thr = P.parse_thr(data)
        vals += thr
    host = P.seis_thresholds(full)
    bits = lambda x: struct.unpack("<I", struct.pack("<f", x))[0]  # noqa: E731
    diff = [abs(bits(vals[k]) - bits(host[k])) for k in range(70)]
    exact = sum(1 for d in diff if d == 0)
    R.check("IMU-M1 eşik tablosu (A_FULL %d mg)" % full, len(vals) == 70 and max(diff) <= 1,
            "70 eşikten %d bit bit aynı, en büyük fark %d ulp" % (exact, max(diff)),
            {"full_mg": full, "exact": exact, "max_ulp": max(diff)})
    print("     70 eşikten %d bit bit aynı, en büyük fark %d ulp" % (exact, max(diff)))
    return True


def pf04_arch01(L, R, seconds):
    """60 s: PC sürekli HELLO gönderirken (RX yükü) imu_task çalışır; blok süresi ve bağlantı sayaçları."""
    a = stats(L)
    la = B.link_stats(L)
    end = time.monotonic() + seconds
    sent = got = 0
    while time.monotonic() < end:
        L.send(P.MSG_HELLO, b"P\x01\x00", session=0)
        sent += 1
        _, f = L.wait(lambda x: x.type == P.MSG_HELLO_RSP, 0.5)
        got += f is not None
    b = stats(L)
    lb = B.link_stats(L)
    if None in (a, b, la, lb):
        return R.check("PF-04", False, "sayaçlar okunamadı")
    R.check("PF-04 blok süresi ≤ 100 us", b["block_us_max"] <= 100, "en büyük %d us (son %d us)" % (b["block_us_max"], b["block_us_last"]),
            {"block_us_max": b["block_us_max"], "block_us_last": b["block_us_last"]})
    R.check("PF-04 FIFO yeniden eşitleme yok", b["fifo_resyncs"] == a["fifo_resyncs"], "%d -> %d" % (a["fifo_resyncs"], b["fifo_resyncs"]))
    R.check("PF-04 kayma yok", b["fifo_slips"] == a["fifo_slips"], "%d -> %d" % (a["fifo_slips"], b["fifo_slips"]))
    R.check("ARCH-01 HELLO cevapları", got == sent, "%d / %d" % (got, sent), {"hello": sent})
    for k in ("crc_err", "rx_drops", "rx_errors", "frame_loss_drop", "tx_q_full", "tx_timeouts"):
        R.check("ARCH-01 %s = 0" % k, lb[k] == la[k], "%d -> %d" % (la[k], lb[k]))
    return True


def arch02(L, R):
    """imu_task çalışırken HW-06: duraklatma ≤ 50 ms, test geçer, sonra IMU yeniden akar."""
    a = stats(L)
    s, d = L.test(P.TEST_IMU, 0, timeout=2.0, final_timeout=15.0)
    R.check("ARCH-02 HW-06 geçti", s == P.TST_OK and d.get("who_am_i") in B.WHO_OK and abs(d.get("drdy", 0) - 10000) <= 50,
            "durum %s, %s" % (s, d))
    time.sleep(1.0)
    b = stats(L)
    time.sleep(2.0)
    c = stats(L)
    if None in (a, b, c):
        return R.check("ARCH-02", False, "sayaçlar okunamadı")
    R.check("ARCH-02 duraklatma ≤ 50 ms", b["pauses"] == a["pauses"] + 1 and b["pause_us_last"] <= 50000,
            "%d duraklatma, bu %d us (açılıştan beri en uzun %d us)" % (b["pauses"] - a["pauses"], b["pause_us_last"], b["pause_us_max"]),
            {"pause_us_last": b["pause_us_last"], "pause_us_max": b["pause_us_max"]})
    R.check("ARCH-02 IMU yeniden akıyor", c["imu_ok"] == 1 and 190 <= c["blocks"] - b["blocks"] <= 210,
            "2 s'de %d blok" % (c["blocks"] - b["blocks"]))
    return True


def arch03(L, R):
    """Her task'ın stack'inde ≥ %25 boş; heap en düşük değeri."""
    s, d = L.test(P.TEST_TASKS, 0)
    if s != P.TST_OK:
        return R.check("ARCH-03", False, "TEST_TASKS cevabı yok (durum %s)" % s)
    for name in ("sup", "link", "tx", "worker", "imu", "display"):
        free, size = d[name + "_free"], d[name + "_size"]
        if free == 0xFFFFFFFF:
            R.skip("ARCH-03 %s" % name, "modül yok")
            continue
        R.check("ARCH-03 %s stack ≥ %%25 boş" % name, free * 4 >= size, "%d / %d word boş (%%%d)" % (free, size, 100 * free // size),
                {"free_words": free, "size_words": size})
    # H-108: bütün RTOS nesneleri statik, heap'ten hiç bellek alınmaz. heap_4 sayaçları ilk tahsise kadar 0 kalır: 0 / 0
    # "heap hiç kullanılmadı" demektir (tükenme değil; tükenen tahsis malloc-failed kancasıyla fatal ve reset olur).
    unused = d["heap_free"] == 0 and d["heap_min"] == 0
    R.check("ARCH-03 heap", d["heap_min"] > 0 or unused,
            "heap kullanılmıyor (statik nesneler)" if unused else "boş %d B, en düşük %d B" % (d["heap_free"], d["heap_min"]),
            {"heap_free": d["heap_free"], "heap_min": d["heap_min"]})
    return True


def imu_c1(L, R):
    """CAL (kart masada): BUSY görünür, sonra TAMAM; süre ölçülür."""
    a = stats(L)
    t0 = time.monotonic()
    s, _ = L.request(P.TEST_SEIS, 0)
    R.check("IMU-C1 STARTED", s == P.TST_STARTED, "durum %s" % s)
    end = t0 + 12.0
    busy_t = done_t = None
    while time.monotonic() < end and done_t is None:
        time.sleep(0.1)
        for t, x in L.seis:
            if t < t0:
                continue
            if busy_t is None and x["cal_busy"]:
                busy_t = t
            if busy_t is not None and t > busy_t and not x["cal_busy"]:
                done_t = t
                break
    b = stats(L)
    R.check("IMU-C1 CAL bandı (BUSY) görüldü", busy_t is not None, "SEIS'te cal_busy yok")
    last = L.seis[-1][1] if L.seis else {}
    ok = done_t is not None and last.get("cal_done") and b is not None and b["cal_ok"] == a["cal_ok"] + 1
    R.check("IMU-C1 TAMAM", ok, "bitiş %s, son SEIS %s" % ("yok" if done_t is None else "%.1f s" % (done_t - t0), last),
            {"busy_s": None if busy_t is None else busy_t - t0, "done_s": None if done_t is None else done_t - t0})
    if done_t is not None:
        print("     CAL: istekten %.2f s sonra BUSY, %.2f s sonra TAMAM" % (busy_t - t0, done_t - t0))
    return True


def imu_q0(L, R, t_start):
    """Masada sakin: koşu boyunca seviye 0, LEVEL_UP yok."""
    levels = [x["level"] for t, x in L.seis if t >= t_start + 1.0]
    ups = [q for t, q in L.quakes if t >= t_start and q["event"] == "LEVEL_UP"]
    m10 = max([x["m10"] for t, x in L.seis if t >= t_start] or [0])
    R.check("IMU-Q0 sakin kartta seviye 0", levels and max(levels) == 0 and not ups,
            "%d SEIS, en büyük seviye %s, LEVEL_UP %d, en büyük M %.1f" % (len(levels), max(levels or [0]), len(ups), m10 / 10),
            {"seis": len(levels), "max_m10": m10})


INTERACTIVE = False


def ready(text):
    """Etkileşimli kipte kullanıcı Enter'a basınca döner; ardından ŞİMDİ yazılır."""
    if INTERACTIVE:
        input("\n>>> %s\n    Hazır olunca Enter'a basın: " % text)
        print("    *** ŞİMDİ ***\a", flush=True)
    else:
        print(">>> %s" % text, flush=True)


def wait_events(L, t0, window, done):
    """window s boyunca olayları izler; done(olaylar) doğru olunca erken biter. (zaman, olay) listesi döner."""
    end = t0 + window
    while time.monotonic() < end:
        ev = [(t - t0, q) for t, q in L.quakes if t >= t0]
        if done(ev):
            break
        time.sleep(0.1)
    return [(t - t0, q) for t, q in L.quakes if t >= t0]


def spi_delta(L, a, name):
    """Test boyunca SPI hata ve FIFO kayma sayaçlarının farkı (sallamada kablo teması: H-28 ile ilgili)."""
    b = stats(L)
    if a is None or b is None:
        return
    d = {k: b[k] - a[k] for k in ("spi_errors", "fifo_slips", "fifo_resyncs")}
    print("     %s sırasında SPI hata %d, FIFO kayma %d, yeniden eşitleme %d" % (name, d["spi_errors"], d["fifo_slips"], d["fifo_resyncs"]))
    R_SPI.append({"test": name, **d})


R_SPI = []


def imu_q1(L, R, window):
    a0 = stats(L)
    ready("IMU-Q1: kartı elinize alın. Enter'dan sonra 3 s ORTA, ardından 3 s GÜÇLÜ sallayın ve masaya bırakın (%d s)." % window)
    t0 = time.monotonic()
    def l2_then_end(e):
        t2 = next((t for t, q in e if q["event"] == "LEVEL_UP" and q["level"] == 2), None)
        return t2 is not None and any(q["event"] == "END" and t > t2 for t, q in e)
    ev = wait_events(L, t0, window, l2_then_end)
    for t, q in ev:
        print("     %5.2f s %-10s L%d M %.1f PGA %d mg" % (t, q["event"], q["level"], q["m10"] / 10, q["pga_mg"]))
    up1 = next((t for t, q in ev if q["event"] == "LEVEL_UP" and q["level"] == 1), None)
    up2 = next((t for t, q in ev if q["event"] == "LEVEL_UP" and q["level"] == 2), None)
    down = next((t for t, q in ev if q["event"] == "LEVEL_DOWN" and up2 is not None and t > up2), None)
    end = next((t for t, q in ev if q["event"] == "END" and up2 is not None and t > up2), None)
    R.check("IMU-Q1 L1 görüldü", up1 is not None or up2 is not None, "LEVEL_UP yok")
    R.check("IMU-Q1 L2 görüldü", up2 is not None, "L2'ye çıkmadı (güçlü sallama yetmedi ya da A_FULL büyük)")
    R.check("IMU-Q1 L2'den sonra bitti (END)", end is not None, "L2'den sonra END gelmedi")
    if down is not None and end is not None:
        print("     L2→L1 ile END arası %.1f s" % (end - down))
    spi_delta(L, a0, "IMU-Q1")
    return ev


def imu_quiet(L, R, name, prompt, window):
    a0 = stats(L)
    ready("%s: Enter'dan sonra %s (%d s; bitince bekleyin)." % (name, prompt, window))
    t0 = time.monotonic()
    time.sleep(window)
    ups = [q for t, q in L.quakes if t >= t0 and q["event"] == "LEVEL_UP"]
    s = seis_since(L, t0)
    m10 = max([x["m10"] for x in s] or [0])
    R.check("%s seviye 0 kaldı" % name, not ups and all(x["level"] == 0 for x in s),
            "LEVEL_UP %d, en büyük M %.1f" % (len(ups), m10 / 10), {"max_m10": m10})
    print("     en büyük M %.1f, ONSET %d" % (m10 / 10, sum(1 for t, q in L.quakes if t >= t0 and q["event"] == "ONSET")))
    spi_delta(L, a0, name)


def dt01(L, R, window):
    """A_FULL ölçümü deprem sürerken başlamaz: kart sakinleşene kadar istek yinelenir; ölçüm başlayınca LCD alt
    şeridinde "A_FULL ÖLÇÜMÜ" bandı çıkar, kullanıcı onu görünce sallar (5 s pencerede en büyük kova tepesi)."""
    ready("DT-01: kartı masada bırakın, dokunmayın. Enter'dan sonra betik ölçümü başlatır ve 'SALLAYIN' yazar; o an kartı alıp 5 s en güçlü sallayın.")
    end = time.monotonic() + window
    s = None
    while time.monotonic() < end:
        s, _ = L.request(P.TEST_SEIS, 1)
        if s != P.TST_BUSY:
            break
        time.sleep(0.5)
    if s != P.TST_STARTED:
        return R.check("DT-01 başladı", False, "durum %s (BUSY: kart %d s içinde sakinleşmedi)" % (s, window))
    t0 = time.monotonic()
    print("\n    ******** SALLAYIN (5 s, en güçlü) ********\a\n", flush=True)
    ev = wait_events(L, t0, 15.0, lambda e: any(q["event"] == "FULL_DONE" for _, q in e))
    full = next((q for t, q in ev if q["event"] == "FULL_DONE"), None)
    # Sınırda (500 ya da 16 000 mg) çıkan değer ölçüm değil kırpmadır: 500 = pencerede sallama görülmedi.
    R.check("DT-01 A_FULL ölçüldü", full is not None and 500 < full["pga_mg"] < 16000,
            "FULL_DONE yok" if full is None else ("%d mg: alt sınır, 5 s pencerede sallama görülmedi" % full["pga_mg"]
                                                  if full["pga_mg"] <= 500 else "%d mg" % full["pga_mg"]),
            {"full_mg": None if full is None else full["pga_mg"]})
    if full is not None:
        print("     yeni A_FULL = %d mg (%.2f g)" % (full["pga_mg"], full["pga_mg"] / 1000))


def main(argv=None):
    ap = argparse.ArgumentParser(description="IMU deprem yolu kart testleri (A-21)")
    ap.add_argument("--port", required=True)
    ap.add_argument("--baud", type=int, default=1000000)
    ap.add_argument("--test", default="auto", help="auto, ya da virgüllü: " + ",".join(AUTO + MANUAL))
    ap.add_argument("--load-s", type=int, default=60, help="PF-04 / ARCH-01 süresi (s)")
    ap.add_argument("--window", type=int, default=45, help="etkileşimli testlerin süresi (s)")
    ap.add_argument("--out", default="results")
    ap.add_argument("--interactive", action="store_true", help="elle testlerde Enter beklenir (Terminal'de kullanıcı koşar)")
    args = ap.parse_args(argv)
    global INTERACTIVE
    INTERACTIVE = args.interactive
    import serial
    out_dir = os.path.join(args.out, datetime.datetime.now().strftime("%Y%m%d_%H%M%S") + "_imu")
    os.makedirs(out_dir, exist_ok=True)
    tr = serial.Serial(args.port, args.baud, timeout=0.05, write_timeout=2.0)
    L = ImuLink(tr, os.path.join(out_dir, "raw.jsonl"))
    R = B.Report()
    tests = AUTO if args.test == "auto" else [x.strip() for x in args.test.split(",")]
    try:
        h, sess = L.hello()
        if h is None:
            R.check("HELLO", False, "kart cevap vermiyor")
            return 1
        print("Kart: %s %s, oturum 0x%04X" % (h["fw_name"], h["fw_ver"], sess))
        t_start = time.monotonic()
        for name in tests:
            if name == "IMU-S0":
                imu_s0(L, R)
            elif name == "IMU-M1":
                imu_m1(L, R)
            elif name == "PF-04":
                pf04_arch01(L, R, args.load_s)
            elif name == "ARCH-02":
                arch02(L, R)
            elif name == "ARCH-03":
                arch03(L, R)
            elif name == "IMU-C1":
                imu_c1(L, R)
            elif name == "IMU-Q0":
                imu_q0(L, R, t_start)
            elif name == "IMU-Q1":
                imu_q1(L, R, args.window)
            elif name == "IMU-Q2":
                imu_quiet(L, R, "IMU-Q2", "kartı masaya 5 kez, 1-2 s arayla hafifçe vurun", args.window)
            elif name == "IMU-T1":
                imu_quiet(L, R, "IMU-T1", "kartı yavaşça (2-3 s'de) 90° eğin, 5 s tutun, yavaşça geri koyun", args.window)
            elif name == "DT-01":
                dt01(L, R, args.window)
            else:
                R.check(name, False, "bilinmeyen test")
        st = stats(L)
        summary = {"tests": tests, "items": R.items, "stats_end": st, "seis_n": len(L.seis),
                   "quakes": [(round(t - t_start, 3), q) for t, q in L.quakes],
                   # SEIS izi: zaman, seviye, 1 s M, örnek sayacı, son dört 50 ms örneği (255 = M 7)
                   "spi": R_SPI,
                   "seis": [(round(t - t_start, 3), x["level"], x["m10"], x["samples"], x["v"]) for t, x in L.seis]}
        with open(os.path.join(out_dir, "summary.json"), "w", encoding="utf-8") as f:
            json.dump(summary, f, ensure_ascii=False, indent=1, default=str)
        print("Sonuçlar: %s" % out_dir)
    finally:
        L.close()
    return 1 if R.failed() else 0


if __name__ == "__main__":
    sys.exit(main())
