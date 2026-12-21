import {
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from '@solana/web3.js';
import { address, need, natural, hash } from './verify.mjs';
const pump = address('6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P');
const cp = address('CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C');
const auth = address('GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL');
const spl = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const ata = address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const sys = SystemProgram.programId;
const pda = (program, ...keys) =>
  PublicKey.findProgramAddressSync(
    keys.map((k) => (typeof k === 'string' ? Buffer.from(k) : k.toBuffer())),
    program,
  )[0];
const associated = (wallet, mint) => pda(ata, wallet, spl, mint);
function ix(programId, keys, writable, signers, data) {
  return new TransactionInstruction({
    programId,
    keys: keys.map((pubkey, i) => ({
      pubkey,
      isSigner: signers.includes(i),
      isWritable: writable.includes(i),
    })),
    data,
  });
}
const collect = Buffer.from('1416567bc61cdb84', 'hex');
function bytes(v, owner, size) {
  need(
    v?.owner === String(owner) &&
      v.executable === false &&
      natural(v.lamports) &&
      v.data[1] === 'base64',
    'BAD_CREATOR_SOURCE',
  );
  const b = Buffer.from(v.data[0], 'base64');
  need(b.length === size && b.toString('base64') === v.data[0]);
  return b;
}
const pk = (b, i) => new PublicKey(b.subarray(i, i + 32));
export function pumpAction(p, v, rent) {
  const wallet = address(p.wallet),
    vault = pda(pump, 'creator-vault', wallet);
  need(
    String(vault) === p.account &&
      hash(bytes(v, sys, 0)) === p.dataHash &&
      natural(rent) &&
      rent > 0 &&
      v.lamports - rent === p.grossLamports,
    'PUMP_VAULT_CHANGED',
  );
  return ix(
    pump,
    [wallet, vault, sys, pda(pump, '__event_authority'), pump],
    [0, 1],
    [],
    collect,
  );
}
function amount(v, mint, wallet) {
  const d = bytes(v, spl, 165);
  need(
    pk(d, 0).equals(mint) &&
      pk(d, 32).equals(wallet) &&
      d[108] === 1 &&
      d.readUInt32LE(72) === 0 &&
      d.readUInt32LE(129) === 0,
    'TOKEN_STATE_CHANGED',
  );
  return d.readBigUInt64LE(64);
}
function transfer(user, source, mint, target, n, decimals) {
  const d = Buffer.alloc(10);
  d[0] = 12;
  d.writeBigUInt64LE(n, 1);
  d[9] = decimals;
  return ix(spl, [source, mint, target, user], [0, 2], [3], d);
}
export function poolState(p, v) {
  const b = bytes(v, cp, 637),
    user = address(p.wallet),
    recipient = address(p.serviceWallet);
  need(
    hash(b) === p.dataHash &&
      b.subarray(0, 8).toString('hex') ===
        hash(Buffer.from('account:PoolState')).slice(0, 16) &&
      pk(b, 40).equals(user) &&
      b[390] === 1,
    'POOL_CHANGED',
  );
  const pair = [0, 1].map((i) => {
    const mint = pk(b, 168 + 32 * i),
      vault = pk(b, 72 + 32 * i),
      limit = p.assets[i];
    need(
      pk(b, 232 + 32 * i).equals(spl) &&
        limit.mint === String(mint) &&
        limit.decimals === b[331 + i],
      'MINT_MISMATCH',
    );
    return {
      mint,
      vault,
      account: associated(user, mint),
      service: associated(recipient, mint),
      limit,
    };
  });
  const keys = pair
    .flatMap((a) => [a.mint, a.vault, a.account, a.service])
    .map(String);
  need(new Set([...keys, p.wallet, p.serviceWallet, p.account]).size === 11);
  return { b, pair, keys };
}
export function rayAction(p, plan, states, rent) {
  const { b, pair, keys } = poolState(p, states[2]),
    user = address(p.wallet),
    recipient = address(p.serviceWallet),
    config = pk(b, 8);
  need(
    natural(rent) &&
      rent > 0 &&
      states.length === 11 &&
      plan.assets?.length === 2 &&
      plan.feeMode === 'claimed-tokens',
    'BAD_POOL_PLAN',
  );
  const instructions = [],
    extra = [],
    guards = [],
    outputs = [];
  let deposits = 2 * rent;
  const create = (who, a, m, idempotent) =>
    ix(
      ata,
      [user, a, who, m, sys, spl],
      [0, 1],
      [0],
      idempotent ? Buffer.from([1]) : Buffer.alloc(0),
    );
  for (const [i, a] of pair.entries()) {
    const { mint, vault, account, service, limit } = a,
      j = 3 + 4 * i;
    const md = bytes(states[j], spl, 82);
    need(
      md[44] === limit.decimals && md[45] === 1 && states[j + 2] === null,
      'RECEIVER_EXISTS',
    );
    const old = amount(states[j + 1], mint, auth),
      prior = states[j + 3] ? amount(states[j + 3], mint, recipient) : 0n;
    const entitlement = b.readBigUInt64LE(397 + i * 8),
      asset = plan.assets[i];
    const claimed = raw(asset.claimedRaw),
      cut = (claimed * BigInt(p.feeBps)) / 10000n,
      net = claimed - cut;
    need(
      claimed <= entitlement &&
        old >= claimed &&
        net >= raw(limit.minNetRaw) &&
        cut <= raw(limit.maxServiceRaw),
      'TOKEN_LIMIT',
    );
    need(
      asset.mint === String(mint) &&
        asset.program === String(spl) &&
        asset.decimals === limit.decimals &&
        asset.userAccount === String(account) &&
        asset.serviceAccount === String(service) &&
        asset.customerNetRaw === String(net) &&
        asset.serviceDebitRaw === String(cut) &&
        asset.serviceNetRaw === String(cut) &&
        asset.serviceTransferFeeRaw === '0',
      'ASSET_MISMATCH',
    );
    instructions.push(create(user, account, mint, false));
    if (cut) {
      if (!states[j + 3]) deposits += rent;
      extra.push(
        create(recipient, service, mint, true),
        transfer(user, account, mint, service, cut, limit.decimals),
      );
    }
    guards.push(transfer(user, account, mint, account, net, limit.decimals));
    outputs.push({
      mint: String(mint),
      vault: String(vault),
      account: String(account),
      service: String(service),
      netRaw: String(net),
      serviceRaw: String(cut),
      decimals: limit.decimals,
    });
    Object.assign(a, { old, prior, claimed, cut, net, entitlement });
  }
  need(
    outputs.some((a) => BigInt(a.netRaw) > 0n) &&
      deposits <= p.maxDepositLamports &&
      plan.accountDepositLamports === deposits &&
      plan.serviceDepositLamports === deposits - 2 * rent &&
      plan.customerSolChangeLamports === -deposits - plan.networkFeeLamports,
    'DEPOSIT_LIMIT',
  );
  instructions.push(
    ix(
      cp,
      [
        user,
        auth,
        address(p.account),
        config,
        ...pair.map((a) => a.vault),
        ...pair.map((a) => a.mint),
        ...pair.map((a) => a.account),
        spl,
        spl,
        ata,
        sys,
        pda(cp, 'creator_fee_share', user, config),
      ],
      [2, 4, 5, 8, 9],
      [0],
      collect,
    ),
    ...extra,
    ...guards,
  );
  return {
    instructions,
    outputs,
    deposits,
    keys,
    check(after) {
      const updated = bytes(after[2], cp, 637),
        expected = Buffer.from(b);
      need(after[2].lamports === states[2].lamports);
      updated.copy(expected, 381, 381, 389);
      for (const [i, a] of pair.entries()) {
        const j = 3 + 4 * i,
          inc = a.entitlement - a.claimed;
        expected.writeBigUInt64LE(0n, 397 + 8 * i);
        expected.writeBigUInt64LE(
          b.readBigUInt64LE(341 + 8 * i) + inc,
          341 + 8 * i,
        );
        need(
          bytes(after[j], spl, 82).equals(bytes(states[j], spl, 82)) &&
            amount(after[j + 1], a.mint, auth) === a.old - a.claimed &&
            amount(after[j + 2], a.mint, user) === a.net &&
            (!a.cut ||
              amount(after[j + 3], a.mint, recipient) === a.prior + a.cut),
          'TOKEN_SIMULATION',
        );
      }
      need(updated.equals(expected), 'POOL_MUTATED');
    },
  };
}
export function raw(n) {
  need(
    typeof n === 'string' &&
      /^(0|[1-9][0-9]{0,19})$/.test(n) &&
      BigInt(n) < 2n ** 64n,
    'INVALID_RAW_LIMIT',
  );
  return BigInt(n);
}
export function checkTokenReceipt(item, keys, meta) {
  for (const a of item.outputs) {
    const delta = (key, owner, created = false) => {
      const i = keys.indexOf(key);
      need(i >= 0);
      const read = (rows) => {
        const r = rows.find((x) => x.accountIndex === i);
        if (!r) return null;
        need(
          r.owner === owner &&
            r.mint === a.mint &&
            r.uiTokenAmount.decimals === a.decimals,
        );
        return raw(r.uiTokenAmount.amount);
      };
      const old = read(meta.preTokenBalances),
        next = read(meta.postTokenBalances);
      need(next !== null && (!created || old === null));
      return next - (old ?? 0n);
    };
    const cut = raw(a.serviceRaw),
      net = raw(a.netRaw);
    need(
      delta(a.account, item.wallet, true) === net &&
        (!cut || delta(a.service, item.recipient) === cut) &&
        delta(a.vault, String(auth)) === -(net + cut),
      'TOKEN_SETTLEMENT_MISMATCH',
    );
  }
}
