import {
  getUsage,
  getWebhook,
  setWebhook,
  removeWebhook,
  verifyWebhook,
} from 'solsaver-sdk';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
const integrationKey = 'ss_' + 'a'.repeat(64);
const secret = 'whsec_' + 'c'.repeat(64);

test('usage reports revenue as exact bigint lamports and stays compatible without it', async (t) => {
  const base = {
    day: '2026-12-22',
    daily: 10,
    quick: 1,
    full: 0,
    remaining: 9,
  };
  const totals = {
    jobs: 2,
    accounts: 25,
    serviceLamports: '5000',
    netLamports: '45000',
  };
  let body = { ...base, revenue: { today: totals, last30Days: totals } };
  t.mock.method(globalThis, 'fetch', async () => Response.json(body));
  const usage = await getUsage({ integrationKey });
  assert.equal(usage.revenue.today.netLamports, 45000n);
  assert.equal(usage.revenue.last30Days.serviceLamports, 5000n);
  body = base;
  assert.deepEqual(await getUsage({ integrationKey }), base);
  body = {
    ...base,
    revenue: { today: { ...totals, netLamports: -1 }, last30Days: totals },
  };
  await assert.rejects(getUsage({ integrationKey }), /INVALID_USAGE/);
});

test('webhooks are managed with the key only, over the allowlisted route', async (t) => {
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    seen.push([url, init.method, init.headers.authorization, init.body]);
    if (init.method === 'PUT')
      return Response.json({ url: 'https://bot.example.com/hook', secret });
    if (init.method === 'DELETE') return new Response(null, { status: 204 });
    return Response.json({
      webhook: {
        url: 'https://bot.example.com/hook',
        createdAt: '2026-12-22T10:00:00.000Z',
      },
    });
  });
  await assert.rejects(
    setWebhook('http://bot.example.com/', { integrationKey }),
    /WEBHOOK_URL_INVALID/,
  );
  await assert.rejects(
    setWebhook('https://bot.example.com/', {}),
    /INVALID_INTEGRATION_KEY/,
  );
  assert.deepEqual(
    await setWebhook('https://bot.example.com/hook', { integrationKey }),
    {
      url: 'https://bot.example.com/hook',
      secret,
    },
  );
  assert.equal(
    (await getWebhook({ integrationKey })).url,
    'https://bot.example.com/hook',
  );
  assert.equal(await removeWebhook({ integrationKey }), undefined);
  assert.deepEqual(
    seen.map(([url, method, auth]) => [url, method, auth]),
    [
      [
        'https://solsaver.site/api/sdk/webhook',
        'PUT',
        'Bearer ' + integrationKey,
      ],
      [
        'https://solsaver.site/api/sdk/webhook',
        'GET',
        'Bearer ' + integrationKey,
      ],
      [
        'https://solsaver.site/api/sdk/webhook',
        'DELETE',
        'Bearer ' + integrationKey,
      ],
    ],
  );
  assert.equal(
    seen[0][3],
    JSON.stringify({ url: 'https://bot.example.com/hook' }),
  );
});

test('webhook deliveries are verified against the raw body, the secret and the time', () => {
  const event = {
    id: 'evt_1',
    type: 'bulk.completed',
    createdAt: '2026-12-22T10:00:00.000Z',
    data: {
      jobId: 'f'.repeat(48),
      wallet: 'W',
      accounts: 25,
      serviceLamports: '5000',
      netLamports: '45000',
      complete: true,
    },
  };
  const raw = JSON.stringify(event),
    t0 = 1_766_400_000;
  const sign = (body, seconds = t0, key = secret) =>
    't=' +
    seconds +
    ',v1=' +
    createHmac('sha256', key)
      .update(seconds + '.' + body)
      .digest('hex');
  const now = t0 * 1000;
  assert.deepEqual(verifyWebhook(raw, sign(raw), secret, { now }), event);
  assert.deepEqual(
    verifyWebhook(Buffer.from(raw), sign(raw), secret, { now }),
    event,
  );
  for (const [body, header, key, at] of [
    [raw.replace('25', '26'), sign(raw), secret, now],
    [raw, sign(raw, t0, 'whsec_' + 'd'.repeat(64)), secret, now],
    [raw, sign(raw), secret, now + 301000],
    [raw, undefined, secret, now],
    [raw, 'v1=abc', secret, now],
    [raw, sign(raw), 'short', now],
  ])
    assert.throws(
      () => verifyWebhook(body, header, key, { now: at }),
      /INVALID_WEBHOOK_SIGNATURE/,
    );
  const unknown = JSON.stringify({ ...event, type: 'other' });
  assert.throws(
    () => verifyWebhook(unknown, sign(unknown), secret, { now }),
    /INVALID_WEBHOOK_EVENT/,
  );
});
