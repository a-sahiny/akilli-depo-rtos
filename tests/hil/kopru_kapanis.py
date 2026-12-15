"""Kart köprüsünün kapanış testi (PC-K18..K23): sayfa kapanınca köprü COM portu kapatıp çıkar mı, yenilemede, "Bağlantıyı
kes"te ve devralınmış eski sekmede açık kalır mı. Gerçek kartla: köprüyü (pc/kart_kopru.py) kendisi başlatır, sayfayı
Playwright ile Chrome'da açar, kartı yüklemez. Her kontrol GEÇTİ / KALDI basar, ham olaylar JSON'a yazılır, kalan varsa
çıkış kodu 1.
Kullanım:  python -I tests/hil/kopru_kapanis.py --port COM6 [--tarayici chrome|chromium] [--http 8766]
Port boş mu (Web Serial sekmesi kapandıktan sonra elle denetim):  python -I tests/hil/kopru_kapanis.py --port COM6 --port-bos-mu"""
import argparse
import json
import os
import socket
import subprocess
import sys
import threading
import time

import serial

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
BRIDGE = os.path.join(ROOT, "pc", "kart_kopru.py")
OUT = os.path.join(ROOT, "results", "kopru_kapanis")
YENI_SAYFA_S = 5.0      # kart_kopru.py ile aynı: sayfa yüklendikten bu kadar sonra kapanış yenileme sayılmaz
CIKIS_SINIR_S = 5.0     # sekme kapanınca köprünün çıkması için üst sınır: bildirim + KAPAT_BEKLE_S (2 s) + pay
YEDEK_SINIR_S = 6.0     # bildirim yokken: akış kopmasının fark edilmesi (en çok ~2 s) + 2 s + pay
ACIK_IZLE_S = 8.0       # köprünün açık kalması gereken durumlarda izlenen süre (KAPAT_BEKLE_S'nin 4 katı)
STARTED = []            # başlatılan köprüler: test hata verse de sonda kapatılır, COM port açık kalmaz


def port_free(port):
    """Portu açıp kapatabiliyorsa True: başka program tutmuyor."""
    try:
        s = serial.Serial(port, 1000000, timeout=0.1)
        s.close()
        return True
    except serial.SerialException:
        return False


class Kopru:
    """Köprü süreci: çıktısını satır satır toplar, çıkışını bekler."""

    def __init__(self, port, http):
        try:
            socket.create_connection(("127.0.0.1", http), 0.5).close()
            raise RuntimeError("127.0.0.1:%d'de başka bir sunucu (eski köprü?) dinliyor" % http)
        except OSError:
            pass                                                 # bağlanılamadı: port boş
        # -I ortam değişkenlerini (PYTHONIOENCODING) yok sayar: köprünün çıktısı -X utf8 ile UTF-8
        self.p = subprocess.Popen([sys.executable, "-I", "-X", "utf8", BRIDGE, "--port", port, "--http", str(http)], cwd=ROOT,
                                  stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace")
        STARTED.append(self)
        self.lines = []
        threading.Thread(target=self.pump, daemon=True).start()
        t0 = time.monotonic()
        while not any("hazır" in l for l in self.lines):
            if self.p.poll() is not None or time.monotonic() - t0 > 10.0:
                raise RuntimeError("köprü başlamadı: " + " | ".join(self.lines))
            time.sleep(0.05)

    def pump(self):
        for line in self.p.stdout:
            self.lines.append(line.rstrip())

    def wait_exit(self, limit):
        """Köprü limit saniye içinde çıkarsa geçen süre, çıkmazsa None."""
        t0 = time.monotonic()
        try:
            self.p.wait(limit)
            return time.monotonic() - t0
        except subprocess.TimeoutExpired:
            return None

    def kill(self):
        if self.p.poll() is None:
            self.p.kill()
            self.p.wait(5)

    def has(self, text):
        return any(text in l for l in self.lines)


def open_page(ctx, url):
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(url)
    page.wait_for_function("window.KM !== undefined")
    page.errors = errors
    page.loaded_at = time.monotonic()
    return page


def connect_and_start(page, via_button=False):
    """Köprüye bağlanır, koşuyu başlatır, kartla oturum açılınca (HELLO_RSP) döner; açılmazsa hata."""
    if via_button:
        page.click("#bBridge")
    else:
        page.evaluate("KM.connectBridge()")
    page.evaluate("KM.start()")
    page.wait_for_function("KM.stats().session !== 0", timeout=15000)


def rx_flowing(page, ms=1500):
    """Sayfa ms boyunca karttan bayt almaya devam ediyorsa True."""
    a = page.evaluate("KM.diag().lastRx")
    page.wait_for_timeout(ms)
    b = page.evaluate("KM.diag().lastRx")
    return b > a


def settle(page):
    """Yenileme penceresinin dışına çık: kapanış bildirimi yenileme sayılmasın."""
    left = YENI_SAYFA_S + 1.0 - (time.monotonic() - page.loaded_at)
    if left > 0:
        page.wait_for_timeout(int(left * 1000))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", default="COM6")
    ap.add_argument("--http", type=int, default=8766)
    ap.add_argument("--tarayici", default="chrome", choices=["chrome", "chromium"])
    ap.add_argument("--port-bos-mu", action="store_true", help="yalnız portun boş olduğunu denetle")
    a = ap.parse_args()

    if a.port_bos_mu:
        ok = port_free(a.port)
        print(("GEÇTİ: %s boş, başka program tutmuyor" if ok else "KALDI: %s'yı bir program tutuyor (sekme ya da köprü açık mı?)") % a.port)
        sys.exit(0 if ok else 1)

    from playwright.sync_api import sync_playwright

    if not port_free(a.port):
        sys.exit("%s başka bir program tarafından tutuluyor: testten önce kapatın" % a.port)
    os.makedirs(OUT, exist_ok=True)
    url = "http://127.0.0.1:%d/pc/pc_kart_modu.html" % a.http
    results = []

    def check(tid, title, ok, detail, kopru):
        results.append({"id": tid, "title": title, "pass": bool(ok), "detail": detail, "kopru_log": kopru.lines[:]})
        print("%s %s %s: %s" % ("GEÇTİ" if ok else "KALDI", tid, title, detail), flush=True)

    try:
        with sync_playwright() as pw:
            launch = (lambda: pw.chromium.launch(channel="chrome")) if a.tarayici == "chrome" else pw.chromium.launch

            # PC-K18: köprüye bağlı tek sekme kapatılır
            k = Kopru(a.port, a.http)
            br = launch()
            page = open_page(br.new_context(), url)
            connect_and_start(page)
            settle(page)
            errs = list(page.errors)
            page.close()
            dt = k.wait_exit(CIKIS_SINIR_S)
            free = dt is not None and port_free(a.port)
            how = "bildirim" if k.has("sayfa kapandi") else ("akış kopması" if k.has("akisi koptu") else "?")
            check("PC-K18", "Sekme kapanınca köprü çıkar", dt is not None and k.p.returncode == 0 and free and not errs,
                  "çıkış %s s (yol: %s), çıkış kodu %s, port boş %s, sayfa hatası %d"
                  % ("%.2f" % dt if dt is not None else "YOK", how, k.p.returncode, free, len(errs)), k)
            k.kill()
            br.close()

            # PC-K19: tarayıcı (bütün pencere) kapatılır
            k = Kopru(a.port, a.http)
            br = launch()
            page = open_page(br.new_context(), url)
            connect_and_start(page)
            settle(page)
            br.close()
            dt = k.wait_exit(CIKIS_SINIR_S)
            free = dt is not None and port_free(a.port)
            how = "bildirim" if k.has("sayfa kapandi") else ("akış kopması" if k.has("akisi koptu") else "?")
            check("PC-K19", "Tarayıcı kapanınca köprü çıkar", dt is not None and k.p.returncode == 0 and free,
                  "çıkış %s s (yol: %s), port boş %s" % ("%.2f" % dt if dt is not None else "YOK", how, free), k)
            k.kill()

            # PC-K20: kapanma bildirimi gitmez (çöküş benzetimi): yedek yol
            k = Kopru(a.port, a.http)
            br = launch()
            page = open_page(br.new_context(), url)
            connect_and_start(page)
            settle(page)
            page.evaluate("navigator.sendBeacon = () => true")       # bildirim gönderilmez
            page.close()
            dt = k.wait_exit(YEDEK_SINIR_S)
            free = dt is not None and port_free(a.port)
            check("PC-K20", "Bildirim yokken akış kopmasıyla çıkar", dt is not None and free and k.has("akisi koptu") and not k.has("sayfa kapandi"),
                  "çıkış %s s, akış kopması yolu %s, port boş %s" % ("%.2f" % dt if dt is not None else "YOK", k.has("akisi koptu"), free), k)
            k.kill()
            br.close()

            # PC-K21: yenileme (F5) köprüyü kapatmaz
            k = Kopru(a.port, a.http)
            br = launch()
            page = open_page(br.new_context(), url)
            connect_and_start(page)
            settle(page)
            page.reload()
            page.wait_for_function("window.KM !== undefined")
            page.loaded_at = time.monotonic()
            alive = k.wait_exit(ACIK_IZLE_S) is None
            connect_and_start(page)
            flow = rx_flowing(page)
            settle(page)
            page.close()
            dt = k.wait_exit(CIKIS_SINIR_S)
            check("PC-K21", "Yenilemede köprü açık kalır", alive and flow and dt is not None,
                  "%.0f s açık %s, yeniden bağlanıp bayt aldı %s, sonra sekme kapanınca çıktı %s" % (ACIK_IZLE_S, alive, flow, dt is not None), k)
            k.kill()
            br.close()

            # PC-K22: "Bağlantıyı kes" köprüyü kapatmaz
            k = Kopru(a.port, a.http)
            br = launch()
            page = open_page(br.new_context(), url)
            connect_and_start(page)
            settle(page)
            page.click("#bClose")
            alive = k.wait_exit(ACIK_IZLE_S) is None
            connect_and_start(page, via_button=True)
            flow = rx_flowing(page)
            planned = any("kapanacak" in l for l in k.lines)        # kesip yeniden bağlanırken kapanış hiç planlanmamalı
            settle(page)
            page.close()
            dt = k.wait_exit(CIKIS_SINIR_S)
            check("PC-K22", "\"Bağlantıyı kes\"te köprü açık kalır", alive and flow and not planned and dt is not None,
                  "%.0f s açık %s, kapanış planlanmadı %s, yeniden bağlanıp bayt aldı %s, sonra sekme kapanınca çıktı %s"
                  % (ACIK_IZLE_S, alive, not planned, flow, dt is not None), k)
            k.kill()
            br.close()

            # PC-K23: iki sekme; devralınmış eski sekme kapanınca köprü açık kalır, son sekme kapanınca çıkar
            k = Kopru(a.port, a.http)
            br = launch()
            ctx = br.new_context()
            pa = open_page(ctx, url)
            connect_and_start(pa)
            pb = open_page(ctx, url)
            connect_and_start(pb)                                    # A'ya "devralindi" gider
            settle(pb)
            pa.close()
            alive = k.wait_exit(ACIK_IZLE_S) is None
            flow = rx_flowing(pb)
            pb.close()
            dt = k.wait_exit(CIKIS_SINIR_S)
            check("PC-K23", "Eski sekme köprüyü kapatmaz, son sekme kapatır", alive and flow and dt is not None,
                  "A kapanınca %.0f s açık %s, B bayt alıyor %s, B kapanınca çıktı %s" % (ACIK_IZLE_S, alive, flow, dt is not None), k)
            k.kill()
            br.close()

    finally:
        for k in STARTED:
            k.kill()                                         # hata yolunda da köprü kalmaz

    ok = sum(r["pass"] for r in results)
    with open(os.path.join(OUT, "kopru_kapanis.json"), "w", encoding="utf-8") as f:
        json.dump({"tarayici": a.tarayici, "port": a.port, "sonuc": results}, f, ensure_ascii=False, indent=1)
    print("PC-K25 Web Serial yolu: SINANMADI (port seçimi tıklama ister); sekme kapandıktan sonra: "
          "python -I tests/hil/kopru_kapanis.py --port %s --port-bos-mu" % a.port)
    print("ÖZET: %d / %d GEÇTİ; ayrıntı results/kopru_kapanis/kopru_kapanis.json" % (ok, len(results)))
    sys.exit(0 if ok == len(results) else 1)


if __name__ == "__main__":
    main()
