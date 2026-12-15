# Üçüncü parti kaynaklar ve lisanslar

Akıllı Depo (STM32F746G-DISCO + FreeRTOS) projesinde başkasının yazdığı kodlar ve lisansları. Bunların dışındaki kodun tamamı
(`App/Src`, `App/Inc`, `App/Display`, `pc/`, `tests/`, `tools/`) bu proje için yazıldı.

| Bileşen | Sürüm | Nerede | Lisans | Lisans metni |
|---|---|---|---|---|
| FreeRTOS Kernel | V10.2.1 (STM32CubeF7 FW_F7 V1.17.4 ile gelen) | `Middlewares/Third_Party/FreeRTOS` | MIT | Her kaynak dosyanın başında |
| STM32F7 HAL sürücüleri | STM32CubeF7 FW_F7 V1.17.4 | `Drivers/STM32F7xx_HAL_Driver` | BSD-3-Clause | `Drivers/STM32F7xx_HAL_Driver/LICENSE.txt` |
| CMSIS çekirdek başlıkları | STM32CubeF7 ile gelen | `Drivers/CMSIS` | Apache-2.0 | `Drivers/CMSIS/LICENSE.txt` |
| CMSIS STM32F7 aygıt dosyaları | STM32CubeF7 ile gelen | `Drivers/CMSIS/Device/ST/STM32F7xx` | Apache-2.0 | `Drivers/CMSIS/Device/ST/STM32F7xx/LICENSE.txt` |
| CubeMX'in ürettiği başlangıç kodu | STM32CubeMX 6.18.1 | `Core/`, `RTOS_Final_Project.ioc`, `STM32F746NGHX_*.ld` | ST'nin lisans koşulları (dosya başlarında) | Dosya başlarında |
| Mbed TLS (yalnız AES-128-GCM için gerekenler; kaynak değiştirilmedi, yalnız `config.h` yeniden yazıldı) | 2.16.2 (STM32CubeF7 paketinden) | `App/Vendor/mbedtls`, başlıklar `App/Inc/mbedtls` | Apache-2.0 | `App/Vendor/mbedtls/LICENSE` |
| SEGGER SystemView ve RTT | SystemView paketi 4.12.0 (uyumluluk 3.32), Bootcamp Hafta 1 kopyası; yerel değişiklikler `App/Vendor/segger/UPSTREAM.md` | `App/Vendor/segger` | SEGGER'in BSD tarzı lisansı | `App/Vendor/segger/LICENSE_SystemView.md`, `LICENSE_RTT.md` |
| X11 misc-fixed 6x13 yazı tipi (kullanılan glifler) | xorg font/misc-misc | `tools/font/6x13_subset.bdf`, üretilmiş hâli `App/Display/display_gen.c` | Kamu malı ("Public domain font. Share and enjoy.") | BDF dosyasının başlığında |

## Kendi önceki çalışmamızdan alınanlar

| Ne | Kaynak | Nerede |
|---|---|---|
| IMU (MPU-6515) SPI sürücüsünün akışı ve yönelim süzgeci | Ödev projesi `Odev_RTOS_Project_H6` (`with_MP257_Zephyr` dalı) | `App/Src/attitude.c` (değiştirilmeden), `App/Src/hw_imu.c` ve `App/Src/imu.c` (FreeRTOS 10.2'ye uyarlandı); her dosyanın başında kaynak notu var |
| Watchdog ve sağlık politikası tasarımı | RTOS Bootcamp Hafta 8 ders firmware'i (yalnız tasarım kaynağı; kodu depoya alınmadı) | Kendi kodumuz: `App/Src/watchdog.c`, `App/Src/health_policy.c` |

## PC tarafında kullanılan araçlar (depoya girmez, kurulur)

| Araç | Ne için | Lisans |
|---|---|---|
| Python 3 + pyserial | Kart testleri, köprü (`pc/kart_kopru.py`) | PSF, BSD-3 |
| Python `cryptography` | PC'nin şifreli bağlantısı (`pc/linksec.py`) | Apache-2.0 / BSD |
| Playwright (Python) | Tarayıcıda sayfa sürmek (kart testleri) | Apache-2.0 |
| Node.js | JS host testleri | MIT |
| SEGGER SystemView (masaüstü uygulaması) | `.SVDat` kayıtlarını açmak | SEGGER'in ücretsiz kullanım lisansı (ticari olmayan) |
