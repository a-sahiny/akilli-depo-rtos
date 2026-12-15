/* Bring-up mesajları (docs/18_Bringup, 08_Protokol 4): HELLO / HELLO_RSP ve yalnız bring-up derlemesindeki
   TEST_REQ / TEST_RSP yüklerinin kodlanması. Saf modül: çerçeve başlığını frame.c kurar, burada yalnız yük var.
   Kart (bringup.c) ve host testi (HT-BM) aynı kaynağı derler. */
#ifndef BRINGUP_MSG_H
#define BRINGUP_MSG_H

#include <stddef.h>
#include <stdint.h>

#define MSG_HELLO          0x01U
#define MSG_TEST_REQ       0x0CU    // PC -> Kart, yalnız APP_PROFILE_BRINGUP
#define MSG_HELLO_RSP      0x81U
#define MSG_TEST_RSP       0x8FU    // Kart -> PC, yalnız APP_PROFILE_BRINGUP

#define HELLO_LEN          3U       // client, proto_ver, flags
#define HELLO_RSP_LEN      28U      // 08_Protokol 4.2
#define TEST_REQ_MIN       2U       // test, op
#define TEST_RSP_HDR       3U       // test, op, status
#define MSG_PAYLOAD_MAX    117U     // FRAME_LEN_MAX ile aynı (frame.h)

/* HELLO_RSP flags bitleri (08_Protokol 4.2; b4 bring-up eki) */
#define HELLO_FLAG_MAINT       0x01U
#define HELLO_FLAG_WDG_FREEZE  0x02U
#define HELLO_FLAG_FAULT_INJ   0x04U
#define HELLO_FLAG_PRIO_LAB    0x08U
#define HELLO_FLAG_BRINGUP     0x10U

typedef enum
{
    TEST_CLOCK = 1,             // HW-01
    TEST_LINK,                  // HW-02 sayaçları
    TEST_SDRAM,                 // HW-03
    TEST_LTDC,                  // HW-04
    TEST_DMA2D,                 // HW-05
    TEST_IMU,                   // HW-06
    TEST_SOAK,                  // HW-07: DMA + önbellek, UART yankısı
    TEST_RESET,                 // HW-08
    TEST_DISPLAY,               // LCD-D1/D2: ekran modülü sayaçları (yoksa NO_DEVICE)
    TEST_SEIS,                  // A-21: op 0 CAL, 1 A_FULL ölçümü, 2 IMU sayaçları
    TEST_TASKS                  // ARCH-03, PF-06: task stack boşlukları ve heap
} TestId;

typedef enum
{
    TST_OK = 0,
    TST_FAIL,                   // test koştu, ölçüt tutmadı ya da donanım hatası
    TST_BAD_ARG,                // bilinmeyen test/op ya da eksik argüman
    TST_BUSY,                   // uzun bir test zaten sürüyor
    TST_NO_DEVICE,              // IMU yok gibi
    TST_STARTED                 // uzun test kabul edildi; sonuç ayrı TEST_RSP ile gelir
} TestStatus;

typedef struct
{
    char fw_name[12];           // "akilli-depo" + '\0'
    uint8_t fw_ver[3];          // büyük, küçük, yama
    uint8_t board;              // 0x46 ('F')
    uint32_t baud;
    uint16_t tick_hz;
    uint8_t map_ver;
    uint8_t mode;
    uint8_t reset_flags;        // RCC_CSR üst baytı
    uint8_t prev_reason;
    uint8_t boot_streak;
    uint8_t flags;              // HELLO_FLAG_*
} HelloRsp;

typedef struct
{
    uint8_t client;             // 'P'
    uint8_t proto_ver;
    uint8_t flags;
} HelloReq;

typedef struct
{
    uint8_t test;
    uint8_t op;
    const uint8_t *arg;         // yükün içini gösterir: yalnız sink çağrısı süresince geçerli
    uint8_t arg_len;
} TestReq;

/* Taşmayı sona kadar taşıyan yük yazıcısı: taşarsa ok = 0 olur, yazılan bayt eklenmez. */
typedef struct
{
    uint8_t buf[MSG_PAYLOAD_MAX];
    uint8_t len;
    uint8_t ok;
} MsgBuf;

int hello_parse(const uint8_t *p, uint8_t len, HelloReq *out);              // LEN 3 ise 1
size_t hello_rsp_encode(const HelloRsp *h, uint8_t out[HELLO_RSP_LEN]);     // her zaman 28
int test_req_parse(const uint8_t *p, uint8_t len, TestReq *out);            // LEN >= 2 ise 1

void msg_begin(MsgBuf *m);                                                  // boş, ok = 1
void msg_test_rsp(MsgBuf *m, uint8_t test, uint8_t op, uint8_t status);    // boş + 3 baytlık başlık
void msg_u8(MsgBuf *m, uint8_t v);
void msg_u16(MsgBuf *m, uint16_t v);                                        // büyük endian
void msg_u32(MsgBuf *m, uint32_t v);                                        // büyük endian
void msg_bytes(MsgBuf *m, const void *p, size_t n);

uint16_t msg_get_u16(const uint8_t *p);                                     // büyük endian okuma
uint32_t msg_get_u32(const uint8_t *p);

#endif
