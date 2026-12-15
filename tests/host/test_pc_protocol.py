"""pc/protocol.py host testi (HT-PY-01). Kullanım: python tests/host/test_pc_protocol.py <frames_dump yolu>

Test koşulları:
  01 CRC vektörleri C testindekiyle aynı: "123456789" 0x29B1, boş 0xFFFF, 00 0xE1F0, HELLO başlığı 0xE2DD, "A" 0xB915
  02 encode -> FrameReader: tek parça, 1..7 baytlık parçalar, önünde çöp, araya bozuk çerçeve: sağlamlar sırayla gelir
  03 C'nin frame_encode + bringup_msg ile ürettiği çerçeveleri (frames_dump) Python çözer, alanlar beklenenle aynı
  04 Python encode == C frame_encode (aynı tip, oturum, SEQ, yük için bayt bayt)
"""
import os
import subprocess
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
from pc import protocol as P  # noqa: E402


def main():
    dump = os.path.abspath(sys.argv[1])
    if os.name == "nt" and not dump.lower().endswith(".exe") and os.path.exists(dump + ".exe"):
        dump += ".exe"                      # Windows'ta gcc çıktısı .exe uzantılıdır

    # 01
    assert P.crc16(b"123456789") == 0x29B1
    assert P.crc16(b"") == 0xFFFF
    assert P.crc16(b"\x00") == 0xE1F0
    assert P.crc16(bytes([1, 1, 3, 0, 0, 0, 0])) == 0xE2DD
    assert P.crc16(b"A") == 0xB915

    # 02
    frames = [P.encode(P.MSG_TEST_REQ, 0x3C91, i, bytes(range(i % 118))) for i in range(40)]
    stream = b"".join(frames)
    r = P.FrameReader()
    got = r.feed(stream)
    assert [f.seq for f in got] == list(range(40))
    r = P.FrameReader()
    got = []
    i = 0
    k = 0
    while i < len(stream):
        n = 1 + (k % 7)
        got += r.feed(stream[i:i + n])
        i += n
        k += 1
    assert [f.seq for f in got] == list(range(40)) and r.crc_err == 0
    bad = bytearray(P.encode(P.MSG_TEST_REQ, 1, 99, b"\x01\x02\x03"))
    bad[10] ^= 0x10
    r = P.FrameReader()
    got = r.feed(b"\x00\xA5\x13" + bytes(bad) + frames[5] + frames[6])
    assert [f.seq for f in got] == [5, 6] and r.crc_err == 1

    # 03 ve 04
    out = subprocess.run([dump], capture_output=True, text=True, check=True).stdout.split()
    lines = dict(zip(out[0::2], out[1::2]))
    f = P.FrameReader().feed(bytes.fromhex(lines["hello_rsp"]))[0]
    assert f.type == P.MSG_HELLO_RSP and f.session == 0x3C91 and f.seq == 7
    h = P.parse_hello_rsp(f.payload)
    assert h["fw_name"] == "akilli-depo" and h["fw_ver"] == "0.1.0" and h["board"] == 0x46
    assert h["baud"] == 1000000 and h["tick_hz"] == 1000 and h["map_ver"] == 2
    assert h["reset_flags"] == 0x24 and P.csr_names(h["reset_flags"]) == ["PIN", "IWDG"]
    assert h["prev_reason"] == 1 and h["flags"] == 0x12
    f = P.FrameReader().feed(bytes.fromhex(lines["test_rsp_clock"]))[0]
    test, op, status, data = P.parse_test_rsp(f.payload)
    assert (test, op, status) == (P.TEST_CLOCK, 0, P.TST_OK)
    d = P.parse_data(test, op, data)
    assert d["sysclk"] == 216000000 and d["pclk1"] == 54000000 and d["pclk2"] == 108000000
    assert d["tim2"] == 123456789 and d["tick_ms"] == 4242 and d["flash_latency"] == 7 and d["overdrive"] == 1
    assert bytes.fromhex(lines["hello"]) == P.encode(P.MSG_HELLO, 0, 1, b"P\x01\x00")
    assert bytes.fromhex(lines["empty"]) == P.encode(P.MSG_TEST_RSP, 0xFFFF, 0xFFFF)
    assert len(bytes.fromhex(lines["empty"])) == 11

    # 05 QUAKE ve SEIS (A-21): C'nin kodladığını Python çözer
    f = P.FrameReader().feed(bytes.fromhex(lines["quake"]))[0]
    assert f.type == P.MSG_QUAKE and f.seq == 9
    q = P.parse_quake(f.payload)
    assert q == {"event": "LEVEL_UP", "level": 2, "m10": 61, "pga_mg": 1234, "dur_ms": 65535, "src": 0}, q
    f = P.FrameReader().feed(bytes.fromhex(lines["seis"]))[0]
    assert f.type == P.MSG_SEIS and f.seq == 10
    s = P.parse_seis(f.payload)
    assert (s["level"], s["m10"], s["pga_mg"], s["sta_mg"], s["lta_mg"], s["full_mg"]) == (1, 47, 321, 45, 12, 4000), s
    assert (s["full_left_ds"], s["cal_busy"], s["cal_done"], s["cal_fail"], s["bias_ready"]) == (37, True, False, False, True)
    assert (s["cal_pct"], s["cal_left_ds"], s["samples"], s["v"]) == (55, 83, 0x34, [124, 125, 126, 127])

    # 06 eşik tablosu: Python seis_thresholds = host C seismic_set_full, bit bit (kart karşılaştırması IMU-M1 buna dayanır)
    import struct
    for full in (500, 4000, 16000):
        c_bits = [int(lines["thr%d" % full][i:i + 8], 16) for i in range(0, 70 * 8, 8)]
        py_bits = [struct.unpack("<I", struct.pack("<f", x))[0] for x in P.seis_thresholds(full)]
        assert c_bits == py_bits, (full, [k for k in range(70) if c_bits[k] != py_bits[k]])

    print("PASS pc_protocol (HT-PY-01, HT-PY-03: QUAKE, SEIS, eşik tablosu C = Python)")


if __name__ == "__main__":
    main()
