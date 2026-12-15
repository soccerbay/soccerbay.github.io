/**
 * 讀英文．存單字 — Cloudflare Worker（免費方案即可）
 *
 * 為什麼需要它：瀏覽器的 CORS 規則不允許 GitHub Pages 上的網頁直接讀 YouTube 或新聞網站。
 * 伺服器對伺服器的請求不受 CORS 限制，所以由這個 Worker 代抓，再把結果加上 CORS 標頭交給網頁。
 *
 * 路徑
 *   GET  /health          → 測試用
 *   GET  /yt?v=影片ID      → 英文字幕（手動字幕優先，其次自動產生字幕）
 *   GET  /fetch?url=網址   → 代抓網頁 HTML（只限 http/https 的文字內容）
 *   POST /translate       → 逐句中譯（Google 翻譯免費端點，失敗再用 MyMemory）
 *   POST /gemini          → 代呼叫 Gemini（需設定祕密變數 GEMINI_API_KEY；沒設定就停用）
 *
 * 環境變數（Cloudflare 後台 → Worker → Settings → Variables）
 *   ALLOWED_ORIGINS  允許呼叫的網站，逗號分隔，例：https://你的帳號.github.io
 *                    （空白代表任何網站都能用，不建議）
 *   GEMINI_API_KEY   （選填，請用 Secret 類型）Gemini 金鑰
 *   MYMEMORY_EMAIL   （選填）MyMemory 備援翻譯用的 email，可提高每日免費額度
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
// 與 youtube-transcript-api 1.2.x 相同的 InnerTube 用戶端設定（YouTube 改版時通常只需要更新這裡）
const INNERTUBE_CLIENTS = [
  { clientName: 'ANDROID', clientVersion: '20.10.38' }
];
const MAX_BYTES = 4 * 1024 * 1024;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
    const originOk = !allowed.length || allowed.includes(origin);
    const cors = {
      'Access-Control-Allow-Origin': allowed.length ? (originOk ? origin : allowed[0]) : '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Expose-Headers': 'X-Final-Url',
      'Vary': 'Origin'
    };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (origin && !originOk) return json({ error: 'FORBIDDEN_ORIGIN', message: '這個網站沒有權限使用此 Worker（檢查 ALLOWED_ORIGINS）' }, 403, cors);

    try {
      if (url.pathname === '/health') return json({ ok: true, gemini: !!env.GEMINI_API_KEY }, 200, cors);
      if (url.pathname === '/yt') return await handleYouTube(url, cors);
      if (url.pathname === '/fetch') return await handleFetch(url, cors);
      if (url.pathname === '/gemini' && request.method === 'POST') return await handleGemini(request, env, cors);
      if (url.pathname === '/translate' && request.method === 'POST') return await handleTranslate(request, env, cors);
      return json({ error: 'NOT_FOUND' }, 404, cors);
    } catch (e) {
      return json({ error: e.code || 'ERROR', message: e.message, languages: e.languages }, e.status || 502, cors);
    }
  }
};

function json(obj, status, headers) {
  return new Response(JSON.stringify(obj), { status, headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' } });
}

function fail(code, message, status = 502, extra = {}) {
  const e = new Error(message); e.code = code; e.status = status; Object.assign(e, extra); return e;
}

// ── 一般網頁 ─────────────────────────────────────────────
function isPrivateHost(h) {
  h = h.toLowerCase();
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.localhost')) return true;
  if (/^\[?(::1|fc|fd|fe80)/.test(h)) return true;
  const m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return false;
  const [a, b] = [+m[1], +m[2]];
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

async function handleFetch(url, cors) {
  let target;
  try { target = new URL(url.searchParams.get('url') || ''); } catch { throw fail('BAD_URL', '網址格式不正確', 400); }
  if (!/^https?:$/.test(target.protocol) || isPrivateHost(target.hostname)) throw fail('BAD_URL', '只能抓公開的 http/https 網址', 400);
  const r = await fetch(target.href, {
    headers: { 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5', 'Accept-Language': 'en-US,en;q=0.9' },
    redirect: 'follow',
    cf: { cacheTtl: 600, cacheEverything: true }
  });
  const type = r.headers.get('Content-Type') || '';
  if (!/text\/|xhtml|xml|json/i.test(type)) throw fail('NOT_TEXT', '這個網址不是網頁或文字（' + type + '）', 415);
  const buf = await r.arrayBuffer();
  if (buf.byteLength > MAX_BYTES) throw fail('TOO_LARGE', '網頁太大', 413);
  return new Response(buf, { status: r.status, headers: { ...cors, 'Content-Type': type, 'X-Final-Url': r.url } });
}

// ── YouTube 字幕 ─────────────────────────────────────────
async function handleYouTube(url, cors) {
  const v = url.searchParams.get('v') || '';
  if (!/^[A-Za-z0-9_-]{11}$/.test(v)) throw fail('BAD_ID', '影片 ID 格式不正確', 400);
  const data = await youtubeTranscript(v);
  return json(data, 200, { ...cors, 'Cache-Control': 'public, max-age=3600' });
}

async function youtubeTranscript(videoId) {
  let cookie = 'CONSENT=YES+cb; SOCS=CAI';
  const getWatch = () => fetch(`https://www.youtube.com/watch?v=${videoId}&hl=en`, { headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9', Cookie: cookie } });
  let html = await (await getWatch()).text();
  if (html.includes('action="https://consent.youtube.com/s"')) {
    const m = html.match(/name="v" value="(.*?)"/);
    if (m) { cookie += '; CONSENT=YES+' + m[1]; html = await (await getWatch()).text(); }
  }
  const key = (html.match(/"INNERTUBE_API_KEY":\s*"([a-zA-Z0-9_-]+)"/) || [])[1];
  if (!key) {
    if (html.includes('class="g-recaptcha"')) throw fail('IP_BLOCKED', 'YouTube 封鎖了這個 Worker 的 IP');
    throw fail('UNPARSABLE', '讀不懂 YouTube 頁面');
  }
  const pageTitle = decodeEntities((html.match(/<meta name="title" content="([^"]*)"/) || html.match(/<title>([^<]*)<\/title>/) || [])[1] || '').replace(/ - YouTube$/, '');

  let lastErr = null;
  for (const client of INNERTUBE_CLIENTS) {
    const r = await fetch(`https://www.youtube.com/youtubei/v1/player?key=${key}&prettyPrint=false`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': UA, Cookie: cookie },
      body: JSON.stringify({ context: { client: { ...client, hl: 'en', gl: 'US' } }, videoId })
    });
    const pr = await r.json().catch(() => ({}));
    const ps = pr.playabilityStatus || {};
    if (ps.status === 'LOGIN_REQUIRED') {
      if (/not a bot/i.test(ps.reason || '')) { lastErr = fail('BOT_DETECTED', 'YouTube 要求驗證不是機器人'); continue; }
      throw fail('AGE_RESTRICTED', '影片有年齡限制', 403);
    }
    if (ps.status === 'ERROR') throw fail('VIDEO_UNAVAILABLE', '找不到影片', 404);
    const tracks = pr.captions?.playerCaptionsTracklistRenderer?.captionTracks;
    if (!tracks) { lastErr = fail('NO_CAPTIONS', '影片沒有字幕', 404); continue; }
    const track = pickTrack(tracks);
    if (!track) throw fail('NO_ENGLISH', '沒有英文字幕', 404, { languages: tracks.map((t) => t.languageCode) });
    const base = track.baseUrl.replace('&fmt=srv3', '');
    if (base.includes('&exp=xpe')) { lastErr = fail('PO_TOKEN', '字幕需要 PO Token'); continue; }
    const tr = await fetch(base + '&fmt=json3', { headers: { 'User-Agent': UA, Cookie: cookie } });
    const text = await tr.text();
    let segments = [];
    try { segments = parseJson3(text); } catch { segments = parseXml(text); }
    if (!segments.length) { lastErr = fail('EMPTY', '字幕內容空白'); continue; }
    return {
      videoId,
      title: pr.videoDetails?.title || pageTitle,
      kind: track.kind === 'asr' ? 'asr' : 'manual',
      lang: track.languageCode,
      segments
    };
  }
  throw lastErr || fail('UNKNOWN', '抓不到字幕');
}

function pickTrack(tracks) {
  const en = tracks.filter((t) => /^en(-|$)/i.test(t.languageCode || ''));
  const pref = (t) => (t.languageCode === 'en' ? 0 : /^en-(US|GB)$/i.test(t.languageCode) ? 1 : 2);
  const manual = en.filter((t) => t.kind !== 'asr').sort((a, b) => pref(a) - pref(b))[0];
  const asr = en.filter((t) => t.kind === 'asr').sort((a, b) => pref(a) - pref(b))[0];
  return manual || asr || null;
}

function clean(t) {
  return String(t || '').replace(/\n+/g, ' ').replace(/\[(?:music|applause|laughter|laughs|cheering|inaudible|silence|__)\]/gi, ' ')
    .replace(/[♪♫]+[^♪♫]*[♪♫]+/g, ' ').replace(/[♪♫]/g, ' ').replace(/^\s*>>\s*/g, '').replace(/\s>>\s/g, ' ').replace(/\s+/g, ' ').trim();
}

function parseJson3(text) {
  const data = JSON.parse(text);
  const out = [];
  for (const ev of data.events || []) {
    if (!ev.segs) continue;
    const t = clean(ev.segs.map((s) => s.utf8 || '').join(''));
    if (t) out.push({ start: (ev.tStartMs || 0) / 1000, dur: (ev.dDurationMs || 0) / 1000, text: t });
  }
  return out;
}

function decodeEntities(s) {
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n));
}

function parseXml(text) {
  const out = [];
  const re = /<text start="([\d.]+)"(?: dur="([\d.]+)")?[^>]*>([\s\S]*?)<\/text>/g;
  let m;
  while ((m = re.exec(text))) {
    const t = clean(decodeEntities(decodeEntities(m[3].replace(/<[^>]+>/g, ''))));
    if (t) out.push({ start: +m[1], dur: +(m[2] || 0), text: t });
  }
  return out;
}

// ── Gemini 代呼叫 ───────────────────────────────────────
async function handleGemini(request, env, cors) {
  if (!env.GEMINI_API_KEY) throw fail('NO_AI', '這個 Worker 沒有設定 GEMINI_API_KEY', 501);
  const { model, payload } = await request.json();
  if (!/^[a-z0-9.\-]+$/i.test(model || '')) throw fail('BAD_MODEL', '模型名稱不正確', 400);
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
    body: JSON.stringify(payload)
  });
  return new Response(r.body, { status: r.status, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8' } });
}

// ── 逐句中譯 ─────────────────────────────────────────────
async function googleTranslate(text, tl) {
  const r = await fetch(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=${tl}&dt=t&q=${encodeURIComponent(text)}`, { headers: { 'User-Agent': UA } });
  if (!r.ok) throw fail('TR_GOOGLE', 'Google 翻譯 HTTP ' + r.status);
  const d = await r.json();
  const out = (d?.[0] || []).map((x) => x?.[0] || '').join('');
  if (!out) throw fail('TR_GOOGLE', 'Google 翻譯回傳空白');
  return out;
}

async function myMemory(text, tl, email) {
  const de = email ? `&de=${encodeURIComponent(email)}` : '';
  const r = await fetch(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(text.slice(0, 480))}&langpair=en|${tl}${de}`);
  const d = await r.json().catch(() => ({}));
  const t = d?.responseData?.translatedText || '';
  if (!r.ok || d.responseStatus >= 400 || !t || /MYMEMORY WARNING|QUOTA/i.test(t)) throw fail('TR_MYMEMORY', 'MyMemory 無法使用');
  return t;
}

async function handleTranslate(request, env, cors) {
  const { texts, tl = 'zh-TW' } = await request.json();
  if (!Array.isArray(texts) || !texts.length || texts.length > 20) throw fail('BAD_INPUT', '一次最多 20 句', 400);
  if (!/^[a-zA-Z-]{2,8}$/.test(tl)) throw fail('BAD_INPUT', '語言代碼不正確', 400);
  const clean = texts.map((t) => String(t || '').slice(0, 1000));
  try {
    const translations = await Promise.all(clean.map((t) => googleTranslate(t, tl)));
    return json({ translations, via: 'google' }, 200, cors);
  } catch {
    const translations = [];
    for (const t of clean) translations.push(await myMemory(t, tl, env.MYMEMORY_EMAIL));
    return json({ translations, via: 'mymemory' }, 200, cors);
  }
}
