# Hata matrisi, kabul ve watchdog testleri

Şartnamenin kabul tablosu (slayt 14), hata enjeksiyonu matrisi (slayt 15), watchdog ve öncelik deneyi (slayt 10, 13) testleri:
her satır ön koşul → hata → beklenen davranış → kanıt ve kartta ölçülen sonuç. Geliştirme deposunun test planından
(`docs/13_Test_Plani/TEST_PLANI.md`, bölüm 6, 7, 9, 10) olduğu gibi alındı. Testlerin kendisi `tests/hil` altında
(`test_hil.js --set kabul`, `product_fi.py`), ham kayıtları `olcumler/kart_turu_1112`.

## 6. Kabul testleri (`AT-`, şartname slayt 14)

| Kimlik | Koşul | Kabul hedefi | Ölçüm |
|---|---|---|---|
| AT-01 | 6 robot, robot başına 10 Hz SENSOR, çerçeve ≤ 128 B, 5 dk normal çalışma (1 Mbaud; ek koşu 230 400) | Çift bölge sahipliği = 0, karşılıklı kenar çakışması = 0 | `invariant_viol`, PC tarafı bağımsız çakışma denetçisi |
| AT-02 | Son bayt ISR → STOP kararının TX kuyruğuna girişi, normal yük | Gözlenen max ≤ 50 ms; UART çıkış ve HTML uygulama süreleri ayrıca | LAT STOP_PATH (N, p50, p95, max) + PC |
| AT-03 | Geçerli çerçeve → karar | Gözlenen max ≤ 100 ms; p50/p95/max/N | LAT FRAME_TO_DECISION |
| AT-04 | Dairesel bekleme canlı deneyi: R1 A2→C2, R2 C2→A2 (Z1–B2–Z2), önleme kapalı ve açık | Kapalıyken B2'de karşılaşma, tespit + kurbanın geri çekilmesi (BACKOFF) TRACE'te; açıkken bölge zinciri atomik, dar bölgede bekleme yok | TRACE DEADLOCK / BACKOFF / DETOUR |
| AT-05 | ≥ 20 bekleyen iş + acil iş akışı | Hiçbir iş sonsuza kadar beklemez; en eski normal işin bekleme süresi raporlanır | dispatch kaydı |
| AT-06 | 10 dakika dayanıklılık (deprem dahil, enjeksiyonsuz) | İhlal 0, reset 0, heap sabit, HWM raporu | HEALTH serisi |

**Kartta sonuç (06.12.2026 son tur, `node tests/hil/test_hil.js --set kabul`, `results/kabul`).** AT-04 host'ta (SC-DL) ve kartta HIL-11 ile.

| Kimlik | Sonuç (kartta ölçülen) |
|---|---|
| AT-01 | **Geçti**: 5 dk, 6 robot (R1..R4, YR1, YR2) her biri 10,0 Hz SENSOR, PC'nin en büyük çerçevesi ≤ 128 B; kartta çift sahiplik / kenar çakışması (`invariant_viol`) 0, kural dışı giriş 0, PC'nin bağımsız aynası 0; 41 iş, NACK / cevapsız 0. Bant PC→kart 2 832 B/s, kart→PC 6 776 B/s |
| AT-02 | **Geçti**: STOP_REQ → STOP kuyrukta N 983, p50 102 µs, p95 106 µs, en çok 314 µs (sınır 50 ms, hedef 5 ms). UART çıkışı ayrıca: 1 Mbaud'da en büyük çerçeve 1,28 ms. Örnek eşiği: 5 dk'da N ≥ 500. 0,2 s'de bir STOP_REQ'in ~%67'si örnek verir: kartın LAT kanalı tur başına tek türün ardışık örneklerini alır, türler karışık gelince 64'lük halka taşar, en eski örnekler sayılarak ezilir (ölçüm kanalı sınırı) |
| AT-03 | **Geçti**: geçerli çerçeve → karar N 1 745, p50 105 µs, p95 155 µs, en çok 492 µs (sınır 100 ms); son bayt → çerçeve bitti p95 75 µs |
| AT-04 | **Geçti** (host ve kart): önleme kapalıyken kilitlenme tespiti ve çözümü SC-DL-01..06 / AT-04 host'ta; kartta HIL-11 (önleme ve çözüm kapalı: kilitlenme 1, kurtarıcı çekti ve bıraktı) |
| AT-05 | **Geçti**: 24 normal iş patlaması + 11 acil + 10 normal; kart en çok 27 bekleyen gördü; 45/45 bitti, reddedilen 0. Bekleme (eklenme → yük alındı): normal ort. 124,2 s, en eski normal iş 207,3 s; acil ort. 65,6 s, en çok 80,2 s. İlk koşuda tablo taşırıldı (H-98) |
| AT-06 | **Geçti**: 10 dk, iki güçlü deprem (200 s ve 420 s, m 6,8 · 24 s), otomatik operatör; 87 iş, ihlal / değişmez 0, reset 0, STALL 0; depremler engel 4, bitişten 64,7 s sonra toparlandı; engel 2, bitişten 19,3 s sonra toparlandı. Heap en düşük 14 288 B (60. saniyeyle aynı), boş heap sabit. Yüksek sular: stack boş en az parser 544 / ctrl 1710 / tx 697 / imu 617 / ekran 527 / supervisor 430 word; alım akışı en çok 64 B, komut kuyruğu 1, SENSOR kuyruğu 1, TX kontrol 4. CPU (100 − IDLE) ort. %11,2, tepe %12,9 |

**10.12.2026 gece (07f değişiklikleriyle firmware, SENSOR 50 Hz; test dokümanı 07g, `results/tur_1012/kabul`): 7 / 10.** Geçti: FI-05, FI-07b, FI-10, AT-05 (45 iş), ST-03-t7, ST-01-t7, AT-06 (10 dk, iki deprem, 87 / 87 iş, 1 122 GRANT, ihlal 0, CPU ort. %9,6, tepe %10,2). Kaldı, üçü de H-110 imzasıyla (PC'de sayaç boşluğu, yeniden bağlanma ve SAFE, iş bitmiyor; kartta `ls_auth_fail` / `ls_replay` 0): AT-01 (39 815 çerçevede 632 boşluk, 1/63), ST-02-t1 (21 566'da 695, yaklaşık 1/31), FI-07 (23 yeniden bağlanma, 17 SAFE; kartta ayrıca 1 ihlal, 59,1 s, R3, SAFE / senkron döngüsünün içinde: nedeni kanıtlanmadı, H-110 düzeltilince yeniden sınanacaktı; 11.12 gece yinelenmedi, aşağıda). AT-01'de STOP yolu örneği 531 (ölçüt ≥ 500; H-114 yüzünden pay daraldı). AT-06 ilk koşuda test aracının özetinde çöktü (H-112, çözüldü), tek başına yeniden koşuldu ve geçti (`results/tur_1012/kabul_at06`).

**11.12.2026 gece (H-110, H-111, H-113, H-114 düzeltmeli firmware; test dokümanı 07h, `results/tur_1012c/kabul`, 2 005 s, AT-06 dahil tek koşu): 10 / 10.** 10.12'de kalan üçü geçti: **FI-07** 9 iş, SAFE 1, senkron 2, ihlal 0 (10.12'deki 1 ihlal yinelenmedi); sayaç boşlukları (349 çerçeve) senaryonun kasıtlı 3 s okuma kesintisinden (ölçüt dışı, beklenen). **AT-01** 41 iş, 6 robot 50 Hz SENSOR, ihlal / değişmez 0; STOP yolu N 1 465 (10.12'de 531; ölçüt ≥ 500), p95 102 µs, en çok 231 µs; çerçeve→karar N 3 410, p95 134 µs, en çok 1 411 µs; `lat_rx_lost` 56 967 (6 robot 50 Hz'te rx örneği tx'in boşalttığından fazla; tanı amaçlı, karar örneği kaybı `lat_lost` 0). **ST-02-t1** 29 iş, engel 3, deprem bitişinden 29 s sonra toparlandı, STALL 0. Ötekiler: FI-05, FI-07b, FI-10, AT-05 (45 iş), ST-03-t7 (16 iş), ST-01-t7 (32 iş). **AT-06** 10 dk, iki deprem, 87 / 87 iş, 1 099 GRANT, ihlal 0; CPU (100 − IDLE) ortalama %9,6, tepe %10,4: PF-07 ölçütü (ortalama ≤ %10, tepe ≤ %25) tuttu ama ortalamada pay dar (09.12'de ortalama %5,8, tepe %6,6; artış 50 Hz SENSOR'den); açık nokta olarak izleniyor.

## 7. Hata enjeksiyonu (`FI-`, şartname slayt 15)

Her test: **ön koşul → hata → beklenen davranış → kanıt**.

| Kimlik | Ön koşul | Hata | Beklenen | Kanıt |
|---|---|---|---|---|
| FI-01 | READY, 6 robot | Çerçeveleri 1–7 baytlık parçalara böl; CRC boz; LEN = 118 ve 255 gönder | Taşma yok; parser yeniden senkron olur; sağlam çerçeve ≤ 500 ms içinde işlenir; `crc_err`, `len_err` artar | Sayaçlar + PC zamanı |
| FI-02 | READY | Aynı JOB'u aynı SEQ ile 5 kez; aynı SEQ farklı içerik | İkinci iş oluşmaz (`ACK DUPLICATE`); farklı içerik `NACK SEQ_CONFLICT` | dispatch sayısı, ACK'ler |
| FI-03 | Kart reset sonrası yeni oturum | Eski SESSION'lı EVENT/RELEASE/JOB | `NACK STALE_SESSION`, eski izin uygulanmaz | NACK sayısı, TRACE |
| FI-04 | READY | İki robot aynı anda karşılıklı dar bölge ister (Z1↔Z2) | Tek sahiplik; biri bölge dışında durma çizgisinde bekler (önleme) ya da tespit + BACKOFF görünür | TRACE |
| FI-05 | READY, 6 robot hareketli | R3'ün SENSOR'ünü kes, diğerleri sürsün | ≤ 500 ms'de R3 UNKNOWN; kaynakları UNCERTAIN, yeni giriş yok; diğer işler sürer; geri gelince doğrulanır | TRACE zamanları, SCENE |
| FI-06 | READY | `INJECT TX_STALL 3000` | Bellek sınırlı; `tx_ctrl_full` sayılır; SAFE görünür; reset yok; sonra SYNC ve READY | HEALTH, mod geçişleri, reset sayacı |
| FI-07 | READY | PC okumayı 3 s durdurur (Web Serial okuma kapalı; VCP akış denetimsiz, baytlar atılır), yazmayı sürdürür | Kart SENSOR'ü duyduğu için kendiliğinden bir şey görmez; PC yeni GRANT almaz, 2 s doğrulanmış çerçeve görmeyince robotları durdurur ve 1,2 s hiç göndermez (H-96); kart SAFE'e geçer, dönüşte LINK senkronu; okuma açılınca akış sürer, kaybolan ROUTE / GRANT senkronla yeniden kurulur; SCENE boşlukları sayılır | PC kaydı, HEALTH A `safe_entries`, `sync_count` |
| FI-07b | READY | PC okumayı 0,6 s durdurur | 2 s yolu tetiklenmez; okuma açılınca PC kartın şifreli sayacında boşluk görür, aynı yolla durur ve susar; kart SAFE + LINK senkronu; akış sürer | PC kaydı (`relinks`, sayaç boşluğu) |
| FI-08 | READY | `INJECT CTRL_HANG 5000` | Supervisor toparlama ister: **tek toparlanma isteği** (`recoveries` == 1; H-113, 11.12.2026'dan beri; önce ≥ 1): takılma boyunca biriken kaçan periyotlar A17 penceresinde ikinci istek doğurmaz; ctrl onaylar; SAFE → SYNC → READY; reset yok | HEALTH `recoveries`, TRACE |
| FI-09 | READY | `INJECT RECOVERY_NOACK ctrl` + `CTRL_HANG` | FAULT, IWDG reseti, yeni oturum, **SYNC olmadan izin yok** | HELLO_RSP `prev_reason = HEALTH_CTRL` |
| FI-10 | READY | Kartı NRST ile resetle (hareket sırasında) | Yeni oturum, SYNC; PC eski izinlerle hareket etmez | PC kaydı |
| FI-11 | READY | `INJECT PARSER_HANG 2000` | Toparlanma; atılan baytlar sayılır; reset yok | HEALTH |
| FI-12 | READY | `cmd_q` taşırma: 64 güvenilir komut patlaması | `NACK BUSY`, PC tekrarları başarılı, ikinci yan etki yok | Sayaçlar |
| FI-13 | READY | Robot GRANT'sız kenara girer (PC "kural ihlali" modu) | `invariant_viol++`, SAFE, STOP(ALL), ardından SYNC_REQ(RECOVERY) ve ≤ 3 s içinde READY (H-102; önceden SAFE'te kalıyordu) | TRACE |
| FI-15 | READY, şifreli bağlantı (K-27) | Mühürlü JOB'u bayt bayt tekrar et; bir yük bitini değiştir (CRC düzeltilmiş: gürültü değil kasıt); şifresiz sürüm 1 JOB; yanlış (sıfır) anahtarlı HELLO | Hiçbirine cevap yok; `ls_replay` +1, `ls_auth_fail` +2, `ls_plain` +1; reset yok, READY sürer; yalnız sağlam iki iş eklenir | HEALTH B bayt 33..39, ACK / NACK listesi |
| FI-17 | READY, şifreli bağlantı ve hat maskesi (A1, H-110; 11.12.2026). PC'nin canlılık HELLO'su test boyunca kapalı (her HELLO anahtarı yeniler); bağlantıyı CONFIG'ler canlı tutar | Maske adayı çakışması zorlanır. Aday: alıcının önceden bildiği 72 maske bloğu (8 el sıkışma + 64 oturum, sayaç sınıfı CTR & 63); iki adayın hattaki ilk iki baytı aynı olabilir (oturum başına yaklaşık %3,8). PC HELLO'yu yeniler (kart READY'de bunu anahtar yenilemesi sayar, senkron istemez), ta ki alıcı tarafın adaylarında çakışma olan bir oturum bulunana kadar (beklenen yaklaşık 26 deneme, en çok 600). 1) Kartın alıcısında (PC → kart) çakışma: 160 CONFIG, 64 sayaç sınıfının her biri en az 2 kez. 2) PC'nin alıcısında (kart → PC) çakışma: 6 s boyunca CONFIG akışı, kartın çerçeveleri izlenir | 1) 160 CONFIG'in hepsi ACK; 2) kart → PC 6 s'de ≥ 200 çerçeve açılır, sayaç boşluğu (kaybolan kart çerçevesi) 0; kartta `ls_auth_fail` / `ls_replay` 0; READY sürer | `fi_ozet.json`: aday çiftleri ve deneme sayıları, cevaplanan CONFIG ve kaybolan sınıflar, kart → PC açılan çerçeve ve boşluk; HEALTH B 37..38 |

Savunmada süre ve birleşimler değiştirilir (şartname slayt 15); betikler süreleri parametre alır.

**Kartta sonuç (06.12.2026, ürün firmware'i, `python tests/hil/product_fi.py --port COM6`, sonuçlar `results/fi/fi_ozet.json`).** Robot fiziği olmadan koşulabilenler: kart boş (FI-13'te tek robotlu) bir WORLD_SYNC ile READY'ye alınır, hata verilir, HEALTH / SYNC_REQ / HELLO_RSP / STOP / ACK izlenir; her testten önce ST-LINK yazılım reseti. Tek temiz koşuda 19/19 geçti (FI ve WD birlikte). **Yeniden koşu (06.12.2026 gece, son firmware: deprem 2. aşama, H-66..H-74, `INJECT QUAKE` yamuk):** 19/19 yine geçti, değerler aynı aralıkta (ör. FI-14 ctrl turu 5 071 µs, WD-02 ilk besleme 103 ms, WD-06c IRQ_OFF'tan yeni oturuma 2,42 s, WD-10 32 s sonra streak 0).

| Kimlik | Sonuç (kartta ölçülen) |
|---|---|
| FI-01 | **Geçti**: 1..7 baytlık parçalarla gelen CONFIG'e ACK; bozuk CRC `crc_err` +1; LEN 118 ve 255 `len_err` +2 ve yeniden eşitleme; ardından sağlam çerçevenin cevabı PC saat adımı (~16 ms) içinde; mod READY kaldı |
| FI-02 | **Geçti**: aynı SEQ 5 kez → APPLIED, DUPLICATE ×4; tek iş eklendi; aynı SEQ farklı içerik → NACK SEQ_CONFLICT. İlk koşuda kaldı (bekleyen iş 0): dağıtıcı senkronda olmayan robota iş veriyordu (H-63, düzeltildi) |
| FI-03 | **Geçti**: yanlış oturumlu JOB ve RELEASE → NACK STALE_SESSION, iş eklenmedi |
| FI-04 | Kartta robot fiziğiyle HIL'de karşılanır: önleme açıkken bütün HIL senaryolarında (14) ve kabul koşularında dar bölgede çift sahiplik yok (ihlal, değişmez 0); önleme kapalıyken HIL-11'de kilitlenme oluştu, tespit edildi ve kurtarıldı (çekilen 1, bırakılan 1). Canlı karşılıklı Z1↔Z2 deneyi host'ta AT-04 / SC-DL |
| FI-05 | **Geçti (06.12.2026, `test_hil.js --set kabul`)**: R3'ün bağlantısı 3 s kesildi (SENSOR ve olay yok, robot durur: mimari modelle aynı); kart R3'ü 550 ms'de UNKNOWN gösterdi (HEALTH 200 ms aralıklı: ≤ 500 ms + bir HEALTH aralığı), kesintide R3'e GRANT yok, diğerlerine 3 GRANT, dönüşte 350 ms'de yeniden bilindi, karantina 0, ihlal 0, 10 iş. İkinci koşuda yalnız SENSOR susturulmuştu: R3 yürüyüp ENTER gönderdi, kart UNKNOWN robotun girişini kural dışı saydı (H-97, test modeli düzeltildi) |
| FI-06 | **Geçti**: TX 3 s tıkandı (PC'de 3,4 s HEALTH boşluğu), SAFE 1, ardından SYNC_REQ(LINK) ve READY; toparlanma isteği 0, reset yok |
| FI-07 | **Geçti** (H-96 düzeltmesinden sonra): PC 32,0 s'de sessizliği gördü, sustu; kart SAFE 1, senkron 2 (BOOT + LINK); HEALTH boşluğu 3,6 s, eksik SCENE 50; PC'nin ACK'ini göremediği 5 komut "cevapsız" (kart onları aldı); ihlal 0, 9 iş. İlk koşuda kaldı: okuma açılınca üç robot sonsuza dek GRANT bekledi (H-96) |
| FI-07b | **Geçti**: okuma açılınca 57 çerçevelik sayaç boşluğu, PC bir kez yeniden bağlandı, kart SAFE 1, senkron 2, 10 iş, ihlal 0; normal koşularda sahte boşluk 0 (PC alıcısı 250 ms) |
| FI-10 | **Geçti**: hareket sırasında ST-LINK NRST'yi çekti (kullanıcının RESET düğmesiyle aynı pin); yeni oturum, HELLO_RSP reset bayrağı yalnız PIN; PC 33,4 s'de kartın yeniden başladığını tanıdı, açılış senkronunda bütün robotların GRANT kuyruğu boş (eski izinle ilerleme yok), yeni oturumda ihlal / değişmez 0, akış sürdü. Kartın IMU'su bu koşuda iki kez gerçek sarsıntı (L1) gördü: ek denetim senkronları |
| FI-08 | **Geçti** (WD-03a): sahte heartbeat; toparlanma isteği 1, SYNC_REQ(RECOVERY) enjeksiyondan 0,64 s sonra, READY, reset yok |
| FI-09 | WD-04 olarak koşuldu: **geçti** (aşağıda) |
| FI-11 | **Geçti** (WD-03b): parser toparlandı (istek 1), bağlantı SAFE → SYNC_REQ(LINK) → READY, reset yok |
| FI-12 | **Geçti**: 64 CONFIG tek yazmada (1 408 B); her SEQ'e tek cevap, hepsi ACK. `cmd_q` hiç dolmadı (BUSY 0, `cmd_full` 0): baytlar 1 Mbaud'da geldiği için parser her parçadan sonra akışı bekliyor, ctrl o arada kuyruğu boşaltıyor (açıklama; parser süresi ayrıca ölçülmedi). **BUSY yolu (`product.c` `parser_on_frame`) hiçbir testte tetiklenmedi**: sınanmadı |
| FI-13 | **Geçti**: R1'in SENSOR'ü izinsiz şeritte → `invariant_viol` +1, mod SAFE, STOP(ALL) (eski firmware, eski ölçüt). H-102'den sonraki ölçüt (SYNC_REQ(RECOVERY) ve ≤ 3 s içinde READY, `product_fi.py` güncellendi) 09.12 gece statik firmware'le kartta geçti (4e). Aynı yol host'ta SIL-19, kartta PC-K29 ile geçti |
| FI-14 | **Geçti** (yeni: `INJECT CPU_HOG 5000 µs × 3 s`): ctrl turu 5 070 µs ölçüldü, FAULT ve reset yok, READY sürdü | A17'den sonra (10.12.2026) kartta yeniden koşulmalı: 5 ms'lik yük ctrl periyodunu kaçırtmaz ve IDLE'ı %5'in altına indirmez görünür; beklenen yine FAULT ve reset yok. **10.12.2026 gece geçti** (07g): ctrl turu 6 327 µs, FAULT yok, reset yok, READY; IDLE yaklaşık %40 kaldı, A17'nin açlık SAFE'i tetiklenmedi. **11.12.2026 gece düzeltmeli firmware'de yine geçti** (07h): ctrl turu 5 878 µs, FAULT yok, reset yok

**Şifreli firmware'le yeniden (06.12.2026 gece, K-27): 20/20 geçti** (`results/fi_before_tick/fi_ozet.json`). Bütün FI ve WD testleri sürüm 2 zarfıyla (`tests/hil/bringup.py` `Link(secure=True)`, `pc/linksec.py`). Sayılar: FI-01 cevap < 16 ms; FI-06 HEALTH boşluğu 3,4 s; FI-08 RECOVERY senkronu 0,66 s; FI-14 ctrl turu 5 093 µs; WD-02 ilk besleme 102 ms; WD-03c 5,4 s'de toparlandı; WD-06a kayıt `product.c:578`; WD-06b CFSR 0x00000082, 3. ardışıkta MAINT; WD-06c IRQ_OFF'tan yeni oturuma 2,58 s; WD-10 32 s sonra streak 0.

**Tick kancalı firmware'le yeniden (06.12.2026 öğlen, TICK-01, 146 524 B): 20/20 geçti** (`results/fi/fi_ozet.json`; önceki tur `results/fi_before_tick`). ctrl döngüsü değiştiği için hepsi yeniden koşuldu; özellikle FI-08 (ctrl takılması), FI-14 (CPU yükü), WD-04 (onaysız toparlanma → IWDG). Sayılar: FI-06 HEALTH boşluğu 3,4 s; FI-08 RECOVERY senkronu 0,64 s; FI-14 ctrl turu 5 091 µs; WD-02 ilk besleme 102 ms; WD-03c 5,4 s'de toparlandı; WD-06a kayıt `product.c:584` (satır `product.c` değiştiği için kaydı); WD-06b CFSR 0x00000082; WD-06c IRQ_OFF'tan yeni oturuma 2,44 s.

| Kimlik | Sonuç (kartta, şifreli) |
|---|---|
| FI-15 | **Geçti**: ilk JOB ACK; bayt tekrarına cevap yok, `ls_replay` +1; değiştirilmiş çerçeveye ve yanlış anahtarlı HELLO'ya cevap yok, `ls_auth_fail` +2; şifresiz çerçeve `ls_plain` +1; reset yok, oturum değişmedi, READY sürdü; sağlam komut ACK; bekleyen iş +2 (yalnız 502 ve 505) |

Test aracında bulunan iki hata (ürün kodu değil): (1) şifreli bağlantıya geçerken canlılık HELLO'su "kart susunca"ya kısılmıştı; kart PC'den 500 ms çerçeve görmeyince SAFE'e geçti, FI-15'te READY düştü. 200 ms'lik HELLO geri alındı, yalnız önceden mühürlenip tekrar yazılan çerçevenin aralığında kapatılır (her HELLO anahtarı yeniler). (2) "tekrara cevap yok" kontrolü zamanla ayırıyordu; Windows'ta `time.monotonic()` ~15 ms adımlı olduğu için ilk ACK tekrarın başladığı anla aynı değeri aldı. Artık listeye sonradan eklenen cevaplara bakılır.

**11.12.2026: FI-17 eklendi, FI-08 ölçütü daraldı (H-110, H-113).** `tests/hil/product_fi.py` artık 22 test koşar (FI-17, FI-16'dan sonra, WD-02'den önce). FI-17'nin süresi çakışan oturum bulunana kadar yapılan HELLO yenileme sayısına bağlıdır (her yön için ayrı arama). **Düzeltmeli firmware'le kart turu 11.12.2026 gece koşuldu: 22 / 22 geçti** (141 s, `results/tur_1012c/fi`, test dokümanı 07h; 10.12'de 20 / 21). 22 testin hepsinde `trace_lock_to`, `lat_lock_to`, `lat_lost` 0. Aynı gece FI-17 eski firmware'le de koşuldu (A/B: ilk turun ürün ELF'i `results/fw_1012/RTOS_Final_Project_product.elf` + yeni betik, `results/tur_1012b/fi17_eski_fw`): orada kaldı, yani test H-110'u yakalıyor ve düzeltme onu gideriyor.

| Kimlik | Sonuç |
|---|---|
| FI-17 | **Düzeltmeli firmware'de geçti** (11.12.2026 gece, `results/tur_1012c/fi`): kartın alıcısında çakışan aday çifti 39-48 (15 deneme), PC → kart 160 CONFIG'in 160'ı cevaplandı; PC alıcısında aday çifti 31-35 (84 deneme), kart → PC 6 s'de 2 025 çerçeve açıldı, kayıp 0; kartta doğrulanamayan / tekrar 0, READY sürdü. **A/B:** eski firmware'de (10.12 derlemesi, `results\fw_1012\RTOS_Final_Project_product.elf`, aynı gece, `results/tur_1012b/fi17_eski_fw`) kartta **kaldı**: kartın alıcısında çakışan aday çifti 48-51; 160 CONFIG'in 158'i cevaplandı, kaybolan sayaç sınıfı 43 (aday 51 = oturum adayı 51 − 8 = sınıf 43; aynı senkronu tutan aday 48 dizin sırasında önce geldiği için onu gölgeliyordu). 2. bölüm (PC alıcısı, düzeltilmiş Python) geçti: 2 639 çerçeve, kayıp 0 (aday çifti 17-54) |
| FI-08 | Ölçüt "toparlanma isteği ≥ 1" → "tek toparlanma isteği == 1" (H-113). 10.12.2026 gece eski firmware'de istek 2'ydi (yeni ölçütle kalırdı). **Düzeltmeli firmware'de geçti** (11.12.2026 gece): tek toparlanma isteği (1), SYNC_REQ(RECOVERY) 0,64 s, READY, FAULT yok, reset yok |
| WD-04 | 10.12.2026 gece yalnız "yeni oturumda SYNC_REQ(BOOT)" denetimi kaldı (H-111, Python test aracı; kart doğru). **11.12.2026 gece geçti** (H-111 düzeltmesiyle): FAULT, STOP(ALL), IWDG reseti, önceki neden HEALTH_CTRL, ardışık 1, yeni oturumda SYNC_REQ(BOOT) görüldü |

## 9. Watchdog (`WD-`), Ekran (`LCD-`), Performans (`PF-`)

- `WD-01..10`: `09_Watchdog` bölüm 11. **Kartta sonuç (06.12.2026, ürün firmware'i, `tests/hil/product_fi.py`):**

| Kimlik | Sonuç |
|---|---|
| WD-01 | Kısmen: IWDG (IWDG + PIN bayrakları) ve yazılım reseti ayrıldı; POR (güç kesme) ve NRST düğmesi kullanıcının (HW-08'de NRST bir kez görüldü) |
| WD-02 | **Geçti**: açılıştan ilk beslemeye 103 ms (≤ 500) |
| WD-03 | **Geçti**: CTRL_HANG (a), PARSER_HANG (b), TX_STALL 6 s (c: TX ilerleme sınırı 5 s'de toparlandı, 5,4 s HEALTH boşluğu, READY'ye döndü); hiçbirinde reset yok |
| WD-04 | **Geçti**: RECOVERY_NOACK ctrl + CTRL_HANG → supervisor STOP(ALL, FAULT) → IWDG reseti; yeni oturumda önceki neden HEALTH_CTRL, ardışık 1, ilk iş SYNC_REQ(BOOT) |
| WD-05 | **Geçti**: IMU_OFF → `imu_lost` (bozulmuş, `imu_state` 2), besleme hiç durmadı (en az 9,9 / s); DISPLAY_HANG → toparlandı, `display_lost` yok, 30 fps |
| WD-06 | **Geçti**: ASSERT → neden ASSERT, kayıt `../App/Src/product.c:516`; HARDFAULT → neden HARDFAULT, CFSR 0x82 (MMARVALID + DACCVIOL), yığındaki PC 0x0800A6E6; IRQ_OFF → neden IRQ_OFF. Kayıt BKPSRAM'den ST-LINK ile okundu |
| WD-07 | **Geçti**: üç ardışık watchdog reseti (WD-04, WD-06a, WD-06b) → 4. açılış MAINT (HELLO_RSP `flags.b0`, mod 5); MAINT'te JOB → NACK BAD_STATE, yanlış sihirli sayı → NACK BAD_ARG, MAINT_CLEAR → ACK, SYNC_REQ(BOOT), READY, kayıtta streak 0 |
| WD-08 | Koşulmadı: debugger'da breakpoint ile IWDG dondurma (IDE, kullanıcı). Derlemedeki değer HELLO_RSP `flags.b1 = 1` |
| WD-09 | **Geçti**: IRQ_OFF anından yeni oturuma 2,58 s (IWDG 1,36–3,77 s + açılış) |
| WD-10 | **Geçti**: IWDG resetinden sonra 32 s sağlıklı çalışma → kayıtta streak 0, neden NONE |
- `LCD-01..05`: `10_Ekran` bölüm 7.
- Ekran modülü (05.12.2026, `10_Ekran` 8): host `HT-LY-01` (harita), `HT-FNT-01` (atlas, C = JS), `HT-SC-01` (SCENE kodla-çöz, ret), `HT-SC-02` (25 sahnede C ve JS çizimi bayt bayt aynı, `tests/host/test_scene_js.js`), `HT-SC-03` (işlem sınırı); kart `LCD-D1` (açılış sahnesi, SWD dökümü = host), `LCD-D2` (60 s, 1 200 sahne, ≥ 20 kare/s, son tampon = host), `LCD-D3` (tarayıcıdan canlı demo, elle); çıkarma `DSP-RM-01` (`APP_DISPLAY 0`), `DSP-RM-02` (klasör silinmiş) 0 hata. Betik `tests/hil/display_demo.py`. Durum: LCD-D3 dışında hepsi geçti. **3. aşama (06.12.2026, yeni görünüm, bring-up firmware'i):** kart sahnenin deprem kısmını (seviye, M, sarsıntı, sismograf, IMU biti, alt şerit) kendi IMU'sundan doldurur (`display.c` `seis_overlay`); önceki karşılaştırma yalnız IMU sıfırken ve son sahnede sarsıntı yokken tutuyordu. Yeni yöntem: betik kartın çizdiği sahneyi (`draw`, adresi `--elf` ile verilen ELF'ten) SWD ile okur; (1) sahne yapısı kartta ve host'ta aynı boy (396 B), (2) LCD = o sahnenin host çizimi (`scene_test --render-raw`, 180° çevrilmiş, bayt bayt), (3) kartın sahnesi = gönderilen sahne, IMU alanları dışında (`scene_test --cmp-raw`). Sonuç: LCD-D1 10/10, LCD-D2 (20 s, 400 sahne) 11/11 kontrol geçti; gönderilen sahnenin çizimine göre fark yalnız IMU alanlarında (D1 165, D2 14 472 piksel: M, sismograf, sarsıntı ofseti). Çıktı `results\<tarih>_display`.
- `PF-01..09`: `12_Performans` bölüm 8.

## 10. Öncelik deneyi (`LAB-`, şartname slayt 10)

| Kimlik | Koşul | Beklenen | Kayıt |
|---|---|---|---|
| LAB-01 | Binary semaphore; Low tutar, High ister, Medium 120 tick CPU | Low'un etkin önceliği 2 kalır; High beklemesi ≈ Medium süresi kadar uzar (tersinme) | tick, aktör, olay, `uxTaskPriorityGet` |
| LAB-02 | Mutex, aynı yük | Low'un etkin önceliği 5'e çıkar (miras); High beklemesi kısalır | aynı |
| LAB-03 | 10 tekrar | İki ortalama ve dağılım; "uygulama seviyesindeki robot rezervasyonuna öncelik mirası uygulanmaz" notu | CSV |

**Kartta sonuç (06.12.2026, PRIO_LAB profili, `python tests/hil/prio_lab.py --port COM6 --tekrar 10 --out results/lab`): 7/7 geçti.**

| Kimlik | Sonuç (kartta ölçülen) |
|---|---|
| LAB-01 | **Geçti**: Low'un etkin önceliği her tekrarda 2; High'ın beklemesi 162 ms (Low 40 + Medium 120 + 2 tick kapı): tersinme |
| LAB-02 | **Geçti**: Low'un etkin önceliği 5'e çıktı (miras); High'ın beklemesi 42 ms (Low 40 + 2); Medium Low bırakana kadar başlayamadı |
| LAB-03 | **Geçti**: 10 + 10 tekrar; binary ortalama 162,0 ms, mutex 42,0 ms, ikisinde de sapma 0 (tick çözünürlüğü, deney deterministik). CSV `results/lab/<tarih>_lab/lab.csv`. Ürün notu: uygulama seviyesindeki robot rezervasyonunda öncelik mirası yoktur; kaynaklar tek sahipli ctrl tablosundadır, mutex üründe yaratılmaz |

Betiğe sonradan eklenen HELLO yeniden denemesi (kart programlamadan hemen sonra açılıyor olabilir) 3 tekrarlık ayrı bir koşuda da denendi (`docs/21_Testler`).
