/* Uzlaşma (A-11). Staging canlı dünyadan ayrıdır: yarım kalan senkron hiçbir şeyi değiştirmez. İşler (JOBS kayıtları)
   staging'de kalır, ctrl dağıtıcıya kendisi verir. Saf modül. */
#include "reconcile.h"

#include <string.h>

void reconcile_begin(Staging *st, uint8_t reason, uint8_t sync_id, uint32_t now)
{
    memset(st, 0, sizeof(*st));
    st->active = 1U;
    st->sync_id = sync_id;
    st->reason = reason;
    st->started_ms = now;
}

SyncPart reconcile_part(Staging *st, const uint8_t *p, uint8_t len)
{
    if ((st->active == 0U) || (st->ended != 0U) || (len < 4U) || (p[0] != st->sync_id))
    {
        return SP_BAD_ID;                       // senkron yok ya da eski senkronun parçası
    }
    uint8_t kind = p[3];
    uint8_t n = (uint8_t)(len - 4U);
    const uint8_t *q = &p[4];

    if (kind == 1U)                             // ROBOTS, 9 B
    {
        if ((n % 9U) != 0U)
        {
            return SP_BAD_REC;
        }
        for (uint8_t i = 0; i < n; i = (uint8_t)(i + 9U))
        {
            if (st->n_r >= SYNC_ROBOT_MAX)
            {
                return SP_FULL;
            }
            SyncRobot *r = &st->r[st->n_r++];
            r->robot = q[i];
            r->loc_kind = q[i + 1U];
            r->loc_id = q[i + 2U];
            r->progress = q[i + 3U];
            r->toward = q[i + 4U];
            r->state = q[i + 5U];
            r->job_id = (uint16_t)((q[i + 6U] << 8) | q[i + 7U]);
            r->loaded = q[i + 8U];
        }
        return SP_STORED;
    }
    if (kind == 2U)                             // OBSTACLES, 5 B
    {
        if ((n % 5U) != 0U)
        {
            return SP_BAD_REC;
        }
        for (uint8_t i = 0; i < n; i = (uint8_t)(i + 5U))
        {
            if (st->n_o >= SYNC_OBS_MAX)
            {
                return SP_FULL;
            }
            SyncObs *o = &st->o[st->n_o++];
            o->obs_id = q[i];
            o->edge = q[i + 1U];
            o->kind = q[i + 2U];
            o->rack = q[i + 3U];
            o->pos = q[i + 4U];
        }
        return SP_STORED;
    }
    if (kind == 3U)                             // JOBS, 6 B
    {
        if ((n % 6U) != 0U)
        {
            return SP_BAD_REC;
        }
        for (uint8_t i = 0; i < n; i = (uint8_t)(i + 6U))
        {
            if (st->n_j >= SYNC_JOB_MAX)
            {
                return SP_FULL;
            }
            SyncJob *j = &st->j[st->n_j++];
            j->job_id = (uint16_t)((q[i] << 8) | q[i + 1U]);
            j->pickup = q[i + 2U];
            j->drop = q[i + 3U];
            j->prio = q[i + 4U];
            j->state = q[i + 5U];
        }
        return SP_STORED;
    }
    if ((kind == 4U) && (n == 3U))              // END: toplamlar staging ile tutmalı
    {
        if ((q[0] != st->n_r) || (q[1] != st->n_o) || (q[2] != st->n_j))
        {
            return SP_END_MISMATCH;             // parça kaybolmuş: yeni sync_id ile baştan
        }
        st->ended = 1U;
        return SP_END_OK;
    }
    return SP_BAD_REC;
}

int reconcile_expired(const Staging *st, uint32_t now)
{
    return (st->active != 0U) && (st->ended == 0U) && ((uint32_t)(now - st->started_ms) > SYNC_BUDGET_MS);
}

/* Kayıttaki konum geçerli mi; geçerliyse robotun pozunu (kenar, yön, karar düğümü) hesaplar. */
static int pose_of(const SyncRobot *s, uint8_t *edge, uint8_t *dir, uint8_t *from, uint8_t *safe)
{
    if (s->loc_id >= MAP_RES)
    {
        return 0;
    }
    if (s->loc_kind == 0U)
    {
        if (s->loc_id >= MAP_NODES)
        {
            return 0;
        }
        *edge = NODE_NONE;
        *dir = 0U;
        *from = s->loc_id;
        *safe = 0U;
        return 1;
    }
    if (s->loc_id < MAP_NODES)
    {
        return 0;
    }
    uint8_t e = (uint8_t)((s->loc_id - MAP_NODES) / 3U);
    uint8_t k = (uint8_t)((s->loc_id - MAP_NODES) % 3U);

    if ((e >= MAP_EDGES) || (map_edges[e].kind == EDGE_SPUR) || ((s->toward != map_edges[e].a) && (s->toward != map_edges[e].b)))
    {
        return 0;
    }
    uint8_t d = (uint8_t)((s->toward == map_edges[e].b) ? 0U : 1U);
    if (s->loc_kind == 1U)
    {
        if ((k == 2U) || (map_lane(e, d) != s->loc_id))
        {
            return 0;                           // güvenlik şeridi değil; yön şeritle tutmalı
        }
        *safe = 0U;
    }
    else if (s->loc_kind == 2U)
    {
        if ((k != 2U) || (map_edges[e].kind != EDGE_CORR))
        {
            return 0;
        }
        *safe = 1U;
    }
    else
    {
        return 0;
    }
    *edge = e;
    *dir = d;
    *from = s->toward;
    return 1;
}

static void place(World *w, uint8_t r, uint8_t edge, uint8_t dir, uint8_t from, uint8_t safe)
{
    WRobot *R = &w->robot[r];

    R->edge = edge;
    R->dir = dir;
    R->from = from;
    R->safe = safe;
}

static void quarantine(Belief *b, RecOut *out, uint8_t r)
{
    b->rb[r].state = RB_QUARANTINED;
    out->quarantined = (uint16_t)(out->quarantined | (1U << r));
    ++b->quarantines;
}

uint8_t reconcile_apply(Staging *st, World *w, Belief *b, uint8_t audit, RecOut *out)
{
    memset(out, 0, sizeof(*out));
    if (audit == 0U)
    {
        /* tam senkron: inanç staging'den yeniden kurulur; deprem kapatması (closed) korunur */
        memset(w->rs, 0, sizeof(w->rs));
        memset(w->ro, 0, sizeof(w->ro));
        memset(w->edge_obs, 0, sizeof(w->edge_obs));
        for (uint8_t r = 1; r <= W_ROBOTS; ++r)
        {
            WRobot *R = &w->robot[r];

            R->grant_gen = 0U;                  // önceki oturumun GRANT'ları geçersiz
            R->n_need = 0U;
            R->n_route = 0U;
            R->goal = NODE_NONE;
            R->ev_seen = 0U;
            b->rb[r].state = RB_UNKNOWN;        // staging'de yoksa bilinmiyor
            b->rb[r].stopped = 0U;
            /* SENSOR sırası senkrondan sonra yeniden başlar: yeni bağlanan PC robot_seq'i 0'dan sayar; eski oturumun
               büyük sırası kalsaydı bütün SENSOR'ler "eski" sayılır, robotlar UNKNOWN'a düşerdi (H-76) */
            b->rb[r].seen = 0U;
        }
    }
    for (uint8_t i = 0; i < st->n_o; ++i)
    {
        const SyncObs *o = &st->o[i];

        if ((o->edge >= MAP_EDGES) || (map_edges[o->edge].kind == EDGE_SPUR) || (o->obs_id == 0U))
        {
            ++out->conflicts;
            continue;
        }
        if (w->edge_obs[o->edge] != 0U)
        {
            if (audit == 0U)
            {
                ++out->conflicts;               // bir yolda en çok bir engel
            }
            continue;                           // denetimde zaten biliniyor
        }
        w->edge_obs[o->edge] = o->obs_id;
        out->obs_new[out->n_obs_new++] = *o;
    }
    uint8_t bad = 0U;
    uint16_t seen = 0U;
    for (uint8_t i = 0; i < st->n_r; ++i)
    {
        const SyncRobot *s = &st->r[i];
        uint8_t edge;
        uint8_t dir;
        uint8_t from;
        uint8_t safe;

        if ((s->robot == 0U) || (s->robot > W_ROBOTS) || ((seen & (1U << s->robot)) != 0U) || !pose_of(s, &edge, &dir, &from, &safe))
        {
            ++out->conflicts;
            if ((s->robot >= 1U) && (s->robot <= W_ROBOTS))
            {
                quarantine(b, out, s->robot);
            }
            continue;
        }
        uint8_t r = s->robot;
        uint8_t x = s->loc_id;

        seen = (uint16_t)(seen | (1U << r));    // aynı robot iki kez: ikincisi çelişki

        if (audit != 0U)
        {
            if (belief_consistent(w, r, x))
            {
                continue;                       // tutarlı: olduğu gibi kalır
            }
            ++bad;
            ++out->inconsistent;
            belief_mark_uncertain(b, w, r);
            quarantine(b, out, r);
            if ((w->rs[x] == RS_FREE) || (w->ro[x] == r))
            {
                w->rs[x] = RS_OCCUPIED;
                w->ro[x] = r;
                place(w, r, edge, dir, from, safe);
                w->robot[r].n_need = 0U;        // eski GRANT başka yer içindi: ctrl yeniden planlar
            }
            else
            {
                ++out->violations;              // başkasının kaynağında: ctrl SAFE
            }
            continue;
        }
        if (w->rs[x] != RS_FREE)
        {
            uint8_t other = w->ro[x];           // aynı kaynakta iki robot: ikisi de karantina, kaynak belirsiz
            ++out->conflicts;
            w->rs[x] = RS_UNCERTAIN;
            quarantine(b, out, r);
            if ((other >= 1U) && (other <= W_ROBOTS))
            {
                quarantine(b, out, other);
            }
            place(w, r, edge, dir, from, safe);
            continue;
        }
        w->rs[x] = RS_OCCUPIED;
        w->ro[x] = r;
        place(w, r, edge, dir, from, safe);
        b->rb[r].state = RB_KNOWN;
    }
    st->active = 0U;
    return (audit != 0U) ? bad : out->conflicts;
}
