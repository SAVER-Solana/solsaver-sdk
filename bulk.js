import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

// Public CLI sources at SAVER-Solana/solsaver-cli. A client is accepted only when every file in one
// of these reviewed sets matches; files from different releases are never mixed.
const shared = {
  authority: '62407f47977c2affefa39cb20e0ee87df08d39ba51a1b63ee0793a3d922da9b6',
  pricing: '8f87225e287ab82d0eb3ca99101796479280835c317cf027547226f28eccb752',
  'recipient-authorization':
    'f8aef986f706e2c75ea44a13939de8f2d5dae17c19162a6c9f528bfd90ab5a94',
};
const olderVerify = 'c926072e8803732a3ab8c90b05aed9d5e74de34deefbc7907e50bcf9e43750e1';
const olderScan = '71f5f080a6425adbfa38f7f65b69616aa2a742333037e509799cc5d53578314c';
const releases = [
  // 1.18.1 bundles SDK 0.29.1 with refreshed Kamino position checks.
  {
    ...shared,
    direct: 'b82159a6b2c19657f236c5fd8a8402380486eda1428b47e77b1f6d04ce69e475',
    deposits: '705a67a1838050352d62b3ed66ec5737b743e7623fdaf21adad8bcec05248386',
    eligibility: '3f3cdf2ae00526fc9148b13be1aee235cb2ddf4fef3ae0aa00db3be425101fbb',
    scan: '03a6e8002055650379182daf55e191d79fcda453e56676df6768646b550cf980',
    solsaver: 'e0bd98f225a240010765b06fd593f0a6f4eb6a50763488cc3a6f21a712fb97ea',
    verify: '8eebe6356843cf775672eb17071fe808047c87c4fa41590e134dc57228dc63cd',
  },
  // 1.18.0 bundles SDK 0.29.0 and withdraws Kamino deposits. Same checks before signing for bulk claims.
  {
    ...shared,
    direct: 'b82159a6b2c19657f236c5fd8a8402380486eda1428b47e77b1f6d04ce69e475',
    deposits: '705a67a1838050352d62b3ed66ec5737b743e7623fdaf21adad8bcec05248386',
    eligibility: '3f3cdf2ae00526fc9148b13be1aee235cb2ddf4fef3ae0aa00db3be425101fbb',
    scan: '03a6e8002055650379182daf55e191d79fcda453e56676df6768646b550cf980',
    solsaver: '5ad83274e75d249b2248b9b114441e3ba51d8692d3b1a6eb1d1bc31fa61e070c',
    verify: '8eebe6356843cf775672eb17071fe808047c87c4fa41590e134dc57228dc63cd',
  },
  // 1.17.0 bundles SDK 0.28.0 and collects tokens from old trades. Same checks before signing for bulk claims.
  {
    ...shared,
    direct: 'b82159a6b2c19657f236c5fd8a8402380486eda1428b47e77b1f6d04ce69e475',
    deposits: '34efe6ff698d4fc2326bc170f70af8812fadc5777944d62a7752e01299fc12fd',
    eligibility: '9fb21ea9468eb0357f2928cc4a0725786bf6009e47572073fe29b67bb20dd765',
    scan: '03a6e8002055650379182daf55e191d79fcda453e56676df6768646b550cf980',
    solsaver: '979c96ea8427f0e8f359cff13e02498c50d1853047cf2b5985eea9fc7103498e',
    verify: '8eebe6356843cf775672eb17071fe808047c87c4fa41590e134dc57228dc63cd',
  },
  // 1.16.0 bundles SDK 0.27.0 and claims the other finds. Same checks before signing for bulk claims.
  {
    ...shared,
    direct: 'f4c5c44b6242df6211ff2cd3124549d4fd91316e97349ab26ffced9f511f0ef4',
    eligibility: '9fb21ea9468eb0357f2928cc4a0725786bf6009e47572073fe29b67bb20dd765',
    scan: '072a730c3427fb1b16c4f0767b69d7d0d960993059580ae96f7054b1c89e91db',
    solsaver: '613416f5f85016c99a31e10c0a6167149cc7f2a1b10e8b41c8a7a93899b02e54',
    verify: '8eebe6356843cf775672eb17071fe808047c87c4fa41590e134dc57228dc63cd',
  },
  // 1.15.1 bundles SDK 0.25.1 and stops after unresolved direct transactions.
  {
    ...shared,
    direct: 'b0d3875cf5c64b113bff97e9d493c60f162ae1ca44f4247a8afae06f6c641f87',
    eligibility: '9fb21ea9468eb0357f2928cc4a0725786bf6009e47572073fe29b67bb20dd765',
    scan: '731d5613a911870280459cc2f80f536cb98aff6bf4d163cf66fef5cee790521a',
    solsaver: '396f4882490f6655627f78f816f94decc346dfeec6bb57541564c68fc762298e',
    verify: '8eebe6356843cf775672eb17071fe808047c87c4fa41590e134dc57228dc63cd',
  },
  // 1.15.0 bundles SDK 0.25.0 and adds the Save step. Same checks before signing for bulk claims.
  {
    ...shared,
    direct: 'd55b5a78284de06601fc30dc961af47558de48d192d6fd9c18d2687bf6c24b52',
    eligibility: '9fb21ea9468eb0357f2928cc4a0725786bf6009e47572073fe29b67bb20dd765',
    scan: '731d5613a911870280459cc2f80f536cb98aff6bf4d163cf66fef5cee790521a',
    solsaver: '8e3c886ef6747fd3cb925fdd66f0f0c016a2e778acb273716e13d072641e271f',
    verify: '8eebe6356843cf775672eb17071fe808047c87c4fa41590e134dc57228dc63cd',
  },
  // 1.14.2 bundles SDK 0.24.3. Only the CLI version constant changed in the checked sources.
  {
    ...shared,
    direct: '7e7036ed6825cc13a904850aa0d03adfc1625ed9e4022be84a09c2a903c8289b',
    eligibility: '9fb21ea9468eb0357f2928cc4a0725786bf6009e47572073fe29b67bb20dd765',
    scan: 'f586da888c19d5cb4a196c08b6d6612eaa89ec0d7724bca5860c149a61227f24',
    solsaver: '9bc2313210e126470f8465874b65f95f607d2ae4232c73e6f3a3e9ce2a120138',
    verify: '8eebe6356843cf775672eb17071fe808047c87c4fa41590e134dc57228dc63cd',
  },
  // 1.14.1: a batch under --min-net-sol ends the round, not the timer. Same checks before signing.
  {
    ...shared,
    direct: '7e7036ed6825cc13a904850aa0d03adfc1625ed9e4022be84a09c2a903c8289b',
    eligibility: '9fb21ea9468eb0357f2928cc4a0725786bf6009e47572073fe29b67bb20dd765',
    scan: 'f586da888c19d5cb4a196c08b6d6612eaa89ec0d7724bca5860c149a61227f24',
    solsaver: '3e239040e895129d78a0a76332afcf8fe4e596cd1051b0a30eac3d9818b7cd26',
    verify: '8eebe6356843cf775672eb17071fe808047c87c4fa41590e134dc57228dc63cd',
  },
  // 1.14.0 bundles SDK 0.24.0: Mango Markets and Marinade.
  {
    ...shared,
    direct: '7e7036ed6825cc13a904850aa0d03adfc1625ed9e4022be84a09c2a903c8289b',
    eligibility: '9fb21ea9468eb0357f2928cc4a0725786bf6009e47572073fe29b67bb20dd765',
    scan: 'f586da888c19d5cb4a196c08b6d6612eaa89ec0d7724bca5860c149a61227f24',
    solsaver: '8f0c698fae1733fd47c9caceb47927937de9f5dba7688b41df5599c68d46209b',
    verify: '8eebe6356843cf775672eb17071fe808047c87c4fa41590e134dc57228dc63cd',
  },
  // 1.13.0 bundles the expanded creator operator.
  {
    ...shared,
    direct: '7e7036ed6825cc13a904850aa0d03adfc1625ed9e4022be84a09c2a903c8289b',
    eligibility: '9fb21ea9468eb0357f2928cc4a0725786bf6009e47572073fe29b67bb20dd765',
    scan: '543fc6855dc8ae44c34228619c65a2bbdafc886aa84ec67a2e2885a0fda6260a',
    solsaver: 'd0be8db239f125ff1ad5027f4084c73eda24cbf6d4975af589dc873ab9d7f5fd',
    verify: '8eebe6356843cf775672eb17071fe808047c87c4fa41590e134dc57228dc63cd',
  },
  // 1.12.0 includes Save review and conditional operator closures.
  {
    ...shared,
    direct: '7e7036ed6825cc13a904850aa0d03adfc1625ed9e4022be84a09c2a903c8289b',
    eligibility: '9fb21ea9468eb0357f2928cc4a0725786bf6009e47572073fe29b67bb20dd765',
    scan: 'b777645ee2f6b3e93fdc01b5a3425fa8ab5318d4f2e9f32196b8e122776829ce',
    solsaver: '5c56c0defb04c8225d742bda33a896941d44055eb8d818b14ee2c3a4625c2c10',
    verify: '8eebe6356843cf775672eb17071fe808047c87c4fa41590e134dc57228dc63cd',
  },
  // 1.11.2 reports stake separately from token-account rent.
  {
    ...shared,
    direct: '7e7036ed6825cc13a904850aa0d03adfc1625ed9e4022be84a09c2a903c8289b',
    eligibility: '9fb21ea9468eb0357f2928cc4a0725786bf6009e47572073fe29b67bb20dd765',
    scan: '5d127fd7ca111de62a104c64c28794d8011188f00672258b0d9c62a4d292bab2',
    solsaver: 'f0247671b0b0c4fcbd56765c4f08c43eb50df864c3ee91fc1b48859b934cbe45',
    verify: '8eebe6356843cf775672eb17071fe808047c87c4fa41590e134dc57228dc63cd',
  },
  // 1.11.1 with and without the long-interval timer fix. All other files must match.
  ...[
    '2cdac832e986de011cf084e91b9d0c1b4ff9890b72ab965b562ab9ec17c35b79',
    '62b14b66582452f0740ed171cf6faabb4ed56b90563686ef7273409c52ea3b0f',
  ].map((solsaver) => ({
    ...shared,
    direct: '7e7036ed6825cc13a904850aa0d03adfc1625ed9e4022be84a09c2a903c8289b',
    eligibility: '9fb21ea9468eb0357f2928cc4a0725786bf6009e47572073fe29b67bb20dd765',
    scan: 'a199bbb070059043c15a6da9d8614faec34c9f66bb9f8ea3d00421ebe3713edc',
    solsaver,
    verify: '8eebe6356843cf775672eb17071fe808047c87c4fa41590e134dc57228dc63cd',
  })),
  // 1.11.0: verified minimum net and restart reconciliation.
  {
    ...shared,
    direct: '7e7036ed6825cc13a904850aa0d03adfc1625ed9e4022be84a09c2a903c8289b',
    scan: '7b3fbfd01a9edc87a6790065e0e93703e1a917ac792731ac9db31a41bb4eb875',
    solsaver: '9c1c1333837c1950cec9d220c46574ebb2577b26aff58650453078292559a573',
    verify: '8eebe6356843cf775672eb17071fe808047c87c4fa41590e134dc57228dc63cd',
  },
  // 1.10.1: as 1.10.0, with clearer buffer results.
  {
    ...shared,
    direct: '96a875e0c2839674c37f9fdc3f2508be581159fb5123bbc38f8fa1c2e8424319',
    scan: '0cf9ed5802f3904097e7371e03f952ff7df995634896f99cc93a7d0a83bc8f6f',
    solsaver: '9cfd05d1aaca161a12d9aaaca020bd23c64dfc6141cef55755f41d0ba847a2ac',
    verify: '8eebe6356843cf775672eb17071fe808047c87c4fa41590e134dc57228dc63cd',
  },
  // 1.10.0: also covers the stake and buffer step.
  {
    ...shared,
    direct: '7900d026fb85ad41e9f64d23f93eee51bb1593f5d030da7596c0d61274724563',
    scan: '0cf9ed5802f3904097e7371e03f952ff7df995634896f99cc93a7d0a83bc8f6f',
    solsaver: '3d95ba4a7bb3233535440e91f44ae0ab595c95d984d4292e870e4894245f31ff',
    verify: '8eebe6356843cf775672eb17071fe808047c87c4fa41590e134dc57228dc63cd',
  },
  // 1.2.0 to 1.3.0, with read-only discovery.
  ...[
    'aaccb8961e85d255ec3641e5978b8b3b18fb75e7538e516249ca9fec0791225f',
    '827c4ed097568fd7b21e5ce3f590965d03b837336d6a6e7918013076775c74d0',
    '9c69837de31158bc8f783544270e1bbeb2afb37cc8eebb462d3cb1dd18b69e66',
  ].map((solsaver) => ({ ...shared, solsaver, scan: olderScan, verify: olderVerify })),
  // 1.1.1, before discovery.
  {
    ...shared,
    solsaver: '33b98a13b9b08b387a8b3b68c0427beac8838f41bc2393fef4787057bd3b8d1f',
    verify: olderVerify,
  },
];
export async function loadClient(ErrorType) {
  try {
    const entry = import.meta.resolve('solsaver-cli/cli/solsaver.mjs');
    if (
      !entry.startsWith('file:') ||
      /solsaver(-cli)?\.(m?js|cjs)$/.test(process.argv[1] || '')
    )
      throw Error();
    const digest = async (file) =>
      createHash('sha256')
        .update(await readFile(new URL(file + '.mjs', entry)))
        .digest('hex');
    const main = await digest('solsaver'),
      release = releases.find((r) => r.solsaver === main);
    if (!release) throw Error();
    for (const [file, expected] of Object.entries(release))
      if ((await digest(file)) !== expected) throw Error();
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
