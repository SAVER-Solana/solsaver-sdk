import { scan, scanFull, autoRecover, expectedModules } from 'solsaver-sdk';
import test from 'node:test';
import assert from 'node:assert/strict';
const wallet = '11111111111111111111111111111111';
const serviceWallet = 'So11111111111111111111111111111111111111112';
const account = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const policy = { maxFeeBps: 1000, minEstimatedNetLamports: 1000000n };
function setup(t) {
  const report = {
    id: 'a'.repeat(48),
    wallet,
    quickStatus: 'complete',
    quick: {
      complete: true,
      wallet,
      accounts: [{ account, status: 'candidate', lamports: 2039280 }],
    },
  };
  const job = {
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
    done: { accounts: 0, grossLamports: 0, netLamports: 0, serviceLamports: 0 },
    states: { pending: 1 },
    failed: { accounts: 0 },
    skipped: 0,
  };
  const config = { network: 'mainnet-beta', bulk: { minAccounts: 1 } };
  const creates = [];
  const f = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.redirect, 'error');
    if (url.endsWith('/api/scans')) return Response.json(report);
    if (url.endsWith('/release')) return Response.json({});
    if (url.endsWith('/config')) return Response.json(config);
    if (url.endsWith('/bulk') && init.method === 'GET')
      return Response.json({ available: false });
    if (url.endsWith('/bulk')) creates.push(JSON.parse(init.body));
    else assert(url.endsWith('/api/bulk/' + job.token));
    return Response.json(job);
  });
  return { report, job, config, creates, f };
}
test('preparation is opt-in, stable per scan, secret-free when serialized', async (t) => {
  const { creates, job } = setup(t);
  const result = await scan(wallet);
  assert.equal(creates.length, 0);
  const a = await result.prepareBulk(policy);
  assert.equal(a.quote.estimatedNetLamports, 1740852n);
  assert.equal(a.exportClaimCode(), job.token);
  assert(
    !JSON.stringify(a, (_, v) =>
      typeof v === 'bigint' ? String(v) : v,
    ).includes(job.token),
  );
  await result.prepareBulk(policy);
  assert.equal(creates[0].requester, creates[1].requester);
  assert.equal((await a.status()).state, 'pending');
});
test('rejects incomplete coverage and impossible or missing policies locally', async (t) => {
  const { report, creates } = setup(t);
  const result = await scan(wallet);
  await assert.rejects(result.prepareBulk(), { code: 'INVALID_FEE_CAP' });
  await assert.rejects(result.prepareBulk({ ...policy, maxFeeBps: 1001 }), {
    code: 'INVALID_FEE_CAP',
  });
  await assert.rejects(
    result.prepareBulk({ ...policy, minEstimatedNetLamports: 3000000n }),
    {
      code: 'BELOW_MINIMUM',
    },
  );
  report.quickStatus = 'partial';
  await assert.rejects((await scan(wallet)).prepareBulk(policy), {
    code: 'INCOMPLETE_SCAN',
  });
  assert.equal(creates.length, 0);
});
test('web fallback cases create no bulk jobs', async (t) => {
  const { config, creates } = setup(t);
  const result = await scan(wallet);
  config.bulk.minAccounts = 2;
  await assert.rejects(result.prepareBulk(policy), {
    code: 'BELOW_BULK_THRESHOLD',
  });
  config.bulk = { minAccounts: 1, restricted: true };
  await assert.rejects(result.prepareBulk(policy), {
    code: 'BULK_NOT_AVAILABLE',
  });
  config.bulk = null;
  await assert.rejects(result.prepareBulk(policy), {
    code: 'BULK_NOT_AVAILABLE',
  });
  assert.equal(creates.length, 0);
});
test('fails closed on fee, estimate, account, wallet, and expiry mismatch', async (t) => {
  const { job } = setup(t);
  const r = await scan(wallet);
  await assert.rejects(r.prepareBulk({ ...policy, maxFeeBps: 999 }), {
    code: 'FEE_LIMIT',
  });
  await assert.rejects(
    r.prepareBulk({ ...policy, minEstimatedNetLamports: 1800000n }),
    {
      code: 'BELOW_MINIMUM',
    },
  );
  job.estimate.accounts = 2;
  await assert.rejects(r.prepareBulk(policy), { code: 'SCOPE_MISMATCH' });
  job.wallet = serviceWallet;
  await assert.rejects(r.prepareBulk(policy), { code: 'INVALID_JOB' });
  job.wallet = wallet;
  job.expired = true;
  await assert.rejects(r.prepareBulk(policy), { code: 'EXPIRED_JOB' });
});
test('no signing without matching wallet, valid RPC and approval', async (t) => {
  setup(t);
  const job = await (await scan(wallet)).prepareBulk(policy);
  const signer = { address: wallet, signTransactions: () => assert.fail() };
  await assert.rejects(job.execute({}), { code: 'WALLET_MISMATCH' });
  await assert.rejects(job.execute({ signer }), { code: 'APPROVAL_REQUIRED' });
  await assert.rejects(
    job.execute({ signer, approve: () => true, rpc: 'http://rpc.invalid' }),
    {
      code: 'INVALID_RPC',
    },
  );
});
test('full scans protect position accounts and incomplete results', async (t) => {
  const { report } = setup(t);
  Object.assign(report, {
    deepStatus: 'complete',
    history: { status: 'complete', findings: [], nonces: [] },
    protocols: {
      status: 'complete',
      modules: {
        'meteora-damm-v2-positions': {
          status: 'complete',
          findings: [{ nftAccount: account }],
        },
      },
    },
  });
  const result = await scanFull(wallet);
  assert.equal(result.bulkInventory.accounts, 0);
  report.deepStatus = 'partial';
  await assert.rejects((await scanFull(wallet)).prepareBulk(policy), {
    code: 'INCOMPLETE_SCAN',
  });
});
test('reports finalized service and net separately, refuses inconsistent totals', async (t) => {
  const { job } = setup(t);
  const bulk = await (await scan(wallet)).prepareBulk(policy);
  Object.assign(job, {
    states: { finalized: 1 },
    complete: true,
    done: {
      accounts: 1,
      grossLamports: 2039280,
      netLamports: 1830852,
      serviceLamports: 203428,
    },
  });
  const r = await bulk.status();
  assert.equal(r.state, 'complete');
  assert.equal(r.networkLamports, 5000n);
  job.states = { blocked: 1 };
  assert.equal((await bulk.status()).state, 'blocked');
  job.done.netLamports += 9000;
  await assert.rejects(bulk.status(), { code: 'INVALID_RECEIPT' });
});
import { createBulkApproval, checkBulkStatus } from 'solsaver-sdk';
test('operator policy checks recipient, scope, fee, expiry, minimum and reserve once', async (t) => {
  setup(t);
  const job = await (await scan(wallet)).prepareBulk(policy);
  const allowed = [{ account, kind: 'token' }];
  const cfg = {
    ...policy,
    wallet,
    serviceWallet,
    allowed,
    maxNetworkReserveLamports: 105000n,
    expiresAt: Date.now() + 30000,
  };
  const accept = createBulkApproval(cfg);
  allowed[0].kind = 'token-excess';
  for (const patch of [
    { serviceWallet: wallet },
    { wallet: serviceWallet },
    { expiresAt: 'bad' },
    { estimatedNetLamports: 1n },
    { serviceFeeBps: 1001 },
    { networkReserveLamports: 105001n },
  ])
    assert.equal(accept({ ...job.quote, ...patch }, job.accounts), false);
  assert(!accept(job.quote, allowed));
  assert(!accept(job.quote, []));
  assert(!accept(job.quote, [{ account: serviceWallet, kind: 'token' }]));
  assert.equal(
    job.quote.estimatedServiceLamports +
      job.quote.estimatedNetLamports +
      job.quote.networkReserveLamports,
    job.quote.grossLamports,
  );
  assert(accept(job.quote, job.accounts));
  assert(!accept(job.quote, job.accounts));
  assert.throws(() => createBulkApproval({ ...cfg, expiresAt: 0 }), {
    code: 'INVALID_EXPIRY',
  });
  assert.throws(
    () => createBulkApproval({ ...cfg, allowed: [...allowed, ...allowed] }),
    {
      code: 'INVALID_ALLOWLIST',
    },
  );
});
test('status ticket survives restart, checks identity, and only performs GET', async (t) => {
  const { f } = setup(t);
  const job = await (await scan(wallet)).prepareBulk(policy);
  const ticket = JSON.parse(JSON.stringify(job.exportStatusTicket()));
  const n = f.mock.callCount();
  assert.equal((await checkBulkStatus(ticket)).state, 'pending');
  await assert.rejects(checkBulkStatus({ ...ticket, id: 'd'.repeat(48) }), {
    code: 'INVALID_RECEIPT',
  });
  await assert.rejects(checkBulkStatus({ ...ticket, accounts: 5 }), {
    code: 'INVALID_RECEIPT',
  });
  await assert.rejects(checkBulkStatus({ ...ticket, token: 'wrong' }), {
    code: 'INVALID_TICKET',
  });
  assert.equal(f.mock.callCount(), n + 3);
  assert(f.mock.calls.slice(n).every((c) => c.arguments[1].method === 'GET'));
});
test('integration credential only on scan start and bulk creation', async (t) => {
  const { f } = setup(t);
  const integrationKey = 'ss_' + 'a'.repeat(64);
  const job = await (
    await scan(wallet, { integrationKey })
  ).prepareBulk(policy);
  await job.status();
  const calls = f.mock.calls.map((c) => c.arguments);
  const auth = calls.filter(([, init]) => init.headers.authorization);
  assert.equal(auth.length, 2);
  assert(auth[0][0].endsWith('/api/scans'));
  assert(auth[1][0].endsWith('/bulk'));
  for (const [url, init] of calls) {
    assert(!url.includes(integrationKey));
    assert(!init.body?.includes(integrationKey));
  }
  assert(!JSON.stringify(job.exportStatusTicket()).includes(integrationKey));
});

test('approved SDK threshold is used only for keyed preparation', async (t) => {
  const { config } = setup(t);
  config.bulk.minAccounts = 200;
  config.bulk.sdkMinAccounts = 1;
  const anonymous = await scan(wallet);
  await assert.rejects(anonymous.prepareBulk(policy), {
    code: 'BELOW_BULK_THRESHOLD',
  });
  const keyed = await scan(wallet, { integrationKey: 'ss_' + 'a'.repeat(64) });
  const job = await keyed.prepareBulk(policy);
  assert.equal(job.quote.accounts, 1);
});

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
test('public autoRecover integration previews a real SDK quote without a signer call', async (t) => {
  const { report, creates } = setup(t);
  report.quick.scannedAt = new Date().toISOString();
  const stateDir = await mkdtemp(join(tmpdir(), 'auto-preview-'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const result = await autoRecover({
    policy: {
      wallet,
      serviceWallet,
      execute: false,
      expiresAt: Date.now() + 60000,
      maxFeeBps: 1000,
      minEstimatedNetLamports: 100n,
      minBatchNetLamports: 100n,
      maxNetworkLamportsPerRun: 105000n,
      maxNetworkLamportsPerDay: 105000n,
    },
    signer: {
      address: wallet,
      signTransactions: () => {
        throw Error('must not sign');
      },
    },
    rpc: 'https://rpc.test',
    stateDir,
    integrationKey: 'ss_' + 'a'.repeat(64),
    fullBudgetAvailable: false,
    withIdleWallet: (run) => run([{ account, kind: 'token' }]),
  });
  assert.equal(result.state, 'preview');
  assert.equal(creates.length, 1);
});

test('an authorized full cycle surfaces all modules while the quote stays token-only', async (t) => {
  const { report, creates } = setup(t);
  Object.assign(report, {
    deepStatus: 'complete',
    history: { status: 'complete', nonces: [], findings: [], errors: [] },
    protocols: {
      status: 'complete',
      modules: Object.fromEntries(
        expectedModules.map((name) => [
          name,
          {
            status: 'complete',
            findings: [{ kind: 'token', lamports: 999999 }],
          },
        ]),
      ),
    },
  });
  report.quick.scannedAt = new Date().toISOString();
  const stateDir = await mkdtemp(join(tmpdir(), 'full-preview-'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  let observations = 0;
  const options = {
    stateDir,
    requireFullScan: true,
    integrationKey: 'ss_' + 'a'.repeat(64),
    rpc: 'https://rpc.test',
    signer: {
      address: wallet,
      signTransactions() {
        throw Error('unexpected signing');
      },
    },
    policy: {
      ...policy,
      wallet,
      serviceWallet,
      execute: false,
      expiresAt: Date.now() + 60000,
      minBatchNetLamports: 100n,
      maxNetworkLamportsPerRun: 105000n,
      maxNetworkLamportsPerDay: 105000n,
    },
    withIdleWallet: (run) => run([{ account, kind: 'token' }]),
    onCoverage(routes) {
      observations++;
      assert.equal(routes.modules.length, observations === 3 ? 45 : 44);
      if (observations === 3)
        assert.equal(routes.modules.at(-1).route, 'unsupported');
      assert(routes.ownerReview);
    },
  };
  for (let i = 0; i < 2; i++) {
    const result = await autoRecover(options);
    assert.equal(result.state, 'preview');
    assert.equal(result.estimate.accounts, 1);
  }
  assert.equal(observations, 2);
  assert.equal(creates.length, 2);
  report.protocols.modules.unknown = { status: 'complete', findings: [] };
  assert.equal((await autoRecover(options)).state, 'scan-unavailable');
  assert.equal(creates.length, 2);
});

test('signing session refuses a switched wallet, expiry or cancellation', async () => {
  const { checkSession } = await import(new URL('bulk.js', import.meta.resolve('solsaver-sdk')));
  const job = { wallet, expiresAt: new Date(Date.now() + 60000).toISOString() };
  const signer = { address: wallet };
  const controller = new AbortController();
  const check = () => checkSession(job, signer, controller.signal, Error);
  check();
  signer.address = serviceWallet;
  assert.throws(check, /WALLET_MISMATCH/);
  signer.address = wallet;
  job.expiresAt = new Date(0).toISOString();
  assert.throws(check, /EXPIRED_JOB/);
  controller.abort();
  assert.throws(check, { name: 'AbortError' });
});

test('a full scan lists only Save deposits that can be withdrawn here', async (t) => {
  const { report } = setup(t);
  const [position, reserve, mint] = [
    'BPFLoaderUpgradeab1e11111111111111111111111',
    'So1endDq2YkqhipRh3WViPa8hdiSpxWy6z3Z6tMCpAo',
    'So11111111111111111111111111111111111111112',
  ];
  Object.assign(report, {
    deepStatus: 'complete',
    history: { status: 'complete', nonces: [], findings: [], errors: [] },
    protocols: {
      status: 'complete',
      modules: Object.fromEntries(
        expectedModules.map((name) => [name, { status: 'complete', findings: [] }]),
      ),
    },
  });
  const deposit = { reserve, mint, decimals: 9, estimatedRaw: '2500000000', limited: false };
  report.protocols.modules['save-solend'].findings = [
    { account: position, borrowEntries: 0, deposits: [{ ...deposit, withdrawable: true }, deposit] },
    { account: position, borrowEntries: 1, deposits: [{ ...deposit, withdrawable: true }] },
    { account: position, borrowEntries: 0 },
  ];
  report.quick.scannedAt = new Date().toISOString();
  const result = await scanFull(wallet, { timeoutMs: 2000, pollMs: 1 });
  assert.deepEqual(result.saveDeposits, [
    {
      kind: 'save-withdraw',
      account: position,
      reserve,
      receipt: false,
      mint,
      decimals: 9,
      estimatedRaw: 2500000000n,
      limited: false,
    },
  ]);
  assert.equal(result.claims.length, 0, 'never mixed with SOL claims');
});

test('a full scan lists the wallet\'s own deploy buffers as buffer-close claims', async (t) => {
  const { report } = setup(t);
  const buffer = 'BPFLoaderUpgradeab1e11111111111111111111111';
  Object.assign(report, {
    deepStatus: 'complete',
    history: { status: 'complete', nonces: [], findings: [], errors: [] },
    protocols: {
      status: 'complete',
      modules: Object.fromEntries(
        expectedModules.map((name) => [name, { status: 'complete', findings: [] }]),
      ),
    },
  });
  report.protocols.modules['program-buffers'].findings = [
    { account: buffer, lamports: 1640000000, authority: wallet },
    { account: 'x', lamports: 0 },
  ];
  report.quick.scannedAt = new Date().toISOString();
  const result = await scanFull(wallet, { timeoutMs: 2000, pollMs: 1 });
  assert.deepEqual(
    result.claims.filter((c) => c.kind === 'buffer-close'),
    [{ kind: 'buffer-close', account: buffer, lamports: 1640000000n }],
  );
  report.protocols.modules['program-buffers'].status = 'partial';
  const partial = await scanFull(wallet, { timeoutMs: 2000, pollMs: 1 }).catch((e) => e);
  assert.ok(
    partial instanceof Error ||
      !partial.claims.some((c) => c.kind === 'buffer-close'),
  );
});
