# SOLSAVER • Single-use operator

For bot-owned mainnet wallets. No live transaction has been qualified for this release. Use offline tests and preview before considering execution. The CLI release bundles the operator. Replace `node operator/cli.mjs` below with `node solsaver-cli.cjs operator`. For SDK 0.12.0 and later, install these optional peers in a dedicated project and review the lockfile.

```sh
npm pkg set overrides.jayson=5.1.0
npm install --save-exact solsaver-sdk@0.27.0 @solana/web3.js@1.98.4 bs58@6.0.0
```

 The public bulk threshold and signing scope are unchanged.

## Check coverage

From a reviewed SDK checkout on Node 22+ with POSIX storage run

```sh
npm ci --prefix operator --ignore-scripts
npm test --prefix operator
node operator/cli.mjs coverage
```

No key or network request is needed to print the map. The [44 modules](../modules.js) have the following limits. Availability also depends on the wallet, state, feature gates and current scan.

| Module | Authorization and action |
| --- | --- |
| Both tokens-current programs | Existing bulk worker. Empty account close or excess withdrawal |
| lookup-table-authority | lut-close after deactivation and cooldown |
| program-buffers | buffer-close for a retired deploy buffer. Destroys the buffer contents |
| stake-withdraw-authority | stake-withdraw for inactive, unlocked stake when both authorities match. Withdraws principal |
| vote-withdraw-authority | vote-withdraw for a validator with no credits and no vote for 30 epochs, about a month. The wallet must be the withdraw authority. Pays the whole balance and closes the account permanently |
| nonce-direct-authority | nonce only if also listed in history. Invalidates pending nonce transactions |
| wrapped-sol | wsol-unwrap for standard undelegated native SPL accounts without separate close authority. Converts the whole balance. Zero service share |
| stake-staker-authority, program-data | Inventory only |
| openbook-v1, serum-v3 | openorders-close only for empty accounts with no open orders, funds or rebates |
| raydium-clmm, raydium-locked-clmm, raydium-locked-cpmm | Review position, lock and creator rights |
| pump-creator-fees | pump-creator for native SOL, with optional explicit PumpSwap authorization |
| raydium-cpmm-creator | raydium-creator for two classic SPL mints with fresh wallet destinations |
| pump-volume-accounts | pump-volume-close for empty Pump.fun accounts only. No pending rewards or cashback |
| magiceden-bid-escrow, tensor-offers | Review active bids and escrow |
| candy-machines, candy-machines-v2 | Review mint activity and authority |
| raydium-launchlab, meteora-dbc-creator | launch-sol for native fees, dbc-creator for trading fees in classic SPL pairs, dbc-surplus for eligible migrated pools when enabled |
| raydium-farm-3, raydium-farm-5, raydium-farm-6 | Farm inventory |
| orca-standard-positions, orca-bundled-positions, meteora-dlmm-position-v2, meteora-damm-v2-positions | Review liquidity, rewards and positions |
| jupiter-dca, jupiter-limit-v1 | Review DCA or orders. jupiter-dca-close when enabled, only for empty orders with two empty classic SPL vaults and existing customer ATAs. Use the combined grossLamports from fingerprint |
| kamino-obligations, kamino-farms | Review debt, stake and rewards. kamino-farm-close for empty, non-delegated farms when enabled |
| jito-claim-status | jito-claim-close for expired, already claimed records paid for by this wallet, when enabled |
| liquid-staking-holdings | Inventory including recognized liquid staking tokens |
| marginfi-accounts | marginfi-close only without active balances, flags or liquidation record |
| known-mint-authorities-and-fees, token-2022-holder-fees | Review authorities, fees and token accounts |
| nft-index-das | Review assets. No automatic burn |
| save-solend | No operator grant. Deposits without a loan are withdrawn with `claimDirect` and the kind save-withdraw (SDK 0.25.1, see the SDK README) or with `claim --keypair` in CLI 1.15.0. Debt is for review only |
| mango-v4-accounts | mango-close only for accounts with nothing in use in any token, Serum, perp, order or swap list, not being liquidated. Mango has stopped trading |
| marinade-tickets | marinade-claim for delayed-unstake tickets at least two epochs old where the wallet is the beneficiary. Use the grossLamports from fingerprint: the ticket amount plus its rent. At most 3% |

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

Use a fixed Unix expiry in milliseconds. Set retired to true only after retirement. For vote-withdraw use feeBps 1000. Nonce requires an additional noPendingNonceTransactions boolean set to true after independently checking all signers and pending instructions. A public chain scan cannot establish this condition.

Set SOLSAVER_INTEGRATION_KEY for approved full access, SOLSAVER_STATE_DIR to an absolute private persistent directory (0700) and SOLSAVER_BOT_ADAPTER to an absolute trusted local .mjs file. Never load a remote or customer-supplied adapter. It exports withIdleWallet(run) using your trading system's real exclusive lock. Await run with an array of independently approved { account, kind } pairs inside the lock, or skip when active. See the [lease example](../tools/QUICKSTART.md). For live operation also export a local Kit signer. Keep trading disabled for retired addresses and for any unresolved submission.

```sh
node operator/cli.mjs preview /absolute/private/policy.json
```

The separate execute command requires execute true in the policy as well. Preview never signs. Use only self-funded wallets. No advances, sponsored transactions, asset sales or fee retuning. The independent check rebuilds the exact unsigned transaction, checks two simulations and validates the local signature. RPC reads cannot prevent concurrent third-party changes after the final check.

## Creator fees

Use the same wallet, service wallet, data hash, fee rate, network limits, lock and expiry as above. Replace retired with `authorizeCreatorFees: true`. Each creator grant covers one account, kind and fixed expiry. Never calculate a rolling expiry. A new collection needs a separately approved grant. Changing pool data requires a fresh review.

- For `pump-creator`, pin the creator vault as account. Use its independently verified balance **minus** the zero-byte rent exemption for grossLamports. The fingerprint reports the full balance. Specify a positive minNetLamports and a maxServiceLamports.
- From SDK 0.22.0, use `launch-sol` for a current or legacy Raydium LaunchLab WSOL vault. Pin the raw vault data hash and the token amount as grossLamports. The vault rent stays in place.
- To include PumpSwap in `pump-creator`, explicitly set includePumpSwap to true. Pin ammDataHash to the raw WSOL vault data hash, dataHash to the hash of empty bytes for the system vault, and grossLamports to the combined payout. A positive PumpSwap balance is required.
- `dbc-surplus` is a one-time payout after migration, subject to server availability. Pin dataHash to the virtual pool and configDataHash to its config. Verify the creator share and pin it as grossLamports.
- For these three WSOL paths set maxDepositLamports (at most 10000000) to cover one temporary account. An existing WSOL account blocks the route. Preview shows the temporary amount returned in the same transaction. No token sales.
- For `raydium-creator` or `dbc-creator` (classic SPL only, no transfer hooks), pin the pool as account. Omit grossLamports, minNetLamports and maxServiceLamports. Specify maxDepositLamports (at most 10000000) and an assets array in pool order. Each entry must include mint, integer decimals, minNetRaw and maxServiceRaw. Supply both raw token limits as unsigned decimal strings. At least one minimum must be positive. Existing wallet destination accounts are refused by default. For DBC only, allowExistingDestinations set to true permits repeat claims to existing classic SPL accounts. The transaction must preserve the opening balance in addition to delivering the new net amount. The wallet spends SOL on the network and on up to four token accounts including service destinations. Deposits are capped per grant separately from the daily network budget. Tokens have no guaranteed SOL value. Value them independently before granting permission.

## SDK integration

```js
import { recoverOne, runRetired } from 'solsaver-sdk/operator';
const settings = { policy, signer, withIdleWallet, rpc, integrationKey, stateDir, signal };
const preview = await recoverOne({...settings, policy:{...policy, execute:false}});
```

For an individually approved grant call runRetired(settings) from a supervised bot. It waits one hour between active-wallet skips and ends after one action or hold. An expired grant cannot sign. Use the existing autoRecover from this same checkout for recurring bulk cleanup. Both use one journal, lock and UTC network budget. Keep the limits consistent and never run an older SDK against this directory.

On held, timeout or disconnect, stop trading and rerun preview with the same journal to reconcile first. A previous submission may settle even in preview. Settlement checks the finalized transaction bytes, signature, exact balance changes, fee and matching SOLSAVER receipt. No automatic resend. A missing receipt, permanently failed transaction or abandoned reservation may require operator investigation. Never delete state to force another attempt. After a crash remove only a stale lock after verifying the worker stopped. Retired-account grants are consumed permanently for that account in this journal. No unattended reuse of a recreated address.
