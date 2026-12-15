// 離線字典：data/dict/<前兩個字母>.json，點單字時才下載需要的那一片
import { wordKey } from './nlp.js';
import { fetchWithTimeout } from './util.js';

const DICT_BASE = new URL('../data/dict/', import.meta.url).href;
const shards = new Map();

function shardKey(w) {
  const k = w.slice(0, 2).replace(/[^a-z]/g, '_');
  return k.length === 2 ? k : k + '_';
}

function loadShard(k) {
  if (!shards.has(k)) {
    shards.set(k, fetch(DICT_BASE + k + '.json')
      .then((r) => (r.ok ? r.json() : {}))
      .catch(() => { shards.delete(k); return {}; }));
  }
  return shards.get(k);
}

// 字族衍生字等不在原文裡的字，用 WordNet 例句當新例句：data/wordex.json，第一次需要時才下載
const WORDEX_URL = new URL('../data/wordex.json', import.meta.url).href;
let wordexP = null;
export async function wordExamples(w) {
  if (!wordexP) {
    wordexP = fetch(WORDEX_URL).then((r) => (r.ok ? r.json() : {})).catch(() => { wordexP = null; return {}; });
  }
  const all = await wordexP;
  return (w && Object.prototype.hasOwnProperty.call(all, w)) ? all[w] : null;
}

export async function getEntry(w) {
  if (!w || !/^[a-z]/.test(w)) return null;
  const d = await loadShard(shardKey(w));
  return Object.prototype.hasOwnProperty.call(d, w) ? d[w] : null;
}

function ruleGuesses(w) {
  const g = [];
  const add = (x, k) => { if (x && x.length > 1 && x !== w) g.push([x, k]); };
  if (w.endsWith('ies')) add(w.slice(0, -3) + 'y', 's3');
  if (w.endsWith('ied')) add(w.slice(0, -3) + 'y', 'pd');
  if (w.endsWith('es')) add(w.slice(0, -2), 's3');
  if (w.endsWith('s')) add(w.slice(0, -1), 's3');
  if (w.endsWith('ed')) { add(w.slice(0, -2), 'pd'); add(w.slice(0, -1), 'pd'); if (/(.)\1ed$/.test(w)) add(w.slice(0, -3), 'pd'); }
  if (w.endsWith('ing')) { add(w.slice(0, -3), 'i'); add(w.slice(0, -3) + 'e', 'i'); if (/(.)\1ing$/.test(w)) add(w.slice(0, -4), 'i'); }
  if (w.endsWith('er')) { add(w.slice(0, -2), 'r'); add(w.slice(0, -1), 'r'); if (w.endsWith('ier')) add(w.slice(0, -3) + 'y', 'r'); }
  if (w.endsWith('est')) { add(w.slice(0, -3), 't'); add(w.slice(0, -2), 't'); if (w.endsWith('iest')) add(w.slice(0, -4) + 'y', 't'); }
  return g;
}

function compromiseLemma(w, tags) {
  const nlp = window.nlp;
  if (!nlp) return null;
  try {
    if (tags.includes('Verb')) return nlp(w).verbs().toInfinitive().text().toLowerCase() || null;
    if (tags.includes('Plural')) return nlp(w).nouns().toSingular().text().toLowerCase() || null;
  } catch {}
  return null;
}

// 回傳 { surface, lemma, kind, entry, own, found }
//   kind：p 過去式、d 過去分詞、i 現在分詞、3 第三人稱單數、s 複數、r 比較級、t 最高級（可組合，如 pd）
//   own：變化形本身另有意思時（例：intended 有意的、left 左邊）
export async function lookup(surfaceText, tags = []) {
  const w = wordKey(surfaceText);
  let e = await getEntry(w);
  let key = w, kind = '';
  if (!e) {
    const cands = [];
    const cl = compromiseLemma(w, tags);
    if (cl && cl !== w) cands.push([cl, '']);
    cands.push(...ruleGuesses(w));
    for (const [c, k] of cands) {
      const ce = await getEntry(c);
      if (ce) { e = ce; key = c; kind = k; break; }
    }
  }
  if (!e) return { surface: w, lemma: w, kind: '', entry: null, own: null, found: false };
  if (e.l) {
    // 大考詞彙表另外列出的變化形（promising、learned 這類意思不同的形容詞），依句中詞性直接顯示它本身
    const cp = e.cp || '', pos = e.pos || [];
    const asAdj = tags.includes('Adjective') && (cp.includes('adj') || pos.includes('a'));
    const asNoun = tags.includes('Noun') && (/\bn\./.test(cp) || pos.includes('n'));
    if (e.t && e.lv && (asAdj || asNoun || !tags.length)) {
      return { surface: w, lemma: w, kind: '', entry: e, own: null, base: { lemma: e.l, kind: e.k || '' }, found: true };
    }
    const lemEntry = (await getEntry(e.l)) || {};
    return { surface: w, lemma: e.l, kind: e.k || kind, entry: lemEntry, own: e.t ? e : null, found: true };
  }
  if (key !== w && e.x) {
    const hit = Object.entries(e.x).filter(([, v]) => v === w).map(([k]) => k).join('');
    if (hit) kind = hit;
  }
  return { surface: w, lemma: key, kind, entry: e, own: null, found: true };
}

// 離線字典沒有的字 → 線上英英字典（dictionaryapi.dev，免金鑰、支援 CORS）
export async function onlineDefine(w) {
  const r = await fetchWithTimeout(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(w)}`, {}, 10000);
  if (!r.ok) return null;
  const data = await r.json();
  const out = [];
  for (const entry of data || []) {
    for (const m of entry.meanings || []) {
      const d = m.definitions?.[0]?.definition;
      if (d) out.push(`${m.partOfSpeech}: ${d}`);
    }
  }
  return { phonetic: data?.[0]?.phonetic || '', defs: out.slice(0, 4) };
}
