"""SystemView turu: kart testlerini SystemView derlemesiyle (APP_SYSVIEW 1) koşar ve her testin SystemView kaydını ayrı alır.

Kullanıcı isteği (13.12.2026): "bu kaydı tüm testlerde de almalısın ayrı ayrı", "klasörlü bir şekilde kaydet". Kartta
RTOS_Final_Project_product_sysview.elf olmalı; USB–UART adaptörü USART6'ya bağlı (docs/24_SystemView).

Nasıl çalışır: test grupları (HIL, FI / WD, kabul, anahtar) olağan komutlarıyla, tek süreçte ve olağan sırayla koşar; test
betikleri değişmez. Bir iş parçacığı adaptörün COM portundan SystemView akışını kaydeder. Test betiği bir testi bitirip
"PASS <kimlik>" ya da "FAIL <kimlik>" satırını bastığında kaydedici karta STOP gönderir, o ana kadarki bölümleri o testin
klasörüne .SVDat olarak yazar ve START ile yeni bölümü açar (STOP / START el sıkışma gerektirmez). Böylece iki sonuç satırı
arasında kaydedilen her şey o teste aittir. Test kartı resetlerse (her HIL senaryosunun başı, FI'ların çoğu, watchdog
testleri) akış susar; kaydedici 0,5 s sessizlikte bölümü kapatır, yeniden el sıkışır ve yeni bölüm açar. Bu yüzden bir testin
birden çok bölümü olabilir: <kimlik>_1.SVDat, <kimlik>_2.SVDat ... Her dosya SystemView'da File → Load Recording ile açılır.

Klasörler (--out altında):
  01_hil/HIL-01/HIL-01_1.SVDat, kayit.json     test betiğinin kendi kayıtları: 01_hil/test/, komut çıktısı: 01_hil/test.log
  02_fi_wd/..., 03_kabul/..., 04_anahtar/...    bir testten sonra kalan bölümler: <grup>/_test_sonrasi/
  tur_ozet.json, tur_ozet.txt                  her test: sonuç, bölüm sayısı, olay, taşma, kesme olayı, bilinmeyen kimlik

Kullanım:
  python -I tests/hil/sysview_tur.py --sv-port COM10 --port COM6 --out results/sysview_tur_1312 [--grup hil,fi,kabul,anahtar]
         [--only HIL-01,HIL-08] [--fi-test FI-08,FI-14] [--kabul-only AT-06]
Çıkış kodu: bütün testler ve bütün kayıt denetimleri (kesme olayı 0, bilinmeyen kimlik 0) geçtiyse 0, değilse 1."""
import argparse
import json
import os
import queue
import re
import shutil
import subprocess
import sys
import threading
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sysview_uart as SV  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
SONUC = re.compile(r"^\s*(PASS|FAIL)\s+([A-Z]+-[0-9A-Za-z-]+)")
# Windows seri hata bayrakları (ClearCommError): pyserial her okumada bunları okuyup atıyor. Bayt düşmesinin yerini ayırmak için
# (13.12.2026) sarılıp sayılır: CE_OVERRUN = adaptör yongasının alma FIFO'su taştı (USB zamanında okumadı), CE_RXOVER = sürücünün
# kuyruğu taştı (uygulama okumadı), CE_FRAME = çerçeve hatası (hat / gürültü / baud).
SERI_HATA = {"CE_RXOVER": 0x0001, "CE_OVERRUN": 0x0002, "CE_RXPARITY": 0x0004, "CE_FRAME": 0x0008, "CE_BREAK": 0x0010}
seri_hata_sayac = {k: 0 for k in SERI_HATA}


def seri_hata_kancasi():
    """pyserial'in Windows ClearCommError çağrısını sarar (bir kez); başka platformda bir şey yapmaz."""
    try:
        from serial import serialwin32
    except ImportError:
        return
    w = serialwin32.win32
    if getattr(w, "_akilli_depo_kanca", False):
        return
    asil = w.ClearCommError

    def sarili(handle, flags, comstat):
        r = asil(handle, flags, comstat)
        try:
            v = flags._obj.value                 # ctypes.byref(DWORD) -> DWORD
        except AttributeError:
            v = 0
        for k, bit in SERI_HATA.items():
            if v & bit:
                seri_hata_sayac[k] += 1
        return r
    w.ClearCommError = sarili
    w._akilli_depo_kanca = True


class Kaydedici(threading.Thread):
    """Adaptörün COM portundan SystemView akışını bölüm bölüm kaydeder. Bölüm: bir START'tan STOP'a ya da kartın resetine
    kadar gelen baytlar. Bitmiş bölümler 'kova'da bekler; ana iş parçacığı bol() ile kovayı alır (o anki bölüm de kapatılır)."""

    def __init__(self, port, baud, tmp_dir):
        super().__init__(daemon=True)
        self.port = port
        self.baud = baud
        self.tmp_dir = tmp_dir
        self.istek = queue.Queue()
        self.kova = []
        self.hata = None
        self.sira = 0
        self.el_sikisma = 0             # başarılı el sıkışma sayısı (kart resetlerinden sonra)
        self.dogrudan_start = 0         # el sıkışmasız START ile açılan bölüm (kart zaten RECORDING durumundaydı)

    # --- ana iş parçacığının çağırdıkları ---
    def bol(self, bitir=False):
        """O anki bölümü kapatır, kovadaki bölümleri döndürür. bitir=False ise kayıt yeni bölümle sürer."""
        done = threading.Event()
        out = []
        self.istek.put(("bitir" if bitir else "bol", out, done))
        if not done.wait(10.0):
            raise RuntimeError("kaydedici cevap vermiyor")
        return out

    def topla(self):
        """Yalnız kapanmış bölümleri döndürür; açık bölüme dokunmaz (STOP / START yok). Sınır kartın resetiyse kullanılır:
        reset eski bölümü sessizlikle kapatır, yeni oturumun bölümü sıradaki işe kalır (sysview_senaryo.py)."""
        done = threading.Event()
        out = []
        self.istek.put(("topla", out, done))
        if not done.wait(10.0):
            raise RuntimeError("kaydedici cevap vermiyor")
        return out

    def run(self):
        try:
            self._run()
        except Exception as e:  # iş parçacığı hatası ana iş parçacığında raporlanır
            self.hata = repr(e)

    # --- kayıt iş parçacığı ---
    def _yeni(self, first=b""):
        self.sira += 1
        path = os.path.join(self.tmp_dir, "bolum_%04d.bin" % self.sira)
        cur = {"path": path, "f": open(path, "wb"), "p": SV.Parser(), "n": 0, "t0": time.time(), "m0": time.monotonic()}
        cur["son"] = cur["m0"]
        cur["hata0"] = dict(seri_hata_sayac)
        if first:
            self._ekle(cur, first)
        return cur

    def _ekle(self, cur, d):
        cur["f"].write(d)
        cur["n"] += len(d)
        cur["p"].feed(d)
        cur["son"] = time.monotonic()

    def _kapat(self, cur, neden):
        cur["f"].close()
        p = cur["p"]
        self.kova.append({"path": cur["path"], "bayt": cur["n"], "t0": cur["t0"], "sure_s": round(cur["son"] - cur["m0"], 3),
                          "bitis": neden, "gecis": p.count[4], "api": p.api, "idle": p.count[17],
                          "overflow_paket": p.count[1], "kayip": p.dropped, "isr": sum(p.count[i] for i in SV.ISR_IDS),
                          "bilinmeyen": p.unknown, "tasklar": sorted(set(p.tasks.values())), "sysdesc": p.sysdesc[:1],
                          "cpu": p.cpu_payi(), "okuma_araligi_max_ms": round(cur.get("aralik_max", 0.0) * 1000.0, 1),
                          "seri_hata": {k: seri_hata_sayac[k] - cur["hata0"][k] for k in SERI_HATA}})

    def _durdur(self, s, cur):
        s.write(bytes([SV.CMD_STOP]))
        t1 = time.monotonic()
        while time.monotonic() - t1 < 0.4:
            d = s.read(4096)
            if d:
                self._ekle(cur, d)

    def _ac(self, s):
        """Kayıt yokken: önce el sıkışmayı dener (kart resetten yeni çıktıysa 'SV..' der), cevap yoksa START gönderir (kart
        el sıkışmış ama durdurulmuşsa akış başlar). İkisi de olmazsa None (kart açılıyor ya da resette)."""
        s.reset_input_buffer()
        s.write(b"SV" + bytes([3, 32]))
        got = bytearray()
        t1 = time.monotonic()
        while len(got) < 4 and time.monotonic() - t1 < 0.25:
            got += s.read(4 - len(got))
        if len(got) == 4 and bytes(got[:2]) == b"SV":
            self.el_sikisma += 1
            s.write(bytes([SV.CMD_START]))
            return self._yeni()
        s.reset_input_buffer()
        s.write(bytes([SV.CMD_START]))
        d = bytearray()
        t1 = time.monotonic()
        while time.monotonic() - t1 < 0.25:
            d += s.read(4096)
        if len(d) >= 16:                # START sonrası açılış paketleri geldi: akış paket sınırından başlar
            self.dogrudan_start += 1
            return self._yeni(bytes(d))
        return None

    def _run(self):
        import serial  # noqa: E402  (yalnız gerçek kartta)
        seri_hata_kancasi()
        s = serial.Serial(self.port, self.baud, timeout=0.05)
        s.set_buffer_size(rx_size=SV.RX_KUYRUK)     # sürücü kuyruğu 1 MB: kısa takılma bayt düşürmesin (HIL-06 kaydı)
        cur = None
        try:
            while True:
                try:
                    kind, out, done = self.istek.get_nowait()
                except queue.Empty:
                    kind = None
                if kind == "topla":
                    out.extend(self.kova)
                    self.kova = []
                    done.set()
                    continue
                if kind is not None:
                    was = cur is not None
                    if was:
                        self._durdur(s, cur)
                        self._kapat(cur, "test sonu" if kind == "bol" else "tur sonu")
                        cur = None
                    out.extend(self.kova)
                    self.kova = []
                    if kind == "bitir":
                        done.set()
                        return
                    if was:
                        s.write(bytes([SV.CMD_START]))
                        cur = self._yeni()
                    done.set()
                    continue
                if cur is None:
                    cur = self._ac(s)
                    continue
                t_oku = time.monotonic()        # iki okuma arası işlem süresi: sürücü kuyruğu bu sürede dolar (tanı)
                if "t_son_oku" in cur:
                    cur["aralik_max"] = max(cur.get("aralik_max", 0.0), t_oku - cur["t_son_oku"])
                d = s.read(4096)
                cur["t_son_oku"] = time.monotonic()
                if d:
                    self._ekle(cur, d)
                elif time.monotonic() - cur["son"] > SV.SESSIZ_S:
                    self._kapat(cur, "sessizlik (kart resetlendi)")
                    cur = None
        finally:
            if cur is not None:
                cur["f"].close()
            s.close()


def ata(bolumler, klasor, kimlik, sonuc, grup_adi, komut):
    """Bölümleri testin klasörüne .SVDat olarak yazar; kayit.json'u günceller. Boş bölümler (0 bayt) dosyaya yazılmaz."""
    os.makedirs(klasor, exist_ok=True)
    kayit_path = os.path.join(klasor, "kayit.json")
    kayit = {"kimlik": kimlik, "sonuc": sonuc, "grup": grup_adi, "komut": komut, "bolumler": []}
    if os.path.exists(kayit_path):
        with open(kayit_path, encoding="utf-8") as f:
            kayit = json.load(f)
        kayit["sonuc"] = sonuc or kayit.get("sonuc")
    for b in bolumler:
        if b["bayt"] == 0:
            os.remove(b["path"])
            continue
        k = len(kayit["bolumler"]) + 1
        name = "%s_%d.SVDat" % (kimlik, k)
        title = "%s kayit %d (%s)" % (kimlik, k, grup_adi)
        desc = ("Akilli Depo, urun + APP_SYSVIEW 1, USART6 921600. Test sonucu %s. Bolum %.1f s, %d bayt, bitis: %s. "
                "Kesmeler kaydedilmez." % (sonuc or "-", b["sure_s"], b["bayt"], b["bitis"]))
        with open(os.path.join(klasor, name), "wb") as f:
            f.write(SV.svdat_baslik(title, desc, b["t0"]))
            with open(b["path"], "rb") as raw:
                shutil.copyfileobj(raw, f)
        os.remove(b["path"])
        b = dict(b)
        b.pop("path")
        b["dosya"] = name
        b["baslangic"] = time.strftime("%H:%M:%S", time.localtime(b.pop("t0")))
        kayit["bolumler"].append(b)
    with open(kayit_path, "w", encoding="utf-8") as f:
        json.dump(kayit, f, ensure_ascii=False, indent=1)
    return kayit


def grup_kos(ad, klasor, komut, a, ozet):
    """Bir test grubunu kayıtla koşar. Sonuç satırlarında kaydı böler. ozet listesine her testin satırını ekler."""
    os.makedirs(klasor, exist_ok=True)
    tmp = os.path.join(klasor, "_gecici")
    os.makedirs(tmp, exist_ok=True)
    rec = Kaydedici(a.sv_port, a.baud, tmp)
    rec.start()
    time.sleep(0.8)                     # kaydedici kartı yakalasın (START ya da el sıkışma)
    print("== %s: %s" % (ad, " ".join(komut)), flush=True)
    log = open(os.path.join(klasor, "test.log"), "w", encoding="utf-8")
    t0 = time.monotonic()
    p = subprocess.Popen(komut, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    for raw in p.stdout:
        line = raw.decode("utf-8", errors="replace").rstrip("\r\n")
        log.write(line + "\n")
        log.flush()
        print("   " + line, flush=True)
        m = SONUC.match(line)
        if m and rec.is_alive():
            kayit = ata(rec.bol(), os.path.join(klasor, m.group(2)), m.group(2), m.group(1), ad, " ".join(komut))
            satir = ozet_satiri(ad, kayit)
            ozet.append(satir)
            print("   [kayıt] %s: %d bölüm, %d olay, OVERFLOW %d, ISR %d, bilinmeyen %d" %
                  (m.group(2), satir["bolum"], satir["gecis"] + satir["api"], satir["overflow_paket"], satir["isr"],
                   satir["bilinmeyen"]), flush=True)
    rc = p.wait()
    log.close()
    kalan = rec.bol(bitir=True) if rec.is_alive() else []
    rec.join(5.0)
    if kalan:
        kayit = ata(kalan, os.path.join(klasor, "_test_sonrasi"), "_test_sonrasi", None, ad, " ".join(komut))
    shutil.rmtree(tmp, ignore_errors=True)
    print("== %s bitti: çıkış kodu %d, %.0f s; el sıkışma %d, doğrudan START %d%s" %
          (ad, rc, time.monotonic() - t0, rec.el_sikisma, rec.dogrudan_start,
           ("; KAYDEDİCİ HATASI " + rec.hata) if rec.hata else ""), flush=True)
    return rc, rec.hata


def ozet_satiri(grup, kayit):
    bs = kayit["bolumler"]
    return {"grup": grup, "kimlik": kayit["kimlik"], "sonuc": kayit["sonuc"], "bolum": len(bs),
            "bayt": sum(b["bayt"] for b in bs), "gecis": sum(b["gecis"] for b in bs), "api": sum(b["api"] for b in bs),
            "overflow_paket": sum(b["overflow_paket"] for b in bs), "kayip": sum(b["kayip"] for b in bs),
            "isr": sum(b["isr"] for b in bs), "bilinmeyen": sum(b["bilinmeyen"] for b in bs),
            "dosyalar": [b["dosya"] for b in bs]}


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--sv-port", required=True, help="USB–UART adaptörünün COM portu (SystemView akışı)")
    ap.add_argument("--port", default="COM6", help="kartın ST-LINK sanal seri portu (testler)")
    ap.add_argument("--baud", type=int, default=921600)
    ap.add_argument("--out", required=True, help="kayıt kök klasörü (proje klasörüne göre ya da tam yol)")
    ap.add_argument("--grup", default="hil,fi,kabul,anahtar")
    ap.add_argument("--only", default="", help="HIL grubunda yalnız bu senaryolar (test_hil.js --only)")
    ap.add_argument("--fi-test", default="", help="FI / WD grubunda yalnız bu testler (product_fi.py --test)")
    ap.add_argument("--kabul-only", default="", help="kabul grubunda yalnız bu senaryolar (test_hil.js --set kabul --only)")
    a = ap.parse_args()
    out = a.out if os.path.isabs(a.out) else os.path.join(ROOT, a.out)
    rel = os.path.relpath(out, ROOT)
    os.makedirs(out, exist_ok=True)
    py = sys.executable
    hil = ["node", os.path.join(ROOT, "tests", "hil", "test_hil.js"), "--port", a.port, "--out", os.path.join(rel, "01_hil", "test")]
    if a.only:
        hil += ["--only", a.only]
    fi = [py, "-I", os.path.join(ROOT, "tests", "hil", "product_fi.py"), "--port", a.port, "--out", os.path.join(out, "02_fi_wd", "test")]
    if a.fi_test:
        fi += ["--test", a.fi_test]
    kab = ["node", os.path.join(ROOT, "tests", "hil", "test_hil.js"), "--port", a.port, "--set", "kabul", "--out",
           os.path.join(rel, "03_kabul", "test")]
    if a.kabul_only:
        kab += ["--only", a.kabul_only]
    anh = [py, "-I", os.path.join(ROOT, "tests", "hil", "anahtar_kuyruk.py"), "--port", a.port]
    gruplar = {"hil": ("01_hil", hil), "fi": ("02_fi_wd", fi), "kabul": ("03_kabul", kab), "anahtar": ("04_anahtar", anh)}
    ozet = []
    kodlar = {}
    t0 = time.time()
    for g in a.grup.split(","):
        ad, komut = gruplar[g]
        once = set(os.listdir(os.path.join(ROOT, "results", "anahtar_kuyruk"))) if g == "anahtar" and \
            os.path.isdir(os.path.join(ROOT, "results", "anahtar_kuyruk")) else set()
        rc, hata = grup_kos(ad, os.path.join(out, ad), komut, a, ozet)
        kodlar[ad] = {"cikis_kodu": rc, "kaydedici_hatasi": hata}
        if g == "anahtar":              # anahtar_kuyruk.py kaydını sabit klasöre yazar: yenisini grubun klasörüne kopyala
            d = os.path.join(ROOT, "results", "anahtar_kuyruk")
            for n in sorted(set(os.listdir(d)) - once):
                shutil.copy2(os.path.join(d, n), os.path.join(out, ad, n))
    test_fail = [r["kimlik"] for r in ozet if r["sonuc"] != "PASS"]
    kayit_fail = [r["kimlik"] for r in ozet if r["isr"] or r["bilinmeyen"] or r["bolum"] == 0]
    with open(os.path.join(out, "tur_ozet.json"), "w", encoding="utf-8") as f:
        json.dump({"baslangic": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(t0)), "sure_s": round(time.time() - t0),
                   "gruplar": kodlar, "testler": ozet, "test_kalan": test_fail, "kayit_kalan": kayit_fail}, f,
                  ensure_ascii=False, indent=1)
    with open(os.path.join(out, "tur_ozet.txt"), "w", encoding="utf-8") as f:
        f.write("%-8s %-10s %-5s %6s %10s %8s %8s %4s %4s\n" % ("grup", "test", "sonuc", "bolum", "bayt", "olay", "overflow",
                                                                  "isr", "bil"))
        for r in ozet:
            f.write("%-8s %-10s %-5s %6d %10d %8d %8d %4d %4d\n" % (r["grup"][:8], r["kimlik"], r["sonuc"], r["bolum"], r["bayt"],
                                                                   r["gecis"] + r["api"], r["overflow_paket"], r["isr"],
                                                                   r["bilinmeyen"]))
    n = len(ozet)
    print("OZET: test %d / %d PASS; kayıt denetimi (bölüm > 0, ISR 0, bilinmeyen 0) %d / %d; taşmalı test %d; klasör %s" %
          (n - len(test_fail), n, n - len(kayit_fail), n, sum(1 for r in ozet if r["overflow_paket"]), out))
    if test_fail:
        print("Kalan testler: " + ", ".join(test_fail))
    if kayit_fail:
        print("Kaydı denetimden kalanlar: " + ", ".join(kayit_fail))
    return 0 if not test_fail and not kayit_fail and all(not k["kaydedici_hatasi"] for k in kodlar.values()) else 1


if __name__ == "__main__":
    sys.exit(main())
