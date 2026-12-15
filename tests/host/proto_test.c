/* A-03 doğrulama + A-04 tekrar algılama host testi: App/Src/{protocol,dedup,frame,crc16}.c.
   1) HT-PR-01..10 ve HT-DD-01..08.
   2) Kayıtlı bayt akışını çerçeve → doğrulama → tekrar algılama zincirinden geçirir, her çerçevenin sonucunu yazar
      (HT-PR-12: test_pr_js.js aynı akışı JS eşinden geçirir ve karşılaştırır).
   Kullanım: proto_test [<pr_stream.txt> <pr_c_out.txt>] */
#include "dedup.h"
#include "protocol.h"

#include "crc16.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static unsigned checks;

static void check(int ok, const char *id, const char *what)
{
    if (!ok)
    {
        fprintf(stderr, "FAIL %s: %s\n", id, what);
        exit(1);
    }
    ++checks;
}

static FrameView view(uint8_t ver, uint8_t type, uint8_t len, uint16_t session, uint16_t seq, const uint8_t *p)
{
    FrameView v;

    v.ver = ver;
    v.type = type;
    v.len = len;
    v.session = session;
    v.seq = seq;
    v.payload = p;
    return v;
}

static void test_protocol(void)
{
    static const uint8_t z[117] = { 0 };
    ProtoOut o;
    FrameView v;

    /* HT-PR-01 sürüm: iç protokol 1; 2 (şifreli zarf link_sec'te açılır, buraya gelmez) ve 3 atılır */
    v = view(2, P2B_EVENT, 8, 0x1234, 1, z);
    check((protocol_route(&v, 0x1234, 0, &o) == PR_DROP_VER) && (o.nack == 0U), "HT-PR-01", "VER 2: at, NACK yok");
    v = view(3, P2B_EVENT, 8, 0x1234, 1, z);
    check((protocol_route(&v, 0x1234, 0, &o) == PR_DROP_VER) && (o.nack == 0U), "HT-PR-01", "VER 3: at, NACK yok");

    /* HT-PR-02 bilinmeyen tip */
    const uint8_t bad[4] = { 0x00, 0x10, 0x55, 0x81 };
    for (unsigned i = 0; i < 4U; ++i)
    {
        v = view(1, bad[i], 2, 0x1234, 1, z);
        check((protocol_route(&v, 0x1234, 0, &o) == PR_NACK) && (o.nack == NACK_UNKNOWN_TYPE), "HT-PR-02", "NACK UNKNOWN_TYPE");
    }

    /* HT-PR-03 uzunluk tablosu: her tipte min-1, min, max, max+1 */
    static const uint8_t mn[16] = { 0, 3, 7, 12, 8, 4, 5, 2, 1, 11, 5, 2, 16, 4, 2, 2 };
    static const uint8_t mx[16] = { 0, 3, 117, 20, 8, 4, 8, 2, 1, 12, 5, 2, 16, 4, 2, 2 };   // CONFIG 12: fleet (K-25); SENSOR 20 (A4); JOB 8 (A9)
    for (uint8_t t = 1; t <= P2B_GOTO; ++t)
    {
        check(proto_len_ok(t, mn[t]) == 1, "HT-PR-03", "LEN min geçer");
        check(proto_len_ok(t, mx[t]) == 1, "HT-PR-03", "LEN max geçer");
        check(proto_len_ok(t, (uint8_t)(mn[t] - 1U)) == 0, "HT-PR-03", "LEN min-1 BAD_LEN");
        if (mx[t] < 117U)
        {
            check(proto_len_ok(t, (uint8_t)(mx[t] + 1U)) == 0, "HT-PR-03", "LEN max+1 BAD_LEN");
        }
    }
    v = view(1, P2B_JOB, 6, 0x1234, 1, z);
    check((protocol_route(&v, 0x1234, 0, &o) == PR_NACK) && (o.nack == NACK_BAD_LEN), "HT-PR-03", "JOB LEN 6: NACK BAD_LEN");
    check((proto_len_ok(P2B_JOB, 7) == 0) && (proto_len_ok(P2B_SENSOR, 13) == 0) && (proto_len_ok(P2B_SENSOR, 19) == 0), "HT-PR-03",
          "iki biçimli tipte ara uzunluk BAD_LEN (JOB 5 / 8, SENSOR 12 / 20)");

    /* HT-PR-04 HELLO oturumdan bağımsız */
    v = view(1, P2B_HELLO, 3, 0, 7, (const uint8_t[]){ 'P', 1, 0 });
    check((protocol_route(&v, 0x1234, 0, &o) == PR_HELLO) && (o.cmd.seq == 7U) && (o.cmd.p[0] == 'P'), "HT-PR-04", "HELLO oturum 0");
    v = view(1, P2B_HELLO, 3, 0x9999, 7, (const uint8_t[]){ 'P', 1, 0 });
    check(protocol_route(&v, 0x1234, 0, &o) == PR_HELLO, "HT-PR-04", "HELLO başka oturum");

    /* HT-PR-05 eski oturumlu SENSOR sessiz; HT-PR-06 komut STALE_SESSION */
    v = view(1, P2B_SENSOR, 12, 0x1111, 1, z);
    check((protocol_route(&v, 0x1234, 0, &o) == PR_DROP_STALE) && (o.nack == 0U), "HT-PR-05", "SENSOR eski oturum: sessiz");
    v = view(1, P2B_DIAG, 4, 0x1111, 1, z);
    check((protocol_route(&v, 0x1234, 0, &o) == PR_DROP_STALE) && (o.nack == 0U), "HT-PR-05", "DIAG eski oturum: sessiz");
    v = view(1, P2B_EVENT, 8, 0x1111, 1, z);
    check((protocol_route(&v, 0x1234, 0, &o) == PR_NACK) && (o.nack == NACK_STALE_SESSION), "HT-PR-06", "EVENT eski oturum");
    v = view(1, P2B_HELLO, 2, 0x1111, 1, z);
    check((protocol_route(&v, 0x1234, 0, &o) == PR_NACK) && (o.nack == NACK_BAD_LEN), "HT-PR-06", "sıra: LEN oturumdan önce");

    /* HT-PR-07 SENSOR büyük endian */
    const uint8_t s[12] = { 3, 0x12, 0x34, 1, 22, 125, 2, 5, 9, 7, 60, 0x05 };
    v = view(1, P2B_SENSOR, 12, 0x1234, 9, s);
    check(protocol_route(&v, 0x1234, 0, &o) == PR_SENSOR, "HT-PR-07", "SENSOR");
    check((o.sensor.robot == 3U) && (o.sensor.robot_seq == 0x1234U) && (o.sensor.loc_kind == 1U) && (o.sensor.loc_id == 22U) &&
          (o.sensor.progress == 125U) && (o.sensor.toward == 2U) && (o.sensor.state == 5U) && (o.sensor.grant_gen_seen == 9U) &&
          (o.sensor.stop_gen_seen == 7U) && (o.sensor.speed_pct == 60U) && (o.sensor.flags == 5U), "HT-PR-07", "alanlar");
    check((o.sensor.x_cm == 0U) && (o.sensor.y_cm == 0U) && (o.sensor.speed_cmps == 0U), "HT-PR-07", "12 B: konum 0");
    const uint8_t s20[20] = { 3, 0x12, 0x35, 1, 22, 125, 2, 5, 9, 7, 60, 0x05, 0x0C, 0x80, 0x05, 0xDC, 0x01, 0x0E, 0x01, 0x90 };
    v = view(1, P2B_SENSOR, 20, 0x1234, 10, s20);
    check((protocol_route(&v, 0x1234, 0, &o) == PR_SENSOR) && (o.sensor.robot_seq == 0x1235U) && (o.sensor.x_cm == 3200U) &&
          (o.sensor.y_cm == 1500U) && (o.sensor.heading_deg == 270U) && (o.sensor.speed_cmps == 400U), "HT-PR-07", "20 B: x, y, yön, hız (A4)");
    v = view(1, P2B_DIAG, 4, 0x1234, 11, (const uint8_t[]){ 4, DF_MOTOR | DF_COMM, 0x01, 0x90 });
    check((protocol_route(&v, 0x1234, 0, &o) == PR_DIAG) && (o.diag.robot == 4U) && (o.diag.faults == 0x09U) && (o.diag.vmax_cmps == 400U),
          "HT-PR-07", "DIAG robot, arıza bitleri, en yüksek hız (A5, A8)");

    /* HT-PR-08 komut kopyası ve parmak izi */
    const uint8_t job[5] = { 0x01, 0x02, 0, 4, 1 };
    v = view(1, P2B_JOB, 5, 0x1234, 0xBEEF, job);
    check((protocol_route(&v, 0x1234, 777, &o) == PR_CMD) && (o.cmd.type == P2B_JOB) && (o.cmd.len == 5U) && (o.cmd.seq == 0xBEEFU) &&
          (o.cmd.t_rx_us == 777U) && (memcmp(o.cmd.p, job, 5) == 0), "HT-PR-08", "komut kopyalandı");
    check(proto_fp(0x31, (const uint8_t *)"23456789", 8) == 0x29B1U, "HT-PR-08", "parmak izi = CRC16(TYPE + yük): \"123456789\" → 0x29B1");
    const uint8_t job2[5] = { 0x01, 0x02, 0, 4, 0 };
    check(proto_fp(P2B_JOB, job, 5) != proto_fp(P2B_JOB, job2, 5), "HT-PR-08", "tek bayt farkı parmak izini değiştirir");

    /* HT-PR-09 ACK / NACK yükü */
    uint8_t a[6];
    uint8_t n[4];
    check((proto_ack(a, 0xBEEF, P2B_JOB, ACK_DUPLICATE, 0x0102) == 6U) && (a[0] == 0xBE) && (a[1] == 0xEF) && (a[2] == P2B_JOB) &&
          (a[3] == 1U) && (a[4] == 1U) && (a[5] == 2U), "HT-PR-09", "ACK 6 B");
    check((proto_nack(n, 0x0102, P2B_EVENT, NACK_SEQ_CONFLICT) == 4U) && (n[0] == 1U) && (n[1] == 2U) && (n[2] == P2B_EVENT) &&
          (n[3] == 4U), "HT-PR-09", "NACK 4 B");
    printf("PASS protocol HT-PR-01..09\n");
}

static void test_dedup(void)
{
    Dedup d;
    const DedupEntry *h;

    /* HT-DD-01..03 */
    dedup_init(&d);
    check(dedup_check(&d, 5, P2B_JOB, 0xAAAA, &h) == DD_NEW, "HT-DD-01", "boş: NEW");
    dedup_store(&d, 5, P2B_JOB, 0xAAAA, 0, ACK_APPLIED, 0);
    check((dedup_check(&d, 5, P2B_JOB, 0xAAAA, &h) == DD_REPLAY) && (h != NULL) && (h->nack == 0U) && (h->code == ACK_APPLIED), "HT-DD-02",
          "aynı SEQ + parmak izi: REPLAY, önceki cevap ACK");
    check(dedup_check(&d, 5, P2B_JOB, 0xAAAB, &h) == DD_CONFLICT, "HT-DD-03", "farklı yük: CONFLICT");
    check(dedup_check(&d, 5, P2B_EVENT, 0xAAAA, &h) == DD_CONFLICT, "HT-DD-03", "farklı tip: CONFLICT");

    /* HT-DD-04 33. kayıt en eskiyi ezer */
    dedup_init(&d);
    for (uint16_t s = 1; s <= 33U; ++s)
    {
        dedup_store(&d, s, P2B_EVENT, (uint16_t)(s * 7U), 0, ACK_APPLIED, 0);
    }
    check(dedup_check(&d, 1, P2B_EVENT, 7, &h) == DD_NEW, "HT-DD-04", "SEQ 1 düştü");
    check(dedup_check(&d, 2, P2B_EVENT, 14, &h) == DD_REPLAY, "HT-DD-04", "SEQ 2 duruyor");
    check(dedup_check(&d, 33, P2B_EVENT, 231, &h) == DD_REPLAY, "HT-DD-04", "SEQ 33 duruyor");

    /* HT-DD-05 SEQ sarması */
    dedup_init(&d);
    dedup_store(&d, 65535, P2B_EVENT, 1, 0, ACK_APPLIED, 0);
    check(dedup_check(&d, 0, P2B_EVENT, 1, &h) == DD_NEW, "HT-DD-05", "65535'ten sonra 0 yeni");
    dedup_store(&d, 0, P2B_EVENT, 2, 0, ACK_APPLIED, 0);
    check((dedup_check(&d, 65535, P2B_EVENT, 1, &h) == DD_REPLAY) && (dedup_check(&d, 0, P2B_EVENT, 2, &h) == DD_REPLAY), "HT-DD-05",
          "ikisi ayrı kayıt");

    /* HT-DD-06 en yeniden eskiye: aynı SEQ halkadan düşüp yeniden kaydedilmişse yenisi */
    dedup_init(&d);
    dedup_store(&d, 9, P2B_JOB, 0x0001, 0, ACK_APPLIED, 0);
    for (uint16_t s = 100; s < 131U; ++s)
    {
        dedup_store(&d, s, P2B_EVENT, 0, 0, ACK_APPLIED, 0);
    }
    dedup_store(&d, 9, P2B_JOB, 0x0002, 1, NACK_BAD_ARG, 0);    // halka doldu: ilk SEQ 9 ezildi, yenisi yazıldı
    check((dedup_check(&d, 9, P2B_JOB, 0x0002, &h) == DD_REPLAY) && (h->nack == 1U) && (h->code == NACK_BAD_ARG), "HT-DD-06",
          "yeni kayıt bulunur; NACK cevabı da tekrarlanır (HT-DD-08)");

    /* HT-DD-07 yeni oturum */
    dedup_init(&d);
    check(dedup_check(&d, 9, P2B_JOB, 0x0002, &h) == DD_NEW, "HT-DD-07", "dedup_init: NEW");

    /* sayaçlar */
    dedup_init(&d);
    dedup_store(&d, 1, P2B_JOB, 1, 0, ACK_APPLIED, 0);
    (void)dedup_check(&d, 1, P2B_JOB, 1, &h);
    (void)dedup_check(&d, 1, P2B_JOB, 2, &h);
    check((d.replays == 1U) && (d.conflicts == 1U), "HT-DD-08", "replays 1, conflicts 1");
    printf("PASS dedup HT-DD-01..08\n");
}

/* ---------- zincir: bayt akışı → çerçeve → doğrulama → tekrar algılama (HT-PR-10, HT-PR-12) ---------- */
typedef struct
{
    FILE *o;
    uint16_t session;
    Dedup dd;
    unsigned frames;
} Chain;

/* ctrl'un yerine geçen sabit karar: JOB önceliği > 1 ise NACK BAD_ARG (ctrl aralık denetimi), diğerleri APPLIED. */
static void chain_sink(void *ctx, const FrameView *v, FrameResult r)
{
    Chain *c = ctx;
    ProtoOut o;

    ++c->frames;
    if (r != FRAME_OK)
    {
        fprintf(c->o, "E %d\n", (int)r);
        return;
    }
    uint8_t route = protocol_route(v, c->session, 0, &o);
    fprintf(c->o, "F %u %u %u %u", route, o.nack, v->type, v->seq);
    if (route == PR_CMD)
    {
        const DedupEntry *h;
        DedupResult dr = dedup_check(&c->dd, o.cmd.seq, o.cmd.type, o.cmd.fp, &h);

        if (dr == DD_NEW)
        {
            uint8_t nack = ((o.cmd.type == P2B_JOB) && (o.cmd.p[4] > 1U)) ? 1U : 0U;
            uint8_t code = nack ? (uint8_t)NACK_BAD_ARG : (uint8_t)ACK_APPLIED;

            dedup_store(&c->dd, o.cmd.seq, o.cmd.type, o.cmd.fp, nack, code, 0);
            fprintf(c->o, " N %u %u", nack, code);
        }
        else if (dr == DD_REPLAY)
        {
            fprintf(c->o, " R %u %u", h->nack, (h->nack == 0U) ? (unsigned)ACK_DUPLICATE : h->code);
        }
        else
        {
            fprintf(c->o, " C");
        }
    }
    else if (route == PR_SENSOR)
    {
        fprintf(c->o, " S %u %u", o.sensor.robot, o.sensor.robot_seq);
    }
    fprintf(c->o, "\n");
}

static unsigned replay(const char *in_path, const char *out_path)
{
    FILE *f = fopen(in_path, "r");
    Chain c;
    FrameRx fr;
    int session;
    unsigned t;
    unsigned n;
    uint8_t buf[512];

    check((f != NULL) && (fscanf(f, "%d", &session) == 1), "HT-PR-12", "akış dosyası");
    c.o = fopen(out_path, "w");
    check(c.o != NULL, "HT-PR-12", "çıktı dosyası");
    c.session = (uint16_t)session;
    c.frames = 0U;
    dedup_init(&c.dd);
    frame_rx_init(&fr);
    while (fscanf(f, "%u %u", &t, &n) == 2)
    {
        check(n <= sizeof(buf), "HT-PR-12", "parça çok uzun");
        for (unsigned i = 0; i < n; ++i)
        {
            int b;
            check(fscanf(f, "%d", &b) == 1, "HT-PR-12", "bayt");
            buf[i] = (uint8_t)b;
        }
        frame_push(&fr, buf, n, t, 0, chain_sink, &c);
    }
    fprintf(c.o, "Z %lu %lu %lu %lu %lu %lu %lu %lu\n", (unsigned long)fr.frames_ok, (unsigned long)fr.crc_err,
            (unsigned long)fr.len_err, (unsigned long)fr.frame_timeouts, (unsigned long)fr.junk_bytes, (unsigned long)fr.resyncs,
            (unsigned long)c.dd.replays, (unsigned long)c.dd.conflicts);
    fclose(f);
    fclose(c.o);
    return c.frames;
}

/* HT-PR-10: elle kurulan akış: HELLO, JOB, aynı JOB tekrarı, aynı SEQ farklı yük, bozuk CRC, eski oturum. */
static void test_chain(void)
{
    uint8_t s[600];
    size_t k = 0U;
    const uint8_t job[5] = { 0, 7, 0, 4, 0 };
    const uint8_t job_b[5] = { 0, 7, 0, 12, 0 };

    k += frame_encode(&s[k], sizeof(s) - k, P2B_HELLO, 0, 1, (const uint8_t[]){ 'P', 1, 0 }, 3);
    k += frame_encode(&s[k], sizeof(s) - k, P2B_JOB, 0x4242, 10, job, 5);
    k += frame_encode(&s[k], sizeof(s) - k, P2B_JOB, 0x4242, 10, job, 5);
    k += frame_encode(&s[k], sizeof(s) - k, P2B_JOB, 0x4242, 10, job_b, 5);
    k += frame_encode(&s[k], sizeof(s) - k, P2B_JOB, 0x4242, 11, job, 5);
    s[k - 1U] ^= 0xFFU;                         // CRC bozuk
    k += frame_encode(&s[k], sizeof(s) - k, P2B_EVENT, 0x1111, 12, (const uint8_t[]){ 1, 0, 1, 1, 22, 0, 0, 1 }, 8);

    FILE *tmp = tmpfile();
    check(tmp != NULL, "HT-PR-10", "geçici dosya");
    Chain c;
    FrameRx fr;
    c.o = tmp;
    c.session = 0x4242;
    c.frames = 0U;
    dedup_init(&c.dd);
    frame_rx_init(&fr);
    frame_push(&fr, s, k, 0, 0, chain_sink, &c);
    rewind(tmp);
    char line[6][64];
    for (int i = 0; i < 6; ++i)
    {
        check(fgets(line[i], sizeof(line[i]), tmp) != NULL, "HT-PR-10", "satır");
    }
    fclose(tmp);
    check(strncmp(line[0], "F 2 0 1 1", 9) == 0, "HT-PR-10", "HELLO → PR_HELLO");
    check(strncmp(line[1], "F 1 0 6 10 N 0 0", 16) == 0, "HT-PR-10", "JOB yeni → ACK APPLIED");
    check(strncmp(line[2], "F 1 0 6 10 R 0 1", 16) == 0, "HT-PR-10", "aynı JOB → ACK DUPLICATE, yan etki yok");
    check(strncmp(line[3], "F 1 0 6 10 C", 12) == 0, "HT-PR-10", "aynı SEQ farklı yük → SEQ_CONFLICT");
    check(strncmp(line[4], "E 2", 3) == 0, "HT-PR-10", "CRC bozuk → çerçeve hatası");
    check(strncmp(line[5], "F 3 3 4 12", 10) == 0, "HT-PR-10", "eski oturum EVENT → NACK STALE_SESSION");
    check((fr.frames_ok == 5U) && (fr.crc_err == 1U), "HT-PR-10", "5 sağlam, 1 CRC hatası");
    printf("PASS protocol HT-PR-10 (zincir: HELLO, JOB, tekrar, çakışma, bozuk CRC, eski oturum)\n");
}

int main(int argc, char **argv)
{
    test_protocol();
    test_dedup();
    test_chain();
    unsigned unit = checks;
    unsigned n = 0U;
    if (argc == 3)
    {
        n = replay(argv[1], argv[2]);
    }
    printf("PASS proto_test (%u kontrol, %u kayıtlı çerçeve sonucu)\n", unit, n);
    return 0;
}
