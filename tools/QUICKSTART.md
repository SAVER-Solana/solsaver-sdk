# SOLSAVER Auto Recovery Quickstart

Run a preview with no credentials. Then connect one bot-controlled wallet. The scheduled worker requires complete Full Scan coverage for each new quote. It can close approved empty token accounts and withdraw approved excess rent. The scheduled bulk worker skips other findings. See the [single-use operator](../operator/README.md) for seven separately authorized paths.

## 1. Try the offline preview

Use Node.js 22+ and Git. From a terminal run

```sh
git clone --depth 1 https://github.com/SAVER-Solana/solsaver-sdk.git
cd solsaver-sdk
node --test tools/quickstart.test.mjs
```

The tests use simulated network responses and no keys. The first test checks that 2,039,280 gross lamports produce an estimate of 1,740,852 net in the fixture. No money moves.

For a real read-only quick scan, replace PUBLIC_ADDRESS with your own public Solana address. The address is sent to solsaver.site. This command cannot execute a claim.

```sh
node tools/quickstart.mjs PUBLIC_ADDRESS
```

`close` and `excess` are candidate counts. `grossLamports` is before fees. An incomplete result or exit code 2 means there is no reliable new estimate.

## 2. Add one worker to your bot

Copy the reviewed [quickstart.mjs](quickstart.mjs) into your bot beside its entry point. Install the tested pair in the **bot project** and commit your lockfile. The CLI is required for execution.

```sh
npm install --save-exact solsaver-sdk@0.12.0
npm install github:SAVER-Solana/solsaver-cli#a859bbc8bca852f177a05c772347e029786b9d2b
```

[Request Full Scan and bulk access](https://solsaver.site/developer#automation). A trial key cannot run this worker. Provide an independent HTTPS Solana RPC and a private persistent directory on a POSIX filesystem (0700) outside your project. Use the same directory across restarts.

The following adapter uses your bot's existing lock and records. Supply a fixed expiry in Unix milliseconds from an operator-approved configuration. Verify the service recipient independently. The example limits are illustrative. Review them before approval.

```js
import { createWorker } from './quickstart.mjs';

export function recoveryFor(bot, config) {
  return createWorker({
    rpc: config.rpc,
    stateDir: config.stateDir,
    integrationKey: process.env.SOLSAVER_INTEGRATION_KEY,
    signer: bot.signer,
    policy: {
      wallet: config.wallet,
      serviceWallet: config.serviceWallet,
      expiresAt: config.expiresAt,
      execute: false,
      maxFeeBps: 1000,
      minEstimatedNetLamports: 10_000_000n,
      minBatchNetLamports: 1_000_000n,
      maxNetworkLamportsPerRun: 500_000n,
      maxNetworkLamportsPerDay: 2_000_000n,
    },
    async withIdleWallet(run) {
      const lease = await bot.tryLockIdle(config.wallet);
      if (!lease) return;
      try {
        const allowed = await bot.retiredAccounts(config.wallet);
        return await run(allowed);
      } finally {
        await lease.release();
      }
    },
  });
}
```

Implement `tryLockIdle` with the same exclusive lock used by every trading process. It must reject active orders and pending trades and prevent new trading until release. `retiredAccounts` returns an array of { account, kind } from local records. Use `token` for closing and `token-excess` for excess rent only. Exclude active accounts, open positions and accounts needed again. Never derive permission from scan results. An uncovered account blocks the whole quote.

## 3. Review once, then schedule

In the bot, call `await recoveryFor(bot, config).tick()` and inspect the returned summary. A preview may create a private quote. It cannot sign. The preview uses a refusing signer even if you pass a real one.

For live operation only, approve the exact wallet, recipient, limits, expiry and permitted actions. Set `execute: true` in that reviewed configuration and supply the bot's existing local signer with `address` and `signTransactions`. Never paste a seed phrase or private key into this tool. Start one worker per wallet and await its lifetime in a supervised background task.

```js
const worker = recoveryFor(bot, config);
await worker.start({
  intervalMs: 3_600_000,
  signal: shutdown.signal,
  report: row => console.log(JSON.stringify(row)),
});
```

The first pass starts immediately. The timer starts after each completed pass. Preview runs once. Live mode repeats after activity, no eligible accounts, below-minimum results or settlement. Stop the supervisor on other outcomes and exceptions. Never automatically restart a failed claim. Aborting cannot recall a submitted transaction.

| Result | What to do |
| --- | --- |
| preview | Compare the estimate and network reserve with your policy. |
| active / no-eligible-accounts / below-minimum | Wait for another idle window or additional eligible rent. |
| settled | Record finalized accounts, net, service and network costs in lamports. Net already reflects fees. |
| held | Pause new work. Check the original ticket using the same state directory. |
| scope-refused / scan-unavailable | Check the recipient, allowed actions and scan coverage. Keep exclusions intact. |
| budget-exhausted / policy-expired | Check UTC limits or renew approval explicitly. |
| Error | Check access, bulk eligibility, RPC and [restart guidance](../README.md#auto-recovery). Preserve the journal. |

Use a private alert channel for failures. Report only the summary. Keep RPC URLs, job codes, raw errors and state files out of logs. A restart checks a saved ticket before starting a new claim. Never run a second worker against a different directory for the same wallet.
