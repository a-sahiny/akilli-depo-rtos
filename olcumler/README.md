# Ham ölçümler (seçki)

Kart testlerinin ham kayıtlarından seçki. Her klasör bir kart turudur; test koşulları ve sonuçların özeti
`hata_matrisi/HATA_MATRISI.md`'de; "Test dokümanı" sütunu geliştirme deposundaki test dokümanının bölümüdür.
Kart: STM32F746G-DISCO (MB1191), IMU takılı, ST-LINK sanal seri portu 1 Mbaud.

| Klasör | Ne | Tarih, firmware | Testler | Test dokümanı |
|---|---|---|---|---|
| `kart_turu_1112/` | Ürünün kart turu: `hil/` 16 HIL senaryosu, `fi/` 22 hata enjeksiyonu ve watchdog testi, `kabul/` kabul ve dayanıklılık (AT-01, AT-05, AT-06, FI-05, FI-07, FI-07b, FI-10, ST-01..03), `*.log` komut çıktıları, `ozet.txt` | 11.12.2026 gece, ürün Release (H-110..H-114 düzeltmeli) | ST-06, HIL-01..14/21/22, FI-01..17, WD-01..10, AT-01..06, ST-01..03 | 07h |
| `statik_kart_st06/` | Statik RTOS nesneli firmware'in kart doğrulaması (üç profil) | 08–11.12.2026 | ST-06 (HIL-01, HIL-03, FI-06, WD-02, LAB-01..03, HW-01/02) | "Statik RTOS nesneleri", 07e, 07h |
| `oncelik_lab/` | Öncelik tersinmesi deneyi (ikili semafor ile mutex), CSV | 06.12.2026, `PRIO_LAB` profili | LAB-01..03 | "Kabul, soak ve öncelik deneyi" |
| `anahtar_kuyruk/` | Kuyruk panosu, arayüzden anahtar yükleme, resetten sonra anahtar | 10–11.12.2026 (son koşu 11.12 gece) | PC-K30..K33 | 07h |
| `web_senaryolar_urun_1312/` | Kart modu sayfasının 16 senaryosu, ürün derlemesiyle (SystemView kaydı olmadan); her senaryonun `kayit.json`'u (ölçütler, sayaçlar, olay günlüğü) | 13.12.2026 akşam, H-115..H-123 düzeltmeli | SVS-01..16 (`--sv-yok`) | 07j |
| `systemview/` | Kart modu sayfasının 18 senaryosu, her biri kısa ve ayrı bir SystemView kaydı (`SVS-xx_*/SVS-xx_1.SVDat`; reset senaryolarında `_2` yeniden açılıştan sonrası) ve `kayit.json`; `kisa_tur.json` sayfaların özeti, `ozet*.txt` ve `gunluk*.txt` betik çıktıları | 15.12.2026, SystemView derlemesi (`hex/akilli_depo_systemview.hex`) | SVS-01..18 | 07l |

## SystemView kayıtlarını açmak

> **Ne oluyor?** `.SVDat` dosyası SEGGER SystemView uygulamasının kayıt biçimidir: kartın task geçişleri ve RTOS çağrıları zaman
> damgasıyla. Açmak karta bir şey yazmaz.

1. SEGGER SystemView'ı kur (V4.10b ile denendi).
2. **File → Load Recording** (Ctrl+O) ile ör. `olcumler/systemview/SVS-12_cpuhog/SVS-12_1.SVDat` dosyasını aç.
3. Açılışta çıkan "System Information" penceresini kapat; **Go → Go to Event** (Ctrl+G) ile `kisa_tur.json`'daki ilgili senaryonun
   `an.olay_no` değerine git (senaryonun önemli anı: tetik, deprem ya da reset).

**Beklenen sonuç:** Timeline'da task satırları; SVS-12'de seçilen andan sonra ctrl'nin 5–10 ms'lik uzun blokları. Ekran
görüntüleri ve anlatım: `systemview/systemview_senaryolar.html`.

SVS-04 ve SVS-18'in kayıtları ayrı bir koşudandır (`ozet_tekrar_svs04_svs18.*`): SVS-04'ün ilk kaydında USB–UART adaptöründe bayt
düşmüştü; SVS-18'de kilitlenme ilk koşuda pencerenin sonunda oluşmuştu.
