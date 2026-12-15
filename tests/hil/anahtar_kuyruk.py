"""Arayüzden anahtar yükleme (A2, KEY_SET) ve kuyruk panosu (S16) kart testi: PC-K30..K33.

Köprüyü (pc/kart_kopru.py) kendisi başlatır, kart modu sayfasını Playwright ile Chrome'da açar, kartla oturum açar. Karta
firmware yüklemez; kartta ürün firmware'i çalışıyor olmalı. Anahtar kaydını SWD ile salt okur (STM32_Programmer_CLI
mode=HOTPLUG, kart durmaz) ve CRC'sini PC'de yeniden hesaplar: sayfa yeni anahtarla bağlanamazsa sessizce derleme
anahtarını da denediği için "bağlandı" tek başına yetmez.
  PC-K30  kuyruk panosu kart modunda HEALTH B'nin anlık doluluğuyla dolar; DIAG ve kilit sayaçları 0
  PC-K31  "Anahtarı yükle": kart ACK verir, yedek SRAM'de yeni anahtar geçerli kayıtla (magic + CRC) durur
  PC-K32  kart resetten sonra yeni anahtarı korur ve sayfa yeniden bağlanır
  PC-K33  geri alma: derleme anahtarı yüklenir, resetten sonra kayıt derleme anahtarında ve sayfa bağlanır
Sonda kart her durumda derleme anahtarına döndürülmeye çalışılır (betikli testler yalnız onu bilir).
Kullanım:  python -I tests/hil/anahtar_kuyruk.py --port COM6
Çıkış kodu: hepsi GEÇTİ ise 0, değilse 1. Kayıt: results/anahtar_kuyruk/<zaman>.json"""
import argparse
import binascii
import json
import os
import re
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))   # -I betiğin klasörünü yola eklemez
import kopru_kapanis as KK  # noqa: E402
from playwright.sync_api import sync_playwright

ROOT = KK.ROOT
sys.path.insert(0, os.path.join(ROOT, "pc"))
from link_key import LINK_KEY  # noqa: E402  derleme anahtarı (tools/link_key.txt)

CLI = r"C:\Program Files\STMicroelectronics\STM32Cube\STM32CubeProgrammer\bin\STM32_Programmer_CLI.exe"
KEY_ADDR = 0x40024100           # yedek SRAM 0x40024000 + KEY_RECORD_WORD (64) * 4
KEY_MAGIC = 0x4B455931          # "KEY1" (reset_record.h)
TEST_KEY = bytes.fromhex("5A11C3079E426BD018F43A852C71E69B")   # SIL-20'nin anahtarı
URL = "http://127.0.0.1:%d/pc/pc_kart_modu.html"


def read_key_record():
    """Yedek SRAM'deki anahtar kaydını (6 kelime) SWD ile okur: {magic, key, crc, crc_ok}."""
    out = subprocess.run([CLI, "-c", "port=SWD", "mode=HOTPLUG", "-r32", hex(KEY_ADDR), "24"],
                         capture_output=True, text=True, errors="replace", timeout=30).stdout
    words = []
    for line in out.splitlines():
        m = re.match(r"\s*0x400241[0-9A-Fa-f]{2}\s*:\s*(.*)", line)       # 0x40024100 ve 0x40024110 satırları
        if m:
            words += [int(w, 16) for w in m.group(1).split() if re.fullmatch(r"[0-9A-Fa-f]{8}", w)]
    if len(words) < 6:
        return {"hata": "okunamadı", "cikti": out[-400:]}
    raw = b"".join(w.to_bytes(4, "little") for w in words[:6])
    crc_calc = binascii.crc_hqx(raw[:20], 0xFFFF)           # CRC-16/CCITT-FALSE, magic..key (crc16_ccitt ile aynı)
    return {"magic": words[0], "key": raw[4:20].hex().upper(), "crc": words[5], "crc_ok": words[5] == crc_calc}


def record_is(rec, key):
    return rec.get("magic") == KEY_MAGIC and rec.get("key") == key.hex().upper() and rec.get("crc_ok") is True


def load_key(page, key):
    """Sayfanın anahtar kutusuyla karta KEY_SET gönderir; durum metnini döndürür."""
    page.fill("#inKey", key.hex().upper())
    page.click("#bKey")
    try:
        page.wait_for_function("/yeni anahtarda|almadı/.test(document.getElementById('sKey').textContent)",
                               timeout=15000)
    except Exception:
        pass
    return page.inner_text("#sKey")


def reset_and_reconnect(page):
    """Koşuyu durdurur, kartı ST-LINK ile resetler, yeniden başlatır; yeni oturum açılırsa oturum numarası, açılmazsa 0."""
    page.evaluate("KM.stop()")
    page.evaluate("KM.resetBoard()")
    page.wait_for_timeout(2500)
    page.evaluate("KM.start()")
    try:
        page.wait_for_function("KM.stats().session !== 0", timeout=20000)
    except Exception:
        return 0
    return page.evaluate("KM.stats().session")


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--port", default="COM6")
    ap.add_argument("--http", type=int, default=8766)
    a = ap.parse_args()
    out_dir = os.path.join(ROOT, "results", "anahtar_kuyruk")
    os.makedirs(out_dir, exist_ok=True)
    log = {"adimlar": []}
    sonuc = {}

    def check(tid, title, ok, detail):
        sonuc[tid] = bool(ok)
        log["adimlar"].append({"id": tid, "ok": bool(ok), "detay": detail})
        print("%s %s %s: %s" % ("PASS" if ok else "FAIL", tid, title, detail), flush=True)

    if not KK.port_free(a.port):
        print("FAIL %s başka bir program tarafından tutuluyor" % a.port)
        return 1
    log["kayit_bas"] = read_key_record()
    kopru = KK.Kopru(a.port, a.http)
    try:
        with sync_playwright() as pw:
            br = pw.chromium.launch(channel="chrome")
            ctx = br.new_context()
            page = KK.open_page(ctx, URL % a.http)
            try:
                KK.connect_and_start(page)
                s0 = page.evaluate("KM.stats().session")

                # PC-K30: kuyruk panosu
                page.wait_for_timeout(3000)
                rows = [r.split("\t") for r in page.inner_text("#queues").strip().splitlines()]
                note = page.inner_text("#queueNote")
                cnt = page.inner_text("#queueCnt")
                names = [r[0].strip() for r in rows]
                filled = all(len(r) >= 2 and r[1].strip().isdigit() for r in rows)
                zeros = all(("%s 0" % t) in cnt for t in ("atılan DIAG", "iz kilidi zaman aşımı", "gecikme kilidi zaman aşımı"))
                check("PC-K30", "kuyruk panosu kart modunda dolu",
                      names == ["cmd_q", "sensor_q", "diag_q", "tx_ctrl_q"] and filled and "HEALTH B" in note and zeros,
                      "satırlar %s; not '%s'; sayaçlar '%s'" % (rows, note, cnt))

                # PC-K31: yeni anahtar
                st = load_key(page, TEST_KEY)
                page.wait_for_timeout(1500)
                rec = read_key_record()
                log["kayit_k31"] = rec
                s1 = page.evaluate("KM.stats().session")
                check("PC-K31", "Anahtarı yükle (KEY_SET)", "yeni anahtarda" in st and record_is(rec, TEST_KEY) and s1 != 0,
                      "durum '%s'; yedek SRAM magic %s, anahtar %s…, CRC %s; oturum 0x%04X" %
                      (st, hex(rec.get("magic", 0)), str(rec.get("key"))[:8], "tutuyor" if rec.get("crc_ok") else "TUTMUYOR", s1))

                # PC-K32: reset sonrası yeni anahtar
                s2 = reset_and_reconnect(page)
                rec = read_key_record()
                log["kayit_k32"] = rec
                check("PC-K32", "resetten sonra yeni anahtar", s2 != 0 and record_is(rec, TEST_KEY),
                      "yeni oturum 0x%04X; yedek SRAM anahtarı %s…, CRC %s" %
                      (s2, str(rec.get("key"))[:8], "tutuyor" if rec.get("crc_ok") else "TUTMUYOR"))
            finally:
                # PC-K33: geri alma (her durumda denenir)
                try:
                    if page.evaluate("KM.stats().session") == 0:
                        reset_and_reconnect(page)
                    st = load_key(page, LINK_KEY)
                    s3 = reset_and_reconnect(page)
                    rec = read_key_record()
                    log["kayit_k33"] = rec
                    check("PC-K33", "derleme anahtarına geri dönüş", "yeni anahtarda" in st and s3 != 0 and record_is(rec, LINK_KEY),
                          "durum '%s'; oturum 0x%04X; yedek SRAM anahtarı %s…, CRC %s" %
                          (st, s3, str(rec.get("key"))[:8], "tutuyor" if rec.get("crc_ok") else "TUTMUYOR"))
                except Exception as e:  # geri alma bile kaldıysa elle: bütün USB kablolarını 10 s çıkar
                    check("PC-K33", "derleme anahtarına geri dönüş", False, "istisna: %s" % e)
                log["sayfa_hatalari"] = page.errors
                log["gunluk"] = page.inner_text("#log")[-4000:]
                page.evaluate("KM.stop()")
                ctx.close()
                br.close()
    finally:
        if kopru.wait_exit(KK.CIKIS_SINIR_S) is None:
            kopru.kill()
        log["kopru"] = kopru.lines[-30:]
    log["sonuc"] = sonuc
    path = os.path.join(out_dir, time.strftime("%Y%m%d_%H%M%S") + ".json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(log, f, ensure_ascii=False, indent=1)
    gecti = sum(sonuc.values())
    print("OZET: %d / %d GECTI; kayıt %s" % (gecti, len(sonuc), path))
    return 0 if sonuc and gecti == len(sonuc) else 1


if __name__ == "__main__":
    sys.exit(main())
