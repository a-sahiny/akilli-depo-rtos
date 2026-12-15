# docs altındaki HTML sayfalarını tools/html kaynaklarından üretir. Teslim deposunda yalnız algoritma sayfaları (19),
# animasyonlu mimari (15) ve PC uygulamaları (PC, PC-K) üretilir.
#   python3 tools/html/build.py            -> bütün sayfaları yazar
#   python3 tools/html/build.py 17-01      -> yalnız istenen sayfa; "19" gibi bir önek o gruptaki bütün sayfalar
#   python3 tools/html/build.py --check    -> yazmaz; üretilen ile depodaki dosyayı karşılaştırır
# 17-01 sayfası gerçek kaynak dosyalarını ve "make -C tests/host" çıktısını gömer: gcc ve make gerekir.
# 19 sayfaları (algoritmalar) C kaynağını gömer, her vurgu çapasını kodda arar ve host test günlüklerini
# (tests/host/build/*.log) gösterir: önce "mingw32-make -C tests/host" koşulmuş olmalı.
import html
import json
import os
import re
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))


def read(*parts):
    with open(os.path.join(*parts), encoding='utf-8') as f:
        return f.read()


def build_15():
    d = os.path.join(HERE, '15_mimari')
    parts = ['p1_head.html', 'p2a_common.js', 'p2b_arch_gantt.js', 'p3a_map.js', 'p3b_sm_algo.js', 'p4_depo.js',
             'p5_proto_wd_imu_test.js', 'p6_kart_gen.js', 'p7_kart.js']
    return ''.join(read(d, p) for p in parts) + '</script>\n</body>\n</html>\n'


def build_pc():
    """PC uygulaması (14_PC_Simulator): 15. sayfanın ortak yardımcıları, haritası, depo simülasyonu ve Kart Ekranı.
    Stil 15. sayfadan alınır; kod kopyalanmaz, aynı kaynak dosyalar birleştirilir."""
    d = os.path.join(HERE, '15_mimari')
    head15 = read(d, 'p1_head.html')
    style = head15[head15.index('<style>') + len('<style>'):head15.index('</style>')].strip('\n')
    head = read(HERE, 'pc_app', 'head.html').replace('@@STYLE@@', style)
    parts = ['p2a_common.js', 'p3a_map.js', 'p4_depo.js', 'p6_kart_gen.js', 'p7_kart.js']
    return head + ''.join(read(d, p) for p in parts) + read(HERE, 'pc_app', 'start.js') + '</script>\n</body>\n</html>\n'


def build_17_e1():
    """Ekran modülü sayfası: stil hata raporu sayfasından (aynı bant düzeni, tek kopya)."""
    rep = read(HERE, '18_hata_raporu', 'page.html')
    style = rep[rep.index('<style>') + len('<style>'):rep.index('</style>')].strip('\n')
    return read(HERE, '17_E1_ekran', 'page.html').replace('@@STYLE@@', style)


def build_16():
    d = os.path.join(HERE, '16_deprem')
    head = read(d, 'tut_head.html').replace('@@STYLE@@', read(d, 'tut_style.css'))
    return (head + '\n/* Harita: 15_Animasyonlu_Mimari ile aynı tanım (04_Mimari 2) */\n'
            + read(d, 'tut_map.js') + read(d, 'tut_body.js') + read(d, 'tut_scenes.js'))


def listing(text, cls='code'):
    """Kaynak metni satır numaralı <pre>'ye çevirir; yorumları soluk gösterir."""
    out = []
    in_c = False
    for line in text.rstrip('\n').split('\n'):
        e = html.escape(line)
        if in_c or e.lstrip().startswith('/*'):
            e = '<span class="c">' + e + '</span>'
            in_c = '*/' not in line
        else:
            m = re.search(r'(^|[^:])(//.*)$', e)
            if m and e.count('"', 0, m.start(2)) % 2 == 0:
                e = e[:m.start(2)] + '<span class="c">' + m.group(2) + '</span>'
        out.append('<span class="l">' + e + '</span>')
    return '<pre class="' + cls + '">' + ''.join(out) + '</pre>'


def snippet(path, start_pat, end_pat):
    lines = read(path).split('\n')
    a = next(i for i, l in enumerate(lines) if start_pat in l)
    b = next(i for i in range(a, len(lines)) if lines[i].startswith(end_pat))
    return listing('\n'.join(lines[a:b + 1]), 'code short')


def make_program():
    """Windows'ta MSYS make geçici klasörü gcc'ye geçirmiyor: mingw32-make varsa o kullanılır (NOTLAR 7.1)."""
    if os.name == 'nt' and shutil.which('mingw32-make'):
        return 'mingw32-make'
    return 'make'


def build_17_01():
    d = os.path.join(HERE, '17_01_crc16_frame')
    mk = subprocess.run([make_program(), '-C', os.path.join(ROOT, 'tests', 'host'), '--no-print-directory', '-B'],
                        capture_output=True, text=True, encoding='utf-8', errors='replace')
    if mk.returncode != 0:
        sys.exit('make başarısız:\n' + mk.stdout + mk.stderr)
    makeout = ''.join('<span class="l">' + html.escape(l.replace(ROOT + os.sep, '').replace(ROOT + '/', '')) + '</span>'
                      for l in mk.stdout.strip().split('\n'))
    page = read(d, 'page_head.html')
    page = page.replace('@@STYLE@@', read(HERE, '16_deprem', 'tut_style.css'))
    page = page.replace('@@MAKEOUT@@', makeout)
    page = page.replace('@@SNIP_ENCODE@@', snippet(os.path.join(ROOT, 'App', 'Src', 'frame.c'), '/* SYNC..CRC dizilimini', '}'))
    for key, rel in [('frame_h', 'App/Inc/frame.h'), ('frame_c', 'App/Src/frame.c'), ('crc16_h', 'App/Inc/crc16.h'),
                     ('crc16_c', 'App/Src/crc16.c'), ('crc16_test_c', 'tests/host/crc16_test.c'),
                     ('frame_test_c', 'tests/host/frame_test.c'), ('Makefile', 'tests/host/Makefile')]:
        page = page.replace('@@SRC_' + key + '@@', listing(read(ROOT, *rel.split('/'))))
    page += read(d, 'fr_core.js') + read(d, 'scen.js') + read(d, 'page.js') + '</script>\n</body>\n</html>\n'
    left = re.findall(r'@@\w+@@', page)
    if left:
        sys.exit('doldurulmamış yer tutucu: ' + ', '.join(left))
    return page


A19 = os.path.join(HERE, '19_algo')


def line_html(lines):
    """Kaynak satırlarını tek tek HTML'e çevirir; yorumlar soluk (listing ile aynı kural)."""
    out = []
    in_c = False
    for line in lines:
        e = html.escape(line, quote=False)
        if in_c or e.lstrip().startswith('/*'):
            e = '<span class="c">' + e + '</span>'
            in_c = '*/' not in line
        else:
            m = re.search(r'(^|[^:])(//.*)$', e)
            if m and e.count('"', 0, m.start(2)) % 2 == 0:
                e = e[:m.start(2)] + '<span class="c">' + m.group(2) + '</span>'
        out.append(e)
    return out


def func_block(rel, func):
    """C dosyasından bir fonksiyon tanımı (hemen üstündeki yorumla): (ilk satır no, satırlar)."""
    lines = read(ROOT, *rel.split('/')).split('\n')
    pat = re.compile(r'^[A-Za-z_][^;]*\b' + re.escape(func) + r'\s*\(')
    defs = [i for i, l in enumerate(lines) if pat.match(l) and not l.rstrip().endswith(';')]
    if len(defs) != 1:
        sys.exit('fonksiyon tanımı bulunamadı ya da birden çok: ' + rel + '#' + func)
    a = d = defs[0]
    if a > 0 and lines[a - 1].rstrip().endswith('*/'):
        k = a - 1
        while not lines[k].lstrip().startswith('/*'):
            k -= 1
        a = k
    b = next(i for i in range(d, len(lines)) if lines[i] == '}')
    return a + 1, lines[a:b + 1]


def range_block(rel, start, until):
    """Bir dosyada start içeren satırdan until içeren satıra kadar (until hariç)."""
    lines = read(ROOT, *rel.split('/')).split('\n')
    hits = [i for i, l in enumerate(lines) if start in l]
    if len(hits) != 1:
        sys.exit('blok başlangıcı bulunamadı ya da birden çok: ' + rel + ' "' + start + '"')
    a = hits[0]
    b = next((i for i in range(a + 1, len(lines)) if until in lines[i]), None)
    if b is None:
        sys.exit('blok sonu bulunamadı: ' + rel + ' "' + until + '"')
    return a + 1, lines[a:b]


def code_json(spec_rel, js_files, base=A19):
    """Kod blokları + çapalar. Her çapa metni kendi bloğunda tam bir kez geçmeli; JS'in çağırdığı her çapa
    tanımlı, tanımlı her çapa JS'te kullanılmış olmalı: kod ile animasyon ayrışırsa sayfa üretilmez.
    spec_rel ve js_files base'e göredir (19 sayfaları için 19_algo, 23 için depo kökü)."""
    spec = json.loads(read(base, *spec_rel.split('/')))
    blocks = []
    texts = []
    for b in spec['blocks']:
        if 'func' in b:
            start, lines = func_block(b['file'], b['func'])
        else:
            start, lines = range_block(b['file'], b['from'], b['until'])
        blocks.append({'id': b['id'], 'title': b['title'], 'file': b['file'], 'start': start, 'html': line_html(lines)})
        texts.append('\n'.join(lines))
    ids = [b['id'] for b in blocks]
    anchors = {}
    for aid, (bid, sub) in spec['anchors'].items():
        if bid not in ids:
            sys.exit('çapa ' + aid + ': blok yok: ' + bid)
        bi = ids.index(bid)
        n = texts[bi].count(sub)
        if n != 1:
            sys.exit('çapa ' + aid + ': "' + sub + '" ' + bid + ' içinde ' + str(n) + ' kez geçiyor (1 olmalı)')
        anchors[aid] = [bi, texts[bi][:texts[bi].index(sub)].count('\n')]
    used = set()
    for js in js_files:
        used |= set(re.findall(r"(?:\btr\(|\ba:\s*)'([a-z]+\.[a-z0-9]+)'", read(base, *js.split('/'))))
    # scope: sayfa yalnız bu öneklerin izini anlatır (ör. A-09 'd.'); altyapı olarak gömülen JS'lerin (rsv.js) izleri
    # kendi sayfalarında denetlenir, burada laboratuvar onları göstermez (lab.js çapası olmayan izi atar)
    if 'scope' in spec:
        used = {u for u in used if any(u.startswith(p) for p in spec['scope'])}
    if used - set(anchors):
        sys.exit('JS tanımsız çapa çağırıyor: ' + ', '.join(sorted(used - set(anchors))))
    if set(anchors) - used:
        sys.exit('çapa tanımlı ama JS çağırmıyor: ' + ', '.join(sorted(set(anchors) - used)))
    return json.dumps({'blocks': blocks, 'anchors': anchors}, ensure_ascii=False).replace('</', '<\\/')


def log_html(name):
    path = os.path.join(ROOT, 'tests', 'host', 'build', name + '.log')
    if not os.path.exists(path):
        sys.exit('test günlüğü yok: tests/host/build/' + name + '.log (önce: mingw32-make -C tests/host)')
    return ''.join('<span class="l">' + html.escape(l, quote=False) + '</span>' for l in read(path).strip().split('\n'))


def build_19(sub):
    """19 Algoritmalar sayfası: stil (18 sayfası + algo.css), kod blokları, JS eşleri, kaynak ve test günlükleri."""
    d = os.path.join(A19, sub)
    rep = read(HERE, '18_hata_raporu', 'page.html')
    style = rep[rep.index('<style>') + len('<style>'):rep.index('</style>')].strip('\n') + '\n' + read(A19, 'common', 'algo.css')
    page = read(d, 'page.html').replace('@@STYLE@@', style)
    js = re.findall(r'@@JS:([\w/.\-]+)@@', page)
    if os.path.exists(os.path.join(d, 'code.json')):
        page = page.replace('@@CODE_JSON@@', code_json(sub + '/code.json', js))
    page = re.sub(r'@@JS:([\w/.\-]+)@@', lambda m: read(A19, *m.group(1).split('/')).rstrip('\n'), page)
    page = re.sub(r'@@SRCFN:([\w/.\-]+)#(\w+)@@', lambda m: listing('\n'.join(func_block(m.group(1), m.group(2))[1]), 'code short'), page)
    page = re.sub(r'@@SRC:([\w/.\-]+)@@', lambda m: listing(read(ROOT, *m.group(1).split('/'))), page)
    page = re.sub(r'@@LOG:(\w+)@@', lambda m: log_html(m.group(1)), page)
    # @@KPI_CHECKS:a,b@@: günlüklerdeki "(N kontrol" sayılarının toplamı; @@NUM:log:kelime@@: kelimeden önceki ilk sayı
    def log_text(name):
        log_html(name)                  # yoksa anlaşılır hata
        return read(ROOT, 'tests', 'host', 'build', name + '.log')
    page = re.sub(r'@@KPI_CHECKS:([\w,]+)@@', lambda m: str(sum(int(x) for name in m.group(1).split(',')
                                                                for x in re.findall(r'\((\d+) kontrol', log_text(name)))), page)
    page = re.sub(r'@@NUM:(\w+):(\w+)@@', lambda m: re.search(r'(\d+) ' + m.group(2), log_text(m.group(1))).group(1), page)
    left = re.findall(r'@@[A-Z_]+(?::[^@]*)?@@', page)
    if left:
        sys.exit('doldurulmamış yer tutucu: ' + ', '.join(left))
    return page


def build_17_f1():
    """Faz 1 sayfası: elle yazılmış tek dosya (kod gömmez)."""
    return read(HERE, '17_F1_bringup', 'page.html')


def build_21():
    """Test dokümanı (K-32): elle yazılmış tek dosya; kart sonuçları data-sonuc hücrelerinde, her tur elle güncellenir."""
    page = read(HERE, '21_testler', 'page.html')
    if 'sonuç bekleniyor' in page:
        print('UYARI 21_testler/page.html: doldurulmamış kart sonucu (data-sonuc) var', file=sys.stderr)
    return page


def build_22():
    """Saat ağacı (06.12.2026): 21'in stil tabanı + animasyon stili + elle yazılmış gövde + betik."""
    nl = chr(10)
    return (read(HERE, '22_saat', 'head.html') + read(HERE, '22_saat', 'extra.css') + '</style>' + nl + '</head>' + nl +
            read(HERE, '22_saat', 'body.html') + '<script>' + nl + read(HERE, '22_saat', 'page.js') + '</script>' + nl +
            '</body>' + nl + '</html>' + nl)


def build_17_u1():
    """Ürün firmware'i sayfası: F1'in stili (head.html) + elle yazılmış gövde; ölçülen sayılar gövdeye yazılıdır."""
    body = read(HERE, '17_U1_urun', 'body.html')
    if '{{' in body:
        sys.exit('17_U1_urun/body.html: doldurulmamış ölçüm yer tutucusu')
    return read(HERE, '17_U1_urun', 'head.html') + body


def build_20():
    """Proje durum raporu: U1 sayfasının stili + elle yazılmış gövde."""
    head = read(HERE, '17_U1_urun', 'head.html')
    head = re.sub(r'<title>.*?</title>', '<title>Akıllı Depo · Proje durum raporu ve yapılacaklar</title>', head)
    return head + read(HERE, '20_rapor', 'body.html')


def build_pc_kart():
    """PC kart modu: U1 sayfa stili + uygulama gövdesi; ortak modüller (HIL ile aynı fizik ve uzak beyin) ve KART
    çizicisi kopyalanmaz, kaynak dosyalarından birleştirilir."""
    head = read(HERE, '17_U1_urun', 'head.html')
    head = re.sub(r'<title>.*?</title>', '<title>PC uygulaması · Depo sahası (kart ve simülasyon)</title>', head)
    head = head.replace('</style>', read(HERE, 'pc_kart', 'style.css') + '</style>')
    head = head.replace('href="../../', 'href="../')
    c = os.path.join(HERE, '19_algo', 'common')
    mods = [os.path.join(HERE, '15_mimari', 'p6_kart_gen.js'), os.path.join(HERE, '15_mimari', 'p7_kart.js'),
            os.path.join(HERE, '17_01_crc16_frame', 'fr_core.js')]
    mods += [os.path.join(c, m) for m in ('depot.js', 'rsv.js', 'dispatch.js', 'deadlock.js')]
    mods += [os.path.join(HERE, '19_algo', 'a15_deprem', 'qc.js')]            # A-15 JS eşi (simülasyon kaynağı)
    mods += [os.path.join(c, m) for m in ('aesgcm.js', 'link_key.js', 'linksec.js')]   # K-27 şifreli bağlantı (pcbrain'den önce)
    mods += [os.path.join(c, m) for m in ('phys.js', 'pcbrain.js', 'quake_phys.js')]
    js = ''.join('/* ---- ' + os.path.relpath(m, HERE).replace(os.sep, '/') + ' ---- */\n' + read(m) + '\n' for m in mods)
    body = read(HERE, 'pc_kart', 'body.html')
    app = read(HERE, 'pc_kart', 'sahne.js') + read(HERE, 'pc_kart', 'kart_modu.js')
    return head + body + '<script>\n' + js + app + '</script>\n</body>\n</html>\n'


def build_23():
    """Kart yazılımı rehberi: codex "gozlem" teması (rehber.css + style.css), akış şeması ve kod çapaları (code.json),
    19 oynatıcısının CodeView'i ve codex adım kutuları (adimlar.js). @@JS:...@@ yolları depo köküne göredir."""
    d = os.path.join(HERE, '23_kart_rehber')
    css = read(ROOT, 'codex', 'ortak', 'rehber.css').strip('\n') + '\n' + read(d, 'style.css')
    page = read(d, 'page.html').replace('@@CSS@@', css.rstrip('\n'))
    js = re.findall(r'@@JS:([\w/.\-]+)@@', page)
    page = page.replace('@@CODE_JSON@@', code_json('tools/html/23_kart_rehber/code.json', js, ROOT))
    page = re.sub(r'@@JS:([\w/.\-]+)@@', lambda m: read(ROOT, *m.group(1).split('/')).rstrip('\n'), page)
    left = re.findall(r'@@[A-Z_]+(?::[^@]*)?@@', page)
    if left:
        sys.exit('doldurulmamış yer tutucu: ' + ', '.join(left))
    return page


def line_refs(page):
    """@@L:yol#metin@@ -> <code>yol:satır</code>. Metin dosyada tam bir satırda geçmeli (birden çok ya da hiç: sayfa üretilmez).
    Gösterimde App/ öneki atılır (rehberdeki "Src/product.c:123" biçimi)."""
    def one(m):
        rel, needle = m.group(1), html.unescape(m.group(2))
        lines = read(ROOT, *rel.split('/')).split('\n')
        hits = [i + 1 for i, s in enumerate(lines) if needle in s]
        if len(hits) != 1:
            sys.exit('satır çapası ' + rel + '#' + needle + ': ' + str(len(hits)) + ' eşleşme')
        shown = rel[4:] if rel.startswith('App/') else rel
        return '<code>' + shown + ':' + str(hits[0]) + '</code>'
    return re.sub(r'@@L:([\w/.\-]+)#(.+?)@@', one, page)


def build_23_task(name):
    """23 ekleri: task ve RTOS nesneleri (23_task_nesne) ve kart senaryolarının firmware akışı (23_senaryo_akis).
    İkisi aynı stili ve aynı grafiği (23_task_nesne/graf.js) kullanır; satır numaraları koddan bulunur (line_refs)."""
    t = os.path.join(HERE, '23_task_nesne')
    css = read(ROOT, 'codex', 'ortak', 'rehber.css').strip('\n') + '\n' + read(t, 'style.css')
    page = read(HERE, name, 'page.html').replace('@@CSS@@', css.rstrip('\n'))
    page = page.replace('@@GRAF@@', read(t, 'graf.js').rstrip('\n'))
    page = line_refs(page)
    left = re.findall(r'@@[A-Z_]+(?::[^@]*)?@@', page)
    if left:
        sys.exit('doldurulmamış yer tutucu: ' + ', '.join(left))
    return page


def build_24():
    """SystemView kayıtlarının raporu: elle yazılmış metin (page.html) + kayıt verisinden üretilen tablo ve grafikler.
    Veri: tools/html/24_systemview/veri.json (tests/hil/sysview_rapor.py üretir; results/ depoda olmadığı için veri depoya girer)."""
    d = os.path.join(HERE, '24_systemview')
    sys.path.insert(0, d)
    import sv_rapor
    page = sv_rapor.doldur(read(d, 'page.html'), os.path.join(d, 'veri.json'))
    sys.path.insert(0, os.path.join(HERE, '24_sv_genel'))   # 14. bölüm: 15.12 kısa turunun kartları (24-SG ile aynı)
    import sg
    return sg.doldur(page, os.path.join(d, 'kisa_tur.json'), os.path.join(ROOT, 'docs', '24_SystemView', 'ekran_1512'), 'ekran_1512')


def _css24():
    """24 SystemView raporunun stili: 24-SG ve 25-SAV aynı görünümü kullanır (kopya yok)."""
    p = read(HERE, '24_systemview', 'page.html')
    return p[p.index('<style>') + len('<style>'):p.index('</style>')].strip('\n')


def build_24_sg():
    """SystemView senaryoları (genel, sade): 15.12.2026 kısa turunun 18 senaryosu. Veri tools/html/24_systemview/kisa_tur.json
    (tests/hil/sysview_kisa_tur.py), ekran görüntüleri docs/24_SystemView/ekran_1512."""
    d = os.path.join(HERE, '24_sv_genel')
    sys.path.insert(0, d)
    import sg
    page = read(d, 'page.html').replace('@@CSS@@', _css24())
    return sg.doldur(page, os.path.join(HERE, '24_systemview', 'kisa_tur.json'),
                     os.path.join(ROOT, 'docs', '24_SystemView', 'ekran_1512'), 'ekran_1512')


def build_25_sav():
    """Bireysel savunma hazırlığı: elle yazılmış metin + SystemView bölümü kisa_tur.json'dan (24-SG ile aynı kartlar)."""
    d = os.path.join(HERE, '25_savunma')
    sys.path.insert(0, d)
    sys.path.insert(0, os.path.join(HERE, '24_sv_genel'))
    import sav
    page = read(d, 'page.html').replace('@@CSS@@', _css24())
    return sav.doldur(page, os.path.join(HERE, '24_systemview', 'kisa_tur.json'),
                      os.path.join(ROOT, 'docs', '24_SystemView', 'ekran_1512'), '../24_SystemView/ekran_1512')


def build_18_hr():
    """Faz 1 hata ve çözüm raporu: elle yazılmış tek dosya (kod gömmez)."""
    return read(HERE, '18_hata_raporu', 'page.html')


PAGES = {
    '19-IDX': (lambda: build_19('index'), 'docs/19_Algoritmalar/algoritmalar_dizini.html'),
    '19-00': (lambda: build_19('00_mimari'), 'docs/19_Algoritmalar/00_mimari/mimari_akis.html'),
    '19-A21': (lambda: build_19('a21_sismik'), 'docs/19_Algoritmalar/A21_sismik/A21_sismik_dedektor.html'),
    '19-A15': (lambda: build_19('a15_deprem'), 'docs/19_Algoritmalar/A15_deprem/A15_deprem_tepkisi.html'),
    '19-A08': (lambda: build_19('a08_rota'), 'docs/19_Algoritmalar/A08_rota/A08_rota_planlayici.html'),
    '19-A06': (lambda: build_19('a06_rezervasyon'), 'docs/19_Algoritmalar/A06_rezervasyon/A06_rezervasyon_dunya.html'),
    '19-A09': (lambda: build_19('a09_dagitim'), 'docs/19_Algoritmalar/A09_dagitim/A09_is_dagitici.html'),
    '19-A10': (lambda: build_19('a10_kilitlenme'), 'docs/19_Algoritmalar/A10_kilitlenme/A10_kilitlenme.html'),
    '19-A03': (lambda: build_19('a03_komut'), 'docs/19_Algoritmalar/A03_komut/A03_komut_yolu.html'),
    '19-A19': (lambda: build_19('a19_saglik'), 'docs/19_Algoritmalar/A19_saglik/A19_saglik_baglanti.html'),
    '19-A16': (lambda: build_19('a16_iz'), 'docs/19_Algoritmalar/A16_iz/A16_iz_gecikme.html'),
    '19-A18': (lambda: build_19('a18_ekran'), 'docs/19_Algoritmalar/A18_ekran/A18_ekran_boru_hatti.html'),
    '19-A11': (lambda: build_19('a11_inanc'), 'docs/19_Algoritmalar/A11_inanc/A11_robot_inanci.html'),
    '19-A22': (lambda: build_19('a22_sifreli'), 'docs/19_Algoritmalar/A22_sifreli/A22_sifreli_baglanti.html'),
    '15': (build_15, 'mimari/animasyonlu_mimari.html'),
    'PC': (build_pc, 'pc/pc_uygulamasi.html'),
    'PC-K': (build_pc_kart, 'pc/pc_kart_modu.html'),
}


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    check = '--check' in sys.argv
    names = []
    for a in args or list(PAGES):
        group = [a] if a in PAGES else [k for k in PAGES if k.startswith(a + '-')]
        if not group:
            sys.exit('bilinmeyen sayfa: ' + a)
        names += group
    bad = 0
    for n in names:
        fn, rel = PAGES[n]
        text = fn()
        out = os.path.join(ROOT, *rel.split('/'))
        if check:
            same = os.path.exists(out) and read(out) == text
            print(('AYNI   ' if same else 'FARKLI ') + rel)
            bad += 0 if same else 1
        else:
            os.makedirs(os.path.dirname(out), exist_ok=True)
            with open(out, 'w', encoding='utf-8', newline='\n') as f:
                f.write(text)
            print('yazıldı ' + rel + ' (' + str(len(text.encode('utf-8'))) + ' B)')
    sys.exit(1 if bad else 0)


if __name__ == '__main__':
    main()
