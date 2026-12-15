"""15.12.2026 kısa SystemView turunun (SVS-01..18) özeti: SystemView sayfalarının verisi.

Ne yapar: sysview_senaryo.py'nin bir tur klasöründeki her senaryonun .SVDat kayıtlarını baştan çözer (sysview_rapor.coz) ve
sayfaların ihtiyaç duyduğu kısa özeti tek bir JSON'a yazar: sonuç ve ölçütler, task başına CPU payı, saniyelik en yüksek pay,
en uzun kesintisiz çalışma, reset senaryolarında kaydın son olayları ve senaryonun "önemli anı" (tetik, deprem başlangıcı ya
da reset) ile o ana en yakın SystemView olay numarası (SystemView'da Go to Event, Ctrl+G; numara = çözücü sırası − 5, 14.12'de
dört kayıtta doğrulandı). Karta dokunmaz, yalnız dosya okur.

Kullanım (depo kökünde):
    python -I tests/hil/sysview_kisa_tur.py --klasor results/sysview_savunma_1512 --cikti tools/html/24_systemview/kisa_tur.json
"""
import argparse
import glob
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sysview_rapor as R  # noqa: E402
import sysview_uart as SV  # noqa: E402

ROOT = R.ROOT
OLAY_NO_FARK = 5                 # SystemView'un olay numarası = çözücünün paket sırası - 5 (başlıktaki sistem paketleri)
# Senaryonun önemli anı: tetik senaryo başladıktan kaç ms sonra (sayfadaki SCEN adımları); None: başka kaynaktan
TETIK_MS = {"normal": 10000, "yogun": 10000, "kilit": 10000, "stop": 6000, "secim": 1000, "kopma": 3000, "txstall": 3000,
            "ctrlhang": 3000, "parserhang": 3000, "cpuhog": 3000}
DEPREM = ("deprem68", "deprem70", "yogundeprem", "kilitdeprem")
RESET = ("wd_ctrl", "wd_irq", "wd_hf", "wd_assert")


class Sira(SV.Parser):
    """Yalnız her paketin zamanını sıralar (olay numarası için)."""

    def __init__(self):
        super().__init__()
        self.t = []

    def _one(self):
        eid, i = self._u(0)
        if eid < 24:
            if eid not in SV.FIXED:
                return 1
            for f in SV.FIXED[eid]:
                _, i = self._u(i) if f == "u" else self._s(i)
        else:
            if eid > SV.MAX_ID:
                return 1
            n, i = self._u(i)
            if n > SV.MAX_LEN:
                return 1
            if i + n > len(self.buf):
                raise SV.Need()
            i += n
        d, i = self._u(i)
        self.ts += d
        self.t.append(self.ts)
        return i


def olay_no(yol, t_us):
    """t_us anındaki ya da hemen sonraki olayın SystemView numarası ve zamanı."""
    c = Sira()
    data = R.svdat_oku(yol)
    for k in range(0, len(data), 65536):
        c.feed(data[k:k + 65536])
    ix = next((n for n, ts in enumerate(c.t) if ts >= t_us), len(c.t) - 1)
    return max(0, ix - OLAY_NO_FARK), c.t[ix] if c.t else 0


def ozet_bolum(b):
    seri = [s for s in b["seri"] if s["tam"]]
    tepe = {}
    for s in seri:
        for k, v in s["pay"].items():
            if k != "IDLE" and v > tepe.get(k, (0, 0))[0]:
                tepe[k] = (v, s["t"])
    return {"dosya": b["dosya"], "bayt": b["bayt"], "sure_s": b["sure_s"], "olay": b["olay"], "gecis": b["gecis"],
            "isr": b["isr"], "overflow_paket": b["overflow_paket"], "bilinmeyen": b["bilinmeyen"], "cpu": b["cpu"],
            "tepe_pay": {k: {"pay": v[0], "saniye": v[1]} for k, v in sorted(tepe.items())},
            "dilim_max_us": b["dilim_max_us"], "son_olaylar": b["son_olaylar"],
            "seri": [{"t": s["t"], "pay": s["pay"]} for s in b["seri"]]}


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--klasor", required=True)
    ap.add_argument("--cikti", required=True)
    ap.add_argument("--ek", action="append", default=[],
                    help="KİMLİK=klasör: o senaryonun kaydı başka bir klasörden (tek başına yeniden alınan kayıt) okunur")
    a = ap.parse_args()
    kok = a.klasor if os.path.isabs(a.klasor) else os.path.join(ROOT, a.klasor)
    ek = dict(x.split("=", 1) for x in a.ek)
    kuyruk_ad = R.kuyruk_adlari(R.ELF)
    ozet = json.load(open(os.path.join(kok, "ozet.json"), encoding="utf-8"))
    out = {"klasor": os.path.relpath(kok, ROOT).replace("\\", "/"), "baslangic": ozet.get("baslangic"), "sure_s": ozet.get("sure_s"),
           "elf": os.path.relpath(R.ELF, ROOT).replace("\\", "/"), "senaryolar": []}
    dizinler = sorted(d for d in os.listdir(kok) if d.startswith("SVS-"))
    for d in dizinler:
        kim = d.split("_")[0]
        yol = os.path.join(kok, d)
        if kim in ek:
            k2 = ek[kim] if os.path.isabs(ek[kim]) else os.path.join(ROOT, ek[kim])
            yol = os.path.join(k2, d)
        k = json.load(open(os.path.join(yol, "kayit.json"), encoding="utf-8"))
        sid = d.split("_", 1)[1]
        dosyalar = sorted(glob.glob(os.path.join(yol, "*.SVDat")))
        bol = [R.coz(f, kuyruk_ad) for f in dosyalar]
        canli = k.get("bolumler", [])
        pc = k.get("pc") or {}
        # önemli an: ilk bölümde (reset senaryolarında reset öncesi bölüm)
        an_us, an_ne = None, ""
        t0 = canli[0].get("t0_epoch") if canli else None
        if sid in RESET and bol:
            an_us, an_ne = bol[0]["son_olaylar"][-1]["t_us"] if bol[0]["son_olaylar"] else int(bol[0]["sure_s"] * 1e6), "reset öncesi son olay"
        elif sid in DEPREM and pc.get("deprem_epoch") and t0:
            an_us, an_ne = int((pc["deprem_epoch"] - t0) * 1e6), "deprem başladı (sayfanın gördüğü an)"
        elif sid in TETIK_MS and pc.get("tik_epoch") and t0:
            an_us, an_ne = int((pc["tik_epoch"] - t0) * 1e6 + TETIK_MS[sid] * 1000), "senaryo tetiği (+%d ms)" % TETIK_MS[sid]
        no, t_no = (olay_no(dosyalar[0], an_us) if (an_us is not None and dosyalar) else (None, None))
        s0, s1 = k.get("s0") or {}, k.get("s1") or {}
        out["senaryolar"].append({
            "kimlik": kim, "id": sid, "klasor": os.path.relpath(yol, ROOT).replace("\\", "/"), "sonuc": k.get("sonuc"),
            "denetimler": k.get("denetimler"), "olaylar": (k.get("olaylar") or [])[:60],
            "is": [s0.get("jobs_done"), s1.get("jobs_done")], "safe": [s0.get("safe"), s1.get("safe")],
            "senkron": [s0.get("syncs"), s1.get("syncs")], "toparlanma": [s0.get("recoveries"), s1.get("recoveries")],
            "kilitlenme": [s0.get("deadlocks"), s1.get("deadlocks")], "dusen": [s0.get("falls"), s1.get("falls")],
            "kaldirilan": [s0.get("cleared"), s1.get("cleared")], "ihlal": [s0.get("violations"), s1.get("violations")],
            "an": {"us": an_us, "ne": an_ne, "olay_no": no, "olay_us": t_no},
            "bolumler": [ozet_bolum(b) for b in bol],
            "seri_hata": [c.get("seri_hata") for c in canli], "bitis": [c.get("bitis") for c in canli]})
        print("%s %s %s: %d bölüm, an %s µs -> olay %s" % (kim, sid, k.get("sonuc"), len(bol), an_us, no), flush=True)
    os.makedirs(os.path.dirname(os.path.abspath(a.cikti)), exist_ok=True)
    with open(a.cikti, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    print("yazıldı %s" % a.cikti)
    return 0


if __name__ == "__main__":
    sys.exit(main())
