import { bulkKind, tokenRoute } from './eligibility.js';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { expectedModules } from './modules.js';
export { expectedModules };
import { findClaims, recoveryRoutes, scanHandles } from './routes.js';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';

const site = 'https://solsaver.site';
const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const isId = (value) =>
  typeof value === 'string' && /^[0-9a-f]{48}$/.test(value);

// One plain next step for the codes a developer meets first. `code` stays the stable contract.
const HINTS = {
  INVALID_ADDRESS: 'pass a public base58 Solana address',
  NETWORK_ERROR: 'solsaver.site could not be reached; retry with backoff',
  RATE_LIMITED: 'wait retryAfterMs, then retry',
  SCAN_BUDGET: 'daily scan capacity reached; retry after 00:00 UTC',
  SCAN_REQUEST_LIMIT: 'too many scans from this client; slow down',
  TURNSTILE_REQUIRED:
    'a full scan needs a human check; pass onHumanCheck or an integrationKey',
  INTEGRATION_DENIED: 'the integration key is unknown or revoked',
  BULK_NOT_AVAILABLE: 'bulk claims are closed; offer createReviewLink()',
  BELOW_BULK_THRESHOLD: 'too few accounts for bulk; offer createReviewLink()',
  FEE_LIMIT: 'the service rate is above your maxFeeBps; nothing was signed',
  BELOW_MINIMUM: 'the estimate is below your minimum; nothing was signed',
  CLI_UNAVAILABLE_OR_CHANGED:
    'execute() needs the exact solsaver-cli commit from the SDK README next to the SDK; nothing was signed',
  QUICK_ONLY: 'this key allows quick scans only; use scan()',
};
export class SolsaverError extends Error {
  constructor(code, status, retryAfterMs) {
    super(
      'SOLSAVER ' +
        code +
        (status ? ' (HTTP ' + status + ')' : '') +
        (HINTS[code] ? ': ' + HINTS[code] : ''),
    );
    this.name = 'SolsaverError';
    this.code = code;
    this.status = status;
    if (retryAfterMs !== undefined) this.retryAfterMs = retryAfterMs;
  }
}

function check(condition, code = 'INVALID_REPORT') {
  if (!condition) throw new SolsaverError(code);
}

function address(value) {
  check(
    typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value),
    'INVALID_ADDRESS',
  );
  let n = 0n;
  for (const ch of value) n = n * 58n + BigInt(alphabet.indexOf(ch));
  const bytes = n === 0n ? 0 : Math.ceil(n.toString(2).length / 8);
  check(bytes + value.match(/^1*/)[0].length === 32, 'INVALID_ADDRESS');
  return value;
}

function money(value) {
  check(Number.isSafeInteger(value) && value >= 0);
  return BigInt(value);
}

// Compute from visible rows because completed recoveries can remove inventory.
export function summarize(report) {
  const wallet = address(report?.wallet);
  const q = report.quick;
  check(
    ['complete', 'partial'].includes(report.quickStatus) &&
      Array.isArray(q?.accounts),
  );
  check(q.wallet === wallet, 'WALLET_MISMATCH');
  const modules = report.protocols?.modules ?? {};
  check(typeof modules === 'object' && !Array.isArray(modules));
  for (const m of Object.values(modules)) {
    check(
      typeof m?.status === 'string' &&
        (m.findings === undefined ||
          (Array.isArray(m.findings) &&
            m.findings.every(
              (f) => f && typeof f === 'object' && !Array.isArray(f),
            ))),
    );
    check(
      m.findingCount === undefined ||
        (Number.isSafeInteger(m.findingCount) && m.findingCount >= 0),
    );
  }
  check(
    Array.isArray(q.warnings ?? []) && Array.isArray(q.excessWarnings ?? []),
  );
  const blocked = new Set(
    (modules['meteora-damm-v2-positions']?.findings ?? []).map(
      (f) => f.nftAccount,
    ),
  );
  const seen = new Set();
  let closeOnlyReviewAccounts = 0,
    withheldReviewAccounts = 0,
    emptyLamports = 0n,
    excessLamports = 0n,
    emptyAccounts = 0,
    excessAccounts = 0;
  for (const row of q.accounts) {
    const key = address(row?.account);
    check(!seen.has(key), 'DUPLICATE_ACCOUNT');
    seen.add(key);
    if (row.tokenOwnerMatches === false) {
      if (tokenRoute(row, blocked)) closeOnlyReviewAccounts++;
      continue;
    }
    if (blocked.has(key) || row.isNative) continue;
    // A full close after harvesting is an alternative to excess rent, never additive.
    if (tokenRoute(row, blocked) === 'token-harvest') withheldReviewAccounts++;
    if (row.status === 'candidate') {
      if (
        row.closureBlocked ||
        row.closeAuthorityMatches === false ||
        row.lamports === 0
      )
        continue;
      emptyLamports += money(row.lamports);
      emptyAccounts++;
    } else if (row.excessEligible === true && row.excessLamports != null) {
      const amount = money(row.excessLamports);
      check(amount <= money(row.lamports));
      excessLamports += amount;
      if (amount > 0n) excessAccounts++;
    }
  }
  // Stake to take out: deactivated and never withdrawn, or SOL above an active delegation.
  // Kept apart from grossLamports: bulk claims cover token accounts only.
  const stake = modules['stake-withdraw-authority'];
  let stakeLamports = 0n,
    stakeAccounts = 0;
  const claims = [];
  for (const f of stake?.findings ?? []) {
    if (f.withdrawable !== true && f.excessLamports == null) continue;
    const amount = money(
      f.withdrawable === true ? f.lamports : f.excessLamports,
    );
    check(amount <= money(f.lamports));
    stakeLamports += amount;
    if (amount > 0n) stakeAccounts++;
    // Deactivated stake is withdrawn whole by claimDirect from 'solsaver-sdk/direct'.
    if (f.withdrawable === true && amount > 0n)
      claims.push(
        Object.freeze({
          kind: 'stake-withdraw',
          account: address(f.account),
          lamports: amount,
        }),
      );
  }
  const warnings = [...(q.warnings ?? []), ...(q.excessWarnings ?? [])];
  check(warnings.every((w) => typeof w === 'string'));
  return {
    wallet,
    scannedAt: q.scannedAt,
    reused: report.reused === true,
    complete:
      report.quickStatus === 'complete' &&
      q.complete === true &&
      !warnings.length,
    warnings,
    closeOnlyReviewAccounts,
    withheldReviewAccounts,
    emptyAccounts,
    excessAccounts,
    emptyLamports,
    excessLamports,
    grossLamports: emptyLamports + excessLamports,
    stakeChecked: stake?.status === 'complete',
    stakeAccounts,
    stakeLamports,
    claims: Object.freeze(claims),
    deepStatus: report.deepStatus,
    protocols: Object.entries(modules).map(([name, m]) => ({
      name,
      status: m.status,
      findings: m.findingCount ?? m.findings?.length ?? 0,
    })),
  };
}

async function request(
  path,
  body,
  signal,
  paged = true,
  base = '/api/scans',
  integrationKey,
  method = body ? 'POST' : 'GET',
) {
  if (integrationKey !== undefined)
    check(
      typeof integrationKey === 'string' &&
        /^ss_[a-f0-9]{64}$/.test(integrationKey) &&
        ((base === '/api/scans' &&
          body &&
          (path === '' ||
            /^\/[a-f0-9]{48}\/(bulk|wallet-handoff)$/.test(path))) ||
          (base === '/api/sdk/usage' && path === '' && body === undefined) ||
          (base === '/api/sdk/webhook' &&
            path === '' &&
            ['GET', 'PUT', 'DELETE'].includes(method))),
      'INVALID_INTEGRATION_KEY',
    );
  signal.throwIfAborted();
  try {
    const response = await fetch(site + base + path, {
      method,
      redirect: 'error',
      signal,
      headers: {
        'content-type': 'application/json',
        ...(integrationKey
          ? { authorization: 'Bearer ' + integrationKey }
          : {}),
        ...(paged ? { 'x-solsaver-report': 'paged-nonces' } : {}),
        // Names the sources this version knows beyond the first 40. The server leaves out others.
        'x-solsaver-sources':
          'vote-withdraw-authority,save-solend,mango-v4-accounts,marinade-tickets',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) {
      const hint = response.headers?.get('retry-after')?.trim();
      const delay = !hint
        ? NaN
        : /^\d+$/.test(hint)
          ? Number(hint) * 1000
          : /^[A-Za-z]{3}, /.test(hint)
            ? Date.parse(hint) - Date.now()
            : NaN;
      const retryAfterMs = Number.isSafeInteger(delay)
        ? Math.max(0, delay)
        : undefined;
      const detail = await response.json().catch(() => null);
      signal.throwIfAborted();
      if (
        [
          'QUICK_ONLY',
          'INTEGRATION_DENIED',
          'INTEGRATION_LIMIT',
          'INTEGRATION_UNAVAILABLE',
          'TURNSTILE_REQUIRED',
          'TURNSTILE_FAILED',
          'TURNSTILE_UNAVAILABLE',
          'SCAN_BUDGET_DEEP',
          'SCAN_BUDGET',
          'SCAN_REQUEST_LIMIT',
          'SCAN_TIME_LIMIT',
          'BULK_NOT_AVAILABLE',
          'BULK_PAUSED',
          'BULK_LIMIT',
          'WEBHOOK_URL_INVALID',
        ].includes(detail?.code)
      )
        throw new SolsaverError(detail.code, response.status, retryAfterMs);
      throw new SolsaverError(
        response.status === 429 ? 'RATE_LIMITED' : 'HTTP_ERROR',
        response.status,
        retryAfterMs,
      );
    }
    if (response.status === 204) return null;
    try {
      return await response.json();
    } catch {
      signal.throwIfAborted();
      throw new SolsaverError('INVALID_RESPONSE');
    }
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof SolsaverError) throw error;
    throw new SolsaverError('NETWORK_ERROR');
  }
}

// While waiting for a scan that has already started, a short network failure or a gateway error is
// not an answer: read the same report again. Starting a scan is never repeated.
async function poll(path, body, signal, paged) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await request(path, body, signal, paged);
    } catch (error) {
      const short =
        error.code === 'NETWORK_ERROR' ||
        (error.code === 'HTTP_ERROR' && [502, 503, 504].includes(error.status));
      if (!short || attempt >= 4) throw error;
      try {
        await wait(1000 * 2 ** attempt, undefined, { signal });
      } catch (e) {
        signal.throwIfAborted();
        throw e;
      }
    }
  }
}

function deadline({ signal, timeoutMs = 60000 }, max = 300000) {
  check(
    Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= max,
    'INVALID_TIMEOUT',
  );
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export async function scan(wallet, options = {}) {
  address(wallet);
  const signal = deadline(options);
  const clientId = randomUUID(),
    integrationKey = options.integrationKey;
  let id,
    heartbeatAt = Date.now() + 10000;
  try {
    let report = await request(
      '',
      { wallet, deep: false, clientId },
      signal,
      true,
      '/api/scans',
      integrationKey,
    );
    const reused = report?.reused === true;
    for (;;) {
      check(isId(report?.id) && (!id || report.id === id));
      check(report.wallet === wallet, 'WALLET_MISMATCH');
      id = report.id;
      if (['complete', 'partial'].includes(report.quickStatus)) {
        const summary = summarize({ ...report, reused });
        const result = {
          ...summary,
          createReviewLink: reviewLink(id, integrationKey),
          ...bulkActions(report, summary.complete, integrationKey),
        };
        scanHandles.set(result, id);
        return result;
      }
      if (['failed', 'interrupted'].includes(report.quickStatus))
        throw new SolsaverError('SCAN_FAILED');
      check(['running', 'pending'].includes(report.quickStatus));
      try {
        await wait(2000, undefined, { signal });
      } catch (e) {
        signal.throwIfAborted();
        throw e;
      }
      if (Date.now() >= heartbeatAt) {
        await poll('/' + id + '/heartbeat', { clientId }, signal);
        heartbeatAt = Date.now() + 10000;
      }
      report = await poll('/' + id, undefined, signal);
    }
  } finally {
    if (id)
      await request(
        '/' + id + '/release',
        { clientId },
        AbortSignal.timeout(1500),
      ).catch(() => {});
  }
}

function reviewLink(id, integrationKey) {
  return async function createReviewLink(options = {}) {
    const attribute = options.attribute === true;
    check(!attribute || integrationKey, 'INTEGRATION_REQUIRED');
    check(
      options.claimAll === undefined || typeof options.claimAll === 'boolean',
      'INVALID_OPTIONS',
    );
    const link = await request(
      '/' + id + '/wallet-handoff',
      // claimAll: after the owner connects the scanned wallet, the page opens Claim all (the routine
      // claims it groups) for review and approval in the wallet. No accounts are sent.
      options.claimAll === true
        ? { purpose: 'browser', recovery: { recoverAll: true } }
        : { purpose: 'browser' },
      deadline(options),
      true,
      '/api/scans',
      attribute ? integrationKey : undefined,
    );
    check(
      isId(link?.token) &&
        Number.isSafeInteger(link.expiresAt) &&
        link.expiresAt > Date.now(),
      'INVALID_HANDOFF',
    );
    return { url: site + '/#handoff=' + link.token, expiresAt: link.expiresAt };
  };
}

const active = ['pending', 'running', 'queued', 'pausing'];

function validate(report, wallet, id) {
  check(isId(report?.id) && (!id || report.id === id));
  check(report.wallet === wallet, 'WALLET_MISMATCH');
}

function fullResult(report, reused, integrationKey) {
  check(report.quick && report.history && report.protocols);
  const quick = summarize({ ...report, reused });
  const { history, protocols, deepStatus } = report;
  check(
    Array.isArray(history?.findings) &&
      Array.isArray(history.nonces) &&
      !history.noncePage,
  );
  check(
    protocols?.modules &&
      typeof protocols.modules === 'object' &&
      !Array.isArray(protocols.modules),
  );
  const modules = Object.entries(protocols.modules).map(([name, m]) => {
    check(Array.isArray(m?.findings) && typeof m.status === 'string');
    return { name, status: m.status, findings: m.findings, error: m.error };
  });
  check(Array.isArray(history.errors ?? []));
  const manifest = report.moduleRegistry;
  const supported =
    manifest === undefined ||
    (manifest?.version === 1 &&
      Array.isArray(manifest.names) &&
      manifest.names.every((n) => typeof n === 'string') &&
      new Set(manifest.names).size === manifest.names.length &&
      manifest.names.every((n) => n.trim().length > 0) &&
      manifest.names.length > 0);
  const required = new Set([
    ...expectedModules,
    ...(supported && manifest ? manifest.names : []),
  ]);
  const missingModules = [...required].filter(
    (n) => !Object.hasOwn(protocols.modules, n),
  );
  const incompleteModules = modules
    .filter(
      (m) =>
        m.status !== 'complete' ||
        m.error ||
        (protocols.modules[m.name].findingCount ?? m.findings.length) !==
          m.findings.length,
    )
    .map((m) => m.name);
  const coverage = {
    supported,
    expected: required.size,
    received: modules.length,
    missingModules,
    incompleteModules,
  };
  const complete =
    supported &&
    !missingModules.length &&
    !history.errors?.length &&
    !report.stopReason &&
    deepStatus === 'complete' &&
    quick.complete &&
    history.status === 'complete' &&
    protocols.status === 'complete' &&
    modules.length > 0 &&
    modules.every(
      (m) =>
        m.status === 'complete' &&
        !m.error &&
        (protocols.modules[m.name].findingCount ?? m.findings.length) ===
          m.findings.length,
    );
  const result = {
    ...quick,
    coverage,
    quickComplete: quick.complete,
    complete,
    deepStatus,
    stopReason: report.stopReason ?? null,
    history: {
      status: history.status,
      findings: history.findings,
      nonces: history.nonces,
      errors: history.errors ?? [],
      transactionsRead: history.transactionsRead,
      referencesChecked: history.referencesChecked,
      referencesFound: history.referencesFound,
    },
    modules,
    createReviewLink: reviewLink(report.id, integrationKey),
    ...bulkActions(report, complete, integrationKey),
  };
  // Leftover program-deploy buffers, for claimDirect({ kinds: ['buffer-close'] }).
  const buffers = protocols.modules['program-buffers'];
  const claims = [...quick.claims];
  if (buffers?.status === 'complete')
    for (const row of buffers.findings)
      if (
        typeof row?.account === 'string' &&
        Number.isSafeInteger(row.lamports) &&
        row.lamports > 0
      )
        claims.push(
          Object.freeze({
            kind: 'buffer-close',
            account: row.account,
            lamports: BigInt(row.lamports),
          }),
        );
  // Everything else claimDirect can collect once the caller names its kind.
  claims.push(...findClaims({ modules: protocols.modules, history }));
  // Deposits in Save (formerly Solend) without a loan, for claimDirect({ kinds: ['save-withdraw'] }).
  // Their value is in the deposited token, not SOL, so they are kept apart from claims.
  const saveDeposits = [];
  for (const row of protocols.modules['save-solend']?.findings ?? [])
    for (const d of Array.isArray(row?.deposits) ? row.deposits : [])
      if (
        d?.withdrawable === true &&
        !row.borrowEntries &&
        [row.account, d.reserve, d.mint].every((a) => typeof a === 'string') &&
        Number.isSafeInteger(d.decimals) &&
        /^[1-9]\d{0,19}$/.test(d.estimatedRaw)
      )
        saveDeposits.push(
          Object.freeze({
            kind: 'save-withdraw',
            account: row.account,
            reserve: d.reserve,
            receipt: row.receipt === true,
            mint: d.mint,
            decimals: d.decimals,
            estimatedRaw: BigInt(d.estimatedRaw),
            limited: d.limited === true,
          }),
        );
  const full = {
    ...result,
    claims: Object.freeze(claims),
    saveDeposits: Object.freeze(saveDeposits),
    routes: recoveryRoutes(result),
  };
  scanHandles.set(full, report.id);
  return full;
}

// The text a wallet key signs to start its own full scan without a browser check. It starts with
// the Solana off-chain signing domain, which no transaction can start with, so it cannot move funds.
export function ownerProofMessage(wallet, issuedAt) {
  address(wallet);
  check(Number.isSafeInteger(issuedAt) && issuedAt > 0, 'INVALID_PROOF');
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0xff]),
      Buffer.from('solana offchain'),
      Buffer.from(
        'SOLSAVER full scan\n' +
          'Wallet: ' +
          wallet +
          '\nIssued: ' +
          new Date(issuedAt).toISOString() +
          '\nThis signature only starts a read-only scan of this wallet. It cannot move funds.',
        'utf8',
      ),
    ]),
  );
}

async function ownerProof(wallet, signer) {
  check(
    signer &&
      signer.address === wallet &&
      typeof signer.signMessages === 'function',
    'INVALID_SIGNER',
  );
  const issuedAt = Date.now();
  const [dict] = await signer.signMessages([
    { content: ownerProofMessage(wallet, issuedAt), signatures: {} },
  ]);
  const signature = dict?.[wallet];
  check(signature && signature.length === 64, 'INVALID_SIGNER');
  return { issuedAt, signature: Buffer.from(signature).toString('base64') };
}

export async function scanFull(wallet, options = {}) {
  address(wallet);
  const { onHumanCheck, onProgress, turnstileToken, signer } = options;
  check(
    onHumanCheck === undefined || typeof onHumanCheck === 'function',
    'INVALID_CALLBACK',
  );
  check(
    onProgress === undefined || typeof onProgress === 'function',
    'INVALID_CALLBACK',
  );
  check(
    turnstileToken === undefined ||
      (typeof turnstileToken === 'string' &&
        turnstileToken.length > 0 &&
        turnstileToken.length <= 2048),
    'INVALID_TOKEN',
  );
  const signal = deadline(
    { signal: options.signal, timeoutMs: options.timeoutMs ?? 480000 },
    900000,
  );
  const clientId = randomUUID(),
    integrationKey = options.integrationKey;
  let id,
    report,
    waiting = false,
    prompted = false;
  try {
    try {
      report = await request(
        '',
        {
          wallet,
          deep: true,
          clientId,
          turnstileToken,
          ...(signer ? { ownerProof: await ownerProof(wallet, signer) } : {}),
        },
        signal,
        true,
        '/api/scans',
        integrationKey,
      );
    } catch (error) {
      if (error.code !== 'TURNSTILE_REQUIRED' || !onHumanCheck) throw error;
      // The web app can resume this exact scan after its own human check.
      report = await request(
        '',
        { wallet, deep: false, clientId },
        signal,
        true,
        '/api/scans',
        integrationKey,
      );
      waiting = true;
    }
    const reused = report?.reused === true;
    let heartbeatAt = Date.now() + 10000;
    for (;;) {
      validate(report, wallet, id);
      id = report.id;
      const { quickStatus, deepStatus } = report;
      if (['failed', 'interrupted'].includes(quickStatus))
        throw new SolsaverError('SCAN_FAILED');
      check([...active, 'complete', 'partial'].includes(quickStatus));
      check(
        [
          ...active,
          'complete',
          'partial',
          'paused',
          'failed',
          'blocked',
          'interrupted',
          'not-requested',
        ].includes(deepStatus),
      );
      check(
        Object.values(report.protocols?.modules ?? {}).every(
          (m) => typeof m?.status === 'string',
        ),
      );
      onProgress?.({
        quickStatus,
        deepStatus,
        historyStatus: report.history?.status,
        modulesFinished: Object.values(report.protocols?.modules ?? {}).filter(
          (m) => !active.includes(m.status),
        ).length,
      });
      if (deepStatus === 'not-requested' && waiting) {
        if (!prompted && !active.includes(quickStatus)) {
          check(
            report.canResume !== false &&
              !(Date.parse(report.deadlineAt) <= Date.now()),
            'SCAN_TIME_LIMIT',
          );
          const link = await reviewLink(id)({ signal });
          prompted = true;
          await new Promise((resolve, reject) => {
            const abort = () => reject(signal.reason);
            signal.addEventListener('abort', abort, { once: true });
            Promise.resolve()
              .then(() => {
                signal.throwIfAborted();
                return onHumanCheck(link);
              })
              .then(resolve, reject)
              .finally(() => signal.removeEventListener('abort', abort));
          });
        }
      } else {
        waiting = false;
        if (
          ['failed', 'blocked', 'interrupted', 'not-requested'].includes(
            deepStatus,
          )
        )
          throw new SolsaverError('DEEP_SCAN_FAILED');
        if (
          ['complete', 'partial', 'paused'].includes(deepStatus) &&
          !active.includes(quickStatus)
        ) {
          // The final read includes every nonce row and server-side recovery filtering.
          if (report.history?.noncePage) {
            report = await poll('/' + id, undefined, signal, false);
            validate(report, wallet, id);
            check(!report.history?.noncePage);
            if (report.deepStatus !== deepStatus) continue;
          }
          return fullResult(report, reused, integrationKey);
        }
        check(active.includes(deepStatus) || active.includes(quickStatus));
      }
      try {
        await wait(2500, undefined, { signal });
      } catch (e) {
        signal.throwIfAborted();
        throw e;
      }
      if (Date.now() >= heartbeatAt) {
        await poll('/' + id + '/heartbeat', { clientId }, signal);
        heartbeatAt = Date.now() + 10000;
      }
      const query = Number.isSafeInteger(report.revision)
        ? '?since=' +
          report.revision +
          '&recovery=' +
          encodeURIComponent(report.recoveryRevision ?? '')
        : '';
      const update = await poll('/' + id + query, undefined, signal);
      if (!update?.unchanged) report = update;
    }
  } finally {
    if (id)
      await request(
        '/' + id + '/release',
        { clientId },
        AbortSignal.timeout(1500),
      ).catch(() => {});
  }
}

// Snapshot the permitted account actions before returning mutable results to callers.
function bulkActions(report, complete, integrationKey) {
  const { id, wallet } = report;
  const requester = randomUUID();
  const scope = new Map();
  const protectedAccounts = new Set(
    (
      report.protocols?.modules?.['meteora-damm-v2-positions']?.findings ?? []
    ).map((f) => f.nftAccount),
  );
  const seen = new Set();
  const rows = [
    ...report.quick.accounts,
    ...(report.history?.findings ?? []).filter(
      (f) => f.type === 'token-account',
    ),
  ];
  let gross = 0n,
    close = 0;
  for (const row of rows) {
    const key = row.account;
    if (seen.has(key)) continue;
    seen.add(key);
    const kind = bulkKind(row, protectedAccounts);
    if (!kind) continue;
    scope.set(address(key), kind);
    gross += money(kind === 'token' ? row.lamports : row.excessLamports);
    if (kind === 'token') close++;
  }
  const inventory = Object.freeze({
    wallet,
    accounts: scope.size,
    close,
    excess: scope.size - close,
    grossLamports: gross,
  });
  let creating = false,
    running = false;
  return {
    bulkInventory: inventory,
    recoverySummary: Object.freeze({
      complete,
      // false: only token accounts and stake were checked. scanFull searches every source.
      fullScan: report.deepStatus === 'complete',
      bulkCandidateAccounts: inventory.accounts,
      bulkGrossLamports: gross.toString(),
      protocolRows: Object.values(report.protocols?.modules ?? {}).reduce(
        (n, m) => n + (m.findingCount ?? m.findings?.length ?? 0),
        0,
      ),
      historyRows: report.history?.findings?.length ?? null,
      quoteRequired: true,
    }),
    async prepareBulk({
      maxFeeBps,
      minEstimatedNetLamports,
      timeoutMs,
      signal,
    } = {}) {
      check(complete, 'INCOMPLETE_SCAN');
      check(
        Number.isInteger(maxFeeBps) && maxFeeBps >= 0 && maxFeeBps <= 1000,
        'INVALID_FEE_CAP',
      );
      check(
        typeof minEstimatedNetLamports === 'bigint' &&
          minEstimatedNetLamports > 0n,
        'INVALID_MINIMUM',
      );
      check(
        scope.size > 0 && gross >= minEstimatedNetLamports,
        'BELOW_MINIMUM',
      );
      check(!creating, 'BULK_BUSY');
      creating = true;
      try {
        const timeout = deadline({ timeoutMs, signal });
        const config = await request(
          '',
          undefined,
          timeout,
          false,
          '/api/config',
        );
        const bulk = config?.bulk;
        check(
          config?.network === 'mainnet-beta' &&
            Number.isSafeInteger(bulk?.minAccounts) &&
            bulk.minAccounts > 0,
          'BULK_NOT_AVAILABLE',
        );
        const threshold =
          integrationKey &&
          Number.isSafeInteger(bulk.sdkMinAccounts) &&
          bulk.sdkMinAccounts > 0
            ? Math.min(bulk.minAccounts, bulk.sdkMinAccounts)
            : bulk.minAccounts;
        check(scope.size >= threshold, 'BELOW_BULK_THRESHOLD');
        const path = '/' + id + '/bulk';
        if (bulk.restricted)
          check(
            (await request(path, undefined, timeout))?.available === true,
            'BULK_NOT_AVAILABLE',
          );
        const job = await request(
          path,
          { requester },
          timeout,
          true,
          '/api/scans',
          integrationKey,
        );
        check(
          isId(job?.token) &&
            isId(job.id) &&
            job.wallet === wallet &&
            job.transactionVersion === 1,
          'INVALID_JOB',
        );
        check(address(job.serviceWallet) !== wallet, 'INVALID_RECIPIENT');
        check(
          job.expired === false && Date.parse(job.expiresAt) > Date.now(),
          'EXPIRED_JOB',
        );
        const { estimate: e, serviceFeeBps: bps, batches } = job;
        check(
          e?.accounts === scope.size &&
            e.close === close &&
            e.excess === scope.size - close &&
            money(e.grossLamports) === gross &&
            Number.isSafeInteger(batches) &&
            batches > 0 &&
            batches <= scope.size,
          'SCOPE_MISMATCH',
        );
        check(
          Number.isSafeInteger(bps) && bps >= 0 && bps <= maxFeeBps,
          'FEE_LIMIT',
        );
        // Allow for the CLI's full priority ceiling and base cost for each planned transaction.
        const reserve = 105000n * BigInt(batches);
        const estimatedNet = ((gross - reserve) * BigInt(10000 - bps)) / 10000n;
        check(estimatedNet >= minEstimatedNetLamports, 'BELOW_MINIMUM');
        const quote = Object.freeze({
          ...inventory,
          batches,
          serviceFeeBps: bps,
          networkReserveLamports: reserve,
          estimatedNetLamports: estimatedNet,
          estimatedServiceLamports: gross - reserve - estimatedNet,
          expiresAt: job.expiresAt,
          serviceWallet: job.serviceWallet,
        });

        return Object.freeze({
          quote,
          accounts: Object.freeze(
            [...scope].map(([account, kind]) =>
              Object.freeze({ account, kind }),
            ),
          ),
          estimate: Object.freeze({
            scope: 'bulk',
            grossLamports: gross.toString(),
            networkReserveLamports: reserve.toString(),
            estimatedServiceLamports: quote.estimatedServiceLamports.toString(),
            estimatedNetLamports: estimatedNet.toString(),
            accounts: scope.size,
            batches,
            serviceFeeBps: bps,
          }),
          exportClaimCode: () => job.token,
          exportStatusTicket: () =>
            Object.freeze({
              version: 1,
              token: job.token,
              id: job.id,
              wallet,
              serviceWallet: job.serviceWallet,
              serviceFeeBps: bps,
              accounts: scope.size,
            }),
          async status(options = {}) {
            const data = await request(
              '/' + job.token,
              undefined,
              deadline(options),
              false,
              '/api/bulk',
            );
            return receipt(data, job);
          },
          async execute(options) {
            check(!running, 'BULK_BUSY');
            check(
              complete && Date.parse(job.expiresAt) > Date.now(),
              'EXPIRED_JOB',
            );
            check(
              options?.signer?.address === wallet &&
                typeof options.signer.signTransactions === 'function',
              'WALLET_MISMATCH',
            );
            check(typeof options.approve === 'function', 'APPROVAL_REQUIRED');
            running = true;
            try {
              const { run } = await import('./bulk.js');
              return receipt(
                await run(job, scope, quote, options, SolsaverError),
                job,
              );
            } finally {
              running = false;
            }
          },
        });
      } finally {
        creating = false;
      }
    },
  };
}

function receipt(data, job) {
  check(
    data?.id === job.id &&
      data.wallet === job.wallet &&
      data.serviceWallet === job.serviceWallet &&
      data.serviceFeeBps === job.serviceFeeBps &&
      data.done &&
      data.states &&
      data.failed,
    'INVALID_RECEIPT',
  );
  const { done, states, skipped, failed } = data;
  const gross = money(done.grossLamports),
    net = money(done.netLamports),
    service = money(done.serviceLamports);
  check(
    net + service <= gross &&
      service * 10000n <= (net + service) * BigInt(job.serviceFeeBps) &&
      [done.accounts, skipped, failed.accounts].every(
        (n) => Number.isSafeInteger(n) && n >= 0,
      ) &&
      done.accounts + skipped + failed.accounts <= job.estimate.accounts,
    'INVALID_RECEIPT',
  );
  const state = states.blocked
    ? 'blocked'
    : states.pending || states.preparing || states.prepared || states.submitted
      ? 'pending'
      : skipped || failed.accounts
        ? 'partial'
        : data.complete === true && done.accounts === job.estimate.accounts
          ? 'complete'
          : 'pending';
  return {
    state,
    finalizedAccounts: done.accounts,
    skipped,
    failedAccounts: failed.accounts,
    grossLamports: gross,
    netLamports: net,
    serviceLamports: service,
    networkLamports: gross - net - service,
  };
}

// Only keep a bounded window of results. No automatic retries or signing.
export async function* scanMany(wallets, options = {}) {
  const {
    mode = 'quick',
    concurrency = 1,
    maxRetryWaitMs = 120000,
    signal,
    timeoutMs,
    onHumanCheck,
    onProgress,
  } = options;
  check(
    Number.isSafeInteger(maxRetryWaitMs) &&
      maxRetryWaitMs >= 0 &&
      maxRetryWaitMs <= 600000,
    'INVALID_TIMEOUT',
  );
  check(mode === 'quick' || mode === 'full', 'INVALID_MODE');
  check(
    Number.isInteger(concurrency) && concurrency >= 1 && concurrency <= 4,
    'INVALID_CONCURRENCY',
  );
  check(Array.isArray(wallets) && wallets.length <= 1000, 'INVALID_BATCH');
  check(options.turnstileToken === undefined, 'INVALID_TOKEN');
  for (const fn of [onProgress, onHumanCheck])
    check(
      fn === undefined || (mode === 'full' && typeof fn === 'function'),
      'INVALID_CALLBACK',
    );
  if (timeoutMs !== undefined)
    check(
      Number.isSafeInteger(timeoutMs) &&
        timeoutMs > 0 &&
        timeoutMs <= (mode === 'full' ? 900000 : 300000),
      'INVALID_TIMEOUT',
    );
  signal?.throwIfAborted();
  const unique = [...new Set(wallets)];
  for (const wallet of unique) address(wallet);
  const controller = new AbortController();
  const combined = signal
    ? AbortSignal.any([signal, controller.signal])
    : controller.signal;
  const pending = new Map();
  let next = 0,
    stopped = false;
  // Scans start at a limited pace. The wallet that meets the limit waits and tries again, up to
  // maxRetryWaitMs in all, so a long list is finished instead of stopped.
  async function runOne(wallet, waited = 0) {
    try {
      const shared = {
        signal: combined,
        timeoutMs,
        integrationKey: options.integrationKey,
      };
      const result =
        mode === 'full'
          ? await scanFull(wallet, {
              ...shared,
              onHumanCheck:
                onHumanCheck && ((link) => onHumanCheck(wallet, link)),
              onProgress:
                onProgress && ((progress) => onProgress(wallet, progress)),
            })
          : await scan(wallet, shared);
      return { wallet, ok: true, result };
    } catch (error) {
      if (!(error instanceof SolsaverError) && error?.name !== 'TimeoutError') {
        stopped = true;
        return { wallet, fatal: true, error };
      }
      if (error.code === 'RATE_LIMITED') {
        const pause = Math.max(1000, error.retryAfterMs ?? 20000);
        if (waited + pause <= maxRetryWaitMs) {
          try {
            await wait(pause, undefined, { signal: combined });
          } catch (aborted) {
            stopped = true;
            return { wallet, fatal: true, error: aborted };
          }
          return runOne(wallet, waited + pause);
        }
      }
      if (
        error.status === 429 ||
        error.status === 503 ||
        [
          'SCAN_BUDGET',
          'SCAN_BUDGET_DEEP',
          'SCAN_REQUEST_LIMIT',
          'QUICK_ONLY',
          'INTEGRATION_DENIED',
          'INTEGRATION_LIMIT',
          'INTEGRATION_UNAVAILABLE',
          'TURNSTILE_REQUIRED',
          'TURNSTILE_UNAVAILABLE',
          'TURNSTILE_FAILED',
        ].includes(error.code)
      )
        stopped = true;
      return { wallet, ok: false, error };
    }
  }
  try {
    while (next < unique.length || pending.size) {
      combined.throwIfAborted();
      while (!stopped && next < unique.length && pending.size < concurrency) {
        const wallet = unique[next++];
        pending.set(wallet, runOne(wallet));
      }
      if (!pending.size) break;
      const item = await Promise.race(pending.values());
      pending.delete(item.wallet);
      combined.throwIfAborted();
      if (item.fatal) throw item.error;
      yield item;
    }
    if (stopped && next < unique.length)
      throw new SolsaverError('BATCH_STOPPED');
  } finally {
    controller.abort();
    await Promise.allSettled(pending.values());
  }
}

// Explicit allowlist to keep reports, links and wallet identifiers out of metrics.
export function scanMetrics(result) {
  return {
    complete: result.complete,
    reused: result.reused,
    emptyAccounts: result.emptyAccounts,
    excessAccounts: result.excessAccounts,
    quickGrossLamports: result.grossLamports.toString(),
    warningCount: result.warnings.length,
    protocolCount: result.protocols.length,
    protocolFindingCount: result.protocols.reduce((n, m) => n + m.findings, 0),
    historyFindingCount: result.history?.findings.length ?? null,
    nonceCount: result.history?.nonces.length ?? null,
  };
}

// Rebuild from an allowlist. Stored observations never authorize a recovery.
function observation(raw, mode) {
  const validCount = (n) => Number.isSafeInteger(n) && n >= 0;
  const invalid = 'INVALID_CHECKPOINT';
  check(raw?.version === 1 && raw.mode === mode, invalid);
  const wallet = address(raw.wallet);
  const {
    scannedAt,
    quickGrossLamports,
    emptyAccounts,
    excessAccounts,
    historyFindings,
    nonces,
  } = raw;
  check(
    typeof scannedAt === 'string' &&
      Number.isFinite(Date.parse(scannedAt)) &&
      new Date(scannedAt).toISOString() === scannedAt &&
      Date.parse(scannedAt) <= Date.now() + 60000,
    invalid,
  );
  check(
    typeof quickGrossLamports === 'string' &&
      /^(0|[1-9][0-9]{0,39})$/.test(quickGrossLamports),
    invalid,
  );
  check(validCount(emptyAccounts) && validCount(excessAccounts), invalid);
  check(
    mode === 'full'
      ? validCount(historyFindings) && validCount(nonces)
      : historyFindings === null && nonces === null,
    invalid,
  );
  check(
    Array.isArray(raw.protocols) &&
      raw.protocols.length <= 1024 &&
      (mode === 'full' || !raw.protocols.length),
    invalid,
  );
  const names = new Set();
  const protocols = Array.from(raw.protocols, (p) => {
    check(
      typeof p?.name === 'string' &&
        p.name.length > 0 &&
        p.name.length <= 256 &&
        !names.has(p.name) &&
        validCount(p.findings),
      invalid,
    );
    names.add(p.name);
    return { name: p.name, findings: p.findings };
  }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return {
    version: 1,
    wallet,
    mode,
    scannedAt,
    quickGrossLamports,
    emptyAccounts,
    excessAccounts,
    historyFindings,
    nonces,
    protocols,
    ...(raw.fingerprint === undefined
      ? {}
      : { fingerprint: validFingerprint(raw.fingerprint) }),
  };
}
function validFingerprint(value) {
  check(
    typeof value === 'string' && /^[a-f0-9]{64}$/.test(value),
    'INVALID_CHECKPOINT',
  );
  return value;
}
function fingerprint(report) {
  const normalize = (value) => {
    if (Array.isArray(value)) return value.map(normalize);
    if (value && typeof value === 'object')
      return Object.keys(value)
        .sort()
        .filter(
          (k) =>
            ![
              'checkedAt',
              'scannedAt',
              'fetchedAt',
              'updatedAt',
              'slot',
              'contextSlot',
            ].includes(k),
        )
        .map((k) => [k, normalize(value[k])]);
    return value;
  };
  const rows = (list) =>
    list.map((row) => JSON.stringify(normalize(row))).sort();
  return createHash('sha256')
    .update(
      JSON.stringify([
        ...(report.closeOnlyReviewAccounts ? [{closeOnly: report.closeOnlyReviewAccounts}] : []),
        ...(report.withheldReviewAccounts ? [report.withheldReviewAccounts] : []),
        rows(report.history.findings),
        rows(report.history.nonces),
        report.modules
          .map((m) => [m.name, rows(m.findings)])
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      ]),
    )
    .digest('hex');
}
export async function* scanChanges(wallets, options = {}) {
  const {
    previous = [],
    mode = 'quick',
    minIntervalMs = 0,
    minIncreaseLamports = 1n,
    ...rest
  } = options;
  check(Array.isArray(wallets) && wallets.length <= 1000, 'INVALID_BATCH');
  check(
    Array.isArray(previous) && previous.length <= 1000,
    'INVALID_CHECKPOINT',
  );
  check(mode === 'quick' || mode === 'full', 'INVALID_MODE');
  check(
    Number.isSafeInteger(minIntervalMs) && minIntervalMs >= 0,
    'INVALID_INTERVAL',
  );
  check(
    typeof minIncreaseLamports === 'bigint' && minIncreaseLamports > 0n,
    'INVALID_MINIMUM',
  );
  const byWallet = new Map();
  for (const raw of previous) {
    const entry = observation(raw, mode);
    check(!byWallet.has(entry.wallet), 'DUPLICATE_CHECKPOINT');
    byWallet.set(entry.wallet, entry);
  }
  const now = Date.now();
  const due = Array.from(new Set(wallets)).filter((wallet) => {
    const old = byWallet.get(address(wallet));
    return (
      !old || !minIntervalMs || now - Date.parse(old.scannedAt) >= minIntervalMs
    );
  });
  for await (const item of scanMany(due, { ...rest, mode })) {
    if (!item.ok) {
      yield { ...item, kind: 'error', alert: false };
      continue;
    }
    const { wallet, result } = item;
    const old = byWallet.get(wallet);
    const time = Date.parse(result.scannedAt);
    if (
      !result.complete ||
      !Number.isFinite(time) ||
      time > Date.now() + 60000 ||
      (old && time < Date.parse(old.scannedAt))
    ) {
      yield {
        ...item,
        kind: result.complete ? 'stale' : 'partial',
        alert: false,
      };
      continue;
    }
    const current = observation(
      {
        version: 1,
        wallet,
        mode,
        scannedAt: new Date(time).toISOString(),
        quickGrossLamports: result.grossLamports.toString(),
        emptyAccounts: result.emptyAccounts,
        excessAccounts: result.excessAccounts,
        historyFindings:
          mode === 'full' ? result.history.findings.length : null,
        nonces: mode === 'full' ? result.history.nonces.length : null,
        protocols: mode === 'full' ? result.protocols : [],
        fingerprint: mode === 'full' ? fingerprint(result) : undefined,
      },
      mode,
    );
    const delta = result.grossLamports - BigInt(old?.quickGrossLamports ?? '0');
    const countsChanged =
      !!old &&
      (old.emptyAccounts !== current.emptyAccounts ||
        old.excessAccounts !== current.excessAccounts ||
        old.historyFindings !== current.historyFindings ||
        old.nonces !== current.nonces ||
        JSON.stringify(old.protocols) !== JSON.stringify(current.protocols));
    const findingsChanged =
      !!old?.fingerprint &&
      mode === 'full' &&
      old.fingerprint !== current.fingerprint;
    const kind = !old
      ? 'first'
      : delta > 0n
        ? 'increase'
        : delta < 0n
          ? 'decrease'
          : countsChanged
            ? 'counts-changed'
            : findingsChanged
              ? 'findings-changed'
              : 'unchanged';
    yield {
      ...item,
      kind,
      checkpoint: current,
      deltaLamports: delta,
      countsChanged,
      findingsChanged,
      alert: delta >= minIncreaseLamports,
    };
  }
}

// A status ticket is a secret. Reconciliation never replays a signed batch.
export async function checkBulkStatus(ticket, options = {}) {
  const { version, token, id, wallet, serviceWallet, serviceFeeBps, accounts } =
    ticket ?? {};
  check(
    version === 1 &&
      isId(token) &&
      isId(id) &&
      Number.isSafeInteger(accounts) &&
      accounts > 0 &&
      Number.isInteger(serviceFeeBps) &&
      serviceFeeBps >= 0 &&
      serviceFeeBps <= 1000,
    'INVALID_TICKET',
  );
  check(address(wallet) !== address(serviceWallet), 'INVALID_RECIPIENT');
  const data = await request(
    '/' + token,
    undefined,
    deadline(options),
    false,
    '/api/bulk',
  );
  check(data?.estimate?.accounts === accounts, 'INVALID_RECEIPT');
  return receipt(data, {
    id,
    wallet,
    serviceWallet,
    serviceFeeBps,
    estimate: { accounts },
  });
}

// Approve a single matching execution. Never learn an allowlist from the job.
export function createBulkApproval(policy) {
  const {
    wallet,
    serviceWallet,
    allowed,
    maxFeeBps,
    minEstimatedNetLamports,
    maxNetworkReserveLamports,
    expiresAt,
  } = policy ?? {};
  check(address(wallet) !== address(serviceWallet), 'INVALID_RECIPIENT');
  check(
    Number.isInteger(maxFeeBps) && maxFeeBps >= 0 && maxFeeBps <= 1000,
    'INVALID_FEE_CAP',
  );
  check(
    typeof minEstimatedNetLamports === 'bigint' &&
      minEstimatedNetLamports > 0n &&
      typeof maxNetworkReserveLamports === 'bigint' &&
      maxNetworkReserveLamports > 0n,
    'INVALID_MINIMUM',
  );
  check(
    Number.isSafeInteger(expiresAt) && expiresAt > Date.now(),
    'INVALID_EXPIRY',
  );
  check(Array.isArray(allowed) && allowed.length > 0, 'INVALID_ALLOWLIST');
  const scope = new Map();
  for (const row of allowed) {
    const key = address(row?.account);
    check(
      !scope.has(key) && ['token', 'token-excess'].includes(row.kind),
      'INVALID_ALLOWLIST',
    );
    scope.set(key, row.kind);
  }
  let consumed = false;
  return (quote, accounts) => {
    if (
      consumed ||
      Date.now() >= expiresAt ||
      quote?.wallet !== wallet ||
      quote.serviceWallet !== serviceWallet ||
      !Number.isInteger(quote.serviceFeeBps) ||
      quote.serviceFeeBps < 0 ||
      quote.serviceFeeBps > maxFeeBps ||
      !(Date.parse(quote.expiresAt) > Date.now()) ||
      typeof quote.estimatedNetLamports !== 'bigint' ||
      quote.estimatedNetLamports < minEstimatedNetLamports ||
      typeof quote.networkReserveLamports !== 'bigint' ||
      quote.networkReserveLamports <= 0n ||
      quote.networkReserveLamports > maxNetworkReserveLamports ||
      !Array.isArray(accounts) ||
      accounts.length !== scope.size ||
      quote.accounts !== scope.size
    )
      return false;
    const remaining = new Map(scope);
    for (const row of accounts) {
      if (
        !remaining.has(row?.account) ||
        remaining.get(row.account) !== row.kind
      )
        return false;
      remaining.delete(row.account);
    }
    consumed = true;
    return true;
  };
}

// Decide before any RPC work. A missing baseline never suppresses deep discovery.
export async function scanSmart(wallet, options = {}) {
  const {
    previousFull,
    fullIntervalMs = 86400000,
    activityChanged = false,
    fullBudgetAvailable = true,
    ...optionsForScan
  } = options;
  check(
    Number.isSafeInteger(fullIntervalMs) &&
      fullIntervalMs > 0 &&
      typeof activityChanged === 'boolean' &&
      typeof fullBudgetAvailable === 'boolean',
    'INVALID_POLICY',
  );
  address(wallet);
  const previous =
    previousFull === undefined ? null : observation(previousFull, 'full');
  check(!previous || previous.wallet === wallet, 'WALLET_MISMATCH');
  const reason = !previous
    ? 'baseline'
    : activityChanged
      ? 'activity'
      : Date.now() - Date.parse(previous.scannedAt) >= fullIntervalMs
        ? 'interval'
        : 'recent';
  if (reason !== 'recent' && fullBudgetAvailable) {
    const result = await scanFull(wallet, optionsForScan);
    return {
      mode: 'full',
      reason,
      result,
      fullDeferred: false,
      checkpoint:
        result.complete &&
        result.scannedAt &&
        (!previous ||
          Date.parse(result.scannedAt) >= Date.parse(previous.scannedAt))
          ? observation(
              {
                version: 1,
                wallet,
                mode: 'full',
                scannedAt: result.scannedAt,
                quickGrossLamports: String(result.grossLamports),
                emptyAccounts: result.emptyAccounts,
                excessAccounts: result.excessAccounts,
                historyFindings: result.history.findings.length,
                nonces: result.history.nonces.length,
                protocols: result.protocols,
                fingerprint: fingerprint(result),
              },
              'full',
            )
          : undefined,
    };
  }
  const result = await scan(wallet, {
    signal: options.signal,
    timeoutMs: Math.min(options.timeoutMs ?? 60000, 300000),
    integrationKey: options.integrationKey,
  });
  return { mode: 'quick', reason, result, fullDeferred: reason !== 'recent' };
}

// One pass per schedule. Never creates a job, signs or sends a transaction.
export async function* monitor(wallets, options = {}) {
  const {
    minEstimatedNetLamports,
    networkReserveLamports,
    cleanupFeeBps = 1000,
    recentActivity = [],
    minIntervalMs = 3600000,
    ...rest
  } = options;
  check(
    typeof minEstimatedNetLamports === 'bigint' &&
      minEstimatedNetLamports > 0n &&
      typeof networkReserveLamports === 'bigint' &&
      networkReserveLamports >= 0n,
    'INVALID_MINIMUM',
  );
  check(
    Number.isSafeInteger(cleanupFeeBps) &&
      cleanupFeeBps >= 0 &&
      cleanupFeeBps <= 10000,
    'INVALID_FEE_CAP',
  );
  check(
    Array.isArray(recentActivity) && recentActivity.length <= 1000,
    'INVALID_BATCH',
  );
  const recent = new Set(recentActivity.map(address));
  const deferred = new Set(
    (Array.isArray(rest.previous) ? rest.previous : [])
      .filter((p) => p?.reviewDeferred === true)
      .map((p) => p.wallet),
  );
  for await (const item of scanChanges(wallets, {
    ...rest,
    minIntervalMs,
    concurrency: 1,
  })) {
    if (!('checkpoint' in item)) {
      yield { item, decision: 'hold' };
      continue;
    }
    const gross = item.result.grossLamports;
    const net =
      ((gross > networkReserveLamports ? gross - networkReserveLamports : 0n) *
        BigInt(10000 - cleanupFeeBps)) /
      10000n;
    const needsReview = item.kind !== 'unchanged' || deferred.has(item.wallet);
    if (needsReview && (recent.has(item.wallet) || item.result.reused)) {
      item.checkpoint = { ...item.checkpoint, reviewDeferred: true };
    }
    const decision = recent.has(item.wallet)
      ? 'active'
      : net < minEstimatedNetLamports
        ? 'below-minimum'
        : !needsReview || item.result.reused
          ? 'unchanged'
          : 'review';
    yield { item, decision, estimatedQuickNetLamports: net };
  }
}

// Auto recovery is opt-in. The bot supplies its exclusive strategy lease and independent allowlist.
import { makeAutoRecovery } from './auto.js';
export const autoRecover = makeAutoRecovery({
  scanSmart,
  checkBulkStatus,
  createBulkApproval,
});

// Explicit, read-only quota check. A missing key must never fall back to anonymous traffic.
export async function getUsage(options = {}) {
  check(typeof options?.integrationKey === 'string', 'INVALID_INTEGRATION_KEY');
  const result = await request(
    '',
    undefined,
    deadline(options),
    false,
    '/api/sdk/usage',
    options.integrationKey,
  );
  const { day, daily, quick, full, remaining } = result ?? {};
  check(
    typeof day === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(day) &&
      Number.isFinite(Date.parse(day)) &&
      new Date(day).toISOString().slice(0, 10) === day &&
      [daily, quick, full, remaining].every(
        (n) => Number.isSafeInteger(n) && n >= 0,
      ) &&
      remaining === Math.max(0, daily - quick - full),
    'INVALID_USAGE',
  );
  // Claims started with this key (servers before SDK 0.13 do not report it).
  const lamports = (value) =>
    typeof value === 'string' && /^\d{1,20}$/.test(value);
  const totals = (value) => {
    const { jobs, accounts, serviceLamports, netLamports } = value ?? {};
    check(
      [jobs, accounts].every((n) => Number.isSafeInteger(n) && n >= 0) &&
        lamports(serviceLamports) &&
        lamports(netLamports),
      'INVALID_USAGE',
    );
    return Object.freeze({
      jobs,
      accounts,
      serviceLamports: BigInt(serviceLamports),
      netLamports: BigInt(netLamports),
    });
  };
  const revenue =
    result?.revenue === undefined
      ? undefined
      : Object.freeze({
          today: totals(result.revenue.today),
          last30Days: totals(result.revenue.last30Days),
        });
  return Object.freeze({
    day,
    daily,
    quick,
    full,
    remaining,
    ...(revenue ? { revenue } : {}),
  });
}

function webhookRequest(options, method, body) {
  check(typeof options?.integrationKey === 'string', 'INVALID_INTEGRATION_KEY');
  return request(
    '',
    body,
    deadline(options),
    false,
    '/api/sdk/webhook',
    options.integrationKey,
    method,
  );
}

// The webhook registered for this key, or null. Server side only.
export async function getWebhook(options = {}) {
  const result = await webhookRequest(options, 'GET');
  const hook = result?.webhook;
  if (hook === null) return null;
  check(
    typeof hook?.url === 'string' &&
      hook.url.startsWith('https://') &&
      Number.isFinite(Date.parse(hook.createdAt)),
    'INVALID_RESPONSE',
  );
  return Object.freeze({ url: hook.url, createdAt: hook.createdAt });
}

// Registers or replaces the key's webhook. Store the returned secret: it is shown only once.
export async function setWebhook(url, options = {}) {
  check(
    typeof url === 'string' && url.startsWith('https://') && url.length <= 300,
    'WEBHOOK_URL_INVALID',
  );
  const result = await webhookRequest(options, 'PUT', { url });
  check(
    typeof result?.url === 'string' &&
      typeof result.secret === 'string' &&
      /^whsec_[0-9a-f]{64}$/.test(result.secret),
    'INVALID_RESPONSE',
  );
  return Object.freeze({ url: result.url, secret: result.secret });
}

export async function removeWebhook(options = {}) {
  await webhookRequest(options, 'DELETE');
}

const WEBHOOK_TYPES = new Set(['bulk.progress', 'bulk.completed']);
/**
 * Checks a delivery before you act on it: the HMAC-SHA256 signature over "<t>.<raw body>" with
 * your secret, and a timestamp within toleranceSeconds (default 300) of now. Pass the raw request
 * body exactly as received, not re-serialized JSON. Returns the parsed event.
 */
export function verifyWebhook(rawBody, signatureHeader, secret, options = {}) {
  const invalid = () => new SolsaverError('INVALID_WEBHOOK_SIGNATURE');
  const { toleranceSeconds = 300, now = Date.now() } = options;
  const body = Buffer.isBuffer(rawBody)
    ? rawBody.toString('utf8')
    : rawBody instanceof Uint8Array
      ? Buffer.from(rawBody).toString('utf8')
      : rawBody;
  if (
    typeof body !== 'string' ||
    typeof secret !== 'string' ||
    !/^whsec_[0-9a-f]{64}$/.test(secret) ||
    typeof signatureHeader !== 'string'
  )
    throw invalid();
  const match = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(signatureHeader.trim());
  if (!match) throw invalid();
  const seconds = Number(match[1]);
  if (
    !Number.isSafeInteger(toleranceSeconds) ||
    toleranceSeconds < 0 ||
    Math.abs(now / 1000 - seconds) > toleranceSeconds
  )
    throw invalid();
  const expected = createHmac('sha256', secret)
    .update(match[1] + '.' + body)
    .digest();
  if (!timingSafeEqual(expected, Buffer.from(match[2], 'hex'))) throw invalid();
  let event;
  try {
    event = JSON.parse(body);
  } catch {
    throw invalid();
  }
  check(
    typeof event?.id === 'string' &&
      WEBHOOK_TYPES.has(event.type) &&
      isId(event.data?.jobId),
    'INVALID_WEBHOOK_EVENT',
  );
  return event;
}
