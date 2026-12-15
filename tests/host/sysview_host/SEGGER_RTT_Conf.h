/* Host testi (HT-SVW-01) için RTT ayarı: kartınkiyle aynı tampon sayıları; tek iş parçacığı, kilit boş. */
#ifndef SEGGER_RTT_CONF_H
#define SEGGER_RTT_CONF_H

#define SEGGER_RTT_MAX_NUM_UP_BUFFERS    2
#define SEGGER_RTT_MAX_NUM_DOWN_BUFFERS  2
#define BUFFER_SIZE_UP                   16
#define BUFFER_SIZE_DOWN                 16
#define RTT_USE_ASM                      0
#define SEGGER_RTT_LOCK()
#define SEGGER_RTT_UNLOCK()

#endif
