/* Ekran modülünün (App/Display, 10_Ekran) çekirdeğe açılan tek arayüzü. Çekirdek ekrana yalnız bu dosyadan bağlanır.
   Modül iki yolla çıkarılır, ikisinde de başka dosyaya dokunmadan hatasız derlenir (DSP-RM-01/02):
     1) app_config.h'de APP_DISPLAY 0
     2) App/Display klasörünü silmek (__has_include onu bulamaz, saplamalar devreye girer)
   Saplamalarda ekran yoktur: display_feed çerçeveyi tüketmez, display_stats 0 döner (TEST_DISPLAY -> NO_DEVICE). */
#ifndef DISPLAY_API_H
#define DISPLAY_API_H

#include <stdint.h>
#include "app_config.h"

#if defined(__has_include)
#if __has_include("../Display/scene.h")
#define DISPLAY_PRESENT 1
#endif
#endif
#ifndef DISPLAY_PRESENT
#define DISPLAY_PRESENT 0
#endif

#define DISPLAY_ON  ((APP_DISPLAY != 0) && (DISPLAY_PRESENT != 0))

/* Bring-up demosu: PC -> Kart sahne çerçeveleri (yükler 08_Protokol 4.2.3 SCENE_R / SCENE_S düzeninde, panel eki 10_Ekran 5) */
#define DISPLAY_MSG_SCENE_R  0x0DU
#define DISPLAY_MSG_SCENE_S  0x0EU
#define DISPLAY_MSG_PANEL    0x0FU

typedef struct
{
    uint32_t frames;                    // LTDC'ye verilen kare
    uint32_t scenes;                    // yayımlanan sahne (R + S + P aynı seq)
    uint32_t decode_err;                // reddedilen çerçeve
    uint32_t pair_miss;                 // P geldi ama R/S'nin seq'i tutmadı
    uint32_t dma2d_err;                 // DMA2D hatası ya da zaman aşımı
    uint32_t vsync_timeouts;            // katman adresi 25 ms'de yüklenmedi
    uint32_t pause_timeouts;            // display_pause onayı gelmedi
    uint16_t fps10;                     // son 1 s, x10
    uint16_t last_seq;                  // son çizilen sahnenin seq'i
    uint16_t ops_max;                   // bir karedeki en çok işlem
    uint16_t ops_dropped;               // sığmayan işlem (0 olmalı)
    uint32_t front_addr;                // LTDC'nin okuduğu tampon
    uint32_t frame_us_max;              // çizim + çevirme en uzun (µs)
    uint32_t stack_free;                // display_task stack'inin en az boş kalan kısmı (word)
    uint32_t flags;                     // b0 donduruldu (test), b1 duraklatıldı (worker testi), b2 180° döndürülmüş
} DisplayStats;

#if DISPLAY_ON

void display_start(void);                                              // nesneler + display_task (scheduler öncesi)
int display_feed(uint8_t type, const uint8_t *payload, uint16_t len);  // link_task: demo çerçevesi; tüketildiyse 1
void display_pause(void);                                              // worker: SDRAM/LTDC/DMA2D testi öncesi; dönüşte ekran durmuş, katman FB0'da
void display_resume(uint32_t hold_ms);                                 // worker: test sonrası; hold_ms boyunca test görüntüsü kalır (HW-04 göz kontrolü), sonra ekran arka planı yeniden kurar
int display_stats(DisplayStats *out);                                  // 1: modül var
void display_freeze(int on);                                           // test: 1 iken yeni kare çizilmez, gösterilen tampon kararlı (SWD dökümü)

#else

static inline void display_start(void)
{
}

static inline int display_feed(uint8_t type, const uint8_t *payload, uint16_t len)
{
    (void)type;
    (void)payload;
    (void)len;
    return 0;
}

static inline void display_pause(void)
{
}

static inline void display_resume(uint32_t hold_ms)
{
    (void)hold_ms;
}

static inline int display_stats(DisplayStats *out)
{
    (void)out;
    return 0;
}

static inline void display_freeze(int on)
{
    (void)on;
}

#endif

#endif
