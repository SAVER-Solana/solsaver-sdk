import { scanMany, scanMetrics, scanFull, scan } from 'solsaver-sdk';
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
      wallet,
      complete: true,
      accounts: [{ account: c, status: 'candidate', lamports: 123 }],
    },
    deepStatus: 'complete',
    history: { status: 'complete', nonces: [], findings: [{ private: 'secret' }] },
    protocols: { status: 'complete', modules: { x: { status: 'complete', findings: [] } } },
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
  const iter = scanMany([a, b]);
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
