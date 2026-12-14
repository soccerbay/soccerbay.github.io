// 照片 → 英文文字（Tesseract.js，在裝置上執行，照片不上傳）
import { loadScript } from './util.js';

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

// 縮到最長邊 2400px、轉灰階，速度快很多，辨識率也比較穩
async function prepare(file) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(async () => {
    const img = new Image();
    img.src = URL.createObjectURL(file);
    await img.decode();
    return img;
  });
  const w0 = bmp.width, h0 = bmp.height;
  const scale = Math.min(1, 2400 / Math.max(w0, h0));
  const w = Math.round(w0 * scale), h = Math.round(h0 * scale);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.filter = 'grayscale(1) contrast(1.15)';
  ctx.drawImage(bmp, 0, 0, w, h);
  return c;
}

export function reflow(raw) {
  const paras = raw.replace(/\r/g, '').split(/\n\s*\n/);
  return paras.map((p) => {
    const lines = p.split('\n').map((l) => l.trim()).filter(Boolean);
    let out = '';
    for (const l of lines) {
      if (!out) out = l;
      else if (/[A-Za-z]-$/.test(out) && /^[a-z]/.test(l)) out = out.slice(0, -1) + l; // 行尾斷字
      else out += ' ' + l;
    }
    return out
      .replace(/[|]/g, 'I')
      .replace(/\s+([,.;:!?])/g, '$1')
      .replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
      .replace(/\s+/g, ' ')
      .trim();
  }).filter((p) => p && /[A-Za-z]{2,}/.test(p));
}

export async function ocrFiles(files, onProgress = () => {}) {
  const parts = [];
  for (let i = 0; i < files.length; i++) {
    const label = files.length > 1 ? `第 ${i + 1}／${files.length} 張：` : '';
    progressCb = (m) => {
      if (m.status === 'recognizing text') onProgress(`${label}辨識文字中`, m.progress);
      else if (/load|initializ/.test(m.status)) onProgress('第一次使用要下載辨識引擎（約 6 MB），之後會快很多', m.progress);
    };
    onProgress(`${label}準備照片`, 0);
    const canvas = await prepare(files[i]);
    const worker = await getWorker();
    const { data } = await worker.recognize(canvas);
    parts.push(...reflow(data.text || ''));
  }
  return parts;
}
