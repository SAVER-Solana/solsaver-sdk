// The checks around every new find in claimDirect: nothing is signed unless this machine rebuilt the
// same transaction and its simulation ends as expected. The plans of the real server are checked
// against this package for every kind in SOLSAVER's own test suite.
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
import { claimDirect, DIRECT_KINDS, ROUTINE_KINDS } from './direct.mjs';
import { pumpAction } from './creator.mjs';
import { hash } from './verify.mjs';
import { findClaims, scanHandles } from '../routes.js';

const user = Keypair.generate(),
  wallet = String(user.publicKey),
  serviceWallet = String(Keypair.generate().publicKey),
  mint = Keypair.generate().publicKey,
  TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  PUMP = new PublicKey('6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P'),
  vault = PublicKey.findProgramAddressSync(
    [Buffer.from('creator-vault'), user.publicKey.toBuffer()],
    PUMP,
  )[0],
  rent = (size) => 890880 + size * 6960,
  fee = 5000;
const key = createPrivateKey({
  key: Buffer.concat([
    Buffer.from('302e020100300506032b657004220420', 'hex'),
    Buffer.from(user.secretKey.subarray(0, 32)),
  ]),
  format: 'der',
  type: 'pkcs8',
});
const row = (owner, lamports, data = Buffer.alloc(0)) => ({
  owner: String(owner),
  lamports,
  executable: false,
  data: [data.toString('base64'), 'base64'],
});
const mintData = Buffer.alloc(82);
mintData.writeUInt32LE(1);
user.publicKey.toBuffer().copy(mintData, 4);
mintData[45] = 1;

const KINDS = {
  'mint-excess': {
    account: String(mint),
    source: row(TOKEN, rent(82) + 7_000_000, mintData),
    left: rent(82),
    ix: () =>
      new TransactionInstruction({
        programId: new PublicKey(TOKEN),
        data: Buffer.from([38]),
        keys: [
          { pubkey: mint, isSigner: false, isWritable: true },
          { pubkey: user.publicKey, isSigner: false, isWritable: true },
          { pubkey: user.publicKey, isSigner: true, isWritable: false },
        ],
      }),
  },
  'pump-creator': {
    account: String(vault),
    source: row(SystemProgram.programId, rent(0) + 40_000_000),
    left: rent(0),
    ix: (gross) =>
      pumpAction(
        {
          wallet,
          account: String(vault),
          dataHash: hash(Buffer.alloc(0)),
          grossLamports: gross,
        },
        row(SystemProgram.programId, rent(0) + gross),
        rent(0),
      ),
  },
};

function setup(kind, options = {}) {
  const k = KINDS[kind];
  let source = options.source ?? k.source,
    signed = 0;
  const calls = { plans: [], signed: () => signed };
  const report = {
    wallet,
    claims: [{ kind, account: k.account, lamports: 1n }],
  };
  scanHandles.set(report, 'a'.repeat(48));
  const propose = () => {
    const gross = source.lamports - k.left + (options.claimMore ?? 0),
      bps = options.bps ?? 2000,
      service = Number((BigInt(gross - fee) * BigInt(bps)) / 10000n);
    const tx = new Transaction({
      feePayer: user.publicKey,
      recentBlockhash: String(Keypair.generate().publicKey),
    }).add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: 1000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 0 }),
      k.ix(gross),
      SystemProgram.transfer({
        fromPubkey: user.publicKey,
        toPubkey: new PublicKey(options.to ?? serviceWallet),
        lamports: service,
      }),
    );
    return {
      id: 'b'.repeat(48),
      expiresAt: Date.now() + 60000,
      wallet,
      serviceWallet,
      kind,
      accounts: [k.account],
      grossLamports: gross,
      advanceLamports: 0,
      serviceFeeBps: bps,
      networkFeeLamports: fee,
      serviceFeeLamports: service,
      customerNetLamports: gross - fee - service,
      computeUnitLimit: 1000,
      computeUnitPriceMicroLamports: 0,
      transaction: tx
        .serialize({ requireAllSignatures: false, verifySignatures: false })
        .toString('base64'),
    };
  };
  let plan;
  const fetcher = async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : null,
      json = (data, status = 200) =>
        new Response(JSON.stringify(data), { status });
    if (url === 'https://rpc.example.com/') {
      const chain = {
        [wallet]: row(SystemProgram.programId, 50_000_000),
        [serviceWallet]: row(SystemProgram.programId, 1_000_000),
        [k.account]: source,
      };
      const result = {
        getGenesisHash: () => '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
        getMultipleAccounts: () => ({
          context: { slot: 100 },
          value: body.params[0].map((a) => chain[a] ?? null),
        }),
        getMinimumBalanceForRentExemption: () => rent(body.params[0]),
        getFeeForMessage: () => ({ value: fee }),
        simulateTransaction: () => ({
          value: options.refused
            ? { err: { InstructionError: [2, 'Custom'] }, accounts: null }
            : {
                err: null,
                accounts: [
                  { lamports: 50_000_000 + plan.customerNetLamports },
                  { lamports: 1_000_000 + plan.serviceFeeLamports },
                  {
                    ...source,
                    lamports: k.left,
                    ...(options.rewritten
                      ? { data: [Buffer.alloc(82).toString('base64'), 'base64'] }
                      : {}),
                  },
                ],
              },
        }),
        getSignatureStatuses: () => ({
          value: [{ confirmationStatus: 'finalized', err: null }],
        }),
      }[body.method]();
      return json({ id: 1, result });
    }
    if (url.endsWith('/plans')) {
      calls.plans.push(body);
      if (options.grow?.length)
        source = { ...source, lamports: source.lamports + options.grow.shift() };
      plan = propose();
      return json(plan);
    }
    if (url.endsWith('/submit'))
      return json({
        signature: bs58.encode(
          Transaction.from(Buffer.from(body.transaction, 'base64')).signature,
        ),
        status: 'finalized',
        settlement: { matched: true },
      });
    throw Error('unexpected ' + url);
  };
  const run = (extra = {}) =>
    claimDirect({
      report,
      signer: {
        address: wallet,
        signTransactions: async ([t]) => {
          signed++;
          return [{ [wallet]: edSign(null, Buffer.from(t.messageBytes), key) }];
        },
      },
      rpc: 'https://rpc.example.com/',
      serviceWallet,
      maxFeeBps: 2000,
      kinds: [kind],
      fetcher,
      wait: async () => {},
      ...extra,
    });
  return { run, calls };
}

test('a find is claimed only when the caller names its kind', async () => {
  for (const kind of Object.keys(KINDS)) {
    const { run, calls } = setup(kind);
    assert.deepEqual(await run({ kinds: undefined }), []);
    assert.equal(calls.plans.length, 0);
    const [r] = await run();
    assert.equal(r.state, 'settled');
    assert.ok(r.netLamports > 0 && r.signature);
    assert.equal(calls.signed(), 1);
  }
});

test('another recipient, a higher rate or a rewritten account is never signed', async () => {
  for (const [options, code] of [
    [{ to: String(Keypair.generate().publicKey) }, /MESSAGE_CHANGED/],
    [{ bps: 2001 }, /FEE_LIMIT/],
    [{ rewritten: true }, /SIMULATION_MISMATCH/],
  ]) {
    const { run, calls } = setup('mint-excess', options);
    await assert.rejects(run(), code);
    assert.equal(calls.signed(), 0);
  }
  const { run, calls } = setup('mint-excess');
  await assert.rejects(run({ maxFeeBps: 1000 }), /FEE_LIMIT/);
  assert.equal(calls.signed(), 0);
});

test('an amount this RPC does not see is not signed', async () => {
  const { run, calls } = setup('mint-excess', { claimMore: 1 });
  const [r] = await run();
  assert.deepEqual([r.state, r.reason], ['skipped', 'AMOUNT_CHANGED']);
  assert.equal(calls.plans.length, 3);
  assert.equal(calls.signed(), 0);
});

test('creator fees that grow between two reads are read again and then paid in full', async () => {
  const { run, calls } = setup('pump-creator', { grow: [3_000_000] });
  const [r] = await run();
  assert.equal(r.state, 'settled');
  assert.equal(calls.plans.length, 2);
  assert.equal(r.netLamports + r.serviceLamports + r.networkLamports, 43_000_000);
});

test('an account in another state is left to the site without asking for a transaction', async () => {
  const closed = Buffer.from(mintData);
  closed.writeUInt32LE(0);
  const { run, calls } = setup('mint-excess', {
    source: row(TOKEN, rent(82) + 7_000_000, closed),
  });
  const [r] = await run();
  assert.deepEqual([r.state, r.reason], ['skipped', 'REVIEW_ON_SITE']);
  assert.equal(calls.plans.length, 0);
});

test('a program that refuses in the simulation is a skip, not a signature', async () => {
  const { run, calls } = setup('mint-excess', { refused: true });
  const [r] = await run();
  assert.deepEqual([r.state, r.reason], ['skipped', 'CLAIM_REFUSED']);
  assert.equal(calls.signed(), 0);
});

test('a report lists each find once, and only from sources that finished', () => {
  const done = (...findings) => ({ status: 'complete', findings });
  const claims = findClaims({
    modules: {
      'pump-creator-fees': done({ account: 'p', lamports: 50000 }),
      'serum-v3': done(
        { account: 'o', lamports: 70000, closable: true },
        { account: 'dust', lamports: 10000, closable: true },
        { account: 'busy', lamports: 70000, closable: false },
      ),
      'marginfi-accounts': {
        status: 'partial',
        findings: [{ account: 'm', lamports: 90000, activeBalances: 0 }],
      },
      'pump-volume-accounts': done({
        account: 'v',
        lamports: 30000,
        closable: true,
        cashbackPending: true,
        program: String(PUMP),
      }),
      'known-mint-authorities-and-fees': done({
        account: 'mint',
        mintAuthorityMatches: true,
        excessLamports: 20000,
      }),
    },
    history: {
      nonces: [{ account: 'n', lamports: 40000 }],
      findings: [
        {
          type: 'mint',
          account: 'mint',
          mintAuthorityMatches: true,
          excessLamports: 20000,
        },
      ],
    },
  });
  assert.deepEqual(
    claims.map((c) => [c.kind, c.account, c.lamports]),
    [
      ['pump-creator', 'p', 50000n],
      ['mint-excess', 'mint', 20000n],
      ['openorders-close', 'o', 70000n],
      ['nonce', 'n', 40000n],
    ],
  );
  assert.ok(claims.every((c) => c.kind in DIRECT_KINDS));
  assert.ok(ROUTINE_KINDS.every((k) => k in DIRECT_KINDS));
  assert.ok(!ROUTINE_KINDS.includes('nonce'));
});
