/* ===================== PC uygulaması: yalnız depo bölümü çalışır (15. sayfanın bölüm yöneticisi tek bölümle) ===================== */
activeSection = 'depo';
if (SECTIONS.depo && SECTIONS.depo.enter) { SECTIONS.depo.enter(); }
requestAnimationFrame(mainLoop);
