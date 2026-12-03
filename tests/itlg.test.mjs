// ITLG rules: staked tables, fair matching, season pools, Practice, the duel rule, and what happens when a
// name length runs out. The first block is the 20 worked examples of docs/research/itlg-mechanics.md
// (section 4). Examples 9, 10 and 11 were written for the old win-chance model (power = price × rarity,
// chance = my power ÷ both); the owner replaced that model with certain duels (shorter name wins; same length:
// higher rank wins), so those three now state what the same squads do under the new rule; when the new name score
// arrived (docs/name-score.md) the squads and the numbers of the examples were worked out again for the new ranking.
// The pool of the game is the whole score table now (about 132,000 names, no Common name among them): a length cannot run out
// in a test, so the tests of "names run out" use the small test pool (INS.usePool), and the Common cards that these tests need
// are made-up strings that the player holds (an old saved game, the test tools), not names found in the pool.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadCore, plain, seeded, scripted, always, itl, itlg, fundItlg, fund, give, own, squadGame, drawThat, practiceSeed, interleaved, emptyTiers } from './lib/core.mjs';
import { compareSameLength as scorerCompare, rankKey, isCommon } from '../tools/name-score/score.mjs';

const INS = loadCore();
const near = (actual, expected, eps = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= eps, `expected ${expected} ± ${eps}, got ${actual}`);
const snapshot = state => JSON.stringify(state);
const pack = id => INS.PACKS.find(p => p.id === id);
/* Changed with the pool: a length cannot run out of 132,000 names inside a test, so the game runs on the small test pool (INS.usePool and
   INS.smallPool: 3, 5, 20, 20 and 100 names of the table) with the tiers named here emptied. The rules asserted are the same. */
const empty = (S, ...tiers) => { emptyTiers(INS, S, ...tiers); };
const INS_PRICE = { 3: 300, 4: 50, 5: 2, 6: 0.5, 7: 0.1 }, TIERS = [3, 4, 5, 6, 7];
const payoutOf = (odds, price) => TIERS.reduce((sum, t) => sum + odds[t] * INS_PRICE[t] * 0.9, 0) / price;

/* A fair pair of five 5-char cards each: I win 66 of the 120 ways to pair them, 55%. The ten names are the 5-char names
   that rank 61st to 70th among those with a meaning, shared out so that, strongest first, they go mine, mine, theirs,
   theirs, theirs, mine, theirs, mine, theirs, mine (see interleaved() in lib/core.mjs). They are taken from the ranking
   and not written out, so the pair stays as fair as it is when the table of scores is rebuilt and the names move.
   Changed with the new name score: the old pair (token, alpha, house, water, plixa against chain, quest, yield, music,
   world) was fair in the old ranking and is lopsided in the new one, and plixa is a Common name. */
const { mine: MINE, theirs: THEIRS } = interleaved(INS, 'MMTTTMTMTM');
/** A new game with MINE as the squad and this much ITLG. */
const game = (amount = 0) => { const S = squadGame(INS, MINE); if (amount) fundItlg(S, amount); return S; };
const table = (S, id) => S.season.tables[id];
/* duels are certain: a match is won or lost by the draw of the pairs. WIN() and LOSE() are random sources whose draw does that. */
const WIN = drawThat(INS, 'w', MINE, THEIRS), LOSE = drawThat(INS, 'l', MINE, THEIRS);
const tables = S => plain(S.season.tables);

/* The owner's duel rule written out again, to check the game's version against an independent one. It does not use the
   page's own copy of the scorer: it asks score.mjs, the same scorer loaded as a module. duelP(a, b) is the chance that
   a beats b: the shorter name 1, the higher rank 1, two Common names of one length 1/2 (a coin). */
const duelP = (a, b) => (a.length !== b.length ? (a.length < b.length ? 1 : 0) : isCommon(a) && isCommon(b) ? 0.5 : scorerCompare(a, b) < 0 ? 1 : 0);
const beats = (a, b) => duelP(a, b) === 1;
const PAIRINGS = [];
(function walk(done, rest) { if (!rest.length) { PAIRINGS.push(done); return; } rest.forEach((x, i) => walk([...done, x], [...rest.slice(0, i), ...rest.slice(i + 1)])); })([], [0, 1, 2, 3, 4]);
/* In how many of the 120 pairings I win at least 3 of the 5 duels. A coin duel counts for half: every outcome of the
   coins is played out, so with Common names this need not be a whole number (it is exact: halves only). */
function pairingsWon(mine, theirs) {
  let total = 0;
  for (const p of PAIRINGS) {
    const chances = mine.map((a, i) => duelP(a, theirs[p[i]])), coins = chances.flatMap((c, i) => (c === 0.5 ? [i] : [])), sure = chances.filter(c => c === 1).length;
    let share = 0;
    for (let flips = 0; flips < 1 << coins.length; flips++) {
      let wins = sure;
      for (let k = 0; k < coins.length; k++) if ((flips >> k) & 1) wins++;
      if (wins >= 3) share += 1 / (1 << coins.length);
    }
    total += share;
  }
  return total;
}
/** The names of the game of one real length, best first: the pool's own list, which is the score table in its order (pool.test.mjs checks that
 *  against the CSV files and against score.mjs). The pool has no Common name. A copy: the page's own list is frozen and belongs to the vm realm. */
const ranked = len => [...INS.ranked(len)];
const at = (len, rank) => INS.ranked(len)[rank - 1];
/** The names with a meaning of one real length, best first (the pool holds nothing else). */
const realNames = len => ranked(len);
/** Made-up names of one length that score.mjs calls Common: the strings an old saved game or the test tools can put in a player's hands. */
function commonNames(rng, len, count, avoid = []) {
  const out = [];
  while (out.length < count) {
    const n = Array.from({ length: len }, () => 'abcdefghijklmnopqrstuvwxyz'[Math.floor(rng() * 26)]).join('');
    if (isCommon(n) && !out.includes(n) && !avoid.includes(n)) out.push(n);
  }
  return out;
}

describe('the 20 worked examples', () => {
  test('1. win at table 10: 100 ITLG → 109, trophies 0 → 20, pool 15,000 → 15,001, one staked match today', () => {
    const S = game(100), t10 = table(S, 't10');
    assert.deepEqual([itlg(S), t10.trophies, t10.pool, S.staked.today], [100, 0, 15000, 0]);
    assert.equal(INS.stakeMatch(S, 't10', THEIRS, WIN()).outcome, 'w');
    assert.deepEqual([itlg(S), t10.trophies, t10.pool, S.staked.today], [109, 20, 15001, 1]);
  });

  test('2. loss at table 50: 200 ITLG → 150, trophies 30 → 20, pool +5', () => {
    const S = game(200), t50 = table(S, 't50');
    t50.trophies = 30;
    const pool = t50.pool;
    assert.equal(INS.stakeMatch(S, 't50', THEIRS, LOSE()).outcome, 'l');
    assert.deepEqual([itlg(S), t50.trophies, t50.pool - pool], [150, 20, 5]);
  });

  test('3. loss at 0 trophies: still 0, and the result says 0, not -10', () => {
    const S = game(100);
    const r = INS.stakeMatch(S, 't10', THEIRS, LOSE());
    assert.equal(table(S, 't10').trophies, 0);
    assert.deepEqual(plain(r.trophies), { before: 0, after: 0, delta: 0, nominal: -10 });
  });

  test('4. 240 ITLG at table 250: refused with "Not enough ITLG. Try Practice or a lower table.", nothing changes', () => {
    const S = game(240), before = snapshot(S);
    assert.deepEqual(plain(INS.stakeBlock(S, 't250')), { code: 'funds', message: 'Not enough ITLG. Try Practice or a lower table.' });
    assert.throws(() => INS.stakeMatch(S, 't250', THEIRS, scripted()), /Not enough ITLG\. Try Practice or a lower table\./);
    assert.equal(snapshot(S), before);
    assert.equal(INS.stakeBlock(S, 't50'), null);
  });

  test('5. the 21st staked match of the day: refused with "Daily limit reached (20/20). Practice is unlimited."', () => {
    const S = game(1000);
    for (let i = 0; i < 20; i++) INS.stakeMatch(S, 't10', THEIRS, i % 2 ? LOSE() : WIN());
    assert.equal(S.staked.today, 20);
    const before = snapshot(S);
    assert.deepEqual(plain(INS.stakeBlock(S, 't10')), { code: 'limit', message: 'Daily limit reached (20/20). Practice is unlimited.' });
    assert.throws(() => INS.stakeMatch(S, 't10', THEIRS, scripted()), /Daily limit reached \(20\/20\)\. Practice is unlimited\./);
    assert.equal(snapshot(S), before);
    assert.ok(['w', 'l'].includes(INS.practiceMatch(S, 'easy', seeded(1)).outcome));
  });

  test('6. not verified: all three tables locked with "Verify with InterLink ID to play staked matches."; Practice still plays', () => {
    const S = game(1000);
    assert.equal(INS.setVerified(S, false), false);
    const before = snapshot(S);
    for (const id of ['t10', 't50', 't250']) {
      assert.deepEqual(plain(INS.stakeBlock(S, id)), { code: 'unverified', message: 'Verify with InterLink ID to play staked matches.' });
      assert.throws(() => INS.stakeMatch(S, id, THEIRS, scripted()), /Verify with InterLink ID to play staked matches\./);
    }
    assert.equal(snapshot(S), before);
    assert.ok(['w', 'l'].includes(INS.practiceMatch(S, 'normal', seeded(2)).outcome));
    assert.throws(() => INS.setVerified(S, 'yes'), /true or false/);
  });

  test('7. beating the Legend bot in Practice: ITLG, table trophies and pools do not move', () => {
    const S = game(100), before = { itlg: itlg(S), itl: itl(S), tables: tables(S), today: S.staked.today, ledger: S.ledger.length };
    const r = INS.practiceMatch(S, 'hard', seeded(practiceSeed(INS, S, 'hard', 'w')));
    assert.equal(r.outcome, 'w');
    assert.deepEqual({ itlg: itlg(S), itl: itl(S), tables: tables(S), today: S.staked.today, ledger: S.ledger.length }, before);
    assert.deepEqual(plain(S.practice), { trophies: 0, w: 1, l: 0 });
  });

  test('8. nothing is created or lost in a staked match: my change + the opponent\'s + the pool\'s = 0', () => {
    for (const [rng, mine, theirs] of [[WIN(), 9, -10], [LOSE(), -10, 9]]) {
      const S = game(100), pool = table(S, 't10').pool;
      const r = INS.stakeMatch(S, 't10', THEIRS, rng);
      assert.deepEqual([r.net, r.opponentNet, r.fee], [mine, theirs, 1]);
      assert.equal(r.net + r.opponentNet + r.fee, 0);
      assert.deepEqual([itlg(S) - 100, table(S, 't10').pool - pool], [mine, 1]);
    }
  });

  /* Research note: the squads of the note were a 51.55% match under the old win-chance model; with certain duels they were
     96 of 120 (80%) in the old ranking. The squads are now made from the ranking itself (interleaved() in lib/core.mjs),
     so the numbers are fixed by how the ten names interleave and not by anyone's score: strongest first, they go
     mine, mine, theirs, mine, theirs, theirs, theirs, theirs, mine, mine. */
  test('9. a squad that wins 96 of the 120 pairings (80%) is refused at a staked table: it is no longer a fair match', () => {
    const { mine, theirs } = interleaved(INS, 'MMTMTTTTMM');
    assert.equal(pairingsWon(mine, theirs), 96);
    assert.equal(INS.winChance(mine, theirs), 0.8);
    const S = squadGame(INS, mine);
    fundItlg(S, 100);
    const before = snapshot(S);
    assert.throws(() => INS.stakeMatch(S, 't10', theirs, scripted()), /not a fair match: the win chance is 80\.0%, a staked table takes 45% to 55%/);
    assert.equal(snapshot(S), before);
    /* the fair pair of these tests, MINE against THEIRS, is 66 of 120: 55% */
    assert.deepEqual([pairingsWon(MINE, THEIRS), INS.winChance(MINE, THEIRS)], [66, 0.55]);
    assert.ok(['w', 'l'].includes(INS.stakeMatch(game(100), 't10', THEIRS, seeded(1)).outcome));
  });

  /* Research note: 77.41% under the old model. Here: the five best 5-char names against the five after them. */
  test('10. five names that outrank five others in every duel: 120 of 120 pairings, 100%, not allowed at a staked table', () => {
    const { mine: strong, theirs: weak } = interleaved(INS, 'MMMMMTTTTT', 5, 0);
    assert.deepEqual([pairingsWon(strong, weak), INS.winChance(strong, weak), INS.winChance(weak, strong)], [120, 1, 0]);
    const S = squadGame(INS, strong);
    fundItlg(S, 100);
    const before = snapshot(S);
    assert.throws(() => INS.stakeMatch(S, 't10', weak, scripted()), /not a fair match: the win chance is 100\.0%/);
    assert.equal(snapshot(S), before);
  });

  /* Research note: 51.73% under the old model; 84 of 120 (70%) with certain duels and the old ranking. Here: a squad of
     4, 5, 5, 6 and 7 chars from the middle of the rankings against one of the same lengths that ranks one place higher in
     each length. */
  test('11. a mixed squad (4, 5, 5, 6, 7 chars) against a rival of the same lengths that ranks one place higher in each: not a fair match; a fair opponent has exactly the same real lengths', () => {
    const middle = [at(4, 100), at(5, 100), at(5, 150), at(6, 100), at(7, 100)], rival = [at(4, 99), at(5, 99), at(5, 149), at(6, 99), at(7, 99)];
    near(INS.winChance(middle, rival) * 120, pairingsWon(middle, rival), 1e-9);
    assert.ok(INS.winChance(middle, rival) < 0.45, `${INS.winChance(middle, rival)}`);
    /* a squad of the same lengths from the middle of the rankings, where there are names above and below to seat */
    const S = squadGame(INS, middle);
    fundItlg(S, 100);
    for (let seed = 1; seed <= 25; seed++) {
      const found = INS.fairOpponent(S, seeded(seed));
      assert.deepEqual(plain(found.squad).map(n => n.length).sort(), [4, 5, 5, 6, 7], `seed ${seed}: ${found.squad}`);
    }
    const before = snapshot(S), fair = plain(INS.fairOpponent(S, seeded(1)).squad);
    assert.throws(() => INS.stakeMatch(S, 't10', [...fair.filter(n => n.length !== 4), at(5, 200)], scripted()), /same name lengths/);
    assert.throws(() => INS.stakeMatch(S, 't10', [...fair.filter(n => n.length !== 7), at(8, 50)], scripted()), /same name lengths/, '7 and 8 chars are different lengths, though both are 7+');
    assert.equal(snapshot(S), before);
  });

  test('12. 10,000 matches of five duels: every one is a win or a loss, never a draw', () => {
    const rng = seeded(12), seen = { w: 0, l: 0 };
    for (let i = 0; i < 10000; i++) {
      const m = INS.playMatch(INS.matchPairs(MINE, THEIRS, { mine: 'random', theirs: 'random' }, rng), scripted());
      assert.equal(m.my + m.op, 5);
      seen[m.outcome]++;
    }
    assert.deepEqual(Object.keys(seen), ['w', 'l']);
    assert.equal(seen.w + seen.l, 10000);
    assert.ok(seen.w > 5350 && seen.w < 5650, `${seen.w} wins in 10,000 draws of a 55% match`);
    assert.deepEqual(Object.keys(plain(INS.ITLG.trophies)), ['w', 'l']);
    assert.throws(() => INS.playMatch(INS.matchPairs(MINE, THEIRS).slice(0, 4), rng), /odd number of duels/);
  });

  test('13. a reload right after the stake is confirmed: balance, trophies and pool are already final, nothing is rolled again', () => {
    const storage = { items: {}, getItem(k) { return Object.hasOwn(this.items, k) ? this.items[k] : null; }, setItem(k, v) { this.items[k] = String(v); } };
    const S = game(100);
    const r = INS.stakeMatch(S, 't10', THEIRS, seeded(13));
    INS.saveGame(storage, S);
    const back = INS.loadGame(storage, scripted()).state;
    assert.equal(snapshot(back), snapshot(S));
    assert.deepEqual([itlg(back), table(back, 't10').trophies, table(back, 't10').pool, back.staked.today], [100 + r.net, r.trophies.after, 15001, 1]);
    assert.equal(r.duels.length, 5);
  });

  test('14. a new day: table 10 pool +3,000, its rivals\' trophies +30,000, staked matches today back to 0', () => {
    const S = game(100);
    INS.stakeMatch(S, 't10', THEIRS, WIN());
    const before = tables(S);
    assert.equal(INS.advanceDay(S), null);
    assert.deepEqual([S.season.day, S.staked.today], [2, 0]);
    assert.deepEqual([table(S, 't10').pool - before.t10.pool, table(S, 't10').rivalTrophies - before.t10.rivalTrophies], [3000, 30000]);
    assert.deepEqual([table(S, 't50').pool - before.t50.pool, table(S, 't50').rivalTrophies - before.t50.rivalTrophies], [7500, 15000]);
    assert.deepEqual([table(S, 't250').pool - before.t250.pool, table(S, 't250').rivalTrophies - before.t250.rivalTrophies], [12500, 5000]);
    assert.equal(table(S, 't10').trophies, 20, 'my trophies stay');
  });

  test('15. season end at table 10: pool 99,280, my trophies 1,400, rivals 840,000 → I receive 165.19 ITLG, then my trophies are 0', () => {
    const S = game();
    Object.assign(table(S, 't10'), { pool: 99280, trophies: 1400, rivalTrophies: 840000 });
    const end = INS.endSeason(S), t10 = table(S, 't10');             // a new season is a new set of tables
    assert.equal(end.payouts.t10, 165.19);
    assert.equal(itlg(S), 165.19);
    assert.deepEqual(plain(S.ledger.at(-1)), { token: 'ITLG', amount: 165.19, reason: 'pool-reward', note: 'season 1 t10' });
    assert.deepEqual([t10.trophies, t10.rivalTrophies, S.season.n, S.season.day], [0, 0, 2, 1]);
    assert.ok(t10.pool >= 15000 && t10.pool < 15000.02, `new pool ${t10.pool}: the next seed plus the rounding remainder`);
  });

  test('16. season end with 0 trophies: I receive 0. A table nobody scored at: its whole pool moves to the next season', () => {
    const S = game();
    Object.assign(table(S, 't10'), { pool: 99280, trophies: 0, rivalTrophies: 840000 });
    Object.assign(table(S, 't50'), { pool: 12345.67, trophies: 0, rivalTrophies: 0 });
    const ledger = S.ledger.length, end = INS.endSeason(S);
    assert.deepEqual(plain(end.payouts), { t10: 0, t50: 0, t250: 0 });
    assert.deepEqual([itlg(S), S.ledger.length], [0, ledger]);
    assert.equal(table(S, 't50').pool, 21345.67);
    assert.equal(table(S, 't10').pool, 15000);
  });

  test('17. selling a 5-char card to INS: +1.8 ITL and no ITLG. Opening packs never takes ITLG', () => {
    const S = game(100);
    assert.equal(INS.sellCards(S, [MINE[0]]), 1.8);                   // a 5-char name: 90% of 2 ITL
    assert.deepEqual([itl(S), itlg(S)], [21.8, 100]);
    INS.openPacks(S, pack('starter'), 10, seeded(17));
    INS.openPacks(S, pack('elite'), 3, seeded(18));
    assert.deepEqual([itl(S), itlg(S)], [4.3, 100]);
    assert.deepEqual(plain(S.ledger).filter(e => e.token === 'ITLG'), [{ token: 'ITLG', amount: 100, reason: 'topup' }]);
  });

  test('18. no 3-char names left, Starter pack: 4 chars 0.001377, 7+ chars 0.912644, payout still 0.824', () => {
    const S = INS.fresh(seeded(1));
    empty(S, 3);
    const o = INS.liveOdds(S, pack('starter'));
    assert.equal(o[3], 0);
    near(o[4], 0.001377, 5e-7);
    near(o[7], 0.912644, 5e-7);
    near(payoutOf(o, 0.25), 0.824, 1e-12);
  });

  test('19. no 3- and 4-char names left, Pro pack: 5 chars 0.337612, 6 chars 0.435234, 7+ chars 0.227155, payout still 0.824', () => {
    const S = INS.fresh(seeded(1));
    empty(S, 3, 4);
    const o = INS.liveOdds(S, pack('pro'));
    assert.deepEqual([o[3], o[4]], [0, 0]);
    near(o[5], 0.337612, 5e-7);
    near(o[6], 0.435234, 5e-7);
    near(o[7], 0.227155, 5e-7);
    near(payoutOf(o, 1), 0.824, 1e-12);
  });

  test('20. Elite pack: no 3-char names → 4 chars 0.065253, 6 chars 0.369747; no 4-char names → sold out', () => {
    const S = INS.fresh(seeded(1)), elite = pack('elite');
    empty(S, 3);
    const o = INS.liveOdds(S, elite);
    near(o[4], 0.065253, 5e-7);
    near(o[6], 0.369747, 5e-7);
    near(payoutOf(o, 5), payoutOf(elite.odds, 5), 1e-12);
    const S2 = INS.fresh(seeded(1));
    empty(S2, 4);
    assert.equal(INS.liveOdds(S2, elite), null);
    assert.equal(INS.packOpenable(S2, elite), false);
    assert.deepEqual(plain(INS.openPacks(S2, elite, 1, scripted())), { cards: [], opened: 0, requested: 1, charged: 0 });
  });
});

describe('a duel is certain (owner\'s rule)', () => {
  test('names of different lengths: the shorter name wins, whatever the rarity', () => {
    assert.deepEqual([INS.duelChance('abba', 'kayak'), INS.duelChance('kayak', 'abba')], [1, 0]);
    const weak3 = realNames(3).at(-1), best7 = realNames(7)[0];
    assert.deepEqual([INS.rar(weak3).score < INS.rar(best7).score, INS.duelChance(weak3, best7)], [true, 1], `${weak3} against ${best7}`);
    assert.deepEqual(plain(INS.duel('abba', 'kayak')), { a: 'abba', b: 'kayak', r: 1, by: 'length' });
    assert.deepEqual(plain(INS.duel('kayak', 'abba')), { a: 'kayak', b: 'abba', r: -1, by: 'length' });
    for (const four of ['abba', 'king', 'xqzt']) for (const five of ['alpha', 'token', 'kayak']) assert.equal(INS.duel(four, five).r, 1, `${four} against ${five}`);
  });

  test('the real length counts inside the 7+ tier too: 7 chars beats 8, 8 beats 12', () => {
    assert.deepEqual(['bitcoin', 'exchange'].map(INS.tierOf), [7, 7]);
    assert.deepEqual([INS.duelChance('bitcoin', 'exchange'), INS.duelChance('exchange', 'bitcoin')], [1, 0]);
    assert.equal(INS.duel(ranked(8).at(-1), at(12, 1)).r, 1, 'the worst 8-char name beats the best 12-char name');
  });

  /* Changed with the new name score: king and abba (scores 82 and 28, ranks 2 and 307 before) are two names of the old
     ranking. The places now come from score.mjs: the 11th and the 101st 4-char name with a meaning. */
  test('names of the same length: the higher rarity rank wins, and the result names both ranks', () => {
    const real = realNames(4), [hi, lo] = [real[10], real[100]], of = INS.NAMES[4].length;
    assert.ok(INS.rar(hi).score >= INS.rar(lo).score);
    assert.deepEqual(plain(INS.duel(hi, lo)), { a: hi, b: lo, r: 1, by: 'rank', ranks: [11, 101], of });
    assert.deepEqual(plain(INS.duel(lo, hi)), { a: lo, b: hi, r: -1, by: 'rank', ranks: [101, 11], of });
  });

  /* Changed with the new name score: this test described the stand-in ranking (equal scores split by the alphabet, army
     and mind both 41). The final ranking keeps a finer value behind the score, so two names with one score still have
     a winner, and it is not the alphabet that picks it: the pair is found in the data (neighbours in the ranking with
     the same score, the better one later in the alphabet). */
  test('equal scores are still split: the finer value behind the score decides, not the alphabet', () => {
    const real = realNames(4);
    let pair = null;
    for (let i = 1; i < real.length && !pair; i++) if (INS.rar(real[i - 1]).score === INS.rar(real[i]).score && real[i - 1] > real[i]) pair = [real[i - 1], real[i]];
    assert.ok(pair, 'two 4-char names with one score, the better one later in the alphabet');
    const [better, worse] = pair;
    assert.deepEqual([INS.duel(better, worse).r, INS.duel(worse, better).r], [1, -1], `${better} against ${worse}`);
    assert.ok(INS.compareSameLength(better, worse) > 0 && INS.compareSameLength(worse, better) < 0);
  });

  test('a duel takes no dice: the same two names always give the same winner, and no roll is asked for', () => {
    for (const [a, b] of [['king', 'abba'], ['abba', 'kayak'], ['army', 'mind'], ['bitcoin', 'exchange']]) {
      assert.equal(INS.duel(a, b, scripted()).r, INS.duel(a, b).r);
      assert.equal(INS.duel(a, b).r, -INS.duel(b, a).r);
    }
    assert.deepEqual(plain(INS.playMatch(INS.matchPairs(MINE, THEIRS, { mine: 'manual', theirs: 'manual' }), scripted())), plain(INS.playMatch(INS.matchPairs(MINE, THEIRS, { mine: 'manual', theirs: 'manual' }))));
  });

  test('coin flip: when the ranking calls two same-length names equal, the match\'s random source decides', () => {
    const tie = () => 0;                                             // what the final ranking returns for two "Common" names
    assert.equal(INS.duelChance('army', 'mind', tie), 0.5);
    assert.deepEqual(plain(INS.duel('army', 'mind', always(0.49), tie)), { a: 'army', b: 'mind', r: 1, by: 'coin' });
    assert.deepEqual(plain(INS.duel('army', 'mind', always(0.5), tie)), { a: 'army', b: 'mind', r: -1, by: 'coin' });
    assert.throws(() => INS.duel('army', 'mind', undefined, tie), /random source is required/);
    assert.deepEqual(plain(INS.duel('abba', 'kayak', scripted(), tie)), { a: 'abba', b: 'kayak', r: 1, by: 'length' }, 'different lengths never come to a coin');
  });

  test('coin flips in a match: one roll per tied duel, in order, and none for the duels that are certain', () => {
    const tie = () => 0, pairs = INS.matchPairs(MINE, THEIRS, { mine: 'manual', theirs: 'manual' });
    const rng = scripted(0.1, 0.9, 0.2, 0.8, 0.7), m = INS.playMatch(pairs, rng, tie);
    assert.deepEqual(plain(m.duels).map(d => [d.by, d.r]), [['coin', 1], ['coin', -1], ['coin', 1], ['coin', -1], ['coin', -1]]);
    assert.deepEqual([m.my, m.op, m.outcome, rng.used()], [2, 3, 'l', 5]);
    const mixed = [['abba', 'kayak'], ['army', 'mind'], ['kayak', 'abba'], ['token', 'alpha'], ['zzz', 'bitcoin']], one = scripted(0.3, 0.6);
    assert.deepEqual(plain(INS.playMatch(mixed, one, tie).duels).map(d => [d.by, d.r]), [['length', 1], ['coin', 1], ['length', -1], ['coin', -1], ['length', 1]]);
    assert.equal(one.used(), 2);
  });

  /* Changed with the new name score: the places come from score.mjs now, and a Common name has no place.
     Changed with the pool: the places and the counts are those of the score table (the counts of the 1,499-name pool, 313 four-character
     names and 198 seven-character names, are gone: they move with every rebuild, so the counts are checked as sums); a made-up string such
     as notaname is a Common card, not an error; a name that has a meaning but is not sold (2 characters) is still refused. */
  test('a card\'s rank is its place among the names of its own real length', () => {
    for (const n of [realNames(4)[0], realNames(5)[11], realNames(7)[0], realNames(8)[1]])
      assert.deepEqual(plain(INS.rankOf(n)), { rank: realNames(n.length).indexOf(n) + 1, of: ranked(n.length).length, common: false }, n);
    assert.deepEqual(plain(INS.rankOf('xqzt')), { rank: null, of: ranked(4).length, common: true });
    assert.deepEqual(plain(INS.rankOf('notaname')), { rank: null, of: ranked(8).length, common: true });
    assert.equal(Array.from({ length: 24 }, (_, i) => ranked(7 + i).length).reduce((a, b) => a + b, 0), INS.NAMES[7].length, 'the lengths 7 to 30 make up tier 7');
    for (const len of [3, 4, 5, 6, 7, 8]) {
      const real = ranked(len);
      for (const i of [1, 2, 10, 100, 1000, real.length >> 1, real.length - 1]) assert.equal(INS.duel(real[i - 1], real[i]).r, 1, `${real[i - 1]} ranks above ${real[i]}`);
    }
    assert.throws(() => INS.rankOf('kv'), /kv is not a name of the game/);
  });

  test('strongest first: shorter names, then higher ranks', () => {
    const names = ['bitcoin', 'kayak', 'zzz', 'abba', 'exchange', 'king'];
    assert.deepEqual([...names].sort(INS.byDuel), [...names].sort((a, b) => a.length - b.length || scorerCompare(a, b)), 'by length, then by the order of score.mjs');
    const S = INS.fresh(seeded(4));
    fund(S, 100);
    INS.openPacks(S, pack('pro'), 30, seeded(5));
    const best = plain(INS.bestSquad(S));
    for (const card of best) for (const other of S.inv) if (!best.includes(other)) {
      const p = INS.duelChance(card, other);
      assert.ok(p === 1 || (p === 0.5 && isCommon(card) && isCommon(other)), `${card} is in the best five, ${other} is not`);      // only two Common names tie
    }
  });

  test('a duel needs two different names', () => {
    assert.throws(() => INS.duelChance('king', 'king'), /two different names/);
    assert.throws(() => INS.duel('king', undefined), /two different names/);
  });
});

describe('two tokens, two jobs', () => {
  test('the configuration is the proposal of the research note', () => {
    assert.deepEqual(plain(INS.ITLG), {
      testTopUp: 500, feeRate: 0.05, maxStakedPerDay: 20,
      tables: [{ id: 't10', stake: 10, seedShare: 0.5, rivals: 600 }, { id: 't50', stake: 50, seedShare: 0.3, rivals: 300 }, { id: 't250', stake: 250, seedShare: 0.2, rivals: 100 }],
      trophies: { w: 20, l: -10 },
      season: { days: 28, seed: 30000 },
      fair: { min: 0.45, max: 0.55, nearest: 3 },
      sim: { matchesPerRivalPerDay: 10, trophiesPerRivalMatch: 5 },
    });
  });

  test('ITL moves only for packs and sell-backs, ITLG only at the staked tables: a whole session never mixes them', () => {
    const S = game(1000);
    fund(S, 500);
    const reasons = token => [...new Set(plain(S.ledger).filter(e => e.token === token).map(e => e.reason))].sort();
    for (let i = 0; i < 6; i++) INS.stakeMatch(S, ['t10', 't50', 't250'][i % 3], THEIRS, i % 2 ? LOSE() : WIN());
    assert.equal(itl(S), 520, 'six staked matches did not touch ITL');
    const itlgNow = itlg(S), rng = seeded(4);
    const got = INS.openPacks(S, pack('pro'), 10, rng).cards;
    INS.sellCards(S, got.slice(0, 4));
    INS.practiceMatch(S, 'normal', rng);
    assert.equal(itlg(S), itlgNow, 'packs, sell-backs and Practice did not touch ITLG');
    assert.deepEqual(reasons('ITLG'), ['stake', 'stake-win', 'topup']);
    assert.deepEqual(reasons('ITL'), ['pack', 'sell', 'start', 'topup']);
  });

  test('there is no way from one token to the other: no reason both takes one and gives the other', () => {
    const rules = plain(INS.TX);
    for (const [reason, rule] of Object.entries(rules)) {
      if (rule.token === null) assert.equal(rule.sign, 1, `${reason} can move either token, so it may only ever add`);
      else assert.ok(['ITL', 'ITLG'].includes(rule.token), reason);
    }
    assert.deepEqual(Object.entries(rules).filter(([, r]) => r.token === 'ITLG').map(([k]) => k).sort(), ['pool-fee', 'pool-reward', 'stake', 'stake-win']);
    for (const name of Object.keys(INS)) assert.equal(/convert|swap|exchange/i.test(name), false, `${name} looks like a conversion`);
  });
});

describe('staked match', () => {
  test('the winner takes the pot minus the 5% fee: 19 at table 10, 95 at table 50, 475 at table 250', () => {
    for (const [id, stake, take, fee] of [['t10', 10, 19, 1], ['t50', 50, 95, 5], ['t250', 250, 475, 25]]) {
      const S = game(1000), pool = table(S, id).pool;
      const r = INS.stakeMatch(S, id, THEIRS, WIN());
      assert.deepEqual([r.table, r.stake, r.pot, r.fee, r.payout, r.net], [id, stake, stake * 2, fee, take, take - stake]);
      assert.deepEqual([itlg(S), table(S, id).pool - pool], [1000 + take - stake, fee]);
      const L = game(1000);
      const l = INS.stakeMatch(L, id, THEIRS, LOSE());
      assert.deepEqual([l.payout, l.net, l.fee, itlg(L)], [0, -stake, fee, 1000 - stake]);
    }
  });

  test('the ledger shows the stake going out and, on a win, the take coming in', () => {
    const S = game(100);
    INS.stakeMatch(S, 't10', THEIRS, WIN());
    assert.deepEqual(plain(S.ledger.slice(-2)), [{ token: 'ITLG', amount: -10, reason: 'stake', note: 't10' }, { token: 'ITLG', amount: 19, reason: 'stake-win', note: 't10' }]);
    INS.stakeMatch(S, 't10', THEIRS, LOSE());
    assert.deepEqual(plain(S.ledger.at(-1)), { token: 'ITLG', amount: -10, reason: 'stake', note: 't10' });
    assert.equal(INS.auditWallet(S), true);
  });

  test('trophies: +20 for a win, -10 for a loss, never below 0, and each table keeps its own', () => {
    const S = game(5000);
    const steps = [[WIN, 20, 20], [LOSE, -10, 10], [LOSE, -10, 0], [LOSE, 0, 0], [WIN, 20, 20]];
    for (const [rng, delta, after] of steps) {
      const r = INS.stakeMatch(S, 't50', THEIRS, rng());
      assert.deepEqual([r.trophies.delta, r.trophies.after, table(S, 't50').trophies], [delta, after, after]);
    }
    assert.deepEqual([table(S, 't10').trophies, table(S, 't250').trophies], [0, 0]);
    assert.deepEqual([table(S, 't50').w, table(S, 't50').l], [2, 3]);
    INS.stakeMatch(S, 't250', THEIRS, WIN());
    assert.equal(INS.seasonTrophies(S), 40);
  });

  test('the match is decided by the draw alone: the pairs are drawn at random on both sides once the stake is locked', () => {
    const orders = new Set(), outcomes = { w: 0, l: 0 };
    for (let seed = 1; seed <= 200; seed++) {
      const r = INS.stakeMatch(game(100), 't10', THEIRS, seeded(seed)), duels = plain(r.duels);
      assert.deepEqual(duels.map(d => d.a).sort(), [...MINE].sort());
      assert.deepEqual(duels.map(d => d.b).sort(), [...THEIRS].sort());
      for (const d of duels) assert.equal(d.r > 0, beats(d.a, d.b), `${d.a} against ${d.b}`);
      assert.equal(r.outcome, duels.filter(d => d.r > 0).length >= 3 ? 'w' : 'l');
      orders.add(duels.map(d => d.a + '-' + d.b).join());
      outcomes[r.outcome]++;
    }
    assert.ok(orders.size > 80, `200 matches gave only ${orders.size} different pairings`);
    assert.ok(outcomes.w > 90 && outcomes.w < 130, `${outcomes.w} wins in 200 draws of a 55% match`);
  });

  test('the result carries everything the result screen shows', () => {
    const S = game(100), r = INS.stakeMatch(S, 't10', THEIRS, WIN());
    assert.deepEqual(Object.keys(r).sort(), ['chance', 'duels', 'fee', 'my', 'net', 'op', 'opponentNet', 'outcome', 'payout', 'pool', 'pot', 'share', 'stake', 'table', 'trophies']);
    assert.deepEqual([r.my + r.op, r.my >= 3, r.pool, r.share, r.chance], [5, true, 15001, 15001, 0.55]);
  });

  test('it takes a squad of five, a known table and a real opponent', () => {
    const S = game(100), before = snapshot(S);
    assert.throws(() => INS.stakeMatch(S, 't20', THEIRS, scripted()), /unknown table "t20"/);
    assert.throws(() => INS.stakeMatch(S, 't10', THEIRS.slice(0, 4), scripted()), /an opponent is 5 different cards/);
    assert.throws(() => INS.stakeMatch(S, 't10', [...THEIRS.slice(0, 4), MINE[0]], scripted()), new RegExp(`${MINE[0]}\\.itl belongs to the player`));
    assert.throws(() => INS.stakeMatch(S, 't10', [...THEIRS.slice(0, 4), 'nosuchname'], scripted()), /nosuchname is not a name of the game/);
    S.squad = MINE.slice(0, 4);
    assert.deepEqual(plain(INS.stakeBlock(S, 't10')), { code: 'squad', message: 'Pick 5 cards to play.' });
    assert.throws(() => INS.stakeMatch(S, 't10', THEIRS, scripted()), /Pick 5 cards to play\./);
    S.squad = [...MINE];
    assert.equal(snapshot(S), before);
  });

  test('the daily limit counts staked matches only, and a new day clears it', () => {
    const S = game(1000);
    for (let i = 0; i < 30; i++) INS.practiceMatch(S, 'easy', seeded(i + 1));
    assert.equal(S.staked.today, 0);
    for (let i = 0; i < 20; i++) INS.stakeMatch(S, 't10', THEIRS, seeded(i + 1));
    assert.equal(INS.stakeBlock(S, 't10').code, 'limit');
    INS.advanceDay(S);
    assert.equal(INS.stakeBlock(S, 't10'), null);
    assert.equal(INS.stakeMatch(S, 't10', THEIRS, WIN()).outcome, 'w');
  });
});

describe('fair matching', () => {
  test('win chance is the share of the 120 ways to pair the squads in which I win at least 3 duels', () => {
    assert.deepEqual([INS.winChance(MINE, THEIRS), pairingsWon(MINE, THEIRS)], [0.55, 66]);
    for (let seed = 1; seed <= 40; seed++) {
      const S = INS.fresh(seeded(seed)), rng = seeded(seed + 50);
      fund(S, 300);
      const a = plain(INS.openPacks(S, INS.PACKS[seed % 3], 5, rng).cards), b = plain(INS.openPacks(S, INS.PACKS[(seed + 1) % 3], 5, rng).cards);
      near(INS.winChance(a, b) * 120, pairingsWon(a, b), 1e-9);          // not always a whole number: two Common names of one length are a coin
      near(INS.winChance(a, b) + INS.winChance(b, a), 1, 1e-12);
    }
    assert.throws(() => INS.winChance(MINE, THEIRS.slice(1)), /5 cards on each side/);
    assert.throws(() => INS.winChance(MINE, [...MINE]), /two different names/);
  });

  test('a coin-flip duel counts for a half: five tied duels are an even match', () => {
    near(INS.winChance(MINE, THEIRS, () => 0), 0.5, 1e-12);
    const half = [at(4, 100), at(5, 100), at(5, 101), at(6, 100), at(7, 100)], other = [at(4, 101), at(5, 102), at(5, 103), at(6, 101), at(7, 101)];
    assert.ok(INS.winChance(half, other, () => 0) > 0 && INS.winChance(half, other, () => 0) < 1);
  });

  test('the opponent has the same real name lengths, none of the player\'s cards, five different names, and a match inside 45–55%', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const S = game(), found = INS.fairOpponent(S, seeded(seed)), squad = plain(found.squad);
      assert.deepEqual(squad.map(n => n.length).sort(), MINE.map(n => n.length).sort());
      assert.equal(new Set(squad).size, 5);
      for (const n of squad) assert.equal(S.inv.includes(n), false, `seed ${seed}: ${n} belongs to the player`);
      assert.equal(found.chance, INS.winChance(MINE, squad));
      assert.ok(found.chance >= 0.45 && found.chance <= 0.55, `seed ${seed}: ${found.chance}`);
      assert.ok(['w', 'l'].includes(INS.stakeMatch(game(100), 't10', squad, seeded(seed)).outcome), 'and the table accepts it');
    }
  });

  test('with certain duels a fair match is 54 or 66 winning pairings of 120, 45% or 55%, never 50%: both turn up', () => {
    const middle = [100, 120, 140, 160, 180].map(rank => at(5, rank)), seen = {};
    for (let seed = 1; seed <= 80; seed++) {
      const found = INS.fairOpponent(squadGame(INS, middle), seeded(seed)), won = pairingsWon(middle, plain(found.squad));
      seen[won] = (seen[won] || 0) + 1;
    }
    assert.deepEqual(Object.keys(seen).sort(), ['54', '66']);
    assert.ok(seen[54] > 20 && seen[66] > 20, JSON.stringify(seen));
  });

  test('the bot is built from the names ranked right around mine', () => {
    const middle = [100, 120, 140, 160, 180].map(rank => at(5, rank));
    for (let seed = 1; seed <= 40; seed++) {
      for (const n of plain(INS.fairOpponent(squadGame(INS, middle), seeded(seed)).squad)) {
        const gap = Math.min(...middle.map(m => Math.abs(INS.rankOf(m).rank - INS.rankOf(n).rank)));
        assert.ok(gap <= 5, `seed ${seed}: ${n} is ${gap} places from the nearest of my cards`);
      }
    }
  });

  test('it takes one roll to draw the seating and one per name', () => {
    const rng = scripted(0.3, 0.1, 0.5, 0.9, 0.2, 0.7);
    assert.ok(INS.fairOpponent(game(), rng));
    assert.equal(rng.used(), 6);
  });

  test('squads the packs deal find an opponent almost every time', () => {
    let found = 0, total = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const S = INS.fresh(seeded(seed));
      fund(S, 200);
      INS.openPacks(S, INS.PACKS[seed % 3], 10, seeded(seed + 100));
      S.squad = seed % 2 ? INS.bestSquad(S) : S.inv.slice(0, 5);
      const opponent = INS.fairOpponent(S, seeded(seed + 200));
      total++;
      if (!opponent) { assert.equal(new Set(plain(S.squad).map(n => n.length)).size, 5, `seed ${seed}: ${S.squad} found no opponent although two of its cards share a length`); continue; }
      found++;
      assert.deepEqual(plain(opponent.squad).map(n => n.length).sort(), plain(S.squad).map(n => n.length).sort());
      const won = pairingsWon(plain(S.squad), plain(opponent.squad));
      assert.ok(won >= 54 && won <= 66, `${won} of 120 pairings`);      // 45% to 55%; the winning counts are 54 and 66, or 60 when Common names flip coins
    }
    assert.ok(found >= 54, `${found} of ${total} squads found a fair opponent`);
  });

  test('a squad of five different lengths has no fair opponent at all: no way to seat one gives 45–55%', () => {
    for (const squad of [['win', 'king', 'token', 'dragon', 'bitcoin'], [at(4, 150), at(5, 150), at(6, 150), at(7, 100), at(8, 60)], [at(7, 90), at(8, 50), at(9, 20), at(10, 10), at(11, 5)]])
      assert.equal(INS.fairOpponent(squadGame(INS, squad), scripted()), null, String(squad));
  });

  /* Changed with the new name score: the five best 3-char names were key, pro, sky, web, win. */
  test('the five best names of a length cannot be matched fairly either: nothing is left to rank between them', () => {
    const top = ranked(3).slice(0, 5);
    assert.deepEqual(top, realNames(3).slice(0, 5), 'the five best 3-char names, by the order of score.mjs');
    assert.equal(INS.fairOpponent(squadGame(INS, top), scripted()), null);
  });

  /* New with the new name score: Common names are the one place where the order is not strict. Two Common names of a
     length are equal and their duel is a coin, so a Common card of mine against a Common card of the bot's counts for
     half a win. The helpers below build squads that hold Common names and check the answer against the oracle above.
     Changed with the pool: the pool holds no Common name, so these are made-up strings that the player holds (commonNames), the bot can
     never hold one, and a Common card of mine loses to every name of its length that the bot holds. */
  const pick = (rng, list, count) => { const rest = [...list], out = []; while (out.length < count) out.push(rest.splice(Math.floor(rng() * rest.length), 1)[0]); return out; };
  const inBand = chance => chance >= 0.45 - 1e-9 && chance <= 0.55 + 1e-9;

  /* Changed with the pool: this test was "coin duels count for a half" with Common names found in the pool on both sides, and checked that the
     bot sometimes held a Common name and that some matches were an even 60 of 120 made of coins. Neither can happen now (no Common name in
     the pool), so it checks what stays true: a squad with 1 to 3 Common cards is matched exactly, the chance reported is the true one, and
     the bot's names all have a meaning. The coin itself is tested on pairs of Common names given by hand in scores.test.mjs. */
  test('a squad that holds Common cards is matched exactly: they lose to every name the bot holds, and the chance reported is the true one', () => {
    const rng = seeded(77), seen = { found: 0, none: 0, commonOpponents: 0, evenMatches: 0 };
    for (let g = 0; g < 120; g++) {
      const len = [4, 5, 6][Math.floor(rng() * 3)], held = commonNames(rng, len, 1 + Math.floor(rng() * 3));
      const mine = [...held, ...pick(rng, ranked(len), 5 - held.length)];
      const S = squadGame(INS, mine, g + 1), found = INS.fairOpponent(S, seeded(g + 500));
      if (!found) { seen.none++; continue; }
      seen.found++;
      const squad = plain(found.squad);
      assert.deepEqual(squad.map(n => n.length).sort(), mine.map(n => n.length).sort());
      assert.equal(new Set(squad).size, 5);
      for (const n of squad) assert.equal(S.inv.includes(n), false, `${n} belongs to the player`);
      near(found.chance * 120, pairingsWon(mine, squad), 1e-9);               // the oracle plays out every coin
      assert.ok(inBand(found.chance), `${mine} against ${squad}: ${found.chance}`);
      assert.equal(found.chance, INS.winChance(mine, squad));
      if (squad.some(isCommon)) seen.commonOpponents++;
      if (found.chance === 0.5) seen.evenMatches++;                             // 60 of 120: only coins make this one
      for (const c of held) for (const n of squad) assert.equal(INS.duelChance(c, n), 0, `Common ${c} against ${n}`);
      const T = squadGame(INS, mine, g + 1);
      fundItlg(T, 100);
      assert.ok(['w', 'l'].includes(INS.stakeMatch(T, 't10', squad, seeded(g)).outcome), 'and the table accepts it');
    }
    assert.ok(seen.found > 60 && seen.commonOpponents === 0 && seen.evenMatches === 0, JSON.stringify(seen));
  });

  /* Changed with the pool: the free names are the eight names of each length that the test pool offers (INS.usePool), not "everything of the
     length but eight names is held by the player" (that was 300 held names, and would now be 28,000), and there is no free Common name: the
     pool holds none. My Common cards (made-up strings) still appear, in about half of the squads. */
  test('it finds an opponent exactly when one exists: brute force over every squad of a small set of free names, Common cards of mine included', () => {
    const rng = seeded(31337);
    function* combos(list, k, start = 0, acc = []) { if (acc.length === k) { yield acc; return; } for (let i = start; i < list.length; i++) yield* combos(list, k, i + 1, [...acc, list[i]]); }
    let cases = 0, exist = 0, withCommon = 0;
    for (let g = 0; g < 200; g++) {
      const a = 4 + Math.floor(rng() * 2);
      const groups = rng() < 0.5 ? [[a, 5]] : [[a, 2 + Math.floor(rng() * 3)], [a + 1, 0]];
      if (groups.length === 2) groups[1][1] = 5 - groups[0][1];
      const mine = [], free = {};
      for (const [len, k] of groups) {
        const nCommon = rng() < 0.6 ? Math.min(k, 1 + Math.floor(rng() * 2)) : 0, commons = commonNames(rng, len, nCommon);
        const reals = pick(rng, ranked(len), k - commons.length);
        mine.push(...commons, ...reals);
        free[len] = pick(rng, ranked(len).filter(n => !reals.includes(n)), 8);      // the eight names the bot can pick from in this length
      }
      if (mine.some(isCommon)) withCommon++;
      const sets = groups.map(([len, k]) => [...combos(free[len], k)]);
      let exists = false;
      search: for (const x of sets[0]) for (const y of sets[1] || [[]]) if (inBand(pairingsWon(mine, [...x, ...y]) / 120)) { exists = true; break search; }
      const S = INS.fresh(seeded(g)), lists = Object.fromEntries(INS.TIERS.map(t => [t, []]));
      for (const len of Object.keys(free)) lists[Math.min(len, 7)].push(...free[len]);
      INS.usePool(S, lists);                                                          // the pool is exactly the free names
      S.inv.push(...mine); S.squad = [...mine];
      const found = INS.fairOpponent(S, seeded(g));
      cases++;
      if (exists) exist++;
      assert.equal(!!found, exists, `${mine}: ${exists ? 'a fair opponent exists but none was found' : 'none exists but one was returned'}`);
      if (found) assert.ok(inBand(pairingsWon(mine, plain(found.squad)) / 120));
    }
    assert.ok(cases === 200 && withCommon > 60 && exist > 20 && exist < 190, `${cases} cases, ${withCommon} with Common cards, ${exist} with a fair opponent`);
  });

  test('a squad of five cards of the game is needed', () => {
    const S = game();
    S.squad = MINE.slice(0, 3);
    assert.throws(() => INS.fairOpponent(S, scripted()), /a squad is 5 different cards/);
    /* Changed with the pool: notaname is a made-up string, a Common card like any other, so it is no longer "not a name of the game";
       kv has a meaning but INS does not sell 2-character names, and that is still refused. */
    S.squad = [...MINE.slice(0, 4), 'kv'];
    assert.throws(() => INS.fairOpponent(S, scripted()), /kv is not a name of the game/);
    S.squad = [...MINE.slice(0, 4), 'notaname'];
    assert.doesNotThrow(() => INS.fairOpponent(S, seeded(1)));
  });
});

describe('Practice', () => {
  test('it is a match against a bot of the chosen level: no stake, no fee, only the Practice record moves', () => {
    const S = game(100), before = { tables: tables(S), wallet: plain(S.wallet), ledger: S.ledger.length };
    const win = INS.practiceMatch(S, 'easy', seeded(practiceSeed(INS, S, 'easy', 'w')));
    const loss = INS.practiceMatch(S, 'hard', seeded(practiceSeed(INS, S, 'hard', 'l')));
    assert.deepEqual([win.outcome, loss.outcome], ['w', 'l']);
    assert.deepEqual({ tables: tables(S), wallet: plain(S.wallet), ledger: S.ledger.length }, before);
    assert.deepEqual(plain(S.practice), { trophies: 0, w: 1, l: 1 });
    assert.equal(INS.seasonTrophies(S), 0);
  });

  test('the bot fields none of the player\'s cards, the pairs are drawn at random and every duel follows the rule', () => {
    const S = game(), orders = new Set();
    for (let seed = 1; seed <= 30; seed++) {
      const r = INS.practiceMatch(S, 'normal', seeded(seed)), duels = plain(r.duels);
      assert.equal(duels.length, 5);
      assert.deepEqual(duels.map(d => d.a).sort(), [...MINE].sort());
      assert.deepEqual(duels.map(d => d.b).sort(), plain(r.opponent).sort());
      for (const d of duels) { assert.equal(S.inv.includes(d.b), false); assert.equal(d.r > 0, beats(d.a, d.b)); }
      orders.add(duels.map(d => d.a).join());
    }
    assert.ok(orders.size > 15, `only ${orders.size} line-ups in 30 matches`);
  });

  test('it needs five cards and a known bot; it is open without verification and without ITLG', () => {
    const S = game();
    S.verified = false;
    assert.ok(INS.practiceMatch(S, 'easy', seeded(1)));
    assert.throws(() => INS.practiceMatch(S, 'boss', seeded(1)), /unknown opponent "boss"/);
    S.squad = MINE.slice(0, 4);
    assert.throws(() => INS.practiceMatch(S, 'easy', seeded(1)), /a squad is 5 different cards/);
  });
});

describe('season', () => {
  test('a new season seeds the three pools 50 / 30 / 20 from 30,000 ITLG', () => {
    const S = INS.fresh(seeded(1));
    assert.deepEqual(plain(S.season), { n: 1, day: 1, date: null, tables: {
      t10: { pool: 15000, trophies: 0, rivalTrophies: 0, w: 0, l: 0 }, t50: { pool: 9000, trophies: 0, rivalTrophies: 0, w: 0, l: 0 }, t250: { pool: 6000, trophies: 0, rivalTrophies: 0, w: 0, l: 0 } } });
    assert.deepEqual([S.verified, plain(S.staked), plain(S.practice)], [true, { today: 0 }, { trophies: 0, w: 0, l: 0 }]);
  });

  test('"your share now" is pool × my trophies ÷ all trophies of the table, rounded down to 2 decimals', () => {
    const S = game(), t10 = table(S, 't10');
    assert.equal(INS.shareNow(S, 't10'), 0);
    Object.assign(t10, { pool: 99280, trophies: 1400, rivalTrophies: 840000 });
    assert.equal(INS.shareNow(S, 't10'), 165.19);
    Object.assign(t10, { pool: 1000, trophies: 1, rivalTrophies: 2 });
    assert.equal(INS.shareNow(S, 't10'), 333.33);
    Object.assign(t10, { pool: 1000, trophies: 20, rivalTrophies: 0 });
    assert.equal(INS.shareNow(S, 't10'), 1000);
    assert.throws(() => INS.shareNow(S, 't99'), /unknown table "t99"/);
  });

  test('ten matches a day at table 10, half of them won, for a whole season: the figures of the research table', () => {
    const S = game(1000);
    let ended = null;
    for (let day = 1; day <= 28; day++) {
      assert.equal(S.season.day, day);
      for (let i = 0; i < 10; i++) INS.stakeMatch(S, 't10', THEIRS, i % 2 ? LOSE() : WIN());
      if (day === 28) assert.deepEqual([table(S, 't10').trophies, table(S, 't10').pool, itlg(S)], [1400, 15000 + 27 * 3000 + 280, 1000 - 140]);
      ended = INS.advanceDay(S);
      if (day < 28) assert.equal(ended, null);
    }
    /* pool 99,280 and 840,000 rival trophies at the bell: 165.19 ITLG for 140 ITLG of fees paid */
    assert.deepEqual(plain(ended), { season: 1, payouts: { t10: 165.19, t50: 0, t250: 0 } });
    assert.equal(itlg(S), 1000 - 140 + 165.19);
    assert.deepEqual([S.season.n, S.season.day, S.staked.today, table(S, 't10').trophies, table(S, 't10').w, table(S, 't10').l], [2, 1, 0, 0, 0, 0]);
    assert.ok(table(S, 't10').pool >= 15000 && table(S, 't10').pool < 15000.02);
    assert.ok(table(S, 't50').pool >= 9000 && table(S, 't50').pool < 9000.02, 'nobody of mine at table 50: the rivals took that pool');
    assert.equal(INS.auditWallet(S), true);
  });

  test('the calendar drives the days: the first date is where the season stands, every later date moves it on', () => {
    const S = game(100);
    assert.deepEqual(plain(INS.syncDay(S, '2026-12-01')), { days: 0, seasons: [] });
    assert.deepEqual([S.season.date, S.season.day], ['2026-12-01', 1]);
    assert.deepEqual(plain(INS.syncDay(S, '2026-12-01')), { days: 0, seasons: [] });
    INS.stakeMatch(S, 't10', THEIRS, WIN());
    assert.deepEqual(plain(INS.syncDay(S, '2026-12-02')), { days: 1, seasons: [] });
    assert.deepEqual([S.season.date, S.season.day, S.staked.today, table(S, 't10').pool], ['2026-12-02', 2, 0, 18001]);
    assert.deepEqual(plain(INS.syncDay(S, '2026-12-05')), { days: 3, seasons: [] });
    assert.deepEqual([S.season.day, table(S, 't10').rivalTrophies], [5, 120000]);
    /* the clock set back: nothing moves, the season waits for the date to catch up */
    assert.deepEqual(plain(INS.syncDay(S, '2026-11-20')), { days: 0, seasons: [] });
    assert.deepEqual([S.season.date, S.season.day], ['2026-12-05', 5]);
    /* across the end of the season, and over a month and a year end */
    const end = INS.syncDay(S, '2027-01-03');
    assert.equal(end.days, 29);
    assert.deepEqual(plain(end.seasons).map(s => s.season), [1]);
    assert.deepEqual([S.season.n, S.season.day, S.season.date], [2, 6, '2027-01-03']);
    assert.ok(itlg(S) > 109, 'the 20 trophies of the first season were paid their share');
  });

  test('a date has to be a real calendar date', () => {
    const S = game();
    for (const bad of ['', '2026-12', '2026-13-01', '2026-00-10', '2026-12-32', '2027-02-29', '01/12/2026', undefined, 20261201])
      assert.throws(() => INS.syncDay(S, bad), /date must be YYYY-MM-DD/, String(bad));
    assert.equal(S.season.date, null);
    assert.deepEqual(plain(INS.syncDay(S, '2028-02-29')), { days: 0, seasons: [] });
    assert.equal(INS.syncDay(S, '2028-03-01').days, 1);
  });

  test('the leaderboard: simulated rivals from the strongest down, my row with rank and share', () => {
    const S = game(), t10 = table(S, 't10');
    for (let d = 0; d < 8; d++) INS.advanceDay(S);                       // day 9: rivals hold 240,000 trophies between 600 of them
    t10.trophies = 400;
    const board = plain(INS.leaderboard(S, 't10'));
    assert.equal(board.players, 601);
    assert.equal(board.top.length, 8);
    assert.deepEqual(board.top.map(r => r.rank), [1, 2, 3, 4, 5, 6, 7, 8]);
    for (let i = 1; i < board.top.length; i++) assert.ok(board.top[i - 1].trophies >= board.top[i].trophies);
    assert.ok(board.top[0].trophies > 700 && board.top[0].trophies <= 800, `top rival ${board.top[0].trophies}: about twice the average of 400`);
    for (const row of board.top) {
      assert.match(row.name, /^0x[0-9a-f]{2}…[0-9a-f]{4}$/);
      assert.equal(row.share, Math.floor(t10.pool * row.trophies / (240000 + 400) * 100) / 100);
    }
    assert.deepEqual(plain(board.me), { rank: 301, trophies: 400, share: INS.shareNow(S, 't10') });
    t10.trophies = 100000;
    assert.equal(INS.leaderboard(S, 't10').me.rank, 1);
    t10.trophies = 0;
    assert.equal(INS.leaderboard(S, 't10').me.rank, null);
  });
});

describe('when a name length runs out', () => {
  /* the rule, written out again here so the game's version is checked against an independent one */
  function expected(p, out) {
    const o = { ...p.odds }, f = p.floor;
    if (out.includes(f)) return null;
    for (const t of TIERS) {
      if (t >= f || !out.includes(t) || !(o[t] > 0)) continue;
      const u = TIERS.find(k => k > t && k < f && !out.includes(k));
      if (u === undefined) return null;
      const x = o[t] * (INS_PRICE[t] - INS_PRICE[f]) / (INS_PRICE[u] - INS_PRICE[f]);
      o[u] += x; o[f] += o[t] - x; o[t] = 0;
      if (o[f] < 0) return null;
    }
    return o;
  }
  const subsets = [[]];
  for (const t of TIERS) for (const s of [...subsets]) subsets.push([...s, t]);

  test('its value moves to the next length that still has names, so the odds still add up to 1 and the payout does not move', () => {
    let sold = 0, open = 0;
    for (const p of INS.PACKS) for (const out of subsets) {
      const S = INS.fresh(seeded(1));
      empty(S, ...out);
      const live = INS.liveOdds(S, p), want = expected(p, out);
      if (want === null) { assert.equal(live, null, `${p.id}, out ${out}`); sold++; continue; }
      open++;
      for (const t of TIERS) {
        near(live[t], want[t], 1e-12);
        assert.ok(live[t] >= 0 && live[t] <= 1, `${p.id}, out ${out}: odds of tier ${t} = ${live[t]}`);
        if (out.includes(t)) assert.equal(live[t], 0);
      }
      near(TIERS.reduce((sum, t) => sum + live[t], 0), 1, 1e-12);
      near(payoutOf(live, p.price), payoutOf(p.odds, p.price), 1e-12);
    }
    assert.ok(sold > 20 && open > 10, `${open} open, ${sold} sold out`);
  });

  test('the figures of the research table: Starter and Pro with 3 chars gone, and with 3 and 4 chars gone', () => {
    const odds = (id, ...out) => { const S = INS.fresh(seeded(1)); empty(S, ...out); return INS.liveOdds(S, pack(id)); };
    assert.equal((odds('starter', 3)[4] * 100).toFixed(3), '0.138');
    assert.equal((odds('starter', 3, 4)[5] * 100).toFixed(2), '5.34');
    assert.equal((odds('pro', 3)[4] * 100).toFixed(3), '0.871');
    assert.equal((odds('pro', 3, 4)[5] * 100).toFixed(1), '33.8');
    assert.equal((odds('elite', 3)[4] * 100).toFixed(2), '6.53');
    assert.equal(odds('elite', 3, 4), null);
  });

  test('sold out: the floor length is gone, there is no length left to take the value, or the value does not fit', () => {
    const S = INS.fresh(seeded(1));
    empty(S, 7);
    assert.deepEqual([INS.liveOdds(S, pack('starter')), INS.liveOdds(S, pack('pro'))], [null, null]);
    assert.ok(INS.liveOdds(S, pack('elite')), 'Elite never drops 7+ chars: still on sale');
    const T = INS.fresh(seeded(1));
    empty(T, 3, 4, 5, 6);
    assert.equal(INS.liveOdds(T, pack('starter')), null, 'only 7+ chars left: the pack cannot keep its value');
    const U = INS.fresh(seeded(1));
    empty(U, 4);
    assert.equal(INS.liveOdds(U, pack('elite')), null, 'the 4-char value does not fit into 5 chars');
    assert.ok(INS.liveOdds(U, pack('starter')));
  });

  /* Changed with the pool: a length ran out when its box and vault were emptied, and a sold name went back into the vault. Now a length runs
     out when the player holds every name of the test pool for it, and a sold name is free again at once; the assertions are the same. */
  test('the pack only gives lengths that are in stock, and comes back on sale when a name returns', () => {
    const S = INS.fresh(seeded(1)), starter = pack('starter');
    INS.usePool(S, { 3: [INS.NAMES[3][0]], 4: INS.NAMES[4].slice(0, 300), 5: INS.NAMES[5].slice(0, 300), 6: INS.NAMES[6].slice(0, 300), 7: INS.NAMES[7].slice(0, 300) });
    fund(S, 100);
    const [kept] = give(INS, S, 3);                                            // the only 3-char name of this pool, held now
    assert.equal(INS.hasNames(S, 3), false);
    const got = INS.openPacks(S, starter, 200, seeded(9)).cards;
    assert.equal(got.length, 200);
    assert.equal(got.some(n => n.length === 3), false);
    while (INS.hasNames(S, 7)) give(INS, S, 7);                                // every 7+ name of the pool is held: that length has run out
    assert.equal(INS.packOpenable(S, starter), false);
    INS.sellCards(S, [got.find(n => n.length >= 7)]);
    assert.equal(INS.packOpenable(S, starter), true);
    INS.sellCards(S, [kept]);
    assert.deepEqual(plain(INS.liveOdds(S, starter)), plain(starter.odds));
  });
});
