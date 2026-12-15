/* Robot inancı (A-12, A-13). UNKNOWN'a düşen robotun kaynakları UNCERTAIN olur: sahibi kalır (iş robotta kalır),
   planlayıcı başkası için geçmez, reserve_check BUSY der. Dönüşte konum inançla tutarlıysa kaynaklar eski hâline
   döner; değilse karantina. Saf modül. */
#include "belief.h"

#include <string.h>

void belief_init(Belief *b, uint8_t boot_unknown)
{
    memset(b, 0, sizeof(*b));
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        b->rb[r].state = boot_unknown ? (uint8_t)RB_UNKNOWN : (uint8_t)RB_KNOWN;
        b->rb[r].loc_res = RES_NONE;
    }
}

/* Robotun kaynaklarını UNCERTAIN yapar, önceki durumları saklar. */
void belief_mark_uncertain(Belief *b, World *w, uint8_t r)
{
    for (uint8_t x = 0; x < MAP_RES; ++x)
    {
        if ((w->ro[x] == r) && ((w->rs[x] == RS_RESERVED) || (w->rs[x] == RS_OCCUPIED)))
        {
            b->rs_prev[x] = w->rs[x];
            w->rs[x] = RS_UNCERTAIN;
        }
    }
}

/* Dönüş: bulunduğu kaynak ve GRANT'ında kalanlar eski durumuna; diğerlerinden kesintide çıkmıştır (RELEASE'i
   kaybolmuş olabilir): boşaltılır, yoksa bir daha kimse giremezdi. */
static void restore(const Belief *b, World *w, uint8_t r)
{
    const WRobot *R = &w->robot[r];
    uint8_t pose = world_pose_res(w, r);

    for (uint8_t x = 0; x < MAP_RES; ++x)
    {
        if ((w->ro[x] != r) || (w->rs[x] != RS_UNCERTAIN))
        {
            continue;
        }
        int keep = (x == pose);
        for (uint8_t i = 0; (i < R->n_need) && !keep; ++i)
        {
            keep = (R->need[i] == x);
        }
        if (keep)
        {
            w->rs[x] = b->rs_prev[x];
        }
        else
        {
            w->rs[x] = RS_FREE;
            w->ro[x] = 0U;
        }
    }
}

/* SENSOR konumu inançla tutarlı mı: bulunduğu kaynak ya da son GRANT'ının kendisinde kalan bir kaynağı (girmiş,
   ENTER henüz uygulanmamış). */
int belief_consistent(const World *w, uint8_t r, uint8_t loc)
{
    const WRobot *R = &w->robot[r];

    if (loc == world_pose_res(w, r))
    {
        return 1;
    }
    for (uint8_t i = 0; i < R->n_need; ++i)
    {
        if ((R->need[i] == loc) && (w->ro[loc] == r))
        {
            return 1;
        }
    }
    return 0;
}

SensorApply belief_sensor(Belief *b, World *w, const SensorMsg *s, uint32_t now)
{
    if ((s->robot == 0U) || (s->robot > W_ROBOTS) || (s->loc_id >= MAP_RES))
    {
        return SA_BAD_ARG;
    }
    RobotBelief *B = &b->rb[s->robot];

    if ((B->seen != 0U) && ((int16_t)(uint16_t)(s->robot_seq - B->robot_seq) <= 0))
    {
        ++b->sensor_old;
        return SA_OLD;                          // eski SENSOR yenisini geçersizleştiremez
    }
    B->seen = 1U;
    B->robot_seq = s->robot_seq;
    B->last_ms = now;
    B->loc_res = s->loc_id;
    B->grant_gen_seen = s->grant_gen_seen;
    B->stop_gen_seen = s->stop_gen_seen;
    B->flags = s->flags;
    if (B->state == RB_KNOWN)
    {
        return SA_APPLIED;
    }
    if (belief_consistent(w, s->robot, s->loc_id))
    {
        restore(b, w, s->robot);                // UNCERTAIN → eski durum, robot normale döner
        B->state = RB_KNOWN;
        ++b->recovered;
        return SA_RECOVERED;
    }
    if (B->state == RB_UNKNOWN)
    {
        B->state = RB_QUARANTINED;              // kaynaklar UNCERTAIN kalır; dünya denetim senkronuyla düzeltilir
        ++b->quarantines;
        return SA_QUARANTINE;
    }
    return SA_APPLIED;                          // karantinada ve hâlâ çelişkili: senkron bekleniyor
}

uint16_t belief_age_step(Belief *b, World *w, uint32_t now)
{
    uint16_t mask = 0U;

    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        RobotBelief *B = &b->rb[r];

        if ((B->state != RB_KNOWN) || (B->seen == 0U) || ((uint32_t)(now - B->last_ms) <= AGE_UNKNOWN_MS))
        {
            continue;
        }
        B->state = RB_UNKNOWN;
        belief_mark_uncertain(b, w, r);
        ++b->unknown_events;
        mask = (uint16_t)(mask | (1U << r));
    }
    return mask;
}

int belief_can_grant(const Belief *b, uint8_t r)
{
    return (b->rb[r].state == RB_KNOWN) && (b->rb[r].stopped == 0U);
}

void belief_locs(const Belief *b, SensorLoc loc[W_ROBOTS + 1U])
{
    memset(loc, 0, (W_ROBOTS + 1U) * sizeof(SensorLoc));
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        const RobotBelief *B = &b->rb[r];

        loc[r].valid = (uint8_t)((B->seen != 0U) && (B->state == RB_KNOWN) && (B->loc_res < MAP_RES));
        loc[r].res = B->loc_res;
    }
}

uint8_t stop_request(Belief *b, uint8_t target, uint32_t now)
{
    b->stop_counter = (uint8_t)((b->stop_counter == 255U) ? 1U : (b->stop_counter + 1U));
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        if ((target == 0xFFU) || (target == r))
        {
            b->rb[r].stopped = 1U;              // rezervasyonlar bırakılmaz; yeni şerit / kavşak izni yok
            b->rb[r].stop_gen = b->stop_counter;
            b->rb[r].stop_sent_ms = now;        // ilk gönderim çağıranın işi
        }
    }
    return b->stop_counter;
}

void stop_resume(Belief *b, uint8_t target)
{
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        if ((target == 0xFFU) || (target == r))
        {
            b->rb[r].stopped = 0U;              // GRANT akışı kaldığı yerden
        }
    }
}

uint16_t stop_due(Belief *b, uint32_t now)
{
    uint16_t mask = 0U;

    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        RobotBelief *B = &b->rb[r];

        if ((B->stopped != 0U) && (B->seen != 0U) && (B->stop_gen_seen != B->stop_gen) && ((uint32_t)(now - B->stop_sent_ms) >= STOP_RESEND_MS))
        {
            B->stop_sent_ms = now;
            mask = (uint16_t)(mask | (1U << r));
        }
    }
    return mask;
}
