"""PC kart modu sayfasında robotlar kartın kararlarıyla gerçekten yürüyor mu (PC-K26..K28, H-102). Gerçek kartla, köprü
(pc/kart_kopru.py) ve Chrome (Playwright). Kartı yüklemez; başta ST-LINK yazılım resetiyle temiz açılış, sonra durumlar
sırayla ve kart arada resetlenmeden (kullanıcının yaşadığı gibi: önceki sayfanın bıraktığı karta yeni sayfa bağlanır).
  PC-K26  A sekmesi koşarken B sekmesi köprüyü 500 ms dolmadan devralır: B'de işler biter, kart READY.
  PC-K27  Taze sayfa, sayfanın Web Serial koduyla (navigator.serial köprüye bağlanan benzetim): işler biter, QUEUE_FULL yok.
  PC-K28  Raftan yola kutu düşer (zorla): kurtarıcı üssünden çıkar, kutuyu kaldırır.
Her kontrol GEÇTİ / KALDI basar, ayrıntı results/pc_kart_hareket/<etiket>.json, kalan varsa çıkış kodu 1.
Kullanım: python -I tests/hil/pc_kart_hareket.py --port COM6 [--etiket duzeltmesiz] [--tarayici chrome|chromium]"""
import argparse
import json
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import kopru_kapanis as KK  # noqa: E402  (köprü süreci, sayfa açma)

ROOT = KK.ROOT
OUT = os.path.join(ROOT, "results", "pc_kart_hareket")
CLI = r"C:\Program Files\STMicroelectronics\STM32Cube\STM32CubeProgrammer\bin\STM32_Programmer_CLI.exe"
WIRE_READY = 3          # HEALTH A mod alanı: BOOT 0, SYNC 1, VALIDATE 2, READY 3, SAFE 4
GOZLEM_S = 60           # işlerin bitmesi için izlenen süre; 4 s'de bir işle ilk teslim ~20 s'de (PC-S5: 68 s'de 9 iş)
ISLER_MIN = 3           # bu sürede en az bu kadar teslim

# Web Serial benzetimi: sayfanın connectSerial kodu (requestPort, open, getReader / getWriter, okuma döngüsü) aynen çalışır,
# baytlar köprünün /rx (olay akışı) ve /tx (POST) uçlarından geçer. Kuşak gelmeden yazılmaz (köprü H-91 kuralı).
WEB_SERIAL_SHIM = r"""
(() => {
  let gen = '';
  let genOk;
  const genReady = new Promise(r => { genOk = r; });
  const port = {
    async open(opts) {
      const es = new EventSource('/rx');
      this._es = es;
      es.addEventListener('gen', e => { gen = e.data; genOk(); });
      this.readable = new ReadableStream({
        start(c) {
          es.onmessage = e => {
            const h = e.data, a = new Uint8Array(h.length / 2);
            for (let i = 0; i < a.length; i++) a[i] = parseInt(h.substr(2 * i, 2), 16);
            c.enqueue(a);
          };
        },
        cancel() { es.close(); }
      });
      this.writable = new WritableStream({
        async write(chunk) {
          await genReady;
          const hex = Array.from(chunk, x => (x < 16 ? '0' : '') + x.toString(16)).join('');
          await fetch('/tx', { method: 'POST', body: hex, headers: { 'X-Kopru-Gen': gen } });
        }
      });
    },
    async close() { if (this._es) this._es.close(); }
  };
  Object.defineProperty(navigator, 'serial', { configurable: true, value: { requestPort: async () => port, getPorts: async () => [port] } });
})();
"""


def board_reset():
    r = subprocess.run([CLI, "-c", "port=SWD", "mode=HOTPLUG", "-rst"], capture_output=True, text=True, timeout=60)
    if r.returncode != 0:
        raise RuntimeError("ST-LINK reset başarısız")
    time.sleep(1.0)


def stats(page):
    return page.evaluate("""(() => { const S = KM.stats(); return { t: S.t, session: S.session, dropped: S.counts.dropped,
      assigned: S.counts.assigned, rejected: S.counts.rejected, A: S.A ? { mode: S.A.mode, viol: S.A.violations, inv: S.A.invariant,
      done: S.A.jobs_done } : null, nacks: S.pc ? S.pc.nacks : {}, syncs: S.pc ? S.pc.syncs : 0,
      quake: S.quake ? { obs: S.quake.obs.length, cleared: S.quake.stats.cleared, falls: S.quake.stats.falls } : null,
      bots: S.bots }; })()""")


def watch(page, secs, until=None):
    """secs boyunca saniyede bir sayaç; until(s) doğruysa erken döner. Son durum ve zaman çizelgesi."""
    hist = []
    for _ in range(int(secs)):
        page.wait_for_timeout(1000)
        s = stats(page)
        hist.append({k: s[k] for k in ("t", "dropped", "assigned", "rejected", "A", "nacks")})
        if until and until(s):
            break
    return stats(page), hist


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", default="COM6")
    ap.add_argument("--http", type=int, default=8766)
    ap.add_argument("--tarayici", default="chrome", choices=["chrome", "chromium"])
    ap.add_argument("--etiket", default="son")
    ap.add_argument("--yalniz", default="", help="yalnız bu kimlikler, virgülle (ör. PC-K29)")
    a = ap.parse_args()
    want = lambda tid: (not a.yalniz) or (tid in a.yalniz.split(","))   # noqa: E731
    from playwright.sync_api import sync_playwright

    if not KK.port_free(a.port):
        sys.exit("%s başka bir program tarafından tutuluyor: testten önce kapatın" % a.port)
    os.makedirs(OUT, exist_ok=True)
    url = "http://127.0.0.1:%d/pc/pc_kart_modu.html" % a.http
    results = []

    def check(tid, title, ok, detail, extra):
        results.append({"id": tid, "title": title, "pass": bool(ok), "detail": detail, "data": extra})
        print("%s %s %s: %s" % ("GEÇTİ" if ok else "KALDI", tid, title, detail), flush=True)

    def moved(s):
        return s["dropped"] >= ISLER_MIN and s["A"] is not None and s["A"]["mode"] == WIRE_READY

    board_reset()
    try:
        with sync_playwright() as pw:
            launch = (lambda: pw.chromium.launch(channel="chrome")) if a.tarayici == "chrome" else pw.chromium.launch

            if want("PC-K26"):
                # PC-K26: A koşarken B devralır (köprüde iki sekme; kart READY iken yeni sayfanın HELLO'su)
                k = KK.Kopru(a.port, a.http)
                br = launch()
                ctx = br.new_context()
                pa = KK.open_page(ctx, url)
                KK.connect_and_start(pa)
                sa, _ = watch(pa, 30, until=lambda s: s["dropped"] >= 1)
                pb = KK.open_page(ctx, url)
                v0 = sa["A"]["viol"] if sa["A"] else 0
                pb.evaluate("KM.connectBridge(); KM.start();")      # A'ya "devralindi" gider: A susar, B'nin HELLO'su hemen
                pb.wait_for_function("KM.stats().session !== 0", timeout=15000)
                sb, hist = watch(pb, GOZLEM_S, until=moved)
                ok = moved(sb) and sb["nacks"].get("QUEUE_FULL", 0) == 0
                check("PC-K26", "Devralan sekmede robotlar yürür", ok,
                      "A'da teslim %d; B'de %.0f s'de teslim %d, kart modu %s, ihlal %d → %d, QUEUE_FULL %d"
                      % (sa["dropped"], sb["t"] / 1000, sb["dropped"], sb["A"]["mode"] if sb["A"] else "?", v0,
                         sb["A"]["viol"] if sb["A"] else -1, sb["nacks"].get("QUEUE_FULL", 0)), {"A": sa, "B": sb, "hist": hist})
                pa.close()
                pb.close()
                k.wait_exit(KK.CIKIS_SINIR_S)
                k.kill()
                br.close()

            if want("PC-K27") or want("PC-K28"):
                # PC-K27: taze sayfa, Web Serial kodu; kart önceki sayfanın bıraktığı durumda (reset yok)
                k = KK.Kopru(a.port, a.http)
                br = launch()
                ctx = br.new_context()
                ctx.add_init_script(WEB_SERIAL_SHIM)
                pc = KK.open_page(ctx, url)
                pc.click("#bSerial")
                pc.wait_for_function("KM.stats().mode === 'kart'", timeout=10000)
                pc.evaluate("KM.start()")
                pc.wait_for_function("KM.stats().session !== 0", timeout=15000)
                sc, hist = watch(pc, GOZLEM_S, until=moved)
                ok = moved(sc) and sc["nacks"].get("QUEUE_FULL", 0) == 0 and not pc.errors
                check("PC-K27", "Web Serial kodlu taze sayfada robotlar yürür", ok,
                      "%.0f s'de teslim %d, kart modu %s, ihlal %d, QUEUE_FULL %d, sayfa hatası %d"
                      % (sc["t"] / 1000, sc["dropped"], sc["A"]["mode"] if sc["A"] else "?", sc["A"]["viol"] if sc["A"] else -1,
                         sc["nacks"].get("QUEUE_FULL", 0), len(pc.errors)), {"C": sc, "hist": hist})

                # PC-K28: raftan yola kutu (zorla, RAF1'in düşme kenarlarından boş olana); kurtarıcı kaldırır
                yr0 = [json.dumps(b["pose"]) for b in sc["bots"][6:8]]
                e = pc.evaluate("[0, 1, 8, 12].find(e => KM.drop(e, 0, 0))")
                sd, hist = watch(pc, 60, until=lambda s: s["quake"] and s["quake"]["cleared"] >= 1)
                yr_moved = any(json.dumps(b["pose"]) != y for b, y in zip(sd["bots"][6:8], yr0))
                ok = e is not None and sd["quake"]["cleared"] >= 1 and yr_moved
                check("PC-K28", "Yola düşen kutuyu kurtarıcı kaldırır", ok,
                      "kenar %s, kaldırılan %d, kurtarıcı yerinden çıktı %s, kart modu %s"
                      % (e, sd["quake"]["cleared"], yr_moved, sd["A"]["mode"] if sd["A"] else "?"), {"D": sd, "hist": hist})
                pc.close()
                k.wait_exit(KK.CIKIS_SINIR_S)
                k.kill()
                br.close()

            if want("PC-K29"):
                # PC-K29: kural ihlali (robot GRANT almadan şeride girer): kart SAFE + STOP ALL, sonra toparlanıp yürümeli
                k = KK.Kopru(a.port, a.http)
                br = launch()
                pe = KK.open_page(br.new_context(), url)
                KK.connect_and_start(pe)
                s0, _ = watch(pe, 40, until=lambda s: s["dropped"] >= 1)
                v_in = stats(pe)["A"]["viol"]
                r_in = 0
                t_in = 0
                # Kavşakta bekleyen bir taşıyıcı önündeki boş şeride izinsiz girer (KM.violate: ayrılmış şerit atlanır,
                # yasal giriş ya da çarpışma olmaz). Uygun robot yoksa 0,2 s sonra yeniden (en çok 150 deneme, 30 s).
                for _ in range(150):
                    r_try = pe.evaluate("KM.violate()")
                    if r_try:
                        pe.wait_for_timeout(400)
                        s_try = stats(pe)
                        r_in = r_try
                        t_in = s_try["t"]
                        break
                    pe.wait_for_timeout(200)
                pe.wait_for_timeout(3000)
                s3 = stats(pe)
                d0 = s3["dropped"]
                se, hist = watch(pe, GOZLEM_S, until=lambda s: s["dropped"] >= d0 + 2 and s["A"]["mode"] == WIRE_READY)
                ready3 = s3["A"] is not None and s3["A"]["mode"] == WIRE_READY
                ok = r_in != 0 and se["A"]["viol"] > v_in and ready3 and se["dropped"] >= d0 + 2 and se["A"]["mode"] == WIRE_READY
                check("PC-K29", "Kural ihlalinden sonra kart toparlanır", ok,
                      "R%d izinsiz girdi (%.1f s), ihlal %d → %d; 3 s sonra kart modu %s; sonra teslim %d → %d, kart modu %s"
                      % (r_in, t_in / 1000, v_in, se["A"]["viol"], s3["A"]["mode"] if s3["A"] else "?", d0, se["dropped"],
                         se["A"]["mode"] if se["A"] else "?"),
                      {"before": s0, "at3s": s3, "end": se, "hist": hist, "events": pe.evaluate("KM.eventLog(400)"),
                       "diag": pe.evaluate("KM.diag()"), "kopru": k.lines[:]})
                pe.close()
                k.wait_exit(KK.CIKIS_SINIR_S)
                k.kill()
                br.close()

    finally:
        for kp in KK.STARTED:
            kp.kill()

    ok = sum(r["pass"] for r in results)
    with open(os.path.join(OUT, a.etiket + ".json"), "w", encoding="utf-8") as f:
        json.dump({"etiket": a.etiket, "sonuc": results}, f, ensure_ascii=False, indent=1)
    print("ÖZET: %d / %d GEÇTİ (%s); ayrıntı results/pc_kart_hareket/%s.json" % (ok, len(results), a.etiket, a.etiket))
    sys.exit(0 if ok == len(results) else 1)


if __name__ == "__main__":
    main()
