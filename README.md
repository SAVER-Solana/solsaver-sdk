# SOLSAVER SDK

Check a public Solana address for potential SOL refunds from empty token accounts and excess rent. Use the result in a Node.js trading bot, wallet dashboard or monitoring service. When the owner wants to proceed, open the same report in [SOLSAVER](https://solsaver.site/) for review.

**JavaScript and TypeScript · Node.js 22+ · ESM · Zero runtime dependencies**

## Install from GitHub

```sh
npm install github:SAVER-Solana/solsaver-sdk#v0.1.0
```

## Scan a public address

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

`summarize(report)` works locally. It reports protocol names, statuses and finding counts separately from the quick estimate. Findings may overlap. A finding does not establish eligibility for a direct claim. Treat exported data as private and potentially stale. The SDK never starts a full scan.

## Operating limits

Use a server-side Node.js process. Avoid exposing unrestricted scan routes. Cache repeated requests, limit concurrency and stop on HTTP 429. Scans use the existing SOLSAVER service limits. No automatic retries or background schedules are installed.

Both network methods accept `{ signal, timeoutMs }`. Default timeout is 60 seconds, maximum 300 seconds. Releasing the viewer can take up to 1.5 seconds more. Handle AbortError and TimeoutError separately. SolsaverError exposes `code` and optional HTTP `status`. Handle RATE_LIMITED, HTTP_ERROR, NETWORK_ERROR and SCAN_FAILED as unavailable results. Reject invalid reports and wallet mismatches.

## Development

Run `npm test` for offline tests. [Security](SECURITY.md) · [Research](https://github.com/SAVER-Solana/.github/tree/main/reports) · [Apache-2.0](LICENSE)
