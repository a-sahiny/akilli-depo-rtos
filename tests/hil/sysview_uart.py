"""SystemView UART kaydı kart testi (SVW-04, SVW-05; APP_SYSVIEW 1 firmware'i).

Kartın USART6'sına (PC6 TX = Arduino D1, PC7 RX = D0, GND) bağlı USB–UART adaptörünün COM portundan SystemView'ın UART
kaydedicisiyle konuşur: kartı ST-LINK ile resetler, el sıkışır ("S V" + sürüm; kart "S V 3 3" der), kaydı başlatır (komut 1),
akışı süre boyunca okur ve SystemView paketlerini çözer, sonda kaydı durdurur (komut 2). Karta firmware yüklemez.
Paket biçimi App/Vendor/segger/SEGGER_SYSVIEW.c'den: kimliği < 24 olan olayların alanları sabit, >= 24 olanlar kimlik + uzunluk
taşır; her paketin sonunda zaman farkı (LEB128). Kontroller:
  SVW-04a el sıkışması   SVW-04b ürünün 6 task'ı adıyla geldi   SVW-04c görev geçişi ve Blocked durumları var (çekirdek yaması)
  SVW-04d kuyruk / mutex olayı var   SVW-04e taşma (kayıp paket) 0   SVW-04f çözüm hizalı kaldı (bilinmeyen kimlik 0)
  SVW-05  kesme olayı (ISR giriş / çıkış / zamanlayıcıya dönüş) 0
Kullanım:  python -I tests/hil/sysview_uart.py --port COM7 [--sure 30] [--baud 921600] [--reset/--no-reset] [--out results/sysview]
SVW-07 (kayıt sürerken ürün testleri): --surekli --no-reset --sure 3600 --dur-dosyasi <yol>. Bu kipte SVW-04/05 yerine tek
satır basılır (SVW-07r): testler kartı her resetlediğinde betik yeniden el sıkışır, kaydı yeniden başlatır ve her oturumu ayrı
sayar; dur dosyası oluşunca (ya da --sure dolunca) kaydı durdurur. Kesme olayı ve bilinmeyen kimlik 0 olmalı.
Çıkış kodu: hepsi GEÇTİ ise 0, değilse 1. Ham akış ve özet --out klasörüne yazılır."""
import argparse
import collections
import json
import os
import subprocess
import sys
import time

CLI = r"C:\Program Files\STMicroelectronics\STM32Cube\STM32CubeProgrammer\bin\STM32_Programmer_CLI.exe"
TASKS = {"parser", "ctrl", "tx", "imu", "display", "supervisor"}
CMD_START = 1
CMD_STOP = 2

# Kimliği < 24 olayların alanları: 'u' LEB128 sayı, 's' dizgi (uzunluk + baytlar). Sonra hep zaman farkı gelir.
FIXED = {
    0: "", 1: "u", 2: "u", 3: "", 4: "u", 5: "", 6: "u", 7: "uu", 8: "u", 9: "uus", 10: "", 11: "", 12: "u", 13: "uu",
    14: "s", 15: "u", 16: "u", 17: "", 18: "", 19: "u", 20: "", 21: "uuuu",
}
NAMES = {1: "OVERFLOW", 2: "ISR_ENTER", 3: "ISR_EXIT", 4: "TASK_START_EXEC", 5: "TASK_STOP_EXEC", 6: "TASK_START_READY",
         7: "TASK_STOP_READY", 8: "TASK_CREATE", 9: "TASK_INFO", 10: "TRACE_START", 11: "TRACE_STOP", 13: "SYSTIME_US",
         14: "SYSDESC", 17: "IDLE", 18: "ISR_TO_SCHEDULER", 21: "STACK_INFO", 24: "INIT", 25: "NAME_RESOURCE",
         27: "NUMMODULES", 28: "END_CALL", 29: "TASK_TERMINATE"}
ISR_IDS = {2, 3, 18}
# Hiza denetimi: bu projede olay kimlikleri ≤ 127 (sistem 24..31, FreeRTOS API 32..127; modül olayı yok) ve uzunluk taşıyan
# paketler kısa (API olayı ~20 B, dizgi en çok 128 B). Bunların dışı, akıştan bayt düştüğünü gösterir (13.12.2026, HIL-06 kaydı:
# bir xQueueGenericSend'in zaman farkı ve sonraki paketin başlığı kayıptı; çözüm 2,6 MB'lık dosyanın 1,4 MB'ında takılmıştı).
MAX_ID = 127
MAX_LEN = 512
RX_KUYRUK = 1 << 20     # seri sürücünün alma kuyruğu, bayt (Windows'ta SetupComm; 1 MB = 64 KB/s'de ~16 s)


class Need(Exception):
    """Paketin kalanı henüz gelmedi."""


class Parser:
    """SystemView akışını paket paket çözer; yarım paketi bir sonraki okumaya bırakır."""

    def __init__(self):
        self.buf = bytearray()
        self.count = collections.Counter()
        self.tasks = {}                 # kimlik -> ad
        self.sysdesc = []
        self.dropped = 0
        self.unknown = 0
        self.api = 0                    # kimliği >= 32 olay (FreeRTOS API: kuyruk, semaphore, mutex)
        self.ts = 0                     # zaman farklarının toplamı (µs, TIM2 1 MHz)
        self.run = collections.Counter()    # bağlam -> çalışma süresi (µs); bağlam task kimliği ya da "IDLE"
        self.cur = None                 # şu an çalışan bağlam: START_EXEC (4) ya da IDLE (17) açar, STOP_EXEC (5) kapatır
        self.t_cur = 0

    def cpu_payi(self):
        """Task adına göre çalışma payı (%): her bağlamın START_EXEC / IDLE'dan bir sonraki geçişe kadarki süresi, sayılan
        toplam süreye bölünür. Kesmeler kaydedilmediği için kesme süresi o an çalışan task'a yazılır (docs/24_SystemView 1)."""
        tot = sum(self.run.values())
        if tot <= 0:
            return {}
        return {("IDLE" if k == "IDLE" else self.tasks.get(k, str(k))): round(100.0 * v / tot, 2) for k, v in self.run.items()}

    def _u(self, i):
        v = 0
        s = 0
        while True:
            if i >= len(self.buf):
                raise Need()
            b = self.buf[i]
            i += 1
            v |= (b & 0x7F) << s
            s += 7
            if b < 0x80:
                return v, i
            if s > 35:
                raise ValueError("LEB128 taşması")

    def _s(self, i):
        if i >= len(self.buf):
            raise Need()
        n = self.buf[i]
        i += 1
        if n == 255:
            if i + 2 > len(self.buf):
                raise Need()
            n = (self.buf[i] << 8) | self.buf[i + 1]
            i += 2
        if i + n > len(self.buf):
            raise Need()
        return bytes(self.buf[i:i + n]).decode("ascii", "replace"), i + n

    def feed(self, data):
        self.buf += data
        while self.buf:
            try:
                used = self._one()
            except Need:
                return
            del self.buf[:used]

    def _one(self):
        """Bir paketi çözer. Yan etkiler (sayaçlar) yalnız paket zaman farkıyla birlikte tamamsa uygulanır: yarım paket
        sonraki okumada baştan çözülür ve iki kez sayılmamalı (HT-SVW-01 parça parça akışla yakaladı)."""
        eid, i = self._u(0)
        vals = []
        if eid < 24:
            if eid not in FIXED:
                self.unknown += 1
                return 1                # hizalama kayboldu: bir bayt atla, say
            for f in FIXED[eid]:
                v, i = self._u(i) if f == "u" else self._s(i)
                vals.append(v)
        else:
            if eid > MAX_ID:
                self.unknown += 1
                return 1                # hizalama kayboldu (akıştan bayt düştü): bir bayt atla, say
            n, i = self._u(i)
            if n > MAX_LEN:
                self.unknown += 1
                return 1                # aynı: uydurma bir uzunluk çözümü sonsuza dek bekletmesin
            if i + n > len(self.buf):
                raise Need()
            i += n
        d, i = self._u(i)               # zaman farkı: buradan sonra paket tamam
        if eid == 9:
            self.tasks[vals[0]] = vals[2]
        elif eid == 14:
            self.sysdesc.append(vals[0])
        elif eid == 1:
            self.dropped += vals[0]
        elif eid >= 32:
            self.api += 1
        self.ts += d
        if eid in (4, 5, 17):           # bağlam değişti: geçen süre önceki bağlama
            if self.cur is not None:
                self.run[self.cur] += self.ts - self.t_cur
            self.cur = vals[0] if eid == 4 else ("IDLE" if eid == 17 else None)
            self.t_cur = self.ts
        self.count[eid] += 1
        return i


def reset_board():
    r = subprocess.run([CLI, "-c", "port=SWD", "mode=HOTPLUG", "-rst"], capture_output=True, text=True, timeout=60)
    if r.returncode != 0:
        raise RuntimeError("ST-LINK reset başarısız: " + r.stdout[-300:])
    time.sleep(1.5)                     # açılış: task'lar oluşur, USART6 RX DMA kurulur


SESSIZ_S = 0.5      # kayıt sürerken akış bu kadar susarsa kart resetlenmiş (ya da kilitlenmiş) sayılır
AYLAR = ("Oca", "Şub", "Mar", "Nis", "May", "Haz", "Tem", "Ağu", "Eyl", "Eki", "Kas", "Ara")


def svdat_baslik(title, desc, t=None):
    """SystemView kayıt dosyasının (.SVDat) metin başlığı. Biçim SystemView V4.10b'nin kendi kaydettiği dosyadan alındı
    (results/sysview/svw06_systemview.SVDat): ';' ile başlayan CRLF satırlar, hemen ardından karttan START komutundan sonra
    gelen ham akış (bu betiğin _akis.bin dosyalarıyla aynı baytlar). Başlıkta satır sonu olmamalı."""
    tm = time.localtime(t)
    when = "%02d %s %d %02d:%02d:%02d" % (tm.tm_mday, AYLAR[tm.tm_mon - 1], tm.tm_year, tm.tm_hour, tm.tm_min, tm.tm_sec)
    rows = [";", "; Version      SEGGER SystemView V4.10b", "; RecordTime   " + when, "; Author       Akilli Depo betikleri",
            "; Title        " + " ".join(title.split()), "; Description  " + " ".join(desc.split()), "; Offset Core0 0", ";"]
    return ("\r\n".join(rows) + "\r\n").encode("utf-8")


def hello_retry(s, bekle):
    """El sıkışır: "SV" + sürüm gönderir, 4 baytlık "SV.." cevabını 0,25 s bekler, gelmezse yineler (kart açılırken RX DMA
    henüz kurulmamış olabilir). Cevabı ya da süre dolarsa None döndürür; ikinci değer başarısız deneme sayısıdır."""
    t0 = time.monotonic()
    tries = 0
    while time.monotonic() - t0 < bekle:
        s.reset_input_buffer()
        s.write(b"SV" + bytes([3, 32]))
        got = bytearray()
        t1 = time.monotonic()
        while len(got) < 4 and time.monotonic() - t1 < 0.25:
            got += s.read(4 - len(got))
        if len(got) == 4 and bytes(got[:2]) == b"SV":
            return bytes(got), tries
        tries += 1
    return None, tries


def surekli(a, s, raw, check):
    """SVW-07 kaydı: başka testler kartı resetlerken kaydı sürdürür. Her resetten sonra yeniden el sıkışır ve yeni bir
    oturum açar (yarım kalan paket atılır, her oturum kendi çözücüsüyle sayılır). --sure dolunca ya da --dur-dosyasi
    oluşunca kaydı durdurur. Kesme olayı ve bilinmeyen kimlik her oturumda 0 olmalı; taşma (OVERFLOW) bilgi olarak yazılır."""
    def dur_istendi():
        return a.dur_dosyasi is not None and os.path.exists(a.dur_dosyasi)

    oturumlar = []
    toplam_deneme = 0
    t_end = time.monotonic() + a.sure
    while time.monotonic() < t_end and not dur_istendi():
        h, tries = hello_retry(s, 1.0)
        toplam_deneme += tries
        if h is None:
            continue                    # kart açılıyor, kilitli ya da resette: yeniden dene
        s.write(bytes([CMD_START]))
        p = Parser()
        n = 0
        t_bas = time.monotonic()
        son = t_bas
        neden = "sessizlik"
        while True:
            d = s.read(4096)
            now = time.monotonic()
            if d:
                raw.write(d)
                n += len(d)
                p.feed(d)
                son = now
            elif now - son > SESSIZ_S:
                break                   # kart resetlendi: akış kesildi
            if now >= t_end or dur_istendi():
                neden = "son"
                s.write(bytes([CMD_STOP]))
                t1 = time.monotonic()
                while time.monotonic() - t1 < 0.5:
                    d = s.read(4096)
                    if d:
                        raw.write(d)
                        n += len(d)
                        p.feed(d)
                break
        o = {"bas_s": round(t_bas - (t_end - a.sure), 2), "sure_s": round(son - t_bas, 2), "bayt": n,
             "bitis": neden, "gecis": p.count[4], "api": p.api, "overflow_paket": p.count[1], "kayip": p.dropped,
             "isr": sum(p.count[i] for i in ISR_IDS), "bilinmeyen": p.unknown,
             "tasklar": sorted(set(p.tasks.values()))}
        oturumlar.append(o)
        print("  oturum %d: %.1f s'de başladı, %.1f s, %d bayt, geçiş %d, API %d, OVERFLOW %d (kayıp %d), ISR %d, "
              "bilinmeyen %d, bitiş %s" % (len(oturumlar), o["bas_s"], o["sure_s"], n, o["gecis"], o["api"],
                                          o["overflow_paket"], o["kayip"], o["isr"], o["bilinmeyen"], neden), flush=True)
    isr = sum(o["isr"] for o in oturumlar)
    bil = sum(o["bilinmeyen"] for o in oturumlar)
    kayip = sum(o["kayip"] for o in oturumlar)
    ovf = sum(o["overflow_paket"] for o in oturumlar)
    bayt = sum(o["bayt"] for o in oturumlar)
    check("SVW-07r", "kayıt resetler boyunca sürdü", len(oturumlar) >= 1 and bayt > 0 and isr == 0 and bil == 0,
          "%d oturum, %d bayt, ISR %d, bilinmeyen %d, OVERFLOW %d paket (kayıp %d olay; bilgi), başarısız el sıkışma "
          "denemesi %d" % (len(oturumlar), bayt, isr, bil, ovf, kayip, toplam_deneme))
    return {"oturumlar": oturumlar, "bayt": bayt, "isr": isr, "bilinmeyen": bil, "overflow_paket": ovf, "kayip": kayip,
            "basarisiz_el_sikisma": toplam_deneme}


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--port", required=True, help="USB–UART adaptörünün COM portu (ST-LINK'in COM6'sı değil)")
    ap.add_argument("--baud", type=int, default=921600)
    ap.add_argument("--sure", type=float, default=30.0, help="kayıt süresi, s")
    ap.add_argument("--reset", dest="reset", action="store_true", default=True)
    ap.add_argument("--no-reset", dest="reset", action="store_false", help="kart resetlenmez (başka test sürerken)")
    ap.add_argument("--out", default=os.path.join("results", "sysview"))
    ap.add_argument("--surekli", action="store_true",
                    help="SVW-07: başka testler kartı resetlerken kaydı sürdürür (her resetten sonra yeniden el sıkışır)")
    ap.add_argument("--dur-dosyasi", dest="dur_dosyasi", default=None,
                    help="--surekli kipinde bu dosya oluşunca kayıt durur (--sure üst sınır olarak kalır)")
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    stamp = time.strftime("%Y%m%d_%H%M%S")
    sonuc = {}

    def check(tid, title, ok, detail):
        sonuc[tid] = bool(ok)
        print("%s %s %s: %s" % ("PASS" if ok else "FAIL", tid, title, detail), flush=True)

    import serial  # noqa: E402  (yalnız gerçek kartta gerekir; host testi HT-SVW-01 pyserial'siz koşar)

    if a.reset:
        reset_board()
    s = serial.Serial(a.port, a.baud, timeout=0.05)
    s.set_buffer_size(rx_size=RX_KUYRUK)    # Windows sürücü kuyruğu (pyserial varsayılanı 4 KB): 64 KB/s'de kısa takılma bayt düşürmesin
    if a.surekli:
        with open(os.path.join(a.out, stamp + "_surekli_akis.bin"), "wb") as raw:
            ozet = surekli(a, s, raw, check)
        s.close()
        path = os.path.join(a.out, stamp + "_surekli_ozet.json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(ozet, f, ensure_ascii=False, indent=1)
        gecti = sum(sonuc.values())
        print("OZET: %d / %d GECTI; kayıt %s" % (gecti, len(sonuc), path))
        return 0 if gecti == len(sonuc) else 1
    s.reset_input_buffer()
    s.write(b"SV" + bytes([3, 32]))     # PC merhabası: kart sürümü yok sayar
    hello = bytearray()
    t0 = time.monotonic()
    while len(hello) < 4 and time.monotonic() - t0 < 3.0:
        hello += s.read(4 - len(hello))
    check("SVW-04a", "el sıkışması", bytes(hello[:2]) == b"SV" and len(hello) == 4,
          "karttan %s (beklenen 53 56 03 03)" % (hello.hex(" ") or "cevap yok"))
    raw = open(os.path.join(a.out, stamp + "_akis.bin"), "wb")
    p = Parser()
    total = 0
    if sonuc["SVW-04a"]:
        s.write(bytes([CMD_START]))
        t0 = time.monotonic()
        while time.monotonic() - t0 < a.sure:
            d = s.read(4096)
            if d:
                raw.write(d)
                total += len(d)
                p.feed(d)
        s.write(bytes([CMD_STOP]))
        t1 = time.monotonic()
        while time.monotonic() - t1 < 0.5:
            d = s.read(4096)
            if d:
                raw.write(d)
                total += len(d)
                p.feed(d)
    raw.close()
    s.close()
    names = set(p.tasks.values())
    check("SVW-04b", "ürünün task'ları", TASKS <= names, "gelen adlar %s" % sorted(names))
    check("SVW-04c", "görev geçişi ve Blocked", p.count[4] > 100 and p.count[7] > 0 and p.count[17] > 0,
          "START_EXEC %d, STOP_READY %d, IDLE %d" % (p.count[4], p.count[7], p.count[17]))
    check("SVW-04d", "kuyruk / semaphore / mutex olayları", p.api > 0, "API olayı %d" % p.api)
    check("SVW-04e", "taşma yok", p.count[1] == 0 and p.dropped == 0, "OVERFLOW %d paket, kayıp %d" % (p.count[1], p.dropped))
    check("SVW-04f", "çözüm hizalı", p.unknown == 0 and total > 0, "bilinmeyen kimlik %d, %d bayt (%.1f KB/s)" %
          (p.unknown, total, total / max(a.sure, 1e-3) / 1024))
    check("SVW-05", "kesme olayı yok", sum(p.count[i] for i in ISR_IDS) == 0 and total > 0,
          "ISR_ENTER %d, ISR_EXIT %d, ISR_TO_SCHEDULER %d" % (p.count[2], p.count[3], p.count[18]))
    ozet = {"sonuc": sonuc, "bayt": total, "sure_s": a.sure, "olaylar": {NAMES.get(k, str(k)): v for k, v in sorted(p.count.items())},
            "api_olay": p.api, "tasklar": {str(k): v for k, v in p.tasks.items()}, "sysdesc": p.sysdesc, "kayip": p.dropped,
            "bilinmeyen": p.unknown, "zaman_s": p.ts / 1e6}
    path = os.path.join(a.out, stamp + "_ozet.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(ozet, f, ensure_ascii=False, indent=1)
    gecti = sum(sonuc.values())
    print("OZET: %d / %d GECTI; kayıt %s" % (gecti, len(sonuc), path))
    return 0 if gecti == len(sonuc) else 1


if __name__ == "__main__":
    sys.exit(main())
