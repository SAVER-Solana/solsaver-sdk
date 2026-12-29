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
function tradingState(p, v) {
  const b = bytes(v, dbc, 424),
    wallet = address(p.wallet),
    pool = address(p.account);
  const mints = p.assets.map((a) => address(a.mint));
  const sorted = [...mints].sort((a, b) =>
    Buffer.compare(b.toBuffer(), a.toBuffer()),
  );
  need(
    hash(b) === p.dataHash &&
      b.subarray(0, 8).equals(tag('account:VirtualPool')) &&
      pk(b, 104).equals(wallet) &&
      pk(b, 136).equals(mints[0]) &&
      mints.length === 2 &&
      pda(dbc, 'pool', pk(b, 72), ...sorted).equals(pool),
    'BAD_DBC_POOL',
  );
  const pair = mints.map((mint, i) => {
    const vault = pda(dbc, 'token_vault', mint, pool);
    need(pk(b, 168 + i * 32).equals(vault), 'BAD_DBC_VAULT');
    return {
      mint,
      vault,
      account: associated(wallet, mint),
      service: associated(address(p.serviceWallet), mint),
      limit: p.assets[i],
    };
  });
  const keys = pair
    .flatMap((a) => [a.mint, a.vault, a.account, a.service])
    .map(String);
  need(new Set([...keys, p.wallet, p.serviceWallet, p.account]).size === 11);
  return { b, pair, keys };
}
export function poolState(p, v) {
  if (p.kind === 'dbc-creator') return tradingState(p, v);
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
  const trading = p.kind === 'dbc-creator',
    authority = trading ? pda(dbc, 'pool_authority') : auth;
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
  let deposits = 0,
    userDeposits = 0;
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
      md[44] === limit.decimals &&
        md[45] === 1 &&
        (states[j + 2] === null ||
          (trading && p.allowExistingDestinations === true)),
      'RECEIVER_EXISTS',
    );
    const existing = states[j + 2] !== null;
    const opening = existing ? amount(states[j + 2], mint, user) : 0n;
    if (!existing) {
      deposits += rent;
      userDeposits += rent;
    }
    const old = amount(states[j + 1], mint, authority),
      prior = states[j + 3] ? amount(states[j + 3], mint, recipient) : 0n;
    const entitlement = b.readBigUInt64LE((trading ? 352 : 397) + i * 8),
      asset = plan.assets[i];
    const claimed = raw(asset.claimedRaw),
      cut = (claimed * BigInt(p.feeBps)) / 10000n,
      net = claimed - cut;
    need(
      (trading ? claimed === entitlement : claimed <= entitlement) &&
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
    instructions.push(create(user, account, mint, trading));
    if (cut) {
      if (!states[j + 3]) deposits += rent;
      extra.push(
        create(recipient, service, mint, true),
        transfer(user, account, mint, service, cut, limit.decimals),
      );
    }
    guards.push(
      transfer(user, account, mint, account, opening + net, limit.decimals),
    );
    outputs.push({
      mint: String(mint),
      vault: String(vault),
      account: String(account),
      service: String(service),
      ...(existing ? { existing: true, openingRaw: String(opening) } : {}),
      netRaw: String(net),
      serviceRaw: String(cut),
      decimals: limit.decimals,
    });
    Object.assign(a, {
      old,
      prior,
      claimed,
      cut,
      net,
      entitlement,
      opening,
      existing,
    });
  }
  need(
    outputs.some((a) => BigInt(a.netRaw) > 0n) &&
      deposits <= p.maxDepositLamports &&
      plan.accountDepositLamports === deposits &&
      plan.serviceDepositLamports === deposits - userDeposits &&
      plan.customerSolChangeLamports === -deposits - plan.networkFeeLamports,
    'DEPOSIT_LIMIT',
  );
  instructions.push(
    trading
      ? ix(
          dbc,
          [
            authority,
            address(p.account),
            ...pair.map((a) => a.account),
            ...pair.map((a) => a.vault),
            ...pair.map((a) => a.mint),
            user,
            spl,
            spl,
            pda(dbc, '__event_authority'),
            dbc,
          ],
          [1, 2, 3, 4, 5],
          [8],
          Buffer.concat([
            tag('global:claim_creator_trading_fee'),
            b.subarray(352, 368),
          ]),
        )
      : ix(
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
      const updated = bytes(after[2], trading ? dbc : cp, trading ? 424 : 637),
        expected = Buffer.from(b);
      need(after[2].lamports === states[2].lamports);
      if (trading) expected.fill(0, 352, 368);
      else updated.copy(expected, 381, 381, 389);
      for (const [i, a] of pair.entries()) {
        const j = 3 + 4 * i,
          inc = a.entitlement - a.claimed;
        if (trading) {
          if (a.existing) {
            const source = bytes(states[j + 2], spl, 165);
            source.writeBigUInt64LE(a.opening + a.net, 64);
            need(
              source.equals(bytes(after[j + 2], spl, 165)) &&
                after[j + 2].lamports ===
                  states[j + 2].lamports +
                    (a.mint.equals(native) ? Number(a.net) : 0),
              'RECEIVER_CHANGED',
            );
          }
          const data = bytes(states[j + 1], spl, 165);
          data.writeBigUInt64LE(a.old - a.claimed, 64);
          need(
            data.equals(bytes(after[j + 1], spl, 165)) &&
              after[j + 1].lamports ===
                states[j + 1].lamports -
                  (a.mint.equals(native) ? Number(a.claimed) : 0),
            'BAD_DBC_DEBIT',
          );
        } else {
          expected.writeBigUInt64LE(0n, 397 + 8 * i);
          expected.writeBigUInt64LE(
            b.readBigUInt64LE(341 + 8 * i) + inc,
            341 + 8 * i,
          );
        }
        need(
          bytes(after[j], spl, 82).equals(bytes(states[j], spl, 82)) &&
            amount(after[j + 1], a.mint, authority) === a.old - a.claimed &&
            amount(after[j + 2], a.mint, user) === a.opening + a.net &&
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
      if (key === a.account && a.existing)
        need(old === raw(a.openingRaw), 'RECEIVER_CHANGED');
      return next - (old ?? 0n);
    };
    const cut = raw(a.serviceRaw),
      net = raw(a.netRaw);
    need(
      delta(a.account, item.wallet, !a.existing) === net &&
        (!cut || delta(a.service, item.recipient) === cut) &&
        delta(
          a.vault,
          String(
            item.kind === 'dbc-creator' ? pda(dbc, 'pool_authority') : auth,
          ),
        ) === -(net + cut),
      'TOKEN_SETTLEMENT_MISMATCH',
    );
  }
}

// Native creator payouts only. A new, temporary WSOL ATA is mandatory.
// Derive every address locally, including legacy LaunchLab vaults.
const native = address('So11111111111111111111111111111111111111112');
const launch = address('LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj');
const launchAuth = address('9sHpTfmVpCfP2zexRNK6j38NBchMv1RWpdXPK5NEcZan');
const amm = address('pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA');
const dbc = address('dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN');
const tag = (name) => Buffer.from(hash(name).slice(0, 16), 'hex');
export function payoutKeys(p, source) {
  const wallet = address(p.wallet),
    key = address(p.account),
    temp = associated(wallet, native);
  if (p.kind === 'launch-sol') {
    need(
      [
        pda(launch, 'creator_fee_vault_seed', wallet, native),
        pda(launch, wallet, native),
      ].some((a) => a.equals(key)),
      'BAD_VAULT',
    );
    return [String(temp)];
  }
  if (p.kind === 'pump-creator') {
    need(
      p.includePumpSwap === true &&
        key.equals(pda(pump, 'creator-vault', wallet)),
    );
    return [
      String(associated(pda(amm, 'creator_vault', wallet), native)),
      String(temp),
    ];
  }
  need(p.kind === 'dbc-surplus');
  const d = bytes(source, dbc, 424),
    config = pk(d, 72),
    base = pk(d, 136);
  const sorted = [base, native].sort((a, b) =>
    Buffer.compare(b.toBuffer(), a.toBuffer()),
  );
  need(
    d.subarray(0, 8).equals(tag('account:VirtualPool')) &&
      hash(d) === p.dataHash &&
      pk(d, 104).equals(wallet) &&
      d[305] === 1 &&
      d[310] === 0 &&
      !base.equals(native) &&
      pda(dbc, 'pool', config, ...sorted).equals(key) &&
      pk(d, 168).equals(pda(dbc, 'token_vault', base, key)) &&
      pk(d, 200).equals(pda(dbc, 'token_vault', native, key)),
    'BAD_DBC_POOL',
  );
  return [String(config), String(pk(d, 200)), String(temp)];
}
export function payoutAction(p, keys, rows, rent, zeroRent) {
  const wallet = address(p.wallet),
    key = address(p.account),
    temp = associated(wallet, native);
  const extra = payoutKeys(p, rows[2]);
  need(
    keys.length === 3 + extra.length &&
      rows.length === keys.length &&
      new Set(keys).size === keys.length &&
      extra.every((k, i) => k === keys[i + 3]),
  );
  need(
    rows.at(-1) === null &&
      natural(rent) &&
      rent > 0 &&
      natural(p.maxDepositLamports) &&
      rent <= p.maxDepositLamports &&
      p.maxDepositLamports <= 10000000,
    'TEMP_ACCOUNT_REQUIRED',
  );
  const swap = p.kind === 'pump-creator',
    surplus = p.kind === 'dbc-surplus';
  const at = keys.length - 2,
    vault = address(keys[at]),
    row = rows[at];
  const auth = swap
    ? pda(amm, 'creator_vault', wallet)
    : surplus
      ? pda(dbc, 'pool_authority')
      : launchAuth;
  const balance = amount(row, native, auth),
    data = bytes(row, spl, 165);
  need(
    data.readUInt32LE(109) === 1 &&
      data.readBigUInt64LE(121) === 0n &&
      balance + data.readBigUInt64LE(113) === BigInt(row.lamports),
  );
  let debit = balance,
    other = 0,
    collectIx;
  const instructions = [],
    debits = [];
  if (swap) {
    need(hash(data) === p.ammDataHash && natural(zeroRent) && zeroRent > 0);
    const raw = rows[2] === null ? Buffer.alloc(0) : bytes(rows[2], sys, 0);
    need(hash(raw) === p.dataHash);
    other = Math.max(0, (rows[2]?.lamports ?? 0) - zeroRent);
    if (other) {
      instructions.push(
        pumpAction({ ...p, grossLamports: other }, rows[2], zeroRent),
      );
      debits.push({ account: p.account, amount: other, remaining: zeroRent });
    }
    collectIx = ix(
      amm,
      [
        native,
        spl,
        wallet,
        auth,
        vault,
        temp,
        pda(amm, '__event_authority'),
        amm,
      ],
      [4, 5],
      [],
      Buffer.from('a039592ab58b2b42', 'hex'),
    );
  } else if (surplus) {
    const config = bytes(rows[3], dbc, 1048),
      pool = bytes(rows[2], dbc, 424);
    need(
      config.subarray(0, 8).equals(tag('account:PoolConfig')) &&
        pk(config, 8).equals(native) &&
        config[238] === 0 &&
        config[245] <= 100 &&
        hash(config) === p.configDataHash,
    );
    debit =
      ((((pool.readBigUInt64LE(240) - config.readBigUInt64LE(264)) * 80n) /
        100n) *
        BigInt(config[245])) /
      100n;
    need(debit >= 1000000n);
    collectIx = ix(
      dbc,
      [
        auth,
        address(keys[3]),
        key,
        temp,
        vault,
        native,
        wallet,
        spl,
        pda(dbc, '__event_authority'),
        dbc,
      ],
      [2, 3, 4],
      [6],
      tag('global:creator_withdraw_surplus'),
    );
  } else {
    need(hash(data) === p.dataHash);
    collectIx = ix(
      launch,
      [wallet, auth, key, temp, native, spl, sys, ata],
      [0, 2, 3],
      [0],
      Buffer.from('1a618acb84ab8dfc', 'hex'),
    );
  }
  need(
    debit > 0n &&
      debit <= balance &&
      BigInt(p.grossLamports) === debit + BigInt(other),
    'PAYOUT_CHANGED',
  );
  debits.push({
    account: String(vault),
    amount: Number(debit),
    remaining: row.lamports - Number(debit),
  });
  instructions.push(
    ix(
      ata,
      [wallet, temp, wallet, native, sys, spl],
      [0, 1],
      [0],
      Buffer.alloc(0),
    ),
    collectIx,
  );
  if (!swap) instructions.push(transfer(wallet, temp, native, temp, debit, 9));
  instructions.push(
    ix(spl, [temp, wallet, wallet], [0, 1], [2], Buffer.from([9])),
  );
  const check = (after) => {
    const end = after.at(-1);
    need(end === null || (end?.lamports === 0 && end.owner === String(sys)));
    const expected = Buffer.from(data);
    expected.writeBigUInt64LE(balance - debit, 64);
    need(
      bytes(after[at], spl, 165).equals(expected) &&
        after[at].lamports === row.lamports - Number(debit),
      'VAULT_MISMATCH',
    );
    if (swap) {
      if (rows[2] === null) need(after[2] === null || after[2]?.lamports === 0);
      else
        need(
          bytes(after[2], sys, 0).length === 0 &&
            after[2].lamports === rows[2].lamports - other,
        );
    }
    if (surplus) {
      const pool = bytes(rows[2], dbc, 424);
      pool[310] = 1;
      need(
        bytes(after[2], dbc, 424).equals(pool) &&
          after[2].lamports === rows[2].lamports,
      );
    }
  };
  return { instructions, check, debits, temp: String(temp), deposits: rent };
}
