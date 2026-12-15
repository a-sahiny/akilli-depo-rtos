/* frame.c host testi (HT-FR-01..14, 13_Test_Plani). Gerçek frame.c ve crc16.c derlenir.
   Test koşulları:
   01 Tek çerçeve 1..7 baytlık parçalarla: her parça boyunda tam bir FRAME_OK, alanlar doğru
   02 LEN 117 (en uzun yük) geçer
   03 LEN 118: FRAME_ERR_LEN, yük tampona kopyalanmaz, ardındaki baytlar çöp sayılır
   04 LEN 255: FRAME_ERR_LEN, hemen ardındaki sağlam çerçeve kaçırılmaz
   05 CRC bozuk (CRC baytı ya da yük baytı): FRAME_ERR_CRC, FRAME_OK yok
   06 Yükte A5 5A: çerçeve bozulmaz, yeniden senkron olmaz
   07 A5 A5 5A: ikinci A5 başlangıç sayılır, ilk A5 çöp
   08 Bozuk + bitişik sağlam: CRC bozuk, LEN büyütülmüş (sağlamları yutar), iç içe iki bozuk,
      LEN > 117; her durumda sağlam çerçevelerin hepsi sırayla gelir; sonuç parça boyundan bağımsız
   09 19 ms ve 20 ms sessizlik yarım çerçeveyi bozmaz (sayaç sarmasında da)
   10 21 ms sessizlik yarım çerçeveyi atar: frame_tick ile de, doğrudan frame_push ile de
   11 Kayıp dönemi değişince yarım çerçeve atılır; HUNT durumunda dönem değişimi sayılmaz
   12 1000 ardışık çerçeve, rastgele 1..64 baytlık parçalar: hepsi sırayla, hata yok
   13 frame_encode en uzun (LEN 117 -> 128 B) ve en kısa (LEN 0 -> 11 B) çerçeve, alan dizilimi
   14 frame_encode kapasite yetersiz ya da LEN > 117 -> 0, çıkış tamponuna yazılmaz */
#include "frame.h"
#include "crc16.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

#define LOG_MAX 1100U

typedef struct
{
    FrameResult result;
    uint8_t ver;
    uint8_t type;
    uint8_t len;
    uint16_t session;
    uint16_t seq;
    uint8_t payload[FRAME_LEN_MAX];
} Event;

typedef struct
{
    Event ev[LOG_MAX];
    size_t count;
} Log;

static Log log_a;
static Log log_b;
static FrameRx rx;
static uint8_t stream[80000];

/* FrameSink: her sonucu kayda kopyalar; yük yalnız FRAME_OK'te gelir. */
static void record(void *ctx, const FrameView *v, FrameResult r)
{
    Log *log = ctx;
    assert(log->count < LOG_MAX);
    Event *e = &log->ev[log->count++];
    memset(e, 0, sizeof *e);
    e->result = r;
    e->ver = v->ver;
    e->type = v->type;
    e->len = v->len;
    e->session = v->session;
    e->seq = v->seq;
    if (r == FRAME_OK)
    {
        assert(v->payload != NULL);
        memcpy(e->payload, v->payload, v->len);
    }
    else
    {
        assert(v->payload == NULL);
    }
}

/* Yükü (seq + i) desenli bir çerçeve kodlar; uzunluğu döndürür. */
static size_t make(uint8_t *out, uint8_t type, uint16_t session, uint16_t seq, uint8_t len)
{
    uint8_t payload[FRAME_LEN_MAX];
    for (size_t i = 0; i < len; ++i)
    {
        payload[i] = (uint8_t)(seq + i);
    }
    size_t n = frame_encode(out, FRAME_MAX, type, session, seq, payload, len);
    assert(n == FRAME_HDR_LEN + len + FRAME_CRC_LEN);
    return n;
}

/* Elle bozulan çerçevelerde beklentinin basit kalması için: SYNC dışında A5 yok. */
static void assert_no_inner_a5(const uint8_t *f, size_t n)
{
    for (size_t i = 1; i < n; ++i)
    {
        assert(f[i] != FRAME_SYNC0);
    }
}

/* Akışı verilen parça boyuyla (0: tek parça) aynı zaman ve dönemle besler. */
static void feed(const uint8_t *data, size_t n, size_t chunk, uint32_t now, uint32_t epoch, Log *log)
{
    if (chunk == 0U)
    {
        chunk = n;
    }
    for (size_t pos = 0; pos < n; pos += chunk)
    {
        size_t k = (n - pos < chunk) ? (n - pos) : chunk;
        frame_push(&rx, &data[pos], k, now, epoch, record, log);
    }
}

/* Kayıttaki olayın beklenen sağlam çerçeve olduğunu doğrular. */
static void expect_ok(const Event *e, uint8_t type, uint16_t session, uint16_t seq, uint8_t len)
{
    assert(e->result == FRAME_OK);
    assert(e->ver == FRAME_VER);
    assert(e->type == type);
    assert(e->session == session);
    assert(e->seq == seq);
    assert(e->len == len);
    for (size_t i = 0; i < len; ++i)
    {
        assert(e->payload[i] == (uint8_t)(seq + i));
    }
}

static void reset(Log *log)
{
    frame_rx_init(&rx);
    log->count = 0;
}

static void test_01_chunks(void)
{
    uint8_t f[FRAME_MAX];
    size_t n = make(f, 0x05, 0x1234, 0x0102, 3);
    for (size_t chunk = 1; chunk <= 7; ++chunk)
    {
        reset(&log_a);
        feed(f, n, chunk, 100, 0, &log_a);
        assert(log_a.count == 1);
        expect_ok(&log_a.ev[0], 0x05, 0x1234, 0x0102, 3);
        assert(rx.frames_ok == 1);
        assert(rx.crc_err == 0 && rx.len_err == 0 && rx.junk_bytes == 0 && rx.resyncs == 0);
    }
}

static void test_02_len117(void)
{
    uint8_t f[FRAME_MAX];
    size_t n = make(f, 0x06, 0x0001, 0x0203, FRAME_LEN_MAX);
    assert(n == FRAME_MAX);
    reset(&log_a);
    feed(f, n, 0, 100, 0, &log_a);
    assert(log_a.count == 1);
    expect_ok(&log_a.ev[0], 0x06, 0x0001, 0x0203, FRAME_LEN_MAX);
}

static void test_03_len118_no_copy(void)
{
    uint8_t f[5 + 20] = { FRAME_SYNC0, FRAME_SYNC1, FRAME_VER, 0x10, 118 };
    memset(&f[5], 0x11, 20);
    reset(&log_a);
    memset(&rx.buf[5], 0xEE, FRAME_MAX - 5);      // nöbetçi: yük baytı yazılırsa bozulur
    feed(f, sizeof f, 0, 100, 0, &log_a);
    assert(log_a.count == 1);
    assert(log_a.ev[0].result == FRAME_ERR_LEN);
    assert(log_a.ev[0].len == 118);
    assert(rx.len_err == 1);
    for (size_t i = 5; i < FRAME_MAX; ++i)
    {
        assert(rx.buf[i] == 0xEE);
    }
    assert(rx.junk_bytes == 20);                   // ret sonrası yük baytları senkron aramada atlanır
    assert(rx.frames_ok == 0);
}

static void test_04_len255_then_good(void)
{
    uint8_t s[64] = { FRAME_SYNC0, FRAME_SYNC1, FRAME_VER, 0x10, 255 };
    size_t n = 5;
    n += make(&s[n], 0x07, 0x0BCD, 0x0001, 2);
    for (size_t chunk = 0; chunk <= 7; ++chunk)
    {
        reset(&log_a);
        feed(s, n, chunk, 100, 0, &log_a);
        assert(log_a.count == 2);
        assert(log_a.ev[0].result == FRAME_ERR_LEN);
        expect_ok(&log_a.ev[1], 0x07, 0x0BCD, 0x0001, 2);
    }
}

static void test_05_bad_crc(void)
{
    uint8_t f[FRAME_MAX];
    size_t n = make(f, 0x08, 0x2222, 0x0010, 4);
    f[n - 1] ^= 0x01;                              // CRC'nin düşük baytı
    reset(&log_a);
    feed(f, n, 0, 100, 0, &log_a);
    assert(log_a.count == 1 && log_a.ev[0].result == FRAME_ERR_CRC);
    assert(rx.crc_err == 1 && rx.frames_ok == 0);

    n = make(f, 0x08, 0x2222, 0x0010, 4);
    f[FRAME_HDR_LEN + 1] ^= 0x40;                  // yük baytı
    reset(&log_a);
    feed(f, n, 0, 100, 0, &log_a);
    assert(log_a.count == 1 && log_a.ev[0].result == FRAME_ERR_CRC);
    assert(rx.frames_ok == 0);
}

static void test_06_sync_in_payload(void)
{
    const uint8_t payload[] = { 0xA5, 0x5A, 0xA5, 0x5A, 0x00 };
    uint8_t f[FRAME_MAX];
    size_t n = frame_encode(f, sizeof f, 0x09, 0x0101, 0x0002, payload, sizeof payload);
    assert(n == 16);
    for (size_t chunk = 0; chunk <= 7; ++chunk)
    {
        reset(&log_a);
        feed(f, n, chunk, 100, 0, &log_a);
        assert(log_a.count == 1 && log_a.ev[0].result == FRAME_OK);
        assert(memcmp(log_a.ev[0].payload, payload, sizeof payload) == 0);
        assert(rx.resyncs == 0);
    }
}

static void test_07_double_a5(void)
{
    uint8_t s[64] = { FRAME_SYNC0 };
    size_t n = 1;
    n += make(&s[n], 0x0A, 0x0303, 0x0004, 1);
    reset(&log_a);
    feed(s, n, 0, 100, 0, &log_a);
    assert(log_a.count == 1);
    expect_ok(&log_a.ev[0], 0x0A, 0x0303, 0x0004, 1);
    assert(rx.junk_bytes == 1);

    uint8_t t[64] = { FRAME_SYNC0, FRAME_SYNC0 };
    n = 2;
    n += make(&t[n], 0x0A, 0x0303, 0x0004, 1);
    reset(&log_a);
    feed(t, n, 1, 100, 0, &log_a);
    assert(log_a.count == 1 && log_a.ev[0].result == FRAME_OK);
    assert(rx.junk_bytes == 2);
}

/* 08 için: akışı tek parça ve 1..7 baytlık parçalarla besler, kayıtların aynı olduğunu doğrular. */
static void feed_all_chunkings(const uint8_t *s, size_t n)
{
    reset(&log_a);
    feed(s, n, 0, 100, 0, &log_a);
    for (size_t chunk = 1; chunk <= 7; ++chunk)
    {
        reset(&log_b);
        feed(s, n, chunk, 100, 0, &log_b);
        assert(log_b.count == log_a.count);
        assert(memcmp(log_b.ev, log_a.ev, log_a.count * sizeof(Event)) == 0);
    }
}

static void test_08_bad_then_good(void)
{
    uint8_t s[256];
    size_t n;
    size_t start[6];

    /* a. CRC bozuk + bitişik sağlam */
    n = make(s, 0x0B, 0x0404, 0x0001, 3);
    s[n - 1] ^= 0x01;
    n += make(&s[n], 0x0B, 0x0404, 0x0002, 3);
    feed_all_chunkings(s, n);
    assert(log_a.count == 2 && log_a.ev[0].result == FRAME_ERR_CRC);
    expect_ok(&log_a.ev[1], 0x0B, 0x0404, 0x0002, 3);

    /* b. LEN 3 -> 50: bozuk çerçeve dört sağlamın üç buçuğunu yutar; yeniden besleme hepsini kurtarır */
    n = 0;
    for (int i = 0; i < 5; ++i)
    {
        start[i] = n;
        n += make(&s[n], 0x0C, 0x0505, (uint16_t)(0x10 + i), 3);
        assert_no_inner_a5(&s[start[i]], n - start[i]);
    }
    s[start[0] + 4] = 50;
    feed_all_chunkings(s, n);
    assert(log_a.count == 5 && log_a.ev[0].result == FRAME_ERR_CRC);
    for (int i = 1; i < 5; ++i)
    {
        expect_ok(&log_a.ev[i], 0x0C, 0x0505, (uint16_t)(0x10 + i), 3);
    }
    assert(rx.crc_err == 1);

    /* c. İç içe: LEN 60'lık bozuk çerçevenin yeniden beslenen baytlarında LEN 20'lik ikinci bozuk */
    n = 0;
    for (int i = 0; i < 6; ++i)
    {
        start[i] = n;
        n += make(&s[n], 0x0D, 0x0606, (uint16_t)(0x20 + i), 3);
        assert_no_inner_a5(&s[start[i]], n - start[i]);
    }
    s[start[0] + 4] = 60;
    s[start[1] + 4] = 20;
    feed_all_chunkings(s, n);
    assert(log_a.count == 6);
    assert(log_a.ev[0].result == FRAME_ERR_CRC && log_a.ev[1].result == FRAME_ERR_CRC);
    for (int i = 2; i < 6; ++i)
    {
        expect_ok(&log_a.ev[i], 0x0D, 0x0606, (uint16_t)(0x20 + i), 3);
    }
    assert(rx.crc_err == 2 && rx.resyncs == 2);

    /* d. LEN > 117'ye bozulmuş + bitişik sağlam */
    n = make(s, 0x0E, 0x0707, 0x0030, 3);
    s[4] = 200;
    start[1] = n;
    n += make(&s[n], 0x0E, 0x0707, 0x0031, 3);
    feed_all_chunkings(s, n);
    assert(log_a.count == 2 && log_a.ev[0].result == FRAME_ERR_LEN);
    expect_ok(&log_a.ev[1], 0x0E, 0x0707, 0x0031, 3);
}

/* Çerçeveyi 6 + kalan olarak iki zamanda verir; ara sessizlik gap ms. */
static void split_feed(uint32_t t0, uint32_t gap, int use_tick)
{
    uint8_t f[FRAME_MAX];
    size_t n = make(f, 0x0F, 0x0808, 0x0040, 4);
    assert_no_inner_a5(f, n);
    reset(&log_a);
    frame_push(&rx, f, 6, t0, 0, record, &log_a);
    if (use_tick)
    {
        frame_tick(&rx, t0 + gap, 0);
    }
    frame_push(&rx, &f[6], n - 6, t0 + gap, 0, record, &log_a);
}

static void test_09_silence_19_20(void)
{
    const uint32_t t0s[] = { 1000U, 0xFFFFFFF0U };  // ikincisi sayaç sarmasını sınar
    for (size_t k = 0; k < 2; ++k)
    {
        for (uint32_t gap = 19; gap <= FRAME_IDLE_MS; ++gap)
        {
            for (int use_tick = 0; use_tick <= 1; ++use_tick)
            {
                split_feed(t0s[k], gap, use_tick);
                assert(log_a.count == 1 && log_a.ev[0].result == FRAME_OK);
                assert(rx.frame_timeouts == 0);
            }
        }
    }
}

static void test_10_silence_21(void)
{
    for (int use_tick = 0; use_tick <= 1; ++use_tick)
    {
        split_feed(0xFFFFFFF5U, FRAME_IDLE_MS + 1U, use_tick);
        assert(log_a.count == 0);
        assert(rx.frame_timeouts == 1);
        assert(rx.junk_bytes == 9);                // 15 baytlık çerçevenin kalan 9 baytı
    }

    uint8_t f[FRAME_MAX];
    size_t n = make(f, 0x0F, 0x0808, 0x0041, 4);
    frame_push(&rx, f, n, 5000, 0, record, &log_a);
    assert(log_a.count == 1 && log_a.ev[0].result == FRAME_OK);
}

static void test_11_loss_epoch(void)
{
    uint8_t f[FRAME_MAX];
    size_t n = make(f, 0x10, 0x0909, 0x0050, 4);
    assert_no_inner_a5(f, n);

    /* frame_tick ile */
    reset(&log_a);
    frame_push(&rx, f, 6, 100, 7, record, &log_a);
    frame_tick(&rx, 101, 8);
    frame_push(&rx, &f[6], n - 6, 101, 8, record, &log_a);
    assert(log_a.count == 0 && rx.frame_loss_drop == 1 && rx.frame_timeouts == 0);

    /* doğrudan frame_push ile */
    reset(&log_a);
    frame_push(&rx, f, 6, 100, 7, record, &log_a);
    frame_push(&rx, &f[6], n - 6, 101, 8, record, &log_a);
    assert(log_a.count == 0 && rx.frame_loss_drop == 1);

    /* HUNT'ta dönem değişimi sayılmaz; yeni dönemle gelen çerçeve geçer */
    frame_tick(&rx, 102, 9);
    frame_push(&rx, f, n, 102, 9, record, &log_a);
    assert(log_a.count == 1 && log_a.ev[0].result == FRAME_OK);
    assert(rx.frame_loss_drop == 1);
}

static void test_12_thousand(void)
{
    size_t n = 0;
    for (uint32_t i = 0; i < 1000U; ++i)
    {
        n += make(&stream[n], (uint8_t)(0x01 + i % 0x7F), 0x4242, (uint16_t)i, (uint8_t)(i % (FRAME_LEN_MAX + 1U)));
        assert(n < sizeof stream - FRAME_MAX);
    }

    reset(&log_a);
    uint32_t lcg = 12345U;                         // sabit tohum: aynı parçalama her koşuda
    size_t pos = 0;
    uint32_t now = 0;
    while (pos < n)
    {
        lcg = lcg * 1103515245U + 12345U;
        size_t k = 1U + (lcg >> 16) % 64U;
        if (k > n - pos)
        {
            k = n - pos;
        }
        frame_push(&rx, &stream[pos], k, now, 0, record, &log_a);
        frame_tick(&rx, now, 0);
        pos += k;
        now += 1U;
    }

    assert(log_a.count == 1000);
    for (uint32_t i = 0; i < 1000U; ++i)
    {
        expect_ok(&log_a.ev[i], (uint8_t)(0x01 + i % 0x7F), 0x4242, (uint16_t)i, (uint8_t)(i % (FRAME_LEN_MAX + 1U)));
    }
    assert(rx.frames_ok == 1000 && rx.crc_err == 0 && rx.len_err == 0);
    assert(rx.junk_bytes == 0 && rx.resyncs == 0 && rx.frame_timeouts == 0);
}

static void test_13_encode_bounds(void)
{
    uint8_t f[FRAME_MAX];
    uint8_t payload[FRAME_LEN_MAX];
    memset(payload, 0x3C, sizeof payload);

    size_t n = frame_encode(f, FRAME_MAX, 0x81, 0xBEEF, 0xCAFE, payload, FRAME_LEN_MAX);
    assert(n == FRAME_MAX);
    assert(f[0] == FRAME_SYNC0 && f[1] == FRAME_SYNC1 && f[2] == FRAME_VER);
    assert(f[3] == 0x81 && f[4] == FRAME_LEN_MAX);
    assert(f[5] == 0xBE && f[6] == 0xEF && f[7] == 0xCA && f[8] == 0xFE);
    uint16_t crc = crc16_ccitt(&f[2], 7U + FRAME_LEN_MAX);
    assert(f[126] == (uint8_t)(crc >> 8) && f[127] == (uint8_t)crc);

    n = frame_encode(f, 11, 0x01, 0x0000, 0x0001, NULL, 0);
    assert(n == 11);
    assert(f[4] == 0);
    reset(&log_a);
    feed(f, n, 1, 100, 0, &log_a);
    assert(log_a.count == 1 && log_a.ev[0].result == FRAME_OK && log_a.ev[0].len == 0);
}

static void test_14_encode_capacity(void)
{
    uint8_t f[200];
    uint8_t payload[FRAME_LEN_MAX + 1U];
    memset(payload, 0x3C, sizeof payload);
    memset(f, 0xEE, sizeof f);

    assert(frame_encode(f, FRAME_MAX - 1U, 0x81, 1, 1, payload, FRAME_LEN_MAX) == 0);
    assert(frame_encode(f, sizeof f, 0x81, 1, 1, payload, FRAME_LEN_MAX + 1U) == 0);
    assert(frame_encode(f, 10, 0x81, 1, 1, NULL, 0) == 0);
    for (size_t i = 0; i < sizeof f; ++i)
    {
        assert(f[i] == 0xEE);                      // red durumunda hiçbir bayt yazılmaz
    }
}

int main(void)
{
    test_01_chunks();
    test_02_len117();
    test_03_len118_no_copy();
    test_04_len255_then_good();
    test_05_bad_crc();
    test_06_sync_in_payload();
    test_07_double_a5();
    test_08_bad_then_good();
    test_09_silence_19_20();
    test_10_silence_21();
    test_11_loss_epoch();
    test_12_thousand();
    test_13_encode_bounds();
    test_14_encode_capacity();

    printf("PASS frame (HT-FR-01..14)\n");
    return 0;
}
