/* Rezervasyon (A-06): robotun bir sonraki adımda alacağı kaynaklar, GRANT denetimi ve uygulanması. Saf modül, tek
   çağıran ctrl_task (grant_try). JS eşi tools/html/19_algo/common/rsv.js; host testi HT-RS. */
#ifndef RESERVE_H
#define RESERVE_H

#include "world.h"

typedef enum
{
    GC_OK = 0,
    GC_NONE,                            // istenecek kaynak yok (hedefte ya da rota yok)
    GC_CLOSED,                          // kapalı bölge (L2), robot içeride değil
    GC_BLOCKED,                         // engelli şerit (görevli YR'nin görev şeridi hariç)
    GC_BUSY                             // kaynak başka robotta (owner)
} GrantCheck;

/* Durduğu yerden bir sonraki adım kümesi (step_need). Şeritte / güvenlik şeridinde: [D] + zincir(D); kutuda:
   zincir(D); yuvada: [M] + zincir(M) (M bağlantının kavşağı). prevent: dar bölge zinciri birlikte (A-10 önleme). */
uint8_t reserve_need(const World *w, uint8_t r, int prevent, uint8_t need[NEED_MAX]);
/* Hepsi alınabilir mi; değilse ilk engelin nedeni, BUSY'de sahibi owner'a. task_res: görevli YR'nin engelli görev
   şeridi (yoksa RES_NONE). */
GrantCheck reserve_check(const World *w, uint8_t r, const uint8_t *need, uint8_t n, uint8_t task_res, uint8_t *owner);
/* GRANT tx kuyruğuna girdikten sonra: kaynaklar RESERVED, grant_gen bir artar (1..255), küme robota yazılır. */
void reserve_commit(World *w, uint8_t r, const uint8_t *need, uint8_t n);
/* Engel önünde durunca zincirin girilmemiş (RESERVED) kaynakları bırakılır; bırakılan sayı. */
uint8_t reserve_drop_unentered(World *w, uint8_t r);
/* Güvenlik şeridine çekilme izni: robot koridor araç şeridinde, güvenlik şeridi boş; servis koridorunda (e8..e11)
   yalnız görevli YR'ye yol verirken (yield_yr = 1). */
int reserve_safety_ok(const World *w, uint8_t r, int yield_yr);

#endif
