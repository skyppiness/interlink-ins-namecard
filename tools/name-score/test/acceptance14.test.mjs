/* Acceptance tests of the 1.4.0 scoring: the owner searched "cr7" and found no rank, and asked for the names that join a famous word and a number
 * (pay999). The audit of 1.3.0 (69 of 112 names of letters and digits without a score of their own) turned into checks of the built table. The table
 * of names is in acceptance14.mjs; the 45 conditions of 1.2.0 and the 92 of 1.3.0 stay in acceptance.test.mjs and acceptance13.test.mjs. These tests
 * check the RESULT; the points of a name come from the lists, the sources and the rule of the pair in score-engine.mjs, and the last tests make sure
 * that no name of the table is written into the code. Run the build first (tools/name-score/rebuild.sh). */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {check14, mixedPerLength, GRADE_A, GRADE_B, MUST_BE_COMMON, NOT_ABOVE_C, MIXED_BEFORE, PAGE_LIMIT, PAGE_FREE} from './acceptance14.mjs';
import {readTable} from './acceptance.mjs';
import {WEIGHTS} from '../build.mjs';
import {createScorer} from '../score-engine.mjs';
import {score, isCommon} from '../score.mjs';
import DATA from '../score-data.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOLS = path.resolve(HERE, '..');
const ROOT = path.resolve(TOOLS, '..', '..');

test('1.4.0: every name of the audit table has the grade it must have, and the made-up ones stay Common', () => {
  const results = check14();
  assert.equal(results.length, GRADE_A.length + GRADE_B.length + MUST_BE_COMMON.length + NOT_ABOVE_C.length);
  const bad = results.filter(r => !r.ok).map(r => `${r.name} (${r.length} chars): rank ${r.rank} of ${r.of} (top ${r.topPct}%), grade ${r.grade}; needs ${r.need}`);
  assert.deepEqual(bad, [], `not met:\n${bad.join('\n')}`);
});

test('1.4.0: a whole family is in the table, not only the names that were asked for', () => {
  const {rows} = readTable();
  const families = {
    'PlayStation': ['ps1', 'ps2', 'ps3', 'ps4', 'ps5', 'psp'], 'iPhone': ['iphone11', 'iphone12', 'iphone13', 'iphone14', 'iphone15', 'iphone16', 'iphone17'],
    'Galaxy S': ['s22', 's23', 's24', 's25'], 'Boeing': ['b737', 'b747', 'b777'], 'Airbus': ['a320', 'a330', 'a350', 'a380'], 'fighters': ['f15', 'f16', 'f18', 'f22', 'f35'],
    'GTA': ['gta3', 'gta4', 'gta5', 'gta6'], 'Xbox and Nintendo': ['xbox360', 'xboxone', 'n64', 'gba', 'nds', '3ds', 'wiiu'], 'Nvidia': ['rtx3080', 'rtx4080', 'rtx4090', 'rtx5090', 'gtx1080'],
    'players': ['cr7', 'mj23', 'kb24', 'lbj23', 'kd35', 'sc30', 'lm10'], 'rifles': ['ak47', 'ak74', 'm16', 'm4a1', 'ar15', 'mp5', 'm1911'],
    'BMW': ['e30', 'e36', 'e46', 'e90', 'm3', 'm5'], 'standards': ['mp3', 'mp4', 'h264', 'h265', 'usb3', 'usb4', 'wifi5', 'wifi6', 'wifi7', 'ipv4', 'ipv6', '4g', '5g'],
  };
  for (const [family, names] of Object.entries(families)) {
    const missing = names.filter(n => !rows.has(n) || rows.get(n).grade === 'C');
    assert.deepEqual(missing, [], `${family}: not graded B or better: ${missing.join(' ')}`);
  }
});

test('1.4.0: more names of letters and digits have a score of their own at every length from 3 to 8, and 2-character names are still all there', () => {
  const after = mixedPerLength();
  assert.equal(after[2], 520, 'every name of 2 characters counts: the 520 of letter and digit are all in the table');
  for (const L of [3, 4, 5, 6, 7, 8]) assert.ok(after[L] > MIXED_BEFORE[L], `${L} characters: ${after[L]} names of letters and digits, ${MIXED_BEFORE[L]} in 1.3.0`);
  assert.ok(after[3] >= 2 * MIXED_BEFORE[3], `3 characters: ${after[3]} (1.3.0: ${MIXED_BEFORE[3]}): all 28,080 codes of 3 characters were looked at, and the ones that Wikipedia knows as one thing that people read are in`);
});

test('the pair rule: a famous word and a lucky number are a name, in either order, by a rule and not by a list of names', () => {
  const rule = createScorer(DATA);
  const without = createScorer({...DATA, params: {...DATA.params, pair: null}});          // the same data, the rule switched off
  for (const n of ['pay999', '999pay', 'vip168', 'coin888', 'google999', 'a888', 'vn888']) {
    assert.equal(rule.isCommon(n), false, `${n} is a name by the rule`);
    assert.equal(without.isCommon(n), true, `${n} is in no list: without the rule it is Common`);
    assert.ok(rule.score(n).badges.includes('Lucky number'), `${n} carries the badge`);
    assert.equal(rule.analyze(n).catSrc, 'pair', n);
  }
  const raw = n => score(n).raw;
  assert.ok(raw('pay999') > raw('999pay'), 'the word first is worth more than the number first');
  assert.ok(raw('bank999') > raw('banks999'), 'the stronger word, and the shorter name, is worth more');
  assert.ok(raw('pay888') > raw('pay168') && raw('pay168') > raw('pay188'), 'the luckier number is worth more: 888 over 168 over 188');
  assert.ok(raw('coin999') > raw('pay999') && raw('pay999') > raw('bet999'), 'a word of crypto, of money and of betting, in that order');
  const s = score('pay999');
  assert.ok(s.word === 0 && s.pop === 0 && s.pat === 0 && s.cat > 20, `it is a theme of its own, like any other: word ${s.word}, pop ${s.pop}, cat ${s.cat}, pat ${s.pat}`);
  // what is not a pair: a number that is not lucky, one digit, five digits, a leading zero, random letters, a function word, an everyday word
  for (const n of ['pay123', 'pay9', 'pay88888', 'pay0888', 'xqzt888', 'zq888', 'the888', 'night999', 'us999']) assert.equal(isCommon(n), true, n);
  // a sensitive word, or a word that starts or ends with one, is not made a name by a number
  for (const n of ['porn888', 'xnxx999', '888porn', 'shitcoin666']) assert.equal(isCommon(n), true, n);       // the last one starts with a sensitive word of 4 letters
});

test('names of letters and digits that are not a code or a pair stay Common', () => {
  for (const n of ['x7q', 'k3zt', 'mq92b', 'z9y8x7', 'qw3rty9', 'abc12x', 'u8k2p']) assert.equal(isCommon(n), true, n);
});

test('the page keeps 20 KB free under its limit of 2,000,000 bytes, and the weights of 1.4.0 are in WEIGHTS', () => {
  const size = fs.statSync(path.join(ROOT, 'index.html')).size;
  assert.ok(size <= PAGE_LIMIT - PAGE_FREE, `index.html is ${size} bytes: the limit is ${PAGE_LIMIT} and the owner wants ${PAGE_FREE} bytes free`);
  assert.ok(size > 1_500_000, `${size} bytes: the pool is in the page`);
  for (const k of ['mixed', 'alnum', 'lucky', 'pair']) assert.ok(WEIGHTS[k], `WEIGHTS.${k}`);
  assert.ok(WEIGHTS.pair.min > 0 && WEIGHTS.pair.lists.finance > 0 && WEIGHTS.pair.damp < 1, 'the threshold, the lists and the damping of the pair rule');
  assert.deepEqual(Object.keys(WEIGHTS.mixed), ['global', 'major', 'notable']);
});

test('nothing in the code names a name of the 1.4.0 table: the lists and the weights decide', () => {
  const strip = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').replace(/const THEMES = \[[\s\S]*?\n\];/, '');
  const code = ['build.mjs', 'score-engine.mjs'].map(f => strip(fs.readFileSync(path.join(TOOLS, f), 'utf8'))).join('\n');
  const names = [...GRADE_A, ...GRADE_B, ...MUST_BE_COMMON, ...NOT_ABOVE_C];
  for (const name of new Set(names)) {
    if (name.length < 3) continue;
    assert.equal(new RegExp(`['"\`]${name}['"\`]`).test(code), false, `"${name}" is written in the code of the build or the engine`);
  }
  // the python that reads the sources: no name of the table either, and every request is as generic as the owner asked
  for (const f of ['build_mixed.py', 'build_fame.py', 'build_sources.py']) {
    const py = fs.readFileSync(path.join(TOOLS, f), 'utf8');
    assert.match(py, /^UA = 'ins-name-score\/1\.4 \(research script\)'$/m, `${f}: the generic User-Agent of 1.4`);
    assert.equal(/[\w.+-]+@[\w-]+\.[\w.-]+/.test(py), false, `${f}: an e-mail address is written in the script`);
    if (f === 'build_mixed.py') for (const name of new Set(names)) if (name.length >= 4) assert.equal(new RegExp(`['"]${name}['"]`).test(py), false, `${f}: "${name}"`);
  }
});

test('the sources of 1.4.0 are recorded: the title list, the generic User-Agent, how many codes were looked at', () => {
  const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'name-scores', 'source', 'sources.json'), 'utf8'));
  assert.ok(meta.mixed, 'sources.json has a mixed entry');
  assert.equal(meta.mixed.user_agent, 'ins-name-score/1.4 (research script)');
  assert.match(meta.mixed.titles_dump, /enwiki-latest-all-titles-in-ns0\.gz \(\d{4}-\d{2}-\d{2}\)/);
  assert.ok(meta.mixed.codes_looked_at >= 28600 && meta.mixed.rows > 500, `${meta.mixed.codes_looked_at} codes looked at, ${meta.mixed.rows} rows`);
  assert.equal(meta.mixed.pageview_days.length, 3, 'the views are the median of three days of the pageview files');
  const head = fs.readFileSync(path.join(ROOT, 'data', 'name-scores', 'source', 'mixed.tsv'), 'utf8').split('\n').filter(Boolean);
  for (const line of head.slice(0, 200)) assert.equal(line.split('\t').length, 7, line);
});
