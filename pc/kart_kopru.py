"""Kart köprüsü: PC kart modu sayfasını (pc/pc_kart_modu.html) Web Serial olmadan karta bağlar. Yerel bir HTTP sunucusu
açar (yalnız 127.0.0.1): depo dosyalarını sunar, seri hattan gelen baytları sayfaya olay akışıyla (/rx), sayfanın
baytlarını seri hatta (/tx) taşır. /reset kartı ST-LINK ile yazılım resetiyle yeniden başlatır. Çerçeve bilmez.
Sayfa kapanınca (sekme, pencere ya da bütün tarayıcı) köprü seri portu kapatıp kendiliğinden çıkar; sayfa yenilenince
(F5) ya da "Bağlantıyı kes"te çıkmaz. İki yol: sayfanın kapanırken gönderdiği /kapat bildirimi (sendBeacon) ve, o
bildirim gitmezse (tarayıcı çöktü, süreç öldü), köprüyü tutan sekmenin /rx akışının kopması.
Kullanım: python pc/kart_kopru.py --port COM6 [--http 8765]
Sonra tarayıcıda: http://127.0.0.1:8765/pc/pc_kart_modu.html"""
import argparse
import functools
import http.server
import os
import queue
import subprocess
import threading
import time

import serial

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
CLI = r"C:\Program Files\STMicroelectronics\STM32Cube\STM32CubeProgrammer\bin\STM32_Programmer_CLI.exe"
KAPAT_BEKLE_S = 2.0     # kapanış kararından sonra bekleme; bu sürede sayfa ya da /rx bağlantısı gelirse vazgeçilir
YENI_SAYFA_S = 5.0      # son sayfa isteği bundan yeniyse kapanma işareti yenileme sayılır: F5'te yeni sayfa önce
                        # istenir, eski sayfa sonra kapanır (bildirim ve akış kopması yeni sayfa isteğinden sonra gelir)


class Bridge:
    """Seri hat, tek dinleyicili alım kuyruğu (yeni /rx bağlantısı eskisinin yerini alır) ve kapanış kararı."""

    def __init__(self, port, baud):
        self.port = port
        self.s = serial.Serial(port, baud, timeout=0.01, write_timeout=2.0)
        self.s.reset_input_buffer()
        self.q = queue.Queue(maxsize=4096)
        self.gen = 0                    # /rx kuşağı: her yeni sayfa bağlantısında artar
        self.rejected = 0               # eski kuşaktan gelip reddedilen /tx, /reset ve /ayril (H-91)
        self.lock = threading.Lock()    # seri yazma ve alive
        self.alive = True               # False: port kapanıyor, karta yazılmaz
        # Kapanış durumu: birden çok istek iş parçacığı yazar, st kilidiyle bütün olarak okunur ve yazılır.
        self.st = threading.Lock()
        self.live = 0                   # açık /rx akışının kuşağı; 0: akış yok
        self.detached = 0               # "Bağlantıyı kes" diyen kuşak: onun akışının kopması kapanış sayılmaz
        self.last_page = 0.0            # son sayfa (.html) isteğinin zamanı (time.monotonic, s)
        self.close_at = None            # portun kapanacağı zaman (time.monotonic, s); None: kapanış yok
        self.t = threading.Thread(target=self.rx, daemon=True)
        self.t.start()

    def rx(self):
        while self.alive:
            try:
                data = self.s.read(1)
                if not data:
                    continue
                n = self.s.in_waiting
                if n > 0:
                    data += self.s.read(n)
            except serial.SerialException:
                return                                  # port kapandı (çıkış): alım biter
            try:
                self.q.put_nowait(data)
            except queue.Full:
                pass                                    # dinleyen yok ya da yavaş: eski baytlar atılır (sayfa yeniden eşitlenir)

    def write(self, data):
        """Baytları karta yazar; port kapanıyorsa yazmaz ve False döndürür."""
        with self.lock:
            if not self.alive:
                return False
            self.s.write(data)
            return True

    def page_loaded(self):
        """Bir sayfa istendi: bekleyen kapanış iptal, yenileme penceresi başlar."""
        with self.st:
            self.last_page = time.monotonic()
            cancelled = self.close_at is not None
            self.close_at = None
        if cancelled:
            print("kopru: yeni sayfa geldi, kapanistan vazgecildi", flush=True)

    def connected(self):
        """Yeni /rx bağlantısı: kuşağı artırır, bekleyen kapanışı iptal eder; yeni kuşağı döndürür."""
        with self.st:
            self.gen += 1
            self.live = self.gen
            self.close_at = None
            return self.gen

    def stream_lost(self, me):
        """Sayfanın /rx akışı koptu. Köprüyü tutan son kuşaksa ve "Bağlantıyı kes" demediyse sayfa kapanmış sayılır
        (sendBeacon gitmediğinde yedek yol: tarayıcı çöktü ya da süreç öldü)."""
        with self.st:
            if self.live == me:
                self.live = 0
            last = me == self.gen and self.detached != me
        if last:
            self.want_close("kopruyu tutan sayfanin akisi koptu")

    def page_closed(self, gen_text):
        """Sayfa kapandı (pagehide -> sendBeacon /kapat, gövdede sayfanın kuşağı). Köprüyü tutan sekme ya da, hiç
        bağlanılmadıysa, herhangi bir sekme kapanınca kapanış; devralınmış eski sekme ya da hiç bağlanmamış başka sekme
        köprüyü kapatmaz."""
        with self.st:
            holder = self.gen != 0 and gen_text == str(self.gen)
            nobody = self.gen == 0
        if holder or nobody:
            self.want_close("sayfa kapandi")
        else:
            print("kopru: kopruyu tutmayan bir sekme kapandi (kusak %s, gecerli %d): kopru acik kaliyor"
                  % (gen_text or "yok", self.gen), flush=True)

    def detach(self, me):
        """"Bağlantıyı kes": bu kuşağın akışının kopması kapanış sayılmaz, köprü açık kalır."""
        with self.st:
            self.detached = me
            self.close_at = None

    def want_close(self, why):
        """Kapanış kararı: KAPAT_BEKLE_S sonra port kapanır. Az önce sayfa istendiyse (yenileme) kapanılmaz."""
        with self.st:
            now = time.monotonic()
            reload = now - self.last_page < YENI_SAYFA_S
            if not reload and self.close_at is None:
                self.close_at = now + KAPAT_BEKLE_S
        if reload:
            print("kopru: %s, ama az once sayfa istendi (yenileme): kapanmiyor" % why, flush=True)
        else:
            print("kopru: %s; %.0f s icinde yeni sayfa gelmezse %s kapanacak" % (why, KAPAT_BEKLE_S, self.port), flush=True)

    def due(self):
        """Kapanış zamanı geldiyse True."""
        with self.st:
            return self.close_at is not None and time.monotonic() >= self.close_at

    def stop(self):
        """Alımı durdurur ve portu kapatır; birden çok kez çağrılabilir."""
        with self.lock:
            self.alive = False
        self.t.join(0.5)                                # read zaman aşımı 10 ms: iş parçacığı hemen biter
        self.s.close()


def handler(bridge):
    class H(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *a, **k):
            super().__init__(*a, directory=ROOT, **k)

        def log_message(self, fmt, *args):
            pass                                        # her istek konsola yazılmaz

        def do_GET(self):
            if self.path == "/":
                self.send_response(302)                 # kök: kart modu sayfası
                self.send_header("Location", "/pc/pc_kart_modu.html")
                self.end_headers()
                return None
            if self.path != "/rx":
                if not (self.path.startswith("/pc/") or self.path.startswith("/docs/")):
                    return self.send_error(404)         # yalnız sayfa ve belgeler sunulur (.git, kaynak kod değil)
                if self.path.split("?")[0].endswith(".html"):
                    bridge.page_loaded()                # yenilemede yeni sayfa, eskisinin kapanma işaretinden önce gelir
                return super().do_GET()
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            me = bridge.connected()
            while not bridge.q.empty():
                bridge.q.get_nowait()                   # eski bağlantının kalanları atılır
            try:
                self.wfile.write(b"event: gen\ndata: %d\n\n" % me)   # sayfa /tx, /reset ve /ayril'a bu kuşağı ekler (H-91)
                self.wfile.flush()
                while me == bridge.gen:
                    try:
                        data = bridge.q.get(timeout=1.0)
                        self.wfile.write(b"data: " + data.hex().encode() + b"\n\n")
                    except queue.Empty:
                        self.wfile.write(b": canli\n\n")
                    self.wfile.flush()
                self.wfile.write(b"event: devralindi\ndata: %d\n\n" % bridge.gen)   # başka sayfa bağlandı: bu sekme durur
                self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                bridge.stream_lost(me)                  # sekme kapandı ya da "Bağlantıyı kes": hangisi olduğuna stream_lost bakar

        def do_POST(self):
            n = int(self.headers.get("Content-Length", "0"))
            body = self.rfile.read(n).decode("ascii", "replace").strip()
            if self.path == "/kapat":
                bridge.page_closed(body)                # sendBeacon başlık taşıyamaz: kuşak gövdede
                code, msg = 200, b"ok"
            elif self.path in ("/tx", "/reset", "/ayril") and self.headers.get("X-Kopru-Gen", "") != str(bridge.gen):
                bridge.rejected += 1                    # H-91: eski sekme (ya da kuşak bilmeyen eski sayfa sürümü) karta yazamaz
                print("kopru: eski sekmenin %s istegi reddedildi (kusak %s, gecerli %d), toplam %d"
                      % (self.path, self.headers.get("X-Kopru-Gen", "yok"), bridge.gen, bridge.rejected), flush=True)
                code, msg = 409, b"eski baglanti"
            elif self.path == "/tx":
                try:
                    ok = bridge.write(bytes.fromhex(body))
                    code, msg = (200, b"ok") if ok else (503, b"kopru kapaniyor")
                except ValueError:
                    code, msg = 400, b"hex degil"
            elif self.path == "/ayril":
                bridge.detach(bridge.gen)
                code, msg = 200, b"ok"
            elif self.path == "/reset":
                r = subprocess.run([CLI, "-c", "port=SWD", "mode=HOTPLUG", "-rst"], capture_output=True, text=True, timeout=60)
                code, msg = (200, b"ok") if r.returncode == 0 else (500, b"ST-LINK reset basarisiz")
            else:
                code, msg = 404, b"yok"
            self.send_response(code)
            self.send_header("Content-Type", "text/plain")
            self.send_header("Content-Length", str(len(msg)))
            self.end_headers()
            self.wfile.write(msg)

    return H


def closer(bridge, srv):
    """Kapanış zamanı gelince portu kapatır ve sunucuyu durdurur; serve_forever döner, süreç biter. Mesaj main'de
    yazılır: çıktı kapanmışsa (konsol yok) print hata verse bile sunucu önce durmuş olur."""
    while not bridge.due():
        time.sleep(0.2)
    bridge.stop()
    srv.shutdown()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", default="COM6")
    ap.add_argument("--baud", type=int, default=1000000)
    ap.add_argument("--http", type=int, default=8765)
    a = ap.parse_args()
    b = Bridge(a.port, a.baud)
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", a.http), functools.partial(handler(b)))
    threading.Thread(target=closer, args=(b, srv), daemon=True).start()
    print("kart köprüsü hazır: http://127.0.0.1:%d/pc/pc_kart_modu.html (seri %s); sayfa kapanınca port kapanır ve köprü çıkar"
          % (a.http, a.port), flush=True)
    try:
        srv.serve_forever()
        print("kart köprüsü: sayfa kapandı, %s kapatıldı; çıkılıyor" % a.port, flush=True)
    except KeyboardInterrupt:
        print("kart köprüsü: Ctrl+C, %s kapatılıyor" % a.port, flush=True)
    finally:
        b.stop()
        srv.server_close()


if __name__ == "__main__":
    main()
