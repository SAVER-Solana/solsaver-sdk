// Node 22+. Only the bot integration can enable execution.
import { autoRecover, scan } from 'solsaver-sdk';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export async function inspect(wallet) {
  const report = await scan(wallet);
  if (!report.complete || report.reused) return { state: 'incomplete' };
  const { close, excess, grossLamports } = report.bulkInventory;
  return {
    state: 'discovery',
    close,
    excess,
    grossLamports: String(grossLamports),
  };
}

export function summarize(result) {
  const { state } = result;
  if (state === 'preview') {
    const { accounts, estimatedNetLamports, networkReserveLamports } =
      result.estimate;
    return {
      state,
      accounts,
      estimatedNetLamports: String(estimatedNetLamports),
      networkReserveLamports: String(networkReserveLamports),
    };
  }
  if (state === 'settled') {
    const r = result.receipt;
    return {
      state,
      accounts: r.finalizedAccounts,
      netLamports: String(r.netLamports),
      serviceLamports: String(r.serviceLamports),
      networkLamports: String(r.networkLamports),
    };
  }
  return { state };
}

export function createWorker({
  policy,
  signer,
  rpc,
  integrationKey,
  stateDir,
  withIdleWallet,
}) {
  const approved = Object.freeze({ execute: false, ...policy });
  const local =
    approved.execute === false
      ? {
          address: approved.wallet,
          signTransactions() {
            throw Error('PREVIEW_ONLY');
          },
        }
      : signer;
  let busy = false;
  async function tick(signal) {
    if (busy) throw Error('WORKER_BUSY');
    busy = true;
    try {
      signal?.throwIfAborted();
      return summarize(
        await autoRecover({
          policy: approved,
          signer: local,
          rpc,
          integrationKey,
          stateDir,
          requireFullScan: true,
          withIdleWallet,
          signal,
        }),
      );
    } finally {
      busy = false;
    }
  }
  return Object.freeze({
    tick,
    async start({ signal, intervalMs = 3600000, report = console.log } = {}) {
      if (
        !Number.isSafeInteger(intervalMs) ||
        intervalMs < 60000 ||
        intervalMs > 2147483647
      )
        throw Error('INVALID_INTERVAL');
      while (!signal?.aborted) {
        const row = await tick(signal);
        await report(row);
        if (
          !approved.execute ||
          ![
            'active',
            'no-eligible-accounts',
            'below-minimum',
            'settled',
          ].includes(row.state)
        )
          return row;
        if (Date.now() >= approved.expiresAt || signal?.aborted) return row;
        await sleep(intervalMs, undefined, { signal });
      }
    },
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv.length !== 3) {
    console.error('Usage: node tools/quickstart.mjs PUBLIC_ADDRESS');
    process.exitCode = 2;
  } else {
    try {
      const row = await inspect(process.argv[2]);
      console.log(JSON.stringify(row));
      if (row.state !== 'discovery') process.exitCode = 2;
    } catch {
      console.error(
        'Scan unavailable. Check the public address and request limits.',
      );
      process.exitCode = 1;
    }
  }
}
