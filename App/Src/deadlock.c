/* Kilitlenme (A-10): bekleme grafiği, döngü sayımı, çözüm ve yol verme. Saf modül, tek çağıran ctrl_task.
   Her robotun en çok bir oku var (beklediği kaynağın sahibi): döngüler ayrıktır, bir turda hepsi bulunur. Çözümler
   World'e yazılır (BACKOFF yön, DETOUR rota); güvenlik şeridi GRANT'ını ctrl gönderir (gönderimden sonra commit). */
#include "deadlock.h"

#include "planner.h"
#include "reserve.h"

#include <string.h>

static void emit(DlOut *out, uint8_t kind, uint8_t r, uint8_t a, uint8_t b)
{
    if (out->n >= DL_ACT_MAX)
    {
        ++out->lost;
        return;
    }
    DlAct *x = &out->act[out->n++];
    x->kind = kind;
    x->robot = r;
    x->a = a;
    x->b = b;
}

void deadlock_init(Deadlock *dl, uint8_t prevent)
{
    memset(dl, 0, sizeof(*dl));
    dl->prevent = prevent;
}

void deadlock_note(Deadlock *dl, uint8_t r, uint8_t gc, uint8_t owner, uint32_t now)
{
    if ((r == 0U) || (r > W_ROBOTS))
    {
        return;
    }
    DlWait *W = &dl->wait[r];

    if ((gc == GC_OK) || (gc == GC_NONE))
    {
        W->gc = 0U;                             // GRANT aldı ya da isteyecek bir şeyi yok: beklemiyor
        W->owner = 0U;
        W->since = 0U;
        return;
    }
    if (W->gc != gc)
    {
        W->gc = gc;                             // yeni neden: bekleme süresi yeniden başlar
        W->since = now;
    }
    W->owner = (gc == GC_BUSY) ? owner : 0U;    // sahip değişse de süre sürer (hâlâ BUSY)
}

int deadlock_held(const Deadlock *dl, uint8_t r, uint32_t now)
{
    return (dl->held[r] != 0U) && ((int32_t)(now - dl->hold_until[r]) < 0);
}

uint8_t deadlock_find(const Deadlock *dl, const World *w, uint32_t now, Cycle out[DL_CYCLE_MAX])
{
    uint8_t next[W_ROBOTS + 1U];
    uint8_t mark[W_ROBOTS + 1U];
    uint8_t n = 0U;

    memset(next, 0, sizeof(next));
    memset(mark, 0, sizeof(mark));
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        const DlWait *W = &dl->wait[r];

        if ((W->gc == GC_BUSY) && (W->owner >= 1U) && (W->owner <= W_ROBOTS) && (W->owner != r) &&
            (w->robot[r].cut == 0U) && ((uint32_t)(now - W->since) > DL_WAIT_MS))
        {
            next[r] = W->owner;                 // ok r → sahip (500 ms'den uzun BUSY)
        }
    }
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        uint8_t x = r;

        while ((x != 0U) && (mark[x] == 0U))
        {
            mark[x] = r;                        // bu yürüyüşün izi
            x = next[x];
        }
        if ((x == 0U) || (mark[x] != r) || (n >= DL_CYCLE_MAX))
        {
            continue;                           // ok zinciri bitti ya da daha önce bulunan bir döngüye katıldı
        }
        Cycle *c = &out[n++];
        uint8_t y = x;

        c->n = 0U;
        do
        {
            c->m[c->n++] = y;
            y = next[y];
        } while (y != x);
        for (uint8_t i = 1; i < c->n; ++i)      // üyeler artan sırada: aynı döngünün anahtarı aynı
        {
            uint8_t v = c->m[i];
            uint8_t j = i;

            while ((j > 0U) && (c->m[j - 1U] > v))
            {
                c->m[j] = c->m[j - 1U];
                --j;
            }
            c->m[j] = v;
        }
    }
    return n;
}

static int same_cycle(const Cycle *a, const Cycle *b)
{
    return (a->n == b->n) && (memcmp(a->m, b->m, a->n) == 0);
}

static DlSeen *find_seen(Deadlock *dl, const Cycle *c)
{
    for (uint8_t i = 0; i < dl->n_seen; ++i)
    {
        if (same_cycle(&dl->seen[i].c, c))
        {
            return &dl->seen[i];
        }
    }
    return NULL;
}

int deadlock_is_new(Deadlock *dl, const Cycle *c, uint32_t now)
{
    uint8_t k = 0U;

    for (uint8_t i = 0; i < dl->n_seen; ++i)
    {
        if ((uint32_t)(now - dl->seen[i].last) <= DL_SEEN_MS)
        {
            dl->seen[k++] = dl->seen[i];        // 500 ms içinde görülenler kalır
        }
    }
    dl->n_seen = k;

    DlSeen *s = find_seen(dl, c);
    if (s != NULL)
    {
        s->last = now;                          // aynı döngü: bir kez sayıldı
        return 0;
    }
    uint8_t slot = dl->n_seen;
    if (slot >= DL_SEEN_MAX)
    {
        slot = 0U;                              // tablo dolu (olmamalı: en çok 4 döngü): en eskisinin yerine
        for (uint8_t i = 1; i < DL_SEEN_MAX; ++i)
        {
            if ((int32_t)(dl->seen[i].last - dl->seen[slot].last) < 0)
            {
                slot = i;
            }
        }
    }
    else
    {
        ++dl->n_seen;
    }
    memset(&dl->seen[slot], 0, sizeof(dl->seen[slot]));
    dl->seen[slot].c = *c;
    dl->seen[slot].first = now;
    dl->seen[slot].last = now;
    ++dl->deadlocks;
    return 1;
}

/* Aday sırası: görevli YR en son > yüksüz önce > düşük öncelik önce > beklemesi en yeni önce > büyük numara önce. */
static int before(const Deadlock *dl, const DlInfo *info, uint8_t a, uint8_t b)
{
    if (info[a].yr_task != info[b].yr_task)
    {
        return info[a].yr_task < info[b].yr_task;
    }
    if (info[a].loaded != info[b].loaded)
    {
        return info[a].loaded < info[b].loaded;
    }
    if (info[a].prio != info[b].prio)
    {
        return info[a].prio < info[b].prio;
    }
    if (dl->wait[a].since != dl->wait[b].since)
    {
        return (int32_t)(dl->wait[a].since - dl->wait[b].since) > 0;
    }
    return a > b;
}

/* Hedefe yeniden plan (ex hariç); yol yoksa rota boş kalır (A-09 yolsuz kuralı devralır). */
static int replan(World *w, uint8_t v, const uint8_t *ex, uint8_t n_ex)
{
    WRobot *R = &w->robot[v];
    Route rt;

    if ((R->goal == NODE_NONE) || !planner_route(w, v, R->from, R->goal, ex, n_ex, &rt))
    {
        R->n_route = 0U;
        return 0;
    }
    R->n_route = (uint8_t)(rt.n - 1U);
    memcpy(R->route, &rt.node[1], R->n_route);
    return 1;
}

/* Dar geçitte tek şerit iki yönlüdür ve güvenlik şeridi yoktur: robot aynı kaynakta yön değiştirip girdiği uca döner. */
static int try_backoff(World *w, uint8_t v, DlOut *out)
{
    WRobot *R = &w->robot[v];

    if ((R->edge == NODE_NONE) || (R->safe != 0U) || (map_edges[R->edge].kind != EDGE_NARROW))
    {
        return 0;
    }
    uint8_t e = R->edge;
    uint8_t ex = map_lane(e, 0U);

    R->from = (R->dir == 0U) ? map_edges[e].a : map_edges[e].b;    // girdiği uç
    R->dir = (uint8_t)(1U - R->dir);
    R->before_obs = 0U;
    emit(out, DLA_BACKOFF, v, e, (uint8_t)replan(w, v, &ex, 1U));  // rota bu dar geçidi kullanmaz
    return 1;
}

/* Önündeki kutu çekişmeli değilse, başkasının tuttuğu need kaynakları hariç yeni rota; ilk adımı şimdi alınabilmeli. */
static int try_detour(const Deadlock *dl, World *w, uint8_t v, DlOut *out)
{
    WRobot *R = &w->robot[v];
    uint8_t need[NEED_MAX];
    uint8_t ex[NEED_MAX];
    uint8_t n_ex = 0U;
    uint8_t own;

    if (R->goal == NODE_NONE)
    {
        return 0;
    }
    if ((R->edge != NODE_NONE) && (w->ro[R->from] != 0U) && (w->ro[R->from] != v))
    {
        return 0;                               // önündeki kutu başkasında: dolaşma o kutudan geçmek zorunda
    }
    uint8_t n = reserve_need(w, v, dl->prevent, need);
    for (uint8_t i = 0; i < n; ++i)
    {
        if ((w->ro[need[i]] != 0U) && (w->ro[need[i]] != v))
        {
            ex[n_ex++] = need[i];               // çekişilen kaynak
        }
    }
    Route rt;
    if ((n_ex == 0U) || !planner_route(w, v, R->from, R->goal, ex, n_ex, &rt))
    {
        return 0;
    }
    uint8_t old_n = R->n_route;
    uint8_t old[ROUTE_MAX];

    memcpy(old, R->route, old_n);
    R->n_route = (uint8_t)(rt.n - 1U);
    memcpy(R->route, &rt.node[1], R->n_route);
    n = reserve_need(w, v, dl->prevent, need);
    if ((n == 0U) || (reserve_check(w, v, need, n, RES_NONE, &own) != GC_OK))
    {
        R->n_route = old_n;                     // ilk adım da alınamıyor: dolaşma işe yaramaz, rota geri
        memcpy(R->route, old, old_n);
        return 0;
    }
    emit(out, DLA_DETOUR, v, 1U, 0U);
    return 1;
}

/* Koridor araç şeridindeki robot boş güvenlik şeridine çekilir, araç şeridi boşalır; DL_HOLD_MS orada kalır. */
static int try_pull_over(Deadlock *dl, const World *w, uint8_t v, uint32_t now, DlOut *out)
{
    const WRobot *R = &w->robot[v];

    if ((R->edge == NODE_NONE) || (R->safe != 0U) || !reserve_safety_ok(w, v, 0))
    {
        return 0;                               // reserve_safety_ok: koridor şeridi, servis koridoru değil, boş
    }
    dl->held[v] = 1U;
    dl->hold_until[v] = now + DL_HOLD_MS;
    emit(out, DLA_PULL_OVER, v, map_safe(R->edge), 0U);
    return 1;
}

int deadlock_resolve(Deadlock *dl, World *w, const Cycle *c, const DlInfo info[W_ROBOTS + 1U], uint32_t now, DlOut *out)
{
    uint8_t order[W_ROBOTS];

    for (uint8_t i = 0; i < c->n; ++i)
    {
        uint8_t v = c->m[i];
        uint8_t j = i;

        while ((j > 0U) && before(dl, info, v, order[j - 1U]))
        {
            order[j] = order[j - 1U];
            --j;
        }
        order[j] = v;
    }
    for (uint8_t i = 0; i < c->n; ++i)
    {
        uint8_t v = order[i];

        if (info[v].rescue != 0U)
        {
            continue;                           // kurtarıcı geliyor: yerinden oynatılmaz (vinç noktası değişmesin)
        }
        if (try_backoff(w, v, out) || try_detour(dl, w, v, out) || try_pull_over(dl, w, v, now, out))
        {
            memset(&dl->wait[v], 0, sizeof(dl->wait[v]));     // v artık bu nedenle beklemiyor
            ++dl->resolved;
            return 1;
        }
    }
    DlSeen *s = find_seen(dl, c);
    if ((s != NULL) && (s->unres == 0U))
    {
        s->unres = 1U;                          // çözümsüz döngü bir kez sayılır; 100 ms sonra yeniden denenir
        ++dl->unresolved;
        emit(out, DLA_UNRESOLVED, c->m[0], c->n, c->m[0]);
    }
    return 0;
}

/* Şeritteki robotun vinç noktası: şeridi girdiği kutu (arkası). Kurtarıcı oraya gelir, robotu geri çekip platformuna alır. */
static uint8_t rear_node(const WRobot *R)
{
    return (R->dir == 0U) ? map_edges[R->edge].a : map_edges[R->edge].b;
}

/* Çözülemeyen kilitlenme (K-24): aynı döngü DL_RESCUE_MS boyunca kesintisiz sürdüyse bir kez kurtarma istenir. Kurban:
   şeritte (güvenlik şeridinde değil) duran taşıyıcılardan aday sırasında ilki; vinç noktası boş olan önce. Uygun kurban
   yoksa istek yapılmaz, 100 ms sonra yeniden bakılır. */
static void rescue_check(Deadlock *dl, const World *w, const Cycle *c, const DlInfo info[W_ROBOTS + 1U], uint32_t now,
                         DlOut *out)
{
    DlSeen *s = find_seen(dl, c);

    if ((s == NULL) || (s->rescue != 0U) || ((uint32_t)(now - s->first) < DL_RESCUE_MS))
    {
        return;
    }
    uint8_t v = 0U;
    for (uint8_t pass = 0U; (pass < 2U) && (v == 0U); ++pass)
    {
        for (uint8_t i = 0; i < c->n; ++i)
        {
            uint8_t m = c->m[i];
            const WRobot *R = &w->robot[m];

            if ((R->carrier == 0U) || (R->edge == NODE_NONE) || (R->safe != 0U) || (map_edges[R->edge].kind == EDGE_SPUR))
            {
                continue;
            }
            if ((pass == 0U) && (w->rs[rear_node(R)] != RS_FREE))
            {
                continue;                       // ilk turda vinç noktası boş olanlar
            }
            if ((v == 0U) || before(dl, info, m, v))
            {
                v = m;
            }
        }
    }
    if (v == 0U)
    {
        return;
    }
    s->rescue = 1U;
    ++dl->rescues;
    emit(out, DLA_RESCUE, v, c->n, rear_node(&w->robot[v]));
}

uint8_t deadlock_yield(Deadlock *dl, World *w, const DlInfo info[W_ROBOTS + 1U], uint32_t now, DlOut *out)
{
    uint8_t k = 0U;

    for (uint8_t wr = 1; wr <= W_ROBOTS; ++wr)
    {
        const DlWait *W = &dl->wait[wr];

        if ((W->gc != GC_BUSY) || (W->owner == 0U) || (W->owner > W_ROBOTS) || ((uint32_t)(now - W->since) <= DL_YIELD_MS))
        {
            continue;
        }
        uint8_t h = W->owner;
        const WRobot *H = &w->robot[h];

        if ((H->edge == NODE_NONE) || (H->safe != 0U) || (map_edges[H->edge].kind != EDGE_CORR) || (dl->held[h] != 0U))
        {
            continue;                           // önündeki koridor araç şeridinde değil
        }
        int h_noroute = (H->goal == NODE_NONE) || ((H->from != H->goal) && (H->n_route == 0U));
        int h_stopped = (dl->wait[h].gc != 0U) || h_noroute;
        int yr = info[wr].yr_task != 0U;

        if (!h_stopped || !(yr || h_noroute) || !reserve_safety_ok(w, h, yr))
        {
            continue;                           // ilerliyor, ya da ne görevli YR ne yolsuz önündeki, ya da şerit dolu
        }
        dl->held[h] = 1U;
        dl->hold_until[h] = now + DL_HOLD_MS;
        memset(&dl->wait[h], 0, sizeof(dl->wait[h]));
        ++dl->yields;
        ++k;
        emit(out, DLA_YIELD, h, wr, map_safe(H->edge));
    }
    return k;
}

uint8_t deadlock_step(Deadlock *dl, World *w, const DlInfo info[W_ROBOTS + 1U], uint32_t now, DlOut *out)
{
    Cycle c[DL_CYCLE_MAX];

    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        if ((dl->held[r] != 0U) && ((int32_t)(now - dl->hold_until[r]) >= 0))
        {
            dl->held[r] = 0U;                   // bekletme bitti: güvenlik şeridinin ucundan {kavşak, çıkış} ister
        }
    }
    uint8_t n = deadlock_find(dl, w, now, c);
    for (uint8_t i = 0; i < n; ++i)
    {
        if (deadlock_is_new(dl, &c[i], now))
        {
            emit(out, DLA_CYCLE, c[i].m[0], c[i].n, c[i].m[0]);
        }
        if (dl->resolve_off == 0U)
        {
            (void)deadlock_resolve(dl, w, &c[i], info, now, out);
        }
        rescue_check(dl, w, &c[i], info, now, out);
    }
    (void)deadlock_yield(dl, w, info, now, out);
    return n;
}
