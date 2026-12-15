/* FreeRTOS çalışma süresi sayacı (U3): configGENERATE_RUN_TIME_STATS için zaman kaynağı. FreeRTOSConfig.h USER CODE
   Defines bloğundaki iki tanım bu fonksiyonları çağırır. Sayaç TIM2: 1 MHz, 32 bit serbest (71 dk'da sarar; TASKS
   pencere farkı alır, sarma sorun değil). */
#include "board.h"

/* vTaskStartScheduler'dan çağrılır. TIM2 app_start'ta (board_timer_start) zaten çalışıyor: yapılacak iş yok. */
void rtstats_timer_init(void)
{
}

unsigned long rtstats_counter(void)
{
    return (unsigned long)timer_us();
}
