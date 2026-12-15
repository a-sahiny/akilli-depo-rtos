"""CubeMX'in ürettiği dosyalara onaylı USER CODE satırlarını ve CubeIDE proje ayarlarını uygular (docs/04 9, NOTLAR 8).

Kullanım:  python tools/cubemx/apply_user_code.py <proje kökü> [--check]
  --check: dosyaları değiştirmez; her satırın yerinde olup olmadığını söyler (çıkış kodu 0 = hepsi yerinde).

Yalnız USER CODE blokları ve .cproject değişir. Satırlar idempotenttir: ikinci çalıştırma bir şey eklemez.
CubeMX yeniden üretimi USER CODE bloklarını ve .cproject'teki kullanıcı eklerini korur.
"""
import os
import re
import sys

# (dosya, blok adı, eklenecek metin, eski içerik yerine mi konur)
EDITS = [
    ("Core/Src/main.c", "Includes", '#include "app.h"\n#include "watchdog.h"\n', False),
    ("Core/Src/main.c", "1", "  boot_capture();                 // reset bayrakları HAL_Init'ten önce (09_Watchdog 7.1)\n", False),
    ("Core/Src/main.c", "SysInit", "  watchdog_start();               // saat kuruldu: IWDG başlar, CubeMX init'leri bekçi altında (09 7.2)\n", False),
    ("Core/Src/main.c", "2", "  app_start();                    // nesneler ve task'lar; scheduler'ı aşağıdaki osKernelStart() başlatır\n", False),
    ("Core/Src/stm32f7xx_it.c", "Includes", '#include "watchdog.h"\n', False),
    ("Core/Src/stm32f7xx_it.c", "HardFault_IRQn 0", "  fault_note();                   // CFSR/HFSR ve neden yedek SRAM'e; döngü IWDG resetini bekler (09 7.8)\n", False),
    # 12. madde (H-02, kullanıcı onayı 04.12.2026): HAL_MPU_Enable MemManage'i açar, HardFault'a yükselmez
    ("Core/Src/stm32f7xx_it.c", "MemoryManagement_IRQn 0", "  fault_note();                   // MemManage açık (HAL_MPU_Enable): HardFault'a yükselmez, kayıt burada (09 7.8)\n", False),
    ("Core/Src/freertos.c", "Includes", '#include "board.h"\n', False),
    ("Core/Src/freertos.c", "4",
     "void vApplicationStackOverflowHook(xTaskHandle xTask, signed char *pcTaskName)\n"
     "{\n"
     "   (void)xTask;\n"
     "   board_stack_overflow((const char *)pcTaskName);   // REASON_STACK_OVERFLOW + görev adı, IWDG reseti\n"
     "}\n", True),
    ("Core/Src/freertos.c", "5",
     "void vApplicationMallocFailedHook(void)\n"
     "{\n"
     "   board_malloc_failed();                           // REASON_MALLOC_FAILED, IWDG reseti\n"
     "}\n", True),
    ("Core/Inc/FreeRTOSConfig.h", "1",
     "#ifndef __ASSEMBLER__\n"
     "void fatal(const char *file, int line);          /* App/Src/board.c: tek ölüm noktası */\n"
     "#endif\n"
     "#define configASSERT( x ) do { if (!(x)) { fatal(__FILE__, __LINE__); } } while (0)\n", True),
    # K-29 (kullanıcı onayı 06.12.2026): task başına CPU payı sayacı, TIM2 1 MHz (App/Src/rtstats.c)
    ("Core/Inc/FreeRTOSConfig.h", "Defines",
     "/* Task başına CPU payı (U3): sayaç TIM2, 1 MHz serbest (App/Src/rtstats.c) */\n"
     "#define configGENERATE_RUN_TIME_STATS 1\n"
     "#define portCONFIGURE_TIMER_FOR_RUN_TIME_STATS() rtstats_timer_init()\n"
     "#define portGET_RUN_TIME_COUNTER_VALUE() rtstats_counter()\n"
     "extern void rtstats_timer_init(void);\n"
     "extern unsigned long rtstats_counter(void);\n", False),
    # TICK-01 (kullanıcı onayı 06.12.2026): ctrl'nin 10 ms tiki tick kancasından; .ioc'te USE_TICK_HOOK 0 kalır
    ("Core/Inc/FreeRTOSConfig.h", "Defines",
     "/* ctrl'nin 10 ms tiki tick kancasından (TICK-01, App/Src/app_isr.c) */\n"
     "#undef configUSE_TICK_HOOK\n"
     "#define configUSE_TICK_HOOK 1\n", False),
]

BLOCK = r"(?P<head>[ \t]*/\* USER CODE BEGIN {name} \*/\r?\n)(?P<body>.*?)(?P<tail>[ \t]*/\* USER CODE END {name} \*/)"


def apply_block(text, name, add, replace):
    """Bloğu bulur; replace ise içeriği değiştirir, değilse içerikte yoksa ekler. (yeni metin, değişti mi, bulundu mu)"""
    m = re.search(BLOCK.format(name=re.escape(name)), text, flags=re.S)
    if m is None:
        return text, False, False
    nl = "\r\n" if m.group("head").endswith("\r\n") else "\n"
    want = add.replace("\n", nl)
    body = m.group("body")
    if replace:
        if body == want:
            return text, False, True
        new_body = want
    else:
        if want in body:
            return text, False, True
        new_body = body.rstrip("\r\n") + (nl if body.strip() else "") + want if body.strip() else want
    return text[:m.start("body")] + new_body + text[m.end("body"):], True, True


# .cproject: iki yapılandırmada App include yolu ve kaynak klasörü, iyileştirme ve uyarılar (12_Performans 2)
CPROJ_OPT = {
    "debug": "com.st.stm32cube.ide.mcu.gnu.managedbuild.tool.c.compiler.option.optimization.level.value.og",
    "release": "com.st.stm32cube.ide.mcu.gnu.managedbuild.tool.c.compiler.option.optimization.level.value.o2",
}
OTHER_FLAGS = ["-Wextra", "-Wdouble-promotion", "-fsingle-precision-constant"]


def patch_cproject(text):
    changed = False
    # Yapılandırmaları ayır: her biri <cconfiguration> ... </cconfiguration>
    parts = re.split(r"(<cconfiguration\b.*?</cconfiguration>)", text, flags=re.S)
    for i, part in enumerate(parts):
        if not part.startswith("<cconfiguration"):
            continue
        kind = "release" if ".release." in part else "debug"
        p = part
        # C derleyici include yolu: ../App/Inc
        def add_inc(m):
            block = m.group(0)
            if '"../App/Inc"' in block:
                return block
            return block.replace('<listOptionValue builtIn="false" value="../Core/Inc"/>',
                                 '<listOptionValue builtIn="false" value="../Core/Inc"/>\n\t\t\t\t\t\t\t\t\t'
                                 '<listOptionValue builtIn="false" value="../App/Inc"/>', 1)
        p = re.sub(r'<option [^>]*tool\.c\.compiler\.option\.includepaths[^>]*>.*?</option>', add_inc, p, flags=re.S)
        # Kaynak klasörü App
        if 'name="App"' not in p:
            p = p.replace('<entry flags="VALUE_WORKSPACE_PATH|RESOLVED" kind="sourcePath" name="Core"/>',
                          '<entry flags="VALUE_WORKSPACE_PATH|RESOLVED" kind="sourcePath" name="App"/>\n\t\t\t\t\t\t'
                          '<entry flags="VALUE_WORKSPACE_PATH|RESOLVED" kind="sourcePath" name="Core"/>', 1)
        # İyileştirme seviyesi: Debug -Og, Release -O2
        def set_opt(m):
            tag = m.group(0)
            # CubeIDE penceresi öznitelik sırasını değiştirebiliyor: doğru değer varsa sıraya bakılmaz
            if ' value="%s"' % CPROJ_OPT[kind] in tag:
                return tag
            tag = re.sub(r'\s*value="[^"]*"', "", tag)
            return tag.replace("/>", ' value="%s"/>' % CPROJ_OPT[kind]) if tag.endswith("/>") else tag
        p = re.sub(r'<option id="com\.st\.stm32cube\.ide\.mcu\.gnu\.managedbuild\.tool\.c\.compiler\.option\.optimization\.level\.[0-9]+"[^>]*/>',
                   set_opt, p)
        # Release'te de hata ayıklama bilgisi (12_Performans 2: -O2 -g3)
        if kind == "release":
            p = p.replace("tool.c.compiler.option.debuglevel.value.g0", "tool.c.compiler.option.debuglevel.value.g3")
        # Ek uyarı bayrakları: C derleyici aracına "Other flags" seçeneği
        if "tool.c.compiler.option.otherflags" not in p:
            flags = "".join('\n\t\t\t\t\t\t\t\t\t<listOptionValue builtIn="false" value="%s"/>' % f for f in OTHER_FLAGS)
            opt = ('<option IS_BUILTIN_EMPTY="false" IS_VALUE_EMPTY="false" id="com.st.stm32cube.ide.mcu.gnu.managedbuild.'
                   'tool.c.compiler.option.otherflags.%d" superClass="com.st.stm32cube.ide.mcu.gnu.managedbuild.tool.c.'
                   'compiler.option.otherflags" valueType="stringList">%s\n\t\t\t\t\t\t\t\t</option>\n\t\t\t\t\t\t\t\t'
                   % (7100 + i, flags))
            p = re.sub(r'(<option [^>]*tool\.c\.compiler\.option\.includepaths)', lambda m: opt + m.group(1), p, count=1)
        if p != part:
            parts[i] = p
            changed = True
    return "".join(parts), changed


def main():
    root = sys.argv[1]
    check = "--check" in sys.argv[2:]
    missing = 0
    for rel, name, add, replace in EDITS:
        path = os.path.join(root, rel)
        with open(path, encoding="utf-8", newline="") as f:
            text = f.read()
        new, changed, found = apply_block(text, name, add, replace)
        if not found:
            print("NO BLOCK  %s USER CODE %s" % (rel, name))
            missing += 1
            continue
        if changed:
            missing += 1
            print(("MISSING   " if check else "ADDED     ") + "%s USER CODE %s" % (rel, name))
            if not check:
                with open(path, "w", encoding="utf-8", newline="") as f:
                    f.write(new)
        else:
            print("PRESENT   %s USER CODE %s" % (rel, name))
    path = os.path.join(root, ".cproject")
    with open(path, encoding="utf-8", newline="") as f:
        text = f.read()
    new, changed = patch_cproject(text)
    if changed:
        missing += 1
        print(("MISSING   " if check else "ADDED     ") + ".cproject (App, -Og/-O2, -g3, warnings)")
        if not check:
            with open(path, "w", encoding="utf-8", newline="") as f:
                f.write(new)
    else:
        print("PRESENT   .cproject")
    if check and missing:
        sys.exit(1)


if __name__ == "__main__":
    main()
