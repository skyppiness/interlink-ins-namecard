// The rules of the game, checked on the logic block of index.html itself (see lib/core.mjs).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadCore, readBlock, plain, seeded, scripted, always, rollFor, itl, fund, give, own, smallGame, emptyTiers } from './lib/core.mjs';
import * as ref from '../tools/name-score/score.mjs';

const INS = loadCore();
/* The names of the game of one length, best first: the pool's own list, which is the score table in its order (tests/pool.test.mjs
   checks that against the CSV files and against score.mjs, the scorer as a module). The table is rebuilt from time to time and its
   scores and places move, so tests here do not state any: they take the best, the worst or a pair from these lists, and say what
   has to hold between them. The pool holds no Common name, so every name of these lists has a meaning. */
const realOf = len => [...INS.ranked(len)];
/* every k-th name of a list, and its two ends: the pool has 132,000 names and a test cannot walk every pair of them */
const spread = (list, k) => list.filter((_, i) => i % k === 0 || i === list.length - 1);
/** Strongest first, the way a duel orders two names: shorter names first, then the scorer's order. */
const strongestFirst = names => [...names].sort((a, b) => a.length - b.length || ref.compareSameLength(a, b));
const near = (actual, expected, eps = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= eps, `expected ${expected} ± ${eps}, got ${actual}`);
const snapshot = state => JSON.stringify(state);

const INS_PRICE = { 3: 300, 4: 50, 5: 2, 6: 0.5, 7: 0.1 };          // owner's price list, ITL per name
const SELL_BACK = { 3: 270, 4: 45, 5: 1.8, 6: 0.45, 7: 0.09 };      // 90% of it
const pack = id => INS.PACKS.find(p => p.id === id);
const payoutOf = p => INS.TIERS.reduce((sum, t) => sum + p.odds[t] * SELL_BACK[t], 0) / p.price;

describe('core block', () => {
  test('uses no browser, clock or random-number API', () => {
    const code = readBlock('ins-core').source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const banned = code.match(/\b(document|window|localStorage|sessionStorage|navigator|matchMedia|setTimeout|setInterval|requestAnimationFrame|console|alert|fetch|Date|Math\.random)\b/g);
    assert.equal(banned, null, `the core must stay pure, found: ${banned}`);
  });

  test('its API and its configuration cannot be changed from outside', () => {
    for (const frozen of [INS, INS.CFG, INS.CFG.base, INS.PACKS, INS.PACKS[0], INS.PACKS[0].odds, INS.RECIPE, INS.NAMES, INS.NAMES[3]])
      assert.ok(Object.isFrozen(frozen));
    assert.throws(() => { INS.CFG.payout = 1; }, { name: 'TypeError' });
    assert.throws(() => { INS.NAMES[3].push('zzz'); }, { name: 'TypeError' });
  });
});

describe('prices', () => {
  test('INS price list: 3 chars 300 · 4 chars 50 · 5 chars 2 · 6 chars 0.5 · 7+ chars 0.1 ITL', () => {
    assert.deepEqual(plain(INS.CFG.base), INS_PRICE);
  });

  test('INS buys a card back for 90% of its price', () => {
    for (const t of INS.TIERS) assert.equal(INS.bb(t), SELL_BACK[t]);
  });

  test('packs: Starter 0.25 · Pro 1 · Elite 5 ITL, and only Elite guarantees 6 chars or shorter', () => {
    assert.deepEqual(plain(INS.PACKS).map(p => [p.id, p.price, p.floor]), [['starter', 0.25, 7], ['pro', 1, 7], ['elite', 5, 6]]);
  });
});

describe('drop odds', () => {
  for (const p of INS.PACKS) {
    test(`${p.name} pack: the odds add up to 1 and the sell-back payout is 82.4%`, () => {
      near(INS.TIERS.reduce((sum, t) => sum + p.odds[t], 0), 1, 1e-12);
      for (const t of INS.TIERS) assert.ok(p.odds[t] >= 0 && p.odds[t] <= 1, `odds of tier ${t}: ${p.odds[t]}`);
      for (const t of INS.TIERS) if (t > p.floor) assert.equal(p.odds[t], 0, `tier ${t} is below the guarantee`);
      assert.equal((payoutOf(p) * 100).toFixed(1), '82.4');
    });
  }

  test('Starter and Pro hit the 82.4% target exactly; Elite, set by hand, is within 0.01 point', () => {
    near(payoutOf(pack('starter')), 0.824, 1e-12);
    near(payoutOf(pack('pro')), 0.824, 1e-12);
    near(payoutOf(pack('elite')), 0.824, 1e-4);
  });

  test('Starter and Pro: every tier above the floor is worth the same per pack (chance × price is constant)', () => {
    for (const id of ['starter', 'pro']) {
      const worth = [3, 4, 5, 6].map(t => pack(id).odds[t] * INS_PRICE[t]);
      for (const w of worth) near(w, worth[0], 1e-12);
    }
  });

  test('pickTier follows the odds it is given', () => {
    const odds = pack('elite').odds, rng = seeded(11), n = 200000, count = { 3: 0, 4: 0, 5: 0, 6: 0, 7: 0 };
    for (let i = 0; i < n; i++) count[INS.pickTier(odds, rng)]++;
    for (const t of INS.TIERS) {
      const expected = n * odds[t], sd = Math.sqrt(n * odds[t] * (1 - odds[t]));
      assert.ok(Math.abs(count[t] - expected) <= 5 * sd, `tier ${t}: ${count[t]} draws, expected ${expected} ± ${5 * sd}`);
    }
  });

  test('pickTier never lands on a tier with no chance, even when the roll is past the sum of the odds', () => {
    assert.equal(INS.pickTier({ 3: 0, 4: 0, 5: 0.5, 6: 0.4999999999, 7: 0 }, always(0.99999999999)), 6);
    assert.throws(() => INS.pickTier({ 3: 0, 4: 0, 5: 0, 6: 0, 7: 0 }, always(0.5)), /every tier has zero odds/);
  });

  test('a broken random source is an error, not a default', () => {
    const odds = pack('starter').odds;
    assert.throws(() => INS.pickTier(odds), /random source is required/);
    assert.throws(() => INS.pickTier(odds, () => 1), /rng must return a number in \[0,1\), got 1/);
    assert.throws(() => INS.pickTier(odds, () => NaN), /rng must return a number in \[0,1\), got NaN/);
  });
});

describe('rarity score', () => {
  /* Changed with the new name score (docs/name-score.md): the formula of the first prototype (word 35 + popularity 22
     + theme 25 + pattern 15, one scale for every length) is gone. A score is now the place of a name among the names
     of its own length, 40 to 99 for a name with a meaning and 1 for a Common one. The required examples and the whole
     ranking are in scores.test.mjs; here are the sample names this file used to state, by grade (the scores move when
     the table is rebuilt, the grade of these names does not). */
  test('sample names: bitcoin and 888 are grade S, project has a meaning, xqzt is Common (score 1, grade D)', () => {
    for (const n of ['bitcoin', '888']) assert.deepEqual([INS.rar(n).grade, INS.rar(n).common], ['S', false], n);
    assert.equal(INS.rar('project').common, false);
    assert.ok(INS.rar('project').score >= 40 && INS.rar('project').score <= 99);
    assert.deepEqual([INS.rar('xqzt').score, INS.rar('xqzt').grade, INS.rar('xqzt').common], [1, 'D', true]);
  });

  test('grades: S 80+ · A 65+ · B 50+ · C 40+ · D below 40', () => {
    assert.deepEqual([99, 80, 79, 65, 64, 50, 49, 40, 39, 1].map(INS.gradeOf), ['S', 'S', 'A', 'A', 'B', 'B', 'C', 'C', 'D', 'D']);
  });

  /* Changed with the pool taken from the table of scores (132,440 names, not 1,499): this walks every 11th name of each tier; the score
     of every name of the pool is checked in pool.test.mjs. The made-up strings that used to be in the pool are Common, score 1. */
  test('the names of the game score between 1 and 99: 40 to 99 for a name of the pool, 1 for a made-up string', () => {
    for (const t of INS.TIERS) for (const n of INS.NAMES[t].filter((_, i) => i % 11 === 0)) {
      const { score, common } = INS.rar(n);
      assert.ok(Number.isInteger(score) && score >= 40 && score <= 99 && !common, `${n}: ${score}`);
    }
    for (const n of ['qxj', 'xqzt', 'zentro', 'nexoria']) assert.deepEqual([INS.rar(n).score, INS.rar(n).common], [1, true], n);
  });

  /* Changed with the new name score: zzz used to be a poor name (grade D) but a name made of one repeated letter has a
     meaning of its own; the 3-char name that is a made-up string is Common, grade D. Changed with the pool taken from the table of
     scores: no name of the pool is Common any more, so that 3-char string is no longer found in NAMES; it is a made-up string
     such as a card of an old saved game holds, and it is still a card with a rarity. */
  test('rarity is separate from the tier: a 7+ char name can be grade S and a 3-char name grade D', () => {
    const made = 'qxj';
    assert.equal(ref.isCommon(made), true);
    assert.equal(INS.NAMES[3].includes(made), false, 'a made-up string is not in the pool');
    assert.deepEqual([INS.tierOf('bitcoin'), INS.rar('bitcoin').grade], [7, 'S']);
    assert.deepEqual([INS.tierOf(made), INS.rar(made).grade], [3, 'D']);
  });

  test('tier is the name length, and 7 stands for 7 or more characters', () => {
    assert.deepEqual(['abc', 'abcd', 'abcde', 'abcdef', 'abcdefg', 'abcdefghijkl'].map(INS.tierOf), [3, 4, 5, 6, 7, 7]);
  });

  test('a name is required', () => {
    assert.throws(() => INS.rar(''), /a name is required/);
    assert.throws(() => INS.rar(undefined), /a name is required/);
  });
});

describe('upgrade', () => {
  test('the four recipes: 54% ×1.67 · 45% ×2 · 18% ×5 · 15% ×6', () => {
    const recipes = { 6: [3, 0.54, 1.67], 5: [2, 0.45, 2], 4: [5, 0.18, 5], 3: [1, 0.15, 6] };
    assert.deepEqual(Object.keys(INS.RECIPE).map(Number).sort(), [3, 4, 5, 6]);
    for (const [target, [cards, chance, multiple]] of Object.entries(recipes)) {
      assert.equal(INS.RECIPE[target], cards, `cards needed for tier ${target}`);
      near(INS.rChance(+target), chance, 1e-12);
      assert.equal(+INS.rMult(+target).toFixed(2), multiple, `multiple for tier ${target}`);
    }
  });

  test('chance = 90% × value put in ÷ price of the target, so chance × multiple is always 90%', () => {
    for (const t of [6, 5, 4, 3]) {
      near(INS.rChance(t), 0.9 * INS.RECIPE[t] * INS_PRICE[t + 1] / INS_PRICE[t], 1e-12);
      near(INS.rChance(t) * INS.rMult(t), 0.9, 1e-12);
    }
  });

  /* Changed with the pool: there is no vault to send a name back to. A name that leaves the inventory is free, so the game can give it
     out again at once: a pool of exactly those three names hands them all out again. */
  test('success: the cards put in are used up and one card of the target tier comes back', () => {
    const S = smallGame(INS, {}, 5), cards = give(INS, S, 7, 3);
    INS.usePool(S, { ...INS.smallPool(), 7: [...cards] });           // tier 7 holds just these three names, all of them held now
    assert.equal(INS.hasNames(S, 7), false);
    const res = INS.upgrade(S, 6, cards, scripted(0.5399, 0));       // below 54% → success, then one roll to pick the name
    assert.equal(res.ok, true);
    assert.equal(res.card.length, 6);
    assert.deepEqual(plain(S.inv), [res.card]);
    assert.deepEqual([S.stats.upOk, S.stats.upFail, S.stats.burned], [1, 0, 0.3]);
    const back = [0, 1, 2].map(() => { const n = INS.drawName(S, 7, always(0), []); S.inv.push(n); return n; });
    assert.deepEqual([...back].sort(), [...cards].sort(), 'the three names went back to INS and are free again');
    assert.equal(INS.hasNames(S, 7), false);
  });

  test('failure: every card put in is lost and nothing comes back', () => {
    const S = INS.fresh(seeded(5)), cards = give(INS, S, 7, 3);
    const res = INS.upgrade(S, 6, cards, scripted(0.55));            // above 54% → fail, and no second roll
    assert.deepEqual([res.ok, res.card], [false, null]);
    assert.deepEqual(plain(S.inv), []);
    assert.deepEqual([S.stats.upOk, S.stats.upFail, S.stats.burned], [0, 1, 0.3]);
  });

  test('a card used in an upgrade also leaves the squad', () => {
    const S = INS.fresh(seeded(5)), cards = give(INS, S, 7, 3);
    S.squad = [cards[0]];
    INS.upgrade(S, 6, cards, scripted(0.55));
    assert.deepEqual(plain(S.squad), []);
  });

  test('wrong input is refused and changes nothing', () => {
    const S = INS.fresh(seeded(5)), sevens = give(INS, S, 7, 3), six = give(INS, S, 6, 1)[0], free = INS.drawName(S, 7, always(0));
    const before = snapshot(S), rng = scripted();
    assert.throws(() => INS.upgrade(S, 6, sevens.slice(0, 2), rng), /takes exactly 3 different cards, got 2/);
    assert.throws(() => INS.upgrade(S, 6, [sevens[0], sevens[0], sevens[1]], rng), /takes exactly 3 different cards/);
    assert.throws(() => INS.upgrade(S, 6, [sevens[0], sevens[1], six], rng), /is not a tier 7 card/);
    assert.throws(() => INS.upgrade(S, 6, [sevens[0], sevens[1], free], rng), /is not in the inventory/);       // a name nobody holds
    assert.throws(() => INS.upgrade(S, 7, sevens, rng), /no recipe for tier 7/);
    assert.equal(snapshot(S), before);
  });
});

describe('battle', () => {
  /* The four tests below described the old duel model: power = INS price × (0.5 + rarity / 100), and a duel
     won with the chance my power ÷ both powers (a 4-char card beat a 5-char card of the same rarity about 96%
     of the time, upsets were possible). The owner replaced it: the shorter name wins for certain; same length,
     the higher rarity rank wins for certain. Each test now states the new rule for the same cards. The full
     rule, coin flips included, is in itlg.test.mjs. */
  test('there is no battle power any more: a duel compares the two names themselves', () => {
    for (const gone of ['bpow', 'winP', 'sqPow', 'power', 'byPower']) assert.equal(gone in INS, false, `${gone} belongs to the old model`);
    assert.equal(typeof INS.rar('abba').score, 'number');             // a score is a property of one name, not a power
    assert.deepEqual([INS.duelChance('abba', 'kayak'), INS.duelChance('kayak', 'abba')], [1, 0]);
  });

  /* Changed with the new name score: abba and kayak no longer share a score (28 and 28 before), so the case "equal rarity,
     shorter name wins" is shown the other way round: the weakest 4-char name with a meaning scores below the best 5-char
     name, and still wins. */
  test('a 4-char card beats a 5-char card every time, whatever the rarity of either', () => {
    const weakest4 = realOf(4).at(-1), best5 = realOf(5)[0], made4 = 'xqzt';
    assert.ok(INS.rar(weakest4).score < INS.rar(best5).score, `${weakest4} scores lower than ${best5}`);
    assert.equal(INS.duelChance(weakest4, best5), 1);
    assert.equal(INS.duelChance('abba', 'kayak'), 1);
    /* Changed with the pool: 28,121 four-character names against 17,864 five-character ones are 500 million duels, so the walk takes
       every 97th name of each list and both ends (the rule has no exception that depends on a name: the lengths decide). */
    let duels = 0;
    const fours = spread(realOf(4), 97), fives = spread(realOf(5), 97);
    for (const four of fours) for (const five of fives) { assert.equal(INS.duel(four, five).r, 1, `${four} against ${five}`); duels++; }
    assert.equal(duels, fours.length * fives.length);
    assert.ok(duels > 50000);
    assert.ok(INS.rar(made4).score === 1 && INS.rar(best5).score >= 80);
    assert.equal(INS.duel(made4, best5).r, 1, 'even a made-up 4-char name (Common, score 1) beats the rarest 5-char name');
  });

  /* Changed with the new name score: ties in the score are no longer split by the alphabet (that was a stand-in until the
     final ranking arrived). The ranking keeps a finer value behind the score, so two names with the same score still
     have a winner, and it is not decided by the alphabet: the pair below is found in the data (two neighbours of the
     ranking with one score, the better one later in the alphabet). */
  test('two cards of the same length: the higher rank wins every time, on equal scores too', () => {
    const real = realOf(4), best = real[0], worst = real.at(-1);
    assert.ok(INS.rar(best).score > INS.rar(worst).score);
    assert.deepEqual([INS.duelChance(best, worst), INS.duelChance(worst, best)], [1, 0]);
    let pair = null;
    for (let i = 1; i < real.length && !pair; i++) if (INS.rar(real[i - 1]).score === INS.rar(real[i]).score && real[i - 1] > real[i]) pair = [real[i - 1], real[i]];
    assert.ok(pair, 'two 4-char names with one score, the better one later in the alphabet');
    assert.deepEqual([INS.duelChance(pair[0], pair[1]), INS.duelChance(pair[1], pair[0])], [1, 0], `${pair}: the finer value decides, not the alphabet`);
    assert.throws(() => INS.duelChance('abba', 'abba'), /two different names/);
  });

  test('a duel takes no roll and has no upsets: the result says why it was won', () => {
    assert.deepEqual(plain(INS.duel('abba', 'kayak', scripted())), { a: 'abba', b: 'kayak', r: 1, by: 'length' });
    assert.deepEqual(plain(INS.duel('kayak', 'abba', scripted())), { a: 'kayak', b: 'abba', r: -1, by: 'length' });
    const real = realOf(4), [hi, lo] = [real[10], real[100]], of = INS.NAMES[4].length;     // places by the order of score.mjs
    assert.deepEqual(plain(INS.duel(hi, lo, scripted())), { a: hi, b: lo, r: 1, by: 'rank', ranks: [11, 101], of });
  });

  const mine = ['kayak', 'abba', 'bitcoin', 'zzz', 'project'], theirs = ['777', 'alpha', 'xqzt', 'qwert', 'zentro'];

  test('pairing order is a parameter; the default lines both squads up strongest first', () => {
    const lined = strongestFirst(mine).map((n, i) => [n, strongestFirst(theirs)[i]]);        // by the order of score.mjs, not the page's
    assert.deepEqual(plain(INS.matchPairs(mine, theirs)), lined);
    assert.deepEqual(plain(INS.matchPairs(mine, theirs, { mine: 'power', theirs: 'power' })), lined);
  });

  test("'manual' keeps the order the player chose, on either side", () => {
    assert.deepEqual(plain(INS.matchPairs(mine, theirs, { mine: 'manual', theirs: 'manual' })), mine.map((n, i) => [n, theirs[i]]));
    assert.deepEqual(plain(INS.matchPairs(mine, theirs, { mine: 'manual' })).map(p => p[0]), mine);
    assert.deepEqual(plain(INS.matchPairs(mine, theirs, { mine: 'manual' })).map(p => p[1]), strongestFirst(theirs));
  });

  test("'random' shuffles a side with the random source: same seed, same pairing, and still the same five cards", () => {
    const a = plain(INS.matchPairs(mine, theirs, { mine: 'random', theirs: 'random' }, seeded(9)));
    const b = plain(INS.matchPairs(mine, theirs, { mine: 'random', theirs: 'random' }, seeded(9)));
    assert.deepEqual(a, b);
    assert.deepEqual(a.map(p => p[0]).sort(), [...mine].sort());
    assert.deepEqual(a.map(p => p[1]).sort(), [...theirs].sort());
    const orders = new Set();
    for (let seed = 1; seed <= 20; seed++) orders.add(INS.matchPairs(mine, theirs, { mine: 'random' }, seeded(seed)).map(p => p[0]).join());
    assert.ok(orders.size > 5, `20 seeds gave only ${orders.size} different line-ups`);
    assert.throws(() => INS.matchPairs(mine, theirs, { mine: 'random' }), /random source is required/);
  });

  test('a squad is five different cards and the order has to be a known one', () => {
    assert.throws(() => INS.matchPairs(mine.slice(0, 4), theirs), /a squad is 5 different cards/);
    assert.throws(() => INS.matchPairs([...mine.slice(0, 4), mine[0]], theirs), /a squad is 5 different cards/);
    assert.throws(() => INS.matchPairs(mine, theirs, { mine: 'weakest' }), /unknown order "weakest"/);
    assert.deepEqual(plain(INS.ORDERS), ['power', 'random', 'manual']);
  });

  /* Changed with the duel rule: duels are certain, so a match no longer takes rolls; which side wins depends
     only on how the cards are paired. */
  test('a match plays every pair once and the side with more duels wins: the pairing decides it', () => {
    const lined = INS.matchPairs(mine, theirs), played = INS.playMatch(lined, scripted());
    assert.deepEqual(plain(played.duels).map(d => [d.a, d.b]), plain(lined));
    /* what each duel has to give, from the rule itself: the shorter name, else the higher rank of score.mjs (no Common pair here, so no coin) */
    const want = plain(lined).map(([a, b]) => (a.length !== b.length ? [a.length < b.length ? 1 : -1, 'length'] : [ref.compareSameLength(a, b) < 0 ? 1 : -1, 'rank']));
    assert.deepEqual(plain(played.duels).map(d => [d.r, d.by]), want);
    const wins = want.filter(([r]) => r > 0).length;
    assert.deepEqual([played.my, played.op, played.outcome], [wins, 5 - wins, wins >= 3 ? 'w' : 'l']);
    const won = INS.playMatch([['zzz', 'alpha'], ['abba', 'qwert'], ['kayak', 'zentro'], ['bitcoin', '777'], ['project', 'xqzt']], scripted());
    assert.deepEqual([won.my, won.op, won.outcome], [3, 2, 'w']);
  });

  /* wave 2: settleMatch is gone. A bot match is a Practice match (booked at once, no trophies);
     trophies are won at the staked tables, see itlg.test.mjs. */
  test('a bot match is booked at once in the Practice record: a win or a loss, no trophies', () => {
    const S = INS.fresh(seeded(1));
    give(INS, S, 7, 5);
    S.squad = [...S.inv];
    const lost = INS.practiceMatch(S, 'easy', always(0));           // this draw gives the bot five 5-char names: shorter, so it wins every duel
    assert.deepEqual([lost.outcome, lost.my, plain(lost.opponent).map(n => n.length)], ['l', 0, [5, 5, 5, 5, 5]]);
    assert.deepEqual([plain(S.practice), INS.seasonTrophies(S)], [{ trophies: 0, w: 0, l: 1 }, 0]);
    assert.equal('settleMatch' in INS, false);
  });

  test('auto-pick takes the five strongest cards', () => {
    const S = INS.fresh(seeded(4));
    give(INS, S, 7, 4); give(INS, S, 6, 2); const five = give(INS, S, 5, 1)[0], four = give(INS, S, 4, 1)[0];
    const best = plain(INS.bestSquad(S));
    assert.equal(best.length, 5);
    assert.deepEqual(best.slice(0, 2), [four, five]);
    assert.deepEqual(best.map(INS.tierOf), [4, 5, 6, 6, 7]);
  });

  test('the bot fields five different cards from the tiers of its level', () => {
    const S = INS.fresh(seeded(1));
    for (const [level, tiers] of [['easy', [5, 6, 7]], ['normal', [4, 5, 6, 7]], ['hard', [3, 4, 5, 6]]]) {
      for (let seed = 1; seed <= 30; seed++) {
        const squad = plain(INS.botSquad(S, level, seeded(seed)));
        assert.equal(new Set(squad).size, 5);
        for (const n of squad) assert.ok(tiers.includes(INS.tierOf(n)), `${level} bot fielded ${n}`);
      }
    }
    assert.throws(() => INS.botSquad(S, 'boss', seeded(1)), /unknown opponent "boss"/);
  });
});

describe('new game', () => {
  test('starts with 20 ITL, no cards, no trophies', () => {
    const S = INS.fresh(seeded(1));
    assert.equal(itl(S), 20);
    /* wave 2: trophies belong to the staked tables of a season; bot matches keep a Practice record without draws */
    assert.deepEqual([plain(S.inv), plain(S.squad), INS.seasonTrophies(S), plain(S.practice)], [[], [], 0, { trophies: 0, w: 0, l: 0 }]);
  });

  /* Changed with the pool taken from the table of scores: a game no longer shuffles 1,499 names into a box and a vault. It stores no
     name at all (the free names are the pool minus the cards the player holds), so the old test of "every name in the box or in
     the vault, exactly once" is now: every name of the pool is filed under its tier once, and a new game holds none of them. */
  test('a new game stores no names: the pool is the table of scores, every name is in the tier of its length once, and the player holds none', () => {
    const S = INS.fresh(seeded(1));
    assert.deepEqual([S.v, S.names, plain(S.inv)], [4, null, []]);
    for (const gone of ['pool', 'vault']) assert.equal(gone in S, false, `${gone} belongs to the first pool`);
    assert.equal(`${INS.TIERS}`, '3,4,5,6,7');
    const seen = new Set();
    for (const t of INS.TIERS) {
      assert.ok(INS.NAMES[t].length > 10000, `tier ${t}: ${INS.NAMES[t].length} names`);
      for (const n of INS.NAMES[t]) { if (INS.tierOf(n) !== t || seen.has(n)) assert.fail(`${n} is filed under tier ${t}, or twice`); seen.add(n); }
    }
    assert.equal(INS.CFG.pool, undefined, 'the box sizes of the first pool are gone');
  });

  /* Changed with the pool: the shuffle of the box was the only thing a new game took a random source for. */
  test('a new game does not depend on the random source: nothing is shuffled any more', () => {
    assert.equal(snapshot(INS.fresh(seeded(42))), snapshot(INS.fresh(seeded(43))));
    assert.equal(snapshot(INS.fresh(seeded(42))), snapshot(INS.fresh()));
  });
});

describe('opening packs', () => {
  /* Changed with the pool: there is no box that holds a few names at a time. The second roll picks the k-th free name of the tier, so
     the roll 0 gives the best name of tier 7 and the same roll the next time gives the next best, because the first is held now. */
  test('one Starter pack costs 0.25 ITL and puts one card from the pool into the inventory', () => {
    const S = INS.fresh(seeded(2)), starter = pack('starter');
    const res = INS.openPacks(S, starter, 1, scripted(rollFor(starter.odds, 7), 0));
    assert.equal(res.cards.length, 1);
    assert.equal(res.cards[0], INS.NAMES[7][0]);
    assert.equal(res.charged, 0.25);
    assert.equal(itl(S), 19.75);
    assert.deepEqual(plain(S.inv), plain(res.cards));
    assert.deepEqual([S.stats.spins, S.stats.spent, plain(S.stats.won)], [1, 0.25, { 3: 0, 4: 0, 5: 0, 6: 0, 7: 1 }]);
    const again = INS.openPacks(S, starter, 1, scripted(rollFor(starter.odds, 7), 0));
    assert.equal(again.cards[0], INS.NAMES[7][1], 'a card is held by one player: the same roll gives the next name');
  });

  test('ten packs cost ten times the price and give ten different cards', () => {
    const S = INS.fresh(seeded(2));
    const res = INS.openPacks(S, pack('starter'), 10, seeded(8));
    assert.equal(res.cards.length, 10);
    assert.equal(new Set(res.cards).size, 10);
    assert.equal(itl(S), 17.5);
    assert.deepEqual(plain(S.inv), plain(res.cards));
    assert.equal(S.stats.spins, 10);
  });

  test('an Elite pack never gives a name longer than 6 characters', () => {
    const S = INS.fresh(seeded(2)); fund(S, 1000);
    const res = INS.openPacks(S, pack('elite'), 100, seeded(3));
    assert.equal(res.cards.length, 100);
    for (const n of res.cards) assert.ok(n.length <= 6, n);
  });

  test('packs the player cannot pay for are refused and nothing changes', () => {
    const S = INS.fresh(seeded(2)), before = snapshot(S);
    assert.throws(() => INS.openPacks(S, pack('elite'), 10, scripted()), /not enough ITL/);
    assert.equal(snapshot(S), before);
  });
});

describe('names run out', () => {
  /* Changed with the pool: a length cannot run out of 132,000 names in a test, so the game runs on the small test pool (INS.usePool,
     INS.smallPool: 3, 5, 20, 20 and 100 names of the table) with the tiers named here emptied. The rules asserted are the same. */
  const empty = (S, ...tiers) => { emptyTiers(INS, S, ...tiers); };

  /* Rule changed in wave 2 (research note 2.7): an empty length passes on its VALUE to the next length that
     has names, not its chance to the tier below, so the pack keeps its payout. The three tests below used
     to describe the old roll-down of the chance. The full rule is covered in itlg.test.mjs. */
  test('a length with no names left passes its value, not its chance, to the next length', () => {
    const S = INS.fresh(seeded(1)), starter = pack('starter');
    assert.deepEqual(plain(INS.liveOdds(S, starter)), plain(starter.odds), 'while every tier has names the odds are the configured ones');
    empty(S, 4);
    const live = INS.liveOdds(S, starter), moved = starter.odds[4] * (50 - 0.1) / (2 - 0.1);
    assert.equal(live[4], 0);
    near(live[5], starter.odds[5] + moved, 1e-15);
    near(live[7], starter.odds[7] + starter.odds[4] - moved, 1e-15);
    assert.deepEqual([live[3], live[6]], [starter.odds[3], starter.odds[6]]);
    near(INS.TIERS.reduce((sum, t) => sum + live[t], 0), 1, 1e-12);
    near(payoutOf({ ...starter, odds: live }), 0.824, 1e-12);
  });

  test('the value skips every empty length on its way', () => {
    const S = INS.fresh(seeded(1)), starter = pack('starter');
    empty(S, 3, 4, 5);
    const live = INS.liveOdds(S, starter);
    assert.deepEqual([live[3], live[4], live[5]], [0, 0, 0]);
    assert.ok(live[6] > starter.odds[6] && live[7] < starter.odds[7]);
    near(payoutOf({ ...starter, odds: live }), 0.824, 1e-12);
  });

  test('it never moves below the guarantee of the pack: an Elite pack that cannot keep its value is sold out', () => {
    const S = INS.fresh(seeded(1)), elite = pack('elite');
    empty(S, 3);
    const live = INS.liveOdds(S, elite);
    assert.deepEqual([live[3], live[7]], [0, 0]);
    near(payoutOf({ ...elite, odds: live }), payoutOf(elite), 1e-12);
    empty(S, 4, 5);
    assert.equal(INS.liveOdds(S, elite), null);
  });

  test('the configured odds of the pack are left untouched', () => {
    const S = INS.fresh(seeded(1)), starter = pack('starter'), configured = snapshot(starter.odds);
    empty(S, 3);
    INS.liveOdds(S, starter);
    assert.equal(snapshot(starter.odds), configured);
  });
});

describe('no daily limit', () => {
  test('3- and 4-char names keep dropping from packs, one after another', () => {
    const S = INS.fresh(seeded(3)), elite = pack('elite');
    fund(S, 1000);
    const before = plain(INS.liveOdds(S, elite)), rolls = [];
    for (let i = 0; i < 6; i++) rolls.push(rollFor(elite.odds, 3), 0);       // the old limit was 2 a day
    for (let i = 0; i < 25; i++) rolls.push(rollFor(elite.odds, 4), 0);      // the old limit was 10 a day
    const rng = scripted(...rolls), got = [];
    for (let i = 0; i < 31; i++) got.push(...INS.openPacks(S, elite, 1, rng).cards);
    assert.equal(got.filter(n => n.length === 3).length, 6);
    assert.equal(got.filter(n => n.length === 4).length, 25);
    assert.deepEqual(plain(INS.liveOdds(S, elite)), before, 'the odds are unchanged as long as names are left');
  });

  test('upgrades into 3- and 4-char names are not limited either', () => {
    const S = INS.fresh(seeded(3));
    for (let i = 0; i < 4; i++) assert.equal(INS.upgrade(S, 3, give(INS, S, 4, 1), always(0)).card.length, 3);
    for (let i = 0; i < 12; i++) assert.equal(INS.upgrade(S, 4, give(INS, S, 5, 5), always(0)).card.length, 4);
    assert.deepEqual([S.inv.filter(n => n.length === 3).length, S.inv.filter(n => n.length === 4).length], [4, 12]);
  });

  test('the state and the API carry no daily counter', () => {
    const S = INS.fresh(seeded(3));
    INS.openPacks(S, pack('starter'), 10, seeded(1));
    assert.equal('daily' in S, false);
    for (const gone of ['CAP', 'capLeft', 'capped', 'capUse', 'capState', 'dailyUsed', 'resetDaily'])
      assert.equal(gone in INS, false, `${gone} should be gone`);
  });
});

describe('selling back to INS', () => {
  /* Changed with the pool: a sold name does not queue at the end of a vault, it is free again at once. A pool of just those names shows it. */
  test('pays 90% of the INS price and sends the name back to INS, free to be drawn again', () => {
    const S = INS.fresh(seeded(6)), [seven] = give(INS, S, 7), [five] = give(INS, S, 5);
    INS.usePool(S, { ...INS.smallPool(), 7: [seven], 5: [five] });
    assert.deepEqual([INS.hasNames(S, 7), INS.hasNames(S, 5)], [false, false], 'both are held');
    assert.equal(INS.sellCards(S, [seven]), 0.09);
    assert.equal(itl(S), 20.09);
    assert.equal(INS.sellCards(S, [five]), 1.8);
    assert.equal(itl(S), 21.89);
    assert.deepEqual(plain(S.inv), []);
    assert.equal(S.stats.sold, 1.89);
    assert.deepEqual([INS.drawName(S, 7, always(0)), INS.drawName(S, 5, always(0))], [seven, five]);
  });

  test('several cards are sold in one go, and a sold card leaves the squad', () => {
    const S = INS.fresh(seeded(6)), cards = give(INS, S, 7, 10);
    S.squad = cards.slice(0, 5);
    assert.equal(INS.sellCards(S, cards.slice(3)), 0.63);
    assert.deepEqual(plain(S.squad), cards.slice(0, 3));
    assert.equal(S.inv.length, 3);
    assert.equal(itl(S), 20.63);
  });

  test('a card the player does not own, or one listed twice, is refused and nothing changes', () => {
    const S = INS.fresh(seeded(6)), [mine] = give(INS, S, 7), before = snapshot(S);
    assert.throws(() => INS.sellCards(S, [mine, INS.drawName(S, 7, always(0))]), /it is not in the inventory/);       // the second is a name nobody holds
    assert.throws(() => INS.sellCards(S, [mine, mine]), /listed twice/);
    assert.equal(snapshot(S), before);
  });
});

describe('simulation', () => {
  test('counts, revenue and buy-back add up', () => {
    const elite = pack('elite'), r = INS.simulate(elite, 4000, seeded(2));
    assert.equal(INS.TIERS.reduce((sum, t) => sum + r.counts[t], 0), 4000);
    assert.equal(r.counts[7], 0);
    near(r.paid, 20000, 1e-6);
    near(r.back, INS.TIERS.reduce((sum, t) => sum + r.counts[t] * SELL_BACK[t], 0), 1e-6);
    near(r.payout, r.back / r.paid, 1e-12);
  });

  test('over many packs the payout settles on the 82.4% target', () => {
    const r = INS.simulate(pack('elite'), 400000, seeded(5));
    near(r.payout, 0.824, 0.02);
  });
});
