/* Bağlantı politikası (A-14): TX birikmesi (son tamamlanma > 300 ms önce ve gönderilecek var) ya da PC sessizliği
   (> 500 ms) READY'yi SAFE'e alır. Neden kalkıp 200 ms kararlı kalınca SYNC_REQ(LINK): S12, SAFE'ten her dönüş tam
   senkronla (kısa kesintide de PC fail-safe'e girmiş, GRANT'lar kaybolmuş olabilir). Saf modül. */
#include "link_policy.h"

#include <string.h>

void link_policy_init(LinkPolicy *p)
{
    memset(p, 0, sizeof(*p));
}

LinkAction link_policy_step(LinkPolicy *p, const LinkInput *in)
{
    uint8_t now_cause = 0U;

    if ((in->tx_pending != 0U) && ((uint32_t)(in->now - in->tx_last_done_ms) > LP_TX_STUCK_MS))
    {
        now_cause |= LC_TX;
    }
    if ((uint32_t)(in->now - in->last_rx_ms) > LP_RX_SILENT_MS)
    {
        now_cause |= LC_RX;
    }
    if (p->safe == 0U)
    {
        if ((in->mode_ready == 0U) || (now_cause == 0U))
        {
            return LA_NONE;
        }
        p->safe = 1U;
        p->cause = now_cause;
        p->stable = 0U;
        p->safe_since = in->now;
        ++p->safe_count;
        return LA_ENTER_SAFE;
    }
    if (now_cause != 0U)
    {
        p->cause |= now_cause;                  // SAFE boyunca görülen nedenler birikir (RX sessizliği SYNC gerektirir)
        p->stable = 0U;
        return LA_NONE;
    }
    if (p->stable == 0U)
    {
        p->stable = 1U;
        p->stable_since = in->now;
        return LA_NONE;
    }
    if ((uint32_t)(in->now - p->stable_since) < LP_STABLE_MS)
    {
        return LA_NONE;
    }
    p->safe = 0U;
    p->stable = 0U;
    return LA_SYNC;                             // dünya yeniden uzlaştırılır, GRANT'lar senkrondan yeniden kurulur (S12)
}
