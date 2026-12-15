/* İş dağıtıcı ve yaşlandırma (A-09) ile yolu olmayan taşıyıcının davranışı (A-08 kuralı, burada kodlanır). Saf modül,
   tek çağıran ctrl_task: iş tablosu ve taşıyıcıların iş durumu burada, rotalar World'de (R->goal, R->route).
   JS eşi tools/html/19_algo/common/dispatch.js; host testi HT-DP. */
#ifndef DISPATCH_H
#define DISPATCH_H

#include "world.h"

#define JOB_MAX         32U             // iş tablosu (08_Protokol JOB_ADD; dolu → JA_FULL)
#define DP_PRIO_BONUS   10U             // acil iş skora 10 ekler: 10 s öne geçer
#define DP_AGE_CAP_S    60U             // yaş katkısı en çok 60 (eski iş sonsuz büyümez, skor ≤ 70)
#define DP_NOROUTE_MS   2000U           // yolsuz kalma sınırı: sonra iş sıraya döner / robot parka gider
#define DP_RETRY_MS     1000U           // yolsuz robot için planlayıcı tekrar aralığı
#define DP_ACT_MAX      24U             // tur başına karar listesi (8 robot × en çok 3 karar)
#define DP_VMAX_DEF     400U            // cm/s: en yüksek hızı bilinmeyen robot (PC fiziği %100 = 40 px/s, 1 px = 10 cm)
#define DP_PIN_FAST     0xFEU           // dispatch_move hedefi: boştaki en hızlı robot (A8)

typedef enum
{
    JOB_FREE = 0,                       // kayıt boş (iş bitti ya da hiç eklenmedi)
    JOB_PENDING,                        // sırada, yaşlanıyor
    JOB_ASSIGNED,                       // robot yükleme istasyonuna gidiyor
    JOB_LOADED                          // yük robotta
} JobState;

typedef enum
{
    JA_ADDED = 0,
    JA_DUPLICATE,                       // aynı kimlikli iş tabloda
    JA_FULL,                            // 32 iş dolu
    JA_BAD_ARG                          // alma yükleme istasyonu değil, teslim teslim istasyonu değil ya da öncelik > 1
} JobAdd;

typedef enum
{
    DS_NONE = 0,                        // YR ya da kullanılmayan robot
    DS_PARKED,                          // park yuvasında, boşta
    DS_TO_PARK,                         // parka gidiyor, boşta sayılır (iş verilebilir)
    DS_TO_PICKUP,
    DS_TO_DROP,
    DS_GOTO                             // operatörün düğümüne gidiyor / orada bekliyor; boşta sayılır (A9 GIT)
} DState;

typedef enum
{
    DA_ROUTE = 1,                       // a: amaç (PUR_*), b: 1 rota var / 0 yol yok
    DA_PULL_OVER,                       // yolsuz robot güvenlik şeridine çekilir (ctrl GRANT verir)
    DA_REQUEUE,                         // yüksüz robotun işi sıraya döndü
    DA_PARKED,                          // a: park yuvası
    DA_DONE,                            // iş bitti; b: 1 son süreyi geçti
    DA_HANDOVER                         // A6: yük parkta devredilecek; a: devir kavşağı (yeni alma noktası)
} DispActKind;

typedef struct
{
    uint16_t id;
    uint8_t pickup;                     // yükleme istasyonu (Y1 = A0, Y2 = C0)
    uint8_t drop;                       // teslim istasyonu (T1 = A4, T2 = C4)
    uint8_t prio;                       // 0 normal, 1 acil
    uint8_t state;                      // JobState
    uint8_t robot;                      // 0: robot yok
    uint8_t pin;                        // A9 / A10: yalnız bu robot alır (0: en uygun)
    uint16_t due_s;                     // A9: girişten sonra teslim süresi (0: yok); süreli işler önce, en erken süre ilk
    uint32_t enq_ms;                    // sıraya giriş anı; sıraya dönüşte korunur (yaş kaybolmaz)
} Job;

typedef struct
{
    uint8_t state;                      // DState
    uint8_t job;                        // iş tablosu indeksi + 1 (0: işi yok)
    uint8_t park;                       // tutulan park yuvası (NODE_NONE: yok); iki robot aynı parka yönelmez
    uint8_t resume;                     // yüklü, parkta teslim yolunun açılmasını bekliyor
    uint8_t nr;                         // yolsuz süre sayılıyor
    uint8_t pulled;                     // yolsuz kaldığı için güvenlik şeridine çekildi (bir kez)
    uint8_t hand;                       // A6: üstündeki yük devredildi, alan robot yükleyene kadar bekler (iş indeksi + 1)
    uint8_t give;                       // A10: operatör devri; yüklüyse parkta devreder
    uint32_t nr_since;                  // yolsuz kalmaya başladığı an
    uint32_t nr_try;                    // son planlayıcı denemesi
} DRobot;

typedef struct
{
    Job job[JOB_MAX];
    DRobot rb[W_ROBOTS + 1U];
    uint32_t assigned;
    uint32_t done;
    uint32_t requeued;
    uint32_t no_path_skips;             // alma → teslim yolu olmadığı için o tur atlanan iş
    uint8_t kick;                       // engel kalktı: yolsuzlar bu turda beklemeden yeniden dener
    uint16_t off;                       // operatörün çalışmaz yaptığı taşıyıcılar (bit r, K-25); senkronda korunur
    uint16_t paused;                    // operatör STOP'undaki robotlar (bit r, K-26): yeni iş ve teslime çıkış yok; ctrl her tur yazar
    uint16_t faulty;                    // A7: DIAG'da arızalı robotlar (bit r): kapalı gibi, yükü parkta devredilir; ctrl her tur yazar
    uint16_t vmax[W_ROBOTS + 1U];       // A8: en yüksek hız cm/s (DIAG; 0 bilinmiyor → DP_VMAX_DEF); ctrl her tur yazar
    uint8_t fault_n[W_ROBOTS + 1U];     // A9: arıza başlangıç sayısı, eşit sürede az arızalı seçilir; ctrl her tur yazar
    uint16_t blocking;                  // A9: başka robotun yolunu kapatan robotlar (bit r, kilitlenme bekleme grafiği); ctrl her tur yazar
    uint32_t late;                      // son süresini geçen iş
    uint32_t handovers;                 // A6: parkta devredilen yük
} Dispatch;

typedef struct
{
    uint8_t kind;                       // DispActKind
    uint8_t robot;
    uint8_t a;
    uint8_t b;
    uint16_t job;
} DispAct;

typedef struct
{
    uint8_t n;
    uint8_t lost;                       // liste dolduğu için yazılamayan karar (olmamalı; testte 0)
    DispAct act[DP_ACT_MAX];
} DispOut;

void dispatch_init(Dispatch *d, const World *w);                    // taşıyıcılar evinde PARKED, park = ev
JobAdd dispatch_add(Dispatch *d, uint16_t id, uint8_t pickup, uint8_t drop, uint8_t prio, uint32_t now);
uint32_t dispatch_score(const Job *j, uint32_t now);               // 10·acil + min(yaş s, 60)
/* 100 ms: park varışı, yolsuz robotlar, yüklü bekleyen (resume), sonra yaşlandırmalı atama; dönüş atama sayısı. */
uint8_t dispatch_step(Dispatch *d, World *w, uint32_t now, DispOut *out);
int dispatch_loaded(Dispatch *d, World *w, uint8_t r, uint32_t now, DispOut *out);       // EVENT LOADED; 1 uygulandı
int dispatch_unloaded(Dispatch *d, World *w, uint8_t r, uint32_t now, DispOut *out);     // EVENT UNLOADED; 1 uygulandı
uint8_t dispatch_pick_park(const Dispatch *d, const World *w, uint8_t r);  // en yakın boş park, yoksa NODE_NONE
void dispatch_kick(Dispatch *d);                                    // OBSTACLE_CLEARED: yolsuzlar hemen dener
uint8_t dispatch_pending(const Dispatch *d);                        // sıradaki iş sayısı
/* Tam senkrondan sonra (A-11): iş tablosu boş; boş taşıyıcı park yuvasındaysa PARKED, değilse parka gönderilir. */
void dispatch_resync(Dispatch *d, World *w, uint32_t now, DispOut *out);
/* Senkronda yolda-yüklü bildirilen iş: robota bağlanır, LOADED, teslim rotası verilir. 1 uygulandı / 0 reddedildi. */
int dispatch_adopt(Dispatch *d, World *w, uint16_t id, uint8_t pickup, uint8_t drop, uint8_t prio, uint8_t r, uint32_t now, DispOut *out);
/* Kurtarıcı robotu parka taşıyor (K-24): yüksüz işi sıraya döner, yüklü iş robotta kalır (parkta teslim yolu beklenir);
   robotun hedefi park, rotası [park]. 1 uygulandı. */
int dispatch_rescued(Dispatch *d, World *w, uint8_t r, uint8_t park, DispOut *out);
/* Operatör seçimi (K-25). Kapatma: yüksüz işi sıraya döner, robot en yakın boş parka; yüklüyse yük robotta kalır,
   parka gider. Açma: yük robottaysa önce teslim. İletişimi kesik robotta karar, robot geri gelince uygulanır.
   1 uygulandı, 0 aralık dışı / taşıyıcı değil. */
int dispatch_set_active(Dispatch *d, World *w, uint8_t r, uint8_t on, uint32_t now, DispOut *out);
int dispatch_active(const Dispatch *d, uint8_t r);                 // 1: çalışabilir (operatör kapatmadı)
/* A9: JOB'un ek alanları (sabit robot, son süre). 1 uygulandı, 0 iş yok ya da robot taşıyıcı değil. */
int dispatch_terms(Dispatch *d, const World *w, uint16_t id, uint8_t pin, uint16_t due_s);
/* A10: from'un işi to'ya (0 en uygun, DP_PIN_FAST boştaki en hızlı). Yüksüzse iş hemen sıraya, yüklüyse from parka gider
   ve yükü orada devreder. 1 uygulandı, 0 from'un işi yok ya da to uygun değil. */
int dispatch_move(Dispatch *d, World *w, uint8_t from, uint8_t to, uint32_t now, DispOut *out);
/* A9 GIT: boştaki robot düğüme gider ve orada bekler (iş verilebilir). 1 rota verildi, 0 robot boş değil / yol yok. */
int dispatch_goto(Dispatch *d, World *w, uint8_t r, uint8_t node, uint32_t now, DispOut *out);

#endif
