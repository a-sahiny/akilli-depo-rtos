# tools/cubemx · CubeMX projesini kurma ve onaylı satırlar

| Dosya | İş |
|---|---|
| `mk_ioc.py` | `RTOS_Final_Project.ioc`'yi metin olarak kurar. Taban: `C:\Users\Asus\Documents\GitHub\RTOS_IMU\RTOS_IMU.ioc` (kartta çalışmış FreeRTOS + SPI2 + USART1 projesi); LTDC/FMC pinleri ve zamanlamaları CubeMX'in kart şablonundan (`C:\Program Files\STMicroelectronics\STM32Cube\STM32CubeMX\db\plugins\boardmanager\boards\C70_Discovery_STM32F746G-DISCO_STM32F746NGH_Board_AllConfig.ioc`); değerler `docs/03`, `05`, `09`, `10`'dan |
| `apply_user_code.py` | Kullanıcının 04.12.2026'da onayladığı 12 maddeyi (`USER CODE` satırları ve `.cproject` ayarları) ve 06.12.2026'da onayladığı iki `FreeRTOSConfig.h` `USER CODE Defines` ekini (K-29 CPU payı sayacı, TICK-01 tick kancası) uygular; `--check` yalnız denetler (çıkış kodu 0 = hepsi yerinde) |

Depodaki `.ioc` bu betiğin çıktısının CubeMX tarafından yüklenip kaydedilmiş hâlidir; projeyi değiştirmek için `.ioc`'yi CubeMX penceresinde açıp düzenlemek yeterlidir, betiği yeniden çalıştırmak gerekmez. Ayrıntı ve belgeden sapmalar: `docs/18_Bringup/BRINGUP.md` bölüm 2 ve 3.

## CubeMX komut satırı notları (STM32CubeMX 6.18.1)

- Komut satırı: `"C:\Program Files\STMicroelectronics\STM32Cube\STM32CubeMX\jre\bin\java.exe" -jar "C:\Program Files\STMicroelectronics\STM32Cube\STM32CubeMX\STM32CubeMX.exe" -q <betik.txt>`. Betik satırları: `config load <ioc>`, `config saveas <yeni klasör>\RTOS_Final_Project.ioc`, `project generate`, `exit`.
- Proje, yüklenen `.ioc`'nin **kendi klasörüne** üretilirken komut satırında sessizce bekliyor (iki deneme, 420 s). Yeni bir klasöre (`config saveas`) üretim çalışıyor. Yerinde yeniden üretim CubeMX penceresinden yapılır.
- 08.12.2026: yeni klasöre üretim de iki kez (önceden `Core` kopyalanmış ve boş klasör) `project generate`'te 900 s takıldı. `defaultTask` statik bloğu CubeMX şablonundan (`db/templates/freertos_vars_cmsis_v2.ftl` F7 dalı, `freertos_typedefs_cmsis_v2.ftl`) `main.c`'ye birebir uygulandı; `.ioc` aynı ayarı taşıdığı için pencereden üretim aynı metni verir.
- Varsayılan MPU bölgesi açıkken (`default_mode_Activation=1`) bölge 1 anahtarları `_S` eklidir: `Enable_S-Cortex_Memory_Protection_Unit_Region1_Settings_S` gibi.
- FreeRTOS açıkken CubeMX, FromISR kullanabilen çevre birimi kesmelerinin NVIC önceliğini yüklemede 5'e çekiyor (V-08).
- Boş FreeRTOS görev listesinde CubeMX `defaultTask`'ı yeniden ekliyor; görev en düşük öncelikte ve "As external" tutulur, gövdesi `App/Src/app.c`'de kendini siler. 08.12.2026'dan beri statik bellekli (`Static,defaultTaskBuffer,defaultTaskControlBlock`, kullanıcı onayı).
- MPU bölge 0 (spekülasyon varsayılan bölgesi) alt bölge maskesi `CORTEX_M7.SubRegionDisable_Spec` anahtarıyla verilir (CubeMX varsayılanı 0x87). Bu projede **0xA7**: 0x87 FMC yazmaçlarını (0xA000_0000) kapatıyor, kart açılışta MemManage'de kalıyordu (`docs/18_Bringup/hata_raporu` H-01).
- `HAL_MPU_Enable` MemManage istisnasını açar; `fault_note()` bu yüzden `MemManage_Handler`'da da var (12. madde, H-02).
- CubeIDE penceresi `.cproject`'te öznitelik sırasını değiştirebilir; `--check` değerlere bakar, sıraya bakmaz (H-22).

## Yeniden üretimden sonra denetim

PC'de (PowerShell):

```powershell
# Onaylı satırlar yerinde mi (değiştirmez)
python C:\Users\Asus\Documents\GitHub\RTOS_Final_Project\tools\cubemx\apply_user_code.py C:\Users\Asus\Documents\GitHub\RTOS_Final_Project --check
```

Beklenen: bütün satırlar `PRESENT`, çıkış kodu 0.
