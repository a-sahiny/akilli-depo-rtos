/* PC–kart bağlantı anahtarı (K-27, AES-128). Üretildi: tools/gen_link_key.py, kaynak tools/link_key.txt. Elle düzenlemeyin. */
(function (root) {
'use strict';
const LINK_KEY = [0xDE, 0x3D, 0x2A, 0x52, 0x30, 0x53, 0xC9, 0xCE, 0xBA, 0x98, 0x10, 0xEC, 0x43, 0xE5, 0xC0, 0x73];
if (typeof module !== 'undefined' && module.exports) module.exports = { LINK_KEY };
else root.LINK_KEY = LINK_KEY;
})(this);
