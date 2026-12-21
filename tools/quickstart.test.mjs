import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expectedModules } from 'solsaver-sdk';
import { createWorker, inspect, summarize } from './quickstart.mjs';

const wallet = '11111111111111111111111111111111';
const serviceWallet = 'So11111111111111111111111111111111111111112';
const account = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
async function setup(t) {
  const stateDir = await mkdtemp(join(tmpdir(), 'worker-'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const policy = {
    wallet,
    serviceWallet,
    expiresAt: Date.now() + 60000,
    maxFeeBps: 1000,
    minEstimatedNetLamports: 100n,
    minBatchNetLamports: 100n,
    maxNetworkLamportsPerRun: 105000n,
    maxNetworkLamportsPerDay: 210000n,
  };
  return {
    policy,
    stateDir,
    integrationKey: 'ss_' + 'a'.repeat(64),
    rpc: 'https://rpc.test',
    withIdleWallet: (run) => run([{ account, kind: 'token' }]),
  };
}
test('offline discovery and full preview never sign or submit', async (t) => {
  const options = await setup(t);
  let jobs = 0;
  const modules = Object.fromEntries(
    expectedModules.map((name) => [name, { status: 'complete', findings: [] }]),
  );
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('/api/scans'))
      return Response.json({
        id: 'a'.repeat(48),
        wallet,
        quickStatus: 'complete',
        deepStatus: 'complete',
        quick: {
          complete: true,
          wallet,
          scannedAt: new Date().toISOString(),
          accounts: [{ account, status: 'candidate', lamports: 2039280 }],
        },
        history: { status: 'complete', nonces: [], findings: [], errors: [] },
        protocols: { status: 'complete', modules },
      });
    if (url.endsWith('/release')) return Response.json({});
    if (url.endsWith('/config'))
      return Response.json({
        network: 'mainnet-beta',
        bulk: { minAccounts: 1 },
      });
    if (url.endsWith('/bulk') && init.method === 'GET')
      return Response.json({ available: false });
    assert(url.endsWith('/bulk'));
    jobs++;
    return Response.json({
      id: 'c'.repeat(48),
      wallet,
      token: 'b'.repeat(48),
      serviceWallet,
      expired: false,
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      serviceFeeBps: 1000,
      batches: 1,
      transactionVersion: 1,
      estimate: { grossLamports: 2039280, accounts: 1, close: 1, excess: 0 },
      done: {
        accounts: 0,
        grossLamports: 0,
        netLamports: 0,
        serviceLamports: 0,
      },
      states: { pending: 1 },
      failed: { accounts: 0 },
      skipped: 0,
    });
  });
  assert.equal((await inspect(wallet)).grossLamports, '2039280');
  assert.equal(jobs, 0);
  const worker = createWorker(options);
  options.policy.execute = true;
  const rows = [];
  await worker.start({ report: (r) => rows.push(r) });
  assert.equal(rows[0].estimatedNetLamports, '1740852');
  assert.equal(rows[0].state, 'preview');
  t.diagnostic('Simulated quote ' + JSON.stringify(rows[0]));
  modules.unrecognized = { status: 'complete', findings: [] };
  assert.equal((await worker.tick()).state, 'scan-unavailable');
  assert.equal(jobs, 1);
});
test('busy strategy, abort and empty allowlist prevent discovery', async (t) => {
  t.mock.method(globalThis, 'fetch', () => assert.fail());
  const opts = await setup(t);
  const worker = createWorker({
    ...opts,
    withIdleWallet: async () => undefined,
  });
  assert.equal((await worker.tick()).state, 'active');
  await assert.rejects(worker.tick(AbortSignal.abort()), {
    name: 'AbortError',
  });
  assert.equal(
    (await createWorker({ ...opts, withIdleWallet: (run) => run([]) }).tick())
      .state,
    'no-eligible-accounts',
  );
});
test('only settled receipts report net and no ticket escapes', () => {
  const receipt = {
    finalizedAccounts: 1,
    netLamports: 22n,
    serviceLamports: 3n,
    networkLamports: 1n,
    token: 'private',
  };
  assert.deepEqual(summarize({ state: 'held', receipt }), { state: 'held' });
  assert.deepEqual(summarize({ state: 'settled', receipt }), {
    state: 'settled',
    accounts: 1,
    netLamports: '22',
    serviceLamports: '3',
    networkLamports: '1',
  });
});

test('scheduled recovery skips an active wallet and stops at shutdown', async (t) => {
  const opts = await setup(t);
  const stop = new AbortController();
  opts.policy.execute = true;
  t.mock.method(globalThis, 'fetch', () => assert.fail());
  const worker = createWorker({
    ...opts,
    signer: { address: wallet, signTransactions: () => assert.fail() },
    withIdleWallet: async () => undefined,
  });
  const rows = [];
  await assert.rejects(worker.start({ intervalMs: 0 }), /INVALID_INTERVAL/);
  await worker.start({
    signal: stop.signal,
    report(row) {
      rows.push(row);
      stop.abort();
    },
  });
  assert.deepEqual(rows, [{ state: 'active' }]);
});
