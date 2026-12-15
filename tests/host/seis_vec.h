/* A-21 senaryo dosyası okuyucu (build/seis_in.bin, üreten: test_seis_js.js gen).
   Dosya düzeni (little-endian): "SEI1", u32 adet; her senaryo: u8 tür, u8 ad boyu, ad, u16 full_mg,
   u32 nokta, u32 komut, komut × (u32 nokta, u8 kod), nokta × (tür 0: 3, tür 1: 6) float32. */
#ifndef SEIS_VEC_H
#define SEIS_VEC_H

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define VEC_MAX     16U
#define VEC_CMD_MAX 4U

typedef struct
{
    uint8_t type;                       // 0: sismik (3 float), 1: kalibrasyon (6 float)
    char name[32];
    uint16_t full_mg;
    uint32_t n;
    uint32_t ncmd;
    uint32_t cmd_at[VEC_CMD_MAX];
    uint8_t cmd[VEC_CMD_MAX];           // 1: seismic_full_begin
    float *data;
} Vec;

/* Dosyadan senaryoları okur; adet döner, hatada 0. */
static uint32_t vec_load(const char *path, Vec *v, uint32_t cap)
{
    FILE *fp = fopen(path, "rb");
    char magic[4];
    uint32_t count = 0U;

    if (fp == NULL)
    {
        fprintf(stderr, "senaryo dosyası yok: %s (önce: node test_seis_js.js gen)\n", path);
        return 0U;
    }
    if ((fread(magic, 1, 4, fp) != 4U) || (memcmp(magic, "SEI1", 4) != 0) || (fread(&count, 4, 1, fp) != 1U)
        || (count > cap))
    {
        fclose(fp);
        return 0U;
    }
    for (uint32_t s = 0; s < count; ++s)
    {
        uint8_t len = 0U;

        memset(&v[s], 0, sizeof(v[s]));
        if ((fread(&v[s].type, 1, 1, fp) != 1U) || (fread(&len, 1, 1, fp) != 1U) || (len >= sizeof(v[s].name))
            || (fread(v[s].name, 1, len, fp) != len) || (fread(&v[s].full_mg, 2, 1, fp) != 1U)
            || (fread(&v[s].n, 4, 1, fp) != 1U) || (fread(&v[s].ncmd, 4, 1, fp) != 1U) || (v[s].ncmd > VEC_CMD_MAX))
        {
            fclose(fp);
            return 0U;
        }
        for (uint32_t c = 0; c < v[s].ncmd; ++c)
        {
            if ((fread(&v[s].cmd_at[c], 4, 1, fp) != 1U) || (fread(&v[s].cmd[c], 1, 1, fp) != 1U))
            {
                fclose(fp);
                return 0U;
            }
        }
        size_t width = (v[s].type == 0U) ? 3U : 6U;
        v[s].data = malloc(sizeof(float) * width * v[s].n);
        if ((v[s].data == NULL) || (fread(v[s].data, sizeof(float) * width, v[s].n, fp) != v[s].n))
        {
            fclose(fp);
            return 0U;
        }
    }
    fclose(fp);
    return count;
}

/* float'ın bit deseni: JS tarafı aynı deseni karşılaştırır. */
static uint32_t fbits(float x)
{
    uint32_t u;

    memcpy(&u, &x, sizeof(u));
    return u;
}

#endif
