import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  Keypair,
  ComputeBudgetProgram,
  SystemProgram,
  Transaction,
  AddressLookupTableProgram,
  StakeProgram,
  VoteProgram,
} from '@solana/web3.js';
import bs58 from 'bs58';
import { recoverOne, capabilities } from './index.mjs';
import { action, verify, hash } from './verify.mjs';
import { expectedModules, autoRecover } from '../index.js';
const user = Keypair.generate(),
  key = Keypair.generate().publicKey,
  recipient = Keypair.generate().publicKey,
  wallet = String(user.publicKey),
  account = String(key),
  serviceWallet = String(recipient);
const d = Buffer.alloc(56);
d.writeUInt32LE(1);
d.writeBigUInt64LE(1n, 4);
d[21] = 1;
user.publicKey.toBuffer().copy(d, 22);
const src = {
  owner: String(AddressLookupTableProgram.programId),
  lamports: 2000000,
  executable: false,
  data: [d.toString('base64'), 'base64'],
};
const p = {
  kind: 'lut-close',
  wallet,
  account,
  serviceWallet,
  retired: true,
  dataHash: hash(d),
  grossLamports: 2000000,
  feeBps: 2000,
  maxServiceLamports: 400000,
  minNetLamports: 1000000,
  maxNetworkLamportsPerDay: 10000,
  maxNetworkLamportsPerRun: 5000,
  expiresAt: Date.now() + 120000,
};
const ix = AddressLookupTableProgram.closeLookupTable({
  lookupTable: key,
  authority: user.publicKey,
  recipient: user.publicKey,
});
function build(toPubkey = recipient) {
  const tx = new Transaction({
    feePayer: user.publicKey,
    recentBlockhash: String(Keypair.generate().publicKey),
  }).add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 100000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 0 }),
    ix,
    SystemProgram.transfer({
      fromPubkey: user.publicKey,
      toPubkey,
      lamports: 399000,
    }),
  );
  return {
    tx,
    plan: {
      id: 'b'.repeat(48),
      expiresAt: p.expiresAt,
      accounts: [account],
      wallet,
      serviceWallet,
      kind: p.kind,
      advanceLamports: 0,
      serviceFeeBps: 2000,
      grossLamports: 2000000,
      networkFeeLamports: 5000,
      customerNetLamports: 1596000,
      serviceFeeLamports: 399000,
      computeUnitLimit: 100000,
      computeUnitPriceMicroLamports: 0,
      transaction: tx
        .serialize({ requireAllSignatures: false })
        .toString('base64'),
    },
  };
}
test('exact reconstruction, cooldown, redirected service and limits', () => {
  assert.equal(capabilities().length, 42);
  assert.equal(
    verify(p, build().plan, action(p, src, 1, 999), 5000).net,
    1596000,
  );
  assert.throws(() => action(p, src, 1, 514));
  assert.throws(
    () => verify(p, build(Keypair.generate().publicKey).plan, ix, 5000),
    /MESSAGE_CHANGED/,
  );
  assert.throws(
    () => verify({ ...p, maxServiceLamports: 0 }, build().plan, ix, 5000),
    /NET_LIMIT/,
  );
  assert.throws(
    () => action(p, { ...src, lamports: 123 }, 1, 999),
    /SOURCE_CHANGED/,
  );
});
for (const [kind, owner, len] of [
  ['nonce', String(SystemProgram.programId), 80],
  ['stake-withdraw', String(StakeProgram.programId), 200],
  ['buffer-close', 'BPFLoaderUpgradeab1e11111111111111111111111', 40],
  ['wsol-unwrap', 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 165],
]) {
  test(
    kind + ' rejects modified authority, active state or missing permission',
    () => {
      const b = Buffer.alloc(len),
        u = user.publicKey.toBuffer();
      if (len === 80) {
        b.writeUInt32LE(1);
        b.writeUInt32LE(1, 4);
        u.copy(b, 8);
      }
      if (len === 200) {
        b.writeUInt32LE(2);
        u.copy(b, 12);
        u.copy(b, 44);
        b.writeBigUInt64LE(1n, 172);
      }
      if (len === 40) {
        b.writeUInt32LE(1);
        b[4] = 1;
        u.copy(b, 5);
      }
      if (len === 165) {
        bs58
          .decode('So11111111111111111111111111111111111111112')
          .forEach((v, i) => (b[i] = v));
        u.copy(b, 32);
        b[108] = 1;
        b[109] = 1;
      }
      const check = (approved = true) =>
        action(
          {
            ...p,
            kind,
            dataHash: hash(b),
            noPendingNonceTransactions: approved,
          },
          { ...src, owner, data: [b.toString('base64'), 'base64'] },
          2,
          999,
        );
      assert.equal(String(check().programId), owner);
      if (len === 80) assert.throws(() => check(false));
      if (len === 200) b.writeBigUInt64LE(2n, 172);
      else b.fill(0);
      assert.throws(() => check());
    },
  );
}
test('preview, local signature verification, lost response, blocking bulk, finalized restart, no duplicate', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'direct-'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  let submits = 0,
    signs = 0,
    signed,
    signature,
    final = false;
  const { plan } = build();
  const opts = {
    stateDir,
    policy: p,
    integrationKey: 'ss_' + 'a'.repeat(64),
    rpc: 'https://rpc.test',
    withIdleWallet: (run) => run([{ account, kind: p.kind }]),
    signer: {
      address: wallet,
      signTransactions: async ([tx]) => {
        signs++;
        const s = Transaction.from(Buffer.from(plan.transaction, 'base64'));
        assert.deepEqual(Buffer.from(tx.messageBytes), s.serializeMessage());
        s.partialSign(user);
        return [{ [wallet]: s.signature }];
      },
    },
  };
  const before = [
    { lamports: 10000000, executable: false },
    { lamports: 3000000, executable: false },
    src,
  ];
  const after = [{ lamports: 11596000 }, { lamports: 3399000 }, null];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const data = JSON.parse(init.body || '{}');
    if (url === opts.rpc) {
      let result;
      switch (data.method) {
        case 'getGenesisHash':
          result = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
          break;
        case 'getMultipleAccounts':
          result = { context: { slot: 999 }, value: before };
          break;
        case 'getAccountInfo':
          result = { value: src };
          break;
        case 'getFeeForMessage':
          result = { value: 5000 };
          break;
        case 'simulateTransaction':
          assert.equal(data.params[0], plan.transaction);
          result = { value: { err: null, accounts: after } };
          break;
        case 'getTransaction': {
          const keys = Transaction.from(Buffer.from(signed, 'base64'))
            .compileMessage()
            .accountKeys.map(String);
          const bals = (arr) =>
            keys.map(
              (k) =>
                arr[[wallet, serviceWallet, account].indexOf(k)]?.lamports ?? 0,
            );
          result = final
            ? {
                transaction: [signed, 'base64'],
                meta: {
                  err: null,
                  fee: 5000,
                  preBalances: bals(before),
                  postBalances: bals(after),
                },
              }
            : null;
          break;
        }
        default:
          throw Error('unexpected rpc');
      }
      return Response.json({ id: 1, result });
    }
    if (url.endsWith('/release')) return Response.json({});
    if (url.endsWith('/api/scans'))
      return Response.json({
        wallet,
        id: 'a'.repeat(48),
        quickStatus: 'complete',
        quick: {
          wallet,
          complete: true,
          scannedAt: new Date().toISOString(),
          accounts: [],
        },
        deepStatus: 'complete',
        history: { status: 'complete', errors: [], nonces: [], findings: [] },
        protocols: {
          status: 'complete',
          modules: Object.fromEntries(
            expectedModules.map((n) => [
              n,
              {
                status: 'complete',
                findings:
                  n === 'lookup-table-authority'
                    ? [{ account, closable: true }]
                    : [],
              },
            ]),
          ),
        },
      });
    if (url.endsWith('/plans')) return Response.json(plan);
    if (url.endsWith('/submit')) {
      submits++;
      signed = data.transaction;
      signature = bs58.encode(
        Transaction.from(Buffer.from(signed, 'base64')).signature,
      );
      throw Error('lost');
    }
    if (url.endsWith('/status'))
      return Response.json({ signature, settlement: { matched: true } });
    throw Error('unexpected');
  });
  assert.equal((await recoverOne(opts)).state, 'preview');
  assert.equal(signs, 0);
  opts.policy = { ...p, execute: true };
  await assert.rejects(recoverOne(opts), /lost/);
  assert.equal((await recoverOne(opts)).state, 'held');
  await assert.rejects(
    autoRecover({
      ...opts,
      policy: {
        ...p,
        execute: false,
        maxFeeBps: 1000,
        minEstimatedNetLamports: 1n,
        minBatchNetLamports: 1n,
        maxNetworkLamportsPerRun: 5000n,
        maxNetworkLamportsPerDay: 10000n,
      },
    }),
    /DIRECT_SETTLEMENT_PENDING/,
  );
  final = true;
  assert.equal((await recoverOne(opts)).state, 'settled');
  await assert.rejects(recoverOne(opts), /GRANT_SPENT/);
  assert.equal(signs, 1);
  assert.equal(submits, 1);
});

import { main } from './cli.mjs';
import { runRetired } from './index.mjs';
test('CLI defaults fail closed and maps the complete registry', async () => {
  const rows = await main(['coverage']);
  assert.deepEqual(
    rows.map((r) => r.name),
    expectedModules,
  );
  assert.equal(rows.filter((r) => r.mode === 'bulk').length, 2);
  assert.equal(rows.filter((r) => r.mode === 'manual-or-inventory').length, 23);
  await assert.rejects(main(['execute', 'relative.json']), /USAGE/);
  await assert.rejects(main(['preview', '/tmp/x.json', '--execute']), /USAGE/);
  await assert.rejects(runRetired({}, { intervalMs: 0 }), /INVALID_INTERVAL/);
});

test('priority fee is included in the exact service split and local cap', () => {
  const { tx, plan } = build();
  tx.instructions[0] = ComputeBudgetProgram.setComputeUnitLimit({
    units: 14400,
  });
  tx.instructions[1] = ComputeBudgetProgram.setComputeUnitPrice({
    microLamports: 5000,
  });
  tx.instructions[3] = SystemProgram.transfer({
    fromPubkey: user.publicKey,
    toPubkey: recipient,
    lamports: 398985,
  });
  Object.assign(plan, {
    computeUnitLimit: 14400,
    computeUnitPriceMicroLamports: 5000,
    networkFeeLamports: 5072,
    serviceFeeLamports: 398985,
    customerNetLamports: 1595943,
    transaction: tx
      .serialize({ requireAllSignatures: false })
      .toString('base64'),
  });
  assert.throws(() => verify(p, plan, ix, 5072), /NETWORK_LIMIT/);
  const allowed = { ...p, maxNetworkLamportsPerRun: 5072 };
  assert.equal(verify(allowed, plan, ix, 5072).net, 1595943);
  assert.throws(() => verify(allowed, plan, ix, 5000));
});

function voteData({
  tag = 2,
  withdrawer = user.publicKey,
  credits = [1000n, 1001n],
  slot = 400000000n,
} = {}) {
  const u64 = (n) => {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(n);
    return b;
  };
  return Buffer.concat([
    Buffer.from([tag, 0, 0, 0]),
    Buffer.alloc(32, 7),
    withdrawer.toBuffer(),
    tag === 3 ? Buffer.alloc(77) : Buffer.from([10]),
    u64(1n),
    ...(tag === 1 ? [] : [Buffer.from([0])]),
    u64(slot),
    Buffer.from([1, 0, 0, 0]),
    Buffer.from([1]),
    u64(slot - 32n),
    u64(1n),
    Buffer.alloc(40, 9),
    ...(tag === 3 ? [] : [Buffer.alloc(1545)]),
    u64(BigInt(credits.length)),
    ...credits.flatMap((e) =>
      e === 0xffffffffffffffffn
        ? [u64(e), u64(e), u64(e)]
        : [u64(e), u64(5n), u64(4n)],
    ),
    u64(slot),
    u64(1700000000n),
  ]);
}
test('vote-withdraw closes only a retired validator of this wallet, for the whole balance', () => {
  const epoch = 1122,
    slot = 484780965,
    run = (data, extra = {}, at = slot) =>
      action(
        { ...p, kind: 'vote-withdraw', dataHash: hash(data), ...extra },
        {
          ...src,
          owner: String(VoteProgram.programId),
          data: [data.toString('base64'), 'base64'],
        },
        epoch,
        at,
      );
  for (const tag of [1, 2, 3]) {
    const ix = run(voteData({ tag }));
    assert.equal(ix.data.readUInt32LE(0), 3);
    assert.equal(Number(ix.data.readBigUInt64LE(4)), src.lamports);
    assert(ix.keys[1].pubkey.equals(user.publicKey));
    assert(ix.keys[2].isSigner && ix.keys[2].pubkey.equals(user.publicKey));
  }
  run(voteData({ tag: 3, credits: [1000n, 0xffffffffffffffffn, 1001n] }));
  // Still voting without credits, recent credits, never voted: all refused.
  assert.throws(
    () => run(voteData({ slot: BigInt(slot) - 10n })),
    /VALIDATOR_NOT_RETIRED/,
  );
  assert.throws(
    () => run(voteData({ credits: [1110n] })),
    /VALIDATOR_NOT_RETIRED/,
  );
  // Two weeks of silence is not a month: epochs are about one day.
  assert.throws(
    () => run(voteData({ slot: BigInt(slot) - 16n * 432000n })),
    /VALIDATOR_NOT_RETIRED/,
  );
  assert.throws(
    () => run(voteData({ credits: [1106n] })),
    /VALIDATOR_NOT_RETIRED/,
  );
  assert.throws(() => run(voteData({ credits: [] })), /VALIDATOR_NOT_RETIRED/);
  assert.throws(
    () => run(voteData({ withdrawer: recipient })),
    /VERIFICATION_FAILED/,
  );
  const odd = voteData();
  odd[0] = 9;
  assert.throws(() => run(odd), /UNSUPPORTED_VOTE_ACCOUNT/);
  assert.throws(
    () => run(voteData().subarray(0, 300)),
    /UNSUPPORTED_VOTE_ACCOUNT/,
  );
});

test('rent closures bind owner, balances, expiry and non-delegation independently of scan flags', async () => {
  const { PublicKey } = await import('@solana/web3.js');
  const tag = (name) =>
    Buffer.from(hash('account:' + name).slice(0, 16), 'hex');
  for (const [kind, owner, size, offset, blocked] of [
    [
      'openorders-close',
      'srmqPvymJeFKQ4zGQed1GFppgkRHL9kaELCbyksJtPX',
      3228,
      45,
      [5, 77, 85, 93, 101, 109, 3213, 3221],
    ],
    [
      'openorders-close',
      '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin',
      3228,
      45,
      [77, 120, 3213],
    ],
    [
      'marginfi-close',
      'MFv2hWf31Z9kbCa1snEPYctwafyhdvnV7FZnsebVacA',
      2312,
      40,
      [72, 1632, 1800, 2224],
    ],
    [
      'pump-volume-close',
      '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P',
      137,
      8,
      [40, 41, 74, 90, 106],
    ],
    [
      'jito-claim-close',
      '4R3gSG8BpU4t19KYj8CfnbtRpnT8gtk4dvTHxVRwc2r7',
      104,
      41,
      [8, 89],
    ],
    [
      'kamino-farm-close',
      'FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr',
      920,
      48,
      [16, 80, 88, 248, 408, 424, 448],
    ],
  ]) {
    const b = Buffer.alloc(size),
      other = Keypair.generate().publicKey;
    let target = key,
      farm;
    user.publicKey.toBuffer().copy(b, offset);
    if (size === 3228) {
      b.write('serum');
      b[5] = 5;
      other.toBuffer().copy(b, 13);
      b.fill(255, 109, 125);
      b.write('padding', 3221);
    }
    if (size === 2312) tag('MarginfiAccount').copy(b);
    if (size === 137) {
      tag('UserVolumeAccumulator').copy(b);
      target = PublicKey.findProgramAddressSync(
        [Buffer.from('user_volume_accumulator'), user.publicKey.toBuffer()],
        new PublicKey(owner),
      )[0];
    }
    if (size === 104) {
      tag('ClaimStatus').copy(b);
      b[8] = 1;
    }
    if (size === 920) {
      tag('UserState').copy(b);
      other.toBuffer().copy(b, 16);
      const f = Buffer.alloc(8336);
      tag('FarmState').copy(f);
      farm = {
        ...src,
        address: String(other),
        owner,
        data: [f.toString('base64'), 'base64'],
      };
    }
    const read = (bytes, program = owner) =>
      action(
        { ...p, account: String(target), kind, dataHash: hash(bytes) },
        { ...src, owner: program, data: [bytes.toString('base64'), 'base64'] },
        1,
        999,
        farm,
      );
    const built = read(b);
    assert.equal(String(built.programId), owner);
    assert.ok(built.keys.some((x) => x.isWritable && x.pubkey.equals(target)));
    assert.throws(() => read(b, serviceWallet));
    for (const i of [0, offset, ...blocked]) {
      const changed = Buffer.from(b);
      changed[i] ^= 1;
      assert.throws(() => read(changed), kind + ' offset ' + i);
    }
    if (farm) {
      const f = Buffer.from(farm.data[0], 'base64');
      f[7362] = 1;
      farm.data[0] = f.toString('base64');
      assert.throws(() => read(b));
    }
  }
});

test('DCA combines only the order and two empty vaults, preserving user balances', async () => {
  const { dcaAction, dcaState, DCA, address } = await import('./verify.mjs');
  const token = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
  const ata = address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
  const encode = (b, owner = String(token)) => ({
    ...src,
    owner,
    data: [b.toString('base64'), 'base64'],
  });
  const mints = [0, 1].map(() => Keypair.generate().publicKey);
  const b = Buffer.alloc(289);
  Buffer.from(hash('account:Dca'), 'hex').copy(b, 0, 0, 8);
  user.publicKey.toBuffer().copy(b, 8);
  const tokens = [];
  for (let i = 0; i < 4; i++) {
    const m = mints[i % 2],
      o = i < 2 ? key : user.publicKey;
    if (i < 2) {
      m.toBuffer().copy(b, 40 + 32 * i);
      key.constructor
        .findProgramAddressSync(
          [o.toBuffer(), token.toBuffer(), m.toBuffer()],
          ata,
        )[0]
        .toBuffer()
        .copy(b, 184 + 32 * i);
    }
    const t = Buffer.alloc(165);
    m.toBuffer().copy(t);
    o.toBuffer().copy(t, 32);
    t[108] = 1;
    tokens.push(t);
  }
  const mint = Buffer.alloc(82);
  mint[45] = 1;
  const rows = [
    src,
    src,
    encode(b, DCA),
    ...tokens.map((t) => encode(t)),
    encode(mint),
    encode(mint),
  ];
  const keys = [
    wallet,
    serviceWallet,
    account,
    ...dcaState(account, rows[2]).keys,
  ];
  const policy = {
    ...p,
    kind: 'jupiter-dca-close',
    grossLamports: 6000000,
    dataHash: hash(b),
  };
  const ix = dcaAction(policy, keys, rows);
  assert.equal(ix.closed.length, 3);
  const after = [...rows];
  after.fill(null, 2, 5);
  ix.check(after);
  assert.throws(() => ix.check(rows));
  tokens[2][64] = 1;
  after[5] = encode(tokens[2]);
  assert.throws(() => ix.check(after));
  tokens[0][64] = 1;
  rows[3] = encode(tokens[0]);
  assert.throws(() => dcaAction(policy, keys, rows));
  b[120] = 1;
  assert.throws(() => dcaState(account, encode(b, DCA)), /ACTIVE_DCA/);
});
