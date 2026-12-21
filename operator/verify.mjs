import { createHash } from 'node:crypto';
import {
  PublicKey,
  Transaction,
  ComputeBudgetProgram,
  SystemProgram,
  StakeProgram,
  AddressLookupTableProgram,
  TransactionInstruction,
} from '@solana/web3.js';

export const sources = Object.freeze({
  'pump-creator': 'pump-creator-fees',
  'raydium-creator': 'raydium-cpmm-creator',
  'lut-close': 'lookup-table-authority',
  'buffer-close': 'program-buffers',
  'stake-withdraw': 'stake-withdraw-authority',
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
