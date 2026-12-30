import { expectedModules } from 'solsaver-sdk';
const emptyModules = () =>
  Object.fromEntries(
    expectedModules.map((name) => [name, { status: 'complete', findings: [] }]),
  );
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
        {
          account,
          status: 'candidate',
          lamports: 123,
          excessEligible: true,
          excessLamports: 12,
        },
        {
          account: second,
          status: 'active',
          lamports: 500,
          excessEligible: true,
          excessLamports: 10,
        },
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
      'meteora-damm-v2-positions': {
        status: 'complete',
        findings: [{ nftAccount: account }],
      },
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
  for (const key of [
    'wallet',
    '1'.repeat(33),
    'z'.repeat(44),
    '0'.repeat(32),
    Array(64).fill(0),
  ])
    await assert.rejects(scan(key), { code: 'INVALID_ADDRESS' });
  await assert.rejects(scan(wallet, { signal: AbortSignal.abort() }), {
    name: 'AbortError',
  });
  assert.equal(f.mock.callCount(), 0);
});
test('reused scan, release and opt-in private link', async (t) => {
  const calls = [];
  mock(t, (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body });
    if (url.endsWith('/wallet-handoff'))
      return { token: 'a'.repeat(48), expiresAt: Date.now() + 60000 };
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
    message: 'SOLSAVER RATE_LIMITED (HTTP 429): wait retryAfterMs, then retry',
  });
  assert.equal(f.mock.callCount(), 1);
});
test('a short failure while waiting reads the same scan again and never starts a second one', async (t) => {
  let reads = 0;
  const f = mock(t, (url, init) => {
    if (init?.method === 'POST' && url.endsWith('/api/scans'))
      return { ...report(), quickStatus: 'running' };
    if (url.endsWith('/release')) return {};
    if (++reads === 1) throw TypeError('fetch failed');
    if (reads === 2) return new Response('bad gateway', { status: 502 });
    return report();
  });
  const result = await scan(wallet);
  assert.equal(result.wallet, wallet);
  assert.equal(
    f.mock.calls.filter(
      ({ arguments: [url, init] }) =>
        url.endsWith('/api/scans') && init.method === 'POST',
    ).length,
    1,
  );
  assert.equal(reads, 3);
});
test('stops polling and releases on timeout', async (t) => {
  const f = mock(t, () => ({ ...report(), quickStatus: 'running' }));
  await assert.rejects(scan(wallet, { timeoutMs: 50 }), {
    name: 'TimeoutError',
  });
  assert.equal(f.mock.callCount(), 2);
  assert(f.mock.calls[1].arguments[0].endsWith('/release'));
});
test('rejects expired handoffs', async (t) => {
  mock(t, (url) =>
    url.endsWith('/wallet-handoff') ? { token: id, expiresAt: 1 } : report(),
  );
  const result = await scan(wallet);
  await assert.rejects(result.createReviewLink(), { code: 'INVALID_HANDOFF' });
});
test('failed scans cannot become empty results', async (t) => {
  mock(t, () => ({ ...report(), quickStatus: 'failed' }));
  await assert.rejects(scan(wallet), { code: 'SCAN_FAILED' });
});

import { scanFull } from 'solsaver-sdk';
function full() {
  return {
    ...report(),
    deepStatus: 'complete',
    history: {
      status: 'complete',
      nonces: [],
      findings: [{ type: 'example' }],
      errors: [],
    },
    protocols: {
      status: 'complete',
      modules: {
        sample: { status: 'complete', findings: [{ lamports: 500 }] },
        ...emptyModules(),
      },
    },
  };
}
test('full scan requests deep coverage and keeps separate estimates', async (t) => {
  const f = mock(t, () => full());
  const result = await scanFull(wallet, { turnstileToken: 'example' });
  const sent = JSON.parse(f.mock.calls[0].arguments[1].body);
  assert.equal(sent.deep, true);
  assert.equal(sent.turnstileToken, 'example');
  assert(result.complete);
  assert.equal(result.history.findings.length, 1);
  assert.equal(result.modules[0].findings[0].lamports, 500);
  assert.equal(result.grossLamports, 133n);
  assert(
    !JSON.stringify(result, (_, v) =>
      typeof v === 'bigint' ? Number(v) : v,
    ).includes(id),
  );
});
test('partial or paused full coverage is explicit even when quick scan succeeds', async (t) => {
  let r = full();
  mock(t, () => r);
  for (const status of ['partial', 'paused']) {
    r.deepStatus = status;
    const out = await scanFull(wallet);
    assert(!out.complete && out.quickComplete);
  }
  r.deepStatus = 'complete';
  r.protocols.modules.sample.status = 'incomplete';
  assert(!(await scanFull(wallet)).complete);
});
test('full scan retrieves unpaged nonces and checks identity again', async (t) => {
  let r = full();
  const f = mock(t, (url, init) => {
    if (init.method === 'GET') {
      assert(!init.headers['x-solsaver-report']);
      return r;
    }
    return {
      ...full(),
      history: { ...full().history, noncePage: { count: 101 } },
    };
  });
  r.history.nonces = Array.from({ length: 101 }, (_, i) => ({ index: i }));
  assert.equal((await scanFull(wallet)).history.nonces.length, 101);
  r.wallet = second;
  await assert.rejects(scanFull(wallet), { code: 'WALLET_MISMATCH' });
  assert.equal(f.mock.callCount(), 6);
});
test('human check and budget errors cannot silently downgrade a scan', async (t) => {
  let code;
  const f = mock(t, () => Response.json({ code }, { status: 403 }));
  for (code of ['TURNSTILE_REQUIRED', 'TURNSTILE_FAILED', 'SCAN_BUDGET_DEEP']) {
    await assert.rejects(scanFull(wallet), { code });
  }
  assert.equal(f.mock.callCount(), 3);
});
test('waits for user-authorized full scan after handoff, releases client', async (t) => {
  let notified = false;
  const f = mock(t, (url, init) => {
    if (url.endsWith('wallet-handoff'))
      return { token: 'a'.repeat(48), expiresAt: Date.now() + 60000 };
    if (init.method === 'GET') {
      assert(notified);
      return full();
    }
    if (JSON.parse(init.body).deep)
      return Response.json({ code: 'TURNSTILE_REQUIRED' }, { status: 403 });
    return { ...report(), deepStatus: 'not-requested' };
  });
  const r = await scanFull(wallet, {
    onHumanCheck({ url }) {
      assert(url.startsWith('https://solsaver.site/#handoff='));
      notified = true;
    },
  });
  assert(r.complete);
  assert(f.mock.calls.at(-1).arguments[0].endsWith('/release'));
});
test('waits through queued deep scan even if quick inventory is ready', async (t) => {
  const f = mock(t, (url, init) =>
    init.method === 'GET' ? full() : { ...report(), deepStatus: 'queued' },
  );
  assert((await scanFull(wallet)).complete);
  assert.equal(f.mock.callCount(), 3);
});
test('rejects full scan failure, timeout and wrong identity', async (t) => {
  let r = full();
  mock(t, () => r);
  r.deepStatus = 'failed';
  await assert.rejects(scanFull(wallet), { code: 'DEEP_SCAN_FAILED' });
  r.deepStatus = 'running';
  await assert.rejects(scanFull(wallet, { timeoutMs: 50 }), {
    name: 'TimeoutError',
  });
  r.wallet = second;
  await assert.rejects(scanFull(wallet), { code: 'WALLET_MISMATCH' });
});
test('review attribution is opt-in, uses only first-party POST and never enters the link', async (t) => {
  const key = 'ss_' + 'f'.repeat(64),
    calls = [];
  mock(t, (url, init) => {
    if (url.endsWith('/wallet-handoff')) {
      calls.push(init.headers.authorization);
      assert.equal(init.redirect, 'error');
      assert(!init.body.includes(key));
      return { token: id, expiresAt: Date.now() + 10000 };
    }
    return report();
  });
  const r = await scan(wallet, { integrationKey: key });
  await r.createReviewLink();
  const link = await r.createReviewLink({ attribute: true });
  assert.deepEqual(calls, [undefined, 'Bearer ' + key]);
  assert(!link.url.includes(key));
  const anon = await scan(wallet);
  await assert.rejects(anon.createReviewLink({ attribute: true }), {
    code: 'INTEGRATION_REQUIRED',
  });
});
test('a Claim all review link asks for Claim all and sends no accounts', async (t) => {
  const bodies = [];
  mock(t, (url, init) => {
    if (url.endsWith('/wallet-handoff')) {
      bodies.push(JSON.parse(init.body));
      return { token: id, expiresAt: Date.now() + 10000 };
    }
    return report();
  });
  const r = await scan(wallet);
  await r.createReviewLink();
  await r.createReviewLink({ claimAll: true });
  assert.deepEqual(bodies, [
    { purpose: 'browser' },
    { purpose: 'browser', recovery: { recoverAll: true } },
  ]);
  await assert.rejects(r.createReviewLink({ claimAll: 'yes' }), {
    code: 'INVALID_OPTIONS',
  });
});
test('monitor respects active wallets, fee assumptions and never submits anything', async (t) => {
  const { monitor } = await import('solsaver-sdk');
  mock(t, (url) => {
    assert(!url.includes('plans') && !url.includes('/bulk'));
    return {
      ...report(),
      quick: { ...report().quick, scannedAt: new Date().toISOString() },
    };
  });
  const policy = { minEstimatedNetLamports: 100n, networkReserveLamports: 10n };
  for (const [options, expected] of [
    [{}, 'review'],
    [{ recentActivity: [wallet] }, 'active'],
    [{ networkReserveLamports: 200n }, 'below-minimum'],
  ]) {
    const [r] = await Array.fromAsync(
      monitor([wallet], { ...policy, ...options }),
    );
    assert.equal(r.decision, expected);
    if (expected === 'review') assert.equal(r.estimatedQuickNetLamports, 110n);
  }
});
test('a temporarily active or cached wallet is reviewed exactly once when it becomes eligible', async (t) => {
  const { monitor } = await import('solsaver-sdk');
  let reused = false;
  mock(t, () => ({
    ...report(),
    reused,
    quick: { ...report().quick, scannedAt: new Date().toISOString() },
  }));
  for (const cached of [true, false]) {
    let previous = [];
    for (let pass = 0; pass < 3; pass++) {
      reused = cached && pass === 0;
      const [r] = await Array.fromAsync(
        monitor([wallet], {
          previous,
          minIntervalMs: 0,
          recentActivity: !cached && pass === 0 ? [wallet] : [],
          networkReserveLamports: 0n,
          minEstimatedNetLamports: 1n,
        }),
      );
      assert.equal(
        r.decision,
        [cached ? 'unchanged' : 'active', 'review', 'unchanged'][pass],
      );
      assert.equal(!!r.item.checkpoint.reviewDeferred, pass === 0);
      previous = [JSON.parse(JSON.stringify(r.item.checkpoint))];
    }
  }
});
test('all 44 modules have independent routes and incomplete coverage blocks every route', async (t) => {
  const r = full();
  delete r.protocols.modules.sample;
  assert.equal(expectedModules.length, 44);
  for (const m of Object.values(r.protocols.modules))
    m.findings = [{ kind: 'token', lamports: 100000 }];
  const asked = [];
  mock(t, (url, init) => {
    asked.push(new Headers(init.headers).get('x-solsaver-sources'));
    return r;
  });
  const a = await scanFull(wallet);
  // The SDK asks for every source it knows, Mango and Marinade included.
  assert.ok(
    asked.every(
      (h) =>
        h ===
        'vote-withdraw-authority,save-solend,mango-v4-accounts,marinade-tickets',
    ),
  );
  assert.equal(a.routes.modules.length, 44);
  for (const name of ['mango-v4-accounts', 'marinade-tickets'])
    assert.equal(
      a.routes.modules.find((m) => m.name === name).route,
      'owner-review',
    );
  assert.equal(
    a.routes.modules.filter((m) => m.route === 'check-bulk-inventory').length,
    2,
  );
  assert.equal(
    a.routes.modules.find((m) => m.name === 'liquid-staking-holdings').route,
    'inventory',
  );
  assert.equal(
    a.routes.modules.find((m) => m.name === 'jupiter-dca').route,
    'owner-review',
  );
  assert.equal(a.bulkInventory.accounts, 2);
  assert.throws(() => {
    a.routes.modules[0].route = 'claim';
  });
  for (const name of expectedModules) {
    const row = r.protocols.modules[name];
    delete r.protocols.modules[name];
    const b = await scanFull(wallet);
    assert.equal(
      b.routes.modules.find((m) => m.name === name).status,
      'missing',
    );
    assert(b.routes.modules.every((m) => m.route === 'hold'));
    assert.equal(b.routes.hasBulkCandidates, false);
    await assert.rejects(b.prepareBulk({}), { code: 'INCOMPLETE_SCAN' });
    r.protocols.modules[name] = row;
  }
});
test('unrecognized modules stay unsupported and cannot add money to inventory', async (t) => {
  mock(t, () => full());
  const r = await scanFull(wallet);
  assert.equal(
    r.routes.modules.find((m) => m.name === 'sample').route,
    'unsupported',
  );
  assert.equal(r.bulkInventory.grossLamports, 133n);
});

test('withdrawable stake is reported apart from the token total', () => {
  const none = summarize(report());
  assert.deepEqual(
    [none.stakeChecked, none.stakeAccounts, none.stakeLamports],
    [false, 0, 0n],
  );
  const r = report();
  r.protocols = {
    modules: {
      'stake-withdraw-authority': {
        status: 'complete',
        findings: [
          {
            account: 'So11111111111111111111111111111111111111112',
            lamports: 5000,
            withdrawable: true,
          },
          {
            account: 'b',
            lamports: 9000,
            withdrawable: false,
            excessLamports: 70,
          },
          { account: 'c', lamports: 8000, withdrawable: false },
        ],
      },
    },
  };
  const s = summarize(r);
  assert.deepEqual(
    [s.stakeChecked, s.stakeAccounts, s.stakeLamports, s.grossLamports],
    [true, 2, 5070n, 133n],
  );
  // Only deactivated stake is a whole-account claim; tips in active stake are not.
  assert.deepEqual(s.claims, [
    {
      kind: 'stake-withdraw',
      account: 'So11111111111111111111111111111111111111112',
      lamports: 5000n,
    },
  ]);
  r.protocols.modules['stake-withdraw-authority'].findings[1].excessLamports = 9001;
  assert.throws(() => summarize(r), SolsaverError);
});

import { ownerProofMessage } from 'solsaver-sdk';
test('a wallet key proves its own full scan with a one-time off-chain signature', async (t) => {
  const f = mock(t, () => full());
  const seen = [];
  const signer = {
    address: wallet,
    signMessages: async ([m]) => {
      seen.push(m.content);
      return [{ [wallet]: new Uint8Array(64).fill(7) }];
    },
  };
  await scanFull(wallet, { signer });
  const sent = JSON.parse(f.mock.calls[0].arguments[1].body);
  assert.equal(sent.deep, true);
  assert.equal(sent.ownerProof.signature, Buffer.alloc(64, 7).toString('base64'));
  const bytes = Buffer.from(seen[0]);
  // Off-chain domain first: these bytes can never be a transaction.
  assert.equal(bytes[0], 0xff);
  assert.equal(bytes.subarray(1, 16).toString(), 'solana offchain');
  assert.deepEqual(
    bytes,
    Buffer.from(ownerProofMessage(wallet, sent.ownerProof.issuedAt)),
  );
  assert.match(bytes.toString(), /read-only scan of this wallet/);
  // Another wallet's key is refused before anything is sent.
  const calls = f.mock.callCount();
  await assert.rejects(
    scanFull(wallet, { signer: { ...signer, address: 'x' } }),
    { code: 'INVALID_SIGNER' },
  );
  assert.equal(f.mock.callCount(), calls);
});

test('locked CPMM fees and withheld rent reach owner review without auto-signing', async (t) => {
  const r = full();
  delete r.protocols.modules.sample;
  r.history.findings = [];
  r.quick.accounts = [];
  const lock = r.protocols.modules['raydium-locked-cpmm'];
  lock.findings = [{ account }];
  mock(t, () => r);
  assert.equal((await scanFull(wallet)).routes.ownerReview, false);
  lock.findings[0].incomeKinds = ['lp-fees'];
  const fees = await scanFull(wallet);
  assert.equal(fees.routes.ownerReview, true);
  assert.equal(fees.routes.modules.find(m => m.name === 'raydium-locked-cpmm').route, 'owner-review');
  assert.equal(fees.claims.length, 0);
  lock.findings = [];
  r.quick.accounts = [{ account, status: 'review', harvestable: true, closureBlocked: true, lamports: 123 }];
  const withheld = await scanFull(wallet);
  assert.equal(withheld.withheldReviewAccounts, 1);
  assert.equal(withheld.routes.ownerReview, true);
  assert.equal(withheld.bulkInventory.accounts, 0);
  assert.equal(withheld.grossLamports, 0n);
  assert.equal(withheld.claims.length, 0);
  r.quick.accounts[0].tokenOwnerMatches = false;
  assert.equal((await scanFull(wallet)).routes.ownerReview, false);
  r.quick.accounts[0].tokenOwnerMatches = true;
  lock.status = 'partial';
  assert.equal((await scanFull(wallet)).routes.ownerReview, false);
});

test('close-only authority is a review opportunity, never a bulk permission', async t => {
  const r = full();
  delete r.protocols.modules.sample;
  r.history.findings = [];
  r.quick.accounts = [{ account, status:'candidate', lamports:500, tokenOwnerMatches:false, closeAuthorityMatches:true }];
  mock(t, () => r);
  const result = await scanFull(wallet);
  assert.equal(result.closeOnlyReviewAccounts,1);
  assert.equal(result.routes.ownerReview,true);
  assert.equal(result.bulkInventory.accounts,0);
  assert.equal(result.grossLamports,0n);
  r.protocols.modules['meteora-damm-v2-positions'].findings=[{nftAccount:account}];
  assert.equal((await scanFull(wallet)).closeOnlyReviewAccounts,0);
});
