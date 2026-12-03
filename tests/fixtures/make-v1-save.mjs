// Makes save-v1.json: a saved game exactly as the FIRST prototype wrote it (localStorage key "insfc12").
//
// It runs the original, untouched game script (baseline/ins-name-cards.original.html) in node:vm and plays it
// through its own functions: top-up, packs, a sale, upgrades, matches. The DOM is a do-nothing stand-in and
// timers fire at once, so the game logic runs exactly as written while nothing is drawn. Math.random and the
// date are fixed, so the same save comes out every time (wallet.test.mjs checks that it still does).
//
// usage: node tests/fixtures/make-v1-save.mjs [path-to-original-html] > tests/fixtures/save-v1.json
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ORIGINAL_HTML = path.join(here, '..', '..', 'baseline', 'ins-name-cards.original.html');

/** The JSON text the original game stores after the scripted session below. */
export function makeV1Save(originalHtml = ORIGINAL_HTML) {
  const html = readFileSync(originalHtml, 'utf8');
  const open = html.indexOf('<script>'), close = html.lastIndexOf('</script>');
  if (open < 0 || close < open) throw new Error(`${originalHtml} does not hold the original game script`);
  const script = html.slice(open + '<script>'.length, close);

  /* any property, any call, any assignment: accepted and ignored */
  const nothing = new Proxy(function () {}, {
    get: (target, key) => (key === Symbol.toPrimitive ? () => '' : nothing),
    apply: () => nothing,
    set: () => true,
  });
  const stored = {};
  let seed = 20261130;
  const fixedRandom = () => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 0x80000000; };
  const context = vm.createContext({
    document: nothing,
    window: nothing,
    matchMedia: () => ({ matches: true }),               // reduced motion: the game skips its reel animation
    setTimeout: callback => { callback(); return 0; },
    clearTimeout: () => {},
    localStorage: { getItem: key => (key in stored ? stored[key] : null), setItem: (key, value) => { stored[key] = String(value); } },
    fixedRandom,
  });
  vm.runInContext('Math.random = fixedRandom; Date = class extends Date { constructor() { super(Date.UTC(2026, 10, 30, 10)); } };', context);
  vm.runInContext(script, context, { filename: originalHtml });
  vm.runInContext(`
    topup(500);
    for (let i = 0; i < 4; i++) openPack(10);              // 40 Starter packs
    curPack = 1; openPack(10);                             // 10 Pro packs
    curPack = 2; for (let i = 0; i < 3; i++) openPack(10); // 30 Elite packs
    curPack = 0;
    sell([...S.inv].sort(byPower).at(-1));                 // sell the weakest card
    for (const target of [6, 6, 6, 5, 5]) {                // five upgrades, whatever the dice say
      upTarget = target; upSel = []; autoFill();
      if (upSel.length === RECIPE[target]) doUpgrade();
    }
    upTarget = null;
    autoPick();
    for (const level of ['easy', 'easy', 'normal', 'hard', 'easy']) { diff = level; startMatch(); closeStage(); }
    save();
  `, context);
  if (!stored.insfc12) throw new Error('the original game did not write its save');
  return stored.insfc12;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.stdout.write(makeV1Save(process.argv[2]) + '\n');
