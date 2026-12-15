'use strict';
/* ===================== Ortak yardımcılar ===================== */
const CSSV = getComputedStyle(document.documentElement);
const COL = {};
['surface', 'plane', 'card', 'card2', 'text', 'dim', 'grid', 'axis', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'yr',
 'good', 'warn', 'serious', 'crit', 'rack'].forEach(k => { COL[k] = CSSV.getPropertyValue('--' + k).trim(); });
const ROBOT_COL = [null, COL.r1, COL.r2, COL.r3, COL.r4, COL.r5, COL.r6, COL.yr, COL.yr];   // 7, 8: yardımcı robotlar (kare)
const $ = id => document.getElementById(id);
const SVGNS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs, parent, text) {
  const e = document.createElementNS(SVGNS, tag);
  for (const k in attrs) { e.setAttribute(k, attrs[k]); }
  if (text !== undefined) { e.textContent = text; }
  if (parent) { parent.appendChild(e); }
  return e;
}
function htmlEl(tag, attrs, parent, html) {
  const e = document.createElement(tag);
  for (const k in (attrs || {})) {
    if (k === 'cls') { e.className = attrs[k]; } else { e.setAttribute(k, attrs[k]); }
  }
  if (html !== undefined) { e.innerHTML = html; }
  if (parent) { parent.appendChild(e); }
  return e;
}
function button(parent, label, cls, onclick) {
  const b = htmlEl('button', { cls: 'b' + (cls ? ' ' + cls : '') }, parent, label);
  b.addEventListener('click', onclick);
  return b;
}
const fmt = (n, d) => n.toFixed(d).replace('.', ',');
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/* Hi-DPI tuval: mantıksal w×h koordinatlarıyla çizilir. */
function setupCanvas(cv, w, h) {
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  cv.width = Math.round(w * dpr);
  cv.height = Math.round(h * dpr);
  if (!cv.style.width) { cv.style.width = '100%'; }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}
function canvasPos(cv, ev, w, h) {
  const r = cv.getBoundingClientRect();
  return { x: (ev.clientX - r.left) * w / r.width, y: (ev.clientY - r.top) * h / r.height };
}
const tipEl = $('tip');
function showTip(ev, html) {
  tipEl.innerHTML = html;
  tipEl.style.display = 'block';
  const w = tipEl.offsetWidth;
  const h = tipEl.offsetHeight;
  let x = ev.clientX + 14;
  let y = ev.clientY + 14;
  if (x + w > window.innerWidth - 6) { x = ev.clientX - w - 14; }
  if (y + h > window.innerHeight - 6) { y = ev.clientY - h - 14; }
  tipEl.style.left = x + 'px';
  tipEl.style.top = y + 'px';
}
function hideTip() { tipEl.style.display = 'none'; }
function logLine(box, html, max) {
  const d = htmlEl('div', {}, null, html);
  box.appendChild(d);
  while (box.childNodes.length > (max || 200)) { box.removeChild(box.firstChild); }
  box.scrollTop = box.scrollHeight;
}
function legendItem(parent, color, label, kind, tipHtml) {
  const s = htmlEl('span', {}, parent, '<i class="sw' + (kind === 'line' ? ' line' : '') + '" style="background:' + color + '"></i>' + label);
  if (tipHtml) {
    s.addEventListener('mousemove', ev => showTip(ev, tipHtml));
    s.addEventListener('mouseleave', hideTip);
  }
  return s;
}

/* Bölüm yöneticisi: yalnız görünen bölümün animasyonu çalışır. */
const SECTIONS = {};
let activeSection = 'mimari';
function showSection(name) {
  if (SECTIONS[activeSection] && SECTIONS[activeSection].leave) { SECTIONS[activeSection].leave(); }
  activeSection = name;
  document.querySelectorAll('section').forEach(s => s.classList.toggle('on', s.id === 's-' + name));
  document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('on', b.dataset.s === name));
  if (SECTIONS[name] && SECTIONS[name].enter) { SECTIONS[name].enter(); }
  hideTip();
}
document.querySelectorAll('#nav button').forEach(b => b.addEventListener('click', () => showSection(b.dataset.s)));
let lastFrame = 0;
function mainLoop(t) {
  const dt = lastFrame ? Math.min(0.05, (t - lastFrame) / 1000) : 0;
  lastFrame = t;
  const s = SECTIONS[activeSection];
  if (s && s.tick) {
    try { s.tick(dt); } catch (e) { console.error(e); }
  }
  requestAnimationFrame(mainLoop);
}

