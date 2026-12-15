/* İş dağıtıcı (A-09) ve yolu olmayan taşıyıcı (A-08 kuralı). Saf modül, tek çağıran ctrl_task: 100 ms turunda
   dispatch_step, PC olaylarında dispatch_loaded / dispatch_unloaded. Rotayı planner (A-08) bulur, World'e yazılır;
   PC'ye gidecek kararlar (ROUTE, güvenlik şeridine çekilme) DispOut listesine. */
#include "dispatch.h"

#include "planner.h"
#include "reserve.h"

#include <string.h>

static void emit(DispOut *out, uint8_t kind, uint8_t r, uint8_t a, uint8_t b, uint16_t job)
{
    if (out->n >= DP_ACT_MAX)
    {
        ++out->lost;                            // liste boyu tur başına en kötü durumdan seçildi; testte 0
        return;
    }
    DispAct *x = &out->act[out->n++];
    x->kind = kind;
    x->robot = r;
    x->a = a;
    x->b = b;
    x->job = job;
}

static int is_park(uint8_t n)
{
    return (n < MAP_NODES) && (map_nodes[n].type == NODE_PARK);
}

static uint8_t purpose_of(uint8_t state)
{
    if (state == DS_TO_PICKUP)
    {
        return PUR_PICKUP;
    }
    if (state == DS_TO_DROP)
    {
        return PUR_DELIVER;
    }
    return (state == DS_GOTO) ? PUR_GOTO : PUR_PARK;
}

/* Hedefe rota: bulunursa World'e yazılır ve 1; yoksa robota dokunulmaz, 0. */
static int set_route(World *w, uint8_t r, uint8_t goal)
{
    WRobot *R = &w->robot[r];
    Route rt;

    if (!planner_route(w, r, R->from, goal, NULL, 0U, &rt))
    {
        return 0;
    }
    R->goal = goal;
    R->n_route = (uint8_t)(rt.n - 1U);          // node[0] robotun karar düğümü
    memcpy(R->route, &rt.node[1], R->n_route);
    return 1;
}

/* Yol yok: hedef kalır, rota boş. Süre ilk kez başlıyorsa başlangıç anı yazılır (tekrar denemeler süreyi sıfırlamaz). */
static void no_route_start(DRobot *B, WRobot *R, uint8_t goal, uint32_t now)
{
    R->goal = goal;
    R->n_route = 0U;
    if (B->nr == 0U)
    {
        B->nr = 1U;
        B->nr_since = now;
    }
    B->nr_try = now;
}

/* Yolsuz mu: hedefi var, hedefte değil, rotası boş; ya da parka gidecek ama ulaşılabilir boş park yok. */
static int stuck(const WRobot *R, const DRobot *B)
{
    if (R->goal == NODE_NONE)
    {
        return B->state == DS_TO_PARK;
    }
    return (R->from != R->goal) && (R->n_route == 0U);
}

uint8_t dispatch_pick_park(const Dispatch *d, const World *w, uint8_t r)
{
    const WRobot *R = &w->robot[r];
    uint8_t best = NODE_NONE;
    uint32_t best_cost = 0U;

    for (uint8_t p = 0; p < MAP_NODES; ++p)
    {
        if (!is_park(p) || ((w->ro[p] != 0U) && (w->ro[p] != r)))
        {
            continue;                           // park değil ya da yuvada başka robot var
        }
        int claimed = 0;
        for (uint8_t q = 1; q <= W_ROBOTS; ++q)
        {
            if ((q != r) && (d->rb[q].park == p))
            {
                claimed = 1;                    // başka robot bu parka yöneldi
            }
        }
        Route rt;
        if (claimed || !planner_route(w, r, R->from, p, NULL, 0U, &rt))
        {
            continue;
        }
        if ((best == NODE_NONE) || (rt.cost < best_cost))
        {
            best = p;                           // eşit maliyette küçük düğüm numarası (önce gelen) kalır
            best_cost = rt.cost;
        }
    }
    return best;
}

static int is_off(const Dispatch *d, uint8_t r)
{
    return (d->off & (uint16_t)(1U << r)) != 0U;
}

/* Kararların dışında: operatör kapattı (K-25) ya da DIAG arızası (A7). */
static int is_out(const Dispatch *d, uint8_t r)
{
    return ((d->off | d->faulty) & (uint16_t)(1U << r)) != 0U;
}

static int is_faulty(const Dispatch *d, uint8_t r)
{
    return (d->faulty & (uint16_t)(1U << r)) != 0U;
}

/* En yüksek hız (A8): DIAG'dan; gelmediyse varsayılan. */
static uint16_t vmax_of(const Dispatch *d, uint8_t r)
{
    return (d->vmax[r] != 0U) ? d->vmax[r] : (uint16_t)DP_VMAX_DEF;
}

static int is_paused(const Dispatch *d, uint8_t r)
{
    return (d->paused & (uint16_t)(1U << r)) != 0U;
}

/* İş verilebilir boş taşıyıcı: bağlantısı var, işi ve devir bekleyen yükü yok, kapalı / arızalı / STOP'ta değil. */
static int is_idle(const Dispatch *d, const World *w, uint8_t r)
{
    const DRobot *B = &d->rb[r];

    return (w->robot[r].carrier != 0U) && (w->robot[r].cut == 0U) && (B->job == 0U) && (B->hand == 0U) && !is_out(d, r) &&
           !is_paused(d, r) && ((B->state == DS_PARKED) || (B->state == DS_TO_PARK) || (B->state == DS_GOTO));
}

/* Park yuvasının bağlı olduğu kavşak (yuva bağlantısının öbür ucu): devredilen yükün yeni alma noktası (A6). */
static uint8_t park_gate(uint8_t p)
{
    for (uint8_t e = 0; e < MAP_EDGES; ++e)
    {
        if ((map_edges[e].kind == EDGE_SPUR) && (map_edges[e].b == p))
        {
            return map_edges[e].a;
        }
    }
    return NODE_NONE;
}

/* A6 / A10: parktaki robotun yükü devredilir. İş sıraya döner, alma noktası park kavşağı; robot, alan robot yükleyene
   kadar yükü tutar (hand) ve iş almaz. */
static void hand_over(Dispatch *d, uint8_t r, DispOut *out)
{
    DRobot *B = &d->rb[r];
    Job *J = &d->job[B->job - 1U];

    J->pickup = park_gate(B->park);
    J->state = JOB_PENDING;
    J->robot = 0U;
    B->hand = B->job;
    B->job = 0U;
    B->resume = 0U;
    B->give = 0U;
    ++d->handovers;
    emit(out, DA_HANDOVER, r, J->pickup, 0U, J->id);
}

/* Boşalan robot parka: en yakın boş yuva tutulur ve rota verilir; ulaşılabilir park yoksa yolsuz sayılır. */
static void park_return(Dispatch *d, World *w, uint8_t r, uint32_t now, DispOut *out)
{
    DRobot *B = &d->rb[r];
    WRobot *R = &w->robot[r];
    uint8_t p = dispatch_pick_park(d, w, r);

    B->state = DS_TO_PARK;
    B->park = p;
    if ((p != NODE_NONE) && set_route(w, r, p))
    {
        B->nr = 0U;
        emit(out, DA_ROUTE, r, PUR_PARK, 1U, 0U);
        return;
    }
    int first = B->nr == 0U;

    no_route_start(B, R, p, now);               // p NODE_NONE olabilir: stuck() bunu yolsuz sayar, 1 s'de bir yeniden seçilir
    if (first)
    {
        emit(out, DA_ROUTE, r, PUR_PARK, 0U, 0U);   // "yol yok" bir kez bildirilir, her denemede değil
    }
}

void dispatch_init(Dispatch *d, const World *w)
{
    memset(d, 0, sizeof(*d));
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        d->rb[r].park = NODE_NONE;
        if ((w->robot[r].carrier != 0U) && is_park(w->robot[r].home))
        {
            d->rb[r].state = DS_PARKED;         // açılışta evinde
            d->rb[r].park = w->robot[r].home;
        }
    }
}

JobAdd dispatch_add(Dispatch *d, uint16_t id, uint8_t pickup, uint8_t drop, uint8_t prio, uint32_t now)
{
    if ((pickup >= MAP_NODES) || (drop >= MAP_NODES) || (map_nodes[pickup].type != NODE_LOAD) ||
        (map_nodes[drop].type != NODE_DROP) || (prio > 1U))
    {
        return JA_BAD_ARG;
    }
    int slot = -1;
    for (uint8_t j = 0; j < JOB_MAX; ++j)
    {
        if ((d->job[j].state != JOB_FREE) && (d->job[j].id == id))
        {
            return JA_DUPLICATE;
        }
        if ((d->job[j].state == JOB_FREE) && (slot < 0))
        {
            slot = j;
        }
    }
    if (slot < 0)
    {
        return JA_FULL;
    }
    Job *J = &d->job[slot];
    J->id = id;
    J->pickup = pickup;
    J->drop = drop;
    J->prio = prio;
    J->state = JOB_PENDING;
    J->robot = 0U;
    J->pin = 0U;
    J->due_s = 0U;
    J->enq_ms = now;
    return JA_ADDED;
}

uint32_t dispatch_score(const Job *j, uint32_t now)
{
    uint32_t age_s = (uint32_t)(now - j->enq_ms) / 1000U;     // tam saniye; sarma güvenli fark

    if (age_s > DP_AGE_CAP_S)
    {
        age_s = DP_AGE_CAP_S;
    }
    return (DP_PRIO_BONUS * j->prio) + age_s;
}

/* Bir taşıyıcının turu: park varışı, yüklü bekleyen, yolsuz kalma. */
/* Kapalı robotun işi (K-25): yüksüzse iş sıraya, yüklüyse yük robotta; ikisinde de robot parka. Tekrar çağrılırsa
   bir şey yapmaz (robot artık TO_PARK). */
static void apply_off(Dispatch *d, World *w, uint8_t r, uint32_t now, DispOut *out)
{
    DRobot *B = &d->rb[r];

    if ((B->state == DS_TO_PICKUP) && (B->job != 0U))
    {
        Job *J = &d->job[B->job - 1U];

        J->state = JOB_PENDING;                 // iş başka robota verilmek üzere sıraya; yaşı korunur
        J->robot = 0U;
        B->job = 0U;
        ++d->requeued;
        emit(out, DA_REQUEUE, r, 0U, 0U, J->id);
        park_return(d, w, r, now, out);
    }
    else if (B->state == DS_TO_DROP)
    {
        B->resume = 1U;                         // yüklü: yük robotta kalır, açılınca önce teslim
        park_return(d, w, r, now, out);
    }
}

static void robot_step(Dispatch *d, World *w, uint8_t r, uint32_t now, int kick, DispOut *out)
{
    WRobot *R = &w->robot[r];
    DRobot *B = &d->rb[r];

    if ((R->carrier == 0U) || (R->cut != 0U) || (B->state == DS_NONE))
    {
        return;                                 // YR ya da iletişimi kesik robot: kararlar dokunmaz
    }
    if (is_out(d, r))
    {
        apply_off(d, w, r, now, out);           // kapatıldığında iletişimi kesikse karar şimdi uygulanır; arıza da (A7)
    }
    if ((B->state == DS_TO_PARK) && (R->edge == NODE_NONE) && (R->goal != NODE_NONE) && (R->from == R->goal))
    {
        if (R->from == B->park)
        {
            B->state = DS_PARKED;               // yalnız tuttuğu yuvada PARKED olunur
            emit(out, DA_PARKED, r, R->from, 0U, 0U);
        }
        else
        {
            park_return(d, w, r, now, out);     // kavşakta PARKED olunmaz
        }
    }
    if ((B->state == DS_GOTO) && (R->edge == NODE_NONE) && (R->from == R->goal) && (((d->blocking >> r) & 1U) != 0U))
    {
        park_return(d, w, r, now, out);         // GIT'te bekleyen robot başkasının yolunu kapatıyor: parka çekilir (A9)
        return;
    }
    if ((B->resume != 0U) && (B->state == DS_PARKED))
    {
        if (is_faulty(d, r) || (B->give != 0U))
        {
            hand_over(d, r, out);               // A6 / A10: yük başka robota, robot parkta bekler
            return;
        }
        if (is_off(d, r) || is_paused(d, r))
        {
            return;                             // kapalı ya da STOP'ta: yük robotta bekler (K-25, K-26)
        }
        if (kick || ((uint32_t)(now - B->nr_try) >= DP_RETRY_MS))
        {
            Job *J = &d->job[B->job - 1U];

            B->nr_try = now;
            if (set_route(w, r, J->drop))
            {
                B->park = NODE_NONE;            // teslim yolu açıldı: park bırakılır
                B->resume = 0U;
                B->state = DS_TO_DROP;
                B->nr = 0U;
                emit(out, DA_ROUTE, r, PUR_DELIVER, 1U, J->id);
            }
        }
        return;
    }
    if (!stuck(R, B))
    {
        B->nr = 0U;
        B->pulled = 0U;
        return;
    }
    if (B->nr == 0U)
    {
        B->nr = 1U;                             // yolsuzluk başka modülden geldi (A-15 DETOUR yolsuz): süre başlar
        B->nr_since = now;
        B->nr_try = now;
        return;
    }
    if (kick || ((uint32_t)(now - B->nr_try) >= DP_RETRY_MS))
    {
        B->nr_try = now;
        if (B->state == DS_TO_PARK)
        {
            park_return(d, w, r, now, out);     // parkı yeniden seç: başka yuva ulaşılabilir olmuş olabilir
        }
        else if (set_route(w, r, R->goal))
        {
            B->nr = 0U;
            emit(out, DA_ROUTE, r, purpose_of(B->state), 1U, (B->job != 0U) ? d->job[B->job - 1U].id : 0U);
        }
        if (!stuck(R, B))
        {
            return;
        }
    }
    if ((uint32_t)(now - B->nr_since) <= DP_NOROUTE_MS)
    {
        return;
    }
    if (B->state == DS_TO_PICKUP)
    {
        Job *J = &d->job[B->job - 1U];

        J->state = JOB_PENDING;                 // yüksüz: iş sıraya döner, enq_ms korunur (yaşı kaybolmaz)
        J->robot = 0U;
        B->job = 0U;
        ++d->requeued;
        emit(out, DA_REQUEUE, r, 0U, 0U, J->id);
        park_return(d, w, r, now, out);
    }
    else if (B->state == DS_TO_DROP)
    {
        B->resume = 1U;                         // yüklü: yük robotta kalır, iş LOADED; parkta teslim yolu beklenir
        park_return(d, w, r, now, out);
    }
    else if (B->state == DS_GOTO)
    {
        park_return(d, w, r, now, out);         // GIT hedefine yol yok: parka döner
    }
    if (stuck(R, B) && (R->edge != NODE_NONE) && (R->safe == 0U) && (B->pulled == 0U) && reserve_safety_ok(w, r, 0))
    {
        B->pulled = 1U;                         // şeritte yolsuz: güvenlik şeridine çekilir, araç şeridini kapatmaz
        emit(out, DA_PULL_OVER, r, 0U, 0U, 0U);
    }
}

/* a, b'den önce mi: süreli iş süresizden önce, süreliler arasında en erken son süre (A9); süresizler skorla (eşitlikte
   küçük kimlik). */
static int job_before(const Job *a, const Job *b, uint32_t now)
{
    if ((a->due_s != 0U) != (b->due_s != 0U))
    {
        return a->due_s != 0U;
    }
    if (a->due_s != 0U)
    {
        int32_t dt = (int32_t)((a->enq_ms + ((uint32_t)a->due_s * 1000U)) - (b->enq_ms + ((uint32_t)b->due_s * 1000U)));
        return (dt < 0) || ((dt == 0) && (a->id < b->id));
    }
    uint32_t sa = dispatch_score(a, now);
    uint32_t sb = dispatch_score(b, now);
    return (sa > sb) || ((sa == sb) && (a->id < b->id));
}

/* Sıradaki ilk iş (job_before); bu turda bakılanlar atlanır. */
static int best_pending(const Dispatch *d, uint32_t now, const uint8_t *seen)
{
    int best = -1;

    for (uint8_t j = 0; j < JOB_MAX; ++j)
    {
        const Job *J = &d->job[j];

        if ((J->state != JOB_PENDING) || (seen[j] != 0U))
        {
            continue;
        }
        if ((best < 0) || job_before(J, &d->job[best], now))
        {
            best = j;
        }
    }
    return best;
}

/* Yaşlandırmalı atama: işler job_before sırasıyla; her işe alma noktasına en erken varan boş taşıyıcı (A9: maliyet / en
   yüksek hız, çapraz çarpımla tam karşılaştırma; eşitlikte az arızalı, sonra küçük numara). Sabit işi yalnız o robot alır. */
static uint8_t assign(Dispatch *d, World *w, uint32_t now, DispOut *out)
{
    uint8_t idle[W_ROBOTS];
    uint8_t n_idle = 0U;
    uint8_t seen[JOB_MAX];
    uint8_t n_as = 0U;

    memset(seen, 0, sizeof(seen));
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        if (is_idle(d, w, r))
        {
            idle[n_idle++] = r;
        }
    }
    while (n_idle > 0U)
    {
        int j = best_pending(d, now, seen);

        if (j < 0)
        {
            break;
        }
        seen[j] = 1U;
        Job *J = &d->job[j];
        Route rt;
        if (!planner_route(w, idle[0], J->pickup, J->drop, NULL, 0U, &rt))
        {
            ++d->no_path_skips;                 // alma → teslim yolu kapalı: atanmaz, sırada yaşlanır
            continue;
        }
        uint8_t bi = 0xFFU;
        uint32_t bc = 0U;
        for (uint8_t i = 0; i < n_idle; ++i)
        {
            uint8_t q = idle[i];
            if (((J->pin != 0U) && (J->pin != q)) || !planner_route(w, q, w->robot[q].from, J->pickup, NULL, 0U, &rt))
            {
                continue;                       // sabit başka robot ya da alma noktasına yolu yok: aday değil
            }
            uint32_t lhs = rt.cost * vmax_of(d, idle[(bi == 0xFFU) ? i : bi]);
            uint32_t rhs = bc * vmax_of(d, q);
            if ((bi == 0xFFU) || (lhs < rhs) || ((lhs == rhs) && (d->fault_n[q] < d->fault_n[idle[bi]])))
            {
                bi = i;                         // eşitlikte küçük robot numarası kalır
                bc = rt.cost;
            }
        }
        if (bi == 0xFFU)
        {
            continue;                           // hiçbir boş robot alma noktasına ulaşamıyor: sonraki iş
        }
        uint8_t r = idle[bi];
        DRobot *B = &d->rb[r];

        (void)set_route(w, r, J->pickup);       // aynı planlayıcı çağrısı: yukarıda bulundu
        B->park = NODE_NONE;                    // park bırakılır: başka robot kullanabilir
        B->job = (uint8_t)(j + 1);
        B->state = DS_TO_PICKUP;
        B->nr = 0U;
        B->pulled = 0U;
        J->state = JOB_ASSIGNED;
        J->robot = r;
        ++d->assigned;
        ++n_as;
        emit(out, DA_ROUTE, r, PUR_PICKUP, 1U, J->id);
        for (uint8_t i = bi; (i + 1U) < n_idle; ++i)
        {
            idle[i] = idle[i + 1U];
        }
        --n_idle;
    }
    return n_as;
}

uint8_t dispatch_step(Dispatch *d, World *w, uint32_t now, DispOut *out)
{
    int kick = d->kick != 0U;

    d->kick = 0U;
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        robot_step(d, w, r, now, kick, out);
    }
    return assign(d, w, now, out);
}

int dispatch_loaded(Dispatch *d, World *w, uint8_t r, uint32_t now, DispOut *out)
{
    if ((r == 0U) || (r > W_ROBOTS) || (d->rb[r].job == 0U) || (d->rb[r].state != DS_TO_PICKUP))
    {
        return 0;                               // bu robotun alınacak yükü yok: olay reddedilir
    }
    DRobot *B = &d->rb[r];
    WRobot *R = &w->robot[r];
    Job *J = &d->job[B->job - 1U];

    if ((R->edge != NODE_NONE) || (R->from != J->pickup))
    {
        return 0;                               // yükleme istasyonunda değil
    }
    J->state = JOB_LOADED;
    B->state = DS_TO_DROP;
    B->nr = 0U;
    for (uint8_t q = 1; q <= W_ROBOTS; ++q)
    {
        if (d->rb[q].hand == B->job)
        {
            d->rb[q].hand = 0U;                 // A6: yük alındı, devreden robot serbest
        }
    }
    if (set_route(w, r, J->drop))
    {
        emit(out, DA_ROUTE, r, PUR_DELIVER, 1U, J->id);
    }
    else
    {
        no_route_start(B, R, J->drop, now);     // teslim yolu kapalı: robot istasyonda bekler, 2 s sonra parka
        emit(out, DA_ROUTE, r, PUR_DELIVER, 0U, J->id);
    }
    return 1;
}

int dispatch_unloaded(Dispatch *d, World *w, uint8_t r, uint32_t now, DispOut *out)
{
    if ((r == 0U) || (r > W_ROBOTS) || (d->rb[r].job == 0U) || (d->rb[r].state != DS_TO_DROP))
    {
        return 0;
    }
    DRobot *B = &d->rb[r];
    const WRobot *R = &w->robot[r];
    Job *J = &d->job[B->job - 1U];

    if ((R->edge != NODE_NONE) || (R->from != J->drop))
    {
        return 0;                               // teslim istasyonunda değil
    }
    uint16_t id = J->id;
    uint8_t late = (uint8_t)((J->due_s != 0U) && ((uint32_t)(now - J->enq_ms) > ((uint32_t)J->due_s * 1000U)));

    memset(J, 0, sizeof(*J));                   // iş bitti: kayıt boşalır
    B->job = 0U;
    ++d->done;
    d->late += late;
    emit(out, DA_DONE, r, 0U, late, id);
    park_return(d, w, r, now, out);
    return 1;
}

void dispatch_kick(Dispatch *d)
{
    d->kick = 1U;
}

uint8_t dispatch_pending(const Dispatch *d)
{
    uint8_t n = 0U;

    for (uint8_t j = 0; j < JOB_MAX; ++j)
    {
        if (d->job[j].state == JOB_PENDING)
        {
            ++n;
        }
    }
    return n;
}

void dispatch_resync(Dispatch *d, World *w, uint32_t now, DispOut *out)
{
    memset(d->job, 0, sizeof(d->job));
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        DRobot *B = &d->rb[r];
        const WRobot *R = &w->robot[r];

        memset(B, 0, sizeof(*B));
        B->park = NODE_NONE;
        if (R->carrier == 0U)
        {
            continue;                           // YR'ler deprem modülünün
        }
        if ((R->edge == NODE_NONE) && is_park(R->from))
        {
            B->state = DS_PARKED;               // yuvasında: orası onun parkı
            B->park = R->from;
        }
    }
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        if ((w->robot[r].carrier != 0U) && (d->rb[r].state == DS_NONE))
        {
            park_return(d, w, r, now, out);     // yuvada değil: en yakın boş parka (yuvadakiler önce tutuldu)
        }
    }
}

int dispatch_adopt(Dispatch *d, World *w, uint16_t id, uint8_t pickup, uint8_t drop, uint8_t prio, uint8_t r, uint32_t now, DispOut *out)
{
    if ((r == 0U) || (r > W_ROBOTS) || (w->robot[r].carrier == 0U) || (dispatch_add(d, id, pickup, drop, prio, now) != JA_ADDED))
    {
        return 0;
    }
    DRobot *B = &d->rb[r];
    int j = -1;
    for (uint8_t k = 0; k < JOB_MAX; ++k)
    {
        if ((d->job[k].state == JOB_PENDING) && (d->job[k].id == id))
        {
            j = k;
        }
    }
    Job *J = &d->job[j];

    J->state = JOB_LOADED;
    J->robot = r;
    B->job = (uint8_t)(j + 1);
    B->state = DS_TO_DROP;
    B->park = NODE_NONE;
    B->nr = 0U;
    if (is_out(d, r))
    {
        B->resume = 1U;                         // kapalı / arızalı robot (K-25, A7): yük robotta, parkta bekler
        park_return(d, w, r, now, out);
        return 1;
    }
    if (set_route(w, r, drop))
    {
        emit(out, DA_ROUTE, r, PUR_DELIVER, 1U, id);
    }
    else
    {
        no_route_start(B, &w->robot[r], drop, now);
        emit(out, DA_ROUTE, r, PUR_DELIVER, 0U, id);
    }
    return 1;
}

int dispatch_rescued(Dispatch *d, World *w, uint8_t r, uint8_t park, DispOut *out)
{
    if ((r == 0U) || (r > W_ROBOTS) || (w->robot[r].carrier == 0U) || !is_park(park))
    {
        return 0;
    }
    DRobot *B = &d->rb[r];
    WRobot *R = &w->robot[r];

    if ((B->state == DS_TO_PICKUP) && (B->job != 0U))
    {
        Job *J = &d->job[B->job - 1U];

        J->state = JOB_PENDING;                 // yüksüz: iş sıraya döner, enq_ms korunur (yaşı kaybolmaz)
        J->robot = 0U;
        B->job = 0U;
        ++d->requeued;
        emit(out, DA_REQUEUE, r, 0U, 0U, J->id);
    }
    else if (B->state == DS_TO_DROP)
    {
        B->resume = 1U;                         // yüklü: yük robotta, parkta teslim yolu beklenir (A-09 yolsuz kuralı)
    }
    B->state = DS_TO_PARK;
    B->park = park;
    B->nr = 0U;
    R->goal = park;
    R->route[0] = park;
    R->n_route = 1U;
    return 1;
}

int dispatch_set_active(Dispatch *d, World *w, uint8_t r, uint8_t on, uint32_t now, DispOut *out)
{
    if ((r == 0U) || (r > W_ROBOTS) || (w->robot[r].carrier == 0U))
    {
        return 0;
    }
    uint16_t bit = (uint16_t)(1U << r);
    DRobot *B = &d->rb[r];

    if (on == 0U)
    {
        if ((d->off & bit) != 0U)
        {
            return 1;                           // zaten kapalı
        }
        d->off = (uint16_t)(d->off | bit);
        if (w->robot[r].cut == 0U)
        {
            apply_off(d, w, r, now, out);       // kesikse robot_step geri gelince uygular
        }
        return 1;
    }
    if ((d->off & bit) == 0U)
    {
        return 1;                               // zaten açık
    }
    d->off = (uint16_t)(d->off & (uint16_t)~bit);
    if ((B->resume != 0U) && (B->job != 0U) && (w->robot[r].cut == 0U) && !is_paused(d, r) &&
        ((B->state == DS_TO_PARK) || (B->state == DS_PARKED)))
    {
        Job *J = &d->job[B->job - 1U];

        B->nr_try = now;
        if (set_route(w, r, J->drop))
        {
            B->park = NODE_NONE;                // önce teslim: park bırakılır
            B->resume = 0U;
            B->state = DS_TO_DROP;
            B->nr = 0U;
            emit(out, DA_ROUTE, r, PUR_DELIVER, 1U, J->id);
        }                                       // yol yoksa parkta resume kuralı 1 s'de bir dener
    }
    return 1;
}

int dispatch_active(const Dispatch *d, uint8_t r)
{
    return (r <= W_ROBOTS) && !is_off(d, r);
}

int dispatch_terms(Dispatch *d, const World *w, uint16_t id, uint8_t pin, uint16_t due_s)
{
    if ((pin != 0U) && ((pin > W_ROBOTS) || (w->robot[pin].carrier == 0U)))
    {
        return 0;
    }
    for (uint8_t j = 0; j < JOB_MAX; ++j)
    {
        if ((d->job[j].state == JOB_PENDING) && (d->job[j].id == id))
        {
            d->job[j].pin = pin;
            d->job[j].due_s = due_s;
            return 1;
        }
    }
    return 0;
}

int dispatch_move(Dispatch *d, World *w, uint8_t from, uint8_t to, uint32_t now, DispOut *out)
{
    if ((from == 0U) || (from > W_ROBOTS) || (d->rb[from].job == 0U) || (to == from))
    {
        return 0;
    }
    if (to == DP_PIN_FAST)
    {
        uint16_t bv = vmax_of(d, from);         // A8: yalnız daha hızlı boş robot
        to = 0U;
        for (uint8_t q = 1; q <= W_ROBOTS; ++q)
        {
            if ((q != from) && is_idle(d, w, q) && (vmax_of(d, q) > bv))
            {
                to = q;
                bv = vmax_of(d, q);
            }
        }
        if (to == 0U)
        {
            return 0;
        }
    }
    else if ((to != 0U) && ((to > W_ROBOTS) || (w->robot[to].carrier == 0U) || is_out(d, to)))
    {
        return 0;
    }
    DRobot *B = &d->rb[from];
    Job *J = &d->job[B->job - 1U];
    uint8_t loaded = (uint8_t)(J->state == JOB_LOADED);

    J->pin = to;
    apply_off(d, w, from, now, out);            // yüksüz: iş sıraya, robot parka; yüklü: yük robotta, robot parka
    B->give = loaded;                           // yüklüyse parkta devreder (robot_step)
    return 1;
}

int dispatch_goto(Dispatch *d, World *w, uint8_t r, uint8_t node, uint32_t now, DispOut *out)
{
    (void)now;
    if ((r == 0U) || (r > W_ROBOTS) || (node >= MAP_NODES) || (map_nodes[node].type == NODE_BASE) || !is_idle(d, w, r))
    {
        return 0;
    }
    DRobot *B = &d->rb[r];

    if (is_park(node))
    {
        for (uint8_t q = 1; q <= W_ROBOTS; ++q)
        {
            if ((q != r) && (d->rb[q].park == node))
            {
                return 0;                       // yuva başka robotun
            }
        }
    }
    if (((w->ro[node] != 0U) && (w->ro[node] != r)) || !set_route(w, r, node))
    {
        return 0;
    }
    B->state = is_park(node) ? DS_TO_PARK : DS_GOTO;
    B->park = is_park(node) ? node : NODE_NONE;
    B->nr = 0U;
    emit(out, DA_ROUTE, r, is_park(node) ? PUR_PARK : PUR_GOTO, 1U, 0U);
    return 1;
}
