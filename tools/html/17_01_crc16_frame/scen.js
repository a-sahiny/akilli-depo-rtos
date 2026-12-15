// Sayfadaki adım adım senaryolar. roles: her baytın hangi çerçeveye ait olduğu (renk için).
function mkScenarios() {
  const S = [];
  const SES = 0x3C1A;
  const enc = (type, seq, pl) => frameEncode(128, type, SES, seq, pl);
  const chunks = (bytes, k, t0, e, roles) => { const ops = []; for (let i = 0, t = t0; i < bytes.length; i += k, t++) { ops.push({ p: bytes.slice(i, i + k), t, e, r: roles ? roles.slice(i, i + k) : null }); } return ops; };
  const tag = (arr, id) => arr.map(() => id);
  {
    const f = enc(0x04, 42, [1, 0, 5, 1, 21, 6, 0, 3]);
    S.push({ id: 'ok', name: 'Sağlam çerçeve', desc: 'EVENT (0x04, 8 B yük) üçer baytlık parçalarla gelir. Her parça ayrı frame_push çağrısıdır; durum makinesi parçalar arasında kaldığı yerden sürer.', ops: chunks(f, 3, 100, 0, tag(f, 1)) });
  }
  {
    const f = enc(0x05, 43, [2, 0xA5, 0x5A, 30]);
    S.push({ id: 'syncpay', name: 'Yükte A5 5A', desc: 'RELEASE yükündeki event_seq = 0xA55A. Çerçeve başladıktan sonra A5 5A sıradan veri baytıdır; LEN yükün nerede bittiğini söyler, yeniden senkron olmaz.', ops: chunks(f, 5, 100, 0, tag(f, 1)) });
  }
  {
    const f = enc(0x01, 1, [0x50, 1, 0]);
    const s = [0xA5, ...f];
    S.push({ id: 'a5a5', name: 'A5 A5 5A', desc: 'Önde fazladan bir A5 var. HUNT_5A durumunda ikinci A5 gelince ilki çöp sayılır, yeni A5 aday olur; çerçeve kaçmaz.', ops: [{ p: s, t: 100, e: 0, r: [0, ...tag(f, 1)] }] });
  }
  {
    const bad = [0xA5, 0x5A, 0x01, 0x06, 118, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66];
    const f = enc(0x06, 44, [1, 7, 0, 4, 0]);
    S.push({ id: 'len118', name: 'LEN 118', desc: 'LEN baytı 117 sınırını aşıyor. Hata LEN gelir gelmez verilir: yük baytları tampona hiç yazılmaz (taşma yolu yok). Ardından gelen sağlam JOB çerçevesi kaçmaz.', ops: [{ p: [...bad, ...f], t: 100, e: 0, r: [...tag(bad, 9), ...tag(f, 2)] }] });
  }
  {
    const fs = []; for (let i = 0; i < 4; i++) { fs.push(enc(0x06, 100 + i, [0x01, 0x10 + i, 0, 4, 0])); }
    fs[0][4] = 40;
    const s = [].concat(...fs); const roles = [].concat(...fs.map((f, i) => tag(f, i === 0 ? 9 : i + 1)));
    S.push({ id: 'swallow', name: 'Bozuk LEN sağlamları yutar', desc: 'İlk JOB çerçevesinin LEN baytı 5 yerine 40 okunmuş. Parser 51 bayt bekler ve arkadaki üç sağlam çerçevenin baytlarını yük sanar. CRC tutmayınca tampondaki ilk A5\'ten itibaren 35 bayt rep tamponuna alınır ve yeniden beslenir: üç çerçevenin üçü de kurtulur.', ops: chunks(s, 8, 100, 0, roles) });
  }
  {
    const fs = []; for (let i = 0; i < 6; i++) { fs.push(enc(0x05, 200 + i, [3, 0, 20 + i, 24 + i])); }
    fs[0][4] = 60; fs[1][4] = 20;
    const s = [].concat(...fs); const roles = [].concat(...fs.map((f, i) => tag(f, i < 2 ? 9 : i + 1)));
    S.push({ id: 'nested', name: 'İç içe iki bozuk', desc: 'İki ardışık RELEASE çerçevesinin LEN baytları bozuk (60 ve 20). Birinci hatadan sonra yeniden beslenen baytların içinde ikinci bozuk çerçeve de hata verir. Bu kez baytlar zaten rep tamponunda olduğu için kopyalanmaz; okuma konumu geri sarılır. Dört sağlam çerçevenin hepsi gelir.', ops: chunks(s, 16, 100, 0, roles) });
  }
  {
    const f = enc(0x03, 45, [1, 0, 9, 1, 24, 200, 11, 2, 3, 4, 60, 1]);
    const g = enc(0x03, 46, [1, 0, 10, 1, 24, 210, 11, 2, 3, 4, 60, 1]);
    S.push({ id: 'tmo', name: '21 ms sessizlik', desc: 'SENSOR çerçevesinin ilk 6 baytı geliyor, sonra hat 21 ms susuyor. frame_tick yarım çerçeveyi atar (frame_timeouts). Geç gelen kalan baytlar çöp sayılır; sonraki sağlam çerçeve geçer.', ops: [
      { p: f.slice(0, 6), t: 100, e: 0, r: tag(f.slice(0, 6), 1) }, { tick: 110, e: 0 }, { tick: 121, e: 0 },
      { p: f.slice(6), t: 121, e: 0, r: tag(f.slice(6), 1) }, { p: g, t: 130, e: 0, r: tag(g, 2) }] });
  }
  {
    const f = enc(0x03, 47, [1, 0, 9, 1, 24, 200, 11, 2, 3, 4, 60, 1]);
    S.push({ id: 'late', name: 'Geç bayt (25 ms)', desc: 'Parser döngüsü 20 ms beklemeyle döner. 20. ms\'deki frame_tick sınırda kalır (20 > 20 değil). Kalan baytlar 25. ms\'de gelir ve frame_tick\'ten ÖNCE frame_push çalışır. Denetim frame_push\'un başında da yapıldığı için geç baytlar eski yarım çerçeveye eklenmez.', ops: [
      { p: f.slice(0, 6), t: 100, e: 0, r: tag(f.slice(0, 6), 1) }, { tick: 120, e: 0 }, { p: f.slice(6), t: 125, e: 0, r: tag(f.slice(6), 1) }] });
  }
  {
    const f = enc(0x04, 48, [1, 0, 6, 2, 9, 0, 0, 3]);
    const g = enc(0x04, 49, [1, 0, 7, 2, 9, 0, 0, 3]);
    S.push({ id: 'loss', name: 'UART kaybı', desc: 'Çerçevenin ortasında UART hata kesmesi geldi (ORE/FE/NE); ISR kayıp dönemini 4\'ten 5\'e artırdı. Parser yeni dönemi frame_push\'a verir; dönem çerçeve başladığındakinden farklı olduğu için yarım çerçeve atılır (frame_loss_drop). Yeni dönemle başlayan çerçeve geçer.', ops: [
      { p: f.slice(0, 7), t: 100, e: 4, r: tag(f.slice(0, 7), 1) }, { p: f.slice(7), t: 102, e: 5, r: tag(f.slice(7), 1) }, { p: g, t: 104, e: 5, r: tag(g, 2) }] });
  }
  return S;
}
if (typeof module !== 'undefined') { module.exports = { mkScenarios }; }
