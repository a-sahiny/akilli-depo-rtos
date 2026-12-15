/* Bağlantı politikası (A-14 ctrl tarafı): TX birikmesi ve PC sessizliğinde READY → SAFE, neden kalkıp 200 ms kararlı
   olunca SYNC_REQ(LINK). S12: SAFE'ten her dönüş tam senkronla; eski GRANT'lar kendiliğinden sürmez. Saf modül, tek çağıran ctrl_task (10 ms). JS eşi common/health.js; host testi HT-LP. */
#ifndef LINK_POLICY_H
#define LINK_POLICY_H

#include <stdint.h>

#define LP_TX_STUCK_MS      300U        // SCENE 20 Hz: normalde son TX tamamlanması ≤ 50 ms önce
#define LP_RX_SILENT_MS     500U        // PC her 100 ms SENSOR gönderir
#define LP_STABLE_MS        200U        // SAFE'ten çıkmadan önce neden bu kadar yok olmalı

typedef enum
{
    LA_NONE = 0,
    LA_ENTER_SAFE,                      // yeni GRANT yok, STOP'lar bekler
    LA_SYNC                             // SYNC_REQ(LINK) → A-11b (S12: kısa kesintide de)
} LinkAction;

typedef enum
{
    LC_TX = 0x01,                       // TX birikmesi
    LC_RX = 0x02                        // PC sessiz
} LinkCause;

typedef struct
{
    uint8_t safe;                       // politikanın açtığı SAFE sürüyor
    uint8_t cause;                      // LinkCause bitleri (SAFE boyunca görülenler birikir)
    uint8_t stable;                     // neden yok, kararlılık sayılıyor
    uint32_t safe_since;
    uint32_t stable_since;
    uint32_t safe_count;
} LinkPolicy;

typedef struct
{
    uint32_t now;
    uint32_t tx_last_done_ms;           // tek yazar tx_task
    uint32_t last_rx_ms;                // son geçerli PC çerçevesi (parser)
    uint8_t tx_pending;                 // tx_ctrl_q'da öğe var ya da periyodik çerçeve zamanı geldi
    uint8_t mode_ready;                 // ctrl modu READY (SAFE'e yalnız READY'den girilir)
} LinkInput;

void link_policy_init(LinkPolicy *p);
LinkAction link_policy_step(LinkPolicy *p, const LinkInput *in);

#endif
