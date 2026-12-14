// YouTube 英文字幕：手動字幕優先，沒有就用自動產生（ASR）字幕
import { fetchTextViaProxy, workerUrl, aiAvailable, gemini, parseJsonLoose } from './net.js';
import { fetchWithTimeout, AppError } from './util.js';

export function parseVideoId(input) {
  const s = (input || '').trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  let u;
  try { u = new URL(s.startsWith('http') ? s : 'https://' + s); } catch { return null; }
  const host = u.hostname.replace(/^www\.|^m\.|^music\./, '');
  if (host === 'youtu.be') return u.pathname.slice(1, 12) || null;
  if (host.endsWith('youtube.com') || host.endsWith('youtube-nocookie.com')) {
    if (u.searchParams.get('v')) return u.searchParams.get('v').slice(0, 11);
    const m = u.pathname.match(/\/(?:shorts|embed|live|v)\/([A-Za-z0-9_-]{11})/);
    if (m) return m[1];
  }
  return null;
}

export const ERROR_TEXT = {
  NO_ENGLISH: '這支影片沒有英文字幕（連自動產生的英文字幕也沒有）。',
  NO_CAPTIONS: '這支影片關閉了字幕功能。',
  VIDEO_UNAVAILABLE: '找不到這支影片，可能是私人影片或已被刪除。',
  AGE_RESTRICTED: '這支影片有年齡限制，需要登入才能看，抓不到字幕。',
  BOT_DETECTED: 'YouTube 把抓字幕的伺服器當成機器人擋下來了。',
  IP_BLOCKED: 'YouTube 封鎖了抓字幕伺服器的 IP。',
  PO_TOKEN: '這支影片的字幕需要 YouTube 播放器產生的驗證碼（PO Token），代理伺服器拿不到。',
  EMPTY: '字幕內容是空的。',
  UNPARSABLE: '讀不懂 YouTube 回傳的頁面（YouTube 可能改版了）。'
};

export function cleanCaption(t) {
  return String(t || '')
    .replace(/\n+/g, ' ')
    .replace(/\[(?:music|applause|laughter|laughs|cheering|inaudible|silence|__)\]/gi, ' ')
    .replace(/[♪♫]+[^♪♫]*[♪♫]+/g, ' ')
    .replace(/[♪♫]/g, ' ')
    .replace(/^\s*>>\s*/g, '').replace(/\s>>\s/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseJson3(text) {
  const data = JSON.parse(text);
  const segs = [];
  for (const ev of data.events || []) {
    if (!ev.segs) continue;
    const t = cleanCaption(ev.segs.map((s) => s.utf8 || '').join(''));
    if (!t) continue;
    segs.push({ start: (ev.tStartMs || 0) / 1000, dur: (ev.dDurationMs || 0) / 1000, text: t });
  }
  return segs;
}

export function parseTimedTextXml(text) {
  const doc = new DOMParser().parseFromString(text, 'text/xml');
  const out = [];
  const decode = (s) => { const ta = document.createElement('textarea'); ta.innerHTML = s; return ta.value; };
  for (const n of doc.querySelectorAll('text')) {
    const t = cleanCaption(decode(n.textContent));
    if (t) out.push({ start: +n.getAttribute('start') || 0, dur: +n.getAttribute('dur') || 0, text: t });
  }
  for (const n of doc.querySelectorAll('p')) { // srv3 格式
    const t = cleanCaption(decode(n.textContent));
    if (t) out.push({ start: (+n.getAttribute('t') || 0) / 1000, dur: (+n.getAttribute('d') || 0) / 1000, text: t });
  }
  return out;
}

export function pickTrack(tracks) {
  const isEn = (t) => /^en(-|$)/i.test(t.languageCode || '');
  const en = (tracks || []).filter(isEn);
  const pref = (t) => (t.languageCode === 'en' ? 0 : /^en-(US|GB)$/i.test(t.languageCode) ? 1 : 2);
  const manual = en.filter((t) => t.kind !== 'asr').sort((a, b) => pref(a) - pref(b))[0];
  const asr = en.filter((t) => t.kind === 'asr').sort((a, b) => pref(a) - pref(b))[0];
  return manual || asr || null;
}

function extractPlayerResponse(html) {
  const i = html.indexOf('ytInitialPlayerResponse');
  if (i < 0) return null;
  const start = html.indexOf('{', i);
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let j = start; j < html.length; j++) {
    const c = html[j];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) { try { return JSON.parse(html.slice(start, j + 1)); } catch { return null; } } }
  }
  return null;
}

// 主要入口：回傳 { videoId, title, kind: 'manual'|'asr'|'ai', lang, segments, via }
export async function fetchTranscript(videoId, onStatus = () => {}) {
  const problems = [];
  const w = workerUrl();
  if (w) {
    onStatus('透過你的 Worker 讀取字幕…');
    try {
      const r = await fetchWithTimeout(`${w}/yt?v=${videoId}`, {}, 30000);
      const data = await r.json().catch(() => ({}));
      if (r.ok && data.segments?.length) return { ...data, via: 'worker' };
      const code = data.error || `HTTP_${r.status}`;
      if (['NO_ENGLISH', 'NO_CAPTIONS', 'VIDEO_UNAVAILABLE', 'AGE_RESTRICTED'].includes(code)) {
        throw new AppError(code, ERROR_TEXT[code], data.languages ? ['影片有的字幕語言：' + data.languages.join(', ')] : []);
      }
      problems.push(`Worker：${ERROR_TEXT[code] || data.message || code}`);
    } catch (e) {
      if (e instanceof AppError) throw e;
      problems.push(`Worker：${e.name === 'AbortError' ? '逾時' : '連不上（檢查 config.js 的 WORKER_URL）'}`);
    }
  }

  // 沒有 Worker（或 Worker 被擋）→ 試公共代理
  onStatus('透過公共代理讀取 YouTube 頁面…');
  try {
    const { text: html } = await fetchTextViaProxy(`https://www.youtube.com/watch?v=${videoId}&hl=en`, {
      onTry: (h) => onStatus(`透過 ${h} 讀取 YouTube 頁面…`)
    });
    const pr = extractPlayerResponse(html);
    if (!pr) throw new AppError(/g-recaptcha/.test(html) ? 'IP_BLOCKED' : 'UNPARSABLE', '');
    const ps = pr.playabilityStatus || {};
    if (ps.status === 'LOGIN_REQUIRED') throw new AppError(/bot/i.test(ps.reason || '') ? 'BOT_DETECTED' : 'AGE_RESTRICTED', '');
    if (ps.status === 'ERROR') throw new AppError('VIDEO_UNAVAILABLE', ERROR_TEXT.VIDEO_UNAVAILABLE);
    const title = pr.videoDetails?.title || '';
    const tracks = pr.captions?.playerCaptionsTracklistRenderer?.captionTracks;
    if (!tracks) throw new AppError('NO_CAPTIONS', ERROR_TEXT.NO_CAPTIONS);
    const track = pickTrack(tracks);
    if (!track) throw new AppError('NO_ENGLISH', ERROR_TEXT.NO_ENGLISH, ['影片有的字幕語言：' + tracks.map((t) => t.languageCode).join(', ')]);
    const base = track.baseUrl.replace('&fmt=srv3', '');
    if (base.includes('&exp=xpe')) throw new AppError('PO_TOKEN', '');
    onStatus('下載字幕…');
    const { text } = await fetchTextViaProxy(base + '&fmt=json3');
    let segments = [];
    try { segments = parseJson3(text); } catch { segments = parseTimedTextXml(text); }
    if (!segments.length) throw new AppError('EMPTY', '');
    return { videoId, title, kind: track.kind === 'asr' ? 'asr' : 'manual', lang: track.languageCode, segments, via: 'proxy' };
  } catch (e) {
    if (e instanceof AppError && ['NO_ENGLISH', 'NO_CAPTIONS', 'VIDEO_UNAVAILABLE', 'AGE_RESTRICTED'].includes(e.code)) throw e;
    problems.push(`公共代理：${ERROR_TEXT[e.code] || e.message}`);
    if (e.detail) problems.push(...[].concat(e.detail).map((d) => '　' + d));
  }
  throw new AppError('YT_FAILED', '抓不到這支影片的字幕。', problems);
}

// 備案：請 Gemini 聽寫影片（Google 伺服器直接讀 YouTube，不會被擋）
export async function transcribeWithAI(videoId, onStatus = () => {}) {
  if (!aiAvailable()) throw new AppError('NO_AI', '還沒有設定 AI 金鑰。');
  onStatus('AI 正在聽寫影片，長影片可能需要 1～3 分鐘…');
  const payload = {
    contents: [{
      parts: [
        { fileData: { fileUri: `https://www.youtube.com/watch?v=${videoId}` } },
        { text: 'Transcribe every word spoken in English in this video, verbatim, with normal English punctuation and capitalization. Do not translate, summarize, correct, or add anything. Return JSON: {"title": the video title if visible or a short descriptive title, "lines": [{"t": start time in seconds (number), "text": one sentence}]}.' }
      ]
    }],
    generationConfig: { temperature: 0, responseMimeType: 'application/json', mediaResolution: 'MEDIA_RESOLUTION_LOW' }
  };
  const out = parseJsonLoose(await gemini(payload, { timeout: 300000 }));
  const lines = Array.isArray(out) ? out : out.lines || [];
  const segments = lines.map((l) => ({ start: Number(l.t) || 0, dur: 0, text: cleanCaption(l.text) })).filter((s) => s.text);
  if (!segments.length) throw new AppError('EMPTY', 'AI 沒有聽寫出內容。');
  return { videoId, title: out.title || '', kind: 'ai', lang: 'en', segments, via: 'gemini' };
}
