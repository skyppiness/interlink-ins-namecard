"""Step 1d of the name-score build: names made of letters AND digits (cr7, ps5, gta5, f35, mp3, a380, h2o...). Read what Wikipedia knows about them.

Run with any Python 3.10+ (standard library only):
    python3 tools/name-score/build_mixed.py [--cache DIR] [--dump FILE]

Sources, all public. Every request carries the same generic User-Agent, `ins-name-score/1.4 (research script)`; no e-mail address,
name or other personal data is sent anywhere. Wikimedia answers 429 (Retry-After) to a client without contact data after about ten
requests a minute: the script keeps six seconds between two requests, waits as long as the server asks, and keeps every answer in the
cache folder, so a second run (or a run that was stopped) only asks for what is missing.
  1. The list of every English Wikipedia page title (https://dumps.wikimedia.org/enwiki/latest/enwiki-latest-all-titles-in-ns0.gz, one
     download of about 110 MB, titles only, no article text; Wikimedia dumps are free to use for any purpose, text under CC BY-SA 4.0 and
     GFDL: https://dumps.wikimedia.org/legal.html). It says, without a request, which codes exist as a page or a redirect: "PS5", "AK-47",
     "FIFA 23". Only the titles that hold a digit are kept in memory.
  2. MediaWiki API of en.wikipedia (action=query, redirects=1, 50 titles per request): where does the code lead ("PS5" -> "PlayStation 5",
     "CR7" -> "Cristiano Ronaldo"), what is the Wikidata item of the page, and is it a disambiguation page ("S23", "E46": a code that
     means many things, which has no single article to read).
  3. Wikimedia pageview files (https://dumps.wikimedia.org/other/pageview_complete/, one file of about 470 MB per day, "user" traffic only,
     CC0 like all analytics datasets): the views of the English Wikipedia page that each code leads to, on three days (Tuesday, Wednesday
     and Thursday of one week). views per year = 365 x the median of the three days (a day of news does not move a median). One file per
     day replaces asking the API page by page: the API gives the views of three to ten pages per request, so the 4,000 pages of this
     source would have taken more than two hours of requests.

Which codes are asked (names of 2 to 12 characters, a-z and 0-9, with at least one letter and one digit):
  * every code of 2 and 3 characters (520 and 28,080 of them): a code this short is scarce, so every one of them is looked at;
  * the codes of lists/mixed.txt (names of the owner's groups: players' numbers, consoles, standards, cars, planes, weapons...), so that
    the list says what to look at and Wikipedia says how much it is read;
  * the labels of the Tranco list (web.tsv) that hold a letter and a digit, from 4 characters, among the 30,000 most visited sites and
    under 2 suffixes or more: a site that has a page of its own on Wikipedia (bet365, 2gis, bitrix24) is a name, the other labels (cdn77,
    ttdns2, sites of adults) have none and are left out;
  * nothing else: there are 1.2 million codes of 4 characters, and a code of 4 or more characters gets its meaning from a list, from
    the Tranco list, from CoinGecko, never from a guess.
For each code one title is asked: the first of its usual spellings that exists (PS5, Ps5, PS-5, PS 5: upper case or first letter only, with
nothing, a hyphen or a space between the letters and the digits), else the shortest title that reads as the code once spaces, hyphens and dots are
taken away ("IPhone 15" for iphone15, "R2-D2" for r2d2).

Writes data/name-scores/source/mixed.tsv (the points that views are worth are set in build.mjs, WEIGHTS.alnum, not here):
  token, title asked, page it leads to, wikidata id, views per year of that page (0 for a disambiguation page), dab (1: disambiguation page),
  views per year of the title that was asked
"""
import argparse
import bz2
import gzip
import itertools
import json
import re
import statistics
import sys
import tempfile
import unicodedata
import urllib.parse
import urllib.request
from datetime import UTC, datetime
from pathlib import Path

import build_fame as bf

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'data' / 'name-scores' / 'source'
LISTS = Path(__file__).resolve().parent / 'lists'
UA = 'ins-name-score/1.4 (research script)'
DUMP_URL = 'https://dumps.wikimedia.org/enwiki/latest/enwiki-latest-all-titles-in-ns0.gz'
BATCH = 50                       # titles per request (the limit of the API for a client that is not a bot)
MIN_VIEWS_YEAR = 5_000           # rows below this are not written: build.mjs does not use them (it needs about 100,000)
MAX_TITLE = 24                   # longest page title kept from the dump (characters)
CODE_RE = re.compile(r'^(?=.*[a-z])(?=.*[0-9])[a-z0-9]{2,12}$')
RUN_RE = re.compile(r'[a-z]+|[0-9]+')
ALPHA, DIGITS = 'abcdefghijklmnopqrstuvwxyz', '0123456789'


def fold(s: str) -> str:
    return ''.join(c for c in unicodedata.normalize('NFKD', s.replace('đ', 'd').replace('Đ', 'D')) if unicodedata.category(c) != 'Mn')


def token_of(title: str) -> str:
    return re.sub(r'[^a-z0-9]', '', fold(title).lower())


# ---------------------------------------------------------------------------------------------- stage 1: the titles of English Wikipedia

def fetch_dump(path: Path) -> None:
    """One download of the title list, to `path` (a folder of its own: it is data we did not write)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_suffix(path.suffix + '.part')
    print(f'downloading {DUMP_URL} (about 110 MB, titles only)', flush=True)
    req = urllib.request.Request(DUMP_URL, headers={'User-Agent': UA})
    with urllib.request.urlopen(req, timeout=120) as resp, open(part, 'wb') as fh:
        while True:
            chunk = resp.read(1 << 20)
            if not chunk:
                break
            fh.write(chunk)
    part.replace(path)


def load_titles(path: Path) -> tuple[set[str], str]:
    """-> (the titles that hold a digit and are at most MAX_TITLE characters, with spaces instead of underscores, and the date of the dump)"""
    titles: set[str] = set()
    n = 0
    with gzip.open(path, 'rt', encoding='utf-8', errors='strict') as fh:
        for line in fh:
            n += 1
            t = line.rstrip('\n')
            if len(t) <= MAX_TITLE and any(c.isdigit() for c in t):
                titles.add(t.replace('_', ' '))
    stamp = datetime.fromtimestamp(path.stat().st_mtime, UTC).strftime('%Y-%m-%d')
    print(f'titles: {n} in the dump, {len(titles)} kept (a digit in them, at most {MAX_TITLE} characters)', flush=True)
    if n < 1_000_000:
        raise RuntimeError(f'build_mixed: only {n} titles in {path}; the file looks cut short')
    return titles, stamp


# ---------------------------------------------------------------------------------------------- the codes and their spellings

def spellings(code: str) -> list[str]:
    """The titles under which a code may exist, best first: PS5, Ps5, PS-5, PS 5, Ps-5, Ps 5 (letters in capitals or first letter only,
    runs of letters and digits joined by nothing, a hyphen or a space)."""
    runs = RUN_RE.findall(code)
    out: list[str] = []
    for sep in ('', '-', ' '):
        for cap in (str.upper, str.capitalize):
            t = sep.join(cap(r) if r.isalpha() else r for r in runs)
            if t not in out:
                out.append(t)
    return out


def all_codes(length: int) -> list[str]:
    """Every a-z0-9 string of that many characters with a letter and a digit in it."""
    out = []
    for chars in itertools.product(ALPHA + DIGITS, repeat=length):
        s = ''.join(chars)
        if CODE_RE.match(s):
            out.append(s)
    return out


def title_index(titles: set[str], wanted: set[str]) -> dict[str, list[str]]:
    """-> {code: the titles that read as that code once everything but letters and digits is taken away}, for the codes in `wanted`."""
    idx: dict[str, list[str]] = {}
    for t in titles:
        k = token_of(t)
        if k in wanted:
            idx.setdefault(k, []).append(t)
    return idx


def best_title(code: str, candidates: list[str], any_title: bool) -> str | None:
    """The title to ask for a code: the first of its usual spellings that exists; failing that, if `any_title`, the shortest title that reads as the
    code. A code of 2 or 3 characters is not asked under a title that is not one of its spellings: there are 28,000 of them and the odd titles
    ("P.S. 5") are rarely a meaning of the code."""
    have = set(candidates)
    for t in spellings(code):
        if t in have:
            return t
    return min(candidates, key=lambda t: (len(t), t)) if any_title else None


INFRA = re.compile(r'(cdn|dns|img|waf|static|assets|edge|akamai|ytimg|gstatic|ezviz|bytedns|dnse|ttdns|okcdn|rncdn)|^(ns|mx|ip|gvt|wbx)[0-9]')


def tranco_codes() -> list[str]:
    """Labels of the Tranco list that are a code of letters and digits (4 to 12 characters) among the 30,000 best-ranked sites and found under
    2 suffixes or more, without the plumbing of the web (cdn77, dnse0, bytedns1). They are only asked about: a label that Wikipedia has no page
    for is not a name. 2 and 3 characters are asked anyway."""
    out = []
    for line in (OUT / 'web.tsv').read_text(encoding='utf-8').splitlines():
        label, rank, suffixes = line.split('\t')
        if int(rank) <= 30_000 and int(suffixes) >= 2 and 4 <= len(label) <= 12 and CODE_RE.match(label) and not INFRA.search(label):
            out.append(label)
    return sorted(set(out))


def list_codes() -> list[str]:
    """The names of lists/mixed.txt that hold a letter and a digit, of 4 or more characters (shorter ones are asked anyway), and the Tranco
    codes."""
    path = LISTS / 'mixed.txt'
    words: set[str] = set()
    for line in path.read_text(encoding='utf-8').splitlines():
        s = re.sub(r'#.*', '', line).strip()
        if not s or s.startswith('@'):
            continue
        for tok in s.split():
            w = tok.split(':')[0]
            if len(w) >= 4 and CODE_RE.match(w):
                words.add(w)
    return sorted(words | set(tranco_codes()))


# ---------------------------------------------------------------------------------------------- stage 2 and 3: the API

def api(params: dict) -> str:
    return 'https://en.wikipedia.org/w/api.php?' + urllib.parse.urlencode({'format': 'json', 'formatversion': '2', **params})


def resolve(f: bf.Fetcher, titles: list[str]) -> dict[str, dict]:
    """-> {title asked: {'to': title of the page it leads to, 'qid': wikidata id or '', 'dab': bool}} for the titles that exist."""
    out: dict[str, dict] = {}
    for i in range(0, len(titles), BATCH):
        chunk = titles[i:i + BATCH]
        norm: dict[str, str] = {}
        redirect: dict[str, str] = {}
        pages: dict[str, dict] = {}
        cont: dict = {}
        while True:
            d = f.get_json(api({'action': 'query', 'redirects': '1', 'prop': 'pageprops', 'ppprop': 'wikibase_item|disambiguation',
                                'titles': '|'.join(chunk), **cont}))
            if 'error' in d:
                raise RuntimeError(f'build_mixed: the API answered {d["error"]}')
            q = d.get('query', {})
            for r in q.get('normalized', []):
                norm[r['from']] = r['to']
            for r in q.get('redirects', []):
                redirect[r['from']] = r['to']
            for p in q.get('pages', []):
                if not p.get('missing') and not p.get('invalid'):
                    props = p.get('pageprops') or {}
                    pg = pages.setdefault(p['title'], {'qid': '', 'dab': False})
                    pg['qid'] = props.get('wikibase_item', pg['qid'])
                    pg['dab'] = pg['dab'] or 'disambiguation' in props
            if 'continue' not in d:
                break
            cont = d['continue']
        for t in chunk:
            to = norm.get(t, t)
            for _ in range(5):                                  # a redirect of a redirect
                if to in redirect:
                    to = redirect[to]
                else:
                    break
            if to in pages:
                out[t] = {'to': to, **pages[to]}
        print(f'  resolved {min(i + BATCH, len(titles))}/{len(titles)} titles ({len(out)} exist)', flush=True)
    return out


PV_URL = 'https://dumps.wikimedia.org/other/pageview_complete/{y}/{y}-{m}/pageviews-{y}{m}{d}-user.bz2'


def fetch_pageviews(day: str, folder: Path) -> Path:
    """The file of one day (YYYY-MM-DD), downloaded once into `folder` (a folder of its own: it is data we did not write)."""
    y, m, d = day.split('-')
    path = folder / f'pageviews-{y}{m}{d}-user.bz2'
    if path.exists():
        return path
    folder.mkdir(parents=True, exist_ok=True)
    part = path.with_suffix('.bz2.part')
    print(f'downloading the pageviews of {day} (about 470 MB)', flush=True)
    req = urllib.request.Request(PV_URL.format(y=y, m=m, d=d), headers={'User-Agent': UA})
    with urllib.request.urlopen(req, timeout=120) as resp, open(part, 'wb') as fh:
        while True:
            chunk = resp.read(1 << 20)
            if not chunk:
                break
            fh.write(chunk)
    part.replace(path)
    return path


def read_day(path: Path, wanted: set[str]) -> dict[str, int]:
    """-> {title with underscores: views that day on en.wikipedia (desktop, mobile web and app together)} for the titles in `wanted`. The file is
    sorted by project: the reading stops when the projects after en.wikipedia begin."""
    out: dict[str, int] = {}
    seen = False
    with bz2.open(path, 'rt', encoding='utf-8', errors='replace') as fh:
        for line in fh:
            if line.startswith('en.wikipedia '):
                seen = True
                parts = line.split(' ')
                if len(parts) >= 5 and parts[1] in wanted:
                    out[parts[1]] = out.get(parts[1], 0) + int(parts[4])
            elif seen:
                break
    if not seen:
        raise RuntimeError(f'build_mixed: no en.wikipedia line in {path}; the file looks wrong')
    return out


def views_per_year(folder: Path, days: list[str], titles: list[str]) -> dict[str, int]:
    """-> {title: views per year} = 365 x the median of the daily views of `days`; a title that no day lists has none."""
    wanted = {t.replace(' ', '_') for t in titles}
    per_day = []
    for day in days:
        per_day.append(read_day(fetch_pageviews(day, folder), wanted))
        print(f'  views of {day}: {len(per_day[-1])} of {len(wanted)} pages found', flush=True)
    out: dict[str, int] = {}
    for t in titles:
        vals = [d.get(t.replace(' ', '_'), 0) for d in per_day]
        if any(vals):
            out[t] = int(365 * statistics.median(vals))
    return out


# ---------------------------------------------------------------------------------------------- main

def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument('--cache', default=str(Path(tempfile.gettempdir()) / 'ins-name-score-cache'))
    ap.add_argument('--dump', default=None, help='enwiki-latest-all-titles-in-ns0.gz (default: in the cache folder; downloaded if it is not there)')
    ap.add_argument('--views-days', default='2026-11-17,2026-11-18,2026-11-19', help='the three days of the pageview files (a Tuesday, a Wednesday and a Thursday)')
    ap.add_argument('--limit', type=int, default=0, help='ask only this many codes (a trial run); nothing is written')
    ap.add_argument('--offline', action='store_true', help='read the dump and say how many codes exist, ask nothing')
    args = ap.parse_args()
    cache = Path(args.cache)
    bf.UA = UA
    f = bf.Fetcher(cache)
    dump = Path(args.dump) if args.dump else cache / 'dump' / 'enwiki-latest-all-titles-in-ns0.gz'
    if not dump.exists():
        fetch_dump(dump)
    titles, stamp = load_titles(dump)

    short = [c for n in (2, 3) for c in all_codes(n)]
    listed = [c for c in list_codes() if c not in set(short)]
    groups = {'short': short, 'lists': listed}      # asked in this order, each in batches of its own (the cache keeps them)
    wanted = {c for codes in groups.values() for c in codes}
    index = title_index(titles, wanted)
    asked: dict[str, str] = {}                                                      # code -> the title asked
    for c, ts in index.items():
        t = best_title(c, ts, any_title=len(c) > 3)
        if t is not None:
            asked[c] = t
    print('codes looked at: ' + ', '.join(f'{len(v)} {k}' for k, v in groups.items()) + f'; {len(asked)} exist as a page or a redirect', flush=True)
    if args.offline:
        return
    days = args.views_days.split(',')
    res: dict[str, dict] = {}
    batches = 0
    for name, codes in groups.items():
        todo = sorted({asked[c] for c in codes if c in asked} - set(res))
        if args.limit:
            todo = todo[:args.limit]
        print(f'{name}: {len(todo)} titles to resolve', flush=True)
        res.update(resolve(f, todo))
        batches += -(-len(todo) // BATCH)
    targets = sorted({r['to'] for r in res.values() if not r['dab']} | {t for t, r in res.items() if not r['dab']})   # the pages the codes lead to, and the codes
    print(f'{len(res)} titles exist, {sum(1 for r in res.values() if r["dab"])} are disambiguation pages; the views of {len(targets)} pages are read', flush=True)
    views = views_per_year(cache / 'pageviews', days, targets)
    if args.limit:
        for c, t in list(asked.items())[:20]:
            r = res.get(t)
            print(c, t, r and r['to'], r and views.get(r['to']))
        return

    rows = []
    for c in sorted(asked):
        t = asked[c]
        r = res.get(t)
        if not r:
            continue
        v = 0 if r['dab'] else views.get(r['to'], 0)
        if r['dab'] or v >= MIN_VIEWS_YEAR:
            rows.append((c, t, r['to'], r['qid'], v, 1 if r['dab'] else 0, 0 if r['dab'] else views.get(t, 0)))
    if len(rows) < 500:
        raise RuntimeError(f'build_mixed: only {len(rows)} codes found; the sources look incomplete')
    OUT.mkdir(parents=True, exist_ok=True)
    tmp = OUT / 'mixed.tsv.tmp'
    tmp.write_text('\n'.join('\t'.join(str(x) for x in r) for r in rows) + '\n', encoding='utf-8')
    tmp.replace(OUT / 'mixed.tsv')
    meta_path = OUT / 'sources.json'
    meta = json.loads(meta_path.read_text(encoding='utf-8')) if meta_path.exists() else {}
    meta['mixed'] = {'titles_dump': f'{DUMP_URL} ({stamp})', 'user_agent': UA, 'codes_looked_at': sum(len(v) for v in groups.values()), 'codes_existing': len(asked),
                     'rows': len(rows), 'disambiguation': sum(1 for r in rows if r[5]), 'pageview_days': days,
                     'read_at': datetime.now(UTC).strftime('%Y-%m-%dT%H:%MZ'), 'api_requests': batches}
    meta_path.write_text(json.dumps(meta, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(meta['mixed']))


if __name__ == '__main__':
    try:
        main()
    except (RuntimeError, FileNotFoundError, ValueError) as err:
        sys.exit(str(err))
