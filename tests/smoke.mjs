// Regression run of the real page in headless Chrome (DevTools pipe, no packages).
// It plays the game through its UI with real mouse clicks and checks the result of every step: ITL, ITLG,
// trophies, the season pools, cards, the ledger and what is stored. Scenarios:
//   flow      the whole game once: packs, cards, upgrade, a Practice match, a staked match, sheets, reload
//   forced    scripted rolls: staked wins and losses at the three tables, Practice, both upgrade results
//   soldout   a name length runs out (on the small test pool: the pool of the game is the whole score table, 132,000 names):
//             the test drawer's switch, value moves on, a pack sells out half-way, sold-out packs
//   reload    the page is reloaded right after a stake is confirmed: the result is already final
//   legacy    a save written by the first prototype (version 1)      v2  a save of the two-token build
//   v3        a save of the first-pool build (a box and a vault of 1,456 names, version 3)
//   broken    a save that cannot be read                             quota  the browser refuses to store
//   controls  every remaining button, chip (the Strength sort among them), lock state and test tool
//   scores    the name score on screen: Common cards say "Common", their detail sheet, the odds sheet, a Practice match with Common cards
//   many      a hundred cards in hand: the Cards, Upgrade and Battle screens, the save and the match-making stay fast (times in out.perf)
//
// usage: node tests/smoke.mjs <path-to-html> <out-dir> [--seed=N] [--only=flow,forced,...] [--offline] [--slow=N]
//   --seed=N     another deal of the cards (default 1; the run is the same every time for a given seed)
//   --only=a,b   run only these scenarios
//   --offline    block the web fonts, the one thing the page fetches: the game has to work without a network
//   --slow=N     every wait of the run lasts N times as long before it gives up (default 1: the waits as they are written). For a busy
//                machine, whose frames and timers come late (see out.waits: the slowest waits of the run and how much of their time they took).
//                It only gives more patience: no check changes, and the waits written here are the ones a quiet machine needs.
// A Mac that sleeps in the middle of a run is not a slow machine: the run keeps it awake (caffeinate -i, for as long as the run lasts) and times its
// waits with the monotonic clock, which does not count the time spent asleep. (Two runs of 2 December failed with "timeout" for that reason: the
// laptop, on battery, went to sleep a minute after the last keypress, once for 17 minutes, and the wall clock counted the sleep as waiting.)
// Prints a JSON report (also saved as <out-dir>/result.json, screenshots in <out-dir>/shots).
// Exit code 0 only when every check passed and the page logged no unexpected error.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { launch, keepAwake, sleep as pause } from './lib/chrome.mjs';

const SCENARIOS = ['flow', 'forced', 'soldout', 'reload', 'legacy', 'v2', 'v3', 'broken', 'quota', 'controls', 'scores', 'many'];
const args = process.argv.slice(2), flags = Object.fromEntries(args.filter(a => a.startsWith('--')).map(a => a.slice(2).split('=')));
const [htmlPath, outDir] = args.filter(a => !a.startsWith('--'));
const usage = `usage: node tests/smoke.mjs <html> <out-dir> [--seed=N] [--only=${SCENARIOS.join(',')}] [--offline] [--slow=N]`;
const badFlags = Object.keys(flags).filter(f => !['seed', 'only', 'offline', 'slow'].includes(f));
if (badFlags.length) { console.error(`unknown option: --${badFlags.join(', --')}\n${usage}`); process.exit(2); }
const offline = 'offline' in flags;
if (!htmlPath || !outDir) { console.error(usage); process.exit(2); }
if (!existsSync(htmlPath)) { console.error('file not found: ' + htmlPath); process.exit(2); }
const seed = flags.seed === undefined ? 1 : Number(flags.seed);
if (!Number.isInteger(seed) || seed < 0) { console.error(`--seed must be a whole number, got ${flags.seed}\n${usage}`); process.exit(2); }
/* --slow=N: N times the patience, N at least 1 (a shorter wait than the one written would make the run fail for no reason of the game's) */
const slow = !('slow' in flags) ? 1 : Number(flags.slow);
if (!Number.isFinite(slow) || slow < 1 || flags.slow === '') { console.error(`--slow must be a number of at least 1, got ${flags.slow === undefined ? 'nothing' : JSON.stringify(flags.slow)}\n${usage}`); process.exit(2); }
/** a fixed pause of the run: waiting for an animation to end, or for a sheet to slide in. It is a wait, so it lasts `slow` times as long. */
const sleep = ms => pause(ms * slow);
const only = flags.only ? flags.only.split(',') : SCENARIOS;
const unknown = only.filter(s => !SCENARIOS.includes(s));
if (unknown.length) { console.error(`unknown scenario: ${unknown.join(', ')}\n${usage}`); process.exit(2); }
const shotDir = path.join(outDir, 'shots');
mkdirSync(shotDir, { recursive: true });
/* screenshots of an earlier run (its own numbered files only) go first: a stale 99-error.png would look like a failure of this run */
for (const old of readdirSync(shotDir)) if (/^\d\d-[\w-]+\.png$/.test(old)) rmSync(path.join(shotDir, old));
const here = path.dirname(fileURLToPath(import.meta.url));
const SAVE_KEY = 'ins-name-cards.save', LEGACY_KEY = 'insfc12';
const fixture = name => readFileSync(path.join(here, 'fixtures', name), 'utf8').trim();
const money = n => n.toLocaleString('en-US', { maximumFractionDigits: 4 });      // the page's own number format

const out = { file: htmlPath, seed, offline, slow, scenarios: only, steps: [], checks: [], warnings: [], errors: [], expectedErrors: [], shots: [] };
keepAwake(e => out.warnings.push(`the Mac could not be kept awake for the run (caffeinate: ${e.message}); a sleep in the middle of it would stop the run, not fail it`));

/* ---------- checks ---------- */
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** Records one comparison. A failed check does not stop the run: the report lists every difference. */
function check(name, actual, expected) {
  const ok = same(actual, expected);
  out.checks.push(ok ? { name, ok } : { name, ok, expected, actual });
  return ok;
}
function truthy(name, condition, detail) {
  out.checks.push(condition ? { name, ok: true } : { name, ok: false, detail });
  return !!condition;
}

/* ---------- browser ---------- */
const browser = await launch({ width: 440, height: 900, slow });
const ev = browser.evaluate, waitFor = browser.waitFor;
/* --offline: the only thing the page fetches is its web fonts; with them blocked the game has to run all the same */
if (offline) await browser.send('Network.setBlockedURLs', { urls: ['*://fonts.googleapis.com/*', '*://fonts.gstatic.com/*'] });

/* Math.random is replaced before the page's own scripts run: seeded, so every run pulls the same cards,
   with a switch to force every roll to one value (an upgrade: 0 succeeds, 0.999999 fails), and with a queue
   of rolls to hand out next (a match is decided by the draw of the pairs: the queue holds a draw). */
await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  let a = ${seed} >>> 0, forced = null, queue = [];
  const next = () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  Math.random = () => (queue.length ? queue.shift() : forced === null ? next() : forced);
  window.__rng = { force(v) { forced = v; }, release() { forced = null; }, script(rolls) { queue = [...rolls]; }, left() { return queue.length; } };
})();` });

/* Everything the page logs as an error or a warning fails the run, with two exceptions:
   the web fonts (the game must work offline) and errors a scenario provokes on purpose. */
const EXTERNAL = /fonts\.googleapis\.com|fonts\.gstatic\.com/;
let expected = null;
function report(text) {
  if (EXTERNAL.test(text)) { const w = 'web font not loaded: ' + text; if (!out.warnings.includes(w)) out.warnings.push(w); return; }
  if (expected && expected.patterns.some(p => p.test(text))) { expected.seen.push(text); return; }
  out.errors.push(text);
}
const requestUrl = new Map();
browser.on('Network.requestWillBeSent', p => requestUrl.set(p.requestId, p.request.url));
browser.on('Network.loadingFailed', p => report(`network: ${p.errorText} ${requestUrl.get(p.requestId) || ''}`));
browser.on('Runtime.exceptionThrown', p => report('exception: ' + (p.exceptionDetails.exception?.description || p.exceptionDetails.text)));
browser.on('Runtime.consoleAPICalled', p => { if (['error', 'warning', 'assert'].includes(p.type)) report(`console.${p.type}: ` + p.args.map(a => a.value ?? a.description ?? '').join(' ')); });
browser.on('Log.entryAdded', p => { if (['error', 'warning'].includes(p.entry.level)) report(`log.${p.entry.level}: ${p.entry.text} ${p.entry.url || ''}`); });
/** Runs fn while errors matching the patterns are expected; each pattern has to show up at least once. */
async function expecting(patterns, fn) {
  expected = { patterns, seen: [] };
  let seen;
  try { await fn(); await sleep(150); } finally { seen = expected.seen; expected = null; }
  for (const p of patterns) truthy(`the page reported the error ${p}`, seen.some(t => p.test(t)), seen);
  out.expectedErrors.push(...seen);
}

/* ---------- page helpers ---------- */
const byId = id => `document.getElementById(${JSON.stringify(id)})`;
const $ = {
  stageOn: `${byId('stage')}.classList.contains('on')`,
  sheetOn: `${byId('scrim')}.classList.contains('on')`,
  devOn: `${byId('devscrim')}.classList.contains('on')`,
  toast: `(() => { const t = ${byId('toast')}; return t.style.display === 'block' ? t.textContent : ''; })()`,
  /* visible <button> whose label starts with the given text */
  button: text => `[...document.querySelectorAll('button')].find(b => b.getClientRects().length && b.innerText.trim().startsWith(${JSON.stringify(text)}))`,
  /* visible <button> whose first line is exactly the given text */
  exact: text => `[...document.querySelectorAll('button')].find(b => b.getClientRects().length && b.innerText.trim().split('\\n')[0].trim() === ${JSON.stringify(text)})`,
  /* text of each matching element: the texts of its direct child nodes joined by a space (no dependence on line breaks or text-transform) */
  texts: selector => `[...document.querySelectorAll(${JSON.stringify(selector)})].map(d => [...d.childNodes].map(c => c.textContent.replace(/\\s+/g, ' ').trim()).filter(Boolean).join(' '))`,
  text: selector => `(document.querySelector(${JSON.stringify(selector)}) || { textContent: '' }).textContent.replace(/\\s+/g, ' ').trim()`,
  /* numbers straight from the game state, next to what the wallet bar shows */
  state: `({ itl: INS.balance(S, 'ITL'), itlg: INS.balance(S, 'ITLG'), trophies: INS.seasonTrophies(S), shown: [${byId('bal')}.textContent, ${byId('balg')}.textContent, ${byId('tro')}.textContent],
    cards: S.inv.length, squad: S.squad.length, today: S.staked.today, practice: S.practice, ledger: S.ledger.length,
    pools: [S.season.tables.t10.pool, S.season.tables.t50.pool, S.season.tables.t250.pool], tableTrophies: [S.season.tables.t10.trophies, S.season.tables.t50.trophies, S.season.tables.t250.trophies] })`,
  lastEntry: `S.ledger[S.ledger.length - 1]`,
  /* the whole state is consistent (names unique, squad owned, wallet equal to its ledger) and survives a save */
  sound: `(() => { try { INS.checkState(S); return 'ok'; } catch (e) { return e.message; } })()`,
  stored: `Object.keys(localStorage).sort()`,
  saved: `JSON.parse(localStorage.getItem(${JSON.stringify(SAVE_KEY)}))`,
  seqDone: `!!${byId('seq')} && ${byId('seq')}.classList.contains('s6')`,
  fuseDone: `!!${byId('fuse')} && ${byId('fuse')}.classList.contains('s4')`,
  matchDone: `!!document.querySelector('#mend .res') && !!document.querySelector('#mend .col')`,
};
async function shot(name) {
  await Promise.race([ev('document.fonts.ready.then(() => true)', true), sleep(3000)]);
  await browser.screenshot(path.join(shotDir, name + '.png'));
  out.shots.push(name);
}
async function rawClick(x, y, label) {
  await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await browser.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await browser.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  out.steps.push(label);
}
/* Real mouse click at the element's centre, with a hit test so a covered button is reported.
   The click waits until the element has stopped moving: a sheet slides in for a quarter of a second, and a click
   aimed at a button on its way up lands on the button below it. First the animations that carry the element end
   (endless ones, like the floating pack, do not count), then the element has to be at the same place for two frames
   (at most 45 frames). A toast lies over the header for two seconds: when it covers the target the click waits for
   it to go, as a player would, and the wait is listed in the steps. */
async function click(elExpr, label) {
  const r = await ev(`(async () => { const find = () => ${elExpr};
    const centre = e => { const b = e.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; };
    const settle = async () => { let el = find(); if (!el) return null; el.scrollIntoView({ block: 'center', inline: 'center' });
      const carrying = document.getAnimations().filter(a => a.playState === 'running' && a.effect && a.effect.target && a.effect.target.contains(el) && Number.isFinite(a.effect.getComputedTiming().endTime));
      await Promise.race([Promise.allSettled(carrying.map(a => a.finished)), new Promise(done => setTimeout(done, ${2000 * slow}))]);
      el = find(); if (!el) return null;
      let [x, y] = centre(el);
      for (let frames = 0; frames < ${Math.round(45 * slow)}; frames++) { await new Promise(done => requestAnimationFrame(() => done())); el = find(); if (!el) return null;
        const [nx, ny] = centre(el), still = Math.abs(nx - x) < 0.5 && Math.abs(ny - y) < 0.5; x = nx; y = ny; if (still) break; }
      return { el, x, y, top: document.elementFromPoint(x, y) }; };
    let at = await settle(), waited = false; if (!at) return null;
    const toast = document.getElementById('toast');
    if (at.top === toast) { waited = true;
      for (const t0 = performance.now(); toast.style.display !== 'none' && performance.now() - t0 < ${4000 * slow};) await new Promise(done => setTimeout(done, 50));
      at = await settle(); if (!at) return null; }
    const { el, x, y, top } = at;
    return { x, y, waited, disabled: !!el.disabled, hit: !!top && (top === el || el.contains(top)), top: top ? top.tagName + '.' + String(top.className) : 'none' }; })()`, true);
  if (!r) throw new Error('element not found: ' + label);
  if (r.disabled) throw new Error('button is disabled: ' + label);
  if (r.waited) out.steps.push(`(waited for the toast over "${label}" to go)`);
  if (!r.hit) out.warnings.push(`"${label}" is covered by ${r.top} at its centre`);
  await rawClick(r.x, r.y, label);
}
const url = pathToFileURL(path.resolve(htmlPath)).href;
let visited = false;
/** Starts the page on a clean localStorage holding exactly `storage`. The seeded Math.random restarts with the page. */
async function boot({ reducedMotion = false, storage = {} } = {}) {
  await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reducedMotion ? 'reduce' : 'no-preference' }] });
  if (!visited) { await browser.load(url); visited = true; }       // a first visit, to reach this page's localStorage
  await ev(`(() => { localStorage.clear(); const items = ${JSON.stringify(storage)}; for (const k in items) localStorage.setItem(k, items[k]); return true; })()`);
  await browser.load();
}
const openTab = async (id, label) => { await click(byId('n-' + id), 'tab ' + label); await waitFor(`${byId('v-' + id)}.classList.contains('on')`, label + ' view'); };
/* the test tools live in a drawer behind the Test chip of the header */
const devOpen = async () => { await click(`document.querySelector('.devbtn')`, 'Test chip'); await waitFor($.devOn, 'test drawer'); };
const devClose = async () => { await click(`document.querySelector('#devscrim .x')`, 'close test drawer'); await waitFor(`!${$.devOn}`, 'test drawer closes'); };
const dev = async (label, exact = true) => { await devOpen(); await click(exact ? $.exact(label) : $.button(label), label); };
const devTool = async label => { await dev(label); if (await ev($.devOn)) await devClose(); };
const closeSheetX = async () => { await click(`document.querySelector('#sheet .shd .x')`, 'close sheet (x)'); await waitFor(`!${$.sheetOn}`, 'sheet closes', 3000); };
const force = roll => ev(`(__rng.force(${roll}), true)`), release = () => ev(`(__rng.release(), true)`);
/* Duels are certain, so a match is won or lost by the cards on the table and the draw of the pairs. To get a wanted
   result the test replays the match in the page with candidate rolls (the same INS functions, on a copy of the state)
   and queues the first run of rolls that ends in that result: exactly the rolls the game will ask for next. */
async function scriptOutcome(play, want, label) {
  const queued = await ev(`(() => { let s = 12345; const lcg = () => (s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff) / 0x80000000; const play = ${play};
    for (let k = 0; k < 3000; k++) { const rolls = []; const rng = () => { const r = lcg(); rolls.push(r); return r; };
      if (play(rng) === ${JSON.stringify(want)}) { __rng.script(rolls); return rolls.length; } }
    return 0; })()`);
  if (!queued) throw new Error(`${label}: none of 3,000 draws ends in "${want}"`);
  return queued;
}
/* the squads on the offer screen, paired the way INS.stakeMatch pairs them */
const STAKED_DRAW = `rng => INS.playMatch(INS.matchPairs([...M.me], [...M.op], { mine: 'random', theirs: 'random' }, rng), rng).outcome`;
/* a Practice match of the squad against the bot level that is selected */
const PRACTICE_DRAW = `rng => INS.practiceMatch(JSON.parse(JSON.stringify(S)), diff, rng).outcome`;

/* open n packs with the buttons, wait for the reveal to finish */
async function openPacks(n, skip = true) {
  await click(byId(n === 1 ? 'b1' : 'b10'), `Open ${n}`);
  await waitFor(`${$.stageOn} && !!${byId('seq')}`, `opening sequence after Open ${n}`, 5000);
  if (skip && !(await ev($.seqDone))) await click(`document.querySelector('#seq .skip')`, 'Skip opening');
  await waitFor($.seqDone, 'reveal', 12000);
}
const keep = async label => { await click($.button(label), label); await waitFor(`!${$.stageOn}`, `stage closes after ${label}`, 3000); };
/* a staked match from the Battle tab to the result screen; returns what the game booked and what the screen says */
async function stakedMatch(startButton, want, shotName) {
  const before = await ev($.state);
  await click($.button(startButton), startButton);
  await waitFor(`!!${$.button('Confirm')} || !!document.querySelector('#mbody .empty')`, 'fair match or no opponent', 8000);
  if (await ev(`!!document.querySelector('#mbody .empty')`)) throw new Error('no fair opponent was found for the squad');
  const offer = await ev(`({ chance: M.found.chance, shownChance: ${$.text('#chance span b')}, mine: [...M.me], theirs: [...M.op], held: M.op.filter(n => S.inv.includes(n)),
    mineLengths: M.me.map(n => n.length).sort((a, b) => a - b).join(), theirLengths: M.op.map(n => n.length).sort((a, b) => a - b).join(), stake: M.table.stake, wl: ${$.texts('#mbody .wl2 > div')}, untouched: ${$.state} })`);
  if (shotName) await shot(shotName);
  if (want) await scriptOutcome(STAKED_DRAW, want, 'staked match');
  await click($.button('Confirm'), 'Confirm stake');
  /* the match is booked the moment the stake is confirmed: read it before a single duel is shown */
  const booked = await ev(`({ res: { outcome: M.res.outcome, net: M.res.net, fee: M.res.fee, pot: M.res.pot, payout: M.res.payout, my: M.res.my, op: M.res.op, trophies: M.res.trophies, share: M.res.share, table: M.res.table },
    state: ${$.state}, saved: (s => ({ itlg: s.wallet.ITLG, today: s.staked.today, pools: [s.season.tables.t10.pool, s.season.tables.t50.pool, s.season.tables.t250.pool] }))(${$.saved}) })`);
  if (want) check(`Staked match scripted to "${want}": the draw of the pairs decided it, and every scripted roll was used`, [booked.res.outcome, await ev('__rng.left()')], [want, 0]);
  await waitFor(`!!${byId('skip')} || ${$.matchDone}`, 'duels start', 8000);
  return { before, offer, booked };
}
async function matchResult() {
  await waitFor(`!!${byId('skip')} || ${$.matchDone}`, 'duels start', 8000);
  /* Skip only speeds the replay up (with reduced motion it is fast already). It is pressed while at least two duels
     are still to come, so the button cannot vanish under the click. */
  if (await ev(`!${$.matchDone} && !M.fast && M.i <= 2`)) await click(byId('skip'), 'Skip match');
  await waitFor($.matchDone, 'match result', 25000);
  /* the ITLG figure of a staked match counts up for 0.7 s, half a second after the result shows */
  await waitFor(`!document.querySelector('#pnum') || document.querySelector('#pnum').textContent === (M.res.outcome === 'w' ? '+' + M.res.payout : '−' + M.res.stake)`, 'the ITLG figure of the result', 5000);
  return ev(`({ result: ${$.text('#mend .res')}, score: ${byId('sc')}.textContent, payout: ${$.text('#pnum')}, text: ${$.text('#mend .payout .dim, #mend > .dim')}, rw: ${$.texts('#mend .rw span')},
    rows: document.querySelectorAll('#mend .sumt tr').length, state: ${$.state} })`);
}
/* the four things every step of the game is checked for: ITL, ITLG, season trophies, the pools of the three tables */
const purse = state => ({ itl: state.itl, itlg: state.itlg, trophies: state.trophies, pools: state.pools });
const SEEDED = [15000, 9000, 6000];
/* checks one finished staked match against the rules: money, fee, pool, trophies, daily count, what the screen says */
function checkStaked(label, m, r, index) {
  const { before, offer, booked } = m, res = booked.res, stake = offer.stake, won = res.outcome === 'w', i = index;
  check(`${label}: a fair opponent (same lengths, none of my cards, 45–55%)`, [offer.held, offer.theirLengths, offer.chance >= 0.45 && offer.chance <= 0.55, offer.shownChance], [[], offer.mineLengths, true, Math.round(offer.chance * 100) + '%']);
  check(`${label}: the offer shows what is at stake, and nothing has moved yet`, [offer.wl, offer.untouched], [[`If you win, you take ${money(stake * 1.9)}`, `If you lose, you lose ${stake}`], before]);
  check(`${label}: pot, fee and net follow the table`, [res.pot, res.fee, res.net, res.payout], [stake * 2, stake * 0.1, won ? stake * 0.9 : -stake, won ? stake * 1.9 : 0]);
  const pools = [...before.pools]; pools[i] = +(pools[i] + stake * 0.1).toFixed(4);
  const tro = [...before.tableTrophies]; tro[i] = Math.max(0, tro[i] + (won ? 20 : -10));
  const want = { ...before, itlg: +(before.itlg + res.net).toFixed(4), today: before.today + 1, pools, tableTrophies: tro, trophies: tro[0] + tro[1] + tro[2], ledger: before.ledger + (won ? 2 : 1), shown: booked.state.shown };
  check(`${label}: booked at confirmation: ITLG, pool, trophies, daily count; ITL and cards untouched`, booked.state, want);
  check(`${label}: and saved at once`, booked.saved, { itlg: want.itlg, today: want.today, pools });
  check(`${label}: the trophies reported are the trophies really won or lost`, res.trophies, { before: before.tableTrophies[i], after: tro[i], delta: tro[i] - before.tableTrophies[i], nominal: won ? 20 : -10 });
  const d = res.trophies.delta, line = `${d > 0 ? '+' : d < 0 ? '−' : ''}${Math.abs(d)} · now ${money(tro[i])}`;
  check(`${label}: the result screen`, [r.result, r.score, r.payout, r.rw, r.rows], [won ? 'VICTORY' : 'DEFEAT', `${res.my}–${res.op}`, won ? '+' + money(stake * 1.9) : '−' + stake, [line, `Your share now: ${money(res.share)}`], 5]);
  check(`${label}: the wallet bar after the match`, r.state, { ...want, shown: [money(want.itl), money(want.itlg), money(want.trophies)] });
  return want;
}

/* ---------- 1. the whole game, start to finish ---------- */
async function flow() {
  await boot();
  check('page title', await ev('document.title'), 'INS Name Cards');
  const init = await ev(`({ state: ${$.state}, view: [...document.querySelectorAll('.view.on')].map(v => v.id).join(','), packs: ${$.texts('#pks .pkb')}, odds: ${$.texts('#odds > div')},
    wallet: S.wallet, entries: S.ledger, season: [S.season.n, S.season.day, S.season.date], verified: S.verified, supplyBlock: !!${byId('supply')}, stored: ${$.stored}, saved: ${$.saved}.v })`);
  check('new game: Packs view, 20 ITL, 0 ITLG, 0 trophies in the wallet bar', [init.view, init.state.shown], ['v-open', ['20', '0', '0']]);
  check('new game: wallet and first ledger line', [init.wallet, init.entries], [{ ITL: 20, ITLG: 0 }, [{ token: 'ITL', amount: 20, reason: 'start' }]]);
  check('new game: season 1, day 1, pinned to today; pools seeded 15,000 / 9,000 / 6,000; verified', [init.season, init.state.pools, init.verified], [[1, 1, new Date().toISOString().slice(0, 10)], [15000, 9000, 6000], true]);
  check('new game: three packs', init.packs, ['Starter 0.25 ITL Any length', 'Pro 1 ITL Any length', 'Elite 5 ITL ≤ 6 chars']);
  check('new game: Starter drop rates with the tier names', init.odds, ['3 chars ECLIPSE 0.011%', '4 chars RUBY 0.069%', '5 chars AMETHYST 1.72%', '6 chars COBALT 6.878%', '7+ chars JADE 91.322%']);
  check('new game: no daily supply block; saved at once as version 4 under the one key', [init.supplyBlock, init.stored, init.saved], [false, [SAVE_KEY], 4]);
  await sleep(400);                                                  // the view fades in for 0.2 s
  await shot('01-packs');
  out.fontsLoaded = await ev(`[...document.fonts].filter(f => f.status === 'loaded').length`);

  /* open 1 pack */
  await click(byId('b1'), 'Open 1');
  await waitFor(`${$.stageOn} && !!${byId('seq')}`, 'opening sequence', 5000);
  await sleep(1200); await shot('02-opening');
  await click(`document.querySelector('#seq .skip')`, 'Skip opening');
  await waitFor($.seqDone, 'single-card reveal', 9000);
  await sleep(500);
  const open1 = await ev(`({ state: ${$.state}, card: S.inv[0], spins: S.stats.spins, last: ${$.lastEntry}, title: ${$.text('#seq .sn')}, line: ${$.text('#seq .after .dim')}, sell: INS.bb(INS.tierOf(S.inv[0])), buttons: ${$.texts('#seq .after button')} })`);
  out.open1 = { pulled: open1.card + '.itl', line: open1.line };
  check('Open 1: one card, 0.25 ITL paid, ITLG untouched', [open1.state.cards, open1.state.itl, open1.state.itlg, open1.state.shown, open1.spins], [1, 19.75, 0, ['19.75', '0', '0'], 1]);
  check('Open 1: ITL, ITLG, trophies and pools after the step', purse(open1.state), { itl: 19.75, itlg: 0, trophies: 0, pools: SEEDED });
  check('Open 1: ledger entry', open1.last, { token: 'ITL', amount: -0.25, reason: 'pack', note: 'starter x1' });
  check('Open 1: the card on screen is the card now owned', open1.title, open1.card + '.itl');
  truthy('Open 1: the sell button offers the sell-back of that tier', open1.buttons.includes(`Sell to INS · +${open1.sell} ITL`), open1.buttons);
  await shot('03-reveal');
  await keep('Keep card');

  /* open 10 packs */
  await openPacks(10);
  await sleep(400);
  const open10 = await ev(`({ state: ${$.state}, last: ${$.lastEntry}, distinct: new Set(S.inv).size, onScreen: document.querySelectorAll('#g10 .fc:not(.back), #flipbox .fc:not(.back)').length, spins: S.stats.spins,
    best: ${$.text('#flipbox .nm')}, strongest: [...S.inv.slice(0, 10)].sort(INS.byDuel)[0], summary: ${$.texts('#rmore .dim')}[0],
    expect: (n => { const r = INS.rar(n), k = INS.rankOf(n); return { name: n, tier: TIERTXT(INS.tierOf(n)), common: k.common, rank: k.rank, of: k.of, length: n.length, score: r.score, grade: r.grade }; })([...S.inv.slice(0, 10)].sort(INS.byStrength)[0]),
    pulled: S.inv.slice(0, 10).map(n => n + ' (' + Math.min(n.length, 7) + (n.length >= 7 ? '+' : '') + ', R' + INS.rar(n).score + ')') })`);
  out.open10 = open10.pulled;
  check('Open 10: ten more cards, all face up, 2.5 ITL paid', [open10.state.cards, open10.distinct, open10.onScreen, open10.state.itl, open10.state.shown[0], open10.spins], [11, 11, 10, 17.25, '17.25', 11]);
  check('Open 10: ITL, ITLG, trophies and pools after the step', purse(open10.state), { itl: 17.25, itlg: 0, trophies: 0, pools: SEEDED });
  check('Open 10: the best pull is the card in the middle', open10.best, open10.strongest);
  /* Changed with "Highest rarity": the line under the cards used to name the card with the highest score of the ten, which compares scores of different lengths.
     It is the strongest pull now (the order of the duel), with its place in the table of its length, and the two lines about one card are one. */
  const sx = open10.expect;
  check('Open 10: the summary names the strongest pull and its place in the table of its length (no "Highest tier / Highest rarity" any more)',
    [open10.summary, /Highest/.test(open10.summary)],
    [`Strongest pull: ${sx.name}.itl · ${sx.tier} ${sx.common ? 'Common · no rank' : `Rank #${money(sx.rank)} of ${money(sx.of)} ${sx.length}-char names · ${sx.score} (${sx.grade})`}`, false]);
  check('Open 10: the strongest pull of the summary is the best pull in the middle', sx.name, open10.best.toLowerCase());
  check('Open 10: ledger entry', open10.last, { token: 'ITL', amount: -2.5, reason: 'pack', note: 'starter x10' });
  await shot('04-open10');
  await keep('Keep all');

  /* cards tab, detail sheet with its close button, sell one card */
  await openTab('cards', 'Cards');
  const cards = await ev(`({ shown: document.querySelectorAll('#cardsBody .fc').length, badge: ${byId('badge')}.textContent, owned: S.inv.length })`);
  check('Cards: all 11 cards are listed and counted', [cards.shown, cards.badge, cards.owned], [11, '11', 11]);
  await shot('05-cards');
  await click(`document.querySelector('#cardsBody .fc')`, 'first card');
  await waitFor($.sheetOn, 'card detail sheet');
  await sleep(350);
  const detail = await ev(`({ name: ${$.text('#sheet h2')}, best: [...S.inv].sort(INS.byDuel)[0], sections: ${$.texts('#sheet .sec h4')}, buttons: ${$.texts('#sheet .col button')}, close: !!document.querySelector('#sheet .shd .x'),
    rankText: ${$.texts('#sheet .sec')}[1], rk: INS.rankOf([...S.inv].sort(INS.byDuel)[0]), table: INS.ranked([...S.inv].sort(INS.byDuel)[0].length).indexOf([...S.inv].sort(INS.byDuel)[0]) + 1, length: [...S.inv].sort(INS.byDuel)[0].length })`);
  check('Card detail: the first card of the list is the strongest one', detail.name, detail.best + '.itl');
  check('Card detail: tier and rarity are shown separately; the sheet has a close button', [detail.sections, detail.close], [['Tier · by length', 'Rarity score · how scarce the name is'], true]);
  /* the pool is the table of scores: the place is the place in the table among all the names of that length, "Rank in duels #X of N M-char names" */
  check('Card detail: "Rank in duels" is the place in the table of scores among all names of that length', [detail.rankText.includes(`Rank in duels#${money(detail.rk.rank)} of ${money(detail.rk.of)} ${detail.length}-char names`), detail.rk.rank === detail.table && detail.rk.of > 100], [true, true]);
  await shot('06-detail');
  await closeSheetX();
  const weakest = await ev(`[...S.inv].sort(INS.byDuel).at(-1)`);
  await click(`[...document.querySelectorAll('#cardsBody .fc')].at(-1)`, 'last card');
  await waitFor($.sheetOn, 'card detail sheet of the last card');
  await sleep(350);
  check('Card detail: the last card of the list is the weakest one', await ev($.text('#sheet h2')), weakest + '.itl');
  await click($.button('Sell to INS'), 'Sell to INS');
  await waitFor(`!${$.sheetOn}`, 'sheet closes after selling', 3000);
  const sold = await ev(`({ state: ${$.state}, last: ${$.lastEntry}, owned: S.inv.includes(${JSON.stringify(weakest)}), value: INS.bb(INS.tierOf(${JSON.stringify(weakest)})), toast: ${$.toast}, soldStat: S.stats.sold })`);
  const afterSale = +(17.25 + sold.value).toFixed(4);
  check('Sell: the card is gone, its sell-back is paid in ITL, ITLG untouched', [sold.state.cards, sold.owned, sold.state.itl, sold.state.itlg, sold.state.shown[0], sold.soldStat], [10, false, afterSale, 0, String(afterSale), sold.value]);
  check('Sell: ITL, ITLG, trophies and pools after the step', purse(sold.state), { itl: afterSale, itlg: 0, trophies: 0, pools: SEEDED });
  check('Sell: ledger entry', sold.last, { token: 'ITL', amount: sold.value, reason: 'sell', note: weakest + '.itl' });
  check('Sell: the player is told', sold.toast, `Sold ${weakest}.itl for ${sold.value} ITL`);

  /* upgrade: 3 x 7+ chars -> 6 chars */
  await openTab('upgrade', 'Upgrade');
  await waitFor(`document.querySelectorAll('#upBody .rcp').length === 4`, 'upgrade recipes');
  const recipes = await ev($.texts('#upBody .rcp .pc'));
  out.recipes = recipes;
  check('Upgrade: the four recipes and their chances', recipes.map(r => (r.match(/(\d+)%\s*×([\d.]+) return/) || []).slice(1, 3).join(' x')), ['54 x1.67', '45 x2', '18 x5', '15 x6']);
  await click(`document.querySelectorAll('#upBody .rcp')[0]`, 'recipe 7+ -> 6 chars');
  await waitFor(`!!${$.button('Auto-pick')}`, 'upgrade panel');
  if (truthy('Upgrade: at least three 7+ char cards to work with (depends on the seed)', await ev(`!${$.button('Auto-pick')}.disabled`), 'use another --seed')) {
    await click($.button('Auto-pick'), 'Auto-pick 3');
    await waitFor(`!!${$.button('Upgrade ·')} && !${$.button('Upgrade ·')}.disabled`, 'Upgrade button enabled');
    await shot('07-upgrade');
    const before = await ev(`({ state: ${$.state}, picked: [...upSel] })`);
    await click($.button('Upgrade ·'), 'Upgrade');
    await waitFor(`${$.stageOn} && !!${byId('fuse')}`, 'fusion', 3000);
    const settled = await ev(`({ state: ${$.state}, won: S.stats.upOk, failed: S.stats.upFail, burned: S.stats.burned, stillOwned: ${JSON.stringify(before.picked)}.filter(n => S.inv.includes(n)), saved: ${$.saved}.inv.length })`);
    check('Upgrade: settled and saved the moment the button is pressed, before the fusion plays', [settled.won + settled.failed, settled.state.cards, settled.stillOwned, settled.burned, settled.saved], [1, before.state.cards - 3 + settled.won, [], 0.3, before.state.cards - 3 + settled.won]);
    check('Upgrade: costs cards, not tokens: ITL, ITLG, trophies, pools and the ledger are where they were', [purse(settled.state), settled.state.ledger], [{ itl: afterSale, itlg: 0, trophies: 0, pools: SEEDED }, before.state.ledger]);
    await waitFor($.fuseDone, 'fusion result', 9000);
    await sleep(500);
    const up = await ev(`({ newest: S.inv[0], text: ${$.text('#fuse .after')}, onScreen: ${$.text('#fout .nm')} })`);
    out.upgrade = { won: settled.won, text: up.text.slice(0, 160) };
    if (settled.won) check('Upgrade: the new card is a 6-char card and it is the one on screen', [up.newest.length, up.onScreen], [6, up.newest]);
    truthy('Upgrade: the result is announced', settled.won ? /Upgrade success! 3 × 7\+ chars JADE became a 6 chars COBALT card/.test(up.text) : /UPGRADE FAILED/.test(up.text) && before.picked.every(n => up.text.includes(n + '.itl')), up.text);
    await shot('08-upgrade-result');
    await keep(settled.won ? 'Keep card' : 'OK');
  }

  /* battle: squad, then a Practice match */
  await openTab('battle', 'Battle');
  await click($.button('Auto-pick best 5'), 'Auto-pick best 5');
  const squad = await ev(`({ squad: [...S.squad], best: INS.bestSquad(S), dock: ${$.texts('#battleBody .dock button')}, disabled: document.querySelector('#battleBody .dock button').disabled, note: ${$.text('#battleBody .note')}, tables: ${$.texts('#battleBody .stake')} })`);
  check('Battle: auto-pick fields the five strongest cards', squad.squad, squad.best);
  check('Battle: the three tables with what a win takes and a loss costs', squad.tables, ['10 Win 19 Lose 10', '50 Win 95 Lose 50', '250 Win 475 Lose 250']);
  check('Battle: without ITLG the staked tables are locked and say why', [squad.dock, squad.disabled, squad.note], [['Not enough ITLG Table 10 ITLG'], true, 'Not enough ITLG. Try Practice or a lower table.']);
  await shot('09-battle');
  await click($.exact('Practice'), 'Practice tab');
  await waitFor(`!!${$.button('Play practice match')}`, 'Practice view');
  const beforePractice = await ev($.state);
  await click($.button('Play practice match'), 'Play practice match');
  const booked = await ev(`({ outcome: M.res.outcome, state: ${$.state}, bot: [...M.res.opponent], held: M.res.opponent.filter(n => S.inv.includes(n)) })`);
  await waitFor(`!!${byId('skip')}`, 'practice duels', 8000);
  await sleep(1300); await shot('10-duel');
  const practice = await matchResult();
  out.practice = { result: practice.result, score: practice.score };
  const pWon = booked.outcome === 'w';
  check('Practice: booked at once in the Practice record only', booked.state, { ...beforePractice, practice: { trophies: 0, w: pWon ? 1 : 0, l: pWon ? 0 : 1 } });
  check('Practice: the result screen says nothing was at stake', [practice.result, practice.text, practice.rows, practice.rw], [pWon ? 'VICTORY' : 'DEFEAT', 'Practice match: no ITLG and no season trophies.', 5, []]);
  check('Practice: the bot fields no card the player owns', booked.held, []);
  check('Practice: ITL, ITLG, trophies and pools are where they were; no staked match is counted', [purse(practice.state), practice.state.today, practice.state.ledger], [{ itl: beforePractice.itl, itlg: 0, trophies: 0, pools: SEEDED }, 0, beforePractice.ledger]);
  await shot('11-practice-result');
  await keep('Close');

  /* battle: test ITLG, then a staked match at table 10 */
  await devTool('+500 test ITLG');
  check('Test tools: +500 test ITLG through the wallet; ITL, trophies and pools untouched', [purse(await ev($.state)), await ev($.lastEntry)], [{ itl: beforePractice.itl, itlg: 500, trophies: 0, pools: SEEDED }, { token: 'ITLG', amount: 500, reason: 'topup' }]);
  await click($.exact('Staked'), 'Staked tab');
  await waitFor(`!!${$.button('Find match')} && !${$.button('Find match')}.disabled`, 'Find match enabled');
  const m = await stakedMatch('Find match', undefined, '12-fair-match');
  await waitFor(`${byId('why')}.textContent !== ''`, 'the first duel is decided', 8000);
  const why = await ev(`({ shown: ${$.texts('#why')}[0], duel: M.duels[M.i - 1], opponent: M.opName })`), d1 = why.duel;
  const rank = x => (x === null ? 'Common' : '#' + money(x));           // a Common name has no rank of its own
  const reason = d1.by === 'length' ? 'Shorter name wins' : d1.by === 'coin' ? 'Coin flip: both names are Common' : `Higher rank wins (${rank(d1.ranks[0])} vs ${rank(d1.ranks[1])} of ${d1.a.length}-char names)`;
  check('Staked duel: the screen names the winner of the duel and the rule that decided it', why.shown, `${d1.r > 0 ? 'You win this duel' : why.opponent + ' wins this duel'} ${reason}`);
  await sleep(350); await shot('13-staked-duel');
  const r = await matchResult();
  out.staked = { result: r.result, score: r.score, payout: r.payout, trophies: r.rw[0] };
  const afterStake = checkStaked('Staked match at table 10', m, r, 0), wonIt = m.booked.res.outcome === 'w';
  check('Staked match at table 10: ITL, ITLG, trophies and pools after the step', purse(r.state), { itl: beforePractice.itl, itlg: wonIt ? 509 : 490, trophies: wonIt ? 20 : 0, pools: [15001, 9000, 6000] });
  check('Staked match: ledger', await ev(`S.ledger.slice(${m.before.ledger}).map(e => [e.token, e.amount, e.reason, e.note])`), m.booked.res.outcome === 'w' ? [['ITLG', -10, 'stake', 't10'], ['ITLG', 19, 'stake-win', 't10']] : [['ITLG', -10, 'stake', 't10']]);
  await shot('14-staked-result');
  await keep('Close');
  const battle = await ev(`({ today: ${$.text('#battleBody .today')}, pool: ${$.text('#battleBody .pool .amt')}, share: ${$.text('#battleBody .pool .pb span')}, rec: ${$.texts('#battleBody .rec > div')} })`);
  const won = m.booked.res.outcome === 'w';
  check('Battle after the match: daily count, pool, share and record of the table', battle, { today: 'Staked matches today: 1/20', pool: '15,001ITLG', share: `Your share now: ${won ? '15,001' : '0'} ITLG`, rec: [`${won ? 20 : 0} Your trophies`, `${won ? '#1' : '—'} Rank`, `${won ? '1 – 0' : '0 – 1'} Wins – losses`] });
  await click($.button('Leaderboard'), 'Leaderboard');
  await waitFor($.sheetOn, 'leaderboard sheet');
  const board = await ev(`({ title: ${$.text('#sheet h2')}, rows: document.querySelectorAll('#sheet .lb li').length, me: ${$.texts('#sheet .lb li.me')} })`);
  check('Leaderboard: eight rivals, a gap and my row with rank, trophies and share', [board.title, board.rows, board.me], ['Table 10 leaderboard', 10, [`${won ? 1 : '—'} You · 0xf2…9713 ${won ? 20 : 0} ${won ? '15,001' : '0'}`]]);
  await shot('15-leaderboard');
  await click($.exact('Close'), 'Close leaderboard');
  await waitFor(`!${$.sheetOn}`, 'leaderboard closes', 3000);

  /* packs tab: simulation from the test drawer, odds sheet, pack switch */
  await openTab('open', 'Packs');
  await dev('Simulate 10,000 packs');
  await waitFor(`${$.sheetOn} && !${$.devOn}`, 'simulation sheet');
  const sim = await ev(`({ kv: ${$.texts('#sheet .kv')}, text: ${$.text('#sheet')}, state: ${$.state} })`);
  out.sim = sim.kv[0];
  truthy('Simulation (Starter): 10,000 packs are 2,500 ITL of revenue', sim.kv[0].startsWith('Pack revenue 2,500 ITL'), sim.kv);
  truthy('Simulation (Starter): path to a 3-char card in Starter packs', sim.text.includes('~8,723 Starter packs (2,181 ITL) to pull one directly, or roughly 1,684 Starter packs (421 ITL) if you upgrade every card you pull'), sim.text);
  check('Simulation: does not touch the wallet', [sim.state.itl, sim.state.itlg, sim.state.ledger], [afterStake.itl, afterStake.itlg, afterStake.ledger]);
  await shot('16-sim');
  await click($.exact('Close'), 'Close simulation');
  await waitFor(`!${$.sheetOn}`, 'simulation closes', 3000);
  await click(`document.querySelector('#v-open .oddsh .link')`, 'What is in the pack');
  await waitFor($.sheetOn, 'odds sheet');
  const odds = await ev(`({ sections: ${$.texts('#sheet .sec h4')}, text: ${$.text('#sheet')} })`);
  check('Odds sheet: sections', odds.sections, ['All packs', 'Tier · by length · priced from INS', 'Rarity score · 1–99']);
  truthy('Odds sheet: payout and the rule for a length that runs out; no daily supply', !/daily|today|tomorrow/i.test(odds.text) && odds.text.includes('82.4% of its price') && odds.text.includes('its value moves to the next length'), odds.text);
  await shot('17-odds');
  await click($.exact('Close'), 'Close odds');
  await waitFor(`!${$.sheetOn}`, 'odds sheet closes', 3000);
  /* guide tab: the explanation is built from the core's own numbers, and the search box answers for any name typed into it */
  await openTab('guide', 'Guide');
  const guide = await ev(`({ sections: ${$.texts('#guideBody .sec h4')}, text: ${$.text('#guideBody')}, navTabs: document.querySelectorAll('.nav button').length, overflowX: document.documentElement.scrollWidth > window.innerWidth })`);
  check('Guide: sections', guide.sections, ['The game in 5 steps', 'Packs and drop rates', 'Tiers and prices', 'Rarity score and grade', 'How a duel is decided', 'Upgrade', 'Battle and ITLG', 'Trophies and the season pool', 'Numbers worth knowing']);
  truthy('Guide: states the payout, the fee, the season and the upgrade chances of the core', ['82.4%', '5%', '28 days', '30,000 ITLG', '54%', '45%', '18%', '15%', '+20', '-10'].every(x => guide.text.includes(x)), guide.text);
  check('Guide: five tabs in the bottom bar, and the page does not scroll sideways', [guide.navTabs, guide.overflowX], [5, false]);
  await click(`document.getElementById('gq')`, 'focus the search box');
  await browser.send('Input.insertText', { text: '  Musk.itl ' });
  await sleep(150);
  const musk = await ev(`({ res: ${$.text('#gres')}, lookup: INS.lookup(S, 'musk') })`);
  truthy('Guide search: a typed name (capitals, spaces and .itl forgiven) shows its tier, rank, share beaten and pack chance', musk.res.includes('musk.itl') && musk.res.includes(`#${musk.lookup.rank.toLocaleString('en-US')} of ${musk.lookup.of.toLocaleString('en-US')} 4-char names`) && musk.res.includes('Starter pack, one opening') && musk.res.includes('4 chars RUBY'), musk.res);
  await shot('25-guide-search');
  await ev(`(() => { const q = document.getElementById('gq'); q.value = 'no way!'; q.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  check('Guide search: a bad name is refused in words', (await ev($.text('#gres'))).includes('only the letters a–z and the digits 0–9'), true);
  await ev(`tryName('xqzt')`);
  const common = await ev($.text('#gres'));
  truthy('Guide search: a made-up name is Common, with no rank and no pack', common.includes('None, a Common name') && common.includes('Not sold in packs'), common);
  await ev(`tryName('ab')`);
  const short = await ev($.text('#gres'));
  truthy('Guide search: a 2-character name is not in the game', short.includes('INS keeps 1 and 2 character names back'), short);
  await ev(`(() => { const q = document.getElementById('gq'); q.value = ''; drawLookup(); })()`);
  await ev(`window.scrollTo(0, 700)`); await sleep(150); await shot('26-guide-body');
  await openTab('open', 'Packs');
  await click(`document.querySelector('#pks .pkb[data-pack="elite"]')`, 'select Elite pack');
  await sleep(200);
  const elite = await ev(`({ open1: ${byId('p1')}.textContent, open10: ${byId('p10')}.textContent, guarantee: ${byId('pkg')}.textContent, odds: ${$.texts('#odds > div')}, art: ${byId('pack')}.dataset.pack,
    canOpen1: !${byId('b1')}.disabled, canOpen10: !${byId('b10')}.disabled })`);
  check('Elite pack: price, guarantee and odds', [elite.open1, elite.open10, elite.guarantee, elite.art, elite.odds], ['5 ITL', 'Need 50 ITL', '6 CHARS OR SHORTER', 'elite', ['3 chars ECLIPSE 0.5%', '4 chars RUBY 3.5%', '5 chars AMETHYST 56.5%', '6 chars COBALT 39.5%', '7+ chars JADE —']]);
  check('Elite pack: one is affordable, ten are not', [elite.canOpen1, elite.canOpen10], [true, false]);
  await shot('18-elite');
  await dev('Simulate 10,000 packs');
  await waitFor(`${$.sheetOn} && !${$.devOn}`, 'simulation sheet (Elite)');
  const simElite = await ev($.text('#sheet'));
  truthy('Simulation (Elite): the path is counted in Elite packs at the Elite price, not in Starter packs', simElite.includes('~200 Elite packs (1,000 ITL) to pull one directly, or roughly 73 Elite packs (363 ITL) if you upgrade every card you pull'), simElite);
  await click($.exact('Close'), 'Close simulation');
  await waitFor(`!${$.sheetOn}`, 'simulation closes', 3000);

  /* the state is sound and survives a reload */
  check('the state is consistent at the end of the session', await ev($.sound), 'ok');
  const snap = `({ state: ${$.state}, inv: S.inv, squad: S.squad, stats: S.stats, wallet: S.wallet, entries: S.ledger, season: S.season, verified: S.verified })`;
  const before = await ev(snap);
  await browser.load();
  check('reload: nothing is lost', await ev(snap), before);
  check('reload: still one save, under the one key', await ev($.stored), [SAVE_KEY]);
  out.final = before.state;
}

/* ---------- 2. scripted rolls: every staked result at the three tables, Practice, both upgrade results ---------- */
async function forced() {
  await boot({ reducedMotion: true });
  await dev('+500 test ITLG'); await click($.exact('+500 test ITLG'), '+500 test ITLG'); await click($.exact('+10 test ITL'), '+10 test ITL'); await devClose();
  check('Test tools: 1,000 ITLG and 30 ITL in the wallet bar', (await ev($.state)).shown, ['30', '1,000', '0']);
  await openPacks(10);
  await keep('Keep all');
  await openTab('battle', 'Battle');
  await click($.button('Auto-pick best 5'), 'Auto-pick best 5');
  const table = async n => { await click(`document.querySelectorAll('#battleBody .stake')[${n}]`, `table ${[10, 50, 250][n]}`); await sleep(100); };

  let m = await stakedMatch('Find match', 'l'), r = await matchResult();
  check('Defeat at 0 trophies: the screen says "0", not "−10"', [r.result, r.payout, r.rw[0], r.state.shown], ['DEFEAT', '−10', '0 · now 0', ['27.5', '990', '0']]);
  checkStaked('Table 10, scripted loss at 0 trophies', m, r, 0);
  await shot('19-defeat-at-zero');
  m = await stakedMatch('Play again', 'w'); r = await matchResult();
  check('Victory at table 10: +19 ITLG, +20 trophies', [r.result, r.payout, r.rw[0], r.state.shown], ['VICTORY', '+19', '+20 · now 20', ['27.5', '999', '20']]);
  checkStaked('Table 10, scripted win', m, r, 0);
  await shot('20-victory');
  await keep('Close');
  await table(2);
  m = await stakedMatch('Find match', 'w'); r = await matchResult();
  check('Victory at table 250: +475 ITLG, fee 25 to its own pool', [r.payout, r.state.itlg, r.state.pools, r.state.tableTrophies], ['+475', 1224, [15002, 9000, 6025], [20, 0, 20]]);
  checkStaked('Table 250, scripted win', m, r, 2);
  await keep('Close');
  await table(1);
  m = await stakedMatch('Find match', 'l'); r = await matchResult();
  check('Defeat at table 50: −50 ITLG, fee 5 to its own pool, trophies stay 0 there', [r.payout, r.state.itlg, r.state.pools, r.state.tableTrophies, r.state.today], ['−50', 1174, [15002, 9005, 6025], [20, 0, 20], 4]);
  checkStaked('Table 50, scripted loss', m, r, 1);
  m = await stakedMatch('Play again', 'w'); r = await matchResult();
  checkStaked('Table 50, scripted win', m, r, 1);
  m = await stakedMatch('Play again', 'l'); r = await matchResult();
  check('Defeat with 20 trophies at table 50: −10', [r.rw[0], r.state.tableTrophies, r.state.shown[2]], ['−10 · now 10', [20, 10, 20], '50']);
  checkStaked('Table 50, scripted loss with trophies', m, r, 1);
  await keep('Close');

  /* Practice, a win and a loss: nothing but the Practice record moves */
  await click($.exact('Practice'), 'Practice tab');
  const before = await ev($.state);
  for (const [outcome, want] of [['w', 'VICTORY'], ['l', 'DEFEAT']]) {
    await scriptOutcome(PRACTICE_DRAW, outcome, 'practice match');
    await click($.button(want === 'VICTORY' ? 'Play practice match' : 'Play again'), `practice match (scripted to ${want})`);
    check(`Practice scripted to ${want}: every scripted roll was used`, await ev('__rng.left()'), 0);
    const p = await matchResult();
    check(`Practice scripted to ${want}: only the Practice record moves`, [p.result, p.text, { ...p.state, practice: 0 }], [want, 'Practice match: no ITLG and no season trophies.', { ...before, practice: 0 }]);
  }
  check('Practice record after a win and a loss', (await ev($.state)).practice, { trophies: 0, w: 1, l: 1 });
  await keep('Close');
  check('Practice view shows the record', await ev($.text('#battleBody .note')), 'PracticeNo stake, no ITLG and no season trophies. Use it to try a squad.Your Practice record: 1 – 1');

  /* both upgrade results */
  await openTab('upgrade', 'Upgrade');
  await click(`document.querySelectorAll('#upBody .rcp')[0]`, 'recipe 7+ -> 6 chars');
  await waitFor(`!!${$.button('Auto-pick')}`, 'upgrade panel');
  const upgrade = async roll => {
    await click($.button('Auto-pick'), 'Auto-pick 3');
    await waitFor(`!!${$.button('Upgrade ·')} && !${$.button('Upgrade ·')}.disabled`, 'Upgrade button enabled');
    const was = await ev(`({ cards: S.inv.length, picked: [...upSel], won: S.stats.upOk, failed: S.stats.upFail })`);
    await force(roll);
    await click($.button('Upgrade ·'), `Upgrade (roll forced to ${roll})`);
    await release();
    await waitFor($.fuseDone, 'fusion result', 6000);
    const now = await ev(`({ cards: S.inv.length, won: S.stats.upOk, failed: S.stats.upFail, newest: S.inv[0], stillOwned: ${JSON.stringify(was.picked)}.filter(n => S.inv.includes(n)), text: ${$.text('#fuse .after')}, ok: ${byId('fuse')}.classList.contains('ok') })`);
    return { was, now };
  };
  const good = await upgrade(0);
  check('Upgrade forced to succeed: 3 cards in, one 6-char card out', [good.now.ok, good.now.cards, good.now.won - good.was.won, good.now.failed - good.was.failed, good.now.newest.length, good.now.stillOwned], [true, good.was.cards - 2, 1, 0, 6, []]);
  await keep('Keep card');
  const bad = await upgrade(0.999999);
  check('Upgrade forced to fail: 3 cards in, nothing out', [bad.now.ok, bad.now.cards, bad.now.won - bad.was.won, bad.now.failed - bad.was.failed, bad.now.stillOwned], [false, bad.was.cards - 3, 0, 1, []]);
  truthy('Upgrade forced to fail: the lost cards are named', bad.was.picked.every(n => bad.now.text.includes(n + '.itl')), bad.now.text);
  await shot('21-upgrade-failed');
  await keep('OK');
  check('the state is consistent after the scripted rolls', await ev($.sound), 'ok');
}

/* ---------- 3. a name length runs out ---------- */
/* The pool of the game is the whole score table (about 132,000 names): no length runs out by itself. The test drawer has a switch for a small
   pool (3, 5, 20, 20 and 100 names of the table), and the page has INS.usePool for an exact one. This scenario uses the switch once (what the
   drawer says, what the save keeps) and then sets exact pools, so that the numbers of the rule "a length that runs out passes its value on"
   are the ones they were with the first pool. */
async function soldout() {
  await boot({ reducedMotion: true });
  /* the test drawer: the pool of the game, and the switch for the small one */
  await devOpen();
  const table = await ev(`({ rows: ${$.texts('#kv')}[0], pool: S.names, per: TIERS.map(t => INS.NAMES[t].length), version: INS_POOL.version, label: ${byId('smallpool')}.textContent })`);
  check('Test drawer: the pool is the table of scores and the drawer says how many names each tier holds', [table.rows.includes(`Name pool Table of scores ${table.version}`), table.rows.includes(`Names per tier · 3 · 4 · 5 · 6 · 7+ ${table.per.map(money).join(' · ')}`), table.pool, table.label, table.per.every(n => n > 10000)], [true, true, null, 'Small pool: off', true]);
  await sleep(350);                                                  // the drawer slides in
  await shot('39-test-drawer');
  await click($.exact('Small pool: off'), 'Small pool: off');
  const small = await ev(`({ label: ${byId('smallpool')}.textContent, checked: ${byId('smallpool')}.getAttribute('aria-checked'), sizes: TIERS.map(t => S.names[t].length), rows: ${$.texts('#kv')}[0], toast: ${$.toast},
    saved: TIERS.map(t => ${$.saved}.names[t].length), sound: ${$.sound}, inTable: TIERS.every(t => S.names[t].every(n => INS.NAMES[t].includes(n))) })`);
  check('Small pool switch: on; the pool holds 3 · 5 · 20 · 20 · 100 names of the table; the drawer and the save say so', [small.label, small.checked, small.sizes, small.saved, small.sound, small.inTable, small.toast], ['Small pool: on', 'true', [3, 5, 20, 20, 100], [3, 5, 20, 20, 100], 'ok', true, 'Small test pool: names will run out']);
  truthy('Small pool switch: the drawer names the pool and its sizes', small.rows.includes('Name pool Small test pool') && small.rows.includes('Names per tier · 3 · 4 · 5 · 6 · 7+ 3 · 5 · 20 · 20 · 100'), small.rows);
  await devClose();
  await browser.load();                                              // the small pool is part of the save
  check('Small pool: kept by the save, still there after a reload', await ev(`S.names && TIERS.map(t => S.names[t].length)`), [3, 5, 20, 20, 100]);
  await dev('Small pool: on'); await devClose();
  check('Small pool switch: off again, the pool is the whole table', await ev(`[S.names, TIERS.map(t => INS.NAMES[t].length > 10000)]`), [null, [true, true, true, true, true]]);
  /* no 3-char names left: their value moves to the 4-char names, the pack keeps its payout */
  await ev(`(() => { INS.usePool(S, { ...INS.smallPool(), 3: [] }); renderAll(); return true; })()`);
  check('No 3-char names left: the Starter pack moves their value to 4 chars', await ev($.texts('#odds > div')), ['3 chars ECLIPSE —', '4 chars RUBY 0.138%', '5 chars AMETHYST 1.72%', '6 chars COBALT 6.878%', '7+ chars JADE 91.264%']);
  /* three 7+ char names left: the Starter pack sells out with the third */
  await ev(`(() => { INS.usePool(S, { ...INS.smallPool(), 3: [], 7: INS.NAMES[7].slice(0, 3) }); renderAll(); return true; })()`);
  await force(0.5);                                                  // every roll lands on the pack's floor, the 7+ chars
  await click(byId('b10'), 'Open 10 with three 7+ char names left');
  await release();
  const toast = await ev($.toast);
  await waitFor($.seqDone, 'reveal of the packs that opened', 8000);
  const part = await ev(`({ state: ${$.state}, last: ${$.lastEntry}, spins: S.stats.spins, spent: S.stats.spent, onScreen: document.querySelectorAll('#g10 .fc, #flipbox .fc').length })`);
  check('Open 10 with 3 names left: 3 cards, and only 3 packs are paid', [part.state.cards, part.onScreen, part.state.itl, part.state.shown[0], part.spins, part.spent], [3, 3, 19.25, '19.25', 3, 0.75]);
  check('Open 10 with 3 names left: ledger entry', part.last, { token: 'ITL', amount: -0.75, reason: 'pack', note: 'starter x3' });
  check('Open 10 with 3 names left: the player is told', toast, 'Only 3 of 10 packs opened: the Starter pack sold out. You paid 0.75 ITL.');
  await shot('22-sold-out-half-way');
  await keep('Keep all');
  const gone = await ev(`({ b1: ${byId('b1')}.disabled, b10: ${byId('b10')}.disabled, p1: ${byId('p1')}.textContent, p10: ${byId('p10')}.textContent })`);
  check('Sold-out pack: both buttons are off and say "Sold out"', gone, { b1: true, b10: true, p1: 'Sold out', p10: 'Sold out' });
  await click(byId('pack'), 'tap the sold-out pack');
  check('Sold-out pack: tapping it opens nothing and charges nothing', [await ev($.toast), (await ev($.state)).itl, (await ev($.state)).cards], ['The Starter pack is sold out for now.', 19.25, 3]);
  await shot('23-sold-out');
  await click(`document.querySelector('#pks .pkb[data-pack="pro"]')`, 'select Pro pack');
  check('Pro pack: sold out as well (same floor)', await ev(`[${byId('b1')}.disabled, ${byId('p1')}.textContent]`), [true, 'Sold out']);
  await click(`document.querySelector('#pks .pkb[data-pack="elite"]')`, 'select Elite pack');
  check('Elite pack: still on sale (it never drops 7+ chars), with the 3-char value moved to 4 chars', await ev(`[${byId('b1')}.disabled, ${byId('p1')}.textContent, ${$.texts('#odds > div')}]`), [false, '5 ITL', ['3 chars ECLIPSE —', '4 chars RUBY 6.525%', '5 chars AMETHYST 56.5%', '6 chars COBALT 36.975%', '7+ chars JADE —']]);
  await ev(`(() => { INS.usePool(S, { ...S.names, 4: [] }); renderAll(); return true; })()`);
  check('Elite pack with no 4-char names: their value does not fit into 5 chars, so it is sold out', await ev(`[${byId('b1')}.disabled, ${byId('p1')}.textContent]`), [true, 'Sold out']);
  /* a name comes back (a card is sold to INS): the pack is on sale again */
  await click(`document.querySelector('#pks .pkb[data-pack="starter"]')`, 'select Starter pack');
  await ev(`(() => { sell(S.inv[0]); renderAll(); return true; })()`);
  check('A name sold back to INS puts the Starter pack on sale again', await ev(`[${byId('b1')}.disabled, ${byId('p1')}.textContent]`), [false, '0.25 ITL']);
}

/* ---------- 4. reload right after the stake is confirmed ---------- */
async function reload() {
  await boot();                                                      // animations on: the reload cuts into the middle of the match
  await devTool('+500 test ITLG');
  await openPacks(10);
  await keep('Keep all');
  await openTab('battle', 'Battle');
  await click($.button('Auto-pick best 5'), 'Auto-pick best 5');
  const m = await stakedMatch('Find match');
  const res = m.booked.res;
  await sleep(600);                                                  // the pairs are being drawn on screen
  await browser.load();
  out.steps.push('reload during the match');
  const after = await ev(`({ state: ${$.state}, entries: S.ledger.slice(${m.before.ledger}).map(e => [e.token, e.amount, e.reason]), stage: ${$.stageOn}, sound: ${$.sound} })`);
  check('Reload during a staked match: balance, trophies, pool and daily count are the result that was booked', [after.state.itlg, after.state.tableTrophies[0], after.state.pools[0], after.state.today], [+(500 + res.net).toFixed(4), res.trophies.after, 15001, 1]);
  check('Reload during a staked match: the ledger has the stake (and the take on a win) exactly once', after.entries, res.outcome === 'w' ? [['ITLG', -10, 'stake'], ['ITLG', 19, 'stake-win']] : [['ITLG', -10, 'stake']]);
  check('Reload during a staked match: no match is running, nothing is rolled again, the state is sound', [after.stage, after.sound, { ...after.state, shown: 0 }], [false, 'ok', { ...m.booked.state, shown: 0 }]);
  /* the same for Practice */
  await openTab('battle', 'Battle');
  await click($.exact('Practice'), 'Practice tab');
  await click($.button('Play practice match'), 'Play practice match');
  const practice = await ev(`S.practice`);
  await browser.load();
  check('Reload during a Practice match: the record already has the result', await ev(`S.practice`), practice);
  check('Reload during a Practice match: exactly one match in the record', practice.w + practice.l, 1);
}

/* ---------- 5. a save written by the first prototype ---------- */
async function legacy() {
  const raw = fixture('save-v1.json'), old = JSON.parse(raw);
  await boot({ reducedMotion: true, storage: { [LEGACY_KEY]: raw } });
  const now = await ev(`({ toast: ${$.toast}, state: ${$.state}, inv: S.inv, squad: S.squad, stats: S.stats, gone: ['pool' in S, 'vault' in S], names: S.names, entries: S.ledger, daily: 'daily' in S, version: S.v, sound: ${$.sound},
    stored: ${$.stored}, legacyUntouched: localStorage.getItem(${JSON.stringify(LEGACY_KEY)}) === ${JSON.stringify(raw)} })`);
  check('Old save: the player is told it was taken over', now.toast, 'Saved game from the earlier version loaded');
  check('Old save: ITL carried over, ITLG starts at 0, season trophies at 0', [now.state.itl, now.state.shown, now.state.itlg], [old.bal, [money(old.bal), '0', '0'], 0]);
  check('Old save: trophies and record from bot matches are the Practice record now', now.state.practice, { trophies: old.tro, w: old.rec.w, l: old.rec.l });
  check('Old save: every card and the squad carried over', [now.inv, now.squad], [old.inv, old.squad]);
  /* Changed with the pool (save version 4): the box and the vault of the first prototype are not carried over; a pack draws from the whole table of scores, minus the cards the player holds */
  check('Old save: no box and no vault any more, and the pool is the table of scores', [now.gone, now.names], [[false, false], null]);
  check('Old save: statistics carried over', now.stats, { ...old.stats, burned: old.stats.burned ?? 0 });
  check('Old save: the balance enters the ledger as one entry', now.entries, [{ token: 'ITL', amount: old.bal, reason: 'migrate', note: 'from insfc12' }]);
  check('Old save: converted to version 4, without the daily counters, and consistent', [now.version, now.daily, now.sound], [4, false, 'ok']);
  check('Old save: the old entry is left untouched next to the new one', [now.stored, now.legacyUntouched], [[LEGACY_KEY, SAVE_KEY].sort(), true]);
  await openTab('battle', 'Battle');
  await click($.exact('Practice'), 'Practice tab');
  check('Old save: the Practice view shows the old record and trophies', await ev($.text('#battleBody .note')), `PracticeNo stake, no ITLG and no season trophies. Use it to try a squad.Your Practice record: ${old.rec.w} – ${old.rec.l} · ${old.tro} trophies from before the seasons`);
  await shot('24-old-save-practice');
  await browser.load();
  const again = await ev(`({ toast: ${$.toast}, state: ${$.state}, inv: S.inv })`);
  check('Old save: the next visit reads the new save', [again.toast, again.state, again.inv], ['', now.state, old.inv]);
}

/* ---------- 6. a save of the two-token build (version 2) ---------- */
async function v2() {
  const raw = fixture('save-v2.json'), old = JSON.parse(raw);
  await boot({ reducedMotion: true, storage: { [SAVE_KEY]: raw } });
  const now = await ev(`({ toast: ${$.toast}, state: ${$.state}, inv: S.inv, squad: S.squad, stats: S.stats, entries: S.ledger, wallet: S.wallet, version: S.v, verified: S.verified, sound: ${$.sound},
    stored: ${$.stored}, backup: localStorage.getItem(${JSON.stringify(SAVE_KEY + '.v2')}) === ${JSON.stringify(raw)}, saved: ${$.saved}.v })`);
  check('Version-2 save: the player is told it was taken over', now.toast, 'Saved game from the earlier version loaded');
  check('Version-2 save: wallet, ledger, cards, squad and statistics carried over', [now.wallet, now.entries, now.inv, now.squad, now.stats], [old.wallet, old.ledger, old.inv, old.squad, old.stats]);
  check('Version-2 save: 120 trophies and 7–2 from bot matches are the Practice record; season trophies start at 0', [now.state.practice, now.state.trophies, now.state.shown], [{ trophies: old.tro, w: old.rec.w, l: old.rec.l }, 0, [money(old.wallet.ITL), '0', '0']]);
  check('Version-2 save: converted to version 4 (by way of 3), verified, consistent', [now.version, now.verified, now.sound, now.saved], [4, true, 'ok', 4]);
  check('Version-2 save: the version-2 text is kept as a backup entry before the key is overwritten', [now.stored, now.backup], [[SAVE_KEY, SAVE_KEY + '.v2'], true]);
  await browser.load();
  check('Version-2 save: the next visit reads the version-4 save, without a notice', [await ev($.toast), await ev($.state)], ['', now.state]);
}

/* ---------- 6b. a save of the first-pool build (version 3: a box and a vault of 1,456 unsold names) ---------- */
async function v3() {
  const raw = fixture('save-v3.json'), old = JSON.parse(raw), MADE_UP = ['xqzt', 'kvbn', 'zentro', 'nexoria'];
  await boot({ reducedMotion: true, storage: { [SAVE_KEY]: raw } });
  const now = await ev(`({ toast: ${$.toast}, state: ${$.state}, inv: S.inv, squad: S.squad, stats: S.stats, entries: S.ledger, wallet: S.wallet, season: S.season, version: S.v, sound: ${$.sound},
    gone: ['pool' in S, 'vault' in S], names: S.names, stored: ${$.stored}, backup: localStorage.getItem(${JSON.stringify(SAVE_KEY + '.v3')}) === ${JSON.stringify(raw)}, saved: ${$.saved} })`);
  check('Version-3 save: the player is told it was taken over', now.toast, 'Saved game from the earlier version loaded');
  check('Version-3 save: wallet, ledger, cards, squad, statistics and the season carried over (the season is pinned to today, as it is when a game first loads)', [now.wallet, now.entries, now.inv, now.squad, now.stats, now.season], [old.wallet, old.ledger, old.inv, old.squad, old.stats, { ...old.season, date: new Date().toISOString().slice(0, 10) }]);
  check('Version-3 save: converted to version 4: no box, no vault, the pool is the table of scores; consistent and saved that way', [now.version, now.gone, now.names, now.sound, now.saved.v, ['pool' in now.saved, 'vault' in now.saved]], [4, [false, false], null, 'ok', 4, [false, false]]);
  check('Version-3 save: the version-3 text is kept as a backup entry before the key is overwritten', [now.stored, now.backup], [[SAVE_KEY, SAVE_KEY + '.v3'], true]);
  /* the cards of the old save are all there; its four made-up strings are not in the pool and are Common cards */
  await openTab('cards', 'Cards');
  await waitFor(`document.querySelectorAll('#cardsBody .fc').length === ${old.inv.length}`, 'all the cards of the old save');
  await sleep(400);
  const cards = await ev(`(() => { const out = {}; for (const el of document.querySelectorAll('#cardsBody .fc')) out[el.querySelector('.nm').textContent.toLowerCase()] = [el.querySelector('.sc').textContent, el.querySelector('.gl').textContent]; return out; })()`);
  check('Version-3 save: the made-up strings of the first pool are Common cards on screen', MADE_UP.map(n => cards[n]), MADE_UP.map(() => ['Common', 'D']));
  check('Version-3 save: none of them is in the pool of the page, and a card of the pool is not Common', await ev(`[${JSON.stringify(MADE_UP)}.map(n => INS.NAMES[Math.min(n.length, 7)].includes(n)), S.inv.filter(n => !${JSON.stringify(MADE_UP)}.includes(n)).every(n => !INS.rar(n).common)]`), [[false, false, false, false], true]);
  await shot('40-v3-cards');
  /* it plays on: a pack gives a name that is not one of the cards, and the next visit reads the version-4 save without a notice */
  await openTab('open', 'Packs');
  await openPacks(1);
  const drawn = await ev('S.inv[0]');
  check('Version-3 save: a new pack gives a card the player did not hold, and nothing is doubled', [old.inv.includes(drawn), await ev('new Set(S.inv).size === S.inv.length'), await ev($.sound)], [false, true, 'ok']);
  await keep('Keep card');
  await browser.load();
  check('Version-3 save: the next visit reads the version-4 save, without a notice', [await ev($.toast), (await ev($.state)).cards, await ev(`${$.saved}.v`)], ['', old.inv.length + 1, 4]);
}

/* ---------- 7. a save that cannot be read ---------- */
async function broken() {
  const garbage = '{"v":3,"wallet":{"ITL":20';
  const problem = `({ on: ${$.sheetOn}, title: document.querySelector('#sheet h2')?.textContent, message: document.querySelector('#sheet p')?.textContent, buttons: ${$.texts('#sheet button')}, started: S !== null })`;
  await expecting([/the saved game could not be loaded/], () => boot({ storage: { [SAVE_KEY]: garbage } }));
  const first = await ev(problem);
  check('Unreadable save: the game does not start; a sheet names the problem', [first.on, first.title, first.buttons, first.started], [true, 'Saved game could not be loaded', ['Start a new game'], false]);
  truthy('Unreadable save: the reason is given', /is not valid JSON/.test(first.message), first.message);
  check('Unreadable save: nothing was overwritten', [await ev($.stored), await ev(`localStorage.getItem(${JSON.stringify(SAVE_KEY)})`)], [[SAVE_KEY], garbage]);
  await shot('25-unreadable-save');
  await rawClick(16, 16, 'tap outside the problem sheet');
  await sleep(300);
  check('Unreadable save: the sheet cannot be tapped away', await ev($.sheetOn), true);
  await click($.button('Start a new game'), 'Start a new game');
  await waitFor(`!${$.sheetOn}`, 'new game starts', 3000);
  const fresh = await ev(`({ state: ${$.state}, sound: ${$.sound}, stored: ${$.stored}, backup: Object.keys(localStorage).filter(k => k.startsWith(${JSON.stringify(SAVE_KEY + '.backup-')})).map(k => localStorage.getItem(k)) })`);
  check('Unreadable save: a new game starts only when asked for', [fresh.state.itl, fresh.state.cards, fresh.sound], [20, 0, 'ok']);
  check('Unreadable save: the unreadable data is kept as a backup entry', [fresh.stored.length, fresh.backup], [2, [garbage]]);

  /* a save that parses but was changed by hand: the balance no longer matches the ledger */
  await boot();
  const tampered = await ev(`(() => { const s = ${$.saved}; s.wallet.ITLG = 999999; return JSON.stringify(s); })()`);
  await expecting([/the saved game could not be loaded/], () => boot({ storage: { [SAVE_KEY]: tampered } }));
  const second = await ev(problem);
  check('Edited save: refused as well', [second.on, second.title, second.started], [true, 'Saved game could not be loaded', false]);
  truthy('Edited save: the mismatch is named', /the ITLG balance \(999999\) does not match its ledger \(0\)/.test(second.message), second.message);
}

/* ---------- 8. the browser refuses to store the save ---------- */
async function quota() {
  await boot({ reducedMotion: true });
  await devOpen();
  await ev(`(() => { Storage.prototype.setItem = function () { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); }; return true; })()`);
  await expecting([/could not save the game/], async () => {
    await click($.exact('+500 test ITLG'), '+500 test ITLG while storage is full');
    await waitFor(`${$.sheetOn} && !${$.devOn}`, 'problem sheet after a failed save', 3000);
  });
  const sheet = await ev(`({ title: document.querySelector('#sheet h2').textContent, message: document.querySelector('#sheet p').textContent, buttons: ${$.texts('#sheet button')}, inMemory: INS.balance(S, 'ITLG') })`);
  check('Failed save: a sheet says so and offers a reload', [sheet.title, sheet.buttons], ['Something went wrong', ['Reload']]);
  truthy('Failed save: the reason is given', /could not save the game .*The quota has been exceeded/.test(sheet.message), sheet.message);
  await shot('26-save-failed');
  await rawClick(16, 16, 'tap outside the problem sheet');
  await sleep(300);
  check('Failed save: the sheet cannot be tapped away', await ev($.sheetOn), true);
  const reloaded = browser.once('Page.loadEventFired');
  await click($.button('Reload'), 'Reload');
  await reloaded;
  const back = await ev(`({ state: ${$.state}, on: ${$.sheetOn}, sound: ${$.sound} })`);
  check('Failed save: after the reload the game is back at the last state that was saved', [sheet.inMemory, back.state.itlg, back.state.shown[1], back.on, back.sound], [500, 0, '0', false, 'ok']);
}

/* ---------- 9. every remaining button, chip, lock state and test tool ---------- */
async function controls() {
  await boot({ reducedMotion: true });
  await dev('+500 test ITL', true); await devClose();
  check('Test tools: +500 test ITL', (await ev($.state)).itl, 520);

  /* open 10 and sell them all from the reveal screen */
  await openPacks(10);
  const value = await ev(`S.inv.reduce((a, n) => +(a + INS.bb(INS.tierOf(n))).toFixed(4), 0)`);
  await click($.button('Sell all'), 'Sell all');
  await waitFor(`!${$.stageOn}`, 'stage closes after Sell all', 3000);
  const soldAll = await ev(`({ state: ${$.state}, last: ${$.lastEntry} })`);
  check('Sell all: ten cards sold, one ledger line', [soldAll.state.cards, soldAll.state.itl, soldAll.last], [0, +(517.5 + value).toFixed(4), { token: 'ITL', amount: value, reason: 'sell', note: '10 cards' }]);
  check('Cards: empty state with a way back to the packs', await ev(`[${$.text('#cardsBody .empty b')}, !!document.querySelector('#cardsBody .empty .btn')]`), ['No cards yet', true]);

  /* open 1 and send the card to the upgrade screen from the reveal */
  await openPacks(1);
  const pulled = await ev('S.inv[0]');
  if (truthy('Use to upgrade: the pulled card is not a 3-char card (depends on the seed)', pulled.length > 3, pulled)) {
    await click($.button('Use to upgrade'), 'Use to upgrade');
    await waitFor(`${byId('v-upgrade')}.classList.contains('on')`, 'Upgrade view');
    const target = Math.min(pulled.length, 7) - 1;
    check('Use to upgrade: the recipe one tier up is open with the card in it', await ev(`({ target: upTarget, picked: [...upSel], stage: ${$.stageOn} })`), { target, picked: [pulled], stage: false });
    check('Upgrade: with too few cards the button says what is missing', await ev(`[${$.text('#upBody .bench > .btn')}, document.querySelector('#upBody .bench > .btn').disabled, document.querySelectorAll('#upBody .rcp.lock').length]`), [target === 3 ? 'Upgrade · 15% chance' : `You need ${{ 6: 3, 5: 2, 4: 5 }[target]} ${{ 6: 'JADE', 5: 'COBALT', 4: 'AMETHYST' }[target]} cards`, target !== 3, target === 3 ? 3 : 4]);
    await click($.button('Clear'), 'Clear');
    check('Clear: the selection is empty', await ev('upSel.length'), 0);
    await click(`document.querySelector('#upBody > .cgrid4 .fc')`, 'tap a card to pick it');
    check('Tap a card: picked', await ev('[...upSel]'), [pulled]);
    await click(`document.querySelector('#upBody > .cgrid4 .fc')`, 'tap it again to drop it');
    check('Tap it again: dropped', await ev('upSel.length'), 0);
    await click(`document.querySelector('#upBody .rcp.on')`, 'tap the open recipe to close it');
    check('Tap the open recipe: closed', await ev('upTarget'), null);
  }

  /* cards: filter and sort */
  await openTab('open', 'Packs');
  await openPacks(10);
  await keep('Keep all');
  await openTab('cards', 'Cards');
  const sevens = await ev(`S.inv.filter(n => INS.tierOf(n) === 7).length`);
  await click($.button('7+ chars JADE'), 'filter 7+ chars');
  check('Filter: only the 7+ char cards are listed', await ev(`[document.querySelectorAll('#cardsBody .fc').length, filt]`), [sevens, 7]);
  await click($.button('All'), 'filter All');
  /* Changed with the pool: the button "Rarity score" is "Strength", the order of the duel itself (the shorter name first, then the higher rank).
     A rarity score only says where a name stands among the names of its own length, so it cannot sort cards of different lengths. */
  /* Changed with the end of "Tier first": it gave the very same order as Strength (4,908 cards compared), so one chip is left, on from the start. */
  check('Sort chips: only Strength is left, and it is the order from the start; there is no "Tier first" and no sort by score', await ev(`[[...document.querySelectorAll('#cardsBody .chips')[1].querySelectorAll('.chip')].map(b => [b.textContent, b.classList.contains('on')]), !!${$.button('Rarity score')}, !!${$.button('Tier first')}, sortBy]`), [[['Strength', true]], false, false, 'strength']);
  await click($.button('Strength'), 'sort by strength');
  await sleep(250);
  const byStrength = await ev(`(() => { const names = [...document.querySelectorAll('#cardsBody .fc .nm')].map(e => e.textContent.toLowerCase()), place = n => { const r = INS.rankOf(n); return r.rank === null ? Infinity : r.rank; };
    return { count: names.length, sortBy, names, expected: [...S.inv].sort(INS.byStrength), ordered: names.every((n, i) => i === 0 || names[i - 1].length < n.length || (names[i - 1].length === n.length && place(names[i - 1]) < place(n))) }; })()`);
  check('Sort by strength: all cards again, the shorter name first, then the higher rank in the table, as the page computes it', [byStrength.count, byStrength.sortBy, byStrength.names, byStrength.ordered], [11, 'strength', byStrength.expected, true]);
  await shot('37-cards-strength');

  /* squad from the card sheet; the keyboard works too */
  await click(`document.querySelector('#cardsBody .fc')`, 'first card');
  await waitFor($.sheetOn, 'card detail sheet');
  const first = await ev(`${$.text('#sheet h2')}.replace('.itl', '')`);
  await click($.button('Add to squad'), 'Add to squad');
  await waitFor(`!${$.sheetOn}`, 'sheet closes', 3000);
  check('Add to squad', await ev(`({ squad: [...S.squad], toast: ${$.toast}, tagged: ${$.text('#cardsBody .fc .tag')} })`), { squad: [first], toast: `${first}.itl joined the squad · 1/5`, tagged: 'SQUAD' });
  await ev(`(document.querySelector('#cardsBody .fc').focus(), true)`);
  await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await waitFor($.sheetOn, 'card detail sheet opened with Enter');
  out.steps.push('Enter on a focused card');
  await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await waitFor(`!${$.sheetOn}`, 'sheet closed with Escape', 3000);
  out.steps.push('Escape closes the sheet');
  await click(`document.querySelector('#cardsBody .fc')`, 'first card');
  await waitFor($.sheetOn, 'card detail sheet');
  await click($.button('Remove from squad'), 'Remove from squad');
  await waitFor(`!${$.sheetOn}`, 'sheet closes', 3000);
  check('Remove from squad', await ev('S.squad.length'), 0);

  /* battle: squad by hand, opponents, lock states */
  await openTab('battle', 'Battle');
  check('Battle: with no squad the button says so', await ev(`[${$.texts('#battleBody .dock button')}, document.querySelector('#battleBody .dock button').disabled, ${$.text('#battleBody .hint')}]`), [['Pick 5 cards to play Table 10 ITLG'], true, 'Add 5 cards to play.']);
  await click($.button('Edit squad'), 'Edit squad');
  await waitFor($.sheetOn, 'squad sheet');
  for (let i = 0; i < 5; i++) await click(`document.querySelectorAll('#sheet .cgrid4 .fc')[${i}]`, `squad card ${i + 1}`);
  check('Edit squad: five taps, five cards', await ev(`[S.squad.length, new Set(S.squad).size, ${$.texts('#sheet .col button')}[0]]`), [5, 5, 'Done · 5/5']);
  await click(`document.querySelectorAll('#sheet .cgrid4 .fc')[5]`, 'a sixth card');
  check('Edit squad: a sixth card is refused', await ev(`[S.squad.length, ${$.toast}]`), [5, 'Squad is full']);
  await click($.button('Done'), 'Done');
  await waitFor(`!${$.sheetOn}`, 'squad sheet closes', 3000);
  check('Lock: not enough ITLG', await ev(`[${$.texts('#battleBody .dock button')}, ${$.text('#battleBody .note')}, document.querySelectorAll('#battleBody .stake.short').length]`), [['Not enough ITLG Table 10 ITLG'], 'Not enough ITLG. Try Practice or a lower table.', 3]);
  await devTool('+500 test ITLG');
  check('With 500 ITLG tables 10 and 50 open, 250 does not', await ev(`[${$.texts('#battleBody .dock button')}, document.querySelector('#battleBody .dock button').disabled, document.querySelectorAll('#battleBody .stake.short').length]`), [['Find match Table 10 ITLG'], false, 0]);
  await devTool('Verified: on');
  check('Lock: not verified: the three tables are disabled and the note says why', await ev(`[${$.texts('#battleBody .dock button')}, ${$.text('#battleBody .note b')}, document.querySelectorAll('#battleBody .stake[disabled]').length, S.verified]`), [['Verify to play staked Table 10 ITLG'], 'Verify with InterLink ID to play staked matches.', 3, false]);
  await shot('27-not-verified');
  await click($.button('Verify now'), 'Verify now');
  await waitFor($.devOn, 'Verify now opens the test drawer');
  await click($.exact('Verified: off'), 'Verified: off');
  await devClose();
  check('Verified again: the tables are open', await ev(`[S.verified, document.querySelectorAll('#battleBody .stake[disabled]').length]`), [true, 0]);
  await ev(`(() => { S.staked.today = 20; renderAll(); return true; })()`);
  check('Lock: daily limit', await ev(`[${$.texts('#battleBody .dock button')}, ${$.text('#battleBody .note')}, ${$.text('#battleBody .today')}]`), [['Daily limit reached Table 10 ITLG'], 'Daily limit reached (20/20). Practice is unlimited.', 'Staked matches today: 20/20']);
  await devTool('Next day');
  check('Next day: the limit is cleared, the rivals of each table have played', await ev(`[S.staked.today, S.season.day, ${$.state}.pools, S.season.tables.t10.rivalTrophies, ${$.texts('#battleBody .dock button')}]`), [0, 2, [18000, 16500, 18500], 30000, ['Find match Table 10 ITLG']]);
  await click($.exact('Practice'), 'Practice tab');
  await click($.exact('Legend'), 'opponent Legend');
  check('Practice: Legend selected', await ev(`[diff, ${$.texts('#battleBody .dock button')}]`), ['hard', ['Play practice match vs Legend bot']]);
  await click($.exact('Staked'), 'Staked tab');

  /* a squad nobody can match fairly: the five best 3-char names win every duel against any other 3-char name */
  await ev(`(() => { const top = INS.ranked(3).slice(0, 5);
    for (const n of top) if (!S.inv.includes(n)) S.inv.push(n);
    S.squad = [...top]; renderAll(); return true; })()`);
  const untouched = await ev($.state);
  await click($.button('Find match'), 'Find match with an unmatched squad');
  await waitFor(`!!document.querySelector('#mbody .empty')`, 'no fair opponent', 5000);
  check('No fair opponent: the game says so and takes nothing', [await ev($.text('#mbody .empty')), await ev($.texts('#mbody .col button')), await ev($.state)], ['No fair opponent right now.Try another squad.', ['Edit squad', 'Close'], untouched]);
  await shot('28-no-fair-opponent');
  await keep('Close');

  /* season end from the test tools */
  await ev(`(() => { S.season.tables.t10.trophies = 400; renderAll(); return true; })()`);
  const share = await ev(`(() => { const T = S.season.tables.t10, sim = 27 * 3000, pool = T.pool + sim, all = T.trophies + T.rivalTrophies + 27 * 30000; return Math.floor(pool * T.trophies / all * 100 + 1e-7) / 100; })()`);
  const itlgBefore = (await ev($.state)).itlg;
  await dev('End season');
  await waitFor(`${$.sheetOn} && !${$.devOn}`, 'season sheet');
  const season = await ev(`({ title: ${$.text('#sheet h2')}, rows: ${$.texts('#sheet .kv')}, state: ${$.state}, n: S.season.n, day: S.season.day, last: ${$.lastEntry} })`);
  check('End season: the pool of table 10 is shared by trophies and paid in ITLG', [season.title, season.state.itlg, season.last], ['Season 1 is over', +(itlgBefore + share).toFixed(4), { token: 'ITLG', amount: share, reason: 'pool-reward', note: 'season 1 t10' }]);
  truthy('End season: the sheet lists the three tables and the total', season.rows[0].includes(`Season 1 · Table 10 +${money(share)} ITLG`) && season.rows[0].includes('Season 1 · Table 250 —') && season.rows[0].includes(`Total +${money(share)} ITLG`), season.rows);
  check('End season: a new season starts at day 1 with trophies at 0 and fresh pools', [season.n, season.day, season.state.trophies, season.state.pools.map(Math.floor)], [2, 1, 0, [15000, 9000, 6000]]);
  await shot('29-season-over');
  await click($.exact('OK'), 'OK');
  await waitFor(`!${$.sheetOn}`, 'season sheet closes', 3000);
  check('the state is consistent after using every control', await ev($.sound), 'ok');

  /* reset */
  await dev('Reset'); await devClose();
  const reset = await ev(`({ state: ${$.state}, entries: S.ledger, sound: ${$.sound}, season: [S.season.n, S.season.day] })`);
  check('Reset: a new game', [reset.state.itl, reset.state.itlg, reset.state.cards, reset.state.trophies, reset.entries, reset.sound, reset.season], [20, 0, 0, 0, [{ token: 'ITL', amount: 20, reason: 'start' }], 'ok', [1, 1]]);
}

/* ---------- 10. the name score on screen ---------- */
/* A name with no meaning of its own is Common: score 1, grade D, no rank. Its card says "Common" where the number goes,
   its detail sheet says there is no rank, the odds sheet explains the grades, and two Common names that meet in a duel
   flip a coin, which the screen says in so many words. Nothing here states a score or a place: those move whenever the
   table of scores is rebuilt. The Common names are taken from the page's own data, and what the screen shows is compared
   with what the page's scorer says. */
async function scores() {
  await boot();
  /* Changed with the pool: the pool holds no Common name (a pack never gives one, and neither does a bot), so the Common cards of this scenario are
     made-up strings that the player holds: a save of the first pool has such cards, and the test tools can add them. The player holds five of
     them (lengths 4, 4, 5, 6, 7), and bitcoin (the best 7-char name) and coin (a 4-char word) from the pool. */
  const COMMON_SQUAD = ['xqzt', 'kvbn', 'zorvi', 'zentro', 'nexoria'];
  await ev(`(() => { const take = n => { if (INS.NAMES[INS.tierOf(n)].includes(n) && INS.rar(n).common) throw new Error(n + ' is in the pool'); if (S.inv.includes(n)) throw new Error(n + ' is held'); S.inv.push(n); };
    ${JSON.stringify([...COMMON_SQUAD, 'bitcoin', 'coin'])}.forEach(take); S.squad = ${JSON.stringify(COMMON_SQUAD)}; renderAll(); return true; })()`);
  check('Setup: the state is consistent with the Common names in the inventory', await ev($.sound), 'ok');
  const says = await ev(`(() => { const r = n => { const s = INS.rar(n); return { score: String(s.score), grade: s.grade, common: s.common }; };
    return { common: ${JSON.stringify(COMMON_SQUAD)}.map(r), bitcoin: r('bitcoin'), coin: r('coin'), rank: INS.rankOf('bitcoin'), gradeText: GRADE_TXT }; })()`);
  check('Setup: the page\'s scorer calls the five names Common (score 1, grade D) and bitcoin, the best 7-char name, grade S', [says.common.map(c => [c.score, c.grade, c.common]), says.bitcoin.grade, says.bitcoin.common, says.coin.common], [COMMON_SQUAD.map(() => ['1', 'D', true]), 'S', false, false]);

  /* every card on screen: what the rarity slot says, and that it stays clear of the length box and inside the frame */
  const measure = `(() => { const out = {};
    for (const el of document.querySelectorAll('.fc:not(.back)')) { const name = el.querySelector('.nm').textContent.toLowerCase(), sc = el.querySelector('.sc'), tb = el.querySelector('.tb'), frame = el.querySelector('.in');
      const range = document.createRange(); range.selectNodeContents(sc); const text = range.getBoundingClientRect(), box = tb.getBoundingClientRect(), inner = frame.getBoundingClientRect();
      (out[name] = out[name] || []).push({ text: sc.textContent, common: sc.classList.contains('cm'), grade: el.querySelector('.gl').textContent, mini: el.classList.contains('s'),
        clear: text.right <= box.left + 0.5 && text.left >= inner.left - 0.5, badges: [...el.querySelectorAll('.bdg span')].map(s => s.textContent), label: el.getAttribute('aria-label') }); }
    return out; })()`;
  await openTab('cards', 'Cards');
  await waitFor(`document.querySelectorAll('#cardsBody .fc').length === 7`, 'seven cards');
  await sleep(400);                                                  // the view fades in for 0.2 s
  const cards = await ev(measure);
  check('Cards: a Common card says Common where the number goes, grade D, no Common badge, and the word fits beside the length box',
    COMMON_SQUAD.map(n => [cards[n][0].text, cards[n][0].common, cards[n][0].grade, cards[n][0].clear, cards[n][0].badges.includes('Common')]), COMMON_SQUAD.map(() => ['Common', true, 'D', true, false]));
  truthy('Cards: the Common cards read "rarity Common grade D" to a screen reader', COMMON_SQUAD.every(n => cards[n][0].label === `${n}.itl, tier ${{ 4: '4 chars RUBY', 5: '5 chars AMETHYST', 6: '6 chars COBALT', 7: '7+ chars JADE' }[Math.min(n.length, 7)]}, rarity Common grade D`), cards);
  check('Cards: names with a meaning keep their number and grade, as the scorer says them', [cards.bitcoin[0].text, cards.bitcoin[0].grade, cards.bitcoin[0].common, cards.bitcoin[0].clear, cards.coin[0].text, cards.coin[0].grade, cards.coin[0].common, cards.coin[0].clear],
    [says.bitcoin.score, says.bitcoin.grade, false, true, says.coin.score, says.coin.grade, false, true]);
  await shot('30-common-cards');
  /* the small cards of the Battle squad have their own size for the word */
  await openTab('battle', 'Battle');
  await sleep(400);
  const mini = await ev(measure);
  check('Battle squad: the small Common cards also keep the word clear of the length box', COMMON_SQUAD.map(n => [mini[n].some(c => c.mini), mini[n].filter(c => c.mini).every(c => c.text === 'Common' && c.clear)]), COMMON_SQUAD.map(() => [true, true]));
  await shot('31-common-squad');

  /* the detail sheets */
  await openTab('cards', 'Cards');
  await click(`[...document.querySelectorAll('#cardsBody .fc')].find(c => c.querySelector('.nm').textContent.toLowerCase() === ${JSON.stringify(COMMON_SQUAD[0])})`, `the Common card ${COMMON_SQUAD[0]}`);
  await waitFor($.sheetOn, 'detail sheet of a Common card');
  await sleep(350);
  const common = await ev(`({ name: ${$.text('#sheet h2')}, rarity: ${$.texts('#sheet .sec')}[1], bars: document.querySelectorAll('#sheet .bar').length })`);
  truthy('Detail of a Common card: score line "Common · no rank", no place in the ranking, no breakdown bars',
    common.rarity.includes('ScoreCommon · no rank') && common.rarity.includes('Rank in duelsNone · ties flip a coin') && common.bars === 0 && common.name === `${COMMON_SQUAD[0]}.itl`, common);
  await shot('32-common-detail');
  await closeSheetX();
  await click(`[...document.querySelectorAll('#cardsBody .fc')].find(c => c.querySelector('.nm').textContent.toLowerCase() === 'bitcoin')`, 'the card bitcoin');
  await waitFor($.sheetOn, 'detail sheet of bitcoin');
  await sleep(350);
  const bit = await ev(`({ rarity: ${$.texts('#sheet .sec')}[1], widths: [...document.querySelectorAll('#sheet .bar i')].map(i => parseFloat(i.style.width)),
    stats: [...document.querySelectorAll('#sheet .dhero .st span')].map(span => { const b = span.querySelector('b'), range = document.createRange(); range.selectNodeContents(b); return [b.textContent, range.getBoundingClientRect().width <= span.getBoundingClientRect().width - 1]; }) })`);
  truthy('Detail of bitcoin: the score, grade and place the scorer gives, and four bars that stay inside their track',
    bit.rarity.includes(`Score${says.bitcoin.score} · grade ${says.bitcoin.grade} (${says.gradeText[says.bitcoin.grade]})`) && bit.rarity.includes(`Rank in duels#${money(says.rank.rank)} of ${money(says.rank.of)} 7-char names`) && bit.widths.length === 4 && bit.widths.every(w => w >= 0 && w <= 100), bit);
  truthy('Detail of bitcoin: the four numbers of the card (word, popularity, theme, pattern) have at most one decimal and stay inside their cells', bit.stats.length === 4 && bit.stats.every(([text, fits]) => fits && text.length <= 4 && /^\d+(\.\d)?$/.test(text)), bit.stats);
  await closeSheetX();

  /* the reveal of a Common card (the sequence the pack plays, started for this name) */
  await ev(`(playOpen(${JSON.stringify(COMMON_SQUAD[0])}), true)`);
  await waitFor(`${$.stageOn} && !!${byId('seq')}`, 'reveal of a Common card', 5000);
  await click(`document.querySelector('#seq .skip')`, 'Skip opening');
  await waitFor($.seqDone, 'Common card reveal', 9000);
  await sleep(400);
  const reveal = await ev(`({ line: ${$.text('#seq .after .dim')}, card: ${$.text('#flipbox .sc')}, walk: ${$.text('#seq .wk3')} })`);
  check('Reveal of a Common card: the card says Common and so does the line under it', [reveal.card, reveal.line.includes('Rarity Common · no rank'), reveal.walk.includes('Common rarity')], ['Common', true, true]);
  await sleep(600);                                                  // the pack leaves the stage
  await shot('33-common-reveal');
  await keep('Keep card');

  /* the odds sheet explains the grades */
  await openTab('open', 'Packs');
  await click(`document.querySelector('#v-open .oddsh .link')`, 'What is in the pack');
  await waitFor($.sheetOn, 'odds sheet');
  const grades = await ev(`[...[...document.querySelectorAll('#sheet .sec')].find(s => s.querySelector('h4').textContent === 'Rarity score · 1–99').querySelectorAll('tr')].map(tr => [...tr.children].map(c => c.textContent.trim()).join(' | '))`);
  check('Odds sheet: the grades are percentiles of one length, and D is Common', grades, ['Grade | Names of the same length | Score', 'S Mythic | Top 1% | 80–99', 'A Very rare | Next 4% | 65–79', 'B Rare | Next 20% | 50–64', 'C Uncommon | The rest | 40–49', 'D Common | No meaning of its own | 1']);
  const sheetText = await ev($.text('#sheet'));
  truthy('Odds sheet: the coin is explained and the first prototype\'s formula (word 35, popularity 22, ...) is gone', sheetText.includes('two Common names flip a coin') && !/Real word 35|brandable|Popularity|Pattern/.test(sheetText), sheetText);
  await ev(`(document.getElementById('sheet').scrollTop = 1e6, true)`);       // down to the grades
  await sleep(450);                                                  // the sheet slides in for a quarter of a second
  await shot('34-odds-grades');
  await click($.exact('Close'), 'Close odds');
  await waitFor(`!${$.sheetOn}`, 'odds sheet closes', 3000);

  /* A Practice match with a squad of five Common cards. The bot's names all have a meaning (the pool has no Common name), so no duel is a coin
     flip: a Common card loses to every name of its length, and a duel between two lengths goes to the shorter name. The coin rule itself is
     tested on pairs of Common names in scores.test.mjs, and its sentence on the duel screen is pinned below. (Until the pool came from the table
     of scores this was a match of five coin flips between Common names the bot held; the bot can no longer hold one.) */
  await openTab('battle', 'Battle');
  await click($.exact('Practice'), 'Practice tab');
  const before = await ev($.state);
  await click($.button('Play practice match'), 'Play practice match');
  const booked = await ev(`({ outcome: M.res.outcome, bot: [...M.res.opponent], duels: M.res.duels.map(d => [d.a, d.b, d.by, d.r, d.ranks || null]), common: [...M.res.opponent].map(n => INS.rar(n).common), held: M.res.opponent.filter(n => S.inv.includes(n)) })`);
  check('Practice with Common cards: the bot holds five names with a meaning and none of the player\'s cards, so no duel is a coin flip', [booked.common, booked.held, booked.duels.filter(d => d[2] === 'coin').length], [[false, false, false, false, false], [], 0]);
  truthy('Practice with Common cards: a Common card loses to every name of its length, and a duel between two lengths goes to the shorter name',
    booked.duels.every(([a, b, by, r, ranks]) => (a.length === b.length ? by === 'rank' && r === -1 && ranks[0] === null && ranks[1] > 0 : by === 'length' && r === (a.length < b.length ? 1 : -1))), booked.duels);
  await waitFor(`!!${byId('skip')} || ${$.matchDone}`, 'duels start', 8000);
  await waitFor(`!!${byId('why')} && ${byId('why')}.textContent !== ''`, 'the first duel is decided', 8000);
  const why = await ev(`({ shown: ${$.texts('#why')}[0], duel: M.duels[M.i - 1], opponent: M.opName, cards: [...document.querySelectorAll('#ca .fc .sc')].map(e => e.textContent) })`);
  const d1 = why.duel, rank1 = x => (x === null ? 'Common' : '#' + money(x));
  const reason1 = d1.by === 'length' ? 'Shorter name wins' : `Higher rank wins (${rank1(d1.ranks[0])} vs ${rank1(d1.ranks[1])} of ${d1.a.length}-char names)`;
  check('Duel: my card says Common, and the screen names the winner of the duel and the rule that decided it', [why.cards, why.shown], [['Common'], `${d1.r > 0 ? 'You win this duel' : why.opponent + ' wins this duel'} ${reason1}`]);
  check('Duel: the sentence for a coin flip between two Common names, and a lost rank duel with a Common card', await ev(`[duelWhy({ by: 'coin', a: 'xqzt', b: 'kvbn' }), duelWhy({ by: 'rank', a: 'xqzt', b: 'abcd', ranks: [null, 12] })]`), ['Coin flip: both names are Common', 'Higher rank wins (Common vs #12 of 4-char names)']);
  await sleep(350); await shot('35-common-duel');
  const result = await matchResult();
  const rows = await ev(`[...document.querySelectorAll('#mend .sumt tr')].map(tr => tr.textContent.replace(/\\s+/g, ' ').trim())`);
  const mine = booked.duels.filter(d => d[3] > 0).length, theirs = booked.duels.length - mine;
  check('Practice with Common cards: the result is the booked one, and nothing but the Practice record moved', [result.result, result.score, { ...result.state, practice: 0 }], [booked.outcome === 'w' ? 'VICTORY' : 'DEFEAT', `${mine}–${theirs}`, { ...before, practice: 0 }]);
  truthy('Result table: my Common card is tagged Common in every row, and the bot\'s name has its rank, each with its length', rows.length === 5 && rows.every(r => (r.match(/\d chars · Common/g) || []).length === 1 && (r.match(/\d+ chars · #[\d,]+/g) || []).length === 1), rows);
  await shot('36-common-result');
  await keep('Close');
  check('the state is consistent after the Common-name scenario', await ev($.sound), 'ok');
}

/* ---------- 11. a hundred cards in hand ---------- */
/* Opening many packs is what a player does: with 100 cards the Cards, Upgrade and Battle screens, the save and the match-making have to stay
   fast. The times go to out.perf (they are the numbers of the report); the limits below are loose on purpose (a slow machine, a busy run):
   they catch a screen that has become slow by an order of magnitude, not a few milliseconds. */
async function many() {
  await boot({ reducedMotion: true });
  /* the first card ever scored loads the scorer's data (lists of names, about 700 KB of text): measured cold, before any card is on screen */
  const cold = await ev(`(() => { const t = performance.now(); INS_SCORER.score('itl'); const first = performance.now() - t, t2 = performance.now(); INS_SCORER.score('bitcoin'); return { scorerFirstCallMs: +first.toFixed(1), scorerNextCallMs: +(performance.now() - t2).toFixed(2) }; })()`);
  const held = await ev(`(() => { INS.credit(S, 'ITL', 500, 'topup'); INS.openPacks(S, PACKS[0], 100, RNG); INS.openPacks(S, PACKS[2], 20, RNG); renderAll(); return S.inv.length; })()`);
  check('A hundred cards: 120 packs opened, 120 cards held, the wallet bar and the badge say so', [held, (await ev($.state)).cards, await ev(`${byId('badge')}.textContent`), await ev($.sound)], [120, 120, '120', 'ok']);
  const perf = await ev(`(async () => {
    const frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    const out = { screens: {} };
    for (const v of ['open', 'cards', 'upgrade', 'battle']) { const t0 = performance.now(); go(v); const sync = performance.now() - t0; await frame(); out.screens[v] = { renderMs: +sync.toFixed(1), withPaintMs: +(performance.now() - t0).toFixed(1) }; }
    go('cards');
    out.cards = S.inv.length; out.cardsOnScreen = document.querySelectorAll('#cardsBody .fc').length; out.domNodes = document.getElementsByTagName('*').length;
    let t = performance.now(); sortBy = 'strength'; renderAll(); out.sortStrengthMs = +(performance.now() - t).toFixed(1);
    t = performance.now(); filt = 7; renderAll(); filt = 0; renderAll(); out.filterMs = +((performance.now() - t) / 2).toFixed(1);
    t = performance.now(); INS.checkState(S); out.checkStateMs = +(performance.now() - t).toFixed(2);
    t = performance.now(); const bytes = INS.saveGame(localStorage, S); out.saveMs = +(performance.now() - t).toFixed(2); out.saveBytes = bytes;
    t = performance.now(); detail(S.inv[0]); out.detailMs = +(performance.now() - t).toFixed(1); closeSheet();
    S.squad = INS.bestSquad(S); t = performance.now(); const found = INS.fairOpponent(S, RNG); out.fairOpponentMs = +(performance.now() - t).toFixed(1); out.fairOpponentFound = !!found;
    const times = []; for (let i = 0; i < 30; i++) { S.squad = [...S.inv].sort(() => Math.random() - 0.5).slice(0, 5); const s = performance.now(); INS.fairOpponent(S, RNG); times.push(performance.now() - s); }
    out.fairOpponent30 = { maxMs: +Math.max(...times).toFixed(1), meanMs: +(times.reduce((a, b) => a + b, 0) / times.length).toFixed(1) };
    S.squad = INS.bestSquad(S);
    t = performance.now(); INS.botSquad(S, 'normal', RNG); out.botSquadMs = +(performance.now() - t).toFixed(2);
    t = performance.now(); INS.openPacks(S, PACKS[0], 10, RNG); out.open10Ms = +(performance.now() - t).toFixed(1);
    /* the pool block and the core block built again from their text (a changed last line, so that the engine cannot reuse what it compiled for the page) */
    const build = (id, params, args, returns) => { const src = document.getElementById(id).textContent + '\\n//' + Math.random(), t0 = performance.now(), value = new Function(...params, src + '\\n;return ' + returns + ';')(...args); return { ms: performance.now() - t0, value }; };
    const pool = build('ins-names', [], [], 'INS_POOL'), core = build('ins-core', ['INS_POOL', 'INS_SCORER'], [pool.value, INS_SCORER], 'INS');
    out.poolBlockMs = +pool.ms.toFixed(1); out.coreBlockMs = +core.ms.toFixed(1); out.poolNames = core.value.TIERS.reduce((s, t) => s + core.value.NAMES[t].length, 0);
    return out; })()`, true);
  await browser.load();                                              // the save holds the 120 cards of the last redraw: the page opens with all of them on screen
  const reopened = await ev(`(() => { const nav = performance.getEntriesByType('navigation')[0]; return { cards: S.inv.length, onScreen: document.querySelectorAll('#cardsBody .fc').length, domContentLoadedMs: +nav.domContentLoadedEventEnd.toFixed(0), loadMs: +nav.loadEventEnd.toFixed(0) }; })()`);
  out.perf = { ...cold, ...perf, reopenedWithCards: reopened };
  check('A hundred cards: the Cards screen lists all of them', [perf.cardsOnScreen, perf.cards], [120, 120]);
  check('A hundred cards: a page that opens on a save of 120 cards draws them all', [reopened.cards, reopened.onScreen], [120, 120]);
  truthy('A hundred cards: Cards, Upgrade and Battle each draw in under 300 ms and are on screen in under 600 ms', ['cards', 'upgrade', 'battle'].every(v => perf.screens[v].renderMs < 300 && perf.screens[v].withPaintMs < 600), perf.screens);
  truthy('A hundred cards: sorting and filtering redraw in under 300 ms; the save, the state check and a card sheet take under 100 ms', perf.sortStrengthMs < 300 && perf.filterMs < 300 && perf.saveMs < 100 && perf.checkStateMs < 100 && perf.detailMs < 100, perf);
  truthy('A hundred cards: finding a fair opponent among 132,000 names takes under 250 ms, and building a bot squad under 50 ms', perf.fairOpponent30.maxMs < 250 && perf.fairOpponentMs < 250 && perf.botSquadMs < 50, perf);
  truthy('The pool is built in under 500 ms when the page opens: its block and the core that lists the tiers; the first card scored loads the scorer in under 500 ms; the page opens in under 2 s with 120 cards', perf.poolBlockMs + perf.coreBlockMs < 500 && cold.scorerFirstCallMs < 500 && reopened.loadMs < 2000, { cold, perf, reopened });
  await openTab('cards', 'Cards');
  await sleep(300);
  await click($.button('Strength'), 'sort by strength');
  await sleep(250);
  await shot('41-120-cards');
  check('the state is consistent with a hundred cards', await ev($.sound), 'ok');
}

/* ---------- run ---------- */
const scenarios = { flow, forced, soldout, reload, legacy, v2, v3, broken, quota, controls, scores, many };
let failure = null;
try {
  await Promise.race([
    (async () => { for (const name of only) { out.steps.push(`[${name}]`); await scenarios[name](); } })(),
    new Promise((_, reject) => setTimeout(() => reject(new Error(`global timeout after ${240 * slow}s`)), 240000 * slow)),
    browser.exit.then(code => { throw new Error(`Chrome exited early (code ${code})`); }),
  ]);
} catch (e) {
  failure = e;
  out.error = e.message;
  await Promise.race([shot('99-error'), sleep(3000)]).catch(e2 => { out.errorScreenshot = 'not captured: ' + e2.message; });
}
const failed = out.checks.filter(c => !c.ok);
/* how long the waits of the run took, the ones that came closest to their limit first: on a busy machine this says which step is short of patience */
out.waits = { count: browser.waits.length, timedOut: browser.waits.filter(w => w.timedOut).map(w => w.label),
  slowest: [...browser.waits].sort((a, b) => b.ms / b.limit - a.ms / a.limit).slice(0, 8).map(w => `${w.label}: ${w.ms} ms of ${w.limit}${w.timedOut ? ' (timed out)' : ''}`) };
out.summary = { actions: out.steps.filter(s => !s.startsWith('[')).length, checks: out.checks.length, failedChecks: failed.length, errors: out.errors.length, warnings: out.warnings.length };
out.failed = failed;
out.checks = out.checks.map(c => c.name + (c.ok ? '' : '  <-- FAILED'));
out.steps = out.steps.join(' > ');
out.result = !failure && !failed.length && !out.errors.length ? 'PASS' : 'FAIL';
writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
await browser.close();
process.exit(out.result === 'PASS' ? 0 : 1);
