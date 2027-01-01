import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { orderBookAction, orderBookKeys } from './order-books.mjs';
import { findDeposits } from '../deposits.js';

// Recorded from the real OpenBook v1 program in a local runtime: an account with a settled sale
// ("one"), and one with two open orders as well ("two"). The keys were made for the recording.
const recorded = JSON.parse(
  readFileSync(new URL('./order-book.fixture.json', import.meta.url), 'utf8'),
);
const clone = (v) => JSON.parse(JSON.stringify(v));
async function load(name, change = () => {}) {
  const s = clone(recorded[name]);
  const p = {
    wallet: s.plan.wallet,
    serviceWallet: s.plan.serviceWallet,
    claim: {
      kind: 'openorders-settle',
      account: s.plan.accounts[0],
      source: 'openbook-v1',
    },
    feeBps: 1000,
    maxNetworkLamports: 100000,
  };
  // The list only depends on the account and its market, the third and fourth row.
  const keys = await orderBookKeys(p, async ([key]) => [
    key === p.claim.account ? s.before[2] : s.before[3],
  ]);
  change(s, p);
  return {
    s,
    keys,
    build: () =>
      orderBookAction(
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

test('the rebuilt transaction matches what the server proposed, byte for byte', async () => {
  for (const [name, tokens] of [
    ['one', 1],
    ['two', 2],
  ]) {
    const { s, build } = await load(name),
      action = build();
    assert.equal(action.result.assets.length, tokens);
    assert.deepEqual(
      action.result.assets.map((a) => a.netRaw),
      s.plan.assets.map((a) => a.customerNetRaw),
    );
    assert.equal(action.matches(s.before, s.after), true);
  }
});

test('a proposal that differs from the account on the caller RPC is refused', async () => {
  const cases = {
    VERIFICATION_FAILED: [
      (s) => (s.plan.wallet = s.plan.serviceWallet),
      (s) => (s.plan.kind = 'openorders-close'),
      (s) => (s.plan.assets[0].customerNetRaw = '1'),
      (s) => (s.plan.assets[0].serviceAccount = s.plan.assets[0].userAccount),
      (s) => (s.plan.customerSolChangeLamports -= 1),
      (s) => (s.plan.computeUnitLimit += 100000),
      (s) => (s.plan.sponsored = true),
    ],
    ACCOUNT_CHANGED: [
      (s) => poke(s.before[2], 101, 5n),
      (s) => (s.plan.accountDepositLamports = 0),
      (s) => (s.before[2].owner = s.plan.wallet),
      (s) => (s.before[3] = null),
    ],
    MESSAGE_CHANGED: [
      // Another side of the book than the order is on, which the proposal does not have.
      (s) => {
        const d = Buffer.from(s.before[2].data[0], 'base64');
        d[125] ^= 0xff;
        s.before[2].data[0] = d.toString('base64');
      },
    ],
  };
  for (const [code, changes] of Object.entries(cases))
    for (const change of changes) {
      const { build } = await load('two', change);
      assert.throws(build, { message: code }, String(change));
    }
  const { keys } = await load('one');
  assert.equal(keys.list.length, 12);
  await assert.rejects(
    orderBookKeys(
      { wallet: keys.list[0], serviceWallet: keys.list[1], claim: { source: 'x' } },
      async () => [],
    ),
    /VERIFICATION_FAILED/,
  );
});

test('a simulation that pays less, more or someone else is refused', async () => {
  // wallet, service, account, market, two mints, two vaults, two own, two service accounts
  const changes = [
    (a) => (a[0].lamports -= 1),
    (a) => (a[1].lamports += 1),
    (a) => (a[2].lamports -= 1),
    (a) => poke(a[2], 45, 1n),
    (a) => poke(a[2], 85, 1n),
    (a) => poke(a[6], 64, -1n),
    (a) => poke(a[8], 64, -1n),
    (a) => poke(a[9], 32, 1n),
    (a) => poke(a[10], 64, 1n),
    (a) => (a[9] = null),
  ];
  for (const change of changes) {
    const { s, build } = await load('two'),
      action = build();
    change(s.after);
    let ok;
    try {
      ok = action.matches(s.before, s.after);
    } catch {
      ok = false;
    }
    assert.equal(ok, false, String(change));
  }
});

test('the scan lists them apart from SOL claims, and leaves out what cannot be collected', () => {
  const row = { ...recorded.two.finding };
  const { deposits, saveDeposits } = findDeposits({
    'openbook-v1': {
      findings: [
        row,
        { ...row, withdrawable: undefined },
        { ...row, deposits: [] },
        { ...row, deposits: [{ ...row.deposits[0], estimatedRaw: '0' }] },
        null,
      ],
    },
    'serum-v3': { findings: null },
  });
  assert.equal(saveDeposits.length, 0);
  assert.equal(deposits.length, 1);
  assert.deepEqual(
    [deposits[0].kind, deposits[0].source, deposits[0].openOrders],
    ['openorders-settle', 'openbook-v1', 2],
  );
  assert.equal(typeof deposits[0].assets[1].estimatedRaw, 'bigint');
  assert.deepEqual(findDeposits({}), { saveDeposits: [], deposits: [] });
});
