# 04 · Sistem Mimarisi

Bu doküman projenin ana referansıdır. Diğer dokümanlardaki isimler, numaralar ve kimlikler buradan gelir. Bir değer burada değişirse önce bu dosya güncellenir.

## 1. Sistem bağlamı

```
                 USB (ST-LINK VCP, USART1, 1 Mbaud 8N1)
  ┌──────────────────────────────┐      ikili çerçeve      ┌─────────────────────────────────────────┐
  │ PC                           │ ─────────────────────▶ │ STM32F746G-DISCO (karar merkezi)        │
  │  HTML Simülatör (Web Serial) │   SENSOR/EVENT/JOB…    │  FreeRTOS: parser, ctrl, tx, imu,       │
  │   · fiziksel dünya modeli    │                        │            display, supervisor          │
  │   · robot hareketi, raf      │ ◀───────────────────── │  LCD 480×272: depo animasyonu           │
  │     düşmesi, arıza enjeks.   │  GRANT/ROUTE/STOP/     │  IMU (SPI2): deprem algılama            │
  │   · "Kart Ekranı" aynası     │  SCENE/HEALTH/TRACE…   │  IWDG: bağımsız donanım bekçisi         │
  │  Python test aracı (pyserial)│                        │                                         │
  └──────────────────────────────┘                        └─────────────────────────────────────────┘
```

Sorumluluk sınırı (şartname slayt 4 + kullanıcı kararı):

| Konu | PC (HTML) | Kart |
|---|---|---|
| Robot hareketi, kinematik | Hesaplar | Hesaplamaz; yalnız inanç (belief) tutar |
| Şerit / kavşak / dar bölge girişi | Yalnız GRANT varsa | GRANT üretir |
| Görev atama, rota | - | Dispatcher + planner |
| Raf düşmesi, hasar | Tohumlu model; OBSTACLE/ZONE_DAMAGE olayı bildirir | Haritayı günceller, yeniden rotalar, yardımcı robotu gönderir |
| Deprem ölçümü | - | IMU → M (0–7+) |
| Deprem etkisi | QUAKE olayına göre düşme modeli | Hız sınırı, dar bölge kapatma, uzlaşma |
| Ekran | "Kart Ekranı" aynası: karttan gelen SCENE/HEALTH ile aynı yerleşim | LCD'de canlı çizim |
| Bağlantı kaybı | Yerel fail-safe: yeni şeride / kavşağa giriş yok, durma çizgisinde bekle | Yeni GRANT yok, SYNC olmadan izin yok |

## 2. Depo haritası (sabit, harita sürümü `MAP_VER = 2`)

Koordinatlar LCD harita alanı pikselidir (harita alanı 340×232, ekranda (0,22) ofsetinde). Ölçek: 1 px = 0,1 m.

```
 y
  9       P1(105)            P2(235)
           │                  │
 34  Y1=A0 ══ A1 ════ A2 ════ A3 ══ A4=T1        ══  koridor: iki araç şeridi + orta güvenlik şeridi
      ║     [RAF1]  │Z1│  [RAF2]    ║            │Z│ dar geçit: tek şerit, iki yönlü
116 BK1─B0 ─P5      B2      P6─ B4─BK2           ─   park / üs bağlantısı (yuvanın parçası)
      ║     [RAF3]  │Z2│  [RAF4]    ║
198  Y2=C0 ══ C1 ════ C2 ════ C3 ══ C4=T2
           │                  │
223       P3                 P4
     x: 13(BK1) 40 92 105 170 235 248 300 327(BK2)
```

### 2.1 Yol modeli

Kullanıcı kararıyla (bir yolda tek araç olmaz; yol 2–3 aracı alır; düşmede YR'ye yer açılır):

| Yapı | Kapasite | Kural |
|---|---|---|
| **Koridor** (e0–e11) | 3 şerit: a→b araç şeridi, b→a araç şeridi, ortada **güvenlik şeridi** | Sağdan trafik. Her şerit tek kaynaktır (bir robot). Yolda aynı anda en çok 3 robot. Güvenlik şeridi iki araç şeridine de bitişiktir: robot karşı şeridi kesmeden çekilebilir; güvenlik şeridinin ucu da kavşağa açılır |
| **Dar geçit** Z1 (e12), Z2 (e13) | 1 şerit, iki yönlü | Şartname "tek kapasiteli en az 2 dar bölge" ister. Z1–B2–Z2 tek dar bölgedir; güvenlik şeridi yoktur. Engel ya da kilitlenmede robot geri çekilir (tek şerit iki yönlü) |
| **Kavşak kutusu** (A0..A4, B0, B2, B4, C0..C4) | 1 robot (18 × 18 px) | Robot kutuda beklemez; durma çizgisinde {kutu, çıkış şeridi} birlikte alınır (A-06). Yalnız istasyonda (yükleme/teslim) ve YR'nin raf düğümünde durulur |
| **Park / üs yuvası** (P1..P6, BK1, BK2) | 1 robot | Bağlantı yolu yuvanın parçasıdır (ayrı kaynak değil). Üs yalnız kendi YR'sine, park yalnız taşıyıcılara açıktır |

Kaynak kimlikleri (rezervasyon tablosu indeksi, `RES_COUNT = 63`):

| Aralık | Anlam |
|---|---|
| 0..20 | Kavşak kutusu, park yuvası, üs yuvası (düğüm kimliğiyle aynı) |
| 21 + 3·e + k (e = 0..13) | Koridor şeridi: k = 0 a→b, k = 1 b→a, k = 2 güvenlik şeridi |
| Z1 = 57, Z2 = 60 | Dar geçitte yalnız k = 0 kullanılır (iki yön aynı kaynak); 58, 59, 61, 62 kullanılmaz |

### 2.2 Düğümler (21)

| Id | Ad | (x, y) | Tür |
|---|---|---|---|
| 0 | A0 / Y1 | (40, 34) | Yükleme 1 |
| 1 | A1 | (105, 34) | Kavşak (RAF1 yerine koyma) |
| 2 | A2 | (170, 34) | Kavşak (Z1 girişi) |
| 3 | A3 | (235, 34) | Kavşak (RAF2 yerine koyma) |
| 4 | A4 / T1 | (300, 34) | Teslim 1 |
| 5 | B0 | (40, 116) | Kavşak (YR1 çıkışı) |
| 6 | B2 | (170, 116) | Dar bölge ortası (Z1–Z2 arası) |
| 7 | B4 | (300, 116) | Kavşak (YR2 çıkışı) |
| 8 | C0 / Y2 | (40, 198) | Yükleme 2 |
| 9 | C1 | (105, 198) | Kavşak (RAF3 yerine koyma) |
| 10 | C2 | (170, 198) | Kavşak (Z2 girişi) |
| 11 | C3 | (235, 198) | Kavşak (RAF4 yerine koyma) |
| 12 | C4 / T2 | (300, 198) | Teslim 2 |
| 13 | P1 | (105, 9) | Park (A1) |
| 14 | P2 | (235, 9) | Park (A3) |
| 15 | P3 | (105, 223) | Park (C1) |
| 16 | P4 | (235, 223) | Park (C3) |
| 17 | P5 | (92, 116) | Park (B0) |
| 18 | P6 | (248, 116) | Park (B4) |
| 19 | BK1 | (13, 116) | YR1 üssü (B0) |
| 20 | BK2 | (327, 116) | YR2 üssü (B4) |

### 2.3 Yollar (22)

Şerit uzunluğu = yol uzunluğu − 18 px (iki uçta kutunun yarısı); bağlantıda − 9 px.

| Id | Uçlar | Uzunluk (px) | Tür |
|---|---|---|---|
| 0 | A0–A1 | 65 | Koridor, RAF1 üst |
| 1 | A1–A2 | 65 | Koridor, RAF1 üst |
| 2 | A2–A3 | 65 | Koridor, RAF2 üst |
| 3 | A3–A4 | 65 | Koridor, RAF2 üst |
| 4 | C0–C1 | 65 | Koridor, RAF3 alt |
| 5 | C1–C2 | 65 | Koridor, RAF3 alt |
| 6 | C2–C3 | 65 | Koridor, RAF4 alt |
| 7 | C3–C4 | 65 | Koridor, RAF4 alt |
| 8 | A0–B0 | 82 | Koridor, **YR1 servis koridoru**, RAF1 sol |
| 9 | B0–C0 | 82 | Koridor, **YR1 servis koridoru**, RAF3 sol |
| 10 | A4–B4 | 82 | Koridor, **YR2 servis koridoru**, RAF2 sağ |
| 11 | B4–C4 | 82 | Koridor, **YR2 servis koridoru**, RAF4 sağ |
| 12 | A2–B2 | 82 | **Z1 dar geçit** (RAF1/RAF2 arası) |
| 13 | B2–C2 | 82 | **Z2 dar geçit** (RAF3/RAF4 arası) |
| 14 | A1–P1 | 25 | Park bağlantısı |
| 15 | A3–P2 | 25 | Park bağlantısı |
| 16 | C1–P3 | 25 | Park bağlantısı |
| 17 | C3–P4 | 25 | Park bağlantısı |
| 18 | B0–P5 | 52 | Park bağlantısı (RAF1/RAF3 arası) |
| 19 | B4–P6 | 52 | Park bağlantısı (RAF2/RAF4 arası) |
| 20 | B0–BK1 | 27 | Üs bağlantısı |
| 21 | B4–BK2 | 27 | Üs bağlantısı |

### 2.4 Raflar ve düşme komşulukları

| Raf | Dikdörtgen (x0,y0,x1,y1) | Düşen malzemenin kesebileceği yollar | Yerine koyma düğümü |
|---|---|---|---|
| RAF1 | (52,46,158,104) | e0, e1, e8, Z1 (e12) | A1 |
| RAF2 | (182,46,288,104) | e2, e3, e10, Z1 (e12) | A3 |
| RAF3 | (52,128,158,186) | e4, e5, e9, Z2 (e13) | C1 |
| RAF4 | (182,128,288,186) | e6, e7, e11, Z2 (e13) | C3 |

Düşen malzeme yolun bütün şeritlerini o noktada keser (bir yolda en çok bir engel). Raf dört yanındaki yollardan birine düşer; dört raf birlikte 14 koridor yolunun hepsini kapsar (K-23, 06.12.2026; önceden servis koridorları listede yoktu ve düşmeler ortada toplanıyordu).

- **e8–e11 servis koridorları.** YR1 üsten yalnız B0 üzerinden (e8/e9), YR2 yalnız B4 üzerinden (e10/e11) çıkar. Bu yollara da kutu düşebilir: YR üs kavşağını (B0 / B4) ve üs bağlantısını her zaman alabildiği için kutuyu üs tarafından yaklaşarak kendisi kaldırır; çıkış yolu kalıcı olarak kapanmaz (K-18'in yeni biçimi). Sınama: QP-03 / QP-04 / SIL-09 rastgele düşmelerde (kenar sütunlar dahil) bütün engeller kalktı, YR'ler üsse döndü.
- **Park ve üs bağlantıları.** Korumalı ceplerdir; parklar ve üsler her zaman erişilebilir kalır.

### 2.5 Robotlar

| Id | Ad | Rol | Başlangıç | Renk |
|---|---|---|---|---|
| 1..4 | R1..R4 | Taşıyıcı (filo: `app_config.h` `APP_CARRIERS 4`, K-22) | P1..P4 | `10_Ekran` 2 paleti (sabit sıra) |
| 5, 6 | — | Filoda yok: kart onları dünyadan çıkarır (`world_set_absent`), SENSOR / olay / RELEASE / STOP'larını reddeder, ekran çizmez. Algoritmalar 6 taşıyıcıya kadar genel kalır | (P5, P6 boş yedek park) | — |
| 7 | YR1 | Kurtarıcı (yardımcı robot): yalnız acil durumda çıkar; düşen malzemeyi kaldırır ve rafına koyar, hasarlı bölgeyi denetler, çözülemeyen kilitlenmede (B aşaması) takılı robotu parka taşır | BK1 | `yr` rengi, "Y1" etiketi |
| 8 | YR2 | Kurtarıcı (YR1 ile aynı görev) | BK2 | `yr2` rengi, "Y2" etiketi |

Neden bu harita:

1. Şartname: ≥ 6 robot (4 taşıyıcı + 2 kurtarıcı), 2 yükleme, 2 teslim, tek kapasiteli ≥ 2 dar bölge (Z1, Z2).
2. Her koridorun en az bir alternatifi var. Deprem sonrası kapanan yolda robotlar başka yoldan devam eder.
3. Z1–B2–Z2 dar bölgesi, şartnamedeki "R1 A'yı tutuyor B'yi istiyor" dairesel beklemesini önleme kapalıyken doğal olarak üretir (AT-04).
4. Park yerleri ve üsler çıkmazdır; boştaki robot yolu tıkamaz.
5. İki araç şeridi + güvenlik şeridi, düşme olduğunda YR'ye yol açmayı mümkün kılar: YR'nin şeridinde duran robot güvenlik şeridine çekilir.

## 3. Task mimarisi

| Task | Fonksiyon | Öncelik | Stack (word / bayt) | Tetik | Bloklandığı yer | Sorumluluk |
|---|---|---|---|---|---|---|
| Supervisor | `supervisor_task` | 6 | 512 / 2048 | 100 ms `xTaskDelayUntil` | DelayUntil | Sağlık kararı, IWDG besleme, toparlanma isteği |
| IMU | `imu_task` | 5 | 768 / 3072 | DRDY (100 Hz blok) | Bildirim idx1 (DRDY), idx2 (SPI) | IMU okuma, açı filtresi, sismik dedektör |
| Parser | `parser_task` | 4 | 768 / 3072 (06.12.2026'ya kadar 512) | RX bayt | `rx_stream` (≤ 20 ms) | Çerçeve ayrıştırma, **şifreli zarfı açma** (K-27: etiket, tekrar, HELLO doğrulama), doğrulama, yönlendirme |
| Ctrl | `ctrl_task` | 3 | 2048 / 8192 (plan 1024; ölçülen boşluk `05_RTOS_Nesneleri` 2) | Bildirim (`BIT_INPUT`, `BIT_QUAKE`) + 10 ms tik (`BIT_TICK`, tick kancası; 06.12.2026, TICK-01) | Bildirim (süresiz: tik kesmeden her 10 ms gelir) | **Dünya durumunun tek sahibi**: rezervasyon, GRANT, dispatcher, planner, deprem tepkisi, uzlaşma |
| Tx | `tx_task` | 2 | 1024 / 4096 | Bildirim idx1 + 50 ms telemetri | Bildirim idx1, idx2 (TC) | **UART TX'in tek sahibi**: kontrol mesajları önce, telemetri sonra; her çerçeveyi **mühürler** (K-27); saniyede bir TASKS (K-29) |
| Display | `display_task` | 1 | 1536 / 6144 | 33 ms `xTaskDelayUntil` (30 fps) | DelayUntil, idx1 (DMA2D), idx2 (VSYNC) | **LTDC + DMA2D'nin tek sahibi**: LCD çizimi |
| Idle | kernel | 0 | 256 / 1024 | - | - | - |

Öncelik gerekçesi (büyük sayı = önce çalışır):

- **Supervisor 6**: denetçinin kendisi CPU bulamazsa karar veremez (H7 S25). İşi kısa (≤ 50 µs), periyodik.
- **IMU 5**: 100 Hz blok, 10 ms periyot ve FIFO taşma sınırı (36 nokta = 36 ms) en sıkı zaman kısıtıdır; iş kısa (~60 µs filtre + DMA).
- **Parser 4**: RX akışı Ctrl'un yoğun anlarında (deprem sonrası yeniden planlama) taşmasın; tur başına bayt sınırlı olduğundan alt task'ları aç bırakmaz.
- **Ctrl 3**: karar task'ı; STOP ≤ 50 ms ve çerçeve→karar ≤ 100 ms bütçesi bu task'ın kuyruk bekleme + işlem süresine bağlı.
- **Tx 2**: Ctrl'dan düşük; telemetri biçimlendirmesi kararları geciktirmez. Kontrol mesajı kuyruğa girdiği an Ctrl bloklanınca gönderilir (Ctrl'un tur işi ≤ 1 ms).
- **Display 1**: en düşük; boşta kalan CPU ile çizer. Aç kalırsa kare hızı düşer, sağlık sınırı (`09_Watchdog`) bunu "bozulmuş" sayar, sistem çalışmaya devam eder.

Task süreleri (K-29, 06.12.2026): her task kendi turunu ölçer (`tm_begin` bloklayan çağrıdan dönünce, `tm_end` bir sonrakinden önce, `tm_tick` periyodik iş anında; `App/Src/task_mark.c` + saf `task_stats.c`), FreeRTOS'un task başına CPU sayacı TIM2'den (1 MHz serbest sayaç, `App/Src/rtstats.c`; `FreeRTOSConfig.h` USER CODE, kullanıcı onayı 06.12.2026) beslenir. tx saniyede bir pencereyi alıp TASKS (0x91) çerçevesiyle gönderir; PC "Task süreleri" panelinde gösterir. Ölçülen değerler `12_Performans` 9.

Her robot için task açılmaz (şartname slayt 7): 8 robot yuvasının (filo: 4 taşıyıcı + 2 YR; 5, 6 filoda yok) durumu Ctrl'un tek sahipli tablosundadır; böylece rezervasyon kararı atomiktir ve kilit gerekmez.

## 4. Veri yolları ("bir baytın yolculuğu")

### 4.1 PC → Kart (komut ve sensör)

```
USART1 RX ─DMA2 S2 (dairesel 1024 B, 32 B hizalı)─▶ [ISR: HT/TC/IDLE → uart_rx_drain()]
      uart_rx_drain():  yeni baytlar ─xStreamBufferSendFromISR─▶ rx_stream (2048 B)
                        {toplam_bayt, t_us} ─xQueueSendFromISR─▶ rx_ts_q (32 × 8 B)
parser_task: xStreamBufferReceive(rx_stream, ≤ 64 B, 20 ms)
   ├─ çerçeve durum makinesi (SYNC → başlık (VER 1: 9 B, VER 2: 13 B) → yük → [etiket] → CRC) + yarım çerçeve zaman aşımı
   │     (A1: ilk 16 bayt maskeli; SYNC 72 maske adayından biriyle aranır, `08_Protokol` 2.4)
   ├─ şifreli zarf (K-27, ls_board_open): VER 2 değilse at (plain++); HELLO → uzun dönem anahtarla doğrula, N_kart üret,
   │     alan ucu yeni oturum anahtarına geç, devri ─xQueueOverwrite─▶ ls_mb; diğerleri → CTR > son mu (replay++),
   │     etiket tutuyor mu (auth_fail++) → düz yük (sürüm 1 görünümü)
   ├─ doğrulama: LEN ≤ 117 (zarfta ≤ 101) → CRC → VER → TYPE → TYPE'a göre LEN → SESSION
   ├─ KEY_SET (A2)   ─ bağlantı katmanında: yedek SRAM'e yaz, ACK ─▶ tx_ctrl_q (ctrl'e gitmez)
   ├─ SENSOR         ─xQueueSend(0)─▶ sensor_q (64 × 22 B)    ─┐  dolu: robot başına bekleyen yuva (A19)
   ├─ DIAG           ─xQueueSend(0)─▶ diag_q   (16 × 4 B)     ─┤  dolu: atılır, diag_q_drop++
   ├─ diğer komutlar ─xQueueSend(0)─▶ cmd_q    (16 × 132 B)   ─┤─ xTaskNotifyIndexed(ctrl, 1, BIT_INPUT, eSetBits)
   └─ ayrıştırma reddi (oturum/tip/uzunluk) ─xQueueSend(0)─▶ tx_ctrl_q (NACK)
ctrl_task: önce cmd_q tamamen, sonra sensor_q en çok 32, sonra diag_q en çok 8 öğe (A19: konum önce); karar → tx_ctrl_q
```

### 4.2 Kart → PC (karar ve telemetri)

```
ctrl_task ─xQueueSend(0)─▶ tx_ctrl_q (32 × 128 B) ─xTaskNotifyIndexed(tx, 1, BIT_CTRL)─▶ tx_task
tx_task: 1) tx_ctrl_q boşalana kadar gönder (her çerçeve: kodla → mühürle → DMA → TC bekle, idx2, 5 ms)
            HELLO_RSP'de önce ls_mb'den devri alır (xQueueReceive 0), gönderen ucu yeni anahtara geçirir
         2) telemetri zamanı geldiyse: world_view_mb / seismic_mb (xQueuePeek) → SCENE (20 Hz), HEALTH (5 Hz), TASKS (1 Hz)
         3) iz halkasından TRACE (≤ 7 kayıt) / LAT (≤ 24 örnek) (kalan bant, tur başına sınırlı)
   Mühürleme (ls_board_tx): CTR + 1, IV = 'K' ‖ 0⁷ ‖ CTR, AES-128-GCM, 12 B etiket; 101 B'lık çerçevede ~260 µs, tx'in önüne geçen task'lar dahil en çok 596 µs (HIL-01..14, tick kancalı firmware; önceki 13 koşuda 479 µs)
```

Telemetri kuyruğa konmaz: her seferinde en son anlık görüntü okunur, eskisi kendiliğinden birleşir (şartname slayt 11 "telemetri birleştirilebilir"). Kontrol mesajı hiçbir zaman telemetrinin arkasında beklemez; en kötü bekleme o an gönderilen tek telemetri çerçevesidir (128 B @ 1 Mbaud = 1,28 ms).

### 4.3 IMU → karar ve ekran

```
MPU-6515 INT (1 kHz) ─EXTI6 ISR─▶ her 10 darbede vTaskNotifyGiveIndexedFromISR(imu, 1) + DWT damgası
imu_task: SPI2 DMA ile FIFO bloğu (10 nokta) ─▶ attitude (H6) ─▶ seismic_step()
   ├─ yalnız olaylar (ONSET, LEVEL_UP/DOWN, END) ─xQueueSend(0)─▶ cmd_q (QuakeEvent) + bildirim BIT_QUAKE
   └─ 20 Hz: SeismicView (M, PGA, seviye, sismograf halkası) ─xQueueOverwrite─▶ seismic_mb
```

### 4.4 Ekran

```
ctrl_task ─xQueueOverwrite─▶ world_view_mb (1 × WorldView)
display_task (33 ms): xQueuePeek(world_view_mb), xQueuePeek(seismic_mb), istatistik anlık görüntüsü
   ─▶ DMA2D: arka planı arka tampona kopyala (+ sarsıntı ofseti) → robotlar, rezervasyonlar, engeller, panel, yazı
   ─▶ HAL_LTDC_SetAddress_NoReload + Reload(VERTICAL_BLANKING) ─LTDC ISR─▶ bildirim idx2 ─▶ ön/arka değiş
```

PC'deki "Kart Ekranı" aynası aynı `WorldView` alanlarını SCENE çerçevesiyle alır ve aynı yerleşim tablosuyla (`tools/layout.json` → `App/Inc/layout_gen.h` ve `pc/layout_gen.js`) çizer. Böylece iki ekran aynı veriden, aynı koordinatlarla üretilir.

## 5. Sahiplik tablosu (tek yazar)

| Nesne / veri | Yazar | Okur | Kural |
|---|---|---|---|
| USART1 RX donanımı + RX DMA | `uart_rx_drain()` (yalnız ISR) | - | HAL `Receive*` ikinci kez çağrılmaz |
| `rx_stream` | `uart_rx_drain()` | `parser_task` | Tek yazar / tek okur; USART1 ve DMA2_S2 aynı NVIC önceliği |
| `rx_ts_q` | `uart_rx_drain()` | `parser_task` | Gecikme ölçümü eşlemesi |
| `cmd_q` | parser, imu | ctrl | Değerle kopya; 0 tick gönderim |
| `sensor_q` | parser | ctrl | Doluysa robotun en yeni örneği robot başına bir bekleyen yuvaya yazılır, eskisi geçersizleşir ve sayılır (`sensor_drop`, A19); yuva kuyruk açılınca gider |
| `diag_q` | parser | ctrl | Doluysa DIAG atılır + sayılır (`diag_q_drop`); 100 ms sonra yenisi gelir |
| Dünya modeli (`World`) | **yalnız ctrl** | - | Başka task doğrudan okumaz |
| `world_view_mb` | ctrl | display, tx | 1 öğe, overwrite / peek |
| `seismic_mb` | imu | display, tx | 1 öğe, overwrite / peek |
| `tx_ctrl_q` | ctrl, parser (NACK), supervisor (HEALTH olayı) | tx | Ret = sayaç + SAFE |
| USART1 TX + TX DMA + TX tamponu | `tx_task` | - | Tek sahip |
| SPI2 + DMA1 S3/S4 + IMU | `imu_task` | - | Tek sahip |
| LTDC, DMA2D, frame buffer'lar | `display_task` | LTDC donanımı (ön tampon) | Ön tampona yazılmaz |
| Sağlık kayıtları `HealthRecord[]` | her task yalnız kendi kaydı (`health_pulse`) | supervisor (kritik bölgede kopya) | Kısa kritik bölge |
| İz halkası `trace_ring` | ctrl, parser, supervisor (`trace_put`) | tx (`trace_take`) | A18 (10.12.2026): statik mutex `trace_mtx`, bekleme `LOCK_WAIT_MS` 2 ms ile sınırlı; alınamazsa kayıt düşer, `trace_lock_to` sayar. ISR yazmaz. Dolunca en eski üzerine yazılır, kayıp sayılır |
| Gecikme halkaları `lat` (karar örnekleri), `lat_rx` (rx→ayrıştırma örnekleri), en büyük değerler | `lat`: ctrl; `lat_rx`: parser (ikisi de `lat_add`) | tx (LAT, HEALTH B) | A18: statik mutex `lat_mtx` ikisini de korur, sınırlı bekleme; alınamazsa örnek düşer, `lat_lock_to` sayar. 11.12.2026'ya kadar tek halkaydı; 50 Hz'te rx örnekleri karar örneklerini eziyordu (H-114, `07_Algoritmalar` A-17). tx turda en çok bir LAT alır: önce `lat`, o boşsa `lat_rx` |
| İstatistik sayaçları | her sayacın tek yazarı (tablo `06_Fonksiyonlar`) | tx, display (anlık görüntü) | 32 bit okuma atomik; çok alanlı okuma kritik bölgede |
| IWDG | `watchdog_start` (açılış), supervisor (besleme) | - | Tek besleyici |
| Reset kaydı (BKPSRAM) | `boot_capture` (açılış), supervisor (`watchdog_note`, `boot_mark_healthy`), ctrl (`boot_clear_maint`), `fatal`/istisna | supervisor, tx | Sihirli sayı + CRC; task yazmaları kritik bölgede; her yazmadan sonra D-cache temizliği |
| `RecoveryChannel[i].req` / `.ack` | req: supervisor / ack: denetlenen task | karşı taraf | İki ayrı tek yazarlı sayaç (`09_Watchdog`) |

## 6. Durum makineleri

### 6.1 Sistem modu (yazar: ctrl)

```
BOOT ──(HELLO alındı)──▶ SYNC ──(WORLD_SYNC tamam)──▶ VALIDATE ──(çelişki yok/karantinaya alındı)──▶ READY
  ▲                        ▲                                                                         │
  │                        └──────────(bağlantı kaybı geri geldi, 200 ms kararlı; S12: her seferinde)──┤
reset                                                                                                 │
MAINT (≥3 ardışık IWDG reseti) ── yalnız HELLO/HEALTH/TRACE, MAINT_CLEAR ile BOOT'a                   │
SAFE  ◀── TX birikmesi > 300 ms / tx_ctrl_q dolu / değişmez ihlali ─────────────────────────────────── ┤
  └── kural dışı giriş / değişmez ihlali: hemen SYNC_REQ(RECOVERY) → SYNC → tam senkron → READY (H-102)
SAFE  ◀── A17 CPU açlığı (IDLE 3 ardışık 1 s penceresinde binde 50 altı); kalkınca SYNC_REQ(RECOVERY)
FAULT ◀── supervisor ACTION_STOP ya da açlık SAFE'i 10 s sürdü (REASON_STARVATION) (kilitli, IWDG reseti bekler)
```

| Mod | Yeni GRANT | Yeni iş ataması | Not |
|---|---|---|---|
| BOOT | Hayır | Hayır | Yeni oturum kimliği, hareket izni kapalı |
| SYNC | Hayır | Hayır | SYNC_REQ gönderildi, WORLD_SYNC parçaları bekleniyor |
| VALIDATE | Hayır | Hayır | Çelişkili robot/kaynak karantinaya |
| READY | Evet | Evet | Normal |
| SAFE | Hayır | Hayır | Bütün robotlara STOP (ALL, neden SAFE): robot yeni şeride / kavşağa girmez; ayrılmış kaynaklar bırakılmaz (TX tıkalıyken STOP ulaşmaz, robot yalnız izinli kaynaklarında ilerler). Bağlantı nedeniyle girildiyse bağlantı politikası çıkarır (A-14: neden kalkıp 200 ms kararlı olunca LINK senkronu; S12, 10.12.2026: önceden kısa SAFE'ten senkronsuz READY'ye dönülüyordu); A17 açlığıyla girildiyse açlık sürerken yeni JOB `NACK BUSY` alır, açlık kalkınca RECOVERY senkronu istenir; ihlalle girildiyse hemen tam senkron (RECOVERY) istenir (H-102: önceden çıkış yoktu) |
| MAINT | Hayır | Hayır | Operatör temizleyene kadar |
| FAULT | Hayır | Hayır | Besleme kesildi; reset gelir |

Bindirme bayrakları (READY içinde, ayrı değişkenler): `quake_level` (0/1/2), `imu_lost`, `display_lost`, `link_degraded`, `stall` (engel varken 30 s ilerleme yok, A-15; mod değişmez, hareket izni sürer). Ekranda "DEGRADED" etiketi bunlardan türetilir.

### 6.2 Kaynak (kutu / şerit / yuva) durumu

| Durum | Anlam | Sahip alanı |
|---|---|---|
| FREE | Boş | - |
| RESERVED | GRANT verildi, robot henüz girmedi (kavşak + çıkış şeridi, dar bölgede bütün zincir) | robot |
| OCCUPIED | Robot içinde | robot |
| UNCERTAIN | Sahibi UNKNOWN; karantina (zaman aşımıyla boşaltılmaz) | robot |

Düşen malzeme ya da hasar kaynak durumu değil, yolun özelliğidir: `edge_obs[e] = engel kimliği`. Engelli yolun araç şeritlerine yeni giriş yoktur (görevli YR hariç); güvenlik şeridine çekilmeye izin vardır. Böylece engelin önünde duran robotun şerit sahipliği bozulmadan sürer.

### 6.3 Robot durumu (kartın inancı)

`PARKED, TO_PICKUP, LOADING, TO_DROP, UNLOADING, TO_PARK, WAIT_GRANT, BLOCKED_AHEAD, IN_SAFETY_LANE, BACKOFF, STOPPED, UNKNOWN, QUARANTINED` ve yardımcı robotlar için `BASE, TO_SITE, CLEARING, INSPECTING, TO_RACK, RESTOCKING, TO_BASE`.

Konum (kartın inancı): kutu/yuva, araç şeridi (yön + şerit içi konum) ya da güvenlik şeridi (yön + konum). `08_Protokol` SENSOR `loc_kind`.

### 6.4 Deprem seviyesi (yazar: ctrl, kaynak: imu raporu)

```
L0 ──(M ≥ 3,5 en az 300 ms)──▶ L1 ──(M ≥ 5,5 en az 300 ms)──▶ L2
L1/L2 ──(M < 2,5 en az 2000 ms)──▶ L0 + deprem sonrası uzlaşma (SYNC_REQ reason=QUAKE)
L2 ──(M < 4,5 en az 1000 ms)──▶ L1
```

Ayrıntı ve M ölçeği: `11_IMU_Deprem`.

## 7. Zaman bütçesi (tasarım hedefi, ölçümle doğrulanacak)

| Zincir | Bileşenler | Bütçe |
|---|---|---|
| STOP_REQ son bayt ISR → STOP `tx_ctrl_q` | IDLE algılama (1 bayt süresi, 10 µs) + parser uyanma/ayrıştırma (≤ 2 ms, P4) + `cmd_q` bekleme (Ctrl en kötü tur 1 ms) + uygulama (≤ 0,2 ms) | **≤ 5 ms tasarım**, kabul ≤ 50 ms |
| Geçerli çerçeve → karar (`tx_ctrl_q`) | aynı + yeniden planlama (≤ 8 robot × 60 µs) | **≤ 10 ms tasarım**, kabul ≤ 100 ms |
| Bozuk çerçeve → sağlam çerçeve işlenir | SYNC arama, tur başına 64 B; bozuk 128 B en çok 2 tur | ≤ 5 ms, kabul ≤ 500 ms |
| Robot verisi kaybı → UNKNOWN | Ctrl 10 ms tikinde yaş kontrolü (eşik 400 ms) | ≤ 410 ms, kabul ≤ 500 ms |
| Deprem başlangıcı → hız sınırı GRANT/SPEED | DRDY blok 10 ms + 300 ms seviye tutma + Ctrl ≤ 10 ms | ≤ 330 ms |

UART hat süresi (alt sınır): `bayt × 10 / baud`. 128 B @ 1 Mbaud = 1,28 ms; @ 230 400 = 5,56 ms.

## 8. Bellek bütçesi (başlangıç tahmini, map dosyası + HWM ile doğrulanır)

**08.12.2026 (H-108):** bütün task'lar ve RTOS nesneleri statik bellekle yaratılır (`xTaskCreateStatic`, `xQueueCreateStatic`, `xStreamBufferCreateStatic`; kullanıcı kuralı, `05_RTOS_Nesneleri` 5.1). Aşağıdaki kalemler artık FreeRTOS heap'inde değil, `.bss`'tedir; ölçülen artış ürün Release'te +34 624 B. Heap (`configTOTAL_HEAP_SIZE`) ayrılmış durur ama hiç kullanılmaz.

Kullanıcı kararı: bağlayıcı betiği CubeMX'in ürettiği `STM32F746NGHX_FLASH.ld`'dir, değiştirilmez. Bu betikte tek bir `RAM` bölgesi vardır (0x2000_0000, 320 KB: DTCM 64 KB + SRAM1 240 KB + SRAM2 16 KB art arda). `.data`, `.bss` (FreeRTOS heap'i `ucHeap` dahil) baştan, MSP sondan yerleşir. Hangi değişkenin DTCM'e düştüğü bağlayıcı sırasına bağlıdır ve garanti edilmez; tasarım her iki duruma da dayanıklıdır (`03_Donanim` 4).

| Kalem | Hesap | Bayt | Yer |
|---|---|---|---|
| Task stack'leri | (512+768+512+1024+1024+1536+256) × 4 | 22 528 | `.bss` (statik) |
| TCB'ler | 7 × ~120 | 840 | `.bss` (statik) |
| `rx_stream` | 2048 + 1 + yapı | 2 100 | `.bss` (statik) |
| `rx_ts_q` | 32 × 8 | 256 | `.bss` (statik) |
| `cmd_q` | 16 × 128 | 2 048 | `.bss` (statik) |
| `sensor_q` | 64 × 22 (A3: 8 robot × 100 Hz) | 1 408 | `.bss` (statik) |
| `diag_q` (A5) | 16 × 4 | 64 | `.bss` (statik) |
| `trace_mtx`, `lat_mtx` (A18) | 2 × `StaticSemaphore_t` | ≈ 160 | `.bss` (statik) |
| `tx_ctrl_q` | 32 × 128 | 4 096 | `.bss` (statik) |
| `world_view_mb` | 1 × ~200 (`10_Ekran` 5) | 200 | `.bss` (statik) |
| `seismic_mb` | 1 × ~150 (`11_IMU_Deprem` 6) | 150 | `.bss` (statik) |
| `ls_mb` (K-27) | 1 × 32 | 32 | `.bss` (statik) |
| mbedTLS havuzu (K-27) | 4 × 296 (`ls_calloc`) | 1 184 | `.bss` (heap değil; çalışırken tahsis yok) |
| Kuyruk yapıları | 6 × ~80 | 480 | `.bss` (statik) |
| **Statik RTOS belleği toplamı** | | **≈ 33 300** (ölçülen +34 624) | `.bss`. Heap `configTOTAL_HEAP_SIZE = 48 KB` (CubeMX FreeRTOS ayarı, `.bss`) ayrılmış durur, kullanılmaz: boş heap 0 / 0 okunur |
| UART RX DMA tamponu | 1024, 32 B hizalı | 1 024 | `.bss`; önbellek bakımıyla (`03_Donanim` 4) |
| UART TX DMA tamponu | 128, 32 B hizalı | 128 | `.bss`; önbellek bakımıyla |
| SPI DMA tamponları | 2 × 512 (1 + 36×14 = 505 → 32'nin katına) | 1 024 | `.bss`; önbellek bakımıyla |
| Gecikme halkaları `lat`, `lat_rx` (H-114) | 2 × `LatRing` (64 × 4 B örnek + 64 × 1 B tür + 3 × 4 B sayaç = 332 B) | 664 | `.bss` (11.12.2026'ya kadar tek halka, 332) |
| MSP (ISR stack) | CubeMX `_Min_Stack_Size` | 2 048 | RAM sonu |
| Dünya modeli + dispatcher + iş kuyruğu | 63 kaynak, 8 robot | ≈ 4 500 | `.bss` |
| İz halkası | 512 kayıt × 14 B | 7 168 | `.bss` |
| Reset kaydı | `ResetRecord` 96 B | 96 | **Yedek SRAM (BKPSRAM, 0x4002_4000)**, sistem resetinde korunur (`09_Watchdog` 6) |
| Frame buffer × 2 | 480×272×2 × 2 | 522 240 | SDRAM (sabit adres, işaretçiyle) |
| Arka plan katmanı | 480×272×2 | 261 120 | SDRAM |
| Font/sprite atlası (A8) | | ≈ 64 000 | SDRAM (Flash'tan açılışta kopyalanır) |

Çalışma başladıktan sonra hiçbir dinamik tahsis yapılmaz (şartname slayt 11). Kuyruk depoları sabit "tampon havuzu"dur; dolunca davranış `05_RTOS_Nesneleri` tablosundadır. SDRAM bağlayıcıda tanımlı değildir; `app_config.h` içindeki sabit adreslerle (`SDRAM_FB0 = 0xC000_0000` …) kullanılır.

## 9. Dizin yapısı (kodlama başlangıcı)

```
RTOS_Final_Project/
  RTOS_Final_Project.ioc            CubeMX (ayarlar 03_Donanim'a göre; kullanıcı ekler)
  Core/ Drivers/ Startup/           CubeMX üretimi (dokunulmaz; yalnız onaylı USER CODE satırları)
  Middlewares/Third_Party/FreeRTOS/ CubeMX FreeRTOS ara katmanı (CMSIS-RTOS2), heap_4
  STM32F746NGHX_FLASH.ld            CubeMX bağlayıcı betiği (değiştirilmez)
  App/
    Inc/  app.h app_types.h board.h layout_gen.h protocol.h frame.h crc16.h world.h planner.h
          dispatch.h reserve.h deadlock.h reconcile.h dedup.h link_policy.h quake_ctrl.h inject.h
          seismic.h attitude.h imu_spi.h imu_types.h health_policy.h
          watchdog.h health.h trace.h stats.h display.h gfx.h uart_link.h app_config.h
    Src/  app.c app_isr.c board.c uart_link.c parser_task.c frame.c crc16.c protocol.c dedup.c
          ctrl_task.c world.c reserve.c planner.c dispatch.c deadlock.c reconcile.c quake_ctrl.c
          link_policy.c inject.c tx_task.c telemetry.c trace.c stats.c
          imu_task.c imu_spi.c attitude.c seismic.c display_task.c gfx.c scene.c
          supervisor_task.c health.c health_policy.c watchdog.c prio_lab.c
  tests/host/                       saf modüllerin host testleri (gcc -std=c11 -Wall -Wextra -Werror)
  tests/hil/                        Python + pyserial kart testleri
  pc/                               HTML simülatör + ayna (Web Serial)
  tools/layout.json, tools/gen_layout.py
  docs/                             bu plan
```

CubeMX ile entegrasyon noktaları. `.ioc` eklenince her biri tam satır ve yeriyle kullanıcı onayına sunulur:

1. `Core/Src/main.c` `USER CODE BEGIN 1`: `boot_capture();` (HAL_Init'ten önce, reset bayrakları temizlenmeden).
2. `Core/Src/main.c` `USER CODE BEGIN SysInit`: `watchdog_start();` (saat kurulduktan hemen sonra; CubeMX init'leri de bekçi altında, `09_Watchdog` 4.3).
3. `Core/Src/main.c` `USER CODE BEGIN 2`: `app_start();` (çevre birimleri hazır; RTOS nesnelerini ve task'ları yaratır, geri döner). Scheduler'ı CubeMX'in ürettiği `osKernelStart()` başlatır. Uygulamanın bütün task ve nesneleri statik bellekle yaratılır (08.12.2026, `05_RTOS_Nesneleri` 5.1). CubeMX'in varsayılan task'ı (`defaultTask`) listeden silinemediği için `.ioc`'de en düşük öncelikte ve statik bellekli durur, ilk çalışmada kendini siler (`App/Src/app.c`, `18_Bringup` 3).
4. `Core/Src/stm32f7xx_it.c` `USER CODE BEGIN HardFault_IRQn 0`: `fault_note();` (kullanıcı onayladı: handler CubeMX'indir, yalnız neden kaydı eklenir; `09_Watchdog` 7.8).
5. Proje ayarları: `App/Inc` include yolu, `App/Src` kaynakları, Release profilinde `-O2`. Bağlayıcı betiğine dokunulmaz.
6. Kesme handler'ları CubeMX'indir: `stm32f7xx_it.c` IRQ'ları HAL'e yönlendirir; HAL callback'leri (`__weak`) `App/Src/app_isr.c` içinde yazılır. USART1 IDLE için `HAL_UARTEx_RxEventCallback` kullanılır (H6 ile aynı yöntem). SVC/PendSV/SysTick'i CubeMX FreeRTOS ara katmanı bağlar; HAL zaman tabanı SysTick dışında bir zamanlayıcıdır (CubeMX bunu ister; TIM6 önerilir).
7. FreeRTOS kancaları (`vApplicationStackOverflowHook`, `vApplicationMallocFailedHook`) CubeMX'in `freertos.c` içinde `__weak` ürettiği taslakların yerine `App/Src/board.c` içinde yazılır; `.ioc` gelince üretilen dosyada `__weak` olduğu doğrulanır (V-07).

**Durum (04.12.2026):** `.ioc` kuruldu ve 1–7 uygulandı (kullanıcı onayı, `docs/18_Bringup` 3). Farklar: (a) CubeMX kancaları `__weak` değil, `freertos.c` `USER CODE 4/5` bloğunun içinde üretti; bloklardan `board_stack_overflow()` / `board_malloc_failed()` çağrılır. (b) CubeMX `defaultTask`'ı silmeye izin vermedi; en düşük öncelikte, gövdesi `App/Src/app.c`'de kendini siler. (c) `osKernelInitialize()` `USER CODE 2`'den sonra çağrılır (belgedeki sırayla aynı). (d) `HAL_Delay` / HAL zaman aşımı kullanan açılış işleri (SDRAM, RNG) ilk RTOS nesnesinden önce yapılır: scheduler'dan önce ilk kritik bölge BASEPRI'yi 5'te bırakır, TIM6 tiki durur. Uygulayan betik: `tools/cubemx/apply_user_code.py`.

**Sonradan eklenen onaylı satırlar (06.12.2026), ikisi de `Core/Inc/FreeRTOSConfig.h` `USER CODE BEGIN Defines`:** (8) K-29 task başına CPU payı: `configGENERATE_RUN_TIME_STATS 1` ve sayaç makroları (`rtstats_timer_init`, `rtstats_counter`, TIM2 1 MHz), 5 satır + açıklama. (9) TICK-01 tick kancası: `#undef configUSE_TICK_HOOK` + `#define configUSE_TICK_HOOK 1` + açıklama; kancanın gövdesi `App/Src/app_isr.c` `vApplicationTickHook` → `product_tick_isr` (ctrl'ye 10 tickte bir `BIT_TICK`). `.ioc`'te `USE_TICK_HOOK` 0 kalır; CubeMX yeniden üretince USER CODE korunur, `cmsis_os2.c`'nin boş zayıf kancası bizimkiyle ezilir. `tools/cubemx/apply_user_code.py --check` iki bloğu da denetler (KUR-01).
