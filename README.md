# SOLSAVER SDK

Check a public Solana address for potential SOL refunds from empty token accounts and excess rent. Use the result in a Node.js trading bot, wallet dashboard or monitoring service. When the owner wants to proceed, open the same report in [SOLSAVER](https://solsaver.site/) for review.

**JavaScript and TypeScript · Node.js 22+ · ESM · Zero runtime dependencies**

## Install from GitHub

```sh
npm install github:SAVER-Solana/solsaver-sdk#v0.2.0
```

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
```

The SDK sends the public address to solsaver.site. Quick scans check SPL Token and Token-2022 inventory. The service can reuse a recent report. Inspect `scannedAt` and `reused` before alerting. A partial scan may miss funds. The estimate excludes ordinary wallet SOL, network costs, service fees and protocol positions. Values are bigint in lamports (1 SOL = 1,000,000,000 lamports). Convert them to decimal strings for JSON.

## Let the owner review a finding

In a private, authenticated server route, after an explicit request from the owner, call this on the scan result.

```js
const { url, expiresAt } = await result.createReviewLink()
```

Show the link only to that owner. Anyone holding it can open the report once. Keep it out of logs, bots in shared channels and link previews. The expiry is Unix time in milliseconds. Server restarts can invalidate the link earlier. Request a new scan if the report expires.

The wallet owner reviews the current eligibility, fees and simulation in SOLSAVER and approves any recovery there. The SDK cannot sign, move funds or execute automatic claims. For local bulk recovery with an existing keypair, see the [CLI](https://github.com/SAVER-Solana/solsaver-cli).

## Inspect a full report offline

Run a full scan in the web app, complete any required human check and export the report as JSON. From a clone of this repository run

```sh
node examples/report.mjs ./solsaver-report.json
```

`summarize(report)` works locally. It reports protocol names, statuses and finding counts separately from the quick estimate. Findings may overlap. A finding does not establish eligibility for a direct claim. Treat exported data as private and potentially stale.

## Operating limits

Use a server-side Node.js process. Avoid exposing unrestricted scan routes. Cache repeated requests, limit concurrency and stop on HTTP 429. Scans use the existing SOLSAVER service limits. No automatic retries or background schedules are installed.

Quick scans and review links accept `{ signal, timeoutMs }`. Default timeout is 60 seconds, maximum 300 seconds. Releasing the viewer can take up to 1.5 seconds more. Handle AbortError and TimeoutError separately. SolsaverError exposes `code` and optional HTTP `status`. Handle RATE_LIMITED, HTTP_ERROR, NETWORK_ERROR and SCAN_FAILED as unavailable results. Reject invalid reports and wallet mismatches.

## Development

Run `npm test` for offline tests. [Security](SECURITY.md) · [Research](https://github.com/SAVER-Solana/.github/tree/main/reports) · [Apache-2.0](LICENSE)
