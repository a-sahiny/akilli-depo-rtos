/* 19_Algoritmalar ortak oynatıcı.
   CODE (build.py üretir): blocks[] = {id, title, file, start, html[]}; anchors{id: [blok, satır]}.
   Algoritmanın JS eşi tr(id, vars) çağırır; CodeView o çapanın satırını vurgular, VarView değişkenleri gösterir.
   Çapa metinleri build.py'de C kaynağında tek tek aranır: kod değişip çapa kaybolursa sayfa üretilmez. */
'use strict';
const ALGO = (function () {
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function fmt(v) {
    if (v === null || v === undefined) return '-';
    if (Array.isArray(v) || ArrayBuffer.isView(v)) return '[' + Array.from(v).map(fmt).join(', ') + ']';
    if (typeof v === 'number') {
      if (Number.isInteger(v)) return String(v);
      const a = Math.abs(v);
      if (a !== 0 && (a < 1e-3 || a >= 1e5)) return v.toExponential(3);
      return v.toFixed(4);
    }
    return String(v);
  }

  /* Gömülü kod görünümü: sekmeler (blok başına) + satır numaralı pre. */
  function CodeView(root, code, ids) {
    const blocks = ids.map(id => code.blocks.findIndex(b => b.id === id));
    const tabs = el('div', 'tabs');
    tabs.setAttribute('role', 'tablist');
    const file = el('div', 'codefile');
    const pres = [];
    const lines = [];
    let cur = -1;
    let hit = null;
    const seen = new Set();
    blocks.forEach((bi, k) => {
      if (bi < 0) throw new Error('kod bloğu yok: ' + ids[k]);
      const b = code.blocks[bi];
      const t = el('button', 'tab', b.title);
      t.type = 'button';
      t.setAttribute('role', 'tab');
      t.addEventListener('click', () => show(k));
      tabs.appendChild(t);
      const pre = el('pre', 'codepre');
      pre.setAttribute('role', 'tabpanel');
      pre.tabIndex = 0;
      const ls = b.html.map((h, i) => {
        const s = el('span', 'ln');
        s.innerHTML = '<i>' + (b.start + i) + '</i>' + h;
        pre.appendChild(s);
        return s;
      });
      pre.hidden = true;
      pres.push(pre);
      lines.push(ls);
    });
    root.appendChild(tabs);
    pres.forEach(p => root.appendChild(p));
    root.appendChild(file);

    function show(k) {
      if (k === cur) return;
      cur = k;
      pres.forEach((p, i) => { p.hidden = i !== k; });
      Array.from(tabs.children).forEach((t, i) => t.setAttribute('aria-selected', i === k ? 'true' : 'false'));
      const b = code.blocks[blocks[k]];
      file.textContent = b.file + ' : ' + b.start + '–' + (b.start + b.html.length - 1);
    }

    function locate(id) {
      const a = code.anchors[id];
      if (!a) return null;
      const k = blocks.indexOf(a[0]);
      return k < 0 ? null : { k: k, line: lines[k][a[1]] };
    }

    /* Satırı vurgular; pre kendi içinde kayar, sayfa kaymaz. */
    function mark(id) {
      const p = locate(id);
      if (!p) return;
      show(p.k);
      if (hit) hit.classList.remove('hit');
      hit = p.line;
      hit.classList.add('hit');
      hit.classList.add('seen');
      seen.add(hit);
      const pre = pres[p.k];
      const top = hit.offsetTop - pre.clientHeight / 2 + hit.offsetHeight / 2;
      pre.scrollTop = Math.max(0, top);
    }

    function trail(ids2) { ids2.forEach(id => { const p = locate(id); if (p) { p.line.classList.add('seen'); seen.add(p.line); } }); }
    function clear() { seen.forEach(l => l.classList.remove('seen')); seen.clear(); if (hit) hit.classList.remove('hit'); hit = null; }

    show(0);
    return { mark, trail, clear, show };
  }

  /* Değişken tablosu: son çapadaki değerler. */
  function VarView(root) {
    const info = el('div', 'stepinfo', 'Adım bekleniyor.');
    const tbl = el('table', 'vars');
    root.appendChild(info);
    root.appendChild(tbl);
    return {
      show(title, vars) {
        info.textContent = title;
        tbl.textContent = '';
        Object.keys(vars || {}).forEach(k => {
          const tr = el('tr');
          tr.appendChild(el('td', '', k));
          tr.appendChild(el('td', '', fmt(vars[k])));
          tbl.appendChild(tr);
        });
      }
    };
  }

  /* İz kaydı: algoritmanın tr çağrılarını toplar. */
  function Recorder() {
    const ev = [];
    return { ev, tr: (id, vars) => ev.push({ id, vars }) };
  }

  /* Üst gezinme: data-name taşıyan her bölüm için renkli nokta + sıra numarası. */
  function nav() {
    const wrap = document.getElementById('navWrap');
    if (!wrap) return;
    document.querySelectorAll('section[data-name]').forEach((s, i) => {
      let c = getComputedStyle(s).getPropertyValue('--acc').trim() || '#9DBF7E';
      if (c === '#0B0F1A') c = '#9DBF7E';
      const a = el('a', 'pill');
      a.href = '#' + s.id;
      a.style.setProperty('--c', c);
      a.innerHTML = '<i></i>' + s.getAttribute('data-name') + ' <small>' + String(i + 1).padStart(2, '0') + '</small>';
      wrap.appendChild(a);
    });
  }

  /* Bölüm görünür olunca yumuşak giriş (hareket azaltılmışsa yok). */
  function reveal() {
    nav();
    document.documentElement.classList.add('js');
    const els = document.querySelectorAll('.reveal');
    if (!('IntersectionObserver' in window)) { els.forEach(e => e.classList.add('in')); return; }
    const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { rootMargin: '0px 0px -8% 0px' });
    els.forEach(e => io.observe(e));
  }

  /* Tuval: CSS genişliğine göre piksel yoğunluğu. */
  function fitCanvas(cv, h) {
    const w = cv.clientWidth || 600;
    const r = Math.min(window.devicePixelRatio || 1, 2);
    if (cv.width !== Math.round(w * r) || cv.height !== Math.round(h * r)) {
      cv.width = Math.round(w * r);
      cv.height = Math.round(h * r);
      cv.style.height = h + 'px';
    }
    const g = cv.getContext('2d');
    g.setTransform(r, 0, 0, r, 0, 0);
    return { g, w, h };
  }

  const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  return { el, fmt, CodeView, VarView, Recorder, reveal, fitCanvas, reduced };
})();
