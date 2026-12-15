"""tests/hil/bringup.py betiğinin kartsız sınaması (HT-PY-02): Python'da taklit edilmiş bir karta karşı koşar.

Test koşulları:
  01 Sağlıklı taklit kart: HW-01..08 bütün kontrolleri PASS, çıkış "başarılı", raw.jsonl ve summary.json yazılır
  02 Hatalı taklit kart (SDRAM 3 hata, DMA2D yavaş, IMU yok): ilgili kontroller FAIL, diğerleri PASS
  03 Cevap vermeyen kart: HELLO kontrolü FAIL, betik takılmadan biter
  04 Yazmayı kabul etmeyen port (pyserial yazma zaman aşımı, H-25): "VCP yazma" FAIL, betik 5 s içinde biter
  05 Enerji sonrası ilk açılış (kayıt yeni kurulmuş, POR, sayaç 1): "HW-08 kayıt geçerli" PASS; POR'suz geçersiz kayıt FAIL
  06 DWT saymayan kart (H-27): DMA2D süreleri ve ilk besleme 0 -> "HW-05 süreler ölçüldü" ve "HW-08 ilk besleme" FAIL
Bu test firmware'i sınamaz; betiğin çerçeve, akış ve geçti/kaldı mantığını sınar.
"""
import argparse
import os
import struct
import sys
import tempfile
import threading
import time

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "tests", "hil"))
from pc import protocol as P  # noqa: E402
import bringup as B  # noqa: E402


class FakeBoard:
    """Seri port gibi davranır: yazılan çerçevelere bring-up firmware'inin cevaplarını üretir."""

    def __init__(self, sdram_errors=0, slow_dma2d=False, imu=True, silent=False, fresh=False, dwt_dead=False):
        self.dwt_dead = dwt_dead            # DWT saymıyor (H-27): süreler 0
        self.reader = P.FrameReader()
        self.out = bytearray()
        self.cv = threading.Condition()
        self.seq = 0
        self.session = 0x1111
        self.boot_count = 1 if fresh else 5
        self.valid = 0 if fresh else 1     # enerji sonrası ilk açılış: kayıt yeni kuruldu
        self.streak = 0
        self.prev_reason = 1
        self.flags = 0x08                   # POR
        self.cfsr = 0
        self.fault_file = b""
        self.hello = 0
        self.t0 = time.perf_counter()
        self.pending = None                 # (zaman, bayrak, neden) ertelenmiş reset
        self.sdram_errors = sdram_errors
        self.slow = slow_dma2d
        self.imu = imu
        self.silent = silent
        self.closed = False

    def _emit(self, msg_type, payload):
        self.seq = (self.seq + 1) & 0xFFFF
        with self.cv:
            self.out += P.encode(msg_type, self.session, self.seq, payload)
            self.cv.notify()

    def _reboot(self, flag, reason):
        self.session = (self.session + 0x101) & 0xFFFF
        self.valid = 1                      # resetten sağ çıkan kayıt
        self.boot_count += 1
        self.streak = self.streak + 1 if flag == 0x20 else 0
        self.flags = flag | (0x04 if flag == 0x20 else 0)    # IWDG reseti NRST'yi de sürer
        self.prev_reason = reason
        if reason == 6:
            self.fault_file = b"oject/App/Src/bringup.c"
        if reason == 5:
            self.cfsr = 0x82
        self.pending = None

    def _rsp(self, test, op, status, data=b""):
        self._emit(P.MSG_TEST_RSP, bytes([test, op, status]) + data)

    def _hello_rsp(self):
        p = b"akilli-depo\0" + bytes([0, 1, 0, 0x46]) + struct.pack(">IH", 1000000, 1000) + \
            bytes([2, 0, self.flags, self.prev_reason, min(self.streak, 255), 0x12 | (1 if self.streak >= 3 else 0)])
        self._emit(P.MSG_HELLO_RSP, p)

    def _test(self, t, op, arg):
        us = int((time.perf_counter() - self.t0) * 1e6) & 0xFFFFFFFF
        if t == P.TEST_CLOCK:
            self._rsp(t, op, 0, struct.pack(">IIIIIIBB", 216000000, 216000000, 54000000, 108000000, us, us // 1000, 7, 1))
        elif t == P.TEST_LINK:
            v = [0] * 15
            v[1] = self.hello
            v[14] = self.hello
            self._rsp(t, op, 0, struct.pack(">15IH", *v, 300))
        elif t == P.TEST_SDRAM:
            self._rsp(t, op, 5)
            st = 0 if self.sdram_errors == 0 else 1
            self._rsp(t, op, st, struct.pack(">BIIIII", 3 if self.sdram_errors else 0, self.sdram_errors, 0xC0001000, 1, 2, 420))
        elif t == P.TEST_LTDC:
            self._rsp(t, op, 5)
            self._rsp(t, op, 0, struct.pack(">II", 59, 1000004))
        elif t == P.TEST_DMA2D:
            self._rsp(t, op, 5)
            if self.dwt_dead:
                self._rsp(t, op, 0, struct.pack(">IIIHB", 0, 0, 0, 300, 0))
            else:
                self._rsp(t, op, 0, struct.pack(">IIIHB", 3500 if self.slow else 2400, 4800, 2600, 300, 0))
        elif t == P.TEST_IMU:
            self._rsp(t, op, 5)
            if self.imu:
                self._rsp(t, op, 0, struct.pack(">BBII", 1, 0x74, 10003, 10000500))
            else:
                self._rsp(t, op, 4, struct.pack(">BBII", 0, 0, 0, 0))
        elif t == P.TEST_SOAK and op == 0:
            secs = struct.unpack(">H", arg[:2])[0]
            self._rsp(t, op, 5)
            self.soak_end = time.monotonic() + secs
            self.soak_secs = secs
            self.echo = 0
        elif t == P.TEST_SOAK and op == 1:
            self.echo += 1
            self._rsp(t, 1, 0, bytes(arg))
            if time.monotonic() >= self.soak_end:
                self._rsp(t, 0, 0, struct.pack(">9I", self.soak_secs * 950, 0, 0, self.echo, self.soak_secs * 1000,
                                               0x20000320, 0x200000A0, 0x200002C0, 0) + bytes(28))   # H-28: sıçrama yok
        elif t == P.TEST_RESET and op == 0:
            ff = self.fault_file.ljust(24, b"\0")
            self._rsp(t, op, 0, struct.pack(">BBBIIHIIII24s", self.valid, self.flags, self.prev_reason, self.boot_count,
                                            self.streak, 0 if self.dwt_dead else 120, self.cfsr, 0, 0, 0, ff))
        elif t == P.TEST_RESET:
            self._rsp(t, op, 0)
            if op == 2:
                self._reboot(0x10, 1)
            else:
                reason = {1: 1, 3: 6, 4: 5}[op]
                self.pending = (time.monotonic() + 2.0, 0x20, reason)
        else:
            self._rsp(t, op, 2)

    def write(self, b):
        if self.silent:
            return len(b)
        if self.pending and time.monotonic() >= self.pending[0]:
            self._reboot(self.pending[1], self.pending[2])
        for f in self.reader.feed(b):
            if f.type == P.MSG_HELLO:
                if self.pending and self.pending[2] != 1:
                    continue                # fatal / HardFault sonrası kart cevap vermez
                self.hello += 1
                self._hello_rsp()
            elif f.type == P.MSG_TEST_REQ and f.session == self.session:
                self._test(f.payload[0], f.payload[1], f.payload[2:])
        return len(b)

    @property
    def in_waiting(self):
        with self.cv:
            return len(self.out)

    def read(self, n):
        with self.cv:
            if not self.out:
                self.cv.wait(0.02)
            d = bytes(self.out[:n])
            del self.out[:n]
            return d

    def close(self):
        self.closed = True


def args(**kw):
    a = argparse.Namespace(test="all", soak_s=1, clock_s=2.0, hello_n=40, no_prompt=True)   # 2 s: %0,1 = 2 ms gecikme payı (0,3 s kararsızdı)
    for k, v in kw.items():
        setattr(a, k, v)
    return a


def main():
    tmp = tempfile.mkdtemp(prefix="bringup_test_")

    # 01
    R = B.run(FakeBoard(), args(), os.path.join(tmp, "ok"))
    fails = [i["name"] for i in R.items if i["pass"] is False]
    assert not fails, fails
    assert not R.failed()
    assert sum(1 for i in R.items if i["pass"]) >= 40
    assert os.path.getsize(os.path.join(tmp, "ok", "raw.jsonl")) > 0
    assert os.path.exists(os.path.join(tmp, "ok", "summary.json"))

    # 02
    R = B.run(FakeBoard(sdram_errors=3, slow_dma2d=True, imu=False), args(test="HW-03,HW-05,HW-06"), os.path.join(tmp, "bad"))
    failed = {i["name"] for i in R.items if i["pass"] is False}
    assert "HW-03 SDRAM 0 hata" in failed
    assert "HW-05 FILL < 3 ms" in failed
    assert "HW-06 IMU başlatma" in failed and "HW-06 WHO_AM_I" in failed
    assert "HW-05 COPY < 6 ms" not in failed
    assert R.failed()

    # 03
    t = time.monotonic()
    R = B.run(FakeBoard(silent=True), args(), os.path.join(tmp, "silent"))
    assert R.failed() and R.items[0]["name"] == "HELLO"
    assert time.monotonic() - t < 5.0

    # 04: VCP yazmayı kabul etmiyor (H-25): betik beklemede kalmaz, "VCP yazma" FAIL olur
    class SerialTimeoutException(Exception):
        pass

    class StalledBoard(FakeBoard):
        def write(self, b):
            raise SerialTimeoutException("Write timeout")

    t = time.monotonic()
    R = B.run(StalledBoard(), args(), os.path.join(tmp, "stalled"))
    assert R.failed() and R.items[-1]["name"] == "VCP yazma", R.items
    assert time.monotonic() - t < 5.0

    # 05
    R = B.run(FakeBoard(fresh=True), args(test="HW-08"), os.path.join(tmp, "fresh"))
    rec = [i for i in R.items if i["name"] == "HW-08 kayıt geçerli"]
    assert rec and rec[0]["pass"] is True, rec
    fb = FakeBoard(fresh=True)
    fb.flags = 0x10                         # SFT: enerji kesilmedi, kayıt yine de geçersiz
    R = B.run(fb, args(test="HW-08"), os.path.join(tmp, "lost"))
    rec = [i for i in R.items if i["name"] == "HW-08 kayıt geçerli"]
    assert rec and rec[0]["pass"] is False, rec

    # 06
    R = B.run(FakeBoard(dwt_dead=True), args(test="HW-05,HW-08"), os.path.join(tmp, "dwt"))
    failed = {i["name"] for i in R.items if i["pass"] is False}
    assert failed == {"HW-05 süreler ölçüldü (DWT)", "HW-08 ilk besleme süresi 0-1360 ms"}, failed

    print("PASS bringup_script (HT-PY-02)")


if __name__ == "__main__":
    main()
