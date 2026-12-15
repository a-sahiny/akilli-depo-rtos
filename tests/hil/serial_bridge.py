"""Seri köprü (HIL): Node sürücüsü (test_hil.js) ile kart arasında ham bayt taşır. Çerçeve bilmez.
   stdin satırı  "W <hex>"  -> seri hatta yaz
   seri hattan gelen baytlar -> stdout satırı "R <hex>" (geldiği gibi, parça parça)
   stdin kapanınca ya da "Q" satırında çıkar.
Kullanım: python tests/hil/serial_bridge.py --port COM6 [--baud 1000000]"""
import argparse
import sys
import threading

import serial


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", required=True)
    ap.add_argument("--baud", type=int, default=1000000)
    a = ap.parse_args()
    s = serial.Serial(a.port, a.baud, timeout=0.01, write_timeout=2.0)
    s.reset_input_buffer()
    stop = threading.Event()
    out_lock = threading.Lock()

    def rx():
        while not stop.is_set():
            data = s.read(1)
            if not data:
                continue
            n = s.in_waiting
            if n > 0:
                data += s.read(n)
            with out_lock:
                sys.stdout.write("R " + data.hex() + "\n")
                sys.stdout.flush()

    th = threading.Thread(target=rx, daemon=True)
    th.start()
    for line in sys.stdin:
        line = line.strip()
        if line == "Q":
            break
        if line.startswith("W "):
            s.write(bytes.fromhex(line[2:]))
    stop.set()
    th.join(timeout=1.0)
    s.close()


if __name__ == "__main__":
    main()
