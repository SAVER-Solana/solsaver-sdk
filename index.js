import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';

const site = 'https://solsaver.site';
const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const isId = (value) => typeof value === 'string' && /^[0-9a-f]{48}$/.test(value);

export class SolsaverError extends Error {
  constructor(code, status) {
    super('SOLSAVER ' + code + (status ? ' (HTTP ' + status + ')' : ''));
    this.name = 'SolsaverError';
    this.code = code;
    this.status = status;
  }
}

function check(condition, code = 'INVALID_REPORT') {
  if (!condition) throw new SolsaverError(code);
}

function address(value) {
  check(typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value), 'INVALID_ADDRESS');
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
  check(['complete', 'partial'].includes(report.quickStatus) && Array.isArray(q?.accounts));
  check(q.wallet === wallet, 'WALLET_MISMATCH');
  const modules = report.protocols?.modules ?? {};
  const blocked = new Set(
    (modules['meteora-damm-v2-positions']?.findings ?? []).map((f) => f.nftAccount),
  );
  const seen = new Set();
  let emptyLamports = 0n,
    excessLamports = 0n,
    emptyAccounts = 0,
    excessAccounts = 0;
  for (const row of q.accounts) {
    const key = address(row?.account);
    check(!seen.has(key), 'DUPLICATE_ACCOUNT');
    seen.add(key);
    if (blocked.has(key)) continue;
    if (row.status === 'candidate') {
      if (row.closureBlocked) continue;
      emptyLamports += money(row.lamports);
      emptyAccounts++;
    } else if (row.excessEligible === true && row.excessLamports != null) {
      const amount = money(row.excessLamports);
      check(amount <= money(row.lamports));
      excessLamports += amount;
      if (amount > 0n) excessAccounts++;
    }
  }
  const warnings = [...(q.warnings ?? []), ...(q.excessWarnings ?? [])];
  check(warnings.every((w) => typeof w === 'string'));
  return {
    wallet,
    scannedAt: q.scannedAt,
    reused: report.reused === true,
    complete: report.quickStatus === 'complete' && q.complete === true && !warnings.length,
    warnings,
    emptyAccounts,
    excessAccounts,
    emptyLamports,
    excessLamports,
    grossLamports: emptyLamports + excessLamports,
    deepStatus: report.deepStatus,
    protocols: Object.entries(modules).map(([name, m]) => ({
      name,
      status: m.status,
      findings: m.findingCount ?? m.findings?.length ?? 0,
    })),
  };
}

async function request(path, body, signal) {
  signal.throwIfAborted();
  try {
    const response = await fetch(site + '/api/scans' + path, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      signal,
      headers: { 'content-type': 'application/json', 'x-solsaver-report': 'paged-nonces' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new SolsaverError(response.status === 429 ? 'RATE_LIMITED' : 'HTTP_ERROR', response.status);
    }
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

function deadline({ signal, timeoutMs = 60000 }) {
  check(Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 300000, 'INVALID_TIMEOUT');
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export async function scan(wallet, options = {}) {
  address(wallet);
  const signal = deadline(options);
  const clientId = randomUUID();
  let id,
    heartbeatAt = Date.now() + 10000;
  try {
    let report = await request('', { wallet, deep: false, clientId }, signal);
    const reused = report?.reused === true;
    for (;;) {
      check(isId(report?.id) && (!id || report.id === id));
      check(report.wallet === wallet, 'WALLET_MISMATCH');
      id = report.id;
      if (['complete', 'partial'].includes(report.quickStatus)) {
        const summary = summarize({ ...report, reused });
        return {
          ...summary,
          async createReviewLink(options = {}) {
            const link = await request(
              '/' + id + '/wallet-handoff',
              { purpose: 'browser' },
              deadline(options),
            );
            check(
              isId(link?.token) && Number.isSafeInteger(link.expiresAt) && link.expiresAt > Date.now(),
              'INVALID_HANDOFF',
            );
            return { url: site + '/#handoff=' + link.token, expiresAt: link.expiresAt };
          },
        };
      }
      if (['failed', 'interrupted'].includes(report.quickStatus)) throw new SolsaverError('SCAN_FAILED');
      check(['running', 'pending'].includes(report.quickStatus));
      try {
        await wait(2000, undefined, { signal });
      } catch (e) {
        signal.throwIfAborted();
        throw e;
      }
      if (Date.now() >= heartbeatAt) {
        await request('/' + id + '/heartbeat', { clientId }, signal);
        heartbeatAt = Date.now() + 10000;
      }
      report = await request('/' + id, undefined, signal);
    }
  } finally {
    if (id)
      await request('/' + id + '/release', { clientId }, AbortSignal.timeout(1500)).catch(() => {});
  }
}
