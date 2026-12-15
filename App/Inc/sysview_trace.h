/* FreeRTOS izleme makrolarını SEGGER SystemView'a bağlar. Yalnız APP_SYSVIEW 1 iken FreeRTOSConfig.h (USER CODE Defines)
   içerir. Satıcı başlığı App/Vendor/segger'dedir; .cproject'e içerme yolu eklenmez, göreli yolla bulunur (içindeki içermeler
   kendi klasöründen çözülür). Kesme olayları uyarlama başlığında boştur. */
#ifndef SYSVIEW_TRACE_H
#define SYSVIEW_TRACE_H

#include "../Vendor/segger/SEGGER_SYSVIEW_FreeRTOS.h"

#endif
