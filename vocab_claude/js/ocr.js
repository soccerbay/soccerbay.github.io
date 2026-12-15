// 照片 → 英文文字（Tesseract.js，在裝置上執行，照片不上傳）
import { loadScript } from './util.js';
import { isHeadingText as isHeading } from './nlp.js';

const base = new URL('../vendor/tesseract/', import.meta.url).href;
let workerPromise = null;
let progressCb = () => {};

async function getWorker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      await loadScript(base + 'tesseract.min.js');
      return window.Tesseract.createWorker('eng', 1, {
        workerPath: base + 'worker.min.js',
        corePath: base + 'core',
        langPath: base + 'lang',
        gzip: true,
        workerBlobURL: false,
        logger: (m) => progressCb(m)
      });
    })().catch((e) => { workerPromise = null; throw e; });
  }
  return workerPromise;
}

export async function loadBitmap(file) {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    const img = new Image();
    img.src = URL.createObjectURL(file);
    await img.decode();
    return img;
  }
}

// ── 影像前處理：去除光線不均與背面透過來的字 ─────────────────
// 1. 轉灰階；2. 在 1/4 大小的圖上用「最大值濾波＋模糊」估計紙張背景；3. 原圖除以背景。
// 文字（暗）留下，紙色、陰影、透過來的淡色字會變成接近白色。
// 用使用者的兩張照片測試，裝飾字體那張的單字辨識率從約 51% 提高到約 99%。
function boxBlur1D(src, dst, w, h, r, horizontal) {
  const len = horizontal ? w : h, lines = horizontal ? h : w;
  for (let l = 0; l < lines; l++) {
    const idx = (i) => (horizontal ? l * w + i : i * w + l);
    let sum = 0;
    for (let i = -r; i <= r; i++) sum += src[idx(Math.min(len - 1, Math.max(0, i)))];
    for (let i = 0; i < len; i++) {
      dst[idx(i)] = sum / (2 * r + 1);
      sum += src[idx(Math.min(len - 1, i + r + 1))] - src[idx(Math.max(0, i - r))];
    }
  }
}
function maxFilter1D(src, dst, w, h, r, horizontal) {
  const len = horizontal ? w : h, lines = horizontal ? h : w;
  for (let l = 0; l < lines; l++) {
    for (let i = 0; i < len; i++) {
      let m = 0;
      for (let j = Math.max(0, i - r); j <= Math.min(len - 1, i + r); j++) {
        const v = src[horizontal ? l * w + j : j * w + l];
        if (v > m) m = v;
      }
      dst[horizontal ? l * w + i : i * w + l] = m;
    }
  }
}

export function normalizeCanvas(canvas) {
  const w = canvas.width, h = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const g = new Float32Array(w * h);
  for (let i = 0, p = 0; i < g.length; i++, p += 4) g[i] = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
  // 縮小 4 倍估計背景
  const sw = Math.max(1, Math.floor(w / 4)), sh = Math.max(1, Math.floor(h / 4));
  const small = new Float32Array(sw * sh);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    let s = 0;
    for (let dy = 0; dy < 4; dy++) for (let dx = 0; dx < 4; dx++) s += g[Math.min(h - 1, y * 4 + dy) * w + Math.min(w - 1, x * 4 + dx)];
    small[y * sw + x] = s / 16;
  }
  const k = Math.max(1, Math.floor(Math.max(sw, sh) / 160)); // 最大值濾波半徑（約為文字筆畫粗細的幾倍）
  const t1 = new Float32Array(sw * sh), t2 = new Float32Array(sw * sh);
  maxFilter1D(small, t1, sw, sh, k, true);
  maxFilter1D(t1, t2, sw, sh, k, false);
  boxBlur1D(t2, t1, sw, sh, 2 * k + 1, true);
  boxBlur1D(t1, t2, sw, sh, 2 * k + 1, false);
  // 放大背景（雙線性）並相除
  for (let y = 0; y < h; y++) {
    const fy = Math.min(sh - 1.001, Math.max(0, (y + 0.5) / 4 - 0.5)), y0 = Math.floor(fy), ay = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(sw - 1.001, Math.max(0, (x + 0.5) / 4 - 0.5)), x0 = Math.floor(fx), ax = fx - x0;
      const i00 = y0 * sw + x0, i01 = i00 + (x0 + 1 < sw ? 1 : 0), i10 = i00 + (y0 + 1 < sh ? sw : 0), i11 = i10 + (x0 + 1 < sw ? 1 : 0);
      const bg = (t2[i00] * (1 - ax) + t2[i01] * ax) * (1 - ay) + (t2[i10] * (1 - ax) + t2[i11] * ax) * ay;
      const v = Math.min(255, Math.max(0, (g[y * w + x] / Math.max(bg, 1)) * 255));
      const p = (y * w + x) * 4;
      d[p] = d[p + 1] = d[p + 2] = v; d[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

// 調整大小：最長邊 1600～2400px（裁剪後的小區域會稍微放大，文字太小時辨識率差）
async function prepare(input) {
  let src = input, w0, h0;
  if (input instanceof HTMLCanvasElement) { w0 = input.width; h0 = input.height; }
  else { src = await loadBitmap(input); w0 = src.width; h0 = src.height; }
  const longest = Math.max(w0, h0);
  const scale = longest > 2400 ? 2400 / longest : longest < 1600 ? Math.min(2, 1600 / longest) : 1;
  const c = document.createElement('canvas');
  c.width = Math.round(w0 * scale); c.height = Math.round(h0 * scale);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return normalizeCanvas(c);
}

// ── 文字整理：項目符號、雜訊、斷行與段落 ───────────────────
// Tesseract 常把「•」辨識成 » « e *，把空心圓「◦」辨識成 o O 0 °
const FILLED = /^(?:[»«•●▪■◆*·®©@]|e|«»|»»)$/;
const HOLLOW = /^(?:[oO0°◦○□]|o\)|0\))$/;
const JUNK = /^(?:[^A-Za-z0-9]+|[A-Za-z][;:,|!]|[|!¡¦]|[A-Za-z]{1,2}[^A-Za-z0-9\s]+)$/;
const NUMBERED = /^(?:\d{1,2}|[a-hA-H])[.)]$/;

function cleanLine(line) {
  const tokens = line.trim().replace(/\s+/g, ' ').split(' ').filter(Boolean);
  let list = null;
  // 句首最多去掉 3 個項目符號或雜訊（例：「i; » Stakeholders」→ 項目「Stakeholders」）
  for (let n = 0; n < 3 && tokens.length > 1; n++) {
    const t = tokens[0], next = tokens[1];
    const nextStartsWord = /^[A-Z0-9"“(]/.test(next);
    if (HOLLOW.test(t) && nextStartsWord) { list = '◦'; tokens.shift(); continue; }
    if (FILLED.test(t) && (nextStartsWord || t !== 'e')) { list = list || '•'; tokens.shift(); continue; }
    if (JUNK.test(t) && !/^["“'(]/.test(t)) { tokens.shift(); continue; }
    break;
  }
  if (tokens.length > 1 && NUMBERED.test(tokens[0])) list = 'num';
  return { text: tokens.join(' '), list };
}

const looksLikeJunk = (text) => {
  const letters = (text.match(/[A-Za-z]/g) || []).length;
  const realWords = (text.match(/[A-Za-z]{3,}/g) || []).length;
  return letters < text.replace(/\s/g, '').length * 0.6 || realWords === 0 || (text.length < 12 && realWords < 2 && !/[.!?]$/.test(text));
};

function joinLines(lines) {
  let out = '';
  for (const l of lines) {
    if (!out) out = l;
    else if (/[A-Za-z]-$/.test(out) && /^[a-z]/.test(l)) out = out.slice(0, -1) + l; // 行尾斷字：circula- tion
    else out += ' ' + l;
  }
  return out.replace(/\|/g, 'I').replace(/\s+([,.;:!?])/g, '$1').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim();
}

// raw：Tesseract 的文字（空行分段）→ [{ text, heading?, list? }]
export function structureText(raw) {
  const rawLines = raw.replace(/\r/g, '').split('\n');
  // 一般行的長度（字元數），用來判斷「段落最後一行比較短」
  const lens = rawLines.map((l) => l.trim().length).filter((n) => n >= 20).sort((a, b) => a - b);
  const median = lens.length ? lens[Math.floor(lens.length / 2)] : 60;
  const paras = [];
  let cur = null, gap = false;
  const flush = () => { if (cur) { paras.push(cur); cur = null; } };
  for (const line of rawLines) {
    if (!line.trim()) { gap = true; continue; }
    const c = cleanLine(line);
    if (!c.text) continue;
    const prev = cur ? cur.lines[cur.lines.length - 1] : '';
    const prevEnds = /[.!?:;"')\]]$/.test(prev);
    const heading = !c.list && isHeading(c.text) && c.text.length < median * 0.8;
    let continues;
    if (!cur || c.list || cur.heading) continues = false;
    else if (gap) continues = !prevEnds && /^[a-z(]/.test(c.text);   // 空行之後、上一段沒結束、小寫開頭：同一段（Tesseract 常在段落中間多切一刀）
    else if (heading && prevEnds) continues = false;                   // 段落中間夾著標題
    else if (prevEnds && prev.length < median * 0.75 && /^[A-Z"“(]/.test(c.text)) continues = false; // 上一行短又有句尾標點：段落結束
    else continues = true;
    if (continues) cur.lines.push(c.text);
    else { flush(); cur = { lines: [c.text], list: c.list, heading }; }
    gap = false;
  }
  flush();
  return paras
    .map((p) => ({ text: joinLines(p.lines), list: p.list }))
    .filter((p) => p.text && !looksLikeJunk(p.text))
    .map((p) => (!p.list && isHeading(p.text) ? { text: p.text, heading: true } : p.list ? { text: p.text, list: p.list } : { text: p.text }));
}

// 段落 → 校對用的純文字（項目符號用 • ◦，標題、段落之間空一行）
export function paragraphsToText(paras) {
  let out = '';
  paras.forEach((p, i) => {
    const prev = paras[i - 1];
    if (i) out += p.list && prev?.list ? '\n' : '\n\n';
    out += (p.list === '•' || p.list === '◦' ? p.list + ' ' : '') + p.text;
  });
  return out;
}

export async function ocrImages(inputs, onProgress = () => {}) {
  const all = [];
  for (let i = 0; i < inputs.length; i++) {
    const label = inputs.length > 1 ? `第 ${i + 1}／${inputs.length} 張：` : '';
    progressCb = (m) => {
      if (m.status === 'recognizing text') onProgress(`${label}辨識文字中`, m.progress);
      else if (/load|initializ/.test(m.status)) onProgress('第一次使用要下載辨識引擎（約 6 MB），之後會快很多', m.progress);
    };
    onProgress(`${label}整理照片（去除陰影與背面透過來的字）`, 0);
    await new Promise((r) => setTimeout(r, 30));
    const canvas = await prepare(inputs[i]);
    const worker = await getWorker();
    const { data } = await worker.recognize(canvas);
    all.push(...structureText(data.text || ''));
  }
  return all;
}
