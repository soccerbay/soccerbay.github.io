#!/usr/bin/env python3
"""
建立網站用的離線單字資料（data/dict/*.json）。

資料來源
- ECDICT（skywind3000/ECDICT，MIT）：中文釋義、音標、詞形變化（exchange）、柯林斯星級、詞頻。
- WordNet 3.x（Princeton，WordNet License）：動詞句型（verb frames）。
- word_forms（gutfeeling/word_forms，MIT）：字族（名詞／形容詞／副詞／動詞衍生字）。
- OpenCC（s2twp）：把 ECDICT 的簡體釋義轉成台灣正體用語。
- 大考中心《高中英文參考詞彙表》（111 學年度起適用）：級別 1～6、詞類、附錄。
  先用 tools/parse_ceec.py 從 PDF 產生 tools/ceec_list.tsv 與 tools/ceec_appendix.tsv。
  著作權屬財團法人大學入學考試中心基金會所有，僅供非營利目的使用。

用法
    pip install nltk word_forms opencc-python-reimplemented
    python -c "import nltk; nltk.download('wordnet')"
    curl -L -o ecdict.csv https://raw.githubusercontent.com/skywind3000/ECDICT/master/ecdict.csv
    python tools/build_dict.py ecdict.csv

輸出
    data/dict/<前兩個字母>.json  依字首分片，網頁點單字時才下載需要的那一片
    data/levels.json              大考級別索引（含變化形），閱讀畫面用來標示級別與統計難度
    data/meta.json                筆數與來源資訊
"""
from __future__ import annotations

import csv
import json
import os
import re
import sys
import unicodedata
from collections import defaultdict
from datetime import date

from opencc import OpenCC
from nltk.corpus import wordnet as wn
from word_forms.word_forms import get_word_forms

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, "data", "dict")
WORD_RE = re.compile(r"^[a-z](?:[a-z'\-]*[a-z])?$")
FREQ_LIMIT = 50000          # 收錄詞頻排名 5 萬以內（或有柯林斯星級／牛津 3000／考試標籤）的字
FAMILY_FREQ_LIMIT = 30000   # 字族成員只列較常見的字，避免 intentnesses 之類的罕用字
FAMILY_PER_POS = 5

cc = OpenCC("s2twp")
csv.field_size_limit(10**9)

POS_PREFIX = [
    (r"^(?:vt|vi|v)\.", "v"), (r"^n\.", "n"), (r"^(?:adj|a)\.", "a"), (r"^(?:adv|ad)\.", "r"),
    (r"^prep\.", "prep"), (r"^conj\.", "conj"), (r"^pron\.", "pron"), (r"^(?:interj|int)\.", "interj"),
    (r"^num\.", "num"), (r"^art\.", "art"), (r"^aux\.", "aux"), (r"^abbr\.", "abbr"), (r"^pl\.", "n"),
]

# WordNet 動詞句型代碼 → 台灣課本常見寫法（V 會換成單字本身）
FRAMES = {
    1: "V（不及物）", 2: "V（不及物）", 3: "It is V-ing（天氣）", 4: "be V-ing + 介系詞片語",
    5: "V + O + adj.／N（受詞補語）", 6: "V + adj.／N（主詞補語）", 7: "V + adj.（連綴動詞）",
    8: "V + O", 9: "V + O", 10: "V + O", 11: "V + O", 12: "V + to + 人",
    13: "V + on + N", 14: "V + O + O（雙賓語）", 15: "V + sth + to + 人", 16: "V + sth + from + 人",
    17: "V + O + with + N", 18: "V + O + of + N", 19: "V + sth + on + 人", 20: "V + O + 介系詞片語",
    21: "V + O + 介系詞片語", 22: "V + 介系詞片語", 23: "（身體部位）+ V", 24: "V + O + to V",
    25: "V + O + 原形V", 26: "V + that 子句", 27: "V + to + 人", 28: "V + to V",
    29: "V + whether + to V", 30: "V + O + into + V-ing", 31: "V + sth + with + N", 32: "V + 原形V",
    33: "V + V-ing", 34: "It + V + that 子句", 35: "V + 原形V", 36: "V + at + N", 37: "V + for + N",
    38: "V + on + 人", 39: "V + out of + 人",
}


def rank(row) -> int:
    vals = [int(row.get("frq") or 0), int(row.get("bnc") or 0)]
    vals = [v for v in vals if v > 0]
    return min(vals) if vals else 999999


def clean_phonetic(p: str) -> str:
    p = (p or "").strip().replace("ә", "ə").replace("'", "ˈ").replace(",", "ˌ").replace(".", "ˌ").replace(":", "ː")
    return p


def clean_translation(t: str) -> list[str]:
    lines = [x.strip() for x in (t or "").replace("\\n", "\n").split("\n") if x.strip()]
    main = [x for x in lines if not x.startswith("[")]
    if not main:
        main = [re.sub(r"^\[[^\]]+\]\s*", "", x) for x in lines[:1]]
    out = []
    for x in main[:4]:
        x = re.sub(r"\s+", " ", x)
        if len(x) > 70:
            cut = x[:70]
            k = max(cut.rfind("；"), cut.rfind(","), cut.rfind("，"))
            x = cut[:k] if k > 20 else cut
        out.append(cc.convert(x))
    return out


def pos_list(lines: list[str]) -> list[str]:
    res = []
    for x in lines:
        for pat, tag in POS_PREFIX:
            if re.match(pat, x):
                if tag not in res:
                    res.append(tag)
                break
    return res


def short_gloss(lines: list[str], want: str = "") -> str:
    if not lines:
        return ""
    line = lines[0]
    if want:
        for ln in lines:
            if pos_list([ln])[:1] == [want]:
                line = ln
                break
    x = re.sub(r"^(?:[a-z]+\.\s*)+", "", line).strip()
    x = re.split(r"[；;,，]", x)[0].strip()
    x = re.sub(r"[（(][^）)]*[）)]", "", x).strip() or x
    return x[:10]


def parse_exchange(ex: str) -> dict:
    d = {}
    for part in (ex or "").split("/"):
        if ":" in part:
            k, v = part.split(":", 1)
            d[k] = v
    return d


def verb_frames(word: str) -> list[str]:
    weight = defaultdict(int)
    order = []
    for syn in wn.synsets(word, pos="v"):
        for lem in syn.lemmas():
            if lem.name().lower() != word:
                continue
            w = lem.count() + 1
            for fid in lem.frame_ids():
                pat = FRAMES.get(fid)
                if not pat:
                    continue
                if pat not in weight:
                    order.append(pat)
                weight[pat] += w
    pats = sorted(order, key=lambda p: (-weight[p], order.index(p)))[:4]
    return [p.replace("V", word, 1) if p.startswith("V") else p.replace(" V ", f" {word} ") for p in pats]


def norm(w: str) -> str:
    """和網頁端 wordKey() 相同的正規化：小寫、去重音、去頭尾標點、去所有格 's"""
    w = unicodedata.normalize("NFD", w.replace("’", "'"))
    w = "".join(c for c in w if unicodedata.category(c) != "Mn").lower()
    w = re.sub(r"^[^a-z]+|[^a-z]+$", "", w)
    return re.sub(r"'s$", "", w)


def load_ceec():
    """回傳 ceec: 單字 → {lv, cp, head}、groups: 斜線同組詞、pairs: (ment) 類衍生配對、appendix: 單字 → 類別"""
    ceec, groups, pairs, appendix = {}, defaultdict(list), [], {}
    path = os.path.join(ROOT, "tools", "ceec_list.tsv")
    if not os.path.exists(path):
        print("（找不到 tools/ceec_list.tsv，略過大考詞彙表）")
        return ceec, groups, pairs, appendix
    for line in open(path, encoding="utf-8"):
        if line.startswith("#") or line.startswith("headword\t"):
            continue
        head, word, pos, lv = line.rstrip("\n").split("\t")
        k = norm(word)
        if not k:
            continue
        if k not in ceec or int(lv) < ceec[k]["lv"]:
            ceec[k] = {"lv": int(lv), "cp": pos, "head": head}
        groups[head].append(k)
    for head, ws in groups.items():
        if "(" in head and len(ws) == 2 and not head.endswith("(s)"):
            pairs.append((ws[0], ws[1]))
    ap = os.path.join(ROOT, "tools", "ceec_appendix.tsv")
    if os.path.exists(ap):
        for line in open(ap, encoding="utf-8"):
            cat, _, word = line.rstrip("\n").partition("\t")
            if cat != "category" and word:
                appendix.setdefault(norm(word), cat)
    return ceec, groups, pairs, appendix


def verb_examples(word: str, forms) -> list[str]:
    """WordNet 例句（必須包含這個動詞），給沒有老師句型的動詞當文法例句"""
    pat = re.compile(r"\b(" + "|".join(re.escape(f) for f in {word, *[f for f in forms if f]}) + r")\b", re.I)
    out = []
    for syn in wn.synsets(word, pos="v"):
        for ex in syn.examples():
            ex = ex.strip().strip('"')
            if pat.search(ex) and 4 <= len(ex.split()) <= 16 and ex not in out:
                out.append(ex[0].upper() + ex[1:] + ("" if ex[-1] in ".!?" else "."))
        if len(out) >= 2:
            break
    return out[:2]


WN_POS = {"n": "n", "v": "v", "a": "a", "s": "a", "r": "r"}


def sense_examples(word: str, forms) -> dict:
    """各詞性最常用的前兩個字義裡、含有這個字的 WordNet 例句（5～16 字），給字族衍生字當例句"""
    pat = re.compile(r"\b(" + "|".join(re.escape(f) for f in {word, *[f for f in forms if f]}) + r")\b", re.I)
    out, seen = {}, defaultdict(int)
    for syn in wn.synsets(word):
        p = WN_POS[syn.pos()]
        seen[p] += 1
        if seen[p] > 2 or p in out:
            continue
        for ex in syn.examples():
            ex = ex.strip().strip('"')
            if pat.search(ex) and 5 <= len(ex.split()) <= 16:
                out[p] = ex[0].upper() + ex[1:] + ("" if ex[-1] in ".!?" else ".")
                break
    return out


def main(csv_path: str) -> None:
    ceec, ceec_groups, ceec_pairs, appendix = load_ceec()
    wanted = set(ceec) | set(appendix)
    rows, caps, wanted_rows = {}, {}, {}
    with open(csv_path, newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            w = row["word"]
            if w == w.lower() and WORD_RE.match(w):
                rows[w] = row
            elif WORD_RE.match(w.lower()) and w.lower() not in caps:
                caps[w.lower()] = row      # ECDICT 有些常用字只收大寫開頭（Conservative、CORE、North）
            k = norm(w)
            if k in wanted and (k not in wanted_rows or (w == w.lower() and wanted_rows[k]["word"] != wanted_rows[k]["word"].lower())):
                wanted_rows[k] = row
    for w, row in caps.items():
        rows.setdefault(w, row)
    print("單字列數", len(rows), "（大寫開頭補入", sum(1 for w in caps if rows[w] is caps[w]), "）")

    known = {}
    for w, row in rows.items():
        if not row["translation"].strip():
            continue
        r = rank(row)
        if r <= FREQ_LIMIT or row["collins"] not in ("", "0") or row["oxford"] == "1" or row["tag"].strip():
            known[w] = row
    added_ceec = []
    for k in sorted(wanted):
        if k in known:
            continue
        row = wanted_rows.get(k) or rows.get(k)
        if row is not None:
            known[k] = row
            added_ceec.append(k)
    no_source = sorted(k for k in wanted if k not in known)
    print("收錄", len(known), "；為大考詞彙表補入", len(added_ceec), "；ECDICT 也沒有的", len(no_source), no_source[:20])

    # 詞形變化 → 原形
    infl: dict[str, tuple[str, str]] = {}
    infl_rank: dict[str, int] = {}
    for w, row in known.items():
        ex = parse_exchange(row["exchange"])
        if "0" in ex:
            continue  # 本身是變化形
        for k in ("p", "d", "i", "3", "s", "r", "t"):
            form = ex.get(k)
            if not form or form == w or not WORD_RE.match(form):
                continue
            r = rank(row)
            if form not in infl or r < infl_rank[form]:
                prev = infl.get(form)
                kind = k if not prev or prev[0] != w else prev[1] + k
                infl[form] = (w, kind)
                infl_rank[form] = r
            elif infl[form][0] == w and k not in infl[form][1]:
                infl[form] = (w, infl[form][1] + k)
    for w, row in rows.items():
        ex = parse_exchange(row["exchange"])
        lem = ex.get("0")
        if lem and lem in known and lem != w and w not in infl:
            infl[w] = (lem, ex.get("1", ""))
    print("變化形", len(infl))

    def is_lemma(w):
        return w in known and "0" not in parse_exchange(known[w]["exchange"])

    trans = {w: clean_translation(r["translation"]) for w, r in known.items()}

    def common(w):
        r = known.get(w)
        if not r:
            return False
        if w in ceec:
            return True
        return rank(r) <= FAMILY_FREQ_LIMIT or r["collins"] not in ("", "0") or r["oxford"] == "1" or bool(r["tag"].strip())

    # 字族
    STOP_CHARS = set("的地得之使性者化人一不有物上下中大小與和或被把為於以及其所是在了著過一種某")

    def chars(w):
        return set("".join(trans.get(w, []))) - STOP_CHARS - set("abcdefghijklmnopqrstuvwxyz.,;()（）［］[] ，；、")

    _bg_cache = {}

    def bigrams(w):
        if w not in _bg_cache:
            out = set()
            for phrase in re.split(r"[,，;；、()（）\[\]［］\s.]+", "".join(trans.get(w, []))):
                ph = "".join(c for c in phrase if "\u4e00" <= c <= "\u9fff" and c not in STOP_CHARS)
                out.update(ph[i:i + 2] for i in range(len(ph) - 1))
            _bg_cache[w] = out
        return _bg_cache[w]

    def related_meaning(a, b, weak=True):
        if bigrams(a) & bigrams(b):
            return True
        return (not weak) and len(chars(a) & chars(b)) >= 1

    NEG = ("un", "in", "im", "il", "ir", "dis", "non", "mis")

    def similar_form(w, m):
        if m[:3] == w[:3]:
            return True
        for pre in NEG:
            if m.startswith(pre) and m[len(pre):len(pre) + 3] == w[:3]:
                return True
        return False

    SUFFIXES = ["ness", "ful", "less", "ly", "ity", "ment", "ion", "tion", "ation", "ition", "ive", "ative", "al",
                "ous", "able", "ible", "er", "or", "ist", "ism", "ize", "ise", "ify", "en", "ance", "ence",
                "ant", "ent", "ic", "ical", "ship", "hood", "y", "ally", "ically", "ure", "ary", "ery"]
    WEAK = {"en", "er", "or", "y", "al", "ant", "ent", "ure", "ary", "ery", "ic", "ist", "ism"}

    def stems(w):
        out = {w}
        if w.endswith("e"):
            out.add(w[:-1])
        if w.endswith("y"):
            out.add(w[:-1] + "i")
            out.add(w[:-1])
        if len(w) >= 3 and w[-1] in "bdgmnprt" and w[-2] in "aeiou" and w[-3] not in "aeiou":
            out.add(w + w[-1])
        if w.endswith("le"):
            out.add(w[:-2])
        if w.endswith("ic"):
            out.add(w + "al")
        return out

    def suffix_candidates(w):
        res = set()
        if len(w) < 4:
            return res
        for st in stems(w):
            for suf in SUFFIXES:
                m = st + suf
                if m != w and m in known and common(m) and related_meaning(w, m, weak=suf in WEAK):
                    res.add(m)
        # 去掉字尾找字根（successful → success、happiness → happy）
        for suf in sorted(SUFFIXES, key=len, reverse=True):
            if w.endswith(suf) and len(w) - len(suf) >= 3:
                base = w[: -len(suf)]
                for b in (base, base + "e", base[:-1] + "y" if base.endswith("i") else base, base + "y"):
                    if b != w and b in known and common(b) and related_meaning(w, b, weak=suf in WEAK):
                        res.add(b)
        return res

    IRREGULAR = [
        ("succeed", "success"), ("choose", "choice"), ("die", "death"), ("die", "dead"), ("lose", "loss"),
        ("live", "life"), ("live", "alive"), ("speak", "speech"), ("think", "thought"), ("grow", "growth"),
        ("high", "height"), ("long", "length"), ("strong", "strength"), ("wide", "width"), ("deep", "depth"),
        ("true", "truth"), ("believe", "belief"), ("prove", "proof"), ("sell", "sale"), ("fly", "flight"),
        ("see", "sight"), ("weigh", "weight"), ("breathe", "breath"), ("advise", "advice"), ("bear", "birth"),
        ("describe", "description"), ("explain", "explanation"), ("pronounce", "pronunciation"),
        ("maintain", "maintenance"), ("destroy", "destruction"), ("receive", "receipt"), ("receive", "reception"),
        ("deceive", "deception"), ("perceive", "perception"), ("decide", "decision"), ("divide", "division"),
        ("permit", "permission"), ("admit", "admission"), ("omit", "omission"), ("intend", "intention"),
        ("pursue", "pursuit"), ("solve", "solution"), ("absorb", "absorption"), ("consume", "consumption"),
        ("assume", "assumption"), ("presume", "presumption"), ("resume", "resumption"), ("hot", "heat"),
        ("warm", "warmth"), ("young", "youth"), ("poor", "poverty"), ("free", "freedom"), ("wise", "wisdom"),
        ("bore", "boredom"), ("hungry", "hunger"), ("angry", "anger"), ("proud", "pride"), ("brave", "bravery"),
        ("able", "ability"), ("clear", "clarity"), ("long", "lengthen"), ("strong", "strengthen"),
        ("child", "childhood"), ("friend", "friendship"), ("fail", "failure"), ("please", "pleasure"),
        ("press", "pressure"), ("depart", "departure"), ("arrive", "arrival"), ("survive", "survival"),
        ("refuse", "refusal"), ("approve", "approval"), ("propose", "proposal"), ("deny", "denial"),
        ("marry", "marriage"), ("carry", "carriage"), ("pass", "passage"), ("know", "knowledge"),
        ("compare", "comparison"), ("repeat", "repetition"), ("compete", "competition"), ("define", "definition"),
        ("add", "addition"), ("oppose", "opposition"), ("pose", "position"), ("expose", "exposure"),
        ("succeed", "successful"), ("succeed", "successfully"), ("economy", "economic"),
    ]

    # WordNet 衍生關係圖（雙向），兩步以內視為同字族
    wn_rel = defaultdict(set)
    for syn in wn.all_synsets():
        for lem in syn.lemmas():
            a = lem.name().lower()
            for d in lem.derivationally_related_forms() + lem.pertainyms():
                b = d.name().lower()
                if a != b:
                    wn_rel[a].add(b)
                    wn_rel[b].add(a)

    def wn_near(w, m):
        one = wn_rel.get(w, set())
        if m in one:
            return True
        return any(m in wn_rel.get(x, ()) for x in one)

    fam: dict[str, dict[str, set]] = {}
    lemmas = [w for w in known if is_lemma(w)]
    print("原形", len(lemmas))

    def own_pos(m):
        return pos_list(trans.get(m, []))

    def add_member(d, w, m, bucket=None, strict=True):
        if m == w or not WORD_RE.match(m) or not common(m) or not similar_form(w, m):
            return
        if strict and not related_meaning(w, m):
            return
        op = own_pos(m)
        if m in infl:
            base, kind = infl[m]
            if not (kind and set(kind) <= set("pdi") and op[:1] and op[0] in ("a", "n")):
                return
            bucket = "a" if "a" in op else op[0]  # -ed／-ing 形容詞歸到形容詞
        if bucket is None or (op and bucket not in op and bucket in ("n", "v", "a", "r") and m not in infl and
                              not (bucket == "a" and "a" in op)):
            if not op or op[0] not in ("n", "v", "a", "r"):
                return
            bucket = op[0] if bucket is None or bucket not in op else bucket
        d[bucket].add(m)

    for i, w in enumerate(lemmas):
        if i % 10000 == 0:
            print("  字族", i)
        d = defaultdict(set)
        try:
            forms = get_word_forms(w)
        except Exception:
            forms = {}
        for b, members in forms.items():
            for m in members:
                m = m.lower()
                add_member(d, w, m, b, strict=not wn_near(w, m))
        for m in suffix_candidates(w):
            add_member(d, w, m, strict=False)
        fam[w] = d
    # 第二層：把成員的字尾衍生字也補進來（beauty → beautiful → beautifully）
    for w in lemmas:
        d = fam[w]
        first = set().union(*d.values()) if d else set()
        for m in list(first):
            for m2 in suffix_candidates(m):
                if m2 != w and m2 not in first and similar_form(w, m2):
                    add_member(d, w, m2, strict=False)
    # 不規則字族
    for a, b in IRREGULAR:
        if a in fam and b in known:
            add_member(fam[a], a, b, strict=False)
        if b in fam and a in known:
            add_member(fam[b], b, a, strict=False)
    # 大考詞彙表的 (ment)、(ism) 配對：accomplish(ment) → accomplish ↔ accomplishment
    for a, b in ceec_pairs:
        if a in fam and b in known:
            add_member(fam[a], a, b, strict=False)
        if b in fam and a in known:
            add_member(fam[b], b, a, strict=False)
    # 反向補連結（A 的字族有 B，就把 A 也補進 B 的字族）
    additions = []
    for w, d in fam.items():
        for members in d.values():
            for m in members:
                if m in fam:
                    already = set().union(*fam[m].values()) if fam[m] else set()
                    if w not in already:
                        additions.append((m, w))
    for m, w in additions:
        add_member(fam[m], m, w)

    # 輸出
    shards: dict[str, dict] = defaultdict(dict)

    def shard_key(w):
        k = re.sub(r"[^a-z]", "_", w[:2])
        return k if len(k) == 2 else k + "_"

    n_entries = 0
    wordex = {}
    for w, row in known.items():
        e = {}
        ph = clean_phonetic(row["phonetic"])
        if ph:
            e["p"] = ph
        e["t"] = trans[w]
        ps = pos_list(e["t"])
        if ps:
            e["pos"] = ps
        if row["collins"] not in ("", "0"):
            e["c"] = int(row["collins"])
        if row["oxford"] == "1":
            e["o"] = 1
        r = rank(row)
        if r < 999999:
            e["q"] = r
        if w in infl and "0" in parse_exchange(row["exchange"]):
            e["l"], e["k"] = infl[w]
        else:
            ex = parse_exchange(row["exchange"])
            x = {k: ex[k] for k in ("p", "d", "i", "3", "s", "r", "t") if ex.get(k) and ex[k] != w}
            if x:
                e["x"] = x
            if w in fam:
                f = {}
                for b in ("n", "v", "a", "r"):
                    members = sorted(fam[w].get(b, ()), key=lambda m: rank(known[m]))[:FAMILY_PER_POS]
                    if members:
                        f[b] = [[m, short_gloss(trans.get(m, []), b)] + ([ceec[m]["lv"]] if m in ceec else []) for m in members]
                if f:
                    e["f"] = f
            if "v" in ps or "v" in (fam.get(w) or {}):
                g = verb_frames(w)
                if g:
                    e["g"] = g
                    ge = verb_examples(w, [x.get(k) for k in ("p", "d", "i", "3")])
                    if ge:
                        e["ge"] = ge
        if "l" not in e and (w in ceec or rank(row) <= FAMILY_FREQ_LIMIT):
            wx = sense_examples(w, list((e.get("x") or {}).values()))
            if wx:
                wordex[w] = wx  # 另存 data/wordex.json，字典分片維持原樣
        if w in ceec:
            e["lv"] = ceec[w]["lv"]
            e["cp"] = ceec[w]["cp"]
            head = ceec[w]["head"]
            # 斜線同組詞（actor/actress、bicycle/bike）；縮寫組（a.m./am）不列，避免和 am（be）混淆
            va = [m for m in ceec_groups.get(head, []) if m != w and "/" in head and "(" not in head and "." not in head]
            if va:
                e["va"] = [[m, short_gloss(trans.get(m, []))] for m in va]
        if w in appendix:
            e["ap"] = appendix[w]
        shards[shard_key(w)][w] = e
        n_entries += 1
    # 只有變化形、本身不在收錄表裡的字（例：went → go）
    for form, (lem, kind) in infl.items():
        k = shard_key(form)
        if form not in shards[k]:
            shards[k][form] = {"l": lem, "k": kind}
            n_entries += 1

    os.makedirs(OUT_DIR, exist_ok=True)
    for f in os.listdir(OUT_DIR):
        if f.endswith(".json"):
            os.remove(os.path.join(OUT_DIR, f))
    total = 0
    for k, d in shards.items():
        s = json.dumps(d, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
        with open(os.path.join(OUT_DIR, f"{k}.json"), "w", encoding="utf-8") as fh:
            fh.write(s)
        total += len(s.encode())
    with open(os.path.join(ROOT, "data", "wordex.json"), "w", encoding="utf-8") as fh:
        fh.write(json.dumps(wordex, ensure_ascii=False, separators=(",", ":"), sort_keys=True))
    print("WordNet 例句", len(wordex), "字")
    # 大考級別索引：單字與它的變化形 → 級別（附錄字為 0）
    levels = {}
    for k, v in ceec.items():
        levels[k] = v["lv"]
    for k, v in ceec.items():
        row = known.get(k)
        if row is None:
            continue
        for f2 in parse_exchange(row["exchange"]).values():
            if WORD_RE.match(f2 or "") and f2 not in levels:
                levels[f2] = v["lv"]
    for form, (lem, kind) in infl.items():
        if lem in ceec and form not in levels:
            levels[form] = ceec[lem]["lv"]
    for k in appendix:
        levels.setdefault(k, 0)
    with open(os.path.join(ROOT, "data", "levels.json"), "w", encoding="utf-8") as fh:
        json.dump(levels, fh, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    print("級別索引", len(levels), "筆")

    meta = {
        "built": date.today().isoformat(),
        "ceec": {"words": len(ceec), "added": len(added_ceec), "missing": no_source, "appendix": len(appendix)},
        "entries": n_entries,
        "shards": sorted(shards),
        "bytes": total,
        "sources": [
            "ECDICT (skywind3000/ECDICT, MIT License)",
            "WordNet 3.0 (Princeton University, WordNet License)",
            "word_forms (gutfeeling/word_forms, MIT License)",
            "OpenCC s2twp",
            "大考中心《高中英文參考詞彙表》（111 學年度起適用），著作權屬財團法人大學入學考試中心基金會，僅供非營利目的使用",
        ],
    }
    with open(os.path.join(ROOT, "data", "meta.json"), "w", encoding="utf-8") as fh:
        json.dump(meta, fh, ensure_ascii=False, indent=1)
    print("完成：", n_entries, "筆，", len(shards), "個分片，", round(total / 1e6, 1), "MB")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "ecdict.csv")
