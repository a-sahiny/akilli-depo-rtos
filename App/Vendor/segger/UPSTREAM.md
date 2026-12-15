# SEGGER SystemView ve RTT kaynakları

Bu klasör SEGGER SystemView'ın hedef tarafı kaynaklarıdır (APP_SYSVIEW 1, `App/Src/sysview.c`). İndirilmedi: kullanıcının Bootcamp
deposundan kopyalandı (13.12.2026).

| Dosya | Nereden | Sürüm |
|---|---|---|
| `SEGGER_SYSVIEW.c/.h`, `SEGGER_SYSVIEW_ConfDefaults.h`, `SEGGER_SYSVIEW_Int.h` | `RTOS_Bootcamp\Hafta_1\firmware\Button_Task\Middlewares\Third_Party\SEGGER\SystemView` (kaynağı `Hafta_1\SystemViewer_SourceCode`, paket 4.12.0) | SystemView uyumluluk sürümü 3.32 |
| `SEGGER_RTT.c/.h`, `SEGGER_RTT_ConfDefaults.h` | aynı yerin `RTT` klasörü (SEGGERMicro/RTT, commit `4d8feab3`) | yalnız C uygulaması (`RTT_USE_ASM 0`) |
| `SEGGER.h`, `Global.h` | aynı yerin `SEGGER` klasörü | |
| `SEGGER_SYSVIEW_FreeRTOS.c/.h` | aynı yerin `FreeRTOS` klasörü (SEGGER V10 uyarlaması + Bootcamp'in görev durumu ekleri) | FreeRTOS 10.2.0 |
| `SEGGER_SYSVIEW_REC.c/.h` | aynı yerin `Recorder` klasörü (SEGGER UART kaydedici durum makinesi) | |
| `LICENSE_SystemView.md`, `LICENSE_RTT.md` | özgün lisans dosyaları | |

## Bu projedeki yerel değişiklikler

1. Dört `.c` dosyasının başında `#include "app_config.h"` + `#if APP_SYSVIEW`, sonunda `#endif`: anahtar kapalıyken dosya boş
   derlenir (Bootcamp'te yalnız FreeRTOS uyarlamasında `APP_TRACE_BACKEND` koruması vardı).
2. `SEGGER_SYSVIEW_FreeRTOS.h`:
   - `SYSVIEW_FREERTOS_MAX_NOF_TASKS` 8 → 12 (açılışta 9 task: 6 uygulama + IDLE + Tmr Svc + defaultTask).
   - `SYSVIEW_RECORD_QUEUE` süzgeci kalktı: semaphore ve mutex (`uxItemSize` 0) olayları da kaydedilir (A18 mutex'leri görünür).
   - Kesmeden gelen kuyruk olayları (`traceQUEUE_*_FROM_ISR*`) boş; kesme makroları (`traceISR_*`) zaten boştu. Kesme
     kaydedilmez (kullanıcı kararı, 13.12.2026). Kesme süreleri o an çalışan task'ın içinde görünür.
3. `SEGGER_SYSVIEW_REC.c/.h`: üç `#include <SEGGER_…h>` satırı tırnaklı yapıldı; başlıklar bu klasörden çözülür, `.cproject`'e
   içerme yolu eklenmez.
4. Ayar başlıkları bu klasörde değil, `App/Inc`'tedir: `SEGGER_SYSVIEW_Conf.h` (8 KB tampon, TIM2 1 MHz zaman damgası,
   olay kancası `sysview_on_event`) ve `SEGGER_RTT_Conf.h` (PRIMASK kilidi).

FreeRTOS çekirdeğine (`Middlewares/Third_Party/FreeRTOS/Source/tasks.c`) SEGGER `FreeRTOSV10_Core.patch`'inin görev durumu kısmı
uygulandı (kullanıcı onayı, tam satırlar); `port.c`'deki SysTick kesme izlemesi alınmadı. CubeMX FreeRTOS kaynaklarını yeniden
üretirse bu ekler kaybolur: `tests/hil/sysview_uart.py`'nin SVW-04c kontrolü (Blocked durumları) bunu yakalar.
