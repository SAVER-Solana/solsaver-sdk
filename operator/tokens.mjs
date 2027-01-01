// Token-account building blocks shared by the claims that pay out in tokens (save.mjs and
// order-books.mjs): reading accounts strictly, and the exact instructions the server also builds.
import {
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from '@solana/web3.js';
import { address, natural, need } from './verify.mjs';

export const TOKEN = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
export const ATA = address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
export const NATIVE = 'So11111111111111111111111111111111111111112';

/** The bytes of an account, or ACCOUNT_CHANGED: an ordinary reason to leave a deposit alone. */
export function read(row, owner, size) {
  need(
    row?.owner === String(owner) &&
      row.executable === false &&
      natural(row.lamports) &&
      row.data?.[1] === 'base64',
    'ACCOUNT_CHANGED',
  );
  const d = Buffer.from(row.data[0], 'base64');
  need(
    d.length === size && d.toString('base64') === row.data[0],
    'ACCOUNT_CHANGED',
  );
  return d;
}
export const pk = (d, i) => new PublicKey(d.subarray(i, i + 32));
export const associated = (wallet, mint) =>
  PublicKey.findProgramAddressSync(
    [wallet.toBuffer(), TOKEN.toBuffer(), mint.toBuffer()],
    ATA,
  )[0];
export function ix(programId, keys, data) {
  return new TransactionInstruction({
    programId,
    data,
    keys: keys.map(([pubkey, isWritable = false, isSigner = false]) => ({
      pubkey,
      isWritable,
      isSigner,
    })),
  });
}
/** A classic token account of `owner` for `mint` that is not frozen. */
export function held(row, mint, owner) {
  const d = read(row, TOKEN, 165);
  need(
    pk(d, 0).equals(mint) && pk(d, 32).equals(owner) && d[108] === 1,
    'ACCOUNT_CHANGED',
  );
  return d.readBigUInt64LE(64);
}
/** Opens a token account for `who`, paid by `payer`. Idempotent: nothing happens when it exists. */
export const create = (payer, who, target, mint, idempotent) =>
  ix(
    ATA,
    [
      [payer, true, true],
      [target, true],
      [who],
      [mint],
      [SystemProgram.programId],
      [TOKEN],
    ],
    idempotent ? Buffer.from([1]) : Buffer.alloc(0),
  );
/** TransferChecked. From an account to itself it moves nothing and fails below `n`. */
export function transfer(owner, source, mint, target, n, decimals) {
  const d = Buffer.alloc(10);
  d[0] = 12;
  d.writeBigUInt64LE(n, 1);
  d[9] = decimals;
  return ix(
    TOKEN,
    [[source, true], [mint], [target, true], [owner, false, true]],
    d,
  );
}
/** Closes an empty token account; its SOL goes back to the owner. */
export const close = (owner, target) =>
  ix(
    TOKEN,
    [
      [target, true],
      [owner, true],
      [owner, false, true],
    ],
    Buffer.from([9]),
  );
/** The network fee that a limit and a price add up to, with one signature. */
export const networkFee = (units, price) =>
  5000n + (BigInt(units) * BigInt(price) + 999999n) / 1000000n;
