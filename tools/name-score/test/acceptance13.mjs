/* The acceptance table of the 1.3.0 scoring, as data, and a function that checks a built table against it. The owner asked on
 * 2026-12-01 "còn từ nào chưa có ko hoặc e nghĩ mình chưa định giá đúng"; the audit of 1.2.1 (478 sample names) found brands and
 * technology scored too low, ordinary first names and surnames at the top, letter patterns too light, and new names missing.
 * This table does not change the 45 conditions of 1.2.0 (acceptance.mjs). It is a check of the result, not a way of scoring: the
 * points of a name come from the lists and the weights in build.mjs, never from this file.
 *
 *   node tools/name-score/test/acceptance13.mjs [folder with scores-*.csv]     prints the table and exits 1 on a failure
 */
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readTable, DEFAULT_DIR} from './acceptance.mjs';

/* grade S or A (the top 5% of the names of the same length) */
export const GRADE_SA = [
  'tiktok', 'samsung', 'adidas', 'rolex', 'gucci', 'minecraft', 'fortnite', 'roblox', 'shopee', 'zalo', 'lazada', 'vinfast', 'wechat', 'grok',
  'nintendo', 'netflix', 'mastercard', 'lamborghini',                           // brands, technology, Vietnam and South-East Asia
  'woow', 'abab', 'aabb', 'abba', 'qwer', 'asdf',                               // letter patterns
];
/* [name, the best share of the names of its length it must be in, in percent] */
export const TOP_PERCENT = [
  ...['prada', 'pepsi', 'honda', 'porsche', 'pikachu', 'tiki', 'fpt', 'aws', 'copilot', 'steam', 'stripe'].map(n => [n, 10]),
  ...['mistral', 'deepseek', 'midjourney', 'gamefi', 'socialfi', 'jisoo', 'sontung', 'jackma'].map(n => [n, 25]),   // and not Common
];
/* [name, worst place allowed among the names of the same length] */
export const TOP_PLACES_13 = [
  ['888888', 15], ['999999', 15], ['666666', 15], ['88888', 15], ['99999', 15], ['66666', 15],
  ['wallet', 30], ['crypto', 30], ['token', 30], ['block', 30], ['chain', 30], ['coin', 30],
];
/* ordinary first names and surnames, and names of the news: not in the top 1% of their length */
export const NOT_S = [
  'john', 'james', 'ford', 'bell', 'west', 'bush', 'hannah', 'johnson', 'kennedy', 'kirk', 'vance', 'epstein', 'sweeney', 'renner', 'jenner',
  'willis', 'miller', 'adams', 'moore', 'brown', 'michael', 'william', 'simpson', 'roberts', 'collins',
];
/* [a, b]: a must rank above b (5 characters) */
export const ABOVE = ['block', 'chain', 'token'].flatMap(a => ['night', 'great', 'close', 'stone'].map(b => [a, b]));
/* the 40 best names of each of these lengths: at most a third may be names of people (first name, surname, famous person, celebrity) */
export const TOP_LENGTHS = [3, 4, 5, 6, 7];
export const TOP_N = 40;
export const MAX_PEOPLE = Math.floor(TOP_N / 3);          // 13 of 40
export const PEOPLE_LISTS = new Set(['fame', 'person', 'surname', 'celeb']);

/* -> [{name, kind, length, rank, of, topPct, score, grade, need, ok}] */
export function check13(dir = DEFAULT_DIR) {
  const {rows, size} = readTable(dir);
  const out = [];
  const one = (name, kind, need, ok) => {
    const r = rows.get(name);
    out.push({name, kind, length: name.length, rank: r?.rank ?? null, of: size.get(name.length), topPct: r ? Number(r.top_pct) : null,
      score: r?.score ?? null, grade: r?.grade ?? 'Common', need, ok: !!r && ok(r)});
  };
  for (const name of GRADE_SA) one(name, 'grade', 'grade S or A', r => r.grade === 'S' || r.grade === 'A');
  for (const [name, pct] of TOP_PERCENT) one(name, 'percent', `top ${pct}%`, r => Number(r.top_pct) <= pct);
  for (const [name, max] of TOP_PLACES_13) one(name, 'place', `rank <= ${max}`, r => r.rank <= max);
  for (const name of NOT_S) {
    const r = rows.get(name);
    out.push({name, kind: 'notS', length: name.length, rank: r?.rank ?? null, of: size.get(name.length), topPct: r ? Number(r.top_pct) : null,
      score: r?.score ?? null, grade: r?.grade ?? 'Common', need: 'not grade S', ok: !r || r.grade !== 'S'});
  }
  for (const [a, b] of ABOVE) {
    const ra = rows.get(a), rb = rows.get(b);
    out.push({name: `${a}>${b}`, kind: 'order', length: a.length, rank: ra?.rank ?? null, of: size.get(a.length), topPct: null, score: ra?.score ?? null,
      grade: ra?.grade ?? 'Common', need: `${a} above ${b} (${rb?.rank ?? '-'})`, ok: !!ra && !!rb && ra.rank < rb.rank});
  }
  return out;
}

/* -> {length: {people: [names], count, of: TOP_N, kinds: {list: count}, top: [{name, cat_src}]}}: the TOP_N best names of each length
 * and how many of them take their points from a list of people */
export function peopleInTop(dir = DEFAULT_DIR, lengths = TOP_LENGTHS, n = TOP_N) {
  const {rows} = readTable(dir);
  const out = {};
  for (const L of lengths) {
    const top = [...rows.values()].filter(r => r.length === L && r.rank <= n).sort((a, b) => a.rank - b.rank);
    const kinds = {};
    for (const r of top) kinds[r.cat_src || '-'] = (kinds[r.cat_src || '-'] ?? 0) + 1;
    const people = top.filter(r => PEOPLE_LISTS.has(r.cat_src)).map(r => r.name);
    out[L] = {people, count: people.length, of: top.length, kinds, top: top.map(r => ({name: r.name, cat_src: r.cat_src, grade: r.grade}))};
  }
  return out;
}

export function printTable13(results) {
  const pad = (v, n) => String(v ?? '-').padEnd(n);
  console.log(`${pad('name', 16)}${pad('len', 4)}${pad('rank', 8)}${pad('of', 8)}${pad('top%', 8)}${pad('score', 6)}${pad('grade', 8)}${pad('need', 26)}ok`);
  for (const r of results) console.log(`${pad(r.name, 16)}${pad(r.length, 4)}${pad(r.rank, 8)}${pad(r.of, 8)}${pad(r.topPct, 8)}${pad(r.score, 6)}${pad(r.grade, 8)}${pad(r.need, 26)}${r.ok ? 'yes' : 'NO'}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_DIR;
  const results = check13(dir);
  printTable13(results);
  const bad = results.filter(r => !r.ok);
  console.log(bad.length ? `\n${bad.length} of ${results.length} not met: ${bad.map(r => r.name).join(' ')}` : `\nall ${results.length} met`);
  const people = peopleInTop(dir);
  for (const [L, v] of Object.entries(people)) {
    console.log(`${L} characters: ${v.count} of the best ${v.of} take their points from a list of people (limit ${MAX_PEOPLE}): ${v.people.join(' ')}`);
  }
  const tooMany = Object.entries(people).filter(([, v]) => v.count > MAX_PEOPLE).map(([L]) => L);
  if (tooMany.length) console.log(`more than ${MAX_PEOPLE} people in the best ${TOP_N} of length: ${tooMany.join(' ')}`);
  process.exit(bad.length || tooMany.length ? 1 : 0);
}
