/* Uygulama başlatma: CubeMX init'lerinden sonra (main USER CODE 2), osKernelInitialize/osKernelStart'tan önce.
   Sıra önemli: HAL_Delay ve HAL zaman aşımı kullanan işler ilk RTOS nesnesinden önce yapılır; çünkü scheduler
   başlamadan girilen ilk kritik bölge BASEPRI'yi 5'te bırakır ve TIM6 (HAL tiki, öncelik 15) durur. */
#include "app.h"
#include "board.h"
#include "app_config.h"

#include "FreeRTOS.h"
#include "task.h"

#if APP_PROFILE == APP_PROFILE_BRINGUP
#include "bringup.h"
#elif APP_PROFILE == APP_PROFILE_PRODUCT
#include "product.h"
#elif APP_PROFILE == APP_PROFILE_PRIO_LAB
#include "prio_lab.h"
#endif
#if APP_SYSVIEW
#include "sysview.h"
#endif

#if APP_DMA_SRAM1_TEST
static uint8_t v03_pad[65536];              // yalnız V-03 test derlemesi: DMA tamponlarını SRAM1'e iter (app_config.h)
#endif

void app_start(void)
{
#if APP_DMA_SRAM1_TEST
    v03_pad[0] = 1U;                        // başvuru: bağlayıcı dolguyu atmasın (--gc-sections)
#endif
    board_timer_start();                    // TIM2 1 MHz: timer_us
    if (board_sdram_init() == 0)            // HAL_Delay(1) ve HAL komut zaman aşımı: RTOS nesnesinden önce
    {
        fatal(__FILE__, __LINE__);
    }
    uint16_t session = board_session_new(); // RNG zaman aşımı HAL tikiyle: yine RTOS nesnesinden önce
#if APP_SYSVIEW
    sysview_start();                        // task'lardan önce: oluşturulan her task SystemView tablosuna girer
#endif

#if APP_PROFILE == APP_PROFILE_BRINGUP
    bringup_start(session);
#elif APP_PROFILE == APP_PROFILE_PRODUCT
    product_start(session);
#elif APP_PROFILE == APP_PROFILE_PRIO_LAB
    prio_lab_start(session);            // şartname slayt 10 öncelik deneyi (05_RTOS_Nesneleri 7)
#else
#error "bilinmeyen APP_PROFILE"
#endif
}

/* CubeMX boş görev listesinde defaultTask'ı yeniden ekler; .ioc'de en düşük CMSIS önceliğinde, dış gövdeli ve statik
   (main.c defaultTaskBuffer 128 word + defaultTaskControlBlock, H-108). Uygulama onu kullanmaz: ilk çalıştığında kendini
   siler; belleği statik olduğu için geri verilecek heap yoktur. */
void StartDefaultTask(void *argument)
{
    (void)argument;
    vTaskDelete(NULL);
}
