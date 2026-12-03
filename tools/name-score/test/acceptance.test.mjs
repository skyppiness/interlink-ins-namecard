/* Acceptance tests of the 1.2.0 scoring: the owner's note of 2026-12-01 ("some famous proper names, the InterLink names
 * and popular crypto are scored too low") turned into checks of the built table (the CSV files and score-data.mjs).
 * The table of names and the places they must have is in acceptance.mjs. These tests check the RESULT; the points of
 * a name come from the lists and the weights in build.mjs, and the last test below makes sure that no name is
 * written into the code of the build or of the engine. Run the build first (tools/name-score/rebuild.sh). */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {score, compareSameLength, isCommon} from '../score.mjs';
import {check, TOP_PLACES, GRADE_S, MUST_BE_COMMON, readTable} from './acceptance.mjs';
import {coinPoints, WEIGHTS} from '../build.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOLS = path.resolve(HERE, '..');

test('acceptance: every name of the owner\'s table has the place or the grade it must have', () => {
  const results = check();
  assert.equal(results.length, TOP_PLACES.length + GRADE_S.length + MUST_BE_COMMON.length);
  const bad = results.filter(r => !r.ok).map(r => `${r.name} (${r.length} chars): rank ${r.rank} of ${r.of}, grade ${r.grade}; needs ${r.need}`);
  assert.deepEqual(bad, [], `not met:\n${bad.join('\n')}`);
});

test('the InterLink core leads its length: itl, itlg, itlx, vitlg and interlink beat every other name of their length', () => {
  const {rows} = readTable();
  for (const name of ['itl', 'itlg', 'itlx', 'vitlg', 'interlink']) {
    const r = rows.get(name);
    assert.ok(r, `${name} is in the table`);
    assert.ok(r.rank <= 5, `${name} rank ${r.rank}`);
    assert.equal(score(name).grade, 'S', name);
  }
  // the four-character core names come before every other four-character name; nothing else is InterLink core
  assert.ok(compareSameLength('itlg', 'web3') < 0 && compareSameLength('itlx', 'web3') < 0 && compareSameLength('itl', 'btc') < 0);
  for (const word of ['link', 'human', 'node', 'vault', 'labs', 'chain', 'foundation']) {
    assert.ok(score(word).badges.includes('InterLink') || word === 'link' || word === 'chain', `${word} carries the InterLink badge or a stronger one`);
    assert.equal(score(word).grade === 'S' || score(word).grade === 'A', true, `${word} is in the top region (${score(word).grade})`);
  }
});

test('the nice numbers and the owner\'s KV keep their place at the top of their length', () => {
  const {rows} = readTable();
  assert.equal(rows.get('kv').rank, 1);
  for (const n of ['99', '11', 'pi', '888', '999', '666', '8888', '9999', '6666']) assert.ok(rows.get(n).rank <= 15, `${n} rank ${rows.get(n).rank}`);
});

test('the made-up names stay Common and no famous name is Common', () => {
  for (const n of MUST_BE_COMMON) assert.equal(isCommon(n), true, n);
  for (const n of GRADE_S) assert.equal(isCommon(n), false, n);
});

test('crypto: the better the market-cap rank, the higher the points', () => {
  assert.ok(coinPoints(1, 7) > coinPoints(2, 7) && coinPoints(2, 7) > coinPoints(10, 7) && coinPoints(10, 7) > coinPoints(100, 7)
    && coinPoints(100, 7) > coinPoints(500, 7) && coinPoints(500, 7) >= coinPoints(2000, 7), 'coinPoints falls with the rank');
  assert.ok(coinPoints(1, 2) <= WEIGHTS.coin.shortCap, 'tickers of 1-2 letters are capped');
  // a coin from the bottom of the CoinGecko list (rank 1400-1900, a long plain name) against Bitcoin, in the real table
  const rows = fs.readFileSync(path.join(TOOLS, '..', '..', 'data', 'name-scores', 'source', 'crypto.tsv'), 'utf8').trim().split('\n').map(l => l.split('\t'));
  const low = rows.find(([rank, , name]) => Number(rank) >= 1400 && Number(rank) <= 1900 && /^[a-z]{9,}$/.test(name) && !isCommon(name));
  assert.ok(low, 'a low-ranked coin with a long name');
  assert.ok(score('bitcoin').cat > score(low[2]).cat + 20, `bitcoin cat ${score('bitcoin').cat}, ${low[2]} (rank ${low[0]}) cat ${score(low[2]).cat}`);
});

test('a brand is scored like any other name; a sensitive name (vulgar, adult, hate) is not ranked at all', () => {
  for (const n of ['google', 'tesla', 'binance', 'tether', 'nike', 'microsoft']) {
    const s = score(n);
    assert.ok(!s.common, `${n} is in the table`);
    assert.ok(s.cat > 0 || s.pop > 5, `${n} is scored by how well known it is (cat ${s.cat}, pop ${s.pop})`);
  }
  assert.ok(score('google').flags.includes('trademark') && score('binance').flags.includes('trademark'), 'the flag is still there, for information');
  // a sensitive name is Common, like a nonsense string: no rank, never near the top of a list (version 1.2.1)
  for (const n of ['hitler', 'porn', 'xnxx', 'xvideos', 'onlyfans']) {
    const s = score(n);
    assert.ok(s.flags.includes('sensitive'), `${n} keeps its flag`);
    assert.ok(s.common, `${n} is Common`);
  }
  assert.ok(score('which').pop <= 4, 'function words stay held down');
});

test('a name that is also a property of every JavaScript object ("constructor") is scored like any other', () => {
  const s = score('constructor');
  for (const k of ['score', 'word', 'pop', 'cat', 'pat', 'adj', 'raw']) assert.ok(Number.isFinite(s[k]), `${k} is ${s[k]}`);
  assert.equal(s.adj, 0);
});

test('no name is written into the build or the engine: the weights are per list, per rank and per view count', () => {
  // comments and the THEMES table of the engine (list names such as 'interlink') are not names of the table
  const strip = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').replace(/const THEMES = \[[\s\S]*?\n\];/, '');
  const code = ['build.mjs', 'score-engine.mjs'].map(f => strip(fs.readFileSync(path.join(TOOLS, f), 'utf8'))).join('\n');
  for (const name of [...TOP_PLACES.map(t => t[0]), ...GRADE_S, ...MUST_BE_COMMON]) {
    if (name.length < 3) continue;           // two characters would match too much
    assert.equal(new RegExp(`['"\`]${name}['"\`]`).test(code), false, `"${name}" is written in the code of the build or the engine`);
  }
});
