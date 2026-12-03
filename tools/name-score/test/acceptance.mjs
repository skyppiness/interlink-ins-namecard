/* The acceptance table of the 1.2.0 scoring (owner's note of 2026-12-01: famous names, InterLink names and popular
 * crypto were scored too low) as data, and a function that checks a built table against it. Used by acceptance.test.mjs
 * (on data/name-scores) and by hand while tuning the weights (on a scratch build). It is a check of the result, not a
 * way of scoring: the points of a name come from the lists and the weights in build.mjs, never from this file.
 *
 *   node tools/name-score/test/acceptance.mjs [folder with scores-*.csv]     prints the table and exits 1 on a failure
 */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_DIR = path.resolve(HERE, '..', '..', '..', 'data', 'name-scores');

/* [name, worst place allowed among the meaningful names of the same length] */
export const TOP_PLACES = [
  ['itl', 5], ['itlg', 5], ['itlx', 5], ['vitlg', 5], ['interlink', 5],                         // the InterLink core
  ['link', 20], ['musk', 20], ['doge', 20], ['usdt', 20], ['web3', 20],                         // 4 characters
  ['eth', 20], ['btc', 20], ['bnb', 20], ['sol', 20], ['xrp', 20],                              // 3 characters
  ['trump', 20], ['solana', 20], ['bitcoin', 20], ['ethereum', 20],
  ['kv', 1],                                                                                    // the owner's pin
  ['99', 15], ['11', 15], ['pi', 15], ['888', 15], ['999', 15], ['666', 15],                    // the nice numbers keep their place
  ['8888', 15], ['9999', 15], ['6666', 15],
];
/* grade S = the top 1% of the names of the same length */
export const GRADE_S = ['elon', 'jobs', 'gates', 'putin', 'messi', 'obama', 'bezos', 'tesla', 'apple', 'google', 'binance', 'tether', 'satoshi', 'vitalik'];
/* made-up strings must stay Common (no row in the table, so no place and no grade) */
export const MUST_BE_COMMON = ['xqzt', 'yunidd'];

export function readTable(dir = DEFAULT_DIR) {
  const rows = new Map(), size = new Map();
  for (const g of ['1', '2', '3', '4', '5', '6', '7plus']) {
    const [head, ...lines] = fs.readFileSync(path.join(dir, `scores-${g}.csv`), 'utf8').trim().split('\n');
    const cols = head.split(',');
    for (const l of lines) {
      const c = l.split(',');
      const r = Object.fromEntries(cols.map((k, i) => [k, c[i]]));
      r.rank = Number(r.rank); r.length = Number(r.length); r.score = Number(r.score); r.raw = Number(r.raw);
      rows.set(r.name, r);
      size.set(r.length, (size.get(r.length) ?? 0) + 1);
    }
  }
  return {rows, size};
}

/* -> [{name, kind, length, rank, of, score, grade, need, ok}] */
export function check(dir = DEFAULT_DIR) {
  const {rows, size} = readTable(dir);
  const out = [];
  for (const [name, max] of TOP_PLACES) {
    const r = rows.get(name);
    out.push({name, kind: 'place', length: name.length, rank: r?.rank ?? null, of: size.get(name.length), score: r?.score ?? null,
      grade: r?.grade ?? 'Common', need: `rank <= ${max}`, ok: !!r && r.rank <= max});
  }
  for (const name of GRADE_S) {
    const r = rows.get(name);
    out.push({name, kind: 'grade', length: name.length, rank: r?.rank ?? null, of: size.get(name.length), score: r?.score ?? null,
      grade: r?.grade ?? 'Common', need: 'grade S', ok: !!r && r.grade === 'S'});
  }
  for (const name of MUST_BE_COMMON) {
    out.push({name, kind: 'common', length: name.length, rank: null, of: size.get(name.length), score: 1, grade: rows.has(name) ? rows.get(name).grade : 'Common',
      need: 'Common', ok: !rows.has(name)});
  }
  return out;
}

export function printTable(results) {
  const pad = (v, n) => String(v ?? '-').padEnd(n);
  console.log(`${pad('name', 11)}${pad('len', 4)}${pad('rank', 8)}${pad('of', 8)}${pad('score', 6)}${pad('grade', 8)}${pad('need', 14)}ok`);
  for (const r of results) console.log(`${pad(r.name, 11)}${pad(r.length, 4)}${pad(r.rank, 8)}${pad(r.of, 8)}${pad(r.score, 6)}${pad(r.grade, 8)}${pad(r.need, 14)}${r.ok ? 'yes' : 'NO'}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const results = check(process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_DIR);
  printTable(results);
  const bad = results.filter(r => !r.ok);
  console.log(bad.length ? `\n${bad.length} of ${results.length} not met: ${bad.map(r => r.name).join(' ')}` : `\nall ${results.length} met`);
  process.exit(bad.length ? 1 : 0);
}
