#!/usr/bin/env python3
"""
產生 PDF 講義用的字型子集（vendor/fonts/）。網站在瀏覽器裡用 pdfmake 產生 PDF，
需要內嵌中文字型；完整的思源黑體太大，所以只保留字典、句型表與介面會用到的字。

用法：pip install fonttools
      python tools/build_pdf_fonts.py
需要：Noto Sans CJK（Linux：fonts-noto-cjk）與 DejaVu 字型。字典或 data/grammar.tsv 更新後請重跑。
授權：Noto Sans CJK 與 DejaVu 皆可自由修改、散布（SIL OFL／Bitstream Vera License）。
"""
import glob, json, os, re
from fontTools.ttLib import TTCollection, TTFont
from fontTools import subset

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "vendor", "fonts")
CJK_TTC = "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"
DEJAVU = "/usr/share/fonts/truetype/dejavu/"


def collect_chars():
    chars = set()
    for fp in glob.glob(os.path.join(ROOT, "data", "dict", "*.json")) + [os.path.join(ROOT, "data", "grammar.tsv")] \
            + glob.glob(os.path.join(ROOT, "js", "*.js")) + [os.path.join(ROOT, "index.html")]:
        chars.update(open(fp, encoding="utf-8").read())
    # 常用標點與全形符號
    chars.update("，。、；：？！「」『』（）〔〕【】《》〈〉—…‧・．～／＋－＝％＃＆＊　0123456789")
    return {c for c in chars if ord(c) >= 0x2E80 or c in "，。、；：？！「」『』（）《》〈〉…‧・．～／＋－＝％＃＆＊　"}


def subset_font(src, dst, text=None, unicodes=None, index=None):
    opts = subset.Options()
    opts.layout_features = ["*"]
    opts.name_IDs = ["*"]
    opts.notdef_outline = True
    opts.hinting = False
    if index is not None:
        font = TTCollection(src).fonts[index]
    else:
        font = TTFont(src)
    sub = subset.Subsetter(opts)
    sub.populate(text=text or "", unicodes=unicodes or [])
    sub.subset(font)
    font.save(dst)
    print(os.path.basename(dst), round(os.path.getsize(dst) / 1e6, 2), "MB")


def main():
    os.makedirs(OUT, exist_ok=True)
    cjk = collect_chars()
    latin = list(range(0x20, 0x7F)) + list(range(0xA0, 0x250)) + list(range(0x2000, 0x2070)) \
        + list(range(0x2190, 0x2200)) + list(range(0x2460, 0x24FF)) + list(range(0x25A0, 0x2700))  # 標點、箭頭、圈號、★☆
    print("中文字與全形符號", len(cjk))
    subset_font(CJK_TTC, os.path.join(OUT, "NotoSansTC-sub.otf"), text="".join(sorted(cjk)), unicodes=latin, index=3)
    lat = latin + list(range(0x250, 0x2B0)) + list(range(0x2B0, 0x370)) + list(range(0x1D00, 0x1DC0)) \
        + list(range(0x2000, 0x2070)) + [0x20AC, 0x2122, 0x2192, 0x2026]
    for name in ("DejaVuSans.ttf", "DejaVuSans-Bold.ttf", "DejaVuSerif.ttf", "DejaVuSerif-Bold.ttf", "DejaVuSerif-Italic.ttf"):
        subset_font(DEJAVU + name, os.path.join(OUT, name.replace(".ttf", "-sub.ttf")), unicodes=lat)


if __name__ == "__main__":
    main()
