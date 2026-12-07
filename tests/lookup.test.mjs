// The Guide's search box: INS.lookup(state, text) answers "how strong is this name?" from the same rules the game plays by.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadCore, seeded, own, give, smallGame } from './lib/core.mjs';
import * as ref from '../tools/name-score/score.mjs';

const INS = loadCore();
const game = () => INS.fresh(seeded(1));
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `expected ${b} ± ${eps}, got ${a}`);
const best = len => INS.ranked(len)[0];
const worst = len => INS.ranked(len).at(-1);

describe('lookup: what is typed', () => {
  test('spaces, capitals and a trailing .itl are forgiven', () => {
    const n = best(4);
    const want = INS.lookup(game(), n);
    for (const typed of [n.toUpperCase(), `  ${n} `, `${n}.itl`, ` ${n.toUpperCase()}.ITL `]) assert.deepEqual(INS.lookup(game(), typed), want, typed);
  });
  test('empty text, other characters and a name that is too long are refused in words, not guessed', () => {
    assert.equal(INS.lookup(game(), '   ').code, 'empty');
    for (const bad of ['a b', 'zz-9', 'café', 'x.y', 'hello!']) {
      const r = INS.lookup(game(), bad);
      assert.equal(r.ok, false, bad); assert.equal(r.code, 'chars', bad); assert.ok(r.message.length > 10);
    }
    const long = INS.lookup(game(), 'a'.repeat(64));
    assert.equal(long.ok, false); assert.equal(long.code, 'long');
  });
  test('anything that is not text throws', () => {
    for (const bad of [undefined, null, 5, {}, ['abc']]) assert.throws(() => INS.lookup(game(), bad), /lookup: the name must be text/);
  });
});

describe('lookup: a name of the game', () => {
  test('the best name of a length is rank 1, beats every longer name and every other name of its length', () => {
    for (const len of [3, 4, 5, 6]) {
      const n = best(len), r = INS.lookup(game(), n);
      assert.equal(r.ok, true); assert.equal(r.sold, true); assert.equal(r.inPool, true);
      assert.equal(r.rank, 1); assert.equal(r.of, INS.ranked(len).length); assert.equal(r.tier, INS.tierOf(n));
      const longer = INS.TIERS.flatMap(t => INS.NAMES[t]).filter(x => x.length > len).length;
      assert.equal(r.beats, longer + r.of - 1, `beats of ${n}`);
      near(r.topPct, 1 / r.of);
    }
  });
  test('the worst name of a length beats only the longer names', () => {
    const n = worst(4), r = INS.lookup(game(), n);
    assert.equal(r.rank, r.of);
    assert.equal(r.beats, INS.TIERS.flatMap(t => INS.NAMES[t]).filter(x => x.length > 4).length);
  });
  test('the share of the game a name beats goes down as the name gets longer, and is 1 for the best 3-char name', () => {
    near(INS.lookup(game(), best(3)).beatsShare, 1);
    const shares = [3, 4, 5, 6, 7].map(len => INS.lookup(game(), best(len)).beatsShare);
    for (let i = 1; i < shares.length; i++) assert.ok(shares[i] < shares[i - 1], shares.join(' > '));
  });
  test('"beats" agrees with the duel itself (sampled names of the same length and of other lengths)', () => {
    const n = INS.ranked(5)[400], r = INS.lookup(game(), n);
    let wins = 0, total = 0;
    for (const t of INS.TIERS) for (const m of INS.NAMES[t]) {
      if (m === n) continue;
      total++;
      if (INS.duelChance(n, m) === 1) wins++;
    }
    assert.equal(r.beats, wins);
    assert.equal(r.pool - 1, total);
  });
  test('the rank, the grade and the score are the ones the card itself shows', () => {
    const n = INS.ranked(4)[123], r = INS.lookup(game(), n), card = INS.rankOf(n);
    assert.equal(r.rank, card.rank); assert.equal(r.of, card.of);
    assert.deepEqual(r.r, INS.rar(n));
    assert.equal(r.r.grade, ref.score(n).grade);
  });
  test('the price and the sell-back are those of the tier; a tier is a length, 7+ shares one', () => {
    const n = worst(9), r = INS.lookup(game(), n);
    assert.equal(r.tier, 7); assert.equal(INS.CFG.base[r.tier], 0.1); assert.equal(INS.bb(r.tier), 0.09);
  });
});

describe('lookup: chance in a pack', () => {
  test('one opening gives this name with the pack tier chance shared evenly by the free names of the tier', () => {
    const n = INS.ranked(5)[10], r = INS.lookup(game(), n);
    assert.ok(r.packs.length > 0);
    for (const p of r.packs) {
      const pk = INS.PACKS.find(x => x.id === p.id);
      near(p.chance, pk.odds[5] / INS.NAMES[5].length, 1e-15);
    }
  });
  test('a pack that cannot give the tier is not listed (Elite never gives 7+)', () => {
    const r = INS.lookup(game(), INS.ranked(8)[0]);
    assert.equal(r.packs.map(p => p.id).sort().join(), 'pro,starter');
  });
  test('summed over every free name of a tier the chances are the tier odds', () => {
    const t = 3, pk = INS.PACKS.find(p => p.id === 'elite'), state = game();
    const sum = INS.NAMES[t].reduce((a, n) => a + INS.lookup(state, n).packs.find(p => p.id === 'elite').chance, 0);
    near(sum, pk.odds[t], 1e-9);
  });
  test('a name the player holds is not in any pack, and the others of its tier get a little likelier', () => {
    const state = game(), [held] = give(INS, state, 5, 1), other = INS.NAMES[5].find(n => n !== held);
    const before = INS.lookup(game(), other).packs[0].chance, after = INS.lookup(state, other).packs[0].chance;
    assert.equal(INS.lookup(state, held).held, true); assert.equal(INS.lookup(state, held).packs.length, 0);
    assert.ok(after > before);
  });
  test('looking a name up changes nothing in the game', () => {
    const state = game(); give(INS, state, 4, 3);
    const before = JSON.stringify(state);
    for (const q of ['itl', 'xqzt', 'ab', 'zz-1', '']) INS.lookup(state, q);
    assert.equal(JSON.stringify(state), before);
  });
});

describe('lookup: names the game does not sell', () => {
  test('a made-up name is Common: no rank, grade D, not in packs, it still beats every longer name', () => {
    const n = ['xqzt', 'qzxw', 'zxqv'].find(x => ref.isCommon(x));
    assert.ok(n, 'a Common 4-char name to test with');
    const r = INS.lookup(game(), n);
    assert.equal(r.r.grade, 'D'); assert.equal(r.rank, null); assert.equal(r.topPct, null);
    assert.equal(r.inPool, false); assert.equal(r.packs.length, 0);
    assert.equal(r.beats, INS.TIERS.flatMap(t => INS.NAMES[t]).filter(x => x.length > 4).length);
  });
  test('a 1 or 2 character name is answered with its score and nothing else', () => {
    for (const n of ['a', 'ab', '99']) {
      const r = INS.lookup(game(), n);
      assert.equal(r.ok, true); assert.equal(r.sold, false); assert.equal(r.tier, null);
      assert.equal(r.rank, null); assert.equal(r.beats, null); assert.equal(r.packs.length, 0);
      assert.equal(r.r.score, ref.score(n).score);
    }
  });
  test('with a small test pool a name the pool lacks is "not in the pool", not an error', () => {
    const state = smallGame(INS), absent = INS.NAMES[5].find(n => !state.names[5].includes(n));
    const r = INS.lookup(state, absent);
    assert.equal(r.ok, true); assert.equal(r.inPool, false); assert.equal(r.packs.length, 0);
  });
});

describe('the rates the Guide states', () => {
  /* The Guide says a pack gives grades S, A, B and C to about 1%, 4%, 20% and 75% of the names of a length. That is a property of the table;
     it is measured here on three lengths (a full pass over the pool is the pool test's job). */
  test('S, A, B, C are about 1%, 4%, 20% and 75% of the names of a length', () => {
    for (const len of [4, 5, 6]) {
      const list = INS.ranked(len), n = { S: 0, A: 0, B: 0, C: 0 };
      for (const name of list) n[INS.rar(name).grade]++;
      const share = g => n[g] / list.length;
      assert.ok(Math.abs(share('S') - 0.01) < 0.01, `${len}: S ${share('S')}`);
      assert.ok(Math.abs(share('A') - 0.04) < 0.02, `${len}: A ${share('A')}`);
      assert.ok(Math.abs(share('B') - 0.20) < 0.04, `${len}: B ${share('B')}`);
      assert.ok(share('C') > 0.65 && share('C') < 0.85, `${len}: C ${share('C')}`);
    }
  });
  test('the score ranges the Guide prints are the ones gradeOf uses', () => {
    for (const [g, lo, hi] of [['S', 80, 99], ['A', 65, 79], ['B', 50, 64], ['C', 40, 49]]) {
      assert.equal(INS.gradeOf(lo), g); assert.equal(INS.gradeOf(hi), g);
    }
    assert.equal(INS.gradeOf(1), 'D');
  });
  test('an upgrade keeps 90% of the value put in on average (the chance the Guide prints, times the multiplier)', () => {
    for (const t of [3, 4, 5, 6]) near(INS.rChance(t) * INS.rMult(t), INS.CFG.upEdge, 1e-9);
  });
});
