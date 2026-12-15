"""Şifreli bağlantı (K-27), Python ucu: App/Src/link_sec.c ve tools/html/19_algo/common/linksec.js ile aynı.

AES-128-GCM, 12 B etiket; sürüm 2 çerçeve (pc/protocol.py encode2 / FrameReader). A1: çerçevenin ilk 16 baytı maske
bloğuyla XOR'lanır (link_sec.c mask_block); alıcı adayları End.rx_mask kurar. A2: End.set_master anahtarı değiştirir. AES'i `cryptography` paketi yapar
(kurulu, indirme yok). HT-CR-06 (tests/host/test_cr_py.py) C'nin ürettiği baytların aynısını üretir.
"""
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

from . import protocol as P

TAG = 12
NONCE = 8
DIR_PC = 0x50       # 'P': PC -> kart
DIR_BOARD = 0x4B    # 'K': kart -> PC
MASK_IV = 0x4D      # 'M'
MASK_HS = 8         # el sıkışma adayı: SEQ & 7
MASK_SESS = 64      # oturum adayı: CTR & 63


def _aad(msg_type, length, session, seq, ctr):
    return bytes([P.VER2, msg_type & 0xFF, length & 0xFF]) + (session & 0xFFFF).to_bytes(2, "big") + \
        (seq & 0xFFFF).to_bytes(2, "big") + (ctr & 0xFFFFFFFF).to_bytes(4, "big")


def _iv(direction, ctr):
    return bytes([direction]) + bytes(7) + (ctr & 0xFFFFFFFF).to_bytes(4, "big")


def _iv_hs(tag, n):
    return bytes([tag]) + bytes(n) + bytes(3)


def gcm_seal(key, iv, aad, pt):
    e = Cipher(algorithms.AES(key), modes.GCM(iv)).encryptor()
    e.authenticate_additional_data(aad)
    ct = e.update(pt) + e.finalize()
    return ct, e.tag[:TAG]


def gcm_open(key, iv, aad, ct, tag):
    """Etiket tutmazsa None."""
    try:
        d = Cipher(algorithms.AES(key), modes.GCM(iv, tag, min_tag_length=TAG)).decryptor()
        d.authenticate_additional_data(aad)
        return d.update(ct) + d.finalize()
    except InvalidTag:
        return None


def mask_block(key, direction, n):
    """Maske bloğu: key altında 16 sıfır baytın GCM anahtar akışı, IV = yön + 'M' + 6 sıfır + n."""
    iv = bytes([direction, MASK_IV]) + bytes(6) + (n & 0xFFFFFFFF).to_bytes(4, "big")
    return gcm_seal(key, iv, b"", bytes(16))[0]


def mask_out(key, direction, n, f):
    m = mask_block(key, direction, n)
    return bytes(b ^ m[i] for i, b in enumerate(f[:16])) + bytes(f[16:])


def session_key(master, npc, nb):
    e = Cipher(algorithms.AES(master), modes.ECB()).encryptor()
    return e.update(bytes(npc) + bytes(nb)) + e.finalize()


class End:
    """Bağlantının bir ucu, bir yön (link_sec.h LsEnd)."""

    def __init__(self, master):
        self.master = bytes(master)
        self.sess = None
        self.ctr = 0
        self.ok = self.auth_fail = self.replay = self.nokey = self.plain = 0
        self.mask_dirty = True

    def rekey(self, ks):
        self.sess = bytes(ks)
        self.ctr = 0
        self.mask_dirty = True

    def set_master(self, master):
        self.master = bytes(master)
        self.mask_dirty = True

    def rx_mask(self, direction, reader):
        """Alıcının maske adayları (reader: P.FrameReader); direction gönderenin yönü. Anahtar değişince bir kez."""
        if not self.mask_dirty:
            return
        reader.mask = [(mask_block(self.master, direction, i), 0xFFFFFFFF, 0, i) for i in range(MASK_HS)]
        if self.sess is not None:
            reader.mask += [(mask_block(self.sess, direction, i), MASK_SESS - 1, i, None) for i in range(MASK_SESS)]
        self.mask_dirty = False

    def seal(self, direction, msg_type, session, seq, pt):
        """Sürüm 2 çerçeve baytları; anahtar yoksa None."""
        if self.sess is None:
            self.nokey += 1
            return None
        ctr = self.ctr + 1
        ct, tag = gcm_seal(self.sess, _iv(direction, ctr), _aad(msg_type, len(pt), session, seq, ctr), bytes(pt))
        self.ctr = ctr
        self.ok += 1
        return mask_out(self.sess, direction, ctr & (MASK_SESS - 1), P.encode2(msg_type, session, seq, ctr, ct, tag))

    def open(self, direction, f):
        """f: P.Frame (sürüm 2). Düz yük ya da None."""
        if f.ver != P.VER2 or not f.masked:
            self.plain += 1
            return None
        if self.sess is None:
            self.nokey += 1
            return None
        if f.ctr <= self.ctr:
            self.replay += 1
            return None
        pt = gcm_open(self.sess, _iv(direction, f.ctr), _aad(f.type, len(f.payload), f.session, f.seq, f.ctr), f.payload, f.tag)
        if pt is None:
            self.auth_fail += 1
            return None
        self.ctr = f.ctr
        self.ok += 1
        return pt

    def _hs_tag(self, iv, aad, extra, body):
        return gcm_seal(self.master, iv, aad + bytes(extra) + bytes(body), b"")[1]

    def hello(self, seq, npc):
        body = b"P\x01\x00" + bytes(npc)
        tag = self._hs_tag(_iv_hs(0x48, npc), _aad(P.MSG_HELLO, len(body), 0, seq, 0), b"", body)
        return mask_out(self.master, DIR_PC, seq & 7, P.encode2(P.MSG_HELLO, 0, seq, 0, body, tag))

    def hello_rsp(self, session, seq, npc, nb, info):
        body = bytes(nb) + bytes(info)
        tag = self._hs_tag(_iv_hs(0x52, nb), _aad(P.MSG_HELLO_RSP, len(body), session, seq, 0), npc, body)
        return mask_out(self.master, DIR_BOARD, seq & 7, P.encode2(P.MSG_HELLO_RSP, session, seq, 0, body, tag))

    def hello_rsp_check(self, f, npc):
        """N_kart ya da None (yanlış anahtar / başka HELLO'nun cevabı)."""
        if f.ver != P.VER2 or not f.masked or f.type != P.MSG_HELLO_RSP or len(f.payload) < NONCE or f.ctr != 0:
            self.auth_fail += 1
            return None
        nb = f.payload[:NONCE]
        want = self._hs_tag(_iv_hs(0x52, nb), _aad(f.type, len(f.payload), f.session, f.seq, 0), npc, f.payload)
        if want != f.tag:
            self.auth_fail += 1
            return None
        return nb
