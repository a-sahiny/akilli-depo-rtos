/* Dünya modeli (A-07): kaynak tablosu ve kartın her robot hakkındaki inancı. Tek yazar ctrl_task; saf modüller
   (reserve A-06, planner A-08, quake_ctrl A-15) bu yapıyı okur, ctrl adına yazar. Host testleri aynı başlığı derler.
   Olaylar (ENTER/RELEASE) ve değişmez denetimi world.c'de. */
#ifndef WORLD_H
#define WORLD_H

#include "depot_map.h"

#define W_ROBOTS    8U                  // 1..6 taşıyıcı, 7..8 yardımcı robot (YR1, YR2); dizi 0 tesis sensörü
#define YR_FIRST    7U                  // ilk yardımcı robot (quake_ctrl görev dizisinde indeks r - 6)
#define ROUTE_MAX   24U                 // en uzun rota (21 düğüm) + pay
#define NEED_MAX    6U                  // en büyük GRANT: dar bölge zinciri {A2, Z1, B2, Z2, C2, çıkış}

typedef enum
{
    RS_FREE = 0,
    RS_RESERVED,
    RS_OCCUPIED,
    RS_UNCERTAIN
} ResState;

/* Kartın bir robot hakkındaki inancı. */
typedef struct
{
    uint8_t carrier;                    // 1 taşıyıcı, 0 YR
    uint8_t home;                       // park yuvası ya da üs
    uint8_t cut;                        // iletişim kesik: kararlar dokunmaz
    uint8_t from;                       // karar düğümü: kutudaysa o kutu, şeritteyse şeridin vardığı kutu
    uint8_t edge;                       // bulunduğu kenar; NODE_NONE: kutuda / yuvada
    uint8_t dir;                        // şerit yönü (0 a→b, 1 b→a)
    uint8_t safe;                       // güvenlik şeridinde
    uint8_t before_obs;                 // şeritte engelin önünde duruyor (BLOCKED_AHEAD)
    uint8_t goal;                       // hedef düğüm; NODE_NONE: hedef yok
    uint8_t n_route;
    uint8_t route[ROUTE_MAX];           // from'dan sonraki düğümler
    /* A-06 / A-07 */
    uint16_t ev_seq;                    // son uygulanan event_seq (EVENT ve RELEASE ortak sayaç)
    uint8_t ev_seen;                    // en az bir olay uygulandı: ilk event_seq her değer olabilir
    uint8_t grant_gen;                  // son verilen GRANT'ın kimliği, 1..255 (0: hiç verilmedi)
    uint8_t n_need;
    uint8_t need[NEED_MAX];             // son GRANT'ın kaynakları, giriş sırasıyla
} WRobot;

typedef struct
{
    uint8_t rs[MAP_RES];                // ResState
    uint8_t ro[MAP_RES];                // kaynağı tutan robot (0 yok)
    uint8_t closed[MAP_RES];            // deprem kapatması (yazar quake_ctrl)
    uint8_t edge_obs[MAP_EDGES];        // kenardaki engel kimliği, 0 yok (yazar quake_ctrl)
    WRobot robot[W_ROBOTS + 1U];
    uint32_t ev_violations;             // kural dışı olay (GRANT'sız giriş): ctrl SAFE'e geçer
} World;

typedef enum                            // EVENT kind (08_Protokol 4.1.2); dünyayı değiştiren giriş olayları
{
    EV_ENTER_LANE = 1,                  // a: şerit / dar geçit / yuva kaynağı, b: çıkılan kutu
    EV_ENTER_NODE = 2,                  // a: kutu ya da yuva, b: çıkılan şerit kaynağı (yuvadan çıkışta RES_NONE)
    EV_ENTER_SAFETY = 10                // a: kenar, b: yön
} EvKind;

typedef enum
{
    EVR_APPLIED = 0,
    EVR_OLD_SEQ,                        // eski ya da aynı event_seq: uygulanmaz, ACK APPLIED tekrarı (08_Protokol 3)
    EVR_BAD_STATE,                      // RELEASE: sahibi değil ya da hâlâ içinde
    EVR_BAD_ARG,                        // kaynak / robot aralık dışı
    EVR_VIOLATION                       // GRANT'sız ya da GRANT dışı giriş: dünya değişmez, ev_violations++
} EvResult;

typedef enum                            // 08_Protokol ROUTE.purpose (A-09, A-10, A-15 ortak)
{
    PUR_PICKUP = 1, PUR_DELIVER, PUR_PARK, PUR_CLEAR, PUR_RESTOCK, PUR_INSPECT, PUR_RETURN_BASE, PUR_DETOUR, PUR_BACKOFF,
    PUR_RESCUE,                         // 10: YR kurtarmada (K-24): vinç noktasına ya da park kavşağına; ROUTE ref = kurtarılan
    PUR_GOTO                            // 11: operatörün GIT komutu (A9): düğüme gider, orada bekler
} Purpose;

/* SENSOR'ün bildirdiği konum (A-07 değişmezleri). */
typedef struct
{
    uint8_t valid;                      // bu robot için güncel SENSOR var
    uint8_t res;                        // bulunduğu kaynak (kutu/yuva, araç şeridi, güvenlik şeridi)
} SensorLoc;

typedef enum
{
    INV_OK = 0,
    INV_I1,                             // durum ile sahip tutarsız (FREE ama sahipli ya da tersi)
    INV_I2,                             // robot başkasının kaynağında
    INV_I3,                             // iki robot aynı kaynakta
    INV_I4                              // robot GRANT'sız (FREE) kaynakta
} InvCode;

typedef struct
{
    uint8_t count;                      // bulunan ihlal sayısı
    uint8_t code;                       // ilk ihlalin InvCode'u
    uint8_t robot;
    uint8_t res;
} InvReport;

void world_init(World *w);                                          // robotlar evinde (yuvası OCCUPIED), kaynaklar boş
void world_set_absent(World *w, uint8_t r);                         // filoda olmayan robot: taşıyıcı değil, kaynak tutmaz
uint8_t world_pose_res(const World *w, uint8_t r);                  // robotun bulunduğu kaynak
EvResult world_enter(World *w, uint8_t r, uint16_t seq, uint8_t kind, uint8_t a, uint8_t b, uint8_t gen);
EvResult world_release(World *w, uint8_t r, uint16_t seq, uint8_t res);
uint8_t world_invariants(const World *w, const SensorLoc loc[W_ROBOTS + 1U], InvReport *out);

#endif
