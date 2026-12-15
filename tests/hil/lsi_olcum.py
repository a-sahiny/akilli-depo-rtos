"""V-02: kartın LSI frekansını firmware'e dokunmadan ölçer (ST-LINK, SWD, STM32_Programmer_CLI).

Yöntem: RTC LSI'ye bağlanır (RCC_BDCR: RTCSEL = LSI, RTCEN = 1). RTC'nin varsayılan bölenleriyle (PREDIV_A 127,
PREDIV_S 255) bir RTC saniyesi 32 768 LSI saykılıdır, alt saniye sayacı (SSR) 128 saykılda bir azalır. Aynı ST-LINK
çağrısında kristalden (HSE 25 MHz) beslenen TIM2 de okunur (1 MHz, ürün ve bring-up firmware'i açar). Böylece PC saatine
gerek kalmaz: f_LSI = (RTC'nin saydığı LSI saykılı) / (TIM2'nin saydığı süre). Ölçüm boyunca birkaç nokta alınır,
en küçük kareler eğimi kullanılır.

Kullanım (PC'de, kart USB'ye takılı, herhangi bir firmware çalışırken):
  python tests/hil/lsi_olcum.py --sure 120 --out results/lsi

Kart durumu: RTC kullanılmıyorsa (RTCSEL = 0) LSI'ye bağlanır ve kartın enerjisi kesilene kadar öyle kalır (uygulama RTC
kullanmaz). RTC başka bir kaynağa bağlıysa betik hiçbir şey yazmadan durur. Çıkış kodu: geçti 0, kaldı 1.
"""
import argparse
import json
import os
import re
import subprocess
import sys
import time

CLI = r"C:\Program Files\STMicroelectronics\STM32Cube\STM32CubeProgrammer\bin\STM32_Programmer_CLI.exe"
RCC_BDCR = 0x40023870
RCC_CSR = 0x40023874
PWR_CR1 = 0x40007000
TIM2_CNT = 0x40000024
RTC_TR = 0x40002800
RTC_PRER = 0x40002810
RTC_SSR = 0x40002828
LSI_MIN_HZ = 17000          # DS10916 Rev 5, Tablo 43 (sayfa 152): en az 17, tipik 32, en çok 47 kHz
LSI_TYP_HZ = 32000
LSI_MAX_HZ = 47000
IWDG_COUNTS = 1000 * 64     # watchdog.c: PR = /64, RLR = 999 -> 1000 sayım


def cli(*args):
    """STM32_Programmer_CLI'yi hot-plug (çekirdek durmadan) çalıştırır; adres -> 32 bit değer listesi sözlüğü döner."""
    r = subprocess.run([CLI, "-c", "port=SWD", "mode=HOTPLUG"] + list(args), capture_output=True, text=True, timeout=60)
    if r.returncode != 0:
        raise RuntimeError("ST-LINK komutu başarısız: " + r.stdout[-300:])
    words = {}
    for m in re.finditer(r"^0x([0-9A-Fa-f]{8}) : ([0-9A-Fa-f ]+)$", r.stdout, flags=re.M):
        base = int(m.group(1), 16)
        for i, w in enumerate(m.group(2).split()):
            words[base + 4 * i] = int(w, 16)
    return words


def bcd_seconds(tr):
    """RTC_TR (BCD) -> saniye."""
    su, st = tr & 0xF, (tr >> 4) & 0x7
    mu, mt = (tr >> 8) & 0xF, (tr >> 12) & 0x7
    hu, ht = (tr >> 16) & 0xF, (tr >> 20) & 0x3
    return (ht * 10 + hu) * 3600 + (mt * 10 + mu) * 60 + st * 10 + su


def sample():
    """Tek ST-LINK çağrısında TIM2, SSR, TR, DR. SSR önce okunur: TR ve DR gölgeleri DR okunana kadar donar."""
    w = cli("-r32", hex(TIM2_CNT), "4", "-r32", hex(RTC_SSR), "4", "-r32", hex(RTC_TR), "8")
    ssr, tr = w[RTC_SSR] & 0xFFFF, w[RTC_TR]
    lsi_cycles = bcd_seconds(tr) * 32768 + (255 - ssr) * 128
    return {"pc": time.monotonic(), "tim2": w[TIM2_CNT], "ssr": ssr, "tr": tr, "lsi": lsi_cycles}


def slope(xs, ys):
    """En küçük kareler eğimi dy/dx."""
    n = len(xs)
    mx, my = sum(xs) / n, sum(ys) / n
    sxx = sum((x - mx) ** 2 for x in xs)
    sxy = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    return sxy / sxx


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--sure", type=int, default=120, help="ölçüm süresi (s), 20..3600")
    ap.add_argument("--adim", type=int, default=20, help="örnek aralığı (s)")
    ap.add_argument("--out", default=os.path.join("results", "lsi"))
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    checks = []

    st = cli("-r32", hex(RCC_BDCR), "8", "-r32", hex(PWR_CR1), "4", "-r32", hex(RTC_PRER), "4")
    bdcr, csr, cr1, prer = st[RCC_BDCR], st[RCC_BDCR + 4], st[PWR_CR1], st[RTC_PRER]
    checks.append(((csr & 0x2) != 0, "LSI çalışıyor (RCC_CSR LSIRDY, IWDG açık)"))
    checks.append(((cr1 & 0x100) != 0, "yedek alana yazma izni (PWR_CR1 DBP)"))
    checks.append((prer == 0x007F00FF, "RTC bölenleri varsayılan (PREDIV_A 127, PREDIV_S 255): 0x%08X" % prer))
    rtcsel = (bdcr >> 8) & 0x3
    if rtcsel not in (0, 2):
        print("FAIL RTC başka bir kaynağa bağlı (RTCSEL %d): dokunulmadı" % rtcsel)
        sys.exit(1)
    if rtcsel == 0 or (bdcr & 0x8000) == 0:
        cli("-w32", hex(RCC_BDCR), hex(bdcr | 0x8200))     # RTCSEL = 10 (LSI), RTCEN = 1
        time.sleep(1.5)                                     # ilk saniye geçsin, gölgeler dolsun
    pts = [sample()]
    while pts[-1]["pc"] - pts[0]["pc"] < a.sure:
        time.sleep(max(0.0, a.adim - (time.monotonic() - pts[-1]["pc"])))
        pts.append(sample())
    t0 = pts[0]["tim2"]
    xs = [((p["tim2"] - t0) & 0xFFFFFFFF) / 1e6 for p in pts]   # TIM2 saniyesi (32 bit sarma güvenli)
    ys = [p["lsi"] - pts[0]["lsi"] for p in pts]
    f = slope(xs, ys)
    f2 = ys[-1] / xs[-1]
    pc = [p["pc"] - pts[0]["pc"] for p in pts]
    tim_ppm = (slope(pc, xs) - 1.0) * 1e6                     # TIM2'nin PC saatine göre farkı (yalnız akıl kontrolü)
    iwdg_s = IWDG_COUNTS / f
    checks.append((LSI_MIN_HZ <= f <= LSI_MAX_HZ, "LSI %.1f Hz, veri sayfası aralığında (17-47 kHz)" % f))
    checks.append((abs(f - f2) / f < 0.001, "iki uç ile eğim uyuşuyor (%.1f / %.1f Hz)" % (f, f2)))
    checks.append((abs(tim_ppm) < 2000, "TIM2 PC saatine göre %+.0f ppm (kristal, akıl kontrolü)" % tim_ppm))
    res = {"f_lsi_hz": round(f, 1), "f_uc_hz": round(f2, 1), "sapma_tipikten_yuzde": round((f / LSI_TYP_HZ - 1) * 100, 2),
           "iwdg_sure_s": round(iwdg_s, 3), "tim2_ppm": round(tim_ppm), "nokta": len(pts), "sure_s": round(xs[-1], 2),
           "bdcr_once": "0x%08X" % bdcr, "ornekler": pts, "kontroller": [[bool(c[0]), c[1]] for c in checks]}
    with open(os.path.join(a.out, "lsi_olcum.json"), "w", encoding="utf-8") as fp:
        json.dump(res, fp, ensure_ascii=False, indent=1)
    for ok, txt in checks:
        print(("PASS " if ok else "FAIL ") + txt)
    print("LSI %.1f Hz (tipikten %+.1f %%), bu kartta IWDG süresi %.3f s (1000 sayım x 64 / f_LSI)"
          % (f, res["sapma_tipikten_yuzde"], iwdg_s))
    sys.exit(0 if all(c[0] for c in checks) else 1)


if __name__ == "__main__":
    main()
