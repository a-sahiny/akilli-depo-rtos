# Akıllı Depo · RTOS Bootcamp bitirme projesi

STM32F746G-DISCO kartı FreeRTOS ile depo denetleyicisidir: 4 taşıyıcı ve 2 kurtarıcı robota (YR) iş atar, rota planlar, bölge
rezervasyonu ve geçiş izni (GRANT) verir, arızaları ve depremi yönetir. PC'deki HTML sayfası robotların fiziğini canlandırır ve
kartla ST-LINK sanal seri portu üzerinden şifreli ikili protokolle konuşur. Kartın izni olmadan hiçbir robot yeni bir bölgeye girmez.

## Teslim paketi

| İstenen | Nerede |
|---|---|
| CubeIDE projesi | Depo kökü: `RTOS_Final_Project.ioc`, `.project`, `.cproject`, `App/`, `Core/`, `Drivers/`, `Middlewares/`, bağlayıcı betikleri |
| HEX | `hex/akilli_depo_urun.hex` (ürün), `hex/akilli_depo_systemview.hex` (SystemView kaydı açık) |
| HTML kaynakları | `pc/pc_kart_modu.html` (kartla), `pc/pc_uygulamasi.html` (simülasyon), köprü `pc/kart_kopru.py`; kaynakları `tools/html/`; algoritma sayfaları `docs/19_Algoritmalar/` (sözde kodları `docs/07_Algoritmalar/ALGORITMALAR.md`) |
| Temiz kurulum README'si | Bu dosya (bölüm 1–5); prova sonucu bölüm 6 |
| Mimari ve sahiplik diyagramı | `mimari/task_ve_rtos_nesneleri.html` (task'lar, RTOS nesneleri, kim yazar / kim okur, tıklanabilir graf), `mimari/animasyonlu_mimari.html`, `mimari/MIMARI.md`, `mimari/RTOS_NESNELERI.md` |
| Protokol belgesi | `protokol/PROTOKOL.md` |
| Otomatik test komutları | `tests/host` (PC'de), `tests/hil` (kartta); komutlar bölüm 5 |
| Ham ölçümler | `olcumler/` (içeriği `olcumler/README.md`) |
| Hata matrisi | `hata_matrisi/HATA_MATRISI.md` |
| SystemView çıktıları | `systemview/systemview_senaryolar.html` (18 senaryo, ekran görüntüleriyle), kayıtlar `olcumler/systemview/` |
| AI kullanım kaydı | `AI_KULLANIM.md` |
| Üçüncü parti kaynaklar ve lisanslar | `LISANSLAR.md` |

## 1. Gerekenler (sürümleriyle)

| Araç | Sürüm (denendi) | Ne için |
|---|---|---|
| Git | 2.49 | Depoyu almak |
| STM32CubeIDE | 2.3.0 (GNU Tools for STM32 14.3) | Firmware derleme |
| STM32CubeProgrammer | 2.x | Karta yükleme |
| Python | 3.12 + `pyserial`, `cryptography`, `playwright` | Köprü, kart testleri, sayfa üretimi |
| Google Chrome | güncel | Kart modu sayfası |
| MSYS2 (gcc + mingw32-make) | gcc 13.2 | PC'deki birim testleri |
| Node.js | 24 | JS birim testleri |
| SEGGER SystemView | V4.10b | `.SVDat` kayıtlarını açmak (isteğe bağlı) |

Derleme için gereken bütün kaynaklar depodadır (HAL, CMSIS, FreeRTOS, mbedTLS alt kümesi, SEGGER kaynakları): araçlar kurulduktan
sonra internet gerekmez.

## 2. Depoyu almak

> **Ne oluyor?** Depo `C:\akilli-depo-rtos` klasörüne kopyalanır. Aşağıdaki bütün komutlar bu klasörü kullanır; başka bir klasör
> seçersen komutlardaki `C:\akilli-depo-rtos` kısmını o klasörün tam yoluyla değiştir.

PC'de (PowerShell):

```powershell
# Depoyu C:\akilli-depo-rtos klasörüne klonla
git clone https://github.com/a-sahiny/akilli-depo-rtos.git C:\akilli-depo-rtos
```

**Beklenen sonuç:** `C:\akilli-depo-rtos` klasöründe bu README ve `App`, `Core`, `hex` gibi klasörler.

## 3. Firmware'i derlemek

> **Ne oluyor?** CubeIDE'nin pencere açmayan derleyicisi projeyi geçici bir çalışma alanına alır ve Debug ile Release
> yapılandırmalarını derler. Ürün firmware'i Release (-O2) derlemesidir. Karta bir şey yazılmaz.

PC'de (PowerShell):

```powershell
# CubeIDE'nin ayar klasörü (proje burada değil, depoda kalır)
New-Item -ItemType Directory -Force C:\Temp\cubeide_ws | Out-Null
```

```powershell
# Projeyi çalışma alanına al ve iki yapılandırmayı derle
& "C:\ST\STM32CubeIDE_2.3.0\STM32CubeIDE\stm32cubeidec.exe" --launcher.suppressErrors -nosplash -application org.eclipse.cdt.managedbuilder.core.headlessbuild -data C:\Temp\cubeide_ws -import C:\akilli-depo-rtos -build all
```

**Beklenen sonuç:** iki kez `Build Finished. 0 errors`; çıktılar `C:\akilli-depo-rtos\Release\RTOS_Final_Project.elf` ve
`C:\akilli-depo-rtos\Debug\RTOS_Final_Project.elf`. Kalan 5 uyarı CubeMX / HAL dosyalarındadır. **Olmazsa:** CubeIDE başka bir
klasöre kuruluysa `stm32cubeidec.exe`'nin yolunu düzelt; proje bu çalışma alanında zaten varsa `-import ...` kısmını sil.
Pencereyle aynı iş: File → Import → Existing Projects into Workspace → `C:\akilli-depo-rtos` → Build.

## 4. Karta yüklemek ve PC sayfasını çalıştırmak

> **Ne oluyor?** STM32CubeProgrammer kartın üstündeki ST-LINK üzerinden (SWD) HEX dosyasını flash'a yazar, doğrular (`-v`) ve
> kartı yeniden başlatır (`-rst`); kartın önceki programı silinir. Sonra köprü programı kartın seri portunu açar ve kart modu
> sayfasını yalnız bu bilgisayardan erişilebilen bir web sunucusundan sunar.

PC'de (PowerShell), kart CN14 (ST-LINK USB) ile bağlıyken:

```powershell
# Ürün firmware'ini yaz, doğrula, kartı başlat
& "C:\Program Files\STMicroelectronics\STM32Cube\STM32CubeProgrammer\bin\STM32_Programmer_CLI.exe" -c port=SWD -w C:\akilli-depo-rtos\hex\akilli_depo_urun.hex -v -rst
```

```powershell
# Köprüyü başlat; COM6 kartın ST-LINK seri portudur (Aygıt Yöneticisi → Bağlantı noktaları'nda kendi numaranı bul)
python -I C:\akilli-depo-rtos\pc\kart_kopru.py --port COM6
```

Sonra Chrome'da `http://127.0.0.1:8765/pc/pc_kart_modu.html` → "Köprüye bağlan" → "Başlat".

**Beklenen sonuç:** `Download verified successfully`; sayfada kart oturumu açılır, açılış senkronundan sonra robotlar yürür, üst
satırdaki 18 senaryo menüden başlatılır. **Olmazsa:** `No ST-LINK detected` → kabloyu ve Aygıt Yöneticisi'ni denetle; sayfa
bağlanmıyorsa COM portunu başka bir program (hata ayıklama oturumu, başka sekme) tutuyor olabilir.

## 5. Otomatik testler

> **Ne oluyor?** Kartta çalışan saf modüller (CRC, çerçeve, protokol, rezervasyon, planlayıcı, kilitlenme, sağlık politikası,
> deprem tepkisi) PC'nin gcc'siyle derlenip sınanır; JS eşleri C ile aynı kararı verir mi bakılır; kartın karar çekirdeği PC
> simülatörüyle kapalı döngüde (SIL) koşar. Karta bir şey yazılmaz.

PC'de (PowerShell):

```powershell
# MSYS2 derleyicisi bu oturumda bulunsun (PATH'in sonuna eklenir; kalıcı PATH değişmez)
$env:PATH = $env:PATH + ';C:\msys64\ucrt64\bin;C:\msys64\usr\bin'
```

```powershell
# Bütün PC testlerini derle ve koştur
mingw32-make -C C:\akilli-depo-rtos\tests\host
```

**Beklenen sonuç:** 134 `PASS` satırı ve en sonda `ALL HOST TESTS PASS`. **Olmazsa:** `gcc --version` çalışıyor mu bak;
`ModuleNotFoundError: cryptography` görürsen `python -m pip install cryptography`.

Kart testleri (kart bağlı, IMU takılı; `C:\akilli-depo-rtos` klasöründe çalıştırılır):

| Komut | Ne sınar | Süre |
|---|---|---|
| `node tests\hil\test_hil.js` | 16 HIL senaryosu (SIL senaryoları gerçek kartta) | ~26 dk |
| `python -I tests\hil\product_fi.py` | 22 hata enjeksiyonu ve watchdog testi | ~2 dk |
| `node tests\hil\test_hil.js --set kabul` | Kabul ve dayanıklılık (AT-01..06, FI-05/07/10, ST-01..03) | ~33 dk |
| `python -I tests\hil\sysview_senaryo.py --sv-port COM10 --port COM6 --http 8767 --out results\sysview_senaryolar` | Kart modu sayfasının 18 senaryosu, her biri ayrı SystemView kaydıyla (kartta `hex\akilli_depo_systemview.hex`, USART6'ya bağlı 3,3 V USB–UART adaptörü: D1 → adaptör RX, D0 → adaptör TX, GND) | ~20 dk |

Sonuçların özeti `hata_matrisi/HATA_MATRISI.md`, ham kayıtlar `olcumler/`.

## 6. Temiz kurulum provası (15.12.2026)

Proje boş bir klasöre klonlanıp yeni bir CubeIDE çalışma alanında derlendi:

- **Derleme:** Debug ve Release 0 hata. Release'in HEX'i `hex/akilli_depo_urun.hex` ile bayt bayt aynı (SHA-256 `3553FDD7C30B2654…`).
- **PC testleri:** 134 PASS, `ALL HOST TESTS PASS`.
- **Sayfa denetimi:** `build.py --check` 17 / 17 AYNI (üretilen sayfalar depodakilerle aynı).

Klonlama dışında hiçbir adım ağdan dosya indirmez.

## 7. Sayfaları yeniden üretmek

```powershell
# Algoritma sayfalarını, animasyonlu mimariyi ve PC uygulamalarını kaynaklarından üret (önce bölüm 5'teki PC testleri koşulmuş olmalı)
python -I C:\akilli-depo-rtos\tools\html\build.py
```

```powershell
# Sayfaların kaynaklarıyla aynı olduğunu denetle (yazmaz)
python -I C:\akilli-depo-rtos\tools\html\build.py --check
```

**Beklenen sonuç:** her sayfa için `AYNI`.
