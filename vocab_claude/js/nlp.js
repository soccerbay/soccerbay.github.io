// 斷句與詞性標記（compromise，在瀏覽器內執行）
const NON_CONTENT = ['Pronoun', 'Determiner', 'Preposition', 'Conjunction', 'Auxiliary', 'Modal', 'Copula', 'QuestionWord', 'Value', 'Url', 'Email', 'AtMention', 'HashTag', 'Emoji', 'Emoticon'];
const CONTENT = ['Noun', 'Verb', 'Adjective', 'Adverb'];
const NEVER = new Set(['not', "n't", 'to', 'there', 'here', 'yes', 'no', 'ok', 'okay', 'uh', 'um', 'oh']);

import { isAppendix } from './levels.js';

// 和 tools/build_dict.py 的 norm() 相同：小寫、去重音（café → cafe）、去頭尾標點、去所有格 's
export function wordKey(text) {
  return String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[’‘]/g, "'").replace(/^[^a-z]+|[^a-z]+$/g, '').replace(/'s$/, '');
}

function isClickable(t) {
  const text = t.text || '';
  if (!/[a-z]/i.test(text) || /\d/.test(text)) return false;
  const key = wordKey(text);
  if (!key || NEVER.has(key)) return false;
  const tags = t.tags || [];
  if (isAppendix(key) && !tags.includes('Value')) return true; // 大考附錄：星期、月份、國家、宗教…
  if (tags.includes('ProperNoun') || tags.includes('Acronym') || tags.includes('Honorific')) return false;
  if (NON_CONTENT.some((x) => tags.includes(x))) return false;
  return CONTENT.some((x) => tags.includes(x));
}

function toTokens(terms) {
  return terms.map((t) => ({
    text: t.text || '',
    pre: t.pre || '',
    post: t.post || '',
    tags: t.tags || [],
    key: wordKey(t.text),
    norm: String(t.implicit || t.normal || t.text || '').toLowerCase().replace(/[’‘]/g, "'"),
    click: isClickable(t)
  }));
}

function sentencesOf(text) {
  const nlp = window.nlp;
  if (!nlp) throw new Error('斷句工具尚未載入');
  return nlp(text).json({ offset: true, terms: { offset: true } });
}

// 一般文字：段落 → 句子（段落可帶 heading、list：'•' 項目、'◦' 子項目、'num' 編號）
export function fromParagraphs(paragraphs) {
  const out = [];
  paragraphs.forEach((p, pi) => {
    const text = (p.text || '').trim();
    if (!text) return;
    if (p.heading) {
      const terms = sentencesOf(text).flatMap((s) => s.terms);
      out.push({ text, para: pi, heading: true, paraStart: true, tokens: toTokens(terms) });
      return;
    }
    const prevList = paragraphs[pi - 1]?.list;
    sentencesOf(text).forEach((s, si) => {
      if (!s.text.trim()) return;
      out.push({
        text: s.text.trim(), para: pi, paraStart: si === 0 && !(p.list && prevList), tokens: toTokens(s.terms),
        ...(p.list ? { list: p.list, listStart: si === 0 } : {})
      });
    });
  });
  return out.map((s, i) => ({ ...s, i: i + 1 }));
}

const STARTERS = new Set(['so', 'and', 'but', 'now', 'okay', 'ok', 'well', 'i', 'we', 'you', 'the', 'this', 'that', 'today', 'then', 'because', 'if', 'when', 'what', 'how', 'why', 'it', 'there', 'they', 'he', 'she', 'let', "let's", 'first', 'next', 'finally', 'also', 'actually']);

// 字幕：有標點就照標點斷句；自動字幕常沒有標點，就依停頓與長度切成片段
export function fromCaptions(segments) {
  const segs = segments.filter((s) => s.text);
  if (!segs.length) return [];
  let text = '';
  const marks = [];
  for (const s of segs) {
    if (text) text += ' ';
    marks.push({ offset: text.length, start: s.start });
    text += s.text;
  }
  const words = text.split(/\s+/).length;
  const puncts = (text.match(/[.!?](?=\s|$)/g) || []).length;
  const timeAt = (off) => {
    let lo = 0, hi = marks.length - 1, ans = 0;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (marks[mid].offset <= off) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
    return marks[ans].start;
  };

  if (puncts >= words / 40) {
    return sentencesOf(text)
      .filter((s) => s.text.trim())
      .map((s, i) => ({ i: i + 1, text: s.text.trim(), start: timeAt(s.offset?.start ?? 0), para: 0, paraStart: false, tokens: toTokens(s.terms) }));
  }

  // 無標點：組成約 12～24 字的片段
  const chunks = [];
  let cur = [], n = 0;
  segs.forEach((s, idx) => {
    cur.push(s); n += s.text.split(/\s+/).length;
    const next = segs[idx + 1];
    const gap = next ? next.start - (s.start + (s.dur || 0)) : 99;
    const nextStarter = next && STARTERS.has(next.text.split(/\s+/)[0].toLowerCase());
    if (!next || n >= 24 || (n >= 12 && (gap > 0.5 || nextStarter))) {
      chunks.push(cur); cur = []; n = 0;
    }
  });
  return chunks.map((c, i) => {
    const t = c.map((s) => s.text).join(' ').replace(/\bi\b/g, 'I');
    const terms = sentencesOf(t).flatMap((s) => s.terms);
    return { i: i + 1, text: t, start: c[0].start, para: 0, paraStart: false, fragment: true, tokens: toTokens(terms) };
  });
}

// 修改原文時用：句子 → 純文字（保留段落、標題與項目符號）
export function sentencesToText(sentences) {
  let out = '', para = null, prevList = null;
  for (const s of sentences) {
    if (para !== null && s.para !== para) out += s.list && prevList ? '\n' : '\n\n';
    else if (out) out += ' ';
    if (s.para !== para && (s.list === '•' || s.list === '◦')) out += s.list + ' ';
    out += s.text;
    para = s.para; prevList = s.list || null;
  }
  return out;
}

const TS_LINE = /^\(?(\d{1,2}):(\d{2})(?::(\d{2}))?\)?$/;

const BULLET_LINE = /^([•◦●○▪‧·*\-–])\s+(.+)$/;
const NUM_LINE = /^(?:\d{1,2}|[a-h])[.)]\s+\S/;

// 標題：單獨一行、8 個字以內、沒有句尾標點、實詞大寫開頭（Key Points、General Circulation of the Atmosphere）
export function isHeadingText(text) {
  const words = text.split(' ');
  if (words.length > 8 || /[.!?:;,]$/.test(text) || !/^[A-Z]/.test(text)) return false;
  const caps = words.filter((w) => /^[A-Z]/.test(w)).length;
  const small = words.filter((w) => /^(?:a|an|the|of|in|on|and|for|to|with|at|by|from|or)$/.test(w)).length;
  return caps + small >= words.length;
}

// 空行分段；單一換行視為同一段（PDF、雜誌複製下來常有硬換行）。
// 「• 」「◦ 」「- 」「1. 」開頭的行是清單項目，各自成一段。
export function textToParagraphs(text) {
  const out = [];
  for (const block of text.replace(/\r/g, '').split(/\n\s*\n/)) {
    const lines = block.split('\n').map((l) => l.trim()).filter((l) => l && !TS_LINE.test(l));
    let cur = null;
    for (const line of lines) {
      const b = line.match(BULLET_LINE);
      if (b) { if (cur) out.push(cur); cur = { text: b[2], list: b[1] === '◦' || b[1] === '○' ? '◦' : '•' }; continue; }
      if (NUM_LINE.test(line)) { if (cur) out.push(cur); cur = { text: line, list: 'num' }; continue; }
      if (cur) cur.text += ' ' + line; else cur = { text: line };
    }
    if (cur) out.push(cur);
    if (lines.length === 1 && out.length && !out[out.length - 1].list && isHeadingText(out[out.length - 1].text.replace(/\s+/g, ' ').trim())) out[out.length - 1].heading = true;
  }
  return out.map((p) => ({ ...p, text: p.text.replace(/\s+/g, ' ').trim() })).filter((p) => p.text);
}

// 從 YouTube「顯示轉錄稿」複製的文字（時間一行、字幕一行）→ 字幕片段
export function parsePastedTranscript(text) {
  const lines = text.replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean);
  const stamps = lines.filter((l) => TS_LINE.test(l)).length;
  if (stamps < 3 || stamps < lines.length / 4) return null;
  const segs = [];
  let t = null;
  for (const l of lines) {
    const m = l.match(TS_LINE);
    if (m) { t = m[3] != null ? (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) : (+m[1]) * 60 + (+m[2]); continue; }
    if (t != null) segs.push({ start: t, dur: 0, text: l });
  }
  return segs.length ? segs : null;
}
