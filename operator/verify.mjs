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
  'pump-creator': 'pump-creator-fees',
  'raydium-creator': 'raydium-cpmm-creator',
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
export function action(p, info, epoch, slot) {
  const user = address(p.wallet),
    key = address(p.account),
    d = Buffer.from(info.data[0], 'base64'),
    owner = address(info.owner);
  need(
    info.executable === false &&
      info.data[1] === 'base64' &&
      d.toString('base64') === info.data[0] &&
      hash(d) === p.dataHash &&
      p.grossLamports === info.lamports &&
      natural(info.lamports) &&
      info.lamports > 0,
    'SOURCE_CHANGED',
  );
  const isUser = (i) => d.subarray(i, i + 32).equals(user.toBuffer());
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
  const ray = p.kind === 'raydium-creator';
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
    ...(ray ? ix.instructions : [ix]),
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
