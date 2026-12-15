// 產生 PDF 講義（pdfmake，在瀏覽器內產生，內容與 Word 講義相同）
// 中文字型用思源黑體（Noto Sans CJK TC）子集，英文與音標用 DejaVu，見 tools/build_pdf_fonts.py
import { loadScript } from './util.js';

const VENDOR = new URL('../vendor/', import.meta.url).href;
const FONT = VENDOR + 'fonts/';
let ready = null;

function loadPdfLib() {
  if (!ready) {
    ready = (async () => {
      await loadScript(VENDOR + 'pdfmake.min.js');
      const cjk = FONT + 'NotoSansTC-sub.otf';
      window.pdfMake.addFonts({
        Noto: { normal: cjk, bold: cjk, italics: cjk, bolditalics: cjk },
        Serif: { normal: FONT + 'DejaVuSerif-sub.ttf', bold: FONT + 'DejaVuSerif-Bold-sub.ttf', italics: FONT + 'DejaVuSerif-Italic-sub.ttf', bolditalics: FONT + 'DejaVuSerif-Bold-sub.ttf' },
        Sans: { normal: FONT + 'DejaVuSans-sub.ttf', bold: FONT + 'DejaVuSans-Bold-sub.ttf', italics: FONT + 'DejaVuSans-sub.ttf', bolditalics: FONT + 'DejaVuSans-Bold-sub.ttf' }
      });
      return window.pdfMake;
    })().catch((e) => { ready = null; throw e; });
  }
  return ready;
}

const INK = '#1D2B4F', MUTED = '#6E7890', RULE = '#C9D1DE', HEAD_FILL = '#E3EAFB', PEN = '#2850C8', HL = '#F3EE5C';
const isLatin = (t) => !/[⺀-￿]/.test(t);
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 英文句子：目標字加粗＋螢光底
function sentenceRuns(text, targets, base = {}) {
  const words = [...new Set(targets.filter(Boolean))].sort((a, b) => b.length - a.length);
  const style = { font: 'Serif', ...base };
  if (!words.length) return [{ text, ...style }];
  const re = new RegExp(`\\b(${words.map(escRe).join('|')})\\b`, 'gi');
  const runs = [];
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) runs.push({ text: text.slice(last, m.index), ...style });
    runs.push({ text: m[0], ...style, bold: true, background: HL });
    last = m.index + m[0].length;
  }
  if (last < text.length) runs.push({ text: text.slice(last), ...style });
  return runs;
}

// 中英混排的一般文字：全英文用 Serif，有中文用 Noto
const mixed = (text, extra = {}) => ({ text, font: isLatin(text) ? 'Serif' : 'Noto', ...extra });

export async function buildPdf(doc, { fullText = false, stats = null } = {}) {
  const pdfMake = await loadPdfLib();
  const words = doc.saved?.words || [];
  const grammar = doc.saved?.grammar || [];
  const content = [];

  content.push(mixed(doc.title || '英文閱讀講義', { fontSize: 18, color: INK, margin: [0, 0, 0, 4] }));
  const meta = [doc.sourceLabel, doc.url, new Date().toLocaleDateString('zh-TW')].filter(Boolean).join('　');
  content.push({ text: meta, fontSize: 8.5, color: MUTED });
  if (stats?.total) {
    const pc = (n) => Math.round((n / stats.total) * 100);
    const c = stats.counts;
    content.push({ text: `單字難度（不重複實詞 ${stats.total} 個，依大考中心《高中英文參考詞彙表》）：Level 1–2 ${pc(c[1] + c[2])}%、Level 3–4 ${pc(c[3] + c[4])}%、Level 5–6 ${pc(c[5] + c[6])}%、表外 ${pc(c.out)}%`, fontSize: 8.5, color: MUTED });
  }
  content.push({ canvas: [{ type: 'line', x1: 0, y1: 4, x2: 515, y2: 4, lineWidth: 0.6, lineColor: RULE }], margin: [0, 2, 0, 8] });

  // 一、單字
  content.push({ text: `一、單字（${words.length} 個）`, style: 'h1' });
  if (words.length) {
    const head = ['單字', '中文釋義', '詞形變化與字族', '例句'].map((t) => ({ text: t, color: INK, fillColor: HEAD_FILL, fontSize: 9.5 }));
    const body = [head];
    for (const w of words) {
      const c1 = [{ text: w.lemma, font: 'Serif', bold: true, fontSize: 12, color: INK }];
      if (w.phon) c1.push({ text: `/${w.phon}/`, font: 'Sans', fontSize: 8, color: MUTED });
      if (w.posLabel) c1.push({ text: w.posLabel, font: 'Serif', italics: true, fontSize: 8.5, color: MUTED });
      if (w.level) c1.push({ text: w.level, fontSize: 8.5, color: PEN });
      if (w.surface && w.surface !== w.lemma) c1.push({ text: `文中：${w.surface}`, fontSize: 8.5, color: MUTED });
      const c2 = (w.trans || []).slice(0, 3).map((t) => ({ text: t, fontSize: 9.5 }));
      if (w.ownNote) c2.push({ text: w.ownNote, fontSize: 8.5, color: MUTED });
      const c3 = [...(w.forms || []), ...(w.family || [])].map(([label, value]) => ({
        text: [{ text: label + '　', fontSize: 8.5, color: MUTED }, { text: value, fontSize: 9.5 }], margin: [0, 0, 0, 2]
      }));
      const targets = [w.surface, w.lemma, ...(w.formsList || [])];
      const c4 = w.sentText
        ? [{ text: [{ text: `第 ${w.sentence} 句　`, fontSize: 8, color: MUTED }, ...sentenceRuns(w.sentText, targets, { fontSize: 9.5 })] }]
        : w.ex
          ? [{ text: [{ text: '新例句　', fontSize: 8, color: MUTED }, ...sentenceRuns(w.ex, targets, { fontSize: 9.5 })] },
            ...(w.exZh ? [{ text: w.exZh, fontSize: 8.5, color: MUTED, margin: [0, 2, 0, 0] }] : [])]
          : [{ text: '' }];
      body.push([{ stack: c1 }, { stack: c2 }, { stack: c3.length ? c3 : [{ text: '' }] }, { stack: c4 }]);
    }
    content.push({
      table: { headerRows: 1, dontBreakRows: true, widths: [92, 118, 158, '*'], body },
      layout: {
        hLineWidth: () => 0.5, vLineWidth: () => 0.5, hLineColor: () => RULE, vLineColor: () => RULE,
        paddingLeft: () => 5, paddingRight: () => 5, paddingTop: () => 4, paddingBottom: () => 4
      }
    });
  } else {
    content.push({ text: '（沒有勾選單字）', color: MUTED });
  }

  // 二、文法
  content.push({ text: `二、文法（${grammar.length} 項）`, style: 'h1' });
  if (grammar.length) {
    content.push({
      ol: grammar.map((g) => ({
        stack: [
          { text: [mixed(g.p, { color: INK, fontSize: 10.5 }), ...(g.z ? [{ text: '　' + g.z, fontSize: 9.5, color: '#333333' }] : [])] },
          g.ex
            ? { text: [{ text: '例　', fontSize: 8.5, color: MUTED }, ...sentenceRuns(g.ex, g.forms || [g.lemma, g.surface], { fontSize: 10 }), ...(g.exZh ? [{ text: '　' + g.exZh, fontSize: 9, color: MUTED }] : [])], margin: [0, 2, 0, 0] }
            : { text: '' }
        ],
        margin: [0, 0, 0, 7]
      })),
      markerColor: MUTED
    });
  } else {
    content.push({ text: '（沒有勾選文法）', color: MUTED });
  }

  // 三、全文
  if (fullText && doc.sentences?.length) {
    content.push({ text: '三、全文', style: 'h1', pageBreak: 'before' });
    const targets = words.flatMap((w) => [w.surface, w.lemma, ...(w.formsList || [])]);
    for (const s of doc.sentences) {
      content.push({
        columns: [
          { width: 26, text: String(s.i), fontSize: 8, color: MUTED, margin: [0, 2, 0, 0] },
          { width: '*', text: [...(s.listStart && (s.list === '•' || s.list === '◦') ? [{ text: s.list + ' ', font: 'Noto', fontSize: 10.5 }] : []), ...sentenceRuns(s.text, targets, { fontSize: 10.5, bold: !!s.heading })], margin: [s.list === '◦' ? 14 : s.list === '•' ? 4 : 0, 0, 0, 0] }
        ],
        margin: [0, 0, 0, 5]
      });
    }
  }

  const dd = {
    pageSize: 'A4',
    pageMargins: [40, 40, 40, 44],
    info: { title: doc.title || '英文閱讀講義', creator: '讀英文．存單字' },
    defaultStyle: { font: 'Noto', fontSize: 10, lineHeight: 1.2, color: '#222222' },
    styles: { h1: { fontSize: 13, color: INK, margin: [0, 12, 0, 6] } },
    footer: (page, pages) => ({ text: `${page} / ${pages}`, alignment: 'center', fontSize: 8, color: MUTED, margin: [0, 12, 0, 0] }),
    content
  };
  return pdfMake.createPdf(dd).getBlob();
}
