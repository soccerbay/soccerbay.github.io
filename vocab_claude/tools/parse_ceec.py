#!/usr/bin/env python3
"""
從大考中心《高中英文參考詞彙表》（111 學年度起適用）PDF 抽出詞彙、詞類與級別。

用法：pip install pdfplumber
      python tools/parse_ceec.py 高中英文參考詞彙表.pdf
輸出：tools/ceec_list.tsv（headword、展開後的單字、詞類、級別）

PDF 的「依字母排序」區每個詞條後面有詞類與級別（例：broadcast v./n. 3），
本程式依座標把三欄拆開，處理換行的詞條，再和「依級別排序」區交叉核對。
"""
import collections, os, re, sys
from collections import defaultdict
import pdfplumber

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ENTRY_RE = re.compile(r"^(?P<head>.+?)\s+(?P<pos>(?:\(?[a-z]+\.\)?)(?:\s*/\s*\(?[a-z]+\.\)?)*)\s+(?P<lv>[1-6])$")
POS_ONLY_RE = re.compile(r"^(?P<head>.+?)\s+(?P<pos>(?:\(?[a-z]+\.\)?)(?:\s*/\s*\(?[a-z]+\.\)?)*)$")


def column_lines(page, top_min=50, footer=800):
    # 頁首（依字母排序、字母）與頁尾頁碼不算
    words = [w for w in page.extract_words(x_tolerance=1.5, y_tolerance=2)
             if w["top"] > top_min and not (w["top"] > footer and w["text"].isdigit())]
    starts = collections.Counter(round(w["x0"]) for w in words)
    cols = []
    for x, n in starts.most_common():      # 每欄開頭的 x 座標出現最多次；欄距至少 100pt
        if n < 5 or len(cols) == 3:
            break
        if all(abs(x - c) > 100 for c in cols):
            cols.append(x)
    cols.sort()
    out = []
    for ci, cx in enumerate(cols):
        nx = cols[ci + 1] if ci + 1 < len(cols) else 10**9
        cw = sorted([w for w in words if cx - 3 <= w["x0"] < nx - 3], key=lambda w: (round(w["top"]), w["x0"]))
        lines = []
        for w in cw:
            if lines and abs(lines[-1]["top"] - w["top"]) < 3:
                lines[-1]["words"].append(w)
            else:
                lines.append({"top": w["top"], "x0": w["x0"], "words": [w]})
        for ln in lines:
            ln["text"] = " ".join(w["text"] for w in sorted(ln["words"], key=lambda w: w["x0"]))
            ln["cont"] = ln["x0"] > cx + 4
        out.append(lines)
    return out


def entries_from_pages(pages, with_level=True):
    entries = []
    for page in pages:
        for lines in column_lines(page):
            cur = None
            for ln in lines:
                t = ln["text"].strip()
                if t in ("依字母排序", "依級別排序") or re.fullmatch(r"[A-Z]", t) or re.fullmatch(r"第.級", t) or re.fullmatch(r"\d+", t) and not ln["cont"]:
                    continue
                if ln["cont"] and cur is not None:
                    cur += " " + t
                else:
                    if cur is not None:
                        entries.append(cur)
                    cur = t
            if cur is not None:
                entries.append(cur)
    return entries


def expand(head, pos):
    """accomplish(ment) v./(n.) → [(accomplish, v.), (accomplishment, n.)]；a/an → a, an"""
    pos_parts = [p.strip() for p in pos.split("/")]
    main_pos = "/".join(p for p in pos_parts if not p.startswith("(")) or pos
    paren_pos = "/".join(p.strip("()") for p in pos_parts if p.startswith("("))
    out = []
    m = re.fullmatch(r"(\w+) \((.+)\)", head)        # he (him, his, himself)
    if m:
        return [(w.strip(), main_pos) for w in [m.group(1)] + m.group(2).split(",")]
    for alt in head.split("/"):
        alt = re.sub(r"(\w{3,}) (\w{1,2})$", r"\1\2", alt.strip())   # 換行切開的字：sportswoma n
        m = re.fullmatch(r"(.+?)\s*\((\w+)\)(\w*)", alt)
        if m:
            base, suf, tail = m.group(1), m.group(2), m.group(3)
            out.append((base + tail, main_pos))
            if suf == "s":            # chopstick(s)：通常用複數
                out.append((base + "s" + tail, main_pos))
            elif suf[:3] == base[:3]:   # argue(argument)：括號內是完整的字
                out.append((suf, paren_pos or main_pos))
            else:                       # accomplish(ment)
                out.append((base + suf + tail, paren_pos or main_pos))
        else:
            out.append((alt, main_pos))
    return out


def main(pdf_path):
    pdf = pdfplumber.open(pdf_path)
    texts = [p.extract_text() or "" for p in pdf.pages]
    alpha_start = next(i for i, t in enumerate(texts) if re.search(r"\ba/an art\. 1\b", t))
    appendix = next(i for i, t in enumerate(texts) if "Cardinal Numbers" in t)
    level_start = next(i for i, t in enumerate(texts) if "第一級" in t and "依級別排序" in t and re.search(r"\bant n\.", t))
    raw = entries_from_pages(pdf.pages[alpha_start:appendix])
    rows, bad = [], []
    for e in raw:
        e = re.sub(r"\s+", " ", e).replace(" /", "/").replace("/ ", "/")
        e = re.sub(r"/n (\d)$", r"/n. \1", e)  # PDF 原文少一個點：calm v./adj./n 2
        m = ENTRY_RE.match(e)
        if not m:
            bad.append(e)
            continue
        head, pos, lv = m.group("head"), m.group("pos").replace(" ", ""), int(m.group("lv"))
        for word, p in expand(head, pos):
            rows.append((head, word, p, lv))
    # 交叉核對：依級別排序區（欄位中出現「第X級」時切換級別）
    level_words = {}
    cur_lv = 0
    num = {"一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6}
    for i in range(level_start, alpha_start):
        for lines in column_lines(pdf.pages[i]):
            entry = None
            for ln in lines + [None]:
                t = ln["text"].strip() if ln else ""
                if ln and ln["cont"] and entry is not None:
                    entry += " " + t
                    continue
                if entry:
                    e = re.sub(r"\s+", " ", entry).replace(" /", "/").replace("/ ", "/")
                    m = POS_ONLY_RE.match(e)
                    if m and cur_lv:
                        level_words[m.group("head")] = cur_lv
                entry = None
                if not ln:
                    break
                mm = re.fullmatch(r"第(.)級(.*)", t)
                if mm:
                    cur_lv = num.get(mm.group(1), cur_lv)
                    entry = mm.group(2).strip() or None
                elif t not in ("依級別排序",) and not re.fullmatch(r"\d+", t):
                    entry = t
    heads = {}
    for head, word, p, lv in rows:
        heads[head] = lv
    mismatch = [(h, lv, level_words.get(h)) for h, lv in heads.items() if h in level_words and level_words[h] != lv]
    missing_in_level = [h for h in heads if h not in level_words]
    missing_in_alpha = [h for h in level_words if h not in heads]
    per_level = collections.Counter(heads.values())
    print("詞條（headword）:", len(heads), "展開後單字:", len(rows))
    print("各級詞條數:", dict(sorted(per_level.items())))
    print("無法解析:", len(bad), bad[:15])
    print("兩區級別不一致:", len(mismatch), mismatch[:10])
    print("只在字母區:", len(missing_in_level), missing_in_level[:15])
    print("只在級別區:", len(missing_in_alpha), missing_in_alpha[:15])
    out = os.path.join(ROOT, "tools", "ceec_list.tsv")
    with open(out, "w", encoding="utf-8") as f:
        f.write("# 大考中心《高中英文參考詞彙表》（111 學年度起適用）。著作權屬財團法人大學入學考試中心基金會所有，僅供非營利目的使用。\n")
        f.write("headword\tword\tpos\tlevel\n")
        for r in rows:
            f.write("\t".join(map(str, r)) + "\n")
    print("寫入", out)

    # 附錄：數字、星期、月份、季節、國家、洲名、海洋、宗教（只收單一單字，縮寫不收）
    cats = {"Cardinal Numbers": "基數", "Ordinal Numbers": "序數", "Days of the Week": "星期", "Months": "月份",
            "Seasons": "季節", "Countries and Areas": "國家與地區", "Continents": "洲名",
            "The Principal Oceans of the World": "海洋", "Religions": "宗教"}
    cur, buf = None, defaultdict(str)
    for line in texts[appendix].splitlines():
        line = line.strip()
        if line in cats or line == "Parts of Speech":
            cur = cats.get(line)
            continue
        if cur and line != "附錄":
            buf[cur] += (" " if buf[cur] and not buf[cur].endswith("-") else "") + line
    app = []
    for cur, text in buf.items():
        for item in re.split(r",\s*", text):
            for part in item.split("/"):
                part = re.sub(r"^\(the\)\s*", "", part.strip()).strip()
                if not part or part.endswith(".") or part == "etc":
                    continue
                if re.fullmatch(r"[A-Za-z][A-Za-z\-]*", part):   # 只收單一單字（United Kingdom 之類略過）
                    app.append((cur, part))
    out2 = os.path.join(ROOT, "tools", "ceec_appendix.tsv")
    with open(out2, "w", encoding="utf-8") as f:
        f.write("category\tword\n")
        for c, w in dict.fromkeys(app):
            f.write(f"{c}\t{w}\n")
    print("附錄單字:", len(set(app)), "寫入", out2)


if __name__ == "__main__":
    main(sys.argv[1])
