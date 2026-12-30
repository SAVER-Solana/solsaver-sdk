import {
  pumpAction,
  payoutAction,
  payoutKeys,
  rayAction,
  poolState,
  checkTokenReceipt,
  raw,
} from './creator.mjs';
import { mkdir, lstat, open, readFile, unlink } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { Transaction } from '@solana/web3.js';
import bs58 from 'bs58';
import { scanFull, expectedModules } from '../index.js';
import { scanHandles } from '../routes.js';
import { validRpc } from '../bulk.js';
import { save } from '../auto.js';
import {
  action,
  verify,
  natural,
  need,
  address,
  sources,
  DCA,
  dcaState,
  dcaAction,
  hash,
  claimLamports,
  MARINADE,
} from './verify.mjs';
const day = () => new Date().toISOString().slice(0, 10);
const id = (s) => typeof s === 'string' && /^[a-f0-9]{48}$/.test(s);
const site = 'https://solsaver.site/api/scans/';
async function json(url, data, signal) {
  const r = await fetch(url, {
    method: data ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(data),
    redirect: 'error',
    signal: AbortSignal.any([
      AbortSignal.timeout(15000),
      ...(signal ? [signal] : []),
    ]),
  });
  need(r.ok, 'REQUEST_FAILED_' + r.status);
  return r.json();
}
function client(url, signal) {
  need(validRpc(url), 'INVALID_RPC');
  return async (method, params = []) => {
    const r = await json(
      url,
      { jsonrpc: '2.0', id: 1, method, params },
      signal,
    );
    need(!r.error && r.id === 1 && 'result' in r, 'RPC_FAILED');
    return r.result;
  };
}
async function chain(rpc) {
  need(
    (await rpc('getGenesisHash')) ===
      '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
    'WRONG_CHAIN',
  );
}
export async function fingerprint(account, rpcUrl, signal) {
  address(account);
  const rpc = client(rpcUrl, signal);
  await chain(rpc);
  const { value: v } = await rpc('getAccountInfo', [
    account,
    { commitment: 'finalized', encoding: 'base64' },
  ]);
  need(v && !v.executable && natural(v.lamports) && v.data[1] === 'base64');
  if (v.owner === DCA) {
    const state = dcaState(account, v);
    const keys = [String(state.user), DCA, account, ...state.keys];
    const { value: rows } = await rpc('getMultipleAccounts', [
      keys,
      { commitment: 'finalized', encoding: 'base64' },
    ]);
    const grossLamports = rows.slice(2, 5).reduce((n, r) => n + r.lamports, 0);
    const result = {
      account,
      owner: v.owner,
      grossLamports,
      dataHash: state.dataHash,
    };
    const ix = dcaAction({ ...result, wallet: keys[0] }, keys, rows);
    return { ...result, closed: ix.closed };
  }
  const data = Buffer.from(v.data[0], 'base64');
  return {
    account,
    owner: v.owner,
    // A Marinade ticket pays its unstaked SOL plus its own balance.
    grossLamports: claimLamports(
      v.owner === MARINADE ? 'marinade-claim' : '',
      v.lamports,
      data,
    ),
    dataHash: hash(data),
  };
}
export function capabilities() {
  return expectedModules.map((name) => ({
    name,
    mode: name.startsWith('tokens-current-')
      ? 'bulk'
      : (Object.entries(sources).find(([, v]) =>
          [v].flat().includes(name),
        )?.[0] ?? 'manual-or-inventory'),
  }));
}
function validate(p) {
  need(
    Object.hasOwn(sources, p.kind) &&
      typeof p.execute === 'boolean' &&
      ([
        'pump-creator',
        'raydium-creator',
        'dbc-creator',
        'launch-sol',
        'dbc-surplus',
      ].includes(p.kind)
        ? p.authorizeCreatorFees === true
        : p.retired === true),
    'EXPLICIT_GRANT_REQUIRED',
  );
  for (const s of [p.wallet, p.serviceWallet, p.account]) address(s);
  need(
    new Set([p.wallet, p.serviceWallet, p.account]).size === 3 &&
      /^[a-f0-9]{64}$/.test(p.dataHash),
  );
  need(
    natural(p.feeBps) &&
      p.feeBps <=
        ({
          'pump-volume-close': 1000,
          'wsol-unwrap': 0,
          'stake-withdraw': 300,
          'vote-withdraw': 1000,
          'marinade-claim': 300,
        }[p.kind] ?? 2000),
  );
  need(
    [
      ...(['raydium-creator', 'dbc-creator'].includes(p.kind)
        ? []
        : [p.minNetLamports, p.grossLamports]),
      p.maxNetworkLamportsPerRun,
      p.maxNetworkLamportsPerDay,
      p.expiresAt,
    ].every((n) => natural(n) && n > 0) &&
      (['raydium-creator', 'dbc-creator'].includes(p.kind)
        ? natural(p.maxDepositLamports) &&
          p.maxDepositLamports <= 10000000 &&
          Array.isArray(p.assets) &&
          p.assets.length === 2 &&
          p.assets.every(
            (a) =>
              address(a.mint) &&
              natural(a.decimals) &&
              raw(a.maxServiceRaw) >= 0n,
          ) &&
          p.assets.map((a) => raw(a.minNetRaw)).some((x) => x > 0n)
        : natural(p.maxServiceLamports)) &&
      p.maxNetworkLamportsPerRun <= 100000 &&
      p.maxNetworkLamportsPerRun <= p.maxNetworkLamportsPerDay,
    'INVALID_LIMITS',
  );
}
async function reconcile(item, rpc, signal) {
  need(
    id(item.scan) && id(item.plan) && bs58.decode(item.signature).length === 64,
  );
  const r = await rpc('getTransaction', [
    item.signature,
    {
      encoding: 'base64',
      commitment: 'finalized',
      maxSupportedTransactionVersion: 0,
    },
  ]);
  if (!r) return { state: 'held' };
  const bytes = Buffer.from(r.transaction[0], 'base64'),
    tx = Transaction.from(bytes),
    m = r.meta;
  need(
    hash(bytes) === item.wireHash &&
      bs58.encode(tx.signature) === item.signature &&
      tx.verifySignatures() &&
      m?.err === null &&
      m.fee === item.fee,
    'FINALITY_MISMATCH',
  );
  const keys = tx.compileMessage().accountKeys.map(String);
  const delta = (k) => {
    const i = keys.indexOf(k);
    need(i >= 0 && natural(m.preBalances[i]) && natural(m.postBalances[i]));
    return m.postBalances[i] - m.preBalances[i];
  };
  need(
    delta(item.wallet) === item.net &&
      (item.debits
        ? item.debits.length >= 1 &&
          item.debits.length <= 2 &&
          new Set(item.debits.map((r) => r.account)).size ===
            item.debits.length &&
          item.debits.reduce((n, r) => n + r.amount, 0) === item.gross &&
          item.debits.every(
            (r) =>
              natural(r.amount) &&
              r.amount > 0 &&
              delta(r.account) === -r.amount &&
              m.postBalances[keys.indexOf(r.account)] === r.remaining,
          ) &&
          delta(item.temp) === 0 &&
          m.postBalances[keys.indexOf(item.temp)] === 0 &&
          (item.kind !== 'dbc-surplus' || delta(item.account) === 0)
        : item.kind === 'jupiter-dca-close'
          ? item.closed?.length === 3 &&
            item.closed[0].address === item.account &&
            new Set(item.closed.map((r) => r.address)).size === 3 &&
            item.closed.reduce((n, r) => n + r.lamports, 0) === item.gross &&
            item.closed.every(
              (r) =>
                natural(r.lamports) &&
                delta(r.address) === -r.lamports &&
                m.postBalances[keys.indexOf(r.address)] === 0,
            )
          : item.outputs
            ? delta(item.account) === 0
            : delta(item.account) === -item.gross &&
              (item.kind === 'pump-creator'
                ? m.postBalances[keys.indexOf(item.account)] === item.rent
                : m.postBalances[keys.indexOf(item.account)] === 0)) &&
      (!item.service || delta(item.recipient) === item.service),
    'SETTLEMENT_MISMATCH',
  );
  if (item.outputs) checkTokenReceipt(item, keys, m);
  const status = await json(
    site + item.scan + '/plans/' + item.plan + '/status',
    undefined,
    signal,
  );
  if (!status.settlement) return { state: 'held' };
  need(
    status.signature === item.signature && status.settlement.matched === true,
    'RECEIPT_MISMATCH',
  );
  return {
    state: 'settled',
    kind: item.kind,
    ...(item.outputs
      ? { assets: item.outputs, solChangeLamports: item.net }
      : { netLamports: item.net }),
    networkLamports: item.fee,
    serviceLamports: item.service,
  };
}
export async function recoverOne({
  policy,
  signer,
  withIdleWallet,
  rpc: rpcUrl,
  integrationKey,
  stateDir,
  signal,
}) {
  const p = Object.freeze({ execute: false, ...structuredClone(policy) });
  validate(p);
  need(
    isAbsolute(stateDir) && typeof withIdleWallet === 'function',
    'CONFIG_REQUIRED',
  );
  const rpc = client(rpcUrl, signal);
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const stat = await lstat(stateDir);
  need(
    stat.isDirectory() && !(stat.mode & 0o077),
    'PRIVATE_DIRECTORY_REQUIRED',
  );
  const file = join(stateDir, p.wallet + '.json'),
    lock = file + '.lock',
    f = await open(lock, 'wx', 0o600);
  try {
    const s = await readFile(file, 'utf8').then(JSON.parse, (e) => {
      if (e.code !== 'ENOENT') throw e;
      return {
        version: 1,
        wallet: p.wallet,
        day: day(),
        reserved: '0',
        ticket: null,
      };
    });
    need(
      s.version === 1 &&
        s.wallet === p.wallet &&
        s.ticket === null &&
        typeof s.day === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(s.day) &&
        s.day <= day() &&
        typeof s.reserved === 'string' &&
        /^\d+$/.test(s.reserved),
      'CHECK_BULK_JOURNAL',
    );
    await chain(rpc);
    const settle = async () => {
      const result = await reconcile(s.directPending, rpc, signal);
      if (result.state === 'settled') {
        s.directPending = null;
        await save(stateDir, file, s);
      }
      return result;
    };
    if (s.directPending != null) {
      need(
        s.directPending.wallet === p.wallet &&
          s.directPending.recipient === p.serviceWallet,
        'CHECK_PENDING',
      );
      return await settle();
    }
    if (s.day !== day()) {
      s.day = day();
      s.reserved = '0';
    }
    const swap = p.kind === 'pump-creator' && p.includePumpSwap === true;
    const payout = swap || p.kind === 'launch-sol' || p.kind === 'dbc-surplus';
    const dca = p.kind === 'jupiter-dca-close';
    const ray = ['raydium-creator', 'dbc-creator'].includes(p.kind),
      pump = p.kind === 'pump-creator';
    const grant = hash(
      Buffer.from(
        ray || pump || payout
          ? p.account + ':' + p.kind + ':' + String(p.expiresAt)
          : p.account,
      ),
    );
    s.consumed ??= [];
    need(
      Array.isArray(s.consumed) && !s.consumed.includes(grant),
      'GRANT_SPENT',
    );
    let ended = false,
      running,
      done = false;
    const check = () => {
      signal?.throwIfAborted();
      need(
        !ended &&
          s.day === day() &&
          Date.now() < p.expiresAt &&
          (!p.execute || signer?.address === p.wallet),
        'AUTHORIZATION_CHANGED',
      );
    };
    async function cycle(allowed) {
      check();
      need(
        Array.isArray(allowed) &&
          allowed.some((x) => x.account === p.account && x.kind === p.kind),
        'NOT_RETIRED',
      );
      need(
        typeof integrationKey === 'string' &&
          /^ss_[0-9a-f]{64}$/.test(integrationKey),
        'KEY_REQUIRED',
      );
      const report = await scanFull(p.wallet, { integrationKey, signal });
      const scan = scanHandles.get(report),
        age = Date.now() - Date.parse(report.scannedAt);
      need(
        id(scan) &&
          report.wallet === p.wallet &&
          !report.reused &&
          age >= -60000 &&
          age < 300000 &&
          report.routes.complete &&
          report.routes.modules.every((m) => m.route !== 'unsupported'),
        'COVERAGE_REQUIRED',
      );
      need(
        report.modules.some(
          (m) =>
            [sources[p.kind]].flat().includes(m.name) &&
            m.findings.some(
              (r) =>
                r.account === p.account &&
                (p.kind !== 'dbc-creator' || r.claimable === true) &&
                (p.kind !== 'launch-sol' ||
                  (r.claimable === true &&
                    r.mint ===
                      'So11111111111111111111111111111111111111112')) &&
                (p.kind !== 'dbc-surplus' || r.surplusClaimable === true) &&
                (!swap || r.ammVaultLamports > 0) &&
                (p.kind === 'marinade-claim'
                  ? r.claimable === true
                  : [
                        'openorders-close',
                        'marginfi-close',
                        'mango-close',
                        'pump-volume-close',
                      ].includes(p.kind)
                    ? r.closable === true
                    : [
                          'jito-claim-close',
                          'kamino-farm-close',
                          'jupiter-dca-close',
                        ].includes(p.kind)
                      ? r.rentOnlyCandidate === true && r.pilotReview === true
                      : true),
            ),
        ) &&
          (p.kind !== 'nonce' ||
            report.history.nonces.some((n) => n.account === p.account)),
        'NO_MATCH',
      );
      check();
      const base = site + scan + '/plans';
      const plan = await json(
        base,
        {
          kind: p.kind,
          accounts: [p.account],
          nonceAcknowledged:
            p.kind === 'nonce' && p.noPendingNonceTransactions === true,
          ...(p.kind === 'vote-withdraw'
            ? { voteAcknowledged: p.retired === true }
            : {}),
          advanceApproved: false,
        },
        signal,
      );
      need(
        id(plan.id) &&
          natural(plan.expiresAt) &&
          plan.expiresAt > Date.now() &&
          typeof plan.transaction === 'string' &&
          plan.transaction.length <= 1644,
      );
      const keys = [p.wallet, p.serviceWallet, p.account];
      if (payout) {
        const source =
          p.kind === 'dbc-surplus'
            ? (
                await rpc('getAccountInfo', [
                  p.account,
                  { encoding: 'base64', commitment: 'confirmed' },
                ])
              ).value
            : null;
        keys.push(...payoutKeys(p, source));
      }
      if (dca) {
        const first = await rpc('getAccountInfo', [
          p.account,
          { encoding: 'base64', commitment: 'confirmed' },
        ]);
        keys.push(...dcaState(p.account, first.value).keys);
      }
      if (ray) {
        const pool = (
          await rpc('getAccountInfo', [
            p.account,
            { encoding: 'base64', commitment: 'confirmed' },
          ])
        ).value;
        keys.push(...poolState(p, pool).keys);
      }
      const { context, value: before } = await rpc('getMultipleAccounts', [
        keys,
        { encoding: 'base64', commitment: 'confirmed' },
      ]);
      need(
        natural(context.slot) &&
          before.length === keys.length &&
          before.every(
            (v, i) =>
              (payout &&
                v === null &&
                (i === keys.length - 1 || (swap && i === 2))) ||
              (ray && [5, 6, 9, 10].includes(i) && v === null) ||
              (v && !v.executable && natural(v.lamports)),
          ),
      );
      const epoch = [
        'stake-withdraw',
        'vote-withdraw',
        'jito-claim-close',
        'marinade-claim',
      ].includes(p.kind)
        ? (await rpc('getEpochInfo', [{ commitment: 'confirmed' }])).epoch
        : 0;
      need(natural(epoch));
      const rent =
        ray || pump || payout
          ? await rpc('getMinimumBalanceForRentExemption', [
              ray || payout ? 165 : 0,
              { commitment: 'confirmed' },
            ])
          : 0;
      const readFarm = async (source) => {
        if (p.kind !== 'kamino-farm-close') return;
        const data = Buffer.from(source.data[0], 'base64');
        need(data.length === 920 && hash(data) === p.dataHash);
        const farm = bs58.encode(data.subarray(16, 48));
        need(!keys.includes(farm));
        const row = await rpc('getAccountInfo', [
          farm,
          {
            encoding: 'base64',
            commitment: 'confirmed',
            minContextSlot: context.slot,
          },
        ]);
        return { ...row.value, address: farm };
      };
      const zeroRent = swap
        ? await rpc('getMinimumBalanceForRentExemption', [
            0,
            { commitment: 'confirmed' },
          ])
        : 0;
      const ix = payout
        ? payoutAction(p, keys, before, rent, zeroRent)
        : dca
          ? dcaAction(p, keys, before)
          : ray
            ? rayAction(p, plan, before, rent)
            : pump
              ? pumpAction(p, before[2], rent)
              : action(
                  p,
                  before[2],
                  epoch,
                  context.slot,
                  await readFarm(before[2]),
                );
      const fee = (
        await rpc('getFeeForMessage', [
          Transaction.from(Buffer.from(plan.transaction, 'base64'))
            .serializeMessage()
            .toString('base64'),
          { commitment: 'confirmed' },
        ])
      ).value;
      const { tx, net, service } = verify(p, plan, ix, fee);
      need(
        BigInt(s.reserved) + BigInt(fee) <= BigInt(p.maxNetworkLamportsPerDay),
        'DAILY_BUDGET',
      );
      const simulate = async (wire) => {
        const { value: v } = await rpc('simulateTransaction', [
          wire,
          {
            encoding: 'base64',
            sigVerify: false,
            commitment: 'confirmed',
            minContextSlot: context.slot,
            accounts: { encoding: 'base64', addresses: keys },
          },
        ]);
        need(
          v.err === null &&
            v.accounts?.length === keys.length &&
            v.accounts[0]?.lamports === before[0].lamports + net &&
            (!service ||
              v.accounts[1]?.lamports === before[1].lamports + service) &&
            (ray || payout
              ? v.accounts[1]?.lamports === before[1].lamports + service
              : pump
                ? v.accounts[2]?.lamports === rent &&
                  v.accounts[2]?.owner === before[2].owner &&
                  v.accounts[2]?.data?.[0] === ''
                : v.accounts[2] === null || v.accounts[2].lamports === 0),
          'SIMULATION_MISMATCH',
        );
        if (ray || dca || payout) ix.check(v.accounts);
        check();
        need(Date.now() < plan.expiresAt, 'STALE_PLAN');
      };
      await simulate(plan.transaction);
      if (!p.execute)
        return {
          state: 'preview',
          kind: p.kind,
          ...(ray
            ? {
                assets: ix.outputs,
                solChangeLamports: net,
                depositLamports: ix.deposits,
              }
            : {
                estimatedNetLamports: net,
                ...(payout ? { temporaryDepositLamports: rent } : {}),
              }),
          networkLamports: fee,
          serviceLamports: service,
        };
      const message = tx.serializeMessage();
      const [dict] = await signer.signTransactions([
        {
          messageBytes: new Uint8Array(message),
          signatures: { [p.wallet]: null },
        },
      ]);
      check();
      tx.addSignature(address(p.wallet), Buffer.from(dict[p.wallet]));
      const bytes = tx.serialize(),
        wire = bytes.toString('base64');
      // Keep valid signed bytes local until the pending record is durable.
      need(
        tx.verifySignatures() && tx.serializeMessage().equals(message),
        'SIGNATURE_MISMATCH',
      );
      await simulate(plan.transaction);
      if (dca || payout) {
        const refreshed = await rpc('getMultipleAccounts', [
          keys,
          {
            encoding: 'base64',
            commitment: 'confirmed',
            minContextSlot: context.slot,
          },
        ]);
        if (payout) {
          const again = payoutAction(p, keys, refreshed.value, rent, zeroRent);
          need(
            JSON.stringify(again.debits) === JSON.stringify(ix.debits),
            'SOURCE_CHANGED',
          );
        } else {
          const again = dcaAction(p, keys, refreshed.value);
          need(
            again.closed.every((r, i) => r.lamports === ix.closed[i].lamports),
            'SOURCE_CHANGED',
          );
        }
      } else {
        const fresh = (
          await rpc('getAccountInfo', [
            p.account,
            {
              encoding: 'base64',
              commitment: 'confirmed',
              minContextSlot: context.slot,
            },
          ])
        ).value;
        if (ray) poolState(p, fresh);
        else if (pump) pumpAction(p, fresh, rent);
        else action(p, fresh, epoch, context.slot, await readFarm(fresh));
      }
      check();
      s.reserved = String(BigInt(s.reserved) + BigInt(fee));
      s.consumed.push(grant);
      s.directPending = {
        scan,
        plan: plan.id,
        wallet: p.wallet,
        account: p.account,
        recipient: p.serviceWallet,
        signature: bs58.encode(tx.signature),
        wireHash: hash(bytes),
        kind: p.kind,
        net,
        fee,
        service,
        gross: p.grossLamports,
        ...(payout
          ? { debits: ix.debits, temp: ix.temp }
          : dca
            ? { closed: ix.closed }
            : ray
              ? { outputs: ix.outputs }
              : pump
                ? { rent }
                : {}),
      };
      await save(stateDir, file, s);
      check();
      need(Date.now() < plan.expiresAt, 'STALE_PLAN');
      const response = await json(
        base + '/' + plan.id + '/submit',
        { transaction: wire },
        signal,
      );
      need(response.signature === s.directPending.signature, 'CHECK_PENDING');
      for (let i = 0; i < 8; i++) {
        const row = await settle();
        if (row.state === 'settled') return row;
        await wait(2000, undefined, { signal });
      }
      return { state: 'held' };
    }
    try {
      await withIdleWallet((allowed) => {
        need(!ended && !running, 'DUPLICATE_LEASE');
        running = cycle(allowed).finally(() => {
          done = true;
        });
        return running;
      });
    } finally {
      ended = true;
      if (running && !done) {
        await running.catch(() => {});
        throw Error('LEASE_RELEASED_EARLY');
      }
    }
    return running ? await running : { state: 'active' };
  } finally {
    await f.close();
    await unlink(lock);
  }
}

// One exclusive pass at a time. Never rotate to a second source on ambiguous settlement.
export async function runRetired(
  options,
  { intervalMs = 3600000, report = console.log } = {},
) {
  need(
    Number.isSafeInteger(intervalMs) &&
      intervalMs >= 60000 &&
      intervalMs <= 2147483647,
    'INVALID_INTERVAL',
  );
  const snapshot = Object.freeze({
    ...options,
    policy: Object.freeze({ ...options.policy }),
  });
  while (!snapshot.signal?.aborted) {
    const row = await recoverOne(snapshot);
    await report(row);
    if (
      row.state !== 'active' ||
      snapshot.policy.execute !== true ||
      Date.now() >= snapshot.policy.expiresAt ||
      snapshot.signal?.aborted
    )
      return row;
    await wait(intervalMs, undefined, { signal: snapshot.signal });
  }
}

// Interactive fallback. The private URL must be delivered only to the wallet owner.
export async function ownerReview(wallet, { integrationKey, signal } = {}) {
  const report = await scanFull(wallet, { integrationKey, signal });
  need(
    report.wallet === wallet &&
      report.routes.complete &&
      !report.reused &&
      !report.routes.modules.some((m) => m.route === 'unsupported'),
    'COVERAGE_REQUIRED',
  );
  return {
    modules: report.routes.modules,
    open: () => report.createReviewLink({ signal }),
  };
}
