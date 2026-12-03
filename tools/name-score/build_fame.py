"""Step 1c of the name-score build: how famous is a proper name, and for how long? Read it from Wikipedia reading statistics.

Run with any Python 3.10+ (standard library only):
    python3 tools/name-score/build_fame.py [--cache DIR]

Sources, all public. Every request carries the same generic User-Agent, `ins-name-score/1.4 (research script)`;
no e-mail address, name or other personal data is sent anywhere.
  1. Wikimedia REST API, "most viewed articles" of each month, en.wikipedia and vi.wikipedia, the 36 latest complete months
     (1000 articles per month and project). The yearly form of this endpoint (month "all-months") answers HTTP 400, so the
     months are asked one by one. A month that Wikimedia has no data for (HTTP 404, e.g. en 2024-09) is a missing month, not
     a month of zero views: it is left out of every median below.
  2. Wikipedia "Vital articles", level 3 and the people, geography, everyday life, technology and society pages of
     level 4: articles that editors consider important. This is how famous names that are not in the news this year
     (Einstein, Lincoln...) get a candidate entry.
  3. Wikidata Query Service: the items that are a "brand" with 8 or more Wikipedia editions, and the items of a few more classes
     (business, company, trademark, mobile app, website, video game, media franchise, character: CANDIDATE_CLASSES) with many editions
     (more candidates), and for every candidate article what it IS ("human", "business", "city"...), its English label and its number of
     Wikipedia editions. Only people, organisations/brands, places and fictional characters give names; films, songs,
     events, lists and disambiguation pages give none.
  4. MediaWiki API (action=query, prop=pageviews, 50 titles per request): daily views of the last 60 days, only for the
     English articles that were in fewer than 8 of the 12 latest monthly lists and exist in 15 or more languages.

Views per year of one article:
  recent  = max(12 x the median of the 12 latest months, 365 x the median day of the last 60 days). Both medians leave out
            the weeks of one piece of news; a month that is in no top list counts as 0, so an article that was in the lists
            in fewer than 7 of its 12 months relies on the daily figure.
  w1, w2  = the same figure for the two 12-month windows before the latest one. An article that was in fewer than 6 monthly
            lists of a window has no figure there, only an upper bound: it was below the 1000th article, so the window
            is set to 12 x half the median "1000th article" of that window. build.mjs takes the median of recent, w1 and
            w2 as the stable level and never counts more than the smaller of recent and stable: a name that was in the
            news for one year only keeps what it had before.

Name tokens taken from a title (accents removed, only a-z 0-9 kept, ", Inc." and "(disambiguation)" removed):
  person: one-word title (name: drake, pele); last word (surname) and "particle + last word" (van gogh -> vangogh); first
          word (given) only when it is not one of the commonest US first names, not an everyday English word (will,
          bill: zipf 4.0 or more in source/en.tsv); all words joined when there are at most 4 (joined).
  organisation, brand, place, character: one-word title (name); all words joined (joined); the first words when the last
          one is only a legal or generic word (Inc, Corp, Group, City, Airlines...), but a single word left over that
          way counts only if it is not an everyday word: "Tesla, Inc." gives tesla, "United Airlines" does not give united.
Writes data/name-scores/source/fame.tsv, one line per (token, how, article), every claim of every article:
  token, how, kind (person|org|place|char), language, title, wikidata id, editions (sitelinks), recent, w1, w2,
  months (of the latest 12 in a top list), mono (1: the title is that one word, with no "(...)" or ", ..." after it).
The points that these views are worth, and how several articles that share a token divide its fame, are set in build.mjs
(WEIGHTS.fame), not here.

Rate limits: Wikimedia answers 429 after a few requests per minute to a client without contact data. The script
waits as long as the server asks (Retry-After) and tries each request at most 4 times; a request that still fails
stops the whole script with the error, and fame.tsv stays as it was. Raw answers are kept in the cache folder, so a
second run only asks for what is missing; what Wikidata and the daily-views API said about each title is also kept
per title (classified.json, daily.json), so a changed list of titles does not ask again for titles already answered.
"""
import argparse
import hashlib
import json
import re
import statistics
import sys
import tempfile
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from datetime import UTC, date, datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'data' / 'name-scores' / 'source'
UA = 'ins-name-score/1.4 (research script)'
PROJECTS = ('en.wikipedia', 'vi.wikipedia')
WINDOW = 12                      # months per window
WINDOWS = 3                      # latest window, the one before, the one before that
MONTHS = WINDOW * WINDOWS
RECENT_DAYS = 60
MIN_VIEWS_YEAR = 30_000          # fame.tsv keeps claims read at least this often per year
MIN_PRESENT = 6                  # months in a top list that give a window its own figure
UNLISTED_SHARE = 0.5             # the bound of a window without figure: this share of the 1000th article's views
MAX_MISSING_MONTHS = 6           # months without data from Wikimedia that we accept per project (en and vi both lack some)
TOKEN_RE = re.compile(r'^[a-z0-9]+$')
MAX_WAIT = 1800                  # longest Retry-After we are willing to sit out, in seconds
SPACING = {'wikimedia.org': 6.0, 'wikipedia.org': 6.0, 'query.wikidata.org': 10.0}   # seconds between two requests to one host

# ---------------------------------------------------------------------------------------------- network

_last_call: dict[str, float] = {}


def read_within(resp, seconds: float) -> bytes:
    """The whole answer, but at most `seconds` in all: the socket timeout of urlopen only limits one wait for data, and a server
    that sends a few bytes now and then would keep a request open for hours."""
    end = time.monotonic() + seconds
    chunks = []
    while True:
        chunk = resp.read(65536)
        if not chunk:
            return b''.join(chunks)
        chunks.append(chunk)
        if time.monotonic() > end:
            raise TimeoutError(f'the answer took more than {seconds:.0f}s')


class NoData(RuntimeError):
    """HTTP 404 from the pageviews API: a valid date for which Wikimedia has no data."""


class Fetcher:
    def __init__(self, cache: Path):
        self.cache = cache
        cache.mkdir(parents=True, exist_ok=True)
        self.requests = 0

    def get_json(self, url: str, accept: str = 'application/json', timeout: int = 120, tries: int = 4):
        return self._json(url, None, accept, timeout, tries)

    def post_json(self, url: str, form: dict[str, str], accept: str = 'application/json', timeout: int = 120, tries: int = 4):
        return self._json(url, urllib.parse.urlencode(form).encode('utf-8'), accept, timeout, tries)

    def _json(self, url: str, body: bytes | None, accept: str, timeout: int, tries: int):
        key = hashlib.sha256(url.encode() + (b'\0' + body if body else b'')).hexdigest()
        path = self.cache / f'{key}.json'
        if path.exists():
            return json.loads(path.read_text(encoding='utf-8'))
        host = urllib.parse.urlparse(url).hostname or ''
        spacing = next((s for h, s in SPACING.items() if host.endswith(h)), 1.0)
        for attempt in range(tries):
            wait = spacing - (time.time() - _last_call.get(host, 0.0))
            if wait > 0:
                time.sleep(wait)
            _last_call[host] = time.time()
            headers = {'User-Agent': UA, 'Accept': accept}
            if body is not None:
                headers['Content-Type'] = 'application/x-www-form-urlencoded'
            req = urllib.request.Request(url, data=body, headers=headers)
            try:
                with urllib.request.urlopen(req, timeout=timeout) as resp:
                    raw = read_within(resp, timeout * 2)
                self.requests += 1
                data = json.loads(raw.decode('utf-8'))
                tmp = path.with_suffix('.tmp')
                tmp.write_bytes(raw)
                tmp.replace(path)
                return data
            except urllib.error.HTTPError as e:
                detail = e.read()[:200]
                if e.code in (429, 500, 502, 503, 504) and attempt < tries - 1:
                    ra = e.headers.get('Retry-After', '')
                    delay = int(ra) + 1 if ra.isdigit() else 20 * (attempt + 1)
                    if delay > MAX_WAIT:
                        raise RuntimeError(f'build_fame: {host} asks to wait {delay}s (HTTP {e.code}), more than {MAX_WAIT}s; try again later') from e
                    print(f'  HTTP {e.code} from {host}; waiting {delay}s as the server asks (try {attempt + 1}/{tries})', flush=True)
                    time.sleep(delay)
                    continue
                if e.code == 404 and b'do not have data' in detail:
                    raise NoData(f'build_fame: no data at Wikimedia for {url[:160]}') from e
                raise RuntimeError(f'build_fame: HTTP {e.code} for {url[:160]}: {detail!r}') from e
            except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
                if attempt < tries - 1:
                    print(f'  {e!r} from {host}; retrying', flush=True)
                    time.sleep(10 * (attempt + 1))
                    continue
                raise RuntimeError(f'build_fame: {e!r} for {url[:160]}') from e
        raise RuntimeError(f'build_fame: gave up on {url[:160]}')


# ---------------------------------------------------------------------------------------------- stage 1: monthly top lists

def months_back(y: int, m: int, n: int) -> list[tuple[int, int]]:
    out = []
    for _ in range(n):
        out.append((y, m))
        m -= 1
        if m == 0:
            y, m = y - 1, 12
    return out[::-1]


Series = list  # of int | None; None = Wikimedia has no data for that month


def top_lists(f: Fetcher) -> tuple[dict[str, dict[str, Series]], dict[str, list], list[str], list[str]]:
    """-> ({project: {title: views in each of the MONTHS months; 0 where the article was not in that month's top 1000; None
    where Wikimedia has no data for the month}}, {project: [views of the 1000th article of each month or None]},
    ['2023-11', ...], ['en.wikipedia 2024-09', ...] the months without data)"""
    today = date.today()
    y, m = (today.year, today.month - 1) if today.month > 1 else (today.year - 1, 12)
    # the newest month is published a day or two after it ends: step back until the server has it
    for _ in range(3):
        url = f'https://wikimedia.org/api/rest_v1/metrics/pageviews/top/en.wikipedia/all-access/{y}/{m:02d}/all-days'
        try:
            f.get_json(url, tries=2)
            break
        except NoData:
            print(f'  top list of {y}-{m:02d} not published yet', flush=True)
            y, m = (y, m - 1) if m > 1 else (y - 1, 12)
    else:
        raise RuntimeError('build_fame: no monthly top list found for the last three months')
    months = months_back(y, m, MONTHS)
    out: dict[str, dict[str, Series]] = {}
    cutoffs: dict[str, list] = {}
    missing: list[str] = []
    for proj in PROJECTS:
        acc: dict[str, Series] = {}
        cuts: list = []
        gaps: list[int] = []
        for i, (yy, mm) in enumerate(months):
            url = f'https://wikimedia.org/api/rest_v1/metrics/pageviews/top/{proj}/all-access/{yy}/{mm:02d}/all-days'
            try:
                arts = f.get_json(url)['items'][0]['articles']
            except NoData:
                print(f'  {proj} {yy}-{mm:02d}: Wikimedia has no data for this month; it is left out, not counted as 0', flush=True)
                missing.append(f'{proj} {yy}-{mm:02d}')
                gaps.append(i)
                cuts.append(None)
                continue
            if len(arts) < 900:
                raise RuntimeError(f'build_fame: only {len(arts)} articles in {proj} {yy}-{mm:02d}')
            cuts.append(min(int(a['views']) for a in arts))
            for a in arts:
                acc.setdefault(a['article'].replace('_', ' '), [0] * MONTHS)[i] = int(a['views'])
        if len(gaps) > MAX_MISSING_MONTHS:
            raise RuntimeError(f'build_fame: {proj} has no data for {len(gaps)} of {MONTHS} months; the source looks broken')
        for series in acc.values():
            for i in gaps:
                series[i] = None
        out[proj] = acc
        cutoffs[proj] = cuts
        print(f'top lists {proj}: {len(acc)} titles over {len(months)} months ({len(gaps)} without data)', flush=True)
    return out, cutoffs, [f'{yy}-{mm:02d}' for yy, mm in months], missing


def window_views(series: Series, cuts: list, w: int) -> int:
    """Views per year in window w (0 = the latest 12 months, 1 = the 12 before, 2 = the 12 before those), from the monthly lists.
    With MIN_PRESENT or more months in a list: 12 x the median month. Otherwise only a bound: the article was below the 1000th
    article, so UNLISTED_SHARE x the median 1000th article's views x 12."""
    lo = MONTHS - WINDOW * (w + 1)
    vals = [v for v in series[lo:lo + WINDOW] if v is not None]
    if sum(1 for v in vals if v > 0) >= MIN_PRESENT:
        return int(12 * statistics.median(vals))
    bound = [c for c in cuts[lo:lo + WINDOW] if c is not None]
    return int(12 * UNLISTED_SHARE * statistics.median(bound))


# ---------------------------------------------------------------------------------------------- stage 2: vital articles

# Only the pages that hold names: people, places, organisations, brands. The pages about biology, physics, mathematics,
# philosophy, history and the arts hold concepts and works, which give no names.
VITAL_PAGES = ['Wikipedia:Vital articles/Level 3'] + [f'Wikipedia:Vital articles/Level 4/{c}' for c in (
    'People', 'Geography', 'Everyday life', 'Technology', 'Society and social sciences')]


def api_url(proj: str, **params) -> str:
    return f'https://{proj}.org/w/api.php?' + urllib.parse.urlencode({'format': 'json', 'formatversion': '2', **params})


def vital_titles(f: Fetcher) -> list[str]:
    seen: dict[str, None] = {}
    for page in VITAL_PAGES:
        d = f.get_json(api_url('en.wikipedia', action='parse', page=page, prop='links', redirects='1'))
        if 'error' in d:
            raise RuntimeError(f'build_fame: {page}: {d["error"]}')
        n0 = [x['title'] for x in d['parse']['links'] if x['ns'] == 0 and x.get('exists', True)]
        for t in n0:
            seen[t] = None
        print(f'vital {page}: {len(n0)} links', flush=True)
    return list(seen)


def brand_titles(f: Fetcher) -> list[str]:
    q = ('SELECT ?t WHERE { ?i wdt:P31 wd:Q431289; wikibase:sitelinks ?s. FILTER(?s >= 8) '
         '?a schema:about ?i; schema:isPartOf <https://en.wikipedia.org/>; schema:name ?t. }')
    d = f.get_json('https://query.wikidata.org/sparql?format=json&query=' + urllib.parse.quote(q),
                   accept='application/sparql-results+json')
    titles = [b['t']['value'] for b in d['results']['bindings']]
    print(f'Wikidata brands with 8+ editions: {len(titles)}', flush=True)
    return titles


# Wikidata classes whose articles give names (brands, apps, games, characters) but are not in the monthly top lists: [class id, English label
# that the id must have, least number of Wikipedia editions]. Only the items that exist in many languages are candidates.
CANDIDATE_CLASSES = [
    ('Q4830453', 'business', 40), ('Q6881511', 'enterprise', 40), ('Q783794', 'company', 40), ('Q891723', 'public company', 30),
    ('Q167270', 'trademark', 20), ('Q620615', 'mobile app', 15), ('Q35127', 'website', 30), ('Q7889', 'video game', 40),
    ('Q7058673', 'video game series', 20), ('Q196600', 'media franchise', 20), ('Q95074', 'character', 60),
]


def class_titles(f: Fetcher) -> tuple[list[str], list[str]]:
    """-> (English article titles of the items of CANDIDATE_CLASSES with enough editions, classes that were not answered). One
    query for all the classes: the Wikidata Query Service answers a client without contact data only a few queries per hour
    (HTTP 429, Retry-After 1000 s), so one query per class would take hours. If it cannot answer, the classes are reported as not
    answered and left out, and the rest of the build goes on."""
    ids = ' '.join(f'wd:{c}' for c, _, _ in CANDIDATE_CLASSES)
    d = f.get_json('https://query.wikidata.org/sparql?format=json&query=' + urllib.parse.quote(
        'SELECT ?c ?l WHERE { VALUES ?c { ' + ids + ' } ?c rdfs:label ?l. FILTER(LANG(?l) = "en") }'), accept='application/sparql-results+json')
    labels = {b['c']['value'].rsplit('/', 1)[1]: b['l']['value'] for b in d['results']['bindings']}
    for cid, label, _ in CANDIDATE_CLASSES:
        if label not in labels.get(cid, '').lower():
            raise RuntimeError(f'build_fame: Wikidata class {cid} is "{labels.get(cid)}", not "{label}"')
    pairs = ' '.join(f'(wd:{cid} {least})' for cid, _, least in CANDIDATE_CLASSES)
    q = ('SELECT DISTINCT ?t WHERE { VALUES (?c ?least) { ' + pairs + ' } ?i wdt:P31 ?c; wikibase:sitelinks ?s. FILTER(?s >= ?least) '
         '?a schema:about ?i; schema:isPartOf <https://en.wikipedia.org/>; schema:name ?t. }')
    try:
        d = f.get_json('https://query.wikidata.org/sparql?format=json&query=' + urllib.parse.quote(q), accept='application/sparql-results+json', timeout=100, tries=2)
    except RuntimeError as e:
        failed = [label for _, label, _ in CANDIDATE_CLASSES]
        print(f'  Wikidata classes: not answered ({str(e)[:140]}); left out: {", ".join(failed)}', flush=True)
        return [], failed
    titles = list(dict.fromkeys(b['t']['value'] for b in d['results']['bindings']))
    print(f'  Wikidata classes ({len(CANDIDATE_CLASSES)}): {len(titles)} articles', flush=True)
    return titles, []


# ---------------------------------------------------------------------------------------------- stage 3: what is each article

def wiki_url(proj: str, title: str) -> str:
    """The IRI under which Wikidata stores the article (accents and other special characters percent-encoded)."""
    return f'https://{proj}.org/wiki/' + urllib.parse.quote(title.replace(' ', '_'), safe=';@$!*(),/~:')


class TitleCache:
    """What Wikidata and the daily-views API said about each title, kept per title in the cache folder, so that a longer or
    reordered list of titles asks only for the titles never answered. It starts from the raw answers already in the cache."""

    def __init__(self, cache: Path):
        self.path = cache / 'titles.json'
        if self.path.exists():
            d = json.loads(self.path.read_text(encoding='utf-8'))
        else:
            d = self._seed(cache)
        self.classified: dict[str, dict | None] = d['classified']      # "proj|title" -> {qid, sl, label, classes} or None (asked, not known)
        self.daily: dict[str, list] = d['daily']                # title -> daily views of the last 60 days (empty: none)

    @staticmethod
    def _seed(cache: Path) -> dict:
        classified: dict[str, dict | None] = {}
        daily: dict[str, list] = {}
        for p in cache.glob('*.json'):
            if p.name == 'titles.json':
                continue
            try:
                d = json.loads(p.read_text(encoding='utf-8'))
            except ValueError:
                continue
            if isinstance(d, dict) and isinstance(d.get('results'), dict) and 'bindings' in d['results']:
                for b in d['results']['bindings']:
                    if 'a' not in b or 'item' not in b or 'sl' not in b:
                        continue
                    u = urllib.parse.urlparse(b['a']['value'])
                    if not u.path.startswith('/wiki/') or not (u.hostname or '').endswith('.wikipedia.org'):
                        continue
                    proj = (u.hostname or '')[:-len('.org')]
                    title = urllib.parse.unquote(u.path[len('/wiki/'):]).replace('_', ' ')
                    classified[f'{proj}|{title}'] = {'qid': b['item']['value'].rsplit('/', 1)[1], 'sl': int(b['sl']['value']),
                                                     'label': b.get('lab', {}).get('value', ''), 'classes': b.get('classes', {}).get('value', '')}
            elif isinstance(d, dict) and isinstance(d.get('query'), dict) and 'pages' in d['query']:
                for pg in d['query']['pages']:
                    vals = [v for v in (pg.get('pageviews') or {}).values() if v is not None]
                    if vals:
                        daily.setdefault(pg['title'], []).extend(vals)
        return {'classified': classified, 'daily': daily}

    def save(self) -> None:
        tmp = self.path.with_suffix('.tmp')
        tmp.write_text(json.dumps({'classified': self.classified, 'daily': self.daily}), encoding='utf-8')
        tmp.replace(self.path)


def classify_titles(f: Fetcher, tc: TitleCache, proj: str, titles: list[str]) -> dict[str, dict]:
    """-> {title: {qid, sl, label, classes}} for the articles Wikidata knows. 'classes' are the English labels of the
    "instance of" values joined with |, sl is the number of Wikipedia editions, label the English name of the item."""
    todo = [t for t in titles if f'{proj}|{t}' not in tc.classified]
    by_url = {wiki_url(proj, t): t for t in todo}
    urls = list(by_url)
    size = 200
    for i in range(0, len(urls), size):
        chunk = urls[i:i + size]
        q = ('SELECT ?a ?item ?sl ?lab (GROUP_CONCAT(DISTINCT ?cl; separator="|") AS ?classes) WHERE { '
             'VALUES ?a { ' + ' '.join(f'<{u}>' for u in chunk) + ' } ?a schema:about ?item . ?item wikibase:sitelinks ?sl . '
             'OPTIONAL { ?item rdfs:label ?lab . FILTER(LANG(?lab) = "en") } '
             'OPTIONAL { ?item wdt:P31 ?c . ?c rdfs:label ?cl . FILTER(LANG(?cl) = "en") } '
             '} GROUP BY ?a ?item ?sl ?lab')
        d = f.post_json('https://query.wikidata.org/sparql', {'query': q, 'format': 'json'},
                        accept='application/sparql-results+json', tries=6)
        got = set()
        for b in d['results']['bindings']:
            title = by_url.get(b['a']['value'])
            if title is None:
                raise RuntimeError(f'build_fame: Wikidata answered an article we did not ask for: {b["a"]["value"]}')
            tc.classified[f'{proj}|{title}'] = {'qid': b['item']['value'].rsplit('/', 1)[1], 'sl': int(b['sl']['value']),
                                                'label': b.get('lab', {}).get('value', ''), 'classes': b.get('classes', {}).get('value', '')}
            got.add(title)
        for u in chunk:
            if by_url[u] not in got:
                tc.classified.setdefault(f'{proj}|{by_url[u]}', None)
        tc.save()
        print(f'  Wikidata {proj}: {min(i + size, len(urls))}/{len(urls)} new articles asked', flush=True)
    return {t: known for t in titles if (known := tc.classified.get(f'{proj}|{t}'))}


def daily_views(f: Fetcher, tc: TitleCache, titles: list[str]) -> dict[str, list[int]]:
    """-> {title: daily views of the last 60 days} from the MediaWiki API (50 titles per request)."""
    todo = [t for t in titles if t not in tc.daily]
    for i in range(0, len(todo), 50):
        chunk = todo[i:i + 50]
        got: dict[str, list[int]] = {t: [] for t in chunk}
        cont: dict = {}
        while True:
            d = f.get_json(api_url('en.wikipedia', action='query', prop='pageviews', titles='|'.join(chunk), pvipdays=str(RECENT_DAYS), **cont))
            for p in d.get('query', {}).get('pages', []):
                vals = [v for v in (p.get('pageviews') or {}).values() if v is not None]
                if vals and p['title'] in got:
                    got[p['title']].extend(vals)
            if 'continue' not in d:
                break
            cont = d['continue']
        tc.daily.update(got)
        tc.save()
        print(f'  daily views: {min(i + 50, len(todo))}/{len(todo)} new titles', flush=True)
    return {t: tc.daily[t] for t in titles if tc.daily.get(t)}


# ---------------------------------------------------------------------------------------------- stage 4: names from titles

def words_re(*words: str) -> re.Pattern:
    return re.compile(r'\b(?:' + '|'.join(words) + r')\b')


CHAR_CLASS = words_re('fictional human', 'fictional character', 'film character', 'comics character', 'video game character',
                      'literary character', 'anime character', 'animated character', 'deity', 'mythical creature',
                      'god of', 'goddess', 'legendary creature', 'supernatural being', 'superhero', 'greek deity',
                      'norse deity', 'egyptian deity', 'hindu deity')
ORG_CLASS = words_re('business', 'company', 'enterprise', 'corporation', 'organi[sz]ation', 'brand', 'bank', 'exchange',
                     'university', 'college', 'football club', 'sports club', 'sports team', 'musical group', 'band',
                     'record label', 'political party', 'news agency', 'television network', 'television channel',
                     'radio station', 'airline', 'law firm', 'startup', 'conglomerate', 'website', 'search engine',
                     'social network', 'online service', 'mobile app', 'software', 'operating system',
                     'video game developer', 'video game publisher', 'video game franchise', 'publisher', 'manufacturer',
                     'retailer', 'restaurant chain', 'supermarket', 'newspaper', 'magazine', 'cryptocurrency',
                     'stablecoin', 'trademark', 'media franchise', 'programming language', 'web browser',
                     'identity provider', 'technology company', 'organization')
PLACE_CLASS = words_re('city', 'town', 'village', 'human settlement', 'country', 'sovereign state', 'state of',
                       'province', 'region', 'county', 'island', 'river', 'mountain', 'lake', 'sea', 'ocean',
                       'continent', 'capital', 'municipality', 'district', 'prefecture', 'territory', 'archipelago',
                       'peninsula', 'desert', 'metropolis', 'megacity', 'big city', 'commune', 'borough', 'canton',
                       'department', 'federal subject', 'national park', 'volcano', 'bay', 'strait', 'gulf', 'valley',
                       'waterfall', 'state of the united states', 'autonomous region')
NOT_A_NAME = words_re('disambiguation page', 'list article', 'category', 'template', 'calendar year', 'film', 'album',
                      'song', 'single', 'television series', 'episode', 'event', 'election', 'war', 'battle',
                      'season', 'tournament', 'championship', 'recurring sporting event', 'scientific journal',
                      'poem', 'novel', 'book', 'painting', 'taxon', 'species', 'genus', 'disease', 'syndrome', 'holiday')
LEGAL_END = {'inc', 'incorporated', 'corp', 'corporation', 'co', 'ltd', 'limited', 'llc', 'plc', 'ag', 'sa', 'nv', 'gmbh', 'lp'}
GENERIC_END = {'inc', 'incorporated', 'corp', 'corporation', 'company', 'co', 'ltd', 'limited', 'llc', 'plc', 'group',
               'holdings', 'holding', 'technologies', 'technology', 'systems', 'platforms', 'international', 'industries',
               'enterprises', 'partners', 'fc', 'afc', 'cf', 'sc', 'ag', 'sa', 'nv', 'gmbh', 'city', 'county', 'state',
               'province', 'island', 'islands', 'republic', 'kingdom', 'network', 'networks', 'labs', 'foundation',
               'exchange', 'airlines', 'motors', 'bank', 'university', 'college', 'band', 'brand', 'app', 'software'}
PERSON_STRIP = {'jr', 'sr', 'ii', 'iii', 'iv', 'vi', 'vii', 'viii', 'ix', 'x', 'sir', 'dr', 'mr', 'mrs', 'ms', 'saint', 'st'}
ROMAN = {'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x', 'xi', 'xii', 'xiii', 'xiv', 'xv', 'xvi'}
PARTICLES = {'van', 'von', 'de', 'da', 'di', 'del', 'della', 'der', 'den', 'ten', 'ter', 'le', 'la', 'du', 'bin', 'ibn', 'al', 'el', 'mc', 'mac', 'dos', 'das', 'des', 'af', 'st'}


def fold(s: str) -> str:
    s = s.replace('đ', 'd').replace('Đ', 'D').replace('ø', 'o').replace('Ø', 'O').replace('ł', 'l').replace('Ł', 'L')
    s = s.replace('ß', 'ss').replace('æ', 'ae').replace('Æ', 'AE').replace('œ', 'oe').replace('Œ', 'OE')
    return ''.join(c for c in unicodedata.normalize('NFKD', s) if unicodedata.category(c) != 'Mn')


def words_of(title: str) -> list[str]:
    t = title
    while True:                                    # "(musician)", "(company)", "(disambiguation)"
        n = re.sub(r'\s*\([^()]*\)\s*$', '', t)
        if n == t:
            break
        t = n
    t = t.split(',')[0]                            # "Tesla, Inc." -> "Tesla";  "Paris, Texas" -> "Paris"
    out = []
    for w in t.split():
        w = re.sub(r'[^a-z0-9]', '', fold(w).lower())
        if w:
            out.append(w)
    while len(out) > 1 and out[-1] in LEGAL_END:   # "Tesla, Inc." and "Apple Inc."
        out.pop()
    return out


def qualified(title: str) -> bool:
    """A title with something after the name: "Drake (musician)", "John, King of England". Such a name is not the main
    meaning of the word on Wikipedia."""
    return bool(re.search(r'\([^()]*\)\s*$', title)) or ',' in title


def kind_of(classes: str) -> str:
    if {'human', 'human whose existence is disputed', 'pseudonym'} & set(classes.split('|')):
        return 'person'
    if CHAR_CLASS.search(classes):
        return 'char'
    if NOT_A_NAME.search(classes) and not ORG_CLASS.search(classes) and not PLACE_CLASS.search(classes):
        return 'other'
    if ORG_CLASS.search(classes) and not re.search(r'disambiguation|list article', classes):
        return 'org'
    if PLACE_CLASS.search(classes) and not re.search(r'disambiguation|list article', classes):
        return 'place'
    return 'other'


def tokens_for(kind: str, words: list[str], common_given: set[str], common_surname: set[str], everyday: set[str] | frozenset[str] = frozenset()) -> list[tuple[str, str]]:
    """-> [(token, how)] where how is name | surname | given | joined."""
    out: list[tuple[str, str]] = []
    if not words:
        return out
    if kind == 'person':
        ws = [w for w in words if w not in PERSON_STRIP] or words
        regnal = len(words) > 1 and words[-1] in ROMAN
        if len(ws) == 1:
            if not regnal:
                out.append((ws[0], 'name'))
        else:
            last = ws[-1]
            out.append((last, 'surname'))
            if len(ws) >= 3 and ws[-2] in PARTICLES:
                out.append((ws[-2] + last, 'surname'))
            first = ws[0]
            if first not in common_given and first not in common_surname and not regnal:
                out.append((first, 'given'))
            if len(ws) <= 4:
                out.append((''.join(ws), 'joined'))
        return out
    core = list(words)
    while len(core) > 1 and core[-1] in GENERIC_END:
        core.pop()
    # "United Airlines" and "United Kingdom" are not "united": a word left alone by stripping a generic word is credited
    # only when it is not an everyday word (a title that is one word to begin with is always credited)
    if len(core) == 1 and (len(words) == 1 or core[0] not in everyday):
        out.append((core[0], 'name'))
    elif 2 <= len(core) <= 4:
        out.append((''.join(core), 'joined'))
    if core != words and 2 <= len(words) <= 4:
        out.append((''.join(words), 'joined'))
    return out


def extract(records: list[dict], common_given: set[str], common_surname: set[str], everyday: set[str]) -> list[tuple]:
    """-> one row per (token, how, article): every claim, not only the best one: build.mjs divides the fame of a token among
    the articles that claim it."""
    rows: dict[tuple[str, str, str, str], tuple] = {}
    for r in records:
        if r['kind'] == 'other' or r['recent'] < MIN_VIEWS_YEAR:
            continue
        for tok, how in tokens_for(r['kind'], r['words'], common_given, common_surname, everyday):
            if not TOKEN_RE.match(tok) or not (3 <= len(tok) <= 30) or tok.isdigit():     # numbers are scored by their own rules
                continue
            mono = 1 if how == 'name' and not qualified(r['title']) else 0
            key = (tok, how, r['proj'], r['title'])
            rows[key] = (tok, how, r['kind'], r['proj'][:2], r['title'], r['qid'], r['sl'], r['recent'], r['w1'], r['w2'], r['months'], mono)
    return sorted(rows.values(), key=lambda x: (x[0], x[1], -x[7], x[3], x[4]))


# ---------------------------------------------------------------------------------------------- main

EVERYDAY_ZIPF = 4.0     # an English word this common (will, bill, united, rose...) is not credited as a given name or a brand


def read_common_names() -> tuple[set[str], set[str], set[str]]:
    """-> (first names too common to carry one person's fame, surnames too common for the same, everyday English words):
    the commonest US first names and surnames, and the words of source/en.tsv with zipf 4.0 or more."""
    people = OUT / 'people.tsv'
    words = OUT / 'en.tsv'
    for need in (people, words):
        if not need.exists():
            raise FileNotFoundError(f'build_fame: {need} is missing; run build_words.py and build_sources.py first')
    given: set[str] = set()
    sur: set[str] = set()
    everyday: set[str] = set()
    for line in people.read_text(encoding='utf-8').splitlines():
        kind, name, rank = line.split('\t')[:3]
        if kind == 'first' and int(rank) <= 2500:
            given.add(name)
        elif kind == 'last' and int(rank) <= 1500:
            sur.add(name)
    for line in words.read_text(encoding='utf-8').splitlines():
        w, z = line.split('\t')[:2]
        if float(z) >= EVERYDAY_ZIPF:
            everyday.add(w)
    return given | everyday, sur, everyday


MIN_MONTHS_FOR_FLOOR = 8       # an article that was in 8 or more of the 12 latest monthly lists needs no daily figures
MIN_SITELINKS_FOR_RATE = 15    # nor does an article with few language editions (it cannot be famous worldwide)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument('--cache', default=str(Path(tempfile.gettempdir()) / 'ins-name-score-cache'))
    ap.add_argument('--no-classes', action='store_true', help='do not ask Wikidata for the articles of the classes in CANDIDATE_CLASSES')
    args = ap.parse_args()
    f = Fetcher(Path(args.cache))
    given, sur, everyday = read_common_names()

    tops, cutoffs, months, missing = top_lists(f)
    cand: dict[str, list[str]] = {p: list(tops[p]) for p in PROJECTS}
    cand['en.wikipedia'] += vital_titles(f) + brand_titles(f)
    class_failed: list[str] = []
    class_state = 'skipped (--no-classes)'
    if not args.no_classes:
        extra, class_failed = class_titles(f)
        cand['en.wikipedia'] += extra
        class_state = 'read' if not class_failed else 'partly read'
    for proj in PROJECTS:
        cand[proj] = [t for t in dict.fromkeys(cand[proj]) if ':' not in t and not t.lower().startswith(('list of ', 'lists of '))]
        print(f'candidates {proj}: {len(cand[proj])}', flush=True)

    tc = TitleCache(f.cache)
    known = {proj: classify_titles(f, tc, proj, cand[proj]) for proj in PROJECTS}
    records: list[dict] = []
    for proj in PROJECTS:
        for title, w in known[proj].items():
            kind = kind_of(w['classes'])
            if kind != 'other':
                series = tops[proj].get(title) or [0] * MONTHS
                for i, c in enumerate(cutoffs[proj]):          # a month without data is without data for every title
                    if c is None:
                        series = series[:i] + [None] + series[i + 1:]
                latest = [v for v in series[MONTHS - WINDOW:] if v is not None]
                floor = int(12 * statistics.median(latest))
                records.append({'proj': proj, 'title': title, 'kind': kind, 'sl': w['sl'], 'label': w['label'], 'qid': w['qid'],
                                'recent': floor, 'floor': floor, 'months': sum(1 for v in latest if v),
                                'w1': window_views(series, cutoffs[proj], 1), 'w2': window_views(series, cutoffs[proj], 2)})
    print('names by kind: ' + ', '.join(f'{k} {sum(1 for r in records if r["kind"] == k)}' for k in ('person', 'org', 'place', 'char')), flush=True)

    # the present reading rate, for the English articles that the monthly lists do not cover well
    need = [r['title'] for r in records if r['proj'] == 'en.wikipedia' and r['months'] < MIN_MONTHS_FOR_FLOOR and r['sl'] >= MIN_SITELINKS_FOR_RATE]
    print(f'daily views wanted for {len(need)} English articles', flush=True)
    daily = daily_views(f, tc, need)
    for r in records:
        vals = daily.get(r['title'])
        if r['proj'] == 'en.wikipedia' and vals and len(vals) >= 20:
            r['recent'] = max(r['floor'], int(365 * statistics.median(vals)))
        # Vietnamese articles: the floor only (the monthly lists), no daily figures
        name_source = r['title'] if r['proj'] == 'en.wikipedia' else (r['label'] or r['title'])
        r['words'] = words_of(name_source)

    rows = extract(records, given, sur, everyday)
    tokens = len({r[0] for r in rows})
    if tokens < 2000:
        raise RuntimeError(f'build_fame: only {tokens} name tokens; the sources look incomplete')
    OUT.mkdir(parents=True, exist_ok=True)
    tmp = OUT / 'fame.tsv.tmp'
    with open(tmp, 'w', encoding='utf-8') as fh:
        fh.writelines('\t'.join(str(x) for x in row) + '\n' for row in rows)
    tmp.replace(OUT / 'fame.tsv')
    meta_path = OUT / 'sources.json'
    meta = json.loads(meta_path.read_text(encoding='utf-8')) if meta_path.exists() else {}
    meta['fame'] = {'months': f'{months[0]}..{months[-1]}', 'windows': WINDOWS, 'projects': list(PROJECTS), 'user_agent': UA,
                    'months_without_data': missing, 'class_candidates': class_state, 'class_candidates_not_answered': class_failed,
                    'candidates': {p: len(cand[p]) for p in PROJECTS}, 'articles_with_names': len(records), 'claims': len(rows), 'tokens': tokens,
                    'daily_views_for': len(need), 'read_at': datetime.now(UTC).strftime('%Y-%m-%dT%H:%MZ'), 'requests': f.requests}
    meta_path.write_text(json.dumps(meta, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(meta['fame']))


if __name__ == '__main__':
    try:
        main()
    except (RuntimeError, FileNotFoundError, ValueError) as err:
        sys.exit(str(err))
