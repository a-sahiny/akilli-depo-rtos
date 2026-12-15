"""PC–kart bağlantı anahtarını (K-27, AES-128) üç dile yazar: kart (C), PC sayfası (JS), PC test araçları (Python).

Kullanım (PC'de, PowerShell):
    python tools/gen_link_key.py            # tools/link_key.txt'teki anahtarı üç dosyaya yazar
    python tools/gen_link_key.py --new      # yeni rastgele anahtar üretir (secrets), tools/link_key.txt'e yazar, sonra üç dosya

Anahtar değişirse kartın firmware'i yeniden derlenip yüklenmelidir; PC sayfası ve testler yeni dosyaları kullanır.
Kullanıcı kararı (06.12.2026): anahtar depoda durabilir.
"""
import os
import secrets
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
SRC = os.path.join(ROOT, "tools", "link_key.txt")


def main():
    if "--new" in sys.argv:
        with open(SRC, "w", encoding="utf-8", newline="\n") as f:
            f.write(secrets.token_hex(16).upper() + "\n")
    key = open(SRC, encoding="utf-8").read().strip()
    assert len(key) == 32 and all(c in "0123456789ABCDEFabcdef" for c in key), "link_key.txt: 32 onaltılık hane olmalı"
    b = bytes.fromhex(key)
    c_bytes = ", ".join("0x%02XU" % x for x in b)
    js_bytes = ", ".join("0x%02X" % x for x in b)
    head = "PC–kart bağlantı anahtarı (K-27, AES-128). Üretildi: tools/gen_link_key.py, kaynak tools/link_key.txt. Elle düzenlemeyin."
    with open(os.path.join(ROOT, "App", "Inc", "link_key.h"), "w", encoding="utf-8", newline="\n") as f:
        f.write("/* %s */\n#pragma once\n\n#include <stdint.h>\n\nstatic const uint8_t LINK_KEY[16] = { %s };\n" % (head, c_bytes))
    with open(os.path.join(ROOT, "tools", "html", "19_algo", "common", "link_key.js"), "w", encoding="utf-8", newline="\n") as f:
        f.write("/* %s */\n(function (root) {\n'use strict';\nconst LINK_KEY = [%s];\n"
                "if (typeof module !== 'undefined' && module.exports) module.exports = { LINK_KEY };\nelse root.LINK_KEY = LINK_KEY;\n})(this);\n"
                % (head, js_bytes))
    with open(os.path.join(ROOT, "pc", "link_key.py"), "w", encoding="utf-8", newline="\n") as f:
        f.write('"""%s"""\nLINK_KEY = bytes.fromhex("%s")\n' % (head, key.upper()))
    print("anahtar yazıldı: App/Inc/link_key.h, tools/html/19_algo/common/link_key.js, pc/link_key.py")


if __name__ == "__main__":
    main()
