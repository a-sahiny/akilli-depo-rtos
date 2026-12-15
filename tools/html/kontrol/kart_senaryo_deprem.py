"""Kart modu sayfasının (pc/pc_kart_modu.html) iki deprem senaryosu, simülasyon modunda (kart gerekmez), 15.12.2026.

PC-K37 "Yoğun yükte deprem": 2 s'de bir iş, 8 s sonra M 6,8; deprem başlar ve biter, kutu düşer, YR kaldırır, iş teslim edilir.
PC-K38 "Kilitlenmede deprem": önleme ve çözüm kapalı; kilitlenme sayılınca deprem başlar (en çok 120 s beklenir); deprem
        kilitlenmeden sonra başlar ve biter, kutu düşer, YR kaldırır, sonda platformda robot yok.
İkisinde de ihlal ve PC değişmezi artmaz, sayfa hatası 0. Bitiş: deprem bitti, yerde engel yok, platformda robot yok.

Kullanım: python -I tools/html/kontrol/kart_senaryo_deprem.py [--sayfa pc/pc_kart_modu.html]
Çıkış kodu: ikisi de GEÇTİ ise 0."""
import argparse
import os
import pathlib
import sys
import threading
import time

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[3]
SENARYO = [("PC-K37", "Yoğun yükte deprem", 90, False), ("PC-K38", "Kilitlenmede deprem", 200, True)]


def kos(sayfa, sc, sonuc):
    kimlik, ad, sinir, kilit = sc
    with sync_playwright() as pw:
        br = pw.chromium.launch(channel="chrome")
        p = br.new_page()
        hatalar = []
        p.on("pageerror", lambda e: hatalar.append(str(e)))
        p.goto(sayfa.as_uri())
        i = p.eval_on_selector("#selScen", "(s, ad) => [...s.options].findIndex(o => o.textContent.startsWith(ad))", ad)
        if i < 0:
            sonuc[kimlik] = (False, "senaryo listede yok: " + ad)
            br.close()
            return
        p.evaluate("KM.start()")
        p.wait_for_function("!document.getElementById('bScen').disabled", timeout=5000)
        p.select_option("#selScen", str(i))
        s0 = p.evaluate("KM.stats()")
        p.click("#bScen")
        t0 = time.monotonic()
        deprem, dl_deprem, son = False, None, None
        while time.monotonic() - t0 < sinir:
            p.wait_for_timeout(500)
            s = p.evaluate("(() => { const x = KM.stats(); return { q: x.quake, viol: x.viol, inv: x.pcInv, teslim: x.dropEvents, dl: KM.dl() }; })()")
            if s["q"]["active"] and not deprem:
                deprem, dl_deprem = True, s["dl"]
            son = s
            q = s["q"]
            if deprem and not q["active"] and not q["obs"] and q["stats"]["lifted"] == q["stats"]["dropped"]:
                break
        sure = round(time.monotonic() - t0)
        st = son["q"]["stats"]
        c = [(deprem and not son["q"]["active"], "deprem başladı %s, sonda sürüyor %s" % (deprem, son["q"]["active"])),
             (st["falls"] >= 1, "düşen %d" % st["falls"]), (st["cleared"] >= 1, "YR'nin kaldırdığı %d" % st["cleared"]),
             (not son["q"]["obs"], "yerde kalan engel %d" % len(son["q"]["obs"])),
             (st["lifted"] == st["dropped"], "platformda robot yok (çekilen %d, bırakılan %d)" % (st["lifted"], st["dropped"])),
             ((son["viol"] or 0) == (s0["viol"] or 0) and (son["inv"] or 0) == (s0["pcInv"] or 0),
              "ihlal %s, PC değişmezi %s" % (son["viol"], son["inv"])),
             (not hatalar, "sayfa hatası %d%s" % (len(hatalar), (" (" + hatalar[0] + ")") if hatalar else ""))]
        if kilit:
            c.append((dl_deprem is not None and dl_deprem >= 1, "deprem başladığında kilitlenme sayacı %s (sonda %s)" % (dl_deprem, son["dl"])))
        else:
            n = (son["teslim"] or 0) - (s0["dropEvents"] or 0)
            c.append((n >= 1, "teslim edilen iş %d" % n))
        sonuc[kimlik] = (all(x[0] for x in c), "%d s; " % sure + "; ".join(("" if x[0] else "KALDI: ") + x[1] for x in c))
        br.close()


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--sayfa", default="pc/pc_kart_modu.html")
    a = ap.parse_args()
    sayfa = pathlib.Path(a.sayfa) if os.path.isabs(a.sayfa) else ROOT / a.sayfa
    sonuc = {}
    iplik = [threading.Thread(target=kos, args=(sayfa, sc, sonuc)) for sc in SENARYO]   # ikisi aynı anda: süre en uzunu kadar
    for t in iplik:
        t.start()
    for t in iplik:
        t.join()
    for kimlik, ad, _, _ in SENARYO:
        ok, metin = sonuc.get(kimlik, (False, "koşmadı"))
        print("%s %s %s: %s" % ("PASS" if ok else "FAIL", kimlik, ad, metin))
    return 0 if all(sonuc.get(s[0], (False,))[0] for s in SENARYO) else 1


if __name__ == "__main__":
    sys.exit(main())
