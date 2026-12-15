/* Kilitlenme (A-10): bekleme (wait-for) grafiğinde döngü bulma, aynı döngüyü bir kez sayma, çözüm (BACKOFF, DETOUR,
   PULL_OVER) ve yol verme. Önleme (kavşak + çıkış, dar bölge zinciri) reserve.c'de. Saf modül, tek çağıran ctrl_task:
   grant_try her denemenin sonucunu deadlock_note ile yazar, 100 ms turunda deadlock_step çağrılır.
   JS eşi tools/html/19_algo/common/deadlock.js; host testi HT-DL. */
#ifndef DEADLOCK_H
#define DEADLOCK_H

#include "world.h"

#define DL_WAIT_MS      500U            // ok r → s: r bu süreden uzun BUSY bekliyor
#define DL_SEEN_MS      500U            // aynı döngü bu süre içinde yeniden görülürse yeni sayılmaz
#define DL_HOLD_MS      1000U           // kilitlenme için güvenlik şeridine çekilen robot en az bu kadar orada kalır
#define DL_YIELD_MS     1000U           // yol verme: bekleyen 1 s'den uzun beklemiş olmalı
#define DL_RESCUE_MS    10000U          // aynı döngü bu kadar sürerse kurtarıcı istenir (K-24: "çözülemezse gelsin")
#define DL_CYCLE_MAX    4U              // her robotun tek oku var: 8 robotta en çok 4 ayrık döngü
#define DL_SEEN_MAX     8U
#define DL_ACT_MAX      16U

typedef struct
{
    uint8_t gc;                         // son GRANT denemesinin sonucu (GrantCheck); 0: beklemiyor
    uint8_t owner;                      // BUSY'de kaynağın sahibi
    uint32_t since;                     // bu nedenle beklemeye başladığı an
} DlWait;

typedef struct
{
    uint8_t n;
    uint8_t m[W_ROBOTS];                // üyeler artan sırada (döngünün anahtarı)
} Cycle;

typedef struct
{
    Cycle c;
    uint32_t first;                     // ilk görüldüğü an (kesintisiz görüldükçe korunur)
    uint32_t last;                      // son görüldüğü an
    uint8_t unres;                      // çözümsüz sayıldı (bir kez)
    uint8_t rescue;                     // kurtarma istendi (bir kez)
} DlSeen;

typedef struct                          // aday sırası için robot bilgisi (dispatch ve quake_ctrl'dan)
{
    uint8_t loaded;                     // yük robotta
    uint8_t prio;                       // işin önceliği (0 normal, 1 acil)
    uint8_t yr_task;                    // görevli YR: en son aday
    uint8_t rescue;                     // kurtarılıyor (K-24): aday değil, yerinde YR'yi bekler
} DlInfo;

typedef struct
{
    uint8_t prevent;                    // cfg.deadlock_prevent (need kümesi reserve_need ile aynı hesaplanır)
    uint8_t resolve_off;                // CONFIG flags b0: kartın kendi çözümü kapalı (yalnız deney / test: kurtarıcıyı sınar)
    DlWait wait[W_ROBOTS + 1U];
    DlSeen seen[DL_SEEN_MAX];
    uint8_t n_seen;
    uint8_t held[W_ROBOTS + 1U];        // güvenlik şeridinde bekletiliyor
    uint32_t hold_until[W_ROBOTS + 1U];
    uint32_t deadlocks;                 // yeni döngü sayısı
    uint32_t resolved;
    uint32_t unresolved;                // çözülemeyen döngü (her döngü bir kez)
    uint32_t yields;                    // yol verme sayısı
    uint32_t rescues;                   // kurtarma isteği (döngü DL_RESCUE_MS sürdü)
} Deadlock;

typedef enum
{
    DLA_CYCLE = 1,                      // yeni döngü: a üye sayısı, b ilk üye
    DLA_BACKOFF,                        // robot dar geçitte geri çekilir: a kenar, b 1 rota var / 0 yok
    DLA_DETOUR,                         // yeni rota (çekişilen kaynaklar hariç)
    DLA_PULL_OVER,                      // güvenlik şeridine çekilir (DL_HOLD_MS): a güvenlik şeridi kaynağı
    DLA_YIELD,                          // yol verme: a bekleyen robot, b güvenlik şeridi kaynağı
    DLA_UNRESOLVED,                     // a üye sayısı, b ilk üye
    DLA_RESCUE                          // robot: kurtarılacak (kurban), a üye sayısı, b vinç noktası (şeridin girildiği kutu)
} DlActKind;

typedef struct
{
    uint8_t kind;
    uint8_t robot;
    uint8_t a;
    uint8_t b;
} DlAct;

typedef struct
{
    uint8_t n;
    uint8_t lost;
    DlAct act[DL_ACT_MAX];
} DlOut;

void deadlock_init(Deadlock *dl, uint8_t prevent);
/* grant_try sonucu: GC_OK / GC_NONE beklemeyi siler; değişen neden beklemeyi yeniden başlatır. */
void deadlock_note(Deadlock *dl, uint8_t r, uint8_t gc, uint8_t owner, uint32_t now);
int deadlock_held(const Deadlock *dl, uint8_t r, uint32_t now);   // güvenlik şeridinde bekletiliyor: GRANT istenmez
uint8_t deadlock_find(const Deadlock *dl, const World *w, uint32_t now, Cycle out[DL_CYCLE_MAX]);
int deadlock_is_new(Deadlock *dl, const Cycle *c, uint32_t now);    // yeni ise 1 ve deadlocks++
int deadlock_resolve(Deadlock *dl, World *w, const Cycle *c, const DlInfo info[W_ROBOTS + 1U], uint32_t now, DlOut *out);
uint8_t deadlock_yield(Deadlock *dl, World *w, const DlInfo info[W_ROBOTS + 1U], uint32_t now, DlOut *out);
/* 100 ms: bekletmeleri bitir, döngüleri bul, say, çöz; sonra yol verme. Dönüş bulunan döngü sayısı. */
uint8_t deadlock_step(Deadlock *dl, World *w, const DlInfo info[W_ROBOTS + 1U], uint32_t now, DlOut *out);

#endif
