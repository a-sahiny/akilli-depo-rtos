"""Web terminal (kart modu sayfası) senaryoları, her biri ayrı SystemView kaydıyla: SVS-01..18.

Kullanıcı isteği (13.12.2026): "HIL testi istemiyorum ... sadece çalışma koşullarının testi", "web terminaldeki testleri",
"senaryolar". Sayfanın (pc/pc_kart_modu.html) üst satırındaki 16 senaryo, sayfanın kendi menüsünden seçilip "Senaryoyu
çalıştır" düğmesiyle başlatılır. Kartta SystemView derlemesi (RTOS_Final_Project_product_sysview.elf) olmalı; USB–UART adaptörü
USART6'ya bağlı (docs/24_SystemView).

Akış: köprü (pc/kart_kopru.py) ve sayfa (Playwright, Chrome) açılır; adaptörün portunda kaydedici (sysview_tur.Kaydedici)
çalışır. Her senaryodan önce temiz başlangıç: koşu durur, ayarlar varsayılana döner (iş 4 s, kilitlenme önleme açık, M 6,8,
50 Hz), kart ST-LINK ile resetlenir (sayfanın kendi reset yolu: köprü), sayfa yeniden bağlanır, kart READY olur. Reset anında
kayıt bölünür: önceki senaryonun bölümleri onun klasörüne .SVDat olarak yazılır. Reset yaptıran dört senaryo (WD ctrl,
IRQ_OFF, HardFault, ASSERT) de ST-LINK resetiyle başladığı için ardışık IWDG sayacı sıfırdır; bakım kipine düşmez (--saglikli N
ile önlerine N s sağlıklı çalışma eklenebilir). SVS-17 (yoğun yükte deprem) ve SVS-18 (kilitlenmede deprem) deprem bitip yerde
engel ve platformda robot kalmayınca 3 s sonra erken biter; pencere değeri üst sınırdır.

Ortak ölçütler: O1 en az bir .SVDat, kesme olayı 0, bilinmeyen kimlik 0 (taşma yazılır); O2 senaryo boyunca sayfa hatası 0;
O3 PC ihlali / PC değişmezi artmaz, aynı oturumda kartın ihlal ve değişmez sayacı artmaz; O4 pencere sonunda kart READY, oturum
açık. Senaryoya özel ölçütler SENARYOLAR tablosunda (docs/13_Test_Plani 4f, SVS-01..16).

Kullanım: python -I tests/hil/sysview_senaryo.py --sv-port COM10 --port COM6 --out results/sysview_senaryo_1312 [--only SVS-01,SVS-12]
          [--kart-sayac]  (taşıyıcının hata sayaçlarını her pencerenin başında ve sonunda SWD ile okur; tanı için)
          [--sv-yok]      (ürün firmware'i: SystemView kaydı yok, --sv-port gerekmez; SystemView ölçütleri uygulanmaz)
Çıkış kodu: hepsi GEÇTİ ise 0, değilse 1."""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)                                   # -I betiğin klasörünü yola eklemez
import kopru_kapanis as KK  # noqa: E402
import sysview_tur as T  # noqa: E402
import sysview_uart as SV  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

ROOT = KK.ROOT
URL = "http://127.0.0.1:%d/%s"                       # depo kökünden sunulur; sayfa yolu --sayfa
READY = 3                                                  # HEALTH A mod: READY (product_fi.py ile aynı)
# (kimlik, sayfadaki sıra ve id, menü metninde aranan parça, pencere s, özel ölçüt)
SENARYOLAR = [
    ("SVS-01", 0, "normal", "Normal akış", 40, "is"),
    ("SVS-02", 1, "yogun", "Yoğun yük", 40, "is"),
    ("SVS-03", 2, "deprem68", "M 6,8", 60, "deprem"),
    ("SVS-04", 3, "deprem70", "M 7,0", 60, "deprem"),
    ("SVS-05", 4, "kilit", "Kilitlenme", 45, "resetsiz"),
    ("SVS-06", 5, "stop", "STOP", 40, "stop"),
    ("SVS-07", 6, "secim", "Robot seçimi", 70, "is"),
    ("SVS-08", 7, "kopma", "bağlantı 1,5 s", 20, "kopma"),
    ("SVS-09", 8, "txstall", "TX_STALL", 20, "safe"),
    ("SVS-10", 9, "ctrlhang", "ctrl task", 20, "toparlanma"),
    ("SVS-11", 10, "parserhang", "parser 1 s", 20, "toparlanma"),
    ("SVS-12", 11, "cpuhog", "CPU yükü", 20, "cpuhog"),
    ("SVS-13", 12, "wd_ctrl", "WATCHDOG: ctrl", 30, ("reset", "ctrl sağlığı")),
    ("SVS-14", 13, "wd_irq", "IRQ_OFF", 30, ("reset", "kesmeler kapalı")),
    ("SVS-15", 14, "wd_hf", "HardFault", 30, ("reset", "HardFault")),
    ("SVS-16", 15, "wd_assert", "ASSERT", 30, ("reset", "ASSERT")),
    # 15.12.2026: pencere üst sınırdır; deprem bitip yerde engel ve platformda robot kalmayınca 3 s sonra erken biter
    ("SVS-17", 16, "yogundeprem", "Yoğun yükte deprem", 90, "deprem_yr"),
    ("SVS-18", 17, "kilitdeprem", "Kilitlenmede deprem", 200, "kilit_deprem"),
]
ERKEN_BITEN = ("deprem_yr", "kilit_deprem")
DEPREM_SONRASI_S = 40      # deprem bittikten sonra en çok bu kadar kayıt (yer temizlenmese de); kilitlenme 120 s'ye kadar gecikebilir
SAGLIKLI_S = 0                                             # WD-10: reset senaryosundan önce sağlıklı çalışma (s); 15.12'den beri 0:
# her senaryo ST-LINK yazılım resetiyle başlar, IWDG dışı reset ardışık IWDG sayacını sıfırlar (reset_record.c), bakım kipi
# ancak 3 ardışık IWDG resetinde açılır. --saglikli ile eski 35 s geri alınır.
CLI = r"C:\Program Files\STMicroelectronics\STM32Cube\STM32CubeProgrammer\bin\STM32_Programmer_CLI.exe"
NM = (r"C:\ST\STM32CubeIDE_2.3.0\STM32CubeIDE\plugins\com.st.stm32cube.ide.mcu.externaltools.gnu-tools-for-stm32.14.3.rel1."
      r"win32_1.0.100.202602081740\tools\bin\arm-none-eabi-nm.exe")
ELF = os.path.join(ROOT, "results", "fw", "RTOS_Final_Project_product_sysview.elf")
SAYACLAR = ("sysview_uart_errors", "sysview_rx_fail", "sysview_tx_fail", "sysview_tx_chunks")   # App/Src/sysview.c


def sayac_adresleri(elf):
    """Taşıyıcının hata sayaçlarının adresleri (ELF'in sembol tablosundan); bulunamazsa {}."""
    try:
        out = subprocess.run([NM, elf], capture_output=True, text=True, timeout=30).stdout
    except (OSError, subprocess.SubprocessError):
        return {}
    adr = {}
    for line in out.splitlines():
        f = line.split()
        if len(f) == 3 and f[2] in SAYACLAR:
            adr[f[2]] = int(f[0], 16)
    return adr if len(adr) == len(SAYACLAR) else {}


def kart_sayaclari(adr):
    """Sayaçları SWD ile kartı durdurmadan okur (mode=HOTPLUG); {ad: değer} ya da okunamazsa None. Açılıştan beri sayar."""
    if not adr:
        return None
    lo = min(adr.values())
    n = max(adr.values()) - lo + 4
    out = subprocess.run([CLI, "-c", "port=SWD", "mode=HOTPLUG", "-r32", hex(lo), str(n)], capture_output=True, text=True,
                         errors="replace", timeout=30).stdout
    words = {}
    for line in out.splitlines():
        m = re.match(r"\s*0x([0-9A-Fa-f]{8})\s*:\s*(.*)", line)
        if m:
            a0 = int(m.group(1), 16)
            for k, w in enumerate(x for x in m.group(2).split() if re.fullmatch(r"[0-9A-Fa-f]{8}", x)):
                words[a0 + 4 * k] = int(w, 16)
    if not all(v in words for v in adr.values()):
        return None
    return {k: words[v] for k, v in adr.items()}


class KayitYok:
    """--sv-yok: ürün firmware'inde SystemView akışı yoktur; kaydedicinin yerine geçer, hiç bölüm döndürmez."""
    hata = None
    el_sikisma = 0
    dogrudan_start = 0

    def start(self):
        pass

    def topla(self):
        return []

    def bol(self, bitir=False):
        return []

    def is_alive(self):
        return False

    def join(self, t=None):
        pass


def stats(page):
    s = page.evaluate("KM.stats()")
    A = s.get("A") or {}
    q = s.get("quake") or {}
    qs = q.get("stats") or {}
    return {"session": s.get("session"), "mode": A.get("mode"), "safe": A.get("safe"), "syncs": A.get("syncs"),
            "recoveries": A.get("recoveries"), "violations": A.get("violations"), "invariant": A.get("invariant"),
            "deadlocks": A.get("deadlocks"), "jobs_done": A.get("jobs_done"), "viol": s.get("viol"), "pcInv": s.get("pcInv"),
            "quake": bool(q.get("active")), "events": s.get("events"), "drops": s.get("dropEvents"),
            "picks": s.get("pickEvents"), "falls": qs.get("falls"), "cleared": qs.get("cleared"), "lifted": qs.get("lifted"),
            "dropped": qs.get("dropped"), "obs": len(q.get("obs") or []), "wall": time.time()}


def bekle(page, js, ms):
    try:
        page.wait_for_function(js, timeout=ms)
        return True
    except Exception:
        return False


def temiz_basla(page):
    """Koşuyu durdurur, ayarları varsayılana alır, kartı resetler. Reset bitince döner (kayıt bölünmeye hazır)."""
    page.evaluate("KM.stop()")
    for sel, v in (("#selJobs", "4000"), ("#selDl", "0"), ("#selQuake", "68"), ("#selHz", "50")):
        page.select_option(sel, v)
    page.evaluate("KM.resetBoard()")                       # köprünün /reset'i: ST-LINK yazılım reseti (sayfanın kendi yolu)


def baglan(page):
    """Koşuyu başlatır; oturum açılıp kart READY olunca True."""
    page.wait_for_timeout(2500)
    page.evaluate("KM.start()")
    if not bekle(page, "KM.stats().session !== 0", 20000):
        return False
    return bekle(page, "KM.stats().A && KM.stats().A.mode === %d" % READY, 15000)


def ata(bolumler, klasor, kimlik, ad):
    """Bölümleri senaryonun klasörüne .SVDat olarak yazar; kayit.json döndürür (boş bölüm yazılmaz)."""
    os.makedirs(klasor, exist_ok=True)
    kayit = {"kimlik": kimlik, "senaryo": ad, "bolumler": []}
    for b in bolumler:
        if b["bayt"] == 0:
            os.remove(b["path"])
            continue
        k = len(kayit["bolumler"]) + 1
        name = "%s_%d.SVDat" % (kimlik, k)
        desc = ("Web terminal senaryosu '%s'. Akilli Depo, urun + APP_SYSVIEW 1, USART6 921600. Bolum %.1f s, %d bayt, bitis: %s. "
                "Kesmeler kaydedilmez." % (ad, b["sure_s"], b["bayt"], b["bitis"]))
        with open(os.path.join(klasor, name), "wb") as f:
            f.write(SV.svdat_baslik("%s %s kayit %d" % (kimlik, ad, k), desc, b["t0"]))
            with open(b["path"], "rb") as raw:
                shutil.copyfileobj(raw, f)
        os.remove(b["path"])
        b = dict(b)
        b.pop("path")
        b["dosya"] = name
        b["t0_epoch"] = b["t0"]                    # bölümün başladığı an (PC saati): sayfa olaylarını kayıtta bulmak için
        b["baslangic"] = time.strftime("%H:%M:%S", time.localtime(b.pop("t0")))
        kayit["bolumler"].append(b)
    return kayit


def ana_bolum(kayit):
    bs = kayit["bolumler"]
    return max(bs, key=lambda b: b["bayt"]) if bs else None


def teknik_kayit(page):
    """Sayfanın teknik kaydı (#log, son 80 satır: protokol, senkron, sessizlik); okunamazsa boş liste."""
    try:
        return page.evaluate("Array.from(document.querySelectorAll('#log li')).map(li => li.textContent)")
    except Exception:
        return []


def pc_baglanti(page):
    """PC beyninin bağlantı sayaçları (KM.link(): yeniden bağlanma, sessizlik, cevapsız komut ...); yoksa None."""
    try:
        return page.evaluate("typeof KM.link === 'function' ? KM.link() : null")
    except Exception:
        return None


def denetle(sc, s0, s1, ornek, olaylar, err_n, kayit, normal_ctrl, sv=True):
    """Senaryonun ölçütleri: [(geçti mi, açıklama)]."""
    kimlik, _, sid, _, _, ozel = sc
    bs = kayit["bolumler"]
    isr = sum(b["isr"] for b in bs)
    bil = sum(b["bilinmeyen"] for b in bs)
    ovf = sum(b["overflow_paket"] for b in bs)
    oturumlar = sorted(set(o["session"] for o in ornek if o["session"]))
    resetli = isinstance(ozel, tuple)
    ayni = s0["session"] == s1["session"] and len(oturumlar) <= 1
    c = [((len(bs) >= 1 and isr == 0 and bil == 0) if sv else True,
          ("O1 SystemView: %d dosya, ISR %d, bilinmeyen %d, OVERFLOW %d paket" % (len(bs), isr, bil, ovf)) if sv else
          "O1 SystemView: kayıt alınmadı (--sv-yok, ürün firmware'i)"),
         (err_n == 0, "O2 sayfa hatası %d" % err_n)]
    pc_ok = (s1["viol"] or 0) == (s0["viol"] or 0) and (s1["pcInv"] or 0) == (s0["pcInv"] or 0)
    kart_ok = (not ayni) or (s1["violations"] == s0["violations"] and s1["invariant"] == s0["invariant"])
    c.append((pc_ok and kart_ok, "O3 PC ihlal %s→%s, PC değişmez %s→%s; kart ihlal %s→%s, değişmez %s→%s" %
              (s0["viol"], s1["viol"], s0["pcInv"], s1["pcInv"], s0["violations"], s1["violations"], s0["invariant"], s1["invariant"])))
    c.append((s1["session"] not in (None, 0) and s1["mode"] == READY, "O4 sonda oturum 0x%04X, mod %s (READY %d)" %
              (s1["session"] or 0, s1["mode"], READY)))
    if not resetli:
        c.append((ayni, "reset yok (oturumlar %s)" % ["0x%04X" % x for x in oturumlar]))
    if ozel == "is":
        c.append(((s1["jobs_done"] or 0) > (s0["jobs_done"] or 0), "iş bitti %s→%s" % (s0["jobs_done"], s1["jobs_done"])))
        c.append((s1["safe"] == s0["safe"], "SAFE yok (%s→%s)" % (s0["safe"], s1["safe"])))
    elif ozel == "deprem":
        seen = any(o["quake"] for o in ornek)
        c.append((seen and not s1["quake"], "deprem başladı %s, sonda sürüyor %s; düşen %s, kaldırılan %s" %
                  (seen, s1["quake"], (s1["drops"] or 0) - (s0["drops"] or 0), (s1["picks"] or 0) - (s0["picks"] or 0))))
    elif ozel in ERKEN_BITEN:                       # SVS-17 / 18: deprem PC'nin deprem fiziğinde; kilitlenme kartın sayacı
        seen = [o for o in ornek if o["quake"]]
        d = lambda k: (s1[k] or 0) - (s0[k] or 0)   # noqa: E731
        c.append((bool(seen) and not s1["quake"], "deprem başladı %s, sonda sürüyor %s" % (bool(seen), s1["quake"])))
        c.append((d("falls") >= 1, "düşen kutu %d" % d("falls")))
        c.append((d("cleared") >= 1, "YR'nin kaldırdığı %d" % d("cleared")))
        c.append((s1["obs"] == 0, "yerde kalan engel %s" % s1["obs"]))
        c.append(((s1["lifted"] or 0) == (s1["dropped"] or 0), "platformda robot yok (çekilen %s, bırakılan %s)" %
                  (s1["lifted"], s1["dropped"])))
        if ozel == "deprem_yr":
            c.append((d("jobs_done") >= 1, "iş bitti %s→%s" % (s0["jobs_done"], s1["jobs_done"])))
        else:
            dq = seen[0]["deadlocks"] if seen else None
            c.append((dq is not None and s0["deadlocks"] is not None and dq > s0["deadlocks"],
                      "deprem başladığında kartın kilitlenme sayacı %s (başta %s, sonda %s)" % (dq, s0["deadlocks"], s1["deadlocks"])))
    elif ozel == "stop":
        st = [e["txt"] for e in olaylar if "operatör tarafından durduruldu" in e.get("txt", "")]
        c.append((len(st) >= 1, "STOP olayı: %s" % (st[:1] or "yok")))
    elif ozel == "kopma":
        c.append(((s1["safe"] or 0) > (s0["safe"] or 0) and (s1["syncs"] or 0) > (s0["syncs"] or 0),
                  "SAFE %s→%s, senkron %s→%s" % (s0["safe"], s1["safe"], s0["syncs"], s1["syncs"])))
    elif ozel == "safe":
        c.append(((s1["safe"] or 0) > (s0["safe"] or 0), "SAFE %s→%s" % (s0["safe"], s1["safe"])))
    elif ozel == "toparlanma":
        c.append(((s1["recoveries"] or 0) > (s0["recoveries"] or 0), "toparlanma %s→%s" % (s0["recoveries"], s1["recoveries"])))
    elif ozel == "cpuhog" and not sv:
        c.append((True, "SystemView CPU ölçütü uygulanmaz (--sv-yok)"))
    elif ozel == "cpuhog":
        ab = ana_bolum(kayit)
        ctrl = (ab or {}).get("cpu", {}).get("ctrl")
        ok = ctrl is not None and normal_ctrl is not None and ctrl >= 2 * normal_ctrl
        c.append((ok, "SystemView ctrl CPU payı %s %% (normal senaryoda %s %%; ölçüt ≥ 2 kat)" % (ctrl, normal_ctrl)))
    elif resetli:
        neden = ozel[1]
        hello = [e["txt"] for e in olaylar if e.get("txt", "").startswith("Kart oturumu açıldı")]
        son = hello[-1] if hello else ""
        c.append((len(oturumlar) >= 2 and neden in son and "BAKIM" not in son,
                  "reset: oturumlar %s; son açılış '%s'" % (["0x%04X" % x for x in oturumlar], son)))
        if sv:
            c.append((len(bs) >= 2, "SystemView kaydı resetle bölündü: %d dosya, bitişler %s" % (len(bs), [b["bitis"] for b in bs])))
        if sid == "wd_irq" and sv:
            c.append((bool(bs) and bs[0]["bitis"].startswith("sessizlik"),
                      "IRQ_OFF'ta SystemView akışı kesildi (ilk bölüm '%s' ile bitti)" % (bs[0]["bitis"] if bs else "-")))
    return c


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--sv-port", default=None, help="USB–UART adaptörünün COM portu (SystemView); --sv-yok ile gerekmez")
    ap.add_argument("--sv-yok", dest="sv_yok", action="store_true",
                    help="SystemView kaydı alınmaz (ürün firmware'i): kart ve sayfa ölçütleri aynen, SystemView ölçütleri uygulanmaz")
    ap.add_argument("--port", default="COM6")
    ap.add_argument("--http", type=int, default=8766)
    ap.add_argument("--baud", type=int, default=921600)
    ap.add_argument("--out", required=True)
    ap.add_argument("--only", default="")
    ap.add_argument("--sayfa", default="pc/pc_kart_modu.html",
                    help="kart modu sayfasının depo köküne göre yolu (karşılaştırma için eski bir sürüm verilebilir)")
    ap.add_argument("--saglikli", type=int, default=SAGLIKLI_S,
                    help="reset senaryosundan önce sağlıklı çalışma (s); varsayılan 0 (her senaryo ST-LINK resetiyle başlar)")
    ap.add_argument("--kart-sayac", dest="kart_sayac", action="store_true",
                    help="taşıyıcının hata sayaçlarını her pencerenin başında ve sonunda SWD ile oku (kart durmaz; tanı için). "
                         "13.12.2026 deneyinde SWD okuması bağlantıyı aksatmadı (tests/hil/baglanti_kesinti.py --tetik swd).")
    a = ap.parse_args()
    out = a.out if os.path.isabs(a.out) else os.path.join(ROOT, a.out)
    os.makedirs(out, exist_ok=True)
    tmp = os.path.join(out, "_gecici")
    os.makedirs(tmp, exist_ok=True)
    secilen = [s for s in SENARYOLAR if not a.only or s[0] in a.only.split(",")]
    if not KK.port_free(a.port):
        print("FAIL %s başka bir program tarafından tutuluyor" % a.port)
        return 1
    adr = sayac_adresleri(ELF) if a.kart_sayac else {}
    print("Kart sayaçları: %s" % ({k: hex(v) for k, v in adr.items()} if adr else
                                 ("okunmuyor (--kart-sayac verilmedi)" if not a.kart_sayac else "adres bulunamadı (okunmayacak)")),
          flush=True)
    if not a.sv_yok and not a.sv_port:
        print("FAIL --sv-port verilmedi (ya da --sv-yok)")
        return 1
    rec = KayitYok() if a.sv_yok else T.Kaydedici(a.sv_port, a.baud, tmp)
    rec.start()
    kopru = KK.Kopru(a.port, a.http)
    sonuc = []
    normal_ctrl = None
    t_bas = time.time()
    try:
        with sync_playwright() as pw:
            br = pw.chromium.launch(channel="chrome")
            ctx = br.new_context()
            page = KK.open_page(ctx, URL % (a.http, a.sayfa.replace("\\", "/")))
            try:
                KK.connect_and_start(page)
                menu = page.eval_on_selector_all("#selScen option", "os => os.map(o => o.textContent)")
                for sc in SENARYOLAR:
                    if sc[1] >= len(menu) or sc[3] not in menu[sc[1]]:
                        raise RuntimeError("menü beklenen sırada değil: %d. seçenek '%s', aranan '%s'" %
                                           (sc[1], menu[sc[1]] if sc[1] < len(menu) else "-", sc[3]))
                print("Menü doğrulandı: %d senaryo" % len(menu), flush=True)
                onceki = ("00", "hazirlik")
                bekleyen = None                            # (sc, s0, s1, ornek, olaylar, err_n): kaydı gelince denetlenir
                bekleyen_kart = None
                bekleyen_pc = None                         # sayfanın teknik kaydı ve PC bağlantı sayaçları (senaryo penceresi)
                for sc in secilen + [None]:
                    if sc is None:                         # son senaryo: kaydı kapat, hepsini al
                        page.evaluate("KM.stop()")
                        bol = rec.bol(bitir=True)
                    else:                                  # sınır kartın resetidir: eski bölüm sessizlikle kapanır
                        temiz_basla(page)
                        page.wait_for_timeout(int((SV.SESSIZ_S + 0.7) * 1000))
                        bol = rec.topla()
                    kayit = ata(bol, os.path.join(out, "%s_%s" % onceki), onceki[0], onceki[1])
                    if bekleyen is not None:
                        b_sc = bekleyen[0]
                        checks = denetle(b_sc, *bekleyen[1:], kayit, normal_ctrl, sv=not a.sv_yok)
                        ab = ana_bolum(kayit)
                        if b_sc[2] == "normal" and ab:
                            normal_ctrl = ab.get("cpu", {}).get("ctrl")
                        ok = all(x[0] for x in checks)
                        kayit.update({"sonuc": "PASS" if ok else "FAIL", "denetimler": [[bool(x[0]), x[1]] for x in checks],
                                      "s0": bekleyen[1], "s1": bekleyen[2], "olaylar": [e.get("txt") for e in bekleyen[4]],
                                      "ana_bolum_cpu": (ab or {}).get("cpu"), "kart_sayaclari": bekleyen_kart,
                                      "pc": bekleyen_pc})
                        sonuc.append({"kimlik": b_sc[0], "senaryo": b_sc[2], "sonuc": kayit["sonuc"], "dosya": len(kayit["bolumler"]),
                                      "ctrl_cpu": ((ab or {}).get("cpu") or {}).get("ctrl"),
                                      "idle_cpu": ((ab or {}).get("cpu") or {}).get("IDLE"),
                                      "overflow": sum(x["overflow_paket"] for x in kayit["bolumler"]),
                                      "bilinmeyen": sum(x["bilinmeyen"] for x in kayit["bolumler"]),
                                      "okuma_araligi_max_ms": max([x.get("okuma_araligi_max_ms", 0) for x in kayit["bolumler"]] or [0]),
                                      "kart_son": (bekleyen_kart or {}).get("son")})
                        print("%s %s %s: %s" % ("PASS" if ok else "FAIL", b_sc[0], b_sc[2], "; ".join(x[1] for x in checks)), flush=True)
                    with open(os.path.join(out, "%s_%s" % onceki, "kayit.json"), "w", encoding="utf-8") as f:
                        json.dump(kayit, f, ensure_ascii=False, indent=1)
                    if sc is None:
                        break
                    kimlik, idx, sid, _, pencere, ozel = sc
                    onceki = (kimlik, sid)
                    if not baglan(page):
                        print("FAIL %s %s: kart READY olmadı (temiz başlangıç)" % (kimlik, sid), flush=True)
                    if isinstance(ozel, tuple) and a.saglikli > 0:
                        page.wait_for_timeout(a.saglikli * 1000)   # ardışık reset sayacı sıfırlansın (--saglikli)
                    page.wait_for_timeout(3000)
                    k0 = kart_sayaclari(adr)
                    s0 = stats(page)
                    err0 = len(page.errors)
                    tk0 = teknik_kayit(page)
                    ln0 = pc_baglanti(page)
                    page.select_option("#selScen", str(idx))
                    t_tik = time.time()
                    page.click("#bScen")
                    ornek = []
                    t_end = time.monotonic() + pencere
                    bitti_at = None
                    deprem_bitti = None
                    while time.monotonic() < t_end:
                        page.wait_for_timeout(500)
                        ornek.append(stats(page))
                        o = ornek[-1]
                        if ozel in ERKEN_BITEN and any(x["quake"] for x in ornek) and not o["quake"]:
                            deprem_bitti = deprem_bitti or time.monotonic()
                            if time.monotonic() - deprem_bitti >= DEPREM_SONRASI_S:
                                break
                        if ozel in ERKEN_BITEN and any(x["quake"] for x in ornek) and not o["quake"] and o["obs"] == 0 and \
                                (o["lifted"] or 0) == (o["dropped"] or 0):
                            bitti_at = bitti_at or time.monotonic()
                            if time.monotonic() - bitti_at >= 3.0:   # deprem bitti, yer temiz: 3 s daha kaydet, bitir
                                break
                        else:
                            bitti_at = None
                    if isinstance(ozel, tuple):                    # resetten sonra sayfa yeniden bağlanıp READY olsun
                        bekle(page, "KM.stats().session !== 0 && KM.stats().A && KM.stats().A.mode === %d" % READY, 20000)
                        ornek.append(stats(page))
                    s1 = stats(page)
                    k1 = kart_sayaclari(adr)
                    n_ev = (s1["events"] or 0) - (s0["events"] or 0)
                    olaylar = page.evaluate("n => KM.eventLog(n)", max(n_ev, 1)) if n_ev > 0 else []
                    bekleyen = (sc, s0, s1, ornek, olaylar, len(page.errors) - err0)
                    bekleyen_kart = {"bas": k0, "son": k1}
                    tk1 = teknik_kayit(page)
                    bekleyen_pc = {"teknik_kayit": [x for x in tk1 if x not in tk0], "baglanti_bas": ln0, "baglanti_son": pc_baglanti(page),
                                   "tik_epoch": t_tik,
                                   "deprem_epoch": next((x["wall"] for x in ornek if x["quake"]), None),
                                   "kilit_epoch": next((x["wall"] for x in ornek if s0["deadlocks"] is not None and
                                                        (x["deadlocks"] or 0) > s0["deadlocks"]), None),
                                   "oturum_epoch": [[x["wall"], x["session"]] for k, x in enumerate(ornek)
                                                    if k == 0 or x["session"] != ornek[k - 1]["session"]]}
                evs = page.evaluate("KM.eventLog(KM.stats().events)")     # sayfanın olay günlüğünün tamamı
                with open(os.path.join(out, "sayfa_gunlugu.txt"), "w", encoding="utf-8") as f:
                    for e in evs:
                        f.write("%8.1f s  R%s  %-6s %s\n" % ((e.get("t") or 0) / 1000.0, e.get("r") or 0, e.get("kind") or "",
                                                            e.get("txt") or ""))
                page.evaluate("KM.stop()")
            finally:
                ctx.close()
                br.close()
    finally:
        if rec.is_alive():                                 # hata yolunda kaydı kapat (olağan yolda zaten kapandı)
            try:
                rec.bol(bitir=True)
            except Exception:
                pass
        rec.join(5.0)
        if kopru.wait_exit(KK.CIKIS_SINIR_S) is None:
            kopru.kill()
        shutil.rmtree(tmp, ignore_errors=True)
    gecti = sum(1 for r in sonuc if r["sonuc"] == "PASS")
    with open(os.path.join(out, "ozet.json"), "w", encoding="utf-8") as f:
        json.dump({"baslangic": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(t_bas)), "sure_s": round(time.time() - t_bas),
                   "senaryolar": sonuc, "kaydedici_hatasi": rec.hata, "el_sikisma": rec.el_sikisma,
                   "dogrudan_start": rec.dogrudan_start}, f, ensure_ascii=False, indent=1)
    with open(os.path.join(out, "ozet.txt"), "w", encoding="utf-8") as f:
        f.write("%-7s %-11s %-5s %5s %9s %9s %8s %5s %8s  %s\n" % ("kimlik", "senaryo", "sonuc", "dosya", "ctrl %", "IDLE %",
                                                              "overflow", "bil", "aralik", "kart sayaçları (sonda)"))
        for r in sonuc:
            f.write("%-7s %-11s %-5s %5d %9s %9s %8d %5d %6sms  %s\n" % (r["kimlik"], r["senaryo"], r["sonuc"], r["dosya"],
                                                                r["ctrl_cpu"], r["idle_cpu"], r["overflow"], r["bilinmeyen"],
                                                                r["okuma_araligi_max_ms"], r["kart_son"]))
    print("OZET: %d / %d GECTI; klasör %s%s" % (gecti, len(secilen), out, ("; KAYDEDİCİ HATASI " + rec.hata) if rec.hata else ""))
    return 0 if gecti == len(secilen) and len(sonuc) == len(secilen) and not rec.hata else 1


if __name__ == "__main__":
    sys.exit(main())
