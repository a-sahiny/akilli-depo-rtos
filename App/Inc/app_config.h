/* Derleme seçenekleri ve sabitler. Her seçenek derleme sisteminden -D ile geçersiz kılınabilir. */
#pragma once

#define APP_PROFILE_PRODUCT  0
#define APP_PROFILE_BRINGUP  1          // Faz 1: HW-01..08 (docs/18_Bringup)
#define APP_PROFILE_PRIO_LAB 2          // Faz 5: şartname slayt 10 deneyi

#ifndef APP_PROFILE
#define APP_PROFILE APP_PROFILE_PRODUCT // ürün; bring-up testleri (HW-01..08, IMU-*) için APP_PROFILE_BRINGUP
#endif

#ifndef APP_FAULT_INJECT
#define APP_FAULT_INJECT 1              // INJECT kabul (FI testleri, şartname slayt 13-14 gösterimi); HELLO_RSP flags.b2
#endif

/* Ekran modülü (App/Display, 10_Ekran). 0: modül boş derlenir, display_api.h saplamaları devreye girer;
   App/Display klasörü silinse de derleme hatasız (DSP-RM-01/02). */
#ifndef APP_DISPLAY
#define APP_DISPLAY 1
#endif

/* SEGGER SystemView (13.12.2026, kullanıcı kararı; App/Src/sysview.c): USART6 (PC6 TX = Arduino D1, PC7 RX = D0) üzerinden
   921600 8N1, USB–UART adaptörüyle PC'deki SystemView'a; task durumları ve task'lardan kuyruk / semaphore / mutex olayları,
   kesme kaydı yok. 0: SEGGER kaynakları boş derlenir, FreeRTOS izleme makroları boş, USART6 kurulur ama boşta kalır (ürün ve
   ölçüt turu). 1: inceleme derlemesi (RTOS_Final_Project_product_sysview.elf), ~9 KB ek RAM. Derleme sisteminden -D ile. */
#ifndef APP_SYSVIEW
#define APP_SYSVIEW 0
#endif
#define PRIO_DISPLAY     1U             // 10_Ekran 4: en düşük; ekran hiçbir zaman kontrolü geciktirmez
#define STACK_DISPLAY    640U           // 2,5 KB: büyük yapılar (sahne, işlem listesi) statik, task'ta yalnız çağrı zinciri
#define DISPLAY_PERIOD_MS 33U           // 30 kare/s (10_Ekran 4)

/* V-03 sınaması: 1 yapılırsa app.c 64 KB dolgu ekler, sonra bağlanan DMA tamponları (imu.c, product.c, uart_link.c)
   DTCM'den (önbelleksiz) önbellekli SRAM1'e kayar; önbellek bakımı (Clean / Invalidate) kartta sınanır. Ürün 0. */
#ifndef APP_DMA_SRAM1_TEST
#define APP_DMA_SRAM1_TEST 0
#endif

#ifndef WDG_DEBUG_FREEZE
#define WDG_DEBUG_FREEZE 1              // breakpoint'te IWDG durur (09_Watchdog 10)
#endif

/* Depo filosu (kullanıcı isteği, 3. aşamadan sonra): 4 taşıyıcı (R1..R4) iş taşır; YR1 / YR2 (robot 7, 8) yalnız
   yol açar (düşen kutu, hasar, çözülemeyen kilitlenme). Robot 5, 6 yuvaları filoda yoktur: kart onları dünyadan
   çıkarır (world_set_absent), SENSOR'lerini ve olaylarını reddeder, ekran çizmez. Algoritmalar 6 taşıyıcıya kadar
   geneldir (W_ROBOTS 8); PC tarafında depot.js CARRIERS aynı değeri taşır (host testi denetler). */
#ifndef APP_CARRIERS
#define APP_CARRIERS 4U
#endif

#define FW_NAME          "akilli-depo"
#define FW_VER_MAJOR     0U
#define FW_VER_MINOR     1U
#define FW_VER_PATCH     0U
#define FW_BOARD_ID      0x46U          // 'F': STM32F746G-DISCO (08_Protokol 4.2)
#define MAP_VER          2U             // 04_Mimari 2

/* UART bağlantısı (03_Donanim 5, 05_RTOS_Nesneleri 2.1) */
#ifndef APP_UART_BAUD
#define APP_UART_BAUD    1000000U       // 1 Mbaud varsayılan; 230400U şartname başlangıç profili (12_Performans 6, PF-08)
#endif
#define RX_DMA_SIZE      1024U          // 1 Mbaud'da 10,24 ms; HT her 512 B'de bir boşaltma
#define RX_STREAM_SIZE   2048U          // parser en çok 10 ms aç kalır: 1000 B + %100 pay
#define RX_READ_CHUNK    64U            // parser turu başına en çok okunan bayt
#define RX_WAIT_MS       20U            // FRAME_IDLE_MS ile aynı: yarım çerçeve denetimi
#if APP_UART_BAUD >= 1000000U
#define TX_WAIT_MS       5U             // 128 B @ 1 Mbaud = 1,28 ms; x4 pay
#else
#define TX_WAIT_MS       ((128U * 10U * 1000U * 4U + APP_UART_BAUD - 1U) / APP_UART_BAUD)   // 128 B hat süresi x4, yukarı yuvarlı (230 400: 23 ms)
#endif
#define TX_QUEUE_LEN     8U             // bring-up: en çok HELLO_RSP + STARTED + sonuç + yankılar

/* Bring-up task'ları: öncelik (büyük sayı önce), stack word cinsinden (x4 bayt) */
#define PRIO_SUPERVISOR  6U             // besleme kararları gecikmesin
#define PRIO_LINK        4U             // RX akışı taşmasın (ürün parser ile aynı)
#define PRIO_TX          2U             // ürün tx ile aynı
#define PRIO_WORKER      1U             // uzun testler (SDRAM, LTDC) diğerlerini geciktirmesin
#define STACK_SUPERVISOR 256U           // 1 KB: yalnız besleme ve sayaç
#define STACK_LINK       1280U          // 5 KB. Release (-O2) handle_test'e bütün reply_* fonksiyonlarını gömer: 2240 B.
                                        // En derin zincir link_task 56 + frame_push 88 + on_frame 160 + handle_test 2240
                                        // + send 128 + kuyruk 64 + istisna/bağlam (FPU) ~200 ≈ 2,95 KB (-fstack-usage).
                                        // 640 word (2,5 KB) taştı (08.12.2026, H-109); × 1,5 + 128 word kuralı (12_Performans 7)
#define STACK_TX         384U           // 1,5 KB
#define STACK_WORKER     768U           // 3 KB: test sonuç yapıları
#define PRIO_IMU         5U             // docs/11 2.1: blok 10 ms'de bir, işleme ≤ 100 us; link'ten (P4) önce, supervisor'dan sonra
#define STACK_IMU        768U           // 3 KB: att_update + seismic_point zinciri; durumlar statik (ARCH-03 ile ölçülür)
#define SEIS_PERIOD_MS   50U            // SEIS özeti 20 Hz (08_Protokol 4.3), tx_task gönderir

#define SUP_PERIOD_MS    100U           // 09_Watchdog 4.2 T_SUP

/* Ürün task'ları (04_Mimari 3). Supervisor P6, IMU P5 ve display P1 yukarıdaki değerlerle aynı. Stack'ler başlangıç
   değeri: gerçek boşluk HEALTH B'de (uxTaskGetStackHighWaterMark), kart ölçümüyle docs/13'e yazılır. */
#define PRIO_PARSER      4U             // RX akışı taşmasın; tur başına en çok 64 B
#define PRIO_CTRL        3U             // karar: STOP ≤ 50 ms, çerçeve→karar ≤ 100 ms
#define STACK_PARSER     768U           // 3 KB: 64 B okuma tamponu + frame_push -> on_frame -> protocol_route (ProtoOut ~140 B)
                                        // + K-27 doğrulama / HELLO (AES çizelgesi 280 B, GMAC AAD 120 B, mbedTLS yerelleri)
#define STACK_CTRL       2048U          // 8 KB: ctrl_core zinciri (DispOut, DlInfo, QcOut, planlayıcı BFS yerelleri)
#define STACK_TX_PROD    1024U          // 4 KB: OutMsg + 8 iz kaydı + 28 gecikme örneği + HEALTH yapıları
#define STACK_SUP_PROD   512U           // 2 KB: 5 sağlık kaydı kopyası + politika çağrısı
#define CMD_Q_LEN        16U            // docs/05 2.1: 7 RELEASE + 7 EVENT patlaması
#define SENSOR_Q_LEN     64U            // 8 robot × 100 Hz (A3) = 10 ms'de 8; ctrl 10 ms'de boşaltır: 8 tam tur pay
#define DIAG_Q_LEN       16U            // A5: 8 robot × 10 Hz; konumdan önemsiz (A19), doluysa atılır
#define TX_CTRL_Q_LEN    32U            // deprem sonrası 7 × (ROUTE + GRANT + SPEED) + 7 ACK ≈ 28
#define RX_TS_Q_LEN      32U            // 10 ms'de en çok ~25 IDLE boşaltması
#define QUAKE_Q_LEN      4U             // deprem olayı saniyede birkaç tane; ctrl 10 ms'de boşaltır
#define SENSOR_PER_TURN  32U            // ctrl turunda en çok alınan SENSOR
#define DIAG_PER_TURN    8U             // ctrl turunda en çok alınan DIAG (SENSOR'lerden sonra)
#define TEL_PERIOD_MS    50U            // SCENE_R/S + SEIS 20 Hz (08_Protokol 4.2)
#define HEALTH_EVERY     4U             // 4 telemetri turunda bir HEALTH (A/B dönüşümlü): 5 Hz
#define TASKS_EVERY      20U            // 20 telemetri turunda bir TASKS: 1 Hz (U3)
#define LOCK_WAIT_MS     2U             // A18: TRACE / LAT mutex'inde en uzun bekleme (tx'in 7 kaydı kopyalaması µs sürer)
#define TASKS_SYS_MAX    10U            // uxTaskGetSystemState dizisi: 8 task + pay (TaskStatus_t ~36 B, statik)
#define TRACE_PER_TURN   2U             // telemetri turu başına en çok TRACE çerçevesi (kalan bant)
#define FATAL_DELAY_MS   50U            // INJECT IRQ_OFF/HARDFAULT/ASSERT: ACK çerçevesi gitsin
#define HEALTHY_MS       30000U         // 30 s kesintisiz besleme: boot_mark_healthy (WD-10)

/* SDRAM yerleşimi (10_Ekran 1.2) */
#define SDRAM_BASE       0xC0000000U
#define SDRAM_SIZE       0x00800000U    // 8 MB (16 bit yol)
#define FB0_ADDR         0xC0000000U
#define FB1_ADDR         0xC0040000U
#ifndef LCD_ROTATE_180
#define LCD_ROTATE_180   1              // kartın duruşu: görüntü 180° döndürülür (kullanıcı isteği 05.12.2026); fatal() bandı da uyar
#endif
#define BG_ADDR          0xC0080000U    // statik arka plan (harita, panel çerçeveleri)
#define ATLAS_ADDR       0xC00C0000U
#define LCD_W            480U
#define LCD_H            272U
