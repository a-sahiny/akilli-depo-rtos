"""Bağlantı kesintisi deneyi ve testi: DK-01..03, DK-05 (13.12.2026).

Kullanıcı isteği: "ayrı ele alınmasını önerme testlerini yap ve düzelt", "Ürün çalışırken (kart modu sayfası bağlıyken) CubeIDE ya
da CubeProgrammer ile karta bağlanmak bağlantıyı koparabiliyor. Bu sorunu da çöz". Kart modu sayfası (pc/pc_kart_modu.html) köprüyle
(pc/kart_kopru.py) bağlanır, koşu başlar; istenen anlarda kesinti tetiklenir:
  swd    STM32_Programmer_CLI ile SWD bağlantısı (mode=HOTPLUG, kart durmadan 16 bayt okuma): gerçek tetikleyici
  kopma  sayfanın kendi "bağlantı 1,5 s kopar" senaryosu (PC 1,5 s ne gönderir ne alır)
  takilma  sayfanın ana iş parçacığı --takilma-ms kadar meşgul döngüde (tarayıcı takılması, CPU sıçraması)
Arka plan: normal akış (4 s'de bir iş) ya da deprem M 6,8 (24 s). Her 100 ms'de kart (HEALTH A: mod, SAFE, senkron, toparlanma,
ihlal, çalışma süresi) ve PC (alma boşluğu, yeniden bağlanma, cevapsız komut) örneklenir; sayfanın bağlantı günlüğü (#log) ve
tetikleme anları kaydedilir. İstenirse adaptörün portundan SystemView kaydı alınır (--sv-port).

Geçti ölçütleri (DK-02, DK-05): kesinti başına en çok 1 SAFE ve 1 senkron (swd tetikleyicisinde 0 beklenir: DK-05), deprem sonu
için +1 senkron; son kesintiden ≤ 10 s sonra READY ve pencere sonunda READY; kart ihlali ve değişmezi artmaz.
Kullanım:
  python -I tests/hil/baglanti_kesinti.py --tetik swd --zemin normal --anlar 10,25,40 --sure 55 --out results/kesinti/swd_normal
  python -I tests/hil/baglanti_kesinti.py --tetik swd --zemin deprem --anlar 4 --sure 80 --sv-port COM10 --out results/kesinti/swd_deprem
Çıkış kodu: ölçütler tuttuysa 0, değilse 1."""
import argparse
import json
import os
import shutil
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)                                   # -I betiğin klasörünü yola eklemez
import kopru_kapanis as KK  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

ROOT = KK.ROOT
URL = "http://127.0.0.1:%d/pc/pc_kart_modu.html"
CLI = r"C:\Program Files\STMicroelectronics\STM32Cube\STM32CubeProgrammer\bin\STM32_Programmer_CLI.exe"
READY = 3
SCEN_KOPMA = 7                                             # sayfanın senaryo menüsünde "bağlantı 1,5 s kopar"
ORNEK_JS = """() => { const s = KM.stats(), A = s.A || {}, d = KM.diag();
  return { t: s.t, sess: s.session, mode: A.mode, safe: A.safe, syncs: A.syncs, rec: A.recoveries, viol: A.violations,
           inv: A.invariant, up: A.uptime, rxGap: d.rxGapMax, lastRx: d.lastRx, lost: s.pc ? s.pc.lost : null,
           retries: s.pc ? s.pc.retries : null, pcViol: s.viol, quake: !!(s.quake && s.quake.active) }; }"""


def swd_oku():
    """Kart durmadan SWD ile 16 bayt okur (STM32_Programmer_CLI mode=HOTPLUG). (başlangıç, bitiş, çıkış kodu)."""
    t0 = time.monotonic()
    r = subprocess.run([CLI, "-c", "port=SWD", "mode=HOTPLUG", "-r32", "0x08000000", "16"], capture_output=True, text=True,
                       errors="replace", timeout=60)
    return t0, time.monotonic(), r.returncode


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", default="COM6")
    ap.add_argument("--http", type=int, default=8766)
    ap.add_argument("--tetik", choices=("swd", "kopma", "takilma", "yok"), required=True)
    ap.add_argument("--takilma-ms", dest="takilma_ms", type=int, default=400,
                    help="takilma tetiği: sayfanın ana iş parçacığı bu kadar ms meşgul döngüde bekler (CPU sıçraması)")
    ap.add_argument("--zemin", choices=("normal", "deprem"), default="normal")
    ap.add_argument("--anlar", default="10", help="tetikleme anları, koşu başlangıcından saniye (virgüllü)")
    ap.add_argument("--sure", type=float, default=60.0, help="gözlem süresi, s")
    ap.add_argument("--sv-port", default=None, help="SystemView kaydı için adaptörün portu (kartta SystemView ELF'i olmalı)")
    ap.add_argument("--out", required=True)
    ap.add_argument("--reset-yok", dest="reset_yok", action="store_true",
                    help="kart resetlenmez: yeni sayfa çalışan karta bağlanır (sayfa yenilendi / yeniden açıldı)")
    a = ap.parse_args()
    out = a.out if os.path.isabs(a.out) else os.path.join(ROOT, a.out)
    os.makedirs(out, exist_ok=True)
    anlar = [float(x) for x in a.anlar.split(",") if x.strip()] if a.tetik != "yok" else []
    rec = None
    if a.sv_port:
        import sysview_tur as T  # noqa: E402
        tmp = os.path.join(out, "_gecici")
        os.makedirs(tmp, exist_ok=True)
        rec = T.Kaydedici(a.sv_port, 921600, tmp)
        rec.start()
    if not KK.port_free(a.port):
        print("FAIL %s başka bir program tarafından tutuluyor" % a.port)
        return 1
    kopru = KK.Kopru(a.port, a.http)
    ornek, tetik, loglar = [], [], []
    try:
        with sync_playwright() as pw:
            br = pw.chromium.launch(channel="chrome")
            ctx = br.new_context()
            page = KK.open_page(ctx, URL % a.http)
            try:
                KK.connect_and_start(page)                         # köprü bağlı olmalı: reset köprünün /reset'iyle yapılır
                eski = page.evaluate("KM.stats().session")
                if not a.reset_yok:
                    page.evaluate("KM.stop()")
                    for sel, v in (("#selJobs", "4000"), ("#selDl", "0"), ("#selQuake", "68"), ("#selHz", "50")):
                        page.select_option(sel, v)
                    page.evaluate("KM.resetBoard()")               # temiz başlangıç: yeni oturum, sayaçlar sıfır
                    page.wait_for_timeout(2500)
                    page.evaluate("KM.start()")
                    page.wait_for_function("KM.stats().session !== 0 && KM.stats().session !== %d" % eski, timeout=20000)
                page.wait_for_function("KM.stats().A && KM.stats().A.mode === %d" % READY, timeout=15000)
                page.wait_for_timeout(3000)
                page.evaluate("KM.resetDiag()")
                if a.zemin == "deprem":
                    page.select_option("#selJobs", "2000")      # listede 3000 yok: yoğun iş (deprem senaryosunda kutular dolu raflardan düşer)
                t0 = time.monotonic()
                wall0 = time.time()
                quake_at = 4.0 if a.zemin == "deprem" else None
                kalan = sorted(anlar)
                eski_log = set()
                while time.monotonic() - t0 < a.sure:
                    now = time.monotonic() - t0
                    if quake_at is not None and now >= quake_at:
                        page.evaluate("KM.quake(68)")
                        tetik.append({"t": round(now, 3), "ne": "deprem başladı"})
                        quake_at = None
                    if kalan and now >= kalan[0]:
                        kalan.pop(0)
                        if a.tetik == "swd":
                            page.evaluate("KM.resetDiag()")
                            s0, s1, rc = swd_oku()
                            tetik.append({"t": round(s0 - t0, 3), "bitis": round(s1 - t0, 3), "ne": "swd", "rc": rc})
                        elif a.tetik == "takilma":
                            page.evaluate("ms => { const t = performance.now(); while (performance.now() - t < ms) {} }", a.takilma_ms)
                            tetik.append({"t": round(now, 3), "bitis": round(time.monotonic() - t0, 3), "ne": "takilma %d ms" % a.takilma_ms})
                        else:
                            page.select_option("#selScen", str(SCEN_KOPMA))
                            page.click("#bScen")
                            tetik.append({"t": round(now, 3), "ne": "kopma senaryosu (3 s sonra 1,5 s sessizlik)"})
                    o = page.evaluate(ORNEK_JS)
                    o["pc_t"] = round(time.monotonic() - t0, 3)
                    o["link"] = page.evaluate("KM.link ? KM.link() : null")
                    ornek.append(o)
                    lg = page.evaluate("Array.from(document.querySelectorAll('#log li')).map(li => li.textContent)")
                    yeni = [x for x in lg if x not in eski_log]
                    for x in yeni:
                        loglar.append({"pc_t": o["pc_t"], "satir": x})
                    eski_log = set(lg)
                    page.wait_for_timeout(100)
                page.evaluate("KM.stop()")
            finally:
                ctx.close()
                br.close()
    finally:
        if kopru.wait_exit(KK.CIKIS_SINIR_S) is None:
            kopru.kill()
    kayit = None
    if rec is not None:
        import sysview_tur as T  # noqa: E402
        bol = rec.bol(bitir=True)
        rec.join(5.0)
        import sysview_senaryo as V  # noqa: E402
        kayit = V.ata(bol, out, "DK", "baglanti_kesinti_%s_%s" % (a.tetik, a.zemin))
        shutil.rmtree(os.path.join(out, "_gecici"), ignore_errors=True)
    # değerlendirme
    first = next((o for o in ornek if o.get("safe") is not None), {})
    last = ornek[-1] if ornek else {}
    d_safe = (last.get("safe") or 0) - (first.get("safe") or 0)
    d_sync = (last.get("syncs") or 0) - (first.get("syncs") or 0)
    d_viol = (last.get("viol") or 0) - (first.get("viol") or 0)
    d_inv = (last.get("inv") or 0) - (first.get("inv") or 0)
    n_tetik = len([x for x in tetik if x["ne"] != "deprem başladı"])
    # 500 ms (LP_RX_SILENT_MS) üstü sessizlik kartı tasarım gereği SAFE'e alır: takılma onu aşıyorsa takılma başına 1 SAFE + 1 senkron
    uzun = a.tetik == "kopma" or (a.tetik == "takilma" and a.takilma_ms > 500)
    izin_safe = n_tetik if uzun else 0
    izin_sync = (n_tetik if uzun else 0) + (1 if a.zemin == "deprem" else 0)
    son_tetik = max([x.get("bitis", x["t"] + (4.5 if x["ne"].startswith("kopma") else 0)) for x in tetik] or [0])
    ready_at = None
    for o in ornek:
        if o["pc_t"] >= son_tetik and o.get("mode") == READY:
            ready_at = o["pc_t"]
            break
    sess = sorted(set(o.get("sess") for o in ornek if o.get("sess")))
    rxgap = max([o.get("rxGap") or 0 for o in ornek] or [0])
    # kartın çalışma süresi PC saatine göre geri kaldı mı (çekirdek durması)
    kayma = None
    pts = [(o["pc_t"], o["up"]) for o in ornek if o.get("up") is not None]
    if len(pts) > 2:
        (p0, u0), (p1, u1) = pts[0], pts[-1]
        kayma = round((p1 - p0) * 1000.0 - (u1 - u0), 1)
    checks = [
        (d_safe <= izin_safe, "SAFE artışı %d (izin %d)" % (d_safe, izin_safe)),
        (d_sync <= izin_sync, "senkron artışı %d (izin %d)" % (d_sync, izin_sync)),
        (ready_at is not None and ready_at - son_tetik <= 10.0, "son kesintiden sonra READY: %s s" %
         (round(ready_at - son_tetik, 1) if ready_at is not None else "olmadı")),
        (last.get("mode") == READY, "sonda mod %s" % last.get("mode")),
        (d_viol == 0 and d_inv == 0, "kart ihlal +%d, değişmez +%d" % (d_viol, d_inv)),
        (len(sess) <= 1, "kart resetlenmedi (oturumlar %s)" % ["0x%04X" % s for s in sess]),
    ]
    ok = all(c[0] for c in checks)
    sonuc = {"tetik": a.tetik, "zemin": a.zemin, "anlar": anlar, "baslangic": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(wall0)),
             "denetimler": [[bool(c[0]), c[1]] for c in checks], "gecti": ok, "tetiklemeler": tetik,
             "pc_alma_boslugu_max_ms": rxgap, "kart_saat_kaymasi_ms": kayma, "pc_gunlugu": loglar, "ornekler": ornek,
             "sysview": kayit}
    with open(os.path.join(out, "sonuc.json"), "w", encoding="utf-8") as f:
        json.dump(sonuc, f, ensure_ascii=False, indent=1)
    for x in tetik:
        print("tetik: %s" % x)
    for x in loglar:
        print("  [%6.2f s] %s" % (x["pc_t"], x["satir"]))
    print("PC alma boşluğu en çok %s ms; kartın saati PC'ye göre %s ms geride" % (rxgap, kayma))
    print("%s DK %s/%s: %s" % ("PASS" if ok else "FAIL", a.tetik, a.zemin, "; ".join(c[1] for c in checks)))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
