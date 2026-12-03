/* Step 2 of the name-score build: from the source files and the curated lists, write
 *   tools/name-score/score-data.mjs          the data score.mjs needs (embedded in the game, kept small)
 *   data/name-scores/scores-<g>.csv           every meaningful name of each length, ranked (g = 1..6, 7plus)
 *   data/name-scores/build-info.json          counts, distributions and examples, for docs and checks
 * Run: node tools/name-score/build.mjs   (after build_words.py, build_sources.py and build_fame.py; see rebuild.sh)
 *
 * The scoring rules live in score-engine.mjs; this script only gathers data, finds every meaningful name,
 * ranks each length and turns the ranks into score thresholds. Owner overrides (data/name-scores/
 * overrides.csv) and real-world signals (data/name-scores/signals.csv) are applied here, last.
 *
 * WEIGHTS below is the one place where the points of the theme lists are set (InterLink, coins, famous names,
 * stock tickers, places, tech terms, people). Nothing in this file gives a bonus to one particular name: a name gets
 * points because of the list it is in (and, for coins, places and famous names, because of its rank, its size or
 * how often people read about it). Only data/name-scores/overrides.csv, which belongs to the owner, pins single names.
 */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createScorer, MIN_SCORE, MAX_LEN} from './score-engine.mjs';

export const VERSION = '1.4.0';          // bump on every change of rules, lists or sources; add a CHANGELOG line
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const SRC = path.join(ROOT, 'data', 'name-scores', 'source');
const OUT = path.join(ROOT, 'data', 'name-scores');
const DATA_FILE = path.join(HERE, 'score-data.mjs');
const LIST_DIR = path.join(HERE, 'lists');
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const NAME_RE = /^[a-z0-9]+$/;

/* ---------- the weights (points of the raw value; the raw value of the best names of a length is about 45-55) ---------- */
export const WEIGHTS = {
  // InterLink names, a fixed level per group (lists/interlink.txt says which group a word is in). `core` is above
  // everything else, so itl, itlg, itlx, vitlg and interlink lead their lengths; the rest sits in the top region.
  interlink: {core: 90, product: 40, word: 28, related: 18},
  // Crypto words, exchanges, protocols, people (lists/crypto.txt says which group a word is in).
  // `founder`: the two people who made the biggest coins (about a coin of rank 2-3). `core`: the words of the trade that everybody
  // knows (crypto, token, wallet, block, chain, coin...), as much as the founders, about a coin of the top 10 (1.3.0: 34 -> 44).
  crypto: {founder: 44, core: 44, major: 32, common: 24, minor: 16, niche: 10},
  // A coin by CoinGecko market-cap rank r (1 = Bitcoin): max(floor, top - slope * log10(r)). Its ticker and its name get the
  // same points; tickers of 1-2 letters are capped because they collide with initials and other abbreviations, and
  // words of 5 or more letters get `longBonus` (a long name points at the coin, a short ticker is often a common word).
  coin: {top: 58, slope: 14, floor: 10, shortCap: 20, longBonus: 4},
  // An exchange by CoinGecko trust rank (1 = best): the same curve, a little lower at the top.
  exchange: {top: 52, slope: 14, floor: 10, longBonus: 4},
  // Numbers: the repeats of 3 to 6 digits (111...999, 1111...9999, 88888, 888888) are the best names of the two Clubs and their longer
  // kin; this keeps them at the top of their length when coins, brands and famous names come in (the owner: the nice numbers stay
  // at the top). 1.2.0: 4 points for 3 and 4 digits; 1.3.0: 7 points for 3 to 6 digits.
  numbers: {clubRepeat: 7},
  // AI and new technology (lists/ai.txt): the labs, models and apps everybody knows, then the rest of the notable ones.
  ai: {leader: 34, major: 26},
  // Brands, games, apps (lists/brands.txt): the global top, the other big ones, the regional ones (Vietnam, South-East Asia).
  brands: {global: 36, major: 28, regional: 36},
  // Celebrities (lists/celeb.txt): the people known all over the world (global: as much as the best a person can get from the reading
  // statistics), then stars of K-pop and of Asia, creators of the new platforms.
  celeb: {global: 42, major: 30, notable: 24},
  // The web, from the Tranco list (source/web.tsv): the label before the public suffix, by its best rank r over all suffixes and by
  // the number s of different suffixes it is a top site under (a global brand is under many): top - slope * log10(r) +
  // suffixPerDecade * log10(s), at most max. Only labels of a-z with a vowel (not gwfb, fbcdn), `minLength`-`maxLength` letters (the labels of two
  // letters are short links and country codes: wa, mi), not content-delivery or
  // DNS names (cdn, dns, img, waf at the end), best rank up to `maxRank`. Beyond the `corroboratedFrom` best sites a label counts only if it is
  // a site known in `minSuffixes` suffixes or more, or a word of the frequency list (zipf `minZipf`): the Tranco list does not say what a site is, and
  // the less visited ones are full of sites that no pack should name.
  web: {top: 46, slope: 6, suffixPerDecade: 3, max: 50, maxRank: 100000, minLength: 3, maxLength: 10, corroboratedFrom: 5000, minSuffixes: 2, minZipf: 2.5},
  // A name that every other use shares (an everyday English word, or one of the commonest first names or surnames) is worth less as a
  // brand: the points of the web and of the brand list are multiplied by `factor`.
  shared: {zipf: 4.4, nameRank: 1000, factor: 0.6},
  // Fame of a token = the best claim on it. A claim is an article that gives the token (build_fame.py): its views per year, steady
  // (the median of the last three 12-month windows, and never more than the last one), at most `viewsPerEdition` for each language edition
  // the article exists in (an article read far more than its worldwide notability explains is not fame), times `viFactor` for a
  // Vietnamese article (vi.wikipedia is read about that much less than en.wikipedia). Points = perDecade * log10(views / floorViews),
  // at most max, by kind of article. A given name alone ("elon") is worth `givenPenalty` points less than the surname or the whole name.
  // A token shared by several articles gives each of them only its share of the views: the article's own views divided by those of all
  // the articles of the same kind that give the token and, for a person, by the views that ordinary bearers of the name are worth
  // (`bearerViews` per year for each of them, counted from the US census 1990 share of the name times `population`): a surname
  // carried by one famous person keeps its fame (musk, obama), a name carried by thousands of ordinary people does not (john, brown).
  // A title that is the token alone ("Madonna", not "Drake (musician)") is the main meaning of the word and is not divided.
  // Names of fewer than `minLength` characters are abbreviations and tickers, not read as the name of a person.
  fame: {floorViews: 30000, viewsPerEdition: 50000, givenPenalty: 6, viFactor: 10, minLength: 4, bearerViews: 100, population: 250e6,
    kinds: {person: {perDecade: 14, max: 40, perEdition: 30000}, org: {perDecade: 17, max: 46}, place: {perDecade: 12, max: 34}, char: {perDecade: 15, max: 40}}},
  // Stocks (NASDAQ, NYSE...): the ticker, and the first word of the company name for brands that are not everyday words.
  stock: {sp500: 20, listed: 12, shortCap: 16, brandSp500: 18, brand: 8, brandMaxZipf: 3.5},
  // Cities: base + perDecade * log10(population / 1,000,000), at least floor, at most max; a capital and a Vietnamese city get more.
  city: {base: 16, perDecade: 8, floor: 6, max: 26, capital: 4, vn: 6, vnProvince: 18},
  // Tech terms: Stack Overflow tags by number of questions, PyPI packages by place in the download list.
  tech: {tagFloor: 500, tagPerDecade: 6, tagMax: 14, pypiTop: 12, pypiMid: 8, pypiRest: 5},
  // People: first names by place in the census list, surnames likewise; names found in the lists of several countries.
  names: {first: [[100, 18], [500, 14], [1500, 10], [2500, 6], [1e9, 4]],      // [last place, points]
    last: [[100, 10], [500, 7], [1500, 4], [5000, 3], [1e9, 2]],
    first2: 3, last2: 2, firstKept: 6000, lastKept: 20000},
  // Names of letters AND digits (cr7, ps5, f35...): lists/mixed.txt, by hand, in three groups by how far the name is known: all over the world (cr7,
  // ps5, gta5, mp3, ak47, f35), by nearly everybody in its field (xbox360, h264, a320, m16), by the fans (l33t, s2000). The points of the list are one more
  // source for the theme (`cat`) of the name: the larger of them and of the best other theme counts, and the smaller counts `agree` of its points on top
  // (alnum below): web3 is a crypto term and a famous code, and both say so, but added in full they would put "psp" above "bnb".
  mixed: {global: 36, major: 28, notable: 22},
  // What Wikipedia says about a code of letters and digits (source/mixed.tsv, build_mixed.py): where "PS5" leads and how many people read the page it
  // leads to in a year (the median of three days x 365). Points = perDecade * log10(views / floor), at most max, and a code needs `min` points to be
  // a name. A code that only redirects ("PS5" -> "PlayStation 5") counts the views of its page up to `ratio` times the views of the code itself, so
  // that a redirect nobody uses is no name. These points join lists/mixed.txt in the one list `mixed`: a name that is in both has the larger of the two.
  alnum: {floor: 30000, perDecade: 17, max: 36, min: 16, ratio: 300, agree: 0.25},
  // Lucky numbers (lists/lucky.txt): what the number adds to the strength of the word it is paired with (see pair).
  lucky: {top: 14, high: 12, good: 8},
  // A name that is a famous word and a lucky number, in either order (pay999, 888bet, vip168, a888, vn888): a rule of the engine, not a list
  // (score-engine.mjs, pairPoints). Points = strength of the word + luck of the number - `orderPenalty` when the number comes first - `lambda` per
  // character beyond `free` (a short name is worth more than a long one); above `cap` only `over` of the excess counts, so that such a name stays
  // below the top of its length. The strength of a word is its best points in the lists that name something people put a lucky number on (money,
  // payment, crypto, games, brands, country codes, Vietnamese lucky words), each list with its weight in `lists`: the 16-point given names and
  // surnames of vn.txt stay below `sMin`, so they are not paired. The lists in `damped` hold everyday words by chance (a coin called "night", a
  // celebrity called "cash"): an everyday English word (zipf `everydayZipf` or more) counts `damp` of its points there. Function words, sensitive
  // words and words that start or end with a sensitive word count for nothing. A word needs `sMin` to count; a single letter is worth `single`.
  // A pair needs `min` points to be a name: this threshold keeps the number of these names within the size that index.html can carry (it is set so
  // that the page stays more than 20 KB under its limit of 2,000,000 bytes).
  pair: {lists: {finance: 1.0, game: 1.0, crypto: 0.9, currency: 0.9, interlink: 1.0, ai: 0.5, abbr: 0.4, country: 1.2, vn: 0.7, brands: 0.5, fameorg: 0.45, coins: 0.45, web: 0.4, celeb: 0.3},
    damped: ['coins', 'web', 'celeb'], damp: 0.2, everydayZipf: 4.4, sMin: 12, single: 18, maxLetters: 12, orderPenalty: 2, lambda: 1.3, free: 5, cap: 28, over: 0.3, min: 25},
};
const GROUPS = {interlink: WEIGHTS.interlink, crypto: WEIGHTS.crypto, ai: WEIGHTS.ai, brands: WEIGHTS.brands, celeb: WEIGHTS.celeb, mixed: WEIGHTS.mixed, lucky: WEIGHTS.lucky};   // list name -> its `@group` names

// English words kept per length (zipf). Lower thresholds for short names: they are scarce and valuable.
// These also keep the embedded data under the size limit.
const MIN_ZIPF = {2: 0, 3: 1.2, 4: 1.7, 5: 2.1, 6: 2.6, 7: 3.2, long: 3.8};   // 1.2.0: 5 and 6 characters lowered by 0.2 (more names, 600 KB limit)
const MAX_WORD_LEN = 30;
const VI_MIN_ZIPF = 2.0;
const MAX_DATA_BYTES = 900 * 1024;       // the owner's limit for the embedded data (400 KB in 1.1.0, 600 KB in 1.2.0, 900 KB in 1.3.0)
// Score bands by position among the meaningful names of one length: [fraction from the top, best, worst score]
export const BANDS = [[0.01, 99, 80], [0.05, 79, 65], [0.25, 64, 50], [1.0, 49, 40]];
const POOL_MIN = 3000;                   // lengths whose remaining names are fewer than this share one score scale
const SIGNAL_WEIGHTS = {sales_itl: 4, registrations: 3};   // points per x10 of the signal (log10(1 + value))
const FLAG_LISTS = new Set(['trademark', 'weak', 'sensitive']);

function fail(msg) { throw new Error(`build.mjs: ${msg}`); }

/* ---------- inputs ---------- */
function readTsv(file) {
  if (!fs.existsSync(file)) fail(`missing ${file}; run build_words.py / build_sources.py / build_fame.py first`);
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => l.split('\t'));
}

/* A list file: words separated by spaces. `@bonus N` sets the points of the words that follow, `@group G` sets them from
 * WEIGHTS (the group G of this list), `word:N` gives one word its own points. # starts a comment. */
function readListFile(file, name) {
  const words = new Map();
  let bonus = FLAG_LISTS.has(name) ? 0 : null;
  fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    const s = line.replace(/#.*/, '').trim();
    if (!s) return;
    if (s.startsWith('@bonus')) {
      bonus = Number(s.split(/\s+/)[1]);
      if (!Number.isFinite(bonus)) fail(`${file}:${i + 1}: bad @bonus line`);
      return;
    }
    if (s.startsWith('@group')) {
      const g = s.split(/\s+/)[1];
      bonus = GROUPS[name]?.[g];
      if (!Number.isFinite(bonus)) fail(`${file}:${i + 1}: group "${g}" is not in WEIGHTS.${name}`);
      return;
    }
    for (const tok of s.split(/\s+/)) {
      const [w, b] = tok.split(':');
      const v = b === undefined ? bonus : Number(b);
      if (!NAME_RE.test(w) || w.length > 63) fail(`${file}:${i + 1}: "${tok}" is not a-z 0-9`);
      if (v === null || !Number.isFinite(v)) fail(`${file}:${i + 1}: no bonus for "${tok}"`);
      words.set(w, Math.max(v, words.get(w) ?? -Infinity));
    }
  });
  return words;
}

function curatedLists() {
  const lists = {};
  for (const f of fs.readdirSync(LIST_DIR).filter(f => f.endsWith('.txt') && f !== 'README.txt').sort())
    lists[f.slice(0, -4)] = readListFile(path.join(LIST_DIR, f), f.slice(0, -4));
  return lists;
}

const MAJOR2 = 'vn us gb jp kr cn sg de fr it es ca au in ru br th my id ph hk tw ae ch nl se no dk fi ie nz mx ar tr sa qa il eg za ng'.split(' ');
const MAJOR3 = 'vnm usa gbr jpn kor chn sgp deu fra ita esp can aus ind rus bra tha mys idn phl hkg twn are che nld'.split(' ');
const MAJOR_CUR = 'usd eur jpy gbp cny vnd krw sgd aud cad chf hkd thb inr rub twd myr idr php aed'.split(' ');
const GENERIC_END = new Set('inc incorporated corp corporation company co ltd limited llc plc holdings holding group trust fund technologies technology systems international industries enterprises partners bancorp bank financial class common ordinary shares stock'.split(' '));

export function coinPoints(rank, length, C = WEIGHTS.coin) {
  const p = Math.max(C.floor, C.top - C.slope * Math.log10(rank));
  return length <= 2 ? Math.min(p, WEIGHTS.coin.shortCap) : p + (length >= 5 ? C.longBonus : 0);
}

/* ---- fame: the claims of fame.tsv (see WEIGHTS.fame) ---- */
const median3 = (a, b, c) => a + b + c - Math.max(a, b, c) - Math.min(a, b, c);

/* Views per year that one claim is worth: the steady level (the median of the three 12-month windows, never more than the latest
 * one), at most `viewsPerEdition` per language edition, and a Vietnamese article counts `viFactor` times. */
export function claimViews(c, F = WEIGHTS.fame) {
  const steady = Math.min(c.recent, median3(c.recent, c.w1, c.w2));
  const perEdition = F.kinds[c.kind]?.perEdition ?? F.viewsPerEdition;
  return Math.min(steady * (c.lang === 'vi' ? F.viFactor : 1), perEdition * c.sl);
}

export function famePoints(views, kind, how, F = WEIGHTS.fame) {
  const K = F.kinds[kind];
  if (!K || !(views > F.floorViews)) return 0;
  const p = K.perDecade * Math.log10(views / F.floorViews) - (how === 'given' ? F.givenPenalty : 0);
  return Math.min(K.max, Math.max(0, p));
}

/* Points of the web names (WEIGHTS.web): rank r of the best top site with the label, s = number of suffixes it is a top site under. */
export function webPoints(rank, suffixes, W = WEIGHTS.web) {
  return Math.min(W.max, W.top - W.slope * Math.log10(rank) + W.suffixPerDecade * Math.log10(suffixes));
}

/* A label of the Tranco list that can be read as a name: letters only, minLength-maxLength of them, a vowel from 4 letters on (not gwfb, fbcdn,
 * scdn), no content-delivery or DNS infrastructure (twimg, okcdn, akadns, www, nic), nothing adult (those are in lists/sensitive.txt, and the
 * obvious markers of adult sites are left out here). */
// The names of adult sites are not names for a pack (lists/sensitive.txt keeps the words and the best-known sites out; the Tranco list has
// hundreds of the others): stems that no innocent site uses, and "sex" except in the places and surnames that have it.
const ADULT_SITE = /porn|xxx|hentai|fuck|nude|milf|escort|camgirl|camwhore|camsoda|sexcam|livecam|bdsm|erotic|pussy|whore|slut|bitch|nsfw|fap|adult|babes|babepedia|babe$|assoass|thot|tits|boob|tranny|twink|bukkake|cumshot|incest|(mature|granny|ebony|taboo|strip|hypno|xgay|asian|leak|hd|gay|teen|bbw|amateur|latina|lesbian|mom|drt)tube|tube(galore|safari|cup|8)|drtuber|hotxv|hotmovs|cambaddies|myfreecams|onlyfans|fansly|xhamster|xvideos|redtube|youporn|spankbang|chaturbate|stripchat|bongacams|livejasmin|brazzers|eporner|tnaflix|motherless|rule34|javhd|javmost|javbus|javlib|javdb|jable|supjav/;
const SEX_WORD = /sex/, SEX_PLACE = /essex|sussex|wessex|middlesex|sexton|sextant|sextet|unisex/;
const HOST_LABEL = /^(www|nic|dns|ns|mx|ntp|ftp|smtp|imap|pop|autodiscover|webmail|cpanel|whm|api)$/;   // the labels of the web's own plumbing
export function webName(label, W = WEIGHTS.web) {
  if (!/^[a-z]+$/.test(label) || label.length < W.minLength || label.length > W.maxLength) return false;
  if (label.length >= 4 && !/[aeiou]/.test(label)) return false;
  if (label.length > 4 && /(cdn|dns|img|waf)$/.test(label)) return false;
  if (label.length >= 6 && /^xx|xx$/.test(label)) return false;
  return !HOST_LABEL.test(label) && !ADULT_SITE.test(label) && !(SEX_WORD.test(label) && !SEX_PLACE.test(label));
}

/* The census of first names and surnames (source/people.tsv): name -> {rank, pct} */
export function readCensus(srcDir) {
  const first = new Map(), last = new Map();
  for (const [kind, name, rank, pct] of readTsv(path.join(srcDir, 'people.tsv'))) {
    if (kind === 'first') first.set(name, {rank: Number(rank), pct: Number(pct)});
    else if (kind === 'last') last.set(name, {rank: Number(rank), pct: Number(pct)});
  }
  return {first, last};
}

/* The fame lists, one per kind of article, from the claims of source/fame.tsv. A claim = one article that gives the token. */
export function fameLists(srcDir, census, F = WEIGHTS.fame) {
  const claims = new Map();
  for (const [token, how, kind, lang, , qid, sl, recent, w1, w2, , mono] of readTsv(path.join(srcDir, 'fame.tsv'))) {
    if (token.length < F.minLength) continue;
    const c = {how, kind, lang, qid, sl: Number(sl), recent: Number(recent), w1: Number(w1), w2: Number(w2), mono: mono === '1'};
    c.views = claimViews(c, F);
    (claims.get(token) ?? claims.set(token, []).get(token)).push(c);
  }
  const lists = {fame: new Map(), fameorg: new Map(), fameplace: new Map(), famechar: new Map()};
  const listOf = {person: 'fame', org: 'fameorg', place: 'fameplace', char: 'famechar'};
  for (const [token, cs] of claims) {
    const f = census.first.get(token), l = census.last.get(token);
    // people with this name that nobody writes about: first names are shared by half of the population, surnames by all of it
    const ordinary = F.bearerViews * F.population * ((f ? f.pct / 200 : 0) + (l ? l.pct / 100 : 0));
    const total = {};                                   // kind -> views of its articles, each article (Wikidata item) once
    const seen = new Map();
    for (const c of cs) seen.set(`${c.kind}|${c.qid}`, Math.max(seen.get(`${c.kind}|${c.qid}`) ?? 0, c.views));
    for (const [key, v] of seen) { const kind = key.split('|')[0]; total[kind] = (total[kind] ?? 0) + v; }
    for (const c of cs) {
      const bearers = c.kind === 'person' && c.how !== 'joined' ? ordinary : 0;
      const share = c.mono ? 1 : c.views / (total[c.kind] + bearers);
      const pts = famePoints(c.views * share, c.kind, c.how, F);
      const m = lists[listOf[c.kind]];
      const r = Math.round(pts);
      if (r > 0 && r > (m.get(token) ?? 0)) m.set(token, r);
    }
  }
  return lists;
}

/* The brand of a listed company: the first word of its name ("Agilent Technologies, Inc. Common Stock" -> agilent), and
 * whether that word is the whole name ("Apple Inc." -> apple, whole; "American Express" -> american, not whole). */
function brandWord(company) {
  const base = company.split(/ - |, | Common Stock| Ordinary Shares| Class [A-Z]| American Depositary/)[0];
  const ws = base.toLowerCase().normalize('NFKD').replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  while (ws.length > 1 && GENERIC_END.has(ws[ws.length - 1])) ws.pop();
  if (!ws[0] || ws[0].length < 3 || !NAME_RE.test(ws[0]) || /^[0-9]+$/.test(ws[0])) return null;   // a number is scored as a number
  return {word: ws[0], whole: ws.length === 1};
}

/* The names that every other use shares: an everyday English word (zipf >= shared.zipf), or one of the `nameRank` commonest first
 * names or surnames of the census. Their brand points (web, brands) are multiplied by shared.factor. */
function sharedWords(census, enZipf) {
  const S = WEIGHTS.shared;
  return w => (enZipf.get(w) ?? 0) >= S.zipf * 1000 || (census.first.get(w)?.rank ?? Infinity) <= S.nameRank || (census.last.get(w)?.rank ?? Infinity) <= S.nameRank;
}

function sourceLists(srcDir, enZipf, census, shared, sensitive) {
  const W = WEIGHTS;
  // points are whole numbers in the data: far fewer groups per list, so the lists pack much smaller
  const put = (m, w, v) => { const r = Math.round(v); if (r > 0 && NAME_RE.test(w) && w.length <= MAX_WORD_LEN) m.set(w, Math.max(r, m.get(w) ?? -Infinity)); };
  const coins = new Map(), country = new Map(), currency = new Map(), countryname = new Map(), person = new Map(), surname = new Map();
  const stock = new Map(), brand = new Map(), city = new Map(), tech = new Map();
  for (const [rank, sym, name] of readTsv(path.join(srcDir, 'crypto.tsv'))) {
    const r = Number(rank);
    put(coins, sym, coinPoints(r, sym.length));
    if (name) put(coins, name, coinPoints(r, name.length));
  }
  for (const [rank, , name] of readTsv(path.join(srcDir, 'exchanges.tsv')))
    put(coins, name, coinPoints(Number(rank), name.length, W.exchange));
  for (const [kind, code, name] of readTsv(path.join(srcDir, 'codes.tsv'))) {
    if (kind === 'alpha2') { put(country, code, MAJOR2.includes(code) ? 20 : 10); if (name) put(countryname, name, 12); }
    else if (kind === 'alpha3') put(country, code, MAJOR3.includes(code) ? 14 : 8);
    else if (kind === 'currency') put(currency, code, MAJOR_CUR.includes(code) ? 22 : 10);
    else if (kind === 'vnprovince') put(city, code, W.city.vnProvince);
    else fail(`codes.tsv: unknown kind ${kind}`);
  }
  put(country, 'uk', 20);   // the usual name of GB
  const tier = (table, r) => table.find(([max]) => r <= max)[1];
  for (const [kind, name, rank] of readTsv(path.join(srcDir, 'people.tsv'))) {
    const r = Number(rank);
    if (kind === 'first') { if (r <= W.names.firstKept) put(person, name, tier(W.names.first, r)); }
    else if (kind === 'last') { if (r <= W.names.lastKept) put(surname, name, tier(W.names.last, r)); }
    else if (kind === 'first2') put(person, name, W.names.first2);
    else if (kind === 'last2') put(surname, name, W.names.last2);
    else fail(`people.tsv: unknown kind ${kind}`);
  }
  for (const [sym, , etf, sp500, company] of readTsv(path.join(srcDir, 'stocks.tsv'))) {
    if (etf === 'Y') continue;                                   // fund tickers carry no name: left out
    const sp = sp500 === 'Y';
    put(stock, sym, Math.min(sp ? W.stock.sp500 : W.stock.listed, sym.length <= 2 ? W.stock.shortCap : Infinity));
    // a brand word is kept when it is the whole name of the company, or is not an everyday word ("american", "bank"...)
    const b = brandWord(company);
    if (b && ((sp && b.whole) || (enZipf.get(b.word) ?? 0) < W.stock.brandMaxZipf * 1000))
      put(brand, b.word, sp ? W.stock.brandSp500 : W.stock.brand);
  }
  for (const [name, country2, pop, feature] of readTsv(path.join(srcDir, 'cities.tsv'))) {
    const C = W.city;
    let p = Math.max(C.floor, C.base + C.perDecade * Math.log10(Number(pop) / 1e6));
    if (feature === 'PPLC') p += C.capital;
    if (country2 === 'VN') p += C.vn;
    put(city, name, Math.min(p, C.max + (country2 === 'VN' ? C.vn : 0)));
  }
  let tags = 0;
  for (const [kind, name, count] of readTsv(path.join(srcDir, 'tech.tsv'))) {
    const T = W.tech, n = Number(count);
    if (kind === 'tag') put(tech, name, Math.min(T.tagMax, Math.max(1, T.tagPerDecade * Math.log10(n / T.tagFloor))));
    else if (kind === 'pypi') { tags++; put(tech, name, tags <= 100 ? T.pypiTop : tags <= 1000 ? T.pypiMid : T.pypiRest); }
    else fail(`tech.tsv: unknown kind ${kind}`);
  }
  const fameKinds = fameLists(srcDir, census);
  const web = new Map();
  for (const [label, rank, suffixes] of readTsv(path.join(srcDir, 'web.tsv'))) {
    if (Number(rank) > W.web.maxRank || !webName(label)) continue;
    if (Number(rank) > W.web.corroboratedFrom && Number(suffixes) < W.web.minSuffixes && (enZipf.get(label) ?? 0) < W.web.minZipf * 1000) continue;
    const p = webPoints(Number(rank), Number(suffixes));
    put(web, label, shared(label) ? p * W.shared.factor : p);
  }
  return {coins, country, currency, countryname, person, surname, stock, brand, city, tech, ...fameKinds, web, alnum: alnumList(srcDir, WEIGHTS.alnum, sensitive)};
}

/* The codes of letters and digits that Wikipedia knows (source/mixed.tsv, written by build_mixed.py): each code, the page it leads to ("PS5" ->
 * "PlayStation 5") and the views of that page in a year. A page that is a disambiguation page ("S23", "E46": a code that means many things) says
 * nothing about one thing and is left out. Points = perDecade * log10(views / floor), at most max; below `min` the code is not a name of its own.
 * A code that is written like a sensitive word with digits for letters ("p0rn"), or that leads to a page whose title holds a sensitive word, is
 * left out too: the sensitive words of lists/sensitive.txt keep out the names that spell them, and this keeps out the names that lead to them. */
const LEET = {0: ['o'], 1: ['i', 'l'], 3: ['e'], 4: ['a'], 5: ['s'], 7: ['t'], 8: ['b']};
export function sensitiveCode(token, target, sensitive) {
  if (sensitive.has(token)) return true;
  let variants = [''];
  for (const c of token) variants = variants.flatMap(v => (LEET[c] ?? [c]).map(x => v + x));
  if (variants.some(v => sensitive.has(v) || adultText(v))) return true;
  return target.toLowerCase().split(/[^a-z0-9]+/).some(w => sensitive.has(w)) || adultText(target.toLowerCase().replace(/[^a-z]/g, ''));
}
const adultText = t => ADULT_SITE.test(t) || (SEX_WORD.test(t) && !SEX_PLACE.test(t));   // the markers of adult sites that webName() uses, here for a title

export function alnumList(srcDir, A = WEIGHTS.alnum, sensitive = new Map()) {
  const m = new Map();
  for (const [token, , target, , views, dab, own] of readTsv(path.join(srcDir, 'mixed.tsv'))) {
    if (dab === '1' || !/^[a-z0-9]+$/.test(token) || !/[a-z]/.test(token) || !/[0-9]/.test(token)) continue;
    if (sensitiveCode(token, target, sensitive)) continue;
    // a code that is the very name of the page ("Xbox 360", "COVID-19", "MP3") has all the views of the page; a code that only redirects to it
    // ("PS5", "CR7") has the views of its target up to `ratio` times the views of the code itself: a redirect that nobody uses ("TP5" ->
    // "R. Kelly") is not a name, and a code that few people use is worth little
    const named = target.toLowerCase().replace(/[^a-z0-9]/g, '') === token;
    const v = named ? Number(views) : Math.min(Number(views), A.ratio * Number(own));
    if (!(v > A.floor)) continue;
    const r = Math.round(Math.min(A.max, A.perDecade * Math.log10(v / A.floor)));
    if (r >= A.min) m.set(token, Math.max(r, m.get(token) ?? 0));
  }
  return m;
}

/* Every name that the pair rule of the engine can make (WEIGHTS.pair): each word of the lists that count and each single letter, with each lucky
 * number of lists/lucky.txt, in both orders. The engine decides which of them are names (it needs the strength of the word and `pair.min` points). */
function* pairCandidates(lists, lucky) {
  const words = new Set(ALPHABET.slice(0, 26));
  for (const l of Object.keys(WEIGHTS.pair.lists)) for (const w of lists[l].keys()) if (/^[a-z]{2,12}$/.test(w)) words.add(w);
  for (const w of words) for (const n of lucky.keys()) { yield w + n; yield n + w; }
}

/* A list as {points: 'w w w'}. Long lists are front-coded (see decodeWords in score-engine.mjs): about a third smaller. */
function packList(m) {
  const g = {};
  for (const [w, b] of [...m].sort((a, b) => a[0] < b[0] ? -1 : 1)) (g[b] ??= []).push(w);
  return Object.fromEntries(Object.entries(g).map(([b, ws]) => [b, ws.length < 30 ? ws.join(' ') : frontCode(ws)]));
}

function frontCode(sorted) {
  let prev = '', out = '~';
  for (const w of sorted) {
    let k = 0;
    while (k < 25 && k < prev.length && k < w.length && prev[k] === w[k]) k++;
    out += String.fromCharCode(65 + k) + w.slice(k);
    prev = w;
  }
  return out;
}

function frequencyData(srcDir) {
  const groups = {};   // key -> Map(bucket -> words in file order)
  const enSet = new Map();
  for (const [w, zs] of readTsv(path.join(srcDir, 'en.tsv'))) {
    const L = w.length;
    if (L > MAX_WORD_LEN || !NAME_RE.test(w)) continue;
    const z1000 = Math.round(Number(zs) * 1000);
    const min = MIN_ZIPF[L] ?? MIN_ZIPF.long;
    if (z1000 < Math.round(min * 1000)) continue;
    const key = L <= 7 ? String(L) : 'long';
    const b = Math.floor(z1000 / 100);
    ((groups[key] ??= new Map()).get(b) ?? groups[key].set(b, []).get(b)).push(w);
    enSet.set(w, z1000);
  }
  const en = {};
  for (const [key, m] of Object.entries(groups))
    en[key] = [...m].sort((a, b) => b[0] - a[0]).map(([b, ws]) => [b, ws.join(key === 'long' ? ' ' : '')]);
  const viGroups = new Map();
  for (const [w, zs] of readTsv(path.join(srcDir, 'vi.tsv'))) {
    const z1000 = Math.round(Number(zs) * 1000);
    if (w.length < 2 || w.length > MAX_WORD_LEN || z1000 < VI_MIN_ZIPF * 1000) continue;
    if (enSet.has(w) && z1000 - enSet.get(w) < 1500) continue;   // English already covers it about as well
    const b = Math.floor(z1000 / 100);
    (viGroups.get(b) ?? viGroups.set(b, []).get(b)).push(w);
  }
  const vi = [...viGroups].sort((a, b) => b[0] - a[0]).map(([b, ws]) => [b, ws.join(' ')]);
  return {en, vi, enWords: [...enSet.keys()], enZipf: enSet, viWords: [...viGroups.values()].flat()};
}

function parseCsv(file) {
  if (!fs.existsSync(file)) return [];
  const rows = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const cells = [];
    let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
      else if (c === '"') q = true; else if (c === ',') { cells.push(cur); cur = ''; } else cur += c;
    }
    cells.push(cur.replace(/\r$/, ''));
    rows.push(cells.map(c => c.trim()));
  }
  const [head, ...body] = rows;
  return body.map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

/* overrides.csv: name,action,value,note   action = raise | lower | rank | score | common */
function readOverrides(file) {
  const out = [];
  for (const [i, r] of parseCsv(file).entries()) {
    const where = `overrides.csv row ${i + 2}`;
    const name = (r.name || '').toLowerCase();
    if (!NAME_RE.test(name)) fail(`${where}: name "${r.name}" is not a-z 0-9`);
    const action = (r.action || '').toLowerCase();
    const value = r.value === '' ? NaN : Number(r.value);
    if (!['raise', 'lower', 'rank', 'score', 'common'].includes(action)) fail(`${where}: action "${r.action}" (raise, lower, rank, score, common)`);
    if (action !== 'common' && !Number.isFinite(value)) fail(`${where}: value "${r.value}" is not a number`);
    if ((action === 'raise' || action === 'lower') && (value < 0 || value > 200)) fail(`${where}: points must be 0-200`);
    if (action === 'rank' && (!Number.isInteger(value) || value < 1)) fail(`${where}: rank must be 1 or more`);
    if (action === 'score' && (!Number.isInteger(value) || value < MIN_SCORE || value > 99)) fail(`${where}: score must be ${MIN_SCORE}-99`);
    if (out.some(o => o.name === name)) fail(`${where}: ${name} appears twice`);
    out.push({name, action, value, note: r.note || ''});
  }
  return out;
}

/* signals.csv: name,sales_itl,registrations   real INS data; each adds weight * log10(1 + value) points */
function readSignals(file) {
  const adj = {};
  for (const [i, r] of parseCsv(file).entries()) {
    const name = (r.name || '').toLowerCase();
    if (!NAME_RE.test(name)) fail(`signals.csv row ${i + 2}: name "${r.name}" is not a-z 0-9`);
    let pts = 0;
    for (const [col, w] of Object.entries(SIGNAL_WEIGHTS)) {
      const v = r[col] === undefined || r[col] === '' ? 0 : Number(r[col]);
      if (!Number.isFinite(v) || v < 0) fail(`signals.csv row ${i + 2}: ${col} "${r[col]}" is not a number >= 0`);
      pts += w * Math.log10(1 + v);
    }
    if (pts) adj[name] = Math.round(pts * 1e4) / 1e4;
  }
  return adj;
}

/* ---------- candidates: every name that can be meaningful ---------- */
function* allStrings(n, alphabet = ALPHABET) {
  const idx = new Array(n).fill(0), A = alphabet.length;
  while (true) {
    yield idx.map(i => alphabet[i]).join('');
    let k = n - 1;
    while (k >= 0 && ++idx[k] === A) idx[k--] = 0;
    if (k < 0) return;
  }
}

function patternCandidates() {
  const out = new Set();
  const letters = ALPHABET.slice(0, 26), digits = '0123456789';
  // 3-4 characters and 5-6 digits are checked exhaustively; longer shapes are generated up to the longest
  // length at which score-engine.mjs still counts them (MAX_LEN), so no meaningful pattern is missed.
  const longest = Math.max(...Object.values(MAX_LEN));
  for (let L = 5; L <= longest; L++) {
    for (const set of [letters, digits]) for (const a of set) {
      out.add(a.repeat(L));
      for (const b of set) if (a !== b) {
        out.add((a + b).repeat(Math.ceil(L / 2)).slice(0, L));                           // abab..
        if (L % 2 === 0) out.add(a.repeat(L / 2) + b.repeat(L / 2));                      // aaabbb
        if (set === digits && L % 3 === 0) for (const c of set) if (c !== b) out.add(a.repeat(L / 3) + b.repeat(L / 3) + c.repeat(L / 3));
      }
    }
    for (const row of [letters, digits, 'qwertyuiop', 'asdfghjkl', 'zxcvbnm'])
      for (let i = 0; i + L <= row.length; i++) {
        const s = row.slice(i, i + L);
        out.add(s); out.add([...s].reverse().join(''));
      }
    for (const d of '123456789') out.add(d + '0'.repeat(L - 1));                            // 50000
  }
  for (let L = 7; L <= MAX_LEN.lucky; L++) for (const s of allStrings(L, '689')) out.add(s);  // lucky-only digits
  return out;
}

/* ---------- ranking and thresholds ---------- */
const byRank = (a, b) => (b.raw4 - a.raw4) || (a.name < b.name ? -1 : 1);

function posScore(q) {
  let lo = 0;
  for (const [hi, top, bottom] of BANDS) {
    if (q <= hi) return top - Math.floor(((q - lo) / (hi - lo)) * (top - bottom + 1 - 1e-9));
    lo = hi;
  }
  return MIN_SCORE;
}

function thresholds(arr) {
  const t = new Array(100 - MIN_SCORE).fill(null);
  arr.forEach((a, i) => {
    const s = posScore((i + 0.5) / arr.length);
    for (let k = 0; k <= s - MIN_SCORE; k++) t[k] = a.raw4;      // arr is best-first: the last write is the lowest raw
  });
  const top = arr[0].raw4;
  return t.map(v => v === null ? top + 1 : v);
}

function writeAtomic(file, text) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

/* ---------- main ---------- */
export function build({log = console.log, outDir = OUT, dataFile = DATA_FILE, srcDir = SRC,
  overridesFile = path.join(OUT, 'overrides.csv'), signalsFile = path.join(OUT, 'signals.csv')} = {}) {
  const t0 = Date.now();
  const lap = msg => log(`build: ${msg} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  const meta = JSON.parse(fs.readFileSync(path.join(srcDir, 'sources.json'), 'utf8'));
  // a source that was not read is said loudly, in the log and in build-info.json, never left out silently
  const warnings = [];
  const classes = meta.fame?.class_candidates;
  if (classes !== 'read') warnings.push(`fame.tsv: the Wikidata classes (business, company, app, website, video game, character...) were ${classes ?? 'not recorded'}; brands, apps and games rely on the Tranco list and lists/brands.txt only`);
  for (const w of meta.fame?.months_without_data ?? []) warnings.push(`fame.tsv: Wikimedia has no data for ${w}; the month is left out of the medians, not counted as 0`);
  for (const w of warnings) log(`build: WARNING ${w}`);
  const curated = curatedLists();
  const freq = frequencyData(srcDir);
  const census = readCensus(srcDir);
  const shared = sharedWords(census, freq.enZipf);
  for (const [w, v] of curated.brands) if (shared(w)) curated.brands.set(w, Math.round(v * WEIGHTS.shared.factor));
  const fromSources = sourceLists(srcDir, freq.enZipf, census, shared, curated.sensitive);
  // what Wikipedia says about a code of letters and digits joins the hand list of such names: one list `mixed`, the larger of the two for a name in both
  const mixedCounts = {byHand: curated.mixed.size, wikipedia: fromSources.alnum.size};
  for (const [w, v] of fromSources.alnum) curated.mixed.set(w, Math.max(v, curated.mixed.get(w) ?? -Infinity));
  mixedCounts.both = mixedCounts.byHand + mixedCounts.wikipedia - curated.mixed.size;
  mixedCounts.list = curated.mixed.size;
  delete fromSources.alnum;
  const lists = {};
  for (const [k, m] of Object.entries({...curated, ...fromSources})) lists[k] = packList(m);
  const overrides = readOverrides(overridesFile);
  const signals = readSignals(signalsFile);
  lap(`read ${freq.enWords.length} English words, ${freq.viWords.length} Vietnamese, ${Object.keys(lists).length} lists, ${overrides.length} overrides, ${Object.keys(signals).length} signals`);

  const adjust = Object.assign(Object.create(null), signals);   // no prototype: 'constructor' is a valid name
  const common = [];
  for (const o of overrides) {
    if (o.action === 'raise') adjust[o.name] = (adjust[o.name] ?? 0) + o.value;
    else if (o.action === 'lower') adjust[o.name] = (adjust[o.name] ?? 0) - o.value;
    else if (o.action === 'common') common.push(o.name);
  }
  const pinned = overrides.filter(o => o.action === 'rank' || o.action === 'score');
  const base = {version: VERSION, built: new Date().toISOString().slice(0, 10), params: {clubRepeat: WEIGHTS.numbers.clubRepeat, pair: WEIGHTS.pair, mixedAgree: WEIGHTS.alnum.agree},
    en: freq.en, vi: freq.vi, lists, adjust, common};
  let scorer = createScorer(base);

  // 1. every meaningful name
  const names = new Set();
  for (const s of allStrings(3)) if (!scorer.compute(s).common) names.add(s);
  for (const s of allStrings(4)) if (!scorer.compute(s).common) names.add(s);
  lap(`3- and 4-character strings checked`);
  for (const L of [5, 6]) for (const s of allStrings(L, '0123456789')) if (!scorer.compute(s).common) names.add(s);
  lap(`5- and 6-digit numbers checked`);
  for (const s of allStrings(1)) names.add(s);
  for (const s of allStrings(2)) names.add(s);
  const more = [...freq.enWords, ...freq.viWords, ...patternCandidates(), ...pinned.map(o => o.name), ...Object.keys(adjust)];
  for (const m of Object.values(curated)) more.push(...m.keys());
  for (const m of Object.values(fromSources)) more.push(...m.keys());
  for (const s of more) if (s.length <= 63 && NAME_RE.test(s) && !scorer.analyze(s).common) names.add(s);
  // the names that the pair rule makes (a word and a lucky number): about a million strings, so no cache (compute, not analyze)
  let pairNames = 0;
  for (const s of pairCandidates({...curated, ...fromSources}, curated.lucky)) if (!scorer.compute(s).common && !names.has(s)) { names.add(s); pairNames++; }
  mixedCounts.pairNames = pairNames;
  lap(`${pairNames} names of a word and a lucky number`);
  for (const o of pinned) if (scorer.analyze(o.name).common && !common.includes(o.name)) names.add(o.name);
  lap(`${names.size} meaningful names`);

  // 2. rank each length without the pinned names, then the thresholds
  const pinnedSet = new Set(pinned.map(o => o.name));
  const byLen = new Map();
  for (const n of names) {
    if (pinnedSet.has(n)) continue;
    const a = scorer.analyze(n);
    (byLen.get(n.length) ?? byLen.set(n.length, []).get(n.length)).push(a);
  }
  for (const arr of byLen.values()) arr.sort(byRank);
  const lens = [...byLen.keys()].sort((a, b) => a - b);
  let poolFrom = lens[lens.length - 1] + 1;
  for (const L of lens) if (L >= 7) {
    const rest = lens.filter(x => x >= L).reduce((s, x) => s + byLen.get(x).length, 0);
    if (rest < POOL_MIN) { poolFrom = L; break; }
  }
  const thr = {};
  for (const L of lens.filter(x => x < poolFrom)) thr[L] = thresholds(byLen.get(L));
  const pool = lens.filter(x => x >= poolFrom).flatMap(x => byLen.get(x)).sort(byRank);
  if (pool.length) thr[poolFrom] = thresholds(pool);

  // 3. pinned names: place them at the asked rank or score
  for (const o of [...pinned].sort((a, b) => a.value - b.value)) {
    const a = scorer.analyze(o.name);
    const arr = byLen.get(o.name.length) ?? byLen.set(o.name.length, []).get(o.name.length);
    let target;
    if (o.action === 'score') {
      const t = thr[Math.min(o.name.length, poolFrom)];
      if (!t) fail(`override ${o.name}: no names of that length to compare with`);
      target = t[o.value - MIN_SCORE];
    } else {
      const r = Math.min(o.value, arr.length + 1);
      const prev = arr[r - 2], next = arr[r - 1];
      if (!prev) target = next ? next.raw4 + 1 : a.raw4;
      else if (!next) target = prev.raw4 - 1;
      else if (prev.raw4 - next.raw4 >= 2) target = Math.floor((prev.raw4 + next.raw4) / 2);
      else if (prev.raw4 - next.raw4 === 1 && o.name > prev.name) target = prev.raw4;
      else fail(`override ${o.name} rank ${o.value}: ${prev.name} and ${next.name} are too close to fit between; use score or raise instead`);
      arr.splice(r - 1, 0, {name: o.name, raw4: target});
    }
    adjust[o.name] = ((adjust[o.name] ?? 0) * 1e4 + (target - a.raw4)) / 1e4;
  }

  // 4. final data and scorer
  const data = {...base, adjust: {...adjust}, poolFrom, thr};
  scorer = createScorer(data);
  for (const o of pinned) {
    const a = scorer.analyze(o.name);
    if (a.common) fail(`override ${o.name}: still Common`);
  }
  const final = new Map();
  for (const n of names) {
    const a = scorer.analyze(n);
    if (a.common) continue;
    (final.get(n.length) ?? final.set(n.length, []).get(n.length)).push(a);
  }
  for (const arr of final.values()) arr.sort(byRank);
  for (const o of pinned) {
    const arr = final.get(o.name.length);
    const rank = arr.findIndex(a => a.name === o.name) + 1;
    const s = scorer.score(o.name).score;
    if (o.action === 'rank' && rank !== Math.min(o.value, arr.length)) fail(`override ${o.name}: wanted rank ${o.value}, got ${rank}`);
    if (o.action === 'score' && s !== o.value) fail(`override ${o.name}: wanted score ${o.value}, got ${s}`);
  }
  lap('ranked');

  // 5. outputs
  const dataText = `/* Generated by tools/name-score/build.mjs v${VERSION}. Do not edit: change the lists or overrides and rebuild. */\nexport default ${JSON.stringify(data)};\n`;
  const dataBytes = Buffer.byteLength(dataText);
  if (dataBytes > MAX_DATA_BYTES) fail(`the embedded data is ${dataBytes} bytes, more than the limit of ${MAX_DATA_BYTES}; lower a *Kept or MIN_ZIPF value`);
  writeAtomic(dataFile, dataText);
  const head = 'sheet_rank,rank,name,length,score,grade,top_pct,raw,word,pop,cat,pat,adj,badges,flags,cat_src\n';
  const info = {version: VERSION, built: data.built, poolFrom, bands: BANDS, dataBytes, weights: WEIGHTS, warnings,
    listSizes: Object.fromEntries(Object.entries(fromSources).map(([k, m]) => [k, m.size])), mixed: mixedCounts,
    lengths: {}, overrides, sources: JSON.parse(fs.readFileSync(path.join(srcDir, 'sources.json'), 'utf8')),
    words: JSON.parse(fs.readFileSync(path.join(srcDir, 'meta.json'), 'utf8'))};
  const sheets = [['1', [1]], ['2', [2]], ['3', [3]], ['4', [4]], ['5', [5]], ['6', [6]], ['7plus', [...final.keys()].filter(L => L >= 7).sort((a, b) => a - b)]];
  for (const [g, Ls] of sheets) {
    const lines = [head];
    let sheetRank = 0;
    for (const L of Ls) {
      const arr = final.get(L) ?? [];
      const grades = {S: 0, A: 0, B: 0, C: 0};
      arr.forEach((a, i) => {
        const sc = scorer.score(a.name);
        grades[sc.grade]++;
        const pct = ((i + 1) / arr.length * 100).toFixed(2);
        lines.push([++sheetRank, i + 1, a.name, L, sc.score, sc.grade, pct, sc.raw.toFixed(4), sc.word, sc.pop, sc.cat, sc.pat,
          sc.adj, sc.badges.join(';'), sc.flags.join(';'), a.catSrc].join(',') + '\n');
      });
      const total = L <= 4 ? 36 ** L : null;
      info.lengths[L] = {meaningful: arr.length, common: total === null ? null : total - arr.length, grades,
        top: arr.slice(0, 15).map(a => a.name), bottom: arr.slice(-5).map(a => a.name)};
    }
    writeAtomic(path.join(outDir, `scores-${g}.csv`), lines.join(''));
  }
  writeAtomic(path.join(outDir, 'build-info.json'), JSON.stringify(info, null, 1) + '\n');
  lap(`wrote score-data.mjs (${info.dataBytes} bytes) and scores-*.csv`);
  return info;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const info = build();
  const summary = Object.entries(info.lengths).map(([L, v]) => `${L}:${v.meaningful}`).join(' ');
  console.log(`build: v${info.version} meaningful per length ${summary}; data ${info.dataBytes} bytes; pool from ${info.poolFrom}`);
}
