import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { autoRecover, createBulkApproval } from 'solsaver-sdk';
const { makeAutoRecovery } = await import(
  new URL('auto.js', import.meta.resolve('solsaver-sdk'))
);
const wallet = '11111111111111111111111111111111',
  serviceWallet = 'So11111111111111111111111111111111111111112',
  account = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const accounts = [{ account, kind: 'token' }];
async function fixture(t) {
  const stateDir = await mkdtemp(join(tmpdir(), 'auto-test-'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const file = join(stateDir, wallet + '.json');
  const policy = {
    wallet,
    serviceWallet,
    execute: true,
    expiresAt: Date.now() + 60000,
    maxFeeBps: 1000,
    minEstimatedNetLamports: 100n,
    minBatchNetLamports: 50n,
    maxNetworkLamportsPerRun: 105000n,
    maxNetworkLamportsPerDay: 210000n,
  };
  const counters = {
    scan: 0,
    prepare: 0,
    execute: 0,
    sign: 0,
    submit: 0,
    status: 0,
    finality: 0,
  };
  const receipt = {
    state: 'complete',
    finalizedAccounts: 1,
    netLamports: 1800000n,
  };
  const ticket = { wallet, serviceWallet, token: 'a'.repeat(48) };
  const opts = {
    policy,
    stateDir,
    signer: {
      address: wallet,
      signTransactions: async () => {
        throw Error('no actual signing');
      },
    },
    rpc: 'https://rpc.test',
    integrationKey: 'fixture',
    withIdleWallet: (run) => run(accounts),
  };
  const quote = {
    wallet,
    serviceWallet,
    accounts: 1,
    batches: 1,
    expiresAt: new Date(Date.now() + 60000).toISOString(),
    serviceFeeBps: 1000,
    estimatedNetLamports: 1800000n,
    networkReserveLamports: 105000n,
  };
  const batch = {
    kind: 'token',
    accounts: [account],
    grossLamports: 2000000n,
    serviceLamports: 190000n,
    networkFeeLamports: 5000n,
  };
  const signature = '2'.repeat(88);
  const f = {
    counters,
    receipt,
    opts,
    file,
    quote,
    batch,
    report: {
      wallet,
      complete: true,
      reused: false,
      scannedAt: new Date().toISOString(),
      bulkInventory: { grossLamports: 2000000n },
    },
    fail: false,
  };
  const job = {
    quote,
    accounts,
    estimate: { net: '1800000' },
    exportStatusTicket: () => ticket,
    async execute(options) {
      counters.execute++;
      const state = JSON.parse(await readFile(file, 'utf8'));
      assert.deepEqual(state.ticket, ticket);
      assert.equal(state.reserved, String(105000n * BigInt(counters.execute)));
      assert.equal(options.approve(quote, accounts), true);
      if (!options.beforeSign(batch)) throw Error('guard refused');
      counters.sign++;
      if (
        !(await options.beforeSubmit({
          signature,
          accounts: [account],
          kind: 'token',
        }))
      )
        throw Error('submit refused');
      assert.equal(
        JSON.parse(await readFile(file, 'utf8')).submissions[0].signature,
        signature,
      );
      counters.submit++;
      if (f.fail) throw Error('lost response');
      return receipt;
    },
  };
  f.report.prepareBulk = async () => {
    counters.prepare++;
    return job;
  };
  f.run = makeAutoRecovery({
    scanSmart: async () => {
      counters.scan++;
      return { result: f.report };
    },
    checkBulkStatus: async () => {
      counters.status++;
      return receipt;
    },
    createBulkApproval,
    verifyFinality: async (_, stored, rec) => {
      counters.finality++;
      assert.equal(stored[0].signature, signature);
      assert.equal(rec.finalizedAccounts, 1);
    },
  });
  return f;
}
test('public autoRecover rejects incomplete policy before any network calls', async () =>
  assert.rejects(autoRecover({}), /INVALID_AUTO_POLICY/));
test('complete recovery persists reservation and ticket before signing; daily budget caps subsequent runs', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.run(f.opts)).state, 'settled');
  assert.equal((await f.run(f.opts)).state, 'settled');
  assert.equal((await f.run(f.opts)).state, 'budget-exhausted');
  assert.equal(f.counters.sign, 2);
  assert.equal(f.counters.finality, 2);
});
test('active, cached, partial, changed scope and preview never execute', async (t) => {
  const f = await fixture(t);
  assert.equal(
    (await f.run({ ...f.opts, withIdleWallet: async () => undefined })).state,
    'active',
  );
  assert.equal(f.counters.scan, 0);
  f.report.reused = true;
  assert.equal((await f.run(f.opts)).state, 'scan-unavailable');
  f.report.reused = false;
  f.report.complete = false;
  assert.equal((await f.run(f.opts)).state, 'scan-unavailable');
  f.report.complete = true;
  assert.equal(
    (
      await f.run({
        ...f.opts,
        withIdleWallet: (run) => run([{ account, kind: 'token-excess' }]),
      })
    ).state,
    'scope-refused',
  );
  assert.equal(
    (await f.run({ ...f.opts, policy: { ...f.opts.policy, execute: false } }))
      .state,
    'preview',
  );
  assert.equal(f.counters.execute, 0);
});
test('lost response reconciles existing ticket instead of sending again; unresolved stays held', async (t) => {
  const f = await fixture(t);
  f.fail = true;
  await assert.rejects(f.run(f.opts), /lost response/);
  f.receipt.state = 'pending';
  f.receipt.finalizedAccounts = 0;
  assert.equal((await f.run(f.opts)).state, 'held');
  f.receipt.state = 'complete';
  f.receipt.finalizedAccounts = 1;
  assert.equal((await f.run(f.opts)).state, 'settled');
  assert.equal(f.counters.scan, 1);
  assert.equal(f.counters.submit, 1);
});
test('a job that stopped early is closed only when every sent signature is final and accounted for', async (t) => {
  const f = await fixture(t);
  f.fail = true;
  await assert.rejects(f.run(f.opts), /lost response/);
  // Blocked, or a different count than what was sent: held, and the ticket is kept.
  for (const [state, finalizedAccounts] of [
    ['blocked', 1],
    ['unknown', 1],
    ['pending', 0],
    ['partial', 2],
  ]) {
    Object.assign(f.receipt, { state, finalizedAccounts });
    assert.equal((await f.run(f.opts)).state, 'held');
  }
  assert.equal(f.counters.finality, 0);
  assert.ok(JSON.parse(await readFile(f.file, 'utf8')).ticket);
  Object.assign(f.receipt, { state: 'pending', finalizedAccounts: 1 });
  // The chain itself must agree: a failed lookup keeps the ticket.
  const { makeAutoRecovery: make } = await import(
    new URL('auto.js', import.meta.resolve('solsaver-sdk'))
  );
  await assert.rejects(
    make({
      checkBulkStatus: async () => f.receipt,
      verifyFinality: async () => {
        throw Error('UNVERIFIED_SETTLEMENT');
      },
    })(f.opts),
    /UNVERIFIED_SETTLEMENT/,
  );
  assert.ok(JSON.parse(await readFile(f.file, 'utf8')).ticket);
  assert.equal((await f.run(f.opts)).state, 'settled');
  assert.equal(JSON.parse(await readFile(f.file, 'utf8')).ticket, null);
  assert.equal(f.counters.submit, 1);
});
test('pre-sign refusal releases only the unused reservation', async (t) => {
  const f = await fixture(t);
  f.batch.networkFeeLamports = 105001n;
  await assert.rejects(f.run(f.opts), /guard refused/);
  assert.equal(f.counters.sign, 0);
  const saved = JSON.parse(await readFile(f.file, 'utf8'));
  assert.equal(saved.ticket, null);
  assert.equal(saved.reserved, '0');
  assert.equal(f.counters.submit, 0);
});
test('exclusive local lock refuses concurrent or crashed writer', async (t) => {
  const f = await fixture(t);
  await writeFile(f.file + '.lock', '', { mode: 0o600 });
  await assert.rejects(f.run(f.opts), { code: 'EEXIST' });
  assert.equal(f.counters.scan, 0);
  await unlink(f.file + '.lock');
});
test('premature trading lease release stops work before submission', async (t) => {
  const f = await fixture(t);
  await assert.rejects(
    f.run({
      ...f.opts,
      withIdleWallet: async (run) => {
        void run(accounts);
      },
    }),
    /IDLE_LEASE_RELEASED_EARLY/,
  );
  assert.equal(f.counters.execute, 0);
  assert.equal(f.counters.sign, 0);
});

test('invalid RPC never reserves funds or leaves a pending job', async (t) => {
  const f = await fixture(t);
  for (const rpc of [
    'invalid',
    'http://rpc.test',
    'https://user:secret@rpc.test',
    'https://solsaver.site',
    'https://rpc.SOLSAVER.site./',
  ]) {
    await assert.rejects(f.run({ ...f.opts, rpc }), /INVALID_RPC/);
  }
  assert.equal(f.counters.scan, 0);
  await assert.rejects(readFile(f.file), { code: 'ENOENT' });
  assert.equal((await f.run(f.opts)).state, 'settled');
});

test('duplicate or invalid submission records cannot settle on restart', async (t) => {
  const f = await fixture(t);
  f.fail = true;
  await assert.rejects(f.run(f.opts), /lost response/);
  const state = JSON.parse(await readFile(f.file, 'utf8'));
  const [row] = state.submissions;
  const resume = makeAutoRecovery({
    checkBulkStatus: async () => ({ state: 'complete', finalizedAccounts: 2 }),
  });
  for (const submissions of [
    [row, row],
    [
      { ...row, accounts: 0 },
      { signature: '3'.repeat(88), accounts: 2 },
    ],
  ]) {
    await writeFile(f.file, JSON.stringify({ ...state, submissions }));
    await assert.rejects(resume(f.opts), /UNVERIFIED_SETTLEMENT/);
    assert.ok(JSON.parse(await readFile(f.file, 'utf8')).ticket);
  }
});
test('required full coverage never downgrades to quick or spends a depleted scan budget', async (t) => {
  const f = await fixture(t);
  f.opts.requireFullScan = true;
  f.opts.fullBudgetAvailable = false;
  assert.equal((await f.run(f.opts)).state, 'scan-unavailable');
  assert.equal(f.counters.scan, 0);
  f.opts.fullBudgetAvailable = true;
  assert.equal((await f.run(f.opts)).state, 'scan-unavailable');
  assert.equal(f.counters.prepare, 0);
  assert.equal(f.counters.sign, 0);
});

test('early close accepts only the matching RPC response for this journal', async (t) => {
  const f = await fixture(t);
  f.fail = true;
  await assert.rejects(f.run(f.opts), /lost response/);
  const resume = makeAutoRecovery({
    checkBulkStatus: async () => ({ state: 'pending', finalizedAccounts: 1 }),
  });
  let stale = true;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const { id, method, params } = JSON.parse(options.body);
    assert.equal(method, 'getSignatureStatuses');
    assert.deepEqual(params[0], ['2'.repeat(88)]);
    return Response.json({
      jsonrpc: '2.0',
      id: stale ? 'unrelated' : id,
      result: { value: [{ confirmationStatus: 'finalized', err: null }] },
    });
  });
  await assert.rejects(resume(f.opts), /UNVERIFIED_SETTLEMENT/);
  assert.ok(JSON.parse(await readFile(f.file, 'utf8')).ticket);
  stale = false;
  assert.equal((await resume(f.opts)).state, 'settled');
  assert.equal(f.counters.submit, 1);
});
