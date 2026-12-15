// AI 解析（選用）：依照句子說明單字的意思與文法
import { gemini, parseJsonLoose } from './net.js';

export async function explainWord({ surface, lemma, sentence }) {
  const prompt = `你是台灣高中英文老師。學生在下面這個英文句子裡點了單字「${surface}」（原形 ${lemma}）。
句子：${sentence}

請用台灣繁體中文回答，只回傳 JSON：
{
  "meaning": "這個字在本句的意思（10 字以內）",
  "pos": "在本句的詞性，例如 v.、n.、adj.、adv.",
  "explain": "用 1～2 句話說明它在本句的文法角色（例如被動語態、不定詞、主詞補語），高中生看得懂",
  "patterns": [ {"pattern": "高中課本常見寫法的句型，例如 intend + to V", "note": "中文說明", "example": "用這個字、而且正好是這個句型的新例句", "example_zh": "例句中譯"} ],
  "example": {"en": "一個簡單的新例句", "zh": "中文翻譯"}
}
patterns 最多 3 個，第一個放本句用到的句型。不要加任何其他文字。`;
  const text = await gemini({
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: { temperature: 0.2, responseMimeType: 'application/json' }
  }, { timeout: 60000 });
  const data = parseJsonLoose(text);
  return {
    meaning: String(data.meaning || ''),
    pos: String(data.pos || ''),
    explain: String(data.explain || ''),
    patterns: (data.patterns || []).filter((p) => p && p.pattern).slice(0, 3).map((p) => ({ p: String(p.pattern), z: String(p.note || ''), ex: String(p.example || ''), exZh: String(p.example_zh || '') })),
    example: data.example && data.example.en ? { en: String(data.example.en), zh: String(data.example.zh || '') } : null
  };
}

// 為某個句型產生一個新例句（句型表與範例都沒有時才用）
export async function exampleSentence({ lemma, pattern, note }) {
  const prompt = `你是台灣高中英文老師。請用單字「${lemma}」寫一個正好符合句型「${pattern}」${note ? `（${note}）` : ''}的英文例句，句子要簡單、高中生看得懂，長度 6～14 個字。
只回傳 JSON：{"en": "英文例句", "zh": "台灣繁體中文翻譯"}`;
  const text = await gemini({
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: { temperature: 0.4, responseMimeType: 'application/json' }
  }, { timeout: 45000 });
  const d = parseJsonLoose(text);
  return d && d.en ? { ex: String(d.en), exZh: String(d.zh || '') } : null;
}

// 為不在原文裡的單字（例如字族衍生字）造新例句，一次可以送多個字
export async function exampleSentencesForWords(items) {
  const list = items.map((it, i) => `${i + 1}. ${it.lemma}（${it.pos || '詞性不限'}${it.meaning ? '，意思：' + it.meaning : ''}）`).join('\n');
  const prompt = `你是台灣高中英文老師。請為下面每個單字各寫一個新的英文例句：用這個字、用括號裡的詞性與意思，句子簡單自然、高中生看得懂，長度 8～15 個字，並附台灣繁體中文翻譯。
${list}

只回傳 JSON 陣列，順序與上面相同，長度必須是 ${items.length}：[{"en": "英文例句", "zh": "中文翻譯"}]`;
  const out = parseJsonLoose(await gemini({
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: { temperature: 0.5, responseMimeType: 'application/json' }
  }, { timeout: 60000 }));
  const arr = Array.isArray(out) ? out : out.examples || [];
  return items.map((_, i) => (arr[i] && arr[i].en ? { ex: String(arr[i].en), exZh: String(arr[i].zh || '') } : null));
}
