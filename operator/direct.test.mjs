import test from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, sign as edSign } from 'node:crypto';
import {
  Keypair,
  ComputeBudgetProgram,
  SystemProgram,
  StakeProgram,
  Transaction,
  TransactionInstruction,
  PublicKey,
} from '@solana/web3.js';
import { claimDirect } from './direct.mjs';
import { scanHandles } from '../routes.js';

const user = Keypair.generate(),
  service = Keypair.generate().publicKey,
  other = Keypair.generate().publicKey,
  stake = Keypair.generate().publicKey,
  wallet = String(user.publicKey),
  serviceWallet = String(service),
  account = String(stake),
  scanId = 'a'.repeat(48),
  planId = 'b'.repeat(48),
  gross = 5_000_000_000,
  fee = 5000;
const data = Buffer.alloc(200);
data.writeUInt32LE(2);
user.publicKey.toBuffer().copy(data, 12);
user.publicKey.toBuffer().copy(data, 44);
data.writeBigUInt64LE(4_000_000_000n, 156);
data.writeBigUInt64LE(500n, 172);
const info = (lamports = gross, d = data) => ({
  owner: String(StakeProgram.programId),
  lamports,
  executable: false,
  data: [d.toString('base64'), 'base64'],
});
const key = createPrivateKey({
  key: Buffer.concat([
    Buffer.from('302e020100300506032b657004220420', 'hex'),
    Buffer.from(user.secretKey.subarray(0, 32)),
  ]),
  format: 'der',
  type: 'pkcs8',
});
const signer = {
  address: wallet,
  signTransactions: async ([t]) => [
    { [wallet]: edSign(null, Buffer.from(t.messageBytes), key) },
  ],
};

function plan({ to = service, bps = 300, extra = 0 } = {}) {
  const service_ = Number((BigInt(gross - fee) * BigInt(bps)) / 10000n);
  const tx = new Transaction({
    feePayer: user.publicKey,
    recentBlockhash: String(Keypair.generate().publicKey),
  }).add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 1000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 0 }),
    StakeProgram.withdraw({
      stakePubkey: stake,
      toPubkey: user.publicKey,
      authorizedPubkey: user.publicKey,
      lamports: gross,
    }).instructions[0],
    SystemProgram.transfer({
      fromPubkey: user.publicKey,
      toPubkey: to,
      lamports: service_ + extra,
    }),
  );
  return {
    id: planId,
    expiresAt: Date.now() + 60000,
    wallet,
    serviceWallet,
    kind: 'stake-withdraw',
    accounts: [account],
    grossLamports: gross,
    advanceLamports: 0,
    sponsored: false,
    serviceFeeBps: bps,
    networkFeeLamports: fee,
    serviceFeeLamports: service_,
    customerNetLamports: gross - fee - service_,
    computeUnitLimit: 1000,
    computeUnitPriceMicroLamports: 0,
    transaction: tx
      .serialize({ requireAllSignatures: false, verifySignatures: false })
      .toString('base64'),
  };
}

function setup({
  proposal = plan(),
  planError,
  simulate,
  stakeData = data,
  submitFails,
  poll,
  twice,
  own = [{ confirmationStatus: 'finalized', err: null }],
  receiver = [1_000_000],
} = {}) {
  const calls = { submitted: [], methods: [] };
  const report = {
    wallet,
    claims: [{ kind: 'stake-withdraw', account, lamports: BigInt(gross) }],
  };
  if (twice) report.claims.push(report.claims[0]);
  scanHandles.set(report, scanId);
  const json = (status, body) => new Response(JSON.stringify(body), { status });
  const fetcher = async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : null;
    if (url === 'https://rpc.example.com/') {
      calls.methods.push(body.method);
      const result = {
        getGenesisHash: () => '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
        getMultipleAccounts: () => ({
          context: { slot: 100 },
          value: [
            { ...info(10_000_000), owner: String(SystemProgram.programId) },
            {
              ...info(receiver.length > 1 ? receiver.shift() : receiver[0]),
              owner: String(SystemProgram.programId),
            },
            info(gross, stakeData),
          ],
        }),
        getEpochInfo: () => ({ epoch: 600 }),
        getFeeForMessage: () => ({ value: fee }),
        simulateTransaction: () => ({
          value: simulate ?? {
            err: null,
            accounts: [
              { lamports: 10_000_000 + proposal.customerNetLamports },
              { lamports: 1_000_000 + proposal.serviceFeeLamports },
              null,
            ],
          },
        }),
        getSignatureStatuses: () => ({
          value: [own.length > 1 ? own.shift() : own[0]],
        }),
      }[body.method]();
      return json(200, { jsonrpc: '2.0', id: 1, result });
    }
    const path = url.replace('https://solsaver.site/api/scans/' + scanId, '');
    if (path === '/plans')
      return planError ? json(409, { error: planError }) : json(201, proposal);
    if (poll && path === '/plans/' + planId + '/status')
      return json(200, poll(require58(calls.submitted.at(-1).signature)));
    if (path === '/plans/' + planId + '/submit') {
      const tx = Transaction.from(Buffer.from(body.transaction, 'base64'));
      calls.submitted.push(tx);
      if (submitFails) throw new TypeError('fetch failed');
      return json(200, {
        signature: require58(tx.signature),
        status: poll ? 'submitted' : 'finalized',
        settlement: { matched: true },
      });
    }
    return json(404, { error: 'not found' });
  };
  const run = (extra = {}) =>
    claimDirect({
      report,
      signer,
      rpc: 'https://rpc.example.com/',
      serviceWallet,
      maxFeeBps: 1000,
      fetcher,
      wait: async () => {},
      ...extra,
    });
  return { run, calls, fetcher };
}
import bs58 from 'bs58';
const require58 = (b) => bs58.encode(b);

test('withdraws deactivated stake after rebuilding, simulating and signing locally', async () => {
  const { run, calls } = setup();
  const [row] = await run();
  assert.equal(row.state, 'settled');
  const p = plan();
  assert.equal(row.netLamports, p.customerNetLamports);
  assert.equal(row.serviceLamports, 149_999_850);
  const [tx] = calls.submitted;
  assert.ok(tx.verifySignatures(), 'signed by the wallet key');
  const transfer = tx.instructions.at(-1);
  assert.ok(
    transfer.keys[1].pubkey.equals(service),
    'fee only to the signed recipient',
  );
  assert.ok(calls.methods.includes('simulateTransaction'));
  assert.equal(
    calls.methods.at(-1),
    'getSignatureStatuses',
    'finality checked on our own RPC',
  );
});

test('a wrong recipient, a higher rate or a larger transfer is refused before signing', async () => {
  for (const [proposal, code] of [
    [plan({ to: other }), 'MESSAGE_CHANGED'],
    [{ ...plan(), serviceWallet: String(other) }, 'VERIFICATION_FAILED'],
    [plan({ bps: 2000 }), 'FEE_LIMIT'],
    [plan({ extra: 1 }), 'MESSAGE_CHANGED'],
  ]) {
    const { run, calls } = setup({ proposal });
    await assert.rejects(run(), new RegExp(code));
    assert.equal(calls.submitted.length, 0, code);
  }
  // The caller's own cap is honoured too.
  const { run, calls } = setup();
  await assert.rejects(run({ maxFeeBps: 200 }), /FEE_LIMIT/);
  assert.equal(calls.submitted.length, 0);
});

test('a simulation that pays out differently stops the run; a changed account is skipped', async () => {
  const bad = setup({
    simulate: { err: null, accounts: [{ lamports: 1 }, { lamports: 1 }, null] },
  });
  await assert.rejects(bad.run(), /SIMULATION_MISMATCH/);
  assert.equal(bad.calls.submitted.length, 0);
  const gone = setup({
    planError: 'An account changed or was closed. Run a new scan.',
  });
  const [row] = await gone.run();
  assert.equal(row.state, 'skipped');
  assert.match(row.reason, /changed/);
});

test('stake with another stake authority or a lockup is skipped for the site, not refused', async () => {
  const shared = Buffer.from(data);
  other.toBuffer().copy(shared, 12);
  const locked = Buffer.from(data);
  locked.writeBigInt64LE(1n, 76);
  for (const stakeData of [shared, locked]) {
    const { run, calls } = setup({ stakeData });
    const [row] = await run();
    assert.equal(row.state, 'skipped');
    assert.equal(row.reason, 'REVIEW_ON_SITE');
    assert.equal(calls.submitted.length, 0);
  }
});

test('once signed, a lost answer or a slow RPC is pending with its signature, never skipped', async () => {
  const lost = setup({ submitFails: true });
  const [row] = await lost.run();
  assert.equal(row.state, 'pending');
  assert.equal(row.signature, bs58.encode(lost.calls.submitted[0].signature));
  const slow = setup({
    own: [
      null,
      { confirmationStatus: 'confirmed', err: null },
      { confirmationStatus: 'finalized', err: null },
    ],
  });
  assert.equal((await slow.run())[0].state, 'settled');
  const behind = setup({ own: [null] });
  assert.equal((await behind.run())[0].state, 'pending');
  const failed = setup({
    own: [
      { confirmationStatus: 'finalized', err: { InstructionError: [2, 1] } },
    ],
  });
  await assert.rejects(failed.run(), (e) => {
    assert.equal(e.message, 'RECEIPT_MISMATCH');
    return typeof e.signature === 'string';
  });
});

test('a payment that lands between two reads does not refuse an honest withdrawal', async () => {
  // The first read and the first re-read see 999,000 lamports; the second re-read agrees.
  const { run, calls } = setup({ receiver: [999_000, 999_000, 1_000_000] });
  assert.equal((await run())[0].state, 'settled');
  assert.ok(calls.methods.includes('simulateTransaction'));
});

test('only the scanned wallet key signs, and only for a scan it came from', async () => {
  const { run } = setup();
  await assert.rejects(
    run({ signer: { ...signer, address: String(other) } }),
    /WRONG_KEYPAIR/,
  );
  await assert.rejects(
    claimDirect({
      report: { wallet, claims: [] },
      signer,
      rpc: 'https://rpc.example.com/',
      serviceWallet,
      maxFeeBps: 300,
    }),
    /SCAN_REQUIRED/,
  );
});

const LOADER = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
/** One leftover deploy buffer owned by the wallet, last used `idleDays` ago. */
function bufferSetup({
  idleDays = 400,
  authority = user.publicKey,
  tag = 1,
  history,
  tamper = (p) => p,
} = {}) {
  const grossBuffer = 1_640_000_000,
    d = Buffer.alloc(5000);
  d.writeUInt32LE(tag);
  d[4] = 1;
  authority.toBuffer().copy(d, 5);
  const service_ = Math.floor(((grossBuffer - fee) * 2000) / 10000);
  const tx = new Transaction({
    feePayer: user.publicKey,
    recentBlockhash: '11111111111111111111111111111111',
  }).add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 1000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 0 }),
    new TransactionInstruction({
      programId: LOADER,
      data: Buffer.from([5, 0, 0, 0]),
      keys: [
        { pubkey: new PublicKey(account), isSigner: false, isWritable: true },
        { pubkey: user.publicKey, isSigner: false, isWritable: true },
        { pubkey: user.publicKey, isSigner: true, isWritable: false },
      ],
    }),
    SystemProgram.transfer({
      fromPubkey: user.publicKey,
      toPubkey: service,
      lamports: service_,
    }),
  );
  const proposal = tamper({
    ...plan(),
    kind: 'buffer-close',
    grossLamports: grossBuffer,
    serviceFeeBps: 2000,
    serviceFeeLamports: service_,
    customerNetLamports: grossBuffer - fee - service_,
    transaction: tx
      .serialize({ requireAllSignatures: false, verifySignatures: false })
      .toString('base64'),
  });
  const base = setup({ proposal }),
    report = {
      wallet,
      claims: [
        { kind: 'buffer-close', account, lamports: BigInt(grossBuffer) },
      ],
    };
  scanHandles.set(report, scanId);
  const run = (extra = {}) =>
    base.run({
      report,
      kinds: ['buffer-close'],
      maxFeeBps: 2000,
      ...extra,
      fetcher: async (url, init) => {
        const body = init.body ? JSON.parse(init.body) : null,
          reply = (result) =>
            new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }));
        if (body?.method === 'getSignaturesForAddress')
          return reply(
            history ?? [
              { blockTime: Math.floor(Date.now() / 1000 - idleDays * 86400) },
            ],
          );
        if (body?.method === 'getMultipleAccounts')
          return reply({
            context: { slot: 100 },
            value: [
              { ...info(10_000_000), owner: String(SystemProgram.programId) },
              { ...info(1_000_000), owner: String(SystemProgram.programId) },
              { ...info(grossBuffer, d), owner: String(LOADER) },
            ],
          });
        return base.fetcher(url, init);
      },
    });
  return { run, calls: base.calls };
}

test('an old deploy buffer is closed only when named, at 20%', async () => {
  const { run, calls } = bufferSetup();
  assert.deepEqual(await run({ kinds: undefined }), [], 'never by default');
  const [row] = await run();
  assert.equal(row.state, 'settled');
  assert.equal(row.serviceLamports, 327_999_000);
  assert.equal(calls.submitted.length, 1);
});

test('a buffer a deploy may still use is never closed', async () => {
  for (const [options, reason] of [
    [{ idleDays: 1 }, 'RECENT_BUFFER'],
    [{ history: [] }, 'BUFFER_AGE_UNKNOWN'],
    [{ history: [{ blockTime: null }] }, 'BUFFER_AGE_UNKNOWN'],
  ]) {
    const { run, calls } = bufferSetup(options);
    const [row] = await run();
    assert.deepEqual([row.state, row.reason], ['skipped', reason]);
    assert.equal(calls.submitted.length, 0);
  }
});

test('a live program, another authority or a higher rate stops the run before signing', async () => {
  for (const [options, extra, code] of [
    [{ tag: 3 }, {}, /VERIFICATION_FAILED/],
    [{ authority: other }, {}, /VERIFICATION_FAILED/],
    [{}, { maxFeeBps: 1000 }, /FEE_LIMIT/],
    [
      { tamper: (p) => ({ ...p, serviceFeeBps: 2100 }) },
      { maxFeeBps: 3000 },
      /FEE_LIMIT/,
    ],
  ]) {
    const { run, calls } = bufferSetup(options);
    await assert.rejects(run(extra), code);
    assert.equal(calls.submitted.length, 0);
  }
});

test('every status response must match the local signature', async () => {
  for (const wrong of [undefined, 'unrelated']) {
    const { run, calls } = setup({
      poll: () => ({ signature: wrong, status: 'finalized', settlement: { matched: true } }),
    });
    await assert.rejects(run(), e => e.message === 'RECEIPT_MISMATCH' &&
      e.signature === require58(calls.submitted[0].signature));
  }
  const { run } = setup({
    poll: signature => ({ signature, status: 'finalized', settlement: { matched: true } }),
  });
  assert.equal((await run())[0].state, 'settled');
});

test('a failed reporting callback never emits a second skipped outcome', async () => {
  for (const asyncFailure of [false, true]) {
    const { run, calls } = setup({ twice: true });
    const events = [];
    await assert.rejects(run({ onStep(row) {
      events.push(row.state);
      if (asyncFailure) return Promise.reject(Error('reporting error'));
      throw Error('reporting error');
    } }), error => error.message === 'STEP_REPORT_FAILED' &&
      error.cause.message === 'reporting error' && error.rows.length === 1 &&
      error.rows[0].signature === require58(calls.submitted[0].signature));
    assert.deepEqual(events, ['settled']);
    assert.equal(calls.submitted.length, 1);
  }
});

test('a pending submission stops the direct run before another signing request', async () => {
  const { run, calls } = setup({ twice: true, submitFails: true });
  const rows = await run({onStep: row => { row.state = 'settled'; }});
  assert.deepEqual(rows.map(row => row.state), ['pending']);
  assert.equal(calls.submitted.length, 1);
});
