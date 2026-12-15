/* Ekran sahnesi (10_Ekran 2, 5; 08_Protokol 4.2.3): SCENE_R / SCENE_S / panel çerçevelerinin kodlanması, çözülmesi
   ve sahneden çizim işlem listesi kurulması. Saf modül: kartta display_task, host testinde ve PC aynasında
   (p7_kart.js) aynı kurallarla çalışır; aynı sahne iki tarafta aynı pikselleri verir (HT-SC-02). */
#ifndef SCENE_H
#define SCENE_H

#include <stdint.h>
#include "gfx_ops.h"
#include "display_gen.h"

#define SCENE_R_LEN       86U           // 08_Protokol 4.2.3 (83 + raf stoğu 2 + YR kutusu 1, 06.12.2026)
#define SCENE_S_HDR       3U            // scene_seq(2) + N(1)
#define SCENE_S_MAX_N     32U           // LEN <= 67
#define SCENE_P_HDR       23U           // panel eki (yalnız demo), + ticker
#define SCENE_TICKER_MAX  60U           // UTF-8 bayt
#define SCENE_SEIS_N      128U          // sismograf: 20 Hz x 6,4 s
#define SCENE_PROG_MAX    250U          // şerit boyunca ilerleme ölçeği

enum
{
    SCN_RF_LOADED = 0x01U,              // robot bayrakları (SCENE_R)
    SCN_RF_WAIT = 0x02U,
    SCN_RF_UNKNOWN = 0x04U,
    SCN_RF_STOPPED = 0x08U,
    SCN_RF_SAFE = 0x10U,
    SCN_RF_ABSENT = 0x20U,              // filoda yok (APP_CARRIERS): çizilmez, panelde satırı yok
    SCN_RF_CARRIED = 0x40U,             // kurtarıcının platformunda (K-24): haritada ayrı çizilmez, panelde CARRIED
    SCN_RF_OFF = 0x80U                  // operatör çalışmaz yaptı (K-25): panelde PASIF
};

enum
{
    SCN_OV_IMU_LOST = 0x04U,            // overlay bitleri (HEALTH sayfa A ile aynı)
    SCN_OV_LINK_DEGRADED = 0x10U,
    SCN_OV_STALL = 0x20U
};

typedef struct
{
    uint8_t loc;                        // kaynak kimliği 0..62
    uint8_t progress;                   // 0..250 şerit (ya da yuva bağlantısı) boyunca
    uint8_t toward;                     // şeridin vardığı düğüm (dar geçitte yön)
    uint8_t state;                      // dg_states sırası
    uint8_t job_low;
    uint8_t flags;                      // SCN_RF_*
} SceneRobot;

typedef struct
{
    uint8_t edge;                       // koridor 0..13
    uint8_t kind_rack;                  // b7 hasar (1) / malzeme (0), b0..2 raf
    uint8_t pos;                        // kenar boyunca 0..255
} SceneObs;

typedef struct
{
    /* SCENE_R */
    uint16_t seq;
    uint8_t mode;
    uint8_t quake;                      // b0..1 seviye
    uint8_t m10;
    uint8_t shake_px;                   // 0..6
    uint16_t seis_seq;
    uint8_t seis_val;
    SceneRobot robot[8];
    uint8_t obs_count;
    SceneObs obs[8];
    uint8_t overlay;
    uint8_t stock[4];                   // raf stoğu 0..8 (RAF1..RAF4)
    uint8_t yr_bin[2];                  // YR1 / YR2 kutusundaki malzeme 0..8
    /* SCENE_S: her kaynak b0..1 durum (0 FREE 1 RESERVED 2 OCCUPIED 3 UNCERTAIN), b2..5 sahip, b7 kapalı */
    uint16_t s_seq;
    uint8_t res[DG_RES];
    /* panel eki */
    uint16_t p_seq;
    uint16_t session;
    uint32_t t_ds;                      // zaman (0,1 s)
    uint8_t jobs_pending;
    uint16_t jobs_done;
    uint16_t deadlocks;
    uint8_t q_level[3];
    uint8_t q_cap[3];
    uint8_t q_hwm[3];
    uint8_t ticker_len;
    char ticker[SCENE_TICKER_MAX];
    /* alıcı durumu: sismograf geçmişi (eski -> yeni) */
    uint8_t seis[SCENE_SEIS_N];
    uint16_t seis_last;
    uint8_t seis_valid;
    /* alıcı durumu: araç yönü (0 doğu, 1 güney, 2 batı, 3 kuzey) ve yönü bulmak için son konum / ilerleme */
    uint8_t hd[8];
    uint8_t hd_loc[8];                  // 0xFF: henüz görülmedi
    uint8_t hd_prog[8];
} Scene;

void scene_default(Scene *s);                                            // PC bağlı değilken gösterilen statik sahne
int scene_decode_r(Scene *s, const uint8_t *p, uint16_t len);            // 1: geçerli ve uygulandı; 0: reddedildi (sahne değişmez)
int scene_decode_s(Scene *s, const uint8_t *p, uint16_t len);
int scene_decode_p(Scene *s, const uint8_t *p, uint16_t len);
uint16_t scene_encode_r(const Scene *s, uint8_t *out);                   // SCENE_R_LEN
uint16_t scene_encode_s(const Scene *s, uint8_t *out);                   // 3 + 2N (N <= 32)
uint16_t scene_encode_p(const Scene *s, uint8_t *out);                   // 23 + ticker_len
void scene_build_bg(GfxList *l);                                         // statik arka plan (BG tamponuna)
void scene_build(const Scene *s, GfxList *l);                            // BG kopyası + dinamik katmanlar
void scene_robot_xy(const Scene *s, int i, int *x, int *y);              // robot i (0..7) harita koordinatı

#endif
