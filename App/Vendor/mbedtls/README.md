# mbedTLS (yalnız AES-128-GCM için gerekenler)

Kullanıcı kararı (06.12.2026, K-27): PC–kart protokolü AES-128-GCM ile şifrelenir; mbedTLS kullanılır, ondan yalnız ihtiyaç olan kadarı alınır.

| | |
|---|---|
| Sürüm | mbedTLS 2.16.2 |
| Kaynak | Yerel STM32CubeF7 paketi: `C:\Users\Asus\STM32Cube\Repository\STM32Cube_FW_F7_V1.17.4\Middlewares\Third_Party\mbedTLS` (indirme yapılmadı) |
| Lisans | Apache-2.0 (`LICENSE`, `apache-2.0.txt` bu klasörde) |
| Alınan kaynaklar (`App/Vendor/mbedtls/`) | `aes.c`, `gcm.c`, `cipher.c`, `cipher_wrap.c`, `platform.c`, `platform_util.c` |
| Alınan başlıklar (`App/Inc/mbedtls/`) | `aes.h`, `gcm.h`, `cipher.h`, `cipher_internal.h`, `platform.h`, `platform_util.h`, `platform_time.h`, `check_config.h`, `threading.h` |
| Değiştirilen | Hiçbiri. Yalnız `App/Inc/mbedtls/config.h` paketinkinin yerine yazıldı (yalnız AES, GCM, cipher katmanı; bellek statik havuza) |

Neden bu altı dosya: `gcm.c` (GCM kipi) alttaki AES'e `cipher.c` / `cipher_wrap.c` katmanıyla ulaşır; `aes.c` blok şifredir; `platform.c` / `platform_util.c` bellek yönlendirmesi ve güvenli silme (`mbedtls_platform_zeroize`) içindir. TLS, X.509, RSA, hash, rastgele sayı üreteci gibi diğer bütün modüller alınmadı.

Derleme: `App/` klasörü projede kaynak klasörü olduğu için bu dosyalar `.cproject` değişmeden derlenir; başlıklar `App/Inc` arama yolundan `mbedtls/...` olarak bulunur. Host testleri (`tests/host/Makefile`) aynı dosyaları derler.

Bu klasördeki `.c` dosyaları firmware kod tarzı kurallarının dışındadır (üçüncü parti kod, dokunulmaz).
