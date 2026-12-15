/* ctrl_task'ın saf çekirdeği (A-05). Bütün dünya durumunun tek yazarı: komutlar, SENSOR'ler, deprem olayları ve 10 ms
   tik buradan geçer. Çıkış mesajı emit ile kuyruğa verilir; GRANT'ta kaynaklar ancak mesaj kuyruğa girince ayrılır
   (A-06). Saf modül: RTOS ve HAL çağırmaz; kartta ctrl_task, host'ta SIL testi çağırır. */
#include "ctrl_core.h"
#include "app_config.h"

#include "planner.h"
#include "reserve.h"

#include <string.h>

/* ---------- çıkış ---------- */
static int send(Ctrl *c, uint8_t type, const uint8_t *p, uint8_t len)
{
    OutMsg m;

    m.type = type;
    m.len = len;
    memcpy(m.p, p, len);
    if (c->emit(c->emit_ctx, &m) == 0)
    {
        ++c->s.tx_full;                         // kuyruk dolu: mesaj gitmedi (çağıran buna göre davranır)
        return 0;
    }
    return 1;
}

static void trace(Ctrl *c, uint32_t now, uint16_t seq, uint8_t event, uint8_t robot, uint8_t res, uint8_t result, uint32_t arg)
{
    trace_put(&c->tr, now, seq, TA_CTRL, event, robot, res, result, arg);
}

static void reply_ack(Ctrl *c, const Cmd *cmd, uint8_t result, uint16_t info)
{
    uint8_t p[6];

    (void)proto_ack(p, cmd->seq, cmd->type, result, info);
    (void)send(c, B2P_ACK, p, 6U);
    ++c->s.acks;
}

static void reply_nack(Ctrl *c, const Cmd *cmd, uint8_t reason, uint32_t now)
{
    uint8_t p[4];

    (void)proto_nack(p, cmd->seq, cmd->type, reason);
    (void)send(c, B2P_NACK, p, 4U);
    ++c->s.nacks;
    trace(c, now, cmd->seq, TE_NACK, 0, cmd->type, reason, 0);
}

/* Yeni komutun cevabı: gönderilir ve tekrar algılama halkasına yazılır (tekrarı aynı cevabı alır). */
static void answer(Ctrl *c, const Cmd *cmd, uint8_t nack, uint8_t code, uint16_t info, uint32_t now)
{
    if (nack != 0U)
    {
        reply_nack(c, cmd, code, now);
    }
    else
    {
        reply_ack(c, cmd, code, info);
    }
    dedup_store(&c->dd, cmd->seq, cmd->type, cmd->fp, nack, code, info);
}

void ctrl_send_route(Ctrl *c, uint8_t r, uint8_t purpose, uint16_t ref)
{
    const WRobot *R = &c->w.robot[r];
    uint8_t p[6U + ROUTE_MAX];
    uint8_t n = 0U;

    c->route_gen[r] = (uint8_t)(c->route_gen[r] + 1U);
    p[0] = r;
    p[1] = c->route_gen[r];
    p[2] = purpose;
    p[3] = (uint8_t)(ref >> 8);
    p[4] = (uint8_t)ref;
    p[6U + n++] = R->from;                      // ilk düğüm karar düğümü (BACKOFF'ta geldiği uç)
    for (uint8_t i = 0; (i < R->n_route) && (n < ROUTE_MAX); ++i)
    {
        p[6U + n++] = R->route[i];
    }
    p[5] = n;
    if (send(c, B2P_ROUTE, p, (uint8_t)(6U + n)))
    {
        ++c->s.routes;
    }
}

static void send_stop(Ctrl *c, uint8_t target, uint8_t gen, uint8_t reason)
{
    const uint8_t p[3] = { target, gen, reason };

    (void)send(c, B2P_STOP, p, 3U);
}

static void set_mode(Ctrl *c, uint8_t mode, uint32_t now)
{
    if (c->mode != mode)
    {
        c->mode = mode;
        trace(c, now, 0, TE_MODE, 0, 0, mode, 0);
        if (mode == MODE_READY)
        {
            /* READY'ye dönüş (SAFE ya da senkron sonrası): geçerli hız sınırı SAFE dışı nedenle yeniden gönderilir. PC bunu
               "SAFE kaynaklı STOP'lar kalktı" diye okur; şerit ortasında duran robot yeni GRANT beklemeden sürer
               (08_Protokol 4.2 ROUTE notu kural 4, PC-K5 / SIL-07). */
            const uint8_t p[2] = { c->qc.speed_pct, c->qc.level };
            (void)send(c, B2P_SPEED, p, 2U);
        }
    }
}

/* SAFE: yeni GRANT yok, bütün robotlar STOP (gen ile, görülene kadar tekrar). */
static void go_safe(Ctrl *c, uint8_t reason, uint32_t now)
{
    if (c->mode == MODE_SAFE)
    {
        return;
    }
    set_mode(c, MODE_SAFE, now);
    ++c->s.safe_entries;
    uint8_t gen = stop_request(&c->b, 0xFFU, now);
    send_stop(c, 0xFFU, gen, 3U);               // reason 3 SAFE
    trace(c, now, 0, TE_SAFE, 0, 0, reason, 0);
}

/* SYNC_REQ: tam senkronda mod SYNC; denetimde (deprem, VALIDATE_FAIL) mod değişmez. */
static void sync_request(Ctrl *c, uint8_t reason, uint32_t now)
{
    /* Denetim yalnız READY'de başlar. SYNC'te ya da SAFE'te istenen denetim süren tam senkronun yerine geçiyordu; END'i
       READY'ye geçirmediği için kart SYNC'te kilitli kalıyordu (M3, 13.12.2026, SIL-24). Tam senkron dünyayı PC'den zaten
       yeniden kurar, denetimin işini görür; SAFE'ten çıkış da hep tam senkronla. İzde sync_id 0: istenmedi. */
    if (((reason == SR_QUAKE) || (reason == SR_VALIDATE_FAIL)) && (c->mode != MODE_READY))
    {
        /* READY'de başlamış denetim yarım kaldıysa (kart SAFE'e düştü) kapanır: yoksa süresi dolunca ctrl_tick her 10 ms'de
           yeniden isterdi (zaman aşımı ve iz kaydı yağmuru). Geç gelen parçası SP_BAD_ID alır; SAFE'ten çıkış tam senkronla. */
        if ((c->st.active != 0U) && ((c->st.reason == SR_QUAKE) || (c->st.reason == SR_VALIDATE_FAIL)))
        {
            c->st.active = 0U;
        }
        ++c->s.audit_skipped;
        trace(c, now, 0, TE_SYNC_REQ, 0, 0, reason, 0);
        return;
    }
    c->sync_id = (uint8_t)((c->sync_id == 255U) ? 1U : (c->sync_id + 1U));
    reconcile_begin(&c->st, reason, c->sync_id, now);
    if ((reason != SR_QUAKE) && (reason != SR_VALIDATE_FAIL))
    {
        set_mode(c, MODE_SYNC, now);
    }
    const uint8_t p[2] = { reason, c->sync_id };
    (void)send(c, B2P_SYNC_REQ, p, 2U);
    ++c->s.syncs;
    trace(c, now, 0, TE_SYNC_REQ, 0, 0, reason, c->sync_id);
}

/* SAFE + STOP ALL, ardından dünya PC'den tam senkronla yeniden öğrenilir; senkron bitince READY (H-102).
   Kural dışı giriş, değişmez ihlali ve denetim senkronunda ihlal bu yolu kullanır. Önceden yalnız SAFE'e geçiliyordu:
   bağlantı politikası yalnız READY'de çalıştığı için SAFE'ten çıkış yoktu, robotlar kart resetlenene kadar dururdu. */
static void safe_resync(Ctrl *c, uint8_t safe_reason, uint8_t sync_reason, uint32_t now)
{
    go_safe(c, safe_reason, now);
    stop_resume(&c->b, 0xFFU);                  // senkron bitince GRANT akabilsin (LA_SYNC ve ctrl_recover ile aynı)
    sync_request(c, sync_reason, now);
}

/* GRANT: kaynaklar ancak mesaj kuyruğa girince ayrılır (A-06). Yalnız READY'de: SAFE'te pull_over, deprem YIELD'i ve kurtarma
   yolları GRANT üretebiliyordu; PC GRANT'la STOP'u kaldırır, robot kart SAFE'teyken yürürdü (13.12.2026). Dönüş 0: sonra
   yeniden (TX dolu gibi). */
static int grant(Ctrl *c, uint8_t r, const uint8_t *need, uint8_t n, uint32_t now)
{
    if (c->mode != MODE_READY)
    {
        ++c->s.grant_blocked;
        return 0;
    }
    WRobot *R = &c->w.robot[r];
    uint8_t p[3U + NEED_MAX];
    uint8_t gen = (uint8_t)((R->grant_gen == 255U) ? 1U : (R->grant_gen + 1U));

    p[0] = r;
    p[1] = gen;
    p[2] = n;
    memcpy(&p[3], need, n);
    if (!send(c, B2P_GRANT, p, (uint8_t)(3U + n)))
    {
        return 0;                               // TX dolu: rezervasyon yapılmadı, sonraki tikte yeniden
    }
    reserve_commit(&c->w, r, need, n);          // grant_gen burada gen olur
    c->grant_sent_ms[r] = now;
    c->grant_resends[r] = 0U;
    ++c->s.grants;
    trace(c, now, 0, TE_GRANT, r, need[0], n, gen);
    return 1;
}

static void resend_grant(Ctrl *c, uint8_t r, uint32_t now)
{
    const WRobot *R = &c->w.robot[r];
    uint8_t p[3U + NEED_MAX];

    p[0] = r;
    p[1] = R->grant_gen;
    p[2] = R->n_need;
    memcpy(&p[3], R->need, R->n_need);
    if (send(c, B2P_GRANT, p, (uint8_t)(3U + R->n_need)))
    {
        c->grant_sent_ms[r] = now;
        ++c->grant_resends[r];
        ++c->s.grant_resends;
        if (c->grant_resends[r] == GRANT_RESEND_MAX)
        {
            ++c->s.grant_resend_exhausted;      // rezervasyon korunur: robot almış olabilir
        }
        trace(c, now, 0, TE_GRANT_RESEND, r, R->need[0], R->n_need, R->grant_gen);
    }
}

/* STOP kalkınca (RESUME, SAFE'ten senkronsuz çıkış): STOP'tan önce verilmiş ama henüz girilmemiş kaynaklar aynı kuşakla
   yeniden gönderilir. PC STOP'ta robotu yeni GRANT gelene kadar tutar; kart ise ayrılmış kaynak kullanılmayı beklediği için
   yeni GRANT hesaplamaz: gönderilmezse robot ve arkasındakiler sonsuza dek bekler (PC-K5, 06.12.2026). */
static void resume_grants(Ctrl *c, uint8_t target, uint32_t now)
{
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        const WRobot *R = &c->w.robot[r];
        uint8_t p[3U + NEED_MAX];
        uint8_t n = 0U;

        if (((target != 0xFFU) && (target != r)) || !belief_can_grant(&c->b, r))
        {
            continue;
        }
        for (uint8_t i = 0; i < R->n_need; ++i)
        {
            uint8_t x = R->need[i];
            if ((c->w.rs[x] == RS_RESERVED) && (c->w.ro[x] == r))
            {
                p[3U + n++] = x;                // giriş sırası korunur
            }
        }
        if (n == 0U)
        {
            continue;
        }
        p[0] = r;
        p[1] = R->grant_gen;
        p[2] = n;
        if (send(c, B2P_GRANT, p, (uint8_t)(3U + n)))
        {
            c->grant_sent_ms[r] = now;
            trace(c, now, 0, TE_GRANT_RESEND, r, p[3], n, R->grant_gen);
        }
    }
}

/* Güvenlik şeridine çekilme: {güvenlik şeridi} GRANT'ı. */
/* Robotun son GRANT'ında girilmemiş kaynak var mı (grant_pass'taki "pending" denetimi). */
static int grant_pending(const World *w, uint8_t r)
{
    const WRobot *R = &w->robot[r];

    for (uint8_t i = 0; i < R->n_need; ++i)
    {
        if ((w->ro[R->need[i]] == r) && (w->rs[R->need[i]] == RS_RESERVED))
        {
            return 1;
        }
    }
    return 0;
}

/* Güvenlik şeridine çekme: izin + {güvenlik şeridi} GRANT'ı. Girilmemiş GRANT'ı olan robot onu kullanıyor olabilir
   (hat gecikmesinde PC eski GRANT'la ilerler): yeni GRANT verilmez; yalnız engelin önünde duran robotun (BLOCKED_AHEAD)
   ulaşamayacağı kaynaklar önce bırakılır (A-06 kuralı, H-69). */
static void pull_over(Ctrl *c, uint8_t r, int yield_yr, uint32_t now)
{
    if (!reserve_safety_ok(&c->w, r, yield_yr))
    {
        return;
    }
    if (grant_pending(&c->w, r))
    {
        if (c->w.robot[r].before_obs == 0U)
        {
            return;                             // kilitlenme çözücü 500 ms sonra yeniden dener
        }
        (void)reserve_drop_unentered(&c->w, r);
    }
    uint8_t x = map_safe(c->w.robot[r].edge);
    if (grant(c, r, &x, 1U, now))
    {
        trace(c, now, 0, TE_PULL_OVER, r, x, (uint8_t)yield_yr, 0);
    }
}

/* ---------- modül çıktılarını mesaja çevirme ---------- */
static void do_disp(Ctrl *c, const DispOut *o, uint32_t now)
{
    for (uint8_t i = 0; i < o->n; ++i)
    {
        const DispAct *a = &o->act[i];

        if ((a->kind == DA_ROUTE) && (a->b != 0U))
        {
            ctrl_send_route(c, a->robot, a->a, a->job);
        }
        else if (a->kind == DA_PULL_OVER)
        {
            pull_over(c, a->robot, 0, now);
        }
        else if (a->kind == DA_DONE)
        {
            trace(c, now, 0, TE_JOB_DONE, a->robot, 0, 0, a->job);
            qc_note_progress(&c->qc, now);
        }
        else if (a->kind == DA_REQUEUE)
        {
            trace(c, now, 0, TE_REPLAN, a->robot, 0, 1, a->job);
        }
        else if (a->kind == DA_HANDOVER)
        {
            trace(c, now, 0, TE_HANDOVER, a->robot, a->a, 0, a->job);   // A6: yeni alma noktası park kavşağı
        }
    }
}

static void do_qc(Ctrl *c, const QcOut *o, uint32_t now)
{
    for (uint8_t i = 0; i < o->n; ++i)
    {
        const QcAct *a = &o->act[i];

        if (a->kind == QA_SPEED)
        {
            /* Yalnız READY'de gönderilir: PC SAFE dışı nedenli SPEED'i "kart READY'ye döndü" okur, SAFE STOP'larını kaldırır
               (08_Protokol kural 4). SAFE / SYNC'te deprem seviyesi QcState'te güncellenir; READY'ye geçişte set_mode güncel
               hızı gönderir (13.12.2026). İz her durumda yazılır. */
            if (c->mode == MODE_READY)
            {
                const uint8_t p[2] = { a->a, a->b };
                (void)send(c, B2P_SPEED, p, 2U);
            }
            trace(c, now, 0, TE_SPEED, 0, 0, a->b, a->a);
        }
        else if (a->kind == QA_ROUTE)
        {
            /* Yolsuz karar da gider (yalnız [karar düğümü]): BACKOFF'ta yön değişti, PC de çevirmeli (H-70); DETOUR'da robot
               kavşağa girmez, PC ayrılmış ama girilmemiş kaynakları RELEASE eder, başkalarını tutmaz (H-72). */
            uint16_t ref = 0U;
            if ((a->a == PUR_RESCUE) && (a->robot >= YR_FIRST))
            {
                ref = c->qc.task[a->robot - YR_FIRST + 1U].rescue;   // kurtarılan robot: PC vinci / taşımayı ona uygular
            }
            ctrl_send_route(c, a->robot, a->a, ref);
        }
        else if (a->kind == QA_RESCUE)
        {
            trace(c, now, 0, TE_DEADLOCK, a->robot, a->b, 0xFFU, a->a);   // arg 0xFF: kurtarma; res vinç noktası, arg kurtarılan
        }
        else if (a->kind == QA_YIELD)
        {
            pull_over(c, a->robot, 1, now);     // görevli YR'ye yol: servis koridorunda da
        }
        else if (a->kind == QA_SYNC_REQ)
        {
            sync_request(c, SR_QUAKE, now);     // denetim senkronu: robotlar durmaz
        }
        else if (a->kind == QA_STALL)
        {
            trace(c, now, 0, TE_STALL, 0, 0, 0, a->a);
        }
    }
}

static void do_dl(Ctrl *c, const DlOut *o, const DlInfo *info, uint32_t now)
{
    for (uint8_t i = 0; i < o->n; ++i)
    {
        const DlAct *a = &o->act[i];

        if (a->kind == DLA_CYCLE)
        {
            trace(c, now, 0, TE_DEADLOCK, a->robot, 0, a->a, 0);
        }
        else if ((a->kind == DLA_BACKOFF) && (a->b != 0U))
        {
            ctrl_send_route(c, a->robot, PUR_BACKOFF, 0);
            trace(c, now, 0, TE_BACKOFF, a->robot, a->a, 1, 0);
        }
        else if (a->kind == DLA_DETOUR)
        {
            ctrl_send_route(c, a->robot, PUR_DETOUR, 0);
        }
        else if (a->kind == DLA_PULL_OVER)
        {
            pull_over(c, a->robot, 0, now);
        }
        else if (a->kind == DLA_YIELD)
        {
            pull_over(c, a->robot, info[a->a].yr_task, now);
        }
        else if (a->kind == DLA_RESCUE)
        {
            QcOut qo;
            memset(&qo, 0, sizeof(qo));
            (void)qc_rescue_request(&c->qc, &c->w, a->robot, a->b, now, &qo);   // K-24: kilitlenme 10 s çözülmedi
            do_qc(c, &qo, now);
        }
    }
}

static void dl_info(const Ctrl *c, DlInfo info[W_ROBOTS + 1U])
{
    memset(info, 0, (W_ROBOTS + 1U) * sizeof(DlInfo));
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        const DRobot *B = &c->d.rb[r];

        if (B->job != 0U)
        {
            const Job *J = &c->d.job[B->job - 1U];
            info[r].loaded = (uint8_t)(J->state == JOB_LOADED);
            info[r].prio = J->prio;
        }
        if ((r >= YR_FIRST) && (c->qc.task[r - YR_FIRST + 1U].phase != QT_NONE))
        {
            info[r].yr_task = 1U;
        }
        info[r].rescue = (uint8_t)(qc_rescue_phase(&c->qc, r) != QT_NONE);
    }
}

/* ---------- giriş ---------- */
int ctrl_present(const Ctrl *c, uint8_t r)
{
    return (r >= 1U) && (r <= W_ROBOTS) && ((c->absent & (1U << r)) == 0U);
}

/* Filoda olmayan robotları dünyadan çıkarır (açılışta ve tam senkrondan sonra: PC yanlışlıkla bildirse de kaynak
   tutmazlar). */
static void apply_fleet(Ctrl *c)
{
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        if (ctrl_present(c, r) == 0)
        {
            world_set_absent(&c->w, r);
        }
    }
}

void ctrl_init(Ctrl *c, uint16_t session, uint8_t prevent, CtrlEmit emit, void *ctx, uint32_t now)
{
    memset(c, 0, sizeof(*c));
    c->session = session;
    c->prevent = prevent;
    c->emit = emit;
    c->emit_ctx = ctx;
    world_init(&c->w);
    for (uint8_t r = (uint8_t)(APP_CARRIERS + 1U); r < YR_FIRST; ++r)
    {
        c->absent = (uint16_t)(c->absent | (1U << r));      // 4 taşıyıcılı filoda R5, R6 yok
    }
    apply_fleet(c);                             // dispatch_init'ten önce: yoksa onları parkta PARKED sayar
    belief_init(&c->b, 1U);                     // açılışta robotlar bilinmiyor: senkrona kadar izin yok
    dispatch_init(&c->d, &c->w);
    deadlock_init(&c->dl, prevent);
    qc_init(&c->qc);
    dedup_init(&c->dd);
    link_policy_init(&c->lp);
    trace_init(&c->tr);
    memset(c->obs_pos, 128, sizeof(c->obs_pos));   // yeri bilinmeyen engel yolun ortasında çizilir
    c->mode = MODE_BOOT;
    c->last_rx_ms = now;
    c->next_slow = now + CTRL_SLOW_MS;
    trace(c, now, 0, TE_BOOT, 0, 0, 0, session);
}

void ctrl_on_hello(Ctrl *c, const Cmd *cmd, uint32_t now)
{
    uint8_t p[28];

    memset(p, 0, sizeof(p));
    memcpy(p, "akilli-depo", 11);
    p[12] = 0;                                  // fw_ver 0.2.0 (ürün çekirdeği)
    p[13] = 2;
    p[14] = 0;
    p[15] = 0x46U;                              // board 'F'
    p[16] = (uint8_t)(APP_UART_BAUD >> 24);     // baud, büyük uçlu (varsayılan 1 000 000 = 0x000F4240)
    p[17] = (uint8_t)(APP_UART_BAUD >> 16);
    p[18] = (uint8_t)(APP_UART_BAUD >> 8);
    p[19] = (uint8_t)APP_UART_BAUD;
    p[20] = 0x03U;                              // tick_hz 1000
    p[21] = 0xE8U;
    p[22] = 2U;                                 // map_ver
    p[23] = ctrl_wire_mode(c->mode);
    memcpy(&p[24], c->boot, sizeof(c->boot));   // reset_flags, prev_reason, boot_streak, flags
    (void)send(c, B2P_HELLO_RSP, p, 28U);
    c->last_rx_ms = now;
    trace(c, now, cmd->seq, TE_HELLO, 0, 0, c->mode, 0);
    if (c->mode == MODE_BOOT)
    {
        sync_request(c, SR_BOOT, now);          // açılış: dünya PC'den öğrenilir
    }
    /* READY'de HELLO yalnız anahtar yenilemedir (K-27), dünyaya dokunmaz: test sürücüsü 200 ms'de bir HELLO gönderir.
       Yeni sayfa tıklamayla bağlanır, PC 500 ms'den uzun susar ve bağlantı politikası tam senkron ister (H-102). */
}

/* Rota robotun karar düğümünden başlamıyor mu: ROUTE gönderildikten sonra robot ondan önce verilmiş bir GRANT'la başka
   bir kaynağa girmiş (hat gecikmesi; ör. park yuvasına girerken yeni iş rotası). */
static int route_stale(const WRobot *R)
{
    return (R->n_route > 0U) && (map_edge_between(R->from, R->route[0]) < 0);
}

/* Aynı hedefe robotun bugünkü yerinden yeniden plan ve ROUTE (DETOUR). Yol yoksa rota boşalır: A-09 yolsuz kuralı sürer. */
static void replan(Ctrl *c, uint8_t r, uint32_t now)
{
    WRobot *R = &c->w.robot[r];
    Route rt;

    if ((R->goal != NODE_NONE) && planner_route(&c->w, r, R->from, R->goal, NULL, 0U, &rt))
    {
        R->n_route = (uint8_t)(rt.n - 1U);
        memcpy(R->route, &rt.node[1], R->n_route);
    }
    else
    {
        R->n_route = 0U;
    }
    trace(c, now, 0, TE_REPLAN, r, R->from, R->n_route, R->goal);
    ctrl_send_route(c, r, PUR_DETOUR, 0U);
}

/* WORLD_SYNC parçası; END'de uygula. */
static void on_sync(Ctrl *c, const Cmd *cmd, uint32_t now)
{
    SyncPart r = reconcile_part(&c->st, cmd->p, cmd->len);

    if (r == SP_STORED)
    {
        answer(c, cmd, 0, ACK_STORED, 0, now);
        return;
    }
    if (r == SP_BAD_ID)
    {
        answer(c, cmd, 1, NACK_BAD_STATE, 0, now);
        return;
    }
    if ((r == SP_BAD_REC) || (r == SP_FULL))
    {
        answer(c, cmd, 1, NACK_BAD_ARG, 0, now);
        return;
    }
    if (r == SP_END_MISMATCH)
    {
        answer(c, cmd, 1, NACK_BAD_ARG, 0, now);
        sync_request(c, c->st.reason, now);     // parça kaybı: yeni sync_id ile baştan
        return;
    }
    uint8_t audit = (uint8_t)((c->st.reason == SR_QUAKE) || (c->st.reason == SR_VALIDATE_FAIL));
    RecOut ro;
    DispOut dout;
    uint8_t bad = reconcile_apply(&c->st, &c->w, &c->b, audit, &ro);
    apply_fleet(c);                             // filoda olmayan robotun kaydı gelse de kaynak tutmaz

    memset(&dout, 0, sizeof(dout));
    if (audit == 0U)
    {
        dispatch_resync(&c->d, &c->w, now, &dout);
        for (uint8_t i = 0; i < c->st.n_j; ++i)
        {
            const SyncJob *j = &c->st.j[i];
            uint8_t holder = 0U;

            for (uint8_t k = 0; k < c->st.n_r; ++k)
            {
                if ((c->st.r[k].loaded != 0U) && (c->st.r[k].job_id == j->job_id))
                {
                    holder = c->st.r[k].robot;
                }
            }
            if ((j->state == 1U) && (holder != 0U))
            {
                (void)dispatch_adopt(&c->d, &c->w, j->job_id, j->pickup, j->drop, j->prio, holder, now, &dout);
            }
            else
            {
                (void)dispatch_add(&c->d, j->job_id, j->pickup, j->drop, j->prio, now);
            }
        }
        set_mode(c, MODE_READY, now);
    }
    for (uint8_t i = 0; i < ro.n_obs_new; ++i)
    {
        QcOut qo;
        memset(&qo, 0, sizeof(qo));
        c->obs_pos[ro.obs_new[i].edge] = ro.obs_new[i].pos;
        (void)qc_obstacle_seen(&c->qc, &c->w, ro.obs_new[i].edge, ro.obs_new[i].kind, ro.obs_new[i].rack, now, &qo);
        do_qc(c, &qo, now);
    }
    if (ro.violations != 0U)
    {
        safe_resync(c, 2U, SR_RECOVERY, now);   // denetimde başkasının kaynağında robot: tam senkron dünyayı PC'den kurar
    }
    answer(c, cmd, 0, ACK_APPLIED, bad, now);
    trace(c, now, cmd->seq, TE_SYNC_DONE, 0, 0, audit, bad);
    do_disp(c, &dout, now);
}

static uint16_t be16(const uint8_t *p)
{
    return (uint16_t)(((uint16_t)p[0] << 8) | p[1]);
}

/* EVENT: robot, event_seq, kind, a, b, c. */
static void on_event(Ctrl *c, const Cmd *cmd, uint32_t now)
{
    const uint8_t *p = cmd->p;
    uint8_t r = p[0];
    uint16_t eseq = be16(&p[1]);
    uint8_t kind = p[3];
    uint8_t a = p[4];
    uint8_t b = p[5];
    uint16_t cc = be16(&p[6]);
    DispOut dout;
    QcOut qo;
    uint16_t info = 0U;                         // ACK bilgi alanı: OBSTACLE_SEEN'de engel kimliği (0 reddedildi)

    memset(&dout, 0, sizeof(dout));
    memset(&qo, 0, sizeof(qo));
    if ((r > W_ROBOTS) || ((r != 0U) && (ctrl_present(c, r) == 0)))
    {
        answer(c, cmd, 1, NACK_BAD_ARG, 0, now);   // robot 0: tesis algılayıcısı; filoda olmayan robotun olayı yok
        return;
    }
    if ((kind == EV_ENTER_LANE) || (kind == EV_ENTER_NODE) || (kind == EV_ENTER_SAFETY))
    {
        EvResult v = world_enter(&c->w, r, eseq, kind, a, b, (uint8_t)cc);
        if (v == EVR_VIOLATION)
        {
            ++c->s.violations;
            trace(c, now, cmd->seq, TE_VIOLATION, r, a, kind, 0);
            answer(c, cmd, 1, NACK_BAD_STATE, 0, now);
            safe_resync(c, 1U, SR_RECOVERY, now);   // kural dışı giriş: SAFE + STOP ALL (A-07), sonra tam senkron
            return;
        }
        if (v == EVR_BAD_ARG)
        {
            answer(c, cmd, 1, NACK_BAD_ARG, 0, now);
            return;
        }
        if (v == EVR_APPLIED)
        {
            trace(c, now, cmd->seq, (uint8_t)((kind == EV_ENTER_LANE) ? TE_ENTER_LANE : ((kind == EV_ENTER_NODE) ? TE_ENTER_NODE : TE_ENTER_SAFETY)), r, a, 0, 0);
            if ((kind == EV_ENTER_NODE) && (r >= YR_FIRST))
            {
                qc_rescue_at(&c->qc, r, a);     // kurtarmada: vinç noktasına ya da park kavşağına vardı
            }
            c->progress[r] = 0U;                // yeni kaynağın başında
            c->b.rb[r].loc_res = world_pose_res(&c->w, r);   // olay SENSOR'den yeni: değişmez denetimi eski konumla yapılmasın
            if (route_stale(&c->w.robot[r]))
            {
                replan(c, r, now);              // eski GRANT'la rotanın dışına girdi: yeni rota bugünkü yerden
            }
        }
        answer(c, cmd, 0, ACK_APPLIED, 0, now); // OLD_SEQ: tekrar, ACK APPLIED yeniden (08_Protokol 3)
        return;
    }
    int ok = 1;
    switch (kind)
    {
        case 3U:                                // LOADED
            ok = dispatch_loaded(&c->d, &c->w, r, now, &dout);
            break;
        case 4U:                                // UNLOADED
            ok = dispatch_unloaded(&c->d, &c->w, r, now, &dout);
            break;
        case 5U:                                // OBSTACLE_SEEN: b = tür | raf << 4
            if ((a >= MAP_EDGES) || (map_edges[a].kind == EDGE_SPUR) || ((b & 0x0FU) > (uint8_t)OBS_DAMAGE) || ((b >> 4) >= MAP_RACKS))
            {
                ok = -1;                        // sınır dışı kenar / raf dizinin dışına yazardı: NACK BAD_ARG
                break;
            }
            info = qc_obstacle_seen(&c->qc, &c->w, a, (uint8_t)(b & 0x0FU), (uint8_t)(b >> 4), now, &qo);
            if (info != 0U)
            {
                c->obs_pos[a] = (uint8_t)cc;    // c alt baytı: engelin yolun a ucundan yeri (ekran aynası)
            }
            trace(c, now, cmd->seq, TE_OBSTACLE, r, a, b, cc);
            break;
        case 6U:                                // OBSTACLE_CLEARED
            qc_obstacle_cleared(&c->qc, &c->w, r, (uint8_t)cc, now, &qo);
            dispatch_kick(&c->d);
            trace(c, now, cmd->seq, TE_CLEARED, r, a, 0, cc);
            break;
        case 7U:                                // RESTOCKED
            if (r < YR_FIRST)
            {
                ok = -1;                        // yalnız YR rafa koyar; taşıyıcı numarası görev dizisinin dışına yazardı
                break;
            }
            qc_restocked(&c->qc, &c->w, r, now);
            break;
        case 8U:                                // BLOCKED_AHEAD
            if (r == 0U)
            {
                ok = -1;                        // robot 0 (PC) şeritte olamaz
                break;
            }
            if ((r >= YR_FIRST) && (c->qc.task[r - YR_FIRST + 1U].phase == QT_GO) && (c->qc.task[r - YR_FIRST + 1U].rescue == 0U) &&
                (c->w.robot[r].edge == c->qc.task[r - YR_FIRST + 1U].e))
            {
                qc_yr_at_obstacle(&c->qc, r);   // görevli YR kendi engelinin önünde: CLEAR / INSPECT başladı (PC sayar)
            }
            else
            {
                qc_blocked_ahead(&c->qc, &c->w, r, now, &qo);
            }
            break;
        case 9U:                                // ROBOT_FAULT: o robot durur
            send_stop(c, r, stop_request(&c->b, r, now), 4U);
            break;
        case 11U:                               // RESCUE_LIFTED (K-24): YR r, robot a platformda
        {
            uint8_t park = ((r >= YR_FIRST) && (a >= 1U) && (a < YR_FIRST)) ? qc_rescue_lifted(&c->qc, &c->w, r, a, now, &qo) : NODE_NONE;
            if (park == NODE_NONE)
            {
                ok = (r >= YR_FIRST) ? 0 : -1;  // görev / faz uymuyor: BAD_STATE
                break;
            }
            (void)dispatch_rescued(&c->d, &c->w, a, park, &dout);   // yüksüz iş sıraya döner, yüklü iş robotta kalır
            c->b.rb[a].loc_res = RES_NONE;      // platformda: değişmez denetimi bu robotu atlar (SensorLoc geçersiz)
            const uint8_t need[1] = { park };
            (void)grant(c, a, need, 1U, now);   // park ona ayrılır: bırakılınca yuva bağlantısından kendisi girer
            trace(c, now, cmd->seq, TE_DEADLOCK, a, park, 0xFEU, r);  // arg 0xFE: platformda; res park, robot kurtarılan
            break;
        }
        case 12U:                               // RESCUE_DROPPED (K-24): robot a park bağlantısına bırakıldı
            ok = ((r >= YR_FIRST) && (a >= 1U) && (a < YR_FIRST)) ? qc_rescue_dropped(&c->qc, &c->w, r, a, now, &qo) : -1;
            break;
        default:
            ok = -1;
            break;
    }
    if (ok < 0)
    {
        answer(c, cmd, 1, NACK_BAD_ARG, 0, now);
        return;
    }
    answer(c, cmd, (uint8_t)(ok == 0), (ok == 0) ? (uint8_t)NACK_BAD_STATE : (uint8_t)ACK_APPLIED, info, now);
    do_disp(c, &dout, now);
    do_qc(c, &qo, now);
}

void ctrl_on_cmd(Ctrl *c, const Cmd *cmd, uint32_t now)
{
    const DedupEntry *hit;

    ++c->s.cmds;
    c->last_rx_ms = now;
    DedupResult dr = dedup_check(&c->dd, cmd->seq, cmd->type, cmd->fp, &hit);
    if (dr == DD_REPLAY)
    {
        ++c->s.dups;
        if (hit->nack != 0U)
        {
            reply_nack(c, cmd, hit->code, now); // önceki cevap aynen
        }
        else
        {
            reply_ack(c, cmd, ACK_DUPLICATE, hit->info);
        }
        trace(c, now, cmd->seq, TE_DUP, 0, cmd->type, hit->code, 0);
        return;
    }
    if (dr == DD_CONFLICT)
    {
        ++c->s.conflicts;
        reply_nack(c, cmd, NACK_SEQ_CONFLICT, now);     // yan etki yok, halkaya yazılmaz
        return;
    }
    if ((c->mode == MODE_MAINT) || (c->mode == MODE_FAULT))
    {
        uint8_t code = NACK_BAD_STATE;          // bakımda yalnız MAINT_CLEAR; FAULT'ta hiçbir komut
        if ((c->mode == MODE_MAINT) && (cmd->type == P2B_MAINT_CLEAR) && (c->hook != NULL))
        {
            code = c->hook(c->emit_ctx, cmd, now);
        }
        answer(c, cmd, (uint8_t)(code != 0U), code, 0, now);
        if (code == 0U)
        {
            set_mode(c, MODE_BOOT, now);        // 09_Watchdog 8: BOOT → normal senkron akışı
            sync_request(c, SR_BOOT, now);
        }
        return;
    }
    if ((c->mode == MODE_BOOT) && (cmd->type != P2B_WORLD_SYNC))
    {
        answer(c, cmd, 1, NACK_NOT_READY, 0, now);
        return;
    }
    if (cmd->type == P2B_WORLD_SYNC)
    {
        on_sync(c, cmd, now);
        return;
    }
    /* SYNC'te yeni iş / olay yok. SAFE'te de olay yok: robotlar STOP'ta ve SAFE'ten çıkış hep dünyayı PC'den yeniden kuran tam
       senkronla (S12). Kesintide iki dünya ayrışır (PC'nin olayı kaybolmuş olabilir); SAFE'te işlenen olay ayrışmış dünyaya göre
       ihlal sayılıyordu (13.12.2026, SIL-23 20 ms gecikmeyle). NOT_READY yan etkisizdir, PC bekleyeni siler. */
    if (((c->mode == MODE_SYNC) && ((cmd->type == P2B_JOB) || (cmd->type == P2B_EVENT) || (cmd->type == P2B_RELEASE))) ||
        ((c->mode == MODE_SAFE) && ((cmd->type == P2B_EVENT) || (cmd->type == P2B_RELEASE))))
    {
        answer(c, cmd, 1, NACK_NOT_READY, 0, now);
        return;
    }
    switch (cmd->type)
    {
        case P2B_EVENT:
            on_event(c, cmd, now);
            break;
        case P2B_RELEASE:
        {
            if (ctrl_present(c, cmd->p[0]) == 0)
            {
                answer(c, cmd, 1, NACK_BAD_ARG, 0, now);
                break;
            }
            EvResult v = world_release(&c->w, cmd->p[0], be16(&cmd->p[1]), cmd->p[3]);
            if ((v == EVR_APPLIED) || (v == EVR_OLD_SEQ))
            {
                if (v == EVR_APPLIED)
                {
                    trace(c, now, cmd->seq, TE_RELEASE, cmd->p[0], cmd->p[3], 0, 0);
                }
                answer(c, cmd, 0, ACK_APPLIED, 0, now);
            }
            else
            {
                answer(c, cmd, 1, (v == EVR_BAD_ARG) ? (uint8_t)NACK_BAD_ARG : (uint8_t)NACK_BAD_STATE, 0, now);
            }
            break;
        }
        case P2B_JOB:
        {
            uint8_t pin = (cmd->len == 8U) ? cmd->p[5] : 0U;    // A9: 8 B'de sabit robot ve son süre
            if (c->starve != 0U)
            {
                answer(c, cmd, 1, NACK_BUSY, 0, now);         // A17: CPU açlığında yeni iş yok; PC sonra yeniden gönderir
                break;
            }
            if ((pin != 0U) && ((ctrl_present(c, pin) == 0) || (pin >= YR_FIRST)))
            {
                answer(c, cmd, 1, NACK_BAD_ARG, 0, now);
                break;
            }
            JobAdd v = dispatch_add(&c->d, be16(cmd->p), cmd->p[2], cmd->p[3], cmd->p[4], now);
            if (v == JA_ADDED)
            {
                if (cmd->len == 8U)
                {
                    (void)dispatch_terms(&c->d, &c->w, be16(cmd->p), pin, be16(&cmd->p[6]));
                }
                trace(c, now, cmd->seq, TE_JOB_NEW, 0, cmd->p[2], cmd->p[3], be16(cmd->p));
                answer(c, cmd, 0, ACK_APPLIED, 0, now);
            }
            else if (v == JA_DUPLICATE)
            {
                answer(c, cmd, 0, ACK_DUPLICATE, 0, now);
            }
            else
            {
                answer(c, cmd, 1, (v == JA_FULL) ? (uint8_t)NACK_QUEUE_FULL : (uint8_t)NACK_BAD_ARG, 0, now);
            }
            break;
        }
        case P2B_STOP_REQ:
        {
            uint8_t t = cmd->p[0];
            if ((t != 0xFFU) && (ctrl_present(c, t) == 0))
            {
                answer(c, cmd, 1, NACK_BAD_ARG, 0, now);
                break;
            }
            uint8_t gen = stop_request(&c->b, t, now);
            for (uint8_t r = 1; r <= W_ROBOTS; ++r)
            {
                if ((t == 0xFFU) || (t == r))
                {
                    c->fault_stop[r] = 0U;      // operatör STOP'u: arıza bitince de sürer (A7)
                }
            }
            if ((t != 0xFFU) && (c->op_stop[t] == 0U))
            {
                c->op_stop[t] = 1U;             // K-26: 5 s sonra yoldan çekilir (hepsine STOP'ta değil)
                c->op_stop_ms[t] = now;
            }
            send_stop(c, t, gen, 1U);           // reason 1 OPERATOR
            trace(c, now, cmd->seq, TE_STOP, t, 0, cmd->p[1], gen);
            answer(c, cmd, 0, ACK_APPLIED, gen, now);
            break;
        }
        case P2B_RESUME_REQ:
            if ((cmd->p[0] != 0xFFU) && (ctrl_present(c, cmd->p[0]) == 0))
            {
                answer(c, cmd, 1, NACK_BAD_ARG, 0, now);
                break;
            }
            stop_resume(&c->b, cmd->p[0]);
            for (uint8_t r = 1; r <= W_ROBOTS; ++r)
            {
                if ((cmd->p[0] == 0xFFU) || (cmd->p[0] == r))
                {
                    c->op_stop[r] = 0U;         // DEVAM: STOP süresi biter (kurtarma sürüyorsa tamamlanır)
                }
            }
            trace(c, now, cmd->seq, TE_RESUME, cmd->p[0], 0, 0, 0);
            answer(c, cmd, 0, ACK_APPLIED, 0, now);
            if (c->mode == MODE_READY)
            {
                resume_grants(c, cmd->p[0], now);
            }
            break;
        case P2B_MOVE:                          // A10 DEVRET: p[0] kimden, p[1] kime (0 en uygun, 0xFE daha hızlı boş robot)
        case P2B_GOTO:                          // A9 GIT: p[0] robot, p[1] düğüm
        {
            uint8_t r = cmd->p[0];
            uint8_t a = cmd->p[1];
            DispOut mo;
            int ok;

            memset(&mo, 0, sizeof(mo));
            if ((ctrl_present(c, r) == 0) || (r >= YR_FIRST) ||
                ((cmd->type == P2B_MOVE) && (a != 0U) && (a != DP_PIN_FAST) && ((ctrl_present(c, a) == 0) || (a >= YR_FIRST))) ||
                ((cmd->type == P2B_GOTO) && (a >= MAP_NODES)))
            {
                answer(c, cmd, 1, NACK_BAD_ARG, 0, now);
                break;
            }
            ok = (cmd->type == P2B_MOVE) ? dispatch_move(&c->d, &c->w, r, a, now, &mo) : dispatch_goto(&c->d, &c->w, r, a, now, &mo);
            trace(c, now, cmd->seq, (cmd->type == P2B_MOVE) ? TE_MOVE : TE_GOTO, r, a, (uint8_t)ok, 0);
            answer(c, cmd, (uint8_t)(ok == 0), (ok != 0) ? (uint8_t)ACK_APPLIED : (uint8_t)NACK_BAD_STATE, 0, now);
            do_disp(c, &mo, now);
            break;
        }
        case P2B_CONFIG:
            c->prevent = (uint8_t)(cmd->p[9] != 0U);    // deadlock_prevent (AT-04 deneyi)
            c->dl.prevent = c->prevent;
            c->dl.resolve_off = (uint8_t)(cmd->p[10] & 0x01U);   // flags b0: kartın kendi çözümü kapalı (kurtarma deneyi)
            answer(c, cmd, 0, ACK_APPLIED, 0, now);
            if (cmd->len >= 12U)
            {
                DispOut fo;                     // fleet (K-25): bit k = robot k+1 çalışsın; 11 baytlık CONFIG seçimi değiştirmez
                memset(&fo, 0, sizeof(fo));
                for (uint8_t r = 1; r < YR_FIRST; ++r)
                {
                    if (ctrl_present(c, r) != 0)
                    {
                        (void)dispatch_set_active(&c->d, &c->w, r, (uint8_t)((cmd->p[11] >> (r - 1U)) & 1U), now, &fo);
                    }
                }
                trace(c, now, cmd->seq, TE_CONFIG_FLEET, 0, 0, cmd->p[11], 0);
                do_disp(c, &fo, now);
            }
            break;
        default:                                // INJECT, MAINT_CLEAR: kart katmanı (hook yoksa BAD_STATE)
        {
            uint8_t code = (c->hook != NULL) ? c->hook(c->emit_ctx, cmd, now) : (uint8_t)NACK_BAD_STATE;
            trace(c, now, cmd->seq, TE_INJECT, 0, cmd->p[0], code, 0);
            answer(c, cmd, (uint8_t)(code != 0U), (code != 0U) ? code : (uint8_t)ACK_APPLIED, 0, now);
            break;
        }
    }
}

void ctrl_on_sensor(Ctrl *c, const SensorMsg *s, uint32_t now)
{
    c->last_rx_ms = now;
    if (ctrl_present(c, s->robot) == 0)
    {
        return;                                 // aralık dışı ya da filoda olmayan robot
    }
    uint8_t rp = qc_rescue_phase(&c->qc, s->robot);
    if ((rp == QT_TOW) || (rp == QT_DROP))
    {
        return;                                 // kurtarıcının platformunda: yoldaki eski SENSOR şeridi yeniden yazmasın (K-24)
    }
    SensorApply a = belief_sensor(&c->b, &c->w, s, now);
    if (a == SA_OLD)
    {
        return;
    }
    c->progress[s->robot] = s->progress;
    c->pose[s->robot].x_cm = s->x_cm;           // 12 B biçimde 0 (konum bilinmiyor)
    c->pose[s->robot].y_cm = s->y_cm;
    c->pose[s->robot].heading_deg = s->heading_deg;
    c->pose[s->robot].speed_cmps = s->speed_cmps;
    if (a == SA_RECOVERED)
    {
        trace(c, now, 0, TE_RECOVERED, s->robot, s->loc_id, 0, 0);
    }
    else if ((a == SA_QUARANTINE) && (c->mode == MODE_READY) && (c->st.active == 0U))
    {
        trace(c, now, 0, TE_QUARANTINE, s->robot, s->loc_id, 0, 0);
        sync_request(c, SR_VALIDATE_FAIL, now);
    }
    if (c->mode != MODE_READY)
    {
        return;
    }
    SensorLoc loc[W_ROBOTS + 1U];
    InvReport inv;
    belief_locs(&c->b, loc);
    if (world_invariants(&c->w, loc, &inv) != 0U)
    {
        ++c->s.invariant_viol;                  // SENSOR konumu dünyayla çelişiyor: SAFE + STOP ALL (A-07)
        trace(c, now, 0, TE_VIOLATION, inv.robot, inv.res, inv.code, inv.count);
        safe_resync(c, 2U, SR_RECOVERY, now);   // SAFE + STOP ALL, sonra tam senkron (H-102)
    }
}

/* DIAG (A5): son arıza bitleri, başlangıç sayısı ve en yüksek hız. Davranış (iş devri, devre dışı) fault_step'te. */
void ctrl_on_diag(Ctrl *c, const DiagMsg *d, uint32_t now)
{
    if (ctrl_present(c, d->robot) == 0)
    {
        return;
    }
    uint8_t r = d->robot;
    if ((c->faults[r] == 0U) && (d->faults != 0U) && (c->fault_n[r] < 255U))
    {
        ++c->fault_n[r];
    }
    c->faults[r] = d->faults;
    c->vmax[r] = d->vmax_cmps;
    c->diag_ms[r] = now;
}

void ctrl_on_quake(Ctrl *c, uint8_t ev, uint8_t level, uint32_t now)
{
    QcOut qo;

    memset(&qo, 0, sizeof(qo));
    qc_level(&c->qc, &c->w, ev, level, now, &qo);
    trace(c, now, 0, TE_QUAKE, 0, 0, ev, level);
    do_qc(c, &qo, now);
}

/* Bilinmeyen robot (SENSOR yaşı > 400 ms ya da senkronda yok) ve kurtarılan taşıyıcı (K-24: istekten bırakılana kadar)
   dağıtıcı ve kilitlenme kararlarının dışında: iş verilmez, rota değişmez, beklemesi döngü sayılmaz (world.h cut).
   Kaynak: belief durumu ve kurtarma görevi; tek yazar ctrl. */
/* Operatör STOP'u (K-26): STOP'taki robot dağıtıcıda "duraklatılmış" (yeni iş, teslime çıkış yok); 5 s dolunca
   yolu kapatıyorsa en yakın boş YR onu yoldan çekip parka taşır (A-15 kurtarma görevi). Bir kez istenir. */
static void op_stop_step(Ctrl *c, uint32_t now)
{
    c->d.paused = 0U;
    for (uint8_t r = 1; r < YR_FIRST; ++r)
    {
        if (c->b.rb[r].stopped != 0U)
        {
            c->d.paused = (uint16_t)(c->d.paused | (1U << r));
        }
        if (c->op_stop[r] == 0U)
        {
            continue;
        }
        if (c->b.rb[r].stopped == 0U)
        {
            c->op_stop[r] = 0U;                 // STOP kalktı (DEVAM ya da bağlantı toparlanması)
            continue;
        }
        if ((c->op_stop[r] != 1U) || (((uint32_t)(now - c->op_stop_ms[r]) < QC_STOP_RESCUE_MS) && (c->faults[r] == 0U)) ||
            (c->b.rb[r].state != RB_KNOWN))
        {
            continue;                           // süre dolmadı (arızalı robot beklemez, A6) ya da yeri bilinmiyor
        }
        if (qc_rescue_phase(&c->qc, r) != QT_NONE)
        {
            c->op_stop[r] = 2U;                 // zaten kurtarılıyor (kilitlenme, K-24)
            continue;
        }
        uint8_t x = qc_winch_point(&c->w, r);
        if (x == NODE_NONE)
        {
            c->op_stop[r] = 2U;                 // park / üs yuvasında: yolu kapatmıyor
            continue;
        }
        if (grant_pending(&c->w, r))
        {
            /* Durdurulan robotun girmediği ayrılmış kaynaklar (önündeki kutu) bırakılsın: kurtarıcının vinç noktasına
               giden yolu onlardan geçebilir, robot ise taşınana kadar kıpırdamaz (SIL-14). DETOUR ROUTE'unu alan PC
               girilmemişleri RELEASE eder; kurban kurtarılırken grant_try onu atladığı için yeniden ayrılmaz. */
            replan(c, r, now);
        }
        QcOut so;
        memset(&so, 0, sizeof(so));
        if (qc_rescue_request(&c->qc, &c->w, r, x, now, &so) != 0U)
        {
            c->op_stop[r] = 2U;                 // istek kuyrukta ya da YR yolda; reddedilirse 100 ms sonra yeniden
        }
        do_qc(c, &so, now);
    }
}

/* Robot arızası (A7): DIAG'da arıza biti gelince robot durdurulur (STOP neden 6 ROBOT_FAULT) ve dağıtıcıda arızalıdır:
   yüksüz işi sıraya, yüklüyse parkta devreder (A6); yolu kapatıyorsa K-26 yolundan beklemeden kurtarılır. Arıza bitince
   (DIAG 0) bu STOP kalkar, robot yeniden iş alır. Operatörün STOP'u ayrıdır, arıza bitince de sürer. Hız ve arıza sayısı
   dağıtıcının seçimine (A8 / A9). */
static void fault_step(Ctrl *c, uint32_t now)
{
    c->d.blocking = 0U;                         // A9: GIT'te bekleyen robot, birinin BUSY sahibiyse yoldan çekilir
    for (uint8_t q = 1; q <= W_ROBOTS; ++q)
    {
        if ((c->dl.wait[q].gc == GC_BUSY) && (c->dl.wait[q].owner != 0U) && (c->dl.wait[q].owner <= W_ROBOTS))
        {
            c->d.blocking = (uint16_t)(c->d.blocking | (1U << c->dl.wait[q].owner));
        }
    }
    c->d.faulty = 0U;
    for (uint8_t r = 1; r < YR_FIRST; ++r)
    {
        c->d.vmax[r] = c->vmax[r];
        c->d.fault_n[r] = c->fault_n[r];
        if (c->faults[r] != 0U)
        {
            c->d.faulty = (uint16_t)(c->d.faulty | (1U << r));
        }
        if ((c->faults[r] != 0U) && (c->fault_stop[r] == 0U) && (c->b.rb[r].stopped == 0U))
        {
            uint8_t gen = stop_request(&c->b, r, now);

            c->fault_stop[r] = 1U;
            c->op_stop[r] = 1U;                 // K-26 yolu: yolu kapatıyorsa YR parka taşır
            c->op_stop_ms[r] = now;
            send_stop(c, r, gen, 6U);           // neden 6 ROBOT_FAULT
            trace(c, now, 0, TE_ROBOT_FAULT, r, 0, c->faults[r], gen);
        }
        else if ((c->faults[r] == 0U) && (c->fault_stop[r] != 0U))
        {
            c->fault_stop[r] = 0U;
            c->op_stop[r] = 0U;
            stop_resume(&c->b, r);
            resume_grants(c, r, now);
            trace(c, now, 0, TE_ROBOT_FAULT, r, 0, 0, 0);
        }
    }
}

static void sync_cut(Ctrl *c)
{
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        c->w.robot[r].cut = (uint8_t)((c->b.rb[r].state != RB_KNOWN) || (qc_rescue_phase(&c->qc, r) != QT_NONE));
    }
}

/* ---------- 10 ms ---------- */
static void grant_pass(Ctrl *c, uint32_t now)
{
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        WRobot *R = &c->w.robot[r];

        if (!belief_can_grant(&c->b, r) || deadlock_held(&c->dl, r, now) || (qc_rescue_phase(&c->qc, r) != QT_NONE))
        {
            continue;
        }
        int pending = 0;
        for (uint8_t i = 0; i < R->n_need; ++i)
        {
            if ((c->w.ro[R->need[i]] == r) && (c->w.rs[R->need[i]] == RS_RESERVED))
            {
                pending = 1;                    // önceki GRANT'ın girilmemiş kaynağı var
            }
        }
        if (pending)
        {
            if ((c->b.rb[r].grant_gen_seen != R->grant_gen) && ((uint32_t)(now - c->grant_sent_ms[r]) >= GRANT_RESEND_MS) &&
                (c->grant_resends[r] < GRANT_RESEND_MAX))
            {
                resend_grant(c, r, now);
            }
            continue;
        }
        if ((R->edge != NODE_NONE) && (c->progress[r] < GRANT_PROGRESS_MIN))
        {
            continue;                           // şeridin başında: durma çizgisine yaklaşınca istenir
        }
        uint8_t need[NEED_MAX];
        uint8_t n = reserve_need(&c->w, r, c->prevent, need);
        if (n == 0U)
        {
            deadlock_note(&c->dl, r, GC_NONE, 0, now);
            continue;
        }
        uint8_t task_res = RES_NONE;
        if (r >= YR_FIRST)
        {
            const QcTask *T = &c->qc.task[r - YR_FIRST + 1U];
            if ((T->phase == QT_GO) && (T->rescue == 0U))   // kurtarmada engel kenarı yok (e = NODE_NONE)
            {
                task_res = map_lane(T->e, T->d);    // engelli görev şeridi yalnız ona açık
                for (uint8_t i = 0; (i < n) && (map_edges[T->e].kind == EDGE_NARROW); ++i)
                {
                    if (need[i] == task_res)
                    {
                        n = (uint8_t)(i + 1U);      // dar geçitte YR engelde çalışıp geldiği uca döner: öbür uç kutusu istenmez (H-72)
                    }
                }
            }
        }
        uint8_t own;
        GrantCheck g = reserve_check(&c->w, r, need, n, task_res, &own);
        deadlock_note(&c->dl, r, (uint8_t)g, own, now);
        if (g == GC_OK)
        {
            (void)grant(c, r, need, n, now);
        }
    }
}

/* Supervisor toparlanma isteği (09_Watchdog 7.7 kademe 2): yarım iş bırakılır, robotlar durur, dünya PC'den yeniden
   öğrenilir. Senkron öncesinde (BOOT) ve kilitli modlarda dokunulmaz. */
void ctrl_recover(Ctrl *c, uint32_t now)
{
    if ((c->mode == MODE_BOOT) || (c->mode == MODE_FAULT) || (c->mode == MODE_MAINT))
    {
        return;
    }
    go_safe(c, 4U, now);
    stop_resume(&c->b, 0xFFU);                  // senkron bitince GRANT akabilsin (LA_SYNC yolu ile aynı)
    sync_request(c, SR_RECOVERY, now);
}

void ctrl_enter_maint(Ctrl *c, uint32_t now)
{
    set_mode(c, MODE_MAINT, now);
}

/* FAULT kilidi: bir daha GRANT yok; STOP ALL bir kez denenir (kuyruk doluysa sayılır). */
void ctrl_fault(Ctrl *c, uint32_t now)
{
    if (c->mode == MODE_FAULT)
    {
        return;
    }
    set_mode(c, MODE_FAULT, now);
    uint8_t gen = stop_request(&c->b, 0xFFU, now);
    send_stop(c, 0xFFU, gen, 4U);               // reason 4 FAULT
}

/* A17: açlık başlayınca SAFE (robotlar STOP, yeni GRANT ve iş yok); bitince dünya tam senkronla yeniden kurulur (S12:
   eski GRANT'lar kendiliğinden sürmez). Senkron öncesinde ve kilitli modlarda yalnız bayrak tutulur. */
void ctrl_starve(Ctrl *c, uint8_t on, uint32_t now)
{
    if (on == c->starve)
    {
        return;
    }
    c->starve = on;
    if ((c->mode == MODE_BOOT) || (c->mode == MODE_FAULT) || (c->mode == MODE_MAINT))
    {
        return;
    }
    if (on != 0U)
    {
        go_safe(c, 5U, now);                    // neden 5: açlık (TE_SAFE)
    }
    else
    {
        stop_resume(&c->b, 0xFFU);
        sync_request(c, SR_RECOVERY, now);
    }
}

void ctrl_tick(Ctrl *c, uint32_t now, uint32_t tx_last_done_ms, uint8_t tx_pending)
{
    if ((c->mode == MODE_BOOT) || (c->mode == MODE_FAULT) || (c->mode == MODE_MAINT))
    {
        return;
    }
    for (uint8_t r = 1; r < YR_FIRST; ++r)
    {
        uint8_t rp = qc_rescue_phase(&c->qc, r);
        if ((rp == QT_TOW) || (rp == QT_DROP))
        {
            c->b.rb[r].last_ms = now;           // platformda (K-24): SENSOR'ü susar ama yeri bilinir; UNKNOWN'a düşmez
        }
    }
    (void)belief_age_step(&c->b, &c->w, now);
    if ((c->starve != 0U) && (c->mode == MODE_READY))
    {
        go_safe(c, 5U, now);                    // açlıkta biten senkron READY'de kalmaz (A17)
    }
    LinkInput li = { now, tx_last_done_ms, c->last_rx_ms, tx_pending, (uint8_t)(c->mode == MODE_READY) };
    LinkAction la = link_policy_step(&c->lp, &li);
    if (la == LA_ENTER_SAFE)
    {
        go_safe(c, 3U, now);
    }
    else if (la == LA_SYNC)
    {
        stop_resume(&c->b, 0xFFU);
        sync_request(c, SR_LINK, now);
    }
    if (reconcile_expired(&c->st, now))
    {
        ++c->s.sync_timeouts;
        trace(c, now, 0, TE_SYNC_TIMEOUT, 0, 0, c->st.reason, c->sync_id);
        sync_request(c, c->st.reason, now);
    }
    uint16_t due = stop_due(&c->b, now);
    for (uint8_t r = 1; r <= W_ROBOTS; ++r)
    {
        if ((due & (1U << r)) != 0U)
        {
            send_stop(c, r, c->b.rb[r].stop_gen, 3U);
        }
    }
    if (c->mode == MODE_READY)
    {
        grant_pass(c, now);
    }
    if ((int32_t)(now - c->next_slow) < 0)
    {
        return;
    }
    c->next_slow = now + CTRL_SLOW_MS;
    if (c->mode != MODE_READY)
    {
        return;
    }
    DispOut dout;
    memset(&dout, 0, sizeof(dout));
    sync_cut(c);
    fault_step(c, now);
    op_stop_step(c, now);
    (void)dispatch_step(&c->d, &c->w, now, &dout);
    do_disp(c, &dout, now);
    DlInfo info[W_ROBOTS + 1U];
    DlOut dlo;
    dl_info(c, info);
    memset(&dlo, 0, sizeof(dlo));
    (void)deadlock_step(&c->dl, &c->w, info, now, &dlo);
    do_dl(c, &dlo, info, now);
    QcOut qo;
    memset(&qo, 0, sizeof(qo));
    (void)qc_progress(&c->qc, now, &qo);
    for (uint8_t yr = YR_FIRST; yr <= W_ROBOTS; ++yr)
    {
        uint8_t k = (uint8_t)(yr - YR_FIRST);
        uint8_t res = world_pose_res(&c->w, yr);

        /* Görevli YR 5 s kıpırdamazsa (engelin ucuna yol kalmadı ya da kaynak bekliyor) görev kuyruğa döner, engel bu YR
           için 10 s ertelenir (A-15 qc_yr_stuck). Kıpırdama: konum kaynağı ya da SENSOR ilerlemesi değişti. */
        if ((c->qc.task[k + 1U].phase != QT_GO) || (res != c->yr_res[k]) || (c->progress[yr] != c->yr_prog[k]))
        {
            c->yr_res[k] = res;
            c->yr_prog[k] = c->progress[yr];
            c->yr_move_ms[k] = now;
        }
        else if ((uint32_t)(now - c->yr_move_ms[k]) >= QC_STUCK_MS)
        {
            c->yr_move_ms[k] = now;
            qc_yr_stuck(&c->qc, &c->w, yr, now, &qo);
            trace(c, now, 0, TE_REPLAN, yr, res, 2U, 0);
        }
        if (c->b.rb[yr].state == RB_KNOWN)
        {
            qc_helper_step(&c->qc, &c->w, yr, now, &qo);
        }
    }
    do_qc(c, &qo, now);
}
