/* mbedTLS 2.16.2 en küçük yapılandırması (K-27, PC–kart şifreli bağlantısı): yalnız AES-128 ve GCM.
   Paketin kendi config.h'i (yüzlerce seçenek) yerine bu dosya kullanılır; mbedTLS'te config.h kullanıcının düzenlemesi
   içindir (paketin diğer dosyaları değiştirilmedi, App/Vendor/mbedtls/README.md). Kaynak: STM32CubeF7 V1.17.4
   Middlewares/Third_Party/mbedTLS, Apache-2.0.
   Bellek: GCM bağlamı AES anahtar çizelgesini mbedtls_calloc ile ister; burada ls_calloc / ls_free'ye yönlenir
   (App/Src/link_sec.c, statik havuz): çalışırken heap kullanılmaz, sayı ve boy sabit (determinizm). */
#ifndef MBEDTLS_CONFIG_H
#define MBEDTLS_CONFIG_H

#include <stddef.h>

#define MBEDTLS_AES_C                   // AES blok şifresi (aes.c)
#define MBEDTLS_AES_ROM_TABLES          // tablolar flash'ta const: RAM'de tablo yok, açılışta tablo üretimi yok
#define MBEDTLS_GCM_C                   // Galois/Counter kipi (gcm.c)
#define MBEDTLS_CIPHER_C                // gcm.c alttaki blok şifreye cipher katmanıyla ulaşır (cipher.c, cipher_wrap.c)

#define MBEDTLS_PLATFORM_C              // platform.h: bellek fonksiyonlarını yönlendirmek için
#define MBEDTLS_PLATFORM_MEMORY
#define MBEDTLS_PLATFORM_CALLOC_MACRO ls_calloc
#define MBEDTLS_PLATFORM_FREE_MACRO   ls_free

void *ls_calloc(size_t n, size_t size);     // link_sec.c: statik havuzdan; yer yoksa NULL (mbedTLS hata kodu döner)
void ls_free(void *p);

#include "check_config.h"

#endif
