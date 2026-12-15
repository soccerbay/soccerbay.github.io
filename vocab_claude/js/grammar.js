// 單字文法：老師可編輯的句型表（data/grammar.tsv）＋本句用法分析
const TSV_URL = new URL('../data/grammar.tsv', import.meta.url).href;
let tablePromise = null;

export function loadGrammar() {
  if (!tablePromise) {
    tablePromise = fetch(TSV_URL).then((r) => r.text()).then((txt) => {
      const map = new Map();
      for (const line of txt.split(/\r?\n/)) {
        if (!line.trim() || line.startsWith('#')) continue;
        const [word, pattern, note, ex, exZh] = line.split('\t');
        if (!word || !pattern || word === 'word') continue;
        const k = word.trim().toLowerCase();
        if (!map.has(k)) map.set(k, []);
        map.get(k).push({ p: pattern.trim(), z: (note || '').trim(), ex: (ex || '').trim(), exZh: (exZh || '').trim() });
      }
      return map;
    }).catch(() => new Map());
  }
  return tablePromise;
}

// 句型：先找老師的句型表（變化形與原形都找），找不到才用 WordNet 動詞句型
export async function patternsFor(info) {
  const table = await loadGrammar();
  const seen = new Set();
  const out = [];
  for (const k of [info.surface, info.lemma]) {
    for (const g of table.get(k) || []) {
      if (seen.has(g.p)) continue;
      seen.add(g.p);
      out.push({ ...g, src: 'table' });
    }
  }
  if (!out.length && info.entry?.g) {
    for (const p of info.entry.g) out.push({ p, z: '', src: 'wordnet' });
  }
  return out;
}

const BE = new Set(['am', 'is', 'are', 'was', 'were', 'be', 'been', 'being', "'s", "'re", "'m"]);
const HAVE = new Set(['have', 'has', 'had', 'having', "'ve", "'d"]);
const MODAL = new Set(['can', 'could', 'will', 'would', 'shall', 'should', 'may', 'might', 'must', "'ll", 'ought']);
const DO = new Set(['do', 'does', 'did']);
const CAUSATIVE = new Set(['make', 'makes', 'made', 'making', 'let', 'lets', 'letting', 'have', 'has', 'had', 'help', 'helps', 'helped', 'see', 'saw', 'seen', 'watch', 'watched', 'hear', 'heard', 'feel', 'felt', 'notice', 'noticed']);
const LINKING = new Set(['seem', 'seems', 'seemed', 'look', 'looks', 'looked', 'become', 'becomes', 'became', 'feel', 'feels', 'felt', 'sound', 'sounds', 'sounded', 'taste', 'tastes', 'tasted', 'smell', 'smells', 'smelled', 'remain', 'remains', 'remained', 'stay', 'stays', 'stayed', 'get', 'gets', 'got', 'grow', 'grows', 'grew', 'turn', 'turns', 'turned', 'appear', 'appears', 'appeared', 'prove', 'proved', 'keep', 'kept']);
const EMOTION = new Set(['interest', 'bore', 'excite', 'surprise', 'amaze', 'tire', 'confuse', 'disappoint', 'embarrass', 'frighten', 'satisfy', 'shock', 'worry', 'annoy', 'amuse', 'depress', 'exhaust', 'fascinate', 'frustrate', 'impress', 'inspire', 'relax', 'terrify', 'thrill', 'touch', 'move', 'please', 'astonish', 'scare', 'puzzle', 'overwhelm', 'encourage', 'disgust', 'irritate', 'delight', 'challenge']);
const PREPS = new Set(['to', 'for', 'in', 'on', 'at', 'of', 'with', 'from', 'about', 'into', 'by', 'as', 'over', 'toward', 'towards', 'upon', 'against', 'through', 'off', 'up', 'out', 'down', 'away', 'after', 'like']);
const CUE_WORDS = new Set([...PREPS, 'that', 'whether', 'than', 'how']);

const beTense = (b) => ({ am: '現在式', is: '現在式', are: '現在式', "'s": '現在式', "'re": '現在式', "'m": '現在式', was: '過去式', were: '過去式', been: '完成式', being: '進行式', be: '原形（前面有助動詞或 to）' }[b] || '');

function visible(tokens) {
  return tokens.map((t, i) => ({ ...t, idx: i })).filter((t) => t.text || t.norm);
}

// 往前找最近的詞（略過副詞與 not）
function prevOf(tokens, idx, skipAdverbs = true) {
  for (let i = idx - 1; i >= 0; i--) {
    const t = tokens[i];
    if (!t.norm) continue;
    if (skipAdverbs && (t.tags.includes('Adverb') || t.tags.includes('Negative') || t.norm === 'not')) continue;
    return t;
  }
  return null;
}
function nextOf(tokens, idx) {
  for (let i = idx + 1; i < tokens.length; i++) if (tokens[i].norm) return tokens[i];
  return null;
}

// 本句用法（依照句子裡前後的字判斷，屬於提示，不保證百分之百正確）
export function contextNotes(tokens, idx, info) {
  const t = tokens[idx];
  const tags = t.tags || [];
  const s = info.surface;
  const lemma = info.lemma;
  const x = info.entry?.x || {};
  const kind = info.kind || '';
  const notes = [];
  const p1 = prevOf(tokens, idx);
  const p1i = p1 ? tokens.indexOf(p1) : -1;
  const p2 = p1 ? prevOf(tokens, p1i) : null;
  const n1 = nextOf(tokens, idx);
  const prev = p1?.norm || '';
  const isFirst = !tokens.slice(0, idx).some((k) => /[a-z]/i.test(k.text));

  if (tags.includes('Verb')) {
    const isIng = s === x.i || kind.includes('i') || tags.includes('Gerund') || (/ing$/.test(s) && s !== lemma);
    const isPP = s === x.d || kind.includes('d') || tags.includes('Participle');
    const isPast = s === x.p || kind.includes('p') || tags.includes('PastTense');
    const is3 = s === x['3'] || kind.includes('3');
    const isBase = s === lemma;
    if (isIng && BE.has(prev)) notes.push(`be + V-ing：進行式（${prev} → ${beTense(prev)}進行）`);
    else if ((isPP || tags.includes('Passive')) && BE.has(prev)) {
      if (prev === 'been' && p2 && HAVE.has(p2.norm)) notes.push(`${p2.norm} been + p.p.：完成式被動（被…了）`);
      else if (prev === 'be' && p2 && MODAL.has(p2.norm)) notes.push(`${p2.norm} be + p.p.：助動詞的被動語態`);
      else notes.push(`be + p.p.：被動語態（${prev} → ${beTense(prev)}被動）`);
    } else if (isPP && HAVE.has(prev)) {
      const which = { had: '過去完成式', "'d": '過去完成式', having: '完成式分詞構句' }[prev] || '現在完成式';
      notes.push(`${prev} + p.p.：${which}`);
    } else if (isBase && prev === 'to') {
      const before = p2 && p2.tags.includes('Verb') ? `（${p2.norm} + to V）` : p2 && p2.tags.includes('Adjective') ? `（${p2.norm} + to V）` : '';
      notes.push(`to + 原形動詞：不定詞${before}`);
    } else if (isBase && MODAL.has(prev)) notes.push(`${prev} + 原形動詞：助動詞後面接原形`);
    else if (isBase && DO.has(prev)) notes.push(`${prev} + 原形動詞：否定句或疑問句`);
    else if (isBase && p2 && CAUSATIVE.has(p2.norm) && p1 && (p1.tags.includes('Pronoun') || p1.tags.includes('Noun'))) notes.push(`${p2.norm} + 受詞 + 原形動詞：使役／感官動詞`);
    else if (isBase && isFirst) notes.push('原形動詞放句首：祈使句（命令、建議）');
    else if (isIng) {
      if (isFirst || (p1 && p1.tags.includes('Preposition'))) notes.push(`V-ing 當名詞：動名詞${p1 && p1.tags.includes('Preposition') ? `（介系詞 ${prev} 後面接 V-ing）` : '（當主詞）'}`);
      else if (p1 && p1.tags.includes('Noun') && !p1.tags.includes('Pronoun')) notes.push(`V-ing 修飾前面的 ${p1.text}：現在分詞（主動、正在…）`);
      else if (p1 && p1.tags.includes('Verb')) notes.push(`${prev} + V-ing：動詞後面接動名詞`);
      else notes.push('V-ing：動名詞（當名詞）或現在分詞（當形容詞）');
    } else if (isPP && !isPast && p1 && p1.tags.includes('Noun') && !p1.tags.includes('Pronoun')) notes.push(`p.p. 修飾前面的 ${p1.text}：過去分詞（被動、已…）`);
    else if (isPP && isPast && p1 && p1.tags.includes('Noun') && !p1.tags.includes('Pronoun') && n1 && n1.norm === 'by') notes.push(`p.p. + by…修飾前面的 ${p1.text}：過去分詞片語（被…）`);
    else if (isPast) notes.push(isPP && x.p === x.d ? '過去式（這個字的過去式和過去分詞同形，要看前後文）' : '過去式');
    else if (is3) notes.push('第三人稱單數現在式（主詞是 he／she／it 或單數名詞）');
    if (EMOTION.has(lemma) && (isIng || isPP) && !BE.has(prev) && !HAVE.has(prev)) {
      notes.push(isIng ? '情緒動詞 -ing：形容「令人…的」事物' : '情緒動詞 -ed：形容人「感到…的」');
    }
  } else if (tags.includes('Adjective')) {
    if (tags.includes('Comparative') || kind.includes('r')) notes.push('比較級（後面常接 than）');
    if (tags.includes('Superlative') || kind.includes('t')) notes.push('最高級（前面常加 the）');
    if (BE.has(prev) || LINKING.has(prev)) notes.push(`${prev} + 形容詞：主詞補語（說明主詞的狀態）`);
    else if (n1 && n1.tags.includes('Noun') && !n1.tags.includes('Pronoun')) notes.push(`形容詞放在名詞前，修飾 ${n1.text}`);
    if (prev === 'too') notes.push('too + adj. + to V：太…而不能…');
    if (prev === 'so') notes.push('so + adj. + that 子句：如此…以致於…');
    if (/ing$/.test(s) && EMOTION.has(lemma)) notes.push('-ing 形容詞：形容「令人…的」事物');
    else if (/ed$/.test(s) && EMOTION.has(lemma)) notes.push('-ed 形容詞：形容人「感到…的」');
  } else if (tags.includes('Noun')) {
    if (tags.includes('Possessive') || /['’]s$/.test(t.text)) notes.push('所有格（…的）');
    if (tags.includes('Plural') || kind.includes('s')) notes.push(s === lemma ? '複數名詞' : `複數名詞（單數是 ${lemma}）`);
    if (prev === 'a' || prev === 'an') notes.push(`${prev} + 單數可數名詞`);
    if (p1 && (p1.tags.includes('Preposition'))) notes.push(`介系詞 ${prev} + 名詞`);
  } else if (tags.includes('Adverb')) {
    const adj = info.entry?.f?.a?.[0]?.[0];
    if (/ly$/.test(s) && adj) notes.push(`-ly 副詞（形容詞是 ${adj}）`);
    if (n1 && n1.tags.includes('Adjective')) notes.push(`修飾後面的形容詞 ${n1.text}`);
    else if (n1 && n1.tags.includes('Adverb')) notes.push(`修飾後面的副詞 ${n1.text}`);
    else if (isFirst && /^,/.test(t.post.trim())) notes.push('放在句首、後面加逗號：修飾整個句子');
    else if ((p1 && p1.tags.includes('Verb')) || (n1 && n1.tags.includes('Verb'))) notes.push('修飾動詞（說明怎麼做、多常做）');
  }
  if (n1 && PREPS.has(n1.norm) && n1.tags.includes('Preposition') && !tags.includes('Adverb')) {
    if (n1.norm === 'by' && notes.some((n) => n.includes('被動'))) notes.push('by + 名詞：說明「被誰／被什麼」');
    else notes.push(`後面接介系詞：${lemma} ${n1.norm} …`);
  }
  return notes;
}

// 判斷句型表的某個句型是否就是本句的用法（看單字後面幾個字裡有沒有句型的關鍵字）
export function matchHere(pattern, tokens, idx) {
  const words = pattern.toLowerCase().replace(/[()（）／/]/g, ' ').split(/[\s+]+/).filter(Boolean);
  const cues = words.filter((w) => CUE_WORDS.has(w));
  const wantIng = /v-ing/i.test(pattern) && !/to v-ing|於|of v-ing/i.test(pattern);
  const after = [];
  for (let i = idx + 1; i < tokens.length && after.length < 5; i++) if (tokens[i].norm) after.push(tokens[i]);
  const before = [];
  for (let i = idx - 1; i >= 0 && before.length < 3; i--) if (tokens[i].norm) before.push(tokens[i]);
  // 「be + …」的句型，單字前面要有 be 動詞才算本句用法
  if (/^be\b/i.test(pattern.trim()) && !before.some((t) => BE.has(t.norm))) return false;
  if (cues.length) {
    const cue = cues[0];
    const pos = after.findIndex((t) => t.norm === cue);
    if (pos < 0) return false;
    const between = words.slice(0, words.indexOf(cue));
    const needObj = between.some((w) => ['o', 'sb', 'sth', '人', '受詞'].includes(w) || /^o$/.test(w));
    if (needObj ? pos < 1 : pos > 1) return false;
    if (cue === 'to' && /to v\b/i.test(pattern) && !/to \+? ?(n|人|v-ing)/i.test(pattern)) {
      const nx = after[pos + 1];
      return !!(nx && nx.tags.includes('Verb') && !/ing$/.test(nx.norm));
    }
    return true;
  }
  if (wantIng) return !!(after[0] && after[0].tags.includes('Verb') && /ing$/.test(after[0].norm));
  if (/^be\b/.test(pattern.toLowerCase()) || /^(it is|be)\b/i.test(pattern)) return before.some((t) => BE.has(t.norm));
  return false;
}

// ── 文法例句 ──────────────────────────────────────────────
// 「本句用法」產生的句型（被動語態、完成式…）用固定的範例句，例句一定符合該文法
const MODAL_EX = {
  can: ['She can speak three languages.', '她會說三種語言。'],
  could: ['Could you pass me the salt?', '可以把鹽遞給我嗎？'],
  will: ['I will call you tonight.', '我今晚會打給你。'],
  "'ll": ["I'll be there in five minutes.", '我五分鐘後到。'],
  would: ['Would you like some tea?', '你想喝點茶嗎？'],
  should: ['You should see a doctor.', '你應該去看醫生。'],
  shall: ['Shall we take a break?', '我們休息一下好嗎？'],
  may: ['It may rain this afternoon.', '今天下午可能會下雨。'],
  might: ['We might go camping this weekend.', '我們這週末也許會去露營。'],
  must: ['You must wear a helmet on a scooter.', '騎機車一定要戴安全帽。'],
  ought: ['You ought to apologize to her.', '你應該向她道歉。']
};
const DO_EX = {
  do: ['Do you like spicy food?', '你喜歡吃辣嗎？'],
  does: ["He doesn't eat meat.", '他不吃肉。'],
  did: ['Did you finish the report?', '你的報告寫完了嗎？']
};
const CAUSE_EX = {
  make: ['The teacher made us rewrite the essay.', '老師要我們重寫作文。'],
  let: ['My parents let me stay up late on Fridays.', '我爸媽星期五讓我晚點睡。'],
  have: ['I had the mechanic check my brakes.', '我請技師檢查煞車。'],
  help: ['She helped me carry the boxes.', '她幫我搬箱子。'],
  see: ['I saw him cross the street.', '我看見他過馬路。'],
  watch: ['We watched the children play in the park.', '我們看著孩子們在公園玩。'],
  hear: ['I heard her sing a beautiful song.', '我聽到她唱了一首好聽的歌。'],
  feel: ['I felt the building shake.', '我感覺到大樓在搖晃。'],
  notice: ['Did you notice anyone leave the room?', '你有注意到誰離開房間嗎？']
};
const CAUSE_BASE = { makes: 'make', made: 'make', making: 'make', lets: 'let', letting: 'let', has: 'have', had: 'have', helps: 'help', helped: 'help', saw: 'see', seen: 'see', watched: 'watch', heard: 'hear', felt: 'feel', noticed: 'notice' };

const CONTEXT_EX = [
  [/^be \+ V-ing.*過去式/, 'We were watching TV when the phone rang.', '電話響的時候，我們正在看電視。'],
  [/^be \+ V-ing/, 'My mom is cooking dinner right now.', '我媽媽現在正在煮晚餐。'],
  [/been \+ p\.p\./, 'The old library has been turned into a café.', '舊圖書館已經被改建成咖啡廳。'],
  [/^\S+ be \+ p\.p\./, 'The work must be finished by Friday.', '這項工作必須在星期五前完成。'],
  [/^be \+ p\.p\..*過去式/, 'This temple was built over 200 years ago.', '這座廟建於兩百多年前。'],
  [/^be \+ p\.p\./, 'English is spoken in many countries.', '很多國家都說英語。'],
  [/^(had|'d) \+ p\.p\./, 'When we arrived, the movie had already started.', '我們到的時候，電影已經開始了。'],
  [/^having \+ p\.p\./, 'Having finished his homework, he went out to play.', '寫完功課後，他就出去玩了。'],
  [/^(have|has|'ve) \+ p\.p\./, 'I have lived in Taichung for ten years.', '我住在台中十年了。'],
  [/^to \+ 原形動詞/, 'I went to the library to borrow some books.', '我去圖書館借書。'],
  [/^原形動詞放句首/, 'Turn off the lights before you leave.', '離開前把燈關掉。'],
  [/^V-ing 當名詞.*介系詞/, 'She is good at drawing animals.', '她很會畫動物。'],
  [/^V-ing 當名詞/, 'Swimming is good exercise.', '游泳是很好的運動。'],
  [/^V-ing 修飾/, 'The girl standing by the door is my sister.', '站在門邊的女孩是我妹妹。'],
  [/^\S+ \+ V-ing：動詞後面接動名詞/, 'I enjoy reading novels on weekends.', '我週末喜歡看小說。'],
  [/^V-ing：/, 'Reading before bed helps me relax.', '睡前閱讀能幫助我放鬆。'],
  [/^p\.p\. \+ by/, 'The book written by her became a bestseller.', '她寫的那本書成了暢銷書。'],
  [/^p\.p\. 修飾/, 'The car parked outside is mine.', '停在外面的那輛車是我的。'],
  [/^情緒動詞 -ing/, 'The movie was so boring that I fell asleep.', '電影無聊到我睡著了。'],
  [/^情緒動詞 -ed/, 'I was bored, so I left early.', '我覺得很無聊，所以提早離開。'],
  [/^-ing 形容詞/, 'The ending of the story was surprising.', '這個故事的結局很出人意料。'],
  [/^-ed 形容詞/, 'Everyone was surprised by the ending.', '大家都對結局感到意外。'],
  [/\+ 形容詞：主詞補語/, 'The soup smells good.', '這湯聞起來很香。'],
  [/^too \+ adj/, 'The box is too heavy to lift.', '這個箱子太重，搬不起來。'],
  [/^so \+ adj/, 'He was so tired that he fell asleep at once.', '他累到馬上就睡著了。'],
  [/^(a|an) \+ 單數可數名詞/, 'She bought an umbrella and a raincoat.', '她買了一把傘和一件雨衣。'],
  [/^介系詞 /, 'We walked along the river after dinner.', '晚餐後我們沿著河邊散步。'],
  [/^by \+ 名詞/, 'The window was broken by the strong wind.', '窗戶被強風吹破了。']
];

function contextExample(p, z) {
  const first = p.split(/\s/)[0].toLowerCase();
  if (/\+ 原形動詞$/.test(p) && /助動詞/.test(z) && MODAL_EX[first]) return MODAL_EX[first];
  if (/\+ 原形動詞$/.test(p) && /否定句或疑問句/.test(z) && DO_EX[first]) return DO_EX[first];
  if (/\+ 受詞 \+ 原形動詞/.test(p)) return CAUSE_EX[CAUSE_BASE[first] || first] || CAUSE_EX.make;
  const s = p + '：' + z;
  for (const [re, en, zh] of CONTEXT_EX) if (re.test(s)) return [en, zh];
  return null;
}

// 依序找例句：老師的句型表 → 已存的（AI）例句 → 本句用法範例 → WordNet 例句
export async function exampleFor(item, entry) {
  if (item.ex) return { ex: item.ex, exZh: item.exZh || '', src: item.exSrc || 'saved' };
  const table = await loadGrammar();
  for (const k of [item.lemma, item.surface]) {
    const hit = (table.get(k) || []).find((g) => g.p === item.p && g.ex);
    if (hit) return { ex: hit.ex, exZh: hit.exZh, src: 'table' };
  }
  if (item.src === 'context') {
    const c = contextExample(item.p, item.z || '');
    if (c) return { ex: c[0], exZh: c[1], src: 'template' };
  }
  if (item.src === 'wordnet' && entry?.ge?.length) {
    const i = Math.max(0, (entry.g || []).indexOf(item.p));
    return { ex: entry.ge[Math.min(i, entry.ge.length - 1)], exZh: '', src: 'wordnet' };
  }
  return null;
}
