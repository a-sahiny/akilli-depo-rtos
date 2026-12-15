# 08 · Seri Protokol Sözleşmesi (iç protokol sürüm 1, şifreli zarf sürüm 2)

Şartname slayt 6'daki çerçeve yapısı uygulanır. Bu belge PC simülatörü, Python test aracı ve firmware için **tek** sözleşmedir. Gün 2 incelemesinden sonra dondurulur (şartname slayt 17); değişiklik `VERSION` artırır.

## 1. Fiziksel katman

| Alan | Değer |
|---|---|
| Hat | ST-LINK/V2-1 VCP (USB CDC) ↔ USART1 (PA9 TX / PB7 RX) |
| Baud | 1 000 000 (varsayılan), 230 400 (şartname başlangıç profili, `APP_UART_BAUD`) |
| Biçim | 8N1, akış kontrolü yok |
| Teorik tavan | 100 000 B/s @ 1 Mbaud; 23 040 B/s @ 230 400 |

## 2. Çerçeve

```
 0      1      2        3      4        5..6       7..8     9 .. 9+LEN-1     9+LEN .. 10+LEN
+------+------+--------+------+--------+----------+--------+----------------+----------------+
| 0xA5 | 0x5A | VER=01 | TYPE | LEN    | SESSION  | SEQ    | PAYLOAD        | CRC16          |
+------+------+--------+------+--------+----------+--------+----------------+----------------+
  SYNC (2)     1        1      1        2 (BE)     2 (BE)   0..117           2 (BE)
```

| Alan | Boyut | Açıklama |
|---|---|---|
| SYNC | 2 B | `0xA5 0x5A`. Yükte de geçebilir; senkron kaybında parser bir bayt kaydırıp yeniden arar |
| VER | 1 B | `0x01` |
| TYPE | 1 B | Mesaj tipi (bölüm 4). `0x01..0x7F` PC→Kart, `0x81..0xFF` Kart→PC |
| LEN | 1 B | Yük uzunluğu, **0..117**. Kopyalamadan önce kontrol edilir |
| SESSION | 2 B BE | Kartın açılışta RNG ile ürettiği oturum (0 değil). PC→Kart'ta yalnız `HELLO` 0 taşıyabilir |
| SEQ | 2 B BE | Yön başına artan sıra. PC→Kart güvenilir komutlarda tekrar algılama anahtarı |
| PAYLOAD | LEN B | Çok baytlı alanlar **büyük endian** |
| CRC16 | 2 B BE | CRC-16/CCITT-FALSE: poly `0x1021`, init `0xFFFF`, yansıma yok, xorout `0x0000`. Kapsam: **VER'den PAYLOAD sonuna** (SYNC hariç) |

Toplam çerçeve = 11 + LEN ≤ **128 B** (şartname üst sınırı).

### 2.1 CRC test vektörleri (host testi `HT-CRC`)

| Girdi | CRC |
|---|---|
| ASCII `123456789` | `0x29B1` |
| boş | `0xFFFF` |
| `01 01 03 00 00 00 00` (HELLO yük 3 B olmadan başlık) | `0xE2DD` |
| `00` (tek bayt) | `0xE1F0` |
| ASCII `A` | `0xB915` |

Değerler Python standart kütüphanesiyle (`binascii.crc_hqx(v, 0xFFFF)`) ve bit bit ayrı bir hesapla üretildi; C testi (`tests/host/crc16_test.c`) aynılarını geçiyor. `pc/protocol.py` yazılınca aynı tabloyu geçmek zorunda.

C (`crc16.c`, tablo tabanlı) ve Python (`pc/protocol.py`) aynı vektörleri geçmeden protokol testlerine başlanmaz.

### 2.2 Şifreli zarf (sürüm 2, K-27, 06.12.2026)

Ürün firmware'inde PC ile kart arasındaki **her** çerçeve şifreli ve doğrulanmış gider. Yukarıdaki sürüm 1 çerçevesi "iç
protokol" olarak kalır: zarf açılınca parser'a sürüm 1 görünümüyle verilir (`ls_board_open`, `App/Src/link_sec.c`), bölüm
3..6'daki bütün kurallar aynen geçerlidir. Bring-up firmware'i (`APP_PROFILE_BRINGUP`) şifresizdir, sürüm 1 konuşur.
Animasyonlu anlatım: `19_Algoritmalar/A22_sifreli/A22_sifreli_baglanti.html`.

```
 0      1      2       3      4      5..6      7..8    9..12     13 .. 13+LEN-1   +12          +2
+------+------+-------+------+------+---------+-------+---------+----------------+------------+-------+
| 0xA5 | 0x5A | VER=2 | TYPE | LEN  | SESSION | SEQ   | CTR     | ŞİFRELİ YÜK    | ETİKET     | CRC16 |
+------+------+-------+------+------+---------+-------+---------+----------------+------------+-------+
  SYNC (2)     1       1      1      2 (BE)    2 (BE)  4 (BE)    0..101           12           2 (BE)
```

| Alan | Açıklama |
|---|---|
| VER | `0x02`. Alıcı başlık boyunu VER'e göre seçer: 1 → 9 B, 2 → 13 B. Bilinmeyen sürüm (3 ve üstü) iç protokolde `PR_DROP_VER` (cevapsız atılır) |
| LEN | Şifreli yükün boyu = düz yükün boyu (GCM boyu değiştirmez), **0..101**. Toplam = 13 + LEN + 12 + 2 ≤ **128 B** |
| CTR | Yön başına sayaç, her mühürde 1 artar (ilk çerçeve 1). Alıcı son kabul ettiğinden büyük olmayanı **tekrar** sayar ve atar |
| ETİKET | AES-128-GCM doğrulama etiketinin ilk 12 baytı |
| CRC16 | VER'den ETİKET sonuna. CRC gürültüyü yakalar (atılır, `crc_err`); etiket kasıtlı değişikliği yakalar (`auth_fail`) |

**Şifreleme:** AES-128-GCM, oturum anahtarı `K_s` ile. IV (12 B) = yön baytı (`'P'` 0x50 PC→kart, `'K'` 0x4B kart→PC) ‖ 7 sıfır
bayt ‖ CTR (BE). Yön baytı iki yönün aynı anahtarla aynı IV'yi kullanmasını önler; CTR yönde tekrar etmez, oturum anahtarı her
el sıkışmada yenilenir: aynı (anahtar, IV) çifti hiç iki kez kullanılmaz. AAD (doğrulanan ama şifrelenmeyen) = VER..CTR (11 B):
başlığın tek biti değişse etiket tutmaz.

**El sıkışma** (oturum anahtarı yokken; uzun dönem anahtar `K`, 16 B, `tools/link_key.txt` → `tools/gen_link_key.py` →
`App/Inc/link_key.h`, `pc/link_key.py`, `tools/html/19_algo/common/link_key.js`):

| Adım | Çerçeve | İçerik |
|---|---|---|
| 1 | PC → kart HELLO (VER 2, CTR 0) | Düz gövde `'P' 1 0` + `N_pc` (8 B rastgele). Etiket: GMAC (boş şifreli metin), anahtar `K`, IV = `'H'` ‖ `N_pc` ‖ 000, AAD = başlık ‖ gövde. Kart doğrular; tutmazsa cevap vermez (`auth_fail`) |
| 2 | Kart | `N_kart` (8 B, `board_random`: donanım RNG çevre birimi; HAL hata dönerse DWT çevrim sayacından türetilir, zayıf yedek) üretir. `K_s = AES-ECB(K, N_pc ‖ N_kart)`. Alan ucu hemen `K_s`'e geçer |
| 3 | Kart → PC HELLO_RSP (VER 2, CTR 0) | Düz gövde `N_kart` + 28 B bilgi (4.2). Etiket: GMAC, anahtar `K`, IV = `'R'` ‖ `N_kart` ‖ 000, AAD = başlık ‖ `N_pc` ‖ gövde. `N_pc` AAD'de olduğu için başka bir HELLO'nun cevabı reddedilir. Kartın gönderen ucu bu çerçeveyle `K_s`'e geçer (posta kutusu `ls_mb`, tek gönderen tx_task) |
| 4 | PC | HELLO_RSP'yi doğrular, aynı `K_s`'i hesaplar, iki ucunu (gönderen, alan) `K_s`'e geçirir; sayaçlar 0'dan başlar |

**Reddedilenler** (her biri ayrı sayaç; HEALTH B `ls_*`, PC'de `b.ls.rx`): etiket tutmadı `auth_fail`; CTR eski `replay`;
oturum anahtarı yok `nokey`; şifresiz sürüm 1 çerçeve `plain` (ürün firmware'i iç protokole şifresiz komut almaz). Reddedilen
çerçeveye cevap yoktur (NACK da yok: saldırgana bilgi verilmez).

**Yenileme:** PC 2 s hiç doğrulanmış çerçeve görmezse (kart HEALTH'i 5 Hz gönderir) HELLO'yu yeniler; cevap gelmezse 300 ms'de
bir tekrar eder (her seferinde yeni `N_pc`). Bu sürede robotlar bağlantı STOP'uyla durur ve PC şifreli çerçeve göndermez (kartın
alan ucu yeni anahtara geçmiş olabilir). HELLO_RSP'deki oturum öncekiyle **aynıysa** yalnız bağlantı kesilmiştir: bekleyen
komutlar ve GRANT aynası korunur, PC'nin durdurduğu robotlar bırakılır. **Farklıysa** kart yeniden başlamıştır: bekleyen
komutlar ve GRANT aynası silinir, PC'nin STOP kuşağı kayıtları da sıfırlanır (13.12.2026, H-121; 4.2 kural 4), kart açılış
senkronu ister (SYNC_REQ BOOT), HELLO_RSP'deki reset bayrakları ve önceki neden gösterilir (`tools/html/19_algo/common/pcbrain.js`).

**Bellek ve süre:** mbedTLS'ten yalnız AES, GCM, cipher, platform alındı (`App/Vendor/mbedtls/README.md`, yapılandırma
`App/Inc/mbedtls/config.h`); dinamik bellek yerine sabit havuz (`ls_calloc` / `ls_free`, 4 blok × 296 B). Kartta ölçülen
(HIL-01..14, tick kancalı firmware, 06.12.2026): mühürleme ~260 µs, en çok 596 µs (tx önceliği 2: araya giren task'lar süreye girer; önceki 13 koşuda 479 µs); açma en çok 213 µs (parser önceliği 4; önce 216 µs) (HEALTH B `ls_seal_max`, `ls_open_max`).

**Boy sınırının sonuçları:** iç protokol LEN ≤ 117'ye izin verse de zarf 101 taşır. Bu yüzden: TRACE en çok 7 kayıt (1 + 7 × 14 =
99), LAT en çok 24 örnek (2 + 24 × 4 = 98), TASKS 5 + 8 × 12 = 101, WORLD_SYNC parçaları en çok 101 B (PC iş kayıtlarını 16'şar
böler), HEALTH A 64, HEALTH B 54 (11.12.2026'ya kadar 50, H-114), SENSOR 20 (şifreli çerçeve 47 B), SCENE_R 86, SCENE_S ≤ 67.

Test vektörleri: `tests/host/crypto_test.c` (NIST GCM test vektörleri TC2/TC3/TC4, el sıkışma, yanlış anahtar, değiştirilmiş
çerçeve, tekrar, havuz), C, JS ve Python uçlarının aynı anahtar ve nonce'la bayt bayt aynı çerçeve ürettiği HT-CR-06.

### 2.4 Hat maskesi (A1, 10.12.2026)

Sürüm 2 zarfında başlık açık okunuyordu (SYNC, VER, TYPE, LEN, SESSION, SEQ, CTR): hattı dinleyen biri mesaj tiplerini ve
sıklıklarını görebiliyordu. Artık çerçevenin **ilk 16 baytı, SYNC dahil**, bir maske bloğuyla XOR'lanır; hatta sabit bir
`A5 5A` yoktur.

- Maske bloğu = anahtar altında 16 sıfır baytın GCM anahtar akışı; IV = yön baytı (`'P'` / `'K'`) ‖ `'M'` (0x4D) ‖ 6 sıfır ‖ `n`.
  Çerçeve IV'sinin ikinci baytı 0 olduğundan maske akışı şifreleme akışıyla çakışmaz.
- Oturum çerçevesi: oturum anahtarı `K_s`, `n = CTR & 63`. El sıkışma (HELLO, HELLO_RSP): uzun dönem anahtar `K`, `n = SEQ & 7`.
- Alıcı 8 + 64 = 72 maske adayını anahtar değişince bir kez kurar (`ls_rx_mask`). Çerçeve ayrıştırıcı (`App/Src/frame.c`)
  her baytı adayların maskeli SYNC'iyle karşılaştırır; tutan adayla ilk 16 baytı açar, CTR ya da SEQ adayın `n`'iyle uyuşmuyorsa
  ya da CRC tutmazsa geri sarıp hattaki baytları yeniden besler (aynı senkronu tutan başka aday varsa önce aynı konumda o denenir,
  H-110, aşağıda). Kayıp ne kadar uzun olsa da sonraki çerçeve bulunur; tekrar
  edilen çerçeveyi yine sayaç denetimi reddeder. Maskesiz sürüm 2 çerçeve `plain` sayılır ve atılır.
- **Aynı konumda birden çok aday (H-110, 11.12.2026).** Senkron yalnız 2 bayt olduğundan iki adayın maskeli SYNC'i aynı çıkabilir;
  72 adayda bir oturumda bu olasılık ~%3,8'dir. Önceden alıcı o konumda senkronu tutan **ilk** adayı seçiyor, başlık uymazsa bir
  bayt ilerliyordu: aynı konumdaki ikinci aday hiç denenmiyor, onun sayaç sınıfındaki (`CTR & 63`) her çerçeve kayboluyordu.
  Host testinde bulunan çift 22-40'ta sınıf 32 gölgeleniyordu. Kartta FI-17 (11.12 gece, eski firmware: 10.12 derlemesi) kartın alıcısında aday
  48-51'in çakıştığı oturumu buldu: 160 CONFIG'in 158'i cevaplandı, kaybolan sınıf 43'tü (51 − 8); aynı turda düzeltilmiş Python
  alıcısı aday 17-54'ün çakıştığı oturumda kartın 2 639 çerçevesini kayıpsız açtı. Artık maskeli çerçeve başlıkta (VER, LEN, CTR / SEQ uyumu) ya da CRC'de kalırsa
  **aynı konumda** senkronu tutan sıradaki yorum denenir: dizin sırasıyla sonraki aday, en sonda maskesiz `A5 5A`. Yalnız hiçbiri
  tutmazsa bir bayt ilerlenir. Yanlış adayla açılan başlık rastlantıyla geçip CRC'de kalabilir; bu yüzden CRC hatası, sırada aday
  varken hemen sayılmaz, bekletilir: zincir sağlam çerçeveyle biterse silinir (hata yanlış adayındı), bitmezse **bir kez** sayılır,
  hattaki gerçek bozulma görünmez olmaz. `mask_miss` her başarısız aday denemesinde bir artar. Döngü sınırlıdır: her hata ya en az
  bir bayt ilerletir ya da aynı konumda daha büyük dizinli adaya geçer (bir konumda en çok 72 aday + maskesiz yorum). C
  (`frame.c`), JS (`tools/html/17_01_crc16_frame/fr_core.js`) ve Python (`pc/protocol.py` `FrameReader`) aynı sırayı izler.
- **PC'de bir okuma parçasında anahtar değişimi (H-111, 11.12.2026).** Seri porttan tek okumada gelen parça birden çok çerçeve
  taşıyabilir. HELLO_RSP'den sonra iki uç yeni oturum anahtarına geçer; aynı parçada HELLO_RSP'nin arkasından gelen çerçeveler
  yeni anahtarın maskesiyle maskelidir. Python bağlantısı (`tests/hil/bringup.py` `Link`) bütün parçayı tek maskeyle çözüyordu;
  bu çerçeveler eski adaylarla aranıp atılıyordu (kartta WD-04'ün `SYNC_REQ(BOOT)`'u böyle kayboluyordu). Artık `Link._consume`
  parçayı `FrameReader.push` ile ekler, çerçeveleri `FrameReader.pop` ile **tek tek** alır ve her `pop`'tan önce maske adaylarını
  günceller (`pc/linksec.py` `End.rx_mask` adayları yalnız anahtar değişince yeniden kurar). Eski `FrameReader.feed` (bütün parça tek maskeyle)
  arayüzü korundu.
- Uygulama `App/Src/link_sec.c` (`ls_rx_mask`, `ls_seal_frame`), `App/Src/frame.c`; JS eşi `linksec.js`, Python `pc/linksec.py`.
  Host testi HT-CR-08 (hatta `A5 5A` yok, araya çöp ve bozuk çerçeve girince sonraki bulunur, maskeyi bilmeden yapılan değişiklik
  etikette yakalanır), HT-CR-03 (maskesiz ret), HT-CR-04 (yanlış anahtarlı HELLO hatta bulunmaz). H-110 için HT-CR-10 (gerçek
  anahtar türetmesiyle adayları çakışan oturum aranır; 64 sınıfın her birinden 2, toplam 128 çerçeve araya çöp girerek 7'şer bayt
  parçalarla verilir: C, JS ve Python'da 128 / 128, düzeltmeden önce 126 / 128), HT-CR-11 (yanlış aday başlığı geçip CRC'de kalır,
  sıradaki aday çerçeveyi bulur, CRC hatası 0), HT-CR-12 (doğru adayın çerçevesi hatta bozulur, sırada çakışan aday var: tek CRC
  hatası); H-111 için HT-PY-05 (`bringup.Link` sahte portla: HELLO_RSP ve aynı parçada yeni anahtarlı 3 çerçeve, SEQ 1, 2, 3, 4
  gelir; düzeltmeden önce yalnız SEQ 1). Kart testi FI-17 (`tests/hil/product_fi.py`) iki yönde de çakışan oturum zorlar; yeni
  firmware'le (11.12.2026 gece, ikinci kart turu, `results/tur_1012c/fi`) **geçti**: kartın alıcısında çakışan aday 39-48
  (15 el sıkışma denemesinde bulundu), 160 CONFIG'in 160'ı cevaplandı; PC'nin alıcısında aday 31-35 (84 deneme), kartın 2 025
  çerçevesi kayıpsız açıldı; kartta `ls_auth_fail` ve `ls_replay` 0, READY sürdü. Eski firmware'le (10.12 derlemesi) kalmıştı
  (158 / 160, yukarıda).

### 2.5 Anahtar yükleme (A2, 10.12.2026)

PC arayüzünden kartın uzun dönem anahtarı değiştirilebilir (sağ üstte "Anahtar (AES-128)", "Anahtarı yükle").

| Adım | Ne olur |
|---|---|
| 1 | PC `KEY_SET` (0x0C, LEN 16, yeni anahtar) gönderir; çerçeve açık oturumun anahtarıyla şifreli ve maskelidir |
| 2 | Kart bağlantı katmanında açar (`ls_board_key`; host testi HT-CR-09), anahtarı yedek SRAM'e yazar (`key_store_save`: `KEY1` imzası + anahtar + CRC, 24 B, 256. bayttan; reset kaydının üstüne binmez), el sıkışma maskelerini yeni anahtarla kurar, `ACK` (`info` 1) gönderir. Oturum dışı `NACK STALE_SESSION`, yanlış boy `NACK BAD_LEN` |
| 3 | PC ACK'i alınca yeni anahtara geçer ve HELLO'yu yeniler; yeni oturum anahtarı yeni uzun dönem anahtardan türer |

Kart açılışta yedek SRAM'deki kaydı okur (`key_store_load`): imza ve CRC tutarsa o anahtar, tutmazsa derlenmiş anahtar
(`App/Inc/link_key.h`) geçerlidir. Kayıt reset ve watchdog'dan sağ çıkar; enerji kesilince silinir, kart derlenmiş anahtara
döner. PC bu yüzden HELLO'su cevapsız kalınca derlenmiş anahtarı da dener. Arayüz anahtarı tarayıcıda (`localStorage`) saklar.
CubeMX ve bağlayıcı betiği değişmedi: yedek SRAM'e `boot_capture`'ın açtığı saat ve yazma izniyle erişilir.

## 3. Güvenilirlik kuralları

| Kural | Uygulama |
|---|---|
| Oturum | Kart açılışta yeni `SESSION` üretir. PC `HELLO` ile öğrenir. Yanlış oturumlu PC çerçevesi işlenmez → `NACK STALE_SESSION` (reset sonrası eski izinler uygulanmaz) |
| Güvenilir PC komutları | `WORLD_SYNC, EVENT, RELEASE, JOB, STOP_REQ, RESUME_REQ, CONFIG, INJECT, MAINT_CLEAR, KEY_SET, MOVE, GOTO`: kart her biri için tam bir `ACK` ya da `NACK` gönderir. PC 150 ms içinde cevap almazsa **aynı SEQ ve aynı yükle** en çok 3 kez tekrar gönderir. İki istisna (13.12.2026): kart tam senkron isteyince (SYNC_REQ BOOT, LINK ya da RECOVERY) cevabı gelmemiş giriş olayları (ENTER_LANE, ENTER_NODE, ENTER_SAFETY) ve RELEASE'ler tekrarlanmaz, düşer (H-115, 4.2 kural 15); 3 denemede cevapsız kalan EVENT ya da RELEASE atılınca PC susar, kart SAFE'e geçip tam senkron ister (H-118, 4.2 kural 17). Kesinti başına tek sessizlik (13.12.2026 akşam, H-123): ilk tükenen olayda o an tükenmiş bütün EVENT / RELEASE'ler birlikte kayıp sayılır; PC bir kez 1,2 s susar ve 5 s (`awaitUntil`, `RELINK_AWAIT_MS`) içinde yeni olay kaybı yeni sessizlik kurmaz; tam senkron isteği (BOOT, LINK, RECOVERY) ya da oturum değişimi bu bekleyişi sıfırlar; kart da 300 ms'den uzun sessizse kayıt "kart da sessiz (yeniden başlıyor olabilir)" yazar (SIL-29) |
| Tekrar algılama | Kart son 32 güvenilir komutun `(SEQ, CRC16(yük), sonuç)` kaydını tutar. Aynı SEQ + aynı parmak izi → önceki cevap yeniden gönderilir, **ikinci yan etki yok**. Aynı SEQ + farklı parmak izi → `NACK SEQ_CONFLICT` |
| İş kimliği | `JOB.job_id` PC'de tekildir; kart aynı `job_id`'yi ikinci kez kuyruğa almaz (`ACK DUPLICATE`) |
| Robot olay sırası | `EVENT`/`RELEASE` robot başına `event_seq` taşır; eski ya da aynı `event_seq` uygulanmaz. Tam senkronda (BOOT, LINK, RECOVERY) kart her robotun olay sırasını ve GRANT kuşağını unutur; senkrondan sonraki ilk olay yeni başlangıçtır, GRANT kuşağı 1'den başlar (4.2 kural 15) |
| ACK anlamı | `ACK` = **uygulandı** (ctrl durumu değiştirdi). `NACK` = **uygulanmadı** + neden. Uzun iş (WORLD_SYNC) için parça ACK'i "alındı/saklandı", tamamlanma ayrı olaydır (HEALTH modu READY + TRACE `SYNC_DONE`) |
| GRANT/STOP teslimi | Kart, robot SENSOR'ünde `grant_gen_seen` / `stop_gen_seen` beklenen değere gelene kadar GRANT'ı 200 ms, STOP'u 100 ms aralıkla yeniden gönderir (idempotent: aynı `gen`). GRANT (ilki de tekrarı da) yalnız kart READY'deyken gider; STOP bu kısıtın dışındadır, SAFE'e geçişte de gider (13.12.2026, H-117; 4.2 kural 14) |
| SENSOR | Güvenilir değil, ACK yok; 10 / 50 / 100 Hz (A3, varsayılan 50; HELLO_RSP'deki hız 1 Mbaud'dan düşükse en çok 50 Hz), eskisi yenisiyle geçersizleşir. `sensor_q` doluysa robotun en yeni örneği robot başına bir bekleyen yuvaya yazılır, aynı robotun eskisi geçersizleşir (A19; HEALTH A `sensor_drop` sayar): konum kaybolmaz |
| DIAG | Güvenilir değil, ACK yok; 10 Hz (A5). Kart konumdan sonra işler (A19): `diag_q` doluysa DIAG atılır (HEALTH B `diag_q_drop`), 100 ms sonra yenisi gelir |
| Şifreli bağlantı | Ürün firmware'inde bütün çerçeveler sürüm 2 zarfında (2.2). Doğrulanamayan, tekrar edilen ve şifresiz çerçeve cevapsız atılır ve sayılır. PC 2 s doğrulanmış çerçeve görmezse HELLO'yu yeniler; oturum değiştiyse kart yeniden başlamıştır |
| Bağlantı canlılığı | Kart → PC: HEALTH 5 Hz. Kart: PC'den 500 ms çerçeve yoksa bağlantı kaybı → SAFE; neden kalkıp 200 ms kararlı olunca **her SAFE dönüşü tam senkron ister** (LINK). S12 (10.12.2026): önceden SAFE 500 ms'den kısaysa kart senkronsuz READY'ye dönüp eski GRANT'ları sürdürüyordu; kısa kesintide kaybolan bir olay iki tarafın dünyasını ayırabilirdi. PC (06.12.2026, H-96): yeni GRANT gelmeyen robot yalnız izinli kaynaklarında ilerler; kartın çıktısının kaybolduğunu iki yoldan anlar: şifreli sayaçta boşluk (arada mühürlenmiş çerçeve gelmedi) ya da 2 s doğrulanmış çerçeve yok. İkisinde de robotları durdurur ve 1,2 s hiç göndermez; kart SAFE'e geçer, dönüşte tam senkron ister, kaybolan ROUTE / GRANT / STOP dünyayla birlikte yeniden kurulur. 2 s sessizlikte ayrıca HELLO yenilenir (oturum değiştiyse kart yeniden başlamıştır). PC alıcısının yarım çerçeve süresi 250 ms (kartınki 20 ms). Üçüncü yol (H-103): taze PC ilk HELLO_RSP'de kartı READY görürse (başka bir PC'nin dünyası) yine 1,2 s susar, kart tam senkron ister (4.2 kural 12). Dördüncü yol (13.12.2026, H-118): PC'nin bir EVENT ya da RELEASE'i 3 denemede karta ulaşmazsa PC yine robotları durdurup 1,2 s susar (4.2 kural 17). SAFE süresince kart EVENT ve RELEASE'e `NACK NOT_READY` verir (13.12.2026, H-118; 4.2 kural 14). Kesinti ve takılma deneylerinin kart sonuçları 4.2 kurallarının altındaki "Doğrulama" paragrafında |

## 4. Mesaj kataloğu

### 4.1 PC → Kart

| Tip | Ad | LEN | Güvenilir | Yük (BE) |
|---|---|---|---|---|
| 0x01 | HELLO | 3 | Hayır (cevap HELLO_RSP) | `client(1)='P'`, `proto_ver(1)=1`, `flags(1)`. Ürün firmware'inde zarfın içinde düz gider, arkasından `N_pc(8)` ve uzun dönem anahtarla etiket (2.2) |
| 0x02 | WORLD_SYNC | 4+N | Evet | `sync_id(1)`, `part(1)`, `parts(1)`, `kind(1)`, kayıtlar (4.1.1) |
| 0x03 | SENSOR | 12 | Hayır | `robot(1)` 1..8, `robot_seq(2)`, `loc_kind(1)` 0=kutu/yuva 1=araç şeridi/dar geçit 2=güvenlik şeridi, `loc_id(1)` kaynak kimliği (`04_Mimari` 2.1, 0..62), `progress(1)` 0..250 (şerit boyunca, gidiş yönünde ‰×0,25), `toward(1)` şeridin vardığı kavşak (yön), `state(1)`, `grant_gen_seen(1)`, `stop_gen_seen(1)`, `speed_pct(1)`, `flags(1)` b0 yüklü, b1 önü kapalı, b2 yerel fail-safe. Kart `flags`'i yalnız ekran aynasına koyar (karar vermez); PC b0'ı LOADED'dan UNLOADED'a kadar 1 gönderir (06.12.2026'ya kadar hep 0 gidiyordu, LCD taşınan kutuyu çizmiyordu, H-78) |
| 0x04 | EVENT | 8 | Evet | `robot(1)`, `event_seq(2)`, `kind(1)`, `a(1)`, `b(1)`, `c(2)` (4.1.2) |
| 0x05 | RELEASE | 4 | Evet | `robot(1)`, `event_seq(2)`, `res_id(1)` kaynak kimliği 0..62 (kutu, yuva, şerit, güvenlik şeridi, dar geçit) |
| 0x03 | SENSOR (konumlu) | 20 | Hayır | A4 (10.12.2026): ilk 12 B yukarıdaki gibi, ardından ölçülen konum `x_cm(2)`, `y_cm(2)` (depo koordinatı, cm), `heading_deg(2)` 0..359, `speed_cmps(2)`. Kart iki boyu da kabul eder (12 ya da 20; arası `BAD_LEN`); PC 20 B gönderir. Ölçülen alanlar ekran ve iz içindir; kararlar ayrık konumdan (kaynak, ilerleme) verilir |
| 0x06 | JOB | 5 ya da 8 | Evet | `job_id(2)`, `pickup(1)` düğüm (0 veya 8), `drop(1)` düğüm (4 veya 12), `prio(1)` 0 normal 1 acil. 8 B (A9, 10.12.2026): ardından `pin(1)` işi alacak robot (0 kart seçer; 1..6 filodaki taşıyıcı, değilse `BAD_ARG`), `due_s(2)` son süre saniye (0 yok). Kart sabit robotu bekler, son süresi yakın işi öne alır (`dispatch_terms`). A17 açlık SAFE'inde `NACK BUSY` |
| 0x07 | STOP_REQ | 2 | Evet | `target(1)` robot 1..8 ya da `0xFF` hepsi, `reason(1)` |
| 0x08 | RESUME_REQ | 1 | Evet | `target(1)` |
| 0x09 | CONFIG | 11..12 | Evet | `seed(4)`, `speed_cmps(2)`, `map_ver(1)`, `quake_full_mg(2)` (M7 ivmesi), `deadlock_prevent(1)`, `flags(1)` b0 `resolve_off`: kartın kilitlenme çözümü kapalı (yalnız deney ve test, K-24; ürün varsayılanı 0), isteğe bağlı `fleet(1)` (K-25): bit k → taşıyıcı k+1 çalışsın (1) / çalışmasın (0); yoksa seçim değişmez. Seçimden çıkan yüksüz robotun işi sıraya döner, robot parka gider; yüklü robot yüküyle parka gider, yeniden seçilince önce teslim eder; kurtarıcılar seçilmez. Kart TRACE `CONFIG_FLEET` yazar |
| 0x0A | INJECT | 5 | Evet | `kind(1)`, `arg(2)`, `dur_ms(2)` (4.1.3). Yalnız `APP_FAULT_INJECT=1` derlemesinde kabul; aksi halde `NACK BAD_STATE` |
| 0x0B | MAINT_CLEAR | 2 | Evet | `magic(2)=0x4D43` |
| 0x0C | KEY_SET | 16 | Evet | Ürün firmware'i (A2): yeni uzun dönem anahtar (16 B). Bağlantı katmanı işler, ctrl'e gitmez (2.5). Bring-up derlemesinde 0x0C TEST_REQ'tir |
| 0x0D | DIAG | 4 | Hayır | Ürün firmware'i (A5): `robot(1)`, `faults(1)` b0 MOTOR b1 SENSOR b2 OTOPILOT b3 ILETISIM b4 BATARYA (0 sağlam), `vmax_cmps(2)` robotun en yüksek hızı. Arızalı taşıyıcıya kart STOP (neden 6 ROBOT_FAULT) gönderir, işini boştaki en uygun robota verir; yolu kapatıyorsa YR parka taşır (A7). Arıza bitince STOP kalkar, GRANT'lar yeniden gönderilir. `vmax` iş atamasında varış süresi tahminine girer (A8) |
| 0x0E | MOVE | 2 | Evet | Ürün firmware'i (A10, DEVRET): `from(1)`, `to(1)` 0 kart seçer, 1..6 belirli robot, `0xFE` from'dan kesin hızlı boştaki robot. Yüksüz iş yeni robota geçer. Yüklü işte eski robot en yakın boş parka gider, işin yükleme noktası o parkın kavşağı olur ve yeni robot yükü orada alır (TE_HANDOVER). Uygulanamazsa `NACK BAD_STATE` |
| 0x0F | GOTO | 2 | Evet | Ürün firmware'i (A9, GIT): `robot(1)` boştaki taşıyıcı, `node(1)` 0..20. Kart ROUTE (`purpose` 11 GOTO) gönderir, robot orada bekler ve iş alabilir; birinin yolunu kesiyorsa (kilitlenme bekleme tablosunda BUSY sahibi) parka gider. Robot boşta değilse `NACK BAD_STATE` |
| 0x0D / 0x0E / 0x0F | DEMO_SCENE_R / DEMO_SCENE_S / DEMO_PANEL | 86 / 3+2N / 23+n | Hayır | **Yalnız bring-up derlemesi** (ürün firmware'inde bu tipler DIAG, MOVE, GOTO'dur), ekran demosu (`10_Ekran` 8): yükler 4.2.3 SCENE_R ve SCENE_S düzeninde, panel eki `seq(2) session(2) t_ds(4) jobs_pending(1) jobs_done(2) deadlocks(2) q_level[3] q_cap[3] q_hwm[3] ticker_len(1) ticker(n≤60, UTF-8)`. Üçü aynı `seq` ile gelince sahne yayımlanır. Oturum kartın oturumu olmalı; ekran modülü yoksa yok sayılır |
| 0x0C | TEST_REQ | 2..117 | Hayır (cevap TEST_RSP) | **Yalnız bring-up derlemesi** (`APP_PROFILE_BRINGUP`, `docs/18_Bringup` 5): `test(1)`, `op(1)`, argümanlar. Oturum kartın oturumu olmalı. Ürün derlemesi `NACK UNKNOWN_TYPE` verir. **Uygulandı (A-21, 05.12.2026):** `test` 10 SEIS: `op` 0 CAL (IMU kalibrasyonu; cevap STARTED, IMU yoksa NO_DEVICE), 1 A_FULL ölçümü (STARTED; deprem ya da ölçüm sürüyorsa BUSY; IMU yoksa NO_DEVICE), 2 IMU sayaçları (17 × u32 + `imu_ok`, `who_am_i`: blok, nokta, DRDY zaman aşımı, SPI hata, FIFO eşitleme, kayma, blok süresi en büyük/son, QUAKE gönderilen/düşen, A_FULL meşgul, CAL tamam/vazgeçti, duraklatma sayısı ve en uzun süresi, yeniden başlatma, stack boşluğu), 3 eşik tablosu parçası (`arg` 0..2 → `part(1)`, `full_mg(2)`, `n(1)`, n × float32 bitleri); CAL ve A_FULL sonucu SEIS / QUAKE ile gelir. `test` 11 TASKS: `op` 0 → her task için `stack boşluğu (u32, word)` + `stack boyu (u16, word)` sırasıyla supervisor, link, tx, worker, imu, display (yoksa 0xFFFFFFFF), sonra `heap_free(4)`, `heap_min(4)` |

#### 4.1.1 WORLD_SYNC kayıt türleri (`kind`)

| kind | Kayıt | Boyut | En çok / parça |
|---|---|---|---|
| 1 ROBOTS | `robot(1) loc_kind(1) loc_id(1) progress(1) toward(1) state(1) job_id(2) loaded(1)` | 9 B | 8 (72 B) |
| 2 OBSTACLES | `obs_id(1) edge(1) kind(1)` 0=malzeme 1=hasar `rack(1) pos(1)` (yol boyunca a ucundan, 0..255) | 5 B | 8 (40 B) |
| 3 JOBS | `job_id(2) pickup(1) drop(1) prio(1) state(1)` 0=bekliyor 1=yolda-yüklü | 6 B | 18 (108 B) |
| 4 END | `robots(1) obstacles(1) jobs(1)` toplamları (tutarlılık) | 3 B | 1 |

Gönderim sırası: ROBOTS → OBSTACLES → JOBS (gerekirse çok parça) → END. Kart toplam 2000 ms bütçe içinde END almazsa SYNC'i yeniden başlatır.

OBSTACLES yalnız kartın kimlik verdiği engelleri taşır (LINK / RECOVERY / denetim senkronunda kart engel listesini korur, kimlikler tutar). Kart yeniden başladıysa (`SYNC_REQ` BOOT) liste boş gider; PC fiziğindeki engeller kart READY'ye dönünce (`SPEED`, neden ≠ 3) `OBSTACLE_SEEN` ile yeniden bildirilir ve yeni kimlik alır. Nedeni: senkronla gelen bilinmeyen engeli `reconcile` kenarda işaretler, ama `quake_ctrl` o kenarı "zaten engelli" sayıp YR görevine almaz (H-67). END'in `obstacles` alanı OBSTACLES kayıt sayısıdır (PC 06.12.2026'ya kadar 0 yazıyordu: kart `SP_END_MISMATCH` ile senkronu tekrar tekrar başlattı, SIL-08'in ilk koşusunda bulundu).

Kart SAFE ya da SYNC'teyken düşen kutunun önerisi `NACK NOT_READY` alır; o engelin kart kimliği yoktur, bu yüzden senkronun OBSTACLES parçasına girmez. PC engeli fiziğinde tutar ve kart READY'ye dönünce (`SPEED`, neden ≠ 3) `OBSTACLE_SEEN` ile yeniden bildirir (13.12.2026, H-120; 4.2 kural 18).

Bilinen açık nokta (kayıt numarası yok, düzeltilmedi): kartın deprem engel listesi ve YR görev tablosu (`QcState`, `App/Src/quake_ctrl.c`) tam senkronda PC'nin listesiyle uzlaştırılmaz: kartta PC'nin artık bilmediği bir engel kalabilir (hayalet engel riski).

#### 4.1.2 EVENT türleri

| kind | Ad | a | b | c |
|---|---|---|---|---|
| 1 | ENTER_LANE | şerit / dar geçit / yuva kaynağı | çıkılan kutu | grant_gen |
| 2 | ENTER_NODE | kutu ya da yuva | çıkılan şerit kaynağı | grant_gen |
| 3 | LOADED | kutu | - | job_id |
| 4 | UNLOADED | kutu | - | job_id |
| 5 | OBSTACLE_SEEN | yol (e) | tür (0 malzeme, 1 hasar) \| raf << 4 | konum 0..255 (alt bayt, yol boyunca a ucundan); kimliği kart verir, ACK `info`'da döner |
| 6 | OBSTACLE_CLEARED | yol | tür | obs_id (alt bayt) |
| 7 | RESTOCKED | raf (1..4) | - | - |
| 8 | BLOCKED_AHEAD | yol | engel uzaklığı (px) | obs_id |
| 9 | ROBOT_FAULT | kod | - | - |
| 10 | ENTER_SAFETY | yol (e) | yön (0 a→b, 1 b→a) | grant_gen |
| 11 | RESCUE_LIFTED | kurtarılan robot (1..6) | - | - |
| 12 | RESCUE_DROPPED | kurtarılan robot (1..6) | - | - |

`robot = 0`: tesis sensörü (raf yük sensörü / kamera). Bir robota bağlı olmayan dünya olayları (`OBSTACLE_SEEN` düşme, hasar) bu kimlikle gelir; `event_seq` sayacı robot 0 için ayrı tutulur. Operatörün elle kaldırdığı engel de `OBSTACLE_CLEARED(robot = 0)` olarak gelir (STALL sonrası, `07_Algoritmalar` A-15); kart engeli YR'nin kaldırdığı gibi siler ama malzemeyi YR kutusuna eklemez.

**Ürün kartında deprem olayları (06.12.2026, PC deprem fiziği 2. aşama; `App/Src/ctrl_core.c` `on_event`, H-66..H-71).**

- `OBSTACLE_SEEN`: engelin kimliğini kart verir (`quake_ctrl` sırası 1..255) ve `ACK APPLIED`'ın `info` alanında döndürür; `info` 0 ise engel reddedildi (liste dolu ya da o yolda zaten engel var) ve PC fiziksel engeli geri alır. `NACK NOT_READY` (kart SAFE ya da SYNC'te) ret değildir: kart öneriyi hiç işlememiştir; PC engeli silmez, kimliksiz tutar ve kart READY'ye dönünce yeniden bildirir (13.12.2026, H-120; 4.2 kural 18). `c`'nin üst baytı kullanılmaz. Yol 22 ve üstü, park/üs bağlantısı, tür > 1 ya da raf > 3 → `NACK BAD_ARG` (önceden kart bu değerlerle dizinin dışına yazabiliyordu, H-66).
- `OBSTACLE_CLEARED`: `c` alt baytı kartın verdiği kimlik; `robot` kaldıran YR (7, 8) ya da 0 (operatör).
- `RESTOCKED`: yalnız YR (robot 7, 8) gönderir, aksi `NACK BAD_ARG` (H-66). Kart, YR'nin görevindeki rafın **bütün** malzemelerini kutudan düşer (raf başına tek olay; `a` bilgi içindir). YR'nin görevi bu arada başka bir engel olduysa (geç gelen RESTOCKED) görev silinmez, olay yok sayılır (H-71).
- `BLOCKED_AHEAD`: `robot` 0 olamaz (`BAD_ARG`). Görevli YR kendi engelinin önündeyse bu "YR engele vardı, CLEAR / INSPECT başladı" demektir (`qc_yr_at_obstacle`, görev WORK; önceden kartta hiç bağlı değildi). Koridorda robot "engelin önünde" işaretlenir; ona yol bekleyen bir YR varsa güvenlik şeridine çekilir (kural 8). Dar geçitte kart BACKOFF ROUTE'u gönderir.

**Kurtarma olayları (06.12.2026, K-24; `App/Src/ctrl_core.c` `on_event`).** Yalnız YR (robot 7, 8) gönderir; `a` kurtarılan taşıyıcıdır, aksi `NACK BAD_ARG`.

- `RESCUE_LIFTED`: YR vinç noktasında robotu 4 s'de platformuna aldı. Kart görevi ve fazı denetler (görev WORK, aynı robot değilse `NACK BAD_STATE`), robotun bütün kaynaklarını bırakır, en yakın boş parkı seçer, robota `GRANT {park}` ve YR'ye park kavşağına `ROUTE` (purpose 10) gönderir. Yüksüz iş sıraya döner, yüklü iş robotta kalır.
- `RESCUE_DROPPED`: YR robotu park kavşağında yuva bağlantısına bıraktı (2 s). Kart görevi bitirir; YR sıradaki işe ya da üssüne döner (`ROUTE` RETURN_BASE). Robot aldığı GRANT'la yuvaya girer (`ENTER_LANE` yuva, `ENTER_NODE` park).
- Taşınan robotun SENSOR'ü yok sayılır; PC onu YR'nin üstünde çizer, SENSOR göndermez.

Kaynaktan çıkış her zaman ayrı `RELEASE` ile bildirilir (ENTER olayı yalnız girişi kaydeder). Dar bölge zincirinde her parça sırayla girilir ve bırakılır.

#### 4.1.3 INJECT türleri (test; olay kaydında `src=INJECT` etiketiyle)

| kind | Etki | arg | dur_ms |
|---|---|---|---|
| 1 QUAKE | IMU yerine sentetik M profili (yamuk: süre/3 yükselir, süre/3 tepede, süre/3 iner) | tepe M×10 | süre |
| 2 TX_STALL | tx_task DMA başlatmayı durdurur (hat tıkanması) | - | süre |
| 3 CTRL_HANG | ctrl tur işini yapmaz, yalnız heartbeat atar (sahte heartbeat) | - | süre |
| 4 PARSER_HANG | parser okumayı durdurur | - | süre |
| 5 IMU_OFF | IMU okuması durur (sensör kopması) | - | süre |
| 6 DISPLAY_HANG | display çizimi durur | - | süre |
| 7 RECOVERY_NOACK | hedef task toparlanma isteğine cevap vermez | task no | - |
| 8 CPU_HOG | ctrl turunda kalibre meşgul döngü | µs | süre |
| 9 IRQ_OFF | `__disable_irq()` + sonsuz döngü (neden `REASON_IRQ_OFF`) | - | - |
| 10 HARDFAULT | Geçersiz adrese okuma (BusFault → HardFault yolu) | - | - |
| 11 ASSERT | `configASSERT(0)` → `fatal()` | - | - |

Ürün derlemesinde uygulama (06.12.2026, `App/Src/product.c` `ctrl_hook`, `App/Src/inject.c`): INJECT tekrar algılamadan sonra uygulanır, cevap ACK APPLIED ya da NACK BAD_ARG (süre 0, aralık dışı) / BAD_STATE (`APP_FAULT_INJECT 0`). QUAKE: `arg` tepe M×10 (1..70), `dur_ms` ≥ 1000; M(t) yamuk (`11_IMU_Deprem` 5 ile aynı; 06.12.2026'ya kadar kod üçgen çiziyordu ve L2 süresi belgedekinin yarısıydı, H-74), eşikler `seismic.c` ile aynı (L1 ≥ 3,5, L2 ≥ 5,5, L2→L1 < 4,5, bitiş < 2,5); olaylar ctrl'a ve QUAKE çerçevesiyle (`src` 1) PC'ye; profil sürerken gerçek IMU olayları ctrl'a verilmez. IRQ_OFF / HARDFAULT / ASSERT, ACK gitsin diye 50 ms ertelenir. RECOVERY_NOACK `arg` = sağlık kimliği (0 parser, 1 ctrl, 2 tx, 3 imu, 4 display), açılışa kadar kalıcı. IMU_OFF toparlanmada temizlenmez (kablo kopması gibi, 09_Watchdog 9.4); diğer süreli türleri etkilenen task kendi toparlanmasında temizler.

### 4.2 Kart → PC

| Tip | Ad | Hız | LEN | Yük (BE) |
|---|---|---|---|---|
| 0x81 | HELLO_RSP | istek | 28 (zarfta 8 + 28) | Ürün firmware'inde önce `N_kart(8)`, sonra bilgi (2.2). Bilgi: `fw_name(12)` "akilli-depo\0", `fw_ver(3)`, `board(1)=0x46`, `baud(4)`, `tick_hz(2)`, `map_ver(1)`, `mode(1)`, `reset_flags(1)` (RCC_CSR üst baytı), `prev_reason(1)`, `boot_streak(1)`, `flags(1)` b0 MAINT, b1 `WDG_DEBUG_FREEZE`, b2 `APP_FAULT_INJECT`, b3 `PRIO_LAB` |
| 0x82 | SYNC_REQ | olay | 2 | `reason(1)` 1 BOOT 2 LINK 3 QUAKE 4 VALIDATE_FAIL 5 RECOVERY, `sync_id(1)`. 1, 2, 5 tam senkron (kart SYNC moduna geçer); 3, 4 denetim senkronu (mod değişmez) ve yalnız kart READY'deyken istenir, READY dışında atlanır (13.12.2026, H-116; 4.2 kural 16) |
| 0x83 | GRANT | olay (+tekrar) | 3+K | `robot(1)`, `grant_gen(1)`, `K(1)` 1..6, `res[K]` kaynak kimlikleri, giriş sırasıyla. Normalde {kavşak, çıkış şeridi}; dar bölgede bütün zincir; güvenlik şeridine çekilme {güvenlik şeridi}. Yalnız kart READY'deyken gönderilir (13.12.2026, H-117; 4.2 kural 14) |
| 0x84 | ROUTE | olay | 6+N | `robot(1)`, `route_gen(1)`, `purpose(1)`, `ref(2)` (job_id / obs_id), `N(1)`, `nodes[N]` (N ≤ 24) |
| 0x85 | STOP | olay (+tekrar) | 3 | `target(1)`, `stop_gen(1)`, `reason(1)` 1 OPERATOR 2 LINK 3 SAFE 4 FAULT 5 VALIDATE 6 ROBOT_FAULT (A7: DIAG'da arıza) |
| 0x86 | SPEED | olay | 2 | `limit_pct(1)`, `reason(1)` 0 NORMAL 1 QUAKE_L1 2 QUAKE_L2 3 SAFE. Yalnız kart READY'deyken gönderilir: deprem seviyesi READY'de değişince ve kart READY'ye her geçtiğinde (güncel hız sınırı). PC SAFE dışı nedenli SPEED'i "kart READY'ye döndü" okur (4.2 kural 4); SAFE ya da SYNC'te deprem seviyesi değişirse SPEED gitmez, yalnız iz kaydı (`TE_SPEED`) yazılır (13.12.2026, H-117; 4.2 kural 14) |
| 0x87 | ACK | olay | 6 | `ack_seq(2)`, `msg_type(1)`, `result(1)` 0 APPLIED 1 DUPLICATE 2 STORED (sync parçası), `info(2)` |
| 0x88 | NACK | olay | 4 | `ack_seq(2)`, `msg_type(1)`, `reason(1)` (4.2.1) |
| 0x89 | HEALTH | 5 Hz | ≤ 117 | Sayfa A/B dönüşümlü (4.2.2) |
| 0x8A | SCENE_R | 20 Hz | 86 | Ekran aynası: robotlar, deprem, engeller, raf stoğu, YR kutusu (4.2.3) |
| 0x8F | TEST_RSP | istek | 3..117 | **Yalnız bring-up derlemesi**: `test(1)`, `op(1)`, `status(1)` (0 OK, 1 FAIL, 2 BAD_ARG, 3 BUSY, 4 NO_DEVICE, 5 STARTED), veri (düzenler `docs/18_Bringup` 5). HELLO_RSP `flags.b4` = bring-up derlemesi |
| 0x8E | SCENE_S | 20 Hz | 3+2N | Ekran aynası: boş olmayan kaynaklar (4.2.3); `scene_seq` ile SCENE_R'ye eşlenir |
| 0x8B | QUAKE | olay | 8 | `event(1)` 1 ONSET 2 LEVEL_UP 3 LEVEL_DOWN 4 END 5 FULL_DONE (A_FULL ölçümü bitti, `pga_mg` = yeni A_FULL), `level(1)`, `m10(1)`, `pga_mg(2)`, `dur_ms(2)` (65 535'te doyar), `src(1)` 0 IMU 1 INJECT. Bring-up derlemesinde uygulandı (05.12.2026, `App/Src/seis_msg.c`, HT-SM-01, HT-PY-03) |
| 0x90 | SEIS | 20 Hz | 19 | **Uygulandı (A-21, 05.12.2026, bring-up; HT-SM-02, HT-PY-03, IMU-S0)**: `level(1)`, `m10(1)`, `pga_mg(2)`, `sta_mg(2)`, `lta_mg(2)`, `full_mg(2)`, `full_left(1)` kova, `cal(1)` b0 BUSY b1 DONE b2 FAIL b3 BIAS_READY, `cal_pct(1)`, `cal_left_ds(1)`, `samples(1)` sismograf örnek sayacının düşük baytı, `v[4]` son dört örnek (0..255). tx_task `seismic_mb`'den okur (`11_IMU_Deprem` 2.1) |
| 0x8C | TRACE | kalan bant | 1+14K | `K(1)` ≤ 7 (zarf 101 B; 06.12.2026'ya kadar 8), kayıt: `t_ms(4) seq(2) actor(1) event(1) robot(1) res(1) result(1) arg(3)`. `seq` ilgili PC komutunun SEQ'i (yoksa 0); oturum çerçeve başlığındadır. Kayıt kataloğu `07_Algoritmalar` A-16 |
| 0x8D | LAT | kalan bant | 2+4K | `kind(1)` 1 FRAME_TO_DECISION 2 STOP_PATH 3 RX_TO_PARSE, `K(1)` ≤ 24 (zarf 101 B; önceden 28), örnek µs (4 B). Telemetri turunda (50 ms) en çok bir LAT gider; kart iki halkadan okur (H-114, 11.12.2026): önce karar halkası (1, 2), o boşsa rx→ayrıştırma halkası (3) |
| 0x91 | TASKS | 1 Hz | 5+12N | Task süreleri (K-29, `App/Src/task_stats.c`, `12_Performans` 9): `win_ms(2)` pencere, `heap_free(2)`, `N(1)` ≤ 8; her satır `id(1)` 1 parser 2 ctrl 3 tx 4 imu 5 display 6 supervisor 7 IDLE 8 Tmr Svc, `cpu‰(2)` pencerede CPU payı (FreeRTOS çalışma süresi sayacı, TIM2 1 MHz), `loops(2)` biten tur, `avg_us(2)` ortalama tur süresi (bloklayan çağrıdan dönüşten bir sonrakine), `max_us(2)` en uzun tur, `jit_us(2)` en büyük periyot sapması \|aralık − periyot\|, `miss(1)` kaçan periyot (aralık > 1,5 periyot). Olay güdümlü task'ta (parser, tx'in DMA beklemesi) sapma / kaçan 0; IDLE ve Tmr Svc yalnız CPU payı. Alanlar doyar |

`purpose`: 1 PICKUP, 2 DELIVER, 3 PARK, 4 CLEAR, 5 RESTOCK, 6 INSPECT, 7 RETURN_BASE, 8 DETOUR (yeniden rota), 9 BACKOFF (dar geçitte geri çekilme: robot aynı şeritte yön değiştirir; rotanın ilk düğümü geldiği uçtur), 10 RESCUE (K-24 kurtarma; yalnız YR'ye; `ref` = kurtarılan robot; önce vinç noktasına, robot platforma alınınca park kavşağına; PC kurbanın aynasında hedefi ve konumu bu ROUTE'la günceller), 11 GOTO (A9 GIT: operatörün gönderdiği düğüm; robot orada bekler). Yüklü işin devrinde (A6, A10) yeni robota giden PICKUP ROUTE'unun `ref`'i devredilen iş, hedefi parkın kapısıdır; PC yükü eski robotta tutar, yeni robot kapıda alır. Güvenlik şeridine çekilme ayrı ROUTE değildir: yalnız güvenlik şeridini içeren bir GRANT'tır; PC robotu bulunduğu yerden orta şeride geçirir ve `ENTER_SAFETY` bildirir.

**ROUTE ve hat gecikmesi (06.12.2026, HIL-05 ve gecikmeli SIL ile bulundu).** Kart ile PC olayları farklı sırada görebilir: kart ROUTE'u gönderir, PC o sırada daha önce aldığı bir GRANT'la ilerlemiştir (kartta "ROUTE sonra ENTER", PC'de "ENTER sonra ROUTE"). Üç kural iki tarafın dünyasını aynı tutar:

1. `nodes[0]`, kartın ROUTE'u gönderdiği andaki karar düğümüdür. PC rotayı robotun **bugünkü** karar düğümünden sonrası olarak uygular: `nodes` içinde robotun karar düğümünü arar, ondan sonrakileri alır (geçilen düğümler atlanır). Bulamazsa `nodes[1..]`. BACKOFF bu kuralın dışındadır (robot aynı şeritte döner, karar düğümü `nodes[0]` olur).
2. ROUTE geldiğinde PC'nin henüz kullanmadığı GRANT geçersizdir: o GRANT'ın hâlâ ayrılmış (RESERVED) kaynakları, girilmemiş kuyruk gibi `RELEASE` ile bırakılır. Bırakılmazsa kart o kaynağın kullanılmasını bekler, robotun yeni rotası için GRANT hesaplamaz (kilitlenme sayılmayan sonsuz bekleme).
3. Kart, kabul ettiği bir ENTER'dan sonra robotun rotası karar düğümüne bitişik değilse (robot ROUTE'tan önce verilmiş bir GRANT'la rotanın dışına, ör. park yuvasına girdi) aynı hedefe robotun bugünkü yerinden yeniden plan yapar ve `ROUTE` (`purpose` 8 DETOUR) gönderir; iz kaydı `REPLAN`.

4. **STOP ve devam.** PC, STOP gelen robotu durdurur ve nedenini tutar (`reason`). Operatör STOP'u (1) PC'nin gönderdiği `RESUME_REQ`'in ACK'iyle kalkar (14_PC_Simulator "RESUME ile devam"). SAFE / LINK / VALIDATE STOP'ları (2, 3, 5) kart READY'ye her döndüğünde gönderdiği `SPEED` (geçerli hız sınırı, `reason` ≠ 3 SAFE) ile kalkar. Bu okumanın doğru kalması için kart SPEED'i yalnız READY'de gönderir (13.12.2026, H-117; kural 14). FAULT STOP'u (4) kalkmaz. ROBOT_FAULT STOP'u (6) arıza bitince kartın yeniden gönderdiği GRANT'la kalkar. Aynı kuşağın tekrarı nedeni değiştirmez; RESUME'la kalkmış kuşağın geç gelen tekrarı yok sayılır. Kart RESUME'da durdurulmuş robotun girilmemiş GRANT'ını aynı kuşakla yeniden gönderir. Bunlar olmadan şerit ortasında durdurulan robot sonsuza dek bekliyordu (PC kart modu testi PC-K5, SIL-06 / SIL-07).

   **Kart yeniden başlayınca STOP kuşağı kayıtları sıfırlanır (13.12.2026, H-121).** Kartın STOP kuşağı (`stop_gen`) açılışta 1'den başlar. PC her robot için son gördüğü STOP kuşağını (`seenStop`) ve RESUME'la kaldırdığı kuşağı (`resumedStop`) tutar; HELLO_RSP'deki oturum öncekinden farklıysa (kart yeniden başladı, 2.2 "Yenileme") ikisini sıfırlar (`resumedStop` −1, `seenStop` 0). Önceden eski oturumun kaydı kalıyordu: yeni kartın ilk operatör STOP'u eski kuşak numarasıyla çakışınca "RESUME'dan önce yola çıkmış geç tekrar" sayılıp yok sayılabiliyordu, robot durmuyordu (SIL-28: düzeltmesiz PC R1'in STOP'unu yok saydı, robot yürüdü). LINK ve RECOVERY senkronunda sıfırlanmaz: orada kart aynıdır, STOP sayacı kaldığı yerden sürer. Bu hata değişikliklerden önce de vardı; bağımsız kod incelemesi buldu.

5. PC'nin kural 2 ile bıraktığı GRANT kuşağı (kartın tekrarı yolda olabilir) gelirse yok sayılır. Tam senkron isteğinde bu kayıt (`dropGen`) ve PC'nin gördüğü son GRANT kuşağı (`seenGrant`, SENSOR'ün `grant_gen_seen` alanı) sıfırlanır: kart senkronda GRANT kuşağını 1'den yeniden sayar; eski numaralar kalsa yeni kuşakla karışırdı (aynı numaralı yeni GRANT "bırakılmış kuşak" sayılıp yok sayılabilirdi) (13.12.2026, H-115; kural 15).
6. **Gecikme sınırı.** Kart, robotun SENSOR'ünde görmediği GRANT'ı 200 ms'de bir yeniden gönderir; gidiş-dönüş bu süreyi aşınca tekrarlar ve geri alınmış kararlar yarışır. Doğrulanan: tek yönde 0, 10, 20, 30, 50 ms (SIL-01..09 hepsi geçti). 100 ms'de SIL-03 kaldı, 150 ms'de kural ihlali görüldü: hat gidiş-dönüşü 200 ms'nin altında kalmalı. USB sanal seri port ve Web Serial'da gecikme birkaç ms'dir (HIL ve PC kart modu ölçümleri).
7. **Deprem kaynaklı ROUTE rota çıkmasa da gider** (`purpose` 4..10, `nodes` = yalnız karar düğümü). BACKOFF'ta PC robotu aynı şeritte çevirir (kart dünyasında yön zaten değişti; önceden yolsuz BACKOFF gitmiyordu ve iki taraf robotu ters yönde görüyordu, H-70). DETOUR'da robot rotasızdır: PC ayrılmış ama girilmemiş kaynakları kural 2 ile bırakır, robot durma çizgisinde bekler; bırakmazsa başka robotları ve YR'yi sonsuza dek tutar (B2'de kapana kısılan robot, H-72).
8. **Güvenlik şeridine çekme, kullanılmamış GRANT'ın üstüne verilmez.** Robotun son GRANT'ında girilmemiş kaynak varsa kart çekme GRANT'ı göndermez (robot o GRANT'la ilerliyor olabilir; 50 ms gecikmede PC eski GRANT'la kavşağa girdi, kart ihlal saydı, H-69). İstisna: robot `BLOCKED_AHEAD` bildirdiyse o kaynaklara ulaşamaz; kart önce onları bırakır, sonra `{güvenlik şeridi}` GRANT'ını verir; PC aynası aynı bırakmayı yapar. Kilitlenme çözücü 500 ms sonra yeniden dener.
9. **LOADED'dan sonra robot TO_DROP'tadır.** PC, robotu teslim düğümünde ROUTE'un amacından bağımsız boşaltır (teslim rotası yolsuz kalıp robota sonra DETOUR gelince robot teslimde bekleyip kalıyordu, H-73).
10. **Kartın reddettiği iş PC'nin listesinden çıkar.** `JOB`'a NACK (QUEUE_FULL: iş tablosu 32 dolu; BAD_ARG) gelince PC o işi kendi listesinden siler ve kullanıcıya "alınmadı" gösterir. WORLD_SYNC'in JOBS parçası yalnız kartın kabul ettiği işleri taşır; kartın senkron tamponu 32 iştir (`SYNC_JOB_MAX`). Önceden reddedilen işler listede kalıyordu: yoğun iş akışında deprem yavaşlatınca liste 32'yi aştı, END sayısı tutmadı (NACK BAD_ARG), kart senkronu yeni `sync_id` ile yeniden istedi, PC aynı fazla listeyi gönderdi; sayfada ~230 SYNC_REQ görüldü. Tam senkronda bu kartı SYNC modunda kilitler (H-77, SIL-10 / HIL-10).
11. **Tam senkron SENSOR sırasını sıfırlar.** BOOT / LINK / RECOVERY senkronunda kart her robotun son `robot_seq`'ini unutur; senkrondan sonraki ilk SENSOR yeni başlangıçtır. Yeni açılan PC süreci (sayfa, test betiği) sırayı 0'dan sayar; kart başka bir oturumdan READY kalmışken sayfa RESET'siz bağlandığında bütün SENSOR'ler "eski" sayılıyor, robotlar 400 ms sonra UNKNOWN'a düşüyor, iş atanmıyordu (H-76, HT-RC-10). Denetim senkronu (QUAKE, VALIDATE_FAIL) sırayı korur; 13.12.2026'dan beri yalnız READY'de başlar (H-116, kural 16).
12. **READY'de HELLO dünyayı yenilemez (H-102, 06.12.2026).** Kart READY'de HELLO'yu yalnız anahtar yenilemesi sayar (K-27; test sürücüsü 200 ms'de bir HELLO gönderir). Yeni bir PC süreci (taze sayfa, sekme devri) ilk HELLO_RSP'de `mode` READY görürse kart başka bir PC'nin dünyasıyla çalışıyordur: PC 1,2 s susar (`pcbrain.js` `RELINK_QUIET_MS`), kart 500 ms'de SAFE'e geçer, PC dönünce SYNC_REQ(LINK) ister ve dünya yeni PC'den kurulur. Elle bağlanmada (tıklama) PC zaten 500 ms'den uzun susar; kural betikle ya da otomatik istemciyle 0 ms'lik devir içindir (SIL-18).
13. **İhlalden sonra tam senkron (H-102).** Kural dışı ENTER, değişmez ihlali ya da denetim senkronunda ihlal: kart SAFE + STOP(ALL, SAFE) gönderir ve hemen SYNC_REQ(RECOVERY) ister; PC WORLD_SYNC ile cevaplar, kart READY'ye döner.

    **İzinli kaynak UNCERTAIN olduysa giriş kural dışı değildir (13.12.2026, H-119).** Kart ENTER'ı ancak giren kaynak robotun son GRANT'ındaysa (aynı `grant_gen`, GRANT'ın kaynak listesinde, sahibi aynı robot) kabul eder. Robot 400 ms SENSOR göndermezse kartın inanç modülü (robotun yerini SENSOR'lerden tutan bölüm, `App/Src/belief.c`) onun kaynaklarını UNCERTAIN (belirsiz) yapar; sahibi aynı kalır. Önceden kart yalnız RESERVED (ayrılmış) durumu izinli sayıyordu: sessizlikten sonra izinli ENTER ilk SENSOR'den önce gelirse ihlal sayılıyordu. Artık robotun kendi GRANT'ındaki UNCERTAIN kaynak da izinlidir; başka robotun UNCERTAIN kaynağına giriş yine ihlaldir (`App/Src/world.c` `granted()`, JS ikizi `tools/html/19_algo/common/rsv.js`). Test HT-WO-16 (C, `tests/host/reserve_test.c`; eski `world.c` ile kalıyor) ve JS eşi (`tests/host/test_rs_js.js`). Kartta bu yolun kendisi gözlenmedi; bağımsız inceleme ve kod incelemesi buldu.

14. **SPEED ve GRANT yalnız READY'de; SAFE'te olay işlenmez (13.12.2026, H-117, H-118).**
    - `SPEED` ve `GRANT` yalnız READY'de gönderilir. SAFE ya da SYNC'te deprem seviyesi değişirse kart yalnız kendi deprem durumunu günceller ve iz kaydı yazar; READY'ye geçişte güncel hız sınırını zaten gönderir (kural 4). Önceden SAFE ya da SYNC'teyken de SPEED gidiyordu; PC SAFE dışı nedenli SPEED'i "kart READY'ye döndü" okuyup SAFE STOP'larını (2, 3, 5) kaldırıyordu: robot kartın bir sonraki STOP tekrarına kadar (~100 ms) yürüyebilirdi (SIL-25: düzeltmesiz kart SAFE'teyken PC'deki hız sınırı 0,6 → 0,3 değişti). SAFE'te güvenlik şeridine çekme, deprem sırasında yol verme (YIELD) ve kurtarma (K-24) yolları GRANT da üretebiliyordu; PC GRANT'la da STOP'u kaldırır. READY dışında verilmeyen GRANT `grant_blocked` sayılır ve kart READY'de yeniden dener (gönderim kuyruğu doluymuş gibi). GRANT koruması savunmadır: 29 SIL senaryosunun hiçbirinde, 0 ve 20 ms gecikmede tetiklenmedi (`grant_blocked` 0), **SINANMADI**.
    - Kart SAFE'teyken de EVENT ve RELEASE'e `NACK NOT_READY` verir (SYNC'te zaten JOB, EVENT ve RELEASE'e veriyordu). SAFE'te robotlar STOP'tadır ve SAFE'ten çıkış hep tam senkronladır (bölüm 3 "Bağlantı canlılığı", S12). Kesintide iki tarafın dünyası ayrışır (PC'nin bir olayı kaybolmuş olabilir); önceden SAFE'te gelen olay ayrışmış dünyaya göre işleniyor, ihlal sayılıyordu (SIL-23 20 ms gecikmeyle: robotun düğüme girişi kartta kaybolmuştu, ardından şeride girişi ihlal sayıldı). `NOT_READY` yan etkisizdir: PC o komutu bekleyenlerden siler; robotun yeri senkronun anlık görüntüsüyle karta gider.
15. **Tam senkron isteğinde bekleyen giriş olayları düşer (13.12.2026, H-115).** Kart tam senkronda (SYNC_REQ BOOT, LINK ya da RECOVERY) her robotun GRANT kuşağını (`grant_gen`) ve olay sırasını sıfırlar. PC bu isteği alınca cevabı gelmemiş ENTER_LANE, ENTER_NODE, ENTER_SAFETY olaylarını ve RELEASE'leri bekleyenlerden siler (sayaç `staleDropped`); etkileri (robotun yeri, tuttuğu kaynaklar) senkronun ROBOTS kaydında zaten vardır. `dropGen` ve `seenGrant` da sıfırlanır (kural 5). Öteki bekleyen komutlara dokunulmaz. Önceden PC bu olayları senkrondan sonra aynı SEQ ile yeniden gönderiyordu; kart onları sıfırlanmış GRANT kuşağına göre kural dışı giriş sayıp SAFE + SYNC_REQ(RECOVERY) yapıyordu (kartta kart modu senaryoları SVS-10 "ctrl takılması" ve SVS-11 "parser takılması", iki turda ihlal sayacı 0 → 1). Test SIL-23 (düzeltmesiz ihlal 1 ile kaldı; ön koşul olarak `staleDropped` ≥ 1 ölçülür). Bilinen açık nokta (kayıt numarası yok, düzeltilmedi; önceden de vardı, dar zamanlama): düşen ENTER bir yol açma robotununsa (YR) kartın kurtarma görevi aşaması (`QcTask` GO → WORK, K-24) geride kalabilir, çünkü `QcState` tam senkronda uzlaştırılmaz (4.1.1).
16. **Denetim senkronu yalnız READY'de başlar (13.12.2026, H-116).** Deprem bitişinin (SYNC_REQ QUAKE) ve doğrulama hatasının (VALIDATE_FAIL) denetim senkronu yalnız kart READY'deyken istenir. READY dışında (SYNC ya da SAFE) istenirse atlanır: SYNC_REQ gönderilmez, `audit_skipped` sayılır, izde `TE_SYNC_REQ` kaydı `sync_id` 0 ile kalır. Süren ya da sonra gelecek tam senkron dünyayı PC'den zaten yeniden kurar ve denetimin işini görür. READY'de başlamış ama yarım kalmış denetim (kart bu arada SAFE'e düştü) kapanır; geç gelen parçası `NACK BAD_STATE` alır. Önceden denetim, süren bir tam senkronun (LINK, RECOVERY) yerine geçiyordu (`reconcile_begin` aşamayı siler); denetimin END'i modu READY'ye geçirmediği için kart SYNC modunda kilitli kalıyordu: iş, olay ve GRANT yok, bağlantı politikası yalnız READY'de çalıştığı için çıkış da yok. Düzeltmenin ilk hâlinde yarım denetim kapanmıyordu: kart SAFE'e düşünce 2 s sonra her 10 ms'de zaman aşımı oluyordu (290 zaman aşımı; bağımsız inceleme buldu). Testler SIL-24 (düzeltmesiz kart sonunda SYNC'te, 36 s'den sonra iş 0; ön koşul `audit_skipped` ≥ 1) ve SIL-27 (zaman aşımı ≤ 3; düzeltmesiz 290).
17. **Olay karta ulaşmazsa PC susar (13.12.2026, H-118).** PC'nin bir EVENT ya da RELEASE'i 3 denemede (150 ms arayla) cevapsız kalırsa olay atılır; artık bu, iki dünyanın ayrıştığı sayılır. PC robotları durdurur ve `RELINK_QUIET_MS` (1,2 s, `pcbrain.js`) hiç göndermez; kart 500 ms PC'yi duymayınca SAFE'e geçer, dönüşte SYNC_REQ(LINK) ister ve dünya PC'den yeniden kurulur (H-96'daki sayaç boşluğu yoluyla aynı mantık; bekleyen bayat giriş olayları kural 15 ile düşer). Önceden olay sessizce atılıyordu; sonraki olaylar kartta ihlal sayılıyordu (ör. ENTER_NODE kayboldu, robot şeride girdi). Test SIL-23 `--lat 20` (20 ms gecikme; düzeltmesiz ihlal 1).

    **Kesinti başına tek sessizlik (13.12.2026 akşam, H-123).** Kuralın ilk hâlinde aynı kesintide birden çok EVENT / RELEASE 3 denemede cevapsız kalırsa her biri art arda yeni bir 1,2 s sessizlik kuruyordu (zincir): bu sürede sıradaki komutlar (INJECT, JOB) hiç denenmiyordu; tam senkron yalnız giriş olaylarını (ENTER_*) ve RELEASE'leri düşürdüğü için (kural 15) kalan, tükenmiş öteki olaylar kart READY olduktan sonra fazladan SAFE / senkron getirebiliyordu (kartta SVS-16 tekrarında 41,4 ve 42,6 s'de, 1,2 s arayla iki "karta ulaşmadı" satırı). Artık (`pcbrain.js` `eventLost()`): ilk tükenen olayda o an 3 denemesi tükenmiş bütün EVENT / RELEASE'ler birlikte kayıp sayılıp bekleyenlerden silinir ve PC bir kez susar; `b.ls.awaitUntil` = şimdi + `RELINK_AWAIT_MS` (5 000 ms: 1,2 s sessizlik + kartın SAFE'e geçmesi + LINK senkronu için pay). Bu süre içinde olay kaybı yeni sessizlik kurmaz: gelecek senkronun anlık görüntüsü hepsini kapsar. Tam senkron isteği (SYNC_REQ BOOT, LINK ya da RECOVERY; denetim senkronları 3 QUAKE ve 4 VALIDATE_FAIL sayılmaz) ya da oturum değişimi (kart yeniden başladı) `awaitUntil`'i sıfırlar; süre senkronsuz dolarsa PC yeniden susabilir. Karttan 300 ms'den uzun süredir doğrulanmış çerçeve gelmemişse kayıt "olay N cevapsız, kart da sessiz (yeniden başlıyor olabilir)" yazar; eskiden her durumda yanıltıcı biçimde "kartın dünyası ayrıldı" yazıyordu. Test SIL-29 (4 robot yürürken PC'nin karta yazdıkları 12,0–13,5 s kaybolur, `txMute`): düzeltmesiz olay kaybı sessizliği 3, kart SAFE 2, senkron 3 ile kaldı; düzeltmeli 0 ve 20 ms gecikmede geçti (sessizlik 1, SAFE 1, senkron 2, ihlal 0). Kartta düzeltmeli sayfayla SVS-12 + SVS-16 üç kez: aynı kesintide 2 olay cevapsız, tek sessizlik, yeni oturum temiz (13_Test_Plani 4f.2). Bilinen sınır (düzeltilmedi): sayfa ~800 ms'den uzun donup sonra yetişirken bekleyen bir olay ACK'i işlenmeden 3 denemeyi tüketebilir; bir gereksiz sessizlik olur, ama kart o sırada zaten SAFE'tedir (500 ms), etkisi senkronun ~1,2 s gecikmesidir (geç gelen ACK'in yok sayılması önceden de vardı).

18. **Kart READY değilken engel önerisi silinmez (13.12.2026, H-120).** Kart SAFE ya da SYNC'teyken gelen `OBSTACLE_SEEN` `NACK NOT_READY` alır (kural 14). Önceden sayfa bunu kesin ret sayıp fiziksel engeli siliyordu ("Kart engeli reddetti"; kartta ikinci turdaki SVS-03'te 6 kez). Artık PC'nin geri çağrısı NACK kodunun adını da alır: `NOT_READY`'de kutu yerinde ve kimliksiz kalır, kart READY'ye dönünce (`SPEED`, neden ≠ 3) yeniden bildirilir (`quake_phys.js` `q.reannounceMissing`); yine `NOT_READY` alırsa bir sonraki READY beklenir. Kesin ret (`ACK` `info` 0) ve cevapsız kalma (3 deneme) eskisi gibi engeli siler; cevapsız kalmada kart öneriyi almış olabilir, ayrıca OBSTACLE_SEEN bir EVENT olduğu için kural 17 de işler. Test SIL-26 (eski `quake_phys.js` ile kalıyor: kutu silindi, YR kaldıramadı).

Doğrulama: `tests/host/test_sil.js --lat N` (SIL-01..29; `--lat N` tek yönde N ms hat gecikmesi ekler; `make` her seferinde 0 ve 20 ms koşar), HIL-01..14 + HIL-21, HIL-22 (SIL-15..20 kartta koşulmaz ya da başka kimlikle), PC-K1..K6, PC-S1..S8.

Kural 13 (ek), 14..18 ve kural 4'ün STOP kuşağı eki için (13.12.2026): SIL-23..28 (`tests/host/sil_scen.js`; `test_sil.js`'e `txMute` penceresi eklendi: o süre boyunca PC'den karta giden çerçeveler atılır, PC kartı duymaya devam eder; senaryonun PASS satırı READY dışında engellenen GRANT sayısını ve atlanan denetim senkronu sayısını da yazar), HT-WO-16 (`tests/host/reserve_test.c` ve `tests/host/test_rs_js.js`); kural 17'nin H-123 eki için (13.12.2026 akşam) SIL-29. Host testleri: `ALL HOST TESTS PASS`, 134 PASS satırı (her SIL senaryosu 0 ve 20 ms gecikmeyle iki satır basar: SIL-01..29 → 58 satır; önce yazılan "126" yanlış sayılmıştı, sayım 13_Test_Plani bölüm 3 sonunda); 29 SIL senaryosu 0 ve 20 ms gecikmede geçiyor.

Kartta yeni firmware'le (13.12.2026, `tests/hil/baglanti_kesinti.py`: ürün çalışırken bağlantıyı bozan olayları tek tek dener) hepsi **geçti**: ürün çalışırken `STM32_Programmer_CLI` ile 3 SWD okuması (SWD: kartın hata ayıklama hattı; okuma başına ~90 ms) hiç SAFE ya da senkron üretmedi; PC sayfasının 600 ms takılması 3 kez: her biri tasarım gereği 1 SAFE + 1 senkron (kart 500 ms PC'yi duymayınca SAFE), ihlal 0; deprem sırasında 3 farklı anda takılma: her biri SAFE 1, senkron 2, ihlal 0; deprem sırasında 1,5 s bağlantı kopması: SAFE 1, senkron 2, READY'ye dönüş 1,2 s. 300 ms'lik takılma etkisizdir (bu ölçüm düzeltmeden önceki firmware'le). Önceki kart turunda her senaryodan önce SWD okuması yapılıyordu ve bozulmaların nedeni sanılmıştı; bu deney ve SWD'siz üçüncü tur (aynı senaryolar kaldı) bunu çürüttü: asıl nedenler kesintiden sonraki hatalardı (H-115..H-121; her biri SIL ya da host testinde eski kodla kalıp yeniyle geçti; H-119 ve H-121 kod incelemesinde bulundu, kartta gözlenmedi).

Kart modu sayfasının (`pc/pc_kart_modu.html`) 16 senaryosu, her biri ayrı SystemView kaydıyla (`tests/hil/sysview_senaryo.py`, SVS-01..16): yeni firmware'den önce ilk turda 16 / 16, ikinci turda 12 / 16 (SVS-02, 03, 10, 11 kaldı), üçüncü turda 12 / 16 (SVS-10 ve SVS-11 ihlal; SVS-02 ve SVS-16 SystemView kaydında bayt kaybı yüzünden: kayıt yolunun sorunu: USB–UART adaptörünün alma tamponu (son turda `CE_OVERRUN` ile kanıtlandı), protokolün değil; H-122, izleniyor). Yeni firmware'le (H-115..H-121 düzeltmeli, 13.12.2026 akşam) **geçti**: SystemView derlemesiyle 16 / 16; SVS-10 ve SVS-11 iki kez daha koşuldu, üç koşuda 3 / 3 (her koşuda tasarım gereği 1 SAFE + 1 senkron, ihlal 0); kayıtlarda bilinmeyen paket 0 ve taşma 0; ama iki kayıtta Windows seri hata bayrağı kalktı (SVS-03 `CE_FRAME`, SVS-06 `CE_OVERRUN`): orada birkaç bayt fark edilmeden düşmüş ya da bozulmuş olabilir. Ürün derlemesiyle (SystemView kaydı olmadan) 16 / 16, ihlal 0. Bu turdaki iki farkın (SVS-12'de fazla SAFE, SVS-16'da kartın yeniden başlamasının ~22 s geç görülmesi) incelemesi PC'de H-123'ü buldu (kural 17 eki); fazla SAFE önceden de vardı (13_Test_Plani 4f.2). Son tur (H-123 düzeltmeli sayfa): SystemView derlemesiyle 13 / 16 (`results/sysview_senaryo_1312e`; SVS-05, SVS-13, SVS-15 yalnız SystemView kayıt ölçütünden kaldı: adaptörün alma tamponu taştı, `CE_OVERRUN`, H-122; ürün ölçütleri 16 / 16, ihlal 0; kesintilerde PC tek sessizlik); ürün derlemesiyle 16 / 16 (`results/urun_senaryo_1312b`; ihlal 0; kesintilerde PC tek sessizlik).

#### 4.2.1 NACK nedenleri

| Kod | Ad | Kim üretir |
|---|---|---|
| 1 | BAD_LEN | parser (tipe göre beklenen LEN tutmuyor) |
| 2 | UNKNOWN_TYPE | parser |
| 3 | STALE_SESSION | parser |
| 4 | SEQ_CONFLICT | ctrl (aynı SEQ, farklı içerik) |
| 5 | BUSY | parser (`cmd_q` dolu; PC tekrar dener); ctrl (A17: CPU açlığı SAFE'inde JOB) |
| 6 | BAD_STATE | ctrl (ör. MAINT/FAULT modunda JOB, INJECT kapalı) |
| 7 | BAD_ARG | ctrl (geçersiz düğüm, robot, aralık dışı) |
| 8 | NOT_READY | ctrl: SYNC'te JOB, EVENT, RELEASE; SAFE'te EVENT, RELEASE (13.12.2026'dan beri, H-118; 4.2 kural 14). Yan etkisizdir: PC komutu bekleyenlerden siler; `OBSTACLE_SEEN` ise silinmez, kart READY'ye dönünce yeniden bildirilir (H-120, 4.2 kural 18) |
| 9 | QUEUE_FULL | ctrl (iş kuyruğu 32 dolu) |

#### 4.2.2 HEALTH sayfaları

Sayfa A (sistem, LEN 64): `page(1)=1`, `mode(1)`, `overlay(1)` b0 L1 b1 L2 b2 imu_lost b3 display_lost b4 link_degraded b5 STALL (engel varken 30 s ilerleme yok; operatör çağrısı, bir sonraki ilerlemede silinir), `sup_state(1)`, `uptime_ms(4)`, `feeds(4)`, `m10(1)`, `imu_state(1)`, `fps(1)`, `rx_bytes(4)`, `crc_err(2)`, `frame_err(2)`, `rx_drops(2)`, `rx_errors(2)`, `sensor_drop(2)`, `cmd_full(2)`, `tx_full(2)`, `tx_timeouts(2)`, `jobs_pending(1)`, `jobs_done(2)`, `grants(2)`, `replans(2)`, `deadlocks(2)`, `invariant_viol(2)`, `unknown_robots(1)`, `obstacles(1)`, `trace_lost(2)`, `heap_min(2)`, `boot_streak(1)`, `prev_reason(1)`, `sync_count(1)`, `recoveries(1)`, `degraded(1)` (b0 imu b1 display), `boot_to_first_feed_ms(2)`, `stalls(1)`, `violations(2)` (kural dışı giriş, A-07), `safe_entries(1)`, `quarantines(1)` (son dördü 06.12.2026'ya kadar rezerveydi; 8 bit alanlar 255'te, 16 bit alanlar 65 535'te doyar). Uygulama `App/Src/telemetry.c` (`health_a_encode`), host testi HT-TM-05; Python çözücü `pc/protocol.py` `parse_health`. `mode` kablodaki mod kodudur: 0 BOOT, 1 SYNC, 3 READY, 4 SAFE, 5 MAINT, 6 FAULT (ekranın `dg_modes` sırası; 2 VALIDATE ayrı mod olarak kullanılmaz).

Sayfa B (kaynak, LEN 54; 11.12.2026'ya kadar 50, 10.12.2026'ya kadar 40): `page(1)=2`, 6 task için stack HWM word (6×2; sıra parser, ctrl, tx, imu, display, supervisor), kuyruk yüksek su seviyeleri: `rx_stream_max(2)`, `rx_ts_max(1)`, `cmd_q_max(1)`, `sensor_q_max(1)`, `tx_ctrl_max(1)`, en büyük gecikmeler µs: `frame_to_decision_max(4)`, `stop_path_max(4)`, `imu_block_max(2)`, `display_frame_max(2)`, `ctrl_turn_max(2)`, şifreli bağlantı (K-27, bayt 33..39): `ls_seal_max_us(2)`, `ls_open_max_us(2)`, `ls_auth_fail(1)`, `ls_replay(1)`, `ls_plain(1)` (8 bit sayaçlar 255'te doyar), kuyruk panosu (S16, bayt 40..49): anlık doluluk `cmd_q(1)`, `sensor_q(1)`, `diag_q(1)`, `tx_ctrl_q(1)`, `diag_q_drop(2)`, iz ve gecikme halkası kilitlerinin sınırlı beklemede alınamadığı sayı `trace_lock_to(2)`, `lat_lock_to(2)` (A18; 16 bit doyar), gecikme ölçümü (H-114, 11.12.2026, bayt 50..53): `lat_lost(2)` karar halkasında (çerçeve→karar ve STOP yolu örnekleri) tx almadan ezilen örnek, 0 olmalı; `lat_rx_lost(2)` rx→ayrıştırma halkasında ezilen örnek (tanı amaçlı; kartta 50 Hz SENSOR'de de görüldü: 11.12.2026 turunda 16 HIL senaryosunun 12'sinde 0'dan büyük, en çok 2 861, HIL-09; 6 robotlu AT-01'de 56 967; aynı turda `lat_lost` her testte 0); ikisi de 16 bitte (65 535) doyar. Host testi HT-TM-06, HT-TM-08 (ofset 50 / 52, 90 000 → 0xFFFF doyma); Python `parse_health` (50 B'lık eski sayfayı da okur, iki alan o zaman yoktur), HIL `pageB` (`lat_lost`, `lat_rx_lost`; eski sayfada `null`), kart modu sayfası (kuyruk panosu).

#### 4.2.3 SCENE_R ve SCENE_S (ekran aynası)

Şerit modeliyle kaynak sayısı 63'e çıktı; hepsi bir çerçeveye (yük ≤ 117 B) sığmaz. Ayna iki çerçeveyle beslenir. İkisi de 20 Hz'tir ve aynı `scene_seq`'i taşır. PC ikisini eşleyince çizer; biri kaybolursa önceki eşi kullanır ve `scene_pair_miss` sayar.

SCENE_R (0x8A, LEN 86; 06.12.2026'ya kadar 83, 3. aşamada raf stoğu ve YR kutusu eklendi):

| Ofset | Alan | Boyut |
|---|---|---|
| 0 | `scene_seq` | 2 |
| 2 | `mode` | 1 |
| 3 | `quake` (b0..1 seviye, b2 sarsıntı aktif, b3 kaynak INJECT) | 1 |
| 4 | `m10` (M×10) | 1 |
| 5 | `shake_px` (ekran titreşim genliği 0..6) | 1 |
| 6 | `seis_seq` | 2 |
| 8 | `seis_val` (sismograf örneği, 0..255 log ölçek) | 1 |
| 9 | 8 robot × 6 B: `loc(1)` kaynak kimliği, `progress(1)`, `toward(1)`, `state(1)`, `job_low(1)`, `flags(1)` b0 yüklü (robotun SENSOR'ünden) b1 bekliyor b2 UNKNOWN b3 durdu b4 güvenlik şeridinde b5 filoda yok (K-22: robot 5, 6; çizilmez) b6 kurtarıcının platformunda taşınıyor (K-24; haritada ayrı çizilmez) b7 seçimden çıkmış (K-25; durum 23 PASIF). `state` kodları `10_Ekran` (`tools/layout.json` `states`; 20 RESCUE, 21 TOW, 22 CARRIED dahil). `progress`: şeritte 0..250 gidiş yönünde; park / üs yuvasında yuva bağlantısı boyunca kavşaktan yuvaya 0..250 (yuvanın içinde 250; PC SENSOR'ü bildirir); kutuda 0. Önceden yuvada 0 gidiyordu, LCD park eden robotu bağlantının başına çiziyordu (H-78) | 48 |
| 57 | `obs_count(1)` + 8 × (`edge(1)`, `kind|rack(1)` b7 hasar b0..2 raf, `pos(1)`). Yalnız kartın engel listesindekiler (`n_obs`): silinen engelin dizide kalan eski kaydı gönderilmez (önceden kaldırılmış engel LCD'de görünmeye devam edebiliyordu, H-75). `pos`: engelin yolun `a` ucundan yeri 0..255; kart PC'nin bildirdiğini tutar (OBSTACLE_SEEN `c` alt baytı, WORLD_SYNC engel kaydının `pos`'u), bilinmiyorsa 128 (orta) | 25 |
| 82 | `overlay(1)` (HEALTH sayfa A ile aynı bitler, STALL dahil) | 1 |
| 83 | `stock12(1)`: RAF1 << 4 \| RAF2, her biri 0..8 = 8 − yoldaki malzeme kutusu (o raftan düşen) − YR kutularında taşınan (o rafın); PC fiziğinin stok kuralı (`16_Deprem_Yol_Acma`) | 1 |
| 84 | `stock34(1)`: RAF3 << 4 \| RAF4 | 1 |
| 85 | `yr_bin(1)`: YR1 kutusundaki malzeme << 4 \| YR2'ninki (0..8) | 1 |

Çözücü (`scene_decode_r`, JS eşi `p7_kart.js`) 83..85'te 8'den büyük yarım baytı ve 86 dışındaki boyu reddeder (HT-SC-01).

SCENE_S (0x8E, LEN 3 + 2N): `scene_seq(2)`, `N(1)`, N × (`res_id(1)`, `st(1)`). `st`: b0..1 durum (1 RESERVED, 2 OCCUPIED, 3 UNCERTAIN), b2..5 sahip robot (1..8), b7 kapalı (L2). Yalnız boş olmayan ya da kapalı kaynaklar gönderilir. Üst sınır: her robot en çok 6 kaynak tutar (dar bölge zinciri) ama aynı anda zincirde en çok bir robot olabilir; 8 robot × 3 + 5 (zincirin fazlası) + 3 (kapalı) = 32 → N ≤ 32, LEN ≤ 67.

PC aynası `seis_seq` boşluklarını sayar ve kayıp örneği tekrar çizmez (eksik gösterir). Bant: 20 Hz × (97 + 78) B ≈ 3,5 KB/s.

## 5. Tipik akışlar

### 5.1 Açılış ve senkron

```
Kart: BOOT (yeni SESSION=0x3C91)
PC  → HELLO(session=0)
Kart→ HELLO_RSP(session=0x3C91, mode=BOOT)          ; mode → SYNC
Kart→ SYNC_REQ(reason=BOOT, sync_id=1)
PC  → WORLD_SYNC(1, part 1/4, ROBOTS) … (2/4 OBSTACLES) (3/4 JOBS) (4/4 END)
Kart→ ACK(STORED) × 3, ACK(APPLIED) son parça        ; VALIDATE → READY
Kart→ ROUTE / GRANT …
```

### 5.2 Bir robotun kavşaktan geçmesi

```
Kart→ ROUTE(R2, gen 5, PICKUP, job 17, [P2, A3, A2, A1, A0])
Kart→ GRANT(R2, ggen 9, K=2, [A3, e2←])               ; yuvadan çıkış: {kavşak A3, çıkış şeridi A3→A2}
PC  → EVENT(R2, ENTER_NODE A3, ggen 9)                 Kart→ ACK
PC  → RELEASE(R2, P2)                                  Kart→ ACK   ; P2 FREE
PC  → EVENT(R2, ENTER_LANE e2←, from A3, ggen 9)       Kart→ ACK
PC  → RELEASE(R2, A3)                                  Kart→ ACK   ; kavşak FREE
     (R2 e2←'nin durma çizgisine ilerler, A2'ye girmeden durur)
Kart→ GRANT(R2, ggen 10, K=2, [A2, e1←]) ...
```

Dar bölgeden geçiş (önleme açık): `GRANT(R1, K=6, [A2, Z1, B2, Z2, C2, e5←])`. PC her parçaya girişi ENTER, çıkışı RELEASE ile sırayla bildirir.

### 5.3 Deprem ve engel

```
Kart (IMU): M 6,1 → QUAKE(ONSET L1) … QUAKE(LEVEL_UP L2, m10=61)
Kart→ SPEED(30 %, QUAKE_L2) ; Z1/B2/Z2 yeni girişe kapalı (SCENE_S b7)
PC (tohumlu model): RAF2 malzeme düşürür → yol e3 (A3–A4), konum 0,56
PC  → EVENT(0, OBSTACLE_SEEN e3, malzeme|RAF2, pos 143)   Kart→ ACK(info = obs 2)
Kart: e3'ün araç şeritleri kapalı ; rotası e3'ten geçen ve henüz girmemiş robotlar → DETOUR (ROUTE + GRANT)
PC  → EVENT(R4, BLOCKED_AHEAD e3, 9 px, obs 2)          ; R4 e3→ şeridinde engelin önünde durdu
Kart: en yakın YR (YR2, BK2) → ROUTE(YR2, CLEAR, obs 2, [B4, A4, A3]) ; yaklaşma şeridi e3← (A4→A3), boş
      (R4 e3→ şeridindedir, YR2'nin yolunda değil: bekler)
      YR2 durma çizgisinde: GRANT(YR2, [A4, e3←]) (engelli şerit görevli YR'ye açık) ; YR2 engelin önünde durur
PC  → EVENT(YR2, OBSTACLE_CLEARED e3, obs 2) → e3 açık ; YR2 e3←'de ileri devam eder, malzeme YR2 kutusunda
Kart: R4 kendiliğinden devam eder (şeridi zaten onda)
Kart→ ROUTE(YR2, RESTOCK, obs 2, [A3]) … EVENT(RESTOCKED raf 2) → ROUTE(YR2, RETURN_BASE, [.., B4, BK2])
Kart (IMU): M < 2,5 süre 2 s → QUAKE(END) → SPEED(100 %) → SYNC_REQ(QUAKE) → denetim senkronu
      (SPEED, GRANT ve denetim senkronu yalnız READY'de; kart o an SAFE ya da SYNC'teyse gitmez, READY'ye dönüşte güncel
       hız gider; kural 14, 16)
```

YR'nin şeridinde engelin önünde bir robot varsa kart önce o robota güvenlik şeridini verir: `GRANT(R4, [e3G])` → PC `ENTER_SAFETY(e3)` → `RELEASE(e3→)`; ardından YR'ye `GRANT(YR, [A3, e3→])`. Robot engele henüz varmadıysa ve girilmemiş GRANT'ı varsa çekme, `BLOCKED_AHEAD` geldiğinde yapılır (kural 8).

Dar geçitte (ör. Z1'de malzeme): YR yalnız dış uçtan (A2) girer; GRANT'ı öbür uç kutusunu (B2) kapsamaz `{A2, Z1}` (YR B2'ye hiç girmez, B2'de duran robot YR'yi bekletmez, H-72). Engelin önünde `BLOCKED_AHEAD(YR)` → kart görevi WORK yapar; 3 s sonra `OBSTACLE_CLEARED` → kart `ROUTE(YR, BACKOFF, [A2])` → YR aynı şeritte döner, A2'ye çıkar (`07_Algoritmalar` A-15, H-68). YR yaklaşma ucuna 5 s ilerleyemezse kart görevi kuyruğa geri koyar, engeli o YR için 10 s erteler (`qc_yr_stuck`, ctrl_tick'te; önceden kartta bağlı değildi).

## 6. Sabit uzunluk tablosu (parser doğrulaması)

Parser `TYPE` için izinli `LEN` aralığını tablodan kontrol eder; tablo dışı → `NACK BAD_LEN`.

| TYPE | LEN min | LEN max |
|---|---|---|
| HELLO | 3 | 3 |
| WORLD_SYNC | 7 | 117 (zarfta en çok 101) |
| SENSOR | 12 | 20 (yalnız 12 ya da 20) |
| EVENT | 8 | 8 |
| RELEASE | 4 | 4 |
| JOB | 5 | 8 (yalnız 5 ya da 8) |
| STOP_REQ | 2 | 2 |
| RESUME_REQ | 1 | 1 |
| CONFIG | 11 | 12 |
| INJECT | 5 | 5 |
| MAINT_CLEAR | 2 | 2 |
| KEY_SET | 16 | 16 |
| DIAG | 4 | 4 |
| MOVE | 2 | 2 |
| GOTO | 2 | 2 |
