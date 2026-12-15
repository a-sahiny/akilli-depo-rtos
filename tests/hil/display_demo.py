"""Ekran modülü kart testi (LCD-D1, LCD-D2; 10_Ekran 7). Kart COM portundan ve ST-LINK SWD'den aynı anda erişilir.

Test koşulları:
  LCD-D1 açılış: yazılım reseti sonrası PC sahne göndermeden 2 s içinde kare çizilmiş (frames > 0), panel ve arka ışık
         pinleri 1, DMA2D/VSYNC hatası 0; LCD'nin okuduğu tampon (SWD ile SDRAM'den) host'un varsayılan sahne
         çizimiyle (tests/host/build/scene_test --default) bayt bayt aynı
  LCD-D2 canlı akış: yazılım reseti sonrası N = 20 x süre rastgele sahne (scene_test --gen) 20 Hz'de R/S/P olarak
         gönderilir; kart: yayımlanan sahne = N, çözme hatası 0, eşleşmeyen 0, DMA2D/VSYNC hatası 0, düşen işlem 0,
         >= 20 kare/s, son çizilen seq = N; LCD'nin okuduğu tampon host'un dizi sonu çizimiyle bayt bayt aynı
  Her iki testte (06.12.2026): kart sahnenin deprem kısmını (seviye, M, sarsıntı, sismograf, IMU biti, alt şerit) kendi
  IMU'sundan doldurur (display.c seis_overlay); bu yüzden LCD, kartın RAM'indeki çizilen sahnenin (draw, SWD ile okunur)
  host çizimiyle karşılaştırılır, kartın sahnesi de gönderilen sahneyle (IMU alanları dışında) karşılaştırılır. IMU sıfır
  gösterirken ve son sahnede sarsıntı yokken iki karşılaştırma aynı sonucu verir.
Kullanım (PC'de):
  python tests/hil/display_demo.py --port COM6 [--test LCD-D1,LCD-D2] [--secs 60] [--out results]
Önkoşul: mingw32-make -C tests/host (scene_test derlenmiş olmalı), STM32CubeProgrammer kurulu.
"""
import argparse
import datetime
import json
import os
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, ROOT)
sys.path.insert(0, HERE)
import bringup as B  # noqa: E402
import pc.protocol as P  # noqa: E402

CLI = r"C:\Program Files\STMicroelectronics\STM32Cube\STM32CubeProgrammer\bin\STM32_Programmer_CLI.exe"
SCENE_TEST = os.path.join(ROOT, "tests", "host", "build", "scene_test")
FB_BYTES = 480 * 272 * 2
GPIOI_ODR = 0x40022014
GPIOK_ODR = 0x40022814


def swd_read32(addr):
    out = subprocess.run([CLI, "-c", "port=SWD", "mode=HOTPLUG", "-r32", "0x%08X" % addr, "4"],
                         capture_output=True, text=True, timeout=60).stdout
    for line in out.splitlines():
        if line.startswith("0x%08X" % addr):
            return int(line.split(":")[1].split()[0], 16)
    raise RuntimeError("SWD okuma başarısız: 0x%08X" % addr)


def elf_symbol(elf, name):
    """(adres, boy) — ELF'teki sembol (arm-none-eabi-nm -S); STM32CubeIDE'nin araç zincirinden."""
    import glob
    nm = sorted(glob.glob(r"C:\ST\STM32CubeIDE_*\STM32CubeIDE\plugins\com.st.stm32cube.ide.mcu.externaltools.gnu-tools-for-stm32*\tools\bin\arm-none-eabi-nm.exe"))
    if not nm:
        raise RuntimeError("arm-none-eabi-nm bulunamadı (STM32CubeIDE)")
    out = subprocess.run([nm[-1], "-S", elf], capture_output=True, text=True, timeout=60).stdout
    for line in out.splitlines():
        f = line.split()
        if len(f) == 4 and f[3] == name:
            return int(f[0], 16), int(f[1], 16)
    raise RuntimeError("sembol yok: " + name)


def swd_dump(addr, n, path):
    r = subprocess.run([CLI, "-c", "port=SWD", "mode=HOTPLUG", "-u", "0x%08X" % addr, str(n), path],
                       capture_output=True, text=True, timeout=120)
    if not os.path.exists(path) or os.path.getsize(path) != n:
        raise RuntimeError("SWD döküm başarısız: " + r.stdout[-300:])


def host_out(*args):
    exe = SCENE_TEST + (".exe" if os.name == "nt" and os.path.exists(SCENE_TEST + ".exe") else "")
    return subprocess.run([exe] + list(args), capture_output=True, text=True, timeout=120).stdout


def host_rc(*args):
    exe = SCENE_TEST + (".exe" if os.name == "nt" and os.path.exists(SCENE_TEST + ".exe") else "")
    r = subprocess.run([exe] + list(args), capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        print("  scene_test: " + r.stderr.strip())
    return r.returncode


def host(*args):
    exe = SCENE_TEST + (".exe" if os.name == "nt" and os.path.exists(SCENE_TEST + ".exe") else "")
    r = subprocess.run([exe] + list(args), capture_output=True, text=True, timeout=120, cwd=os.path.dirname(os.path.dirname(exe)))
    if r.returncode != 0:
        raise RuntimeError("scene_test: " + r.stderr)


def compare(a_path, b_path, rotate):
    """(farklı piksel, ilk fark (x, y)) — LCD dökümü ile host görüntüsü; rotate: host 180° çevrilerek (piksel sırası ters)."""
    a = open(a_path, "rb").read()
    b = open(b_path, "rb").read()
    if rotate:
        b = b"".join(b[i:i + 2] for i in range(FB_BYTES - 2, -2, -2))
    diff = 0
    first = None
    for i in range(0, FB_BYTES, 2):
        if a[i:i + 2] != b[i:i + 2]:
            diff += 1
            if first is None:
                first = ((i // 2) % 480, (i // 2) // 480)
    return diff, first


def soft_reset(L):
    """Yazılım reseti (TEST_RESET op 2) ve yeni oturum; kart ekranı varsayılan sahneyle başlar."""
    h, sess = L.hello()
    if h is None:
        return False
    st, _ = L.test(P.TEST_RESET, 2)
    if st != P.TST_OK:
        return False
    h2, _ = B.wait_reboot(L, sess, time.monotonic(), 5.0)
    return h2 is not None


def stats(L):
    st, d = L.test(P.TEST_DISPLAY, 0)
    return d if st == P.TST_OK else None


def front_check(L, R, name, out_dir, ref, seq_ref):
    # Tampon iki karede bir yeniden çizilir (önce BG kopyası, sonra yazılar): döküm sırasında ekran dondurulur
    st, _ = L.test(P.TEST_DISPLAY, 1, b"\x01")
    if st != P.TST_OK:
        return R.check(name + " dondurma", False, "TEST_DISPLAY op 1: %s" % P.STATUS_NAME.get(st, st))
    t0 = time.monotonic()
    while time.monotonic() - t0 < 1.0:
        d = stats(L)
        if d is not None and (d["flags"] & 1):
            break
        time.sleep(0.05)
    R.check(name + " ekran donduruldu", d is not None and (d["flags"] & 1) != 0, "flags %s" % (d and d["flags"]))
    front = swd_read32(0x400168AC)               # LTDC_Layer1->CFBAR
    R.check(name + " ön tampon FB0/FB1", front in (0xC0000000, 0xC0040000), "0x%08X" % front)
    dump = os.path.join(out_dir, name + "_lcd.bin")
    swd_dump(front, FB_BYTES, dump)
    rot = (d["flags"] & 4) != 0
    diff, first = compare(dump, ref, rot)
    # kartın çizdiği sahne (display.c draw): IMU'dan gelen deprem alanları dahil; LCD onun host çizimiyle aynı olmalı
    addr, size = elf_symbol(ELF, "draw")
    host_size = int(host_out("--sizeof").strip())
    R.check(name + " sahne yapısı kartta ve host'ta aynı boy", size == host_size, "kart %d, host %d" % (size, host_size))
    raw = os.path.join(out_dir, name + "_scene.bin")
    swd_dump(addr, size, raw)
    raw_ref = os.path.join(out_dir, name + "_scene_host.bin")
    host("--render-raw", raw, raw_ref)
    rdiff, rfirst = compare(dump, raw_ref, rot)
    R.check(name + " LCD = kartın sahnesinin host çizimi (bayt bayt)", rdiff == 0, "%d piksel farklı, ilk %s" % (rdiff, rfirst),
            {"front": "0x%08X" % front, "diff": rdiff, "first": rfirst, "gonderilen_sahneye_gore": diff})
    same = host_rc("--cmp-raw", raw, seq_ref)
    R.check(name + " kartın sahnesi = gönderilen (IMU alanları dışında)", same == 0, "scene_test --cmp-raw çıkış %d" % same)
    print("  bilgi: gönderilen sahnenin çizimine göre %d piksel farklı (kartın IMU'su: M, sismograf, sarsıntı)" % diff)
    st, _ = L.test(P.TEST_DISPLAY, 1, b"\x00")
    R.check(name + " ekran devam", st == P.TST_OK, "%s" % P.STATUS_NAME.get(st, st))


def lcd_d1(L, R, out_dir):
    if not soft_reset(L):
        return R.check("LCD-D1", False, "yazılım reseti olmadı")
    t0 = time.monotonic()
    d = None
    while time.monotonic() - t0 < 2.0:
        d = stats(L)
        if d is not None and d["frames"] > 0:
            break
        time.sleep(0.1)
    if d is None:
        return R.check("LCD-D1", False, "TEST_DISPLAY cevabı yok ya da ekran modülü yok (NO_DEVICE)")
    R.check("LCD-D1 ilk kare 2 s içinde", d["frames"] > 0, "frames %d" % d["frames"], d)
    time.sleep(0.5)                              # iki tampon da aynı statik kareyi taşısın
    d = stats(L)
    R.check("LCD-D1 sahne alınmadı", d["scenes"] == 0, "%d" % d["scenes"])
    R.check("LCD-D1 DMA2D/VSYNC hatası 0", d["dma2d_err"] == 0 and d["vsync_timeouts"] == 0,
            "dma2d %d, vsync %d" % (d["dma2d_err"], d["vsync_timeouts"]))
    pins = (swd_read32(GPIOI_ODR) >> 12) & 1, (swd_read32(GPIOK_ODR) >> 3) & 1
    R.check("LCD-D1 panel ve arka ışık açık", pins == (1, 1), "DISP %d, BL %d" % pins)
    ref = os.path.join(out_dir, "default_host.bin")
    host("--default", ref)
    front_check(L, R, "LCD-D1", out_dir, ref, "-")


def lcd_d2(L, R, out_dir, secs):
    n = secs * 20
    seq_file = os.path.join(out_dir, "trios.bin")
    ref = os.path.join(out_dir, "trios_host.bin")
    host("--gen", str(n), "11", seq_file)
    host("--render", seq_file, ref)
    if not soft_reset(L):
        return R.check("LCD-D2", False, "yazılım reseti olmadı")
    data = open(seq_file, "rb").read()
    recs = []
    o = 0
    while o < len(data):
        t, ln = data[o], data[o + 1]
        recs.append((t, data[o + 2:o + 2 + ln]))
        o += 2 + ln
    assert len(recs) == 3 * n
    t_next = time.perf_counter()
    for k in range(n):
        for t, p in recs[3 * k:3 * k + 3]:
            L.send(t, p)
        t_next += 0.05
        dt = t_next - time.perf_counter()
        if dt > 0:
            time.sleep(dt)
    time.sleep(0.5)
    d = stats(L)
    if d is None:
        return R.check("LCD-D2", False, "TEST_DISPLAY cevabı yok")
    R.check("LCD-D2 yayımlanan sahne = gönderilen", d["scenes"] == n, "%d / %d" % (d["scenes"], n), d)
    R.check("LCD-D2 çözme hatası 0, eşleşmeyen 0", d["decode_err"] == 0 and d["pair_miss"] == 0,
            "decode %d, pair %d" % (d["decode_err"], d["pair_miss"]))
    R.check("LCD-D2 DMA2D/VSYNC hatası 0, düşen işlem 0", d["dma2d_err"] == 0 and d["vsync_timeouts"] == 0 and d["ops_dropped"] == 0,
            "dma2d %d, vsync %d, düşen %d" % (d["dma2d_err"], d["vsync_timeouts"], d["ops_dropped"]))
    R.check("LCD-D2 >= 20 kare/s", d["fps10"] >= 200, "%.1f kare/s" % (d["fps10"] / 10.0))
    R.check("LCD-D2 son çizilen seq = N", d["last_seq"] == n, "%d" % d["last_seq"])
    front_check(L, R, "LCD-D2", out_dir, ref, seq_file)


def main(argv=None):
    ap = argparse.ArgumentParser(description="Ekran modülü kart testi (LCD-D1, LCD-D2)")
    ap.add_argument("--port", required=True)
    ap.add_argument("--test", default="LCD-D1,LCD-D2")
    ap.add_argument("--secs", type=int, default=60, help="LCD-D2 süresi (s)")
    ap.add_argument("--out", default="results")
    ap.add_argument("--elf", default=os.path.join(ROOT, "results", "fw", "RTOS_Final_Project_bringup.elf"),
                    help="karttaki firmware'in ELF'i (draw sembolünün adresi için)")
    args = ap.parse_args(argv)
    global ELF
    ELF = args.elf
    import serial  # noqa: E402
    tr = serial.Serial(args.port, 1000000, timeout=0.05, write_timeout=2.0)
    out_dir = os.path.abspath(os.path.join(args.out, datetime.datetime.now().strftime("%Y%m%d_%H%M%S") + "_display"))
    os.makedirs(out_dir, exist_ok=True)
    L = B.Link(tr, os.path.join(out_dir, "raw.jsonl"))
    R = B.Report()
    try:
        wanted = [t.strip().upper() for t in args.test.split(",")]
        if "LCD-D1" in wanted:
            lcd_d1(L, R, out_dir)
        if "LCD-D2" in wanted:
            lcd_d2(L, R, out_dir, args.secs)
    except B.WriteStalled as e:
        R.check("VCP yazma", False, str(e))
    finally:
        L.close()
        with open(os.path.join(out_dir, "summary.json"), "w", encoding="utf-8") as f:
            json.dump(R.items, f, ensure_ascii=False, indent=1, default=str)
    print("Sonuçlar: %s" % out_dir)
    sys.exit(1 if R.failed() else 0)


if __name__ == "__main__":
    main()
