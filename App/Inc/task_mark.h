/* Task süre ölçümünün RTOS tarafı (U3): ölçüm kayıtları task_mark.c'de; her task kendi kaydını yazar, tx_task saniyede
   bir tm_take ile okur. Zaman TIM2 (1 MHz) ile; yazma ve okuma kısa kritik bölgede (çok alanlı kayıt bütün yazılır). */
#pragma once

#include "task_stats.h"

void tm_begin(uint8_t id);                  // bloklayan çağrıdan dönüş: tur başı
void tm_end(uint8_t id);                    // bir sonraki bloklayan çağrıdan önce: tur sonu
void tm_tick(uint8_t id);                   // periyodik iş yapıldı
void tm_take(uint8_t id, TaskWindow *w);    // pencereyi al ve sıfırla (tek çağıran tx_task)
uint32_t tm_misses(uint8_t id);             // açılıştan beri kaçan periyot (A17, okuyan supervisor)
