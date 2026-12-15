/* SEGGER SystemView ayarları (APP_SYSVIEW 1; App/Src/sysview.c). Satıcı kaynağı App/Vendor/segger bu dosyayı App/Inc'ten
   içerir. Kayıt tamponu RTT kanal 1'de; USART6 TX DMA'sı onu PC'ye boşaltır. */
#ifndef SEGGER_SYSVIEW_CONF_H
#define SEGGER_SYSVIEW_CONF_H

#define SEGGER_SYSVIEW_RTT_CHANNEL      1
#define SEGGER_SYSVIEW_RTT_BUFFER_SIZE  8192        // 921600 baud ≈ 92 KB/s: 8 KB yaklaşık 89 ms'lik olay patlamasını taşır
#define SEGGER_SYSVIEW_TIMESTAMP_BITS   32          // TIM2 32 bit, 71,6 dakikada sarar

/* Zaman damgası: TIM2, 1 MHz (FreeRTOS çalışma süresi sayacıyla aynı; app_start'ta başlar). DWT kullanılmaz (H-27). */
unsigned long rtstats_counter(void);
#define SEGGER_SYSVIEW_GET_TIMESTAMP()  ((U32)rtstats_counter())

/* Her olay kayıt tamponuna girince: USART6 TX DMA'sı boştaysa sysview.c sıradaki parçayı başlatır (bekleme yok). */
void sysview_on_event(unsigned bytes);
#define SEGGER_SYSVIEW_ON_EVENT_RECORDED(n) sysview_on_event(n)

#endif
