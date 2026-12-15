/* HT-TM: telemetri kodlayıcıları (telemetry.c). Çıktı ekranın gerçek çözücüsüyle (App/Display/scene.c) okunur: kartın
   ürettiği SCENE_R / SCENE_S / panel yükü LCD'nin ve PC aynasının kabul ettiği biçimde mi. HEALTH sayfalarında alanlar
   08_Protokol 4.2.2'deki ofsetlerde mi, doyma doğru mu. */
#include "telemetry.h"
#include "scene.h"
#include "display_gen.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int fails;
static int checks;

static void check(int ok, const char *id, const char *what)
{
    ++checks;
    if (!ok)
    {
        ++fails;
        printf("FAIL %s %s\n", id, what);
    }
}

static int emit_sink(void *ctx, const OutMsg *m)
{
    (void)ctx;
    (void)m;
    return 1;
}

static uint32_t rd16(const uint8_t *p)
{
    return ((uint32_t)p[0] << 8) | p[1];
}

static uint32_t rd32(const uint8_t *p)
{
    return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 8) | p[3];
}

static Ctrl c;

int main(void)
{
    uint8_t r[SCENE_R_BYTES];
    uint8_t s[SCENE_S_BYTES];
    uint8_t p[PANEL_BYTES];
    Scene sc;
    SceneSeis q;

    /* HT-TM-01: açılış sahnesi — mod BOOT, robotlar evinde, inanç UNKNOWN (senkron öncesi) */
    ctrl_init(&c, 0x1234U, 1U, emit_sink, NULL, 0U);
    memset(&q, 0, sizeof(q));
    scene_r_encode(&c, 7U, &q, 0U, r);
    memset(&sc, 0, sizeof(sc));
    check(scene_decode_r(&sc, r, SCENE_R_BYTES) == 1, "HT-TM-01", "açılış SCENE_R ekran çözücüsünde reddedildi");
    check(sc.seq == 7U && sc.mode == 0U, "HT-TM-01", "seq / mod");
    int home_ok = 1;
    for (uint8_t k = 1; k <= W_ROBOTS; ++k)
    {
        home_ok &= (sc.robot[k - 1U].loc == world_pose_res(&c.w, k)) && (sc.robot[k - 1U].state == 16U) &&
                   ((sc.robot[k - 1U].flags & SCN_RF_UNKNOWN) != 0U);
    }
    check(home_ok, "HT-TM-01", "robot konumu / UNKNOWN durumu");

    /* HT-TM-09: filo 4 taşıyıcı + 2 YR (APP_CARRIERS 4). R5, R6 filoda yok: SCENE_R'de b5 (ekran çizmez), taşıyıcı değil,
       park yuvası boş, dağıtıcıda yok, SENSOR'ü uygulanmaz; R1..R4 parkta PARKED, YR'ler filoda. */
    {
        int fl = 1;
        for (uint8_t k = 1; k <= W_ROBOTS; ++k)
        {
            int absent = (k == 5U) || (k == 6U);
            fl &= (((sc.robot[k - 1U].flags & SCN_RF_ABSENT) != 0U) == absent) && ((ctrl_present(&c, k) == 0) == absent);
        }
        check(fl, "HT-TM-09", "yok bayrağı yalnız R5, R6'da");
        check((c.w.robot[5].carrier == 0U) && (c.w.robot[6].carrier == 0U) && (c.w.robot[4].carrier == 1U), "HT-TM-09", "taşıyıcı bayrağı");
        check((c.w.rs[17] == RS_FREE) && (c.w.ro[17] == 0U) && (c.w.rs[18] == RS_FREE) && (c.w.ro[18] == 0U), "HT-TM-09", "P5, P6 boş");
        check((c.d.rb[5].state == DS_NONE) && (c.d.rb[6].state == DS_NONE) && (c.d.rb[4].state == DS_PARKED), "HT-TM-09", "dağıtıcı");
        SensorMsg sm;
        memset(&sm, 0, sizeof(sm));
        sm.robot = 5U;
        sm.robot_seq = 1U;
        sm.loc_id = 17U;
        ctrl_on_sensor(&c, &sm, 10U);
        check(c.b.rb[5].seen == 0U, "HT-TM-09", "filoda olmayan robotun SENSOR'ü uygulandı");
    }

    /* HT-TM-02: READY, R1 bilinen ve yüklü, R2 durdurulmuş, deprem L2 (enjeksiyon), bir engel */
    c.mode = MODE_READY;
    for (uint8_t k = 1; k <= W_ROBOTS; ++k)
    {
        c.b.rb[k].state = RB_KNOWN;
    }
    c.b.rb[1].flags = 0x01U;
    c.b.rb[2].stopped = 1U;
    c.qc.n_obs = 1U;
    c.qc.obs[0].id = 9U;
    c.qc.obs[0].e = 5U;
    c.qc.obs[0].kind = OBS_DAMAGE;
    c.qc.obs[0].rack = 2U;
    q.level = 2U;
    q.m10 = 58U;
    q.shaking = 1U;
    q.inject = 1U;
    q.seis_seq = 300U;
    q.seis_val = 200U;
    scene_r_encode(&c, 8U, &q, 0x03U, r);
    check(scene_decode_r(&sc, r, SCENE_R_BYTES) == 1, "HT-TM-02", "SCENE_R reddedildi");
    check(sc.mode == 3U, "HT-TM-02", "READY kablo kodu 3 değil");
    check(sc.quake == (2U | 0x04U | 0x08U) && sc.m10 == 58U && sc.shake_px == 5U, "HT-TM-02", "deprem baytları");
    check(sc.seis_seq == 300U && sc.seis_val == 200U && sc.overlay == 0x03U, "HT-TM-02", "sismograf / overlay");
    check((sc.robot[0].flags & SCN_RF_LOADED) != 0U && (sc.robot[1].flags & SCN_RF_STOPPED) != 0U, "HT-TM-02", "robot bayrakları");
    check(sc.robot[0].state != 16U, "HT-TM-02", "bilinen robot UNKNOWN gösterildi");
    check(sc.obs_count == 1U && sc.obs[0].edge == 5U && sc.obs[0].kind_rack == (0x80U | 2U), "HT-TM-02", "engel");
    check(sc.obs[0].pos == 128U, "HT-TM-02", "yeri bildirilmeyen engel ortada değil");

    /* HT-TM-08 (06.12.2026): raf stoğu = 8 - yerdeki - YR kutusundaki; YR kutusu sayısı; engel PC'nin bildirdiği yerde;
       park eden robotun yuva ilerlemesi iletilir; silinmiş engelin dizide kalan eski kaydı görünmez (H-75) */
    c.qc.n_obs = 2U;
    c.qc.obs[0].id = 3U;
    c.qc.obs[0].e = 1U;
    c.qc.obs[0].kind = OBS_ITEM;
    c.qc.obs[0].rack = 0U;
    c.qc.obs[1].id = 4U;
    c.qc.obs[1].e = 12U;
    c.qc.obs[1].kind = OBS_ITEM;
    c.qc.obs[1].rack = 0U;
    c.qc.obs[2].id = 7U;                               // listede değil (n_obs 2): eski kayıt
    c.qc.obs[2].e = 6U;
    c.qc.obs[2].kind = OBS_ITEM;
    c.qc.obs[2].rack = 3U;
    c.qc.n_bin[1] = 3U;
    c.qc.bin[1][0] = 0U;
    c.qc.bin[1][1] = 2U;
    c.qc.bin[1][2] = 2U;
    c.qc.n_bin[2] = 1U;
    c.qc.bin[2][0] = 3U;
    c.obs_pos[1] = 40U;
    c.w.robot[3].from = 15U;                           // R3 P3 yuvasında (kutuda değil), SENSOR ilerlemesi 250
    c.w.robot[3].edge = NODE_NONE;
    c.progress[3] = 250U;
    scene_r_encode(&c, 9U, &q, 0U, r);
    check(scene_decode_r(&sc, r, SCENE_R_BYTES) == 1, "HT-TM-08", "SCENE_R reddedildi");
    check(sc.stock[0] == 5U && sc.stock[1] == 8U && sc.stock[2] == 6U && sc.stock[3] == 7U, "HT-TM-08", "raf stoğu");
    check(sc.yr_bin[0] == 3U && sc.yr_bin[1] == 1U, "HT-TM-08", "YR kutusu");
    check(sc.obs_count == 2U && sc.obs[0].pos == 40U && sc.obs[1].edge == 12U, "HT-TM-08", "engel sayısı / yeri (eski kayıt görünmemeli)");
    check(sc.robot[2].loc == 15U && sc.robot[2].progress == 250U, "HT-TM-08", "park eden robotun yuva ilerlemesi");

    /* HT-TM-10 (K-24): kurtarmada YR1 RESCUE (gidiyor / çekiyor), TOW (taşıyor); taşınan R2 CARRIED ve b6, ekran onu çizmez */
    c.qc.task[1].rescue = 2U;
    c.qc.task[1].phase = QT_GO;
    scene_r_encode(&c, 10U, &q, 0U, r);
    check(scene_decode_r(&sc, r, SCENE_R_BYTES) == 1, "HT-TM-10", "SCENE_R reddedildi");
    check((sc.robot[6].state == 20U) && ((sc.robot[1].flags & SCN_RF_CARRIED) == 0U), "HT-TM-10", "YR1 RESCUE, R2 henüz şeritte");
    c.qc.task[1].phase = QT_TOW;
    scene_r_encode(&c, 11U, &q, 0U, r);
    check(scene_decode_r(&sc, r, SCENE_R_BYTES) == 1, "HT-TM-10", "SCENE_R reddedildi");
    check((sc.robot[6].state == 21U) && (sc.robot[1].state == 22U) && ((sc.robot[1].flags & SCN_RF_CARRIED) != 0U), "HT-TM-10",
          "YR1 TOW, R2 CARRIED + b6");
    c.qc.task[1].phase = QT_NONE;
    c.qc.task[1].rescue = 0U;

    /* HT-TM-11 (K-25): operatörün çalışmaz yaptığı taşıyıcı: parktayken durum PASIF (23) ve b7; açık robotta b7 yok; YR'de hiç */
    uint8_t st_before = 0U;
    scene_r_encode(&c, 12U, &q, 0U, r);
    check(scene_decode_r(&sc, r, SCENE_R_BYTES) == 1, "HT-TM-11", "SCENE_R reddedildi");
    st_before = sc.robot[2].state;
    c.d.off = (uint16_t)(1U << 3);                     // R3 kapalı
    uint8_t ds3 = c.d.rb[3].state;
    c.d.rb[3].state = DS_PARKED;
    scene_r_encode(&c, 13U, &q, 0U, r);
    check(scene_decode_r(&sc, r, SCENE_R_BYTES) == 1, "HT-TM-11", "SCENE_R reddedildi");
    check((sc.robot[2].state == 23U) && ((sc.robot[2].flags & SCN_RF_OFF) != 0U), "HT-TM-11", "R3 PASIF + b7");
    check(((sc.robot[0].flags & SCN_RF_OFF) == 0U) && ((sc.robot[6].flags & SCN_RF_OFF) == 0U), "HT-TM-11", "açık robot ve YR'de b7 yok");
    check(strcmp(dg_states[23], "PASIF") == 0, "HT-TM-11", "ekranın durum adı");
    c.d.off = 0U;
    c.d.rb[3].state = ds3;
    scene_r_encode(&c, 14U, &q, 0U, r);
    check((scene_decode_r(&sc, r, SCENE_R_BYTES) == 1) && (sc.robot[2].state == st_before) && ((sc.robot[2].flags & SCN_RF_OFF) == 0U), "HT-TM-11",
          "açılınca eski durum, b7 yok");

    /* HT-TM-03: SCENE_S — boş olmayan ve kapalı kaynaklar, sahip ve durum bitleri; çözücü kabul eder */
    memset(c.w.rs, 0, sizeof(c.w.rs));
    memset(c.w.ro, 0, sizeof(c.w.ro));
    c.w.rs[3] = RS_OCCUPIED;
    c.w.ro[3] = 4U;
    c.w.rs[40] = RS_RESERVED;
    c.w.ro[40] = 8U;
    c.w.closed[41] = 1U;
    c.w.rs[50] = RS_UNCERTAIN;
    c.w.ro[50] = 1U;
    uint8_t n = scene_s_encode(&c, 8U, s);
    check(n == 3U + 2U * 4U, "HT-TM-03", "SCENE_S uzunluğu");
    check(scene_decode_s(&sc, s, n) == 1, "HT-TM-03", "SCENE_S ekran çözücüsünde reddedildi");
    check(sc.res[3] == (2U | (4U << 2)) && sc.res[40] == (1U | (8U << 2)), "HT-TM-03", "durum / sahip");
    check(sc.res[41] == 0x80U && sc.res[50] == (3U | (1U << 2)) && sc.res[0] == 0U, "HT-TM-03", "kapalı / UNCERTAIN / boş");

    /* HT-TM-04: panel eki — ekranın çözücüsü, kuyruk göstergeleri, ticker sınırı (60 B) */
    const uint8_t lev[3] = { 1U, 2U, 3U };
    const uint8_t cap[3] = { 16U, 24U, 32U };
    const uint8_t hwm[3] = { 4U, 5U, 6U };
    char longt[100];
    memset(longt, 'A', sizeof(longt) - 1U);
    longt[sizeof(longt) - 1U] = '\0';
    uint8_t pl = panel_encode(&c, 8U, 0x1234U, 123456U, lev, cap, hwm, "GRANT 5", p);
    check(scene_decode_p(&sc, p, pl) == 1, "HT-TM-04", "panel reddedildi");
    check(sc.p_seq == 8U && sc.session == 0x1234U && sc.t_ds == 1234U, "HT-TM-04", "seq / oturum / zaman");
    check(sc.q_level[2] == 3U && sc.q_cap[1] == 24U && sc.q_hwm[0] == 4U && sc.ticker_len == 7U, "HT-TM-04", "kuyruk / ticker");
    pl = panel_encode(&c, 9U, 0x1234U, 0U, lev, cap, hwm, longt, p);
    check(pl == PANEL_BYTES && scene_decode_p(&sc, p, pl) == 1, "HT-TM-04", "uzun ticker 60 B'de kesilmedi");

    /* HT-TM-05: HEALTH A ofsetleri (08_Protokol 4.2.2) ve doyma */
    HealthA h;
    uint8_t a[HEALTH_A_LEN];
    memset(&h, 0, sizeof(h));
    h.mode = 3U;
    h.overlay = 0x21U;
    h.uptime_ms = 0x01020304U;
    h.feeds = 777U;
    h.rx_bytes = 0xA0B0C0D0U;
    h.crc_err = 70000U;                 // 16 bit alanda doyar
    h.jobs_pending = 12U;
    h.jobs_done = 345U;
    h.grants = 4000U;
    h.invariant_viol = 2U;
    h.trace_lost = 9U;
    h.boot_streak = 1U;
    h.prev_reason = 3U;
    h.sync_count = 300U;                // 8 bit alanda doyar
    h.boot_to_first_feed_ms = 105U;
    h.violations = 4U;
    h.safe_entries = 2U;
    h.quarantines = 1U;
    check(health_a_encode(&h, a) == 64U && a[0] == 1U && a[1] == 3U && a[2] == 0x21U, "HT-TM-05", "sayfa / mod / overlay");
    check(rd32(&a[4]) == 0x01020304U && rd32(&a[8]) == 777U && rd32(&a[15]) == 0xA0B0C0D0U, "HT-TM-05", "32 bit alanlar");
    check(rd16(&a[19]) == 0xFFFFU && a[35] == 12U && rd16(&a[36]) == 345U && rd16(&a[38]) == 4000U, "HT-TM-05", "16 bit / doyma");
    check(rd16(&a[44]) == 2U && rd16(&a[48]) == 9U && a[52] == 1U && a[53] == 3U && a[54] == 255U, "HT-TM-05", "değişmez / iz / açılış");
    check(rd16(&a[57]) == 105U && rd16(&a[60]) == 4U && a[62] == 2U && a[63] == 1U, "HT-TM-05", "ilk besleme / ihlal / SAFE / karantina");

    /* HT-TM-06: HEALTH B ofsetleri */
    HealthB hb;
    uint8_t b[HEALTH_B_LEN];
    memset(&hb, 0, sizeof(hb));
    for (uint8_t i = 0; i < 6U; ++i)
    {
        hb.hwm[i] = (uint16_t)(100U + i);
    }
    hb.rx_stream_max = 900U;
    hb.tx_ctrl_max = 31U;
    hb.frame_to_decision_max = 12345U;
    hb.stop_path_max = 678U;
    hb.ctrl_turn_max = 250U;
    hb.q_now[0] = 3U;
    hb.q_now[3] = 30U;
    hb.diag_q_drop = 70000U;
    hb.trace_lock_to = 5U;
    hb.lat_lock_to = 6U;
    hb.lat_lost = 7U;
    hb.lat_rx_lost = 90000U;
    check(health_b_encode(&hb, b) == 54U && b[0] == 2U && rd16(&b[1]) == 100U && rd16(&b[11]) == 105U, "HT-TM-06", "sayfa / stack");
    check(rd16(&b[13]) == 900U && b[18] == 31U && rd32(&b[19]) == 12345U && rd32(&b[23]) == 678U && rd16(&b[31]) == 250U,
          "HT-TM-06", "kuyruk / gecikme / tur");
    check(b[40] == 3U && b[43] == 30U && rd16(&b[44]) == 0xFFFFU && rd16(&b[46]) == 5U && rd16(&b[48]) == 6U,
          "HT-TM-06", "S16 anlık doluluk, A18 kilit zaman aşımı (doyma)");
    check(rd16(&b[50]) == 7U && rd16(&b[52]) == 0xFFFFU, "HT-TM-08", "H-114: gecikme halkalarının ezilen örneği (doyma)");

    /* HT-TM-07: kablodaki mod kodu (ekranın dg_modes sırası) */
    check(ctrl_wire_mode(MODE_BOOT) == 0U && ctrl_wire_mode(MODE_SYNC) == 1U && ctrl_wire_mode(MODE_READY) == 3U &&
          ctrl_wire_mode(MODE_SAFE) == 4U && ctrl_wire_mode(MODE_FAULT) == 6U && ctrl_wire_mode(MODE_MAINT) == 5U,
          "HT-TM-07", "mod eşlemesi");

    if (fails != 0)
    {
        printf("FAIL telemetry_test (%d / %d)\n", fails, checks);
        return 1;
    }
    printf("PASS telemetry_test (%d kontrol: SCENE_R/S ve panel ekran çözücüsüyle okundu, HEALTH A/B ofsetleri)\n", checks);
    return 0;
}
