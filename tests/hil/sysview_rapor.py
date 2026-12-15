"""SystemView kayıtlarının çevrimdışı çözümü: rapor sayfasının verisi (docs/24_SystemView/systemview_raporu.html).

Ne yapar: results/ altındaki senaryo turlarının (sysview_senaryo.py çıktısı) her .SVDat dosyasını baştan çözer ve sayfanın
ihtiyaç duyduğu özetleri tek bir JSON dosyasına yazar: task başına CPU payı, saniyelik pay serisi, en uzun kesintisiz çalışma,
hazır olduktan sonra çalışmaya başlama gecikmesi, kuyruk trafiği (hangi task hangi kuyruğa kaç kez yazdı / okudu), kaydın
sonundaki son olaylar (reset senaryoları) ve kayıt kalitesi (taşma, bilinmeyen paket, seri hata bayrağı).
Karta dokunmaz, yalnız dosya okur. Rapor testleri RT-01..05 de burada koşar (--sina).

Kullanım (depo kökünde):
    python -I tests/hil/sysview_rapor.py --cikti tools/html/24_systemview/veri.json --sina
"""
import argparse
import collections
import glob
import json
import os
import re
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sysview_uart as SV  # noqa: E402  (çözücü: Parser, olay adları)

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
RES = os.path.join(ROOT, "results")
ELF = os.path.join(RES, "fw", "RTOS_Final_Project_product_sysview.elf")                  # 13.12 16:52 derlemesi (fw_1312d)
ELF_ESKI = os.path.join(RES, "fw", "onceki_1312a", "RTOS_Final_Project_product_sysview.elf")  # 13.12 04:12, düzeltmelerden önce
NM_GLOB = r"C:\ST\STM32CubeIDE_2.3.0\STM32CubeIDE\plugins\com.st.stm32cube.ide.mcu.externaltools.gnu-tools-for-stm32.*.win32_*\tools\bin\arm-none-eabi-nm.exe"

# Turlar: klasör, kısa ad, açıklama. Sıra sayfadaki sıradır.
# Turlar: klasör, kısa ad, açıklama, kartta koşan SystemView ELF'i (kuyruk adresleri derlemeye göre değişir). Eski üç tur
# (15:20–15:57) düzeltmeli derlemeden (16:24) önce koşuldu: sabahki ELF.
TURLAR = [
    ("sysview_senaryo_1312e", "son", "Son tur: düzeltmeli firmware + H-123 düzeltmeli sayfa (13.12.2026 akşam)", ELF),
    ("sysview_senaryo_1312d", "t4", "4. tur: düzeltmeli firmware, H-123'ten önceki sayfa", ELF),
    ("sysview_senaryo_1312d_tekrar1", "t4r1", "4. tur tekrarı 1: SVS-10 ve SVS-11", ELF),
    ("sysview_senaryo_1312d_tekrar2", "t4r2", "4. tur tekrarı 2: SVS-10 ve SVS-11", ELF),
    ("sysview_senaryo_1312c", "t3", "3. tur: düzeltmelerden önceki firmware, SWD okumasız", ELF_ESKI),
    ("sysview_senaryo_1312b", "t2", "2. tur: düzeltmelerden önceki firmware, her senaryodan önce SWD okuması", ELF_ESKI),
    ("sysview_senaryo_1312", "t1", "1. tur: düzeltmelerden önceki firmware, ilk kaydedici (4 KB sürücü kuyruğu)", ELF_ESKI),
]
# Canlı çözümle eşlik (RT-02) için bilinen istisna: 1. turun canlı sayıları hiza denetimi eklenmeden önceki çözücüyle
# üretildi; bayt kaybından sonra o çözücü takılıp saymayı bıraktı (H-122). Bu iki kayıtta doğru olan çevrimdışı çözümdür.
RT02_ISTISNA = {("t1", "SVS-07_1.SVDat"), ("t1", "SVS-09_1.SVDat")}
RAM_TABAN = 0x20000000          # sysview.c: SEGGER_SYSVIEW_SetRAMBase(0x20000000): olaydaki adres = gerçek adres - taban
API_AD = {32 + 58: "xQueueGenericSend", 32 + 60: "xQueueGenericReceive"}   # apiID_OFFSET 32 + apiID_XQUEUEGENERIC{SEND,RECEIVE}
PENCERE_US = 1_000_000          # saniyelik seri: 1 s pencere
SON_OLAY = 12                   # kaydın sonundan saklanan olay sayısı (reset senaryolarında son anlar)


_KUYRUK_ONBELLEK = {}


def kuyruk_adlari(elf=ELF):
    """Firmware'in sembol tablosundan statik kuyruk / mutex / mesaj kutusu nesnelerinin adresleri: adres -> ad.
    xQueueCreateStatic'in döndürdüğü tutamaç StaticQueue_t nesnesinin adresidir; SystemView kimliği küçültmeden yazar
    (SEGGER_SYSVIEW_ID_BASE 0, SHIFT 0)."""
    if elf in _KUYRUK_ONBELLEK:
        return _KUYRUK_ONBELLEK[elf]
    nm = sorted(glob.glob(NM_GLOB))
    if not nm or not os.path.exists(elf):
        return {}
    out = subprocess.run([nm[-1], "-S", elf], capture_output=True, text=True).stdout
    ham = []
    for line in out.splitlines():
        p = line.split()
        if len(p) == 4 and p[2] in "bBdD" and (p[3].endswith("_obj") or p[3] == "xStaticTimerQueue.0"):
            ham.append((int(p[0], 16), p[3][:-4] if p[3].endswith("_obj") else "timer kuyruğu"))
    # İki modülde aynı adlı yerel nesne (pause_ack): bağlayıcı her dosyanın .bss'ini bir arada tutar; en yakın komşu nesneye
    # göre ayrılır (imu.c'de seismic_mb, display.c'de scene_mb).
    yer = {n: a for a, n in ham}
    ad = {}
    for a, n in ham:
        if n == "pause_ack" and "seismic_mb" in yer and "scene_mb" in yer:
            n += " (imu)" if abs(a - yer["seismic_mb"]) < abs(a - yer["scene_mb"]) else " (ekran)"
        ad[a] = n
    _KUYRUK_ONBELLEK[elf] = ad
    return ad


class Cozucu(SV.Parser):
    """Canlı çözücünün aynısı (sayaçlar, CPU payı) + rapor için ek izler. Ek izler yalnız paket tamamlanınca güncellenir."""

    def __init__(self, pencere_us=None):
        super().__init__()
        self.pencere_us = pencere_us or PENCERE_US
        self.pencere = collections.defaultdict(collections.Counter)   # pencere no -> bağlam -> µs
        self.dilim_max = collections.Counter()                         # bağlam -> en uzun kesintisiz çalışma (µs)
        self.dilim_say = collections.Counter()
        self.hazir = {}                                                # task kimliği -> hazır olduğu an (µs)
        self.gecikme = collections.defaultdict(list)                   # task kimliği -> hazır→çalışma (µs)
        self.kuyruk = collections.Counter()                            # (bağlam, api, kuyruk) -> sayı
        self.son = collections.deque(maxlen=SON_OLAY)
        self._tam = None

    def _one(self):
        eid, i = self._u(0)
        vals = []
        if eid < 24:
            if eid not in SV.FIXED:
                self.unknown += 1
                return 1
            for f in SV.FIXED[eid]:
                v, i = self._u(i) if f == "u" else self._s(i)
                vals.append(v)
        else:
            if eid > SV.MAX_ID:
                self.unknown += 1
                return 1
            n, i = self._u(i)
            if n > SV.MAX_LEN:
                self.unknown += 1
                return 1
            if i + n > len(self.buf):
                raise SV.Need()
            payload = bytes(self.buf[i:i + n])
            i += n
        d, i = self._u(i)
        # Buradan sonra paket tamam: canlı çözücüyle aynı sayaçlar
        if eid == 9:
            self.tasks[vals[0]] = vals[2]
        elif eid == 14:
            self.sysdesc.append(vals[0])
        elif eid == 1:
            self.dropped += vals[0]
        elif eid >= 32:
            self.api += 1
        prev_ts = self.ts
        self.ts += d
        if eid in (4, 5, 17):
            if self.cur is not None:
                self._yaz(self.cur, self.t_cur, self.ts)
            self.cur = vals[0] if eid == 4 else ("IDLE" if eid == 17 else None)
            self.t_cur = self.ts
        self.count[eid] += 1
        # Rapor için ek izler
        if eid == 6:                                    # TASK_START_READY: task hazır
            self.hazir.setdefault(vals[0], self.ts)
        elif eid == 4:                                  # TASK_START_EXEC: hazırdan çalışmaya geçti
            t0 = self.hazir.pop(vals[0], None)
            if t0 is not None:
                self.gecikme[vals[0]].append(self.ts - t0)
        elif eid >= 32 and eid in API_AD:
            # Parametreler: kuyruk (RAM tabanına göre kısaltılmış adres), öğe / tampon, bekleme (tick), konum. Başarılı ve başarısız
            # çağrı aynı kimlik ve aynı alanlarla yazılır (SEGGER_SYSVIEW_FreeRTOS.h): ayrılamaz, "çağrı" sayılır.
            q, j = self._leb(payload, 0)
            _, j = self._leb(payload, j)
            bekle, _ = self._leb(payload, j)
            self.kuyruk[(self.cur, eid, (q + RAM_TABAN) & 0xFFFFFFFF, bekle != 0)] += 1
        self.son.append((self.ts, eid, self.cur))
        del prev_ts
        return i

    @staticmethod
    def _leb(b, i):
        v = 0
        s = 0
        while i < len(b):
            c = b[i]
            i += 1
            v |= (c & 0x7F) << s
            s += 7
            if c < 0x80:
                break
        return v, i

    def _yaz(self, ctx, a, b):
        """Bağlamın [a, b) çalışma süresi: toplama, en uzun dilime ve 1 s pencerelere dağıtılır."""
        self.run[ctx] += b - a
        self.dilim_say[ctx] += 1
        if b - a > self.dilim_max[ctx]:
            self.dilim_max[ctx] = b - a
        while a < b:
            w = a // self.pencere_us
            e = min(b, (w + 1) * self.pencere_us)
            self.pencere[w][ctx] += e - a
            a = e


def _kim_id(c, ad_):
    """Çözücüde task adının kimliği (TASK_INFO); yoksa None."""
    for k, v in c.tasks.items():
        if v == ad_:
            return k
    return None


def svdat_oku(yol):
    """.SVDat: CRLF'li ';' başlık satırları + ham akış. Başlığın sonunu ilk ';' olmayan satır belirler."""
    raw = open(yol, "rb").read()
    i = 0
    while i < len(raw) and raw[i:i + 1] == b";":
        j = raw.find(b"\n", i)
        if j < 0:
            break
        i = j + 1
    return raw[i:]


def ad(c, ctx):
    return "IDLE" if ctx == "IDLE" else (c.tasks.get(ctx, str(ctx)) if ctx is not None else "?")


def coz(yol, kuyruk_ad):
    c = Cozucu()
    data = svdat_oku(yol)
    for k in range(0, len(data), 65536):
        c.feed(data[k:k + 65536])
    sure = c.ts / 1e6
    seri = []
    for w in range(0, (c.ts // PENCERE_US) + 1):
        pc = c.pencere.get(w, {})
        tot = sum(pc.values())
        seri.append({"t": w, "tam": tot >= 0.995 * PENCERE_US, "toplam_us": tot,
                     "pay": {ad(c, k): round(100.0 * v / PENCERE_US, 2) for k, v in pc.items()}})
    gec = {}
    for k, v in c.gecikme.items():
        v = sorted(v)
        gec[ad(c, k)] = {"n": len(v), "ort_us": round(sum(v) / len(v), 1), "p99_us": v[min(len(v) - 1, int(0.99 * len(v)))],
                         "max_us": v[-1]}
    kq = collections.Counter()
    eslesmeyen = collections.Counter()
    for (ctx, api, q, bekler), n in c.kuyruk.items():
        qa = kuyruk_ad.get(q)
        if qa is None:
            eslesmeyen[hex(q)] += n
            qa = hex(q)
        kq[(ad(c, ctx), API_AD[api], qa, bekler)] += n
    return {
        "dosya": os.path.relpath(yol, ROOT).replace("\\", "/"), "bayt": os.path.getsize(yol), "sure_s": round(sure, 3),
        "olay": sum(c.count.values()), "gecis": c.count[4], "idle": c.count[17], "api": c.api, "isr": sum(c.count[x] for x in SV.ISR_IDS),
        "overflow_paket": c.count[1], "kayip": c.dropped, "bilinmeyen": c.unknown, "tasklar": sorted(c.tasks.values()),
        "cpu": c.cpu_payi(), "dilim_max_us": {ad(c, k): v for k, v in c.dilim_max.items()},
        "dilim_say": {ad(c, k): v for k, v in c.dilim_say.items()}, "gecikme": gec, "seri": seri,
        "kuyruk": [{"task": a, "api": b, "kuyruk": q, "bekler": w, "n": n} for (a, b, q, w), n in sorted(kq.items())],
        "kuyruk_eslesmeyen": dict(eslesmeyen),
        "son_olaylar": [{"t_us": t, "olay": SV.NAMES.get(e, ("API " + API_AD.get(e, str(e))) if e >= 32 else str(e)),
                         "baglam": ad(c, x)} for t, e, x in c.son],
    }


def tur_oku(klasor, kisa, aciklama, elf):
    kok = os.path.join(RES, klasor)
    if not os.path.isdir(kok):
        return None
    kuyruk_ad = kuyruk_adlari(elf)
    tur = {"klasor": "results/" + klasor, "kisa": kisa, "aciklama": aciklama, "elf": os.path.relpath(elf, ROOT).replace("\\", "/"),
           "senaryolar": [], "hazirlik": None}
    for d in sorted(os.listdir(kok)):
        yol = os.path.join(kok, d)
        if not os.path.isdir(yol):
            continue
        kj = os.path.join(yol, "kayit.json")
        k = json.load(open(kj, encoding="utf-8")) if os.path.exists(kj) else {}
        bol = []
        for f in sorted(glob.glob(os.path.join(yol, "*.SVDat"))):
            b = coz(f, kuyruk_ad)
            canli = next((x for x in k.get("bolumler", []) if x.get("dosya") == os.path.basename(f)), None)
            if canli:
                b["canli"] = {x: canli.get(x) for x in ("cpu", "gecis", "api", "idle", "isr", "bilinmeyen", "overflow_paket",
                                                        "kayip", "bayt", "sure_s", "bitis", "seri_hata", "baslangic")}
            bol.append(b)
        kayit = {"klasor": d, "kimlik": k.get("kimlik"), "senaryo": k.get("senaryo"), "sonuc": k.get("sonuc"),
                 "denetimler": k.get("denetimler"), "s0": k.get("s0"), "s1": k.get("s1"), "bolumler": bol,
                 "olaylar": (k.get("olaylar") or [])[:40]}
        if d.startswith("00_"):
            tur["hazirlik"] = kayit
        else:
            tur["senaryolar"].append(kayit)
    return tur


def tek_dosyalar():
    """SVW-04 (betikle 30 s; ham akış .bin) ve SVW-06 (SystemView.exe'nin kendi kaydı)."""
    out = []
    for kim, f, ac in (("SVW-04", "sysview/svw04_donusum.SVDat", "betikle 30 s kayıt (sysview_uart.py), .SVDat'a çevrildi"),
                       ("SVW-06", "sysview/svw06_systemview.SVDat", "SystemView.exe V4.10b'nin kendi kaydı, 32,5 s")):
        yol = os.path.join(RES, *f.split("/"))
        if os.path.exists(yol):
            b = coz(yol, kuyruk_adlari(ELF_ESKI))       # 14:29 ve 14:42: sabahki ELF
            b.pop("seri", None)
            out.append({"kimlik": kim, "aciklama": ac, "bolum": b})
    return out


def sina(veri):
    """RT-01..05. Her biri (kimlik, geçti mi, ayrıntı)."""
    r = []
    beklenen = {"son": 21, "t4": 21, "t4r1": 3, "t4r2": 3, "t3": 21, "t2": 21, "t1": 21}
    say = {t["kisa"]: sum(len(s["bolumler"]) for s in t["senaryolar"]) + (len(t["hazirlik"]["bolumler"]) if t["hazirlik"] else 0)
           for t in veri["turlar"]}
    r.append(("RT-01", say == beklenen, "dosya sayıları " + json.dumps(say) + " (beklenen " + json.dumps(beklenen) + ")"))
    # RT-02 canlı eşlik
    top = 0
    hatalar = []
    istisna = []
    for t in veri["turlar"]:
        for s in t["senaryolar"] + ([t["hazirlik"]] if t["hazirlik"] else []):
            for b in s["bolumler"]:
                c = b.get("canli")
                if not c:
                    continue
                if (t["kisa"], b["dosya"].split("/")[-1]) in RT02_ISTISNA:
                    istisna.append("%s %s" % (t["kisa"], b["dosya"].split("/")[-1]))
                    continue
                top += 1
                for k in ("gecis", "api", "idle", "isr", "bilinmeyen", "overflow_paket"):
                    if c.get(k) is not None and c[k] != b[k]:
                        hatalar.append("%s %s %s: canlı %s, çevrimdışı %s" % (t["kisa"], b["dosya"].split("/")[-1], k, c[k], b[k]))
                for task, v in (c.get("cpu") or {}).items():
                    if abs(v - b["cpu"].get(task, 0.0)) > 0.011:
                        hatalar.append("%s %s cpu %s: canlı %s, çevrimdışı %s" % (t["kisa"], b["dosya"].split("/")[-1], task, v,
                                                                                    b["cpu"].get(task)))
    r.append(("RT-02", top > 0 and not hatalar, "%d kayıt karşılaştırıldı; fark %d%s. Ayrı tutulan %d kayıt (%s): canlı sayıları eski, "
              "hiza denetimsiz çözücüyle üretildi ve bayt kaybından sonra takıldı (H-122); doğru olan çevrimdışı çözüm" % (
                  top, len(hatalar), (": " + "; ".join(hatalar[:5])) if hatalar else "", len(istisna), ", ".join(istisna))))
    # RT-03 pencere toplamı
    kotu = 0
    tam = 0
    kayipli = []
    for t in veri["turlar"]:
        for s in t["senaryolar"]:
            for b in s["bolumler"]:
                seri = b["seri"]
                for p in seri[1:-1]:            # ilk pencere kayıt ortasında başlar, son pencere kısmi
                    ok = 0.995 * PENCERE_US <= p["toplam_us"] <= 1.005 * PENCERE_US
                    if b["bilinmeyen"]:         # bayt kaybı olan kayıt: kayıp penceresi ölçüte girmez, yazılır
                        if not ok:
                            kayipli.append("%s %s %d. s (%s %%)" % (t["kisa"], b["dosya"].split("/")[-1], p["t"],
                                                                    str(round(100.0 * p["toplam_us"] / PENCERE_US, 1)).replace(".", ",")))
                        continue
                    tam += 1
                    if not ok:
                        kotu += 1
    r.append(("RT-03", tam > 0 and kotu == 0, "kayıpsız kayıtlarda %d tam pencere; aralık dışı %d. Bayt kaybı olan kayıtlarda aralık dışı "
              "pencere: %s" % (tam, kotu, "; ".join(kayipli) if kayipli else "yok")))
    # RT-04 kuyruk eşleme
    es = 0
    hep = 0
    for t in veri["turlar"]:
        for s in t["senaryolar"]:
            for b in s["bolumler"]:
                n_es = sum(b["kuyruk_eslesmeyen"].values())
                n_hep = sum(x["n"] for x in b["kuyruk"])
                es += n_hep - n_es
                hep += n_hep
    r.append(("RT-04", hep > 0 and es >= 0.99 * hep, "kuyruk olayı %d, eşleşen %d (%.3f %%)" % (hep, es, 100.0 * es / max(1, hep))))
    # RT-05 bilinen enjeksiyonlar (son tur). Her kaydın başı açılıştır (PC bağlanmadan önce parser ~%0,1): ölçüye girmez.
    # Çalışma evresi: parser'ın payının ilk kez medyanının yarısını geçtiği pencereden 2 pencere sonra başlar.
    son = next(t for t in veri["turlar"] if t["kisa"] == "son")
    S = {s["kimlik"]: s for s in son["senaryolar"]}

    def evre(pay_dizi):
        med = sorted(pay_dizi)[len(pay_dizi) // 2]
        for k, x in enumerate(pay_dizi):
            if x >= 0.5 * med:
                return k + 2
        return 0

    def seri_pay(kim, task):
        tam = [p for p in S[kim]["bolumler"][0]["seri"] if p["tam"]]
        par = [p["pay"].get("parser", 0.0) for p in tam]
        return [p["pay"].get(task, 0.0) for p in tam[evre(par):]]

    def medyan(x):
        return sorted(x)[len(x) // 2]
    normal_ctrl = medyan(seri_pay("SVS-01", "ctrl"))
    hog_max = max(seri_pay("SVS-12", "ctrl"))
    hog_dilim = S["SVS-12"]["bolumler"][0]["dilim_max_us"].get("ctrl", 0)
    ok12 = hog_max >= 2 * normal_ctrl and hog_dilim >= 8000
    # SVS-11: 1 s'lik takılma 1 s'lik pencerelere bölünür ve parser sonra birikeni işler; takılmayı ayırmak için 100 ms pencere.
    def ince(kim):
        c = Cozucu(100_000)
        data = svdat_oku(os.path.join(ROOT, *S[kim]["bolumler"][0]["dosya"].split("/")))
        for k in range(0, len(data), 65536):
            c.feed(data[k:k + 65536])
        n = c.ts // 100_000
        par = [100.0 * c.pencere.get(w, {}).get(_kim_id(c, "parser"), 0) / 100_000 for w in range(n)]
        return par[evre(par):]
    p01 = ince("SVS-01")
    p11 = ince("SVS-11")
    esik = 0.25 * medyan(p01)
    en_uzun = 0
    say = 0
    for x in p11:
        say = say + 1 if x <= esik else 0
        en_uzun = max(en_uzun, say)
    ok11 = en_uzun >= 5
    tx_seri = seri_pay("SVS-09", "tx")
    normal_tx = medyan(seri_pay("SVS-01", "tx"))
    ok09 = min(tx_seri) <= 0.25 * normal_tx
    reset_ok = all(S[k]["bolumler"][0].get("canli", {}).get("bitis", "").startswith("sessizlik") for k in ("SVS-13", "SVS-14", "SVS-15", "SVS-16"))
    r.append(("RT-05", ok12 and ok11 and ok09 and reset_ok,
              "Açılış saniyeleri dışında: SVS-12 ctrl en yoğun saniye %.2f %% (normal medyan %.2f %%), en uzun kesintisiz çalışma %.1f ms; "
              "SVS-11 parser 100 ms pencerelerde normalin çeyreğinin (%.2f %%) altında art arda %d pencere (ölçüt ≥ 5); "
              "SVS-09 tx en düşük saniye %.2f %% (normal medyan %.2f %%); reset senaryoları sessizlikle bitiyor: %s"
              % (hog_max, normal_ctrl, hog_dilim / 1000.0, esik, en_uzun, min(tx_seri), normal_tx, "evet" if reset_ok else "hayır")))
    return r


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--cikti", required=True)
    ap.add_argument("--sina", action="store_true")
    a = ap.parse_args()
    veri = {"kuyruk_adlari": {hex(k): v for k, v in sorted(kuyruk_adlari(ELF).items())}, "elf": os.path.relpath(ELF, ROOT).replace("\\", "/"),
            "turlar": [], "tek": tek_dosyalar()}
    for klasor, kisa, ac, elf in TURLAR:
        t = tur_oku(klasor, kisa, ac, elf)
        if t:
            veri["turlar"].append(t)
            print("okundu %-32s %2d senaryo" % (klasor, len(t["senaryolar"])), flush=True)
    sonuc = sina(veri) if a.sina else []
    veri["testler"] = [{"kimlik": k, "gecti": bool(g), "ayrinti": d} for k, g, d in sonuc]
    # Sayfa yalnız son turun ve 4. turun saniyelik serilerini çizer; eski turların serileri dosyayı büyütmesin
    for t in veri["turlar"]:
        if t["kisa"] not in ("son", "t4"):
            for s in t["senaryolar"]:
                for b in s["bolumler"]:
                    b.pop("seri", None)
            if t["hazirlik"]:
                for b in t["hazirlik"]["bolumler"]:
                    b.pop("seri", None)
        else:
            for s in t["senaryolar"] + ([t["hazirlik"]] if t["hazirlik"] else []):
                for b in s["bolumler"]:
                    for p in b.get("seri", []):
                        p.pop("toplam_us", None)
    os.makedirs(os.path.dirname(os.path.abspath(a.cikti)), exist_ok=True)
    with open(a.cikti, "w", encoding="utf-8", newline="\n") as f:
        json.dump(veri, f, ensure_ascii=False, separators=(",", ":"))
    print("yazıldı %s (%d B)" % (a.cikti, os.path.getsize(a.cikti)))
    for k, g, d in sonuc:
        print("%s %s %s" % ("PASS" if g else "FAIL", k, d))
    return 0 if all(g for _, g, _ in sonuc) else 1


if __name__ == "__main__":
    sys.exit(main())
