import { validRpc } from './bulk.js';
import { mkdir, open, readFile, rename, unlink, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const requireValue = (ok, code) => {
  if (!ok) throw Error(code);
};
const date = () => new Date().toISOString().slice(0, 10);
const positive = (x) => typeof x === 'bigint' && x > 0n;
const safeAddress = (x) =>
  typeof x === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
async function independentlyFinalized(rpc, submissions, receipt, signal) {
  requireValue(
    Array.isArray(submissions) &&
      submissions.length > 0 &&
      submissions.reduce((n, s) => n + s.accounts, 0) ===
        receipt.finalizedAccounts,
    'UNVERIFIED_SETTLEMENT',
  );
  requireValue(validRpc(rpc), 'INVALID_RPC');
  requireValue(
    new Set(submissions.map((s) => s.signature)).size === submissions.length &&
      submissions.every(
        (s) => Number.isSafeInteger(s.accounts) && s.accounts > 0,
      ),
    'UNVERIFIED_SETTLEMENT',
  );
  for (let i = 0; i < submissions.length; i += 256) {
    const signatures = submissions.slice(i, i + 256).map((x) => x.signature);
    requireValue(
      signatures.every(
        (x) => typeof x === 'string' && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(x),
      ),
      'INVALID_SIGNATURE',
    );
    const id = randomUUID();
    const response = await fetch(rpc, {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id,
        method: 'getSignatureStatuses',
        params: [signatures, { searchTransactionHistory: true }],
      }),
      signal: AbortSignal.any([
        AbortSignal.timeout(15000),
        ...(signal ? [signal] : []),
      ]),
    });
    requireValue(response.ok, 'FINALITY_UNAVAILABLE');
    const body = await response.json();
    requireValue(
      body?.jsonrpc === '2.0' &&
        body.id === id &&
        !body.error &&
        Array.isArray(body.result?.value) &&
        body.result.value.length === signatures.length &&
        body.result.value.every(
          (x) => x?.confirmationStatus === 'finalized' && x.err === null,
        ),
      'UNVERIFIED_SETTLEMENT',
    );
  }
}
const kinds = new Set(['token', 'token-excess']);
export async function save(dir, file, state) {
  const temp = file + '.' + randomUUID();
  try {
    const f = await open(temp, 'wx', 0o600);
    try {
      await f.writeFile(JSON.stringify(state));
      await f.sync();
    } finally {
      await f.close();
    }
    await rename(temp, file);
    const parent = await open(dir, 'r');
    try {
      await parent.sync();
    } finally {
      await parent.close();
    }
  } finally {
    await unlink(temp).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    });
  }
}

// The dependencies are injected only internally for offline testing. The public wrapper uses
// the real SDK and never lets a caller replace the chain verification path.
export function makeAutoRecovery({
  scanSmart,
  checkBulkStatus,
  createBulkApproval,
  verifyFinality = independentlyFinalized,
}) {
  return async function autoRecover(options) {
    const {
      policy: p,
      signer,
      rpc,
      stateDir,
      withIdleWallet,
      integrationKey,
      signal,
      fullBudgetAvailable = true,
      requireFullScan = false,
      onCoverage,
    } = options ?? {};
    requireValue(
      p &&
        safeAddress(p.wallet) &&
        safeAddress(p.serviceWallet) &&
        p.wallet !== p.serviceWallet &&
        signer?.address === p.wallet &&
        typeof signer.signTransactions === 'function' &&
        Number.isSafeInteger(p.expiresAt) &&
        Number.isInteger(p.maxFeeBps) &&
        p.maxFeeBps >= 0 &&
        p.maxFeeBps <= 1000 &&
        positive(p.minEstimatedNetLamports) &&
        positive(p.minBatchNetLamports) &&
        positive(p.maxNetworkLamportsPerRun) &&
        positive(p.maxNetworkLamportsPerDay) &&
        p.maxNetworkLamportsPerRun <= p.maxNetworkLamportsPerDay &&
        typeof p.execute === 'boolean' &&
        typeof fullBudgetAvailable === 'boolean' &&
        typeof requireFullScan === 'boolean' &&
        (onCoverage === undefined || typeof onCoverage === 'function') &&
        typeof withIdleWallet === 'function' &&
        typeof stateDir === 'string' &&
        stateDir.length > 0 &&
        typeof rpc === 'string' &&
        typeof integrationKey === 'string' &&
        integrationKey.length > 0,
      'INVALID_AUTO_POLICY',
    );
    // Refuse configuration errors before creating a ticket or reserving the daily budget.
    requireValue(validRpc(rpc), 'INVALID_RPC');
    const policy = Object.freeze({ ...p });
    signal?.throwIfAborted();
    await mkdir(stateDir, { recursive: true, mode: 0o700 });
    const stat = await lstat(stateDir);
    requireValue(
      stat.isDirectory() && !stat.isSymbolicLink() && (stat.mode & 0o077) === 0,
      'PRIVATE_STATE_DIRECTORY_REQUIRED',
    );
    const file = join(stateDir, policy.wallet + '.json'),
      lock = file + '.lock';
    // Exclusive across workers using this storage. A crashed worker leaves a lock; never guess
    // whether an in-flight signer is still running.
    const handle = await open(lock, 'wx', 0o600).catch((error) => {
      if (error.code === 'EEXIST')
        error.message =
          'Wallet locked. Confirm the previous worker and signer have stopped before removing only the .lock file. Keep the journal for reconciliation.';
      throw error;
    });
    try {
      let state;
      try {
        state = JSON.parse(await readFile(file, 'utf8'));
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
        state = {
          version: 1,
          wallet: policy.wallet,
          day: date(),
          reserved: '0',
          ticket: null,
        };
      }
      requireValue(
        state.version === 1 &&
          state.wallet === policy.wallet &&
          typeof state.day === 'string' &&
          /^\d{4}-\d\d-\d\d$/.test(state.day) &&
          typeof state.reserved === 'string' &&
          /^\d+$/.test(state.reserved) &&
          (state.ticket === null ||
            (state.ticket?.wallet === policy.wallet &&
              state.ticket.serviceWallet === policy.serviceWallet)),
        'INVALID_AUTO_STATE',
      );
      requireValue(state.directPending === undefined || state.directPending === null, 'DIRECT_SETTLEMENT_PENDING');
      if (state.ticket) {
        const receipt = await checkBulkStatus(state.ticket, { signal });
        if (receipt.state === 'complete') {
          await verifyFinality(rpc, state.submissions, receipt, signal);
          state.ticket = null;
          state.submissions = [];
          await save(stateDir, file, state);
          return { state: 'settled', receipt };
        }
        // The job stopped early (a last small batch below your floor, for one). Every signature is
        // written to the journal before it is sent, so when your own RPC shows all of them finalized
        // and they account for exactly what was settled, nothing is in flight: close this ticket.
        // Anything else stays held.
        if (
          ['pending', 'partial'].includes(receipt.state) &&
          receipt.finalizedAccounts > 0 &&
          state.submissions?.length > 0 &&
          state.submissions.reduce((n, s) => n + s.accounts, 0) ===
            receipt.finalizedAccounts
        ) {
          await verifyFinality(rpc, state.submissions, receipt, signal);
          state.ticket = null;
          state.submissions = [];
          await save(stateDir, file, state);
          return { state: 'settled', receipt };
        }
        return { state: 'held', receipt };
      }
      const today = date();
      requireValue(today >= state.day, 'CLOCK_REGRESSION');
      if (today !== state.day) {
        state.day = today;
        state.reserved = '0';
      }
      let invoked = false,
        leaseEnded = false,
        completed = false,
        running;
      const cycle = async (allowed) => {
        requireValue(!invoked, 'DUPLICATE_IDLE_CALLBACK');
        invoked = true;
        const keys = new Map();
        requireValue(Array.isArray(allowed), 'INDEPENDENT_ALLOWLIST_REQUIRED');
        for (const row of allowed) {
          requireValue(
            safeAddress(row?.account) &&
              kinds.has(row.kind) &&
              !keys.has(row.account),
            'INVALID_ALLOWLIST',
          );
          keys.set(row.account, row.kind);
        }
        if (!keys.size) return { state: 'no-eligible-accounts' };
        const current = () =>
          !leaseEnded &&
          !signal?.aborted &&
          Date.now() < policy.expiresAt &&
          date() === today &&
          signer.address === policy.wallet;
        if (!current()) return { state: 'policy-expired' };
        if (requireFullScan && !fullBudgetAvailable)
          return { state: 'scan-unavailable' };
        const smart = await scanSmart(policy.wallet, {
          integrationKey,
          previousFull: requireFullScan ? undefined : state.previousFull,
          fullBudgetAvailable,
          signal,
        });
        const report = smart.result;
        if (
          requireFullScan &&
          (smart.mode !== 'full' || !report.routes?.complete)
        )
          return { state: 'scan-unavailable' };
        if (
          smart.mode === 'full' &&
          report.wallet === policy.wallet &&
          onCoverage
        ) {
          await onCoverage(report.routes);
          if (!current()) return { state: 'policy-expired' };
        }
        if (
          !report.complete ||
          (smart.mode === 'full' &&
            report.routes?.modules.some((m) => m.route === 'unsupported')) ||
          report.wallet !== policy.wallet ||
          report.reused ||
          !Number.isFinite(Date.parse(report.scannedAt)) ||
          Date.parse(report.scannedAt) > Date.now() + 60000 ||
          Date.now() - Date.parse(report.scannedAt) > 300000
        )
          return { state: 'scan-unavailable' };
        if (smart.checkpoint) state.previousFull = smart.checkpoint;
        await save(stateDir, file, state);
        if (report.bulkInventory.grossLamports < policy.minEstimatedNetLamports)
          return { state: 'below-minimum' };
        if (!current()) return { state: 'policy-expired' };
        const job = await report.prepareBulk({
          maxFeeBps: policy.maxFeeBps,
          minEstimatedNetLamports: policy.minEstimatedNetLamports,
          signal,
        });
        if (
          job.quote.serviceWallet !== policy.serviceWallet ||
          job.accounts.some((a) => keys.get(a.account) !== a.kind)
        )
          return { state: 'scope-refused' };
        const reserve = job.quote.networkReserveLamports;
        if (
          reserve > policy.maxNetworkLamportsPerRun ||
          BigInt(state.reserved) + reserve > policy.maxNetworkLamportsPerDay
        )
          return { state: 'budget-exhausted' };
        // The independently supplied strategy allowlist must cover every action in the job.
        const approve = createBulkApproval({
          ...policy,
          allowed: job.accounts.filter((a) => keys.get(a.account) === a.kind),
          maxNetworkReserveLamports: policy.maxNetworkLamportsPerRun,
        });
        if (!policy.execute)
          return { state: 'preview', estimate: job.estimate };
        if (!current()) return { state: 'policy-expired' };
        state.reserved = String(BigInt(state.reserved) + reserve);
        state.ticket = job.exportStatusTicket();
        state.submissions = [];
        // Reserve worst-case cost and persist ticket BEFORE the first signing call.
        await save(stateDir, file, state);
        let spent = 0n;
        let signingAllowed = false;
        const receipt = await job.execute({
          signer,
          rpc,
          signal,
          approve,
          beforeSign(batch) {
            if (
              !current() ||
              !batch.accounts.every((a) => keys.get(a) === batch.kind) ||
              batch.networkFeeLamports < 0n ||
              spent + batch.networkFeeLamports > reserve ||
              batch.grossLamports -
                batch.serviceLamports -
                batch.networkFeeLamports <
                policy.minBatchNetLamports
            )
              return false;
            signingAllowed = true;
            spent += batch.networkFeeLamports;
            return true;
          },
          async beforeSubmit(batch) {
            if (
              !current() ||
              state.submissions.some((x) => x.signature === batch.signature) ||
              !batch.accounts.every((a) => keys.get(a) === batch.kind)
            )
              return false;
            state.submissions.push({
              signature: batch.signature,
              accounts: batch.accounts.length,
            });
            await save(stateDir, file, state);
            return current();
          },
        }).catch(async (error) => {
          // No signing approval was ever returned. Once allowed, even an
          // ambiguous failure must retain the ticket for reconciliation.
          if (!signingAllowed && state.submissions.length === 0) {
            state.ticket = null;
            state.reserved = String(BigInt(state.reserved) - reserve);
            await save(stateDir, file, state);
          }
          throw error;
        });
        if (receipt.state !== 'complete') return { state: 'held', receipt };
        await verifyFinality(rpc, state.submissions, receipt, signal);
        state.ticket = null;
        state.submissions = [];
        await save(stateDir, file, state);
        return { state: 'settled', receipt };
      };
      let outcome;
      try {
        outcome = await withIdleWallet((allowed) => {
          requireValue(!running && !leaseEnded, 'DUPLICATE_IDLE_CALLBACK');
          running = cycle(allowed).finally(() => {
            completed = true;
          });
          return running;
        });
      } finally {
        leaseEnded = true;
        if (running && !completed) {
          // A misbehaving lease adapter returned before its callback finished. Keep the local
          // journal lock and prevent any later signing/submission while the callback unwinds.
          await running.catch(() => {});
          throw Error('IDLE_LEASE_RELEASED_EARLY');
        }
      }
      return invoked ? outcome : { state: 'active' };
    } finally {
      await handle.close();
      await unlink(lock);
    }
  };
}
