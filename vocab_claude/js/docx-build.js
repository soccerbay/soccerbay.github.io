// 產生 Word 講義（docx.js，在瀏覽器內產生，不經網路）
import { loadScript } from './util.js';

const VENDOR = new URL('../vendor/', import.meta.url).href;
let libs = null;

// docx 與 docx-preview 兩個函式庫都會用 window.docx 這個名字，所以依序載入並各自保存
export function loadDocxLibs() {
  if (!libs) {
    libs = (async () => {
      await loadScript(VENDOR + 'docx.iife.js');
      window.DOCXLIB = window.docx;
      await loadScript(VENDOR + 'jszip.min.js');
      await loadScript(VENDOR + 'docx-preview.min.js');
      window.DOCXPREVIEW = window.docx;
      window.docx = window.DOCXLIB;
      return { D: window.DOCXLIB, P: window.DOCXPREVIEW };
    })().catch((e) => { libs = null; throw e; });
  }
  return libs;
}

const FONT = { ascii: 'Calibri', hAnsi: 'Calibri', eastAsia: 'Microsoft JhengHei', cs: 'Calibri' };
const PHON_FONT = { ascii: 'Segoe UI', hAnsi: 'Segoe UI', eastAsia: 'Microsoft JhengHei', cs: 'Segoe UI' };
const INK = '1D2B4F', MUTED = '6E7890', RULE = 'C9D1DE', HEAD_FILL = 'E3EAFB';
const PAGE_W = 11906, MARGIN = 1000, CONTENT_W = PAGE_W - MARGIN * 2; // A4
const COLS = [1800, 2300, 3206, 2600];

function escRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// 把句子拆成 TextRun，目標字加粗＋螢光底
function sentenceRuns(D, text, targets, base = {}) {
  const words = [...new Set(targets.filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!words.length) return [new D.TextRun({ text, ...base })];
  const re = new RegExp(`\\b(${words.map(escRe).join('|')})\\b`, 'gi');
  const runs = [];
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) runs.push(new D.TextRun({ text: text.slice(last, m.index), ...base }));
    runs.push(new D.TextRun({ text: m[0], bold: true, highlight: 'yellow', ...base }));
    last = m.index + m[0].length;
  }
  if (last < text.length) runs.push(new D.TextRun({ text: text.slice(last), ...base }));
  return runs;
}

const p = (D, children, opts = {}) => new D.Paragraph({ children, spacing: { before: 0, after: 40, line: 276 }, ...opts });

function cell(D, width, paragraphs, header = false) {
  return new D.TableCell({
    width: { size: width, type: D.WidthType.DXA },
    margins: { top: 80, bottom: 80, left: 100, right: 100 },
    shading: header ? { type: D.ShadingType.CLEAR, color: 'auto', fill: HEAD_FILL } : undefined,
    children: paragraphs.length ? paragraphs : [p(D, [])]
  });
}

export async function buildDocx(doc, { fullText = false, stats = null } = {}) {
  const { D } = await loadDocxLibs();
  const words = doc.saved?.words || [];
  const grammar = doc.saved?.grammar || [];
  const children = [];

  children.push(new D.Paragraph({ heading: D.HeadingLevel.TITLE, children: [new D.TextRun(doc.title || '英文閱讀講義')] }));
  const metaBits = [doc.sourceLabel, doc.url, new Date().toLocaleDateString('zh-TW')].filter(Boolean);
  const metaRuns = [new D.TextRun({ text: metaBits.join('　'), color: MUTED, size: 18 })];
  if (stats?.total) {
    const pc = (n) => Math.round((n / stats.total) * 100);
    const c = stats.counts;
    metaRuns.push(new D.TextRun({ text: `單字難度（不重複實詞 ${stats.total} 個，依大考中心《高中英文參考詞彙表》）：Level 1–2 ${pc(c[1] + c[2])}%、Level 3–4 ${pc(c[3] + c[4])}%、Level 5–6 ${pc(c[5] + c[6])}%、表外 ${pc(c.out)}%`, color: MUTED, size: 18, break: 1 }));
  }
  children.push(p(D, metaRuns, {
    spacing: { after: 240 },
    border: { bottom: { style: D.BorderStyle.SINGLE, size: 6, color: RULE, space: 6 } }
  }));

  // 一、單字
  children.push(new D.Paragraph({ heading: D.HeadingLevel.HEADING_1, children: [new D.TextRun(`一、單字（${words.length} 個）`)] }));
  if (words.length) {
    const head = new D.TableRow({
      tableHeader: true,
      children: ['單字', '中文釋義', '詞形變化與字族', '例句'].map((h, i) => cell(D, COLS[i], [p(D, [new D.TextRun({ text: h, bold: true, color: INK })])], true))
    });
    const rows = words.map((w) => {
      const c1 = [p(D, [new D.TextRun({ text: w.lemma, bold: true, size: 26, color: INK })])];
      if (w.phon) c1.push(p(D, [new D.TextRun({ text: `/${w.phon}/`, font: PHON_FONT, size: 18, color: MUTED })]));
      if (w.posLabel) c1.push(p(D, [new D.TextRun({ text: w.posLabel, italics: true, size: 18, color: MUTED })]));
      if (w.level) c1.push(p(D, [new D.TextRun({ text: w.level, bold: true, size: 18, color: '2850C8' })]));
      if (w.surface && w.surface !== w.lemma) c1.push(p(D, [new D.TextRun({ text: `文中：${w.surface}`, size: 18, color: MUTED })]));
      const c2 = (w.trans || []).slice(0, 3).map((t) => p(D, [new D.TextRun({ text: t, size: 20 })]));
      if (w.ownNote) c2.push(p(D, [new D.TextRun({ text: w.ownNote, size: 18, color: MUTED })]));
      const c3 = [];
      for (const [label, value] of w.forms || []) {
        c3.push(p(D, [new D.TextRun({ text: label + '　', size: 18, color: MUTED }), new D.TextRun({ text: value, size: 20 })]));
      }
      for (const [label, value] of w.family || []) {
        c3.push(p(D, [new D.TextRun({ text: label + '　', size: 18, color: MUTED }), new D.TextRun({ text: value, size: 20 })]));
      }
      const targets = [w.surface, w.lemma, ...(w.formsList || [])];
      const c4 = w.sentText
        ? [p(D, [new D.TextRun({ text: `第 ${w.sentence} 句　`, size: 16, color: MUTED }), ...sentenceRuns(D, w.sentText, targets, { size: 20 })])]
        : w.ex
          ? [p(D, [new D.TextRun({ text: '新例句　', size: 16, color: MUTED }), ...sentenceRuns(D, w.ex, targets, { size: 20 })]),
            ...(w.exZh ? [p(D, [new D.TextRun({ text: w.exZh, size: 18, color: MUTED })])] : [])]
          : [];
      return new D.TableRow({ cantSplit: true, children: [cell(D, COLS[0], c1), cell(D, COLS[1], c2), cell(D, COLS[2], c3), cell(D, COLS[3], c4)] });
    });
    const border = { style: D.BorderStyle.SINGLE, size: 4, color: RULE };
    children.push(new D.Table({
      width: { size: CONTENT_W, type: D.WidthType.DXA },
      columnWidths: COLS,
      borders: { top: border, bottom: border, left: border, right: border, insideHorizontal: border, insideVertical: border },
      rows: [head, ...rows]
    }));
  } else {
    children.push(p(D, [new D.TextRun({ text: '（沒有勾選單字）', color: MUTED })]));
  }

  // 二、文法
  children.push(new D.Paragraph({ heading: D.HeadingLevel.HEADING_1, children: [new D.TextRun(`二、文法（${grammar.length} 項）`)] }));
  if (grammar.length) {
    for (const g of grammar) {
      children.push(new D.Paragraph({
        numbering: { reference: 'grammar', level: 0 },
        spacing: { before: 120, after: 40, line: 276 },
        keepNext: true,
        children: [new D.TextRun({ text: g.p, bold: true, color: INK }), ...(g.z ? [new D.TextRun({ text: '　' + g.z })] : [])]
      }));
      if (g.ex) {
        children.push(new D.Paragraph({
          indent: { left: 420 },
          spacing: { after: 80, line: 276 },
          children: [new D.TextRun({ text: '例　', size: 18, color: MUTED }), ...sentenceRuns(D, g.ex, g.forms || [g.lemma, g.surface], { size: 20 }),
            ...(g.exZh ? [new D.TextRun({ text: '　' + g.exZh, size: 18, color: MUTED })] : [])]
        }));
      }
    }
  } else {
    children.push(p(D, [new D.TextRun({ text: '（沒有勾選文法）', color: MUTED })]));
  }

  // 三、全文
  if (fullText && doc.sentences?.length) {
    children.push(new D.Paragraph({ heading: D.HeadingLevel.HEADING_1, pageBreakBefore: true, children: [new D.TextRun('三、全文')] }));
    const targets = words.flatMap((w) => [w.surface, w.lemma, ...(w.formsList || [])]);
    for (const s of doc.sentences) {
      children.push(new D.Paragraph({
        spacing: { before: 0, after: 80, line: 300 },
        indent: { left: 560, hanging: 560 },
        children: [new D.TextRun({ text: `${s.i}\t`, size: 16, color: MUTED }),
          ...(s.listStart && (s.list === '•' || s.list === '◦') ? [new D.TextRun({ text: (s.list === '◦' ? '    ' : '') + s.list + ' ', size: 22 })] : []),
          ...sentenceRuns(D, s.text, targets, { size: 22, bold: s.heading || undefined })],
        tabStops: [{ type: D.TabStopType.LEFT, position: 560 }]
      }));
    }
  }

  const document = new D.Document({
    creator: '讀英文．存單字',
    title: doc.title || '英文閱讀講義',
    styles: {
      default: { document: { run: { font: FONT, size: 22, color: '222222' } } },
      paragraphStyles: [
        { id: 'Title', name: 'Title', basedOn: 'Normal', run: { font: FONT, size: 36, bold: true, color: INK }, paragraph: { spacing: { before: 0, after: 80 }, keepNext: true } },
        { id: 'Heading1', name: 'Heading 1', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: FONT, size: 26, bold: true, color: INK }, paragraph: { spacing: { before: 280, after: 120 }, keepNext: true, outlineLevel: 0 } }
      ]
    },
    numbering: {
      config: [{ reference: 'grammar', levels: [{ level: 0, format: D.LevelFormat.DECIMAL, text: '%1.', alignment: D.AlignmentType.LEFT, style: { paragraph: { indent: { left: 420, hanging: 420 } } } }] }]
    },
    sections: [{
      properties: { page: { size: { width: PAGE_W, height: 16838 }, margin: { top: 1000, bottom: 1000, left: MARGIN, right: MARGIN } } },
      footers: {
        default: new D.Footer({ children: [new D.Paragraph({ alignment: D.AlignmentType.CENTER, children: [new D.TextRun({ children: [D.PageNumber.CURRENT], size: 16, color: MUTED })] })] })
      },
      children
    }]
  });
  return D.Packer.toBlob(document);
}

export async function renderPreview(blob, box) {
  const { P } = await loadDocxLibs();
  box.innerHTML = '';
  await P.renderAsync(blob, box, null, { className: 'docx', inWrapper: true, breakPages: true, ignoreLastRenderedPageBreak: true, experimental: false });
  fitPreview(box);
}

// 手機上把 A4 頁面縮到螢幕寬度
export function fitPreview(box) {
  const wrapper = box.querySelector('.docx-wrapper');
  const page = box.querySelector('section.docx');
  if (!wrapper || !page) return;
  wrapper.style.zoom = '';
  const scale = Math.min(1, (box.clientWidth - 16) / page.offsetWidth);
  wrapper.style.zoom = String(scale);
}
