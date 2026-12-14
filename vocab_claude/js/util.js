// 共用小工具
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'html') node.innerHTML = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function fmtTime(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
}

export async function fetchWithTimeout(url, opts = {}, ms = 20000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

export function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

export class AppError extends Error {
  constructor(code, message, detail) { super(message); this.code = code; this.detail = detail; }
}

let toastTimer;
export function toast(msg, ms = 2200) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}

const loaded = new Map();
export function loadScript(src) {
  if (!loaded.has(src)) {
    loaded.set(src, new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src; s.onload = resolve; s.onerror = () => { loaded.delete(src); reject(new Error('無法載入 ' + src)); };
      document.head.append(s);
    }));
  }
  return loaded.get(src);
}

export const cfg = () => window.APP_CONFIG || {};

export function settings() {
  try { return JSON.parse(localStorage.getItem('erv:settings') || '{}'); } catch { return {}; }
}
export function saveSettings(patch) {
  const s = { ...settings(), ...patch };
  try { localStorage.setItem('erv:settings', JSON.stringify(s)); } catch {}
  return s;
}

// 朗讀（瀏覽器內建語音，不經網路）
export function speak(text) {
  if (!('speechSynthesis' in window)) { toast('這個瀏覽器不支援朗讀'); return; }
  const st = settings();
  const lang = st.accent || 'en-US';
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang; u.rate = Number(st.rate || 1);
  const voices = speechSynthesis.getVoices();
  const v = voices.find((x) => x.lang === lang && /natural|enhanced|premium|google/i.test(x.name)) || voices.find((x) => x.lang === lang) || voices.find((x) => x.lang?.startsWith('en'));
  if (v) u.voice = v;
  speechSynthesis.speak(u);
}
