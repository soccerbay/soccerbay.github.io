// 大考中心《高中英文參考詞彙表》級別索引（data/levels.json：單字與變化形 → 級別 1～6，附錄字為 0）
const URL_LEVELS = new URL('../data/levels.json', import.meta.url).href;
let map = null;
let loading = null;

export function loadLevels() {
  if (!loading) {
    loading = fetch(URL_LEVELS).then((r) => r.json()).then((obj) => { map = new Map(Object.entries(obj)); return map; })
      .catch(() => { loading = null; map = new Map(); return map; });
  }
  return loading;
}

// 詞彙表依編輯原則不另列的衍生字：-ly 副詞、-ness 名詞、-less 形容詞、un-／in- 等否定字首、re- 動詞
function derivedBases(key) {
  const out = [];
  const add = (x) => { if (x && x.length > 2 && x !== key) out.push(x); };
  if (key.endsWith('ies')) add(key.slice(0, -3) + 'y');
  if (key.endsWith('es')) add(key.slice(0, -2));
  if (key.endsWith('s')) add(key.slice(0, -1));
  if (key.endsWith('ed')) { add(key.slice(0, -2)); add(key.slice(0, -1)); }
  if (key.endsWith('ing')) { add(key.slice(0, -3)); add(key.slice(0, -3) + 'e'); }
  if (key.endsWith('ily')) add(key.slice(0, -3) + 'y');
  if (key.endsWith('ly')) { add(key.slice(0, -2)); add(key.slice(0, -2) + 'e'); }
  if (key.endsWith('iness')) add(key.slice(0, -5) + 'y');
  if (key.endsWith('ness')) add(key.slice(0, -4));
  if (key.endsWith('less')) add(key.slice(0, -4));
  for (const pre of ['un', 'in', 'im', 'il', 'ir', 'dis', 're']) if (key.startsWith(pre)) add(key.slice(pre.length));
  return out;
}

// 回傳 { lv, via }：lv 是級別（0 = 附錄），via 是「由哪個字衍生」（直接列在表上時為空）
export function levelInfo(key) {
  if (!map || !key) return null;
  if (map.has(key)) return { lv: map.get(key), via: '' };
  for (const b of derivedBases(key)) {
    if (map.has(b) && map.get(b) > 0) return { lv: map.get(b), via: b };
  }
  return null;
}

export function levelOf(key) {
  return levelInfo(key)?.lv;
}

export function isAppendix(key) {
  return !!map && map.get(key) === 0;
}
