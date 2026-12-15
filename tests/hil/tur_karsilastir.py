"""İki kart turunu test test karşılaştırır (SVW-07: SystemView derlemesi ile ürün derlemesi).

Her HIL ve kabul senaryosu için test_hil.js'in JSON kaydından ve FI / WD için product_fi.py'nin fi_ozet.json'undan:
  sonuç (pass), CPU payı = (1000 - IDLE payı ‰) / 10 % (task 7 = IDLE, App/Src/product.c'deki sıra), çerçeve→karar gecikmesi
  (lat.frame_to_decision en büyük / ortalama µs), rx→ayrıştırma en büyük µs, task yığınlarının boş kalan en düşük payı
  (HEALTH B hwm_*, word; FreeRTOS uxTaskGetStackHighWaterMark).
Tur klasörü iki düzenden biri olabilir: ürün turu (<kök>/hil, <kök>/kabul, <kök>/fi) ya da SystemView turu
(<kök>/01_hil/test, <kök>/03_kabul/test, <kök>/02_fi_wd/test).
Kullanım: python -I tests/hil/tur_karsilastir.py --a results/tur_1312 --b results/sysview_tur_1312 [--out <json>]
Çıktı: test başına satır (a → b) ve özet: en büyük CPU farkı, en büyük gecikme farkı, en dar yığın payı."""
import argparse
import glob
import json
import os
import sys

HWM = ("hwm_parser", "hwm_ctrl", "hwm_tx", "hwm_imu", "hwm_display", "hwm_sup")


def bul(kok, grup):
    aday = {"hil": ["hil", os.path.join("01_hil", "test")], "kabul": ["kabul", os.path.join("03_kabul", "test")],
            "fi": ["fi", os.path.join("02_fi_wd", "test")]}[grup]
    for a in aday:
        p = os.path.join(kok, a)
        if os.path.isdir(p):
            return p
    return None


def senaryolar(kok):
    out = {}
    for g in ("hil", "kabul"):
        d = bul(kok, g)
        if d is None:
            continue
        for path in sorted(glob.glob(os.path.join(d, "*.json"))):
            if os.path.basename(path) == "hil_ozet.json":
                continue
            with open(path, encoding="utf-8") as f:
                j = json.load(f)
            t = j.get("tasks") or {}
            idle = (t.get("7") or {}).get("cpu_avg_pm")
            lat = (j.get("lat") or {}).get("frame_to_decision") or {}
            rxp = (j.get("lat") or {}).get("rx_to_parse") or {}
            b = j.get("boardB") or {}
            out[j["id"]] = {"pass": j.get("pass"), "cpu_pct": None if idle is None else (1000 - idle) / 10.0,
                            "f2d_max_us": lat.get("max_us"), "f2d_mean_us": lat.get("mean_us"), "rxp_max_us": rxp.get("max_us"),
                            "hwm": {k: b.get(k) for k in HWM if b.get(k) is not None}}
    d = bul(kok, "fi")
    if d is not None and os.path.exists(os.path.join(d, "fi_ozet.json")):
        with open(os.path.join(d, "fi_ozet.json"), encoding="utf-8") as f:
            for r in json.load(f):
                b = r.get("last_health_b") or {}
                out[r["id"]] = {"pass": r.get("pass"), "cpu_pct": None, "f2d_max_us": b.get("f2d_max_us"), "f2d_mean_us": None,
                                "rxp_max_us": None, "hwm": {k: b.get(k) for k in HWM if b.get(k) is not None}}
    return out


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--a", required=True, help="karşılaştırmanın ilk turu (ör. ürün)")
    ap.add_argument("--b", required=True, help="ikinci tur (ör. SystemView)")
    ap.add_argument("--out", default=None)
    a = ap.parse_args()
    A, B = senaryolar(a.a), senaryolar(a.b)
    rows = []
    print("%-10s %-11s %-15s %-15s %-13s %s" % ("test", "sonuc a/b", "CPU % a→b", "f2d max µs", "f2d ort µs", "en dar yığın (word) a→b"))
    for k in [x for x in A if x in B] + [x for x in B if x not in A]:
        x, y = A.get(k, {}), B.get(k, {})

        def f(v, fmt="%s"):
            return "-" if v is None else fmt % v
        hx = min(x.get("hwm", {}).items(), key=lambda kv: kv[1]) if x.get("hwm") else None
        hy = min(y.get("hwm", {}).items(), key=lambda kv: kv[1]) if y.get("hwm") else None
        print("%-10s %-11s %-15s %-15s %-13s %s" % (
            k, "%s/%s" % ({True: "P", False: "F"}.get(x.get("pass"), "-"), {True: "P", False: "F"}.get(y.get("pass"), "-")),
            "%s→%s" % (f(x.get("cpu_pct"), "%.1f"), f(y.get("cpu_pct"), "%.1f")),
            "%s→%s" % (f(x.get("f2d_max_us")), f(y.get("f2d_max_us"))),
            "%s→%s" % (f(x.get("f2d_mean_us")), f(y.get("f2d_mean_us"))),
            "%s→%s" % ("%s %d" % (hx[0][4:], hx[1]) if hx else "-", "%s %d" % (hy[0][4:], hy[1]) if hy else "-")))
        rows.append({"test": k, "a": x, "b": y})
    both = [r for r in rows if r["a"] and r["b"]]
    dcpu = [r["b"]["cpu_pct"] - r["a"]["cpu_pct"] for r in both if r["a"].get("cpu_pct") is not None and r["b"].get("cpu_pct") is not None]
    df2d = [r["b"]["f2d_max_us"] - r["a"]["f2d_max_us"] for r in both if r["a"].get("f2d_max_us") and r["b"].get("f2d_max_us")]
    task_min_a, task_min_b = {}, {}
    for r in rows:
        for side, acc in (("a", task_min_a), ("b", task_min_b)):
            for t, v in (r[side].get("hwm") or {}).items():
                acc[t] = min(acc.get(t, v), v)
    ozet = {"ortak_test": len(both), "a_kalan": [r["test"] for r in rows if r["a"] and r["a"].get("pass") is False],
            "b_kalan": [r["test"] for r in rows if r["b"] and r["b"].get("pass") is False],
            "cpu_fark_pct": {"en_kucuk": min(dcpu) if dcpu else None, "en_buyuk": max(dcpu) if dcpu else None,
                             "ortalama": (sum(dcpu) / len(dcpu)) if dcpu else None},
            "f2d_max_fark_us": {"en_kucuk": min(df2d) if df2d else None, "en_buyuk": max(df2d) if df2d else None},
            "yigin_en_dar_word": {"a": task_min_a, "b": task_min_b}}
    print("OZET: %s" % json.dumps(ozet, ensure_ascii=False))
    if a.out:
        with open(a.out, "w", encoding="utf-8") as f:
            json.dump({"a": a.a, "b": a.b, "ozet": ozet, "testler": rows}, f, ensure_ascii=False, indent=1)
    return 0


if __name__ == "__main__":
    sys.exit(main())
