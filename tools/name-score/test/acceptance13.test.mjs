/* Acceptance tests of the 1.3.0 scoring: the audit of 1.2.1 (brands and technology too low, ordinary first names and surnames at the top, letter
 * patterns too light, new names missing) turned into checks of the built table. The table of names is in acceptance13.mjs; the 45 conditions of
 * 1.2.0 stay in acceptance.test.mjs. These tests check the RESULT; the points of a name come from the lists and the weights in build.mjs, and
 * the last test below makes sure that no name of the table is written into the code. Run the build first (tools/name-score/rebuild.sh). */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {check13, peopleInTop, GRADE_SA, TOP_PERCENT, TOP_PLACES_13, NOT_S, ABOVE, MAX_PEOPLE, TOP_N, TOP_LENGTHS} from './acceptance13.mjs';
import {readTable} from './acceptance.mjs';
import os from 'node:os';
import {WEIGHTS, claimViews, famePoints, webPoints, webName, readCensus, fameLists} from '../build.mjs';
import {score, isCommon, compareSameLength} from '../score.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOLS = path.resolve(HERE, '..');

test('1.3.0: every name of the audit table has the grade, the share or the place it must have', () => {
  const results = check13();
  assert.equal(results.length, GRADE_SA.length + TOP_PERCENT.length + TOP_PLACES_13.length + NOT_S.length + ABOVE.length);
  const bad = results.filter(r => !r.ok).map(r => `${r.name} (${r.length} chars): rank ${r.rank} of ${r.of} (top ${r.topPct}%), grade ${r.grade}; needs ${r.need}`);
  assert.deepEqual(bad, [], `not met:\n${bad.join('\n')}`);
});

test('1.3.0: brands, apps, AI and the new names are no longer Common', () => {
  for (const [name] of TOP_PERCENT) assert.equal(isCommon(name), false, name);
  for (const name of GRADE_SA) assert.equal(isCommon(name), false, name);
});

test(`1.3.0: at most ${MAX_PEOPLE} of the best ${TOP_N} names of each length (3 to 7) take their points from a list of people`, () => {
  const top = peopleInTop();
  for (const L of TOP_LENGTHS) {
    assert.equal(top[L].of, TOP_N, `${L} characters: ${top[L].of} names listed`);
    assert.ok(top[L].count <= MAX_PEOPLE, `${L} characters: ${top[L].count} of ${TOP_N} are names of people (${top[L].people.join(' ')}); the limit is ${MAX_PEOPLE}`);
  }
});

test('1.3.0: the repeated nice numbers, the InterLink names and the top crypto stay ahead of the names of people', () => {
  const {rows} = readTable();
  for (const [n, other] of [['888888', 'john'], ['888888', 'james'], ['88888', 'james'], ['wallet', 'miller'], ['crypto', 'miller']]) {
    assert.ok(rows.get(n).rank < rows.get(other).rank, `${n} (${rows.get(n).rank}) above ${other} (${rows.get(other)?.rank})`);
  }
});

test('fame: a token shared with ordinary people is worth only the share of its famous bearer; a steady name keeps what it had', () => {
  const F = WEIGHTS.fame;
  const claim = (recent, w1 = recent, w2 = recent, extra = {}) => ({lang: 'en', sl: 1000, recent, w1, w2, ...extra});
  // a name that was famous in one year only is worth what it was before; a name that is famous for three years is not reduced
  assert.equal(claimViews(claim(6e6, 1e6, 1e6)), 1e6, 'one year of news: what it was before');
  assert.equal(claimViews(claim(6e6, 5e6, 5e6)), 5e6, 'the median of the three windows');
  assert.equal(claimViews(claim(4e6, 6e6, 1e6)), 4e6, 'never more than the latest window');
  assert.equal(claimViews(claim(3e7, 3e7, 3e7, {sl: 100})), F.viewsPerEdition * 100, 'at most 50.000 per language edition');
  assert.equal(claimViews(claim(1e5, 1e5, 1e5, {lang: 'vi'})), 1e5 * F.viFactor);
  // points: 17 per decade for a person, less for a place, nothing below the floor, a given name alone a little less
  assert.equal(famePoints(F.floorViews, 'person', 'surname'), 0);
  assert.ok(Math.abs(famePoints(F.floorViews * 10, 'person', 'surname') - F.kinds.person.perDecade) < 1e-9);
  assert.ok(famePoints(1e7, 'place', 'name') < famePoints(1e7, 'person', 'name'));
  assert.equal(famePoints(1e12, 'org', 'name'), F.kinds.org.max);
  assert.ok(famePoints(1e6, 'person', 'given') < famePoints(1e6, 'person', 'surname'));
});

test('fame: a name shared with many people is divided among them; a name of one famous person is not; a title that is the word itself is not', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'name-score-fame-'));
  try {
    // census: "brown" is carried by 0.6% of the population, "zorin" by nobody the census lists
    fs.writeFileSync(path.join(tmp, 'people.tsv'), 'last\tbrown\t4\t0.621\nfirst\tjohn\t2\t3.283\n');
    // claim columns: token how kind lang title qid editions recent w1 w2 months mono
    const claim = (token, how, kind, title, qid, views, mono = 0, sl = 300) => [token, how, kind, 'en', title, qid, sl, views, views, views, 12, mono].join('\t');
    fs.writeFileSync(path.join(tmp, 'fame.tsv'), [
      claim('zorin', 'surname', 'person', 'Ana Zorin', 'Q1', 6e6),                 // the one famous bearer, nobody else carries the name
      claim('brown', 'surname', 'person', 'James Brown', 'Q2', 6e6),             // the same views, but 0.6% of the population is called Brown
      claim('brown', 'surname', 'person', 'Gordon Brown', 'Q3', 6e6),
      claim('john', 'surname', 'person', 'Elton John', 'Q4', 6e6),               // a first name of 3% of the men
      claim('madonna', 'name', 'person', 'Madonna', 'Q5', 6e6, 1),               // a title that is the name alone: not divided
      claim('apple', 'name', 'org', 'Apple Inc.', 'Q6', 6e6),
      claim('apple', 'name', 'org', 'Apple Records', 'Q7', 6e6),                 // two organisations share the token: half each
    ].join('\n') + '\n');
    const F = {...WEIGHTS.fame, viewsPerEdition: 1e9, kinds: {...WEIGHTS.fame.kinds, person: {...WEIGHTS.fame.kinds.person, perEdition: 1e9}}};
    const lists = fameLists(tmp, readCensus(tmp), F);
    const person = lists.fame, org = lists.fameorg;
    const full = Math.round(famePoints(6e6, 'person', 'surname', F));
    assert.equal(person.get('zorin'), full, 'nobody else carries the name: the whole fame');
    assert.ok(person.get('brown') < full - 8, `a common surname keeps little (${person.get('brown')} of ${full})`);
    assert.ok((person.get('john') ?? 0) < full / 4, `a first name of millions keeps a small part (${person.get('john')} of ${full})`);
    assert.equal(person.get('madonna'), full, 'the title is the word alone: the main meaning, not divided');
    assert.equal(org.get('apple'), Math.round(famePoints(3e6, 'org', 'name', F)), 'two organisations of the same views: half the views each');
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

test('web names: a global brand scores more than a local site; infrastructure and adult labels are not names', () => {
  assert.ok(webPoints(100, 50) > webPoints(100, 1) && webPoints(100, 1) > webPoints(10000, 1) && webPoints(10000, 1) > webPoints(40000, 1));
  assert.ok(webPoints(1, 1000) <= WEIGHTS.web.max);
  for (const bad of ['gwfb', 'fbcdn', 'twimg', 'okcdn', 'akadns', 'a2z', 'h264', 'x', 'abcdefghijkl', 'pornhub', 'someporn', 'www', 'nic',
    'faphouse', 'sexvid', 'sexvietdam', 'pussyspace', 'camsoda', 'adultwork', 'videoxx', 'xxbrits', 'babepedia', 'sarapbabe']) assert.equal(webName(bad), false, bad);
  for (const good of ['tiktok', 'shopee', 'aws', 'cnn', 'ibm', 'zalo', 'essex', 'sussex', 'cambridge', 'bandcamp', 'basecamp', 'peacocktv', 'cummins', 'babel', 'compass',
    'analytics', 'grass']) assert.equal(webName(good), true, good);
});

test('letter shapes count like a theme (the larger of the two), never on top of the meaning of the name', () => {
  const near = (a, b) => Math.abs(a - b) < 0.051;       // the tie-breaker is at most 0.05
  for (const n of ['woow', 'abab', 'aabb', 'qwer', 'asdf', 'abba', 'anna', 'noon', 'momo', 'gaga', 'xxxx', 'hannah']) {
    const s = score(n);
    assert.ok(near(s.raw, s.word + s.pop + s.cat + s.pat + s.adj), `${n}: raw ${s.raw} is word + pop + cat + pat + adj (${s.word} ${s.pop} ${s.cat} ${s.pat} ${s.adj})`);
  }
  // a shape alone is worth its points; the same shape on a name that already has a theme adds only what is above that theme
  assert.ok(score('woow').pat >= 30 && score('woow').cat === 0, 'a shape without a meaning is worth its shape');
  assert.ok(score('anna').pat < 20, `anna: the shape adds only what it has above the name's theme (${score('anna').pat})`);
  assert.ok(score('anna').raw < score('musk').raw && score('momo').raw < score('doge').raw, 'a palindrome or ABAB name that is also a name does not stand above musk and doge');
  // the earlier name wins a tie (the order rule of the owner), and the tie-breaker is in the raw value: take ABAB names that are worth
  // nothing but their shape (no word, no theme, no rare letter) and compare the first of them with a later one
  const {rows} = readTable();
  const plain = [...rows.values()].filter(r => r.length === 4 && r.badges === 'Alternating' && Number(r.cat) === 0 && Number(r.pop) === 0 && Number(r.pat) === 35)
    .map(r => r.name).sort();
  assert.ok(plain.length > 100, `${plain.length} names that are only an ABAB shape`);
  const [first, later] = [plain[0], plain[plain.length >> 1]];
  assert.ok(compareSameLength(first, later) < 0, `${first} before ${later}`);
  assert.ok(score(first).raw > score(later).raw && score(first).raw - score(later).raw < 0.051, `${first} ${score(first).raw} ${later} ${score(later).raw}: the tie-breaker is below 0.05`);
});

test('the grades follow the place: S is the top 1% and A the next 4% of every length (a block of equal names does not move them)', () => {
  const info = JSON.parse(fs.readFileSync(path.join(TOOLS, '..', '..', 'data', 'name-scores', 'build-info.json'), 'utf8'));
  for (const L of [3, 4, 5, 6, 7, 8, 9, 10]) {
    const v = info.lengths[L];
    const s = v.grades.S / v.meaningful * 100, a = v.grades.A / v.meaningful * 100;
    assert.ok(s > 0.9 && s < 1.15, `${L} characters: S is ${s.toFixed(2)}%`);
    assert.ok(a > 3.8 && a < 4.3, `${L} characters: A is ${a.toFixed(2)}%`);
  }
});

test('no block of names has the same score in the S and A bands: a score step holds about as many names as the band says', () => {
  const {rows} = readTable();
  const size = new Map(), steps = new Map();
  for (const r of rows.values()) if (r.length >= 3 && r.length <= 7) {
    size.set(r.length, (size.get(r.length) ?? 0) + 1);
    if (r.grade === 'S' || r.grade === 'A') steps.set(`${r.length}|${r.score}`, (steps.get(`${r.length}|${r.score}`) ?? 0) + 1);
  }
  for (const L of [3, 4, 5, 6, 7]) {
    // S is 1% over 20 scores, A is 4% over 15 scores: 0.05% and 0.27% of the names of the length for one score
    for (const [from, to, share] of [[80, 99, 0.0005], [65, 79, 0.04 / 15]]) {
      const per = [];
      for (let sc = from; sc <= to; sc++) per.push(steps.get(`${L}|${sc}`) ?? 0);
      assert.ok(Math.max(...per) <= 2.2 * share * size.get(L) + 4, `${L} characters, scores ${from}-${to}: ${Math.max(...per)} names share one score (expected about ${Math.round(share * size.get(L))})`);
    }
  }
});

test('the brand groups, the web and the fame points are set in WEIGHTS, and nothing in the code names a name of the 1.3.0 table', () => {
  const strip = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').replace(/const THEMES = \[[\s\S]*?\n\];/, '');
  const code = ['build.mjs', 'score-engine.mjs'].map(f => strip(fs.readFileSync(path.join(TOOLS, f), 'utf8'))).join('\n');
  const names = [...GRADE_SA, ...TOP_PERCENT.map(t => t[0]), ...TOP_PLACES_13.map(t => t[0]), ...NOT_S, ...ABOVE.flat()];
  for (const name of new Set(names)) {
    if (name.length < 3) continue;
    assert.equal(new RegExp(`['"\`]${name}['"\`]`).test(code), false, `"${name}" is written in the code of the build or the engine`);
  }
  for (const k of ['interlink', 'crypto', 'coin', 'exchange', 'numbers', 'ai', 'brands', 'celeb', 'web', 'shared', 'fame', 'stock', 'city', 'tech', 'names']) assert.ok(WEIGHTS[k], `WEIGHTS.${k}`);
  assert.ok(score('tiktok').cat > 0 && score('tiktok').badges.some(b => ['Website', 'Brand'].includes(b)), 'a brand is scored by the lists, with its badge');
});
