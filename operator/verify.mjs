import { createHash } from 'node:crypto';
import {
  PublicKey,
  Transaction,
  ComputeBudgetProgram,
  SystemProgram,
  StakeProgram,
  VoteProgram,
  AddressLookupTableProgram,
  TransactionInstruction,
} from '@solana/web3.js';

export const sources = Object.freeze({
  'launch-sol': 'raydium-launchlab',
  'dbc-creator': 'meteora-dbc-creator',
  'dbc-surplus': 'meteora-dbc-creator',
  'pump-creator': 'pump-creator-fees',
  'raydium-creator': 'raydium-cpmm-creator',
  'openorders-close': Object.freeze(['openbook-v1', 'serum-v3']),
  'marginfi-close': 'marginfi-accounts',
  'mango-close': 'mango-v4-accounts',
  'marinade-claim': 'marinade-tickets',
  'pump-volume-close': 'pump-volume-accounts',
  'jito-claim-close': 'jito-claim-status',
  'jupiter-dca-close': 'jupiter-dca',
  'kamino-farm-close': 'kamino-farms',
  'lut-close': 'lookup-table-authority',
  'buffer-close': 'program-buffers',
  'stake-withdraw': 'stake-withdraw-authority',
  'vote-withdraw': 'vote-withdraw-authority',
  nonce: 'nonce-direct-authority',
  'wsol-unwrap': 'wrapped-sol',
});
export function need(ok, code = 'VERIFICATION_FAILED') {
  if (!ok) throw Error(code);
}
export const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const natural = (n) => Number.isSafeInteger(n) && n >= 0;
export function address(s) {
  need(
    typeof s === 'string' && new PublicKey(s).toBase58() === s,
    'INVALID_ADDRESS',
  );
  return new PublicKey(s);
}
const U64_MAX = 0xffffffffffffffffn;
/**
 * Reads a vote account (state 1: 1.14.11, 2: v3, 3: v4). Any other layout is refused.
 * Independent of the server: the operator decides for itself that a validator is retired.
 */
export function readVote(d) {
  try {
    const tag = d.readUInt32LE(0);
    need([1, 2, 3].includes(tag), 'UNSUPPORTED_VOTE_ACCOUNT');
    let at = 68,
      pending = 0n,
      lastVoteSlot = 0n,
      lastCreditEpoch = null;
    const seen = (slot) => {
      if (slot !== U64_MAX && slot > lastVoteSlot) lastVoteSlot = slot;
    };
    const count = () => {
      const n = d.readBigUInt64LE(at);
      at += 8;
      need(n <= 64n, 'UNSUPPORTED_VOTE_ACCOUNT');
      return Number(n);
    };
    if (tag === 3) {
      at += 68;
      pending = d.readBigUInt64LE(at);
      need(d[at + 8] <= 1, 'UNSUPPORTED_VOTE_ACCOUNT');
      at += 9 + (d[at + 8] ? 48 : 0);
    } else at += 1;
    const size = tag === 1 ? 12 : 13;
    for (let n = count(); n > 0; n--, at += size)
      seen(d.readBigUInt64LE(at + size - 12));
    need(d[at] <= 1, 'UNSUPPORTED_VOTE_ACCOUNT');
    if (d[at]) seen(d.readBigUInt64LE(at + 1));
    at += d[at] ? 9 : 1;
    const voters = count();
    at += voters * 40 + (tag === 3 ? 0 : 1545);
    for (let n = count(); n > 0; n--, at += 24) {
      const epoch = d.readBigUInt64LE(at);
      // Accounts moved to v4 carry one marker entry with every field at the maximum.
      if (epoch === U64_MAX) continue;
      need(
        lastCreditEpoch === null || epoch >= lastCreditEpoch,
        'UNSUPPORTED_VOTE_ACCOUNT',
      );
      lastCreditEpoch = epoch;
    }
    need(at + 16 <= d.length, 'UNSUPPORTED_VOTE_ACCOUNT');
    seen(d.readBigUInt64LE(at));
    return { pending, lastVoteSlot, lastCreditEpoch };
  } catch {
    throw Error('UNSUPPORTED_VOTE_ACCOUNT');
  }
}
export const MANGO = '4MangoMjqJ2firMokCjjGgoK8d4MXcrgL7XJaL3w6fVg';
export const MARINADE = 'MarBmsSgKXdrN1egZf5sqe1TMai9K1rChYNDJgjq7aD';
export const MARINADE_STATE = '8szGkuLTAux9XMgZ2vtY39jVSowEcpBfFfD8hXSEqdGC';
/**
 * A Mango v4 account Mango itself would close: nothing in use in any of its five lists (token,
 * Serum3, perp, perp order, conditional swap), not being liquidated, not in a health region.
 * Decoded independently of the server; any other layout is refused.
 */
export function mangoClosable(d) {
  const tag = createHash('sha256')
    .update('account:MangoAccount')
    .digest()
    .subarray(0, 8);
  if (d.length < 424 || !d.subarray(0, 8).equals(tag) || d[140] || d[141])
    return false;
  const lists = [
    [184, (o) => d.readUInt16LE(o + 16) !== 0xffff],
    [120, (o) => d.readUInt16LE(o + 48) !== 0xffff],
    [304, (o) => d.readUInt16LE(o) !== 0xffff],
    [96, (o) => d.readUInt16LE(o + 2) !== 0xffff],
    [200, (o) => d[o + 84] !== 0],
  ];
  let at = 420;
  for (const [i, [size, used]] of lists.entries()) {
    if (i) at += 4;
    if (at + 4 > d.length) return false;
    const n = d.readUInt32LE(at);
    at += 4;
    if (n > 64 || at + n * size > d.length) return false;
    for (let k = 0; k < n; k++) if (used(at + k * size)) return false;
    at += n * size;
  }
  return true;
}
/**
 * SOL the claim pays the wallet: the account's balance, or for a Marinade ticket its unstaked
 * amount (from Marinade's reserve) plus the ticket's own balance. Use this as grossLamports.
 */
export function claimLamports(kind, lamports, d) {
  if (kind !== 'marinade-claim') return lamports;
  need(d.length === 88, 'SOURCE_CHANGED');
  const total = BigInt(lamports) + d.readBigUInt64LE(72);
  need(total <= BigInt(Number.MAX_SAFE_INTEGER), 'SOURCE_CHANGED');
  return Number(total);
}
export function action(p, info, epoch, slot, farm) {
  const user = address(p.wallet),
    key = address(p.account),
    d = Buffer.from(info.data[0], 'base64'),
    owner = address(info.owner);
  need(
    info.executable === false &&
      info.data[1] === 'base64' &&
      d.toString('base64') === info.data[0] &&
      hash(d) === p.dataHash &&
      p.grossLamports === claimLamports(p.kind, info.lamports, d) &&
      natural(info.lamports) &&
      info.lamports > 0,
    'SOURCE_CHANGED',
  );
  const isUser = (i) => d.subarray(i, i + 32).equals(user.toBuffer());
  // Only single-purpose rent closures. Rebuild every meta and discriminator locally.
  const meta = (pubkey, isWritable = false, isSigner = false) => ({
    pubkey,
    isWritable,
    isSigner,
  });
  const instruction = (data, keys) =>
    new TransactionInstruction({
      programId: owner,
      data: Buffer.from(data),
      keys,
    });
  const tag = (name) =>
    createHash('sha256').update(name).digest().subarray(0, 8);
  const pda = (seed, ...extra) =>
    PublicKey.findProgramAddressSync([Buffer.from(seed), ...extra], owner)[0];
  const zero = (a, b) => d.subarray(a, b).every((x) => x === 0);
  const u64 = (i) => d.readBigUInt64LE(i);
  if (p.kind === 'openorders-close') {
    need(
      [
        '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin',
        'srmqPvymJeFKQ4zGQed1GFppgkRHL9kaELCbyksJtPX',
      ].includes(info.owner) &&
        d.length === 3228 &&
        d.subarray(0, 5).equals(Buffer.from('serum')) &&
        u64(5) === 5n &&
        isUser(45) &&
        zero(77, 109) &&
        d.subarray(109, 125).every((x) => x === 255) &&
        u64(3213) === 0n &&
        d.subarray(3221).equals(Buffer.from('padding')),
    );
    const market = new PublicKey(d.subarray(13, 45));
    need(
      !zero(13, 45) &&
        ![p.wallet, p.serviceWallet, p.account, info.owner].includes(
          String(market),
        ),
    );
    return instruction(
      [0, 14, 0, 0, 0],
      [
        meta(key, true),
        meta(user, false, true),
        meta(user, true),
        meta(market),
      ],
    );
  }
  if (p.kind === 'marginfi-close') {
    need(
      info.owner === 'MFv2hWf31Z9kbCa1snEPYctwafyhdvnV7FZnsebVacA' &&
        d.length === 2312 &&
        d
          .subarray(0, 8)
          .equals(Buffer.from([67, 178, 130, 109, 126, 114, 28, 42])) &&
        isUser(40) &&
        u64(1800) === 0n &&
        zero(2224, 2256),
    );
    for (let i = 0; i < 16; i++) need(d[72 + 104 * i] === 0);
    return instruction(
      [186, 221, 93, 34, 50, 97, 194, 241],
      [
        meta(key, true),
        meta(user, false, true),
        meta(user, true, true),
        meta(pda('rebalance_fee_pool', key.toBuffer())),
      ],
    );
  }
  if (p.kind === 'mango-close') {
    need(info.owner === MANGO && mangoClosable(d) && isUser(40));
    return instruction(
      [...tag('global:account_close'), 0],
      [
        meta(new PublicKey(d.subarray(8, 40))),
        meta(key, true),
        meta(user, false, true),
        meta(user, true),
        meta(address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')),
      ],
    );
  }
  if (p.kind === 'marinade-claim') {
    need(
      info.owner === MARINADE &&
        d.length === 88 &&
        d.subarray(0, 8).equals(tag('account:TicketAccountData')) &&
        d.subarray(8, 40).equals(address(MARINADE_STATE).toBuffer()) &&
        isUser(40) &&
        natural(epoch) &&
        BigInt(epoch) >= u64(80) + 2n,
    );
    const state = address(MARINADE_STATE);
    return instruction(tag('global:claim'), [
      meta(state, true),
      meta(
        PublicKey.findProgramAddressSync(
          [state.toBuffer(), Buffer.from('reserve')],
          owner,
        )[0],
        true,
      ),
      meta(key, true),
      meta(user, true),
      meta(address('SysvarC1ock11111111111111111111111111111111')),
      meta(SystemProgram.programId),
    ]);
  }
  if (p.kind === 'pump-volume-close') {
    need(
      info.owner === '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P' &&
        [106, 137].includes(d.length) &&
        d
          .subarray(0, 8)
          .equals(Buffer.from([86, 255, 112, 14, 102, 53, 154, 250])) &&
        isUser(8) &&
        pda('user_volume_accumulator', user.toBuffer()).equals(key) &&
        zero(40, 49) &&
        u64(74) === u64(82) &&
        u64(90) === u64(98) &&
        zero(106, d.length),
    );
    return instruction(tag('global:close_user_volume_accumulator'), [
      meta(user, true, true),
      meta(key, true),
      meta(pda('__event_authority')),
      meta(owner),
    ]);
  }
  if (p.kind === 'jito-claim-close') {
    need(
      info.owner === '4R3gSG8BpU4t19KYj8CfnbtRpnT8gtk4dvTHxVRwc2r7' &&
        d.length === 104 &&
        d.subarray(0, 8).equals(tag('account:ClaimStatus')) &&
        d[8] === 1 &&
        isUser(41) &&
        natural(epoch) &&
        BigInt(epoch) > u64(89),
    );
    return instruction(tag('global:close_claim_status'), [
      meta(pda('CONFIG_ACCOUNT')),
      meta(key, true),
      meta(user, true),
    ]);
  }
  if (p.kind === 'kamino-farm-close') {
    need(
      info.owner === 'FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr' &&
        d.length === 920 &&
        d.subarray(0, 8).equals(tag('account:UserState')) &&
        isUser(48) &&
        d[80] === 0 &&
        zero(88, 328) &&
        zero(408, 440) &&
        zero(448, 464),
    );
    const farmKey = new PublicKey(d.subarray(16, 48));
    need(
      String(farmKey) === farm?.address &&
        farm.owner === info.owner &&
        farm.executable === false &&
        farm.data[1] === 'base64',
    );
    const f = Buffer.from(farm.data[0], 'base64');
    need(
      f.length === 8336 &&
        f.toString('base64') === farm.data[0] &&
        f.subarray(0, 8).equals(tag('account:FarmState')) &&
        f.readBigUInt64LE(7232) <= 10n &&
        f[7362] === 0,
    );
    return instruction(tag('global:close_empty_user_state'), [
      meta(user, false, true),
      meta(key, true),
      meta(farmKey),
      meta(user, true),
      meta(SystemProgram.programId),
    ]);
  }
  if (p.kind === 'lut-close') {
    need(
      owner.equals(AddressLookupTableProgram.programId) &&
        d.length >= 56 &&
        (d.length - 56) % 32 === 0 &&
        d.readUInt32LE() === 1 &&
        d[21] === 1 &&
        isUser(22) &&
        BigInt(slot) > d.readBigUInt64LE(4) + 513n,
    );
    return AddressLookupTableProgram.closeLookupTable({
      lookupTable: key,
      authority: user,
      recipient: user,
    });
  }
  if (p.kind === 'nonce') {
    need(
      p.noPendingNonceTransactions === true &&
        owner.equals(SystemProgram.programId) &&
        d.length === 80 &&
        d.readUInt32LE() === 1 &&
        d.readUInt32LE(4) === 1 &&
        isUser(8),
    );
    return SystemProgram.nonceWithdraw({
      noncePubkey: key,
      toPubkey: user,
      authorizedPubkey: user,
      lamports: info.lamports,
    });
  }
  if (p.kind === 'stake-withdraw') {
    need(
      owner.equals(StakeProgram.programId) &&
        d.length === 200 &&
        isUser(44) &&
        isUser(12) &&
        d.readBigInt64LE(76) === 0n &&
        d.readBigUInt64LE(84) === 0n,
    );
    const tag = d.readUInt32LE();
    need(tag === 1 || (tag === 2 && d.readBigUInt64LE(172) < BigInt(epoch)));
    return StakeProgram.withdraw({
      stakePubkey: key,
      toPubkey: user,
      authorizedPubkey: user,
      lamports: info.lamports,
    }).instructions[0];
  }
  if (p.kind === 'vote-withdraw') {
    need(owner.equals(VoteProgram.programId) && isUser(36));
    const vote = readVote(d);
    // No credits and no vote for 30 epochs, about a month (an epoch is about
    // one day since slots take 200 ms). Closing is permanent, so a validator
    // that still votes, or one that never voted and may be waiting for admission, is refused.
    need(
      vote.pending === 0n &&
        vote.lastCreditEpoch !== null &&
        vote.lastCreditEpoch + 30n <= BigInt(epoch) &&
        vote.lastVoteSlot + 30n * 432000n <= BigInt(slot),
      'VALIDATOR_NOT_RETIRED',
    );
    return VoteProgram.withdraw({
      votePubkey: key,
      toPubkey: user,
      authorizedWithdrawerPubkey: user,
      lamports: info.lamports,
    }).instructions[0];
  }
  const close = (data, keys) =>
    new TransactionInstruction({
      programId: owner,
      data,
      keys: keys.map((pubkey, i) => ({
        pubkey,
        isSigner: i === 2,
        isWritable: i !== 2,
      })),
    });
  if (p.kind === 'buffer-close') {
    need(
      info.owner === 'BPFLoaderUpgradeab1e11111111111111111111111' &&
        d.length >= 37 &&
        d.readUInt32LE() === 1 &&
        d[4] === 1 &&
        isUser(5),
    );
    return close(Buffer.from([5, 0, 0, 0]), [key, user, user]);
  }
  need(
    p.kind === 'wsol-unwrap' &&
      info.owner === 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' &&
      d.length === 165 &&
      isUser(32) &&
      d[108] === 1 &&
      d.readUInt32LE(109) === 1 &&
      d.readUInt32LE(72) === 0 &&
      d.readUInt32LE(129) === 0 &&
      new PublicKey(d.subarray(0, 32)).toString() ===
        'So11111111111111111111111111111111111111112',
  );
  return close(Buffer.from([9]), [key, user, user]);
}
export function verify(p, plan, ix, fee) {
  const ray = ['raydium-creator', 'dbc-creator'].includes(p.kind);
  const gross = p.grossLamports;
  need(
    natural(fee) &&
      fee >= 5000 &&
      fee <= p.maxNetworkLamportsPerRun &&
      (ray || fee < gross),
    'NETWORK_LIMIT',
  );
  const service = ray
      ? 0
      : Number((BigInt(gross - fee) * BigInt(p.feeBps)) / 10000n),
    net = ray ? -fee - ix.deposits : gross - fee - service;
  need(
    ray || (net >= p.minNetLamports && service <= p.maxServiceLamports),
    'NET_LIMIT',
  );
  need(
    plan.wallet === p.wallet &&
      plan.serviceWallet === p.serviceWallet &&
      plan.kind === p.kind &&
      plan.accounts?.length === 1 &&
      plan.accounts[0] === p.account &&
      (ray
        ? !plan.advanceLamports
        : plan.grossLamports === gross && plan.advanceLamports === 0) &&
      !plan.sponsored &&
      plan.serviceFeeBps === p.feeBps &&
      plan.networkFeeLamports === fee &&
      (ray ||
        (plan.serviceFeeLamports === service &&
          plan.customerNetLamports === net)),
  );
  const wire = Buffer.from(plan.transaction, 'base64');
  need(wire.length <= 1232 && wire.toString('base64') === plan.transaction);
  const fromPubkey = address(p.wallet),
    original = Transaction.from(wire);
  const units = plan.computeUnitLimit,
    price = plan.computeUnitPriceMicroLamports;
  need(
    natural(units) &&
      units > 0 &&
      units <= 1400000 &&
      natural(price) &&
      5000n + (BigInt(units) * BigInt(price) + 999999n) / 1000000n ===
        BigInt(fee),
  );
  const tx = new Transaction({
    feePayer: fromPubkey,
    recentBlockhash: original.recentBlockhash,
  }).add(
    ComputeBudgetProgram.setComputeUnitLimit({ units }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: price }),
    ...(ray ||
    p.kind === 'launch-sol' ||
    p.kind === 'dbc-surplus' ||
    (p.kind === 'pump-creator' && p.includePumpSwap === true)
      ? ix.instructions
      : [ix]),
  );
  if (service)
    tx.add(
      SystemProgram.transfer({
        fromPubkey,
        toPubkey: address(p.serviceWallet),
        lamports: service,
      }),
    );
  need(
    tx
      .serialize({ requireAllSignatures: false, verifySignatures: false })
      .equals(wire) && tx.signatures.length === 1,
    'MESSAGE_CHANGED',
  );
  return { tx, net, service, fee };
}

// DCA rent includes two vaults. Only canonical, empty classic SPL vaults qualify.
// Customer ATAs must exist already and must be unchanged after simulation.
export const DCA = 'DCA265Vj8a9CEuX1eb1LWRnDT7uK6q1xMipnNyatn23M';
const token = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const associated = address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
function decoded(row, owner, size) {
  need(
    row?.executable === false &&
      row.owner === owner &&
      natural(row.lamports) &&
      row.lamports > 0 &&
      row.data[1] === 'base64',
  );
  const data = Buffer.from(row.data[0], 'base64');
  need(data.length === size && data.toString('base64') === row.data[0]);
  return data;
}
export function dcaState(account, row) {
  const data = decoded(row, DCA, 289);
  const pk = (i) => new PublicKey(data.subarray(i, i + 32));
  const key = address(account),
    user = pk(8),
    mints = [pk(40), pk(72)];
  const u = (i) => data.readBigUInt64LE(i);
  need(
    data.subarray(0, 8).toString('hex') === hash('account:Dca').slice(0, 16) &&
      u(120) === u(128) + u(144) &&
      u(152) === u(136) &&
      [176, 264, 272].every((i) => u(i) === 0n) &&
      mints.every(
        (m) => String(m) !== 'So11111111111111111111111111111111111111112',
      ),
    'ACTIVE_DCA',
  );
  const atas = (owner) =>
    mints.map(
      (m) =>
        PublicKey.findProgramAddressSync(
          [owner.toBuffer(), token.toBuffer(), m.toBuffer()],
          associated,
        )[0],
    );
  const vaults = atas(key),
    destinations = atas(user);
  need(vaults[0].equals(pk(184)) && vaults[1].equals(pk(216)));
  const keys = [...vaults, ...destinations, ...mints].map(String);
  need(new Set([...keys, account, String(user)]).size === 8);
  return { key, user, mints, vaults, destinations, keys, dataHash: hash(data) };
}
export function dcaAction(p, keys, rows) {
  const {
    key,
    user,
    mints,
    vaults,
    destinations,
    keys: extra,
    dataHash,
  } = dcaState(p.account, rows[2]);
  need(
    String(user) === p.wallet &&
      dataHash === p.dataHash &&
      keys.length === 9 &&
      new Set(keys).size === 9 &&
      extra.every((k, i) => keys[i + 3] === k),
  );
  const closed = rows
    .slice(2, 5)
    .map((r, i) => ({ address: keys[i + 2], lamports: r.lamports }));
  const gross = closed.reduce((n, r) => n + r.lamports, 0);
  need(natural(gross) && gross === p.grossLamports);
  for (let i = 0; i < 4; i++) {
    const d = decoded(rows[3 + i], String(token), 165);
    need(
      d.subarray(0, 32).equals(mints[i % 2].toBuffer()) &&
        d.subarray(32, 64).equals((i < 2 ? key : user).toBuffer()) &&
        (i >= 2 || d.readBigUInt64LE(64) === 0n) &&
        d.readUInt32LE(72) === 0 &&
        d[108] === 1 &&
        d.readUInt32LE(109) === 0 &&
        d.readBigUInt64LE(121) === 0n &&
        d.readUInt32LE(129) === 0,
    );
  }
  for (const row of rows.slice(7, 9))
    need(decoded(row, String(token), 82)[45] === 1);
  const programId = address(DCA);
  const event = PublicKey.findProgramAddressSync(
    [Buffer.from('__event_authority')],
    programId,
  )[0];
  const all = [
    user,
    key,
    ...mints,
    ...vaults,
    ...destinations,
    SystemProgram.programId,
    token,
    associated,
    event,
    programId,
  ];
  const ix = new TransactionInstruction({
    programId,
    data: Buffer.from(hash('global:close_dca').slice(0, 16), 'hex'),
    keys: all.map((pubkey, i) => ({
      pubkey,
      isSigner: i === 0,
      isWritable: [0, 1, 4, 5, 6, 7].includes(i),
    })),
  });
  ix.closed = closed;
  ix.check = (after) => {
    need(
      [2, 3, 4].every((i) => after[i] === null || after[i]?.lamports === 0) &&
        [5, 6].every(
          (i) =>
            after[i]?.lamports === rows[i].lamports &&
            decoded(after[i], String(token), 165).equals(
              decoded(rows[i], String(token), 165),
            ),
        ),
      'DCA_SIMULATION_MISMATCH',
    );
  };
  return ix;
}
