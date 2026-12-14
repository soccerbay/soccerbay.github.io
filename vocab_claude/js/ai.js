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
  "patterns": [ {"pattern": "高中課本常見寫法的句型，例如 intend + to V", "note": "中文說明"} ],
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
    patterns: (data.patterns || []).filter((p) => p && p.pattern).slice(0, 3).map((p) => ({ p: String(p.pattern), z: String(p.note || '') })),
    example: data.example && data.example.en ? { en: String(data.example.en), zh: String(data.example.zh || '') } : null
  };
}
