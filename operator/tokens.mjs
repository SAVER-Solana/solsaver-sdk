// Token-account building blocks shared by the claims that pay out in tokens (save.mjs, kamino.mjs
// and order-books.mjs): reading accounts strictly, and the exact instructions the server also builds.
// The classic token program is the default; only kamino.mjs passes Token-2022.
import {
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from '@solana/web3.js';
import { address, natural, need } from './verify.mjs';

export const TOKEN = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
export const TOKEN_2022 = address(
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
);
export const ATA = address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
export const NATIVE = 'So11111111111111111111111111111111111111112';

/** The bytes of an account, or ACCOUNT_CHANGED: an ordinary reason to leave a deposit alone. Without a
 * size, any size passes: Token-2022 accounts carry extensions. */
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
    (size === undefined || d.length === size) &&
      d.toString('base64') === row.data[0],
    'ACCOUNT_CHANGED',
  );
  return d;
}
export const pk = (d, i) => new PublicKey(d.subarray(i, i + 32));
export const associated = (wallet, mint, program = TOKEN) =>
  PublicKey.findProgramAddressSync(
    [wallet.toBuffer(), program.toBuffer(), mint.toBuffer()],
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
/** A token account of `owner` for `mint` that is not frozen. */
export function held(row, mint, owner, program = TOKEN) {
  const modern = !program.equals(TOKEN),
    d = read(row, program, modern ? undefined : 165);
  // Byte 165 of a Token-2022 account with extensions says what it is: 2 is a token account.
  if (modern)
    need(
      d.length === 165 || (d.length > 165 && d[165] === 2),
      'ACCOUNT_CHANGED',
    );
  need(
    pk(d, 0).equals(mint) && pk(d, 32).equals(owner) && d[108] === 1,
    'ACCOUNT_CHANGED',
  );
  return d.readBigUInt64LE(64);
}
/** Opens a token account for `who`, paid by `payer`. Idempotent: nothing happens when it exists. */
export const create = (payer, who, target, mint, idempotent, program = TOKEN) =>
  ix(
    ATA,
    [
      [payer, true, true],
      [target, true],
      [who],
      [mint],
      [SystemProgram.programId],
      [program],
    ],
    idempotent ? Buffer.from([1]) : Buffer.alloc(0),
  );
/** TransferChecked. From an account to itself it moves nothing and fails below `n`. */
export function transfer(
  owner,
  source,
  mint,
  target,
  n,
  decimals,
  program = TOKEN,
) {
  const d = Buffer.alloc(10);
  d[0] = 12;
  d.writeBigUInt64LE(n, 1);
  d[9] = decimals;
  return ix(
    program,
    [[source, true], [mint], [target, true], [owner, false, true]],
    d,
  );
}
/** TransferCheckedWithFee (Token-2022), for a mint whose transfer fee is zero now. */
export function transferWithFee(owner, source, mint, target, n, decimals) {
  const d = Buffer.alloc(19);
  d[0] = 26;
  d[1] = 1;
  d.writeBigUInt64LE(n, 2);
  d[10] = decimals;
  return ix(
    TOKEN_2022,
    [[source, true], [mint], [target, true], [owner, false, true]],
    d,
  );
}
/** Whether a Token-2022 mint carries the transfer-fee extension, whatever the fee is. */
export function transferFeeSet(row) {
  const d = read(row, TOKEN_2022);
  // Extensions follow byte 166 as type, length, value.
  for (let i = 166; i + 4 <= d.length; i += 4 + d.readUInt16LE(i + 2)) {
    const type = d.readUInt16LE(i);
    if (type === 1) return true;
    if (type === 0) break;
  }
  return false;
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
