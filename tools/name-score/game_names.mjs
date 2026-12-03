/* The score of every name in the game, from the score tables of this folder.
 * Reads index.html (read only) to get the names: its three logic blocks (ins-names, ins-scores, ins-core) are run in a bare
 * VM, as the game tests do. The scores come from score.mjs, so they are the ones of the table just built, even when the
 * scorer inside index.html is still the one of an earlier build (npm run embed-scores brings it up to date).
 * Writes data/name-scores/game-names.csv: tier,name,score,grade,rank_in_length,common
 * Run: node tools/name-score/game_names.mjs
 *
 * Until 1.1.0 this file also had the old score of rar() (old_score, old_grade). The page no longer has that formula
 * (rar() is the scorer now), so those two columns are gone.
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {score} from './score.mjs';
import {buildBlock, currentBlock} from './embed.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
function block(id) {
  const open = `<script id="${id}">`, s = html.indexOf(open);
  if (s < 0) throw new Error(`game_names: <script id="${id}"> not found in index.html`);
  return html.slice(s + open.length, html.indexOf('</script>', s));
}
const ctx = vm.createContext({});
for (const id of ['ins-names', 'ins-scores', 'ins-core']) vm.runInContext(block(id), ctx);
const INS = vm.runInContext('INS', ctx);
if (!INS || !INS.NAMES || !INS.TIERS) throw new Error('game_names: INS.NAMES / INS.TIERS not found');
if (currentBlock(html) !== buildBlock()) console.log('game_names: note: the scorer inside index.html is not the one of score-data.mjs yet; run `npm run embed-scores`');

const ranks = new Map();
for (const g of ['1', '2', '3', '4', '5', '6', '7plus']) {
  const file = path.join(ROOT, 'data', 'name-scores', `scores-${g}.csv`);
  for (const line of fs.readFileSync(file, 'utf8').trim().split('\n').slice(1)) {
    const c = line.split(',');
    ranks.set(c[2], c[1]);
  }
}
const rows = ['tier,name,score,grade,rank_in_length,common'];
const summary = {};
for (const t of INS.TIERS) {
  const s = summary[t] = {names: 0, meaningful: 0};
  for (const n of INS.NAMES[t]) {
    const x = score(n);
    s.names++;
    if (!x.common) s.meaningful++;
    rows.push([t, n, x.score, x.grade, ranks.get(n) ?? '', x.common].join(','));
  }
}
const out = path.join(ROOT, 'data', 'name-scores', 'game-names.csv');
fs.writeFileSync(out + '.tmp', rows.join('\n') + '\n');
fs.renameSync(out + '.tmp', out);
console.log('game_names:', JSON.stringify(summary));
