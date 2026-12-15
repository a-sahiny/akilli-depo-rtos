"""HT-CR-06 (K-27), Python ucu: pc/linksec.py (cryptography AESGCM) crypto_test.c'nin sabit anahtar ve nonce'larla
yazdığı çerçevelerin aynısını üretmeli ve C'nin çerçevelerini açabilmeli. ürün HIL araçları (product_fi.py) bu ucu kullanır.

    python -I test_cr_py.py build/cr_vec.txt
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
from pc import protocol as P  # noqa: E402
from pc import linksec as L  # noqa: E402

lines = open(sys.argv[1], encoding="utf-8").read().split()
K = bytes.fromhex("000102030405060708090A0B0C0D0E0F")
npc = bytes([1, 2, 3, 4, 5, 6, 7, 8])
nb = bytes([0xA1, 0xB2, 0xC3, 0xD4, 0xE5, 0xF6, 0x07, 0x18])
info = bytes((i * 3) & 0xFF for i in range(28))
sensor = bytes([3, 0, 9, 1, 25, 120, 10, 0, 4, 1, 100, 1])
fails = []


def check(ok, what):
    if not ok:
        fails.append(what)


def parse(e, direction, h):
    """Alıcı e'nin maske adaylarıyla (A1) ayrıştırır; aday tutmazsa None."""
    r = P.FrameReader()
    e.mask_dirty = True
    e.rx_mask(direction, r)
    fr = r.feed(bytes.fromhex(h) if isinstance(h, str) else h)
    return fr[0] if fr else None


a, b, c, d = L.End(K), L.End(K), L.End(K), L.End(K)
check(a.hello(7, npc).hex().upper() == lines[0], "HELLO baytları C ile aynı")
check(b.hello_rsp(0x1234, 1, npc, nb, info).hex().upper() == lines[1], "HELLO_RSP baytları C ile aynı")
ks = L.session_key(K, npc, nb)
check(ks.hex().upper() == lines[2], "oturum anahtarı C ile aynı")
c.rekey(ks)
d.rekey(ks)
check(c.seal(L.DIR_PC, 0x03, 0x1234, 100, sensor).hex().upper() == lines[3], "PC → kart çerçevesi C ile aynı")
check(d.seal(L.DIR_BOARD, 0x87, 0x1234, 5, b"ACK!!!").hex().upper() == lines[4], "kart → PC çerçevesi C ile aynı")

pc = L.End(K)
check(pc.hello_rsp_check(parse(pc, L.DIR_BOARD, lines[1]), npc) == nb, "C HELLO_RSP doğrulandı")
wrong = L.End(bytes.fromhex("0F0E0D0C0B0A09080706050403020100"))
check(parse(wrong, L.DIR_BOARD, lines[1]) is None, "yanlış anahtar HELLO_RSP'yi hatta bulamaz (A1)")
kb = L.End(K)
kb.rekey(ks)
pc.rekey(ks)
check(kb.open(L.DIR_PC, parse(kb, L.DIR_PC, lines[3])) == sensor, "C SENSOR çerçevesi açıldı")
f = parse(pc, L.DIR_BOARD, lines[4])
check(pc.open(L.DIR_BOARD, f) == b"ACK!!!", "C ACK açıldı")
check(pc.open(L.DIR_BOARD, f) is None and pc.replay == 1, "ikinci kez: tekrar")
check(parse(pc, L.DIR_BOARD, lines[4]) is not None, "ikinci kez hatta da bulunur (maske CTR & 63): tekrarı sayaç reddeder")
check(not any(x.startswith("A55A") for x in (lines[0], lines[3], lines[4])), "hatta A5 5A yok (A1)")
bad = bytearray.fromhex(lines[4])
bad[16] ^= 1
d = bytearray(len(bad) - 4)
d[14] = 1                                       # CRC affin: maskeyi bilmeden düzeltilir (saldırgan gibi)
c = int.from_bytes(bad[-2:], "big") ^ P.crc16(bytes(d)) ^ P.crc16(bytes(len(d)))
bad[-2:] = c.to_bytes(2, "big")
pc2 = L.End(K)
pc2.rekey(ks)
check(pc2.open(L.DIR_BOARD, parse(pc2, L.DIR_BOARD, bytes(bad))) is None and pc2.auth_fail == 1, "değiştirilmiş çerçeve reddedilir")

# HT-CR-10 (H-110): C'nin bulduğu çakışan adaylı oturum; aynı aday çifti, 128 çerçevenin hepsi açılır.
ks10 = bytes.fromhex(lines[5])
pair = bytes.fromhex(lines[6])
rx10 = L.End(K)
rx10.rekey(ks10)
r10 = P.FrameReader()
rx10.rx_mask(L.DIR_PC, r10)
ci = cj = -1
for j in range(L.MASK_HS, len(r10.mask)):
    ci = next((i for i in range(j) if r10.mask[i][0][:2] == r10.mask[j][0][:2]), -1)
    if ci >= 0:
        cj = j
        break
check((ci, cj) == (pair[0], pair[1]), "HT-CR-10 çakışan aday çifti C ile aynı (%d-%d)" % (ci, cj))
line10 = bytes.fromhex(lines[7])
opened = errs = 0
for p in range(0, len(line10), 7):
    r10.push(line10[p:p + 7])
    while True:
        f = r10.pop()
        if f is None:
            break
        if rx10.open(L.DIR_PC, f) is not None:
            opened += 1
        else:
            errs += 1
        rx10.rx_mask(L.DIR_PC, r10)
check(opened == 128 and errs == 0 and r10.crc_err == 0, "HT-CR-10 128 / 128 açıldı (açılan %d, hata %d)" % (opened, errs))

# HT-CR-11 (H-110): yanlış aday CRC'de kalınca sıradaki aday denenir; CRC hatası sayılmaz.
r11 = P.FrameReader()
r11.mask = [None] * L.MASK_HS + [(bytes.fromhex(lines[8]), L.MASK_SESS - 1, 3, None), (bytes.fromhex(lines[9]), L.MASK_SESS - 1, 4, None)]
got11 = r11.feed(bytes.fromhex(lines[10]))
check(len(got11) == 1 and got11[0].ctr == 4 and r11.crc_err == 0 and got11[0].payload == bytes([1, 2, 3, 4, 5]),
      "HT-CR-11 sıradaki aday çerçeveyi buldu, CRC hatası 0")

# HT-CR-12 (H-110): doğru adayın bozuk çerçevesi, sırada çakışan aday: sıradaki denenir, tek CRC hatası sayılır;
# parça boyu sonucu değiştirmez (tek parça ve bayt bayt).
for step in (1000, 1):
    r12 = P.FrameReader()
    r12.mask = [None] * L.MASK_HS + [(bytes.fromhex(lines[11]), L.MASK_SESS - 1, 3, None), (bytes.fromhex(lines[12]), L.MASK_SESS - 1, 4, None)]
    w12 = bytes.fromhex(lines[13])
    got12 = []
    for p in range(0, len(w12), step):
        got12 += r12.feed(w12[p:p + step])
    check(not got12 and r12.crc_err == 1, "HT-CR-12 bozuk çerçeve tek CRC hatası (parça %d, crc_err %d)" % (step, r12.crc_err))

# HT-PY-05 (H-111): HELLO_RSP ile aynı okuma parçasında gelen, yeni oturum anahtarıyla maskeli çerçeveler kaybolmaz
# (tests/hil/bringup.py Link._consume; product_fi.py bu bağlantıyı kullanır).
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "hil"))
import tempfile  # noqa: E402
import time  # noqa: E402
import bringup as B  # noqa: E402


class Quiet:
    """Okunacak bayt yok: Link'in okuma iş parçacığı boşta döner; parça _consume ile verilir."""
    in_waiting = 0

    def read(self, n):
        time.sleep(0.01)
        return b""

    def write(self, b):
        pass


link = B.Link(Quiet(), os.path.join(tempfile.gettempdir(), "ht_py_05_raw.jsonl"), secure=True, key=K)
link.seal_raw(P.MSG_HELLO, b"", 0, 1)           # PC HELLO'su: N_pc üretilir
board = L.End(K)
chunk = board.hello_rsp(0x2222, 1, link.npc, nb, info)
board.rekey(L.session_key(K, link.npc, nb))
for i in range(3):
    chunk += board.seal(L.DIR_BOARD, 0x85, 0x2222, 2 + i, b"SYNC%d" % i)
link._consume(chunk)
link.stop = True
seqs = []
while not link.q.empty():
    seqs.append(link.q.get()[1].seq)
check(seqs == [1, 2, 3, 4], "HT-PY-05 HELLO_RSP ve aynı parçadaki 3 çerçeve geldi (gelen SEQ %s)" % seqs)

if fails:
    for x in fails:
        print("FAIL HT-CR-06 (Python): " + x)
    sys.exit(1)
print("PASS HT-CR-06 Python (pc/linksec.py) = C: HELLO, HELLO_RSP, oturum anahtarı, iki yön çerçeve bayt bayt aynı; C çerçeveleri açıldı, "
      "değiştirilmiş ve tekrar edilen reddedildi; HT-CR-10 / 11 / 12 çakışan adaylar (H-110), HT-PY-05 parça içi yeni anahtar (H-111)")
