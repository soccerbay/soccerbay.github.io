// 閱讀紀錄存在這台裝置的瀏覽器（localStorage），不上傳
import { cfg, hashString as hashKey } from './util.js';

const INDEX = 'erv:index';
const KEY = (id) => 'erv:doc:' + id;

function readIndex() {
  try { return JSON.parse(localStorage.getItem(INDEX) || '[]'); } catch { return []; }
}

export function listDocs() {
  return readIndex().sort((a, b) => b.updated - a.updated);
}

export function loadDoc(id) {
  try { return JSON.parse(localStorage.getItem(KEY(id)) || 'null'); } catch { return null; }
}

export function saveDoc(doc) {
  const { sentences, ...persist } = doc; // 句子每次重新斷，不存
  if (persist.tr && sentences) {
    const keep = new Set(sentences.map((s) => hashKey(s.text)));
    persist.tr = Object.fromEntries(Object.entries(persist.tr).filter(([k]) => keep.has(k)));
  }
  persist.updated = Date.now();
  const write = () => localStorage.setItem(KEY(doc.id), JSON.stringify(persist));
  let idx = readIndex().filter((d) => d.id !== doc.id);
  idx.unshift({ id: doc.id, title: doc.title, sourceLabel: doc.sourceLabel, updated: persist.updated, words: doc.saved?.words?.length || 0, grammar: doc.saved?.grammar?.length || 0 });
  const max = cfg().MAX_SAVED_ARTICLES || 20;
  for (const old of idx.slice(max)) localStorage.removeItem(KEY(old.id));
  idx = idx.slice(0, max);
  try {
    write();
  } catch {
    // 空間不夠：刪掉最舊的幾篇再試
    while (idx.length > 1) {
      const old = idx.pop();
      localStorage.removeItem(KEY(old.id));
      try { write(); break; } catch {}
    }
  }
  try { localStorage.setItem(INDEX, JSON.stringify(idx)); } catch {}
}

export function deleteDoc(id) {
  localStorage.removeItem(KEY(id));
  localStorage.setItem(INDEX, JSON.stringify(readIndex().filter((d) => d.id !== id)));
}

export function clearAll() {
  for (const d of readIndex()) localStorage.removeItem(KEY(d.id));
  localStorage.removeItem(INDEX);
}
