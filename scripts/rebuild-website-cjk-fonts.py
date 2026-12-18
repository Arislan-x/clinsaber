#!/usr/bin/env python3
"""
Rebuilds website/assets/fonts/source-han-serif-sc-{regular,medium}-subset.woff2
from NotoSerifSC-VF.ttf as genuine WOFF2 (brotli-compressed) static instances
(wght=400 and wght=500) covering:
  1. Every CJK & punctuation character in website/, paper/, docs/, and src/
  2. All 3,755 GB2312 Level-1 Chinese characters + CJK punctuation blocks
so future Chinese heading or prose edits never hit missing-glyph fallback.
"""
import glob
import os
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from fontTools import subset

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
VF_PATH = r'C:\Windows\Fonts\NotoSerifSC-VF.ttf'
OUT_DIR = os.path.join(ROOT, 'website', 'assets', 'fonts')


def collect_codepoints(vf_cmap: set[int]) -> list[int]:
    cps = set()
    # 1. All characters appearing anywhere in website, paper, docs, src
    patterns = [
        'website/*.html', 'website/*.js', 'website/*.css',
        'paper/*.md', 'docs/*.md', 'src/**/*.tsx', 'src/**/*.ts'
    ]
    for pat in patterns:
        for p in glob.glob(os.path.join(ROOT, pat), recursive=True):
            with open(p, encoding='utf-8', errors='ignore') as fh:
                for ch in fh.read():
                    cp = ord(ch)
                    if cp >= 0x20:
                        cps.add(cp)

    # 2. All 3,755 GB2312 Level-1 common Chinese characters (rows 16..55, cols 1..94)
    for row in range(16, 56):
        for col in range(1, 95):
            if row == 55 and col > 89:
                continue
            raw = bytes([0xA0 + row, 0xA0 + col])
            try:
                ch = raw.decode('gb2312')
                cps.add(ord(ch))
            except UnicodeDecodeError:
                pass

    # 3. Full CJK Symbols & Punctuation + Halfwidth/Fullwidth forms + common quotes/dashes
    for cp in range(0x3000, 0x3040):
        cps.add(cp)
    for cp in range(0xFF01, 0xFF61):
        cps.add(cp)
    for ch in '“”‘’—–·…→←↑↓↔×±≤≥≠≈✓✗†‡§':
        cps.add(ord(ch))

    return sorted(cp for cp in cps if cp in vf_cmap)


def build_weight(weight: int, out_name: str, unicodes: list[int]) -> None:
    vf = TTFont(VF_PATH)
    static_tt = instancer.instantiateVariableFont(vf, {'wght': weight}, inplace=False)
    static_tt['OS/2'].usWeightClass = weight

    options = subset.Options()
    options.flavor = 'woff2'
    options.layout_features = ['*']
    options.name_IDs = [1, 2, 3, 4, 5, 6]
    options.name_legacy = True
    options.name_languages = ['*']
    options.notdef_outline = True

    subsetter = subset.Subsetter(options=options)
    subsetter.populate(unicodes=unicodes)
    subsetter.subset(static_tt)

    out_path = os.path.join(OUT_DIR, out_name)
    static_tt.flavor = 'woff2'
    static_tt.save(out_path)
    static_tt.close()
    vf.close()

    # Verify saved WOFF2
    magic = open(out_path, 'rb').read(4)
    size_kb = os.path.getsize(out_path) / 1024.0
    check_tt = TTFont(out_path)
    check_cmap = set(check_tt.getBestCmap().keys())
    print(f'Built {out_name}: magic={magic!r}, weight={check_tt["OS/2"].usWeightClass}, '
          f'glyphs={len(check_cmap)}, size={size_kb:.1f} KB')
    check_tt.close()


def main() -> None:
    vf = TTFont(VF_PATH)
    vf_cmap = set(vf.getBestCmap().keys())
    vf.close()

    unicodes = collect_codepoints(vf_cmap)
    print(f'Total target Unicode codepoints in NotoSerifSC-VF: {len(unicodes)}')

    build_weight(400, 'source-han-serif-sc-regular-subset.woff2', unicodes)
    build_weight(500, 'source-han-serif-sc-medium-subset.woff2', unicodes)

    # Final zero-missing check on all website files
    for out_name in ['source-han-serif-sc-regular-subset.woff2', 'source-han-serif-sc-medium-subset.woff2']:
        tt = TTFont(os.path.join(OUT_DIR, out_name))
        cmap = set(tt.getBestCmap().keys())
        missing = set()
        for p in glob.glob(os.path.join(ROOT, 'website', '*.html')) + [
            os.path.join(ROOT, 'website', 'app.js'),
            os.path.join(ROOT, 'website', 'styles.css'),
        ]:
            for ch in open(p, encoding='utf-8').read():
                cp = ord(ch)
                if ((0x3000 <= cp <= 0x303F) or (0x4E00 <= cp <= 0x9FFF) or (0xFF00 <= cp <= 0xFFEF)) and cp not in cmap:
                    missing.add(ch)
        assert len(missing) == 0, f'Missing website CJK chars in {out_name}: {missing}'
        tt.close()
    print('VERIFIED: 0 missing CJK glyphs across all website HTML/JS/CSS in BOTH Regular (400) and Medium (500)!')


if __name__ == '__main__':
    main()
