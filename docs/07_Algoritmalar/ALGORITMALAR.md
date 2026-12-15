# 07 · Algoritmalar (detaylı)

Her algoritmanın kimliği (A-xx), çalıştığı bağlam, girdisi/çıktısı, sınırları ve sözde kodu bu dosyadadır. Kodlama bu sözde koda göre yapılır; fonksiyon imzaları `06_Fonksiyonlar`'dadır. Saat: `now` = `xTaskGetTickCount()` (1 kHz, ms), `t_us` = TIM2 serbest sayacı. Tüm süre farkları `(uint32_t)(a - b)` ile alınır.

| Kimlik | Algoritma | Bağlam | Saf (host testli) |
|---|---|---|---|
| A-01 | UART RX boşaltma | ISR | Hayır (halka indeks hesabı saf yardımcı) |
| A-02 | Çerçeve durum makinesi + yeniden senkron | parser | **Evet** `frame.c` |
| A-03 | Doğrulama sırası ve yönlendirme | parser | **Evet** `protocol.c` |
| A-04 | Tekrar algılama (dedup) | ctrl | **Evet** `dedup.c` |
| A-05 | Ctrl turu | ctrl | Hayır |
| A-06 | Rezervasyon ve GRANT | ctrl | **Evet** `reserve.c` |
| A-07 | Olay uygulama + değişmez denetimi | ctrl | **Evet** `world.c` |
| A-08 | Rota planlayıcı | ctrl | **Evet** `planner.c` |
| A-09 | İş dağıtıcı + yaşlandırma | ctrl | **Evet** `dispatch.c` |
| A-10 | Kilitlenme önleme / tespit / çözüm / kurtarma isteği (K-24) | ctrl | **Evet** `deadlock.c` |
| A-11 | Uzlaşma (BOOT→SYNC→VALIDATE→READY) ve denetim senkronu | ctrl | **Evet** `reconcile.c` |
| A-12 | Robot yaşı → UNKNOWN / karantina | ctrl | **Evet** `world.c` |
| A-13 | STOP yolu | ctrl | Kısmen |
| A-14 | TX zamanlama, TX birikmesi ve bağlantı kaybı → SAFE | tx, ctrl | Kısmen (`link_policy.c` saf) |
| A-15 | Deprem tepkisi, engel ve yardımcı robot | ctrl | **Evet** `quake_ctrl.c` |
| A-16 | İz halkası | birçok task, tx | **Evet** `trace.c` |
| A-17 | Gecikme ölçümü | ISR, parser, ctrl | Kısmen |
| A-18 | Ekran çizim boru hattı | display | `10_Ekran`; animasyonlu sayfa `docs/19_Algoritmalar/A18_ekran/A18_ekran_boru_hatti.html` (06.12.2026) |
| A-19 | Sağlık politikası | supervisor | `09_Watchdog` |
| A-20 | CRC-16/CCITT-FALSE | her yerde | **Evet** `crc16.c` |
| A-21 | Sismik dedektör | imu | `11_IMU_Deprem` |
| A-22 | Şifreli bağlantı: AES-128-GCM zarf, el sıkışma, tekrar koruması (K-27) | parser (açar), tx (mühürler) | **Evet** `link_sec.c` |
| A-23 | Task süre ölçümü (K-29) | her task, tx (pencere) | **Evet** `task_stats.c` |

---

## A-01 · UART RX boşaltma (`uart_rx_drain`, ISR)

USART1 RX, DMA2 Stream2 dairesel 1024 B tampona (DTCM) yazar. `HAL_UARTEx_ReceiveToIdle_DMA` yarı dolu (HT), dolu (TC) ve hat boşta (IDLE) anlarında `HAL_UARTEx_RxEventCallback(huart, size)` çağırır. **`size` yalnız IDLE'da gerçek yazma konumudur;** HT'de sabit `RX_DMA_SIZE/2`, TC'de sabit `RX_DMA_SIZE` verilir. USART1 (IRQ 37) ve DMA2_S2 (IRQ 58) aynı öncelikte olduğundan ikisi birlikte beklerse IDLE önce işlenir; ardından gelen HT/TC'nin sabit değeri geri gitmiş görünür, sarma sanılır ve bir tur önceki baytlar yeniden verilir (kartta HW-07'de bulundu, `18_Bringup/hata_raporu` H-24). Bu yüzden konum her olayda canlı DMA sayacından (NDTR) okunur; `size` kullanılmaz.

```
uart_rx_drain():                                     // yalnız USART1 / DMA2_S2 ISR'ı (aynı NVIC önceliği 5)
    pos = (NDTR >= RX_DMA_SIZE) ? 0 : RX_DMA_SIZE - NDTR   // canlı yer (uart_rx_dma_pos); geç gelen olay en çok "yeni bayt yok" görür
    if pos == last_pos: return
    woken = pdFALSE
    n1 = (pos > last_pos) ? pos - last_pos : RX_DMA_SIZE - last_pos
    sent = xStreamBufferSendFromISR(rx_stream, &dma[last_pos], n1, &woken)
    if pos < last_pos and pos > 0:                    // sarma: ikinci parça
        sent += xStreamBufferSendFromISR(rx_stream, &dma[0], pos, &woken); n = n1 + pos
    else: n = n1
    if sent < n: rx_drops += n - sent; rx_loss_epoch++           // kayıp: parser yarım çerçeveyi atar
    rx_total += n
    if xQueueSendFromISR(rx_ts_q, &{rx_total, timer_us()}, &woken) != pdPASS: rx_ts_drops++
    last_pos = (pos == RX_DMA_SIZE) ? 0 : pos
    portYIELD_FROM_ISR(woken)

HAL_UART_ErrorCallback(USART1):                       // ORE / FE / NE
    rx_errors++; rx_loss_epoch++
    if HAL_UARTEx_ReceiveToIdle_DMA(...) != HAL_OK: rx_rearm_needed = 1     // DMA durdu; parser devralır
```

Sınırlar: tek çağrıda ≤ 1024 B; DMA tamponu 1 Mbaud'da 10,24 ms'de dolar, HT kesmesi 5,12 ms'de bir boşaltma garantiler. `rx_rearm_needed = 1` iken ISR artık RX'e dokunmaz; parser `uart_link_rx_restart()` çağırır (sahiplik bayrakla devredilir, iki yazar aynı anda olmaz). Test: `HT-RXR` (halka indeks hesabı), `HW-02`, `FI-01`.

## A-02 · Çerçeve durum makinesi (`frame_push`, parser, saf)

Durumlar: `HUNT_A5 → HUNT_5A → HEADER (7 B) → PAYLOAD (LEN B) → CRC (2 B)`. Çerçeve tamponu 128 B (`FrameRx.buf`). CRC VER'den itibaren artımlı hesaplanır. Kod: `App/Src/frame.c`, anlatım: `17_Yazilim/01_crc16_frame/`.

```
frame_push(fr, data, len, now, loss_epoch, sink, ctx):
    expire(fr, now, loss_epoch)                     // geç gelen bayt eski yarım çerçeveye eklenmez
    while rep'te bayt var ya da data bitmedi:       // önce yeniden beslenecekler, sonra yeni gelenler
        r = feed(fr, sıradaki bayt, loss_epoch)
        if r != NONE: say; sink(ctx, &view, r); r == OK ? başa dön : resync(fr)
    if len > 0: fr.last_ms = now

feed(fr, byte, epoch):                                     → NONE | FRAME_OK | FRAME_ERR_LEN | FRAME_ERR_CRC
    HUNT_A5: if byte == 0xA5: buf[0] = byte; n = 1; fr.epoch = epoch; state = HUNT_5A   else junk++
    HUNT_5A: if byte == 0x5A: append; state = HEADER; crc = 0xFFFF
             elif byte == 0xA5: junk++ (n = 1, aynı durumda kal)                     // A5 A5 5A
             else: junk += 2; başa dön                                               // bayt A5 değil, yeniden aranmaz
    HEADER:  append; crc_step
             if n == 5 and byte > 117: return ERR_LEN                               // LEN kopyalamadan önce
             if n == 9: state = (LEN == 0) ? CRC : PAYLOAD
    PAYLOAD: append; crc_step; if n == 9 + LEN: state = CRC
    CRC:     append; if iki bayt geldi: return (crc_be(buf[9+LEN]) == crc) ? FRAME_OK : ERR_CRC

resync(fr):                                         // kaybolan senkronu bir bayt kaydırarak arar
    i = buf[1..n) içinde ilk 0xA5 konumu; keep = n - i; resyncs++; başa dön
    keep == 0: dön
    rep'te okunmamış bayt varsa (yeniden besleme sürerken ikinci hata):
        çerçevenin bütün baytları rep'ten geldi, buf[0..n) == rep[rep_i-n .. rep_i)  → rep_i -= keep (geri sar)
    yoksa: rep = buf[i..n); rep_i = 0                // en çok 127 B (aynı konumda sıradaki aday denenirken 128 B, aşağıda)

expire(fr, now, loss_epoch):                        // frame_push başında ve frame_tick'te
    if state != HUNT_A5 and (uint32_t)(now - fr.last_ms) > FRAME_IDLE_MS (20):  frame_timeouts++; başa dön
    elif state != HUNT_A5 and loss_epoch != fr.epoch:                            frame_loss_drop++; başa dön
```

Neden yeniden besleme: yükte `A5 5A` geçebilir ya da bozuk bir çerçevenin içinde gerçek bir çerçevenin başı olabilir; bayt atlamak yerine bir kaydırıp tekrar aramak, sağlam çerçeveyi kaçırmamayı garanti eder. Özyineleme yoktur: her hata akışı en az bir bayt ilerletir, tek hatanın yeniden besleme maliyeti ≤ 127 bayttır. Hat maskesi açıkken (A1, aşağıda) bir hata aynı konumda bir sonraki adaya da geçebilir; o zaman çerçevenin bütün baytları (≤ 128 B, `rep` tamponu 11.12.2026'dan beri 128 B) yeniden beslenir.

**Hat maskesi ve aynı konumda aday sırası (A1, `08_Protokol` 2.4; H-110, 11.12.2026).** Şifreli bağlantıda senkron ve başlık maskelidir; alıcının 72 adayı (8 el sıkışma + 64 oturum sayaç sınıfı) vardır. Senkron 2 bayt olduğundan iki adayın maskeli senkronu aynı çıkabilir (bir oturumda ~%3,8). Önceden ilk tutan aday seçiliyor, başlık uymazsa bir bayt ilerleniyordu; aynı konumdaki ikinci adayın sınıfındaki çerçevelerin hepsi kayboluyordu. Şimdiki akış:

```
HUNT_5A:  c = sync_pair(buf[0], byte, cand_from) ; cand_from = 0          // yalnız bu konum için
          sync_pair(b0, b1, from): from'dan başlayarak senkronu tutan ilk aday (dizin sırası), en sonda maskesiz A5 5A, yoksa NONE
HEADER:   maskeli adayda VER ≠ 2, LEN > 101 ya da CTR / SEQ adayla uyuşmuyor → MISS
frame_push döngüsünde:
    r = feed(fr, bayt)
    retry = (r == ERR_CRC) ve next_cand(fr) ≠ NONE      // maskeli çerçeve CRC'de kaldı, aynı senkronda başka yorum var
    retry ise crc_held = 1                              // CRC hatası bekletilir: yanlış aday olabilir
    r == MISS ya da retry: mask_miss++ ; resync(fr)
    değilse r ≠ NONE: finish → crc_held = 0 ; sonuç bir kez sayılır, sink'e gider
next_cand(fr): çerçeve maskeliyse hattaki senkron (A5 5A XOR adayın bloğunun ilk iki baytı) için sync_pair(…, cand + 1), değilse NONE
crc_settle(fr): crc_held ise crc_err++ ; crc_held = 0  // zincir sağlam çerçeveyle bitmedi: gerçek bozulma bir kez sayılır
resync(fr):
    from = (next_cand ≠ NONE) ? cand + 1 : 0
    from == 0: crc_settle(fr)                           // bu konumda denenecek aday kalmadı
    buf'taki maske geri XOR'lanır (hattaki baytlar)
    from ≠ 0: i = 0 (buf[0..n) baştan beslenir) ; cand_from = from     // aynı konum, sıradaki aday
    from == 0: i = buf[1..n) içinde ilk olası başlangıç baytı           // eskisi gibi bir bayt ilerle
expire: zaman aşımı ve kayıp döneminde de crc_settle
```

Neden CRC hatası da sıradaki adayı dener: yanlış adayla açılan başlık rastlantıyla VER / LEN / CTR denetimini geçebilir, çerçeve ancak CRC'de kalır. Sıradaki aday denenmeseydi doğru adayın çerçevesi kaybolurdu. Hata hemen sayılsaydı sıradaki adayın sağlam çerçevesi yanında yersiz bir CRC hatası kalırdı (HT-CR-11); hiç sayılmasaydı hattaki gerçek bozulma görünmez olurdu (HT-CR-12). Bekletme ikisini de önler: zincir sağlam çerçeveyle biterse bekleyen hata silinir, bitmezse tek CRC hatası sayılır. Döngü sınırlıdır: her hata ya en az bir bayt ilerletir ya da aynı konumda daha büyük dizinli adaya geçer (bir konumda en çok 72 aday + maskesiz yorum). Yeni alanlar `FrameRx.cand_from` (aramanın başladığı aday), `FrameRx.crc_held`; yığın çerçevesi `frame_push` 72 → 80 B. JS eşi `tools/html/17_01_crc16_frame/fr_core.js` (`nextCand`, `crcSettle`), Python eşi `pc/protocol.py` `FrameReader` (bir konumdaki bütün yorumları sırayla dener; `mask_miss` ve bekletilen CRC sayımını konum kesinleşince yapar, böylece sonuç parça boyundan bağımsızdır ve C ile aynıdır). Testler HT-CR-10..12 (`08_Protokol` 2.4); depo dışında yapılan bağımsız fark testinde rastgele 5 000 ve çakışması zorlanmış 1 500 akışta C, JS ve Python'un bulduğu çerçeve, CRC / LEN sonucu ve `mask_miss` farkı 0 çıktı, çakışması zorlanmış akışlarda beklenen 31 596 çerçevenin hepsi bulundu (eski kod aynı akışlarda binlerce çerçeve kaçırıyordu).

Neden `frame_push` başında da `expire`: parser döngüsü `xStreamBufferReceive(…, 20 ms)` → `frame_push` → `frame_tick` sırasıyla döner. 25 ms'lik bir boşlukta ilk dönüş 20. ms'de boş gelir (`frame_tick`: 20 > 20 değil), sonraki dönüş 25. ms'deki baytla gelir ve `frame_tick`'ten önce `frame_push` çalışır. Denetim yalnız `frame_tick`'te olsaydı geç bayt eski yarım çerçeveye eklenirdi. Denetim iki yerde aynı fonksiyondur; çağrı sırasından bağımsızdır (`HT-FR-10` ikisini de sınar).

`FrameView` (sink'e verilen): `ver, type, len, session, seq, payload`. `payload` `FrameRx.buf` içini gösterir, yalnız sink çağrısı süresince geçerlidir; hatalı çerçevede `NULL` ve başlık alanları güvenilmez. Sink içinden `frame_push`/`frame_tick` çağrılmaz.

Test: `HT-FR-01..14` (1–7 baytlık parçalar, LEN 117/118/255, CRC bozuk, yükte A5 5A, A5 A5 5A, bozuk + bitişik sağlam (iç içe dahil, her parçalamada aynı sonuç), 19/20 ms sessizlik geçer, 21 ms atar (sayaç sarmasında da), kayıp dönemi, ardışık 1000 çerçeve, encode sınırları).

## A-03 · Doğrulama sırası ve yönlendirme (`protocol_route`, parser, saf)

```
FRAME_OK geldiğinde:
    1. VER == 1                    değilse: frame_err_ver++; NACK yok (biçim güvenilmez)
    2. TYPE bilinen P2B tip mi     değilse: NACK UNKNOWN_TYPE
    3. LEN, TYPE tablosunda mı     değilse: NACK BAD_LEN           (08_Protokol bölüm 6)
    4. SESSION:
         HELLO: kabul (0 olabilir)
         SENSOR/DIAG ve session != cur: sensor_stale++ ; sessizce at  (50 Hz × 8 NACK hattı doldurur)
         diğerleri ve session != cur: NACK STALE_SESSION
    5. Ayrıştır (alan aralıkları burada DEĞİL, ctrl'da: robot no, düğüm no) ; t_rx_us eşle (A-17)
    6. SENSOR → sensor_put: robotun bekleyen yuvası boşsa xQueueSend(sensor_q, 0) ;
                kuyruk dolu ya da yuva doluysa yuvaya yaz (eskisi varsa sensor_q_drop++)   // A19: konum kaybolmaz
       DIAG   → xQueueSend(diag_q, 0)      dolu: diag_q_drop++ ; at (100 ms'de yeniden gelir, A5/A19)
       KEY_SET → parser_key_set (kuyruğa girmez, A2)
       diğer   → xQueueSend(cmd_q, 0)       dolu: cmd_q_full++ ; güvenilir ise NACK BUSY
    her parser turunda: bekleyen yuvalar robot sırasıyla sensor_q'ya (sensor_flush) ; biri gittiyse BIT_INPUT
       başarılı gönderimden SONRA: xTaskNotifyIndexed(ctrl, 1, BIT_INPUT, eSetBits)
    NACK'ler → xQueueSend(tx_ctrl_q, 0) + xTaskNotifyIndexed(tx, 1, BIT_CTRL); dolu: tx_ctrl_full++
```

Neden alan aralığı ctrl'da: geçerliliği dünya durumuna bağlı (ör. "bu robot UNKNOWN mı") olan kontroller tek sahipte yapılır; parser yalnız biçimi doğrular.

## A-04 · Tekrar algılama (`dedup_check / dedup_store`, ctrl, saf)

```
DedupEntry { seq u16, type u8, fp u16 (CRC16 TYPE+yük), result u8 (ACK/NACK), info u16 }   // 32 kayıt halka

dedup_check(d, seq, type, fp):
    ara: e.seq == seq (en yeniden eskiye)
    bulunamadı               → NEW
    e.type == type, e.fp==fp → REPLAY(e)     // önceki cevap aynen; ACK ise result = DUPLICATE
    aksi                     → CONFLICT      // NACK SEQ_CONFLICT, yan etki yok
dedup_store(d, seq, type, fp, cevap): en eski kaydın üzerine yaz
yeni oturum → halka temizlenir
```

Pencere hesabı: PC tekrarları 150 ms aralıkla en çok 3 kez (450 ms). Güvenilir komut hızı en kötü ~30/s (deprem sonrası olay patlaması) → 32 kayıt ≥ 1 s pencere > 450 ms. Test: `HT-DD-01..08`, `FI-03`.

## A-05 · Ctrl turu (`ctrl_task`)

```
tick kancası (SysTick ISR, her 1 ms):                               // App/Src/app_isr.c → product_tick_isr
    if ++n == 10: n = 0 ; ctrl_ticks_given++ ; xTaskNotifyFromISR(ctrl, BIT_TICK, eSetBits)

ctrl_task:
seen = ctrl_ticks_given
for (;;)
{
    xTaskNotifyWait(0, BIT_INPUT | BIT_QUAKE | BIT_TICK, &bits, portMAX_DELAY)   // olay ya da kesmeden gelen tik
    ticks = ctrl_ticks_given - seen ; seen += ticks                  // bu tura düşen tik sayısı
    if health_recovery_pending(CTRL): ctrl_recover(); health_recovery_done(CTRL)       // 09_Watchdog
    if inject.ctrl_hang: health_pulse(CTRL, 0); continue                               // sahte heartbeat
    while xQueueReceive(cmd_q, &cmd, 0) == pdPASS: ctrl_apply_cmd(&cmd)               // tamamı (≤ 16)
    for k < 32 and xQueueReceive(sensor_q, &s, 0) == pdPASS: world_apply_sensor(&s)  // sınırlı (SENSOR_PER_TURN)
    for k < 8  and xQueueReceive(diag_q, &d, 0) == pdPASS: ctrl_on_diag(&d)          // SENSOR'lerden sonra (A19)
    ctrl_starve(starve_safe)            // A17: supervisor'ın açlık kararı; SAFE iken yeni JOB NACK BUSY
    if ticks > 0:                                                    // tik geldi
        ctrl_periodic(now)              // A-12 yaş, A-06 GRANT, A-13 STOP tekrar, A-14 bağlantı/TX, sync bütçesi
        every 10. tik (100 ms): dispatch_step (A-09), deadlock_step (A-10)
        if ticks > 1: ctrl_overrun += ticks - 1                      // tur bir tikten uzun: birikmiş tikler toplu işlenmez
    if world.dirty: world_view_build(&view) ; xQueueOverwrite(world_view_mb, &view) ; dirty = 0
    health_pulse(CTRL, 1)
}
```

Tik neden kesmeden (06.12.2026, TICK-01): önceki sürüm `wait = next_tick − now` hesaplayıp o kadar bekliyordu. Süre
okunduktan sonra, bloklamadan önce daha öncelikli bir task (şifreli çerçeveyi açan parser) çalışırken tick sınırı geçerse
bekleme bir tick sonra başlar, uyanma tam 1 ms geç olurdu (HIL'de 13 koşunun 5'inde görüldü). Tick kancası periyodu kesmenin
içinde başlatır; ctrl yalnız daha öncelikli task'ların süresi kadar gecikebilir. Ölçüm `12_Performans` 10.

Tur bütçesi (216 MHz): 16 komut × ~5 µs + 32 sensör × ~2 µs + periyodik ~50 µs + planlama (yalnız gerektiğinde, robot başına ~15 µs) → normal ≤ 0,3 ms, deprem sonrası en kötü ≤ 1 ms. `ctrl_turn_max` HEALTH sayfa B'de.

## A-06 · Rezervasyon ve GRANT (`reserve.c`, saf)

Yol modeli `04_Mimari` 2.1. Kaynak kaydı: `Res { state, owner, closed }`; engel yolun özelliğidir (`edge_obs[e]`). Robot konumu (kartın inancı): kutu/yuva, araç şeridi (yön d, şerit içi konum c) ya da güvenlik şeridi (d, c). Robot yalnız şu yerlerde durur: şeridin ya da güvenlik şeridinin **durma çizgisi** (kavşağa değdiği uç), istasyon kutusu (yükleme/teslim, YR'nin raf düğümü), park/üs yuvası. Kavşağın içinde beklenmez.

```
D = karar kutusu: şeritteyse şeridin sonundaki kavşak, kutudaysa kendisi
çıkış(u → v): koridor şeridi (yön başına), dar geçit (Z1/Z2, iki yön tek kaynak) ya da yuva (bağlantı yuvanın parçası)

zincir(cur, rota):                                       // rota = D'den sonraki düğümler
    need = []
    for nx in rota:
        X = çıkış(cur → nx) ; need += X
        if X dar geçit değil or cfg.deadlock_prevent == 0: dur
        need += nx ; cur = nx                            // dar bölge bitene kadar kutu + şerit eklenir
    return need

step_need(r):
    şeritte / güvenlik şeridinde, durma çizgisinde:  [D] + zincir(D, rota)   (rota boş: D hedef → yalnız [D])
    istasyon kutusunda:                              zincir(D, rota)
    yuvada (park/üs):                                [M] + zincir(M, rota[1..])   M: bağlantının kavşağı
    // örnek: A1 durma çizgisi → A2 → C2 → C1 (önleme açık): {A2, Z1, B2, Z2, C2, e5← (C2→C1)}

grant_try(r, now):                                       // ctrl_periodic, durmakta olan her robot için
    need = step_need(r) ; içeride = r'nin bulunduğu kaynak kapalı bölgede mi
    for x in need:
        if res[x].closed and res[x].owner != r and !içeride:  return WAIT(CLOSED)    // L2: Z1/B2/Z2 yeni girişe kapalı
        if x araç şeridi ya da dar geçit and edge_obs[yol(x)] != 0 and !(r görevli YR and x görev şeridi): return WAIT(BLOCKED)
        if res[x].state != FREE and res[x].owner != r:          return WAIT(owner = res[x].owner)
    msg = GRANT(r, ++r.grant_gen, need)                   // en çok 6 kaynak (dar bölge zinciri)
    if xQueueSend(tx_ctrl_q, msg, 0) != pdPASS: tx_ctrl_full++; return WAIT(TX)   // rezervasyon yapılmadı
    for x in need: res[x] = {RESERVED, r}                // kuyruğa girdiyse rezervasyon uygulanır
    r.grant = {gen, need, sent_at = now, resend = 0} ; trace(CTRL, GRANT, r, need[0], OK)

grant_resend(r, now): SENSOR.grant_gen_seen != r.grant.gen ise 200 ms'de bir, en çok 10 kez ; sonra grant_resend_exhausted++,
                      rezervasyon KORUNUR (robot almış olabilir)
```

Kaynak bırakma: robot bir kaynaktan fiziksel olarak çıkınca PC `RELEASE` gönderir (şerit: kutuya girince; kutu: sonraki şeride ya da yuvaya girince; dar bölgede her parça sırayla). Engel yüzünden şeritte duran robot, zincirde ayrılmış ama girmediği kaynakları geri bırakır (PC `RELEASE` ile; A-15).

Güvenlik şeridine çekme (06.12.2026, H-69): `{güvenlik şeridi}` GRANT'ı da bir GRANT'tır, aynı kurala bağlıdır: robotun son GRANT'ında girilmemiş kaynak varken yeni GRANT verilmez (`grant_pending`). Kilitlenme çözümünün ya da A-15 yol vermesinin çekme kararı o zaman ertelenir. Tek istisna engelin önünde durduğunu bildirmiş robottur (`BLOCKED_AHEAD`, `before_obs`): o kaynaklara ulaşamaz, kart onları bırakır (`reserve_drop_unentered`) ve çekme GRANT'ını verir.

Neden bu kurallar:

| Kural | Önlediği |
|---|---|
| Yön başına ayrı şerit | Yolda kafa kafaya çatışma ve karşılıklı geçiş (şartname: "tek şeritli kenarda karşılıklı geçiş çatışmadır") |
| Kavşak + çıkış şeridi birlikte, kavşakta bekleme yok | Kavşağı tutup çıkış bekleyen robotların dairesel beklemesi |
| Dar bölge zinciri birlikte (önleme) | Z1–B2–Z2 içinde iki robotun karşılaşması; şartnamenin "tüm gerekli bölgeleri atomik alma" önlemesi |
| Görevli YR'nin engelli şeride girişi | Engel yalnız görevli YR'ye açıktır; diğer robotlar planlamada o yolu görmez |

Test: `HT-RS-01..14` (aynı kaynağa iki istek, kavşak + çıkış birlikte ya da hiçbiri, dar bölge zinciri tamamı ya da hiçbiri, önleme kapalıyken parça parça, kapalı bölge, içerideki robotun kapalı bölgeden çıkışı, engel, YR istisnası, TX dolu → rezervasyon yok).

## A-07 · Olay uygulama ve değişmez denetimi (`world.c`, saf)

```
apply_event(r, ev):                                      // önce event_seq > r.last_event_seq
    ENTER_LANE(x, from n, gen g):                        // şeride, dar geçide ya da yuva bağlantısına giriş
        şart: g == r.grant.gen ve x ∈ r.grant.need ve res[x] == {RESERVED, r}   değilse VIOLATION(GRANTSIZ_GİRİŞ)
        res[x] = {OCCUPIED, r} ; r.loc = x (yön, c = 0)
    ENTER_NODE(n, gen g):                                // kavşak kutusuna ya da yuvaya giriş
        şart: n ∈ r.grant.need ve res[n] == {RESERVED, r}   → res[n] = {OCCUPIED, r} ; r.loc = n
    ENTER_SAFETY(e, gen g):                              // güvenlik şeridine çekilme (A-10, A-15)
        şart: res[e.güvenlik] == {RESERVED, r} ve r.loc == e'nin araç şeridi → res = {OCCUPIED, r} ; r.loc = güvenlik (aynı d, c)
    RELEASE(x): şart res[x].owner == r ve r.loc != x     → res[x] = FREE
    LOADED/UNLOADED: iş durumu ; UNLOADED → jobs_done++, iş kapanır
    OBSTACLE_* / RESTOCKED / BLOCKED_AHEAD: A-15
    kabul → ACK APPLIED ; şart tutmadı → NACK BAD_STATE + trace

invariant_check():                                       // her uygulanan olaydan ve her SENSOR'den sonra
    I1  her kaynakta en çok bir sahip                    (yapı gereği; yine de doğrulanır)
    I2  SENSOR konumundaki kaynak o robota ait (OCCUPIED/RESERVED) ya da UNCERTAIN-ve-o-robot
    I3  aynı şeritte / kutuda / güvenlik şeridinde iki robot rapor edilmedi
    I4  GRANT'sız şeritte / kutuda robot yok
    ihlal → invariant_viol++ ; trace ; mode SAFE ; STOP(ALL, SAFE) ; SYNC_REQ(RECOVERY)   (safe_resync, H-102)
    tam senkron dünyayı PC'den kurar, sonra READY. Kural dışı ENTER (A-06 VIOLATION) aynı yolu izler.
    (06.12.2026'ya kadar SYNC_REQ yoktu: A-14 yalnız READY'de çalıştığı için SAFE'ten çıkış yoktu, robotlar dururdu.)
```

Kabul kapısı (şartname slayt 14, 20): 10 dakikalık koşuda `invariant_viol == 0` ("çift bölge sahipliği" şerit / kutu / güvenlik şeridi düzeyinde sayılır).

## A-08 · Rota planlayıcı (`planner_route`, saf)

21 düğüm, yönlü şeritler. Dijkstra, dizi tabanlı O(V²): 441 karşılaştırma + 462 kenar kontrolü (öncelik kuyruğu gerekmez), hedef ≈ 10 µs (kartta PF-10). Kod `App/Src/planner.c`, sayfa `docs/19_Algoritmalar/A08_rota/A08_rota_planlayici.html`.

```
cost(u → v, r) =                                          // x = çıkış(u → v)
    ∞  : edge_obs[yol] != 0 (YR'nin görev şeridi rotaya planner dışında eklenir) ; x ya da v kapalı (L2) ; UNCERTAIN ;
         park/üs bağlantısı ve yuva uç hedef/başlangıç değil ; üs başka YR'nin ; park YR için
    len × (1 + 2·[x başka robotta OCCUPIED] + 1·[x başka robotta RESERVED] + 1·[v kutusu başka robotta] + 1·[v yükleme/teslim ve hedef değil])
planner_route(w, r, from = D, to, exclude, n_ex, &Route{n, node[24], cost}) → 1 bulundu / 0 yol yok
    seçim: kesinleşmemiş en küçük dist (eşitlikte küçük indeks) ; komşular kenar tablosu sırasıyla ; u == to → dur
route_len(node, n) → geometrik uzunluk (px); maliyet yerine uzunluk gereken yerde (A-15 YR seçimi)
```

Ne zaman çağrılır: yeni iş, engel olayı, deprem kapatma/açma (açılınca `reoptimize`, A-15), engel kalkınca (yolsuz bekleyen + `reoptimize`), kilitlenme çözümü, durma çizgisinde > 2 s bekleme ya da 0,3 s CLOSED/BLOCKED bekleme. Robotun içinde bulunduğu şerit değiştirilmez; yeni rota D'den başlar. **Dar geçitte U dönüşü yok (06.12.2026, H-68):** robotun içinde (OCCUPIED) bulunduğu dar geçit kaynağı (Z1 ya da Z2, iki yönde tek şerit) onun rotasına ∞'dur; yoksa D = B2'den aynı geçide geri dönen rota çıkıyordu, GRANT robotun içinde olduğu kaynağı yeniden ayıramadığı için B2'ye girince bırakılan geçide dönüş ihlal sayıldı.

A-08 tasarım kararları (05.12.2026, sayfa ve testler HT-PL-01..08, SC-PL-01..10): eşitlik kuralı yalnız kesin küçük (`<`) değerle aday değiştirmek ve düğümleri indeks sırasıyla taramaktır (kart ve PC aynı rotayı bulur, kayıt testleri mümkün); cezalar tercih, ∞ kuralları yasaktır; en pahalı adım 82 × 5 = 410, yol ≤ 20 adım: maliyet ≤ 8200 (taşma yok); yığın ≈ 150 B. Yol yoksa davranışı iş ve park durumuna bağlı olduğu için A-09 modülünde kodlanır ve sınanır.

Yol yoksa (sürekli kapalı yolda ilerleme sözü verilmez, şartname slayt 10):

```
no_route(r, now):                                        // ctrl_periodic, rotası 0 dönen taşıyıcı
    her 1 s: planner tekrar (OBSTACLE_CLEARED bekleme süresini sıfırlar → hemen denenir)
    r.no_route_ms > 2000 ve r.state ∈ {TO_PICKUP, TO_DROP}:
        yüksüz: iş PENDING'e döner (robot = 0, yaş korunur) ; trace(REPLAN, r) ; park_return(r)
        yüklü:  r.resume = 1 ; park_return(r)            // yük robotta kalır, iş LOADED
    r.no_route_ms > 2000 ve r şeritte: güvenlik şeridine çekilir (servis koridoru hariç) → şeridi kapatmaz
    r.resume ve r parkta: her 1 s planner(r → drop) ; yol var → park_claim bırak ; ROUTE(r, DROP)
park_return(r): dispatch_pick_park → ROUTE PARK ; parka yol yoksa 1 s'de bir yeniden dener
TO_PARK hedefe varış: yalnız r.loc == r.park_claim ise PARKED ; değilse park_return (kavşakta PARKED olunmaz)
```

Neden: yolu olmayan robot şeridi ya da kavşağı kapatırsa başka robotların ve YR'nin yolunu da kapatır. Yüksüz robotun işi kaybolmaz, yalnız sıraya döner; yüklü robotun işi robotta kalır.

## A-09 · İş dağıtıcı ve yaşlandırma (`dispatch_step`, 100 ms, saf)

```
Job { id u16, pickup, drop, prio (0/1), state PENDING|ASSIGNED|LOADED|DONE, enq_ms, robot }   // 32 kayıt
skor(j) = 10·prio + min(age_s(j), 60)                     // acil iş 10 s öne geçer; bekleyen normal iş 10 s sonra eşitlenir
dispatch_step(now):
    boştakiler = {r taşıyıcı ∧ işi ve devredilen yükü yok ∧ state ∈ {PARKED, TO_PARK, GOTO} ∧ bilinir ∧ !STOPPED ∧ kapalı/arızalı değil}
    for j in PENDING, job_before sırasıyla (süreli işler önce, sonra skora göre azalan; eşitlikte küçük id):
        boştakiler boş: break
        planner(j.pickup → j.drop) yok: continue        // alma→teslim yolu kapalı iş atanmaz; sırada yaşlanır
        r = boştakilerden j.pickup'a en erken varan (maliyet / vmax, A8; yol yoksa aday değil; eşitlikte az arıza, küçük numara)
        yoksa: continue                                  // 05.12.2026: eskiden break; kapalı Y1 Y2 işlerini de durduruyordu
        park_claim(r) bırakılır ; ROUTE(r, PICKUP, j.id, planner(r → pickup)) ; j.state = ASSIGNED ; boştakiler -= r
park seçimi: teslimden sonra en yakın, park_claim'i boş park yuvası; iki robot aynı parka yönelmez
```

Alma→teslim yolu şartı soak koşusundan geldi: yolu kapalı iş atanırsa robot yükü alır ve teslim edemeden bekler, bu sırada başkalarının ve YR'nin yolunu kapatır. Eski tek şeritli modelde gereken "engel varken en çok 3 robot işte" sınırı şerit modelinde gereksiz çıktı (24 deprem tohumunda sınırlı ve sınırsız koşu aynı sonucu verdi) ve kaldırıldı.

Kod `App/Src/dispatch.c` (yolsuz robot kuralı dahil), sayfa `docs/19_Algoritmalar/A09_dagitim/A09_is_dagitici.html` (7 senaryo, HT-DP-01..12). Yolsuz robot şeritte kavşağa girmez: `reserve_need` rota boşken ve hedef karar kutusu değilken boş küme döner (HT-RS-17); robot durma çizgisinde bekler, arkasındaki 1 s beklerse A-10 yol verme kuralıyla güvenlik şeridine çekilir.

### A-09 robot seçimi (K-25, 06.12.2026)

Operatör bir taşıyıcıyı "çalışmasın" yapabilir (CONFIG `fleet` baytı). Kurtarıcılar seçimin dışındadır. Dağıtıcıda iki maske:
`off` (operatör kapattı) ve `paused` (operatör STOP'unda; her ctrl turunda `op_stop_step` yeniden kurar, A-15 STOP kurtarması).

```
dispatch_set_active(r, on):                               // ctrl, CONFIG'in fleet baytındaki her taşıyıcı için
    r taşıyıcı değil: 0
    on = 0 ve zaten kapalı / on = 1 ve zaten açık: 1 (değişiklik yok)
    on = 0: off |= r
        r'nin iletişimi kesik değilse apply_off(r) ; kesikse robot_step geri gelince uygular
    on = 1: off &= ~r
        r yüklü bekliyorsa (resume) ve STOP'ta değilse ve parkta / parka gidiyorsa:
            teslim yolu varsa: park bırakılır, ROUTE(r, DELIVER, job)  // önce teslim
            yoksa: parkta resume kuralı 1 s'de bir dener
apply_off(r):
    TO_PICKUP (yük henüz alınmadı): iş PENDING'e döner (yaşı korunur, requeued++), r parka (park_return)
    TO_DROP (yüklü): resume = 1 (iş ve yük robotta kalır), r parka
    PARKED / TO_PARK: değişiklik yok (zaten iş yok)
dispatch_step: boştakiler kümesine off ya da paused robot girmez
robot_step: PARKED + resume iken off ya da paused ise bekler (yük robotta)
telemetri: off ve (PARKED ∨ TO_PARK) → durum 23 PASIF, SCENE_R flags b7
```

Neden yüklü robot parka: yükü bir yere bırakırsa o yük bir teslim istasyonuna ait olmayan yerde kalır (fiziği yok); robot
yolda durursa yolu kapatır. Parkta beklemek ikisini de önler. Testler: HT-DP-17 (C: kapat / aç, yüklü / yüksüz, kesikken
kapatma, STOP'ta açma), HT-DP-18 (`dispatch.js` aynı adımlar), HT-TM-11 (PASIF, b7), SIL-12, QP-08, HIL-12.

Açlık kanıtı: her bekleyen işin skoru saniyede 1 artar; acil iş akışı sonlu olduğunda (sonlu yük) her iş en geç 10 s + bir robotun boşalma süresi içinde en yüksek skora çıkar. Engel varken bu söz yalnız alma→teslim yolu açık işler içindir: kapalı yoldaki iş, yol açılınca biriken yaşıyla öne geçer. Test: `HT-DP-01..09`, `AT-05`.

### A-09 filo davranışları: arıza, devir, hız, GIT (A6–A10, 10.12.2026)

Kod `App/Src/dispatch.c` (`assign`, `job_before`, `hand_over`, `dispatch_terms`, `dispatch_move`, `dispatch_goto`) ve
`App/Src/ctrl_core.c` (`ctrl_on_diag`, `fault_step`). Testler `HT-DP-19/20`, `SIL-21/22`, `QP-10/11`.

```
iş sırası (job_before):  süreli iş (due_s ≠ 0) süresizden önce ; süreliler arasında en erken son an (enq + due_s)
                         süresizler skorla (yukarıdaki A-09) ; eşitlikte küçük kimlik
robot seçimi (assign):   sabit işi (pin ≠ 0) yalnız o robot alır
                         en erken varış: maliyet(r → pickup) / vmax(r)  (çapraz çarpımla tam karşılaştırma, A8)
                         eşitlikte az arıza sayısı (fault_n), sonra küçük numara ; vmax DIAG'dan (yoksa DP_VMAX_DEF)
ctrl_on_diag(d):          faults[r], vmax[r], diag_ms[r] ; arıza 0 → ≠0 geçişinde fault_n[r]++
fault_step (her ctrl turu, A7):
    arıza var ve henüz durdurulmadı → STOP (neden 6 ROBOT_FAULT) ; dağıtıcıda faulty ; op_stop = 1
        park / üs yuvasında değilse 5 s beklemeden en yakın boş YR onu parka taşır (A-15 STOP kurtarması, K-26 yolu)
    arıza bitti → STOP kalkar, girilmemiş GRANT'lar yeniden gönderilir, robot yeniden iş alır
    blocking maskesi: GC_BUSY bekleyenlerin sahibi olan robotlar (GIT'te bekleyen yol kapatıyor mu)
arızalı robotun işi (A6):
    yüksüz → iş sıraya döner (apply_off), robot parka
    yüklü  → robot STOP'ta, YR onu en yakın boş parka taşır ; parkta hand_over:
             J.pickup = park kavşağı, J PENDING ; robot yükü tutar (hand) ve iş almaz ;
             en uygun boş robot (assign) kavşaktan yükü alır, teslim eder
dispatch_move(from, to) (A10, konsol DEVRET):
    to = 0 en uygun ; to = DP_PIN_FAST yalnız from'dan kesin daha hızlı boş robotların en hızlısı (yoksa 0)
    J.pin = to ; apply_off(from) ; yüklüyse give = 1 → parkta hand_over
dispatch_goto(r, düğüm) (A9, konsol GIT):
    yalnız boş robot ; üs düğümü olmaz ; park yuvasıysa başka robotun olmamalı ; düğüm başkasının olmamalı
    hedefte DS_GOTO bekler, iş verilebilir ; blocking maskesinde ise parka çekilir ; yol yoksa parka döner
```

Neden devir parkta: yüklü robot şeridin ortasında yükü bırakamaz (yükün fiziği yok, bir istasyona ait olmayan yerde
kalır). En yakın boş park hem robotu yoldan çeker hem de yükün yeni alma noktasını tek bir kavşak yapar.

## A-10 · Kilitlenme (`deadlock.c`, saf)

Önleme (`cfg.deadlock_prevent = 1`, varsayılan):

- Kavşak + çıkış şeridi birlikte alınır, robot kavşakta beklemez (her zaman açık; A-06).
- Z1–B2–Z2 dar bölgesine giren robot bütün zinciri ve bölgeden sonraki çıkış şeridini birlikte alır; bölgenin içinde beklemez.
- Önleme kapatılınca (yalnız AT-04 deneyi) dar bölge zinciri parça parça alınır: iki robot B2'de karşılaşır.

Tespit (her 100 ms, her zaman açık):

```
wait-for grafiği: r → s  ⇔  r 500 ms'den uzun süredir GRANT bekliyor (neden: kaynak sahipli) ve need'deki ilk sahipli kaynağın sahibi s
    her robotun en çok bir çıkış oku vardır → döngüler ayrıktır; her robottan ok izlenir (en çok 8 adım), hepsi aynı turda bulunur
her döngü C için:
    anahtar = C'nin sıralı üye listesi ; son 500 ms'de görülmediyse deadlocks++ ; trace(DEADLOCK, C)   // aynı döngü bir kez sayılır
    adaylar = C, sıralı: görevli YR en sona > yüksüz > iş önceliği düşük > beklemesi en yeni > büyük id
    for v in adaylar:                                    // ilk aday kaçamazsa sıradaki denenir
        v dar geçitte → BACKOFF: tek şerit iki yönlü, v aynı kaynakta yön değiştirir, geldiği uca döner ;
                        rota çekişilen kaynaklar hariç yeniden planlanır ; çözüldü
        DETOUR: v'nin önündeki kutu çekişmeli değilse, başkasına ait need kaynakları hariç planner(D → asıl hedef) ;
                ilk adımın need kümesi şimdi alınabiliyorsa → ROUTE DETOUR ; çözüldü
        PULL_OVER: v araç şeridinde ve yolun güvenlik şeridi boşsa (servis koridorunda değilse) → v güvenlik şeridine çekilir,
                   şeridi boşalır ; v en az HOLD 1 s orada kalır ; çözüldü
    hiçbiri olmazsa: ilk görülüşte deadlock_unresolved++ ; 100 ms sonra tekrar

güvenlik şeridindeki robot: kendi şeridine geri birleşmez ; güvenlik şeridinin durma çizgisine ilerler, oradan {kavşak, çıkış} ister
    (önünde engel varsa bekler)

yol verme (döngü olmasa da, her 100 ms):
    w → h oku var, w 1 s'den uzun bekliyor, h araç şeridinde duruyor (hareket ve iş yok) ise:
        w görevli YR ise:     h güvenlik şeridine çekilir (servis koridorunda da: YR çıkış garantisi)
        h'nin rotası yoksa:   h güvenlik şeridine çekilir (servis koridoru hariç)
```

### A-10 kurtarma isteği (K-24, 06.12.2026)

Kullanıcı kararı: filo 4 taşıyıcı + 2 kurtarıcı (YR1, YR2); iki taşıyıcı birbirini bekleyip kilitlenir ve kart bunu kendi yöntemleriyle çözemezse kurtarıcılardan biri gelir ("çözülemezse gelsin", yaklaşık 10 s).

```
deadlock_step (her 100 ms):
    resolve_off == 0 ise deadlock_resolve (BACKOFF / DETOUR / PULL_OVER, yukarıda)
    her döngü C için rescue_check(C):
        s = C'nin görülen döngü kaydı ; s.first = C'nin ilk görüldüğü an (aynı üye kümesi 500 ms içinde yeniden
            görüldükçe kayıt yaşar ve first korunur; döngü dağılırsa kayıt silinir, sayaç sıfırdan başlar)
        s.rescue == 0 ve now − s.first ≥ DL_RESCUE_MS (10 000) değilse: çık
        kurban v: C'nin üyelerinden şeritte duran taşıyıcı (YR değil, kutuda değil, güvenlik şeridinde değil,
                  park / üs bağlantısında değil)
                  1. tur: vinç noktası boş olanlar (vinç noktası X = şeridin robotun girdiği ucundaki kutu)
                  2. tur: hepsi ; her turda aralarında aday sırası (yüksüz önce, düşük öncelik önce,
                  beklemesi en yeni önce, büyük numara önce)
        v yoksa: istek yok, 100 ms sonra yeniden bakılır
        s.rescue = 1 ; rescues++ ; DLA_RESCUE(v, |C|, X)             // aynı döngü için bir kez
ctrl do_dl: DLA_RESCUE → qc_rescue_request(v, X)                    // A-15 kurtarma görevi
kurtarılan robot (qc_rescue_phase(v) ≠ NONE) çözüm adayı değil (DlInfo.rescue)
deney anahtarı: CONFIG flags b0 resolve_off = 1 → deadlock_resolve çağrılmaz (yalnız SC-DL-06, SIL-11, HIL-11 ve PC sayfasının
    "Kilitlenme: deney" seçeneği; ürün varsayılanı 0)
```

Neden "vinç noktası boş olan önce": YR robotu şeridin arka ucundan, o kutuda durarak çeker. Kutu başka bir robottaysa YR oraya giremez ve kendisi de beklemeye düşer. Neden 10 s: kullanıcının kararı. Döngü 500 ms beklemeden sonra bulunur, kartın çözümü aynı 100 ms turunda denenir; çözülen döngü birkaç saniyede dağılır (SC-DL-01: 40 s'de 3 döngü, hepsi BACKOFF ile çözüldü). 10 s boyunca aynı üyelerle süren döngü, kartın yöntemlerinin işe yaramadığını gösterir; daha kısa bir süre kurtarıcıyı kart zaten çözerken yola çıkarırdı.

Ölçülen: SC-DL-06 (sayfa, depo modeli + YR fiziği): döngü 5,6 s, istek 15,6 s, YR1 vinç 26,1 s, robot 37,6 s'de parkta; diğer robot vinçten hemen sonra yoluna devam etti; YR2 hiç hareket etmedi. SIL-11 (C, 0 / 20 / 50 ms) ve HIL-11 (kart) aynı akışı uçtan uca sınar.

Her kuralın nedeni, depo modelinin soak koşusunda görülen bir hatadır (`15_Animasyonlu_Mimari`):

| Kural | Kuralsız görülen hata |
|---|---|
| Bütün döngüler, her aday | Tek kurban kaçamayınca döngü kalıcı oldu |
| Aynı döngü bir kez sayılır | 100 ms'de bir yeniden görülen döngü sayacı binlerce kez artırdı |
| Güvenlik şeridi kavşağa açılır, geri birleşme yok | Düşmeden önce güvenlik şeridine çekilmiş robot, engelin önünde takılan robotun tuttuğu şeride dönemedi; takılan robot da güvenlik şeridi dolu olduğu için YR'ye yol açamadı (deprem tohumu 5'te 166 s takılma) |
| Dar geçitte BACKOFF | Tek şeritte güvenlik şeridi yok; geri çekilmeden döngü çözülemez |
| Servis koridorunun güvenlik şeridi yalnız YR'ye yol açmak için | YR'nin çıkış yolu her zaman açık kalır (kullanıcı kararı) |
| YR en son aday | İlerleme YR'ye bağlıyken YR'yi geri çekmek engelleri kalıcı yaptı |

Fiziksel olarak işgal edilmiş kaynak zaman aşımıyla boşaltılmaz.

Ölçülen (model, `ST-01..03`): normal yükte 600 s'de kilitlenme 0; 24 deprem tohumunda kilitlenme 0, hepsi operatörsüz toparlandı. Önleme kapalı AT-04 deneyinde tek döngü oluşur ve BACKOFF ile çözülür. Yerel kurallar her yoğun düzende ilerleme garanti etmez; engel varken ilerleme denetimi (A-15, STALL 30 s) son güvencedir.

Kod `App/Src/deadlock.c`, sayfa `docs/19_Algoritmalar/A10_kilitlenme/A10_kilitlenme.html` (6 senaryo; bölüm 04 kurtarma). DETOUR yalnız yeni rotanın ilk adımı şimdi alınabiliyorsa uygulanır (değilse rota eski haline döner ve sıradaki çözüm denenir). Test: `HT-DL-01..13`, `SC-DL-01..06`, canlı deney `AT-04` (önleme kapalı/açık, TRACE ile), soak `ST-01..03`.

## A-11 · Uzlaşma (`reconcile.c`, saf)

### A-11a · Açılış ve tam senkron

```
BOOT:     yeni SESSION (RNG, 0 değil) ; tüm robotlar UNKNOWN ; tüm kaynaklar FREE ama hareket izni yok
HELLO →   HELLO_RSP ; SYNC_REQ(BOOT, sync_id) ; mode SYNC ; vTaskSetTimeOutState(&to) ; kalan = 2000 ms
WORLD_SYNC parçası: sync_id eşleşmeli ; staging'e yaz (canlı dünyaya değil) ; ACK STORED
          her tur: xTaskCheckForTimeOut(&to, &kalan) == pdTRUE → sync_timeouts++ ; SYNC_REQ yeniden (yeni sync_id)
END:      toplamlar staging ile tutmalı ; mode VALIDATE ; validate()
validate():
    konum id geçerli mi ; iki robot aynı kaynakta mı → ikisi de QUARANTINED (kaynak UNCERTAIN)
    şeritteki / güvenlik şeridindeki robot: kaynak OCCUPIED(r), yön ve konum geçerli ; dar bölgedeki robotun kalan zinciri FREE ise RESERVED(r) + yeni GRANT
    engeller: yol geçerli, yolda en çok bir engel ; edge_obs işaretle
    işler: id tekil ; yüklü robotun işi LOADED
    önceki oturumun tüm GRANT'ları geçersiz (gen sayaçları sıfırlanır)
    → mode READY ; trace(SYNC_DONE, çelişki sayısı) ; son parçaya ACK APPLIED
```

### A-11b · Bağlantı/toparlanma senkronu

`SYNC_REQ(LINK | RECOVERY)`: mode SYNC (yeni GRANT yok, mevcut rezervasyonlar korunur) → aynı akış. VALIDATE'te staging, canlı inanç ile karşılaştırılır; tutarlı robotlar olduğu gibi kalır.

### A-11c · Deprem denetim senkronu (robotlar durmaz)

`SYNC_REQ(QUAKE)` ve `SYNC_REQ(VALIDATE_FAIL)`: **mode READY kalır**. Staging tamamlanınca robot robot karşılaştırılır:

```
tutarlı: staging konumu == inanç konumu, ya da inanç GRANT'ının need kümesindeki bir kaynakta
tutarsız: robot QUARANTINED ; eski kaynakları UNCERTAIN ; staging konumu FREE ise OCCUPIED(r), başkasınınsa VIOLATION → SAFE + SYNC_REQ(RECOVERY) (H-102; tam senkronda VIOLATION sayılmaz, döngü olmaz)
karantinadaki robot bir sonraki tutarlı SENSOR ile normale döner, rotası yeniden planlanır
engel: staging'de olup inançta olmayan → eklenir ; inançta olup staging'de olmayan → YR INSPECT ile doğrulanana kadar kalır
```

Kayıp ACK sonrası (şartname slayt 12): PC aynı SEQ ile tekrar gönderir → A-04; reset olduysa PC'nin anlık görüntüsü (ör. kabul edilmiş ama ACK'i ulaşmamış iş) yeni oturumda yeniden öğretilir.

## A-12 · Robot yaşı → UNKNOWN (`world_age_step`, 10 ms, saf)

```
for r: if r.state != UNKNOWN and now - r.last_sensor_ms > 400:
    r.prev_state = r.state ; r.state = UNKNOWN ; unknown_events++
    r'nin OCCUPIED/RESERVED kaynakları → UNCERTAIN (sahip r kalır) ; yeni GRANT yok ; iş robotta kalır
    trace(ROBOT_UNKNOWN)
SENSOR geldi ve r UNKNOWN:
    konum inançla tutarlı → UNCERTAIN → eski durum ; r.state = prev ; unknown_recovered++
    tutarsız → QUARANTINED + SYNC_REQ(VALIDATE_FAIL) (A-11c)
```

Süre: 400 ms eşik + 10 ms tik çözünürlüğü → ≤ 410 ms (kabul ≤ 500 ms). Diğer robotlar etkilenmez; UNCERTAIN kaynaklar planlamada geçilmez. Test: `HT-AG-01..05`, `FI-05`.

## A-13 · STOP yolu

```
STOP_REQ(target, reason) → ctrl_apply_cmd:
    hedef robot(lar): state = STOPPED ; ++stop_gen ; stop_pending |= maske
    STOP mesajı → tx_ctrl_q ; dolu ise stop_pending korunur (her 10 ms tekrar denenir, düşmez)
    gecikme örneği: t_us(STOP kuyruğa girdi) − t_rx_us(STOP_REQ son bayt ISR) → LAT STOP_PATH
    ACK APPLIED
ctrl_periodic: stop_pending robotlar için SENSOR.stop_gen_seen != stop_gen ise her 100 ms STOP tekrar
RESUME_REQ: state = prev ; GRANT akışı kaldığı yerden
```

STOP, robotun yeni şeride / kavşağa girmemesi ve fizik modelinde durması demektir; rezervasyonlar bırakılmaz. Kart kendi kararıyla da STOP üretir: SAFE (A-14), değişmez ihlali ve kural dışı giriş (A-07; ardından tam senkron RECOVERY, H-102), FAULT (`09_Watchdog`).

## A-14 · TX zamanlama, TX birikmesi ve bağlantı kaybı

```
tx_task:
    next_scene = now ; next_health = now ; page = A
    for (;;)
    {
        due = min(next_scene, next_health) - now
        xTaskNotifyWaitIndexed(1, 0, UINT32_MAX, &bits, due)
        if health_recovery_pending(TX): HAL_UART_AbortTransmit ; DMA yeniden ; health_recovery_done(TX)
        if now < stall_until: health_pulse(TX, 0); continue                         // enjekte tıkanma: hiçbir şey gönderilmez
        sent = 0
        while xQueueReceive(tx_ctrl_q, &m, 0) == pdPASS: sent += tx_send(&m)          // 1) kontrol, tamamı
        if inject.tx_stall_req != 0: stall_until = now + req ; req = 0                 // INJECT'in ACK'i yukarıda gitti, tıkanma şimdi başlar
        if now ≥ next_scene: scene_encode(peek world_view_mb, peek seismic_mb) ; sent += tx_send ; next_scene += 50
        if now ≥ next_health: health_encode(stats_snapshot, page) ; page ^= 1 ; sent += tx_send ; next_health += 200
        her 20. telemetri turunda (1 s): TASKS (A-23)
        en çok 2 TRACE (A-16) ; telemetri turunda (50 ms) en çok bir LAT (A-17): önce karar halkası, o boşsa rx halkası (H-114)
        health_pulse(TX, sent > 0)
    }
tx_send(m): frame_encode → mühürle (A-22, ls_board_tx) → tx_buf (DTCM) ; HAL_UART_Transmit_DMA ;
            ulTaskNotifyTakeIndexed(2, pdTRUE, 5 ms) == 0 → HAL_UART_AbortTransmit ; tx_timeouts++ ; return 0
            tx_frames++ ; tx_last_done_ms = now (tek yazar tx, ctrl okur) ; return 1
```

Kontrol mesajı en kötü bir telemetri çerçevesinin (≤ 128 B = 1,28 ms) arkasında bekler. Bant (1 Mbaud): SCENE 2,4 + HEALTH 0,4 + kontrol ~1 + TRACE ~1 + LAT ~0,3 ≈ **5–8 kB/s (%5–8)**; 230 400 baud'da %22–35.

Ctrl tarafı (`link_policy_step`, 10 ms, saf):

```
tx_stuck  = now − tx_last_done_ms > 300            // SCENE 20 Hz olduğundan normalde ≤ 50 ms
rx_silent = now − last_valid_frame_ms > 500        // PC her 20 ms SENSOR gönderir (50 Hz varsayılan; 10/50/100 Hz, A3)
mode READY ve (tx_stuck ya da rx_silent) → SAFE (neden kaydı) ; safe_since = now ; yeni GRANT yok
mode SAFE ve neden ortadan kalktı ve 200 ms kararlı:
    her zaman SYNC_REQ(LINK) → A-11b ; READY senkron bitince       // S12 (10.12.2026): SAFE'ten her dönüş tam senkron
```

S12 öncesi kısa SAFE'ten (≤ 500 ms, RX sessizliği yok) doğrudan READY'ye dönülüyordu (`LA_READY`, `LP_SYNC_AFTER_MS`). Bu
arada PC robotları kendi başına durdurmuş ya da kayıt kaçırmış olabileceğinden dünya ve GRANT'lar her dönüşte senkronla
yeniden kurulur; iki yol kaldırıldı. Test: `HT-LP-04/05`.

```
```

## A-15 · Deprem tepkisi, engel ve yardımcı robotlar (`quake_ctrl.c`, saf)

İki yardımcı robot vardır: YR1 (robot 7, üs BK1, çıkışı B0 → e8/e9) ve YR2 (robot 8, üs BK2, çıkışı B4 → e10/e11). Ayrıntılı ve canlandırmalı anlatım: `16_Deprem_Yol_Acma`.

```
on QuakeEvent(ev):
    LEVEL_UP L1:   speed_limit = 60 ; SPEED(60, QUAKE_L1)
    LEVEL_UP L2:   speed_limit = 30 ; SPEED(30, QUAKE_L2) ; {Z1, B2, Z2}.closed = 1
                   rotası kapalı kaynaktan geçen ve bölgenin içinde olmayan her robot → planner → ROUTE DETOUR
    LEVEL_DOWN L1: closed = 0 ; SPEED(60) ; reoptimize()
    END:           SPEED(100, NORMAL) ; SYNC_REQ(QUAKE) (A-11c) ; reoptimize() ; bekleyen hasar denetimleri YR'lere açılır
reoptimize():                                             // kapanma kalktı (bölge açıldı, engel kalktı)
    rotası olan her robot (iletişimli, hedefte değil): planner(D → hedef) ; rota değiştiyse ROUTE DETOUR
on OBSTACLE_SEEN(e, tür, o):                              // 11_IMU_Deprem 5.2
    edge_obs[e] = o ; obstacle_list'e ekle (≤ 8) ; YR kuyruğuna ekle
    rotasında e olan ve e'ye henüz girmemiş her robot → planner (e hariç) → ROUTE DETOUR
    görevsiz (ya da yalnız raf doldurmaya giden) her YR → helper_step
on BLOCKED_AHEAD(r, e, mesafe, o):                        // r şeritte, engelin önünde durdu
    e dar geçit → BACKOFF: yön değiştir, geldiği uca dön, e hariç yeniden plan (dar geçitte güvenlik şeridi yok)
    e koridor  → r yerinde bekler (şeridi tutar) ; bir YR bu şeritten yaklaşacaksa güvenlik şeridine çekilir (aşağıda)
on OBSTACLE_CLEARED(r, e, o):
    edge_obs[e] = 0 ; obstacle_list'ten sil ; YR kuyruğundan sil ; progress_ms = now
    r YR:   malzeme ise o YR'nin kutusuna (bin += raf)
            koridor: YR aynı şeritte ileri devam eder, durma çizgisine gider (geri dönmez)
            dar geçit: YR yön değiştirir, girdiği dış uca geri çıkar
    r == 0: operatör kaldırdı (STALL sonrası) ; bir YR'nin görevi bu engelse görev düşer
    engelin önünde duran robotlar ve güvenlik şeridinde bekleyenler kendiliğinden devam eder ; yolsuz bekleyenler hemen yeniden plan
on RESTOCKED(yr): yr'nin görevi raf değilse yok say (geç gelen olay) ; görevdeki rafın bütün malzemeleri kutudan düşer ; progress_ms = now

helper_step(yr, now):                                     // YR görevsiz kaldığında
    1) engel (kutu dolu değilse, ≤ 8 malzeme): kuyruktaki, YR'ye uygun (hasar ise deprem bitmiş ; yol kapalı bölgede değil),
       bu YR için tabu olmayan engeller ;
       yaklaşma uçları: koridorda iki uç ; dar geçitte yalnız dış uç (Z1 için A2, Z2 için C2)
       yaklaşma şeridi L = çıkış(X → öbür uç) ; L'de engelin önünde duran robot h varsa ve yolun güvenlik şeridi doluysa bu uç aday değil
       maliyet = planner(yr → X) + (h varsa 40) ; en küçüğü seçilir ; iki YR aynı engeli almaz (kuyruktan çıkar)
       rota = planner(yr → X) + [öbür uç] ; h varsa h.yield_to = yr (h güvenlik şeridine çekilir, L boşalır)
    2) erişilebilir engel yoksa: kutudaki malzemelerin rafından, yerine koyma kavşağına yolu olan → ROUTE RESTOCK
       (kavşak kutusunda malzeme başına 2 s)
    3) hiçbiri yoksa → RETURN_BASE (kendi üssü)
    YR X'in durma çizgisinde 5 s ilerleyemezse: görev kuyruğa döner, o engel bu YR için 10 s tabu ; helper_step
    seçilen uca yol kalmadıysa: görev kuyruğa döner ; helper_step
    YR'nin görev şeridine girişi A-06 istisnasıdır ; YR engelin 9 px önünde durur, CLEAR 3 s / INSPECT 4 s çalışır

YR çıkış garantisi (kullanıcı kararı):
    e8–e11 servis koridoruna düşen kutuyu YR üs kavşağından (B0 / B4) yaklaşarak kendisi kaldırır (K-23, 06.12.2026;
        önceden bu koridorlara düşme yoktu) ; üs bağlantısını yalnız kendi YR'si kullanır
    servis koridorunun güvenlik şeridi yalnız YR'ye yol açmak için kullanılır (A-10)
    YR çıkış şeridini isterken şeridi tutan robot 1 s'den uzun duruyorsa güvenlik şeridine çekilir (A-10 yol verme)

progress_check(now):                                      // ctrl_periodic, 100 ms
    ilerleme = iş bitti (UNLOADED) ∨ engel kalktı ∨ raf dolduruldu → progress_ms = now
    obstacles > 0 ve now − progress_ms > STALL_MS (30 000):
        stalls++ ; overlay b5 STALL ; trace(STALL, res = önerilen engel) ; progress_ms = now
        önerilen engel: YR'lerin gidemediği görev ya da tabu engeli ; yoksa herhangi biri ; bir YR'nin üzerinde çalıştığı engel önerilmez
        PC operatörü önerilen engeli kaldırır → EVENT OBSTACLE_CLEARED(robot = 0)      (14_PC_Simulator 1.3)
```

Neden "önündeki robot güvenlik şeridine çekilir" (kullanıcı kararı): YR engele, engelin önünde duran robotun şeridinden yaklaşır. Robot geri gidemez (araç şeridi tek yönlü) ve şeridi bırakmazsa YR ulaşamaz. Güvenlik şeridi iki araç şeridinin ortasındadır, çekilen robot karşı şeridi kesmez. YR geçip engeli kaldırdıktan sonra aynı şeritte ileri devam eder; çekilen robot güvenlik şeridinin ucundan kavşağa çıkar. Karşı yönden engelin öbür yanına gelmiş robot YR'nin yolunda değildir, yerinde bekler.

YR kutusu neden var: YR engeli kaldırıp hemen rafa gitmeye çalışınca, rafın yerine koyma kavşağı başka engellerle kapalıysa YR malzemeyle takıldı ve kalan engeller hiç kaldırılmadı. Önce erişilebilir bütün engeller kaldırılır, raflar sonra doldurulur.

A-15 tasarım kararları (05.12.2026, C taslağı `App/Src/quake_ctrl.c` + `planner.c`, sayfa `docs/19_Algoritmalar/A15_deprem`, host testleri HT-QC-01..11, SC-QC-01..05):

- **En yakın YR:** boşta birden çok YR varsa her (YR, engel, uç) seçeneğinin maliyeti hesaplanır ve en ucuz eşleşme verilir, sonra kalanlar için tekrar (`assign_idle`); eşitlikte YR1. Önceki "YR sırayla kendine en iyisini alır" kuralı uzaktaki YR1'i gönderebiliyordu (HT-QC-04: YR2 174 px, YR1 279 px).
- **Takılma süresi ilk engelden sayılır:** engel listesi boşken gelen ilk engel `progress_ms`'i başlatır. Hiçbir engel önerilemiyorsa (hepsi üzerinde çalışılıyor) STALL `öneri = 0` ile kaydedilir.
- **L2'de** yalnız iletişimsiz robota ve engelin önünde çalışan YR'ye dokunulmaz; rafa ya da engele giden YR de dolaşır. **Engel olayında** yolu o kenardan geçen YR (görevdeyse görev rotasıyla) yeniden planlanır; rafa giden YR'nin raf görevi düşer ve yeni iş arar.
- **Planlayıcı (A-08 taslağı):** yönlü şeritlerde Dijkstra, maliyet `uzunluk × (1 + 2·dolu şerit + 1·ayrılmış şerit + 1·dolu kutu + 1·hedef olmayan istasyon)`, eşitlikte küçük düğüm indeksi; ayrıntı A-08 sayfasında.
- PC simülasyonu (`tools/html/15_mimari/p4_depo.js`) hâlâ eski (sıralı) YR seçimini kullanıyor; uygulama aşamasında `quake_ctrl` ile hizalanacak.
- **Kapanma kalkınca kısa yola dönüş (05.12.2026, A-08 yazılırken bulundu):** `docs/11` 4 "planlar optimale döner, bir sonraki kavşakta" diyordu, kodda yoktu. `reoptimize()`: LEVEL_DOWN, END ve OBSTACLE_CLEARED'da rotası olan her robot karar düğümü D'den yeniden planlanır, yalnız rotası değişene `ROUTE DETOUR` gider (HT-QC-03, HT-QC-08).

**Ürün kartında uygulama ve PC deprem fiziği (06.12.2026, 2. aşama; testler QP-01..04, SIL-08 / SIL-09, HIL-08 / HIL-09).** PC depo fiziğine (`tools/html/19_algo/common/quake_phys.js`) raflardan düşme, engelin önünde durma ve YR'nin eli eklenince kartın A-15 yolunda şunlar bulundu ve düzeltildi (C ve `qc.js` aynı; HT-QC-11 eşdeğerlik testi geçiyor):

- **YR engele varışı ve takılma kartta bağlı değildi.** `qc_yr_at_obstacle` artık görevli YR'nin kendi engelindeki `BLOCKED_AHEAD`'iyle, `qc_yr_stuck` ctrl_tick'te YR 5 s kıpırdamayınca (konum kaynağı ya da SENSOR ilerlemesi değişmedi) çağrılır.
- **Dar geçitten geri çıkış (yukarıdaki tarif) kodda yoktu:** YR kaldırınca öbür uca (B2) devam ediyor, sonra aynı tek şeridi U dönüşüyle istiyordu; GRANT içinde bulunduğu kaynağı yeniden ayıramadığı için giriş ihlal sayıldı. Şimdi `qc_obstacle_cleared` YR'yi geldiği uca çevirir (BACKOFF ROUTE); A-08 robotun içinde olduğu dar geçidi kendi rotasından çıkarır (H-68). Dar geçit görevindeki YR'nin GRANT'ı öbür uç kutusunu kapsamaz (H-72).
- **Yol verme zamanı:** öndeki robotun çekilmesi (YIELD) robot henüz engele varmadıysa ve kullanılmamış GRANT'ı varsa yapılmaz (A-06 kuralı, H-69); robot engelin önünde `BLOCKED_AHEAD` bildirince `qc_blocked_ahead` onu işaretler (`before_obs`) ve YIELD'i yeniden üretir.
- **Geç gelen RESTOCKED** YR'nin yeni engel görevini siliyordu; artık yalnız görev raf iken işlenir (H-71).
- **Yolsuz deprem kararları PC'ye gider** (BACKOFF yönü, DETOUR'da girilmemiş kaynakların bırakılması; `08_Protokol` 4.2 kural 7, H-70, H-72).

### A-15 kurtarma görevi (K-24, 06.12.2026)

A-10'un kurtarma isteğini kurtarıcıya (YR) görev olarak verir. Kurtarıcılar başka hiçbir işte hareket etmez: yalnız düşen kutu, zemin hasarı ve çözülemeyen kilitlenme.

```
qc_rescue_request(v, X):                                   // ctrl do_dl'den
    v zaten kurtarılıyor ya da sırada ise, ya da sıra dolu (QC_RESCUE_MAX = 2) ise: reddet (0)
    sıraya ekle ; rescue_assign() ; 1
rescue_assign():                                           // ayrıca assign_idle ve helper_step'in BAŞINDA: kurtarma engelden önce
    sıradaki ilk istek (v, X) için: boştaki YR'ler (görevsiz, iletişimli) arasında planner(yr → X) en kısa olan
    boş YR yoksa: istek sırada kalır ; kurban yerinde tutulur (qc_rescue_phase(v) = GO, grant_try onu atlar)
    görev = { phase GO, rescue v, x X } ; YR rota = planner(yr → X)
    QA_RESCUE(yr, v, X) + ROUTE(yr, purpose 10 RESCUE, ref = v)
ENTER_NODE(yr, X), görev GO → WORK (qc_rescue_at)        // PC: YR durur, vinç 4 s
EVENT RESCUE_LIFTED(yr, a = v)  → qc_rescue_lifted:
    görev WORK ve rescue == v değilse: NACK BAD_STATE
    park P: boş, başka robotun hedefi olmayan park ; P'nin yuva bağlantısındaki kavşak J ; YR'nin J'ye yolu en kısa olan
    v'nin dünyadaki bütün kaynakları bırakılır (şerit boşalır: bekleyen diğer robot hemen GRANT alabilir)
    v: edge = yok, from = J, goal = P, route = [P]          // "platformda": konumu J sayılır, kendi başına hareket etmez
    görev = { phase TOW, x J, y P } ; YR rota = planner(yr → J) ; YR zaten J'deyse phase DROP
    ctrl: dispatch_rescued(v, P) (yüksüz iş sıraya döner ; yüklü iş robotta kalır, parktan sonra teslime gider) ;
          GRANT(v, {P}) ; iz TE_DEADLOCK arg 0xFE
ENTER_NODE(yr, J), görev TOW → DROP                       // PC: bırakma 2 s
EVENT RESCUE_DROPPED(yr, a = v) → qc_rescue_dropped:
    görev biter ; YR sıradaki işe (kurtarma, engel, raf) ya da üssüne (RETURN_BASE)
    v kendi GRANT'ıyla (P) yuva bağlantısına girer ; sonra iş atayıcı ona yeniden iş verir
kurban taşınırken (görev TOW / DROP):
    belief (A-11) robotu "kesik" sayar (sync_cut): iş atayıcı ona iş vermez, grant_try istemez
    SENSOR yok sayılır ; son görülme her ctrl turunda tazelenir (robot UNKNOWN'a düşmez) ; değişmez denetimi atlar (loc_res yok)
    SCENE_R flags b6 (taşınıyor) ; durum kodları YR 20 RESCUE / 21 TOW, kurban 22 CARRIED (10_Ekran)
qc_yr_stuck kurtarma görevine uygulanmaz (5 s tabu kuralı yalnız engel görevi için)
```

Park neden hep bulunur: 6 park yeri, 4 taşıyıcı. Kurban dışındaki 3 taşıyıcı en çok 3 parkı tutar ya da hedefler; en az 3 park boştur. Kod yine de park bulamazsa `NODE_NONE` döner ve olay `NACK BAD_STATE` alır. Neden en yakın park: robot şeridinden kaldırılınca hedefine değil, depo trafiğinin dışına (park yuvasına) taşınır; iş atayıcı onu oradan yeniden kullanır.

Testler: HT-QC-12 (C birim: en yakın YR, tek istek, vinç, park seçimi, bırakma, sıra), HT-QC-13 (`qc.js` aynı adımlarla, aynı sonuç), HT-DL-13, HT-TM-10 (durum kodları, b6), SC-DL-06, QP-06 (JS eşi + PC fiziği), SIL-11 (C, 0 / 20 / 50 ms), HIL-11 (kart).

### A-15 STOP kurtarması (K-26, 06.12.2026)

Operatörün STOP'u robotu olduğu yerde durdurur (A-13). Robot bir yolun ortasındaysa diğerlerinin yolunu kapatır; 5 s sonra
kurtarıcı onu A-15 kurtarma göreviyle (yukarıda) en yakın boş parka taşır. Robot DEVAM'a kadar STOP'ta kalır.

```
STOP_REQ(t, OPERATOR), t tek robot:  op_stop[t] = 1, op_stop_ms[t] = now      // hepsine STOP'ta (0xFF) kurtarma yok
RESUME_REQ(t):                        op_stop[t] = 0                          // kurtarma sürüyorsa tamamlanır
op_stop_step(now):                    // ctrl yavaş turunda, dispatch_step'ten önce
    paused = { r taşıyıcı : r STOP'ta }                                       // dağıtıcı bunlara iş vermez (A-09)
    her taşıyıcı r, op_stop[r] = 1 için:
        r artık STOP'ta değil: op_stop[r] = 0
        now − op_stop_ms[r] < 5000 ya da r'nin yeri bilinmiyor: bekle
        r zaten kurtarılıyor (kilitlenme, K-24): op_stop[r] = 2
        X = qc_winch_point(r) ; X yoksa (park / üs yuvasında ya da yuva bağlantısında: yolu kapatmıyor): op_stop[r] = 2
        r'nin girmediği ayrılmış kaynağı varsa (grant_pending): replan(r) → ROUTE DETOUR; PC onları RELEASE eder
            // önündeki kutu ayrılı kalırsa kurtarıcının vinç noktasına giden yolu oradan geçebilir (SIL-14, 06.12.2026)
        qc_rescue_request(r, X) kabul: op_stop[r] = 2 ; ret (sıra dolu): 100 ms sonra yeniden
qc_winch_point(r):                    // YR'nin duracağı kavşak
    r şeritte: arka uç boşsa arka uç (arkadan çeker) ; değilse geldiği kavşak boşsa orası (önden) ; ikisi de doluysa arka uç
               (YR boşalmasını bekler)
    r kavşakta: kenar sırasında ilk boş komşu kavşak (yoksa ilk komşu)
    r park / üs yuvasında ya da yuva bağlantısında: yok
park bırakıldıktan sonra: r'nin GRANT'ı {park} ama STOP'ta olduğu için yuvaya girmez; parkta "Durduruldu · parkta" ;
    DEVAM gelince yüklü ise önce teslim (A-09 resume), değilse iş atayıcı yeni iş verir
```

Neden 5 s: operatör kısa bir duraklatma için STOP'a basabilir; robotu hemen taşımak gereksiz hareket olur. 5 s, iki robotun
kilitlenme tespitinden (A-10, 500 ms) uzun, kurtarmanın kendi süresinden (vinç 4 s + taşıma) kısa. Ölçülen: istek STOP'tan
5,0–5,3 s sonra (SIL-13 ölçütü), QP-07'de +5080 ms. Testler: HT-QC-14 (C: vinç noktası seçimi, şerit / kavşak / park),
HT-QC-15 (`qc.js`), SIL-13, QP-07, HIL-13.

STALL neden kaldı: şerit modelinde 24 deprem tohumunun hiçbirinde STALL gerekmedi (eski tek şeritli modelde 3 tohumda gerekiyordu). Yerel kurallar yine de her yoğun düzende ilerlemeyi kanıtlamaz; kart takılmayı sessizce beklemez. Her STALL bir engeli azaltır, engel sayısı sonludur (≤ 8). 30 s, en uzun YR görevinden (yol + 4 s denetim) belirgin biçimde uzundur; normal toparlanmada yanlış alarm üretmez (model: 24/24 tohumda STALL 0; kartta `ST-02` ile yeniden ölçülür).

## A-16 · İz halkası (`trace.c`)

```
TraceRec { t_ms u32, seq u16, actor u8, event u8, robot u8, res u8, result u8, arg[3] }   // 14 B ; 512 kayıt (SRAM1)
trace_put(...):  TRACE_LOCK() değilse dön (trace_lock_to++, kayıt düşer) ; rec[head % 512] = … ; head++ ;
                 if head − tail > 512: tail++ ; trace_lost++ ; TRACE_UNLOCK()          // en eski ezilir
trace_take(out, max 7): TRACE_LOCK() değilse 0 (sonraki turda) ; k = min(head − tail, 7) kopya ; tail += k ;
                 trace_sent += k ; TRACE_UNLOCK()                                       // 1 + 7 × 14 = 99 ≤ 101 (A-22)
TRACE_LOCK = xSemaphoreTake(trace_mtx, LOCK_WAIT_MS 2 ms) ; host testinde boş makro    // A18 (10.12.2026)
değişmez: trace_written (= head) == trace_sent + trace_lost + (head − tail)
```

ISR'dan çağrılmaz (ISR sayaç tutar). Ölçüm yapılan kritik yolda `printf` yok; aktarma tx'in işidir. Olay kataloğu (`event`): `BOOT, HELLO, SYNC_REQ, SYNC_PART, SYNC_DONE, SYNC_TIMEOUT, MODE, GRANT, GRANT_RESEND, ENTER_LANE, ENTER_NODE, ENTER_SAFETY, RELEASE, JOB_NEW, JOB_ASSIGN, JOB_DONE, ROUTE, REPLAN, DEADLOCK, BACKOFF, PULL_OVER, UNKNOWN, RECOVERED, QUARANTINE, STOP, RESUME, VIOLATION, NACK, DUP, QUAKE, SPEED, OBSTACLE, CLEARED, RESTOCKED, STALL, SAFE, RECOVERY_REQ, DEGRADED, FAULT, INJECT`. Actor: `ISR_RX, PARSER, CTRL, TX, IMU, DISPLAY, SUPERVISOR`. `REPLAN` kaydının alanları kaynağa göre: dağıtıcı (A-09) `result` 1, `arg` iş; ENTER sonrası rota tabanı (08_Protokol kural 3) `res` karar düğümü, `result` rota uzunluğu, `arg` hedef; YR takılması (A-15 `qc_yr_stuck`, 06.12.2026) `robot` YR, `res` konum kaynağı, `result` 2.

Reset sonrası RAM izi kalıcı değildir; PC'ye ulaşan kayıtlar PC'nin CSV/JSON dışa aktarımındadır. Reset nedeni ve son fault kayıtları yedek SRAM'deki reset kaydından HELLO_RSP / HEALTH ile gelir (`09_Watchdog`).

## A-17 · Gecikme ölçümü

```
ISR:    her boşaltmada {rx_total, t_us} → rx_ts_q
parser: çerçevenin son baytının akış içindeki sırası L = consumed_total
        rx_ts_q başındaki kayıtları total < L oldukça at ; ilk total ≥ L olan → t_rx_us (o baytı boşaltan ISR anı)
        bulunamadı (kuyruk düşmesi) → t_rx_us = GEÇERSİZ, lat_invalid++
ctrl:   karar mesajı tx_ctrl_q'ya girdiği an: d = t_us − t_rx_us → karar halkası lat (kind, d)
        FRAME_TO_DECISION: SENSOR/EVENT/JOB'un ilk ürettiği mesaj ; STOP_PATH: STOP_REQ → STOP
parser: RX_TO_PARSE (son bayt ISR'ı → parser çerçeveyi bitirdi) → rx halkası lat_rx           // H-114: ayrı halka
lat_add(kind, d): lat_mtx'i sınırlı bekleyerek al (A18; alınamazsa örnek düşer, lat_lock_to++) ;
        kind == RX_TO_PARSE ? lat_put(lat_rx) : lat_put(lat) ; tür başına en büyük (HEALTH B) ; bırak
tx:     telemetri turunda (50 ms) en çok bir LAT çerçevesi: lat_mtx içinde
            r = (lat'ta örnek var) ? lat : lat_rx ; kind = lat_next_kind(r) ; k = lat_take(r, kind, ≤ 24)
        LAT çerçevesi (2 + en çok 24 × 4 B; şifreli zarf 101 B, A-22) ; PC p50/p95/max/N hesaplar
        HEALTH B: lat.lost → lat_lost (0 olmalı), lat_rx.lost → lat_rx_lost (16 bit doyar)
```

**İki halka (H-114, 11.12.2026).** Önceden tek 64 örneklik halkaya hem parser (rx→ayrıştırma) hem ctrl (karar) yazıyordu. 50 Hz
SENSOR'de saniyede ~229 rx örneği geliyor, karar örneği ise ~125 ms'de bir doğuyordu (kartta HIL-01'de ~7,7 / s). tx 50 ms'de bir
tek LAT çerçevesi gönderir ve `lat_take` yalnız en eski örnekten başlayan aynı türden ardışık örnekleri alır (tür değişince çerçeve
biter). Araya giren her karar örneği rx dizisini böldüğü için tx'in turları yetişmiyor, halka dolup taşıyor ve en eski örnekler,
karar örnekleri de, tx'e ulaşmadan eziliyordu: çerçeve→karar ve STOP yolu ölçümü eksik kalıyordu. Artık iki halka var, ikisi de 64 örnek ve ikisi de `lat_mtx`
altında: `lat` (karar örnekleri, ctrl yazar) ve `lat_rx` (rx→ayrıştırma örnekleri, parser yazar). tx her turda yine en çok bir LAT
çerçevesi gönderir (bant değişmedi): önce karar halkası, o boşsa rx halkası. Ezilen örnekler HEALTH B'de ayrı ayrı görünür
(`lat_lost`, `lat_rx_lost`, `08_Protokol` 4.2.2); karar halkasında kayıp olmamalı (HIL ölçütü "gecikme ölçümü: ezilen karar örneği
0", `tests/hil/test_hil.js`), rx halkasında kayıp olabilir ve sayılır. Host testi HT-LT-07
(`tests/host/trace_test.c`, model: 125 ms'de bir karar örneği, düzgün aralıklı rx örnekleri): 60 s yük, tx 50 ms'de bir LAT;
eski tek halka 50 Hz'te karar örneklerini eziyor (hata yeniden üretildi), ayrı halkalarda 50 Hz'te (229 rx örneği / s) iki
halkada da kayıp 0; 100 Hz 6 robotta (~670 rx örneği / s) karar kaybı 0, rx kaybı sayılıyor.

Kartta (11.12.2026 gece, ikinci kart turu, `results/tur_1012c`): karar halkasında kayıp 0, modelle aynı (`lat_lost` 26 senaryonun,
16 HIL + 10 kabul, ve 22 FI / WD testinin hepsinde 0; HIL ölçütü "ezilen karar örneği 0" geçti). rx halkası ise 50 Hz'te de örnek
kaybetti: 16 HIL senaryosunun 12'sinde `lat_rx_lost` 0'dan büyük, en çok 2 861 (HIL-09); 6 robotlu AT-01'de 56 967. Model 50 Hz'te
rx kaybını 0 bulmuştu; farkın nedeni gerçek trafikte karar örneklerinin kümeli gelmesi: tx turlarının bir kısmını karar halkası
alır, rx halkasına kalan turlar yetmez. Doğru özet: karar halkasında kayıp 0 (model ve kart); rx halkası tanı amaçlıdır, kartta
50 Hz'te de örnek kaybetti, kayıp sayılıp yayınlanıyor. Kabul ölçütleri (PF-02, PF-03) karar halkasının örneklerine dayanır.

Ölçüm noktası "son bayt ISR'ı": IDLE olayı son bayttan 1 bayt süresi (10 µs) sonra gelir; bu fark raporda belirtilir. UART çıkış süresi ve PC uygulama süresi ayrıca PC tarafında ölçülür (şartname slayt 14). PC ve MCU saatleri birbirinden çıkarılmaz.

## A-20 · CRC-16/CCITT-FALSE (`crc16.c`)

256 girişli tablo (512 B, Flash), `crc = (crc << 8) ^ T[((crc >> 8) ^ b) & 0xFF]`, başlangıç `0xFFFF`. Test vektörü `"123456789" → 0x29B1` (C ve Python aynı).

## A-22 · Şifreli bağlantı (`link_sec.c`, saf, K-27, 06.12.2026)

Protokol ayrıntısı `08_Protokol` 2.2; animasyonlu anlatım `19_Algoritmalar/A22_sifreli/A22_sifreli_baglanti.html`.

```
LsEnd { master (GCM bağlamı, K), sess (GCM bağlamı, K_s), ready, ctr, ok, auth_fail, replay, nokey, plain }
ls_seal_frame(e, dir, type, session, seq, pt, len):          // gönderen uç
    !ready: nokey++, 0
    len > 101 ya da e.ctr = 2³² − 1 (sayaç tükendi; yeni HELLO gerekir, 20 çerçeve/s ile ~6,8 yıl): 0
    ctr = e.ctr + 1
    aad = VER=2 TYPE LEN SESSION SEQ CTR (11 B) ; iv = dir ‖ 0⁷ ‖ CTR
    (ct, tag16) = AES-128-GCM(K_s, iv, aad, pt) ; çerçeve = A5 5A aad ct tag16[0..11] CRC16(aad..tag)
    e.ctr = ctr ; ok++
ls_open_frame(e, dir, v):                                    // alan uç; v CRC'si doğru çerçeve görünümü
    v.ver ≠ 2: plain++, 0 ; !ready: nokey++, 0 ; v.ctr ≤ e.ctr: replay++, 0
    pt = GCM-aç(K_s, iv(dir, v.ctr), aad(v), v.ct, v.tag) ; etiket tutmadı: auth_fail++, 0
    e.ctr = v.ctr ; ok++ ; pt                                // sayaç ancak doğrulamadan SONRA ilerler
ls_board_open(rx, v):                                        // parser
    HELLO (VER 2, TYPE 1): ls_hello_check(master) tutmazsa auth_fail++, DROP
        N_kart = board_random(8) ; K_s = AES-ECB(K, N_pc ‖ N_kart) ; rx yeni anahtara (ctr 0) ; HELLO döner
        parser: LsHandoff{N_pc, N_kart, K_s} ─xQueueOverwrite─▶ ls_mb ; iç protokole HELLO (sürüm 1 görünümü)
    diğerleri: ls_open_frame(rx, 'P') ; açılamadıysa DROP (cevapsız) ; açıldıysa sürüm 1 görünümü
ls_board_tx(tx, hs, type, …):                                // tx_task, her çerçeve
    HELLO_RSP ve hs (ls_mb'den alındı): tx yeni anahtara (ctr 0) ; gövde N_kart ‖ bilgi, etiket master ile (AAD'de N_pc)
    diğerleri: ls_seal_frame(tx, 'K') ; anahtar yoksa gönderilmez (nokey)
```

Neden böyle:

- **Sayaç doğrulamadan sonra ilerler**: sahte bir çerçeve (etiketi tutmayan) büyük bir CTR ile gelip alıcının sayacını
  ileri atarak sonraki gerçek çerçeveleri "tekrar" yaptıramaz.
- **Yön baytı IV'de**: iki yön aynı `K_s`'i kullanır; IV'ler ayrık olmazsa aynı CTR iki yönde aynı anahtar akışını üretirdi
  (GCM'de bu, iki şifreli metnin XOR'unu ve etiket anahtarını sızdırır).
- **Her HELLO'da yeni anahtar**: kart reset sonrası CTR'yi 0'dan başlatır; anahtar değişmeseydi (anahtar, IV) çiftleri
  tekrar ederdi. `N_pc` ve `N_kart` ikisi de anahtara girdiği için iki taraftan biri rastgele olduğu sürece anahtar yenidir.
- **HELLO_RSP etiketinin AAD'sinde N_pc**: eski bir HELLO'nun cevabı yeni HELLO'ya cevap sanılmaz.
- **Reddedilene cevap yok**: NACK, saldırgana hangi kontrolün tuttuğunu söylerdi; sayaç yalnız HEALTH'te görünür.
- **Statik havuz**: mbedTLS'in `calloc`'u `ls_calloc`'a bağlı (4 × 296 B); çalışırken heap'e dokunulmaz (K-31).

Sınırlar (dürüst): uzun dönem anahtar depodadır (kullanıcı kararı, gösterim projesi); ileri gizlilik yoktur (K sızarsa
kaydedilmiş trafik çözülür); gürültü ya da sahte çerçeve yağmuru hizmeti engelleyebilir (her biri atılır ama hattı doldurur);
bring-up firmware'i şifresizdir.

Testler: HT-CR-01..05 ve 07 (`tests/host/crypto_test.c`, 51 kontrol: NIST GCM vektörleri TC2 / TC3 / TC4, el sıkışma, yanlış
anahtar, değiştirilmiş çerçeve, tekrar, havuz tepe kullanımı, boy sınırı), HT-CR-06 (JS ve Python uçları C ile bayt bayt aynı;
`aesgcm.js` = Node `crypto` 300 / 300), SC-CR (sayfa senaryoları), SIL-01..15 ve HT-DET-01 şifreli, HIL-01..14 (`ls_auth_fail`
= `ls_replay` = 0 şartı), FI-15 (kartta tekrar, değiştirme, şifresiz, yanlış anahtar).

## A-23 · Task süre ölçümü (`task_stats.c`, saf, K-29, 06.12.2026)

```
TaskStat { period_us, start_us, prev_tick_us, in_loop, has_tick, loops, sum_us, max_us, jit_us, misses, max_all_us, last_us }
ts_begin(t, now):  start = now ; in_loop = 1                    // bloklayan çağrıdan dönüş
ts_end(t, now):    in_loop değilse: yok say
                   d = now − start ; loops++ ; sum += d ; max = max(max, d) ; max_all = max(max_all, d) ; last = d ; in_loop = 0
ts_tick(t, now):   period 0 (olay güdümlü): yok say
                   has_tick ise: a = now − prev_tick ; jit = max(jit, |a − period|)
                                 a > 1,5 · period ise misses += max(1, round(a / period) − 1)   // 25 ms aralık, 10 ms periyot → 2
                   prev_tick = now ; has_tick = 1
ts_take(t, w):     w = { loops, avg = sum / loops (loops 0 ise 0), max, jit, misses, max_all } ; pencere alanları sıfırlanır
ts_permille(delta, total): total 0 → 0 ; min(1000, delta · 1000 / total) (32 bit taşmadan: delta ≤ total ≤ ~4,29e6 µs)
ts_encode(rows, n, win_ms, heap_free): n > 8 → 0 ; BE: win_ms(2) heap_free(2) n(1), satır başına 12 B; alanlar doyar
tx, saniyede bir: kritik bölgede her task'ın ts_take'i ; uxTaskGetSystemState → CPU sayaçları ; fark / toplam → ‰ ; TASKS
```

Saat: tur süreleri `timer_us()` (TIM2, 1 MHz serbest sayaç); CPU payları FreeRTOS çalışma süresi sayacı (aynı TIM2). Fark
`(uint32_t)(now − then)` ile alındığı için sayaç sarması (71 dk) sonucu bozmaz. Kayıt başına tek yazar (kendi task'ı), okuyan
yalnız tx; kopya ve sıfırlama kısa kritik bölgede (`task_mark.c`). Ölçüm kendi maliyetini de taşır: tur başına birkaç
toplama (< 1 µs). Testler: HT-TS-01 (tur, ortalama, en uzun; pencere sıfırlama, açılıştan beri en uzun kalır), HT-TS-02
(sapma, kaçan periyot 1,5 sınırı, olay güdümlüde ölçülmez, sayaç sarması), HT-TS-03 (‰ sınırları, kodlama boyu 101,
doyma, n > 8 reddi); kartta HIL `taskChecks` (`12_Performans` 9).
