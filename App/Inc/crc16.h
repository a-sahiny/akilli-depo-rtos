/* CRC-16/CCITT-FALSE: poly 0x1021, init 0xFFFF, yansıma yok, xorout 0 (08_Protokol 2).
   Saf modül; parser_task (artımlı) ve frame_encode (toplu) kullanır. Kontrol: "123456789" -> 0x29B1. */
#ifndef CRC16_H
#define CRC16_H

#include <stddef.h>
#include <stdint.h>

#define CRC16_INIT 0xFFFFU

uint16_t crc16_step(uint16_t crc, uint8_t byte);           // bir bayt ekler, yeni CRC'yi döndürür (tablo ile)
uint16_t crc16_ccitt(const uint8_t *data, size_t len);     // CRC16_INIT'ten başlayarak tüm diziyi hesaplar

#endif
