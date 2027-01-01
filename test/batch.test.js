import { expectedModules } from 'solsaver-sdk';
const emptyModules = () =>
  Object.fromEntries(expectedModules.map((name) => [name, { status: 'complete', findings: [] }]));
import { scanChanges, scanMany, scanMetrics, scanFull, scan } from 'solsaver-sdk';
import test from 'node:test';
import assert from 'node:assert/strict';
const a = '1'.repeat(32),
  b = 'So11111111111111111111111111111111111111112',
  c = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const collect = async (iter) => {
  const rows = [];
  for await (const item of iter) rows.push(item);
  return rows;
};
function fixture(wallet) {
  return {
    wallet,
    id: 'a'.repeat(48),
    quickStatus: 'complete',
    quick: {
      scannedAt: '2026-01-01T00:00:00.000Z',
      wallet,
      complete: true,
      accounts: [{ account: c, status: 'candidate', lamports: 123 }],
    },
    deepStatus: 'complete',
    history: { status: 'complete', nonces: [], findings: [{ private: 'secret' }] },
    protocols: {
      status: 'complete',
      modules: { x: { status: 'complete', findings: [] }, ...emptyModules() },
    },
  };
}
function setup(t, handler = ({ wallet }) => Response.json(fixture(wallet))) {
  const sent = [],
    released = [];
  t.mock.method(globalThis, 'fetch', async (url, { body, signal }) => {
    if (url.endsWith('/release')) {
      released.push(url);
      return Response.json({});
    }
    const data = JSON.parse(body);
    sent.push(data);
    return handler(data, signal);
  });
  return { sent, released };
}
test('deduplicates, bounds prefetch and releases on early break', async (t) => {
  const { sent, released } = setup(t);
  for await (const item of scanMany([a, a, b, c], { concurrency: 2 })) {
    assert(item.ok);
    break;
  }
  assert.deepEqual(
    sent.map((x) => x.wallet),
    [a, b],
  );
  assert.equal(released.length, 2);
});
test('validates entire input before network access', async (t) => {
  const { sent } = setup(t);
  for (const args of [
    [[a, 'bad']],
    [[a], { concurrency: 5 }],
    [[a], { mode: 'invalid' }],
    [[a], { turnstileToken: 'private' }],
    [Array(1001).fill(a)],
  ])
    await assert.rejects(collect(scanMany(...args)));
  assert.equal(sent.length, 0);
});
test('full mode keeps per-wallet progress and excludes identifiers from metrics', async (t) => {
  const { sent } = setup(t);
  const progress = [];
  const items = await collect(
    scanMany([a, b, a], { mode: 'full', onProgress: (w) => progress.push(w) }),
  );
  assert.deepEqual(progress, [a, b]);
  assert(sent.every((x) => x.deep));
  assert.equal(items.length, 2);
  const metrics = scanMetrics(items[0].result);
  assert.equal(metrics.historyFindingCount, 1);
  assert.equal(metrics.quickGrossLamports, '123');
  assert(!JSON.stringify(metrics).includes(a));
  assert(!JSON.stringify(metrics).includes('secret'));
});
test('429 stops scheduling and preserves retry delay', async (t) => {
  const { sent } = setup(t, () =>
    Response.json({}, { status: 429, headers: { 'retry-after': '7' } }),
  );
  const iter = scanMany([a, b], { maxRetryWaitMs: 0 });
  const item = (await iter.next()).value;
  assert.equal(item.ok, false);
  assert.equal(item.error.retryAfterMs, 7000);
  await assert.rejects(iter.next(), { code: 'BATCH_STOPPED' });
  assert.equal(sent.length, 1);
});
test('human check required never downgrades or submits other wallets', async (t) => {
  const { sent } = setup(t, () => Response.json({ code: 'TURNSTILE_REQUIRED' }, { status: 403 }));
  const it = scanMany([a, b], { mode: 'full' });
  assert.equal((await it.next()).value.error.code, 'TURNSTILE_REQUIRED');
  await assert.rejects(it.next(), { code: 'BATCH_STOPPED' });
  assert.equal(sent.length, 1);
});
test('isolates wallet errors and keeps partial reports distinct', async (t) => {
  setup(t, ({ wallet }) =>
    Response.json({ ...fixture(wallet), quickStatus: wallet === a ? 'failed' : 'partial' }),
  );
  const [one, two] = await collect(scanMany([a, b]));
  assert(!one.ok);
  assert(two.ok);
  assert(!two.result.complete);
  assert.equal(scanMetrics(two.result).nonceCount, null);
});
test('abort cancels active work', async (t) => {
  const controller = new AbortController();
  setup(
    t,
    (_, signal) =>
      new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason));
        queueMicrotask(() => controller.abort());
      }),
  );
  await assert.rejects(collect(scanMany([a, b], { signal: controller.signal, concurrency: 2 })), {
    name: 'AbortError',
  });
});
test('history errors, truncated modules or stop reasons disable bulk', async (t) => {
  const data = fixture(a);
  setup(t, () => Response.json(data));
  for (const update of [
    () => (data.history.errors = ['timeout']),
    () => {
      data.history.errors = [];
      data.protocols.modules.x.findingCount = 1;
    },
    () => {
      data.protocols.modules.x.findingCount = 0;
      data.stopReason = 'paused';
    },
  ]) {
    update();
    const result = await scanFull(a);
    assert(!result.complete);
    await assert.rejects(result.prepareBulk(), { code: 'INCOMPLETE_SCAN' });
  }
});
test('non-owned, native and authority-blocked candidates excluded from gross', async (t) => {
  const data = fixture(a);
  setup(t, () => Response.json(data));
  for (const extra of [
    { isNative: true },
    { tokenOwnerMatches: false },
    { closeAuthorityMatches: false },
  ]) {
    data.quick.accounts[0] = { ...fixture(a).quick.accounts[0], ...extra };
    assert.equal((await scan(a)).grossLamports, 0n);
  }
});
test('JSON checkpoints suppress duplicate alerts and never contain capabilities', async (t) => {
  setup(t);
  const [first] = await collect(scanChanges([a, a]));
  assert.equal(first.kind, 'first');
  assert(first.alert);
  const json = JSON.stringify(first.checkpoint);
  assert(!json.includes('secret') && !json.includes('a'.repeat(48)) && !json.includes(c));
  const [again] = await collect(scanChanges([a], { previous: [JSON.parse(json)] }));
  assert.equal(again.kind, 'unchanged');
  assert(!again.alert);
  assert.equal(again.deltaLamports, 0n);
});
test('resume skips recent wallets, including after an early break', async (t) => {
  const { sent } = setup(t, ({ wallet }) => {
    const r = fixture(wallet);
    r.quick.scannedAt = new Date().toISOString();
    return Response.json(r);
  });
  const previous = [];
  for await (const row of scanChanges([a, b])) {
    previous.push(row.checkpoint);
    break;
  }
  const [item] = await collect(scanChanges([a, b], { previous, minIntervalMs: 60000 }));
  assert.equal(item.wallet, b);
  assert.equal(sent.length, 2);
});
test('exact threshold, positive and negative changes', async (t) => {
  const r = fixture(a);
  setup(t, () => Response.json(r));
  const [first] = await collect(scanChanges([a]));
  const opts = { previous: [first.checkpoint], minIncreaseLamports: 10n };
  for (const [n, kind, alert] of [
    [132, 'increase', false],
    [133, 'increase', true],
    [122, 'decrease', false],
  ]) {
    r.quick.accounts[0].lamports = n;
    const [row] = await collect(scanChanges([a], opts));
    assert.equal(row.kind, kind);
    assert.equal(row.alert, alert);
    assert.equal(row.deltaLamports, BigInt(n - 123));
  }
});
test('partial, stale, missing timestamps and errors do not replace baselines', async (t) => {
  const r = fixture(a);
  setup(t, () => Response.json(r));
  const [first] = await collect(scanChanges([a]));
  for (const [status, date, kind] of [
    ['partial', '2026-01-02', 'partial'],
    ['complete', '2025-12-01', 'stale'],
    ['complete', undefined, 'stale'],
    ['failed', undefined, 'error'],
  ]) {
    r.quickStatus = status;
    r.quick.scannedAt = date;
    const [row] = await collect(scanChanges([a], { previous: [first.checkpoint] }));
    assert.equal(row.kind, kind);
    assert(!row.alert);
    assert(!('checkpoint' in row));
  }
});
test('full scan separates non-monetary changes from quick estimate', async (t) => {
  const r = fixture(a);
  setup(t, () => Response.json(r));
  const [first] = await collect(scanChanges([a], { mode: 'full' }));
  r.protocols.modules.x.findings.push({ lamports: 1000000 });
  r.history.nonces.push({});
  const [change] = await collect(scanChanges([a], { mode: 'full', previous: [first.checkpoint] }));
  assert.equal(change.kind, 'counts-changed');
  assert(!change.alert);
  assert(change.countsChanged);
  assert.equal(change.deltaLamports, 0n);
});
test('rejects corrupted checkpoints, wrong mode and duplicate baselines before scanning', async (t) => {
  const { sent } = setup(t);
  const [{ checkpoint: x }] = await collect(scanChanges([a]));
  for (const previous of [
    [x, x],
    [{ ...x, quickGrossLamports: '-123' }],
    [{ ...x, mode: 'full' }],
    [{ ...x, scannedAt: 'never' }],
  ])
    await assert.rejects(collect(scanChanges([a], { previous })));
  assert.equal(sent.length, 1);
});
test('authorized full scans stop on key denial and never retry anonymously', async (t) => {
  const key = 'ss_' + 'a'.repeat(64);
  const f = t.mock.method(globalThis, 'fetch', async (_, init) => {
    assert.equal(init.headers.authorization, 'Bearer ' + key);
    assert(JSON.parse(init.body).deep);
    return Response.json({ code: 'INTEGRATION_DENIED' }, { status: 403 });
  });
  await assert.rejects(scanFull(a, { integrationKey: 'bad' }), { code: 'INVALID_INTEGRATION_KEY' });
  const it = scanChanges([a, b], { mode: 'full', integrationKey: key });
  assert.equal((await it.next()).value.error.code, 'INTEGRATION_DENIED');
  await assert.rejects(it.next(), { code: 'BATCH_STOPPED' });
  assert.equal(f.mock.callCount(), 1);
});
import { scanSmart } from 'solsaver-sdk';
test('missing module, updated server manifest and unknown version cannot pass as complete', async (t) => {
  const r = fixture(a);
  setup(t, () => Response.json(r));
  delete r.protocols.modules['jupiter-dca'];
  const out = await scanFull(a);
  assert(!out.complete);
  assert.deepEqual(out.coverage.missingModules, ['jupiter-dca']);
  await assert.rejects(out.prepareBulk(), { code: 'INCOMPLETE_SCAN' });
  r.protocols.modules = emptyModules();
  r.moduleRegistry = { version: 1, names: [...expectedModules, 'future'] };
  assert(!(await scanFull(a)).complete);
  r.moduleRegistry = { version: 2, names: expectedModules };
  assert(!(await scanFull(a)).complete);
});
test('same-count changes are surfaced without adding protocol balances to SOL', async (t) => {
  const r = fixture(a);
  r.quick.accounts = [];
  const list = r.protocols.modules['pump-creator-fees'].findings;
  list.push({ lamports: 50000000 }, { lamports: 2 });
  setup(t, () => Response.json(r));
  const [first] = await collect(scanChanges([a], { mode: 'full' }));
  list.reverse();
  list[0].slot = 123;
  const [same] = await collect(scanChanges([a], { mode: 'full', previous: [first.checkpoint] }));
  assert.equal(same.kind, 'unchanged');
  list[1].lamports = 120000000;
  const [next] = await collect(scanChanges([a], { mode: 'full', previous: [first.checkpoint] }));
  assert.equal(next.kind, 'findings-changed');
  assert(next.findingsChanged);
  assert(!next.alert);
  assert.equal(next.deltaLamports, 0n);
  assert.equal(next.result.recoverySummary.bulkGrossLamports, '0');
});
test('smart scans schedule one request per decision even for empty quick inventory', async (t) => {
  const { sent } = setup(t, ({ wallet }) => {
    const r = fixture(wallet);
    r.quick.accounts = [];
    r.quick.scannedAt = new Date().toISOString();
    return Response.json(r);
  });
  const first = await scanSmart(a);
  assert(first.checkpoint);
  const previousFull = first.checkpoint;
  assert.equal((await scanSmart(a, { previousFull })).mode, 'quick');
  assert.equal((await scanSmart(a, { previousFull, activityChanged: true })).mode, 'full');
  assert((await scanSmart(a, { fullBudgetAvailable: false })).fullDeferred);
  await assert.rejects(scanSmart(b, { previousFull }), { code: 'WALLET_MISMATCH' });
  assert.deepEqual(
    sent.map((x) => x.deep),
    [true, false, true, false],
  );
});
test('the summary says whether every source was searched or only token accounts and stake', async (t) => {
  let deep;
  setup(t, ({ wallet, ...data }) => {
    deep ??= data.deep;
    const report = fixture(wallet);
    if (!deep) report.deepStatus = 'not-requested';
    return Response.json(report);
  });
  const quick = await scan(a);
  assert.equal(quick.recoverySummary.complete, true);
  assert.equal(quick.recoverySummary.fullScan, false);
  deep = undefined;
  assert.equal((await scanFull(a)).recoverySummary.fullScan, true);
});
test('a long list waits at the start limit and then finishes', async (t) => {
  let limited = 2;
  const { sent } = setup(t, ({ wallet }) =>
    wallet === b && limited-- > 0
      ? Response.json({}, { status: 429, headers: { 'retry-after': '1' } })
      : Response.json(fixture(wallet)),
  );
  const rows = await collect(scanMany([a, b, c]));
  assert.deepEqual(
    rows.map((r) => [r.wallet, r.ok]),
    [a, b, c].map((w) => [w, true]),
  );
  assert.equal(sent.length, 5);
  const controller = new AbortController();
  limited = 99;
  const stopped = collect(scanMany([b], { signal: controller.signal }));
  setTimeout(() => controller.abort(), 50);
  await assert.rejects(stopped, { name: 'AbortError' });
});
