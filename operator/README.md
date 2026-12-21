# SOLSAVER • Retired account operator

Source preview for bot-owned mainnet wallets. No live transaction has been qualified for this release. Use offline tests and preview before considering execution. This separate client is outside the npm 0.11.2 package and CLI 1.2.1 binary. The public bulk threshold and signing scope are unchanged.

## Check coverage

From a reviewed SDK checkout on Node 22+ with POSIX storage run

```sh
npm ci --prefix operator --ignore-scripts
npm test --prefix operator
node operator/cli.mjs coverage
```

No key or network request is needed to print the map. The [40 modules](../modules.js) have the following limits. Availability also depends on the wallet, state, feature gates and current scan.

| Module | Authorization and action |
| --- | --- |
| Both tokens-current programs | Existing bulk worker. Empty account close or excess withdrawal |
| lookup-table-authority | lut-close after deactivation and cooldown |
| program-buffers | buffer-close for a retired deploy buffer. Destroys the buffer contents |
| stake-withdraw-authority | stake-withdraw for inactive, unlocked stake when both authorities match. Withdraws principal |
| nonce-direct-authority | nonce only if also listed in history. Invalidates pending nonce transactions |
| wrapped-sol | wsol-unwrap for standard undelegated native SPL accounts without separate close authority. Converts the whole balance. Zero service share |
| stake-staker-authority, program-data | Inventory only |
| openbook-v1, serum-v3 | Owner review of open orders |
| raydium-clmm, raydium-locked-clmm, raydium-locked-cpmm, raydium-cpmm-creator | Review position, lock and creator rights |
| pump-creator-fees, pump-volume-accounts | Review creator vaults and volume accounts |
| magiceden-bid-escrow, tensor-offers | Review active bids and escrow |
| candy-machines, candy-machines-v2 | Review mint activity and authority |
| raydium-launchlab, meteora-dbc-creator | Review creator balances and token destinations |
| raydium-farm-3, raydium-farm-5, raydium-farm-6 | Farm inventory |
| orca-standard-positions, orca-bundled-positions, meteora-dlmm-position-v2, meteora-damm-v2-positions | Review liquidity, rewards and positions |
| jupiter-dca, jupiter-limit-v1 | Review DCA or orders. Conditional empty DCA closure only |
| kamino-obligations, kamino-farms | Review debt, stake and rewards. Conditional empty farm closure only |
| jito-claim-status | Review expired status rent only |
| liquid-staking-holdings | Inventory including recognized liquid staking tokens |
| marginfi-accounts | Review balances and obligations |
| known-mint-authorities-and-fees, token-2022-holder-fees | Review authorities, fees and token accounts |
| nft-index-das | Review assets. No automatic burn |

For manual paths call `await ownerReview(wallet, {integrationKey})` from index.mjs. Inspect modules, then call the returned open() only on owner request. Deliver its short-lived URL privately. A review route does not guarantee a claim.

## Grant exactly one action

Set SOLSAVER_RPC to your own independent HTTPS mainnet endpoint. Run `node operator/cli.mjs fingerprint PUBLIC_ACCOUNT` for the source account. Verify owner, data hash, balance, retirement and permissions independently. Never generate permission from scanner output. Pin the service wallet and rate separately. Keep a private policy JSON outside your checkout. Replace every placeholder and review every numeric limit. The example is disabled and expired.

```json
{
  "kind": "lut-close",
  "wallet": "BOT_PUBLIC_KEY",
  "serviceWallet": "VERIFIED_RECIPIENT",
  "account": "RETIRED_TABLE",
  "dataHash": "SHA256_OF_RAW_ACCOUNT_DATA",
  "grossLamports": 2000000,
  "feeBps": 2000,
  "maxServiceLamports": 400000,
  "maxNetworkLamportsPerRun": 25000,
  "maxNetworkLamportsPerDay": 100000,
  "minNetLamports": 1500000,
  "expiresAt": 0,
  "retired": false,
  "execute": false
}
```

Use a fixed Unix expiry in milliseconds. Set retired to true only after retirement. Nonce requires an additional noPendingNonceTransactions boolean set to true after independently checking all signers and pending instructions. A public chain scan cannot establish this condition.

Set SOLSAVER_INTEGRATION_KEY for approved full access, SOLSAVER_STATE_DIR to an absolute private persistent directory (0700) and SOLSAVER_BOT_ADAPTER to an absolute trusted local .mjs file. Never load a remote or customer-supplied adapter. It exports withIdleWallet(run) using your trading system's real exclusive lock. Await run with an array of independently approved { account, kind } pairs inside the lock, or skip when active. See the [lease example](../tools/QUICKSTART.md). For live operation also export a local Kit signer. Keep trading disabled for retired addresses and for any unresolved submission.

```sh
node operator/cli.mjs preview /absolute/private/policy.json
```

The separate execute command requires execute true in the policy as well. Preview never signs. Use only self-funded wallets. No advances, sponsored transactions, asset sales or fee retuning. The independent check rebuilds the exact unsigned transaction, checks two simulations and validates the local signature. RPC reads cannot prevent concurrent third-party changes after the final check.

## SDK integration

```js
import { recoverOne, runRetired } from './operator/index.mjs';
const settings = { policy, signer, withIdleWallet, rpc, integrationKey, stateDir, signal };
const preview = await recoverOne({...settings, policy:{...policy, execute:false}});
```

For an individually approved grant call runRetired(settings) from a supervised bot. It waits one hour between active-wallet skips and ends after one action or hold. An expired grant cannot sign. Use the existing autoRecover from this same checkout for recurring bulk cleanup. Both use one journal, lock and UTC network budget. Keep the limits consistent and never run an older SDK against this directory.

On held, timeout or disconnect, stop trading and rerun preview with the same journal to reconcile first. A previous submission may settle even in preview. Settlement checks the finalized transaction bytes, signature, exact balance changes, fee and matching SOLSAVER receipt. No automatic resend. A missing receipt, permanently failed transaction or abandoned reservation may require operator investigation. Never delete state to force another attempt. After a crash remove only a stale lock after verifying the worker stopped. Grants are consumed permanently for that account in this journal. No unattended reuse of a recreated address.
