// 主程式：來源輸入 → 逐句閱讀 → 單字卡 → 單字本／Word 講義
import { $, $$, el, fmtTime, hashString, toast, cfg, settings, saveSettings, speak, AppError } from './util.js';
import { parseVideoId, fetchTranscript, transcribeWithAI } from './youtube.js';
import { fetchArticle } from './article.js';
import { ocrImages, paragraphsToText } from './ocr.js';
import { openCropper, thumbnail } from './crop.js';
import { fromParagraphs, fromCaptions, sentencesToText, textToParagraphs, parsePastedTranscript } from './nlp.js';
import { lookup, onlineDefine, getEntry, wordExamples } from './dict.js';
import { patternsFor, contextNotes, matchHere, loadGrammar, exampleFor } from './grammar.js';
import { aiAvailable, workerUrl } from './net.js';
import { explainWord, exampleSentence, exampleSentencesForWords } from './ai.js';
import { buildDocx, renderPreview, fitPreview, loadDocxLibs } from './docx-build.js';
import { buildPdf } from './pdf-build.js';
import { translateSentences, VIA_LABEL } from './translate.js';
import * as store from './store.js';
import { loadLevels, levelInfo } from './levels.js';

const state = { src: 'yt', doc: null, photos: [], current: null, busy: false, player: null };
const POS_LABEL = { v: 'v.', n: 'n.', a: 'adj.', r: 'adv.', prep: 'prep.', conj: 'conj.', pron: 'pron.', interj: 'interj.', num: 'num.', art: 'art.', aux: 'aux.', abbr: 'abbr.' };
const FAM_LABEL = { n: '名詞', v: '動詞', a: '形容詞', r: '副詞' };
const KIND_LABEL = { p: '過去式', d: '過去分詞', pd: '過去式／過去分詞', i: '現在分詞（V-ing）', 3: '第三人稱單數', s: '複數', r: '比較級', t: '最高級' };

// ── 共用：畫面切換與狀態列 ────────────────────────────────
function show(section) {
  for (const id of ['intake', 'proof', 'reader']) $('#' + id).hidden = id !== section;
  $('#bookbar').hidden = section !== 'reader';
  if (section !== 'reader') closeCard();
  window.scrollTo({ top: 0 });
}

function status(msg, { progress = null, error = false, details = [], actions = [] } = {}) {
  const box = $('#status');
  if (!msg) { box.hidden = true; return; }
  box.hidden = false;
  box.className = 'status' + (error ? ' error' : '');
  box.replaceChildren(el('div', { text: msg }));
  if (progress != null) box.append(el('div', { class: 'bar' }, el('i', { style: `width:${Math.round(progress * 100)}%` })));
  if (details.length) box.append(el('ul', {}, details.map((d) => el('li', { text: d }))));
  if (actions.length) box.append(el('div', { class: 'actions' }, actions.map((a) => el('button', { type: 'button', class: a.primary ? 'primary' : '', onclick: a.run, text: a.label }))));
}

function setBusy(b) {
  state.busy = b;
  $$('.src-panel button.primary, #ocrBtn').forEach((x) => (x.disabled = b));
}

// ── 來源分頁 ─────────────────────────────────────────────
function selectSource(src) {
  state.src = src;
  for (const b of $$('.source-tabs [role="tab"]')) b.setAttribute('aria-selected', String(b.dataset.src === src));
  for (const s of ['yt', 'web', 'photo', 'paste']) $('#form-' + s).hidden = s !== src;
  status('');
}

// ── 打開一篇文章 ─────────────────────────────────────────
function sourceLabelOf(raw) {
  if (raw.type === 'yt') return { manual: 'YouTube 英文字幕', asr: 'YouTube 自動產生的英文字幕', ai: 'YouTube 影片（AI 聽寫，非原字幕）' }[raw.captionKind] || 'YouTube';
  if (raw.type === 'web') return raw.site || '網頁文章';
  if (raw.type === 'photo') return '照片辨識';
  return raw.segments ? '貼上的轉錄稿' : '貼上的文字';
}

function buildSentences(doc) {
  doc.sentences = doc.segments ? fromCaptions(doc.segments) : fromParagraphs(doc.paragraphs || []);
}

async function openDoc(raw) {
  await loadLevels();
  const basis = raw.type + '|' + (raw.videoId || raw.url || (raw.paragraphs || raw.segments || []).map((p) => p.text).join(' ').slice(0, 3000));
  const id = hashString(basis);
  const prev = store.loadDoc(id);
  const doc = {
    id,
    type: raw.type,
    title: raw.title || prev?.title || '未命名文章',
    url: raw.url || (raw.videoId ? `https://www.youtube.com/watch?v=${raw.videoId}` : ''),
    videoId: raw.videoId || null,
    captionKind: raw.captionKind || null,
    sourceLabel: sourceLabelOf(raw),
    paragraphs: raw.paragraphs || null,
    segments: raw.segments || null,
    saved: prev?.saved || { words: [], grammar: [] },
    created: prev?.created || Date.now()
  };
  if (!doc.paragraphs) delete doc.paragraphs;
  if (!doc.segments) delete doc.segments;
  buildSentences(doc);
  if (!doc.sentences.length) { status('沒有可以閱讀的英文內容。', { error: true }); return; }
  state.doc = doc;
  store.saveDoc(doc);
  renderReader();
  show('reader');
  status('');
  const q = new URLSearchParams(location.search);
  if (q.has('yt') || q.has('url')) { q.delete('yt'); q.delete('url'); history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : '')); }
}

async function reopen(id) {
  await loadLevels();
  const d = store.loadDoc(id);
  if (!d) { toast('找不到這篇文章'); renderRecent(); return; }
  buildSentences(d);
  state.doc = d;
  renderReader();
  show('reader');
}

// ── YouTube ─────────────────────────────────────────────
async function oembedTitle(videoId) {
  try {
    const r = await fetch(`https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`);
    if (r.ok) return (await r.json()).title || '';
  } catch {}
  return '';
}

async function loadYouTube(input) {
  const id = parseVideoId(input);
  if (!id) { status('看不出這是哪一支 YouTube 影片，請貼上完整網址。', { error: true }); return; }
  setBusy(true);
  try {
    const t = await fetchTranscript(id, (m) => status(m));
    const title = t.title || (await oembedTitle(id)) || `YouTube 影片 ${id}`;
    openDoc({ type: 'yt', videoId: id, title, segments: t.segments, captionKind: t.kind });
  } catch (e) {
    showYouTubeError(e, id);
  } finally { setBusy(false); }
}

async function loadYouTubeAI(id) {
  setBusy(true);
  try {
    const t = await transcribeWithAI(id, (m) => status(m));
    const title = (await oembedTitle(id)) || t.title || `YouTube 影片 ${id}`;
    openDoc({ type: 'yt', videoId: id, title, segments: t.segments, captionKind: 'ai' });
  } catch (e) {
    status(e.message || 'AI 聽寫失敗。', { error: true, details: e.detail ? [].concat(e.detail) : [] });
  } finally { setBusy(false); }
}

function showYouTubeError(e, id) {
  const actions = [];
  const hardStop = ['NO_CAPTIONS', 'VIDEO_UNAVAILABLE', 'AGE_RESTRICTED'].includes(e.code);
  if (aiAvailable() && e.code !== 'VIDEO_UNAVAILABLE') actions.push({ label: '改用 AI 聽寫影片', primary: true, run: () => loadYouTubeAI(id) });
  else if (cfg().ALLOW_STUDENT_KEY && !hardStop) actions.push({ label: '設定 AI 金鑰', run: () => $('#settings').showModal() });
  actions.push({ label: '自己貼上轉錄稿', run: () => { selectSource('paste'); $('#pasteText').placeholder = '在 YouTube 影片下方按「…更多」→「顯示轉錄稿」，全選複製後貼到這裡'; $('#pasteText').focus(); } });
  const details = [...(e.detail || [])];
  if (!workerUrl() && !hardStop) details.push('提示：老師部署自己的 Cloudflare Worker 後會穩定很多（見 README）。');
  status(e.message || '抓不到字幕。', { error: true, details, actions });
}

// ── 網頁文章 ────────────────────────────────────────────
async function loadWeb(url) {
  setBusy(true);
  try {
    const a = await fetchArticle(url, (m) => status(m));
    openDoc({ type: 'web', url, title: a.title, paragraphs: a.paragraphs, site: a.site });
  } catch (e) {
    status(e.message || '讀不到這篇文章。', {
      error: true,
      details: [...(e.detail || []), '可以把文章內容複製下來，改用「貼上文字」。'],
      actions: [{ label: '改用貼上文字', run: () => selectSource('paste') }]
    });
  } finally { setBusy(false); }
}

// ── 照片 ────────────────────────────────────────────────
// 每加入一張照片就先開裁剪畫面；之後也可以從縮圖重新裁剪
async function addPhotos(files) {
  for (const f of [...files]) {
    if (!f.type.startsWith('image/')) continue;
    const canvas = await openCropper(f);
    if (canvas) state.photos.push({ file: f, canvas, url: thumbnail(canvas) });
    renderThumbs();
  }
}
function renderThumbs() {
  const ol = $('#thumbs');
  ol.replaceChildren(...state.photos.map((ph, i) => el('li', {},
    el('img', { src: ph.url, alt: `第 ${i + 1} 張照片` }),
    el('button', { type: 'button', class: 'thumb-x', 'aria-label': `移除第 ${i + 1} 張`, text: '✕', onclick: () => { state.photos.splice(i, 1); renderThumbs(); } }),
    el('button', { type: 'button', class: 'thumb-crop', text: '裁剪', 'aria-label': `重新裁剪第 ${i + 1} 張`, onclick: async () => {
      const canvas = await openCropper(ph.file);
      if (canvas) { ph.canvas = canvas; ph.url = thumbnail(canvas); renderThumbs(); }
    } }))));
  $('#ocrBtn').hidden = !state.photos.length;
  $('#ocrBtn').textContent = state.photos.length > 1 ? `辨識這 ${state.photos.length} 張照片中的英文` : '辨識照片中的英文';
}
async function runOcr() {
  if (!state.photos.length) return;
  setBusy(true);
  try {
    const paras = await ocrImages(state.photos.map((p) => p.canvas || p.file), (msg, prog) => status(msg, { progress: prog }));
    if (!paras.length) throw new AppError('OCR_EMPTY', '照片裡找不到英文字。請拍清楚一點、光線充足，再用「裁剪」只框住要讀的段落。');
    status('');
    const first = paras.find((p) => p.heading) || paras[0];
    $('#proofTitle').value = first.heading ? first.text : first.text.split(' ').slice(0, 8).join(' ');
    $('#proofText').value = paragraphsToText(paras);
    $('#proof').dataset.mode = 'photo';
    show('proof');
  } catch (e) {
    status(e.message || '辨識失敗。', { error: true });
  } finally { setBusy(false); }
}

// ── 閱讀畫面 ────────────────────────────────────────────
function savedForms() {
  const set = new Set();
  for (const w of state.doc?.saved?.words || []) {
    [w.lemma, w.surface, ...(w.formsList || [])].forEach((f) => f && set.add(f.toLowerCase()));
  }
  return set;
}

function renderReader() {
  const d = state.doc;
  $('#docSource').textContent = d.sourceLabel + (d.url && d.type === 'web' ? '　' + new URL(d.url).hostname : '');
  $('#docTitle').textContent = d.title;
  $('#videoBtn').hidden = !d.videoId;
  $('#videoBtn').setAttribute('aria-pressed', 'false');
  $('#videoBtn').textContent = '顯示影片';
  $('#playerWrap').hidden = true;
  if (state.player) { try { state.player.destroy(); } catch {} state.player = null; }
  document.documentElement.style.setProperty('--read-size', (settings().fontSize || 1.125) + 'rem');

  const frag = document.createDocumentFragment();
  for (const [si, s] of d.sentences.entries()) {
    const num = el('div', { class: 'num' }, String(s.i));
    if (s.start != null && d.videoId) num.append(el('button', { type: 'button', class: 'ts', dataset: { t: s.start }, 'aria-label': `從 ${fmtTime(s.start)} 播放`, text: '▶ ' + fmtTime(s.start) }));
    const body = el('div', { class: 's' });
    if (s.listStart && (s.list === '•' || s.list === '◦')) body.append(el('span', { class: 'bullet', 'aria-hidden': 'true', text: s.list }));
    s.tokens.forEach((t, ti) => {
      if (!t.click || !t.text) { body.append(t.pre + t.text + t.post); return; }
      // 單字和緊貼的標點包在一起，避免標點被換到下一行
      const [, preSp, preP] = t.pre.match(/^(\s*)(.*)$/s);
      const [, postP, postSp] = t.post.match(/^(.*?)(\s*)$/s);
      const li = levelInfo(t.key);
      const lv = li ? (li.lv === 0 ? 'A' : String(li.lv)) : 'out';
      body.append(preSp, el('span', { class: 'nw' }, preP, el('button', { type: 'button', class: 'w', dataset: { s: si, t: ti, k: t.key, lv, lvl: lv === 'out' ? '外' : lv === 'A' ? '附' : lv }, text: t.text }), postP), postSp);
    });
    // 中譯：預設不勾選，學生想看才打開（減少依賴翻譯）
    const trRow = s.heading ? null : el('div', { class: 'trrow' },
      el('label', { class: 'trtoggle' }, el('input', { type: 'checkbox', class: 'trbox', dataset: { si } }), '中譯'),
      el('div', { class: 'tr', hidden: true, lang: 'zh-Hant-TW', 'aria-live': 'polite' }));
    const listCls = s.list === '•' ? ' li1' : s.list === '◦' ? ' li2' : '';
    frag.append(el('div', { class: 'sent' + (s.paraStart ? ' para-start' : '') + (s.heading ? ' heading' : '') + listCls, dataset: { i: s.i } }, num, el('div', { class: 'scol' }, body, trRow)));
  }
  $('#text').replaceChildren(frag);
  $('#text').classList.toggle('timed', !!d.videoId && d.sentences.some((s) => s.start != null));
  renderLevelStats();
  applyLevelFilter();
  applyLevelMarks();
  refreshMarks();
}

function refreshMarks() {
  const forms = savedForms();
  for (const b of $$('#text .w')) b.classList.toggle('saved', forms.has(b.dataset.k));
  const gram = new Set((state.doc?.saved?.grammar || []).map((g) => g.sentence));
  for (const s of $$('#text .sent')) s.classList.toggle('has-grammar', gram.has(Number(s.dataset.i)));
  const nW = state.doc?.saved?.words?.length || 0, nG = state.doc?.saved?.grammar?.length || 0;
  $('#cntW').textContent = nW; $('#cntG').textContent = nG;
}

// ── 大考級別：難度分布與標示 ─────────────────────────────
function levelStats(doc) {
  const seen = new Map();
  for (const s of doc.sentences) for (const t of s.tokens) {
    if (!t.click || seen.has(t.key)) continue;
    const li = levelInfo(t.key);
    if (li && li.lv === 0) continue; // 附錄（星期、國名…）不列入
    seen.set(t.key, li ? li.lv : 'out');
  }
  const counts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, out: 0 };
  for (const v of seen.values()) counts[v]++;
  return { total: seen.size, counts };
}

function renderLevelStats() {
  const box = $('#levelStats');
  const { total, counts } = levelStats(state.doc);
  if (!total) { box.hidden = true; return; }
  box.hidden = false;
  const pct = (n) => Math.round((n / total) * 100);
  const keys = ['1', '2', '3', '4', '5', '6', 'out'];
  const bar = el('div', { class: 'lvbar', role: 'img', 'aria-label': keys.map((k) => `${k === 'out' ? '表外' : 'Level ' + k} ${pct(counts[k])}%`).join('，') },
    ...keys.filter((k) => counts[k]).map((k) => el('span', { class: 'lv-' + k, style: `flex-grow:${counts[k]}`, title: `${k === 'out' ? '大考詞彙表以外' : 'Level ' + k}：${counts[k]} 個（${pct(counts[k])}%）` })));
  const legend = el('p', { class: 'lvlegend' },
    `不重複的實詞 ${total} 個：`,
    ...[['1', '2', 'Level 1–2'], ['3', '4', 'Level 3–4'], ['5', '6', 'Level 5–6']].map(([a, b, label]) =>
      el('span', {}, el('i', { class: 'lv-' + b }), `${label} ${pct(counts[a] + counts[b])}%`)),
    el('span', {}, el('i', { class: 'lv-out' }), `表外 ${pct(counts.out)}%`));
  box.replaceChildren(bar, legend);
}

// 級別選單（可複選）：值是 '1'～'6' 與 'out'。附錄字（星期、國名…）跟著 Level 1。
const LV_KEYS = ['1', '2', '3', '4', '5', '6', 'out'];
const lvOf = (b) => (b.dataset.lv === 'A' ? '1' : b.dataset.lv);

function getLvSet(name) {
  const v = settings()[name];
  if (Array.isArray(v)) return new Set(v);
  if (name === 'lvFilter') return new Set(LV_KEYS);           // 預設：全部可點
  if (typeof v === 'string' && v) {                           // 舊版單選設定
    return new Set(v === 'out' ? ['out'] : LV_KEYS.filter((k) => k === 'out' || Number(k) >= Number(v)));
  }
  return new Set();                                           // 預設：不標示
}

function lvSummary(set, emptyText) {
  if (set.size === LV_KEYS.length) return '全部';
  if (!set.size) return emptyText;
  const nums = LV_KEYS.filter((k) => k !== 'out' && set.has(k)).map(Number);
  const parts = [];
  for (let i = 0; i < nums.length; i++) {
    let j = i;
    while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++;
    parts.push(j > i ? `L${nums[i]}–${nums[j]}` : `L${nums[i]}`);
    i = j;
  }
  if (set.has('out')) parts.push('表外');
  return parts.join('、');
}

function applyLevelFilter() {
  const set = getLvSet('lvFilter');
  for (const b of $$('#text .w')) {
    const off = !set.has(lvOf(b));
    b.classList.toggle('off', off);
    b.tabIndex = off ? -1 : 0;
    b.setAttribute('aria-disabled', String(off));
  }
  $('#lvFilter .msel-val').textContent = lvSummary(set, '無');
}

function applyLevelMarks() {
  const set = getLvSet('lvMark');
  for (const b of $$('#text .w')) b.classList.toggle('lvmark', set.has(lvOf(b)));
  $('#lvMark .msel-val').textContent = lvSummary(set, '不標示');
}

function initMultiSelect(root, name, apply) {
  const btn = root.querySelector('.msel-btn');
  const pop = root.querySelector('.msel-pop');
  const boxes = [...pop.querySelectorAll('input[type=checkbox]')];
  const sync = () => { const set = getLvSet(name); boxes.forEach((c) => (c.checked = set.has(c.value))); };
  const save = () => { saveSettings({ [name]: boxes.filter((c) => c.checked).map((c) => c.value) }); apply(); };
  const close = () => { pop.hidden = true; btn.setAttribute('aria-expanded', 'false'); };
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = pop.hidden;
    $$('.msel-pop').forEach((p) => (p.hidden = true));
    $$('.msel-btn').forEach((b) => b.setAttribute('aria-expanded', 'false'));
    if (open) {
      sync(); pop.hidden = false; btn.setAttribute('aria-expanded', 'true');
      // 不要超出螢幕左右邊界
      pop.style.left = '0px';
      const r = pop.getBoundingClientRect();
      let dx = Math.min(0, window.innerWidth - 8 - r.right);
      if (r.left + dx < 8) dx += 8 - (r.left + dx);
      pop.style.left = dx + 'px';
    }
  });
  boxes.forEach((c) => c.addEventListener('change', save));
  pop.addEventListener('click', (e) => {
    e.stopPropagation();
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    boxes.forEach((c) => (c.checked = act === 'all'));
    save();
  });
  document.addEventListener('click', close);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
}

// ── 逐句中譯 ──────────────────────────────────────────────
const trKey = (text) => hashString(text);

function showTranslation(box, rec) {
  box.replaceChildren(el('span', { text: rec.t }), el('span', { class: 'trsrc', text: `　（${VIA_LABEL[rec.v] || '機器翻譯'}，僅供參考）` }));
}

async function toggleTranslation(input) {
  const si = Number(input.dataset.si);
  const box = input.closest('.trrow').querySelector('.tr');
  if (!input.checked) { box.hidden = true; return; }
  box.hidden = false;
  const doc = state.doc;
  doc.tr = doc.tr || {};
  const s = doc.sentences[si];
  const cached = doc.tr[trKey(s.text)];
  if (cached) { showTranslation(box, cached); return; }
  box.replaceChildren(el('span', { class: 'muted', text: '翻譯中…' }));
  // 順便把後面幾句還沒翻的一起送出（AI／Worker 一次翻多句，之後勾選就不用再等）
  const batch = [s];
  for (let j = si + 1; j < doc.sentences.length && batch.length < 10; j++) {
    const n = doc.sentences[j];
    if (!n.heading && !doc.tr[trKey(n.text)]) batch.push(n);
  }
  try {
    const out = await translateSentences(batch.map((x) => x.text));
    out.forEach((r, k) => { if (r?.t) doc.tr[trKey(batch[k].text)] = { t: r.t, v: r.via }; });
    store.saveDoc(doc);
    if (state.doc === doc && input.checked) showTranslation(box, doc.tr[trKey(s.text)]);
  } catch (e) {
    box.replaceChildren(el('span', { class: 'trerr', text: '翻譯失敗。' + (aiAvailable() ? '請稍後再試。' : '可以到「設定」貼上 Gemini 金鑰，或請老師設定 Worker。') }));
    input.checked = false;
    setTimeout(() => { if (!input.checked) box.hidden = true; }, 4000);
  }
}

// ── YouTube 播放器 ──────────────────────────────────────
function ytApi() {
  if (window.YT?.Player) return Promise.resolve();
  return new Promise((resolve) => {
    window.onYouTubeIframeAPIReady = resolve;
    const s = document.createElement('script'); s.src = 'https://www.youtube.com/iframe_api'; document.head.append(s);
  });
}
async function ensurePlayer() {
  const wrap = $('#playerWrap');
  wrap.hidden = false;
  $('#videoBtn').setAttribute('aria-pressed', 'true'); $('#videoBtn').textContent = '收起影片';
  if (state.player) return state.player;
  await ytApi();
  return new Promise((resolve) => {
    state.player = new window.YT.Player('player', {
      videoId: state.doc.videoId,
      playerVars: { playsinline: 1, rel: 0 },
      events: { onReady: () => resolve(state.player) }
    });
  });
}
function toggleVideo() {
  const wrap = $('#playerWrap');
  if (wrap.hidden) ensurePlayer();
  else { wrap.hidden = true; $('#videoBtn').setAttribute('aria-pressed', 'false'); $('#videoBtn').textContent = '顯示影片'; try { state.player?.pauseVideo(); } catch {} }
}
async function seek(t) {
  const p = await ensurePlayer();
  p.seekTo(Math.max(0, t - 0.3), true); p.playVideo();
}

// ── 單字卡 ──────────────────────────────────────────────
function closeCard() {
  $('#card').hidden = true;
  document.body.classList.remove('card-open');
  $$('#text .w.active').forEach((b) => b.classList.remove('active'));
  state.current = null;
  if (!$('#reader').hidden) $('#bookbar').hidden = false;
}

function openCardShell(btn) {
  $$('#text .w.active').forEach((b) => b.classList.remove('active'));
  btn?.classList.add('active');
  $('#card').hidden = false;
  document.body.classList.add('card-open');
  if (window.innerWidth < 960) $('#bookbar').hidden = true;
  $('#cardBody').replaceChildren(el('p', { class: 'muted', text: '查詢中…' }));
}

function keepVisible(btn) {
  if (!btn || window.innerWidth >= 960) return;
  requestAnimationFrame(() => {
    const cardTop = $('#card').getBoundingClientRect().top;
    const r = btn.getBoundingClientRect();
    if (r.bottom > cardTop - 12) window.scrollBy({ top: r.bottom - cardTop + 80, behavior: 'smooth' });
    else if (r.top < 70) window.scrollBy({ top: r.top - 90, behavior: 'smooth' });
  });
}

async function openCard(si, ti, btn) {
  const s = state.doc.sentences[si];
  const tok = s.tokens[ti];
  openCardShell(btn);
  const info = await lookup(tok.text, tok.tags);
  const pats = await patternsFor(info);
  const notes = info.found ? contextNotes(s.tokens, ti, info) : [];
  state.current = { si, ti, info, sentence: s };
  renderCard(info, { notes, pats, sentence: s, tokens: s.tokens, ti });
  keepVisible(btn);
}

// 從字族、同組詞點開的字（不在原文裡）；pos 是字族的詞性分類（n／v／a／r）
async function openWord(word, pos = '') {
  openCardShell(null);
  const info = await lookup(word, []);
  const pats = await patternsFor(info);
  state.current = { info, sentence: null, pos };
  renderCard(info, { notes: [], pats, sentence: null, pos });
}

function formsRows(info) {
  const e = info.entry || {}, x = e.x || {}, L = info.lemma;
  const rows = [];
  if (x.p || x.d) rows.push(['三態', `${L} – ${x.p || '—'} – ${x.d || x.p || '—'}`, 'three']);
  if (x.i) rows.push(['現在分詞', x.i]);
  if (x['3']) rows.push(['第三人稱單數', x['3']]);
  if (x.s) rows.push(['複數', x.s]);
  if (x.r || x.t) rows.push(['比較級／最高級', `${x.r || '—'} – ${x.t || '—'}`]);
  return rows;
}

function familyRows(info) {
  const f = info.entry?.f || {};
  return ['n', 'v', 'a', 'r'].filter((k) => f[k]?.length).map((k) => [k, f[k]]);
}

function levelBadge(info) {
  const e = info.entry || {};
  if (e.ap) return el('p', { class: 'lvline' }, el('span', { class: 'lvbadge app', text: '大考附錄' }), `${e.ap}`);
  const li = e.lv ? { lv: e.lv, via: '' } : levelInfo(info.lemma) || levelInfo(info.surface);
  if (li && li.lv > 0) {
    const why = li.via ? `由 ${li.via} 衍生（詞彙表不另列 -ly、-ness、un- 等規則衍生字）` : '';
    return el('p', { class: 'lvline' }, el('span', { class: 'lvbadge lv-' + li.lv, text: `大考 Level ${li.lv}` }), why ? el('span', { class: 'muted', text: why }) : '');
  }
  return el('p', { class: 'lvline' }, el('span', { class: 'lvbadge out', text: '大考詞彙表以外' }));
}

function levelText(info) {
  const e = info.entry || {};
  if (e.ap) return `大考附錄（${e.ap}）`;
  const li = e.lv ? { lv: e.lv, via: '' } : levelInfo(info.lemma) || levelInfo(info.surface);
  if (li && li.lv > 0) return `大考 Level ${li.lv}` + (li.via ? `（由 ${li.via} 衍生）` : '');
  return '大考詞彙表以外';
}

function snapshot(info, sentence, pos = '') {
  const e = info.entry || {};
  const x = e.x || {};
  return {
    id: info.lemma,
    lemma: info.lemma,
    surface: info.surface,
    phon: e.p || '',
    posLabel: e.cp || (e.pos || []).map((p) => POS_LABEL[p] || p).join(' '),
    level: levelText(info),
    trans: e.t || info.online?.defs || [],
    ownNote: info.own?.t ? `${info.surface}：${info.own.t.join('；')}` : '',
    forms: formsRows(info).map(([a, b]) => [a, b]),
    family: familyRows(info).map(([k, list]) => [FAM_LABEL[k], list.map(([w, g, lv]) => [w, g, lv ? `(L${lv})` : ''].filter(Boolean).join(' ')).join('、')])
      .concat(e.va?.length ? [['同組詞', e.va.map(([w, g]) => `${w} ${g}`).join('、')]] : []),
    formsList: Object.values(x).concat(info.surface).filter(Boolean),
    sentence: sentence?.i || null,
    sentText: sentence?.text || '',
    exPos: pos || (e.pos || [])[0] || ''
  };
}

function isSavedWord(lemma) { return state.doc.saved.words.some((w) => w.id === lemma); }
function gramId(lemma, p) { return lemma + '|' + p; }
function isSavedGram(id) { return state.doc.saved.grammar.some((g) => g.id === id); }

function toggleWord(info, sentence, btn, pos = '') {
  const saved = state.doc.saved.words;
  const i = saved.findIndex((w) => w.id === info.lemma);
  if (i >= 0) saved.splice(i, 1);
  else {
    const item = snapshot(info, sentence, pos);
    saved.push(item);
    if (!item.sentText) attachWordExamples([item]); // 不在原文裡的字：造新例句
  }
  store.saveDoc(state.doc);
  refreshMarks();
  setSaveButton(btn, i < 0);
  toast(i < 0 ? `已把 ${info.lemma} 加入單字本` : `已移除 ${info.lemma}`);
}

function setSaveButton(btn, saved) {
  btn.textContent = saved ? '已在單字本（點一下移除）' : '加入單字本';
  btn.classList.toggle('saved-state', saved);
  btn.setAttribute('aria-pressed', String(saved));
}

// 文法例句：用符合該句型的新例句，不用原文（原文常常不是那個句型）
async function attachExample(item, entry) {
  if (item.ex) return item;
  const found = await exampleFor(item, entry).catch(() => null);
  if (found) Object.assign(item, { ex: found.ex, exZh: found.exZh, exSrc: found.src });
  else if (aiAvailable()) {
    try {
      const r = await exampleSentence({ lemma: item.lemma, pattern: item.p, note: item.z });
      if (r) Object.assign(item, { ex: r.ex, exZh: r.exZh, exSrc: 'ai' });
    } catch {}
  }
  if (item.ex && state.doc) store.saveDoc(state.doc);
  return item;
}

async function prepareExamples(doc) {
  for (const g of doc.saved.grammar) {
    const entry = (await getEntry(g.lemma)) || null;
    if (!g.ex) await attachExample(g, entry);
    g.forms = [g.lemma, g.surface, ...Object.values(entry?.x || {})].filter(Boolean);
  }
  await attachWordExamples(doc.saved.words.filter((w) => !w.sentText && !w.ex));
}

// ── 單字的新例句（字族衍生字等不在原文裡的字）──────────────
const POS_NAME = { n: 'n. 名詞', v: 'v. 動詞', a: 'adj. 形容詞', r: 'adv. 副詞' };
async function pickWordNetExample(lemma, entry, pos) {
  const wx = entry?.wx || await wordExamples(lemma);
  if (!wx) return '';
  return wx[pos] || Object.values(wx)[0] || '';
}
function meaningFor(w, pos) {
  const prefix = { n: /^n\./, v: /^v[ti]?\./, a: /^(?:adj|a)\./, r: /^(?:adv|ad)\./ }[pos];
  const line = (w.trans || []).find((t) => prefix && prefix.test(t)) || (w.trans || [])[0] || '';
  return line.replace(/^(?:[a-z]+\.\s*)+/, '').split(/[；;]/)[0].slice(0, 30);
}
function highlightNode(text, targets) {
  const p = el('p', { class: 'example' });
  const words = [...new Set(targets.filter(Boolean))].sort((a, b) => b.length - a.length);
  const re = new RegExp(`\\b(${words.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`, 'i');
  const m = words.length && text.match(re);
  if (m) p.append(text.slice(0, m.index), el('b', { text: m[0] }), text.slice(m.index + m[0].length));
  else p.append(text);
  return p;
}
const wordExampleJobs = new Map();
function attachWordExamples(items) {
  const todo = items.filter((w) => !w.sentText && !w.ex && !wordExampleJobs.has(w));
  if (!todo.length) return Promise.all(items.map((w) => wordExampleJobs.get(w)).filter(Boolean));
  const job = (async () => {
    if (aiAvailable()) {
      try {
        const out = await exampleSentencesForWords(todo.map((w) => ({ lemma: w.lemma, pos: POS_NAME[w.exPos] || '', meaning: meaningFor(w, w.exPos) })));
        out.forEach((r, i) => { if (r) Object.assign(todo[i], { ex: r.ex, exZh: r.exZh, exSrc: 'ai' }); });
      } catch {}
    }
    for (const w of todo.filter((x) => !x.ex)) {
      const entry = await getEntry(w.lemma);
      const ex = await pickWordNetExample(w.lemma, entry, w.exPos);
      if (!ex) continue;
      let exZh = '';
      try { const [tr] = await translateSentences([ex]); if (tr?.t) exZh = tr.t; } catch {}
      Object.assign(w, { ex, exZh, exSrc: 'wordnet' });
    }
    if (state.doc) store.saveDoc(state.doc);
  })();
  todo.forEach((w) => wordExampleJobs.set(w, job));
  job.finally(() => todo.forEach((w) => wordExampleJobs.delete(w)));
  return job;
}

function gramCheckbox(info, g, sentence, here) {
  const id = gramId(info.lemma, g.p);
  const input = el('input', { type: 'checkbox' });
  input.checked = isSavedGram(id);
  input.addEventListener('change', async () => {
    const list = state.doc.saved.grammar;
    const i = list.findIndex((x) => x.id === id);
    if (input.checked && i < 0) {
      const item = { id, lemma: info.lemma, p: g.p, z: g.z || '', src: g.src, surface: info.surface, sentence: sentence?.i || null };
      if (g.ex) Object.assign(item, { ex: g.ex, exZh: g.exZh || '', exSrc: g.src });
      list.push(item);
      store.saveDoc(state.doc);
      refreshMarks();
      await attachExample(item, info.entry);
    } else if (!input.checked && i >= 0) {
      list.splice(i, 1);
      store.saveDoc(state.doc);
      refreshMarks();
    }
  });
  return el('label', {}, input, el('span', {},
    el('span', { class: 'pat', text: g.p }),
    here ? el('span', { class: 'here', text: '本句' }) : null,
    g.z ? el('span', { class: 'note' }, '　' + g.z) : null));
}

function renderCard(info, { notes, pats, sentence, tokens, ti, pos = '' }) {
  const e = info.entry || {};
  const body = $('#cardBody');
  const parts = [];
  const head = el('h3', { id: 'cardWord' }, info.lemma);
  if (info.surface !== info.lemma) head.append(el('small', { text: `　文中：${info.surface}` }));
  parts.push(head);
  parts.push(levelBadge(info));

  const meta = el('div', { class: 'card-meta' });
  if (e.p) meta.append(el('span', { class: 'phon', text: `/${e.p}/` }));
  meta.append(el('button', { type: 'button', class: 'speak', 'aria-label': `朗讀 ${info.lemma}`, text: '🔊 唸', onclick: () => speak(info.lemma) }));
  if (e.cp) meta.append(el('span', { class: 'tag', title: '大考詞彙表標示的詞類（常用的在前）', text: e.cp }));
  else for (const p of e.pos || []) meta.append(el('span', { class: 'tag', text: POS_LABEL[p] || p }));
  if (e.c) meta.append(el('span', { class: 'tag', title: '柯林斯詞典常用度（5 顆星最常用）', text: '★'.repeat(e.c) + '☆'.repeat(5 - e.c) }));
  if (e.o) meta.append(el('span', { class: 'tag', title: '牛津 3000 核心字', text: '牛津 3000' }));
  parts.push(meta);

  if (!info.found) {
    const sec = el('section', {}, el('h4', { text: '中文釋義' }), el('p', { class: 'muted', text: `離線字典沒有收錄「${info.surface}」。` }));
    const btn = el('button', { type: 'button', text: '查線上英英字典' });
    btn.addEventListener('click', async () => {
      btn.disabled = true; btn.textContent = '查詢中…';
      const r = await onlineDefine(info.surface).catch(() => null);
      if (r?.defs?.length) { info.online = r; btn.replaceWith(el('ul', {}, r.defs.map((d) => el('li', { text: d })))); }
      else { btn.textContent = '線上字典也查不到'; }
    });
    sec.append(btn);
    parts.push(sec);
  }

  if (notes.length) {
    // 「句型：說明」形式的用法可以勾選放進講義；其他是單純提示
    const sec = el('section', { class: 'gram' }, el('h4', { text: '本句用法' }));
    const plain = [];
    for (const n of notes) {
      const m = n.match(/^([^：]+)：(.+)$/);
      if (m && !/^後面接介系詞/.test(n)) sec.append(gramCheckbox(info, { p: m[1].trim(), z: m[2].trim(), src: 'context' }, sentence, false));
      else plain.push(n);
    }
    if (plain.length) sec.append(el('ul', { class: 'ctx' }, plain.map((n) => el('li', { text: n }))));
    parts.push(sec);
  }

  if (e.t?.length) {
    const sec = el('section', { class: 'meaning' }, el('h4', { text: '中文釋義' }), ...e.t.map((t) => el('p', { text: t })));
    if (info.own?.t) sec.append(el('p', { class: 'muted', text: `${info.surface} 本身也當：${info.own.t.join('；')}` + (info.own.lv ? `（大考 Level ${info.own.lv}）` : '') }));
    if (info.base) sec.append(el('p', { class: 'muted' }, `也是 `, el('button', { type: 'button', class: 'famw', text: info.base.lemma, onclick: () => openWord(info.base.lemma) }), ` 的${KIND_LABEL[info.base.kind] || '變化形'}`));
    parts.push(sec);
  }

  const fr = formsRows(info);
  if (fr.length) {
    const dl = el('dl', { class: 'forms' });
    for (const [k, v, cls] of fr) dl.append(el('dt', { text: k }), el('dd', { class: cls || '', text: v }));
    parts.push(el('section', {}, el('h4', { text: '詞形變化' }), dl));
  }

  const fam = familyRows(info);
  if (fam.length) {
    const sec = el('section', {}, el('h4', { text: '字族（詞性變化）' }));
    for (const [k, list] of fam) {
      const row = el('div', { class: 'fam-row' }, el('span', { text: FAM_LABEL[k] }));
      const cell = el('div');
      for (const [w, g, lv] of list) {
        cell.append(el('button', { type: 'button', class: 'famw', text: w, onclick: () => openWord(w, k) }), ' ',
          el('span', { class: 'gl' }, g, lv ? el('span', { class: 'lvtag', title: `大考 Level ${lv}`, text: 'L' + lv }) : null));
      }
      row.append(cell);
      sec.append(row);
    }
    parts.push(sec);
  }

  if (e.va?.length) {
    const sec = el('section', {}, el('h4', { text: '大考詞彙表同組詞' }));
    const row = el('div');
    for (const [w, g] of e.va) row.append(el('button', { type: 'button', class: 'famw', text: w, onclick: () => openWord(w) }), ' ', el('span', { class: 'gl', text: g }), '　');
    sec.append(row);
    parts.push(sec);
  }

  const gsec = el('section', { class: 'gram' }, el('h4', { text: '單字文法（勾選後放進講義）' }));
  if (pats.length) {
    const ordered = tokens ? [...pats].sort((a, b) => Number(matchHere(b.p, tokens, ti)) - Number(matchHere(a.p, tokens, ti))) : pats;
    for (const g of ordered) gsec.append(gramCheckbox(info, g, sentence, tokens ? matchHere(g.p, tokens, ti) : false));
    if (pats[0].src === 'wordnet') gsec.append(el('p', { class: 'src', text: '以上為 WordNet 的動詞句型，比較籠統，僅供參考。' }));
  } else {
    gsec.append(el('p', { class: 'muted', text: '句型表裡還沒有這個字。' }));
  }
  if (aiAvailable() && info.found) {
    const out = el('div');
    const btn = el('button', { type: 'button', text: sentence ? 'AI 解析這個字在本句的用法' : 'AI 解析這個字' });
    btn.addEventListener('click', async () => {
      btn.disabled = true; btn.textContent = 'AI 思考中…';
      try {
        const r = await explainWord({ surface: info.surface, lemma: info.lemma, sentence: sentence?.text || info.lemma });
        btn.remove();
        out.append(el('div', { class: 'ai-out' },
          el('p', {}, el('b', { text: `${r.pos} ${r.meaning}` })),
          r.explain ? el('p', { text: r.explain }) : null,
          ...r.patterns.map((g) => gramCheckbox(info, { ...g, src: 'ai' }, sentence, false)),
          r.example ? el('p', { class: 'example' }, r.example.en, el('br'), el('span', { class: 'muted', text: r.example.zh })) : null,
          el('p', { class: 'src', text: 'AI 產生的內容可能有錯，請和課本或老師確認。' })));
      } catch (err) {
        btn.disabled = false; btn.textContent = 'AI 解析失敗，再試一次';
        toast(err.message || 'AI 解析失敗');
      }
    });
    out.append(btn);
    gsec.append(out);
  }
  parts.push(gsec);

  if (!sentence) {
    const wxSec = el('section', { class: 'wx' });
    wxSec.hidden = true;
    parts.push(wxSec);
    pickWordNetExample(info.lemma, e, pos).then((wx) => {
      if (!wx) return;
      wxSec.append(el('h4', { text: '例句（WordNet）' }), highlightNode(wx, [info.lemma, info.surface, ...Object.values(e.x || {})]));
      wxSec.hidden = false;
    });
  }
  if (sentence) {
    const ex = el('p', { class: 'example' });
    const re = new RegExp(`\\b(${info.surface.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})\\b`, 'i');
    const m = sentence.text.match(re);
    if (m) ex.append(sentence.text.slice(0, m.index), el('b', { text: m[0] }), sentence.text.slice(m.index + m[0].length));
    else ex.append(sentence.text);
    parts.push(el('section', {}, el('h4', { text: `第 ${sentence.i} 句` }), ex));
  }

  parts.push(el('p', { class: 'hint' }, '更多例句：',
    el('a', { href: `https://dictionary.cambridge.org/zht/詞典/英語-漢語-繁體/${encodeURIComponent(info.lemma)}`, target: '_blank', rel: 'noopener', text: '劍橋詞典' }), '　',
    el('a', { href: `https://tw.dictionary.search.yahoo.com/search?p=${encodeURIComponent(info.lemma)}`, target: '_blank', rel: 'noopener', text: 'Yahoo 字典' })));

  const saveBtn = el('button', { type: 'button', class: 'primary' });
  setSaveButton(saveBtn, isSavedWord(info.lemma));
  saveBtn.addEventListener('click', () => toggleWord(info, sentence, saveBtn, pos));
  const actions = el('div', { class: 'card-actions' }, saveBtn);
  if (sentence) actions.append(el('button', { type: 'button', text: '🔊 唸整句', onclick: () => speak(sentence.text) }));
  parts.push(actions);

  body.replaceChildren(...parts);
  $('#card').scrollTop = 0;
}

// ── 單字本 ──────────────────────────────────────────────
function openBook() {
  $('#book').hidden = false;
  document.body.style.overflow = 'hidden';
  $('#optFullText').checked = !!settings().fullText;
  selectBookTab('list');
}
function closeBook() {
  $('#book').hidden = true;
  document.body.style.overflow = '';
}
function selectBookTab(tab) {
  $('#btab-list').setAttribute('aria-selected', String(tab === 'list'));
  $('#btab-preview').setAttribute('aria-selected', String(tab === 'preview'));
  $('#bookList').hidden = tab !== 'list';
  $('#bookPreview').hidden = tab !== 'preview';
  if (tab === 'list') renderBookList(); else renderBookPreview();
}
function renderBookList() {
  const { words, grammar } = state.doc.saved;
  const box = $('#bookList');
  const items = [];
  items.push(el('h3', { text: `單字（${words.length}）` }));
  if (!words.length) items.push(el('p', { class: 'empty', text: '還沒有單字。在文章裡點一個字，按「加入單字本」。' }));
  words.forEach((w, i) => items.push(el('div', { class: 'book-item' },
    el('div', { class: 'main' }, el('div', { class: 'hw' }, w.lemma, w.level ? el('span', { class: 'lvtag', text: w.level.replace('大考 ', '').replace('Level ', 'L') }) : null), el('div', { class: 'sub', text: [w.posLabel, ((w.trans || [])[0] || '').replace(w.posLabel ? /^(?:[a-z]+\.\s*)+/ : /^$/, '')].filter(Boolean).join(' ') }),
      w.sentText ? null : el('div', { class: 'ex', dataset: { wid: w.id } }, wordExampleNodes(w))),
    el('button', { type: 'button', text: '移除', onclick: () => { words.splice(i, 1); store.saveDoc(state.doc); refreshMarks(); renderBookList(); } }))));
  items.push(el('h3', { text: `文法（${grammar.length}）` }));
  if (!grammar.length) items.push(el('p', { class: 'empty', text: '還沒有文法。在單字卡的「單字文法」勾選句型。' }));
  grammar.forEach((g, i) => items.push(el('div', { class: 'book-item' },
    el('div', { class: 'main' }, el('div', { class: 'hw', text: g.p }), g.z ? el('div', { class: 'sub', text: g.z }) : null,
      el('div', { class: 'ex', dataset: { gid: g.id } }, g.ex ? exampleNodes(g) : el('span', { class: 'muted', text: '例句產生中…' }))),
    el('button', { type: 'button', text: '移除', onclick: () => { grammar.splice(i, 1); store.saveDoc(state.doc); refreshMarks(); renderBookList(); } }))));
  box.replaceChildren(...items);
  // 不在原文裡的單字：補上新例句後更新畫面
  const pendingWords = words.filter((w) => !w.sentText && (!w.ex || wordExampleJobs.has(w)));
  if (pendingWords.length) attachWordExamples(pendingWords).then(() => {
    for (const w of pendingWords) {
      const slot = box.querySelector(`.ex[data-wid="${CSS.escape(w.id)}"]`);
      if (slot) slot.replaceChildren(wordExampleNodes(w, true));
    }
  });
  // 舊的紀錄或剛勾選的項目還沒有例句：補上後更新畫面
  (async () => {
    for (const g of grammar.filter((x) => !x.ex)) {
      await attachExample(g, await getEntry(g.lemma));
      const slot = box.querySelector(`.ex[data-gid="${CSS.escape(g.id)}"]`);
      if (slot) slot.replaceChildren(g.ex ? exampleNodes(g) : el('span', { class: 'muted', text: '找不到合適的例句（設定 AI 金鑰後可自動產生）' }));
    }
  })();
}
function wordExampleNodes(w, finished = false) {
  if (!w.ex) return el('span', { class: 'muted', text: finished ? '找不到合適的例句（設定 AI 金鑰後可自動產生）' : '新例句產生中…' });
  return el('span', {}, el('span', { class: 'src', text: '新例句　' }), el('span', { class: 'exen', text: w.ex }), w.exZh ? el('span', { class: 'muted', text: '　' + w.exZh }) : null,
    w.exSrc === 'ai' ? el('span', { class: 'src', text: '　（AI 例句）' }) : w.exSrc === 'wordnet' ? el('span', { class: 'src', text: '　（WordNet 例句）' }) : null);
}
function exampleNodes(g) {
  return el('span', {}, el('span', { class: 'exen', text: g.ex }), g.exZh ? el('span', { class: 'muted', text: '　' + g.exZh }) : null,
    g.exSrc === 'ai' ? el('span', { class: 'src', text: '　（AI 例句）' }) : g.exSrc === 'wordnet' ? el('span', { class: 'src', text: '　（WordNet 例句）' }) : null);
}
async function renderBookPreview() {
  const box = $('#previewBox');
  box.replaceChildren(el('p', { class: 'muted', text: '產生預覽中…（第一次需要下載約 1 MB 的 Word 工具）' }));
  try {
    await prepareExamples(state.doc);
    const blob = await buildDocx(state.doc, { fullText: $('#optFullText').checked, stats: levelStats(state.doc) });
    await renderPreview(blob, box);
  } catch (e) {
    box.replaceChildren(el('p', { class: 'muted', text: '預覽失敗：' + (e.message || e) }));
  }
}
function safeName(s) {
  return (s || '英文講義').replace(/[^\p{L}\p{N} ._-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || '英文講義';
}
async function download(kind) {
  const btn = kind === 'pdf' ? $('#downloadPdfBtn') : $('#downloadBtn');
  const label = btn.textContent;
  btn.disabled = true; btn.textContent = kind === 'pdf' ? '產生 PDF 中…' : '產生中…';
  try {
    await prepareExamples(state.doc);
    const opts = { fullText: $('#optFullText').checked, stats: levelStats(state.doc) };
    const blob = kind === 'pdf' ? await buildPdf(state.doc, opts) : await buildDocx(state.doc, opts);
    const a = el('a', { href: URL.createObjectURL(blob), download: `${safeName(state.doc.title)} 單字講義.${kind === 'pdf' ? 'pdf' : 'docx'}` });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  } catch (e) {
    toast(`產生 ${kind === 'pdf' ? 'PDF' : 'Word 檔'}失敗：` + (e.message || e));
  } finally {
    btn.disabled = false; btn.textContent = label;
  }
}

// ── 最近閱讀、設定 ──────────────────────────────────────
function renderRecent() {
  const docs = store.listDocs();
  $('#recent').hidden = !docs.length;
  $('#recentList').replaceChildren(...docs.slice(0, 3).map((d) => el('li', {}, el('button', { type: 'button', onclick: () => reopen(d.id) },
    el('span', { text: d.title }), el('small', { text: `${d.sourceLabel}　單字 ${d.words}・文法 ${d.grammar}` })))));
}
function renderHistory() {
  const docs = store.listDocs();
  const ul = $('#historyList');
  if (!docs.length) { ul.replaceChildren(el('li', { class: 'empty', text: '還沒有閱讀紀錄。' })); return; }
  ul.replaceChildren(...docs.map((d) => el('li', {},
    el('button', { type: 'button', class: 'open', onclick: () => { $('#history').close(); reopen(d.id); } },
      el('span', { text: d.title }), el('small', { text: `${new Date(d.updated).toLocaleDateString('zh-TW')}　${d.sourceLabel}　單字 ${d.words}・文法 ${d.grammar}` })),
    el('button', { type: 'button', 'aria-label': `刪除 ${d.title}`, text: '刪除', onclick: () => { store.deleteDoc(d.id); renderHistory(); renderRecent(); } }))));
}
function initSettings() {
  const st = settings();
  const dlg = $('#settings');
  for (const r of $$('input[name="accent"]', dlg)) { r.checked = r.value === (st.accent || 'en-US'); r.addEventListener('change', () => saveSettings({ accent: r.value })); }
  $('#rate').value = st.rate || 1; $('#rateOut').textContent = Number(st.rate || 1).toFixed(1);
  $('#rate').addEventListener('input', (e) => { $('#rateOut').textContent = Number(e.target.value).toFixed(1); saveSettings({ rate: e.target.value }); });
  $('#geminiKey').value = st.geminiKey || '';
  $('#geminiKey').addEventListener('change', (e) => saveSettings({ geminiKey: e.target.value.trim() }));
  if (!cfg().ALLOW_STUDENT_KEY) $('#aiField').hidden = true;
  if (cfg().GEMINI_VIA_WORKER && workerUrl()) {
    $('#aiHint').textContent = '老師已開啟 AI 功能，不需要另外輸入金鑰。若想用自己的金鑰，也可以貼在下面。';
  }
  $('#clearData').addEventListener('click', () => {
    if (confirm('確定要清除這台裝置上所有的閱讀紀錄與單字本嗎？')) { store.clearAll(); renderRecent(); toast('已清除'); }
  });
}

// ── 綁定事件 ────────────────────────────────────────────
function bind() {
  for (const b of $$('.source-tabs [role="tab"]')) b.addEventListener('click', () => selectSource(b.dataset.src));
  $('#form-yt').addEventListener('submit', (e) => { e.preventDefault(); if (!state.busy) loadYouTube($('#ytUrl').value); });
  $('#form-web').addEventListener('submit', (e) => { e.preventDefault(); if (!state.busy) loadWeb($('#webUrl').value); });
  $('#form-paste').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('#pasteText').value.trim();
    if (!/[A-Za-z]{2,}/.test(text)) { status('請貼上英文內容。', { error: true }); return; }
    const title = $('#pasteTitle').value.trim() || text.split(/\s+/).slice(0, 8).join(' ');
    const segs = parsePastedTranscript(text);
    if (segs) openDoc({ type: 'paste', title, segments: segs });
    else openDoc({ type: 'paste', title, paragraphs: textToParagraphs(text) });
  });
  $('#camInput').addEventListener('change', (e) => { addPhotos(e.target.files); e.target.value = ''; });
  $('#picInput').addEventListener('change', (e) => { addPhotos(e.target.files); e.target.value = ''; });
  $('#ocrBtn').addEventListener('click', () => { if (!state.busy) runOcr(); });

  $('#proofCancel').addEventListener('click', () => show(state.doc && $('#proof').dataset.mode === 'edit' ? 'reader' : 'intake'));
  $('#proofGo').addEventListener('click', async () => {
    const text = $('#proofText').value.trim();
    if (!text) return;
    if ($('#proof').dataset.mode === 'edit' && state.doc) {
      await loadLevels();
      state.doc.title = $('#proofTitle').value.trim() || state.doc.title;
      state.doc.paragraphs = textToParagraphs(text);
      delete state.doc.segments;
      buildSentences(state.doc);
      store.saveDoc(state.doc);
      renderReader(); show('reader');
    } else {
      openDoc({ type: 'photo', title: $('#proofTitle').value.trim() || '照片文章', paragraphs: textToParagraphs(text) });
      state.photos = []; renderThumbs();
    }
  });

  $('#text').addEventListener('click', (e) => {
    const w = e.target.closest('.w');
    if (w) { if (!w.classList.contains('off')) openCard(Number(w.dataset.s), Number(w.dataset.t), w); return; }
    const ts = e.target.closest('.ts');
    if (ts) seek(Number(ts.dataset.t));
  });
  $('#text').addEventListener('change', (e) => {
    if (e.target.classList.contains('trbox')) toggleTranslation(e.target);
  });
  $('#cardClose').addEventListener('click', closeCard);
  $('#videoBtn').addEventListener('click', toggleVideo);
  $('#fontUp').addEventListener('click', () => setFont(+0.0625));
  $('#fontDown').addEventListener('click', () => setFont(-0.0625));
  initMultiSelect($('#lvFilter'), 'lvFilter', applyLevelFilter);
  initMultiSelect($('#lvMark'), 'lvMark', applyLevelMarks);
  $('#editBtn').addEventListener('click', () => {
    if (state.doc.segments && !confirm('修改原文後，句子旁邊的影片時間會移除。要繼續嗎？')) return;
    $('#proof').dataset.mode = 'edit';
    $('#proofTitle').value = state.doc.title;
    $('#proofText').value = sentencesToText(state.doc.sentences);
    show('proof');
  });

  $('#openBook').addEventListener('click', openBook);
  $('#bookClose').addEventListener('click', closeBook);
  $('#btab-list').addEventListener('click', () => selectBookTab('list'));
  $('#btab-preview').addEventListener('click', () => selectBookTab('preview'));
  $('#optFullText').addEventListener('change', (e) => { saveSettings({ fullText: e.target.checked }); if (!$('#bookPreview').hidden) renderBookPreview(); });
  $('#downloadBtn').addEventListener('click', () => download('docx'));
  $('#downloadPdfBtn').addEventListener('click', () => download('pdf'));
  window.addEventListener('resize', () => { if (!$('#bookPreview').hidden) fitPreview($('#previewBox')); });

  const goHome = () => { renderRecent(); closeBook(); show('intake'); };
  $('#homeBtn').addEventListener('click', goHome);
  $('#newBtn').addEventListener('click', () => { goHome(); setTimeout(() => $('.source-tabs [aria-selected="true"]')?.focus(), 50); });
  $('#historyBtn').addEventListener('click', () => { renderHistory(); $('#history').showModal(); });
  $('#settingsBtn').addEventListener('click', () => $('#settings').showModal());
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('#book').hidden) closeBook();
    else if (!$('#card').hidden) closeCard();
  });
}

function setFont(delta) {
  const v = Math.min(1.6, Math.max(0.9, (settings().fontSize || 1.125) + delta));
  saveSettings({ fontSize: v });
  document.documentElement.style.setProperty('--read-size', v + 'rem');
}

function init() {
  bind();
  initSettings();
  renderRecent();
  loadGrammar();
  loadLevels();
  const q = new URLSearchParams(location.search);
  if (q.get('yt')) { selectSource('yt'); $('#ytUrl').value = q.get('yt'); loadYouTube(q.get('yt')); }
  else if (q.get('url')) { selectSource('web'); $('#webUrl').value = q.get('url'); loadWeb(q.get('url')); }
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  // 預先在背景載入 Word 工具，打開預覽時比較快
  setTimeout(() => loadDocxLibs().catch(() => {}), 4000);
  window.__app = { state, openDoc };
}

init();
