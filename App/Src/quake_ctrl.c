/* Deprem tepkisi, engel ve yardımcı robotlar (A-15 taslağı, 07_Algoritmalar A-15, 11_IMU_Deprem 4–5).
   Tek çağıran ctrl_task: World'ün closed / edge_obs alanlarının ve robot rotalarının yazarı bu modüldür.
   Hareket (robotun şeritte ilerlemesi, durma, çekilme) PC'dedir; buradan yalnız kararlar çıkar. */
#include "quake_ctrl.h"
#include "planner.h"

#include <stddef.h>
#include <string.h>

#define YR_FIRST 7U

static void emit(QcOut *out, uint8_t kind, uint8_t robot, uint8_t a, uint8_t b)
{
    if (out->n >= QC_ACT_MAX)
    {
        ++out->lost;
        return;
    }
    out->act[out->n].kind = kind;
    out->act[out->n].robot = robot;
    out->act[out->n].a = a;
    out->act[out->n].b = b;
    ++out->n;
}

static int is_yr(uint8_t r)
{
    return r >= YR_FIRST;
}

static QcObstacle *find_obs(QcState *s, uint8_t id)
{
    for (uint8_t i = 0; i < s->n_obs; ++i)
    {
        if (s->obs[i].id == id)
        {
            return &s->obs[i];
        }
    }
    return NULL;
}

static void queue_remove(QcState *s, uint8_t id)
{
    uint8_t k = 0U;

    for (uint8_t i = 0; i < s->n_queue; ++i)
    {
        if (s->queue[i] != id)
        {
            s->queue[k++] = s->queue[i];
        }
    }
    s->n_queue = k;
}

/* Rota (from + route) e kenarını kullanıyor mu? */
static int route_uses_edge(const WRobot *R, uint8_t e)
{
    uint8_t prev = R->from;

    for (uint8_t i = 0; i < R->n_route; ++i)
    {
        if (map_edge_between(prev, R->route[i]) == (int)e)
        {
            return 1;
        }
        prev = R->route[i];
    }
    return 0;
}

static int route_has_node(const WRobot *R, uint8_t n)
{
    for (uint8_t i = 0; i < R->n_route; ++i)
    {
        if (R->route[i] == n)
        {
            return 1;
        }
    }
    return 0;
}

/* Robotun şu an tuttuğu kaynak: şeritte şerit (ya da güvenlik şeridi), kutuda kutu. */
static uint8_t pose_res(const WRobot *R)
{
    if (R->edge == NODE_NONE)
    {
        return R->from;
    }
    if (R->safe != 0U)
    {
        return map_safe(R->edge);
    }
    if (map_edges[R->edge].kind == EDGE_SPUR)
    {
        return map_edges[R->edge].b;
    }
    return map_lane(R->edge, R->dir);
}

/* Yeniden plan: YR görevdeyse yaklaşma ucuna + öbür uç, değilse hedefe. Karar ROUTE olarak çıkar. */
static void replan(QcState *s, World *w, uint8_t r, uint8_t purpose, const uint8_t *ex, uint8_t n_ex, QcOut *out)
{
    WRobot *R = &w->robot[r];
    const QcTask *T = is_yr(r) ? &s->task[r - 6U] : NULL;
    uint8_t target = ((T != NULL) && (T->phase == QT_GO)) ? T->x : R->goal;
    Route rt;

    if (target == NODE_NONE)
    {
        return;
    }
    if ((R->from == target) || planner_route(w, r, R->from, target, ex, n_ex, &rt))
    {
        uint8_t n = 0U;

        if (R->from != target)
        {
            for (uint8_t i = 1; i < rt.n; ++i)
            {
                R->route[n++] = rt.node[i];
            }
        }
        if ((T != NULL) && (T->phase == QT_GO) && (T->rescue == 0U))
        {
            R->route[n++] = T->y;       // son adım engelli şerit: yalnız görevli YR'ye açık (A-06 istisnası)
        }
        R->n_route = n;
        emit(out, QA_ROUTE, r, purpose, 1U);
    }
    else
    {
        R->n_route = 0U;                // yol yok: robot bekler, engel kalkınca yeniden plan
        emit(out, QA_ROUTE, r, purpose, 0U);
    }
    if (purpose == PUR_DETOUR)
    {
        ++s->detours;
    }
}

/* Kapanma kalktı (bölge açıldı ya da engel kalktı): rotası olan her robot bir sonraki karar düğümünden yeniden
   planlanır, rota değiştiyse ROUTE gider (docs/11 4: "planlar optimale döner, bir sonraki kavşakta"). Yolsuz
   bekleyen ayrıca planlanır; hedefteki, iletişimsiz ve engelin önünde çalışan YR'ye dokunulmaz. */
static void reoptimize(QcState *s, World *w, QcOut *out)
{
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        WRobot *R = &w->robot[r];
        const QcTask *T = is_yr(r) ? &s->task[r - 6U] : NULL;
        uint8_t go = (uint8_t)((T != NULL) && (T->phase == QT_GO) && (T->rescue == 0U));   // kurtarmada son adım yok
        uint8_t target = (go != 0U) ? T->x : R->goal;
        Route rt;

        if ((R->cut != 0U) || (R->n_route == 0U) || (target == NODE_NONE) || (R->from == target))
        {
            continue;
        }
        if (!planner_route(w, r, R->from, target, NULL, 0U, &rt))
        {
            continue;                   // bu olay yolu kapatmaz; rota yoksa eskisi kalır
        }
        uint8_t n = (uint8_t)(rt.n - 1U + go);
        if ((n == R->n_route) && (memcmp(&rt.node[1], R->route, rt.n - 1U) == 0))
        {
            continue;                   // rota zaten en iyisi: mesaj yok
        }
        for (uint8_t i = 1; i < rt.n; ++i)
        {
            R->route[i - 1U] = rt.node[i];
        }
        if (go != 0U)
        {
            R->route[rt.n - 1U] = T->y;
        }
        R->n_route = n;
        emit(out, QA_ROUTE, r, PUR_DETOUR, 1U);                // kapanma kalktı: daha iyi rota
    }
}

/* Engel YR'ye uygun mu: hasar deprem bitince; kapalı bölgedeki engele girilmez. */
static int eligible(const QcState *s, const World *w, const QcObstacle *o)
{
    if ((o->kind == OBS_DAMAGE) && (s->level > 0U))
    {
        return 0;
    }
    if (w->closed[map_lane(o->e, 0U)] != 0U)
    {
        return 0;
    }
    return 1;
}

static void set_zone(World *w, uint8_t on)
{
    w->closed[map_lane(MAP_Z1, 0U)] = on;
    w->closed[MAP_B2] = on;
    w->closed[map_lane(MAP_Z2, 0U)] = on;
}

typedef struct
{
    uint8_t id;                         // 0: aday yok
    uint8_t d;
    uint8_t h;                          // yaklaşma şeridinde öndeki robot (0 yok)
    uint32_t cost;
    Route rt;
} Option;

/* Bir YR için en ucuz erişilebilir engel ve uç: maliyet = yol uzunluğu + (öndeki robot çekilecekse 40). */
static void best_option(const QcState *s, const World *w, uint8_t yr, uint32_t now, Option *best)
{
    const WRobot *R = &w->robot[yr];
    uint8_t k = (uint8_t)(yr - 6U);
    Route rt;

    memset(best, 0, sizeof(*best));
    for (uint8_t qi = 0; qi < s->n_queue; ++qi)
    {
        const QcObstacle *o = NULL;

        for (uint8_t i = 0; i < s->n_obs; ++i)
        {
            o = (s->obs[i].id == s->queue[qi]) ? &s->obs[i] : o;
        }
        if ((o == NULL) || !eligible(s, w, o))
        {
            continue;
        }
        if ((s->tabu_obs[k] == o->id) && (now < s->tabu_until[k]))
        {
            continue;
        }
        if ((o->kind == OBS_ITEM) && (s->n_bin[k] >= QC_BIN_MAX))
        {
            continue;
        }

        const MapEdge *E = &map_edges[o->e];
        int narrow = E->kind == EDGE_NARROW;
        uint8_t d0 = narrow ? ((E->a == MAP_B2) ? 1U : 0U) : 0U;   // dar geçide yalnız dış uçtan (A2 / C2)
        uint8_t d1 = narrow ? d0 : 1U;

        for (uint8_t d = d0; d <= d1; ++d)
        {
            uint8_t x = (d == 0U) ? E->a : E->b;
            uint8_t lane = map_lane(o->e, d);

            if (w->rs[lane] == RS_UNCERTAIN)
            {
                continue;
            }
            uint8_t h = ((w->ro[lane] != 0U) && (w->ro[lane] != yr)) ? w->ro[lane] : 0U;
            if ((h != 0U) && !narrow && (w->rs[map_safe(o->e)] != RS_FREE))
            {
                continue;               // öndeki robot çekilemez: bu uç aday değil
            }
            if (R->from == x)
            {
                memset(&rt, 0, sizeof(rt));
                rt.n = 1U;
                rt.node[0] = x;
            }
            else if (!planner_route(w, yr, R->from, x, NULL, 0U, &rt))
            {
                continue;
            }
            uint32_t cost = route_len(rt.node, rt.n) + ((h != 0U) ? QC_YIELD_COST : 0U);
            if ((best->id == 0U) || (cost < best->cost))
            {
                best->id = o->id;
                best->d = d;
                best->h = h;
                best->cost = cost;
                best->rt = rt;
            }
        }
    }
}

/* Seçilen engeli YR'ye verir: kuyruktan çıkar, rota = yaklaşma ucu + öbür uç, öndeki robot yol verir. */
static void assign(QcState *s, World *w, uint8_t yr, const Option *opt, QcOut *out)
{
    WRobot *R = &w->robot[yr];
    QcTask *T = &s->task[yr - 6U];
    const QcObstacle *o = find_obs(s, opt->id);
    const MapEdge *E = &map_edges[o->e];

    queue_remove(s, opt->id);           // iki YR aynı engeli almaz
    T->phase = QT_GO;
    T->obs = opt->id;
    T->e = o->e;
    T->d = opt->d;
    T->x = (opt->d == 0U) ? E->a : E->b;
    T->y = (opt->d == 0U) ? E->b : E->a;
    T->kind = o->kind;
    T->rack = o->rack;
    R->goal = NODE_NONE;
    R->n_route = 0U;
    for (uint8_t i = 1; i < opt->rt.n; ++i)
    {
        R->route[R->n_route++] = opt->rt.node[i];
    }
    R->route[R->n_route++] = T->y;
    emit(out, QA_TASK, yr, opt->id, T->x);
    emit(out, QA_ROUTE, yr, (o->kind == OBS_ITEM) ? PUR_CLEAR : PUR_INSPECT, 1U);
    if ((opt->h != 0U) && (E->kind == EDGE_CORR))
    {
        s->yield_to[opt->h] = yr;       // öndeki robot güvenlik şeridine çekilir, şerit YR'ye boşalır
        emit(out, QA_YIELD, opt->h, yr, 0U);
    }
}

/* Engel yoksa: kutudaki malzemelerin rafı (geliş sırasıyla, yolu olan ilk raf), o da yoksa üs. */
static void restock_or_base(QcState *s, World *w, uint8_t yr, QcOut *out)
{
    WRobot *R = &w->robot[yr];
    uint8_t k = (uint8_t)(yr - 6U);
    QcTask *T = &s->task[k];
    Route rt;

    for (uint8_t i = 0; i < s->n_bin[k]; ++i)
    {
        uint8_t rack = s->bin[k][i];
        uint8_t seen = 0U;

        for (uint8_t j = 0; j < i; ++j)
        {
            seen |= (uint8_t)(s->bin[k][j] == rack);
        }
        if (seen != 0U)
        {
            continue;
        }
        uint8_t n = map_racks[rack].restock;
        if ((R->from == n) || planner_route(w, yr, R->from, n, NULL, 0U, &rt))
        {
            T->phase = QT_RACK;
            T->rack = rack;
            T->x = n;
            R->goal = n;
            R->n_route = 0U;
            if (R->from != n)
            {
                for (uint8_t j = 1; j < rt.n; ++j)
                {
                    R->route[R->n_route++] = rt.node[j];
                }
            }
            emit(out, QA_ROUTE, yr, PUR_RESTOCK, 1U);
            return;
        }
    }
    if ((R->from != R->home) && ((R->goal != R->home) || (R->n_route == 0U)))
    {
        R->goal = R->home;
        replan(s, w, yr, PUR_RETURN_BASE, NULL, 0U, out);
    }
}

static void assign_idle(QcState *s, World *w, uint32_t now, QcOut *out);

/* Kurtarma (K-24): kuyruktaki ilk isteğe boştaki en yakın YR (vinç noktasına yol uzunluğu); 1 verildi. YR vinç
   noktasındaysa çekme hemen başlar (giriş olayı gelmez). */
static int rescue_assign(QcState *s, World *w, QcOut *out)
{
    if (s->n_rq == 0U)
    {
        return 0;
    }
    uint8_t v = s->rq[0];
    uint8_t x = s->rq_x[0];
    uint8_t who = 0U;
    uint32_t best = 0U;
    Route rt;
    Route brt;

    memset(&brt, 0, sizeof(brt));
    for (uint8_t r = YR_FIRST; r <= W_ROBOTS; ++r)
    {
        const WRobot *R = &w->robot[r];

        if ((R->cut != 0U) || (s->task[r - 6U].phase != QT_NONE))
        {
            continue;
        }
        if (R->from == x)
        {
            memset(&rt, 0, sizeof(rt));
            rt.n = 1U;
            rt.node[0] = x;
        }
        else if (!planner_route(w, r, R->from, x, NULL, 0U, &rt))
        {
            continue;
        }
        uint32_t cost = route_len(rt.node, rt.n);
        if ((who == 0U) || (cost < best))
        {
            who = r;
            best = cost;
            brt = rt;
        }
    }
    if (who == 0U)
    {
        return 0;
    }
    for (uint8_t i = 1; i < s->n_rq; ++i)
    {
        s->rq[i - 1U] = s->rq[i];
        s->rq_x[i - 1U] = s->rq_x[i];
    }
    --s->n_rq;

    QcTask *T = &s->task[who - 6U];
    WRobot *R = &w->robot[who];

    memset(T, 0, sizeof(*T));
    T->phase = ((R->edge == NODE_NONE) && (R->from == x)) ? QT_WORK : QT_GO;
    T->rescue = v;
    T->x = x;
    T->y = NODE_NONE;
    T->e = NODE_NONE;                   // engel kenarı yok: BLOCKED_AHEAD normal engel önü sayılır
    R->goal = x;
    R->n_route = 0U;
    for (uint8_t i = 1; i < brt.n; ++i)
    {
        R->route[R->n_route++] = brt.node[i];
    }
    ++s->rescues;
    emit(out, QA_RESCUE, who, v, x);
    emit(out, QA_ROUTE, who, PUR_RESCUE, 1U);
    return 1;
}

static int rescue_known(const QcState *s, uint8_t v)
{
    for (uint8_t i = 0; i < s->n_rq; ++i)
    {
        if (s->rq[i] == v)
        {
            return 1;
        }
    }
    return (s->task[1].rescue == v) || (s->task[2].rescue == v);
}

uint8_t qc_rescue_request(QcState *s, World *w, uint8_t v, uint8_t x, uint32_t now, QcOut *out)
{
    if ((v == 0U) || (v >= YR_FIRST) || (x >= MAP_NODES) || rescue_known(s, v) || (s->n_rq >= QC_RESCUE_MAX))
    {
        return 0U;
    }
    s->rq[s->n_rq] = v;
    s->rq_x[s->n_rq] = x;
    ++s->n_rq;
    (void)now;
    while (rescue_assign(s, w, out))
    {
    }
    return 1U;
}

uint8_t qc_rescue_phase(const QcState *s, uint8_t v)
{
    if ((v == 0U) || (v >= YR_FIRST))
    {
        return QT_NONE;
    }
    for (uint8_t k = 1; k <= 2U; ++k)
    {
        if (s->task[k].rescue == v)
        {
            return s->task[k].phase;
        }
    }
    for (uint8_t i = 0; i < s->n_rq; ++i)
    {
        if (s->rq[i] == v)
        {
            return QT_GO;               // kuyrukta: YR henüz yok; robot gelecek YR için yerinde bekletilir
        }
    }
    return QT_NONE;
}

void qc_rescue_at(QcState *s, uint8_t yr, uint8_t node)
{
    if (!is_yr(yr))
    {
        return;
    }
    QcTask *T = &s->task[yr - 6U];

    if ((T->rescue != 0U) && (T->phase == QT_GO) && (node == T->x))
    {
        T->phase = QT_WORK;             // vinç noktasında: robotu geri çekip platforma alır (PC sayar, RESCUE_LIFTED)
    }
    else if ((T->rescue != 0U) && (T->phase == QT_TOW) && (node == T->x))
    {
        T->phase = QT_DROP;             // park kavşağında: robotu park bağlantısına bırakır (PC sayar, RESCUE_DROPPED)
    }
}

/* Park yuvasının bağlı olduğu kavşak (yuva bağlantısının öbür ucu). */
static uint8_t slot_junction(uint8_t p)
{
    for (uint8_t e = 0; e < MAP_EDGES; ++e)
    {
        if ((map_edges[e].kind == EDGE_SPUR) && ((map_edges[e].a == p) || (map_edges[e].b == p)))
        {
            return (map_edges[e].a == p) ? map_edges[e].b : map_edges[e].a;
        }
    }
    return NODE_NONE;
}

/* Robot platformda (PC RESCUE_LIFTED): en yakın boş park seçilir (kimsenin hedefi değil; YR'nin kavşağına yolu en kısa),
   robot dünyadan kalkar (kaynakları boşalır, kavşakta "taşınıyor"), YR kavşağa yönelir. Dönüş park; geçersizse NODE_NONE. */
uint8_t qc_rescue_lifted(QcState *s, World *w, uint8_t yr, uint8_t v, uint32_t now, QcOut *out)
{
    (void)now;
    if (!is_yr(yr) || (v == 0U) || (v >= YR_FIRST))
    {
        return NODE_NONE;
    }
    QcTask *T = &s->task[yr - 6U];
    WRobot *Y = &w->robot[yr];
    WRobot *V = &w->robot[v];

    if ((T->rescue != v) || (T->phase != QT_WORK))
    {
        return NODE_NONE;
    }
    uint8_t best = NODE_NONE;
    uint8_t bj = NODE_NONE;
    uint32_t bc = 0U;
    Route rt;
    Route brt;

    memset(&brt, 0, sizeof(brt));
    for (uint8_t p = 0; p < MAP_NODES; ++p)
    {
        if ((map_nodes[p].type != NODE_PARK) || (w->rs[p] != RS_FREE))
        {
            continue;
        }
        uint8_t claimed = 0U;
        for (uint8_t r = 1; r <= W_ROBOTS; ++r)
        {
            claimed |= (uint8_t)((r != v) && (w->robot[r].goal == p));
        }
        uint8_t j = slot_junction(p);
        if ((claimed != 0U) || (j == NODE_NONE))
        {
            continue;
        }
        if (Y->from == j)
        {
            memset(&rt, 0, sizeof(rt));
            rt.n = 1U;
            rt.node[0] = j;
        }
        else if (!planner_route(w, yr, Y->from, j, NULL, 0U, &rt))
        {
            continue;
        }
        uint32_t cost = route_len(rt.node, rt.n);
        if ((best == NODE_NONE) || (cost < bc))
        {
            best = p;
            bj = j;
            bc = cost;
            brt = rt;
        }
    }
    if (best == NODE_NONE)
    {
        return NODE_NONE;               // boş park yok (4 taşıyıcı, 6 park: olmamalı); robot şeritte kalır, PC yeniden dener
    }
    for (uint8_t x = 0; x < MAP_RES; ++x)
    {
        if (w->ro[x] == v)
        {
            w->rs[x] = RS_FREE;         // robot şeritten kalktı: tuttuğu her kaynak boşalır, döngü çözülür
            w->ro[x] = 0U;
        }
    }
    V->edge = NODE_NONE;
    V->safe = 0U;
    V->before_obs = 0U;
    V->from = bj;                       // platformda; kavşakta bırakılınca yuva bağlantısından parka girer
    V->goal = best;
    V->route[0] = best;
    V->n_route = 1U;
    V->n_need = 0U;
    T->phase = QT_TOW;
    T->x = bj;
    T->y = best;
    Y->goal = bj;
    Y->n_route = 0U;
    for (uint8_t i = 1; i < brt.n; ++i)
    {
        Y->route[Y->n_route++] = brt.node[i];
    }
    if (Y->n_route == 0U)
    {
        T->phase = QT_DROP;             // vinç noktası zaten park kavşağı: hemen bırakır
    }
    emit(out, QA_ROUTE, yr, PUR_RESCUE, 1U);
    return best;
}

/* Robot park bağlantısına bırakıldı (PC RESCUE_DROPPED): görev biter, YR yeni iş ya da üs. */
int qc_rescue_dropped(QcState *s, World *w, uint8_t yr, uint8_t v, uint32_t now, QcOut *out)
{
    if (!is_yr(yr))
    {
        return 0;
    }
    QcTask *T = &s->task[yr - 6U];

    if ((T->rescue != v) || (T->phase != QT_DROP))
    {
        return 0;
    }
    memset(T, 0, sizeof(*T));
    w->robot[yr].goal = NODE_NONE;
    w->robot[yr].n_route = 0U;
    s->progress_ms = now;
    assign_idle(s, w, now, out);        // sıradaki kurtarma / engel, yoksa raf ya da üs
    return 1;
}

/* Görevsiz tek YR: 1) en ucuz erişilebilir engel, 2) kutudaki malzemenin rafı, 3) üs. */
void qc_helper_step(QcState *s, World *w, uint8_t yr, uint32_t now, QcOut *out)
{
    Option opt;

    if ((w->robot[yr].cut != 0U) || (s->task[yr - 6U].phase != QT_NONE))
    {
        return;
    }
    while (rescue_assign(s, w, out))    // kurtarma engelden önce: robotlar kilitli bekliyor
    {
    }
    if (s->task[yr - 6U].phase != QT_NONE)
    {
        return;
    }
    best_option(s, w, yr, now, &opt);
    if (opt.id != 0U)
    {
        assign(s, w, yr, &opt, out);
        return;
    }
    restock_or_base(s, w, yr, out);
}

/* Boştaki bütün YR'ler: her turda en ucuz (YR, engel, uç) eşleşmesi verilir (en yakın YR alır); kalanlar raf / üs. */
static void assign_idle(QcState *s, World *w, uint32_t now, QcOut *out)
{
    while (rescue_assign(s, w, out))    // kurtarma engelden önce
    {
    }
    for (;;)
    {
        Option best;
        Option opt;
        uint8_t who = 0U;

        memset(&best, 0, sizeof(best));
        for (uint8_t r = YR_FIRST; r <= W_ROBOTS; ++r)
        {
            if ((w->robot[r].cut != 0U) || (s->task[r - 6U].phase != QT_NONE))
            {
                continue;
            }
            best_option(s, w, r, now, &opt);
            if ((opt.id != 0U) && ((who == 0U) || (opt.cost < best.cost)))
            {
                best = opt;
                who = r;
            }
        }
        if (who == 0U)
        {
            break;
        }
        assign(s, w, who, &best, out);
    }
    for (uint8_t r = YR_FIRST; r <= W_ROBOTS; ++r)
    {
        if ((w->robot[r].cut == 0U) && (s->task[r - 6U].phase == QT_NONE))
        {
            restock_or_base(s, w, r, out);
        }
    }
}

void qc_init(QcState *s)
{
    memset(s, 0, sizeof(*s));
    s->speed_pct = 100U;
    s->next_id = 1U;
}

/* Seviye olayı: hız sınırı, dar bölge (Z1–B2–Z2) kapatma ve dolaşma, bitişte denetim senkronu. */
void qc_level(QcState *s, World *w, uint8_t ev, uint8_t level, uint32_t now, QcOut *out)
{
    if ((ev == QE_LEVEL_UP) && (level == 1U))
    {
        s->level = 1U;
        s->speed_pct = 60U;
        emit(out, QA_SPEED, 0U, 60U, 1U);
    }
    else if ((ev == QE_LEVEL_UP) && (level == 2U))
    {
        s->level = 2U;
        s->speed_pct = 30U;
        emit(out, QA_SPEED, 0U, 30U, 2U);
        set_zone(w, 1U);
        for (uint8_t r = 1; r <= W_ROBOTS; ++r)
        {
            WRobot *R = &w->robot[r];

            if ((R->cut != 0U) || (is_yr(r) && (s->task[r - 6U].phase == QT_WORK)))
            {
                continue;               // iletişimsiz robota ve engelin önünde çalışan YR'ye dokunulmaz
            }
            int inside = w->closed[pose_res(R)] != 0U;
            int uses = route_uses_edge(R, MAP_Z1) || route_uses_edge(R, MAP_Z2) || route_has_node(R, MAP_B2);
            if (!inside && uses)
            {
                replan(s, w, r, PUR_DETOUR, NULL, 0U, out);   // içeridekiler çıkışa kadar devam eder
            }
        }
    }
    else if (ev == QE_LEVEL_DOWN)
    {
        s->level = 1U;
        s->speed_pct = 60U;
        set_zone(w, 0U);
        emit(out, QA_SPEED, 0U, 60U, 1U);
        reoptimize(s, w, out);                                 // bölge açıldı: dolaşanlar kısa yola döner
    }
    else if (ev == QE_END)
    {
        s->level = 0U;
        s->speed_pct = 100U;
        set_zone(w, 0U);
        emit(out, QA_SPEED, 0U, 100U, 0U);
        emit(out, QA_SYNC_REQ, 0U, 3U, 0U);                   // denetim senkronu (A-11c), mod READY kalır
        reoptimize(s, w, out);                                 // L2'den doğrudan bitişte de bölge açılır
        assign_idle(s, w, now, out);                           // bekleyen hasar denetimleri artık açık
    }
}

/* Engel: kenar kapanır, etkilenen rotalar yenilenir, boştaki YR'ler iş arar. Kimlik ya da reddedilirse 0. */
uint8_t qc_obstacle_seen(QcState *s, World *w, uint8_t e, uint8_t kind, uint8_t rack, uint32_t now, QcOut *out)
{
    if ((s->n_obs >= QC_OBS_MAX) || (w->edge_obs[e] != 0U))
    {
        ++s->dropped;
        emit(out, QA_DROP, 0U, e, 0U);
        return 0U;
    }
    if (s->n_obs == 0U)
    {
        s->progress_ms = now;           // takılma süresi ilk engelden sayılır
    }

    QcObstacle *o = &s->obs[s->n_obs++];

    o->id = s->next_id;
    o->e = e;
    o->kind = kind;
    o->rack = rack;
    s->next_id = (uint8_t)((s->next_id == 255U) ? 1U : s->next_id + 1U);
    s->queue[s->n_queue++] = o->id;
    w->edge_obs[e] = o->id;

    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        WRobot *R = &w->robot[r];

        if ((R->cut != 0U) || (is_yr(r) && (s->task[r - 6U].phase >= QT_WORK)))
        {
            continue;                   // çalışan YR'ye dokunulmaz; raf yolundaki YR aşağıda yeni iş seçer
        }
        if (route_uses_edge(R, e))
        {
            replan(s, w, r, PUR_DETOUR, NULL, 0U, out);       // şeritteki robotun karar düğümü şeridin sonu: e rotada yok
        }
    }
    for (uint8_t r = YR_FIRST; r <= W_ROBOTS; ++r)
    {
        QcTask *T = &s->task[r - 6U];

        if ((w->robot[r].cut != 0U) || (T->phase == QT_GO) || (T->phase == QT_WORK))
        {
            continue;
        }
        if (T->phase == QT_RACK)
        {
            T->phase = QT_NONE;         // raf doldurmaya gidiyorsa önce yol açılır
        }
    }
    assign_idle(s, w, now, out);        // en yakın boş YR alır
    return o->id;
}

void qc_yr_at_obstacle(QcState *s, uint8_t yr)
{
    QcTask *T = &s->task[yr - 6U];

    if (T->phase == QT_GO)
    {
        T->phase = QT_WORK;             // CLEAR 3 s / INSPECT 4 s PC'de sayılır
    }
}

/* Engel kalktı (YR ya da operatör, by = 0): kenar açılır, yolsuz bekleyenler yeniden planlanır, dolaşanlar kısa yola döner. */
void qc_obstacle_cleared(QcState *s, World *w, uint8_t by, uint8_t id, uint32_t now, QcOut *out)
{
    QcObstacle *o = find_obs(s, id);

    if (o == NULL)
    {
        return;
    }
    uint8_t kind = o->kind;
    uint8_t rack = o->rack;
    uint8_t e = o->e;
    w->edge_obs[o->e] = 0U;
    *o = s->obs[s->n_obs - 1U];         // sıra önemsiz: son eleman boşluğa
    --s->n_obs;
    queue_remove(s, id);
    s->progress_ms = now;

    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        uint8_t y = s->yield_to[r];

        if ((y != 0U) && (s->task[y - 6U].obs == id))
        {
            s->yield_to[r] = 0U;        // güvenlik şeridindeki robot kendiliğinden devam eder
        }
    }
    for (uint8_t r = YR_FIRST; r <= W_ROBOTS; ++r)
    {
        QcTask *T = &s->task[r - 6U];

        if ((T->obs == id) && ((T->phase == QT_GO) || (T->phase == QT_WORK)))
        {
            T->phase = QT_NONE;
            T->obs = 0U;
            if (r != by)
            {
                w->robot[r].n_route = 0U;   // başkası kaldırdı: görev düşer, YR yeni iş arar
            }
            else if ((map_edges[e].kind == EDGE_NARROW) && (w->robot[r].edge == e))
            {
                WRobot *Y = &w->robot[r];   // dar geçitten geldiği uca geri çıkar (docs/16): öbür uçta U dönüşü yok (H-68)

                Y->from = T->x;
                Y->dir = (uint8_t)(1U - Y->dir);
                Y->goal = T->x;
                Y->n_route = 0U;
                emit(out, QA_BACKOFF, r, e, 0U);
                emit(out, QA_ROUTE, r, PUR_BACKOFF, 1U);
            }
        }
    }
    if (is_yr(by) && (kind == OBS_ITEM) && (s->n_bin[by - 6U] < QC_BIN_MAX))
    {
        s->bin[by - 6U][s->n_bin[by - 6U]++] = rack;            // malzeme önce kutuya, raf sonra
    }
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        WRobot *R = &w->robot[r];

        if ((R->cut == 0U) && (R->goal != NODE_NONE) && (R->n_route == 0U) && (R->from != R->goal))
        {
            replan(s, w, r, PUR_DETOUR, NULL, 0U, out);       // yolsuz bekleyen hemen yeniden plan
        }
    }
    reoptimize(s, w, out);                                     // açılan kenardan daha kısa yol çıkmış olabilir
}

/* Raf dolduruldu: o rafın bütün malzemeleri kutudan düşer. */
void qc_restocked(QcState *s, World *w, uint8_t yr, uint32_t now)
{
    uint8_t k = (uint8_t)(yr - 6U);
    uint8_t rack = s->task[k].rack;
    uint8_t n = 0U;

    if (s->task[k].phase != QT_RACK)
    {
        return;                         // geç gelen RESTOCKED: YR bu arada yeni engel görevi aldı, görev silinmez (H-71)
    }
    for (uint8_t i = 0; i < s->n_bin[k]; ++i)
    {
        if (s->bin[k][i] != rack)
        {
            s->bin[k][n++] = s->bin[k][i];
        }
    }
    s->n_bin[k] = n;
    s->task[k].phase = QT_NONE;
    w->robot[yr].goal = NODE_NONE;
    s->progress_ms = now;
}

/* Robot şeritte engelin önünde durdu: dar geçitte geri çekilir (güvenlik şeridi yok), koridorda bekler. */
void qc_blocked_ahead(QcState *s, World *w, uint8_t r, uint32_t now, QcOut *out)
{
    WRobot *R = &w->robot[r];

    (void)now;
    if ((R->edge == NODE_NONE) || (map_edges[R->edge].kind != EDGE_NARROW))
    {
        R->before_obs = 1U;             // koridor: şeridi tutar, YR gelirse yol verir; engelin önünde durduğu bilinir (H-69)
        if (s->yield_to[r] != 0U)
        {
            emit(out, QA_YIELD, r, s->yield_to[r], 0U);   // görev verilirken yolda olduğu için çekilemediyse şimdi
        }
        return;
    }

    uint8_t e = R->edge;
    uint8_t ex = map_lane(e, 0U);

    R->from = (R->dir == 0U) ? map_edges[e].a : map_edges[e].b;   // girdiği uca döner
    R->dir = (uint8_t)(1U - R->dir);
    R->before_obs = 0U;
    emit(out, QA_BACKOFF, r, e, 0U);
    replan(s, w, r, PUR_BACKOFF, &ex, 1U, out);
}

/* YR yaklaşma ucuna 5 s ilerleyemedi: görev kuyruğa döner, engel bu YR için 10 s ertelenir. */
void qc_yr_stuck(QcState *s, World *w, uint8_t yr, uint32_t now, QcOut *out)
{
    uint8_t k = (uint8_t)(yr - 6U);
    QcTask *T = &s->task[k];

    if ((T->phase != QT_GO) || (T->rescue != 0U))
    {
        return;                         // kurtarmada YR bekler: vinç noktası boşalınca sürer (görev kuyruğa dönmez)
    }
    s->queue[s->n_queue++] = T->obs;
    s->tabu_obs[k] = T->obs;
    s->tabu_until[k] = now + QC_TABU_MS;
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        if (s->yield_to[r] == yr)
        {
            s->yield_to[r] = 0U;
        }
    }
    T->phase = QT_NONE;
    T->obs = 0U;
    w->robot[yr].n_route = 0U;
    qc_helper_step(s, w, yr, now, out);
}

/* Engel varken 30 s ilerleme yoksa operatöre bir engel önerilir (üzerinde çalışılan önerilmez). 1: STALL. */
int qc_progress(QcState *s, uint32_t now, QcOut *out)
{
    if ((s->n_obs == 0U) || ((uint32_t)(now - s->progress_ms) <= QC_STALL_MS))
    {
        return 0;
    }

    uint8_t pick = 0U;

    for (uint8_t i = 0; (i < s->n_obs) && (pick == 0U); ++i)    // önce YR'lerin ertelediği engel
    {
        for (uint8_t k = 1; k <= 2U; ++k)
        {
            if ((s->tabu_obs[k] == s->obs[i].id) && (now < s->tabu_until[k]))
            {
                pick = s->obs[i].id;
            }
        }
    }
    for (uint8_t i = 0; (i < s->n_queue) && (pick == 0U); ++i)  // sonra hiçbir YR'nin almadığı
    {
        pick = s->queue[i];
    }
    for (uint8_t i = 0; (i < s->n_obs) && (pick == 0U); ++i)    // yoksa üzerinde çalışılmayan herhangi biri
    {
        int worked = 0;

        for (uint8_t k = 1; k <= 2U; ++k)
        {
            worked |= (s->task[k].phase == QT_WORK) && (s->task[k].obs == s->obs[i].id);
        }
        pick = worked ? 0U : s->obs[i].id;
    }
    ++s->stalls;
    s->progress_ms = now;
    emit(out, QA_STALL, 0U, pick, 0U);
    return 1;
}

void qc_note_progress(QcState *s, uint32_t now)
{
    s->progress_ms = now;
}

uint8_t qc_winch_point(const World *w, uint8_t r)
{
    const WRobot *R = &w->robot[r];

    if (R->edge != NODE_NONE)
    {
        const MapEdge *E = &map_edges[R->edge];
        if (E->kind == EDGE_SPUR)
        {
            return NODE_NONE;                   // yuva bağlantısında: yalnız kendi yuvasını kapatır
        }
        uint8_t rear = (R->dir == 0U) ? E->a : E->b;
        if (w->rs[rear] == RS_FREE)
        {
            return rear;                        // YR arkadan çeker
        }
        if (w->rs[R->from] == RS_FREE)
        {
            return R->from;                     // arka dolu: önden çeker
        }
        return rear;                            // ikisi de dolu: arka uç, YR boşalmasını bekler
    }
    uint8_t n = R->from;
    if ((n >= MAP_NODES) || (map_nodes[n].type == NODE_PARK) || (map_nodes[n].type == NODE_BASE))
    {
        return NODE_NONE;
    }
    uint8_t first = NODE_NONE;
    for (uint8_t e = 0; e < MAP_EDGES; ++e)
    {
        const MapEdge *E = &map_edges[e];
        if ((E->kind == EDGE_SPUR) || ((E->a != n) && (E->b != n)))
        {
            continue;
        }
        uint8_t m = (E->a == n) ? E->b : E->a;
        if (first == NODE_NONE)
        {
            first = m;
        }
        if (w->rs[m] == RS_FREE)
        {
            return m;                           // kenar sırasında ilk boş komşu kutu
        }
    }
    return first;
}
