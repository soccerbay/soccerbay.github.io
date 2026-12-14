// 一般網頁（新聞）→ 標題＋內文段落
import { fetchTextViaProxy } from './net.js';
import { cfg, fetchWithTimeout, AppError } from './util.js';

const BLOCKS = 'p, h1, h2, h3, h4, li, blockquote, pre, figcaption';
const JUNK = /^(advertisement|share this|related|read more|sign up|subscribe|copyright|©|image source|image caption|getty images|follow us)/i;

function htmlToParagraphs(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out = [];
  for (const n of doc.body.querySelectorAll(BLOCKS)) {
    if (n.querySelector(BLOCKS)) continue; // 只取最內層的區塊
    const text = n.textContent.replace(/\s+/g, ' ').trim();
    if (!text || JUNK.test(text)) continue;
    const heading = /^H[1-4]$/.test(n.tagName);
    if (!heading && text.split(' ').length < 4 && !/[.!?]$/.test(text)) continue;
    out.push({ text, heading });
  }
  return out;
}

function viaReadability(html, url) {
  if (!window.Readability) throw new Error('Readability 未載入');
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const base = doc.createElement('base'); base.href = url; doc.head.prepend(base);
  const ogTitle = doc.querySelector('meta[property="og:title"]')?.content;
  const site = doc.querySelector('meta[property="og:site_name"]')?.content;
  const art = new window.Readability(doc, { charThreshold: 300 }).parse();
  if (!art || !art.content) return null;
  const paragraphs = htmlToParagraphs(art.content);
  const words = paragraphs.reduce((n, p) => n + p.text.split(' ').length, 0);
  if (words < 60) return null;
  return { title: (art.title || ogTitle || '').trim(), paragraphs, site: art.siteName || site || new URL(url).hostname };
}

function markdownToParagraphs(md) {
  const out = [];
  for (let block of md.split(/\n{2,}/)) {
    block = block.trim();
    if (!block) continue;
    const heading = /^#{1,4}\s/.test(block);
    let text = block
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')           // 圖片
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')        // 連結留文字
      .replace(/^#{1,6}\s*/gm, '')
      .replace(/^\s*[-*+]\s+/gm, '')
      .replace(/^\s*>\s?/gm, '')
      .replace(/[*_`]{1,3}([^*_`]+)[*_`]{1,3}/g, '$1')
      .replace(/^\s*\|.*\|\s*$/gm, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text || JUNK.test(text) || /^[=\-_*]{3,}$/.test(text)) continue;
    if (!heading && text.split(' ').length < 4 && !/[.!?]$/.test(text)) continue;
    out.push({ text, heading });
  }
  return out;
}

async function viaJina(url) {
  const r = await fetchWithTimeout('https://r.jina.ai/' + url, {}, 30000);
  if (!r.ok) throw new Error('Jina HTTP ' + r.status);
  const raw = await r.text();
  const title = (raw.match(/^Title:\s*(.+)$/m) || [])[1] || '';
  const body = raw.split(/^Markdown Content:\s*$/m)[1] || raw;
  const paragraphs = markdownToParagraphs(body);
  if (!paragraphs.length) throw new Error('Jina 回傳空白');
  return { title: title.trim(), paragraphs, site: new URL(url).hostname };
}

export async function fetchArticle(url, onStatus = () => {}) {
  let u;
  const raw = url.trim();
  try { u = new URL(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw); } catch { throw new AppError('BAD_URL', '網址格式不正確，請確認有 https:// 開頭。'); }
  if (/youtube\.com|youtu\.be/.test(u.hostname)) throw new AppError('IS_YT', '這是 YouTube 網址，請改用「YouTube」分頁。');
  const problems = [];
  try {
    const { text, via, finalUrl } = await fetchTextViaProxy(u.href, { onTry: (h) => onStatus(`透過 ${h} 讀取網頁…`) });
    onStatus('整理標題與內文…');
    const art = viaReadability(text, finalUrl || u.href);
    if (art) return { ...art, url: u.href, via };
    problems.push(`${via}：抓到網頁，但找不到文章內文（可能需要登入、付費，或內容由程式動態產生）`);
  } catch (e) {
    problems.push(e.message, ...(e.detail || []).map((d) => '　' + d));
  }
  if (cfg().USE_JINA_READER) {
    onStatus('改用 Jina Reader 讀取…');
    try {
      const art = await viaJina(u.href);
      return { ...art, url: u.href, via: 'r.jina.ai' };
    } catch (e) { problems.push('Jina Reader：' + e.message); }
  }
  throw new AppError('WEB_FAILED', '讀不到這篇文章。', problems);
}
