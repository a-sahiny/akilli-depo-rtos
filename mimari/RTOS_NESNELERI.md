# 05 · RTOS Nesneleri: Seçim, Kullanım ve Sınırlar

Kural (kullanıcı): yalnız RTOS_Bootcamp_Doc deposunda anlatılan RTOS nesneleri kullanılır. Dışına çıkılan her API bu dokümanın 6. bölümünde ayrıca gerekçelendirilir.

Envanter kaynağı: `RTOS_Bootcamp_Doc` taraması (HTML's/01–12, Hafta_1–8, Bootcamp_Bitirme_Projesi). Kısaltmalar: `HTML 05` = `HTML's/05_queue_mekanizmalari.html`, `H5 S21` = Hafta 5 sunumu 21. slayt.

**FreeRTOS'un kaynağı (kullanıcı kararı):** CubeMX FreeRTOS ara katmanı (`Middlewares/Third_Party/FreeRTOS`, CMSIS-RTOS2 sarmalayıcısıyla). Uygulama kodu sarmalayıcıyı kullanmaz, doğrudan FreeRTOS API'sini çağırır (ders nesneleri ve ders dili aynen kalır). Sarmalayıcıdan yalnız CubeMX'in `main.c`'de ürettiği `osKernelInitialize()` / `osKernelStart()` çalışır. `xTaskCreate` stack'i **word**, CubeMX'in `osThreadNew` stack'i **bayt** cinsindendir; bu projede yalnız `xTaskCreate` kullanılır. CubeMX'in varsayılan task'ı (`defaultTask`) silinir.

**Açık nokta V-07:** CubeF7 paketindeki FreeRTOS sürümü `.ioc` eklenince okunur. İndeksli task bildirimleri FreeRTOS 10.4.0 ile gelmiştir. Sürüm ≥ 10.4 ise 2.2'deki indeksli tablo uygulanır; daha eskiyse 2.2'deki "tek değer" sütunu uygulanır. Bu seçim yalnız bildirim çağrılarını değiştirir, task'ların davranışını değiştirmez.

## 1. Ders kapsamı özeti ve bu projedeki kararı

| Nesne / API | Derste | Bu projede | Neden |
|---|---|---|---|
| `xTaskCreate`, `xQueueCreate`, `xStreamBufferCreate`, `xSemaphoreCreate…` (dinamik) | HTML 03, 05, 06, 08; tüm haftalar | **Kullanılmaz** (kullanıcı kuralı, 08.12.2026) | RTOS nesneleri yalnız statik oluşturulur; 08.12.2026'ya kadar uygulama dinamik oluşturuyordu (init'te, scheduler'dan önce) |
| `xTaskCreateStatic`, `xQueueCreateStatic`, `xStreamBufferCreateStatic`, `xSemaphoreCreateBinaryStatic` / `MutexStatic` / `CountingStatic` | HTML 03 (anlatım) | **Kullanılır**: bütün task ve nesneler (ürün 6 task + 15 nesne, bring-up 6 + 7, `PRIO_LAB` 5 + 11; CubeMX `defaultTask` da statik) | Bellek derlemede `.bss`'te ayrılır, heap'ten alınmaz; boyut bağlayıcı çıktısında görünür, açılışta tahsis hatası olamaz. Bkz. 5.1 |
| `xTaskDelayUntil` / `vTaskDelay` | HTML 04 | **Kullanılır** | Sabit periyot: supervisor, display. Servis döngüsü: yok (hepsi olay güdümlü) |
| Queue (`xQueueSend/Receive`, FromISR) | HTML 05, H3–H8 | **Kullanılır** | İş/kayıt taşıma: `cmd_q`, `sensor_q`, `diag_q`, `quake_q`, `tx_ctrl_q`, `rx_ts_q` |
| 1 öğeli mailbox (`xQueueOverwrite` + `xQueuePeek`) | HTML 05, H4 `mailbox_example` | **Kullanılır** | "Son değer" akışı: `world_view_mb`, `seismic_mb` |
| `xQueueSendToFront` | HTML 05 (açlık uyarısı) | Kullanılmaz | Acil mesaj için ayrı kuyruk/kanal tercih edilir (HTML 05) |
| StreamBuffer | HTML 08, H5–H8 | **Kullanılır** | Bayt akışı: `rx_stream` |
| MessageBuffer | Yalnız karşılaştırma tabloları | Kullanılmaz | API anlatılmadı; gereken yerlerde Queue yeterli |
| Task notification (indeksli) | H5 S15–S21 | **Kullanılır** | "İş var"/tamamlanma sinyali; veri taşımaz |
| Binary semaphore | HTML 06, H8 | **Yalnız `PRIO_LAB` profilinde** | Şartname slayt 10 deneyi (öncelik tersinmesi karşılaştırması) |
| Mutex | HTML 06, H4, H8 | **Kullanılır**: üründe `trace_mtx`, `lat_mtx` (A18, 10.12.2026); `PRIO_LAB` deneyinde `lab_mutex` | İz halkası (ctrl, parser, supervisor yazar; tx okur) ve gecikme halkaları çok yazarlı; gecikme tarafında 11.12.2026'dan beri iki halka tek `lat_mtx` altında (H-114): `lat` karar örnekleri (ctrl yazar), `lat_rx` rx→ayrıştırma örnekleri (parser yazar), tx ikisini de okur; bekleme sınırlı (`LOCK_WAIT_MS` 2 ms), dolarsa kayıt düşer ve `trace_lock_to` / `lat_lock_to` sayar. Öncelik mirası ile düşük öncelikli yazar kilitteyken üstteki task uzun beklemez |
| Counting semaphore | HTML 10–11, H6, H8 | **Yalnız `PRIO_LAB` profilinde** (kapılar) | H8 `sync_lab.c` koordinatör kalıbı |
| Recursive mutex | H8 S16 uyarı | Kullanılmaz | "Genel çözüm değildir" |
| Event group | HTML 09–10 | Kullanılmaz | Hiçbir task bir koşulu **beklemiyor**; durum bayrakları tek yazarlı ve yalnız okunuyor (HTML 09 kuralı: bekleme yoksa tek yazarlı bayrak yeterli) |
| Queue set | Yok (yalnız "üye olamaz" notu) | Kullanılmaz | Kapsam dışı; yerine "önce kuyruğa koy, sonra bildir" kalıbı |
| Software timer | Yok (`configUSE_TIMERS 0`), H7 S13 uyarı | Kullanılmaz | Koşulsuz timer besleme kanıt değildir; periyodik iş task'larda |
| Kritik bölge (`taskENTER/EXIT_CRITICAL`) | H7 S5/S9, H8 S13–S14 | **Kullanılır** | Çok alanlı kısa güncelleme: sağlık kaydı, sayaç anlık görüntüsü (iz ve gecikme halkaları 10.12.2026'dan beri mutex'le, A18) |
| `vTaskSuspendAll` | H6 S23, H8 S14 | Yalnız `PRIO_LAB` (H8 kapı kalıbı) | Üründe gerek yok |
| `vTaskSetTimeOutState` / `xTaskCheckForTimeOut` | H4 S9 | **Kullanılır** | WORLD_SYNC çok parçalı alımında tek kalan bütçe |
| `uxTaskGetStackHighWaterMark` | HTML 03 | **Kullanılır** | HEALTH raporu |
| `xPortGetFreeHeapSize` / `xPortGetMinimumEverFreeHeapSize` | HTML 03, 10, H6 | **Kullanılır** | HEALTH raporu |
| `vTaskDelete` / `vTaskSuspend` / `vTaskResume` | H7–H8 (kısıtlı), uyarılı | Kullanılmaz | Kaynak tutan task silinmez (şartname slayt 13); toparlanma kooperatif |
| `vTaskPrioritySet` | HTML 04 uyarı | Yalnız `PRIO_LAB` kayıt için `uxTaskPriorityGet` | Üründe çalışma anında öncelik değişmez |
| Hook'lar: malloc-failed, stack-overflow | HTML 03 | **Kullanılır** | `fatal()` çağırır |
| `configASSERT` → `fatal()` | Tüm haftalar | **Kullanılır** | Tek ölüm noktası |

## 2. Ürün yapılandırmasındaki nesneler

### 2.1 Kuyruklar ve tamponlar

| Nesne | Tür | Kapasite × öğe | Yazar → Okur | Gönderim bekleme | Alım bekleme | Dolunca | Kapasite türetilişi |
|---|---|---|---|---|---|---|---|
| `rx_stream` | StreamBuffer, trigger 1 | 2048 B | `uart_rx_drain` (ISR) → parser | ISR: 0 | 20 ms | Kısa yazma → `rx_drops++`, `rx_loss_epoch++`; parser kayıptan sonra çerçeveyi atar | 1 Mbaud = 100 000 B/s; parser'ın en uzun aç kalma süresi 10 ms (P4 üstünde yalnız IMU+supervisor, her biri < 0,2 ms) → 1000 B + %100 burst payı = 2048 |
| `rx_ts_q` | Queue | 32 × `RxStamp` (8 B) | ISR → parser | ISR: 0 | 0 (parser bayt alınca boşaltır) | `rx_ts_drops++`; o baytlara düşen çerçevenin gecikme örneği "geçersiz" işaretlenir (0 yazılmaz) | Boşaltma başına 1 kayıt; 10 ms'de en çok ~25 IDLE (çerçeve başına bir) |
| `cmd_q` | Queue | 16 × `CmdMsg` (128 B) | parser, imu → ctrl | 0 | ctrl tur başında tamamı (0) | Parser: `cmd_q_full++` + NACK `BUSY` (PC aynı SEQ ile tekrar dener). IMU: rapor "bekliyor" bayrağında tutulur, sonraki blokta tekrar | Bir turda gelebilecek komut patlaması: 7 RELEASE + 7 EVENT ≈ 14; ctrl turu ≤ 10 ms |
| `sensor_q` | Queue | 64 × `SensorMsg` (22 B: konum kaynağı, ilerleme, durum; A4 ile x/y cm, yön, hız) | parser → ctrl | 0 | ctrl tur başında en çok 32 öğe (`SENSOR_PER_TURN`, 0) | Konum kaybolmaz (A19): robotun en yeni örneği parser'daki bekleyen yuvaya yazılır, yuvada eski örnek varsa yenisiyle değişir ve `sensor_q_drop++`; yuvalar her parser turunda robot sırasıyla kuyruğa boşaltılır | 8 robot × 100 Hz (A3, en yüksek seçenek) = 10 ms'de 8; ctrl 10 ms'de bir boşaltır; 64 = 8 tam tur pay |
| `diag_q` | Queue | 16 × `DiagMsg` (4 B: robot, `DF_*` arıza bitleri, en yüksek hız) | parser → ctrl | 0 | ctrl turunda SENSOR'lerden sonra en çok 8 öğe (`DIAG_PER_TURN`, 0) | Atılır, `diag_q_drop++` (A19: arıza durumu 100 ms'de yeniden gelir, konumdan önemsiz) | 8 robot × 10 Hz = 80/s; ctrl turu başına ~1; 16 = 2 tam robot turu |
| `tx_ctrl_q` | Queue | 32 × `OutMsg` (128 B) | ctrl, parser, supervisor → tx | 0 | tx tur başında tamamı (0) | `tx_ctrl_full++`, ctrl **SAFE** moda geçer. STOP için `stop_pending` bayrağı: her turda tekrar kuyruğa konur (sessizce düşmez) | Deprem sonrası en kötü: 7 × (ROUTE + GRANT + SPEED) + 7 ACK ≈ 28 |
| `world_view_mb` | Queue (1 öğe) | 1 × `WorldView` (~136 B) | ctrl → display, tx | `xQueueOverwrite` | `xQueuePeek(0)` | Üzerine yazılır (son değer) | "Son değer" akışı |
| `seismic_mb` | Queue (1 öğe) | 1 × `SeismicView` (~150 B) | imu → display, tx | `xQueueOverwrite` | `xQueuePeek(0)` | Üzerine yazılır | "Son değer" akışı |
| `ls_mb` (K-27) | Queue (1 öğe) | 1 × `LsHandoff` (32 B: `N_pc`, `N_kart`, oturum anahtarı) | parser → tx | `xQueueOverwrite` | `xQueueReceive(0)` yalnız HELLO_RSP gönderirken | Üzerine yazılır: art arda iki HELLO'da sonuncusu geçerli (PC de yalnız son `N_pc`'ye cevap kabul eder) | El sıkışmanın tek devri: kartın alan ucu (parser) HELLO'yu doğrulayınca yeni anahtara geçer, gönderen uç (tx) HELLO_RSP'yi mühürlerken bu kayıtla geçer. Anahtar iki task arasında paylaşılan değişken olarak durmaz |

**Gerçekleşen (06.12.2026, `App/Src/product.c`).** Tablodaki nesneler aynı kapasiteyle yaratıldı; plandan üç fark var, üçü de ders nesneleri içinde kalır:

| Fark | Neden |
|---|---|
| imu → ctrl deprem olayı `cmd_q` yerine ayrı `quake_q` (Queue 4 × 3 B) + `BIT_QUAKE` | `cmd_q` öğesi 128 B'lık PC komutu; 3 baytlık olay için aynı kuyruk ve aynı tekrar algılama yolu gereksiz. Dolunca imu olayı bir sonraki blokta yeniden verir (`ctrl_retries`) |
| `world_view_mb` → `view_mb` (Queue 1 öğe, ~330 B): SCENE_R/S + panel yükleri ve ctrl sayaçları | tx HEALTH için ctrl'un dünyasına dokunmaz; sayaçlar 20 Hz'lik kopyadan okunur (04_Mimari 5: World'ü yalnız ctrl okur) |
| `tx_ctrl_q` yazarları: ctrl, parser (NACK), imu (QUAKE çerçevesi), supervisor (FAULT STOP) | Her yazarın kabul / ret sayacı kendisinin (`enq[]`, `rej[]`); `tx_pending` kararı bu sayaçlardan (`uxQueueMessagesWaiting` yalnız gözlem) |

Ölçülen boşluk (HIL-01, 120 s, HEALTH sayfa B; 06.12.2026, şifreli bağlantıyla): stack'te hiç kullanılmamış word — parser 544 / 768, ctrl 1733 / 2048, tx 697 / 1024, imu 617 / 768, display 527 / 640, supervisor 432 / 512; heap boş 14 912 B / 48 KB, bütün koşu boyunca sabit (TASKS çerçevesi her saniye ölçer: çalışırken tahsis yok). HEALTH A'daki en düşük boş (14 288 B) bundan 624 B azdır: CubeMX'in `defaultTask`'ı açılışta kendini siler, belleğini IDLE geri verir (bir kerelik). Parser stack'i 512 → 768 word: zarfı açarken GCM bağlamı ve 101 B düz yük tamponu (önceki ölçüm 397 / 512 idi). Kuyruk yüksek suları: `rx_stream` 64 B, `rx_ts_q` 2, `cmd_q` 1, `sensor_q` 1, `tx_ctrl_q` 3. Stack'ler küçültülmedi (ctrl'da 1 KB'tan fazla pay var; deprem ve kilitlenme yolları HIL'de az koştu).

Not: iş kuyruğu (≥ 20 bekleyen iş, şartname slayt 3) RTOS kuyruğu değildir; ctrl'un özel verisidir (`dispatch.c`, 32 iş). Tek sahip olduğu için kilit gerekmez.

### 2.2 Görev bildirimleri (indeks haritası)

**V-07 kapandı (04.12.2026):** STM32CubeF7 V1.17.4'teki FreeRTOS **10.2.0**'dır (`Middlewares/Third_Party/FreeRTOS/Source/include/task.h`). İndeksli bildirim ve `ulTaskNotifyValueClear` yoktur: tablonun son sütunu (tek değer, bitler) geçerlidir. Bu sürümde bit beklemesi için kural: uyanınca ilgili kuyruk **tamamen** boşaltılır (bildirim durumu temizlenince değerdeki bit bekleyen işin kanıtı değildir); geçmiş bir aktarımın biti, yeni aktarım başlamadan `xTaskNotifyWait(0, BIT, &v, 0)` döngüsüyle tüketilir (`App/Src/bringup.c` tx_task, `hw_imu.c` spi_xfer).

FreeRTOS ≥ 10.4 olsaydı: `configTASK_NOTIFICATION_ARRAY_ENTRIES = 3`. İndeks 0 StreamBuffer iç sinyalleşmesine bırakılır (H5 S21). Her indeks tek anlam taşır.

| Alıcı task | İndeks 1 | İndeks 2 | FreeRTOS < 10.4 ise: tek değer, yalnız bitler (`eSetBits` + `xTaskNotifyWait`) |
|---|---|---|---|
| ctrl | **Bitler** (`eSetBits` + `xTaskNotifyWaitIndexed`): `BIT_INPUT` (parser), `BIT_QUAKE` (imu), `BIT_TICK` (tick kancası, 10 ms; TICK-01) | - | `BIT_INPUT`, `BIT_QUAKE`, `BIT_TICK` (aynı) |
| tx | **Bitler**: `BIT_CTRL` (tx_ctrl_q'ya öğe kondu) | **Sayaç** (`vTaskNotifyGiveIndexedFromISR` + `ulTaskNotifyTakeIndexed`): DMA TC tamamlandı | `BIT_CTRL`, `BIT_TC`; tek DMA aktarımı sürdüğünden TC sayısı en çok 1'dir, bit yeterlidir |
| imu | **Sayaç**: DRDY grubu hazır (EXTI ISR) | **Bitler**: `SPI_DONE`, `SPI_ERROR` (SPI DMA callback'leri) | `BIT_DRDY`, `BIT_SPI_DONE`, `BIT_SPI_ERR`; kaçan DRDY grubu FIFO sayacından anlaşılır (`imu_drdy_missed`) |
| display | **Sayaç**: DMA2D işi bitti | **Sayaç**: LTDC reload (VSYNC) oldu | `BIT_DMA2D`, `BIT_VSYNC` |

Tek değerli sürümde StreamBuffer de task'ın bildirim değerini kullanır; parser'a uygulama bildirimi gönderilmediği için çakışma olmaz.

Kurallar:

- Önce veri kuyruğa konur, gönderim başarılıysa bildirim verilir ("bildirim var, veri yok" olmaz; H5 ödev).
- Bitler ayrı `if` ile işlenir; bit olay sayısı değildir, uyanınca kuyruk **tamamen** boşaltılır.
- Parser yalnız `rx_stream` üzerinde bekler; ona bildirim gönderilmez (StreamBuffer indeks 0'ı kullanır, H5 S21–S22).
- Supervisor'ın toparlanma isteği bildirimle taşınmaz: task başına tek yazarlı istek/onay sayaç çifti (`RecoveryChannel`, H8 `recovery_ack` kalıbı) kullanılır ve her task döngüsünde (≤ 50 ms) kontrol eder. Neden: imu ve display'in iki uygulama indeksi de dolu; beş task için tek tip, ek RTOS nesnesi gerektirmeyen mekanizma. Ayrıntı `09_Watchdog` bölüm 6.

### 2.3 Kritik bölgeler

| Yer | İçerik | En kötü süre | Neden kuyruk değil |
|---|---|---|---|
| `health_pulse()` | heartbeat++, zaman, (iş varsa) done++, zaman | < 1 µs | Çok alanlı tek kayıt (H7 S9) |
| supervisor anlık görüntü | 6 `HealthRecord` kopyası | < 2 µs | Tutarlı kopya, karar kopya üzerinden |
| ~~`trace_put()`~~ | 10.12.2026'dan beri kritik bölge değil: `trace_mtx` ile korunur (A18, 2.1 Mutex satırı) | | İz halkası ve gecikme halkaları (`lat`, `lat_rx` (H-114), `f2d_max_us`) mutex'le; bekleme `LOCK_WAIT_MS` ile sınırlı, dolarsa kayıt düşer (`trace_lock_to`, `lat_lock_to`, HEALTH B bayt 46..49) |
| `stats_snapshot()` | ~40 sayaç kopyası | < 3 µs | Tutarlı rapor |
| parser kayıp kontrolü | `rx_loss_epoch` karşılaştırma + `xStreamBufferReset` | < 2 µs | H7 `serial_rx_read` kalıbı |
| `ls_calloc` / `ls_free` (K-27) | mbedTLS'in 4 bloklu statik havuzunda boş blok arama ve işaretleme (döngü 4 adım, sabit) | < 1 µs | İki task aynı havuzdan GCM bağlamı alır (parser HELLO'da alan ucun, tx HELLO_RSP'de gönderen ucun oturum anahtarını kurar); kilit yalnız işaretleme için, şifreleme kilit dışında |
| `tm_begin` / `tm_end` / `tm_take` (K-29) | task başına süre kaydı (birkaç toplama) ve tx'in saniyelik pencere kopyası + sıfırlama | < 2 µs | Kayıt başına tek yazar (kendi task'ı), okuyan tx: tutarlı pencere kopyası |

Kritik bölge içinde bloklayan çağrı, UART, döngü (sabit küçük kopya hariç), `snprintf` yoktur. Cortex-M7 r0p1 portunda kritik bölge BASEPRI ile yalnız öncelik ≥ 5 kesmeleri maskeler.

## 3. Bekleme süreleri (timeout) tablosu

| Çağrı | Değer | Türetilişi |
|---|---|---|
| parser `xStreamBufferReceive` | 20 ms | Yarım çerçeve zaman aşımı kontrolü (`FRAME_IDLE_MS = 20`) ve sağlık heartbeat'i (≤ 600 ms sınırın çok altında) |
| ctrl `xTaskNotifyWait` | süresiz (`portMAX_DELAY`) | 10 ms tik kesmeden gelir (tick kancası her 10 tickte `BIT_TICK`, 06.12.2026, TICK-01); kalan süre hesabı yok. Bağımsız denetim: ctrl dönmezse heartbeat durur → supervisor toparlanma ister → olmazsa IWDG (`09_Watchdog` 7). Önceki "bir sonraki tike kalan süre" beklemesi, süre okunduktan sonra bloklamadan önce araya giren task'la bir tick geç uyanabiliyordu (`12_Performans` 10) |
| tx `xTaskNotifyWaitIndexed` (idx1) | bir sonraki telemetri zamanına kalan süre (≤ 50 ms) | SCENE 20 Hz |
| tx `ulTaskNotifyTakeIndexed` (idx2, TC) | 5 ms | 128 B @ 1 Mbaud = 1,28 ms; ×4 pay. Zaman aşımında `HAL_UART_AbortTransmit`, `tx_timeouts++` |
| imu DRDY bekleme (idx1) | çıkış periyodu + 10 ms = 20 ms | H6 `Imu_WaitDrdy` |
| imu SPI bekleme (idx2) | 5 ms | H6 `APP_IMU_SPI_TIMEOUT_MS` |
| display DMA2D bekleme (idx1) | 10 ms | Tam ekran kopya < 3 ms ölçüm hedefi ×3 |
| display VSYNC bekleme (idx2) | 25 ms | Kare 16,9 ms (59,3 Hz) + pay |
| Tüm `xQueueSend` (task→task) | 0 | Gönderen kendi çizelgesini korur; ret sayılır (H4 S16) |
| WORLD_SYNC toplam bütçe | 2000 ms (`vTaskSetTimeOutState`) | Parça başına yeni timeout verilmez (H4 S9); aşılırsa SYNC_REQ yeniden, `sync_timeouts++` |

`portMAX_DELAY` üründe kullanılmaz: her task'ın sağlık heartbeat'i atabilmesi için bütün beklemeler sonludur.

## 4. ISR → task kuralları

Her ISR/callback sırası: kaynağı doğrula → `BaseType_t woken = pdFALSE;` → FromISR ile veri/sinyal → dönüşü kontrol et, kaybı say → gerekiyorsa yeniden kur (başarısızsa bayrak) → `portYIELD_FROM_ISR(woken)`. Hepsi `App/Src/app_isr.c` içindedir.

| ISR / callback | FromISR çağrıları | Kayıp sayacı |
|---|---|---|
| `HAL_UARTEx_RxEventCallback` (USART1 IDLE, DMA HT/TC) | `xStreamBufferSendFromISR`, `xQueueSendFromISR(rx_ts_q)` | `rx_drops`, `rx_ts_drops` |
| `HAL_UART_ErrorCallback` (USART1) | - (yalnız sayaç ve `rx_rearm` bayrağı) | `rx_errors` |
| `HAL_UART_TxCpltCallback` | `vTaskNotifyGiveIndexedFromISR(tx, 2)` | - |
| `HAL_GPIO_EXTI_Callback` (PG6) | `vTaskNotifyGiveIndexedFromISR(imu, 1)` | `imu_drdy_missed` (bekleyen değer > 1) |
| `HAL_SPI_TxRxCpltCallback` / `ErrorCallback` | `xTaskNotifyIndexedFromISR(imu, 2, SPI_DONE/ERROR, eSetBits)` | - |
| `HAL_DMA2D` XferCplt / XferError | `vTaskNotifyGiveIndexedFromISR(display, 1)` | `dma2d_errors` |
| `HAL_LTDC_ReloadEventCallback` | `vTaskNotifyGiveIndexedFromISR(display, 2)` | - |
| `vApplicationTickHook` (SysTick içinde, her tick = 1 ms; ürün profili, `app_isr.c` → `product_tick_isr`) | her 10 tickte `xTaskNotifyFromISR(ctrl, BIT_TICK, eSetBits)`; önce `ctrl_ticks_given` artar | - (bit kaybolmaz; ctrl bir turda birden çok tik görürse fazlası `ctrl_overrun`) |

## 5. FreeRTOSConfig.h (ürün profili)

Kullanıcı kararı (04.12.2026): FreeRTOS CubeMX ara katmanından, **CMSIS_V2** arayüzüyle. CubeMX bu arayüzde aşağıda "CubeMX zorlar" diye işaretli değerleri değiştirtmez; uygulama doğrudan FreeRTOS API'sini kullandığı ve bu özellikleri çağırmadığı için davranış değişmez. Gerçekleşen değerler `Core/Inc/FreeRTOSConfig.h` içindedir (`docs/18_Bringup` 2).

| Makro | Değer | Not |
|---|---|---|
| `configUSE_PREEMPTION` | 1 | |
| `configUSE_TIME_SLICING` | 1 | Eşit öncelikli task yok; zararsız |
| `configCPU_CLOCK_HZ` | `SystemCoreClock` | 216 MHz |
| `configTICK_RATE_HZ` | 1000 | ms çözünürlük; `pdMS_TO_TICKS` |
| `configMAX_PRIORITIES` | **56** (CubeMX zorlar; plan 7) | Uygulama 1..6 kullanır; hazır listeleri ~1 KB fazla RAM |
| `configMINIMAL_STACK_SIZE` | 256 | word |
| `configTOTAL_HEAP_SIZE` | 48 × 1024 | `ucHeap` `.bss`'te, bağlayıcının koyduğu yerde (CubeMX bağlayıcısı değiştirilmez). 08.12.2026'dan beri hiçbir şey heap kullanmaz (5.1): sayaçlar 0 / 0 |
| `configUSE_TASK_NOTIFICATIONS` | 1 | |
| `configTASK_NOTIFICATION_ARRAY_ENTRIES` | yok (FreeRTOS 10.2.0) | V-07 kapandı: tek değer + bitler (2.2) |
| `configUSE_MUTEXES` | **1** (CubeMX zorlar) | Üründe iki statik mutex: `trace_mtx`, `lat_mtx` (A18); `PRIO_LAB`'da `lab_mutex` |
| `configUSE_RECURSIVE_MUTEXES` | **1** (CubeMX zorlar) | Kullanılmaz |
| `configUSE_COUNTING_SEMAPHORES` | **1** (CubeMX zorlar; plan 0 / 1 `PRIO_LAB`) | Üründe semafor yaratılmaz |
| `configUSE_EVENT_GROUPS` | 0 | |
| `configUSE_TIMERS` | **1** (CubeMX zorlar; plan 0) | Zamanlayıcı task'ı (öncelik 2, 512 word, kuyruk 10) açılışta yaratılır ve hep bekler; yazılım zamanlayıcısı yaratılmaz |
| `configSUPPORT_DYNAMIC_ALLOCATION` | 1 | Yalnız init'te |
| `configSUPPORT_STATIC_ALLOCATION` | **1** (CubeMX zorlar; plan 0) | Idle ve zamanlayıcı task'ının belleği `cmsis_os2.c`'de statik; uygulama yalnız dinamik yaratır |
| `configCHECK_FOR_STACK_OVERFLOW` | 2 | |
| `configUSE_MALLOC_FAILED_HOOK` | 1 | |
| `configUSE_IDLE_HOOK` / `configUSE_TICK_HOOK` | 0 / **1** | Tick kancası `USER CODE BEGIN Defines`'ta `#undef` + `#define 1` ile açık (kullanıcı 06.12.2026'da satırı ve yerini onayladı; `.ioc`'te 0 kalır, CubeMX yeniden üretince USER CODE korunur). `product.c` kanca kapalıysa derlenmez (`#error`). Kancanın işi: ctrl'nin 10 ms tiki (TICK-01) |
| `configQUEUE_REGISTRY_SIZE` | 8 | Debugger'da kuyruk adları |
| `configUSE_TRACE_FACILITY` | 1 | |
| `configPRIO_BITS` | 4 | |
| `configLIBRARY_LOWEST_INTERRUPT_PRIORITY` | 15 | |
| `configLIBRARY_MAX_SYSCALL_INTERRUPT_PRIORITY` | 5 | FromISR kullanan kesmeler ≥ 5 |
| `configASSERT(x)` | `do { if (!(x)) { fatal(__FILE__, __LINE__); } } while (0)` | `FreeRTOSConfig.h` `USER CODE BEGIN 1`; kullanıcı 04.12.2026'da onayladı, uygulandı |
| `INCLUDE_vTaskDelay`, `INCLUDE_vTaskDelayUntil` (10.2'deki ad), `INCLUDE_uxTaskGetStackHighWaterMark`, `INCLUDE_xTaskGetSchedulerState` | 1 | |
| `INCLUDE_vTaskDelete` | 1 | CubeMX'in yeniden eklediği `defaultTask` kendini siler (`docs/18_Bringup` 2) |
| `INCLUDE_uxTaskPriorityGet`, `INCLUDE_vTaskPrioritySet` | 0 / 1 (`PRIO_LAB`) | |
| SystemView izleme makroları (`trace…`), `INCLUDE_xTaskGetIdleTaskHandle` | yalnız `APP_SYSVIEW` 1: SEGGER makroları ve 1; 0 iken tanımsız (FreeRTOS'un boş varsayılanları) | 13.12.2026, kullanıcı onayıyla `USER CODE BEGIN Defines`'ta `#include "app_config.h"` + `#if APP_SYSVIEW` + `#include "sysview_trace.h"`. Yeni RTOS nesnesi yok (5.2) |
| Port | `GCC/ARM_CM7/r0p1` | CubeMX F7 için seçer |

Tablodaki değerler CubeMX'in FreeRTOS "Config parameters" ve "Include parameters" sekmelerinde girilir; `FreeRTOSConfig.h` elle düzenlenmez (yalnız `USER CODE` bloğu, onayla).

### 5.1 Statik oluşturma (kullanıcı kuralı, 08.12.2026)

Bütün task, kuyruk, akış tamponu ve semaphore'lar statik API'yle oluşturulur; `xTaskCreate` ve öteki dinamik `…Create` çağrıları yasaktır. `configSUPPORT_STATIC_ALLOCATION` 1 (CubeMX), çekirdeğin idle ve timer task'larının belleğini CubeMX'in `cmsis_os2.c`'si verir (`vApplicationGetIdleTaskMemory` / `vApplicationGetTimerTaskMemory`), timer kuyruğu da çekirdekte statiktir.

- Her nesnenin belleği oluşturulduğu dosyada `static` dizidir, boyutu çağrıdakiyle aynı sabitten türetilir: task için `StaticTask_t` + `StackType_t yığın[STACK_X]` (word), kuyruk için `StaticQueue_t` + `uint8_t bellek[UZUNLUK * sizeof(Öğe)]`, semaphore için `StaticSemaphore_t`.
- **Akış tamponu tuzağı:** dinamik `xStreamBufferCreate(N)` boyuta kendisi 1 bayt ekler (kapasite N), statik sürüm eklemez. Aynı kapasite için tampon `N + 1` bayt ve verilen boyut `N + 1` (`rx_stream`, `RX_STREAM_SIZE + 1U`).
- Statik çağrı yalnız bellek göstericisi NULL ise başarısız olur; dönen tutamaç yine `configASSERT` ile denetlenir.
- Ürün Release derlemesinde `.bss` 34 624 B büyüdü (110 072 → 144 696 B): heap'ten taşınan yığın, kuyruk ve kontrol blokları (34 sembol, 34 021 B) ve `defaultTask` (608 B). RAM 320 KB. Artık hiçbir şey heap'ten bellek almaz; heap_4 ilk tahsiste başlatıldığı için HEALTH ve TASKS'taki boş heap / en düşük boş heap **0 / 0** okunur: "heap hiç kullanılmadı" demektir, tükenme değil (tükenen tahsis malloc-failed kancasıyla `fatal` olur). 48 KB'lık `ucHeap` kullanılmayan ayrılmış alandır; küçültmek `FreeRTOSConfig.h` (CubeMX) değişikliğidir, yapılmadı.
- 10.12.2026 eklemeleriyle (A3, A5, A18, A19) statik nesneler büyüdü: `sensor_q` 24 × 20 → 64 × 22 B (480 → 1 408 B), yeni `diag_q` 16 × 4 B, iki `StaticSemaphore_t` (`trace_mtx`, `lat_mtx`), parser'da robot başına bekleyen SENSOR yuvası. Bu oturumun Linux'taki (bulut) Release derlemesinde (arm-none-eabi-gcc 13.2.1, -O2) text 155 108 B, data 392 B, `.bss` 149 072 B. Karşılaştırma yapıldı (10.12.2026 gece kart turundan önce): aynı 10.12 kodu bu PC'de STM32CubeIDE 2.3.0 araç zinciriyle (GNU Tools for STM32 14.3, aynı Release reçetesi, -O2) text 152 556 B, data 392 B, `.bss` 149 080 B çıktı; 11.12 düzeltmeleriyle 152 924 / 392 / 149 432 B (aşağıda). Farkın araç zinciri sürümünden geldiği büyük olasılıkla doğru, ama kanıtlanmadı (iki derleme aynı ortamda yan yana incelenmedi). Kartta koşulan ELF'ler bu PC'nin derlemeleridir: 10.12 turu `results/fw_1012`, 11.12 turu `results/fw_1012c` (`results/fw/*_statik.elf` artık 11.12'nin ELF'leridir, `results/fw_1012c` ile aynı).
- 11.12.2026 düzeltmeleri (H-110, H-113, H-114) yeni RTOS nesnesi eklemedi. Gecikme ölçümünde ikinci örnek halkası `lat_rx` (64 örnek, `LatRing`, `.bss`) eklendi ve mevcut `lat_mtx`'in altına girdi; parser'ın `FrameRx`'inde `rep` tamponu 127 → 128 B oldu, iki bayt alan (`cand_from`, `crc_held`) eklendi. Ürün Release derlemesi text 152 924 B, `.bss` 149 432 B (karşılaştırma: ilk 10.12 derlemesi 152 556 / 149 080 B); yığın çerçevesi `frame_push` 72 → 80 B, `supervisor_task` 240 → 248 B; üç profil 0 hata, uygulama uyarısı 0. Kartta (11.12.2026 gece, ikinci kart turu, `results/tur_1012c`; ST-06 `results/statik`): ST-06 5 / 5, HIL 16 / 16, FI / WD 22 / 22, kabul + soak 10 / 10; boş heap / en düşük 0 / 0. En az boş yığın (word, bütün tur): parser 503 / 768, ctrl 1683 / 2048, tx 557 / 1024, imu 606 / 768, display 492 / 640, supervisor 396 / 512; hepsinde yarıdan azı kullanıldı (`12_Performans` 7).
- Doğrulama (08.12.2026): üç profil derlendi (ürün Release / Debug, bring-up, `PRIO_LAB`), uygulama nesne dosyalarının makine kodunda dinamik oluşturma çağrısı 0; her nesnenin boyutu, adı ve önceliği eski çağrıyla aynı (46 / 46). Kartta doğrulandı (08–09.12.2026 gece, `tests/hil/statik_kart_dogrula.ps1` ve tam tur): ürün HIL 14 / 14, FI / WD 21 / 21, kabul + soak 10 / 10, `PRIO_LAB` LAB-01..03, bring-up HW-01 / 02; boş heap / en düşük 0 / 0. Turda bring-up'ta Release derlemeye özgü bir link yığını taşması bulundu ve düzeltildi (H-109; statik geçişle ilgisiz).
- CubeMX `defaultTask` da statik (kullanıcı onayı, 08.12.2026): `.ioc` `FREERTOS.Tasks01 … Static,defaultTaskBuffer,defaultTaskControlBlock`; `main.c`'ye CubeMX 6.18.1 şablonunun (`freertos_vars_cmsis_v2.ftl`, `freertos_typedefs_cmsis_v2.ftl`) metni birebir uygulandı, çünkü komut satırı üretimi iki kez 900 s'de takıldı (H-94 tekrarı); `USER CODE` değişmedi, onaylı satırlar yerinde. `osThreadNew` bu özniteliklerle `xTaskCreateStatic`'e gider. Görev açılışta kendini siler (`app.c`); belleği statik kalır (128 word + TCB).

### 5.2 SEGGER SystemView kaydı (13.12.2026, yalnız `APP_SYSVIEW` 1)

SystemView RTOS nesnesi eklemez: task, kuyruk, semaphore ya da akış tamponu yok, hiçbir yerde beklenmez. Kayıt FreeRTOS'un
izleme makrolarıyla (`traceTASK_SWITCHED_IN`, `traceMOVED_TASK_TO_READY_STATE`, `traceQUEUE_SEND` …) SEGGER'in RTT tamponuna
(kanal 1, 8 KB, `.bss`) yazılır; `App/Src/sysview.c` bu tamponu USART6 TX DMA'sıyla boşaltır (`06_Fonksiyonlar` 2.28). Bütün
yazmalar PRIMASK kapalıyken (SEGGER kilidi, `App/Inc/SEGGER_RTT_Conf.h`).

- **Görünenler:** task'ların adı, önceliği ve yığını; Ready / Running / Blocked / Suspended geçişleri (çekirdek yaması); task'lardan
  kuyruk, semaphore ve mutex çağrıları (A18'in `trace_mtx`, `lat_mtx`'i dahil; SEGGER'in "yalnız kuyruk" süzgeci kaldırıldı).
- **Görünmeyenler (kullanıcı kararı):** kesme giriş / çıkışı (`traceISR_*` boş), kesmeden gelen kuyruk olayları
  (`traceQUEUE_*_FROM_ISR*` boş), SysTick izlemesi (`port.c`'deki SEGGER eki alınmadı), sistem tanımında kesme adı. Bedeli:
  kesmelerin süresi o an çalışan task'a eklenmiş görünür.
- **Çekirdek eki:** `Middlewares/Third_Party/FreeRTOS/Source/tasks.c`'ye SEGGER `FreeRTOSV10_Core.patch`'inin görev durumu kısmı
  uygulandı (`prvReaddTaskToReadyList`, `traceMOVED_TASK_TO_SUSPENDED_LIST`, `traceMOVED_TASK_TO_BLOCKED_LIST`, iki gecikme
  listesi makrosu; tam satırlar kullanıcı onaylı). `APP_SYSVIEW` 0 iken makrolar boştur ve `tasks.c`'nin makine kodu değişmez
  (SVW-01: fonksiyon boyları aynı). CubeMX FreeRTOS kaynaklarını yeniden üretirse bu ek kaybolur; `tests/hil/sysview_uart.py`'nin
  SVW-04c denetimi (Blocked durumları) bunu yakalar.
- **Bellek:** SystemView derlemesinde `.bss` +9 284 B, `.text` +6 576 B. Her izleme noktası çağıran task'ın yığınına ~300–400 B
  ekler; 11.12 turundaki en dar yığın payı (supervisor, 396 / 512 word boş) yeterlidir, kartta SVW-07 ile ölçülür.
- **Statik kural:** SEGGER kaynakları dinamik bellek kullanmaz (bütün tamponlar statik dizi).

## 6. Ders kapsamının kenarında kalan API'ler (ayrıca belgelenen)

| API / ayar | Durum | Neden gerekli | Alternatif neden seçilmedi |
|---|---|---|---|
| `vTaskNotifyGiveIndexedFromISR`, `xTaskNotifyIndexedFromISR` | İndeksli aile H5'te; ISR karşılıkları yalnız Hafta 2 referansında indekssiz olarak var | ISR'dan task'a "tamamlandı" sinyali; indeks 0 kernel'e ayrıldığı için indeksli ISR sürümü zorunlu | İndekssiz sürüm indeks 0'ı kullanır, StreamBuffer iç sinyaliyle çakışma riski (H5 S21) |
| UART RX DMA dairesel + IDLE (`HAL_UARTEx_ReceiveToIdle_DMA`) | Kurs firmware'i bayt başına kesme kullanır; DMA yalnız HTML 05/07/10'da ve Hafta 5 ödevinde "isteğe bağlı" | 1 Mbaud'da bayt başına kesme 100 000 kesme/s demektir; DMA ile yalnız boşaltma noktalarında kesme | Bayt başına kesme (H7 `serial_rx.c`) 230 400 baud yedek profilinde kullanılabilir; tek yazar kuralı aynı |
| `xTaskCheckForTimeOut` | H4 firmware'inde var | Çok parçalı WORLD_SYNC'te tek bütçe | - |
| Tick kancası (`vApplicationTickHook`, `configUSE_TICK_HOOK 1`) | Hook'lar HTML 01–07'de anlatılır (kısa, bloklamayan, yalnız FromISR); kurs firmware'inde tick kancası kapalı | ctrl hem olayla (bildirim) hem 10 ms periyotla uyanmalı; periyodu kesmeden almak "kalan süreyi oku → bekle" yarışını kaldırır (TICK-01). Kanca kısa: bir sayaç, 10 tickte bir `xTaskNotifyFromISR` | Kalan süreli bekleme: yarış (bir tick geç uyanma, HIL'de görüldü). Ayrı zamanlayıcı task'ı (`vTaskDelayUntil` + bildirim): ek task, stack ve bağlam değişimi, aynı sonuç. Yazılım zamanlayıcısı: Timer Service task'ı öncelik 2 < ctrl 3, geri çağrı geç çalışır. Donanım zamanlayıcısı: `.ioc` değişikliği ve ayrı kesme |

Bu dört kalem dışında ders deposunda bulunmayan RTOS nesnesi yoktur. (Önceki planda dördüncü kalem olan `configAPPLICATION_ALLOCATED_HEAP`, CubeMX bağlayıcısı kararıyla kalktı.) CubeMX'in CMSIS-RTOS2 sarmalayıcısı projede bulunur ama uygulama onu çağırmaz.

## 7. `PRIO_LAB` profili (şartname slayt 10 zorunlu deneyi)

Ürün dışı derleme profili: `APP_PROFILE=PRIO_LAB`. Hafta 8 `sync_lab.c` mantığı aynen alınır, kart F746'ya uyarlanır.

| Task | Öncelik | Stack (word) | Görev |
|---|---|---|---|
| `lab_coordinator` | 6 | 768 | Kapıları sırayla açar (vTaskSuspendAll içinde) |
| `lab_high` | 5 | 384 | Kaynağı ister, bekleme süresini kaydeder |
| `lab_medium` | 4 | 384 | 120 tick CPU yükü |
| `lab_console` | 3 | 1024 | Komut alır, sonuçları gönderir (bu profilde UART'ın tek sahibi; IWDG başlatılmaz, H8 sync profiliyle aynı) |
| `lab_low` | 2 | 384 | Kaynağı tutar, 40 tick çalışır |

Nesneler: `lab_binary` (binary semaphore), `lab_mutex` (mutex), kapılar için 5 binary + 2 counting semaphore (H8 ile aynı). Kayıt: tick, aktör, olay, `uxTaskPriorityGet` ile **etkin** öncelik. Beklenen: binary'de `low_effective = 2` (temel), mutex'te `= 5` (miras); High beklemesi mutex'te daha kısa. Deney ürün task'larıyla aynı anda çalışmaz (profil ayrı derlenir). Test: `LAB-01..03`.

**Uygulandı (06.12.2026): `App/Src/prio_lab.c`, `App/Inc/prio_lab.h`; derleme `APP_PROFILE=APP_PROFILE_PRIO_LAB` (`results/fw/RTOS_Final_Project_prio_lab.elf`, text 36 352 B).** Plandan farklar:

- İncelenen kaynaklar `res_binary` ve `res_mutex`; kapılar 5 binary semaphore (`gate_low_start`, `gate_high_start`, `gate_medium_start`, `gate_low_work`, `gate_acquired`) ve bir counting semaphore (`gate_finished`, 3: üç aktör bitti). H8'deki ikinci counting semaphore gerekmedi.
- Etkin öncelik `vTaskGetInfo(NULL, …, eRunning)` ile okunur: CubeMX `INCLUDE_uxTaskPriorityGet`'i 0 üretiyor, `configUSE_TRACE_FACILITY` açık. `uxCurrentPriority` mirası da gösterir.
- Komutlar satır tabanlı ASCII (`HELLO`, `BINARY`, `MUTEX`), cevaplar tek satır JSON (iz satırları + tek sonuç satırı). UART'ın tek sahibi `lab_console`; ölçülen aralıkta UART yok, iz kritik bölgede yazılır, deney bitince gönderilir. IWDG bu profilde başlatılmaz (`watchdog.c`).
- Betik: `python tests/hil/prio_lab.py --port COM6 --tekrar 10 --out results/lab` (CSV, `raw.jsonl`, `summary.json`). `--port COM6`: kartın ST-LINK sanal seri portu; `--tekrar 10`: deney 10 kez, her seferinde önce BINARY sonra MUTEX; `--out`: kayıtların yazıldığı klasör.

**Kartta sonuç (06.12.2026, 10 tekrar): 7/7 geçti.** Binary: Low'un etkin önceliği 2 kaldı, High 162 ms bekledi (10 tekrarda hep 162, sapma 0): Low 40 + Medium 120 + 2 tick kapı. Mutex: Low'un etkin önceliği 5'e çıktı (miras), High 42 ms bekledi (Low 40 + 2), Medium Low bitene kadar başlayamadı. Örnek iz (tick: aktör olay öncelik): binary `0 L aldı 2 · 0 H istedi 5 · 2 M başladı 4 · 122 M bitti · 122 L sürdü 2 · 162 H aldı`; mutex `0 L aldı 2 · 0 H istedi 5 · 2 L sürdü 5 · 42 H aldı · 42 M başladı · 162 M bitti`.

## 8. Kaynak sızıntısı değişmezi

Kripto da bu kurala uyar (K-31): mbedTLS'in `calloc` / `free` çağrıları `ls_calloc` / `ls_free`'ye bağlıdır (statik 4 × 296 B havuz, `.bss`). Blok yalnız anahtar kurulurken alınır (açılışta uzun dönem anahtar, her HELLO'da oturum anahtarı; eskisi bırakılır): iki uç × iki anahtar = 4 blok, çerçeve başına alma yok. Havuz dolarsa anahtar kurulamaz, uç hazır olmaz ve çerçeveler `nokey` sayılır; heap'e hiç dokunulmaz. Host testi havuzu 16 blokla derler (`-DLS_POOL_N=16U`) ve tepe kullanımı denetler.

Her test sonunda ve HEALTH'te: `uxQueueMessagesWaiting` yalnız gözlem amaçlıdır (hiçbir karar buna dayanmaz; sağlık kararı da task'ın kendi ilerleme kaydına dayanır), `xPortGetMinimumEverFreeHeapSize` sabit kalmalıdır (init sonrası tahsis yok), iz halkası `yazılan = gönderilen + üzerine_yazılan + bekleyen` değişmezini sağlar.
