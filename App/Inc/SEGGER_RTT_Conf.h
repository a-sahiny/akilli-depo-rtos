/* SEGGER RTT ayarları (APP_SYSVIEW 1). RTT burada yalnız RAM'deki halka tampondur: veriyi PC'ye J-Link değil USART6 taşır
   (App/Src/sysview.c). Kanal 1 SystemView'ındır (yukarı: olaylar, aşağı: PC'nin komutları). */
#ifndef SEGGER_RTT_CONF_H
#define SEGGER_RTT_CONF_H

#define SEGGER_RTT_MAX_NUM_UP_BUFFERS    2          // 0 kullanılmaz, 1 SystemView
#define SEGGER_RTT_MAX_NUM_DOWN_BUFFERS  2
#define BUFFER_SIZE_UP                   16         // kanal 0 (kullanılmıyor): en küçük
#define BUFFER_SIZE_DOWN                 16
#define RTT_USE_ASM                      0          // yalnız C uygulaması

/* Kilit PRIMASK ile: iç içe çağrıya uygun (önceki durum geri yüklenir). Görev, çekirdek kancası ve kesme bağlamından çağrılır;
   kilit tutulurken yalnız bellek kopyası yapılır, bekleme yoktur. */
#define SEGGER_RTT_LOCK()   { unsigned rtt_primask;                                                           \
                              __asm volatile ("mrs %0, primask\n\tcpsid i" : "=r" (rtt_primask) :: "memory");
#define SEGGER_RTT_UNLOCK()   __asm volatile ("msr primask, %0" :: "r" (rtt_primask) : "memory");          \
                            }

#endif
