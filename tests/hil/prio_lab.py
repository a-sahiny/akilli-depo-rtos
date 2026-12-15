"""LAB-01..03 (şartname slayt 10, docs/13 10): öncelik tersinmesi ve öncelik mirası deneyi, kartta.

Kart: PRIO_LAB profili yüklü (results/fw/RTOS_Final_Project_prio_lab.elf). Betik kartı programlamaz.
Kullanım (PC'de):
  python tests/hil/prio_lab.py --port COM6 --tekrar 10 --out results/lab

Her tekrarda önce BINARY (binary semaphore), sonra MUTEX deneyi istenir; kart iz satırlarını ve tek sonuç satırını JSON
olarak gönderir. Kontroller:
  LAB-01  BINARY: Low'un etkin önceliği 2 kalır (devir yok); High'ın beklemesi Low + Medium kadar (>= 150 ms)
  LAB-02  MUTEX:  Low'un etkin önceliği 5'e çıkar (miras); High'ın beklemesi Low kadar (<= 50 ms), BINARY'den kısa
  LAB-03  tekrarlar: iki kipin ortalaması ve dağılımı; CSV
Her kontrol "PASS <ad>" ya da "FAIL <ad>: neden"; ham satırlar raw.jsonl, özet summary.json ve lab.csv. Çıkış kodu: geçti 0.
"""
import argparse
import datetime
import json
import os
import statistics
import sys
import time

import serial

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(errors="replace")


def read_json(s, raw, timeout):
    """Bir JSON satırı; zaman aşımında None."""
    end = time.monotonic() + timeout
    buf = b""
    while time.monotonic() < end:
        b = s.read(1)
        if not b:
            continue
        if b == b"\n":
            line = buf.decode("ascii", "replace").strip()
            buf = b""
            if not line.startswith("{"):
                continue
            raw.write(line + "\n")
            return json.loads(line)
        buf += b
    return None


def run(s, raw, mode):
    """Bir deney: komutu gönderir, iz ve sonuç satırlarını toplar. (sonuç, iz) ya da (None, iz)."""
    s.write((mode + "\n").encode("ascii"))
    trace = []
    while True:
        j = read_json(s, raw, 3.0)
        if j is None:
            return None, trace
        if j.get("type") == "trace":
            trace.append(j)
        elif j.get("type") == "result":
            return j, trace
        elif j.get("type") == "error":
            return None, trace


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", default="COM6")
    ap.add_argument("--tekrar", type=int, default=10)
    ap.add_argument("--out", default=os.path.join("results", "lab"))
    a = ap.parse_args()
    out = os.path.join(a.out, datetime.datetime.now().strftime("%Y%m%d_%H%M%S_lab"))
    os.makedirs(out, exist_ok=True)
    checks = []

    def check(name, ok, why):
        checks.append({"name": name, "pass": bool(ok), "why": why})
        print(("PASS %s" % name) if ok else ("FAIL %s: %s" % (name, why)), flush=True)

    s = serial.Serial(a.port, 1000000, timeout=0.05)
    s.reset_input_buffer()
    rows = []
    with open(os.path.join(out, "raw.jsonl"), "w", encoding="utf-8") as raw:
        h = None
        for _ in range(3):                      # kart programlamadan hemen sonra açılıyor olabilir: üç deneme
            s.write(b"\nHELLO\n")
            h = read_json(s, raw, 2.0)
            if h is not None:
                break
        check("LAB HELLO", h is not None and h.get("fw") == "prio_lab", "cevap %r (PRIO_LAB firmware'i yüklü mü?)" % (h,))
        if h is None:
            sys.exit(1)
        for i in range(a.tekrar):
            for mode in ("BINARY", "MUTEX"):
                r, tr = run(s, raw, mode)
                if r is None:
                    check("LAB %s %d" % (mode, i + 1), False, "sonuç gelmedi")
                    continue
                rows.append({"tekrar": i + 1, "kip": mode, "high_wait_ms": r["high_wait_ticks"], "low_effective": r["low_effective"],
                             "iz": tr})
    s.close()

    b = [x for x in rows if x["kip"] == "BINARY"]
    m = [x for x in rows if x["kip"] == "MUTEX"]
    bw = [x["high_wait_ms"] for x in b]
    mw = [x["high_wait_ms"] for x in m]
    check("LAB-01 binary: Low'un etkin önceliği 2 (devir yok)", b and all(x["low_effective"] == 2 for x in b),
          "değerler %s" % sorted(set(x["low_effective"] for x in b)))
    check("LAB-01 binary: High beklemesi Low + Medium kadar (>= 150 ms)", bw and min(bw) >= 150, "en az %s ms" % (min(bw) if bw else "-"))
    check("LAB-02 mutex: Low'un etkin önceliği 5 (miras)", m and all(x["low_effective"] == 5 for x in m),
          "değerler %s" % sorted(set(x["low_effective"] for x in m)))
    check("LAB-02 mutex: High beklemesi Low kadar (<= 50 ms)", mw and max(mw) <= 50, "en çok %s ms" % (max(mw) if mw else "-"))
    check("LAB-02 mutex beklemesi binary'den kısa", bw and mw and max(mw) < min(bw), "mutex en çok %s, binary en az %s" % (
        max(mw) if mw else "-", min(bw) if bw else "-"))
    stats = {}
    for name, w in (("BINARY", bw), ("MUTEX", mw)):
        if w:
            stats[name] = {"n": len(w), "ortalama_ms": round(statistics.mean(w), 2), "std_ms": round(statistics.pstdev(w), 2),
                           "en_az_ms": min(w), "en_cok_ms": max(w)}
    check("LAB-03 %d tekrar, iki kip" % a.tekrar, len(bw) == a.tekrar and len(mw) == a.tekrar, "binary %d, mutex %d" % (len(bw), len(mw)))
    with open(os.path.join(out, "lab.csv"), "w", encoding="utf-8") as f:
        f.write("tekrar,kip,high_wait_ms,low_effective\n")
        for x in rows:
            f.write("%d,%s,%d,%d\n" % (x["tekrar"], x["kip"], x["high_wait_ms"], x["low_effective"]))
    with open(os.path.join(out, "summary.json"), "w", encoding="utf-8") as f:
        json.dump({"kontroller": checks, "istatistik": stats, "ornek_iz": {"BINARY": b[0]["iz"] if b else [], "MUTEX": m[0]["iz"] if m else []}},
                  f, ensure_ascii=False, indent=1)
    for name, st in stats.items():
        print("%s: n %d, ortalama %.1f ms, std %.2f ms, en az %d, en çok %d" % (name, st["n"], st["ortalama_ms"], st["std_ms"],
                                                                               st["en_az_ms"], st["en_cok_ms"]))
    print("Sonuçlar:", out)
    sys.exit(0 if all(c["pass"] for c in checks) else 1)


if __name__ == "__main__":
    main()
