/* Host testi (HT-SVW-01) için SystemView ayarı: kartınkiyle aynı kanal ve tampon; zaman damgası ve kesme kimliği testten. */
#ifndef SEGGER_SYSVIEW_CONF_H
#define SEGGER_SYSVIEW_CONF_H

#define SEGGER_SYSVIEW_RTT_CHANNEL      1
#define SEGGER_SYSVIEW_RTT_BUFFER_SIZE  8192
#define SEGGER_SYSVIEW_TIMESTAMP_BITS   32
extern unsigned host_ts;                        // test her olaydan önce ilerletir (µs)
extern unsigned host_irq;                       // "etkin kesme" (0: görev bağlamı)
#define SEGGER_SYSVIEW_GET_TIMESTAMP()  (host_ts)
#define SEGGER_SYSVIEW_GET_INTERRUPT_ID() (host_irq)

#endif
