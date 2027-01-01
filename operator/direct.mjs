// Claims outside token-account rent for a wallet whose key is on this computer: deactivated stake,
// and, when the caller names them, every other find this package can rebuild: creator fees, excess
// SOL, empty app accounts and more (finds.mjs), leftover program-deploy buffers, deposits in Save
// (formerly Solend, see save.mjs) and Kamino (kamino.mjs), and tokens left on Serum and OpenBook v1
// (order-books.mjs). The server proposes each transaction; this file rebuilds it from the chain on
// the caller's own RPC, checks every byte, the recipient and the rate, simulates it and only then
// signs. One account per transaction. Nothing is signed when a check fails.
import { Transaction } from '@solana/web3.js';
import bs58 from 'bs58';
import { action, verify, hash, need, natural, address } from './verify.mjs';
import { saveKeys, saveAction } from './save.mjs';
import { kaminoKeys, kaminoAction } from './kamino.mjs';
import { orderBookKeys, orderBookAction } from './order-books.mjs';
import { CONFIRMED, FIND_KINDS, LIVE_KINDS, rebuild } from './finds.mjs';
import { scanHandles } from '../routes.js';
import { validRpc } from '../bulk.js';

const MAINNET = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
/** The highest service rate each kind may carry, whatever the server proposes. */
export const DIRECT_KINDS = Object.freeze({
  'stake-withdraw': 300,
  'buffer-close': 2000,
  'save-withdraw': 300,
  'kamino-withdraw': 300,
  'openorders-settle': 1000,
  ...FIND_KINDS,
});
export { ROUTINE_KINDS } from './finds.mjs';
/** Claims that pay out in their own tokens: what to read, how to rebuild them, and the plain reason
 * when the app itself refuses. A new one is a line here and its own file. */
const DEPOSITS = {
  'save-withdraw': {
    accounts: (claim) =>
      claim.receipt ? [claim.account] : [claim.account, claim.reserve],
    keys: saveKeys,
    action: saveAction,
    refused: 'SAVE_UNAVAILABLE',
    row: (claim) => ({ reserve: claim.reserve }),
  },
  'kamino-withdraw': {
    accounts: (claim) => [claim.account, claim.reserve],
    keys: kaminoKeys,
    action: kaminoAction,
    refused: 'DEPOSIT_UNAVAILABLE',
    row: (claim) => ({ reserve: claim.reserve }),
  },
  'openorders-settle': {
    accounts: (claim) => [claim.account],
    keys: orderBookKeys,
    action: orderBookAction,
    refused: 'DEPOSIT_UNAVAILABLE',
    row: () => ({}),
  },
};
/** A buffer touched more recently can belong to a deploy that is still running: left alone. */
export const BUFFER_IDLE_SECONDS = 7 * 86400;
/** Refusals that mean the proposed transaction was wrong: never retried, the run stops. */
export const SECURITY_CODES = Object.freeze([
  'VERIFICATION_FAILED',
  'MESSAGE_CHANGED',
  'SIMULATION_MISMATCH',
  'SIGNATURE_MISMATCH',
  'NET_LIMIT',
  'NETWORK_LIMIT',
  'FEE_LIMIT',
  'RECEIPT_MISMATCH',
]);
/** Whether every account ends as the rebuilt claim says. A failed check is a plain no. */
function ended(own, after) {
  try {
    return own.ends(after) === true;
  } catch {
    return false;
  }
}
const isId = (s) => typeof s === 'string' && /^[a-f0-9]{48}$/.test(s);

function http(base, fetcher, signal) {
  return async (path, data) => {
    const r = await fetcher(base + path, {
      method: data ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json' },
      body: data ? JSON.stringify(data) : undefined,
      redirect: 'error',
      signal: AbortSignal.any([
        AbortSignal.timeout(20000),
        ...(signal ? [signal] : []),
      ]),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok)
      // An RPC error is an object; a rate limit (429) from the caller's RPC says so plainly.
      throw Object.assign(
        Error(
          typeof body?.error === 'string'
            ? body.error
            : r.status === 429
              ? 'RPC_RATE_LIMITED'
              : 'HTTP ' + r.status,
        ),
        {
          status: r.status,
        },
      );
    return body;
  };
}
function chain(url, fetcher, signal) {
  need(validRpc(url), 'INVALID_RPC');
  return async (method, params = []) => {
    const r = await http(
      url,
      fetcher,
      signal,
    )('', {
      jsonrpc: '2.0',
      id: 1,
      method,
      params,
    });
    need(!r.error && 'result' in r, 'RPC_FAILED');
    return r.result;
  };
}

/**
 * @param {{
 *   report: any, signer: any, rpc: string, serviceWallet: string, maxFeeBps: number,
 *   kinds?: string[], accounts?: string[], site?: string, signal?: AbortSignal, fetcher?: typeof fetch,
 *   wait?: (ms: number) => Promise<void>, onStep?: (row: any) => void
 * }} options
 */
export async function claimDirect({
  report,
  signer,
  rpc: rpcUrl,
  serviceWallet,
  maxFeeBps,
  kinds = ['stake-withdraw'],
  // Only these accounts, when given. Everything else the report lists is left alone.
  accounts,
  site = 'https://solsaver.site',
  signal,
  fetcher = fetch,
  wait = (ms) => new Promise((r) => setTimeout(r, ms)),
  onStep = () => {},
}) {
  const scan = scanHandles.get(report);
  need(isId(scan), 'SCAN_REQUIRED');
  const wallet = address(report.wallet).toBase58();
  need(signer?.address === wallet, 'WRONG_KEYPAIR');
  need(
    address(serviceWallet).toBase58() === serviceWallet &&
      serviceWallet !== wallet,
    'VERIFICATION_FAILED',
  );
  need(natural(maxFeeBps) && maxFeeBps <= 10000, 'FEE_LIMIT');
  const api = http(
      site.replace(/\/$/, '') + '/api/scans/' + scan,
      fetcher,
      signal,
    ),
    rpc = chain(rpcUrl, fetcher, signal);
  need((await rpc('getGenesisHash')) === MAINNET, 'WRONG_CHAIN');
  const rows = [];
  const queue = [
    ...(report.claims ?? []),
    ...(report.deposits ?? report.saveDeposits ?? []),
  ];
  for (const claim of queue) {
    if (
      !kinds.includes(claim.kind) ||
      !Object.hasOwn(DIRECT_KINDS, claim.kind) ||
      (accounts && !accounts.includes(claim.account))
    )
      continue;
    signal?.throwIfAborted();
    let row;
    try {
      row = await (
        Object.hasOwn(DEPOSITS, claim.kind)
          ? deposit
          : Object.hasOwn(FIND_KINDS, claim.kind)
            ? find
            : one
      )(claim);
    } catch (error) {
      const code = /** @type {Error} */ (error).message;
      if (SECURITY_CODES.includes(code)) throw error;
      row = {
        kind: claim.kind,
        account: claim.account,
        ...DEPOSITS[claim.kind]?.row(claim),
        state: 'skipped',
        reason: code,
      };
    }
    rows.push(row);
    // A consumer's reporting failure cannot turn a submitted transaction into a skip.
    try {
      await onStep({ ...row });
    } catch (cause) {
      throw Object.assign(Error('STEP_REPORT_FAILED', { cause }), { rows });
    }
    if (row.state === 'pending') break;
    // The order-book account is empty now. Its SOL follows when the caller also named that kind; a
    // cancelled order can keep its slot for a while, so those wait for the next scan.
    if (
      claim.kind === 'openorders-settle' &&
      row.state === 'settled' &&
      !claim.openOrders
    )
      queue.push({
        kind: 'openorders-close',
        account: claim.account,
        lamports: claim.lamports,
        source: claim.source,
      });
  }
  return rows;

  async function one({ kind, account }) {
    const cap = Math.min(maxFeeBps, DIRECT_KINDS[kind]);
    const plan = await api('/plans', {
      kind,
      accounts: [account],
      advanceApproved: false,
    });
    need(
      isId(plan.id) &&
        natural(plan.expiresAt) &&
        plan.transactionVersion !== 1 &&
        typeof plan.transaction === 'string' &&
        plan.transaction.length <= 1644,
      'VERIFICATION_FAILED',
    );
    need(natural(plan.serviceFeeBps) && plan.serviceFeeBps <= cap, 'FEE_LIMIT');
    const keys = [wallet, serviceWallet, account];
    const { context, value: before } = await rpc('getMultipleAccounts', [
      keys,
      { encoding: 'base64', commitment: 'confirmed' },
    ]);
    need(natural(context?.slot) && before?.length === 3, 'RPC_FAILED');
    need(
      before.every((v) => v && !v.executable && natural(v.lamports)),
      'ACCOUNT_CHANGED',
    );
    const info = before[2],
      data = Buffer.from(info.data[0], 'base64');
    // Stake this path leaves to the site: another stake authority or a lockup on record.
    // These are ordinary cases, not a wrong proposal, so the account is skipped.
    need(
      info.owner !== 'Stake11111111111111111111111111111111111111' ||
        data.length !== 200 ||
        (data.subarray(12, 44).equals(address(wallet).toBuffer()) &&
          data.readBigInt64LE(76) === 0n &&
          data.readBigUInt64LE(84) === 0n),
      'REVIEW_ON_SITE',
    );
    if (kind === 'buffer-close') {
      // On the caller's own RPC: closing the buffer of a running deploy would break that deploy.
      const recent = await rpc('getSignaturesForAddress', [
        account,
        { limit: 1, commitment: 'confirmed' },
      ]);
      need(Array.isArray(recent), 'RPC_FAILED');
      // No history on this RPC means its age is unknown, which is not the same as old.
      need(natural(recent[0]?.blockTime), 'BUFFER_AGE_UNKNOWN');
      need(
        recent[0].blockTime <= Date.now() / 1000 - BUFFER_IDLE_SECONDS,
        'RECENT_BUFFER',
      );
    }
    const { epoch } = await rpc('getEpochInfo', [{ commitment: 'confirmed' }]);
    need(natural(epoch), 'RPC_FAILED');
    const p = {
      kind,
      wallet,
      serviceWallet,
      account,
      dataHash: hash(data),
      grossLamports: info.lamports,
      feeBps: plan.serviceFeeBps,
      minNetLamports: 1,
      maxServiceLamports: Number(
        (BigInt(info.lamports) * BigInt(plan.serviceFeeBps)) / 10000n,
      ),
      maxNetworkLamportsPerRun: 100000,
    };
    // Rebuilt from the account as this RPC sees it: the server's proposal must match it exactly.
    const ix = action(p, info, epoch, context.slot);
    const message = Transaction.from(Buffer.from(plan.transaction, 'base64'))
      .serializeMessage()
      .toString('base64');
    const fee = (
      await rpc('getFeeForMessage', [message, { commitment: 'confirmed' }])
    ).value;
    const { tx, net, service } = verify(p, plan, ix, fee);
    // Other payments can reach either wallet between the two reads, so a mismatch is read again.
    let matches = false;
    for (let n = 0; n < 3 && !matches; n++) {
      if (n) await wait(1000);
      const { value: now } = await rpc('getMultipleAccounts', [
        keys,
        { encoding: 'base64', commitment: 'confirmed' },
      ]);
      const { value: sim } = await rpc('simulateTransaction', [
        plan.transaction,
        {
          encoding: 'base64',
          sigVerify: false,
          commitment: 'confirmed',
          minContextSlot: context.slot,
          accounts: { encoding: 'base64', addresses: keys },
        },
      ]);
      matches =
        natural(now?.[0]?.lamports) &&
        natural(now?.[1]?.lamports) &&
        sim?.err === null &&
        sim.accounts?.length === 3 &&
        sim.accounts[0]?.lamports === now[0].lamports + net &&
        sim.accounts[1]?.lamports === now[1].lamports + service &&
        (sim.accounts[2] === null || sim.accounts[2].lamports === 0);
    }
    need(matches, 'SIMULATION_MISMATCH');
    return send(plan, tx, { kind, account, networkLamports: fee }, () => ({
      netLamports: net,
      serviceLamports: service,
    }));
  }

  /**
   * Any other find: rebuilt from the caller's RPC before the server is asked, so a find this package
   * cannot rebuild is left to the site. Only the exact transaction that was rebuilt is signed.
   */
  async function find({ kind, account }) {
    const load = async (list) => {
      const r = await rpc('getMultipleAccounts', [
        list,
        { encoding: 'base64', commitment: 'confirmed' },
      ]);
      need(
        natural(r?.context?.slot) && r.value?.length === list.length,
        'RPC_FAILED',
      );
      return r;
    };
    // A balance can grow between this RPC's answer and the server's: then both are read again.
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await wait(1000);
      const own = await rebuild({
        kind,
        wallet,
        serviceWallet,
        account,
        load,
        rpc,
      }).catch((error) => {
        // Nothing was proposed yet, so this is a find in another state, not a wrong proposal.
        throw SECURITY_CODES.includes(error.message)
          ? Error('REVIEW_ON_SITE')
          : error;
      });
      const plan = await api('/plans', {
        kind,
        accounts: [account],
        advanceApproved: false,
        ...CONFIRMED[kind],
      });
      need(
        isId(plan.id) &&
          natural(plan.expiresAt) &&
          plan.transactionVersion !== 1 &&
          typeof plan.transaction === 'string' &&
          plan.transaction.length <= 1644,
        'VERIFICATION_FAILED',
      );
      need(
        natural(plan.serviceFeeBps) &&
          plan.serviceFeeBps <= Math.min(maxFeeBps, FIND_KINDS[kind]),
        'FEE_LIMIT',
      );
      if (plan.grossLamports !== own.p.grossLamports) continue;
      const message = Transaction.from(Buffer.from(plan.transaction, 'base64'))
        .serializeMessage()
        .toString('base64');
      const fee = (
        await rpc('getFeeForMessage', [message, { commitment: 'confirmed' }])
      ).value;
      const { tx, net, service } = verify(
        {
          ...own.p,
          feeBps: plan.serviceFeeBps,
          minNetLamports: 1,
          maxServiceLamports: Number(
            (BigInt(own.p.grossLamports) * BigInt(plan.serviceFeeBps)) / 10000n,
          ),
          maxNetworkLamportsPerRun: 100000,
        },
        plan,
        own.ix,
        fee,
      );
      let refused = false,
        matches = false;
      for (let n = 0; n < 3 && !matches; n++) {
        if (n) await wait(1000);
        const { value: now } = await load(own.keys);
        const { value: sim } = await rpc('simulateTransaction', [
          plan.transaction,
          {
            encoding: 'base64',
            sigVerify: false,
            commitment: 'confirmed',
            minContextSlot: own.slot,
            accounts: { encoding: 'base64', addresses: own.keys },
          },
        ]);
        refused = !sim || sim.err !== null;
        matches =
          !refused &&
          natural(now[0]?.lamports) &&
          natural(now[1]?.lamports) &&
          sim.accounts?.length === own.keys.length &&
          sim.accounts[0]?.lamports === now[0].lamports + net &&
          sim.accounts[1]?.lamports === now[1].lamports + service &&
          ended(own, sim.accounts);
      }
      // The app's own program said no, for example because it is paused. Nothing is signed.
      need(!refused, 'CLAIM_REFUSED');
      if (!matches && LIVE_KINDS.includes(kind)) continue;
      need(matches, 'SIMULATION_MISMATCH');
      return send(plan, tx, { kind, account, networkLamports: fee }, () => ({
        netLamports: net,
        serviceLamports: service,
      }));
    }
    throw Error('AMOUNT_CHANGED');
  }

  /** One deposit: rebuilt and simulated on the caller's RPC, paid out in its own tokens. */
  async function deposit(claim) {
    const { kind, account } = claim,
      app = DEPOSITS[kind];
    const load = async (list, extra = {}) => {
      const r = await rpc('getMultipleAccounts', [
        list,
        { encoding: 'base64', commitment: 'confirmed', ...extra },
      ]);
      need(
        natural(r?.context?.slot) && r.value?.length === list.length,
        'RPC_FAILED',
      );
      return r;
    };
    const plan = await api('/plans', {
      kind,
      accounts: app.accounts(claim),
      advanceApproved: false,
    });
    need(
      isId(plan.id) &&
        natural(plan.expiresAt) &&
        plan.transactionVersion !== 1 &&
        typeof plan.transaction === 'string' &&
        plan.transaction.length <= 1644,
      'VERIFICATION_FAILED',
    );
    need(
      natural(plan.serviceFeeBps) &&
        plan.serviceFeeBps <= Math.min(maxFeeBps, DIRECT_KINDS[kind]),
      'FEE_LIMIT',
    );
    const p = {
      wallet,
      serviceWallet,
      claim,
      feeBps: plan.serviceFeeBps,
      maxNetworkLamports: 100000,
    };
    const keys = await app.keys(p, async (list) => (await load(list)).value);
    const { context, value: before } = await load(keys.list);
    const rent = await rpc('getMinimumBalanceForRentExemption', [
      165,
      { commitment: 'confirmed' },
    ]);
    const message = Transaction.from(Buffer.from(plan.transaction, 'base64'))
      .serializeMessage()
      .toString('base64');
    const fee = (
      await rpc('getFeeForMessage', [message, { commitment: 'confirmed' }])
    ).value;
    const action = app.action(p, plan, keys, before, rent, fee);
    // Other customers of the app and payments to either wallet move balances between the reads.
    let failed = false,
      matches = false;
    for (let n = 0; n < 5 && !matches; n++) {
      if (n) await wait(1000);
      const { value: now } = await load(keys.list);
      const { value: sim } = await rpc('simulateTransaction', [
        plan.transaction,
        {
          encoding: 'base64',
          sigVerify: false,
          commitment: 'confirmed',
          minContextSlot: context.slot,
          accounts: { encoding: 'base64', addresses: keys.list },
        },
      ]);
      failed = !sim || sim.err !== null;
      matches =
        !failed &&
        sim.accounts?.length === keys.list.length &&
        action.matches(now, sim.accounts);
    }
    // The app itself refused, such as Save when its limit per hour is reached. Nothing is signed.
    need(!failed, app.refused);
    need(matches, 'SIMULATION_MISMATCH');
    return send(
      plan,
      action.tx,
      {
        kind,
        account,
        ...app.row(claim),
        networkLamports: fee,
        ...action.result,
      },
      () => ({}),
    );
  }

  /** Signs a checked transaction, submits it and waits for finality. */
  async function send(plan, tx, base, settled) {
    need(Date.now() < plan.expiresAt, 'PLAN_EXPIRED');
    const bytes = tx.serializeMessage();
    const [dict] = await signer.signTransactions([
      {
        messageBytes: new Uint8Array(bytes),
        signatures: { [wallet]: null },
      },
    ]);
    tx.addSignature(address(wallet), Buffer.from(dict[wallet]));
    need(
      tx.verifySignatures() && tx.serializeMessage().equals(bytes),
      'SIGNATURE_MISMATCH',
    );
    const signature = bs58.encode(tx.signature);
    base = { ...base, signature };
    const mismatch = () =>
      Object.assign(Error('RECEIPT_MISMATCH'), { signature });
    // From here the signed transaction may be on its way. Whatever goes wrong, the row carries its
    // signature and never claims that nothing happened.
    let status;
    try {
      status = await api('/plans/' + plan.id + '/submit', {
        transaction: tx.serialize().toString('base64'),
      });
      if (status.signature !== signature) throw mismatch();
      for (
        let n = 0;
        !(status.status === 'finalized' && status.settlement) &&
        !['failed', 'rejected'].includes(status.status) &&
        n < 60;
        n++
      ) {
        await wait(2000);
        status = await api('/plans/' + plan.id + '/status');
        if (status?.signature !== signature) throw mismatch();
      }
    } catch (error) {
      if (/** @type {Error} */ (error).message === 'RECEIPT_MISMATCH')
        throw error;
      return {
        ...base,
        state: 'pending',
        reason: /** @type {Error} */ (error).message,
      };
    }
    if (['failed', 'rejected'].includes(status.status))
      return {
        ...base,
        state: 'failed',
        reason: status.error || status.status,
      };
    if (status.status !== 'finalized' || !status.settlement)
      return { ...base, state: 'pending' };
    if (status.settlement.matched !== true) throw mismatch();
    // Finality from the caller's own RPC, which can be a little behind the server's.
    for (let n = 0; n < 15; n++) {
      if (n) await wait(2000);
      const own = await rpc('getSignatureStatuses', [
        [signature],
        { searchTransactionHistory: true },
      ]).then(
        (v) => v?.value?.[0],
        () => null,
      );
      if (own?.err) throw mismatch();
      if (own?.confirmationStatus === 'finalized')
        return {
          ...base,
          state: 'settled',
          ...settled(),
        };
    }
    return { ...base, state: 'pending' };
  }
}
