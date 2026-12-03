"""Step 1 of the name-score build: export real word frequencies from wordfreq to plain TSV files.

Run with the Python of a virtual environment that has wordfreq 3.1.1 (Apache-2.0):
    python3 -m venv <venv> && <venv>/bin/pip install wordfreq==3.1.1 openpyxl==3.1.5
    <venv>/bin/python tools/name-score/build_words.py

Writes (all under data/name-scores/source/):
    en.tsv    word<TAB>zipf      English 'large' list, ASCII a-z tokens only
    vi.tsv    word<TAB>zipf<TAB>forms   Vietnamese 'best' list with the diacritics removed;
              syllables that become the same ASCII string are merged (frequencies added)
    meta.json versions and counts, so a later run can be compared with this one

Zipf = log10(frequency per billion words). 3.0 = once per million words, 6.0 = once per thousand.
wordfreq stores multi-digit numbers with every digit replaced by 0, so tokens with digits are skipped:
numbers are scored by rules in score.mjs, not by frequency.
"""
import json
import math
import re
import sys
import unicodedata
from importlib.metadata import version
from pathlib import Path

import wordfreq

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'data' / 'name-scores' / 'source'
LETTERS = re.compile(r'^[a-z]+$')


def strip_vi(s: str) -> str:
    s = s.replace('đ', 'd').replace('Đ', 'D')
    return ''.join(ch for ch in unicodedata.normalize('NFD', s) if unicodedata.category(ch) != 'Mn').lower()


def zipf(freq: float) -> float:
    return math.log10(freq) + 9


def main() -> None:
    wf_version = version('wordfreq')
    if wf_version != '3.1.1':
        # The scores were calibrated on 3.1.1; another version changes the numbers without warning.
        sys.exit(f'build_words.py: expected wordfreq 3.1.1, found {wf_version}')
    OUT.mkdir(parents=True, exist_ok=True)

    en = wordfreq.get_frequency_dict('en', wordlist='large')
    en_rows = sorted(((w, zipf(f)) for w, f in en.items() if 2 <= len(w) <= 30 and LETTERS.match(w)),
                     key=lambda r: (-r[1], r[0]))
    if len(en_rows) < 200_000:
        sys.exit(f'build_words.py: only {len(en_rows)} English tokens, expected more than 200000')
    with open(OUT / 'en.tsv', 'w', encoding='utf-8') as f:
        for w, z in en_rows:
            f.write(f'{w}\t{z:.3f}\n')

    vi = wordfreq.get_frequency_dict('vi', wordlist='best')
    merged: dict[str, float] = {}
    forms: dict[str, list[tuple[float, str]]] = {}
    for w, fr in vi.items():
        s = strip_vi(w)
        if not (2 <= len(s) <= 30 and LETTERS.match(s)):
            continue
        merged[s] = merged.get(s, 0.0) + fr
        forms.setdefault(s, []).append((fr, w))
    vi_rows = sorted(((s, zipf(fr)) for s, fr in merged.items()), key=lambda r: (-r[1], r[0]))
    if len(vi_rows) < 3_000:
        sys.exit(f'build_words.py: only {len(vi_rows)} Vietnamese forms, expected more than 3000')
    with open(OUT / 'vi.tsv', 'w', encoding='utf-8') as f:
        for s, z in vi_rows:
            top = ','.join(w for _, w in sorted(forms[s], reverse=True)[:4])
            f.write(f'{s}\t{z:.3f}\t{top}\n')

    meta = {'wordfreq': wf_version, 'en_list': 'large', 'vi_list': 'best',
            'en_tokens': len(en_rows), 'vi_forms': len(vi_rows)}
    (OUT / 'meta.json').write_text(json.dumps(meta, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(meta))


if __name__ == '__main__':
    main()
