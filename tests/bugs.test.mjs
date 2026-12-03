// Regression tests for the logic bugs listed in PROGRESS.md ("Vấn đề đã biết", items 4 to 8).
// Every describe block reproduces one of them: it fails on the game as it was before the fix.
// (Item 4 lost its first half when the owner removed the daily limit; what is left is the upgrade-path line.)
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadCore, plain, seeded, scripted, always, rollFor, itl, fund, give, fundItlg, squadGame, drawThat, interleaved, smallGame, emptyTiers } from './lib/core.mjs';

const INS = loadCore();
const near = (actual, expected, eps = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= eps, `expected ${expected} ± ${eps}, got ${actual}`);
const snapshot = state => JSON.stringify(state);
const pack = id => INS.PACKS.find(p => p.id === id);
const INS_PRICE = { 3: 300, 4: 50, 5: 2, 6: 0.5, 7: 0.1 };

/* Changed with the pool taken from the table of scores: there is no box and no vault to empty, and a tier cannot run out of 10,000 names or
   more inside a test. The tests below run on the small test pool (INS.usePool, INS.smallPool: 3, 5, 20, 20 and 100 names of the table), and a
   tier is out when its list is empty or when the player holds every name of it. */
/** No names left at all in these tiers. */
const empty = (S, ...tiers) => { emptyTiers(INS, S, ...tiers); };
/** Only `count` names left in a tier (the best `count` of the table); returns them. */
const leave = (S, tier, count) => { const names = INS.NAMES[tier].slice(0, count); INS.usePool(S, { ...(S.names || INS.smallPool()), [tier]: names }); return [...names]; };
/** The player holds every name of the pool of a tier except `spare` of them; returns the spare ones. */
function ownAllBut(S, tier, spare) {
  const all = [...(S.names ? S.names[tier] : INS.NAMES[tier])];
  S.inv.push(...all.slice(spare));
  return all.slice(0, spare);
}

describe('#4 the upgrade path to a 3-char card follows the selected pack', () => {
  const [starter, pro, elite] = INS.PACKS, packs = [starter, pro, elite];
  /* A card of tier t turns into 0.9^(t-3) × price(t) ÷ 300 three-char cards on average (each upgrade step keeps 90% of the value). */
  const expectedPacks = p => 1 / [3, 4, 5, 6, 7].reduce((sum, t) => sum + p.odds[t] * Math.pow(0.9, t - 3) * INS_PRICE[t] / 300, 0);

  test('each pack has its own number of packs: it is no longer the Starter figure for every pack', () => {
    const s = INS.upgradePath(starter), p = INS.upgradePath(pro), e = INS.upgradePath(elite);
    assert.ok(s.packs > p.packs && p.packs > e.packs, `Starter ${s.packs}, Pro ${p.packs}, Elite ${e.packs}`);
    assert.notEqual(Math.round(p.packs), Math.round(s.packs));
    assert.notEqual(Math.round(e.packs), Math.round(s.packs));
  });

  test('the ITL cost is that number of packs at the price of the selected pack', () => {
    for (const p of INS.PACKS) near(INS.upgradePath(p).itl, INS.upgradePath(p).packs * p.price, 1e-9);
    assert.ok(INS.upgradePath(pro).itl > 300 && INS.upgradePath(elite).itl > 300, 'upgrading can never be cheaper than registering the name (300 ITL)');
  });

  test('the number of packs comes from the odds of the pack and the 90% kept at each upgrade step', () => {
    for (const p of INS.PACKS) near(INS.upgradePath(p).packs, expectedPacks(p), 1e-9);
    assert.deepEqual(packs.map(p => Math.round(INS.upgradePath(p).packs)), [1684, 386, 73]);
    assert.deepEqual(packs.map(p => Math.round(INS.upgradePath(p).itl)), [421, 386, 363]);
  });

  test('pulling one directly: 1 ÷ the 3-char chance of the pack', () => {
    for (const p of INS.PACKS) {
      near(INS.directPath(p).packs, 1 / p.odds[3], 1e-9);
      near(INS.directPath(p).itl, p.price / p.odds[3], 1e-9);
    }
    assert.deepEqual(packs.map(p => Math.round(INS.directPath(p).packs)), [8723, 1379, 200]);
  });
});

describe('#5 the trophies shown after a match are the trophies really won or lost', () => {
  /* Changed in wave 2: trophies are now won at the staked tables (bot matches became Practice and carry no
     trophies), and settleMatch is gone. The same three cases are checked on a staked match. */
  /* a fair pair: 66 of 120 pairings. Changed with the new name score: the old pair (… plixa against chain, quest, yield, music, world) is lopsided in the new ranking; the squads are now made from the ranking itself, see interleaved() in lib/core.mjs and itlg.test.mjs */
  const { mine: MINE, theirs: THEIRS } = interleaved(INS, 'MMTTTMTMTM');
  const game = () => { const S = squadGame(INS, MINE); fundItlg(S, 1000); return S; };
  /* duels are certain now: a match is won or lost by the draw of the pairs, so these are draws that win and lose */
  const WIN = drawThat(INS, 'w', MINE, THEIRS), LOSE = drawThat(INS, 'l', MINE, THEIRS);

  test('a loss at 0 trophies takes nothing, and reports 0, not -10', () => {
    const S = game();
    assert.deepEqual(plain(INS.stakeMatch(S, 't10', THEIRS, LOSE()).trophies), { before: 0, after: 0, delta: 0, nominal: -10 });
    assert.deepEqual([S.season.tables.t10.trophies, S.season.tables.t10.w, S.season.tables.t10.l], [0, 0, 1]);
  });

  test('a loss with fewer than 10 trophies only takes what is there', () => {
    const S = game();
    S.season.tables.t10.trophies = 4;
    assert.deepEqual(plain(INS.stakeMatch(S, 't10', THEIRS, LOSE()).trophies), { before: 4, after: 0, delta: -4, nominal: -10 });
  });

  test('a loss with 10 or more takes 10; a win adds 20', () => {
    const S = game();
    assert.deepEqual(plain(INS.stakeMatch(S, 't10', THEIRS, WIN()).trophies), { before: 0, after: 20, delta: 20, nominal: 20 });
    assert.deepEqual(plain(INS.stakeMatch(S, 't10', THEIRS, LOSE()).trophies), { before: 20, after: 10, delta: -10, nominal: -10 });
    assert.deepEqual(plain(INS.stakeMatch(S, 't10', THEIRS, LOSE()).trophies), { before: 10, after: 0, delta: -10, nominal: -10 });
    assert.deepEqual([S.season.tables.t10.w, S.season.tables.t10.l], [1, 2]);
  });
});

describe('#6 packs when names run out', () => {
  test('only the packs that deliver a card are charged', () => {
    /* Setup changed in wave 2: the other lengths stay in stock (with all of them empty the pack is now sold
       out outright), and three rolls onto the last three 7+ char names empty the pack's floor. */
    const S = INS.fresh(seeded(1)), seven = rollFor(pack('starter').odds, 7);
    const last = leave(S, 7, 3);
    const res = INS.openPacks(S, pack('starter'), 10, scripted(seven, 0, seven, 0, seven, 0));
    assert.deepEqual(plain(res), { cards: last, opened: 3, requested: 10, charged: 0.75 });
    assert.equal(itl(S), 19.25);
    assert.deepEqual([S.stats.spins, S.stats.spent, S.stats.won[7]], [3, 0.75, 3]);
    assert.deepEqual(plain(S.inv), last);
  });

  test('when nothing can be delivered, nothing is charged and no statistic moves', () => {
    const S = INS.fresh(seeded(1));
    empty(S, 3, 4, 5, 6, 7);
    const before = snapshot(S);
    assert.deepEqual(plain(INS.openPacks(S, pack('starter'), 10, scripted())), { cards: [], opened: 0, requested: 10, charged: 0 });
    assert.equal(snapshot(S), before);
  });

  test('an Elite pack never hands out a 7+ char name, even when the 6-char names are gone', () => {
    const S = INS.fresh(seeded(1)), elite = pack('elite');
    fund(S, 100);
    empty(S, 6);
    const before = snapshot(S);
    const res = INS.openPacks(S, elite, 1, always(rollFor(elite.odds, 6)));
    for (const n of res.cards) assert.ok(n.length <= 6, `the Elite pack gave ${n}.itl`);
    assert.deepEqual(plain(res), { cards: [], opened: 0, requested: 1, charged: 0 });
    assert.equal(snapshot(S), before);
  });

  test('a Starter pack does not become a better pack when the 7+ char names are gone: it is sold out, before any roll', () => {
    const S = INS.fresh(seeded(1)), starter = pack('starter');
    assert.equal(INS.packOpenable(S, starter), true);
    empty(S, 7);
    const before = snapshot(S);
    assert.equal(INS.packOpenable(S, starter), false);
    assert.deepEqual(plain(INS.openPacks(S, starter, 1, scripted())), { cards: [], opened: 0, requested: 1, charged: 0 });
    assert.equal(snapshot(S), before);
  });

  /* Changed with the pool: "the box itself is empty" is "the player holds the only name the pool has for that length". */
  test('a name sold back counts as in stock again, even while nothing else of its length is free', () => {
    const S = INS.fresh(seeded(1)), starter = pack('starter');
    const [card] = give(INS, S, 4);
    INS.usePool(S, { ...INS.smallPool(), 4: [card] });
    assert.equal(INS.liveOdds(S, starter)[4], 0);
    INS.sellCards(S, [card]);
    assert.equal(INS.hasNames(S, 4), true);
    assert.equal(INS.liveOdds(S, starter)[4], starter.odds[4]);
    assert.deepEqual(plain(INS.openPacks(S, starter, 1, scripted(rollFor(starter.odds, 4), 0)).cards), [card]);
  });

  test('the number of packs has to be a whole number of at least 1', () => {
    const S = INS.fresh(seeded(1)), before = snapshot(S);
    for (const n of [0, -1, 1.5, NaN, '3', undefined])
      assert.throws(() => INS.openPacks(S, pack('starter'), n, scripted()), /number of packs/, `n = ${n}`);
    assert.equal(snapshot(S), before);
  });
});

describe('#7 the bot never fields a name the player holds', () => {
  test('with most 6- and 7+ char names in the player\'s hands, the Rookie bot only fields the free ones', () => {
    const S = smallGame(INS);
    const free = new Set([...ownAllBut(S, 7, 3), ...ownAllBut(S, 6, 2), ...S.names[5]]);
    const mine = new Set(S.inv);
    for (let seed = 1; seed <= 200; seed++) {
      const squad = plain(INS.botSquad(S, 'easy', seeded(seed)));
      assert.equal(new Set(squad).size, 5, `seed ${seed}: ${squad}`);
      for (const n of squad) {
        assert.equal(mine.has(n), false, `seed ${seed}: the bot fielded ${n}.itl, a card the player owns`);
        assert.ok(free.has(n), `seed ${seed}: ${n}`);
      }
    }
  });

  test('every level, every card the player owns: never the same name on both sides', () => {
    const S = INS.fresh(seeded(2));
    fund(S, 2000);
    INS.openPacks(S, pack('elite'), 200, seeded(3));
    INS.openPacks(S, pack('starter'), 300, seeded(4));
    const mine = new Set(S.inv);
    for (const level of Object.keys(INS.DIFF)) for (let seed = 1; seed <= 100; seed++)
      for (const n of INS.botSquad(S, level, seeded(seed))) assert.equal(mine.has(n), false, `${level} bot, seed ${seed}: ${n}.itl`);
  });

  test('picking a squad takes exactly two rolls per card: there is no retry loop', () => {
    const S = INS.fresh(seeded(1)), rng = scripted(0.1, 0.1, 0.5, 0.2, 0.9, 0.3, 0.1, 0.4, 0.5, 0.5);
    assert.equal(new Set(INS.botSquad(S, 'normal', rng)).size, 5);
    assert.equal(rng.used(), 10);
  });

  test('when every name of its tiers is taken, that is an error, not an endless loop or a short squad', () => {
    const S = smallGame(INS);
    ownAllBut(S, 7, 0); ownAllBut(S, 6, 0); ownAllBut(S, 5, 2);
    assert.throws(() => INS.botSquad(S, 'easy', seeded(1)), /no free names left for the Rookie bot/);
  });

  test('a match refuses a name that is on both sides', () => {
    const mine = ['kayak', 'abba', 'bitcoin', 'zzz', 'project'];
    assert.throws(() => INS.matchPairs(mine, ['777', 'alpha', 'xqzt', 'qwert', 'abba']), /abba\.itl is on both sides/);
  });
});

describe('#8 saving and loading never fail quietly', () => {
  /** In-memory stand-in for localStorage. */
  const memoryStorage = (items = {}) => ({
    items: { ...items },
    getItem(key) { return Object.hasOwn(this.items, key) ? this.items[key] : null; },
    setItem(key, value) { this.items[key] = String(value); },
    removeItem(key) { delete this.items[key]; },
  });
  const loadError = raw => {
    const storage = memoryStorage({ [INS.SAVE_KEY]: raw });
    let thrown = null;
    try { INS.loadGame(storage, seeded(1)); } catch (e) { thrown = e; }
    assert.equal(storage.items[INS.SAVE_KEY], raw, 'a save that cannot be read is left exactly as it was');
    return thrown;
  };

  test('a save that cannot be written is an error that says why', () => {
    const S = INS.fresh(seeded(1));
    const full = { getItem: () => null, setItem() { throw new Error('QuotaExceededError: the quota has been exceeded'); } };
    assert.throws(() => INS.saveGame(full, S), /could not save the game.*QuotaExceededError/s);
  });

  test('storage that cannot be read is an error, not a new game', () => {
    const blocked = { getItem() { throw new Error('SecurityError: access is denied'); }, setItem() {} };
    assert.throws(() => INS.loadGame(blocked, seeded(1)), /could not read.*SecurityError/s);
  });

  test('a save that is not valid JSON is an error, not a new game, and it is left untouched', () => {
    for (const raw of ['{"inv":["bitcoin"', '', 'undefined', '<html>']) {
      const e = loadError(raw);
      assert.ok(e, `no error for ${JSON.stringify(raw)}`);
      assert.match(e.message, /not valid JSON/);
    }
  });

  test('a save with the wrong shape is an error, not a new game, and it is left untouched', () => {
    for (const raw of ['null', '42', '"text"', '[]', '{}', '{"hello":"world"}', '{"pool":{},"squad":[]}']) {
      const e = loadError(raw);
      assert.ok(e, `no error for ${raw}`);
      assert.match(e.message, /saved game/);
    }
  });

  test('a damaged copy of a real save is refused: the damage is named', () => {
    const storage = memoryStorage(), S = INS.fresh(seeded(1));
    give(INS, S, 7, 3);
    INS.saveGame(storage, S);
    const damage = change => { const s = JSON.parse(storage.items[INS.SAVE_KEY]); change(s); return loadError(JSON.stringify(s)); };
    assert.match(damage(s => { s.inv[1] = null; }).message, /inventory/);
    assert.match(damage(s => { s.inv.push(s.inv[0]); }).message, /appears twice/);
    assert.match(damage(s => { s.squad = ['notmine']; }).message, /squad/);
    assert.match(damage(s => { s.season.tables.t10.trophies = -5; }).message, /the t10 trophies is -5/);   // wave 2: trophies live in the season's tables
    assert.match(damage(s => { s.practice.w = 1.5; }).message, /Practice record/);
    assert.match(damage(s => { s.season.day = 29; }).message, /season day is 29/);
    assert.match(damage(s => { delete s.verified; }).message, /verified flag/);
    assert.match(damage(s => { delete s.stats; }).message, /statistics/);
    /* Changed with save version 4: a save has no box. Its one list besides the cards is the test pool, and that is what is damaged here. */
    assert.match(damage(s => { s.names = { 3: ['toolong'], 4: [], 5: [], 6: [], 7: [] }; }).message, /toolong is filed under tier 3/);
    assert.match(damage(s => { s.names = { 3: [], 4: [], 5: [], 6: [] }; }).message, /test pool has to be one list of names for each of the tiers 3, 4, 5, 6, 7/);
    assert.match(damage(s => { s.names = { 3: ['xqzt'], 4: [], 5: [], 6: [], 7: [] }; }).message, /xqzt is filed under tier 3/);
    assert.match(damage(s => { s.names = { 3: [], 4: ['xqzt'], 5: [], 6: [], 7: [] }; }).message, /holds "xqzt", which has no score of its own in the table/);
    assert.match(damage(s => { s.names = { 3: [], 4: [], 5: [], 6: [], 7: [...INS.NAMES[7].slice(0, 2), INS.NAMES[7][0]] }; }).message, /appears twice/);
    assert.match(damage(s => { s.names = 'small'; }).message, /test pool has to be one list of names/);
    assert.match(damage(s => { s.inv[0] = '<img src=x onerror=alert(1)>'; }).message, /inventory/);
  });

  test('no save at all is a new game, and loading writes nothing', () => {
    const storage = memoryStorage();
    const loaded = INS.loadGame(storage, seeded(1));
    assert.equal(loaded.from, 'new');
    assert.equal(snapshot(loaded.state), snapshot(INS.fresh(seeded(1))));
    assert.deepEqual(storage.items, {});
  });

  test('a saved game comes back exactly as it was', () => {
    const storage = memoryStorage(), S = INS.fresh(seeded(7));
    fund(S, 50);
    INS.openPacks(S, pack('pro'), 20, seeded(8));
    S.squad = S.inv.slice(0, 5);
    INS.sellCards(S, S.inv.slice(10, 13));
    INS.practiceMatch(S, 'normal', seeded(9));           // wave 2: was settleMatch(S, 'w')
    fundItlg(S, 100);
    INS.stakeMatch(S, 't10', INS.fairOpponent(S, seeded(10)).squad, seeded(11));
    INS.advanceDay(S);
    INS.saveGame(storage, S);
    const loaded = INS.loadGame(storage, scripted());
    assert.equal(loaded.from, 'save');
    assert.equal(snapshot(loaded.state), snapshot(S));
    assert.deepEqual(Object.keys(storage.items), [INS.SAVE_KEY]);
  });

  test('a state that would not load again is not written: the error comes at save time', () => {
    const storage = memoryStorage(), S = INS.fresh(seeded(1));
    INS.saveGame(storage, S);
    const good = storage.items[INS.SAVE_KEY];
    S.inv.push(undefined);
    assert.throws(() => INS.saveGame(storage, S), /inventory/);
    assert.equal(storage.items[INS.SAVE_KEY], good, 'the last good save is still there');
  });
});
