import { getUsage } from 'solsaver-sdk';
import test from 'node:test';
import assert from 'node:assert/strict';
const integrationKey = 'ss_' + 'a'.repeat(64);
const data = { day: '2026-12-20', daily: 10, quick: 3, full: 2, remaining: 5 };
test('quota is read-only, allowlisted and does not leak the key', async (t) => {
  const calls = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, 'https://solsaver.site/api/sdk/usage');
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.authorization, 'Bearer ' + integrationKey);
    return Response.json({ ...data, debug: integrationKey });
  });
  for (const key of [undefined, 'invalid', ''])
    await assert.rejects(
      getUsage({ integrationKey: key }),
      /INVALID_INTEGRATION_KEY/,
    );
  await assert.rejects(
    getUsage({ integrationKey, signal: AbortSignal.abort() }),
    { name: 'AbortError' },
  );
  assert.deepEqual(await getUsage({ integrationKey }), data);
  assert.equal(calls.mock.callCount(), 1);
});
test('quota rejects impossible dates, incorrect counts and respects retry-after', async (t) => {
  let response;
  t.mock.method(globalThis, 'fetch', async () => response);
  for (const bad of [
    { day: '2026-02-31' },
    { remaining: 7 },
    { quick: -1 },
    { full: 1.5 },
  ]) {
    response = Response.json({ ...data, ...bad });
    await assert.rejects(getUsage({ integrationKey }), /INVALID_USAGE/);
  }
  response = Response.json(
    {},
    { status: 429, headers: { 'retry-after': '7' } },
  );
  await assert.rejects(getUsage({ integrationKey }), {
    code: 'RATE_LIMITED',
    retryAfterMs: 7000,
  });
});
