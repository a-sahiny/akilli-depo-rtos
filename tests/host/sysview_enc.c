/* HT-SVW-01: SystemView akış çözücüsünün (tests/hil/sysview_uart.py) sınaması için gerçek SEGGER kodlayıcısıyla akış üretir.
   App/Vendor/segger/SEGGER_SYSVIEW.c + SEGGER_RTT.c host'ta derlenir (ayarlar tests/host/sysview_host). Bilinen sayıda olay
   kaydedilir, RTT kanal 1 her partiden sonra boşaltılır (taşma yok). Çıktı: <ad>_akis.bin ve <ad>_beklenen.json.
   Kullanım: sysview_enc <çıktı öneki> <isr: 0 ya da 1>   (1: üç kesme girişi ve çıkışı da kaydedilir; SVW-05'in yakaladığı kanıtı) */
#include "SEGGER_SYSVIEW.h"
#include "SEGGER_RTT.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

unsigned host_ts;
unsigned host_irq;

static const char *const names[6] = { "parser", "ctrl", "tx", "imu", "display", "supervisor" };
static FILE *out;

static void desc(void)
{
    SEGGER_SYSVIEW_SendSysDesc("N=Akilli Depo,D=STM32F746NG,C=Cortex-M7,O=FreeRTOS");
}

/* Kanal 1'de biriken baytları dosyaya yazar. */
static void drain(void)
{
    unsigned char buf[1024];
    unsigned n;
    while ((n = SEGGER_RTT_ReadUpBufferNoLock(SEGGER_SYSVIEW_RTT_CHANNEL, buf, sizeof(buf))) > 0U)
    {
        fwrite(buf, 1, n, out);
    }
}

int main(int argc, char **argv)
{
    char path[512];
    unsigned exec = 0U;
    unsigned stop_ready = 0U;
    unsigned idle = 0U;
    unsigned api = 0U;
    unsigned isr = 0U;

    if (argc != 3)
    {
        return 2;
    }
    int with_isr = atoi(argv[2]);
    snprintf(path, sizeof(path), "%s_akis.bin", argv[1]);
    out = fopen(path, "wb");
    if (out == NULL)
    {
        return 2;
    }
    host_ts = 1000U;
    SEGGER_SYSVIEW_Init(1000000U, 216000000U, NULL, desc);
    SEGGER_SYSVIEW_Start();                     // PC'nin başlat komutu: eşzamanlama, TRACE_START, INIT, sistem tanımı
    drain();
    for (unsigned t = 0; t < 6U; ++t)
    {
        SEGGER_SYSVIEW_TASKINFO ti;
        memset(&ti, 0, sizeof(ti));
        ti.TaskID = 0x20001000U + 0x100U * t;
        ti.sName = names[t];
        ti.Prio = t + 1U;
        ti.StackBase = 0x20002000U + 0x400U * t;
        ti.StackSize = 1024U;
        SEGGER_SYSVIEW_SendTaskInfo(&ti);       // TASK_INFO + STACK_INFO
    }
    drain();
    for (unsigned r = 0; r < 400U; ++r)
    {
        unsigned id = 0x20001000U + 0x100U * (r % 6U);
        host_ts += 37U + (r % 50U) * 13U;       // farklı uzunlukta zaman farkları (1, 2, 3 baytlık LEB128)
        SEGGER_SYSVIEW_OnTaskStartExec(id);
        ++exec;
        if ((r % 3U) == 0U)
        {
            SEGGER_SYSVIEW_RecordU32x4(32U + 50U, 0x20004000U + r, 0U, 100000U * r, 0U);   // kuyruk API olayı (>= 32)
            ++api;
        }
        if ((r % 4U) == 0U)
        {
            SEGGER_SYSVIEW_OnTaskStopReady(id, 4U);   // Blocked
            ++stop_ready;
        }
        if ((r % 7U) == 0U)
        {
            SEGGER_SYSVIEW_OnIdle();
            ++idle;
        }
        if ((with_isr != 0) && ((r % 130U) == 5U))
        {
            host_irq = 53U;
            SEGGER_SYSVIEW_RecordEnterISR();
            SEGGER_SYSVIEW_RecordExitISR();
            host_irq = 0U;
            ++isr;
        }
        drain();
    }
    SEGGER_SYSVIEW_Stop();
    drain();
    fclose(out);
    snprintf(path, sizeof(path), "%s_beklenen.json", argv[1]);
    FILE *j = fopen(path, "w");
    if (j == NULL)
    {
        return 2;
    }
    fprintf(j, "{\"TASK_START_EXEC\": %u, \"TASK_STOP_READY\": %u, \"IDLE\": %u, \"api\": %u, \"ISR_ENTER\": %u, \"ISR_EXIT\": %u, "
               "\"TASK_INFO\": 6, \"STACK_INFO\": 6}\n", exec, stop_ready, idle, api, isr, isr);
    fclose(j);
    printf("sysview_enc: %u görev geçişi, %u Blocked, %u IDLE, %u API, %u kesme\n", exec, stop_ready, idle, api, isr);
    return 0;
}
