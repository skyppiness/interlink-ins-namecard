// The two-token wallet (ITL, ITLG), its ledger, and the move from the first prototype's save to the new one.
// ITLG has no source and no use in the game yet: these tests cover the foundation it will be built on.
// The save is version 4 since the pool of names came from the table of scores: it has no box and no vault (the free names are the
// pool minus the cards), and an older save (1, 2 or 3) is converted in memory, one version at a time, when it is loaded.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadCore, plain, seeded, scripted, always, give, rollFor, smallGame, fund } from './lib/core.mjs';
import { makeV1Save } from './fixtures/make-v1-save.mjs';

const INS = loadCore();
const snapshot = state => JSON.stringify(state);
const pack = id => INS.PACKS.find(p => p.id === id);
const last = S => plain(S.ledger.at(-1));
/** In-memory stand-in for localStorage. */
const memoryStorage = (items = {}) => ({
  items: { ...items },
  getItem(key) { return Object.hasOwn(this.items, key) ? this.items[key] : null; },
  setItem(key, value) { this.items[key] = String(value); },
});
/** A new game with some ITLG in the wallet (through the test top-up, the only source there is for now). */
const withItlg = (amount, seed = 1) => { const S = INS.fresh(seeded(seed)); INS.credit(S, 'ITLG', amount, 'topup'); return S; };

describe('wallet', () => {
  test('a new game holds 20 ITL and 0 ITLG, and the 20 ITL is the first line of the ledger', () => {
    const S = INS.fresh(seeded(1));
    assert.deepEqual(plain(INS.TOKENS), ['ITL', 'ITLG']);
    assert.deepEqual(plain(S.wallet), { ITL: 20, ITLG: 0 });
    assert.deepEqual([INS.balance(S, 'ITL'), INS.balance(S, 'ITLG')], [20, 0]);
    assert.deepEqual(plain(S.ledger), [{ token: 'ITL', amount: 20, reason: 'start' }]);
    assert.deepEqual(plain(S.ledgerBase), { ITL: 0, ITLG: 0 });
    assert.equal(INS.auditWallet(S), true);
  });

  test('credit adds, debit takes away, and each writes one ledger line: token, signed amount, reason', () => {
    const S = INS.fresh(seeded(1));
    assert.deepEqual(plain(INS.credit(S, 'ITL', 5.5, 'topup')), { token: 'ITL', amount: 5.5, reason: 'topup' });
    assert.equal(INS.balance(S, 'ITL'), 25.5);
    assert.deepEqual(plain(INS.debit(S, 'ITL', 0.25, 'pack', 'starter x1')), { token: 'ITL', amount: -0.25, reason: 'pack', note: 'starter x1' });
    assert.equal(INS.balance(S, 'ITL'), 25.25);
    assert.equal(INS.balance(S, 'ITLG'), 0);
    assert.deepEqual(plain(S.ledger), [
      { token: 'ITL', amount: 20, reason: 'start' },
      { token: 'ITL', amount: 5.5, reason: 'topup' },
      { token: 'ITL', amount: -0.25, reason: 'pack', note: 'starter x1' },
    ]);
  });

  test('a balance can never go below zero: paying more than the wallet holds is an error and changes nothing', () => {
    const S = INS.fresh(seeded(1)), before = snapshot(S);
    assert.throws(() => INS.debit(S, 'ITL', 20.0001, 'pack'), /not enough ITL: 20\.0001 needed, 20 in the wallet/);
    assert.throws(() => INS.debit(S, 'ITLG', 1, 'stake'), /not enough ITLG: 1 needed, 0 in the wallet/);
    assert.equal(snapshot(S), before);
    INS.debit(S, 'ITL', 20, 'pack');
    assert.equal(INS.balance(S, 'ITL'), 0);
    assert.throws(() => INS.debit(S, 'ITL', 0.0001, 'pack'), /not enough ITL/);
  });

  test('canPay answers without changing anything', () => {
    const S = INS.fresh(seeded(1)), before = snapshot(S);
    assert.deepEqual([INS.canPay(S, 'ITL', 20), INS.canPay(S, 'ITL', 20.0001), INS.canPay(S, 'ITLG', 0.0001)], [true, false, false]);
    assert.throws(() => INS.canPay(S, 'ITL', 0), /must be positive/);
    assert.throws(() => INS.canPay(S, 'BTC', 1), /unknown token "BTC"/);
    assert.equal(snapshot(S), before);
  });

  test('a wrong amount is an error and changes nothing', () => {
    const S = INS.fresh(seeded(1)), before = snapshot(S);
    for (const amount of [0, -1, -0.0001, NaN, Infinity, -Infinity, '5', null, undefined, {}]) {
      assert.throws(() => INS.credit(S, 'ITL', amount, 'topup'), /an amount must be/, `credit ${String(amount)}`);
      assert.throws(() => INS.debit(S, 'ITL', amount, 'pack'), /an amount must be/, `debit ${String(amount)}`);
    }
    for (const amount of [0.00001, 1.23456, 0.12345])
      assert.throws(() => INS.credit(S, 'ITL', amount, 'topup'), /at most 4 decimals/, `credit ${amount}`);
    assert.equal(snapshot(S), before);
  });

  test('an unknown token or an unknown reason is an error and changes nothing', () => {
    const S = INS.fresh(seeded(1)), before = snapshot(S);
    assert.throws(() => INS.credit(S, 'BTC', 1, 'topup'), /unknown token "BTC"/);
    assert.throws(() => INS.credit(S, 'itl', 1, 'topup'), /unknown token "itl"/);
    assert.throws(() => INS.balance(S, 'constructor'), /unknown token "constructor"/);
    for (const reason of ['gift', '', undefined, null, 'constructor', 'toString', 42])
      assert.throws(() => INS.credit(S, 'ITL', 1, reason), /unknown reason/, `reason ${String(reason)}`);
    assert.throws(() => INS.credit(S, 'ITL', 1, 'topup', ''), /ledger note/);
    assert.throws(() => INS.credit(S, 'ITL', 1, 'topup', 'x'.repeat(41)), /ledger note/);
    assert.throws(() => INS.credit(S, 'ITL', 1, 'topup', 7), /ledger note/);
    assert.equal(snapshot(S), before);
  });

  test('amounts stay exact to 4 decimals: float noise is cleaned, not accumulated', () => {
    const S = INS.fresh(seeded(1));
    INS.credit(S, 'ITL', 0.1 + 0.2, 'topup');
    assert.equal(INS.balance(S, 'ITL'), 20.3);
    assert.equal(last(S).amount, 0.3);
    for (let i = 0; i < 1000; i++) INS.credit(S, 'ITLG', 0.0001, 'topup');
    assert.equal(INS.balance(S, 'ITLG'), 0.1);
    for (let i = 0; i < 1000; i++) INS.debit(S, 'ITLG', 0.0001, 'stake');
    assert.equal(INS.balance(S, 'ITLG'), 0);
    assert.equal(INS.auditWallet(S), true);
  });
});

describe('what each token is for', () => {
  test('ITL only pays for packs and domain names, and only comes back from selling cards to INS', () => {
    const rules = plain(INS.TX), spendsItl = [], earnsItl = [];
    for (const [reason, rule] of Object.entries(rules)) {
      if (rule.token === 'ITL' && rule.sign === -1) spendsItl.push(reason);
      if (rule.token === 'ITL' && rule.sign === 1) earnsItl.push(reason);
    }
    assert.deepEqual(spendsItl.sort(), ['domain', 'pack']);
    assert.deepEqual(earnsItl.sort(), ['sell', 'start']);
    assert.deepEqual(Object.entries(rules).filter(([, rule]) => rule.token === null).map(([reason, rule]) => [reason, rule.sign]).sort(), [['migrate', 1], ['topup', 1]]);
  });

  test('the ITLG reasons are in place for wave 2: stake, stake-win, pool-fee, pool-reward', () => {
    const rules = plain(INS.TX);
    assert.deepEqual(rules.stake, { token: 'ITLG', sign: -1 });
    assert.deepEqual(rules['stake-win'], { token: 'ITLG', sign: 1 });
    assert.deepEqual(rules['pool-fee'], { token: 'ITLG', sign: -1 });
    assert.deepEqual(rules['pool-reward'], { token: 'ITLG', sign: 1 });
    assert.deepEqual(Object.keys(rules).sort(), ['domain', 'migrate', 'pack', 'pool-fee', 'pool-reward', 'sell', 'stake', 'stake-win', 'start', 'topup']);
  });

  test('a stake, a win, a pool fee and a pool reward move ITLG and leave ITL alone', () => {
    const S = withItlg(100);
    INS.debit(S, 'ITLG', 30, 'stake', 'match 1');
    INS.credit(S, 'ITLG', 55, 'stake-win', 'match 1');
    INS.debit(S, 'ITLG', 5, 'pool-fee', 'match 1');
    INS.credit(S, 'ITLG', 12.5, 'pool-reward');
    assert.deepEqual(plain(S.wallet), { ITL: 20, ITLG: 132.5 });
    assert.deepEqual(plain(S.ledger.slice(-4)), [
      { token: 'ITLG', amount: -30, reason: 'stake', note: 'match 1' },
      { token: 'ITLG', amount: 55, reason: 'stake-win', note: 'match 1' },
      { token: 'ITLG', amount: -5, reason: 'pool-fee', note: 'match 1' },
      { token: 'ITLG', amount: 12.5, reason: 'pool-reward' },
    ]);
    assert.equal(INS.auditWallet(S), true);
  });

  test('a reason cannot move the other token: no staking ITL, no paying for packs in ITLG', () => {
    const S = withItlg(100), before = snapshot(S);
    assert.throws(() => INS.debit(S, 'ITL', 1, 'stake'), /"stake" moves ITLG, not ITL/);
    assert.throws(() => INS.credit(S, 'ITL', 1, 'stake-win'), /"stake-win" moves ITLG, not ITL/);
    assert.throws(() => INS.debit(S, 'ITL', 1, 'pool-fee'), /"pool-fee" moves ITLG, not ITL/);
    assert.throws(() => INS.credit(S, 'ITL', 1, 'pool-reward'), /"pool-reward" moves ITLG, not ITL/);
    assert.throws(() => INS.debit(S, 'ITLG', 1, 'pack'), /"pack" moves ITL, not ITLG/);
    assert.throws(() => INS.debit(S, 'ITLG', 1, 'domain'), /"domain" moves ITL, not ITLG/);
    assert.throws(() => INS.credit(S, 'ITLG', 1, 'sell'), /"sell" moves ITL, not ITLG/);
    assert.equal(snapshot(S), before);
  });

  test('a reason cannot run backwards: no refund booked as a pack, no payout booked as a stake', () => {
    const S = withItlg(100), before = snapshot(S);
    assert.throws(() => INS.credit(S, 'ITL', 1, 'pack'), /"pack" is a debit, not a credit/);
    assert.throws(() => INS.debit(S, 'ITL', 1, 'sell'), /"sell" is a credit, not a debit/);
    assert.throws(() => INS.credit(S, 'ITLG', 1, 'stake'), /"stake" is a debit, not a credit/);
    assert.throws(() => INS.debit(S, 'ITLG', 1, 'stake-win'), /"stake-win" is a credit, not a debit/);
    assert.throws(() => INS.debit(S, 'ITL', 1, 'topup'), /"topup" is a credit, not a debit/);
    assert.equal(snapshot(S), before);
  });
});

describe('ledger', () => {
  test('the game writes it: packs, sales and the partial opening of a pack that sells out', () => {
    const S = INS.fresh(seeded(4));
    INS.openPacks(S, pack('starter'), 10, seeded(5));
    assert.deepEqual(last(S), { token: 'ITL', amount: -2.5, reason: 'pack', note: 'starter x10' });
    const [one, ...rest] = [...S.inv];
    INS.sellCards(S, [one]);
    assert.deepEqual(last(S), { token: 'ITL', amount: INS.bb(INS.tierOf(one)), reason: 'sell', note: `${one}.itl` });
    const total = INS.sellCards(S, rest);
    assert.deepEqual(last(S), { token: 'ITL', amount: total, reason: 'sell', note: '9 cards' });
    /* wave 2: the other lengths stay in stock (with all of them empty the pack is sold out outright);
       two rolls onto the last two 7+ char names empty the pack's floor. Changed with the pool: the last two names are the two names
       of the small test pool for that length. */
    INS.usePool(S, { ...INS.smallPool(), 7: INS.NAMES[7].slice(0, 2) });
    const seven = rollFor(pack('starter').odds, 7);
    INS.openPacks(S, pack('starter'), 10, scripted(seven, 0, seven, 0));
    assert.deepEqual(last(S), { token: 'ITL', amount: -0.5, reason: 'pack', note: 'starter x2' });
    assert.equal(S.ledger.length, 5);
    assert.equal(INS.auditWallet(S), true);
  });

  /* wave 2: "matches" became Practice matches here; staked matches do move ITLG (itlg.test.mjs) */
  test('upgrades and Practice matches move no tokens: the ledger does not grow', () => {
    const S = INS.fresh(seeded(4)), cards = give(INS, S, 7, 8), entries = S.ledger.length;
    INS.upgrade(S, 6, cards.slice(0, 3), always(0));
    S.squad = cards.slice(3);
    INS.practiceMatch(S, 'easy', seeded(1));
    INS.practiceMatch(S, 'hard', seeded(2));
    assert.equal(S.ledger.length, entries);
    assert.deepEqual(plain(S.wallet), { ITL: 20, ITLG: 0 });
  });

  test('it stays short: past 200 lines the oldest are folded into a running base, and the books still balance', () => {
    const S = withItlg(1000);
    assert.equal(INS.LEDGER_MAX, 200);
    for (let i = 0; i < 180; i++) { INS.debit(S, 'ITLG', 1.5, 'stake'); INS.credit(S, 'ITL', 0.09, 'sell'); }
    assert.equal(S.ledger.length, 200);
    assert.deepEqual(plain(S.wallet), { ITL: 36.2, ITLG: 730 });
    assert.deepEqual(plain(S.ledgerBase), { ITL: 27.2, ITLG: 880 });   // start 20 + 80 sales · top-up 1000 − 80 stakes
    assert.equal(INS.auditWallet(S), true);
    assert.deepEqual(last(S), { token: 'ITL', amount: 0.09, reason: 'sell' });
  });

  test('the audit catches a balance that does not match its ledger', () => {
    const S = withItlg(50);
    S.wallet.ITL = 999;
    assert.throws(() => INS.auditWallet(S), /the ITL balance \(999\) does not match its ledger \(20\)/);
    S.wallet.ITL = 20;
    S.ledger[1].amount = 5000;
    assert.throws(() => INS.auditWallet(S), /the ITLG balance \(50\) does not match its ledger \(5000\)/);
  });

  test('a saved ledger line has to obey the same rules as a new one: right token and right direction for its reason', () => {
    const storage = memoryStorage(), S = withItlg(50);
    INS.saveGame(storage, S);
    for (const edit of [s => { s.ledger[1].reason = 'sell'; }, s => { s.ledger[0].reason = 'pack'; }, s => { s.ledger[1].reason = 'stake'; }]) {
      const copy = JSON.parse(storage.items[INS.SAVE_KEY]);
      edit(copy);
      assert.throws(() => INS.loadGame(memoryStorage({ [INS.SAVE_KEY]: JSON.stringify(copy) }), scripted()), /a ledger entry is malformed/, edit.toString());
    }
  });

  test('a save whose wallet was edited by hand does not load', () => {
    const storage = memoryStorage(), S = withItlg(50);
    INS.saveGame(storage, S);
    for (const edit of [s => { s.wallet.ITLG = 1e6; }, s => { s.wallet.ITL = -1; }, s => { s.ledger.pop(); }, s => { s.ledger[0].reason = 'gift'; }, s => { delete s.wallet; }, s => { s.ledgerBase.ITL = 'x'; }]) {
      const copy = JSON.parse(storage.items[INS.SAVE_KEY]);
      edit(copy);
      assert.throws(() => INS.loadGame(memoryStorage({ [INS.SAVE_KEY]: JSON.stringify(copy) }), scripted()), /INS: the/, edit.toString());
    }
  });
});

describe('save of the first prototype → new save', () => {
  const raw = readFileSync(new URL('./fixtures/save-v1.json', import.meta.url), 'utf8').trim();
  const old = () => JSON.parse(raw);
  const migrate = change => { const o = old(); if (change) change(o); return INS.migrateV1(o); };

  test('the fixture is exactly what the original game writes: replaying baseline/ gives the same save', () => {
    assert.equal(makeV1Save(), raw);
  });

  test('the fixture is a real version-1 save: a played game with cards, trophies, statistics and daily counters', () => {
    const o = old();
    assert.deepEqual(Object.keys(o), ['bal', 'vault', 'pool', 'inv', 'squad', 'tro', 'rec', 'stats', 'daily']);
    assert.deepEqual([o.bal, o.inv.length, o.squad.length, o.tro, o.rec, o.stats.spins], [350.09, 68, 5, 70, { w: 4, d: 0, l: 1 }, 80]);
  });

  test('nothing the player had is lost', () => {
    const o = old(), S = migrate();
    assert.deepEqual(plain(S.inv), o.inv);
    assert.deepEqual(plain(S.squad), o.squad);
    /* Changed with the pool (save version 4): the box and the vault of the first prototype are not carried over, there is none; the cards are. */
    assert.deepEqual(['pool' in S, 'vault' in S, S.names], [false, false, null]);
    /* wave 2: the trophies and the record of the first prototype came from bot matches: they are the Practice record now */
    assert.deepEqual(plain(S.practice), { trophies: o.tro, w: o.rec.w, l: o.rec.l });
    assert.deepEqual(plain(S.stats), o.stats);
    assert.equal(INS.balance(S, 'ITL'), o.bal);
  });

  test('the ITL balance becomes the first ledger line; ITLG starts at 0', () => {
    const S = migrate();
    assert.deepEqual(plain(S.wallet), { ITL: 350.09, ITLG: 0 });
    assert.deepEqual(plain(S.ledger), [{ token: 'ITL', amount: 350.09, reason: 'migrate', note: 'from insfc12' }]);
    assert.equal(INS.auditWallet(S), true);
  });

  /* wave 2: the save format is version 3 now (a version-1 save goes 1 → 2 → 3 in one load). Changed with the pool: version 4, so it goes
     1 → 2 → 3 → 4, and the keys are those of version 4: names (the test pool, null) instead of pool and vault. */
  test('the result is a complete game of today\'s version; the daily counters are the only thing left behind', () => {
    const S = migrate();
    assert.equal(S.v, 4);
    assert.equal('daily' in S, false);
    assert.equal('bal' in S, false);
    assert.equal(INS.checkState(S), S);
    assert.deepEqual(Object.keys(S).sort(), ['inv', 'ledger', 'ledgerBase', 'names', 'practice', 'season', 'squad', 'staked', 'stats', 'v', 'verified', 'wallet']);
    assert.deepEqual([S.verified, plain(S.staked), S.season.n, S.season.day], [true, { today: 0 }, 1, 1]);
  });

  test('the migrated game plays on: packs, sales, upgrades, a match, and it saves', () => {
    const S = migrate(), storage = memoryStorage();
    const got = INS.openPacks(S, pack('elite'), 10, seeded(3));
    assert.equal(got.opened, 10);
    assert.equal(INS.balance(S, 'ITL'), 300.09);
    INS.sellCards(S, got.cards.slice(0, 2));
    INS.upgrade(S, 6, S.inv.filter(n => INS.tierOf(n) === 7).slice(0, 3), seeded(4));
    INS.practiceMatch(S, 'normal', seeded(5));           // wave 2: a Practice match and a staked match instead of settleMatch
    INS.credit(S, 'ITLG', 100, 'topup');
    INS.stakeMatch(S, 't10', INS.fairOpponent(S, seeded(6)).squad, seeded(7));
    INS.saveGame(storage, S);
    assert.equal(snapshot(INS.loadGame(storage, scripted()).state), snapshot(S));
  });

  test('saves that never had the optional parts convert too: no upgrade yet, no daily counters, an empty wallet', () => {
    const S = migrate(o => { delete o.stats.burned; delete o.daily; o.bal = 0; });
    assert.equal(S.stats.burned, 0);
    assert.deepEqual(plain(S.wallet), { ITL: 0, ITLG: 0 });
    assert.deepEqual(plain(S.ledger), []);
    assert.equal(INS.checkState(S), S);
  });

  test('loading: with only the old save in storage it is converted, and the old entry is not touched', () => {
    const storage = memoryStorage({ [INS.LEGACY_KEY]: raw });
    const loaded = INS.loadGame(storage, scripted());
    assert.equal(loaded.from, 'legacy');
    assert.equal(snapshot(loaded.state), snapshot(migrate()));
    assert.deepEqual(storage.items, { [INS.LEGACY_KEY]: raw }, 'loading writes nothing');
    INS.saveGame(storage, loaded.state);
    assert.deepEqual(Object.keys(storage.items).sort(), [INS.SAVE_KEY, INS.LEGACY_KEY].sort());
    assert.equal(storage.items[INS.LEGACY_KEY], raw, 'the old save is still there, byte for byte');
    const again = INS.loadGame(storage, scripted());
    assert.equal(again.from, 'save');
    assert.equal(snapshot(again.state), snapshot(loaded.state));
  });

  test('once a new save exists it wins over the old one', () => {
    const storage = memoryStorage({ [INS.LEGACY_KEY]: raw }), S = INS.fresh(seeded(9));
    INS.saveGame(storage, S);
    const loaded = INS.loadGame(storage, scripted());
    assert.equal(loaded.from, 'save');
    assert.equal(INS.balance(loaded.state, 'ITL'), 20);
  });

  test('the keys: the old save stays under "insfc12", the new one is "ins-name-cards.save"', () => {
    assert.deepEqual([INS.LEGACY_KEY, INS.SAVE_KEY, INS.SAVE_VERSION], ['insfc12', 'ins-name-cards.save', 4]);   // wave 2: version 3; the pool: version 4
  });

  test('an old save that is damaged is an error that names the old save, and it is left as it is', () => {
    const damaged = [
      ['its ITL balance', o => { o.bal = -3; }], ['its ITL balance', o => { o.bal = '20'; }], ['its ITL balance', o => { delete o.bal; }],
      ['does not look like a saved game', o => { delete o.stats; }], ['inventory', o => { o.inv = null; }], ['appears twice', o => { o.inv.push(o.pool[7][0]); }],
      ['squad', o => { o.squad = ['notacard1']; }], ['Practice record', o => { o.tro = 'many'; }], ['match record', o => { delete o.rec; }],   // wave 2: old trophies land in the Practice record
    ];
    for (const [expected, change] of damaged) {
      const o = old();
      change(o);
      const storage = memoryStorage({ [INS.LEGACY_KEY]: JSON.stringify(o) });
      assert.throws(() => INS.loadGame(storage, scripted()), e => e.message.includes('("insfc12") cannot be converted') && e.message.includes(expected), `${expected}: ${change}`);
      assert.equal(storage.items[INS.LEGACY_KEY], JSON.stringify(o));
      assert.equal(INS.SAVE_KEY in storage.items, false);
    }
    assert.throws(() => INS.loadGame(memoryStorage({ [INS.LEGACY_KEY]: '{"bal":20,' }), scripted()), /"insfc12"\) is not valid JSON/);
  });
});

describe('save of the two-token build (version 2) → version 4', () => {
  /* save-v2.json was written by the game as published on 30 Nov 2026 (wave 1): the version-1 fixture loaded,
     then packs, sales, upgrades and four bot matches with a seeded random source. That build is gone from
     index.html, so unlike save-v1.json this fixture cannot be regenerated. */
  const raw = readFileSync(new URL('./fixtures/save-v2.json', import.meta.url), 'utf8').trim();
  const old = () => JSON.parse(raw);
  const load = change => { const o = old(); if (change) change(o); return INS.loadGame(memoryStorage({ [INS.SAVE_KEY]: JSON.stringify(o) }), scripted()); };

  test('the fixture is a real version-2 save: wallet with a ledger, 81 cards, 120 trophies from bot matches', () => {
    const o = old();
    assert.deepEqual([o.v, o.wallet, o.ledger.length, o.inv.length, o.squad.length, o.tro, o.rec], [2, { ITL: 297.95, ITLG: 0 }, 4, 81, 5, 120, { w: 7, d: 0, l: 2 }]);
  });

  test('loading converts it: everything is carried over, and the old trophies and record become the Practice record', () => {
    const o = old(), storage = memoryStorage({ [INS.SAVE_KEY]: raw }), loaded = INS.loadGame(storage, scripted()), S = loaded.state;
    assert.equal(loaded.from, 'v2');
    assert.equal(S.v, 4);
    for (const part of ['wallet', 'ledger', 'ledgerBase', 'inv', 'squad', 'stats']) assert.deepEqual(plain(S[part]), o[part], part);
    assert.deepEqual(['pool' in S, 'vault' in S, S.names], [false, false, null], 'changed with the pool: the box and the vault are not carried over');
    assert.deepEqual(plain(S.practice), { trophies: 120, w: 7, l: 2 });
    assert.deepEqual(['tro' in S, 'rec' in S], [false, false]);
    assert.equal(storage.items[INS.SAVE_KEY], raw, 'loading writes nothing');
  });

  test('it starts verified, at day 1 of season 1, with no staked match today and no season trophies', () => {
    const S = load().state;
    assert.deepEqual([S.verified, plain(S.staked), INS.seasonTrophies(S)], [true, { today: 0 }, 0]);
    assert.deepEqual(plain(S.season), plain(INS.fresh(seeded(1)).season));
    assert.equal(INS.checkState(S), S);
  });

  test('once saved it is a version-4 save under the same key, and loads as such', () => {
    const storage = memoryStorage({ [INS.SAVE_KEY]: raw }), S = INS.loadGame(storage, scripted()).state;
    INS.saveGame(storage, S);
    assert.deepEqual(Object.keys(storage.items), [INS.SAVE_KEY]);
    assert.equal(JSON.parse(storage.items[INS.SAVE_KEY]).v, 4);
    const again = INS.loadGame(storage, scripted());
    assert.equal(again.from, 'save');
    assert.equal(snapshot(again.state), snapshot(S));
  });

  test('ITLG that a version-2 wallet already held is carried over with its ledger line', () => {
    const S = load(o => { o.wallet.ITLG = 250; o.ledger.push({ token: 'ITLG', amount: 250, reason: 'topup' }); }).state;
    assert.equal(INS.balance(S, 'ITLG'), 250);
    assert.equal(INS.auditWallet(S), true);
  });

  test('the converted game plays on at a staked table', () => {
    const S = load().state;
    INS.credit(S, 'ITLG', 500, 'topup');
    const found = INS.fairOpponent(S, seeded(2));
    assert.ok(found, `no fair opponent for ${S.squad}`);
    const r = INS.stakeMatch(S, 't50', found.squad, seeded(3));
    assert.deepEqual([INS.balance(S, 'ITLG'), S.staked.today], [500 + r.net, 1]);
    assert.deepEqual(plain(S.practice), { trophies: 120, w: 7, l: 2 }, 'the Practice record is not touched by staked matches');
  });

  test('a damaged version-2 save is an error that says what is wrong', () => {
    assert.throws(() => load(o => { delete o.rec; }), /version 2\) cannot be converted: its match record is missing/);
    assert.throws(() => load(o => { o.tro = -1; }), /the Practice record \(trophies\) is -1/);
    assert.throws(() => load(o => { o.wallet.ITL = 1; }), /the ITL balance \(1\) does not match its ledger/);
    assert.throws(() => load(o => { o.v = 1; }), /it is version 1, this game reads version 4/);
    assert.throws(() => load(o => { o.v = 5; }), /it is version 5, this game reads version 4/);       // a save of a newer game is refused, not read
  });
});

describe('save of the first-pool build (version 3) → version 4', () => {
  /* save-v3.json was written by the game as it stood on 2 Dec 2026, before the pool came from the table of scores: the page of that day
     (save version 3, a box and a vault holding the 1,499 names of the first pool), played with a seeded random source: packs of the three
     kinds, a sale, an upgrade, a Practice match, a staked match lost, a day gone by, and four made-up strings of the first pool
     (xqzt, kvbn, zentro, nexoria: Common names) added to the cards. That build is gone from index.html, so this fixture cannot be
     regenerated, like save-v2.json. */
  const raw = readFileSync(new URL('./fixtures/save-v3.json', import.meta.url), 'utf8').trim();
  const old = () => JSON.parse(raw);
  const load = change => { const o = old(); if (change) change(o); return INS.loadGame(memoryStorage({ [INS.SAVE_KEY]: JSON.stringify(o) }), scripted()); };
  const MADE_UP = ['xqzt', 'kvbn', 'zentro', 'nexoria'];

  test('the fixture is a real version-3 save: a box and a vault of 1,456 unsold names, 43 cards (four of them made-up strings), a squad, a wallet with a ledger', () => {
    const o = old();
    assert.deepEqual(Object.keys(o).sort(), ['inv', 'ledger', 'ledgerBase', 'pool', 'practice', 'season', 'squad', 'staked', 'stats', 'v', 'vault', 'verified', 'wallet']);
    assert.deepEqual([o.v, o.inv.length, o.squad.length, Object.values(o.pool).flat().length + Object.values(o.vault).flat().length, o.wallet, o.ledger.length], [3, 43, 5, 1456, { ITL: 371.04, ITLG: 290 }, 8]);
    for (const n of MADE_UP) assert.ok(o.inv.includes(n), n);
  });

  test('loading converts it: cards, squad, wallet and ledger, season, records and statistics are carried over as they are; the box and the vault are gone', () => {
    const o = old(), storage = memoryStorage({ [INS.SAVE_KEY]: raw }), loaded = INS.loadGame(storage, scripted()), S = loaded.state;
    assert.equal(loaded.from, 'v3');
    assert.equal(S.v, 4);
    for (const part of ['wallet', 'ledger', 'ledgerBase', 'inv', 'squad', 'stats', 'verified', 'practice', 'staked', 'season']) assert.deepEqual(plain(S[part]), o[part], part);
    assert.deepEqual(['pool' in S, 'vault' in S, S.names], [false, false, null]);
    assert.equal(storage.items[INS.SAVE_KEY], raw, 'loading writes nothing');
    assert.equal(INS.auditWallet(S), true);
    assert.equal(INS.checkState(S), S);
  });

  test('a card that is not in the new pool stays a card: the made-up strings are Common cards that load, show their rank (none) and play', () => {
    const S = load().state;
    for (const n of MADE_UP) {
      assert.ok(S.inv.includes(n), n);
      assert.equal(INS.NAMES[Math.min(n.length, 7)].includes(n), false, `${n} is in the pool`);
      assert.deepEqual([INS.rar(n).common, INS.rar(n).grade, plain(INS.rankOf(n)).rank], [true, 'D', null], n);
    }
    assert.ok(S.squad.includes('xqzt') && S.squad.includes('kvbn'), 'two of them are in the squad of the fixture');
    const [first] = MADE_UP;
    assert.equal(INS.sellCards(S, [first]), INS.bb(INS.tierOf(first)), 'and a made-up card can be sold back like any other');
    assert.equal(S.inv.includes(first), false);
  });

  test('it starts the same season it had and plays on: packs never give a name the player holds, a Practice match, a staked match, an upgrade; it saves and loads again', () => {
    const S = load().state, held = new Set(S.inv), storage = memoryStorage();
    fund(S, 200);
    const got = INS.openPacks(S, pack('elite'), 20, seeded(3)).cards;
    assert.equal(got.length, 20);
    for (const n of got) assert.equal(held.has(n), false, `${n} was already a card`);
    assert.equal(new Set(S.inv).size, S.inv.length, 'no card is held twice');
    INS.practiceMatch(S, 'normal', seeded(5));
    INS.credit(S, 'ITLG', 100, 'topup');
    S.squad = [...S.inv].filter(n => !INS.rar(n).common).sort(INS.byDuel).slice(0, 5);          // the five best cards that are not made-up strings
    assert.equal(S.squad.length, 5);
    const found = INS.fairOpponent(S, seeded(6));
    if (found) INS.stakeMatch(S, 't10', found.squad, seeded(7));
    const seven = S.inv.filter(n => INS.tierOf(n) === 7).slice(0, 3);
    if (seven.length === 3) INS.upgrade(S, 6, seven, seeded(4));
    INS.saveGame(storage, S);
    assert.equal(snapshot(INS.loadGame(storage, scripted()).state), snapshot(S));
  });

  test('once saved it is a version-4 save under the same key, with no box and no vault, and it loads as such', () => {
    const storage = memoryStorage({ [INS.SAVE_KEY]: raw }), S = INS.loadGame(storage, scripted()).state;
    INS.saveGame(storage, S);
    assert.deepEqual(Object.keys(storage.items), [INS.SAVE_KEY]);
    const back = JSON.parse(storage.items[INS.SAVE_KEY]);
    assert.deepEqual([back.v, back.names, 'pool' in back, 'vault' in back], [4, null, false, false]);
    assert.ok(storage.items[INS.SAVE_KEY].length < raw.length / 2, 'about half the size: the 1,456 unsold names are not stored');
    const again = INS.loadGame(storage, scripted());
    assert.equal(again.from, 'save');
    assert.equal(snapshot(again.state), snapshot(S));
  });

  test('a version-2 save and the same save as version 3 end up as the same game', () => {
    const o2 = JSON.parse(readFileSync(new URL('./fixtures/save-v2.json', import.meta.url), 'utf8').trim());
    const viaTwo = INS.loadGame(memoryStorage({ [INS.SAVE_KEY]: JSON.stringify(o2) }), scripted()).state;
    const v3 = INS.migrateV2(o2);
    assert.equal(v3.v, 3);
    assert.equal(snapshot(INS.checkState(INS.migrateV3(v3))), snapshot(viaTwo));
  });

  test('a damaged version-3 save is refused in the words of version 3: names in the box, the vault or the cards, and a box that is missing', () => {
    assert.throws(() => load(o => { o.pool[3].push('Bad-Name'); }), /the saved game is not usable: the tier 3 box holds a name the scorer refuses/);
    assert.throws(() => load(o => { o.vault[5].push('x'.repeat(64)); }), /the tier 5 vault holds a name the scorer refuses/);
    assert.throws(() => load(o => { o.inv.push(o.pool[7][0]); }), /appears twice/);
    assert.throws(() => load(o => { o.vault[7].push('abc'); }), /abc is filed under tier 7/);
    assert.throws(() => load(o => { delete o.pool; }), /the box of names is missing/);
    assert.throws(() => load(o => { o.wallet.ITL = 1; }), /the ITL balance \(1\) does not match its ledger/);
    assert.throws(() => INS.migrateV3({ v: 4 }), /version 3\) cannot be converted: it is not a version 3 save/);
    assert.throws(() => INS.migrateV3(null), /version 3\) cannot be converted/);
  });
});

describe('a whole session keeps the books straight', () => {
  /* 4,000 random moves: open, sell, upgrade, play, top up. After every single one the state must be a
     valid save, each balance must equal its ledger, and every name must still exist exactly once. */
  test('random play: the state is valid, the wallet audited and no name lost or doubled after every move', () => {
    const rng = seeded(2026), S = INS.fresh(rng), packs = [...INS.PACKS];
    let topups = 0;
    const moves = { open: 0, soldOut: 0, sell: 0, upgrade: 0, practice: 0, staked: 0, noFair: 0, topup: 0, days: 0, seasons: 0 };
    for (let step = 0; step < 4000; step++) {
      if (step % 40 === 39) { moves.days++; if (INS.advanceDay(S)) moves.seasons++; }     // a day passes every 40 moves
      const r = rng();
      if (r < 0.45) {
        const p = packs[Math.floor(rng() * packs.length)], n = rng() < 0.5 ? 1 : 10;
        if (INS.canPay(S, 'ITL', p.price * n)) { const res = INS.openPacks(S, p, n, rng); moves.open += res.opened; if (res.opened < n) moves.soldOut++; }
        else { INS.credit(S, 'ITL', 100, 'topup'); topups += 100; moves.topup++; }
      } else if (r < 0.65 && S.inv.length) {
        const count = 1 + Math.floor(rng() * Math.min(5, S.inv.length)), start = Math.floor(rng() * (S.inv.length - count + 1));
        INS.sellCards(S, S.inv.slice(start, start + count)); moves.sell++;
      } else if (r < 0.85) {
        const target = [6, 5, 4, 3][Math.floor(rng() * 4)], have = S.inv.filter(n => INS.tierOf(n) === target + 1);
        if (have.length >= INS.RECIPE[target] && INS.hasNames(S, target)) { INS.upgrade(S, target, have.slice(0, INS.RECIPE[target]), rng); moves.upgrade++; }
      } else if (S.inv.length >= 5) {
        /* wave 2: a match is a Practice match or a staked match at one of the three tables */
        S.squad = rng() < 0.5 ? INS.bestSquad(S) : S.inv.slice(0, 5);
        const tableId = ['t10', 't50', 't250'][Math.floor(rng() * 3)];
        if (rng() < 0.4) { INS.practiceMatch(S, ['easy', 'normal', 'hard'][Math.floor(rng() * 3)], rng); moves.practice++; }
        else {
          if (!INS.canPay(S, 'ITLG', 250)) INS.credit(S, 'ITLG', INS.ITLG.testTopUp, 'topup');
          const found = INS.stakeBlock(S, tableId) ? null : INS.fairOpponent(S, rng);
          if (found) { INS.stakeMatch(S, tableId, found.squad, rng); moves.staked++; } else moves.noFair++;
        }
      }
      INS.checkState(S);
      /* Changed with the pool: the game holds no list of free names, so "every name exists exactly once" is: the player holds no name
         twice (checkState says so too) and every card is a name of the table of scores, which is all that packs and upgrades give out. */
      assert.equal(new Set(S.inv).size, S.inv.length, `step ${step}: a name was doubled`);
      assert.equal(S.inv.filter(n => INS.rankOf(n).common).length, 0, `step ${step}: a card that is not a name of the table`);
      assert.equal(INS.balance(S, 'ITL'), +(20 + topups - S.stats.spent + S.stats.sold).toFixed(4), `step ${step}: ITL does not add up`);
    }
    assert.ok(moves.open > 3000 && moves.sell > 300 && moves.upgrade > 100 && moves.practice > 100 && moves.staked > 150 && moves.seasons >= 3, JSON.stringify(moves));
    assert.equal(S.ledger.length, INS.LEDGER_MAX);
    assert.equal(S.stats.spins, moves.open);
    assert.equal(S.practice.w + S.practice.l, moves.practice);
    assert.deepEqual([S.season.n, S.season.day], [1 + moves.seasons, 1 + moves.days % 28]);
  });
});
