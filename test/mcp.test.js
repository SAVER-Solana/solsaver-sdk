import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHandler, sol, TOOLS } from 'solsaver-sdk/mcp';

const wallet = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
const call = (handle, name, args) =>
  handle({
    jsonrpc: '2.0',
    id: 7,
    method: 'tools/call',
    params: { name, arguments: args },
  });

test('exact SOL amounts', () => {
  assert.equal(sol(2039280n), '0.00203928');
  assert.equal(sol(5000000000n), '5');
  assert.equal(sol('1'), '0.000000001');
});

test('initialize and tools/list follow MCP and never mention keys as input', async () => {
  const handle = createHandler({ integrationKey: '' });
  const init = await handle({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26' },
  });
  assert.equal(init.result.protocolVersion, '2025-03-26');
  assert.equal(init.result.serverInfo.name, 'solsaver');
  const pkg = createRequire(import.meta.resolve('solsaver-sdk'))('./package.json');
  assert.equal(init.result.serverInfo.version, pkg.version);
  assert.equal(
    await handle({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    null,
  );
  const list = await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.deepEqual(
    list.result.tools.map((t) => t.name),
    ['scan_wallet', 'create_claim_link'],
  );
  for (const t of TOOLS)
    assert.deepEqual(
      Object.keys(t.inputSchema.properties).filter((k) =>
        /key|seed|secret/i.test(k),
      ),
      [],
    );
  assert.equal(
    (await handle({ jsonrpc: '2.0', id: 3, method: 'nope' })).error.code,
    -32601,
  );
});

test('a full scan reports claimable SOL and review sources', async () => {
  const handle = createHandler({
    integrationKey: '',
    scanFull: async () => ({
      bulkInventory: {
        accounts: 3,
        close: 2,
        excess: 1,
        grossLamports: 6117840n,
      },
      routes: {
        complete: true,
        nonceRows: 1,
        modules: [
          { name: 'pump-creator-fees', findings: 2, route: 'owner-review' },
          { name: 'kamino-obligations', findings: 1, route: 'inventory' },
        ],
      },
    }),
  });
  const r = (await call(handle, 'scan_wallet', { address: wallet })).result;
  assert.match(
    r.content[0].text,
    /about 0\.00611784 SOL before fees, in 3 token accounts/,
  );
  assert.match(
    r.content[0].text,
    /pump-creator-fees \(2\), nonce accounts \(1\)/,
  );
  assert.match(r.content[0].text, /create_claim_link/);
  assert.equal(r.structuredContent.claimableGrossSol, '0.00611784');
  assert.ok(!/kamino/.test(r.content[0].text));
});

test('without a human check the token scan answers, and errors become plain advice', async () => {
  const handle = createHandler({
    integrationKey: '',
    scanFull: async () => {
      throw Object.assign(Error('x'), { code: 'TURNSTILE_REQUIRED' });
    },
    scan: async (address) => {
      if (address === 'bad')
        throw Object.assign(Error('x'), { code: 'INVALID_ADDRESS' });
      return {
        bulkInventory: { accounts: 0, close: 0, excess: 0, grossLamports: 0n },
        recoverySummary: { complete: true },
      };
    },
  });
  const r = (await call(handle, 'scan_wallet', { address: wallet })).result;
  assert.equal(r.structuredContent.depth, 'quick');
  assert.match(r.content[0].text, /No empty token accounts/);
  const bad = (
    await call(handle, 'scan_wallet', { address: 'bad', full: false })
  ).result;
  assert.equal(bad.isError, true);
  assert.match(bad.content[0].text, /never a private key/);
});

test('a trial key or a paused full scan still gets the token scan', async () => {
  for (const code of ['QUICK_ONLY', 'SCAN_BUDGET_DEEP']) {
    const handle = createHandler({
      scanFull: async () => {
        throw Object.assign(Error('x'), { code });
      },
      scan: async () => ({
        bulkInventory: { accounts: 0, close: 0, excess: 0, grossLamports: 0n },
        recoverySummary: { complete: true },
      }),
    });
    const r = (await call(handle, 'scan_wallet', { address: wallet })).result;
    assert.notEqual(r.isError, true, code);
    assert.equal(r.structuredContent.depth, 'quick');
  }
});
test('a claim link is attributed only when a partner key is set', async () => {
  let asked;
  const make = (integrationKey) =>
    createHandler({
      integrationKey,
      scan: async () => ({
        createReviewLink: async (options) => {
          asked = options;
          return {
            url: 'https://solsaver.site/#handoff=' + 'a'.repeat(48),
            expiresAt: Date.now() + 3600000,
          };
        },
      }),
    });
  const r = (await call(make(''), 'create_claim_link', { address: wallet }))
    .result;
  assert.deepEqual(asked, { claimAll: true });
  assert.match(r.content[0].text, /#handoff=a{48}/);
  await call(make('ss_' + 'b'.repeat(64)), 'create_claim_link', {
    address: wallet,
  });
  assert.deepEqual(asked, { claimAll: true, attribute: true });
});

test('the command speaks JSON-RPC on stdout only', async () => {
  const child = spawn(process.execPath, [
    fileURLToPath(import.meta.resolve('solsaver-sdk/mcp')),
  ]);
  child.stdin.write(
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n',
  );
  const out = await new Promise((resolve) =>
    child.stdout.once('data', (d) => resolve(String(d))),
  );
  child.kill();
  assert.deepEqual(JSON.parse(out).result.tools.length, 2);
});

test('incomplete reports never promise immediately claimable balances', async () => {
  const handle = createHandler({
    integrationKey: '',
    scan: async () => ({
      bulkInventory: { accounts: 1, close: 1, excess: 0, grossLamports: 1000000n },
      recoverySummary: { complete: false },
      stakeAccounts: 1, stakeLamports: 10000000n,
    }),
  });
  const r = (await call(handle, 'scan_wallet', {address: wallet, full: false})).result;
  assert.match(r.content[0].text, /INCOMPLETE/);
  assert.doesNotMatch(r.content[0].text, /Claimable now|Stake that can be withdrawn|create_claim_link/);
});

test('history alone offers a private review, never extra bulk SOL or an incomplete claim', async () => {
  for (const complete of [true, false]) {
    const handle = createHandler({
      integrationKey: '',
      scanFull: async () => ({
        bulkInventory: { accounts: 0, close: 0, excess: 0, grossLamports: 0n },
        routes: { complete, historyRows: 2, modules: [] },
      }),
    });
    const r = (await call(handle, 'scan_wallet', {address: wallet})).result;
    assert.equal(r.structuredContent.historyFindings, 2);
    assert.equal(r.structuredContent.claimableAccounts, 0);
    assert.equal(r.content[0].text.includes('history findings (2, may overlap)'), complete);
    assert.equal(r.content[0].text.includes('create_claim_link'), complete);
  }
});
