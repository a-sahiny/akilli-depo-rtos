"""SystemView kayıtlarından kuyruk doluluğunun yeniden kurulması (rapor sayfasının "Kuyruk dolması ve watchdog" bölümü).

Neden gerekli: SystemView kuyruk çağrısını (xQueueGenericSend / xQueueGenericReceive) kaydeder, kuyruğun o anki doluluğunu
kaydetmez; başarılı ve başarısız çağrı aynı olaydır (SEGGER_SYSVIEW_FreeRTOS.h). Bu betik kayıttaki çağrıları sırayla oynatır:
  - Yazanı ve okuyanı task olan kuyruklarda (cmd_q, sensor_q, diag_q, quake_q, tx_ctrl_q) doluluk sayılır: yazma, kuyruk
    doluysa başarısızdır; okuma, kuyrukta öğe varsa başarılıdır.
  - ctrl'nin okumaları için başarı programın döngüsünden kesin bilinir (product.c ctrl_inputs): cmd_q ve quake_q "while"
    ile boşaltılır (k çağrı = k-1 öğe + 1 boş okuma), sensor_q en çok 32, diag_q en çok 8 öğe okunur. Böylece FreeRTOS'un
    başarısız okumanın izini kritik bölümden çıktıktan sonra yazmasından doğan sıra kayması da düzeltilir.
  - xQueueReset izlenmez (FreeRTOS 10.2.0'da izleme makrosu yok): ctrl toparlanınca (product.c ctrl_task) cmd_q, sensor_q, diag_q
    sıfırlanır. Döngü "kuyruk boş" dediği hâlde sayımda öğe kalmışsa sayım düzeltilir; bu, supervisor'ın toparlanma kaydından
    (trace_mtx) en çok 150 ms sonraysa sıfırlama sayılır, değilse "açıklanamayan" (RT-07'yi bozar).
  - rx_ts_q'ya kesme yazar (kesme olayları kaydedilmez): doluluğu sayılamaz; parser'ın boşaltma dizisinden (art arda, aralarında
    30 µs'den az olan k okuma) k-1 öğe okunduğu bilinir. Okuma sürerken kesme yeni öğe ekleyebilir: k-1 kuyruk boyunu aşabilir.
Denetimler: RT-07 (yeniden kurulan doluluk programın döngüsüyle çelişmiyor), RT-08 (kartın kendi sayaçlarıyla uyum).
Karta dokunmaz, yalnız results/ altındaki .SVDat dosyalarını okur.

Kullanım (depo kökünde):
    python -I tests/hil/sysview_doluluk.py --cikti tools/html/24_systemview/doluluk.json
"""
import argparse
import collections
import glob
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sysview_uart as SV  # noqa: E402
import sysview_rapor as R  # noqa: E402

GONDER, AL = 32 + 58, 32 + 60                   # apiID_OFFSET + apiID_XQUEUEGENERIC{SEND,RECEIVE}
UZUNLUK = {"cmd_q": 16, "sensor_q": 64, "diag_q": 16, "quake_q": 4, "tx_ctrl_q": 32, "rx_ts_q": 32}   # app_config.h *_Q_LEN
CTRL_Q = ("cmd_q", "quake_q", "sensor_q", "diag_q")     # ctrl_inputs sırası
TUR_SINIR = {"sensor_q": 32, "diag_q": 8}               # SENSOR_PER_TURN, DIAG_PER_TURN
SIFIRLANAN = ("cmd_q", "sensor_q", "diag_q")            # toparlanmada xQueueReset
SAYILAN = ("cmd_q", "sensor_q", "diag_q", "quake_q", "tx_ctrl_q")
SUP_PENCERE_US = 150_000                                # toparlanma isteğinden sonra ctrl'nin ilk turu (T_SUP 100 ms + pay)
P_ARALIK_US = 30                                        # boşaltma döngüsünde iki okuma arası 3-5 µs; kesme araya girerse ~10 µs
KOVA_US = 10_000                                        # grafik: 10 ms'lik kovada en yüksek doluluk
TURLAR = [("sysview_senaryo_1312e", "son", R.ELF), ("sysview_senaryo_1312d", "t4", R.ELF)]
# Sayfada ekran görüntüsüyle anlatılan dört senaryo: tur, senaryo, odak kuyruk, okuyan task, açıklama
ODAK = [
    ("son", "SVS-10", "sensor_q", "ctrl", "ctrl 1 s takılır; supervisor toparlar"),
    ("son", "SVS-09", "tx_ctrl_q", "tx", "tx 2 s gönderemez (TX_STALL)"),
    ("son", "SVS-11", "rx_ts_q", "parser", "parser 1 s okumaz"),
    ("t4", "SVS-13", "sensor_q", "ctrl", "ctrl takılır, toparlanma onaylanmaz: IWDG reseti"),
]


class Olaylar(SV.Parser):
    """Canlı çözücünün aynısı; ek olarak kuyruk çağrılarını, görev geçişlerini ve bayt kaybı anlarını sırayla saklar."""

    def __init__(self):
        super().__init__()
        self.ev = []                            # (t_us, tür, bağlam, kuyruk_adresi | task, bekleme | neden)
        self.kayip_t = []                       # bilinmeyen bayt görülen anlar (µs)

    def _one(self):
        eid, i = self._u(0)
        vals = []
        payload = b""
        if eid < 24:
            if eid not in SV.FIXED:
                return self._bilinmeyen()
            for f in SV.FIXED[eid]:
                v, i = self._u(i) if f == "u" else self._s(i)
                vals.append(v)
        else:
            if eid > SV.MAX_ID:
                return self._bilinmeyen()
            n, i = self._u(i)
            if n > SV.MAX_LEN:
                return self._bilinmeyen()
            if i + n > len(self.buf):
                raise SV.Need()
            payload = bytes(self.buf[i:i + n])
            i += n
        d, i = self._u(i)
        if eid == 9:
            self.tasks[vals[0]] = vals[2]
        elif eid == 1:
            self.dropped += vals[0]
        self.ts += d
        if eid in (4, 5, 17):
            self.cur = vals[0] if eid == 4 else ("IDLE" if eid == 17 else None)
        if eid in (GONDER, AL):
            q, j = R.Cozucu._leb(payload, 0)
            _, j = R.Cozucu._leb(payload, j)
            w, _ = R.Cozucu._leb(payload, j)
            self.ev.append((self.ts, eid, self.cur, (q + R.RAM_TABAN) & 0xFFFFFFFF, w))
        elif eid == 7:
            self.ev.append((self.ts, 7, self.cur, vals[0], vals[1]))
        elif eid >= 32:
            self.ev.append((self.ts, eid, self.cur, None, None))
        self.count[eid] += 1
        return i

    def _bilinmeyen(self):
        self.unknown += 1
        self.kayip_t.append(self.ts)
        return 1


def coz(yol):
    c = Olaylar()
    data = R.svdat_oku(yol)
    for k in range(0, len(data), 65536):
        c.feed(data[k:k + 65536])
    return c


def oynat(yol, elf):
    """Bir kaydı oynatır. Dönüş: doluluk izleri, tepe değerleri, başarısız yazmalar, boşaltma dizileri, denetim sayaçları."""
    c = coz(yol)
    qad = R.kuyruk_adlari(elf)
    tad = lambda x: "IDLE" if x == "IDLE" else (c.tasks.get(x, str(x)) if x is not None else "?")
    ev = [(t, e, tad(x), (qad.get(a, hex(a)) if e in (GONDER, AL) else a), b) for (t, e, x, a, b) in c.ev]

    # 1. geçiş: ctrl'nin okumalarının başarısı döngüden (ardışık aynı kuyruk okumaları bir dizi; başka bir CTRL_Q okuması diziyi bitirir)
    basari = {}
    dizi_q, dizi = None, []

    def dizi_kapat():
        if dizi_q is None:
            return
        sinir = TUR_SINIR.get(dizi_q)
        for n, ix in enumerate(dizi):
            basari[ix] = (n < len(dizi) - 1) or (sinir is not None and len(dizi) == sinir)
    for ix, (t, e, task, q, w) in enumerate(ev):
        if e == AL and task == "ctrl" and q in CTRL_Q:
            sinir = TUR_SINIR.get(q)
            if q != dizi_q or (sinir is not None and len(dizi) == sinir):
                dizi_kapat()
                dizi_q, dizi = q, []
            dizi.append(ix)
    dizi_kapat()

    # 2. geçiş: doluluk
    occ = collections.Counter()
    iz = collections.defaultdict(list)                  # kuyruk -> [(t, doluluk)]
    tepe = {}
    basarisiz = collections.defaultdict(collections.Counter)
    dolu_ilk, dolu_son = {}, {}
    eksik = 0                                           # döngü "başarılı" diyor, sayım 0: yeniden kurma bir öğe kaçırmış
    aciklanamayan = 0                                   # döngü "boş" diyor, sayımda kayma ile açıklanamayan öğe var
    kayma = 0                                           # başarısız okumanın izi araya giren yazmadan sonra düşmüş (açıklanan)
    sifirlama = []                                      # toparlanma sıfırlaması: (t, kuyruk, önceki doluluk)
    sorun = []                                          # eksik / açıklanamayan anlar (t, kuyruk, tür, fark)
    ctrl_onceki_t = None
    sup_son_t = None                                    # supervisor'ın son izlenen çağrısı (toparlanma / FAULT kaydı)
    gonderim_t = collections.defaultdict(list)          # kuyruk -> yazma anları (kayma açıklaması için)
    tx_bekle, tx_ihlal, tx_tamam = None, 0, 0
    p_dizi, p_t0, p_son, p_diziler = 0, None, 0, []     # parser rx_ts_q boşaltmaları: (t, k)
    tuketim = collections.defaultdict(list)             # (task, kuyruk) -> okuma anları

    def yaz_iz(q, t):
        iz[q].append((t, occ[q]))
        if occ[q] > tepe.get(q, (0, 0))[0]:
            tepe[q] = (occ[q], t)

    for ix, (t, e, task, q, w) in enumerate(ev):
        if task == "parser" and e >= 32:
            if e == AL and q == "rx_ts_q":
                if p_dizi and t - p_son > P_ARALIK_US:   # döngüden çıkıp yeni turda yeniden boşaltmaya başlamış
                    p_diziler.append((p_t0, p_dizi))
                    p_dizi = 0
                if p_dizi == 0:
                    p_t0 = t
                p_dizi += 1
                p_son = t
            elif p_dizi:
                p_diziler.append((p_t0, p_dizi))
                p_dizi = 0
        if task == "supervisor" and e >= 32:
            sup_son_t = t
        if e not in (GONDER, AL):
            continue
        if e == AL:
            tuketim[(task, q)].append(t)
        if task == "tx" and e == AL and tx_bekle is not None and q not in ("lat_mtx", "trace_mtx", "ls_mb"):
            if q == "tx_ctrl_q":
                tx_tamam += 1
            else:
                tx_ihlal += 1
            tx_bekle = None
        if q not in SAYILAN:
            if task == "ctrl":
                ctrl_onceki_t = t
            continue
        L = UZUNLUK[q]
        if e == GONDER:
            gonderim_t[q].append(t)
            if occ[q] < L:
                occ[q] += 1
                yaz_iz(q, t)
            else:
                basarisiz[q][task] += 1
                dolu_ilk.setdefault(q, t)
                dolu_son[q] = t
            if task == "ctrl":
                ctrl_onceki_t = t
            continue
        # okuma
        if task == "ctrl" and q in CTRL_Q:
            if basari[ix]:
                if occ[q] > 0:
                    occ[q] -= 1
                    yaz_iz(q, t)
                else:
                    eksik += 1
                    sorun.append((t, q, "eksik", 0))
            elif occ[q] > 0:
                gec = sum(1 for x in gonderim_t[q][-occ[q] - 1:] if ctrl_onceki_t is not None and x > ctrl_onceki_t)
                if occ[q] <= gec:
                    kayma += 1
                else:
                    # Kuyruk izlenmeden boşalmış. Supervisor'ın toparlanma kaydından hemen sonraysa xQueueReset'tir.
                    if q in SIFIRLANAN and sup_son_t is not None and t - sup_son_t <= SUP_PENCERE_US:
                        sifirlama.append((t, q, occ[q] - gec))
                    else:
                        aciklanamayan += 1
                        sorun.append((t, q, "açıklanamayan", occ[q] - gec))
                    occ[q] = gec
                    yaz_iz(q, t)
            ctrl_onceki_t = t
            continue
        if occ[q] > 0:                                  # tx_ctrl_q: okuma başarısı sayımdan
            occ[q] -= 1
            yaz_iz(q, t)
            if task == "tx" and q == "tx_ctrl_q":
                tx_bekle = t
    if p_dizi:
        p_diziler.append((p_t0, p_dizi))
    return {"c": c, "ev": ev, "iz": iz, "tepe": tepe, "basarisiz": basarisiz, "dolu_ilk": dolu_ilk, "dolu_son": dolu_son,
            "eksik": eksik, "aciklanamayan": aciklanamayan, "kayma": kayma, "sifirlama": sifirlama, "tx_ihlal": tx_ihlal,
            "tx_tamam": tx_tamam, "sorun": sorun, "p_diziler": p_diziler, "tuketim": tuketim, "ctrl_okuma": len(basari)}


def en_uzun_bosluk(anlar, son_t):
    """Okuma anları arasındaki en uzun boşluk (kaydın sonuna kadar olan dahil): (başı, sonu, sonra okuma var mı)."""
    best = (0, 0, False)
    for a, b in zip(anlar, anlar[1:]):
        if b - a > best[1] - best[0]:
            best = (a, b, True)
    if anlar and son_t - anlar[-1] > best[1] - best[0]:
        best = (anlar[-1], son_t, False)
    return best


def seri(iz, t0, t1):
    """[t0, t1) aralığında 10 ms kovaların en yüksek doluluğu; kova başındaki değer önceki olaydan taşınır."""
    out = []
    j = 0
    deger = 0
    while j < len(iz) and iz[j][0] < t0:
        deger = iz[j][1]
        j += 1
    t = t0
    while t < t1:
        m = deger
        while j < len(iz) and iz[j][0] < t + KOVA_US:
            deger = iz[j][1]
            m = max(m, deger)
            j += 1
        out.append(m)
        t += KOVA_US
    return out


def odak_ozet(tur, kim, dosya, r, kuyruk, okuyan, aciklama):
    c = r["c"]
    son_t = c.ts
    anlar = r["tuketim"].get((okuyan, kuyruk), [])
    a, b, dondu = en_uzun_bosluk(anlar, son_t)
    sup = [(t, e, q) for (t, e, task, q, w) in r["ev"] if task == "supervisor" and e in (GONDER, AL) and a - 200_000 <= t <= b + 200_000]
    t0 = max(0, (a // KOVA_US) * KOVA_US - 500_000)
    t1 = min(son_t, b + 700_000)
    o = {"tur": tur, "kimlik": kim, "dosya": dosya, "aciklama": aciklama, "kuyruk": kuyruk, "okuyan": okuyan,
         "sure_s": round(son_t / 1e6, 3), "bosluk": [a, b], "dondu": dondu, "pencere": [t0, t1], "kova_us": KOVA_US,
         "supervisor": [{"t": t, "api": "xQueueGenericSend" if e == GONDER else "xQueueGenericReceive", "kuyruk": q} for t, e, q in sup],
         "seri": {q: seri(r["iz"].get(q, []), t0, t1) for q in SAYILAN if r["tepe"].get(q, (0, 0))[0] > 0},
         "tepe": {q: {"n": n, "t": t} for q, (n, t) in r["tepe"].items()},
         "basarisiz": {q: dict(v) for q, v in r["basarisiz"].items()},
         "dolu": {q: [r["dolu_ilk"][q], r["dolu_son"][q]] for q in r["dolu_ilk"]},
         "sifirlama": [{"t": t, "kuyruk": q, "once": n} for t, q, n in r["sifirlama"]],
         "kayip_t": c.kayip_t[:20], "bilinmeyen": c.unknown}
    if kuyruk == "rx_ts_q":
        sonra = [(t, k) for t, k in r["p_diziler"] if t >= b]
        normal = [k for t, k in r["p_diziler"] if t < a and t > 2_000_000]
        o["bosaltma"] = {"t": sonra[0][0], "cagri": sonra[0][1], "oge": sonra[0][1] - 1} if sonra else None
        o["normal_en_cok"] = max(normal) - 1 if normal else None
    if kuyruk in r["iz"]:
        bos = [t for t, n in r["iz"][kuyruk] if t >= b and n == 0]
        o["bosaldi_t"] = bos[0] if (dondu and bos) else None     # okuyan döndükten sonra kuyruğun ilk kez boş kaldığı an
    return o


def seri_hata(kok, klasor, dosya_adi):
    """Kayıt sırasında PC'nin seri sürücüsünün bildirdiği hata bayrakları (kayit.json bolumler[].seri_hata): sıfırdan farklı
    bayrak, akıştan bayt düştüğünü gösterir; düşen bayt bilinmeyen paket bırakmayabilir (paket sınırında düşerse)."""
    kj = os.path.join(kok, klasor, "kayit.json")
    if not os.path.exists(kj):
        return {}
    for b in json.load(open(kj, encoding="utf-8")).get("bolumler", []):
        if b.get("dosya") == dosya_adi:
            return {k: v for k, v in (b.get("seri_hata") or {}).items() if v}
    return {}


def kart_sayaclari(kok, klasor):
    """Sayfanın PC tarafının senaryo sonunda okuduğu HEALTH A sayaçları (kayit.json pc.baglanti_son.A)."""
    kj = os.path.join(kok, klasor, "kayit.json")
    if not os.path.exists(kj):
        return None
    k = json.load(open(kj, encoding="utf-8"))
    return ((k.get("pc") or {}).get("baglanti_son") or {}).get("A")


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--cikti", required=True)
    a = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    kayitlar = []
    odak = []
    for klasor, tur, elf in TURLAR:
        kok = os.path.join(R.RES, klasor)
        if not os.path.isdir(kok):
            continue
        for f in sorted(glob.glob(os.path.join(kok, "*", "*.SVDat"))):
            alt = os.path.basename(os.path.dirname(f))
            kim = "hazırlık" if alt.startswith("00_") else alt.split("_")[0]
            r = oynat(f, elf)
            dosya = os.path.relpath(f, R.ROOT).replace("\\", "/")
            ilk_bolum = os.path.basename(f).endswith("_1.SVDat") or kim == "hazırlık"
            # Kartın sayacı senaryo sonunda okunur: reset yaptıran senaryoda yeni oturumundur, o oturumun kaydı son bölümdür
            son_bolum = f == sorted(glob.glob(os.path.join(os.path.dirname(f), "*.SVDat")))[-1]
            kayitlar.append({"tur": tur, "kimlik": kim, "dosya": dosya, "ilk_bolum": ilk_bolum, "bilinmeyen": r["c"].unknown,
                             "seri_hata": seri_hata(kok, alt, os.path.basename(f)),
                             "tepe": {q: r["tepe"].get(q, (0, 0))[0] for q in SAYILAN},
                             "basarisiz": {q: sum(v.values()) for q, v in r["basarisiz"].items()},
                             "basarisiz_ctrl_disi": sum(n for q, v in r["basarisiz"].items() if q == "tx_ctrl_q" for t, n in v.items() if t != "ctrl"),
                             "rx_ts_en_cok": max((k for t, k in r["p_diziler"] if t > 2_000_000), default=1) - 1,
                             "ctrl_okuma": r["ctrl_okuma"], "eksik": r["eksik"], "aciklanamayan": r["aciklanamayan"],
                             "kayma": r["kayma"], "sifirlama": len(r["sifirlama"]), "tx_ihlal": r["tx_ihlal"], "tx_tamam": r["tx_tamam"],
                             "kart_A": kart_sayaclari(kok, alt) if (son_bolum and kim != "hazırlık") else None})
            for ot, ok, oq, oo, oa in ODAK:
                if ot == tur and ok == kim and ilk_bolum:
                    odak.append(odak_ozet(tur, kim, dosya, r, oq, oo, oa))
            print("oynatıldı %-48s eksik %d açıklanamayan %d kayma %d tx ihlal %d" % (dosya, r["eksik"], r["aciklanamayan"], r["kayma"],
                                                                                      r["tx_ihlal"]), flush=True)
    testler = sina(kayitlar)
    out = {"uzunluk": UZUNLUK, "kova_us": KOVA_US, "odak": odak, "kayitlar": kayitlar,
           "testler": [{"kimlik": k, "gecti": g, "ayrinti": d} for k, g, d in testler]}
    os.makedirs(os.path.dirname(os.path.abspath(a.cikti)), exist_ok=True)
    with open(a.cikti, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(out, fh, ensure_ascii=False, separators=(",", ":"))
    print("yazıldı %s (%d B)" % (a.cikti, os.path.getsize(a.cikti)))
    for k, g, d in testler:
        print("%s %s %s" % ("PASS" if g else "FAIL", k, d))
    return 0 if all(g for _, g, _ in testler) else 1


def sina(kayitlar):
    """RT-07: kayıpsız kayıtlarda yeniden kurulan doluluk programın döngüleriyle çelişmez (eksik 0, açıklanamayan 0, tx ihlal 0).
    RT-08: kartın HEALTH A sayaçları (senaryo sonu, aynı oturum) yeniden kurmayla uyumlu: sensor_drop > 0 olan her senaryoda
    sensor_q'ya başarısız yazma var, sensor_drop 0 olanlarda yok; tx_full (ctrl dışı yazarların reddi) ctrl dışı başarısız
    tx_ctrl_q yazmasına eşit."""
    temiz = [k for k in kayitlar if k["bilinmeyen"] == 0 and not k["seri_hata"]]
    kirli = [k for k in kayitlar if k["bilinmeyen"] > 0 or k["seri_hata"]]
    hata = [k for k in temiz if k["eksik"] or k["aciklanamayan"] or k["tx_ihlal"]]
    okuma = sum(k["ctrl_okuma"] for k in temiz)
    kayma = sum(k["kayma"] for k in temiz)
    kirli_not = "; ".join("%s %s (%s): eksik %d, açıklanamayan %d" % (
        k["tur"], k["kimlik"], ", ".join(list(k["seri_hata"]) + (["bilinmeyen %d" % k["bilinmeyen"]] if k["bilinmeyen"] else [])),
        k["eksik"], k["aciklanamayan"]) for k in kirli)
    sif = sum(k["sifirlama"] for k in temiz)
    r = [("RT-07", len(temiz) > 0 and not hata,
          "kayıpsız %d kayıt, ctrl'nin %d kuyruk okuması döngüyle karşılaştırıldı: eksik %d, açıklanamayan %d, tx_ctrl_q döngü ihlali %d; "
          "başarısız okumanın izi araya giren yazmadan sonra düşen (FreeRTOS izi kritik bölümden sonra yazar) %d okuma; supervisor'ın "
          "toparlanma kaydından sonra izlenmeyen xQueueReset ile boşalan %d kuyruk. Bayt kaybı ya da seri hata bayrağı olan %d kayıt "
          "ölçüte girmez: %s" % (
              len(temiz), okuma, sum(k["eksik"] for k in temiz), sum(k["aciklanamayan"] for k in temiz),
              sum(k["tx_ihlal"] for k in temiz), kayma, sif, len(kirli), kirli_not or "yok"))]
    karsi = [k for k in kayitlar if k["kart_A"]]
    uyumsuz = []
    for k in karsi:
        A = k["kart_A"]
        if (A.get("sensor_drop", 0) > 0) != (k["basarisiz"].get("sensor_q", 0) > 0):
            uyumsuz.append("%s %s sensor_drop %s, başarısız sensor_q yazması %s" % (k["tur"], k["kimlik"], A.get("sensor_drop"),
                                                                                  k["basarisiz"].get("sensor_q", 0)))
        if A.get("tx_full", 0) != k["basarisiz_ctrl_disi"]:
            uyumsuz.append("%s %s tx_full %s, ctrl dışı başarısız tx_ctrl_q yazması %s" % (k["tur"], k["kimlik"], A.get("tx_full"),
                                                                                         k["basarisiz_ctrl_disi"]))
    ornek = "; ".join("%s %s: sensor_drop %s / başarısız sensor_q yazması %s" % (k["tur"], k["kimlik"], k["kart_A"].get("sensor_drop"),
                                                                                 k["basarisiz"].get("sensor_q", 0))
                      for k in karsi if k["kart_A"].get("sensor_drop", 0) or k["basarisiz"].get("sensor_q", 0))
    r.append(("RT-08", len(karsi) > 0 and not uyumsuz,
              "kart sayacı olan %d senaryo (reset yaptıranlarda sayaç ve karşılaştırılan kayıt yeni oturumundur); uyumsuz %d%s. "
              "Sıfırdan farklı olanlar: %s" % (
                  len(karsi), len(uyumsuz), (": " + "; ".join(uyumsuz)) if uyumsuz else "", ornek or "yok")))
    return r


if __name__ == "__main__":
    sys.exit(main())
