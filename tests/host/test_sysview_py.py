"""HT-SVW-01: tests/hil/sysview_uart.py'deki SystemView akış çözücüsü = gerçek SEGGER kodlayıcısı (build/sysview_enc).
İki akış: kesmesiz (kartın APP_SYSVIEW 1 firmware'i gibi) ve üç kesmeli. Çözücünün saydığı olaylar kodlayıcının ürettiğiyle
aynı olmalı; bilinmeyen kimlik 0; task adları gelir; kesmeli akışta SVW-05 kesmeyi görür. Ayrıca akış rastgele parçalarla
verilince (UART okuması gibi) sonuç değişmez.
HT-SVW-02 (13.12.2026): akıştan bayt düşmesi; kartın HIL-06 kaydından gerçek parça. Çözücü kaybı "bilinmeyen" sayar, takılmaz,
yeniden hizalanır (dosyanın sonundaki açıklamaya bakın).
    python -I test_sysview_py.py build/sysview_enc.exe build/sv
"""
import json
import os
import random
import subprocess
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "hil"))
import sysview_uart as SV  # noqa: E402

fails = []


def check(ok, what):
    if not ok:
        fails.append(what)


def parse(data, chunks):
    p = SV.Parser()
    if not chunks:
        p.feed(data)
        return p
    rnd = random.Random(7)
    i = 0
    while i < len(data):
        n = rnd.randint(1, 300)
        p.feed(data[i:i + n])
        i += n
    return p


enc, prefix = os.path.abspath(sys.argv[1]), sys.argv[2]
if not os.path.exists(enc) and os.path.exists(enc + ".exe"):
    enc += ".exe"                               # Windows: make çıktısı .exe uzantılı
for isr in (0, 1):
    pre = "%s%d" % (prefix, isr)
    subprocess.run([enc, pre, str(isr)], check=True, capture_output=True)
    data = open(pre + "_akis.bin", "rb").read()
    want = json.load(open(pre + "_beklenen.json", encoding="utf-8"))
    for chunks in (False, True):
        p = parse(data, chunks)
        tag = "isr=%d %s" % (isr, "parça parça" if chunks else "tek parça")
        got = {"TASK_START_EXEC": p.count[4], "TASK_STOP_READY": p.count[7], "IDLE": p.count[17], "api": p.api,
               "ISR_ENTER": p.count[2], "ISR_EXIT": p.count[3], "TASK_INFO": p.count[9], "STACK_INFO": p.count[21]}
        check(got == want, "%s: sayılar %s, beklenen %s" % (tag, got, want))
        check(p.unknown == 0 and not p.buf, "%s: bilinmeyen %d, artık %d bayt" % (tag, p.unknown, len(p.buf)))
        check(set(p.tasks.values()) == SV.TASKS, "%s: adlar %s" % (tag, sorted(p.tasks.values())))
        check(p.count[10] == 1 and p.count[11] == 1 and p.count[24] == 1, "%s: TRACE_START / STOP / INIT" % tag)
        check(any("O=FreeRTOS" in s for s in p.sysdesc), "%s: sistem tanımı" % tag)
        isr_seen = sum(p.count[i] for i in SV.ISR_IDS)
        check((isr_seen == 0) if isr == 0 else (isr_seen == 2 * want["ISR_ENTER"] and isr_seen > 0), "%s: kesme olayı %d" % (tag, isr_seen))

if fails:
    for f in fails:
        print("FAIL HT-SVW-01: " + f)
    sys.exit(1)
print("PASS HT-SVW-01 sysview_uart.py çözücüsü = SEGGER kodlayıcısı: iki akış (kesmesiz / kesmeli), tek parça ve parça parça; "
      "SVW-05 kesmeyi yakalıyor")


# HT-SVW-02: akıştan bayt düşmesi (13.12.2026, kartta HIL-06 kaydı). Kartın kaydından alınmış 137 baytlık gerçek parça: bir
# xQueueGenericSend'in (90) zaman farkı ve sonraki xQueueGenericReceive'in (92) başlığı (kimlik + uzunluk) yolda düşmüş; sonra akış
# yeniden düzgün. Parça kodlayıcının sağlam akışının iki yarısı arasına (paket sınırlarında) konur. Çözücü takılmamalı (eski
# çözücü 0xE0000000'ı kimlik, ardından uydurma bir uzunluğu bekleyip sonsuza dek takılıyordu), kaybı "bilinmeyen" olarak saymalı ve
# yeniden hizalanmalı: kodlayıcının görev başlangıçlarının hepsi yine sayılmalı.
KAYIP = bytes.fromhex(
    "04e8d703085c0abcab04808080800e00010a06a8fe02055c0abcab04808080800e0001045c0ab4bd04808080800e0201455a06b4bd04000000055a0adc97"
    "0484d68380020000dc9704808080800e0001035c0adc9704808080800e00010b5c0a8c8c04808080800e0001030788bf03040604a8fe02045c0aa08a0480"
    "8080800e0001050702")[:137]


def sinirlar(data):
    """Sağlam akışın paket sınırları (ofsetler)."""
    out = [0]
    p = SV.Parser()
    p.buf = bytearray(data)
    while p.buf:
        used = p._one()
        del p.buf[:used]
        out.append(out[-1] + used)
    return out


fails2 = []
data = open("%s0_akis.bin" % prefix, "rb").read()
want = json.load(open("%s0_beklenen.json" % prefix, encoding="utf-8"))
sb = sinirlar(data)
mid = sb[len(sb) // 2]
bad = data[:mid] + KAYIP + data[mid:]
for chunks in (False, True):
    p = parse(bad, chunks)
    tag = "parça parça" if chunks else "tek parça"
    if p.unknown < 1:
        fails2.append("%s: kayıp fark edilmedi (bilinmeyen 0)" % tag)
    if len(p.buf) > SV.MAX_LEN + 16:
        fails2.append("%s: çözüm takıldı (%d bayt bekliyor)" % (tag, len(p.buf)))
    if p.count[4] < want["TASK_START_EXEC"]:
        fails2.append("%s: yeniden hizalanmadı (görev başlangıcı %d, kodlayıcının %d'i bile yok)" % (tag, p.count[4],
                                                                                                  want["TASK_START_EXEC"]))
if fails2:
    for f in fails2:
        print("FAIL HT-SVW-02: " + f)
    sys.exit(1)
print("PASS HT-SVW-02 bayt düşmesi (kartın HIL-06 kaydından gerçek parça): çözücü kaybı bilinmeyen olarak saydı, takılmadı, "
      "yeniden hizalandı")
