/* INS Name Cards: the scoring engine. score.mjs binds it to the generated data (score-data.mjs); build.mjs
 * uses createScorer() directly while it is still computing that data. Plain JavaScript: no DOM, no library.
 *
 *   score(name)              -> {score, grade, word, pop, cat, pat, adj, badges, raw, common, flags, length}
 *                               same shape as rar() in index.html, plus raw/common/flags/length.
 *   rankKey(name)            -> string; sorting keys ascending puts the stronger name first. Different
 *                               lengths: the shorter name first (the battle rule). Works for any name.
 *   compareSameLength(a, b)  -> < 0 if a wins, > 0 if b wins; 0 only when a === b or both are Common
 *                               (the game then tosses a coin). Throws if the lengths differ.
 *
 * Meaningful names (real words, names, tickers, famous names, nice numbers, letter patterns) get a score 40-99 from their
 * percentile among the meaningful names of the same length: S top 1% (80-99), A next 4% (65-79),
 * B next 20% (50-64), C the rest (40-49). Every other name is Common: score 1, grade D, no rank of its own.
 * Order inside a length: raw value (rounded to 1e-4) high to low, then the name in code-point order
 * (0-9 before a-z, then a before b). docs/name-score.md explains the parts of the raw value:
 * raw = word + pop + cat + pat + adj (+ a tie-breaker of at most 0.05 that follows the name order); cat is the largest theme bonus; for a
 * name of letters the shape (palindrome, ABAB...) is one more theme, so pat holds only what the shape adds to cat, plus the bonus for rare
 * letters (q x z j). 1.4.0: a name made of a famous word and a lucky number (pay999, 888bet, vip168, a888) is one more theme, worked out by
 * a rule and not by a list (see pairPoints below), and the names of letters AND digits that people know (cr7, ps5, f35) come from the list `mixed`
 * (by hand, in groups, and from what Wikipedia says about the code): one more source of points for cat, the smaller of it and the best theme
 * counting only a quarter (WEIGHTS.alnum.agree).
 */
const NAME_RE = /^[a-z0-9]+$/;
const DIGITS_RE = /^[0-9]+$/;
const LETTERS_RE = /^[a-z]+$/;
export const MIN_SCORE = 40;          // lowest score of a meaningful name
export const COMMON_SCORE = 1;        // the one shared score of every Common name
export const MAX_NAME_LENGTH = 63;    // a DNS label is at most 63 characters

/* ---- weights (points of the raw value) ----
 * Owner's rule: a name is worth what it is worth as a NAME (proper name, ticker, code, initials, nice
 * number, pattern), not as an English word. So English frequency is a small signal (at most ~18 points)
 * and the theme bonus (up to ~90 for the InterLink core, ~60 for the best known coins and names) and the
 * number/pattern points decide the top of each length. The weights of the theme lists are set in one place,
 * WEIGHTS in build.mjs; what is below is the part that does not depend on a list. */
const ZIPF_FLOOR = 1.0;               // zipf 1.0 = once per 100 million words: the bottom of the word list
const ZIPF_KNEE = 4.5;                // above this, more frequency is worth half as much
const POP_SLOPE = 3.5;                // points per zipf unit below the knee
const WEAK_CAP = 4;                   // function words: popularity at most this
const VI_FLOOR = 1.5, VI_SLOPE = 2.5, VI_CAP = 8;    // Vietnamese syllables: small signal (vn.txt carries the value)
const RARE_LETTER = 1.5, RARE_CAP = 3;               // q x z j
const NUM_BASE = {1: 34, 2: 24, 3: 14, 4: 8};        // 5+ digits: 2, and only nice numbers are meaningful
const NUM_BASE_LONG = 2;
const DIGIT_LUCK = [0.4, 0.2, 0.2, 0.6, -3, 0, 2.4, -1.2, 3, 2.6];   // 8 phát, 9, 6 lộc good; 4 tử, 7 thất bad
const LUCKY_PAIRS = {'68': 4, '86': 4, '39': 3, '79': 3, '38': 1.5, '78': 1.5};
const LUCKY_PAIRS_CAP = 10;
const byLen = (table, n) => table[Math.min(n, table.length - 1)];

/* A tie-breaker of at most TIE points, larger for the name that comes first in code-point order (0-9 before a-z, a before b, a name
 * before the longer names that start with it). The order inside a length has always put the earlier name first when two names are
 * equal; 1.3.0 puts that rule into the raw value, so that a block of hundreds of names that are equal in everything else (every
 * ABAB name without a meaning of its own, every ticker of the same level) is spread over about 500 values instead of being one value.
 * Without it the grades would follow the block, not the place: 1,300 names of one block all got the same score, and the top 1% of the
 * 4-letter names came out as 1.4%. The points of the weights do not change by more than TIE. */
const TIE = 0.05;
function tieBreak(name) {
  let f = 0, w = 1;
  for (let i = 0; i < name.length && i < 8; i++) {
    w /= 37;
    const c = name.charCodeAt(i);
    f += w * (c <= 57 ? c - 47 : c - 86);   // '0'-'9' -> 1-10, 'a'-'z' -> 11-36
  }
  return TIE * (1 - f);
}
//                        len: 0  1  2   3   4   5   6   7+
// Letter shapes. 1.3.0: the shapes of 3 and 4 letters, the short names that people want (woow, abba, abab, aabb, qwer, asdf, abcd), are
// worth much more than in 1.2.1, so that they reach the top 5% of their length; the longer shapes stay as they were, so that a long
// palindrome that is also a first name (hannah) does not climb. A symmetric name is worth a little more than the other shapes.
const L_REPEAT  = [0, 0, 6, 16, 38, 28, 26, 24];
const L_PAL     = [0, 0, 0, 14, 36, 10, 10, 10];
const L_ALT     = [0, 0, 0, 0, 35, 12, 14, 12];
const L_DOUBLE  = [0, 0, 0, 0, 35, 6, 8, 6];
const L_SEQ     = [0, 0, 0, 14, 35, 22, 22, 22];
const L_KEYS    = [0, 0, 0, 14, 36, 14, 16, 16];
const N_REPEAT  = [0, 0, 20, 30, 32, 32, 32, 32];
const N_SEQ     = [0, 0, 0, 22, 26, 28, 28, 28];
const N_PAL     = [0, 0, 0, 6, 10, 10, 10, 8];
const N_ALT     = [0, 0, 0, 0, 10, 10, 12, 12];
const N_BLOCK   = [0, 0, 0, 0, 8, 8, 10, 10];
const N_ROUND   = [0, 0, 4, 8, 10, 12, 12, 12];
const N_QUAD = 12, N_LUCKY_ONLY = 6, N_YEAR_NEAR = 8, N_YEAR = 4;
const KEY_ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
const THEMES = [  // list name -> badge; a name takes the largest bonus among its themes (the first one of them wins a tie)
  ['crypto', 'Crypto'], ['coins', 'Crypto'], ['ai', 'AI/Tech'], ['tech', 'AI/Tech'], ['finance', 'Finance'],
  ['stock', 'Stock ticker'], ['brand', 'Brand'], ['brands', 'Brand'], ['web', 'Website'], ['fameorg', 'Brand'],
  ['game', 'Game'], ['famechar', 'Famous'], ['myth', 'Myth'], ['place', 'Place'],
  ['countryname', 'Place'], ['city', 'Place'], ['fameplace', 'Place'], ['power', 'Power word'], ['vn', 'Vietnamese'],
  ['abbr', 'Abbreviation'], ['country', 'Country code'], ['currency', 'Currency code'], ['person', 'First name'],
  ['surname', 'Surname'], ['celeb', 'Famous'], ['fame', 'Famous'], ['interlink', 'InterLink'],
];
const LISTS = [...new Set(THEMES.map(t => t[0])), 'trademark', 'weak', 'sensitive', 'numbers', 'lucky'];
/* A famous word and a lucky number: pay999, vip168, 888bet, a888. The letters are 1 to 12 letters, the number 2 to 4 digits. */
const PAIR_RE = /^(?:([a-z]+)([0-9]{2,4})|([0-9]{2,4})([a-z]+))$/;

export function gradeOf(score) {
  return score >= 80 ? 'S' : score >= 65 ? 'A' : score >= 50 ? 'B' : score >= 40 ? 'C' : 'D';
}

function popFromZipf(z) {
  return Math.max(0, (Math.min(z, ZIPF_KNEE) - ZIPF_FLOOR) * POP_SLOPE) + Math.max(0, z - ZIPF_KNEE) * POP_SLOPE / 2;
}

/* Word lists are stored as [zipf*10 bucket, words] in descending frequency: fixed-width concatenated words
 * for one length, or space-separated words. Inside a bucket the position gives the order, so the
 * effective zipf is bucket/10 + 0.1 * (n - i) / (n + 1): strictly decreasing, always inside the bucket. */
function loadBuckets(map, buckets, width) {
  for (const [b, text] of buckets) {
    const words = width ? text.match(new RegExp(`.{${width}}`, 'g')) : text.split(' ');
    if (!words || (width && words.join('') !== text)) throw new Error(`score-data: bad bucket ${b} for width ${width}`);
    const n = words.length;
    words.forEach((w, i) => { if (!map.has(w)) map.set(w, b / 10 + 0.1 * (n - i) / (n + 1)); });
  }
}

/* A list of words is either plain words separated by spaces, or "~" and then the sorted words front-coded: each word is
 * one capital letter (how many leading letters it shares with the word before, A = 0 ... Z = 25) and the rest of the
 * word. aaron abel abby -> ~AaaronBbelCby. The words only hold a-z and 0-9, so a capital always starts a word. */
function decodeWords(text) {
  if (text[0] !== '~') return text.split(' ').filter(Boolean);
  const out = [];
  let prev = '';
  for (const m of text.slice(1).matchAll(/([A-Z])([a-z0-9]*)/g)) {
    prev = prev.slice(0, m[1].charCodeAt(0) - 65) + m[2];
    out.push(prev);
  }
  return out;
}

function parseLists(lists) {
  const out = {};
  for (const [list, groups] of Object.entries(lists)) {
    const m = new Map();
    for (const [bonus, words] of Object.entries(groups)) for (const w of decodeWords(words)) m.set(w, Number(bonus));
    out[list] = m;
  }
  return out;
}

const isRepeat = s => s.length >= 2 && [...s].every(c => c === s[0]);
const isPal = s => s.length >= 3 && s === [...s].reverse().join('') && !isRepeat(s);
const isAlt = s => s.length >= 4 && s[0] !== s[1] && [...s].every((c, i) => c === s[i % 2]);
const runs = s => s.match(/(.)\1*/g) || [];
function isTwoRuns(s) { const r = runs(s); return r.length === 2 && r[0].length === r[1].length && r[0].length >= 2; }
// 2 or 3 runs of the same length, at least 2 each: 1122, 112233, 111222, 66668888
function isBlocky(s) { const r = runs(s); return r.length >= 2 && r.length <= 3 && r[0].length >= 2 && r.every(x => x.length === r[0].length); }
// Longest name for which a shape still counts. Longer ones (abababababab...) are no longer special.
export const MAX_LEN = {repeat: 12, seq: 10, alt: 12, block: 12, round: 12, pal: 6, quad: 6, lucky: 7,   // digits
  lrepeat: 12, lalt: 8, ldouble: 8, lseq: 8, lkeys: 10, lpal: 4};                                 // letters
function isSeq(s) {
  if (s.length < 3) return false;
  const d = s.charCodeAt(1) - s.charCodeAt(0);
  if (d !== 1 && d !== -1) return false;
  for (let i = 2; i < s.length; i++) if (s.charCodeAt(i) - s.charCodeAt(i - 1) !== d) return false;
  return true;
}
const isKeys = s => s.length >= 3 && KEY_ROWS.some(r => r.includes(s));
const maxRun = s => Math.max(...runs(s).map(x => x.length));

/* clubRepeat: extra points for the repeats of 3 to 6 digits (111 ... 999, 1111 ... 9999, 88888, 888888), the best names of the two Clubs and
 * their longer kin; set in build.mjs */
function numberParts(s, famous, clubRepeat) {
  const L = s.length, badges = [];
  const word = NUM_BASE[L] ?? NUM_BASE_LONG;
  if (L === 2) badges.push('99 Club'); else if (L === 3) badges.push('999 Club'); else if (L === 4) badges.push('10K Club');
  let luck = 0;
  for (const c of s) luck += DIGIT_LUCK[c.charCodeAt(0) - 48];
  if (L > 4) luck = luck * 4 / L;     // long numbers: the average digit counts, so luck does not grow with length
  let pairs = 0;
  for (let i = 0; i + 1 < L; i++) pairs += LUCKY_PAIRS[s.slice(i, i + 2)] ?? 0;
  pairs = Math.min(pairs, LUCKY_PAIRS_CAP);
  if (pairs > 0) badges.push('Lucky pair');
  if (s.includes('4')) badges.push('Has 4');
  // the best shape counts; shapes do not add up
  const shapes = [];
  if (L <= MAX_LEN.repeat && isRepeat(s)) shapes.push([byLen(N_REPEAT, L) + (L >= 3 && L <= 6 ? clubRepeat : 0), 'Repeat']);
  if (L <= MAX_LEN.seq && isSeq(s)) shapes.push([byLen(N_SEQ, L) * (s.charCodeAt(1) > s.charCodeAt(0) ? 1 : 0.7), 'Sequence']);
  if (L <= MAX_LEN.pal && isPal(s)) shapes.push([byLen(N_PAL, L), 'Palindrome']);
  if (L <= MAX_LEN.alt && isAlt(s)) shapes.push([byLen(N_ALT, L), 'Alternating']);
  if (L <= MAX_LEN.block && !isRepeat(s) && isBlocky(s)) shapes.push([byLen(N_BLOCK, L), 'Double']);
  if (L >= 2 && L <= MAX_LEN.round && s[0] !== '0' && /^.0+$/.test(s)) shapes.push([byLen(N_ROUND, L), 'Round']);
  if (L >= 5 && L <= MAX_LEN.quad && !isRepeat(s) && maxRun(s) >= 4) shapes.push([N_QUAD, 'Four in a row']);
  let shape = 0;
  for (const [v, b] of shapes) { if (v > shape) shape = v; badges.push(b); }
  let extra = 0;
  if (L === 4) {
    const y = Number(s);
    if (s[0] !== '0' && y >= 1960 && y <= 2035) { extra += N_YEAR_NEAR; badges.push('Year'); }
    else if (s[0] !== '0' && y >= 1900 && y <= 2099) { extra += N_YEAR; badges.push('Year'); }
  }
  const luckyOnly = L >= 2 && L <= MAX_LEN.lucky && !isRepeat(s) && /^[689]+$/.test(s);
  if (luckyOnly) { extra += N_LUCKY_ONLY; badges.push('Lucky 6-8-9'); }
  const fame = famous.get(s) ?? 0;
  if (fame) { extra += fame; badges.push('Famous number'); }
  const meaningful = L <= 4 || shapes.length > 0 || luckyOnly || fame > 0;
  return {word, pat: luck + pairs + shape + extra, badges, meaningful};
}

function letterParts(s) {
  const L = s.length, badges = [];
  const shapes = [];   // [points, badge, makes the name meaningful on its own]
  if (L <= MAX_LEN.lrepeat && isRepeat(s)) shapes.push([byLen(L_REPEAT, L), 'Repeat', true]);
  if (isPal(s)) shapes.push([byLen(L_PAL, L), 'Palindrome', L <= MAX_LEN.lpal]);   // level, kayak: bonus for words
  if (L <= MAX_LEN.lalt && isAlt(s)) shapes.push([byLen(L_ALT, L), 'Alternating', true]);
  if (L <= MAX_LEN.ldouble && isTwoRuns(s)) shapes.push([byLen(L_DOUBLE, L), 'Double', true]);
  if (L <= MAX_LEN.lseq && isSeq(s)) shapes.push([byLen(L_SEQ, L), 'Sequence', true]);
  if (L <= MAX_LEN.lkeys && isKeys(s)) shapes.push([byLen(L_KEYS, L), 'Keyboard', true]);
  let shape = 0, meaningful = false;
  for (const [v, b, m] of shapes) { if (v > shape) shape = v; badges.push(b); if (m) meaningful = true; }
  let rare = 0;
  const rareCount = (s.match(/[qxzj]/g) || []).length;
  if (rareCount) { rare = Math.min(rareCount * RARE_LETTER, RARE_CAP); badges.push('Rare letters'); }
  return {shape, rare, badges, meaningful};
}

export function createScorer(data) {
  if (!data || typeof data !== 'object' || !data.en || !data.lists) throw new Error('createScorer: data with en and lists is required');
  let en = null, vi = null, L = null;
  function load() {
    if (en) return;
    en = new Map();
    for (const [width, buckets] of Object.entries(data.en)) loadBuckets(en, buckets, width === 'long' ? 0 : Number(width));
    vi = new Map();
    loadBuckets(vi, data.vi, 0);
    L = parseLists(data.lists);
    for (const need of LISTS) if (!L[need]) throw new Error(`score-data: list ${need} is missing`);
    for (const [list] of pairLists) if (!L[list]) throw new Error(`score-data: the pair rule uses the list ${list}, which is missing`);
    sensitiveStems = [...L.sensitive.keys()].filter(w => w.length >= 4 && LETTERS_RE.test(w));
  }
  const adjust = data.adjust || {};
  const forceCommon = new Set(data.common || []);
  const clubRepeat = data.params?.clubRepeat ?? 0;
  const mixedAgree = data.params?.mixedAgree ?? 0;           // how much of the smaller of two sources of points counts on top of the larger (build.mjs, WEIGHTS.alnum.agree)
  const pair = data.params?.pair ?? null;                   // the parameters of the rule "famous word + lucky number" (WEIGHTS.pair in build.mjs)
  const pairLists = pair ? Object.entries(pair.lists) : [];
  const pairDamped = new Set(pair?.damped ?? []);
  let sensitiveStems = null;                                // the sensitive words of 4 or more letters (filled at load)
  const cache = new Map();

  function check(name) {
    if (typeof name !== 'string' || !NAME_RE.test(name) || name.length > MAX_NAME_LENGTH)
      throw new Error(`name-score: a name is 1-${MAX_NAME_LENGTH} characters a-z 0-9, got ${JSON.stringify(name)}`);
  }

  /* Raw value and its parts, before the score is known. analyze() caches; compute() does not (build.mjs runs
   * it on every 3- and 4-character string, and caching 1.7 million results would only cost memory). */
  function analyze(name) {
    const hit = cache.get(name);
    if (hit) return hit;
    const r = compute(name);
    cache.set(name, r);
    return r;
  }

  /* How much a word is worth as the letters of a pair: the best of its points in the lists that name a thing people put a lucky number
   * on (money, payment, crypto, games, brands...), each list with its own weight. A word that every other use shares (an everyday English
   * word) counts for little in the lists that hold such words by chance (coins, websites, celebrities), so "night999" is not worth more
   * than "night"; function words and sensitive words, and words that start or end with a sensitive word of 4 letters or more, count for nothing. */
  function wordStrength(w) {
    if (L.weak.has(w) || L.sensitive.has(w)) return 0;
    for (const bad of sensitiveStems) if (w.startsWith(bad) || w.endsWith(bad)) return 0;   // "shitcoin" is not made a name by a number either
    const z = en.get(w);
    const everyday = z !== undefined && z >= pair.everydayZipf;
    let best = 0;
    for (const [list, weight] of pairLists) {
      const v = L[list].get(w);
      if (v === undefined) continue;
      const x = v * weight * (everyday && pairDamped.has(list) ? pair.damp : 1);
      if (x > best) best = x;
    }
    return best;
  }

  /* The points of a name that is a word and a lucky number (either order): the strength of the word plus the luck of the number (lists/lucky.txt),
   * less a little for the number coming first and for every character beyond `free` (a long name is worth less than a short one: it costs more
   * and is rarer to want), softly capped so that such a name stays below the top of its length. 0 when the name is not such a pair or does not
   * reach `min` (the threshold that keeps the number of these names within the size the game page can carry). A single letter is worth `single`. */
  function pairPoints(name) {
    if (!pair) return 0;
    const m = PAIR_RE.exec(name);
    if (!m) return 0;
    const first = m[1] !== undefined, letters = first ? m[1] : m[4], digits = first ? m[2] : m[3];
    const luck = L.lucky.get(digits);
    if (luck === undefined || letters.length > pair.maxLetters) return 0;
    const s = letters.length === 1 ? pair.single : wordStrength(letters);
    if (!(s >= pair.sMin)) return 0;
    let p = s + luck - (first ? 0 : pair.orderPenalty) - pair.lambda * Math.max(0, name.length - pair.free);
    if (p > pair.cap) p = pair.cap + (p - pair.cap) * pair.over;
    return p >= pair.min ? p : 0;
  }

  function compute(name) {
    check(name);
    load();
    const n = name.length, badges = [], flags = [];
    let word = 0, pop = 0, cat = 0, pat = 0, meaningful = false, shape = 0;
    if (DIGITS_RE.test(name)) {
      const p = numberParts(name, L.numbers, clubRepeat);
      word = p.word; pat = p.pat; badges.push(...p.badges); meaningful = p.meaningful;
    } else {
      const z = en.get(name);
      if (z !== undefined) { pop = popFromZipf(z); meaningful = true; badges.push('Word'); }
      const vz = vi.get(name);
      if (vz !== undefined) {
        const vp = Math.min(VI_CAP, Math.max(0, (vz - VI_FLOOR) * VI_SLOPE));
        if (vp > pop) pop = vp;
        meaningful = true;
        badges.push('VN word');
      }
      if (L.mixed.has(name)) meaningful = true;                                      // a known code: no base points for being short (below)
      if (n <= 2 && !meaningful) { word = n === 1 ? 30 : 6; meaningful = true; }   // every 1-2 character name counts
      if (LETTERS_RE.test(name)) {
        const p = letterParts(name);
        shape = p.shape; pat = p.rare; badges.push(...p.badges);
        if (p.meaningful) meaningful = true;
      }
    }
    // Function words are held down. A 'trademark' never changes a score (a famous brand is scored by how famous it is,
    // like any other proper name). A 'sensitive' name (vulgar, adult, hate) is the exception: it is not ranked at all,
    // it is Common like a nonsense string, so it never sits near the top of a list. The owner can still lift one by hand
    // with an overrides.csv line, because an owner adjustment makes a name meaningful again below.
    const weak = L.weak.has(name), sensitive = L.sensitive.has(name), trademark = L.trademark.has(name);
    if (weak) { pop = Math.min(pop, WEAK_CAP); flags.push('weak'); }
    if (sensitive) flags.push('sensitive');
    if (trademark) flags.push('trademark');
    let best = 0, catSrc = '';
    for (const [list, badge] of THEMES) {
      const b = L[list].get(name);
      if (b === undefined) continue;
      if (!badges.includes(badge)) badges.push(badge);
      meaningful = true;
      if (b > best) { best = b; catSrc = list; }
    }
    const pairs = pairPoints(name);
    if (pairs > 0) {
      badges.push('Lucky number');
      meaningful = true;
      if (pairs > best) { best = pairs; catSrc = 'pair'; }
    }
    // A code of letters and digits that people know (lists/mixed.txt and what Wikipedia says, see build.mjs). It is one more source of points for
    // the theme: the larger of it and the best theme counts, and the smaller counts `mixedAgree` of its points on top (two sources that agree
    // reinforce each other, web3 is a crypto term and a famous code; added in full they would put "psp" above "bnb")
    const mixed = L.mixed.get(name);
    if (mixed !== undefined) {
      badges.push('Letters+digits');
      meaningful = true;
      if (mixed > best) catSrc = 'mixed';
      best = Math.max(mixed, best) + mixedAgree * Math.min(mixed, best);
    }
    if (trademark) meaningful = true;
    if (sensitive) meaningful = false;
    cat = best;
    // The shape of a name made of letters (a palindrome, ABAB, a keyboard row...) counts like one more theme: the largest counts, they do
    // not add up (1.3.0). Without this, every ABAB or ABBA name that is also a word, a first name, a ticker or a website would be worth
    // its shape on top of its meaning, and 4-letter names like anna or momo would stand above musk and doge. `pat` holds what the shape
    // adds to the best theme, so that word + pop + cat + pat + adj is still the raw value.
    if (shape > cat) pat += shape - cat;
    // own property only: adjust is a plain object, and the name "constructor" is a property of every object
    const hasAdj = Object.prototype.hasOwnProperty.call(adjust, name);
    const adj = hasAdj ? adjust[name] : 0;
    if (hasAdj) { meaningful = true; badges.push('Owner adjusted'); }
    if (forceCommon.has(name)) meaningful = false;
    const raw4 = Math.round((word + pop + cat + pat + adj + tieBreak(name)) * 1e4);
    return {name, length: n, common: !meaningful, raw4, word, pop, cat, pat, adj, badges, flags, catSrc};
  }

  function group(n) {
    if (!data.thr) throw new Error('name-score: score-data has no thresholds yet (run build.mjs)');
    const g = Math.min(n, data.poolFrom);
    const t = data.thr[g];
    if (!t) throw new Error(`name-score: no thresholds for length ${n}`);
    return t;
  }

  /* thr[k] = smallest raw4 that earns score MIN_SCORE + k; thr[0] is unused (every meaningful name has 40+). */
  function scoreFromRaw(raw4, n) {
    const t = group(n);
    let s = MIN_SCORE;
    for (let k = 1; k < t.length; k++) if (raw4 >= t[k]) s = MIN_SCORE + k; else break;
    return s;
  }

  const r2 = v => Math.round(v * 100) / 100;
  function score(name) {
    const a = analyze(name);
    if (a.common) return {score: COMMON_SCORE, grade: 'D', word: 0, pop: 0, cat: 0, pat: 0, adj: 0, badges: ['Common'],
      raw: 0, common: true, flags: a.flags, length: a.length};
    const s = scoreFromRaw(a.raw4, a.length);
    return {score: s, grade: gradeOf(s), word: r2(a.word), pop: r2(a.pop), cat: r2(a.cat), pat: r2(a.pat), adj: r2(a.adj),
      badges: a.badges, raw: a.raw4 / 1e4, common: false, flags: a.flags, length: a.length};
  }

  function rankKey(name) {
    const a = analyze(name);
    const len = String(a.length).padStart(2, '0');
    if (a.common) return `${len}|1|0000000000|${name}`;
    return `${len}|0|${String(1e9 - a.raw4).padStart(10, '0')}|${name}`;
  }

  function compareSameLength(x, y) {
    const a = analyze(x), b = analyze(y);
    if (a.length !== b.length)
      throw new Error(`compareSameLength: ${x} has ${a.length} characters and ${y} has ${b.length}; the shorter name wins, no score needed`);
    if (x === y) return 0;
    if (a.common && b.common) return 0;
    if (a.common) return 1;
    if (b.common) return -1;
    if (a.raw4 !== b.raw4) return a.raw4 > b.raw4 ? -1 : 1;
    return x < y ? -1 : 1;
  }

  return {score, rankKey, compareSameLength, analyze, compute, scoreFromRaw, isCommon: name => analyze(name).common,
    version: data.version};
}
