/* The acceptance table of the 1.4.0 scoring, as data, and a function that checks a built table against it. The owner searched "cr7" and found
 * no rank ("anh search cr7 thì chưa có hạng em thiếu anh cái tên mà có chữ và số nha"), then added "ví dụ các tên pay999 các thứ ráp giữa số và
 * chữ nổi tiếng thì sao". The audit measured 112 names of letters and digits (cr7, ps5, gta5, f35, ak47, a888...) and found 69 without a score of
 * their own. This table does not change the 45 conditions of 1.2.0 (acceptance.mjs) or the 92 of 1.3.0 (acceptance13.mjs). It is a check of the
 * result, not a way of scoring: the points of a name come from the lists, the sources and the rule of the pair in score-engine.mjs, never from this
 * file.
 *
 *   node tools/name-score/test/acceptance14.mjs [folder with scores-*.csv]     prints the table and exits 1 on a failure
 */
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readTable, DEFAULT_DIR} from './acceptance.mjs';

/* grade S or A (the top 5% of the names of the same length) */
export const GRADE_A = [
  'cr7', 'mj23', 'kb24', 'ps4', 'ps5', 'gta5', 'gta6', 'mp3', 'mp4', 'f35', 'ak47', 'a380', 'b52', 'h2o', '007',      // players, consoles, games, formats, planes, rifles, water, Bond
  'pay999', 'pay888', 'vip999', 'coin999', 'bit888',                                                                     // a famous word of money or crypto and the luckiest numbers
];
/* grade S, A or B (the top 25%): no longer Common, and not at the bottom either */
export const GRADE_B = [
  'kd35', 'lbj23', 'ps2', 'ps3', 'xbox360', 'cs2', 'cs16', 'fifa23', 'h264', 'h265', 'usb4', 'wifi6', 'ipv4', 'ipv6', 's23', 's24', 'a54', 'rtx4090',
  'iphone15', 'iphone16', 'f16', 'f22', 'b747', 'a320', 'e46', 'f40', 'gt3', 'rx7', 'ae86', 's2000', 'g63', '911', 'm16', 'm4a1', 'ar15', 'r2d2', 'c3po',
  'k9', 'co2', 'o2', 'b12', 'y2k', 'l33t', 'n00b', '1337', '1v1', 'b2b', 'p2p', 'c2c', 'o2o',                          // technology, cars, weapons, science, culture, net slang
  'a888', 'v888', 'x888', 'vip888', 'k999', 'b999', 'a168', 'v168', 'x168', 't168', 'vn888', 'bt888',                    // one to three letters and a lucky number
  'pay168', 'cash888', 'bank999', 'bet888', 'win888', 'gold888', 'lucky888',                                             // words of money, betting and luck with a lucky number
  '999pay', '888bet', '168vip',                                                                                         // the number first
  'google999', 'binance888', 'momo999',                                                                                 // a famous brand and a lucky number
  'ps5', '4k', 'mp3', '3d', '5g', 'f1',                                                                                 // names that were low: they are read as often as the rest
];
/* a made-up string of letters and digits, without a source and without a pattern, has no meaning: it stays Common */
export const MUST_BE_COMMON = ['x7q', 'k3zt', 'mq92b'];
/* an everyday word (not money, payment, crypto, a game or a brand) or a function word with a lucky number is not worth much: grade C at most */
export const NOT_ABOVE_C = ['night999', 'the888'];
/* the numbers of names of letters AND digits with a score of their own, per length, in 1.3.0 (the audit of the owner's request) */
export const MIXED_BEFORE = {2: 520, 3: 69, 4: 111, 5: 83, 6: 85, 7: 71, 8: 63};
/* the page keeps this much of its 2,000,000 bytes free (the owner's request of 15:20) */
export const PAGE_LIMIT = 2_000_000, PAGE_FREE = 20_000;

const MIXED_RE = /^(?=.*[a-z])(?=.*[0-9])[a-z0-9]+$/;
export const isMixed = name => MIXED_RE.test(name);

/* -> [{name, kind, length, rank, of, topPct, score, grade, need, ok}] */
export function check14(dir = DEFAULT_DIR) {
  const {rows, size} = readTable(dir);
  const out = [];
  const one = (name, kind, need, ok) => {
    const r = rows.get(name);
    out.push({name, kind, length: name.length, rank: r?.rank ?? null, of: size.get(name.length), topPct: r ? Number(r.top_pct) : null,
      score: r?.score ?? null, grade: r?.grade ?? 'Common', need, ok: ok(r)});
  };
  for (const name of GRADE_A) one(name, 'A', 'grade S or A', r => !!r && (r.grade === 'S' || r.grade === 'A'));
  for (const name of GRADE_B) one(name, 'B', 'grade S, A or B', r => !!r && r.grade !== 'C');
  for (const name of MUST_BE_COMMON) one(name, 'common', 'Common', r => !r);
  for (const name of NOT_ABOVE_C) one(name, 'C', 'grade C at most', r => !r || r.grade === 'C');
  return out;
}

/* -> {length: number of names of letters AND digits that have a score of their own} (2 characters: all 520 of them have, by the rule that
 * every name of 1-2 characters counts; what changes is where they stand) */
export function mixedPerLength(dir = DEFAULT_DIR) {
  const {rows} = readTable(dir);
  const out = {};
  for (const r of rows.values()) if (isMixed(r.name)) out[r.length] = (out[r.length] ?? 0) + 1;
  return out;
}

export function printTable14(results) {
  const pad = (v, n) => String(v ?? '-').padEnd(n);
  console.log(`${pad('name', 12)}${pad('len', 4)}${pad('rank', 8)}${pad('of', 8)}${pad('top%', 8)}${pad('score', 6)}${pad('grade', 8)}${pad('need', 18)}ok`);
  for (const r of results) console.log(`${pad(r.name, 12)}${pad(r.length, 4)}${pad(r.rank, 8)}${pad(r.of, 8)}${pad(r.topPct, 8)}${pad(r.score, 6)}${pad(r.grade, 8)}${pad(r.need, 18)}${r.ok ? 'yes' : 'NO'}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_DIR;
  const results = check14(dir);
  printTable14(results);
  const bad = results.filter(r => !r.ok);
  console.log(bad.length ? `\n${bad.length} of ${results.length} not met: ${bad.map(r => r.name).join(' ')}` : `\nall ${results.length} met`);
  const per = mixedPerLength(dir);
  console.log(`names of letters and digits with a score of their own, per length: ${Object.entries(per).filter(([L]) => L <= 8).map(([L, n]) => `${L}: ${n} (1.3.0: ${MIXED_BEFORE[L] ?? '-'})`).join(', ')}`);
  process.exit(bad.length ? 1 : 0);
}
