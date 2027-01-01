# SOLSAVER SDK

Scan Solana wallets for recoverable account rent, inspect history and 44 scan modules, and monitor changes from a trading bot, agent or dashboard. A public address is enough to start. Signing is separate and optional.

[**Auto Recovery Quickstart for trading bots**](https://github.com/SAVER-Solana/solsaver-sdk/blob/main/tools/QUICKSTART.md) · Try a full preview offline, then integrate an idle wallet with your strategy.

[Developer guide](https://solsaver.site/developer) · [npm](https://www.npmjs.com/package/solsaver-sdk) · [Examples](https://github.com/SAVER-Solana/solsaver-sdk/tree/main/examples) · [Security](https://github.com/SAVER-Solana/solsaver-sdk/blob/main/SECURITY.md)

## First scan

Use Node.js 22+ and ES modules. Scanning has no runtime dependencies.

```sh
npm install solsaver-sdk@latest
```

Save as `scan.mjs` and run `node scan.mjs PUBLIC_ADDRESS`.

```js
import { scanFull } from 'solsaver-sdk'

try {
  const report = await scanFull(process.argv[2], {
    // Asked only after a few scans a day. Open the private link and tick the box once.
    onHumanCheck: ({ url }) => console.error('Open to continue: ' + url)
  })
  console.log(report.recoverySummary)
  if (!report.complete) process.exitCode = 2
} catch (error) {
  // e.g. SOLSAVER INVALID_ADDRESS: pass a public base58 Solana address
  console.error(error.message)
  process.exitCode = 1
}
```

This is the full scan of 44 sources and takes about half a minute. `scan()` answers in a second or two but checks token accounts and stake only: creator fees, nonce accounts, deploy buffers and the other sources are not in it. `recoverySummary.fullScan` says which one you have. For many wallets use `scanMany(wallets, { mode: 'full', onHumanCheck: (wallet, { url }) => console.error(url) })`.

Every error is a `SolsaverError` with a stable `code` to branch on; the message adds a plain next step for the common ones.

Read `bulkCandidateAccounts` for the number of potential cleanup accounts. `bulkGrossLamports` is the gross estimate before fees. Treat an incomplete scan as partial data and request a quote before estimating net proceeds.

Prefer a terminal? [Scan with the CLI](https://github.com/SAVER-Solana/solsaver-cli#quick-start) using just a public address. For automated workflows see the [operator guide](https://github.com/SAVER-Solana/solsaver-sdk/tree/main/operator).

**Building for other people's wallets?** Scan with the SDK and send owners a private review link (`await report.createReviewLink({ attribute: true })` with your key). Through the [partner program](https://solsaver.site/partners) you earn 25% of SOLSAVER's service fee on their eligible finalized SOL claims.

Example output for one empty token account (illustrative, before fees):

```json
{"complete":true,"fullScan":true,"bulkCandidateAccounts":1,"bulkGrossLamports":"2039280","protocolRows":0,"historyRows":0,"quoteRequired":true}
```

## AI assistants (MCP)

SOLSAVER runs as an MCP server, so Claude, Cursor and other MCP clients can check a wallet and give the owner a claim link. Read-only: it never asks for a key and cannot sign or send.

**No install:** add `https://solsaver.site/mcp` as a custom connector (Streamable HTTP, no sign-in). It checks token accounts; the owner starts the full 44-source scan from the claim link.

**Local**, with the full 44-source scan inside the assistant:

```json
{
  "mcpServers": {
    "solsaver": { "command": "npx", "args": ["-y", "-p", "solsaver-sdk@latest", "solsaver-mcp"] }
  }
}
```

Tools: `scan_wallet` (44 sources, or token accounts only with `full: false`) and `create_claim_link` (a private link where the owner reviews the fees and claims in their own wallet). Set `SOLSAVER_INTEGRATION_KEY` in the server's `env` to attribute claims to your [partner account](https://solsaver.site/partners) and earn 25% of the service fee on eligible finalized SOL claims.

## Pick a scan

| Method | What it requests | When to use it |
| --- | --- | --- |
| scan | SPL Token and Token-2022 inventory | Frequent low-cost checks |
| scanFull | Current inventory, history, nonce accounts and protocol modules | Initial review and deep discovery |
| scanSmart | One full or quick request selected locally | Scheduled checks with a saved full checkpoint |

Full scans include checks for Jupiter, Raydium, Kamino, Jito, Meteora, Pump.fun, staking, NFT bids and more. See [the module list](https://github.com/SAVER-Solana/solsaver-sdk/blob/main/modules.js). Coverage varies. A finding may require further review or have no available claim.

## Smart Scan

```js
import { scanSmart } from 'solsaver-sdk'

export async function checkWallet(wallet, previousFull, activityChanged, fullBudgetAvailable) {
  return scanSmart(wallet, {
    previousFull, activityChanged, fullBudgetAvailable,
    integrationKey: process.env.SOLSAVER_INTEGRATION_KEY
  })
}
```

Start without previousFull, then persist each returned checkpoint privately per wallet. A missing checkpoint, reported activity or a full snapshot at least 24 hours old triggers full discovery, even with zero quick SOL. Set fullIntervalMs to adjust the interval. Activity and budget are caller inputs. With fullBudgetAvailable false, inspect fullDeferred. Server limits still apply and a recent report may be reused. This never silently retries rejected full requests. For interactive verification, see [smart.mjs](https://github.com/SAVER-Solana/solsaver-sdk/blob/main/examples/smart.mjs).

## Read results safely

- Full results expose coverage.missingModules and coverage.incompleteModules. An unknown registry version or missing required module prevents complete status. Partial reports cannot prepare automatic bulk jobs.
- recoverySummary shows deduplicated bulk candidate gross in decimal lamports. Protocol and history rows can overlap and are never added as money. Zero bulk value does not rule out other findings.
- After prepareBulk, job.estimate shows the modeled service fee, network reserve and net in decimal lamports for eligible bulk actions only. Actual proceeds require a finalized receipt. No all-protocol net amount is inferred.
- Full scanChanges checkpoints now hash finding content. Watch findingsChanged for same-count changes, including the new findings-changed event. This is a review signal, not proof of profit. alert retains its quick-only threshold. Old checkpoints establish a fingerprint on the first new complete pass.

## Full recovery routing in 0.11.0

Use the same hosted scan as the web app and CLI. The SDK exposes a frozen, JSON-safe routing summary. This contains counts and suggested next steps. No route authorizes signing.

```js
import { scanFull } from 'solsaver-sdk'

const report = await scanFull(process.argv[2], {
  integrationKey: process.env.SOLSAVER_INTEGRATION_KEY
})
console.table(report.routes.modules)
if (!report.routes.complete) process.exitCode = 2
```

| Route | Meaning |
| --- | --- |
| `hold` | Coverage is incomplete. Inspect the missing or incomplete modules and retry later. |
| `empty` | This check returned no rows. |
| `inventory` | Inspect holdings or active positions. No automatic action is proposed. |
| `owner-review` | Inspect findings privately with the owner. Availability depends on the current account state. |
| `check-bulk-inventory` | Inspect the separately verified token inventory before requesting a quote. |
| `unsupported` | New module with no known execution policy. Auto Recovery holds the full cycle. |

Use `report.routes.hasBulkCandidates` to decide whether to request a quote. The server checks minimums. A module with findings can include active accounts and duplicates. Never add module amounts or use them as an allowlist. History and nonce counts are separate. Use `report.createReviewLink()` on request for the existing owner review flow. No private link is included in the summary.

For an authorized bot, set `requireFullScan: true` on `autoRecover()` and optionally supply `onCoverage(routes)` for a short local callback. A new quote then requires a full scan even when a recent checkpoint exists. Exhausted budgets and incomplete coverage stop that cycle. The callback runs under the strategy lease. Check `routes.complete` before acting. Existing tickets are reconciled first. Use `scanFull()` independently for discovery when no accounts are authorized for cleanup.

## Upgrade to 0.10.0

For local execution, update the CLI pin in the installation instructions below together with the SDK. SDK 0.12.0 and later recheck wallet identity and expiry before submission. It accepts the reviewed CLI 1.1.1, 1.2.0, 1.2.1 and 1.3.0 clients, and from SDK 0.19.1 also CLI 1.10.0 and 1.10.1, by the exact hashes of the signing files. Other versions are refused with `CLI_UNAVAILABLE_OR_CHANGED`. SDK 0.11.0 requires CLI 1.1.1 (a51361f3e0f7c3840022d8ce72e3654ad7ecad70). If you still use SDK 0.9.1, retain its matching CLI revision until you upgrade both packages. Scan-only installations need no CLI. Monitor checkpoints can include `reviewDeferred` when a new opportunity was seen on a recently traded wallet or a cached result. Keep the complete checkpoint. A fresh eligible observation can then surface that review even when the amount has not changed.

## Auto Recovery

Version 0.9.1 validates the RPC URL before reserving the daily budget. When resuming a job, it rejects duplicate signatures and invalid account counts before accepting settlement.

Use `autoRecover()` from a scheduled server-side worker for operator-owned trading wallets. It chooses Quick or Full Scan, requests a bulk quote, checks a local policy, verifies each batch against an independent RPC and reconciles finalized receipts. The signer remains on the operator's machine. This path supports closing empty SPL Token / Token-2022 accounts and reclaiming eligible excess rent. Other protocol findings require their existing review flow.

Install the exact optional CLI revision documented below. Obtain approved SDK access for unattended full scans and use an independently verified service recipient. Start in preview mode. The integration must hold the **same exclusive wallet lease used by its trading strategy** throughout the callback and supply eligible account/action pairs from its own records. An active wallet skips the cycle. Never generate this list from SOLSAVER findings.

```js
import { autoRecover } from 'solsaver-sdk'

export function recoveryTick({ signer, rpc, policy, withIdleWallet, stateDir, signal }) {
  return autoRecover({
    signer, rpc, policy, withIdleWallet, stateDir, signal,
    integrationKey: process.env.SOLSAVER_INTEGRATION_KEY
  })
}
```

Configure a policy once per authorization period. Required fields are `wallet`, `serviceWallet`, `execute` (explicit true for live execution), `expiresAt` (Unix milliseconds), `maxFeeBps`, `minEstimatedNetLamports`, `minBatchNetLamports`, `maxNetworkLamportsPerRun` and `maxNetworkLamportsPerDay`. Amounts are bigint lamports. The SDK reserves the full network fee ceiling per batch in the private journal before signing; reservations count against the UTC daily budget even if fees end up lower. Every batch must independently meet the net floor and remaining budget. No automatic retry after a failed transaction. Use one private state directory per operator on durable local storage (POSIX filesystem, mode 0700); do not delete or reset it to bypass limits. A job that stopped early, for example at a last small batch below your floor, stays `held` until your own RPC shows every submitted signature finalized and they account for exactly what was settled; the next run then closes it and can start a new quote. The caller must await the callback and keep its trading lease through finality. Do not use a process-local lease if trading runs in multiple processes.

A normal repeated invocation returns a result such as `active`, `preview`, `settled` or `held`. In the preview state a server quote is prepared, but no signing occurs. On failure, stop and check the next invocation's receipt; a pending, blocked or partial ticket remains held and never triggers a new claim. On restart a completed ticket is cleared only after the saved submission signatures independently reach finality on the RPC. A hard process crash can leave a `<wallet>.json.lock` file. Verify that the previous worker and signer are completely stopped before removing only that lock. Never delete the journal or run multiple workers with different state directories for the same wallet. Store the directory outside source control; it contains private claim capabilities.

Smaller wallets can use the approved integration bulk threshold if configured by SOLSAVER. The public threshold is unchanged. Server rate limits, bulk gates and fee policies still apply. Schedule one wallet at a time and stop on quota or verification errors. For full coverage without automation, use `scanFull()`. For interactive wallets use the web review path.

## Operator monitoring and referrals

Run one read-only pass from a scheduler. Start with the current cleanup rate and a conservative network reserve for the entire wallet. Supply recent trading activity yourself. The SDK cannot tell which accounts your strategy will reopen. Keep the previous complete checkpoints privately and merge each returned checkpoint by wallet and mode.

```js
import { monitor } from 'solsaver-sdk'
for await (const event of monitor(process.argv.slice(2), {
  minEstimatedNetLamports: 100_000_000n,
  networkReserveLamports: 1_000_000n,
  cleanupFeeBps: 1000,
  recentActivity: [],
  integrationKey: process.env.SOLSAVER_INTEGRATION_KEY
})) {
  console.log(event.decision, event.estimatedQuickNetLamports?.toString())
}
```

This estimate covers quick inventory only. A review signal never authorizes signing. Treat partial, stale or failed results as unknown. For changing deep findings, inspect the underlying event separately. Run at most three new scans per minute under the default public service limit. Stop on quota errors.

[Partner program · 25%](https://solsaver.site/partners) · [Button builder](https://solsaver.site/embed) · [Operator tools](https://github.com/SAVER-Solana/solsaver-sdk/tree/main/tools)

For a consenting owner, call `report.createReviewLink({ attribute: true })` after a keyed scan. This sends the integration key to the first-party handoff endpoint and associates the private handoff with that integration. The key stays out of URLs. On consumption, the browser uses a one-hour first-party attribution cookie. Default links omit the key. Deliver links privately. With a self-service key from the [partner program](https://solsaver.site/partners), you earn 25% of the SOLSAVER service fee on finalized SOL claims made through your key or links, paid in SOL to the payout wallet you set there. Claims of your own payout wallet earn nothing. Trial keys support quick scans only. Read `GET /api/sdk/usage` on solsaver.site using Bearer authorization before scheduling.

## Check available requests

On SDK 0.10.0+, check the remaining UTC allowance before scheduling work. This read does not reserve a scan. Concurrent workers can consume the remaining slots, so handle rate limits even after a successful check.

```js
import { getUsage } from 'solsaver-sdk'

const integrationKey = process.env.SOLSAVER_INTEGRATION_KEY
if (!integrationKey) throw Error('Missing integration key')
const { day, daily, quick, full, remaining } = await getUsage({ integrationKey })
console.table({ day, daily, quick, full, remaining })
```

## Revenue and webhooks

On SDK 0.13.0+, `getUsage()` also returns `revenue` from servers that report it: the claims started with your key today and over the last 30 days. `netLamports` is what your users received and `serviceLamports` is SOLSAVER's share, both as `bigint`.

```js
import { getUsage } from 'solsaver-sdk'

const { revenue } = await getUsage({ integrationKey: process.env.SOLSAVER_INTEGRATION_KEY })
console.log(revenue?.last30Days.accounts, 'accounts recovered for your users')
```

Instead of polling, register one public HTTPS URL. The secret is returned only once: store it with your other secrets.

```js
import { setWebhook } from 'solsaver-sdk'

const { secret } = await setWebhook('https://bot.example.com/solsaver', {
  integrationKey: process.env.SOLSAVER_INTEGRATION_KEY
})
```

SOLSAVER then posts `bulk.progress` and `bulk.completed` events for claims started with your key. Always verify the raw body with `verifyWebhook(rawBody, req.headers['x-solsaver-signature'], secret)` before acting on it. It checks the HMAC-SHA256 signature and rejects deliveries older than five minutes. Deliveries can repeat, so handle each event `id` once. Failed deliveries are retried for up to a day. See [webhook.mjs](https://github.com/SAVER-Solana/solsaver-sdk/blob/main/examples/webhook.mjs). Use `getWebhook()` and `removeWebhook()` to check or stop them.

## Authorized automation

For scheduled full scans, request access from [SOLSAVER support](mailto:support@solsaver.site?subject=SDK%20integration). Include expected daily volume and your use case. Keep the issued key in a server secret manager. Never embed it in a browser or send it to a model.

```js
import { scanFull, scanMetrics } from 'solsaver-sdk'

const integrationKey = process.env.SOLSAVER_INTEGRATION_KEY
if (!integrationKey) throw Error('Missing integration key')
const report = await scanFull(process.argv[2], { integrationKey })
console.log(scanMetrics(report))
if (!report.complete) process.exitCode = 2
```

Pass integrationKey to scan, scanFull, scanMany or scanChanges. Each authorized scan request counts toward the shared UTC daily allowance, including reused results and attempts that fail after admission. Ordinary rate limits, budgets and bulk eligibility remain in force. Stop on INTEGRATION_DENIED, INTEGRATION_LIMIT or INTEGRATION_UNAVAILABLE. Do not retry anonymously. The key grants no signing rights.

The [agent example](https://github.com/SAVER-Solana/solsaver-sdk/blob/main/examples/agent.mjs) runs once per invocation, uses private local checkpoints and emits JSON Lines with zero-based wallet indices for first observations, threshold alerts and changed counts. Use one worker per private directory. Failed or stale observations keep the last complete checkpoint. Monitor stderr and exit status.

## Operator policy and restart checks

Bulk quotes expose estimatedServiceLamports, networkReserveLamports and estimatedNetLamports. These describe the reserved-cost scenario. Actual settlement and failed-attempt costs can differ. Save the secret ticket in a vault before any execution.

```js
import { checkBulkStatus, createBulkApproval } from 'solsaver-sdk'

export async function prepareOperator(job, independentPolicy, vault) {
  const approve = createBulkApproval(independentPolicy)
  await vault.save(job.exportStatusTicket())
  return approve
}

export async function afterRestart(vault) {
  return checkBulkStatus(await vault.load())
}
```

For an operator-owned wallet, supply wallet, independently verified serviceWallet, allowed (exact array of account and kind pairs), maxFeeBps, minEstimatedNetLamports (bigint), maxNetworkReserveLamports (bigint) and expiresAt (Unix milliseconds). Never build allowed from the incoming job. Pass the returned single-use callback as approve to job.execute only after explicitly authorizing local execution. Expiry is checked at approval. The reserve is an estimate, not a total spend cap. The callback does not trigger signing by itself. Status checks only read existing jobs. Never resubmit automatically after interruption. Tickets contain a sensitive claim code and expire with the job.

## Monitor changes and resume interrupted runs

Use `scanChanges()` in your own scheduled job. Run the [monitor example](https://github.com/SAVER-Solana/solsaver-sdk/blob/main/examples/monitor.mjs) from a private working directory with Node.js 22 or later. From a clone, use `node examples/monitor.mjs PUBLIC_ADDRESS ANOTHER_PUBLIC_ADDRESS`. It makes one pass and exits. Run it again with the same wallet list to resume. No background service starts.

```js
import { scanChanges } from 'solsaver-sdk'

export async function monitor(wallets, previous, save, notifyOwner) {
  for await (const event of scanChanges(wallets, {
    previous,                       // array of saved checkpoints, initially []
    minIntervalMs: 3_600_000,       // skip recent complete observations
    minIncreaseLamports: 1_000_000n // 0.001 SOL gross increase
  })) {
    if (!('checkpoint' in event)) {
      console.error(event.kind, event.ok ? '' : event.error.code)
      continue
    }
    if (event.alert) await notifyOwner(event.wallet, event.deltaLamports.toString())
    await save(event.wallet, event.checkpoint)
  }
}
```

- Supply your own private storage and notification callbacks. Save one checkpoint per wallet and mode. The example replaces a local file after each completed wallet. Use one writer, keep the file outside source control and pass the entire watchlist each run. For multiple workers use a database with idempotent notification delivery. A crash between notification and save can repeat an alert.
- A checkpoint includes the public wallet address, quick scan time, counts and gross estimate as a decimal string. Treat it as private. No signing key, claim code, review URL or raw finding is required. Use only trusted state. Checkpoints cannot authorize transactions.
- `first` compares with zero. Later events are `increase`, `decrease`, `counts-changed` or `unchanged`. The default threshold is one lamport versus the previous complete observation. Small changes do not accumulate across saved checkpoints. Quick mode compares aggregate counts and amounts. Full mode also compares finding content, ignoring order of rows and common scan timestamps.
- `alert` applies only to quick gross increases before fees. Full mode tracks changes in protocol, history and nonce counts separately via `countsChanged`. These findings may overlap. Use `mode: 'full'` with the same human check options as scanMany and a separate set of checkpoints.
- `partial`, `error` and `stale` events have no replacement checkpoint. Keep the old one. Missing or invalid times, older quick snapshots and times more than a minute ahead are stale. Equal timestamps can contain revised findings. The interval uses the server's quick scan time, including for reused scans. Default interval is zero. Skipped wallets make no request and yield no event.
- A resume starts a fresh request for each due wallet. It cannot resume inside a scan. Batch limits and exceptions below still apply. Handle `BATCH_STOPPED` before scheduling another pass.

## Scan multiple wallets

Save this as `wallets.mjs` and run `node wallets.mjs PUBLIC_ADDRESS ANOTHER_PUBLIC_ADDRESS`. Use public addresses only.

```js
import { scanMany, scanMetrics } from 'solsaver-sdk'

try {
  for await (const item of scanMany(process.argv.slice(2), { mode: 'quick' })) {
    if (!item.ok) {
      console.error(item.error.name, item.error.code, item.error.retryAfterMs)
      continue
    }
    const metrics = scanMetrics(item.result)
    console.log(JSON.stringify(metrics))
    if (!metrics.complete) continue
    // Use item.wallet privately to associate the result with its owner.
  }
} catch (error) {
  if (error.code !== 'BATCH_STOPPED') throw error
  console.error('Some wallets were not started. Check earlier errors before resuming.')
}
```

- Pass up to 1,000 addresses per call. All addresses are validated locally before the first request. Duplicates run once. Each unique wallet uses a separate scan, subject to server limits. No claims or signing are triggered by the iterator.
- Concurrency defaults to 1 and accepts 1–4. Results may arrive out of order. Match by `item.wallet`. Each result exposes the usual review and bulk methods. A successful response can have partial coverage. Check `result.complete` before acting.
- Set `mode: 'full'` to request full coverage. Supply `onHumanCheck(wallet, link)` for private verification and `onProgress(wallet, progress)` for updates. Use concurrency 1 for interactive checks. A single verification token cannot be shared across a batch. See [full scan](#full-scan-with-history-and-protocol-checks) for server restrictions.
- Scans start at a limited pace. At the start limit a wallet waits and tries again, for up to `maxRetryWaitMs` in all (default 120000, `0` stops at once).
- A limit that lasts longer, HTTP 503, scan budget or request limits and verification errors stop new work. Already started scans can finish. Inspect each error, including optional `retryAfterMs`. The iterator throws `BATCH_STOPPED` after draining if addresses remain unstarted. Resume only outstanding addresses after resolving the cause. Ordinary wallet failures are returned individually. A scan is never started twice; only reading a scan that is already running is repeated after a short network failure or a 502, 503 or 504.
- `timeoutMs` applies per wallet. Pass an AbortSignal for the batch deadline. Breaking the loop cancels outstanding requests and attempts to release active viewers. A scan may continue server-side.
- `scanMetrics()` returns counts and a decimal string for quick gross lamports. It omits addresses, raw findings and private links. History and nonce counts are null when unavailable. Counts may overlap. Keep metrics private.
- In 0.4.0, quick estimates exclude native and explicitly owner-mismatched rows and candidates with a mismatched close authority. Full results with errors, a stop reason or inconsistent module counts are marked incomplete and cannot prepare a bulk job.

## Choose the recovery path

| Use case | Start here | Approval |
| --- | --- | --- |
| Wallet or dashboard | `scan()` then `createReviewLink()` on demand | Wallet owner in the web app |
| History and protocol findings | `scanFull()` | Human verification when required, then wallet review |
| Large trading wallets | `prepareBulk()` then optional `execute()` | Your own local signer and explicit policy |

See the [routing example](https://github.com/SAVER-Solana/solsaver-sdk/blob/main/examples/route.mjs). Quick scans can miss historical or protocol findings. Use full scanning when that coverage matters. Do not run a new full scan on every trade.

## Quote a bulk recovery

Use only for a wallet you operate. Preparation creates a server job and does not sign. The server decides eligibility, minimum account count and volume pricing. Both scan methods expose the same interface. Limited coverage disables preparation.

```js
import { scan } from 'solsaver-sdk'

const report = await scan(process.argv[2])
const job = await report.prepareBulk({
  maxFeeBps: 1000,                     // maximum 10% service fee
  minEstimatedNetLamports: 10_000_000n // require an estimated 0.01 SOL after reserve
})
console.log(job.quote.serviceFeeBps, job.quote.estimatedNetLamports.toString())
```

The quote covers eligible empty token accounts and excess token-account rent. Review other findings in the web app. The estimate reserves 105,000 lamports per planned batch for base and priority fees, then applies the quoted service rate. Actual cost and proceeds depend on execution. The minimum filters the estimate only. Skips, retries and changed account state can affect settlement. The SDK adds no fee.

For `BELOW_BULK_THRESHOLD` or `BULK_NOT_AVAILABLE`, offer private web review. On `FEE_LIMIT` or `BELOW_MINIMUM`, stop. Never switch automatically to another fee policy. Store `job.exportClaimCode()` in a secret store for [CLI](https://github.com/SAVER-Solana/solsaver-cli) status and recovery after a restart. Never print it.

## Optional mainnet execution for operators

**This can sign and submit real transactions.** Read [SECURITY.md](SECURITY.md) first. For a standalone dry run use the official CLI with the job code and its `--dry-run` option. The example pins CLI 1.15.1 for SDK 0.25.1. Install the exact optional CLI source alongside the SDK and commit your lockfile.

```sh
npm install github:SAVER-Solana/solsaver-cli#ba94248fa8335d0c1a46d385b077a5e62bf19921
```

Provide a Solana Kit compatible signer you control. The approval callback must return exactly `true`. Use an independent account-to-action map created by the operator. This example also requires a separate approval function from your application.

```js
async function runApprovedJob(job, signer, rpc, allowed, confirmReview) {
  return job.execute({
    signer, rpc,
    async approve(quote, accounts) {
      if (quote.wallet !== signer.address || quote.serviceFeeBps > 1000) return false
      if (!accounts.every(a => allowed.get(a.account) === a.kind)) return false
      return await confirmReview(quote, accounts)
    }
  })
}
```

Actions are `token` for closing empty accounts and `token-excess` for withdrawing excess rent. Use a trusted independent HTTPS RPC. Each batch passes the CLI checks before signing. Execution is sequential. Run one worker per job. The SDK stops on unexpected accounts, duplicate actions or changed rates. Keep the entry script name distinct from `solsaver.js` and `solsaver-cli.js` to avoid the CLI entry point.

Check `await job.status()` after an interruption. Any signed batch may already have landed. States are `pending`, `partial`, `blocked` and `complete`. Check receipts before resuming. A blocked settlement requires investigation. The service reports finalized proceeds in `netLamports`, `serviceLamports` and `networkLamports`. These figures exclude costs of failed attempts. Bigints must be converted to strings for JSON.

## Full scan with history and protocol checks

Use `scanFull` to request the same deeper checks as the SOLSAVER web app. The service can reuse a recent scan. The SDK waits through the queue, keeps the viewer active, collects history and protocol findings and fetches all nonce rows for large reports.

```js
import { scanFull } from 'solsaver-sdk'

const result = await scanFull(process.argv[2], {
  onProgress({ deepStatus, modulesFinished }) {
    console.error(deepStatus, modulesFinished)
  },
  onHumanCheck({ url }) {
    if (!process.stderr.isTTY) throw Error('Private terminal required')
    process.stderr.write('Open privately and choose Start deeper scan: ' + url + '\n')
  }
})
console.log(result.complete, result.history.status, result.history.nonces.length)
console.table(result.protocols)
```

From a clone, run `node examples/full.mjs PUBLIC_ADDRESS` in a private terminal. For an application, deliver the link to the requesting user through a private authenticated interface and return promptly. Open the link, select **Start deeper scan**, and complete the human check. Keep the page open until the scan starts. The SDK follows that same report. A separate review link can be created after the scan.

If the server requires verification and no callback is supplied, the SDK throws `TURNSTILE_REQUIRED`. An authorized SOLSAVER integration may supply a fresh `turnstileToken` for the scan action. Unattended full scanning depends on server authorization. The SDK cannot bypass verification, rate limits or budget limits. Start a fresh scan if the service reports an expired window. The default SDK deadline is eight minutes including queue and user interaction, configurable up to 15 minutes. Server limits still apply.

- `complete` covers the full request. Check `quickComplete`, `deepStatus`, `stopReason`, `history.errors` and each module's status for limited coverage. Paused and partial scans retain available results.
- `history.findings` and `history.nonces` contain historical and nonce records. `modules` includes protocol-specific finding arrays. `protocols` provides compact counts. Treat these records as private.
- `grossLamports` covers quick token inventory only. History and protocol findings can overlap and may require further checks. Summing them can double-count funds. Always review before recovery.

## Quick scan of a public address

Save this as `scan.mjs` and run `node scan.mjs PUBLIC_ADDRESS`.

```js
import { scan } from 'solsaver-sdk'

const result = await scan(process.argv[2], { timeoutMs: 60_000 })
if (!result.complete) console.warn('Partial coverage', result.warnings)
console.log('Empty accounts:', result.emptyAccounts)
console.log('Accounts with excess rent:', result.excessAccounts)
console.log('Estimated gross lamports:', result.grossLamports.toString())
if (result.stakeChecked)
  console.log('Withdrawable stake lamports:', result.stakeLamports.toString())
```

The SDK sends the public address to solsaver.site. Quick scans check SPL Token and Token-2022 inventory, and stake the wallet can withdraw: deactivated and never taken out, or SOL above an active delegation. Stake is reported in `stakeLamports`, apart from `grossLamports`, because bulk claims cover token accounts only. The owner withdraws it with a wallet app through a review link. When `stakeChecked` is false, the amount is unknown, not zero. The service can reuse a recent report. Inspect `scannedAt` and `reused` before alerting. A partial scan may miss funds. The estimate excludes ordinary wallet SOL, network costs, service fees and protocol positions. Values are bigint in lamports (1 SOL = 1,000,000,000 lamports). Convert them to decimal strings for JSON.

## Full scan with the wallet's own key

A bot or script that holds the wallet's key can start the full scan without a browser check. Pass the key as `signer`. It signs a one-time text that starts with the Solana off-chain domain (`0xff "solana offchain"`), so the signature can never be a transaction or move funds. The server accepts it once, within five minutes.

```js
import { scanFull } from 'solsaver-sdk'

const result = await scanFull(signer.address, { signer })
console.log(result.complete, result.routes.modules.filter((m) => m.findings))
```

`ownerProofMessage(wallet, issuedAt)` returns the exact bytes that are signed, for review.

## Withdraw deactivated stake from a key on this computer

The quick scan lists stake the wallet deactivated and never withdrew in `claims`. When the wallet's key is on the same computer, `claimDirect` withdraws it, one transaction per stake account. SOLSAVER proposes each transaction. Your machine rebuilds it from the stake account as your own RPC sees it, checks every byte, the recipient and the rate, simulates it and only then signs. Any mismatch stops the run without signing. Finality is checked on your RPC too.

```js
import { scan } from 'solsaver-sdk'
import { claimDirect } from 'solsaver-sdk/direct'

const result = await scan(signer.address)
const rows = await claimDirect({
  report: result,
  signer, // a @solana/kit KeyPairSigner for the scanned wallet
  rpc: 'https://your-own-rpc.example',
  serviceWallet, // the recipient from the signed authorization, checked independently
  maxFeeBps: 300,
})
for (const row of rows) console.log(row.state, row.account, row.netLamports)
```

### Claim every other find

From SDK 0.27.0 a full scan also lists creator fees, extra SOL and empty app accounts in `claims`, and `claimDirect` collects them the same way. `ROUTINE_KINDS` holds every kind that ends nothing you still use:

```js
import { scanFull } from 'solsaver-sdk'
import { claimDirect, ROUTINE_KINDS } from 'solsaver-sdk/direct'

const result = await scanFull(signer.address, { signer })
for (const c of result.claims) console.log(c.kind, c.account, c.lamports)

const rows = await claimDirect({
  report: result, signer, rpc, serviceWallet,
  kinds: ROUTINE_KINDS,
  maxFeeBps: 2000,
})
```

| Kind | What it collects | Fee |
| --- | --- | --- |
| `pump-creator`, `launch-sol`, `dbc-surplus` | Creator fees paid in SOL: Pump.fun with PumpSwap, LaunchLab, and the creator share of Meteora surplus | 20% |
| `stake-withdraw`, `stake-excess`, `marinade-claim` | Deactivated stake, SOL above an active delegation, unstaked SOL at Marinade | 3% |
| `mint-excess` | SOL above the rent of a token mint you control | 20% |
| `openorders-close`, `marginfi-close`, `mango-close`, `kamino-farm-close`, `jupiter-dca-close`, `jito-claim-close`, `lut-close` | Empty accounts of trading, lending and staking apps, and deactivated lookup tables | 20% |
| `pump-volume-close` | The Pump.fun trading account once it holds nothing to claim | 10% |

These kinds end something, so they are not in `ROUTINE_KINDS`. Name them only when that is what you want:

| Kind | What it ends | Fee |
| --- | --- | --- |
| `buffer-close` | A program deploy that still uses the buffer | 20% |
| `nonce` | Transactions signed earlier with that nonce | 20% |
| `vote-withdraw` | The vote account of a retired validator | 10% |
| `candy-withdraw` | Minting from the Candy Machine | 20% |
| `me-escrow-withdraw` | Open Magic Eden offers that use the bidding wallet | 3% |
| `wsol-unwrap` | The wrapped-SOL account. A bot may trade from it | none |

- Your machine rebuilds each transaction from the chain before it asks for one, compares every byte, simulates it and checks how the accounts end. Anything else is not signed.
- PumpSwap creator fees need a temporary wrapped-SOL account. When the wallet already has one, the row is `skipped` with the reason.
- `AMOUNT_CHANGED` means the balance kept moving while it was read. Run it again. `CLAIM_REFUSED` means the app's own program refused. `REVIEW_ON_SITE` means this package cannot check that state; claim it at solsaver.site.
- Fees paid in tokens, liquidity positions, NFTs and burns are claimed in a wallet app. Send the owner a review link.

### Close leftover program-deploy buffers

A failed or cancelled `solana program deploy` leaves a buffer account holding SOL. From SDK 0.19.0 a full scan lists the wallet's own buffers in `claims` as `buffer-close`. They are never claimed unless you name the kind:

```js
import { scanFull } from 'solsaver-sdk'
import { claimDirect } from 'solsaver-sdk/direct'

const result = await scanFull(signer.address, { signer })
const rows = await claimDirect({
  report: result, signer, rpc, serviceWallet,
  kinds: ['buffer-close'],
  maxFeeBps: 2000, // unique finds carry a 20% service fee
})
```

Closing is permanent and ends a deploy that still uses the buffer, so a buffer touched in the last 7 days, or one your RPC has no history for, is skipped (`RECENT_BUFFER`, `BUFFER_AGE_UNKNOWN`). A deployed program is never touched. A buffer whose authority is a multisig is closed from that multisig, not here.

### Withdraw deposits from Save

Save (formerly Solend) announced in December 2026 that it is closing. Its website goes offline on 1 March 2027. After that, a deposit can only be withdrawn on chain. From SDK 0.25.0 a full scan lists deposits without a loan in `saveDeposits`. They are never withdrawn unless you name the kind:

```js
import { scanFull } from 'solsaver-sdk'
import { claimDirect } from 'solsaver-sdk/direct'

const result = await scanFull(signer.address, { signer })
for (const d of result.saveDeposits) console.log(d.mint, d.estimatedRaw, d.decimals)

const rows = await claimDirect({
  report: result, signer, rpc, serviceWallet,
  kinds: ['save-withdraw'],
  maxFeeBps: 300, // 3%, taken from what is paid out
})
for (const row of rows) console.log(row.state, row.mint, row.netRaw, row.partial)
```

- Each deposit is one transaction, paid out with its interest in the deposited token. A SOL deposit arrives as wrapped SOL (WSOL).
- Your machine rebuilds the transaction from the deposit as your own RPC sees it, compares every byte and simulates it. The transaction checks that the receiving account ends with at least its reviewed opening balance plus `netRaw`. Avoid concurrent activity in that receiving token account while approving. The signed transaction is not a guarantee against external balance changes after simulation.
- A position with a loan is never listed or touched. Repay the loan with Save first.
- When most of a pool is lent out, only the free part is paid. `partial` is then true and the rest stays in Save. When Save cannot pay at all, the row is `skipped` with `SAVE_UNAVAILABLE` and nothing is signed.
- The wallet pays the network fee in SOL, and the deposit for a new token account when one is needed (`depositLamports`).
- `saveDeposits` is empty while withdrawals are switched off on solsaver.site.

Save upgraded its program on 28 December 2026. On 1 January 2027 we ran this against the live program dumped from mainnet, in a local runtime, and let mainnet simulate withdrawals of random real deposits. No real funds were moved. The simulation on your RPC runs the live program, and a result that differs is never signed.

### Withdraw deposits from Kamino

Kamino is open, and a deposit earns until it is withdrawn. Many positions were opened years ago and never touched again. From SDK 0.29.0 a full scan lists Kamino deposits without a loan in `deposits`. They are never withdrawn unless you name the kind:

```js
import { scanFull } from 'solsaver-sdk'
import { claimDirect } from 'solsaver-sdk/direct'

const result = await scanFull(signer.address, { signer })
const kamino = result.deposits.filter((d) => d.kind === 'kamino-withdraw')
for (const d of kamino) console.log(d.mint, d.estimatedRaw, d.decimals)

const rows = await claimDirect({
  report: result, signer, rpc, serviceWallet,
  kinds: ['kamino-withdraw'],
  maxFeeBps: 300, // 3%, taken from what is paid out
})
for (const row of rows) console.log(row.state, row.mint, row.netRaw, row.returnedLamports)
```

- Each deposit is one transaction, paid out with its interest in the deposited token. SOL arrives as wrapped SOL (WSOL). Token-2022 deposits such as PYUSD work too.
- When the last deposit leaves, Kamino closes the position and its SOL, about 0.024, comes back to the wallet. `returnedLamports` shows it, and it carries no service fee.
- Your machine rebuilds the transaction from the position and the pool as your own RPC sees them, compares every byte and simulates it.
- A position with a loan is never listed or touched. Repay the loan at Kamino first.
- When most of a pool is lent out, only the free part is paid. `partial` is then true and the rest stays at Kamino. `DEPOSIT_UNAVAILABLE` means Kamino refused; nothing is signed.
- A deposit in a pool Kamino has retired must leave first. The others are listed after the next scan.
- Farm rewards are separate and stay claimable at Kamino.
- To leave some deposits where they are, pass `accounts: [...]` with the positions you want.

On 1 January 2027 we ran this against the live programs dumped from mainnet, in a local runtime, and let mainnet simulate withdrawals of random real positions. No real funds were moved. The simulation on your RPC runs the live program, and a result that differs is never signed.

### Collect tokens from old Serum and OpenBook trades

A trade on Serum v3 or OpenBook v1 paid out to an account at the market, not to the wallet. A second step, "settle", moved the tokens home, and the sites that offered it are gone. From SDK 0.28.0 a full scan lists those accounts in `deposits`. They are never collected unless you name the kind:

```js
import { scanFull } from 'solsaver-sdk'
import { claimDirect } from 'solsaver-sdk/direct'

const result = await scanFull(signer.address, { signer })
for (const d of result.deposits) console.log(d.kind, d.account, d.assets)

const rows = await claimDirect({
  report: result, signer, rpc, serviceWallet,
  kinds: ['openorders-settle', 'openorders-close'],
  maxFeeBps: 2000,
})
for (const row of rows) console.log(row.state, row.kind, row.assets ?? row.netLamports)
```

- The tokens carry a 10% rate, taken from what is paid out. Each account holds about 0.023 SOL of its own. Name `openorders-close` too and the empty account is closed in the same run (20% of that SOL).
- One transaction per account. Your machine reads the account and its market from your own RPC, rebuilds every instruction, compares every byte and simulates it. Anything else is not signed.
- Open orders are cancelled first. Such an account can keep a used slot until the market clears its queue, so its SOL waits for the next scan.
- SOL arrives as wrapped SOL (WSOL). The wallet pays the network fee in SOL, and the deposit for new token accounts when they are needed (`depositLamports`).
- `DEPOSIT_UNAVAILABLE` means the market refused, for example for a trade it never booked. Nothing is signed.
- `deposits` also holds the Save deposits from `saveDeposits` and the Kamino deposits. Pass `accounts: [...]` to `claimDirect` to limit a run to the accounts you choose.

On 1 January 2027 we ran this against the live programs dumped from mainnet, in a local runtime, and let mainnet simulate withdrawals of random real OpenBook v1 accounts. No real funds were moved. The simulation on your RPC runs the live program, and a result that differs is never signed.

### Rates and results

Stake withdrawal and deposits in Save and Kamino carry a 3% rate. The wallet needs a little SOL for the network fee. Rows end as `settled`, `pending` (check again later), `failed` or `skipped` (the account changed after the scan). The CLI offers these steps in `claim --keypair`.

From SDK 0.25.1, `claimDirect` stops at the first pending transaction. Keep the signature and check finality on your RPC before starting another run. The returned rows only cover attempted items. Every status response must match the locally signed transaction. If your optional `onStep` callback throws or rejects, the run stops with `STEP_REPORT_FAILED`. Read `error.rows` for the outcomes already recorded, including the current row, and `error.cause` for the callback error. A reporting error does not reverse a transaction.

## Let the owner review a finding

In a private, authenticated server route, after an explicit request from the owner, call this on the scan result.

```js
const { url, expiresAt } = await result.createReviewLink()
// Or open Claim all once the owner connects the scanned wallet:
const claim = await result.createReviewLink({ claimAll: true })
```

With `claimAll: true`, the page opens Claim all as soon as the owner connects the scanned wallet, after a complete full check. Claim all groups the routine claims: empty and excess token accounts, withheld-fee harvests, stake, Pump.fun, OpenOrders, lookup tables, marginfi, empty LP positions, LaunchLab SOL and DBC surplus. Other findings, such as nonce accounts, burns and fees paid in tokens, keep their own review button in the same report. Nothing is signed or sent until the owner approves each transaction in the wallet. When the report has nothing for Claim all, the link opens the report as usual.

Show the link only to that owner. Anyone holding it can open the report once. Keep it out of logs, bots in shared channels and link previews. The expiry is Unix time in milliseconds. Server restarts can invalidate the link earlier. Request a new scan if the report expires.

The wallet owner reviews the current eligibility, fees and simulation in SOLSAVER and approves any recovery there. This web flow does not require a local signer. For local bulk recovery with an existing keypair, see the [CLI](https://github.com/SAVER-Solana/solsaver-cli).

## Inspect a full report offline

Run a full scan in the web app, complete any required human check and export the report as JSON. From a clone of this repository run

```sh
node examples/report.mjs ./solsaver-report.json
```

`summarize(report)` works locally. It reports protocol names, statuses and finding counts separately from the quick estimate. Findings may overlap. A finding does not establish eligibility for a direct claim. Treat exported data as private and potentially stale.

## Operating limits

Use a server-side Node.js process. Avoid exposing unrestricted scan routes. Cache repeated requests, limit concurrency and wait on HTTP 429. Scans use the existing SOLSAVER service limits. `scanMany` waits at the start limit by itself; single scans do not retry. The optional CLI can retry transient requests during execution.

Quick scans and review links accept `{ signal, timeoutMs }`. Default timeout is 60 seconds, maximum 300 seconds. Releasing the viewer can take up to 1.5 seconds more. Handle AbortError and TimeoutError separately. SolsaverError exposes `code` and optional HTTP `status`. Handle RATE_LIMITED, HTTP_ERROR, NETWORK_ERROR and SCAN_FAILED as unavailable results. Reject invalid reports and wallet mismatches.

## Development

Run `npm test` for offline tests. [Security](SECURITY.md) · [Research](https://github.com/SAVER-Solana/.github/tree/main/reports) · [Apache-2.0](LICENSE)

### Web-only review after a full scan

SDK 0.20.0 adds support for the CLI 1.11.0 and 1.11.1 signing files.

Check `result.routes.complete` before offering a review link. A locked Raydium CPMM position with
`lp-fees` now triggers `routes.ownerReview`. So do Token-2022 accounts that require harvesting
withheld fees before closing (`result.withheldReviewAccounts` in the quick inventory). This count
may overlap with excess rent. Never add the two estimates. Neither discovery grants new signing
permissions. Use `result.createReviewLink()` for the owner.

### Discovery rules

SDK 0.20.0 checks the CLI 1.11.1 discovery module against its pinned hash. The same rules drive
web review, SDK discovery and CLI reports. A module can be inventory, empty, unsupported,
on hold, eligible for an inventory check or worth owner review. None of these labels grants
permission to sign. Only a complete scan should prompt review. The quick count
`closeOnlyReviewAccounts` covers empty accounts where the wallet can close but does not own
the account. Those accounts never enter bulk amounts or automatic signing.

Save (formerly Solend) deposits do not count toward recoverable SOL. `claimDirect` can withdraw deposits without a loan (see above). Loan records are for review only. Neither the operator nor bulk recovery can withdraw them.

## Release notes

SDK 0.27.0 lists creator fees, extra SOL, empty app accounts and other SOL finds in `claims` after a full scan, and `claimDirect` collects them with a key on your computer. See [Claim every other find](#claim-every-other-find). `claimDirect` without `kinds` still withdraws deactivated stake only. It also adds the verified source hashes for CLI 1.16.0.

SDK 0.26.0 adds `recoverySummary.fullScan`, and `scanMany` waits at the start limit so long lists finish.

SDK 0.25.1 checks every direct withdrawal status against the signed transaction and stops before another signature if the outcome is pending.

SDK 0.25.0 withdraws deposits from Save (formerly Solend) with a key on your computer. Save is closing and its website goes offline on 1 March 2027. See [Withdraw deposits from Save](#withdraw-deposits-from-save). It also adds the verified source hashes for CLI 1.15.0.

SDK 0.24.3 adds the verified source hashes for CLI 1.14.2. Existing approved CLI versions remain supported.

SDK 0.24.2 checks that each finality response matches its JSON-RPC request. Auto Recovery keeps the journal open when a response is mismatched or a job status is unknown.

SDK 0.24.1 keeps a running scan going through a short network failure, closes an automatic job that stopped early once your own RPC confirms it, accepts CLI 1.14.0 and 1.14.1 and makes MCP claim links open Claim all.

SDK 0.24.0 adds Mango Markets account closes and Marinade unstake ticket claims: 44 scan modules, and both are in the operator with single-use grants.

SDK 0.23.0 adds `createReviewLink({ claimAll: true })`: a private link that opens Claim all on solsaver.site once the owner connects the scanned wallet. Other findings keep their own review in the same report. The owner still reviews and approves each transaction in the wallet.

SDK 0.22.0 adds single-use creator payouts for LaunchLab SOL, PumpSwap and Meteora DBC. DBC trading fees can return to existing token accounts with a separate opt-in. Verify the new net amount before every grant.

SDK 0.21.0 adds seven single-use operator paths for retired accounts across OpenBook, Serum, Pump Volume, Marginfi, Jupiter DCA, Kamino Farms and Jito. Each requires explicit authorization, fresh verification and a matching plan. Save deposits are review only. See the [operator limits](operator/README.md).
