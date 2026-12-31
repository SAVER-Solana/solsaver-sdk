import test from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, sign as edSign } from 'node:crypto';
import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js';
import bs58 from 'bs58';
import { claimDirect } from './direct.mjs';
import { scanHandles } from '../routes.js';

// A position of 1,000 receipts worth 1.2 tokens each, and a second deposit that must not move.
// The proposal is built here by hand, so an error in save.mjs cannot hide in both places.
const user = Keypair.generate(),
  key = () => Keypair.generate().publicKey,
  [
    service,
    thief,
    position,
    reserve,
    other,
    market,
    mint,
    vault,
    receiptMint,
    receiptVault,
  ] = Array.from({ length: 10 }, key),
  SAVE = new PublicKey('So1endDq2YkqhipRh3WViPa8hdiSpxWy6z3Z6tMCpAo'),
  TOKEN = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'),
  ATA = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'),
  SYSTEM = SystemProgram.programId,
  [authority, bump] = PublicKey.findProgramAddressSync(
    [market.toBuffer()],
    SAVE,
  ),
  associated = (who, m) =>
    PublicKey.findProgramAddressSync(
      [who.toBuffer(), TOKEN.toBuffer(), m.toBuffer()],
      ATA,
    )[0],
  own = associated(user.publicKey, mint),
  fees = associated(service, mint),
  receipts = associated(user.publicKey, receiptMint),
  wallet = String(user.publicKey),
  serviceWallet = String(service),
  scanId = 'a'.repeat(48),
  planId = 'b'.repeat(48),
  RENT = 754475,
  FEE = 5000,
  WAD = 10n ** 18n;

const account = (data, owner, lamports = 5_000_000) => ({
  lamports,
  owner: String(owner),
  executable: false,
  data: [data.toString('base64'), 'base64'],
});
function reserveRow() {
  const d = Buffer.alloc(619);
  d[0] = 1;
  market.toBuffer().copy(d, 10);
  mint.toBuffer().copy(d, 42);
  d[74] = 6;
  vault.toBuffer().copy(d, 75);
  d.writeBigUInt64LE(700_000_000n, 171);
  const borrowed = 500_000_000n * WAD;
  d.writeBigUInt64LE(borrowed & ((1n << 64n) - 1n), 179);
  d.writeBigUInt64LE(borrowed >> 64n, 187);
  receiptMint.toBuffer().copy(d, 227);
  d.writeBigUInt64LE(1_000_000_000n, 259);
  receiptVault.toBuffer().copy(d, 267);
  return account(d, SAVE);
}
function positionRow(deposits, { owner = user.publicKey, borrows = 0 } = {}) {
  const d = Buffer.alloc(1300);
  d[0] = 1;
  market.toBuffer().copy(d, 10);
  owner.toBuffer().copy(d, 42);
  d[202] = deposits.length;
  d[203] = borrows;
  deposits.forEach(([r, units], i) => {
    r.toBuffer().copy(d, 204 + 88 * i);
    d.writeBigUInt64LE(units, 236 + 88 * i);
  });
  return account(d, SAVE);
}
function marketRow() {
  const d = Buffer.alloc(290);
  d[0] = 1;
  d[1] = bump;
  TOKEN.toBuffer().copy(d, 66);
  return account(d, SAVE);
}
function tokenRow(m, owner, amount) {
  const d = Buffer.alloc(165);
  m.toBuffer().copy(d, 0);
  owner.toBuffer().copy(d, 32);
  d.writeBigUInt64LE(amount, 64);
  d[108] = 1;
  return account(d, TOKEN, RENT);
}
const plain = (lamports) => account(Buffer.alloc(0), SYSTEM, lamports);
const meta = (pubkey, isWritable = false, isSigner = false) => ({
  pubkey,
  isWritable,
  isSigner,
});
const ix = (programId, keys, data) =>
  new TransactionInstruction({ programId, keys, data: Buffer.from(data) });
const u64 = (n) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n);
  return b;
};

const claimed = 1_200_000n,
  cut = 36_000n,
  net = claimed - cut;
function proposal() {
  const me = user.publicKey,
    create = (who, target, m, data) =>
      ix(
        ATA,
        [
          meta(me, true, true),
          meta(target, true),
          meta(who),
          meta(m),
          meta(SYSTEM),
          meta(TOKEN),
        ],
        data,
      ),
    transfer = (target, n) =>
      ix(
        TOKEN,
        [
          meta(own, true),
          meta(mint),
          meta(target, true),
          meta(me, false, true),
        ],
        [12, ...u64(n), 6],
      );
  const instructions = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 200000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 0 }),
    create(me, own, mint, [1]),
    create(me, receipts, receiptMint, []),
    ix(
      SAVE,
      [
        meta(receiptVault, true),
        meta(receipts, true),
        meta(reserve, true),
        meta(position, true),
        meta(market, true),
        meta(authority),
        meta(own, true),
        meta(receiptMint, true),
        meta(vault, true),
        meta(me, false, true),
        meta(me, false, true),
        meta(TOKEN),
        meta(reserve, true),
        meta(other, true),
      ],
      [15, ...u64(1_000_000n)],
    ),
    ix(
      TOKEN,
      [meta(receipts, true), meta(me, true), meta(me, false, true)],
      [9],
    ),
    create(service, fees, mint, [1]),
    transfer(fees, cut),
    transfer(own, net),
  ];
  return {
    id: planId,
    expiresAt: Date.now() + 60000,
    wallet,
    serviceWallet,
    kind: 'save-withdraw',
    accounts: [String(position), String(reserve)],
    feeMode: 'claimed-tokens',
    advanceLamports: 0,
    serviceFeeBps: 300,
    networkFeeLamports: FEE,
    accountDepositLamports: 2 * RENT,
    customerSolChangeLamports: -FEE - 2 * RENT,
    computeUnitLimit: 200000,
    computeUnitPriceMicroLamports: 0,
    assets: [
      {
        mint: String(mint),
        program: String(TOKEN),
        decimals: 6,
        claimedRaw: String(claimed),
        customerNetRaw: String(net),
        serviceDebitRaw: String(cut),
        serviceNetRaw: String(cut),
        serviceTransferFeeRaw: '0',
        userAccount: String(own),
        serviceAccount: String(fees),
      },
    ],
    instructions,
  };
}
const seal = ({ instructions, ...plan }) => ({
  ...plan,
  transaction: new Transaction({
    feePayer: user.publicKey,
    recentBlockhash: String(SYSTEM),
  })
    .add(...instructions)
    .serialize({ requireAllSignatures: false, verifySignatures: false })
    .toString('base64'),
});

function setup({ plan = (p) => p, before = {}, after = {}, err = null } = {}) {
  const state = {
      [wallet]: plain(10_000_000),
      [serviceWallet]: plain(1_000_000),
      [position]: positionRow([
        [reserve, 1_000_000n],
        [other, 7n],
      ]),
      [reserve]: reserveRow(),
      [market]: marketRow(),
      ...before,
    },
    done = {
      ...state,
      [wallet]: plain(10_000_000 - FEE - 2 * RENT),
      [position]: positionRow([[other, 7n]]),
      // A little interest arrived on the way and belongs to the customer.
      [own]: tokenRow(mint, user.publicKey, net + 25n),
      [fees]: tokenRow(mint, service, cut),
      ...after,
    },
    calls = { signed: 0, submitted: 0, plans: [] };
  const signing = createPrivateKey({
    key: Buffer.concat([
      Buffer.from('302e020100300506032b657004220420', 'hex'),
      Buffer.from(user.secretKey.subarray(0, 32)),
    ]),
    format: 'der',
    type: 'pkcs8',
  });
  let signature;
  const fetcher = async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : null,
      reply = (v) => new Response(JSON.stringify(v));
    if (url.endsWith('/plans')) {
      calls.plans.push(body);
      return reply(seal(plan(proposal())));
    }
    if (url.endsWith('/submit')) {
      calls.submitted++;
      return reply({
        status: 'finalized',
        signature,
        settlement: { matched: true },
      });
    }
    const rows = (from, keys) => keys.map((k) => from[k] ?? null);
    const result = {
      getGenesisHash: () => '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
      getMultipleAccounts: ([keys]) => ({
        context: { slot: 100 },
        value: rows(state, keys),
      }),
      getMinimumBalanceForRentExemption: () => RENT,
      getFeeForMessage: () => ({ value: FEE }),
      simulateTransaction: ([, { accounts }]) => ({
        value: { err, accounts: err ? null : rows(done, accounts.addresses) },
      }),
      getSignatureStatuses: () => ({
        value: [{ confirmationStatus: 'finalized', err: null }],
      }),
    }[body.method](body.params);
    return reply({ jsonrpc: '2.0', id: 1, result });
  };
  const report = {
    wallet,
    claims: [],
    saveDeposits: [
      {
        kind: 'save-withdraw',
        account: String(position),
        reserve: String(reserve),
        receipt: false,
      },
    ],
  };
  scanHandles.set(report, scanId);
  const signer = {
    address: wallet,
    signTransactions: async ([t]) => {
      calls.signed++;
      const s = edSign(null, Buffer.from(t.messageBytes), signing);
      signature = bs58.encode(s);
      return [{ [wallet]: s }];
    },
  };
  const run = (extra = {}) =>
    claimDirect({
      report,
      signer,
      rpc: 'https://rpc.example.com/',
      serviceWallet,
      kinds: ['save-withdraw'],
      maxFeeBps: 300,
      fetcher,
      wait: async () => {},
      ...extra,
    });
  return { run, calls };
}

test('a Save deposit is rebuilt, simulated and withdrawn in its own token', async () => {
  const { run, calls } = setup(),
    [row] = await run();
  assert.equal(row.state, 'settled', row.reason);
  assert.deepEqual(
    [row.netRaw, row.serviceRaw, row.decimals, row.partial, row.reserve],
    [String(net), String(cut), 6, false, String(reserve)],
  );
  assert.equal(row.depositLamports, 2 * RENT);
  assert.deepEqual(calls.plans[0].accounts, [
    String(position),
    String(reserve),
  ]);
  assert.deepEqual([calls.signed, calls.submitted], [1, 1]);
});

test('Save deposits are claimed only when named', async () => {
  const { run, calls } = setup();
  assert.deepEqual(await run({ kinds: undefined }), []);
  assert.equal(calls.plans.length, 0);
  await assert.rejects(run({ maxFeeBps: 299 }), /FEE_LIMIT/);
  assert.equal(calls.signed, 0);
});

test('every altered proposal is refused before signing', async () => {
  const save = (p) => p.instructions.find((i) => i.programId.equals(SAVE)),
    stolen = associated(thief, mint),
    set = (change) => (p) => ({ ...p, ...change }),
    asset = (change) => (p) => ({
      ...p,
      assets: [{ ...p.assets[0], ...change }],
    }),
    edit = (change) => (p) => (change(p), p);
  const cases = {
    'service share to another wallet': edit((p) => {
      p.instructions.at(-2).keys[2].pubkey = stolen;
    }),
    'a larger service share': edit((p) => {
      p.instructions.at(-2).data.writeBigUInt64LE(cut + 1n, 1);
    }),
    'the payout to another wallet': edit((p) => {
      save(p).keys[6].pubkey = stolen;
    }),
    'another vault': edit((p) => {
      save(p).keys[8].pubkey = thief;
    }),
    'another authority': edit((p) => {
      save(p).keys[5].pubkey = thief;
    }),
    'more than the deposit': edit((p) => {
      save(p).data.writeBigUInt64LE(1_000_001n, 1);
    }),
    'another Save instruction': edit((p) => {
      save(p).data[0] = 14;
    }),
    'no pinned minimum': edit((p) => p.instructions.pop()),
    'the temporary account closed to another wallet': edit((p) => {
      p.instructions.at(-4).keys[1].pubkey = thief;
    }),
    'an extra SOL transfer': edit((p) =>
      p.instructions.splice(
        3,
        0,
        SystemProgram.transfer({
          fromPubkey: user.publicKey,
          toPubkey: thief,
          lamports: 1,
        }),
      ),
    ),
    'an extra token approval': edit((p) =>
      p.instructions.splice(
        -1,
        0,
        ix(
          TOKEN,
          [meta(own, true), meta(thief), meta(user.publicKey, false, true)],
          [4, ...u64(1n)],
        ),
      ),
    ),
    'another recipient': set({ serviceWallet: String(thief) }),
    'another kind': set({ kind: 'stake-withdraw' }),
    'an advance': set({ advanceLamports: 1 }),
    'a sponsor': set({ sponsored: true }),
    'another fee mode': set({ feeMode: 'sol' }),
    'a rate above the limit': set({ serviceFeeBps: 301 }),
    'a different SOL cost': set({ customerSolChangeLamports: -FEE }),
    'another mint': asset({ mint: String(thief) }),
    'other decimals': asset({ decimals: 9 }),
    'a different net': asset({ customerNetRaw: '1' }),
    'a hidden transfer fee': asset({ serviceTransferFeeRaw: '1' }),
  };
  for (const [name, plan] of Object.entries(cases)) {
    const { run, calls } = setup({ plan });
    await assert.rejects(
      run(),
      /MESSAGE_CHANGED|VERIFICATION_FAILED|FEE_LIMIT/,
      name,
    );
    assert.deepEqual([calls.signed, calls.submitted], [0, 0], name);
  }
});

test('a simulation that does anything else is never signed', async () => {
  const pos = (deposits, options) => ({
      [position]: positionRow(deposits, options),
    }),
    rest = [[other, 7n]];
  const cases = {
    'less SOL left': { [wallet]: plain(10_000_000 - FEE - 2 * RENT - 1) },
    'the service wallet gains SOL': { [serviceWallet]: plain(1_000_001) },
    'less arrives': { [own]: tokenRow(mint, user.publicKey, net - 1n) },
    'far more arrives': { [own]: tokenRow(mint, user.publicKey, net * 2n) },
    'the share differs': { [fees]: tokenRow(mint, service, cut + 1n) },
    'the receiving account changes owner': {
      [own]: tokenRow(mint, thief, net),
    },
    'another deposit shrinks': pos([[other, 6n]]),
    'another deposit disappears': pos([]),
    'a loan appears': pos(rest, { borrows: 1 }),
    'the position changes owner': pos(rest, { owner: thief }),
    'nothing left the deposit': pos([[reserve, 1_000_000n], ...rest]),
    'the temporary account stays open': {
      [receipts]: tokenRow(receiptMint, user.publicKey, 0n),
    },
  };
  for (const [name, after] of Object.entries(cases)) {
    const { run, calls } = setup({ after });
    await assert
      .rejects(run(), /SIMULATION_MISMATCH/, name)
      .catch(async (e) => {
        const [row] = await run();
        assert.equal(row?.reason, 'ACCOUNT_CHANGED', name + ': ' + e.message);
      });
    assert.deepEqual([calls.signed, calls.submitted], [0, 0], name);
  }
});

test('ordinary changes skip the deposit instead of stopping the run', async () => {
  const cases = [
    [{ before: { [position]: positionRow([[other, 7n]]) } }, 'ACCOUNT_CHANGED'],
    [
      { before: { [own]: tokenRow(mint, user.publicKey, 5n) } },
      'ACCOUNT_CHANGED',
    ],
    [
      {
        before: {
          [position]: positionRow([[reserve, 1_000_000n]], { borrows: 1 }),
        },
      },
      'SAVE_LOAN',
    ],
    [{ err: { InstructionError: [4, { Custom: 54 }] } }, 'SAVE_UNAVAILABLE'],
  ];
  for (const [options, reason] of cases) {
    const { run, calls } = setup(options),
      [row] = await run();
    assert.deepEqual([row.state, row.reason], ['skipped', reason]);
    assert.equal(calls.signed, 0);
  }
});
