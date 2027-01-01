// What claimDirect can collect besides deactivated stake, buffers and Save: how each find is read
// from the chain on the caller's own RPC, rebuilt without the server, and how it must look after
// the simulation. Nothing here signs or sends. A find this file cannot rebuild is left to the site.
import { createHash } from 'node:crypto';
import {
  PublicKey,
  StakeProgram,
  SystemProgram,
  TransactionInstruction,
} from '@solana/web3.js';
import {
  action,
  address,
  claimLamports,
  dcaAction,
  dcaState,
  hash,
  natural,
  need,
} from './verify.mjs';
import { payoutAction, payoutKeys, pumpAction } from './creator.mjs';

/** The highest service rate each kind may carry, whatever the server proposes. */
export const FIND_KINDS = Object.freeze({
  // Creator payouts in SOL.
  'pump-creator': 2000,
  'launch-sol': 2000,
  'dbc-surplus': 2000,
  // SOL above what the account needs. The account stays as it is.
  'stake-excess': 300,
  'mint-excess': 2000,
  // Unstaked SOL that was never collected.
  'marinade-claim': 300,
  // Empty accounts of trading, lending and staking apps.
  'openorders-close': 2000,
  'marginfi-close': 2000,
  'mango-close': 2000,
  'kamino-farm-close': 2000,
  'jupiter-dca-close': 2000,
  'jito-claim-close': 2000,
  'pump-volume-close': 1000,
  'lut-close': 2000,
  // Finds with a side effect: claimed only when the caller names them.
  nonce: 2000,
  'vote-withdraw': 1000,
  'candy-withdraw': 2000,
  'me-escrow-withdraw': 300,
  'wsol-unwrap': 0,
});
/**
 * Kinds without a side effect for the owner: nothing that is still in use is closed or changed.
 * The others end something: nonce (pending durable-nonce transactions), vote-withdraw (the
 * validator), candy-withdraw (minting), me-escrow-withdraw (open offers), wsol-unwrap (the WSOL
 * account a bot may trade from) and buffer-close (a running deploy).
 */
export const ROUTINE_KINDS = Object.freeze([
  'stake-withdraw',
  ...Object.keys(FIND_KINDS).slice(0, 14),
]);
/** The balance of these grows while people trade, so a proposal can be a moment old. */
export const LIVE_KINDS = Object.freeze([
  'pump-creator',
  'launch-sol',
  'dbc-surplus',
]);
/** What the server asks to have confirmed. Naming the kind is that confirmation. */
export const CONFIRMED = Object.freeze({
  nonce: { nonceAcknowledged: true },
  'vote-withdraw': { voteAcknowledged: true },
  'candy-withdraw': { candyAcknowledged: true },
});

const TOKEN_PROGRAMS = [
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
];
const M2 = new PublicKey('M2mx93ekt1fmXSVkTrUL9xVFHkmME8HTUi5Cyc5aF7K'),
  M2_HOUSE = new PublicKey('E8cU1WiRWjanGxmn96ewBgk9vPTcL6AEZ1t6F6fkgUWe');
const CANDY = {
  cndy3Z4yapfJBmL3ShUp5exZKqR3z33thTzeNMm2gRZ: [8, 'global:withdraw_funds'],
  CndyV3LdqHUfDLmE5naZjVN8rBZz4tqhdefbAnjHG3JR: [16, 'global:withdraw'],
  CMACYFENjoBMHzapRXyo1JZkVS6EtaDDzkjMrmQLvr4J: [8, 'global:withdraw'],
};
const tag = (name) => createHash('sha256').update(name).digest().subarray(0, 8);
const raw = (row) => {
  need(row && row.executable === false && natural(row.lamports));
  const data = Buffer.from(row.data[0], 'base64');
  need(row.data[1] === 'base64' && data.toString('base64') === row.data[0]);
  return data;
};
const gone = (row) => row === null || row?.lamports === 0;
/** The account keeps its owner and every byte, and holds exactly `lamports`. */
const kept = (row, before, lamports) =>
  row?.lamports === lamports &&
  row.owner === before.owner &&
  row.data?.[0] === before.data[0];
const single = (programId, data, keys) =>
  new TransactionInstruction({
    programId: new PublicKey(programId),
    data: Buffer.from(data),
    keys: keys.map(([pubkey, isWritable = false, isSigner = false]) => ({
      pubkey,
      isWritable,
      isSigner,
    })),
  });

/** The rent-exempt minimum of an account, the chain's own answer. */
const minimum = async (rpc, size) => {
  const rent = await rpc('getMinimumBalanceForRentExemption', [
    size,
    { commitment: 'confirmed' },
  ]);
  need(natural(rent) && rent > 0, 'RPC_FAILED');
  return rent;
};

/**
 * Reads one find on the caller's RPC and rebuilds its instructions.
 * @returns {Promise<{keys: string[], p: any, ix: any, slot: number,
 *   ends: (after: any[]) => boolean}>} keys start with the wallet and the service wallet.
 */
export async function rebuild({ kind, wallet, serviceWallet, account, load, rpc }) {
  const user = address(wallet),
    key = address(account),
    base = [wallet, serviceWallet, account],
    p = { kind, wallet, serviceWallet, account, maxDepositLamports: 10000000 };
  const read = async (keys, missing = []) => {
    const r = await load(keys);
    need(
      r.value.every(
        (v, i) =>
          (v === null && missing.includes(i)) ||
          (v && !v.executable && natural(v.lamports)),
      ),
      'ACCOUNT_CHANGED',
    );
    return { rows: r.value, slot: r.context.slot };
  };

  if (LIVE_KINDS.includes(kind)) {
    // The bonding-curve vault and, when it holds something, the PumpSwap vault in one payout.
    p.includePumpSwap = kind === 'pump-creator';
    if (kind === 'dbc-surplus') {
      const { rows } = await read([account]);
      p.dataHash = hash(raw(rows[0]));
      p.source = rows[0];
    }
    const extra = payoutKeys(p, p.source);
    delete p.source;
    let keys = [...base, ...extra];
    const optional = [
      keys.length - 1,
      ...(kind === 'pump-creator' ? [2, 3] : []),
    ];
    let { rows, slot } = await read(keys, optional);
    const rent0 = await minimum(rpc, 0);
    if (kind === 'pump-creator') {
      const swap = rows[3] && raw(rows[3]);
      if (!swap || swap.length !== 165 || swap.readBigUInt64LE(64) === 0n) {
        // Nothing waits in PumpSwap: the vault of the bonding curve alone, down to its rent.
        need(rows[2], 'ACCOUNT_CHANGED');
        delete p.includePumpSwap;
        p.dataHash = hash(raw(rows[2]));
        p.grossLamports = rows[2].lamports - rent0;
        need(p.grossLamports > 0, 'ACCOUNT_CHANGED');
        const vault = rows[2];
        keys = base;
        return {
          keys,
          p,
          slot,
          ix: pumpAction(p, vault, rent0),
          ends: (after) => kept(after[2], vault, rent0),
        };
      }
      p.ammDataHash = hash(swap);
      p.dataHash = hash(rows[2] ? raw(rows[2]) : Buffer.alloc(0));
      p.grossLamports =
        Number(swap.readBigUInt64LE(64)) +
        Math.max(0, (rows[2]?.lamports ?? 0) - rent0);
    } else if (kind === 'launch-sol') {
      const vault = raw(rows[2]);
      need(vault.length === 165);
      p.dataHash = hash(vault);
      p.grossLamports = Number(vault.readBigUInt64LE(64));
    } else {
      p.configDataHash = hash(raw(rows[3]));
      const pool = raw(rows[2]),
        config = raw(rows[3]);
      need(pool.length === 424 && config.length === 1048);
      p.grossLamports = Number(
        ((((pool.readBigUInt64LE(240) - config.readBigUInt64LE(264)) * 80n) /
          100n) *
          BigInt(config[245])) /
          100n,
      );
    }
    need(natural(p.grossLamports) && p.grossLamports > 0, 'ACCOUNT_CHANGED');
    const ix = payoutAction(p, keys, rows, await minimum(rpc, 165), rent0);
    return { keys, p, slot, ix, ends: (after) => (ix.check(after), true) };
  }

  if (kind === 'jupiter-dca-close') {
    const first = await read([account]),
      state = dcaState(account, first.rows[0]),
      keys = [...base, ...state.keys],
      { rows, slot } = await read(keys);
    p.dataHash = state.dataHash;
    p.grossLamports = rows.slice(2, 5).reduce((n, r) => n + r.lamports, 0);
    const ix = dcaAction(p, keys, rows);
    return { keys, p, slot, ix, ends: (after) => (ix.check(after), true) };
  }

  const { rows, slot } = await read(base),
    info = rows[2],
    data = raw(info),
    is = (at, who = user) => data.subarray(at, at + 32).equals(who.toBuffer());
  p.dataHash = hash(data);
  const whole = (ix) => ({
    keys: base,
    p: { ...p, grossLamports: info.lamports },
    slot,
    ix,
    ends: (after) => gone(after[2]),
  });
  const part = (ix, left) => ({
    keys: base,
    p: { ...p, grossLamports: info.lamports - left },
    slot,
    ix,
    ends: (after) => kept(after[2], info, left),
  });

  if (kind === 'stake-excess') {
    // Active stake of this wallet, without a lockup, above its delegation and its rent.
    need(
      info.owner === String(StakeProgram.programId) &&
        data.length === 200 &&
        data.readUInt32LE(0) === 2 &&
        is(44) &&
        data.readBigInt64LE(76) === 0n &&
        data.readBigUInt64LE(84) === 0n &&
        data.readBigUInt64LE(172) === 0xffffffffffffffffn,
    );
    const left = Number(data.readBigUInt64LE(156)) + (await minimum(rpc, 200));
    need(natural(left) && info.lamports > left, 'ACCOUNT_CHANGED');
    return part(
      StakeProgram.withdraw({
        stakePubkey: key,
        toPubkey: user,
        authorizedPubkey: user,
        lamports: info.lamports - left,
      }).instructions[0],
      left,
    );
  }
  if (kind === 'mint-excess') {
    // A mint this wallet may mint from. Token-2022 mints carry their type after byte 165.
    need(
      TOKEN_PROGRAMS.includes(info.owner) &&
        (data.length === 82 ||
          (info.owner === TOKEN_PROGRAMS[1] &&
            data.length > 165 &&
            data[165] === 1)) &&
        data[45] === 1 &&
        data.readUInt32LE(0) === 1 &&
        is(4),
    );
    const left = await minimum(rpc, data.length);
    need(info.lamports > left, 'ACCOUNT_CHANGED');
    return part(
      single(info.owner, [38], [[key, true], [user, true], [user, false, true]]),
      left,
    );
  }
  if (kind === 'me-escrow-withdraw') {
    const [escrow, bump] = PublicKey.findProgramAddressSync(
      [Buffer.from('m2'), M2_HOUSE.toBuffer(), user.toBuffer()],
      M2,
    );
    need(
      escrow.equals(key) &&
        info.owner === String(SystemProgram.programId) &&
        !data.length &&
        info.lamports > 0,
    );
    const { rows: house } = await read([String(M2_HOUSE)]),
      h = raw(house[0]);
    need(house[0].owner === String(M2) && h.length >= 168);
    const amount = Buffer.alloc(8);
    amount.writeBigUInt64LE(BigInt(info.lamports));
    return whole(
      single(
        M2,
        [...tag('global:withdraw'), bump, ...amount],
        [
          [user, true, true],
          [new PublicKey(h.subarray(136, 168))],
          [escrow, true],
          [new PublicKey(h.subarray(72, 104))],
          [M2_HOUSE],
          [SystemProgram.programId],
        ],
      ),
    );
  }
  if (kind === 'candy-withdraw') {
    const [at, name] = CANDY[info.owner] ?? [];
    need(at && data.subarray(0, 8).equals(tag('account:CandyMachine')) && is(at));
    return whole(single(info.owner, tag(name), [[key, true], [user, true, true]]));
  }

  // Everything else closes one account, as the single-use operator does.
  p.grossLamports = claimLamports(kind, info.lamports, data);
  if (kind === 'nonce') p.noPendingNonceTransactions = true;
  const { epoch } = await rpc('getEpochInfo', [{ commitment: 'confirmed' }]);
  need(natural(epoch), 'RPC_FAILED');
  let farm;
  if (kind === 'kamino-farm-close') {
    need(data.length === 920);
    const farmKey = String(new PublicKey(data.subarray(16, 48)));
    need(!base.includes(farmKey));
    farm = { ...(await read([farmKey])).rows[0], address: farmKey };
  }
  return {
    keys: base,
    p,
    slot,
    ix: action(p, info, epoch, slot, farm),
    ends: (after) => gone(after[2]),
  };
}
