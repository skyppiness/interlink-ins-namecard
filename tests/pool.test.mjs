// The pool of the game: the names a pack can hold. It is every name with a score of its own in the score table
// (data/name-scores/scores-3.csv ... scores-7plus.csv, names of 3 or more characters, about 144,000 of them), written into index.html
// by `npm run embed-scores` (tools/name-score/embed.mjs) as the <script id="ins-names"> block, in the order of the table, as one
// compressed stream (a range coder: about half the size of the names, which is what keeps the page under 2 MB). This file
// checks the block against the CSV files it comes from, the coder on tables made up here, a damaged stream, the generator against a
// damaged table, how packs and bots draw from the pool
// (evenly, never a name a player holds, the grades S/A/B/C in their shares), the small test pool that stands in for it when a test
// or the test drawer needs a length to run out, the Strength sort, and the two limits of the page: size and time to build.
// The table is rebuilt from time to time and its counts move, so no count of names is written here: they are read from the CSV.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { loadCore, readBlock, plain, seeded, scripted, always, fund, give, smallGame, squadGame, rollFor, HTML_PATH } from './lib/core.mjs';
import { buildPoolBlock, poolBlock, encodePool, currentPoolBlock, embed, readPoolTable, tableVersion, POOL_BEGIN, POOL_END, REMINDER } from '../tools/name-score/embed.mjs';
import * as ref from '../tools/name-score/score.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCORES = path.resolve(here, '..', 'data', 'name-scores');
const html = fs.readFileSync(HTML_PATH, 'utf8');
const INS = loadCore();
const firstDifference = (a, b) => { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return i; };

/** The CSV rows of one score file, read here and not by embed.mjs: the name, the length, the rank among that length, the grade and the flags. */
function readCsv(file, dir = SCORES) {
  const [head, ...lines] = fs.readFileSync(path.join(dir, file), 'utf8').split('\n').filter(Boolean);
  const cols = head.split(','), at = k => cols.indexOf(k);
  for (const k of ['name', 'length', 'rank', 'score', 'grade', 'flags']) assert.ok(at(k) >= 0, `${file} has no column ${k}`);
  return lines.map(line => { const c = line.split(','); return { name: c[at('name')], length: +c[at('length')], rank: +c[at('rank')], score: +c[at('score')], grade: c[at('grade')], flags: c[at('flags')] }; });
}
const FILES = ['scores-3.csv', 'scores-4.csv', 'scores-5.csv', 'scores-6.csv', 'scores-7plus.csv'];
const ROWS = FILES.flatMap(f => readCsv(f));                                       // every name of 3 or more characters that has a score of its own
const byLength = new Map();
for (const r of ROWS) (byLength.get(r.length) ?? byLength.set(r.length, []).get(r.length)).push(r);
const tierOfLength = len => Math.min(len, 7);

describe('the pool block embedded in index.html', () => {
  test('the block between the pool markers is exactly what `npm run embed-scores` writes', () => {
    const inPage = currentPoolBlock(html), generated = buildPoolBlock();
    if (inPage !== generated) {
      const at = firstDifference(inPage, generated);
      assert.fail(`The pool of names inside index.html is out of date with data/name-scores/scores-*.csv: `
        + `the page has ${inPage.length} characters between the pool markers, the files make ${generated.length}, and they differ at character ${at} `
        + `(page ${JSON.stringify(inPage.slice(at, at + 40))}, files ${JSON.stringify(generated.slice(at, at + 40))}). ${REMINDER}`);
    }
  });

  test('running the embed again changes nothing, and it puts a damaged pool block right', () => {
    const once = embed(html);
    assert.ok(once === html, `the page is not what the embed makes of it. ${REMINDER}`);
    const damaged = html.replace("'use strict';\n/* The names a pack can hold", "'use strict';\n/* edited by hand */\n/* The names a pack can hold");
    assert.notEqual(damaged.length, html.length);
    assert.ok(currentPoolBlock(damaged) !== buildPoolBlock(), 'a hand edit has to be noticed');
    assert.ok(embed(damaged) === html, 'the embed puts a hand-edited pool block back');
    const shortened = html.replace(/(const DATA = \[\n')[^']{10}/, '$1');              // ten characters gone from the start of the stream
    assert.notEqual(shortened.length, html.length);
    assert.ok(embed(shortened) === html, 'and a stream that lost some of its text');
  });

  test('a page without exactly one BEGIN and one END pool marker, in that order, is refused, not guessed at', () => {
    assert.throws(() => embed(html.replace(POOL_BEGIN, '')), /no pool BEGIN marker/);
    assert.throws(() => embed(html.replace(POOL_END, '')), /no pool END marker/);
    assert.throws(() => embed(html.replace(POOL_END, `${POOL_END}\n${POOL_END}`)), /more than one pool END/);
    assert.throws(() => embed(html.replace(POOL_BEGIN, '@@begin@@').replace(POOL_END, POOL_BEGIN).replace('@@begin@@', POOL_END)), /pool END marker line comes before the pool BEGIN/);
  });

  test('the block runs alone in an empty context, leaves one global behind (INS_POOL) and uses no browser, clock or random API', () => {
    const context = vm.createContext({});
    vm.runInContext('Math.random = () => { throw new Error("random"); }; Date = function () { throw new Error("clock"); };', context);
    const { source, line } = readBlock('ins-names', html);
    new vm.Script(source, { filename: HTML_PATH, lineOffset: line - 1 }).runInContext(context);
    const pool = vm.runInContext('INS_POOL', context);
    assert.deepEqual(Object.keys(pool).sort(), ['count', 'lengths', 'names', 'version']);
    assert.equal(Object.isFrozen(pool), true);
    for (const leaked of ['COUNTS', 'CHECK', 'DATA', 'SYMBOLS', 'DIGITS', 'decode', 'BY_LENGTH', 'NONE', 'LENGTHS', 'VERSION']) assert.equal(vm.runInContext(`typeof ${leaked}`, context), 'undefined', `${leaked} leaked out of the block`);
    /* the lines of the stream are random text: they are taken out before the code is searched for browser words (a stream can hold "Date" by chance) */
    const code = currentPoolBlock(html).replace(/^'[^'\n]*',?$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    assert.equal(code.match(/\b(document|window|localStorage|sessionStorage|navigator|matchMedia|setTimeout|setInterval|requestAnimationFrame|console|alert|fetch|Date|Math\.random)\b/g), null);
    assert.ok(Object.isFrozen(pool.names(4)) && Object.isFrozen(pool.lengths));
    assert.deepEqual([pool.count(1), pool.count(2), pool.count(64), pool.names(2).length, pool.names(0).length], [0, 0, 0, 0, 0], 'no name of fewer than 3 characters, or of a length that has none');
    assert.throws(() => { pool.names(4).push('abcd'); }, { name: 'TypeError' });
  });

  /* Changed with the compressed pool: the block used to be the names themselves, one string per length, and this test read those strings. It is a
     stream now: what can be checked without decoding is its shape (counts, checksum, digits), and that the checksum is the one of the CSV. */
  test('the pool is one compressed stream: its counts and its checksum are those of the table, its text is base 85 and half the size of the names', () => {
    const block = currentPoolBlock(html);
    const counts = JSON.parse(/^const COUNTS = (\[.*\]);$/m.exec(block)[1]);
    assert.deepEqual(counts, [...byLength].map(([len, rows]) => [len, rows.length]), 'the names of each length');
    /* the checksum again, from the CSV rows and not from embed.mjs: FNV-1a over the position of every character in a-z0-9 */
    let hash = 2166136261;
    for (const [, rows] of byLength) for (const r of rows) for (const c of r.name) hash = Math.imul(hash ^ 'abcdefghijklmnopqrstuvwxyz0123456789'.indexOf(c), 16777619);
    assert.equal(Number(/^const CHECK = (\d+);$/m.exec(block)[1]), hash >>> 0, 'the hash of every character, in order');
    const lines = [...block.matchAll(/^'([^'\n]*)',?$/gm)].map(m => m[1]), data = lines.join('');
    assert.ok(lines.length > 50 && lines.slice(0, -1).every(l => l.length === 4000), `${lines.length} lines of 4,000 characters, the last shorter`);
    assert.equal(data.length % 5, 0, 'base 85 writes 4 bytes in 5 characters');
    assert.ok(/^[0-9A-Za-z!#%()*+,\-./:;=?@[\]^_{|}]+$/.test(data), 'only the 85 digits');
    assert.equal(/const DIGITS = '([^']*)'/.exec(block)[1].length, 85);
    const characters = ROWS.reduce((sum, r) => sum + r.length, 0);
    assert.ok(data.length < 0.6 * characters, `the stream is ${data.length} characters for ${characters} characters of names: ${(100 * data.length / characters).toFixed(1)}%`);
    assert.ok(!/<\/script|<!--/i.test(block));
  });

  /* The coder is the part that has no excuse for a mistake: a name wrong by one character is a name nobody can sell. The page's own block (run in a
     vm, as the page runs it) is made from tables written here: lengths from 1 to 63, one name or thousands, names that are all alike (a run of
     zeros, a run of one letter, the same name twice), a table that is a single length. Every name comes back in the order it went in. */
  test('the block gives back exactly the names it was made from, for tables made up here (any length from 1 to 63, runs, repeats, a single name)', () => {
    const SYMBOLS = 'abcdefghijklmnopqrstuvwxyz0123456789';
    const roundtrip = (table, label) => {
      const context = vm.createContext({});
      new vm.Script(poolBlock(table, '9.9.9')).runInContext(context);
      const pool = vm.runInContext('INS_POOL', context);
      assert.deepEqual([...pool.lengths], [...table.keys()], `${label}: the lengths`);
      for (const [len, names] of table) assert.deepEqual([...pool.names(len)], names, `${label}: ${len} characters`);
      assert.equal(pool.version, '9.9.9');
    };
    const random = seeded(2468), pick = n => Math.floor(random() * n);
    const word = len => Array.from({ length: len }, () => SYMBOLS[pick(36)]).join('');
    roundtrip(new Map([[3, ['abc']]]), 'one name');
    roundtrip(new Map([[1, ['a', 'b', '0']], [63, [word(63)]]]), 'the shortest and the longest');
    roundtrip(new Map([[4, ['0000', '0000', 'aaaa', '1111', 'zzzz', '0000', 'abab', 'baba']]]), 'runs and repeats');
    roundtrip(new Map([[5, Array.from({ length: 6000 }, () => '99999')]]), 'six thousand of the same name');
    roundtrip(new Map([[3, Array.from({ length: 12000 }, () => word(3))], [4, Array.from({ length: 12000 }, () => word(4))]]), 'random names, every character equally likely');
    for (let seed = 1; seed <= 8; seed++) {
      const lengths = [...new Set(Array.from({ length: 1 + pick(9) }, () => 1 + pick(63)))].sort((a, b) => a - b);
      const table = new Map(lengths.map(len => [len, Array.from({ length: 1 + pick(len < 5 ? 3000 : 400) }, () => (pick(4) === 0 && len > 2 ? word(2) + '8'.repeat(len - 2) : word(len)))]));
      roundtrip(table, `random table ${seed} (lengths ${lengths})`);
    }
  });

  test('a stream that is damaged stops the page with a message that says what to run: a digit changed, text missing, a character that is no digit, a wrong count or checksum', () => {
    const block = currentPoolBlock(html);
    const run = text => { const context = vm.createContext({}); new vm.Script(text).runInContext(context); return vm.runInContext('INS_POOL', context); };
    assert.ok(run(block), 'the page\'s own block runs');
    const at = block.indexOf("const DATA = [\n'") + "const DATA = [\n'".length, flip = c => (c === '0' ? '1' : '0');
    for (const [what, damaged] of [
      ['a digit changed', block.slice(0, at + 1000) + flip(block[at + 1000]) + block.slice(at + 1001)],
      ['five characters missing', block.slice(0, at + 2000) + block.slice(at + 2005)],
      ['a character that is no digit', block.slice(0, at + 3000) + '"' + block.slice(at + 3001)],
      ['a count one too many', block.replace(/\[3, (\d+)\]/, (m, n) => `[3, ${Number(n) + 1}]`)],
      ['a wrong checksum', block.replace(/const CHECK = (\d+);/, (m, n) => `const CHECK = ${Number(n) + 1};`)],
      ['the end of the stream cut off', block.replace("].join('')", "].slice(0, 20).join('')")],
    ]) assert.throws(() => run(damaged), /INS_POOL: the compressed pool is damaged \(.+\): run npm run embed-scores/, what);
  });

  test('the encoder refuses what it cannot write: a character outside a-z 0-9, a name of the wrong length, a length of 0 or 64', () => {
    assert.throws(() => encodePool(new Map([[3, ['ab-']]])), /not a-z or 0-9/);
    assert.throws(() => encodePool(new Map([[3, ['abcd']]])), /abcd is listed under 3 characters/);
    assert.throws(() => encodePool(new Map([[0, ['']]])), /name length of 0/);
    assert.throws(() => encodePool(new Map([[64, ['a'.repeat(64)]]])), /name length of 64/);
    const once = encodePool(new Map([[4, ['itlx', 'itlg', 'web3']]]));
    assert.deepEqual(encodePool(new Map([[4, ['itlx', 'itlg', 'web3']]])), once, 'the same names, the same stream');
    assert.notDeepEqual(encodePool(new Map([[4, ['itlx', 'web3', 'itlg']]])).data, once.data, 'the order of the names matters');
  });
});

describe('the pool is the score table', () => {
  test('every name of scores-3.csv to scores-7plus.csv, in the order of the table (rank 1 first), and nothing else', () => {
    const lengths = INS.TIERS.flatMap(t => [...INS.NAMES[t]].map(n => n.length));
    assert.deepEqual([...new Set(lengths)].sort((a, b) => a - b), [...byLength.keys()].sort((a, b) => a - b), 'the same lengths');
    let checked = 0;
    for (const [len, rows] of byLength) {
      const list = INS.ranked(len);
      assert.equal(list.length, rows.length, `${len} characters`);
      rows.forEach((r, i) => {
        if (r.rank !== i + 1 || list[i] !== r.name) assert.fail(`${len} characters, place ${i + 1}: the table has ${r.name} (rank ${r.rank}), the pool has ${list[i]}`);
        checked++;
      });
    }
    assert.equal(checked, ROWS.length);
    assert.equal(INS.TIERS.reduce((sum, t) => sum + INS.NAMES[t].length, 0), ROWS.length, 'and no name that the table does not have');
  });

  test('the number of names of each tier is the number of rows of the CSV: 3, 4, 5 and 6 characters, and every length from 7 up for tier 7', () => {
    for (const t of INS.TIERS) assert.equal(INS.NAMES[t].length, ROWS.filter(r => tierOfLength(r.length) === t).length, `tier ${t}`);
    for (const [file, t] of [['scores-3.csv', 3], ['scores-4.csv', 4], ['scores-5.csv', 5], ['scores-6.csv', 6], ['scores-7plus.csv', 7]]) assert.equal(INS.NAMES[t].length, readCsv(file).length, file);
    assert.ok(INS.NAMES[3].length > 10000 && INS.NAMES[7].length > 40000, `${INS.TIERS.map(t => INS.NAMES[t].length)}`);
    for (const t of INS.TIERS) for (const n of INS.NAMES[t].filter((_, i) => i % 97 === 0)) assert.equal(INS.tierOf(n), t, n);
    assert.ok(INS.NAMES[7].some(n => n.length === 7) && INS.NAMES[7].some(n => n.length >= 12), 'tier 7 holds every length from 7 up');
  });

  test('the version of the pool is the version of the table and of the scorer: one build', () => {
    const info = JSON.parse(fs.readFileSync(path.join(SCORES, 'build-info.json'), 'utf8'));
    assert.deepEqual([tableVersion(), info.version, ref.VERSION], [ref.VERSION, ref.VERSION, ref.VERSION]);
    assert.match(currentPoolBlock(html), new RegExp(`const VERSION = '${ref.VERSION.replace(/\./g, '\\.')}';`));
  });

  /* "Do not put Common names in a pack": every name of the pool has a score of its own, and none is one of the sensitive names (rude,
     adult, hate), which the table has made Common and so does not list. A trademark is fine: brands are allowed in a pack. */
  test('no Common name and no sensitive name: every name of the pool has a score of its own, 40 to 99, by score.mjs and by the page', () => {
    let trademarks = 0;
    for (const t of INS.TIERS) for (const n of INS.NAMES[t]) {
      const s = ref.score(n);
      if (s.common || s.flags.includes('sensitive') || s.score < 40 || s.score > 99 || s.grade === 'D') assert.fail(`${n}: ${JSON.stringify({ common: s.common, flags: s.flags, score: s.score, grade: s.grade })}`);
      if (s.flags.includes('trademark')) trademarks++;
    }
    for (const r of ROWS) if (r.grade === 'D' || r.score < 40 || r.flags.split(';').includes('sensitive')) assert.fail(`${r.name}: ${JSON.stringify(r)}`);
    assert.ok(trademarks > 50, `${trademarks} trademarks are in the pool: brands are allowed in a pack`);
    for (const n of INS.NAMES[6].filter((_, i) => i % 101 === 0)) assert.equal(INS.rar(n).common, false, n);
    for (const made of ['qxj', 'kvb', 'xqzt', 'kvbn', 'zoxy', 'vexo', 'zorvi', 'plixa', 'xkcdq', 'lumio', 'zentro', 'qwzxvb', 'lumora', 'vexari', 'nexoria', 'qzxvbnm', 'vexalon', 'zentrix'])
      assert.equal(INS.NAMES[tierOfLength(made.length)].includes(made), false, `${made} is made up and is not in the pool`);
  });

  test('the names the owner asked for are in the pool, brands among them; 1 and 2 character names are not sold', () => {
    const wanted = ['itl', 'itlg', 'itlx', 'vitlg', 'interlink', 'musk', 'elon', 'btc', 'eth', 'link', 'doge', 'pepe', 'web3', 'vitalik', 'tesla', 'google', 'bitcoin', 'satoshi', 'samsung', 'tiktok'];
    for (const n of wanted) {
      const place = INS.rankOf(n);
      assert.equal(place.common, false, n);
      assert.ok(INS.NAMES[tierOfLength(n.length)].includes(n), `${n} is not in the pool`);
    }
    for (const n of ['itl', 'itlg', 'itlx', 'vitlg', 'interlink', 'btc', 'eth', 'musk', 'elon', 'bitcoin']) assert.equal(INS.rar(n).grade, 'S', `${n} should be grade S`);
    for (const n of ['kv', '99', '11', 'pi', 'a', 'ai']) assert.equal(INS.NAMES[3].includes(n) || INS.NAMES[4].includes(n), false, `${n} is a 1 or 2 character name`);
    assert.equal(INS.TIERS.every(t => INS.NAMES[t].every(n => n.length >= 3)), true);
  });

  /* The lengths from 15 up have few names each (688, 519 ... 13), so the table gives them one scale together (build-info.json: poolFrom 15):
     the shares hold for 3 to 14 characters one by one, and for 15 and more as one group. */
  test('every grade has its share of the names: S 1%, A 4%, B 20%, C 75% of the names of a length (3 to 14 characters), and of the lengths from 15 up together', () => {
    const groups = [...byLength].filter(([len]) => len < 15).map(([len, rows]) => [`${len} characters`, rows]);
    groups.push(['15 characters and more', [...byLength].filter(([len]) => len >= 15).flatMap(([, rows]) => rows)]);
    for (const [what, rows] of groups) {
      const share = g => rows.filter(r => r.grade === g).length / rows.length;
      assert.ok(Math.abs(share('S') - 0.01) < 0.004 && Math.abs(share('A') - 0.04) < 0.006 && Math.abs(share('B') - 0.20) < 0.012 && Math.abs(share('C') - 0.75) < 0.02,
        `${what}: S ${share('S')} A ${share('A')} B ${share('B')} C ${share('C')} of ${rows.length}`);
    }
    assert.ok(groups.length >= 12 && groups.at(-1)[1].length > 1000, `${groups.length} groups`);
  });
});

describe('the generator refuses a damaged table', () => {
  const HEAD = 'sheet_rank,rank,name,length,score,grade,top_pct,raw,word,pop,cat,pat,adj,badges,flags,cat_src';
  const row = (sheet, rank, name, extra = {}) => [sheet, rank, name, name.length, extra.score ?? 80, extra.grade ?? 'S', 0.1, 50, 0, 1, 1, 0, 0, 'Word', extra.flags ?? '', 'x'].join(',');
  const SOURCES = { 'scores-3.csv': ['abc', 'abd'], 'scores-4.csv': ['abcd', 'abce'], 'scores-5.csv': ['abcde'], 'scores-6.csv': ['abcdef'], 'scores-7plus.csv': ['abcdefg', 'abcdefh', 'abcdefgh'] };
  /** A little table of the right shape in a folder of its own, with one change; the folder is removed afterwards. */
  function withTable(change) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ins-pool-table-'));
    try {
      const files = {};
      for (const [file, names] of Object.entries(SOURCES)) {
        const seen = new Map();
        files[file] = names.map((n, i) => row(i + 1, (seen.set(n.length, (seen.get(n.length) ?? 0) + 1), seen.get(n.length)), n));
      }
      if (change) change(files);
      for (const [file, lines] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), [HEAD, ...lines].join('\n') + '\n');
      return readPoolTable(dir);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  const refuses = (change, pattern) => assert.throws(() => withTable(change), pattern);

  test('a table in order is read as it is: the names of each length, rank 1 first', () => {
    const table = withTable();
    assert.deepEqual([...table.keys()], [3, 4, 5, 6, 7, 8]);
    assert.deepEqual([...table.get(7)], ['abcdefg', 'abcdefh']);
  });

  test('a rank out of order, a name twice, a Common row, a sensitive row, a name that is not a name, a wrong length or file: each is an error that names the file and the line', () => {
    refuses(f => { f['scores-3.csv'][1] = row(2, 5, 'abd'); }, /scores-3\.csv:3: abd has rank 5 among the names of 3 characters, expected 2/);
    refuses(f => { f['scores-4.csv'][1] = row(2, 2, 'abcd'); }, /scores-4\.csv:3: abcd is listed twice/);
    refuses(f => { f['scores-5.csv'][0] = row(1, 1, 'abcde', { grade: 'D', score: 1 }); }, /scores-5\.csv:2: abcde is Common/);
    refuses(f => { f['scores-6.csv'][0] = row(1, 1, 'abcdef', { flags: 'weak;sensitive' }); }, /scores-6\.csv:2: abcdef is flagged sensitive/);
    refuses(f => { f['scores-3.csv'][0] = row(1, 1, 'Abc'); }, /scores-3\.csv:2: "Abc" is not a name/);
    refuses(f => { f['scores-3.csv'][0] = row(1, 1, 'abc').replace(',3,', ',4,'); }, /scores-3\.csv:2: abc has 3 characters but the table says 4/);
    refuses(f => { f['scores-3.csv'][0] = row(1, 1, 'abcd'); }, /scores-3\.csv:2: abcd has 4 characters, scores-3\.csv holds 3/);
    refuses(f => { f['scores-7plus.csv'][0] = row(1, 1, 'abcdef'); }, /scores-7plus\.csv:2: abcdef has 6 characters, scores-7plus\.csv holds 7 or more/);
    refuses(f => { f['scores-3.csv'][1] = row(7, 2, 'abd'); }, /scores-3\.csv:3: sheet_rank is 7, expected 2: the table is not in order/);
    refuses(f => { f['scores-3.csv'][1] = 'abd,abd'; }, /scores-3\.csv:3: 2 columns, expected 16/);
  });

  test('a table with another header, or without any name of one of the lengths, is refused; so is a table of another version than the scorer', () => {
    assert.throws(() => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ins-pool-table-')); try { fs.writeFileSync(path.join(dir, 'scores-3.csv'), 'rank,name\n1,abc\n'); readPoolTable(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); } }, /scores-3\.csv: the header is "rank,name"/);
    refuses(f => { f['scores-5.csv'] = []; }, /the score table has no name of 5 characters/);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ins-pool-table-'));
    try {
      fs.writeFileSync(path.join(dir, 'build-info.json'), JSON.stringify({ version: '0.0.1' }));
      assert.throws(() => tableVersion(dir), /build-info\.json\) are version 0\.0\.1 but score-data\.mjs is version [\d.]+: run tools\/name-score\/rebuild\.sh/);
      fs.writeFileSync(path.join(dir, 'build-info.json'), JSON.stringify({}));
      assert.throws(() => tableVersion(dir), /has no version/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('packs and bots draw from the pool', () => {
  test('the draw takes one roll and gives the k-th name nobody holds, counted from the best: roll 0 the best, a roll near 1 the last', () => {
    for (const t of INS.TIERS) {
      const S = INS.fresh(seeded(1)), list = INS.NAMES[t], rng = scripted(0, 0.9999999, 0.5);
      assert.equal(INS.drawName(S, t, rng), list[0]);
      assert.equal(INS.drawName(S, t, rng), list[list.length - 1]);
      assert.equal(INS.drawName(S, t, rng), list[Math.floor(0.5 * list.length)]);
      assert.equal(rng.used(), 3, 'one roll each');
    }
    const S = INS.fresh(seeded(1));
    S.inv.push(INS.NAMES[4][0], INS.NAMES[4][1], INS.NAMES[4][5], 'xqzt');               // three cards of tier 4 and a made-up string: that one takes no place
    assert.equal(INS.drawName(S, 4, always(0)), INS.NAMES[4][2], 'the names held are skipped');
    assert.equal(INS.drawName(S, 4, scripted(3.5 / (INS.NAMES[4].length - 3))), INS.NAMES[4][6], 'and the count goes on past them: free names 2, 3, 4, then 6');
    assert.throws(() => INS.drawName(S, 4, scripted()), /asked for roll #1/);
    assert.throws(() => INS.drawName(S, 4), /random source is required/);
  });

  test('a tier is drawn evenly: with 20 free names each comes up as often as the others, and in the whole pool every tenth of the ranking gets a tenth of the draws', () => {
    const S = smallGame(INS), rng = seeded(2026), counts = new Map();
    const n = 20000;
    for (let i = 0; i < n; i++) { const name = INS.drawName(S, 5, rng); counts.set(name, (counts.get(name) ?? 0) + 1); }
    assert.equal(counts.size, 20, 'every name of the small pool comes up');
    const mean = n / 20, sd = Math.sqrt(n * (1 / 20) * (19 / 20));
    for (const [name, c] of counts) assert.ok(Math.abs(c - mean) <= 5 * sd, `${name}: ${c} draws, expected ${mean} ± ${(5 * sd).toFixed(0)}`);
    for (const t of INS.TIERS) {
      const full = INS.fresh(seeded(7)), size = INS.NAMES[t].length, tenth = Array(10).fill(0), draws = 20000, r = seeded(t), at = new Map(INS.NAMES[t].map((n, i) => [n, i]));
      for (let i = 0; i < draws; i++) tenth[Math.floor(at.get(INS.drawName(full, t, r)) / size * 10)]++;
      const sd10 = Math.sqrt(draws * 0.1 * 0.9);
      tenth.forEach((c, i) => assert.ok(Math.abs(c - draws / 10) <= 5 * sd10, `tier ${t}, tenth ${i}: ${c} of ${draws}`));
    }
  });

  /* 10,000 cards out of real packs (Starter, Pro and Elite in turn), sold back at once so that the player never holds more than ten: the grades come
     out as the table says, because in every length S is the top 1%, A the next 4%, B the next 20% and C the rest, and a pack draws evenly. */
  test('10,000 cards from packs: grades S, A, B and C come out near 1%, 4%, 20% and 75%, and none is Common', () => {
    const S = INS.fresh(seeded(1)), rng = seeded(10000), counts = { S: 0, A: 0, B: 0, C: 0, D: 0 }, byTier = { 3: 0, 4: 0, 5: 0, 6: 0, 7: 0 };
    fund(S, 100000);
    let cards = 0;
    for (let i = 0; cards < 10000; i++) {
      const res = INS.openPacks(S, INS.PACKS[i % 3], 10, rng);
      for (const n of res.cards) { counts[INS.rar(n).grade]++; byTier[INS.tierOf(n)]++; cards++; }
      INS.sellCards(S, res.cards);
    }
    const share = g => counts[g] / cards;
    const sd = (p, n) => Math.sqrt(p * (1 - p) / n);
    assert.equal(cards, 10000);
    assert.equal(counts.D, 0, 'a pack never holds a Common name');
    for (const [g, p] of [['S', 0.01], ['A', 0.04], ['B', 0.20], ['C', 0.75]]) assert.ok(Math.abs(share(g) - p) <= 4 * sd(p, cards), `${g}: ${share(g)} against ${p} ± ${(4 * sd(p, cards)).toFixed(4)}`);
    /* the pool does not move the odds of the tiers: the packs came in thirds, so a tier turns up as often as the mean of the three packs says */
    for (const t of INS.TIERS) {
      const p = INS.PACKS.reduce((sum, pk) => sum + pk.odds[t], 0) / 3, expected = p * cards;
      assert.ok(Math.abs(byTier[t] - expected) <= 5 * Math.sqrt(expected * (1 - p)) + 3, `tier ${t}: ${byTier[t]} cards, expected ${expected.toFixed(1)}`);
    }
  });

  test('a card exists once: thousands of cards from packs and upgrades are all different names, and the bot never fields one of them', () => {
    const S = INS.fresh(seeded(5)), rng = seeded(55);
    fund(S, 9000);
    let opened = 0;
    for (let i = 0; i < 300; i++) opened += INS.openPacks(S, INS.PACKS[i % 3], 10, rng).opened;
    assert.equal(opened, 3000);
    assert.equal(S.inv.length, 3000);
    assert.equal(new Set(S.inv).size, 3000, 'no name twice');
    const inPool = new Set(INS.TIERS.flatMap(t => INS.NAMES[t]));
    for (const n of S.inv) assert.ok(inPool.has(n), `${n} is not a name of the pool`);
    const sevens = S.inv.filter(n => INS.tierOf(n) === 7);
    for (let i = 0; i + 3 <= 60 && i + 3 <= sevens.length; i += 3) INS.upgrade(S, 6, sevens.slice(i, i + 3), seeded(i + 1));
    assert.equal(new Set(S.inv).size, S.inv.length, 'upgrades do not double a name either');
    const mine = new Set(S.inv);
    for (const level of Object.keys(INS.DIFF)) for (let seed = 1; seed <= 20; seed++)
      for (const n of INS.botSquad(S, level, seeded(seed))) assert.equal(mine.has(n), false, `${level} bot, seed ${seed}: ${n}`);
    INS.checkState(S);
  });

  test('a sold card is free again at once: the same roll that gave it gives it again', () => {
    const S = INS.fresh(seeded(3));
    fund(S, 100);
    const pack = INS.PACKS[0], seven = rollFor(pack.odds, 7);
    const first = INS.openPacks(S, pack, 1, scripted(seven, 0.37)).cards[0];
    INS.sellCards(S, [first]);
    assert.equal(INS.openPacks(S, pack, 1, scripted(seven, 0.37)).cards[0], first);
  });
});

describe('the small test pool: how a length runs out', () => {
  test('smallPool() holds CFG.smallPool names of each tier, all of them names of the table, filed under their tier, spread over its whole ranking', () => {
    const small = INS.smallPool();
    assert.deepEqual(INS.TIERS.map(t => small[t].length), INS.TIERS.map(t => INS.CFG.smallPool[t]));
    assert.deepEqual(plain(INS.CFG.smallPool), { 3: 3, 4: 5, 5: 20, 6: 20, 7: 100 });
    for (const t of INS.TIERS) {
      assert.equal(new Set(small[t]).size, small[t].length);
      for (const n of small[t]) assert.ok(INS.NAMES[t].includes(n), `${n} is not in tier ${t}`);
      const places = plain(small[t].map(n => INS.NAMES[t].indexOf(n)));
      assert.deepEqual([...places].sort((a, b) => a - b), places, 'in the order of the table');
      assert.ok(places[0] < INS.NAMES[t].length * 0.4 && places.at(-1) > INS.NAMES[t].length * 0.6, `tier ${t}: spread over the ranking`);
    }
    assert.ok(INS.TIERS.some(t => small[t].some(n => INS.rar(n).grade === 'C')) && INS.TIERS.some(t => small[t].some(n => ['S', 'A'].includes(INS.rar(n).grade))), 'good and ordinary names both show up');
  });

  test('usePool: a list of names per tier replaces the table for that game; null puts the table back; only names of the table, filed under their tier, once each', () => {
    const S = INS.fresh(seeded(1)), small = INS.smallPool();
    assert.equal(S.names, null);
    assert.equal(INS.usePool(S, small), S);
    assert.deepEqual(plain(S.names), plain(small));
    assert.notEqual(S.names[3], small[3], 'the game keeps a copy');
    INS.usePool(S, null);
    assert.equal(S.names, null);
    const before = JSON.stringify(S);
    for (const [bad, pattern] of [
      [{ ...small, 3: ['xqzt'] }, /xqzt is filed under tier 3/], [{ ...small, 4: ['xqzt'] }, /holds "xqzt", which has no score of its own in the table/],
      [{ ...small, 3: [INS.NAMES[4][0]] }, /is filed under tier 3/], [{ ...small, 5: [INS.NAMES[5][0], INS.NAMES[5][0]] }, /appears twice/],
      [{ ...small, 6: ['Bad-Name'] }, /name the scorer refuses/], [{ ...small, 6: [42] }, /which is not a name/], [{ ...small, 6: 'abcdef' }, /is not a list of names/],
      [{ 3: [], 4: [], 5: [], 6: [] }, /one list of names for each of the tiers 3, 4, 5, 6, 7/], [{ ...small, 8: [] }, /one list of names for each of the tiers/], ['small', /one list of names/], [undefined, /one list of names/],
    ]) assert.throws(() => INS.usePool(S, bad), pattern, String(JSON.stringify(bad)).slice(0, 60));
    assert.equal(JSON.stringify(S), before, 'a refused pool changes nothing');
  });

  test('the test pool is saved with the game and loads again; the cards the player holds need not be in it', () => {
    const storage = { items: {}, getItem(k) { return Object.hasOwn(this.items, k) ? this.items[k] : null; }, setItem(k, v) { this.items[k] = String(v); } };
    const S = smallGame(INS);
    S.inv.push(INS.NAMES[4][1000], 'xqzt');                                           // a name of the table and a made-up string, neither in the small pool
    INS.saveGame(storage, S);
    const loaded = INS.loadGame(storage, scripted());
    assert.equal(loaded.from, 'save');
    assert.equal(JSON.stringify(loaded.state), JSON.stringify(S));
    assert.deepEqual(plain(loaded.state.names), plain(INS.smallPool()));
  });

  /* the whole story on the small pool: a tier runs out, its value moves on, the pack sells out half-way, a returned name puts it back on sale */
  test('packs on the small pool: the 3-char names run out first, the Starter pack sells out when the last 7+ name is gone, and a sale puts it back', () => {
    const S = smallGame(INS), starter = INS.PACKS[0], rng = seeded(31);
    fund(S, 200);
    const all = INS.openPacks(S, starter, 400, rng), tiers = new Set(all.cards.map(n => INS.tierOf(n)));
    assert.ok(all.opened < 400 && all.opened === all.cards.length, `${all.opened} packs opened of 400: the pack sold out on the way`);
    assert.equal(all.charged, Math.round(all.opened * starter.price * 1e4) / 1e4, 'only the packs that gave a card are charged');
    assert.equal(new Set(all.cards).size, all.cards.length, 'no name twice');
    assert.equal(INS.hasNames(S, 7), false, 'the 100 names of 7+ chars are all held');
    assert.equal(INS.packOpenable(S, starter), false);
    assert.equal(INS.liveOdds(S, starter), null);
    assert.deepEqual(plain(INS.openPacks(S, starter, 1, scripted())), { cards: [], opened: 0, requested: 1, charged: 0 });
    for (const n of all.cards) assert.ok(S.names[INS.tierOf(n)].includes(n), `${n} is not a name of the small pool`);
    assert.ok(tiers.has(7));
    const seven = all.cards.find(n => n.length >= 7);
    INS.sellCards(S, [seven]);
    assert.equal(INS.packOpenable(S, starter), true, 'a name that came back is for sale again');
    assert.deepEqual(plain(INS.openPacks(S, starter, 3, always(0.5))).cards.length, 1, 'but only that one name: the pack sells out again on the way');
  });

  test('upgrades on the small pool: no name left in the target tier is an error, and the tier that ran out is the one named', () => {
    const S = smallGame(INS, { 3: [] });
    const fours = give(INS, S, 4, 1);
    assert.throws(() => INS.upgrade(S, 3, fours, scripted()), /upgrade: no names left in tier 3/);
    assert.deepEqual(plain(S.inv), fours, 'and nothing was used up');
  });
});

describe('the Strength sort of the Cards screen', () => {
  const pool = INS.NAMES;
  const draw = (rng, count) => Array.from({ length: count }, () => { const t = INS.TIERS[Math.floor(rng() * 5)], list = pool[t]; return list[Math.floor(rng() * list.length)]; });

  test('byStrength is the order of a duel as one sort: the shorter name first, then the higher rank; the Common names last in their length', () => {
    const rng = seeded(3), cards = [...new Set(draw(rng, 3000))];
    const strongest = [...cards].sort(INS.byStrength);
    const expected = [...cards].sort((a, b) => a.length - b.length || ref.compareSameLength(a, b));
    assert.deepEqual(strongest, expected, 'the order of score.mjs (by length, then by rank)');
    for (let i = 1; i < strongest.length; i++) assert.ok(strongest[i - 1].length < strongest[i].length || INS.compareSameLength(strongest[i - 1], strongest[i]) > 0, `${strongest[i - 1]} before ${strongest[i]}`);
    const mixed = ['abcd', 'xqzt', 'itl', 'kvbn', 'zentro', 'bitcoin', 'btc', 'qxj', 'itlg', 'itlx'];
    assert.deepEqual([...mixed].sort(INS.byStrength), ['itl', 'btc', 'qxj', 'itlx', 'itlg', 'abcd', 'kvbn', 'xqzt', 'zentro', 'bitcoin'].filter(n => mixed.includes(n)), 'Common names (qxj, kvbn, xqzt) after the names with a meaning of their length, by name');
  });

  test('byStrength is a real order: 0 only for the same name, antisymmetric, transitive, and the same order for every call', () => {
    const cards = [...new Set(draw(seeded(4), 300))].concat(['xqzt', 'kvbn', 'zoxy', 'zentro', 'lumora']);
    for (const a of cards) for (const b of cards) {
      const ab = INS.byStrength(a, b), ba = INS.byStrength(b, a);
      assert.equal(ab === 0, a === b, `${a} ${b}`);
      assert.equal(Math.sign(ab) + Math.sign(ba), 0, `${a} ${b}`);
    }
    const once = [...cards].sort(INS.byStrength), again = [...cards].reverse().sort(INS.byStrength);
    assert.deepEqual(once, again, 'the result does not depend on the order the cards came in');
    for (let i = 2; i < once.length; i += 7) assert.ok(INS.byStrength(once[i - 2], once[i]) < 0);
  });

  test('it is the order of the duel for every pair of cards: the stronger card of two is the one that comes first', () => {
    const rng = seeded(8), cards = draw(rng, 400);
    for (let i = 1; i < cards.length; i++) {
      const a = cards[i - 1], b = cards[i];
      if (a === b) continue;
      assert.equal(INS.byStrength(a, b) < 0, INS.duelChance(a, b) === 1, `${a} against ${b}`);
    }
  });

  /* Changed with the end of "Highest rarity" (the last user of INS.byRarity, which sorted cards of different lengths by score): the comparator is gone
     from the API, so the test no longer calls it. It states the same thing from the scores: a sort by score would put the 5-char card first. */
  test('it replaces the sort by score: a 5-char card with a score of 99 does not come before a 4-char card with a score of 40, and nothing sorts across lengths by score any more', () => {
    const best5 = INS.ranked(5)[0], worst4 = INS.ranked(4).at(-1);
    assert.ok(INS.rar(best5).score > INS.rar(worst4).score, 'by score the 5-char card is ahead: that was the old order');
    assert.ok(INS.byStrength(worst4, best5) < 0, 'the strength order puts the 4-char card first: it wins the duel');
    assert.equal(INS.byDuel(worst4, best5) < 0, true);
    assert.equal('byRarity' in INS, false, 'no comparator of scores across lengths is left in the API');
  });
});

describe('what the page costs: size, time to build, time to match', () => {
  test('index.html is one file of at most 2 MB (2,000,000 bytes): shrink the way the pool is written, do not raise the limit', () => {
    const size = fs.statSync(HTML_PATH).size;
    assert.ok(size <= 2_000_000, `index.html is ${size} bytes, ${size - 2_000_000} over the 2 MB limit`);
    assert.ok(size > 1_500_000, `${size} bytes: the pool is in the page`);
  });

  test('the pool is built when the page opens in well under 500 ms: the ins-names block, then the core that lists the tiers', () => {
    const times = [];
    for (let run = 0; run < 3; run++) {
      const context = vm.createContext({});
      const pool = readBlock('ins-names', html), scorer = readBlock('ins-scores', html), core = readBlock('ins-core', html);
      const t0 = performance.now();
      new vm.Script(pool.source, { filename: HTML_PATH, lineOffset: pool.line - 1 }).runInContext(context);
      const t1 = performance.now();
      new vm.Script(scorer.source, { filename: HTML_PATH, lineOffset: scorer.line - 1 }).runInContext(context);
      const t2 = performance.now();
      new vm.Script(core.source, { filename: HTML_PATH, lineOffset: core.line - 1 }).runInContext(context);
      const t3 = performance.now();
      times.push({ pool: t1 - t0, scorer: t2 - t1, core: t3 - t2 });
    }
    const worst = times.reduce((m, t) => Math.max(m, t.pool + t.core), 0);
    assert.ok(worst < 500, `the pool block and the core took ${worst.toFixed(0)} ms: ${JSON.stringify(times)}`);
  });

  test('a fair opponent among 132,000 names is found in milliseconds, for every kind of squad: one length, two lengths, three lengths', () => {
    const at = (len, ...places) => places.map(i => INS.ranked(len)[i]);
    const squads = [
      at(4, 500, 2500, 5000, 9000, 15000), at(5, 900, 1500, 3000, 6000, 9000), at(6, 1000, 3000, 6000, 12000, 18000), at(7, 100, 800, 2500, 6000, 12000),
      [...at(4, 500, 5000, 15000), ...at(5, 900, 6000)], [...at(5, 2000, 9000), ...at(6, 2000, 12000), ...at(7, 3000)],
      [...at(3, 200, 4000), ...at(4, 7000, 20000), ...at(5, 7000)],
    ];
    for (const squad of squads) {
      const S = squadGame(INS, [...squad]);
      const t0 = performance.now(), found = INS.fairOpponent(S, seeded(1)), ms = performance.now() - t0;
      assert.ok(ms < 250, `${squad}: ${ms.toFixed(1)} ms`);
      if (new Set(squad.map(n => n.length)).size < 5) assert.ok(found, `${squad} found no opponent`);
    }
  });
});
