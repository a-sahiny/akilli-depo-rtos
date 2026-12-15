# AI kullanım kaydı (özet)

Şartnamenin istediği kısa kayıt: AI'den alınan önemli öneriler, değiştirdiğimiz tasarım kararları ve doğrulama yöntemi.
Konuşmanın tamamı değil, genel özetidir. Kararların tarihli ve gerekçeli hâli ve karşılaşılan her hata ile çözümü (H-01..H-125)
geliştirme deposunun notlarında ve hata raporunda tutuldu.

## 1. Hangi araçlar, ne için

| Araç | Kullanım |
|---|---|
| **Claude Code** (Anthropic; masaüstü uygulaması ve bulut oturumları) | Ana geliştirme aracı: gereksinim çıkarma, plan belgeleri, algoritma tasarımı ve animasyonlu anlatım sayfaları, firmware ve PC kodu, host / SIL / kart testleri, kart üzerinde hata ayıklama (SWD ile bellek okuma), ölçüm ve raporlar |
| Claude Code yardımcı ajanları | Bağımsız kod incelemesi (düzeltmeden önce ve sonra), kaynak tarama, belge–kod tutarlılık denetimi |
| **Codex** (OpenAI) | `codex/` altındaki algoritma rehberi ve kaynak haritası sayfaları; 07.12.2026'da bu 71 sayfa kodla karşılaştırıldı (~660 iddia), 21 düzeltme yapıldı |

## 2. Nasıl çalıştık

1. **Kodlamadan önce plan.** Şartname (`sunum.html`) G-01..G-34 gereksinimlerine ayrıldı (`docs/02_Gereksinimler`), mimari,
   RTOS nesneleri, protokol, watchdog ve test planı yazıldı. AI belirsiz her noktayı soru olarak getirdi; kararlar ekipte verildi.
2. **Önce test koşulları.** Her modül ve her düzeltme için önce test koşulu (girdi, beklenen sonuç, geçti / kaldı ölçütü) yazıldı,
   sonra kod. Düzeltmelerde test önce eski kodda koşulup kaldığı görüldü, sonra yeni kodda geçtiği.
3. **Algoritma önce sayfada.** Her algoritmanın animasyonlu bir sayfası var (`docs/19_Algoritmalar`, bu depoda); sayfadaki JS eşi C koduyla
   bit düzeyinde aynı sonucu verir (host testleri binlerce çağrıyı karşılaştırır).
4. **Kartta doğrulama.** Kart turlarını (derleme, yükleme, HIL, hata enjeksiyonu, kabul, SystemView kaydı) AI koştu, sonuçlar ham
   kayıtlarla saklandı.

## 3. Ekibin verdiği tasarım kararları (AI önerdi ya da sordu, karar ekibin)

| Karar | Sonuç |
|---|---|
| Kart STM32F746G-DISCO (şartnamede NUCLEO-L476RG) | LCD'de canlı depo görünümü, IMU ile deprem (K-01) |
| Filo 4 taşıyıcı + 2 kurtarıcı (YR) | Kurtarıcılar düşen kutuyu kaldırır, çözülemeyen kilitlenmede robotu vinçle alır (K-22..K-24) |
| RTOS nesneleri yalnız statik | AI ilk sürümde `xTaskCreate` / `xQueueCreate` kullanmıştı; ekip reddetti, 15 task + 26 nesne `…CreateStatic`'e taşındı (H-108), heap hiç kullanılmıyor |
| Yalnız Bootcamp derslerinde işlenen RTOS nesneleri | Dışına çıkan her API `mimari/RTOS_NESNELERI.md` 6'da gerekçeli |
| CubeMX dosyalarına yalnız onaylı, tam satırı söylenmiş değişiklik | 14 onaylı `USER CODE` satırı; yeniden üretimde korunduğu sınandı (KUR-01) |
| Ürün derlemesi Release (-O2) | Debug'da kare süresi 27 ms idi (sınır 25 ms); Release'te 24,98 ms, CPU %5,7 (PF-05 / PF-07) |
| PC–kart bağlantısı AES-128-GCM (mbedTLS'nin yalnız gereken kadarı) | Çerçeve v2, el sıkışma, hat maskesi; C, JS ve Python eşleri |
| SystemView USART6 üzerinden, kesmeler kaydedilmez | Ayrı derleme `APP_SYSVIEW 1`; ürün derlemesi etkilenmez |

## 4. AI önerilerinden geri alınan ya da düzeltilenler

| Öneri / iddia | Ne oldu |
|---|---|
| "READY'de HELLO gelince senkron" (firmware) | Hata enjeksiyonu sürücüsünün 200 ms'lik HELLO'suyla çakıştı; geri alındı, çözüm PC tarafında yapıldı (H-103) |
| Ölçümler Debug derlemesiyle koşulmuştu | Plan Release istiyordu; fark edildi, bütün tur Release ile yeniden koşuldu (H-101) |
| "Bağlantı kopmalarını SWD okuması yapıyor" | Deneyle çürüdü (ürün çalışırken 3 SWD okuması 0 SAFE); asıl nedenler kodda bulundu (H-115..H-121) |
| "USB–UART adaptörü taklit yonga" | Başka kablo / girişte aynı sürücüyle çalıştı; iddia geri çekildi |
| Kesinti düzeltmesinin ilk sürümü (H-118 b) | Yeni bir hata getirdi (zincirleme sessizlik, H-123); kod analizi ve kart izi yakaladı, SIL-29 testiyle düzeltildi |
| Test sayısı "126 PASS" | Yanlış sayımdı (134); çıktıdan yeniden sayıldı, belgeler düzeltildi |
| Codex raporlarındaki 21 yanlış ifade | Kodla karşılaştırılıp düzeltildi |

Ders olarak kayda geçen kural: bir neden deney ya da kayıtla desteklenmeden "neden" diye yazılmaz; bir sayı belgeye çıktıdan
sayılarak yazılır.

## 5. Doğrulama yöntemleri

| Yöntem | Ne sınar | Nerede |
|---|---|---|
| Host birim testleri (C, gcc) | Saf modüller: CRC, çerçeve, protokol, rezervasyon, planlayıcı, kilitlenme, sağlık politikası, iz, telemetri | `tests/host` (`mingw32-make -C tests/host`, 134 PASS satırı) |
| JS = C eşdeğerlik | Sayfadaki algoritma ile firmware aynı kararı veriyor | `tests/host`, `tools/html/kontrol` |
| SIL (C çekirdek ↔ PC simülatörü, gerçek çerçevelerle) | Kapalı döngü, 0 ve 20 ms hat gecikmesi; SIL-01..29 | `tests/host/test_sil.js`, `sil_scen.js` |
| Kartta HIL, hata enjeksiyonu, watchdog, kabul | Gerçek kart + PC fiziği | `tests/hil` |
| Web terminal senaryoları + SystemView | Kartın task'ları, kuyrukları, CPU payı, reset anları | `tests/hil/sysview_senaryo.py`, `systemview/` |
| Eski / yeni sürüm karşılaştırması (A/B) | Düzeltmenin gerçekten farkı yarattığı | Hata kayıtlarının her birinde |
| Bağımsız inceleme ajanları | Düzeltmenin yan etkisi, gözden kaçan hata | Geliştirme notları |

## 6. Sorumluluk

Üretilen her satırın sorumluluğu ekiptedir. AI'nin yazdığı kod, ekip kurallarına (`firmware-code-style`: Allman, Türkçe kısa
yorumlar, saf mantık ayrı `.c` + host testi, statik RTOS nesneleri) göre incelendi; kartta ve testlerde sınanmadan "bitti"
denmedi.
