// 跨網域抓取：先用老師自己的 Cloudflare Worker，沒有的話再試公共 CORS 代理
import { cfg, fetchWithTimeout, settings, AppError } from './util.js';

export function workerUrl() {
  const fromQuery = new URLSearchParams(location.search).get('worker');
  return (fromQuery || cfg().WORKER_URL || '').replace(/\/+$/, '');
}

// 回傳 { text, via, finalUrl }
export async function fetchTextViaProxy(url, { timeout = 20000, onTry } = {}) {
  const tried = [];
  const w = workerUrl();
  if (w) {
    onTry?.('你的 Worker');
    try {
      const r = await fetchWithTimeout(`${w}/fetch?url=${encodeURIComponent(url)}`, {}, timeout);
      if (r.ok) return { text: await r.text(), via: 'worker', finalUrl: r.headers.get('X-Final-Url') || url };
      tried.push(`Worker（HTTP ${r.status}）`);
    } catch (e) { tried.push(`Worker（${e.name === 'AbortError' ? '逾時' : '連不上'}）`); }
  }
  for (const p of cfg().PUBLIC_PROXIES || []) {
    const host = new URL(p).host;
    onTry?.(host);
    try {
      const r = await fetchWithTimeout(p + encodeURIComponent(url), {}, timeout);
      if (r.ok) {
        const text = await r.text();
        if (text && text.length > 200) return { text, via: host, finalUrl: url };
        tried.push(`${host}（內容空白）`);
      } else tried.push(`${host}（HTTP ${r.status}）`);
    } catch (e) { tried.push(`${host}（${e.name === 'AbortError' ? '逾時' : '連不上'}）`); }
  }
  throw new AppError('PROXY_FAILED', '所有代理都抓不到這個網址。', tried);
}

// ── Gemini ───────────────────────────────────────────────
export function aiAvailable() {
  return !!(cfg().GEMINI_VIA_WORKER && workerUrl()) || !!(cfg().ALLOW_STUDENT_KEY && settings().geminiKey);
}

export async function gemini(payload, { timeout = 120000 } = {}) {
  const models = cfg().GEMINI_MODELS || ['gemini-flash-latest'];
  const key = cfg().ALLOW_STUDENT_KEY ? settings().geminiKey : '';
  const viaWorker = cfg().GEMINI_VIA_WORKER && workerUrl() && !key;
  let lastErr;
  for (const model of models) {
    let r;
    try {
      if (viaWorker) {
        r = await fetchWithTimeout(`${workerUrl()}/gemini`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, payload })
        }, timeout);
      } else if (key) {
        r = await fetchWithTimeout(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(payload)
        }, timeout);
      } else {
        throw new AppError('NO_AI', '還沒有設定 AI 金鑰。');
      }
    } catch (e) {
      if (e instanceof AppError) throw e;
      throw new AppError('AI_NET', e.name === 'AbortError' ? 'AI 回應逾時，請稍後再試。' : '連不上 Gemini。');
    }
    if (r.status === 404) { lastErr = new AppError('AI_MODEL', `找不到模型 ${model}`); continue; }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      const msg = data?.error?.message || `HTTP ${r.status}`;
      if (r.status === 429) throw new AppError('AI_QUOTA', 'AI 用量已達上限，請稍後再試。', msg);
      if (r.status === 400 && /API key/i.test(msg)) throw new AppError('AI_KEY', 'Gemini 金鑰無效，請到「設定」檢查。', msg);
      throw new AppError('AI_ERR', 'AI 發生錯誤：' + msg, msg);
    }
    const text = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
    if (!text) throw new AppError('AI_EMPTY', 'AI 沒有回傳內容。', JSON.stringify(data).slice(0, 300));
    return text;
  }
  throw lastErr || new AppError('AI_MODEL', '找不到可用的 Gemini 模型，請在 config.js 更新 GEMINI_MODELS。');
}

export function parseJsonLoose(text) {
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { return JSON.parse(t); } catch {}
  const m = t.match(/[\[{][\s\S]*[\]}]/);
  if (m) return JSON.parse(m[0]);
  throw new Error('AI 回傳格式無法解析');
}
