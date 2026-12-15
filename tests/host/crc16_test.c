/* crc16.c host testi (HT-CRC, 13_Test_Plani).
   Test koşulları:
   1. "123456789" -> 0x29B1 (CRC-16/CCITT-FALSE kontrol değeri)
   2. Boş girdi -> 0xFFFF (başlangıç değeri aynen döner)
   3. Tek bayt 0x00 -> 0xE1F0; tablo, bit bit referansla 4 başlangıç x 256 baytta aynı
   4. Python ile ortak vektörler (binascii.crc_hqx(v, 0xFFFF)): "123456789" 0x29B1,
      HELLO başlığı 01 01 03 00 00 00 00 -> 0xE2DD, "A" -> 0xB915; adım adım = toplu */
#include "crc16.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

/* Tablosuz referans: her bit için polinom; tablonun doğruluğu buna göre sınanır. */
static uint16_t crc_bitwise(uint16_t crc, uint8_t byte)
{
    crc ^= (uint16_t)(byte << 8);
    for (int i = 0; i < 8; ++i)
    {
        if ((crc & 0x8000U) != 0U)
        {
            crc = (uint16_t)((crc << 1) ^ 0x1021U);
        }
        else
        {
            crc = (uint16_t)(crc << 1);
        }
    }
    return crc;
}

/* Diziyi crc16_step ile bayt bayt hesaplar (parser'ın artımlı yolu). */
static uint16_t crc_by_steps(const uint8_t *data, size_t len)
{
    uint16_t crc = CRC16_INIT;
    for (size_t i = 0; i < len; ++i)
    {
        crc = crc16_step(crc, data[i]);
    }
    return crc;
}

int main(void)
{
    const uint8_t check[] = "123456789";
    const uint8_t hello_hdr[] = { 0x01, 0x01, 0x03, 0x00, 0x00, 0x00, 0x00 };
    const uint8_t letter_a[] = { 'A' };
    const uint8_t zero[] = { 0x00 };

    /* 1. Kontrol değeri */
    assert(crc16_ccitt(check, 9) == 0x29B1U);

    /* 2. Boş girdi: döngüye girilmez, NULL da kabul */
    assert(crc16_ccitt(NULL, 0) == 0xFFFFU);
    assert(crc16_ccitt(check, 0) == 0xFFFFU);

    /* 3. Tek bayt ve tablo taraması */
    assert(crc16_ccitt(zero, 1) == 0xE1F0U);
    const uint16_t starts[] = { 0x0000U, 0xFFFFU, 0x1234U, 0x8001U };
    for (size_t s = 0; s < sizeof starts / sizeof starts[0]; ++s)
    {
        for (unsigned b = 0; b < 256U; ++b)
        {
            assert(crc16_step(starts[s], (uint8_t)b) == crc_bitwise(starts[s], (uint8_t)b));
        }
    }

    /* 4. Python ile ortak vektörler; artımlı hesap toplu hesapla aynı */
    assert(crc16_ccitt(hello_hdr, sizeof hello_hdr) == 0xE2DDU);
    assert(crc16_ccitt(letter_a, 1) == 0xB915U);
    assert(crc_by_steps(check, 9) == 0x29B1U);
    assert(crc_by_steps(hello_hdr, sizeof hello_hdr) == 0xE2DDU);

    printf("PASS crc16 (HT-CRC 4/4)\n");
    return 0;
}
