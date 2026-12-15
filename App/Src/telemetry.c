/* Telemetri kodlayıcıları (08_Protokol 4.2.2-4.2.3). Saf: ctrl'un dünyasını yalnız okur. Sayılar büyük uçlu (BE);
   16 bit alanlar 65 535'te, 8 bit alanlar 255'te doyar (sayaç sarması ekranda "küçülme" gibi görünmesin). */
#include "telemetry.h"

#include <string.h>

enum                                    // ekranın dg_states sırası (App/Display/display_gen.c)
{
    ST_PARKED = 0, ST_TO_PICK = 1, ST_TO_DROP = 3, ST_TO_PARK = 5, ST_BASE = 7, ST_TO_SITE = 8, ST_CLEAR = 9,
    ST_INSPECT = 10, ST_TO_RACK = 11, ST_TO_BASE = 13, ST_IDLE = 15, ST_UNKNOWN = 16, ST_SAFETY = 17,
    ST_RESCUE = 20, ST_TOW = 21, ST_CARRIED = 22,                   // kurtarma (K-24): YR gidiyor / çekiyor, taşıyor; robot taşınıyor
    ST_OFF = 23                                                     // operatör çalışmaz yaptı (K-25): parkta ya da parka gidiyor
};

static void put16(uint8_t *p, uint32_t v)
{
    uint16_t x = (v > 0xFFFFU) ? 0xFFFFU : (uint16_t)v;
    p[0] = (uint8_t)(x >> 8);
    p[1] = (uint8_t)x;
}

static void put32(uint8_t *p, uint32_t v)
{
    p[0] = (uint8_t)(v >> 24);
    p[1] = (uint8_t)(v >> 16);
    p[2] = (uint8_t)(v >> 8);
    p[3] = (uint8_t)v;
}

static uint8_t sat8(uint32_t v)
{
    return (v > 255U) ? 255U : (uint8_t)v;
}

/* Ekrandaki durum yazısı: inanç > güvenlik şeridi > YR görevi / taşıyıcının dağıtıcı durumu. */
uint8_t scene_robot_state(const Ctrl *c, uint8_t r)
{
    const WRobot *R = &c->w.robot[r];
    uint8_t rp = qc_rescue_phase(&c->qc, r);

    if ((rp == QT_TOW) || (rp == QT_DROP))
    {
        return ST_CARRIED;                      // YR'nin platformunda (SENSOR'ü susar, inanç UNKNOWN olur)
    }
    if (c->b.rb[r].state != RB_KNOWN)
    {
        return ST_UNKNOWN;
    }
    if (R->safe != 0U)
    {
        return ST_SAFETY;
    }
    if (r >= YR_FIRST)
    {
        const QcTask *T = &c->qc.task[r - YR_FIRST + 1U];
        if (T->rescue != 0U)
        {
            return ((T->phase == QT_TOW) || (T->phase == QT_DROP)) ? ST_TOW : ST_RESCUE;
        }
        if (T->phase == QT_GO)
        {
            return ST_TO_SITE;
        }
        if (T->phase == QT_WORK)
        {
            return (T->kind == OBS_DAMAGE) ? ST_INSPECT : ST_CLEAR;
        }
        if (T->phase == QT_RACK)
        {
            return ST_TO_RACK;
        }
        return ((R->edge == NODE_NONE) && (R->from == R->home)) ? ST_BASE : ST_TO_BASE;
    }
    if ((dispatch_active(&c->d, r) == 0) && ((c->d.rb[r].state == DS_PARKED) || (c->d.rb[r].state == DS_TO_PARK)))
    {
        return ST_OFF;
    }
    switch (c->d.rb[r].state)
    {
        case DS_PARKED:
            return ST_PARKED;
        case DS_TO_PARK:
            return ST_TO_PARK;
        case DS_TO_PICKUP:
            return ST_TO_PICK;
        case DS_TO_DROP:
            return ST_TO_DROP;
        default:
            return ST_IDLE;
    }
}

void scene_r_encode(const Ctrl *c, uint16_t seq, const SceneSeis *q, uint8_t overlay, uint8_t out[SCENE_R_BYTES])
{
    memset(out, 0, SCENE_R_BYTES);
    put16(&out[0], seq);
    out[2] = ctrl_wire_mode(c->mode);
    out[3] = (uint8_t)((q->level & 0x03U) | ((q->shaking != 0U) ? 0x04U : 0U) | ((q->inject != 0U) ? 0x08U : 0U));
    out[4] = q->m10;
    out[5] = (q->level == 0U) ? 0U : ((q->level == 1U) ? 2U : 5U);    // titreşim genliği (px), 0..6
    put16(&out[6], q->seis_seq);
    out[8] = q->seis_val;
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        const WRobot *R = &c->w.robot[r];
        const RobotBelief *B = &c->b.rb[r];
        uint8_t *p = &out[9U + 6U * (r - 1U)];
        uint8_t job = c->d.rb[r].job;

        p[0] = world_pose_res(&c->w, r);
        /* ilerleme: şeritte ve yuvada (park / üs: yuva bağlantısında kavşaktan yuvaya 0..250, PC SENSOR'ü bildirir);
           kutuda 0. Önceden yuvada 0 gidiyordu, LCD park eden robotu bağlantının başına çiziyordu (06.12.2026). */
        uint8_t slot = (uint8_t)((p[0] < MAP_NODES) && ((map_nodes[p[0]].type == NODE_PARK) || (map_nodes[p[0]].type == NODE_BASE)));
        p[1] = ((R->edge != NODE_NONE) || (slot != 0U)) ? ((c->progress[r] > 250U) ? 250U : c->progress[r]) : 0U;
        p[2] = (R->from < MAP_NODES) ? R->from : 0U;
        p[3] = scene_robot_state(c, r);
        p[4] = (job != 0U) ? (uint8_t)c->d.job[job - 1U].id : 0U;
        p[5] = (uint8_t)(((B->flags & 0x01U) ? 0x01U : 0U) | ((c->dl.wait[r].gc != 0U) ? 0x02U : 0U) |
                         ((B->state != RB_KNOWN) ? 0x04U : 0U) | ((B->stopped != 0U) ? 0x08U : 0U) | ((R->safe != 0U) ? 0x10U : 0U) |
                         ((ctrl_present(c, r) == 0) ? 0x20U : 0U) |      // b5: filoda yok (ekran çizmez)
                         (((qc_rescue_phase(&c->qc, r) == QT_TOW) || (qc_rescue_phase(&c->qc, r) == QT_DROP)) ? 0x40U : 0U) |   // b6 taşınıyor
                         (((R->carrier != 0U) && (dispatch_active(&c->d, r) == 0)) ? 0x80U : 0U));   // b7 operatör kapattı (K-25)
    }
    uint8_t n = 0U;
    /* yalnız listedeki engeller (n_obs): silinen engelin eski kaydı dizinin sonunda kalır, kimliğe bakmak yetmez
       (önceden kaldırılmış engel LCD'de görünmeye devam edebiliyordu, H-75) */
    for (uint8_t i = 0; (i < c->qc.n_obs) && (n < 8U); ++i)
    {
        const QcObstacle *o = &c->qc.obs[i];
        if ((o->id == 0U) || (o->e >= 14U))   // engel yalnız koridorda (0..13); ekran başkasını reddeder
        {
            continue;
        }
        uint8_t *p = &out[58U + 3U * n];
        p[0] = o->e;
        p[1] = (uint8_t)(((o->kind == OBS_DAMAGE) ? 0x80U : 0U) | (o->rack & 0x07U));
        p[2] = c->obs_pos[o->e];        // PC'nin bildirdiği yer (OBSTACLE_SEEN c, WORLD_SYNC pos)
        ++n;
    }
    out[57] = n;
    out[82] = overlay;
    /* raf stoğu: 8 - yerdeki malzeme - YR kutularındaki (PC fiziğinin stoğuyla aynı kural, docs/16); YR kutusu sayısı */
    uint8_t stock[4];
    for (uint8_t k = 0; k < 4U; ++k)
    {
        uint8_t miss = 0U;
        for (uint8_t i = 0; i < c->qc.n_obs; ++i)
        {
            miss = (uint8_t)(miss + (((c->qc.obs[i].kind == OBS_ITEM) && (c->qc.obs[i].rack == k)) ? 1U : 0U));
        }
        for (uint8_t y = 1; y <= 2U; ++y)
        {
            for (uint8_t j = 0; j < c->qc.n_bin[y]; ++j)
            {
                miss = (uint8_t)(miss + ((c->qc.bin[y][j] == k) ? 1U : 0U));
            }
        }
        stock[k] = (uint8_t)((miss > 8U) ? 0U : (8U - miss));
    }
    out[83] = (uint8_t)((stock[0] << 4) | stock[1]);
    out[84] = (uint8_t)((stock[2] << 4) | stock[3]);
    out[85] = (uint8_t)((((c->qc.n_bin[1] > 8U) ? 8U : c->qc.n_bin[1]) << 4) | ((c->qc.n_bin[2] > 8U) ? 8U : c->qc.n_bin[2]));
}

uint8_t scene_s_encode(const Ctrl *c, uint16_t seq, uint8_t out[SCENE_S_BYTES])
{
    uint8_t n = 0U;

    put16(&out[0], seq);
    for (uint8_t x = 0; x < MAP_RES; ++x)
    {
        uint8_t rs = c->w.rs[x];
        uint8_t cl = c->w.closed[x];
        if (((rs == RS_FREE) && (cl == 0U)) || (n >= SCENE_S_MAX))
        {
            continue;
        }
        out[3U + 2U * n] = x;
        out[4U + 2U * n] = (uint8_t)((rs & 0x03U) | ((c->w.ro[x] & 0x0FU) << 2) | ((cl != 0U) ? 0x80U : 0U));
        ++n;
    }
    out[2] = n;
    return (uint8_t)(3U + 2U * n);
}

uint8_t panel_encode(const Ctrl *c, uint16_t seq, uint16_t session, uint32_t t_ms, const uint8_t q_level[3],
                     const uint8_t q_cap[3], const uint8_t q_hwm[3], const char *ticker, uint8_t out[PANEL_BYTES])
{
    size_t tl = strlen(ticker);

    if (tl > PANEL_TICKER_MAX)
    {
        tl = PANEL_TICKER_MAX;
    }
    put16(&out[0], seq);
    put16(&out[2], session);
    put32(&out[4], t_ms / 100U);        // 0,1 s
    out[8] = sat8(dispatch_pending(&c->d));
    put16(&out[9], c->d.done);
    put16(&out[11], c->dl.deadlocks);
    memcpy(&out[13], q_level, 3);
    memcpy(&out[16], q_cap, 3);
    memcpy(&out[19], q_hwm, 3);
    out[22] = (uint8_t)tl;
    memcpy(&out[23], ticker, tl);
    return (uint8_t)(23U + tl);
}

uint8_t health_a_encode(const HealthA *h, uint8_t out[HEALTH_A_LEN])
{
    memset(out, 0, HEALTH_A_LEN);
    out[0] = 1U;                        // sayfa A
    out[1] = h->mode;
    out[2] = h->overlay;
    out[3] = h->sup_state;
    put32(&out[4], h->uptime_ms);
    put32(&out[8], h->feeds);
    out[12] = h->m10;
    out[13] = h->imu_state;
    out[14] = h->fps;
    put32(&out[15], h->rx_bytes);
    put16(&out[19], h->crc_err);
    put16(&out[21], h->frame_err);
    put16(&out[23], h->rx_drops);
    put16(&out[25], h->rx_errors);
    put16(&out[27], h->sensor_drop);
    put16(&out[29], h->cmd_full);
    put16(&out[31], h->tx_full);
    put16(&out[33], h->tx_timeouts);
    out[35] = h->jobs_pending;
    put16(&out[36], h->jobs_done);
    put16(&out[38], h->grants);
    put16(&out[40], h->replans);
    put16(&out[42], h->deadlocks);
    put16(&out[44], h->invariant_viol);
    out[46] = h->unknown_robots;
    out[47] = h->obstacles;
    put16(&out[48], h->trace_lost);
    put16(&out[50], h->heap_min);
    out[52] = h->boot_streak;
    out[53] = h->prev_reason;
    out[54] = sat8(h->sync_count);
    out[55] = sat8(h->recoveries);
    out[56] = h->degraded;
    put16(&out[57], h->boot_to_first_feed_ms);
    out[59] = sat8(h->stalls);
    put16(&out[60], h->violations);     // 60..63 eskiden rezerve (08_Protokol 4.2.2'ye işlendi)
    out[62] = sat8(h->safe_entries);
    out[63] = sat8(h->quarantines);
    return HEALTH_A_LEN;
}

uint8_t health_b_encode(const HealthB *h, uint8_t out[HEALTH_B_LEN])
{
    memset(out, 0, HEALTH_B_LEN);
    out[0] = 2U;                        // sayfa B
    for (uint8_t i = 0; i < 6U; ++i)
    {
        put16(&out[1U + 2U * i], h->hwm[i]);
    }
    put16(&out[13], h->rx_stream_max);
    out[15] = h->rx_ts_max;
    out[16] = h->cmd_q_max;
    out[17] = h->sensor_q_max;
    out[18] = h->tx_ctrl_max;
    put32(&out[19], h->frame_to_decision_max);
    put32(&out[23], h->stop_path_max);
    put16(&out[27], h->imu_block_max);
    put16(&out[29], h->display_frame_max);
    put16(&out[31], h->ctrl_turn_max);
    put16(&out[33], h->ls_seal_max);    // şifreli bağlantı (K-27): 16 bit / 8 bit alanlar doyar
    put16(&out[35], h->ls_open_max);
    out[37] = (uint8_t)((h->ls_auth_fail > 255U) ? 255U : h->ls_auth_fail);
    out[38] = (uint8_t)((h->ls_replay > 255U) ? 255U : h->ls_replay);
    out[39] = (uint8_t)((h->ls_plain > 255U) ? 255U : h->ls_plain);
    for (uint8_t i = 0; i < 4U; ++i)
    {
        out[40U + i] = h->q_now[i];
    }
    put16(&out[44], h->diag_q_drop);    // S16, A18: 16 bit doyar
    put16(&out[46], h->trace_lock_to);
    put16(&out[48], h->lat_lock_to);
    put16(&out[50], h->lat_lost);       // H-114, 16 bit doyar
    put16(&out[52], h->lat_rx_lost);
    return HEALTH_B_LEN;
}
