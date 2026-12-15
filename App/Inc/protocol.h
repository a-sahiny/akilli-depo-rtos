/* Parser doğrulaması ve yönlendirme (A-03): FRAME_OK çerçevenin sürüm, tip, uzunluk ve oturumunu denetler; SENSOR'ü
   ayrıştırır, komutu ctrl için kopyalar (alan aralıkları ctrl'da). Saf modül: parser_task çağırır, kuyruk ve notify
   işini kendisi yapar. JS eşi tools/html/19_algo/common/proto.js; host testi HT-PR. */
#ifndef PROTOCOL_H
#define PROTOCOL_H

#include "frame.h"

#define PROTO_VER       1U

enum                                    // PC → Kart (08_Protokol 4.1)
{
    P2B_HELLO = 0x01,
    P2B_WORLD_SYNC = 0x02,
    P2B_SENSOR = 0x03,
    P2B_EVENT = 0x04,
    P2B_RELEASE = 0x05,
    P2B_JOB = 0x06,
    P2B_STOP_REQ = 0x07,
    P2B_RESUME_REQ = 0x08,
    P2B_CONFIG = 0x09,
    P2B_INJECT = 0x0A,
    P2B_MAINT_CLEAR = 0x0B,
    P2B_KEY_SET = 0x0C,                 // A2: yeni uzun dönem anahtar (16 B), bağlantı katmanında işlenir
    P2B_DIAG = 0x0D,                    // A5: robot arıza durumu ve en yüksek hızı (4 B, 10 Hz, güvenilir değil)
    P2B_MOVE = 0x0E,                    // A10: robotun işini başka robota devret (from, to)
    P2B_GOTO = 0x0F                     // A9 GIT: boştaki robotu düğüme gönder (robot, düğüm)
};

enum                                    // Kart → PC, parser'ın ürettikleri
{
    B2P_HELLO_RSP = 0x81,
    B2P_ACK = 0x87,
    B2P_NACK = 0x88
};

typedef enum                            // 08_Protokol 4.2.1
{
    NACK_BAD_LEN = 1,
    NACK_UNKNOWN_TYPE,
    NACK_STALE_SESSION,
    NACK_SEQ_CONFLICT,
    NACK_BUSY,
    NACK_BAD_STATE,
    NACK_BAD_ARG,
    NACK_NOT_READY,
    NACK_QUEUE_FULL
} NackReason;

typedef enum
{
    ACK_APPLIED = 0,
    ACK_DUPLICATE,                      // tekrar gelen komut: ilk cevap APPLIED idi, yan etki yok
    ACK_STORED                          // WORLD_SYNC parçası saklandı
} AckResult;

typedef enum
{
    PR_SENSOR = 0,                      // sensor_q'ya
    PR_CMD,                             // cmd_q'ya (güvenilir komut)
    PR_HELLO,                           // parser HELLO_RSP ile cevaplar
    PR_NACK,                            // parser NACK gönderir (nack alanı)
    PR_DROP_VER,                        // sürüm yanlış: biçim güvenilmez, cevap yok
    PR_DROP_STALE,                      // eski oturumlu SENSOR / DIAG: sessizce atılır (NACK hattı doldururdu)
    PR_DIAG                             // diag_q'ya (A5, A19: konumdan sonra gelir)
} PrRoute;

#define SENSOR_LEN_OLD  12U             // konumsuz biçim (A4 öncesi araçlar)
#define SENSOR_LEN      20U             // A4: + x, y (cm), yön (derece), gerçek hız (cm/s)

enum                                    // DIAG arıza bitleri (A5)
{
    DF_MOTOR = 0x01,
    DF_SENSOR = 0x02,
    DF_AUTOPILOT = 0x04,
    DF_COMM = 0x08,
    DF_BATTERY = 0x10
};

typedef struct                          // SENSOR yükü (12 B; 20 B'de konum da)
{
    uint8_t robot;
    uint16_t robot_seq;
    uint8_t loc_kind;                   // 0 kutu/yuva, 1 araç şeridi / dar geçit, 2 güvenlik şeridi
    uint8_t loc_id;                     // kaynak 0..62
    uint8_t progress;
    uint8_t toward;
    uint8_t state;
    uint8_t grant_gen_seen;
    uint8_t stop_gen_seen;
    uint8_t speed_pct;
    uint8_t flags;
    uint16_t x_cm;                      // A4: harita koordinatı (1 px = 10 cm); 12 B biçimde 0
    uint16_t y_cm;
    uint16_t heading_deg;               // 0..359, 0 = +x, saat yönünde (ekranda y aşağı)
    uint16_t speed_cmps;                // ölçülen hız
} SensorMsg;

typedef struct                          // DIAG yükü (4 B, A5); seri hat sırayı korur, sıra numarası gerekmez
{
    uint8_t robot;
    uint8_t faults;                     // DF_* bitleri; 0 sağlam
    uint16_t vmax_cmps;                 // A8: robotun en yüksek hızı (operatör HIZ komutuyla değişir)
} DiagMsg;

typedef struct                          // cmd_q kaydı: komut değerle kopyalanır (parser'ın tamponu bir sonraki çerçevede değişir)
{
    uint8_t type;
    uint8_t len;
    uint16_t seq;
    uint16_t fp;                        // parmak izi: CRC16(TYPE + yük), tekrar algılama (A-04)
    uint32_t t_rx_us;                   // ilk baytın geldiği an (A-17)
    uint8_t p[FRAME_LEN_MAX];
} Cmd;

typedef struct
{
    uint8_t route;                      // PrRoute
    uint8_t nack;                       // PR_NACK'te neden
    Cmd cmd;                            // PR_CMD ve PR_HELLO
    SensorMsg sensor;                   // PR_SENSOR
    DiagMsg diag;                       // PR_DIAG
} ProtoOut;

int proto_len_ok(uint8_t type, uint8_t len);                          // 1 tabloda; 0 değil; -1 bilinmeyen tip
uint16_t proto_fp(uint8_t type, const uint8_t *p, uint8_t len);      // CRC16(TYPE + yük)
/* FRAME_OK çerçeveyi denetler ve yönlendirir; dönüş PrRoute (out->route ile aynı). */
uint8_t protocol_route(const FrameView *v, uint16_t session, uint32_t t_rx_us, ProtoOut *out);
size_t proto_ack(uint8_t out[6], uint16_t seq, uint8_t type, uint8_t result, uint16_t info);   // ACK yükü (6 B)
size_t proto_nack(uint8_t out[4], uint16_t seq, uint8_t type, uint8_t reason);                // NACK yükü (4 B)

#endif
