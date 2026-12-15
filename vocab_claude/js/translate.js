// 逐句中譯（學生勾選「中譯」才翻譯與顯示）
// 依序嘗試：Chrome 內建翻譯（電腦版、在裝置上執行）→ 老師的 Worker（Google 翻譯）→ Gemini → MyMemory
import { aiAvailable, gemini, parseJsonLoose, workerUrl } from './net.js';
import { cfg, fetchWithTimeout, AppError } from './util.js';

export const VIA_LABEL = { chrome: 'Chrome 內建翻譯', google: 'Google 機器翻譯', mymemory: 'MyMemory 機器翻譯', ai: 'AI 翻譯' };

const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('逾時')), ms))]);

// Chrome 內建翻譯：語言包已經在裝置上才直接用；還沒下載的話在背景下載，這次先用其他方式翻譯
let chromeTr = null;
let downloadStarted = false;
async function chromeTranslator() {
  if (!('Translator' in self)) return null;
  const opts = { sourceLanguage: 'en', targetLanguage: 'zh-Hant' };
  try {
    const a = await withTimeout(self.Translator.availability(opts), 2000);
    if (a === 'available') {
      if (!chromeTr) chromeTr = withTimeout(self.Translator.create(opts), 8000).catch(() => { chromeTr = null; return null; });
      return await chromeTr;
    }
    if ((a === 'downloadable' || a === 'downloading') && !downloadStarted) {
      downloadStarted = true; // 需要使用者點擊才能下載；勾選「中譯」本身就是點擊
      self.Translator.create(opts).then((t) => { chromeTr = Promise.resolve(t); }).catch(() => {});
    }
  } catch {}
  return null;
}

async function viaWorker(texts) {
  const w = workerUrl();
  if (!w) return null;
  const r = await fetchWithTimeout(`${w}/translate`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ texts, tl: 'zh-TW' })
  }, 20000);
  if (!r.ok) throw new Error('Worker HTTP ' + r.status);
  const d = await r.json();
  if (!Array.isArray(d.translations) || d.translations.length !== texts.length || d.translations.some((t) => !t)) throw new Error('Worker 回傳不完整');
  return { list: d.translations, via: d.via || 'google' };
}

async function viaGemini(texts) {
  if (!aiAvailable()) return null;
  const prompt = `把下面每一句英文翻譯成自然、通順的台灣繁體中文，給高中生參考。保持原本的順序與句數，不要加任何說明。
只回傳 JSON 字串陣列，長度必須是 ${texts.length}。

${JSON.stringify(texts)}`;
  const out = parseJsonLoose(await gemini({
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: { temperature: 0.2, responseMimeType: 'application/json' }
  }, { timeout: 60000 }));
  const list = Array.isArray(out) ? out : out.translations;
  if (!Array.isArray(list) || list.length !== texts.length) throw new Error('AI 回傳的句數不對');
  return { list: list.map(String), via: 'ai' };
}

// MyMemory：免註冊、支援 CORS；每次最多 500 bytes，匿名每天每個 IP 有字數上限
async function myMemoryOne(text) {
  const parts = [];
  let cur = '';
  for (const piece of text.split(/(?<=[,;:])\s+/)) {
    if (new TextEncoder().encode(cur + ' ' + piece).length > 450 && cur) { parts.push(cur); cur = piece; }
    else cur = cur ? cur + ' ' + piece : piece;
  }
  if (cur) parts.push(cur);
  const email = cfg().TRANSLATE_EMAIL ? `&de=${encodeURIComponent(cfg().TRANSLATE_EMAIL)}` : '';
  const out = [];
  for (const p of parts) {
    const r = await fetchWithTimeout(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(p)}&langpair=en|zh-TW${email}`, {}, 15000);
    const d = await r.json().catch(() => ({}));
    const t = d?.responseData?.translatedText || '';
    if (!r.ok || d.responseStatus >= 400 || !t || /MYMEMORY WARNING|QUOTA/i.test(t)) throw new Error('MyMemory 今天的免費額度用完了或暫時無法使用');
    out.push(t);
  }
  return out.join('');
}

// texts：要翻譯的句子（第一句是學生勾的那一句，其餘是順便一起翻的後面幾句）
// 回傳 [{ t, via }]，長度與 texts 相同；只保證第一句一定有結果，否則丟出錯誤
export async function translateSentences(texts) {
  const problems = [];
  const tr = await chromeTranslator();
  if (tr) {
    try { return [{ t: await withTimeout(tr.translate(texts[0]), 10000), via: 'chrome' }]; } catch (e) { problems.push('Chrome 內建翻譯：' + e.message); }
  }
  for (const fn of [viaWorker, viaGemini]) {
    try {
      const r = await fn(texts);
      if (r) return r.list.map((t) => ({ t, via: r.via }));
    } catch (e) { problems.push(e.message); }
  }
  try {
    return [{ t: await myMemoryOne(texts[0]), via: 'mymemory' }];
  } catch (e) { problems.push(e.message); }
  throw new AppError('TR_FAILED', '翻譯失敗。', problems);
}
