"""Step 1b of the name-score build: export name lists from public sources to plain TSV files.

Run with the Python of the virtual environment (see build_words.py) after
    <venv>/bin/pip install pycountry==24.6.1 names==0.3.0 faker
    <venv>/bin/python tools/name-score/build_sources.py [--only people,codes,crypto,exchanges,stocks,cities,tech,web]
                                                        [--coingecko-json page1.json page2.json ...]

Writes (all under data/name-scores/source/):
    people.tsv   kind<TAB>name<TAB>rank<TAB>percent
                                          first / last: US Census 1990 first names (male + female, rank by share) and
                                          surnames (top 40000), from the `names` package 0.3.0 (MIT); percent is the
                                          share of the name in the census list (a first name: male + female shares added);
                                          first2 / last2: names of 60+ other countries from the Faker package (MIT);
                                          the rank column is the number of countries whose list has the name, percent 0
    codes.tsv    kind<TAB>code<TAB>name   ISO 3166-1 country codes (alpha-2, alpha-3), ISO 4217 currency codes and the
                                          provinces of Vietnam (ISO 3166-2), from pycountry 24.6.1 (LGPL-2.1)
    crypto.tsv   rank<TAB>symbol<TAB>name top 2000 coins by market cap, CoinGecko public API (8 pages of 250)
    exchanges.tsv rank<TAB>id<TAB>name    top 200 crypto exchanges by CoinGecko trust score rank (2 pages of 100)
    stocks.tsv   symbol<TAB>exchange<TAB>etf<TAB>sp500<TAB>company
                                          every common stock and ETF listed on NASDAQ, NYSE, NYSE American, NYSE Arca,
                                          Cboe (Nasdaq Trader symbol directory); sp500 = in the S&P 500 (datahub list)
    cities.tsv   name<TAB>country<TAB>population<TAB>feature
                                          cities of 100,000+ people, all capitals and all Vietnamese cities of 15,000+,
                                          from GeoNames cities15000 (CC BY 4.0)
    tech.tsv     kind<TAB>name<TAB>count  tag: Stack Overflow tags by number of questions (top 2500);
                                          pypi: PyPI packages by downloads (top 3000)
    web.tsv      label<TAB>rank<TAB>suffixes
                                          the Tranco list (top 1,000,000 registered domains of the web, tranco-list.eu; the
                                          list id is kept in sources.json): for every label before the public suffix (adidas
                                          in adidas.co.uk), made of a-z 0-9 only, its best rank over all suffixes (rank <= 100,000
                                          kept) and the number of different suffixes it appears under in the whole list
    sources.json what was read and when, so a later run can be compared with this one
Every request carries the generic User-Agent below; nothing personal is sent. If a source cannot be reached the script
stops with the error and leaves the files it has not yet written as they were (it writes a file only after its
whole source has been read). The slow Wikipedia reading statistics are in build_fame.py.
"""
import csv
import gzip
import io
import json
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.request
import zipfile
from datetime import UTC, datetime, timezone
from importlib.metadata import version
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'data' / 'name-scores' / 'source'
UA = 'ins-name-score/1.4 (research script)'
ALNUM = re.compile(r'^[a-z0-9]+$')
CG_URL = ('https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc'
          '&per_page=250&page={page}')
CG_PAGES = 8
SURNAMES = 40000
CITY_MIN_POP = 100_000
TAGS = 2500                      # the API gives clients without a key at most 25 pages of 100 tags
PYPI = 3000
WEB_KEEP = 100_000               # labels of the Tranco list kept in web.tsv: best rank up to this
ALL_SOURCES = ('people', 'codes', 'crypto', 'exchanges', 'stocks', 'cities', 'tech', 'web')


def plain(s: str) -> str:
    s = s.replace('đ', 'd').replace('Đ', 'D').replace('ø', 'o').replace('Ø', 'O').replace('ł', 'l').replace('Ł', 'L').replace('ß', 'ss')
    s = ''.join(c for c in unicodedata.normalize('NFKD', s) if unicodedata.category(c) != 'Mn')
    return re.sub(r'[^a-z0-9]', '', s.lower())


def fetch(url: str, accept: str = '*/*', tries: int = 4, timeout: int = 120) -> bytes:
    """One GET with the generic User-Agent; waits as long as the server asks on 429, at most `tries` attempts."""
    for attempt in range(tries):
        req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept': accept, 'Accept-Encoding': 'gzip'})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                body = resp.read()
                if resp.headers.get('Content-Encoding') == 'gzip':
                    body = gzip.decompress(body)
                return body
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503, 504) and attempt < tries - 1:
                ra = e.headers.get('Retry-After', '')
                delay = min(int(ra) + 1 if ra.isdigit() else 30 * (attempt + 1), 300)
                print(f'  HTTP {e.code} from {url.split("/")[2]}; waiting {delay}s', flush=True)
                time.sleep(delay)
                continue
            raise RuntimeError(f'build_sources: HTTP {e.code} for {url[:140]}') from e
        except (urllib.error.URLError, TimeoutError) as e:
            if attempt < tries - 1:
                time.sleep(10 * (attempt + 1))
                continue
            raise RuntimeError(f'build_sources: {e!r} for {url[:140]}') from e
    raise RuntimeError(f'build_sources: gave up on {url[:140]}')


# ------------------------------------------------------------------------------------------------ people

def census(path: Path) -> list[tuple[str, float]]:
    """-> [(name, share in percent)] of one census file, the most common name first."""
    rows = []
    for line in path.read_text(encoding='ascii').splitlines():
        parts = line.split()
        if len(parts) != 4:
            raise ValueError(f'build_sources: unexpected line in {path}: {line!r}')
        rows.append((parts[0].lower(), float(parts[1])))
    return sorted(rows, key=lambda r: (-r[1], r[0]))


def people() -> list[tuple[str, str, int, float]]:
    import names  # pyright: ignore[reportMissingImports] -- installed in the build venv (see build_words.py), not in the checker's Python
    if names.__file__ is None:
        raise RuntimeError("build_sources: the 'names' package has no __file__, so its census data files cannot be located")
    base = Path(names.__file__).parent
    shares: dict[str, float] = {}
    for path in (base / 'dist.male.first', base / 'dist.female.first'):
        for name, share in census(path):
            shares[name] = shares.get(name, 0.0) + share
    ranked = sorted(shares, key=lambda n: (-shares[n], n))
    rows: list[tuple[str, str, int, float]] = [('first', n, i + 1, round(shares[n], 5)) for i, n in enumerate(ranked) if ALNUM.match(n)]
    last = census(base / 'dist.all.last')[:SURNAMES]
    rows += [('last', n, i + 1, round(share, 5)) for i, (n, share) in enumerate(last) if ALNUM.match(n)]
    if len(rows) < 5000:
        raise ValueError(f'build_sources: only {len(rows)} census names')
    return rows + faker_names({n for k, n, _, _ in rows if k == 'first'}, {n for k, n, _, _ in rows if k == 'last'})


def faker_names(known_first: set[str], known_last: set[str]) -> list[tuple[str, str, int, float]]:
    """Names from the person providers of Faker, one list per country. Only names that can be written with a-z (accents
    removed), 3-20 letters, and that are in the lists of at least two countries (one country alone is too thin a
    proof that a name is in real use) and not already in the census lists."""
    import importlib
    import os

    from faker.providers import person  # pyright: ignore[reportMissingImports] -- installed in the build venv, not in the checker's Python
    base = person.__path__[0]
    locales = sorted(d for d in os.listdir(base) if os.path.isdir(os.path.join(base, d)) and not d.startswith('_'))
    found: dict[str, dict[str, set[str]]] = {'first': {}, 'last': {}}
    for loc in locales:
        provider = importlib.import_module(f'faker.providers.person.{loc}').Provider
        for attr in dir(provider):
            kind = 'first' if 'first' in attr else 'last' if 'last' in attr else None
            value = getattr(provider, attr)
            if kind is None or attr.startswith('_') or not isinstance(value, (tuple, list, dict)) or not value:
                continue
            items = list(value.keys()) if isinstance(value, dict) else list(value)
            if not all(isinstance(x, str) for x in items):
                continue
            for it in items:
                w = plain(it)
                if 3 <= len(w) <= 20 and ALNUM.match(w) and not re.search(r'[^\x00-\x7f]', unicodedata.normalize('NFKD', it).replace('đ', 'd')):
                    found[kind].setdefault(w, set()).add(loc.split('_')[0])
    rows: list[tuple[str, str, int, float]] = []
    for kind, known, tag in (('first', known_first, 'first2'), ('last', known_last, 'last2')):
        for w, locs in sorted(found[kind].items()):
            if w not in known and len(locs) >= 2:
                rows.append((tag, w, len(locs), 0.0))
    if len(rows) < 1000:
        raise ValueError(f'build_sources: only {len(rows)} names from Faker')
    return rows


# ------------------------------------------------------------------------------------------------ codes

def field(record: object, name: str) -> str:
    """pycountry records carry their fields as dynamic attributes (its type hints do not list them)."""
    value = getattr(record, name, None)
    if not isinstance(value, str) or not value:
        raise ValueError(f'build_sources: pycountry record {record!r} has no {name}')
    return value


def codes() -> list[tuple[str, str, str]]:
    import pycountry  # pyright: ignore[reportMissingImports] -- installed in the build venv, not in the checker's Python
    rows = []
    for c in pycountry.countries:
        common = getattr(c, 'common_name', None)
        nm = plain(common if isinstance(common, str) and common else field(c, 'name'))
        rows.append(('alpha2', field(c, 'alpha_2').lower(), nm))
        rows.append(('alpha3', field(c, 'alpha_3').lower(), nm))
    for cur in pycountry.currencies:
        rows.append(('currency', field(cur, 'alpha_3').lower(), plain(field(cur, 'name'))))
    vn = [s for s in pycountry.subdivisions if getattr(s, 'country_code', '') == 'VN']
    for s in vn:
        for part in re.split(r'[\[\]]', field(s, 'name')):    # "Hồ Chí Minh [Sài Gòn]" is two names
            if plain(part):
                rows.append(('vnprovince', plain(part), plain(field(s, 'code'))))
    if len(rows) < 600 or len(vn) < 60:
        raise ValueError(f'build_sources: only {len(rows)} ISO codes and {len(vn)} Vietnamese provinces')
    return rows


# ------------------------------------------------------------------------------------------------ crypto

def coingecko(saved: list[str]) -> list[tuple[int, str, str]]:
    pages = []
    if saved:
        pages = [json.loads(Path(p).read_text(encoding='utf-8')) for p in saved]
    else:
        for page in range(1, CG_PAGES + 1):
            pages.append(json.loads(fetch(CG_URL.format(page=page), accept='application/json').decode('utf-8')))
            time.sleep(4)
    rows = []
    for page in pages:
        if not isinstance(page, list):
            raise ValueError(f'build_sources: CoinGecko answered {str(page)[:200]}')
        for coin in page:
            rank = coin.get('market_cap_rank')
            sym = plain(coin.get('symbol') or '')
            if not rank or not sym:
                continue
            rows.append((int(rank), sym, plain(coin.get('name') or '')))
    rows.sort()
    if len(rows) < 300 * min(len(pages), 2):
        raise ValueError(f'build_sources: only {len(rows)} coins from CoinGecko')
    return rows


EX_URL = 'https://api.coingecko.com/api/v3/exchanges?per_page=100&page={page}'
EX_GENERIC = {'exchange', 'global', 'pro', 'spot', 'futures', 'derivatives', 'perpetual', 'us', 'international'}


def exchanges() -> list[tuple[int, str, str]]:
    """Crypto exchanges in CoinGecko's trust-score order. "Coinbase Exchange" gives coinbaseexchange and coinbase,
    "Bitstamp by Robinhood" gives bitstamp, "Crypto.com Exchange" gives cryptocom."""
    rows: list[tuple[int, str, str]] = []
    rank = 0
    for page in (1, 2):
        d = json.loads(fetch(EX_URL.format(page=page), accept='application/json').decode('utf-8'))
        if not isinstance(d, list):
            raise ValueError(f'build_sources: CoinGecko answered {str(d)[:200]}')
        for e in d:
            rank += 1
            name = (e.get('name') or '').split(' by ')[0]
            words = name.split()
            while len(words) > 1 and plain(words[-1]) in EX_GENERIC:
                words.pop()
            for variant in {plain(name), plain(' '.join(words))}:
                if variant:
                    rows.append((rank, e.get('id', ''), variant))
        time.sleep(4)
    if len(rows) < 150:
        raise ValueError(f'build_sources: only {len(rows)} exchange names from CoinGecko')
    return rows


# ------------------------------------------------------------------------------------------------ stocks

def stocks() -> list[tuple[str, str, str, str, str]]:
    def table(name: str) -> list[dict[str, str]]:
        text = fetch(f'https://www.nasdaqtrader.com/dynamic/SymDir/{name}.txt').decode('utf-8', 'replace')
        lines = [l for l in text.splitlines() if l and not l.startswith('File Creation Time')]
        return list(csv.DictReader(lines, delimiter='|'))
    sp_text = fetch('https://raw.githubusercontent.com/datasets/s-and-p-500-companies/main/data/constituents.csv').decode('utf-8')
    sp500 = {r['Symbol'].upper() for r in csv.DictReader(io.StringIO(sp_text))}
    if len(sp500) < 400:
        raise ValueError(f'build_sources: only {len(sp500)} S&P 500 symbols')
    rows: dict[str, tuple[str, str, str, str, str]] = {}
    for r in table('nasdaqlisted'):
        sym = r['Symbol'].upper()
        if r['Test Issue'] != 'N' or not re.fullmatch(r'[A-Z]{1,5}', sym):
            continue
        rows[sym] = (sym.lower(), 'NASDAQ', r['ETF'], 'Y' if sym in sp500 else 'N', r['Security Name'])
    for r in table('otherlisted'):
        sym = r['ACT Symbol'].upper()
        if r['Test Issue'] != 'N' or not re.fullmatch(r'[A-Z]{1,5}', sym) or sym in rows:
            continue
        ex = {'N': 'NYSE', 'A': 'NYSE American', 'P': 'NYSE Arca', 'Z': 'Cboe', 'V': 'IEX'}.get(r['Exchange'], r['Exchange'])
        rows[sym] = (sym.lower(), ex, r['ETF'], 'Y' if sym in sp500 else 'N', r['Security Name'])
    out = sorted(rows.values())
    if len(out) < 4000:
        raise ValueError(f'build_sources: only {len(out)} listed symbols')
    return out


# ------------------------------------------------------------------------------------------------ cities

def cities() -> list[tuple[str, str, int, str]]:
    blob = fetch('https://download.geonames.org/export/dump/cities15000.zip')
    with zipfile.ZipFile(io.BytesIO(blob)) as zf:
        text = zf.read('cities15000.txt').decode('utf-8')
    best: dict[str, tuple[str, str, int, str]] = {}
    for line in text.splitlines():
        c = line.split('\t')
        if len(c) < 15:
            raise ValueError(f'build_sources: unexpected GeoNames line: {line[:80]!r}')
        name, country, feature, pop = plain(c[2]), c[8], c[7], int(c[14] or 0)
        if not name or not (pop >= CITY_MIN_POP or feature == 'PPLC' or country == 'VN'):
            continue
        if name not in best or pop > best[name][2]:
            best[name] = (name, country, pop, feature)
    out = sorted(best.values(), key=lambda r: (-r[2], r[0]))
    if len(out) < 3000:
        raise ValueError(f'build_sources: only {len(out)} cities')
    return out


# ------------------------------------------------------------------------------------------------ tech

def tech() -> list[tuple[str, str, int]]:
    rows: list[tuple[str, str, int]] = []
    seen: set[str] = set()
    for page in range(1, TAGS // 100 + 1):
        d = json.loads(fetch(f'https://api.stackexchange.com/2.3/tags?order=desc&sort=popular&site=stackoverflow&pagesize=100&page={page}',
                             accept='application/json').decode('utf-8'))
        for it in d['items']:
            w = plain(it['name'])
            if len(w) >= 2 and w not in seen:
                seen.add(w)
                rows.append(('tag', w, int(it['count'])))
        time.sleep(max(1.5, float(d.get('backoff', 0)) + 1))
        if not d.get('has_more'):
            break
    if len(rows) < 1500:
        raise ValueError(f'build_sources: only {len(rows)} Stack Overflow tags')
    pk = json.loads(fetch('https://hugovk.github.io/top-pypi-packages/top-pypi-packages.min.json', accept='application/json').decode('utf-8'))
    n = 0
    for it in pk['rows']:
        name = it['project'].lower()
        if not re.fullmatch(r'[a-z0-9]{3,14}', name):        # one plain word: no hyphen, dot or underscore
            continue
        rows.append(('pypi', name, int(it['download_count'])))
        n += 1
        if n >= PYPI:
            break
    if n < 1000:
        raise ValueError(f'build_sources: only {n} PyPI packages')
    return rows


# ------------------------------------------------------------------------------------------------ web

TRANCO_URL = 'https://tranco-list.eu/top-1m.csv.zip'
TRANCO_ID_URL = 'https://tranco-list.eu/top-1m-id'


def web() -> tuple[str, list[tuple[str, int, int]]]:
    """The Tranco list (https://tranco-list.eu, "A Research-Oriented Top Sites Ranking Hardened Against Manipulation", Le Pochat
    et al., NDSS 2019): one million registered domains ranked by the average of five providers' lists over 30 days. -> (list id,
    [(label, best rank, number of different public suffixes)]) for the labels of a-z 0-9 whose best rank is WEB_KEEP or better."""
    list_id = fetch(TRANCO_ID_URL, accept='text/plain').decode('ascii').strip()
    if not re.fullmatch(r'[A-Z0-9]{4,8}', list_id):
        raise ValueError(f'build_sources: unexpected Tranco list id {list_id!r}')
    blob = fetch(TRANCO_URL, accept='application/zip')
    with zipfile.ZipFile(io.BytesIO(blob)) as zf:
        text = zf.read('top-1m.csv').decode('utf-8')
    best: dict[str, int] = {}
    suffixes: dict[str, set[str]] = {}
    n = 0
    for line in text.splitlines():
        rank, _, domain = line.partition(',')
        label, _, suffix = domain.partition('.')
        if not rank.isdigit() or not suffix:
            raise ValueError(f'build_sources: unexpected Tranco line {line[:80]!r}')
        n += 1
        if not ALNUM.match(label) or not 2 <= len(label) <= 30:      # hyphens, accents (xn--) and one-letter labels are no names
            continue
        suffixes.setdefault(label, set()).add(suffix)
        best.setdefault(label, int(rank))
    if n < 900_000:
        raise ValueError(f'build_sources: only {n} rows in the Tranco list')
    rows = [(label, r, len(suffixes[label])) for label, r in best.items() if r <= WEB_KEEP]
    rows.sort(key=lambda x: (x[1], x[0]))
    return list_id, rows


# ------------------------------------------------------------------------------------------------ output

def write(path: Path, rows) -> None:
    tmp = path.with_suffix('.tmp')
    with open(tmp, 'w', encoding='utf-8') as f:
        f.writelines('\t'.join(str(x).replace('\t', ' ').replace('\n', ' ') for x in r) + '\n' for r in rows)
    tmp.replace(path)


def web_step() -> tuple[str, list[tuple[str, int, int]], dict[str, str]]:
    list_id, rows = web()
    return 'web.tsv', rows, {'web': f'Tranco list {list_id} (tranco-list.eu, 1,000,000 registered domains; labels up to rank {WEB_KEEP} kept)',
                             'web_list_id': list_id}


def main() -> None:
    args = sys.argv[1:]
    saved: list[str] = []
    only = list(ALL_SOURCES)
    while args:
        a = args.pop(0)
        if a == '--only' and args:
            only = args.pop(0).split(',')
            bad = [o for o in only if o not in ALL_SOURCES]
            if bad:
                sys.exit(f'build_sources: unknown source {bad}; choose from {ALL_SOURCES}')
        elif a == '--coingecko-json' and args:
            saved = args[:]
            args = []
        else:
            sys.exit('usage: build_sources.py [--only people,codes,crypto,exchanges,stocks,cities,tech,web] [--coingecko-json page1.json page2.json ...]')
    OUT.mkdir(parents=True, exist_ok=True)
    meta_path = OUT / 'sources.json'
    meta = json.loads(meta_path.read_text(encoding='utf-8')) if meta_path.exists() else {}
    for old_key in ('people', 'codes', 'coins'):       # counts of the 1.1.0 file layout; `counts` below replaces them
        meta.pop(old_key, None)
    now = datetime.now(UTC).strftime('%Y-%m-%dT%H:%MZ')
    steps = {
        'people': lambda: ('people.tsv', people(), {'names': version('names'), 'faker': version('faker')}),
        'codes': lambda: ('codes.tsv', codes(), {'pycountry': version('pycountry')}),
        'crypto': lambda: ('crypto.tsv', coingecko(saved), {'coingecko': 'saved pages ' + ', '.join(Path(s).name for s in saved) if saved else f'api.coingecko.com, {CG_PAGES} pages of 250'}),
        'exchanges': lambda: ('exchanges.tsv', exchanges(), {'exchanges': 'api.coingecko.com, trust score order, 2 pages of 100'}),
        'stocks': lambda: ('stocks.tsv', stocks(), {'stocks': 'nasdaqtrader.com symbol directory + datahub S&P 500 list'}),
        'cities': lambda: ('cities.tsv', cities(), {'cities': f'GeoNames cities15000, population >= {CITY_MIN_POP} + capitals + Vietnam'}),
        'tech': lambda: ('tech.tsv', tech(), {'tech': f'Stack Overflow tags (top {TAGS}) + PyPI top packages (top {PYPI}), hugovk.github.io list'}),
        'web': lambda: web_step(),
    }
    for key in only:
        print(f'build_sources: {key} ...', flush=True)
        fname, rows, note = steps[key]()           # raises before anything of this source is written
        write(OUT / fname, rows)
        meta.update(note)
        meta.setdefault('counts', {})[key] = len(rows)
        meta.setdefault('read_at_by_source', {})[key] = now
        meta['read_at'] = now
        meta_path.write_text(json.dumps(meta, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
        print(f'build_sources: {key}: {len(rows)} rows', flush=True)


if __name__ == '__main__':
    try:
        main()
    except (RuntimeError, ValueError, FileNotFoundError) as err:
        sys.exit(str(err))
