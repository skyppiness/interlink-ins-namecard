/* Tests for the name score. Run: node --test tools/name-score/test/
 * They read the generated files (score-data.mjs, data/name-scores/*.csv, the .xlsx), so run the build first
 * (tools/name-score/rebuild.sh). */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {score, rankKey, compareSameLength, isCommon, VERSION, COMMON_SCORE, MIN_SCORE} from '../score.mjs';
import {createScorer} from '../score-engine.mjs';
import {build} from '../build.mjs';
import {readXlsx} from './xlsx-read.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..');
const OUT = path.join(ROOT, 'data', 'name-scores');
const SHEETS = [['2', '2 ký tự'], ['3', '3 ký tự'], ['4', '4 ký tự'], ['5', '5 ký tự'], ['6', '6 ký tự'], ['7plus', '7+ ký tự']];

function readCsv(g) {
  const [head, ...lines] = fs.readFileSync(path.join(OUT, `scores-${g}.csv`), 'utf8').trim().split('\n');
  const cols = head.split(',');
  return lines.map(l => {
    const c = l.split(',');
    const r = Object.fromEntries(cols.map((k, i) => [k, c[i]]));
    for (const k of ['sheet_rank', 'rank', 'length', 'score']) r[k] = Number(r[k]);
    return r;
  });
}
const CSV = Object.fromEntries([['1'], ...SHEETS].map(([g]) => [g, readCsv(g)]));
const rankOf = name => {
  const L = name.length, g = L >= 7 ? '7plus' : String(L);
  const row = CSV[g].find(r => r.name === name);
  return row ? row.rank : null;
};
const sizeOf = L => CSV[L >= 7 ? '7plus' : String(L)].filter(r => r.length === L).length;

// small seeded PRNG so that a failure can be replayed
function rng(seed) {
  return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}

test('score() has the shape of rar() and Common names share the lowest score', () => {
  const s = score('link');
  for (const k of ['score', 'grade', 'word', 'pop', 'cat', 'pat', 'badges']) assert.ok(k in s, k);
  assert.ok(s.score >= MIN_SCORE && s.score <= 99);
  for (const n of ['xqzt', 'yunidd', 'kvbn', 'qzxvbnm']) {
    const c = score(n);
    assert.equal(c.common, true, n);
    assert.equal(c.score, COMMON_SCORE, n);
    assert.equal(c.grade, 'D', n);
    assert.equal(isCommon(n), true, n);
  }
});

test('bad input is an error, not a silent default', () => {
  for (const bad of ['', 'Link', 'a-b', 'a b', 'đ', 'x'.repeat(64), null, 42]) assert.throws(() => score(bad), /name-score/, String(bad));
  assert.throws(() => compareSameLength('abc', 'abcd'), /shorter name wins/);
});

test('owner examples: KV, 99, 11 and PI lead the 2-character names', () => {
  assert.equal(rankOf('kv'), 1, 'kv is pinned at rank 1 in overrides.csv');
  for (const n of ['99', '11', 'pi']) assert.ok(rankOf(n) <= 15 && score(n).grade === 'S', `${n} rank ${rankOf(n)}`);
  assert.ok(compareSameLength('99', '11') < 0);
  assert.ok(compareSameLength('88', '44') < 0);
  for (const weak of ['of', 'is', 'to', 'in', 'it', 'on']) assert.ok(rankOf(weak) > 100, `${weak} rank ${rankOf(weak)}`);
});

test('required examples: order between names of the same length', () => {
  const wins = (a, b) => assert.ok(compareSameLength(a, b) < 0, `${a} should beat ${b}`);
  // 3 characters: 8 (phát) over 9, nice repeats over a crypto acronym, everything over a Common string
  wins('888', '999'); wins('999', 'nft'); wins('nft', 'the'); wins('nft', 'qxj');
  // 4 characters: lucky culture 8 > 6 > 4; link and gate are strong names (owner: the old 18 D was too low)
  wins('8888', '6666'); wins('6666', '4444'); wins('xxxx', 'woow'); wins('abba', 'woow');
  wins('link', 'luma'); wins('gate', 'luma'); wins('zeus', 'luma'); wins('woow', 'xqzt'); wins('luma', 'xqzt');
  wins('1234', '5372');
  // function words fall below strong names of the same length
  for (const weak of ['that', 'with', 'this', 'have', 'from']) { wins('link', weak); wins('gate', weak); wins('zeus', weak); }
  for (const weak of ['about', 'which', 'their', 'there', 'would']) { wins('token', weak); wins('paris', weak); wins('money', weak); }
  for (const n of ['link', 'gate']) assert.ok(score(n).score >= 65, `${n} ${score(n).score}`);
  for (const n of ['6666', '8888', '888', '999', 'token', 'bitcoin']) assert.equal(score(n).grade, 'S', n);
  for (const n of ['woow', 'luma', 'abba', 'nft', 'zeus', 'paris', 'bitcoin', '4444', '1234']) assert.equal(isCommon(n), false, n);
});

test('compareSameLength never ties two different names unless both are Common', () => {
  const r = rng(20261201);
  const pool = Object.values(CSV).flat().map(x => x.name);
  const byLen = new Map();
  for (const n of pool) (byLen.get(n.length) ?? byLen.set(n.length, []).get(n.length)).push(n);
  const randomName = L => Array.from({length: L}, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(r() * 36)]).join('');
  const pick = L => { const list = byLen.get(L); return list[Math.floor(r() * list.length)]; };
  let pairs = 0, commonTies = 0;
  for (let i = 0; i < 20000; i++) {
    const L = 2 + Math.floor(r() * 7);
    const a = r() < 0.5 ? pick(L) : randomName(L);
    const b = r() < 0.5 ? pick(L) : randomName(L);
    if (a === b) continue;
    pairs++;
    const ab = compareSameLength(a, b), ba = compareSameLength(b, a);
    assert.ok(Math.sign(ab) + Math.sign(ba) === 0, `${a} ${b}: ${ab} and ${ba} are not opposite`);
    if (isCommon(a) && isCommon(b)) { assert.equal(ab, 0); commonTies++; }
    else {
      assert.notEqual(ab, 0, `${a} vs ${b} tied`);
      if (isCommon(a)) assert.ok(ab > 0, `meaningful ${b} must beat Common ${a}`);
      if (isCommon(b)) assert.ok(ab < 0, `meaningful ${a} must beat Common ${b}`);
    }
  }
  // same length pairs drawn only from the table: no tie at all
  for (let i = 0; i < 20000; i++) {
    const L = [2, 3, 4, 5, 6, 7, 8][Math.floor(r() * 7)], list = byLen.get(L);
    const a = list[Math.floor(r() * list.length)], b = list[Math.floor(r() * list.length)];
    if (a !== b) { assert.notEqual(compareSameLength(a, b), 0, `${a} ${b}`); pairs++; }
  }
  assert.ok(pairs > 20000, `only ${pairs} pairs tested`);
  assert.ok(commonTies > 0, 'two random Common names should toss a coin (0)');
});

test('CSV: one strict order per length, matching compareSameLength and score()', () => {
  const seen = new Set();
  for (const [g, rows] of Object.entries(CSV)) {
    assert.ok(rows.length > 0, g);
    rows.forEach((r, i) => {
      assert.equal(r.sheet_rank, i + 1, `${g} sheet_rank at row ${i + 1}`);
      assert.ok(!seen.has(r.name), `${r.name} listed twice`);
      seen.add(r.name);
      assert.equal(r.length, r.name.length, r.name);
      const s = score(r.name);
      assert.equal(s.common, false, `${r.name} is listed but Common`);
      assert.equal(s.score, r.score, `${r.name} score`);
      assert.equal(s.grade, r.grade, `${r.name} grade`);
      const prev = rows[i - 1];
      if (prev && prev.length === r.length) {
        assert.equal(r.rank, prev.rank + 1, `${g}: rank after ${prev.name}`);
        assert.ok(compareSameLength(prev.name, r.name) < 0, `${prev.name} (rank ${prev.rank}) must beat ${r.name}`);
        assert.ok(rankKey(prev.name) < rankKey(r.name), `rankKey ${prev.name} ${r.name}`);
      } else {
        assert.equal(r.rank, 1, `${g}: first ${r.length}-character name ${r.name}`);
        if (prev) assert.ok(prev.length < r.length, `${g}: lengths must go up`);
      }
    });
  }
  // the best name of every length (7+ included) reaches S, the worst listed name still has MIN_SCORE or more
  for (const L of [2, 3, 4, 5, 6, 7, 8, 9]) {
    const rows = CSV[L >= 7 ? '7plus' : String(L)].filter(r => r.length === L);
    assert.equal(rows[0].grade, 'S', `best ${L}-character name ${rows[0].name}`);
    assert.ok(rows.at(-1).score >= MIN_SCORE);
  }
});

test('rankKey sorts any names: shorter first, then the battle order', () => {
  const r = rng(7);
  const names = ['8888', 'link', 'xqzt', 'zzzz', 'bitcoin', 'kv', 'nft', 'yunidd', 'paris', 'token', 'qwertyuiopasdf', 'a1'];
  for (let i = 0; i < 300; i++) names.push(Array.from({length: 2 + Math.floor(r() * 6)}, () => 'abcxyz0189'[Math.floor(r() * 10)]).join(''));
  const sorted = [...new Set(names)].sort((a, b) => rankKey(a) < rankKey(b) ? -1 : 1);
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1], b = sorted[i];
    assert.ok(a.length <= b.length, `${a} before ${b}`);
    if (a.length === b.length) assert.ok(compareSameLength(a, b) <= 0, `${a} before ${b}`);
  }
});

test('Excel: the six sheets, ranks 1..N without ties, same order as the CSV', () => {
  const book = readXlsx(path.join(OUT, 'INS-name-scores.xlsx'));
  assert.deepEqual(book.map(s => s.name), SHEETS.map(s => s[1]));
  for (const [i, sheet] of book.entries()) {
    const g = SHEETS[i][0], rows = CSV[g];
    const seven = g === '7plus';
    assert.deepEqual(sheet.rows[0], seven ? ['Thứ hạng', 'Tên', 'Số ký tự', 'Điểm', 'Hạng'] : ['Thứ hạng', 'Tên', 'Điểm', 'Hạng']);
    assert.match(sheet.xml, /<autoFilter ref="A1:/, `${sheet.name} filter`);
    assert.match(sheet.xml, /state="frozen"/, `${sheet.name} frozen header`);
    const body = sheet.rows.slice(1);
    assert.equal(body.length, rows.length, `${sheet.name} rows`);
    const ranks = new Set();
    body.forEach((row, j) => {
      const [rank, name] = row;
      assert.equal(rank, j + 1, `${sheet.name} row ${j + 2}`);
      ranks.add(rank);
      assert.equal(name, rows[j].name, `${sheet.name} row ${j + 2}`);
      assert.equal(row[seven ? 3 : 2], rows[j].score, `${name} score`);
      assert.equal(row[seven ? 4 : 3], rows[j].grade, `${name} grade`);
      if (seven) assert.equal(row[2], name.length);
    });
    assert.equal(ranks.size, body.length, `${sheet.name}: two names share a rank`);
  }
});

test('owner overrides and real signals are applied last (build in a temporary folder)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'name-score-test-'));
  try {
    const file = n => path.join(tmp, n);
    fs.writeFileSync(file('overrides.csv'), 'name,action,value,note\nkv,rank,1,owner\nqx,rank,5,test\nlink,lower,100,test\n' +
      'luma,raise,20,"test, with a comma"\nzzzz,common,,test\nxqzt,score,70,test\n');
    fs.writeFileSync(file('signals.csv'), 'name,sales_itl,registrations\nwoow,999,0\n');
    build({log: () => {}, outDir: tmp, dataFile: file('score-data.mjs'), overridesFile: file('overrides.csv'), signalsFile: file('signals.csv')});
    const t = createScorer((await import(pathToFileURL(file('score-data.mjs')).href)).default);
    const raw = n => t.score(n).raw;
    assert.equal(Math.round((raw('link') - score('link').raw) * 1e4), -100e4, 'lower 100');
    assert.equal(Math.round((raw('luma') - score('luma').raw) * 1e4), 20e4, 'raise 20');
    assert.equal(Math.round((raw('woow') - score('woow').raw) * 1e4), 12e4, 'sales 999 ITL = 4 * log10(1000)');
    assert.equal(t.isCommon('zzzz'), true, 'common');
    assert.equal(t.score('xqzt').score, 70, 'score 70 turns a Common name into a 70');
    const two = fs.readFileSync(file('scores-2.csv'), 'utf8').trim().split('\n').slice(1).map(l => l.split(','));
    assert.equal(two.find(c => c[2] === 'kv')[1], '1');
    assert.equal(two.find(c => c[2] === 'qx')[1], '5');
    assert.ok(!fs.readFileSync(file('scores-4.csv'), 'utf8').includes('\nzzzz,') && !/,zzzz,/.test(fs.readFileSync(file('scores-4.csv'), 'utf8')));
    fs.writeFileSync(file('overrides.csv'), 'name,action,value,note\nkv,promote,1,typo\n');
    assert.throws(() => build({log: () => {}, outDir: tmp, dataFile: file('score-data.mjs'), overridesFile: file('overrides.csv'),
      signalsFile: file('signals.csv')}), /action "promote"/);
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

test('embedded data stays small and carries the version', () => {
  const bytes = fs.statSync(path.join(HERE, '..', 'score-data.mjs')).size;
  // the owner's limit was 400 KB in 1.1.0, 600 KB in 1.2.0 and is 900 KB since 1.3.0 ("as many meaningful names as possible")
  assert.ok(bytes <= 900 * 1024, `score-data.mjs is ${bytes} bytes, the owner's limit is 900 KB`);
  const info = JSON.parse(fs.readFileSync(path.join(OUT, 'build-info.json'), 'utf8'));
  assert.equal(info.version, VERSION);
  assert.match(fs.readFileSync(path.join(OUT, 'CHANGELOG.md'), 'utf8'), new RegExp(`\\b${VERSION.replace(/\./g, '\\.')}\\b`), 'CHANGELOG has a line for this version');
});

test('the lists of score-data.mjs: front-coded lists are sorted, decode to meaningful names and carry whole-number points', async () => {
  const DATA = (await import('../score-data.mjs')).default;
  // the same rule as decodeWords in score-engine.mjs, written again here: a capital letter = how many leading letters
  // the word shares with the word before (A = 0), then the rest of the word
  const decode = text => {
    const out = [];
    let prev = '';
    for (const m of text.slice(1).matchAll(/([A-Z])([a-z0-9]*)/g)) { prev = prev.slice(0, m[1].charCodeAt(0) - 65) + m[2]; out.push(prev); }
    return out;
  };
  let coded = 0, words = 0;
  // a famous or popular name that is on the sensitive list (an adult site, a hate word) is Common by rule, whatever list it is in
  const sensitive = new Set();
  for (const text of Object.values(DATA.lists.sensitive)) for (const w of text[0] === '~' ? decode(text) : text.split(' ').filter(Boolean)) sensitive.add(w);
  for (const [list, groups] of Object.entries(DATA.lists)) {
    for (const [bonus, text] of Object.entries(groups)) {
      assert.ok(Number.isInteger(Number(bonus)), `${list}: points ${bonus} is not a whole number`);
      if (text[0] !== '~') { assert.ok(!/[A-Z~]/.test(text), `${list} ${bonus}: plain list holds a capital`); continue; }
      const ws = decode(text);
      coded++; words += ws.length;
      assert.deepEqual(ws, [...ws].sort(), `${list} ${bonus}: front-coded words must be sorted`);
      assert.equal(new Set(ws).size, ws.length, `${list} ${bonus}: a word twice`);
      if (list === 'weak') continue;          // function words are in the lists to be held down, not to be found
      // every listed name is meaningful, except a sensitive name: it is Common by rule (version 1.2.1)
      const common = list === 'sensitive';
      for (const w of ws.filter((_, i) => i % 29 === 0)) {
        if (!common && sensitive.has(w)) continue;
        assert.equal(isCommon(w), common, `${list} ${bonus}: ${w} should ${common ? '' : 'not '}be Common`);
      }
    }
  }
  assert.ok(coded >= 10 && words > 50000, `${coded} front-coded groups, ${words} words`);
});
