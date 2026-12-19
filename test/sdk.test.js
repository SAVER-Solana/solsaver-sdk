import test from 'node:test';
import assert from 'node:assert/strict';
import { scan, summarize, SolsaverError } from 'solsaver-sdk';

const wallet = '11111111111111111111111111111111';
const account = 'So11111111111111111111111111111111111111112';
const second = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const id = 'b'.repeat(48);
function report() {
  return {
    wallet,
    id,
    quickStatus: 'complete',
    quick: {
      wallet,
      complete: true,
      accounts: [
        { account, status: 'candidate', lamports: 123, excessEligible: true, excessLamports: 12 },
        { account: second, status: 'active', lamports: 500, excessEligible: true, excessLamports: 10 },
      ],
    },
  };
}
function mock(t, handler) {
  return t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.redirect, 'error');
    const response = handler(url, init);
    return response instanceof Response ? response : Response.json(response);
  });
}
test('counts each account once, excluding native wallet balance', () => {
  const r = report();
  r.quick.balanceLamports = 99999999;
  const result = summarize(r);
  assert.equal(result.grossLamports, 133n);
  assert.equal(result.emptyAccounts, 1);
  assert.equal(result.excessAccounts, 1);
});
test('keeps precision above safe aggregate size', () => {
  const r = report();
  r.quick.accounts[0].lamports = Number.MAX_SAFE_INTEGER;
  assert.equal(summarize(r).grossLamports, 9007199254741001n);
});
test('blocks duplicates, impossible amounts and unsafe integer inputs', () => {
  const r = report();
  r.quick.accounts[1].excessLamports = 501;
  assert.throws(() => summarize(r), SolsaverError);
  r.quick.accounts[1].excessLamports = 0;
  r.quick.accounts[0].lamports = 2 ** 53;
  assert.throws(() => summarize(r), SolsaverError);
  r.quick.accounts = [r.quick.accounts[1], r.quick.accounts[1]];
  assert.throws(() => summarize(r), { code: 'DUPLICATE_ACCOUNT' });
});
test('separates protocol findings and protects position accounts', () => {
  const r = report();
  r.protocols = {
    modules: {
      'meteora-damm-v2-positions': { status: 'complete', findings: [{ nftAccount: account }] },
    },
  };
  const result = summarize(r);
  assert.equal(result.grossLamports, 10n);
  assert.equal(result.protocols[0].findings, 1);
});
test('partial results and warnings remain visible', () => {
  const r = report();
  r.quickStatus = 'partial';
  r.quick.warnings = ['Incomplete coverage'];
  const result = summarize(r);
  assert.equal(result.complete, false);
  assert.deepEqual(result.warnings, r.quick.warnings);
});
test('rejects malformed addresses, key arrays, and pre-cancelled scans locally', async (t) => {
  const f = mock(t, () => null);
  for (const key of ['wallet', '1'.repeat(33), 'z'.repeat(44), '0'.repeat(32), Array(64).fill(0)])
    await assert.rejects(scan(key), { code: 'INVALID_ADDRESS' });
  await assert.rejects(scan(wallet, { signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal(f.mock.callCount(), 0);
});
test('reused scan, release and opt-in private link', async (t) => {
  const calls = [];
  mock(t, (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body });
    if (url.endsWith('/wallet-handoff')) return { token: 'a'.repeat(48), expiresAt: Date.now() + 60000 };
    return { ...report(), reused: true };
  });
  const result = await scan(wallet);
  assert(result.reused);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].body.deep, false);
  assert.equal(calls[1].body.clientId, calls[0].body.clientId);
  assert(calls[1].url.endsWith('/release'));
  assert.equal(
    (await result.createReviewLink()).url,
    'https://solsaver.site/#handoff=' + 'a'.repeat(48),
  );
  assert.equal(calls.length, 3);
});
test('rejects a mismatched wallet and malformed scan ID', async (t) => {
  let r = { ...report(), wallet: second };
  mock(t, () => r);
  await assert.rejects(scan(wallet), { code: 'WALLET_MISMATCH' });
  r = { ...report(), id: '../../other' };
  await assert.rejects(scan(wallet), { code: 'INVALID_REPORT' });
});
test('HTTP errors do not leak response bodies or retry', async (t) => {
  const f = mock(t, () => new Response('private', { status: 429 }));
  await assert.rejects(scan(wallet), {
    code: 'RATE_LIMITED',
    status: 429,
    message: 'SOLSAVER RATE_LIMITED (HTTP 429)',
  });
  assert.equal(f.mock.callCount(), 1);
});
test('stops polling and releases on timeout', async (t) => {
  const f = mock(t, () => ({ ...report(), quickStatus: 'running' }));
  await assert.rejects(scan(wallet, { timeoutMs: 50 }), { name: 'TimeoutError' });
  assert.equal(f.mock.callCount(), 2);
  assert(f.mock.calls[1].arguments[0].endsWith('/release'));
});
test('rejects expired handoffs', async (t) => {
  mock(t, (url) => (url.endsWith('/wallet-handoff') ? { token: id, expiresAt: 1 } : report()));
  const result = await scan(wallet);
  await assert.rejects(result.createReviewLink(), { code: 'INVALID_HANDOFF' });
});
test('failed scans cannot become empty results', async (t) => {
  mock(t, () => ({ ...report(), quickStatus: 'failed' }));
  await assert.rejects(scan(wallet), { code: 'SCAN_FAILED' });
});
