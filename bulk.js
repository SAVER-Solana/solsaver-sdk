import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

// Public CLI 1.10.0 sources at SAVER-Solana/solsaver-cli. Every file the claim imports from its
// own folder is pinned, including the stake and buffer step. Earlier clients are not accepted: their
// simulation check could stop a claim with several transactions in flight.
const hashes = {
  authority: '62407f47977c2affefa39cb20e0ee87df08d39ba51a1b63ee0793a3d922da9b6',
  direct: '7900d026fb85ad41e9f64d23f93eee51bb1593f5d030da7596c0d61274724563',
  pricing: '8f87225e287ab82d0eb3ca99101796479280835c317cf027547226f28eccb752',
  'recipient-authorization':
    'f8aef986f706e2c75ea44a13939de8f2d5dae17c19162a6c9f528bfd90ab5a94',
  scan: '0cf9ed5802f3904097e7371e03f952ff7df995634896f99cc93a7d0a83bc8f6f',
  solsaver: '3d95ba4a7bb3233535440e91f44ae0ab595c95d984d4292e870e4894245f31ff',
  verify: '8eebe6356843cf775672eb17071fe808047c87c4fa41590e134dc57228dc63cd',
};
export async function loadClient(ErrorType) {
  try {
    const entry = import.meta.resolve('solsaver-cli/cli/solsaver.mjs');
    if (
      !entry.startsWith('file:') ||
      /solsaver(-cli)?\.(m?js|cjs)$/.test(process.argv[1] || '')
    )
      throw Error();
    for (const [file, expected] of Object.entries(hashes)) {
      const bytes = await readFile(new URL(file + '.mjs', entry));
      if (createHash('sha256').update(bytes).digest('hex') !== expected)
        throw Error();
    }
    return await import(entry);
  } catch {
    throw new ErrorType('CLI_UNAVAILABLE_OR_CHANGED');
  }
}

export function validRpc(rpc) {
  if (typeof rpc !== 'string') return false;
  try {
    const endpoint = new URL(rpc);
    const host = endpoint.hostname.replace(/\.+$/, '');
    return (
      endpoint.protocol === 'https:' &&
      !endpoint.username &&
      !endpoint.password &&
      !!host &&
      host !== 'solsaver.site' &&
      !host.endsWith('.solsaver.site')
    );
  } catch {
    return false;
  }
}

export function checkSession(job, signer, signal, ErrorType) {
  signal?.throwIfAborted();
  if (signer.address !== job.wallet) throw new ErrorType('WALLET_MISMATCH');
  if (!(Date.parse(job.expiresAt) > Date.now())) throw new ErrorType('EXPIRED_JOB');
}

export async function run(
  job,
  scope,
  quote,
  { signer, approve, rpc, signal, beforeSign, beforeSubmit },
  ErrorType,
) {
  const fail = (code) => {
    throw new ErrorType(code);
  };
  if (!validRpc(rpc)) fail('INVALID_RPC');
  signal?.throwIfAborted();
  const { claim } = await loadClient(ErrorType);
  const root = 'https://solsaver.site/api/bulk/' + job.token;
  const approvedAccounts = Object.freeze(
    [...scope].map(([account, kind]) => Object.freeze({ account, kind })),
  );
  if ((await approve(quote, approvedAccounts)) !== true)
    fail('APPROVAL_REQUIRED');
  checkSession(job, signer, signal, ErrorType);
  const used = new Set();
  let ready = false,
    refused = false,
    batches = 0;
  const guardedSigner = {
    address: job.wallet,
    async signTransactions(txs) {
      signal?.throwIfAborted();
      if (
        !ready ||
        refused ||
        Date.parse(job.expiresAt) <= Date.now() ||
        txs.length !== 1 ||
        signer.address !== job.wallet
      )
        fail('SIGNING_REFUSED');
      ready = false;
      const signed = await signer.signTransactions(txs);
      checkSession(job, signer, signal, ErrorType);
      return signed;
    },
  };
  const fetcher = async (url, init) => {
    if (signal?.aborted || refused)
      return Response.json({ error: 'Stopped' }, { status: 403 });
    if (url.startsWith(root + '/plans/') && url.endsWith('/submit'))
      checkSession(job, signer, signal, ErrorType);
    const response = await fetch(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.any([
        init.signal,
        AbortSignal.timeout(30000),
        ...(signal ? [signal] : []),
      ]),
    });
    if (response.ok && (url === root || url === root + '/next')) {
      const data = await response.clone().json();
      if (url === root) {
        if (
          data.id !== job.id ||
          data.wallet !== job.wallet ||
          data.serviceWallet !== job.serviceWallet ||
          data.serviceFeeBps !== job.serviceFeeBps ||
          data.states?.blocked
        )
          refused = true;
      } else if (!data.done && !data.waiting) {
        const plan = data.plan;
        ready = false;
        if (
          ++batches > quote.batches ||
          !/^[a-f0-9]{48}$/.test(plan?.id) ||
          !Array.isArray(plan.accounts) ||
          !plan.accounts.length ||
          !['token', 'token-excess'].includes(plan.kind)
        )
          refused = true;
        if (!refused)
          for (const key of plan.accounts) {
            if (scope.get(key) !== plan.kind || used.has(key)) refused = true;
            used.add(key);
          }
        ready = !refused;
      }
      if (refused)
        return Response.json({ error: 'Scope changed' }, { status: 403 });
    }
    return response;
  };
  try {
    return await claim(
      {
        job: job.token,
        keypair: 'local-signer',
        signer: guardedSigner,
        rpc,
        parallel: 1,
        yes: true,
        'service-wallet': job.serviceWallet,
        'max-fee-percent': job.serviceFeeBps / 100,
        beforeSign,
        beforeSubmit,
      },
      { fetcher, log: () => {} },
    );
  } catch (error) {
    if (signal?.aborted) signal.throwIfAborted();
    if (refused) fail('SCOPE_MISMATCH');
    if (error instanceof ErrorType) throw error;
    fail('CLAIM_STOPPED_CHECK_STATUS');
  }
}
