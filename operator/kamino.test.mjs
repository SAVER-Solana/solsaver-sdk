import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { kaminoAction, kaminoKeys } from './kamino.mjs';
import { transferFeeSet } from './tokens.mjs';
import { findDeposits } from '../deposits.js';

// Recorded from the real Kamino Lend program in a local runtime: a position with one classic deposit
// ("one"), and one with a Token-2022 deposit and another that stays ("two"). The keys were made for
// the recording, the pools are public mainnet accounts.
const recorded = JSON.parse(
  readFileSync(new URL('./kamino.fixture.json', import.meta.url), 'utf8'),
);
const clone = (v) => JSON.parse(JSON.stringify(v));
async function load(name, change = () => {}) {
  const s = clone(recorded[name]);
  const p = {
    wallet: s.plan.wallet,
    serviceWallet: s.plan.serviceWallet,
    claim: {
      kind: 'kamino-withdraw',
      account: s.plan.accounts[0],
      reserve: s.plan.accounts[1],
    },
    feeBps: 300,
    maxNetworkLamports: 100000,
  };
  // The list only depends on the pool, the fourth row.
  const keys = await kaminoKeys(p, async () => [s.before[3]]);
  change(s, p);
  return {
    s,
    build: () =>
      kaminoAction(
        p,
        s.plan,
        keys,
        s.before,
        s.rent,
        s.plan.networkFeeLamports,
      ),
  };
}
const poke = (row, offset, by) => {
  const d = Buffer.from(row.data[0], 'base64');
  d.writeBigUInt64LE(d.readBigUInt64LE(offset) + by, offset);
  row.data[0] = d.toString('base64');
};
const flag = (row, offset, value) => {
  const d = Buffer.from(row.data[0], 'base64');
  d[offset] = value;
  row.data[0] = d.toString('base64');
};

test('the rebuilt transaction matches what the server proposed, byte for byte', async () => {
  for (const [name, returned] of [
    ['one', 24165120],
    ['two', 0],
  ]) {
    const { s, build } = await load(name),
      action = build();
    assert.equal(action.result.netRaw, s.plan.assets[0].customerNetRaw);
    assert.equal(action.result.returnedLamports, returned);
    assert.equal(action.result.partial, false);
    assert.equal(action.matches(s.before, s.after), true);
  }
});
test('a changed plan is refused', async () => {
  for (const change of [
    { serviceWallet: recorded.one.plan.wallet },
    { kind: 'save-withdraw' },
    { feeMode: 'sol' },
    { sponsored: true },
    { advanceLamports: 1 },
    { serviceFeeBps: 299 },
    { returnedLamports: undefined },
    { returnedLamports: 1 },
    { customerSolChangeLamports: 0 },
    { accounts: [recorded.one.plan.accounts[0]] },
    { assets: [] },
  ]) {
    const { build } = await load('one', (s) => Object.assign(s.plan, change));
    assert.throws(build, /VERIFICATION_FAILED/, JSON.stringify(change));
  }
  const { build } = await load('two', (s) => {
    // Two new Token-2022 accounts never cost this much.
    s.plan.accountDepositLamports += 9_000_000;
    s.plan.customerSolChangeLamports -= 9_000_000;
  });
  assert.throws(build, /ACCOUNT_CHANGED/);
});
test('a loan, another owner or a position on the move is left alone', async () => {
  for (const [change, code] of [
    [(row) => flag(row, 2287, 1), /KAMINO_LOAN/],
    [(row) => flag(row, 2324, 1), /ACCOUNT_CHANGED/],
    [(row) => poke(row, 64, 1n), /ACCOUNT_CHANGED/],
    [(row) => poke(row, 32, 1n), /ACCOUNT_CHANGED/],
    [(row) => (row.owner = recorded.one.plan.wallet), /ACCOUNT_CHANGED/],
  ]) {
    const { build } = await load('one', (s) => change(s.before[2]));
    assert.throws(build, code);
  }
});
test('a simulation that does anything else is not accepted', async () => {
  const open = (s) => clone(s.before[2]);
  for (const [name, change] of [
    ['one', (s) => (s.after[0].lamports -= 1)],
    ['one', (s) => (s.after[1].lamports += 1)],
    ['one', (s) => (s.after[2] = open(s))],
    ['one', (s) => poke(s.after[4], 64, -1_000_000n)],
    ['one', (s) => poke(s.after[4], 64, 1_000_000_000n)],
    ['one', (s) => poke(s.after[5], 64, 1n)],
    // The other deposit stays: its amount, the position's SOL and its owner are untouched.
    ['two', (s) => (s.after[2] = null)],
    ['two', (s) => (s.after[2].lamports -= 1)],
    ['two', (s) => (s.after[2] = open(s))],
    ['two', (s) => poke(s.after[2], 264, -1n)],
    ['two', (s) => poke(s.after[2], 96, 1n)],
    ['two', (s) => flag(s.after[2], 2287, 1)],
  ]) {
    const { s, build } = await load(name),
      action = build();
    change(s);
    assert.equal(action.matches(s.before, s.after), false, String(change));
  }
});
test('the transfer-fee extension is found in the mint itself', () => {
  assert.equal(transferFeeSet(recorded.two.before[6]), true);
  const plain = clone(recorded.two.before[6]);
  plain.data[0] = Buffer.from(plain.data[0], 'base64')
    .subarray(0, 82)
    .toString('base64');
  assert.equal(transferFeeSet(plain), false);
});
test('a full scan lists deposits without a loan, apart from the Save list', () => {
  const finding = recorded.two.finding,
    found = (extra) =>
      findDeposits({
        'kamino-obligations': {
          findings: [{ ...finding, hasDebt: false, ...extra }],
        },
      });
  const { deposits, saveDeposits } = found();
  assert.equal(saveDeposits.length, 0);
  assert.deepEqual(
    deposits.map((d) => [d.kind, d.reserve, typeof d.estimatedRaw]),
    finding.deposits.map((d) => ['kamino-withdraw', d.reserve, 'bigint']),
  );
  assert.deepEqual(found({ hasDebt: true }).deposits, []);
  assert.deepEqual(found({ deposits: undefined }).deposits, []);
});

test('every retry checks the fresh position even if this withdrawal closes it', async () => {
  for (const change of [
    (row) => flag(row, 2287, 1),
    (row) => flag(row, 2324, 1),
    (row) => poke(row, 64, 1n),
    (row) => poke(row, 32, 1n),
  ]) {
    const { s, build } = await load('one');
    const action = build();
    const fresh = clone(s.before);
    change(fresh[2]);
    assert.equal(action.matches(fresh, s.after), false);
  }
});
