// Withdrawing a deposit from Save (formerly Solend) with a key on this computer. Save's website goes
// offline on 1 March 2027. The server proposes the transaction; this file reads the deposit from the
// caller's own RPC, rebuilds every instruction and compares the bytes. It accepts one deposit that
// has no loan, paid to the wallet's own token account, with the service share taken only from what
// the withdrawal pays out. The transaction itself fails if the wallet would receive less than shown.
import {
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js';
import { address, natural, need } from './verify.mjs';

const SAVE = address('So1endDq2YkqhipRh3WViPa8hdiSpxWy6z3Z6tMCpAo');
const TOKEN = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const ATA = address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const NATIVE = 'So11111111111111111111111111111111111111112';
const WAD = 10n ** 18n;
/** Interest added between the review and the transaction. More than this is not interest. */
const growth = (n) => n / 100n + 1000n;

/** The bytes of an account, or ACCOUNT_CHANGED: an ordinary reason to leave a deposit alone. */
function read(row, owner, size) {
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
const pk = (d, i) => new PublicKey(d.subarray(i, i + 32));
const u128 = (d, i) => d.readBigUInt64LE(i) + (d.readBigUInt64LE(i + 8) << 64n);
const associated = (wallet, mint) =>
  PublicKey.findProgramAddressSync(
    [wallet.toBuffer(), TOKEN.toBuffer(), mint.toBuffer()],
    ATA,
  )[0];
function ix(programId, keys, data) {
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
function held(row, mint, owner) {
  const d = read(row, TOKEN, 165);
  need(
    pk(d, 0).equals(mint) && pk(d, 32).equals(owner) && d[108] === 1,
    'ACCOUNT_CHANGED',
  );
  return d.readBigUInt64LE(64);
}
function readReserve(row) {
  const d = read(row, SAVE, 619);
  need(d[0] === 1, 'ACCOUNT_CHANGED');
  const supply = d.readBigUInt64LE(259),
    total = d.readBigUInt64LE(171) * WAD + u128(d, 179) - u128(d, 373);
  need(supply > 0n && total >= 0n, 'ACCOUNT_CHANGED');
  return {
    market: pk(d, 10),
    mint: pk(d, 42),
    decimals: d[74],
    vault: pk(d, 75),
    receiptMint: pk(d, 227),
    receiptVault: pk(d, 267),
    /** What these receipts are worth, before the interest since the reserve was last updated. */
    value: (units) => (units * total) / (WAD * supply),
  };
}
function readPosition(row) {
  const d = read(row, SAVE, 1300);
  need(d[0] === 1 && d[202] * 88 + d[203] * 112 <= 1096, 'ACCOUNT_CHANGED');
  return {
    market: pk(d, 10),
    owner: pk(d, 42),
    borrows: d[203],
    deposits: Array.from({ length: d[202] }, (_, i) => ({
      reserve: String(pk(d, 204 + 88 * i)),
      units: d.readBigUInt64LE(236 + 88 * i),
    })),
  };
}

/** The addresses to read, found from the deposit itself. `load` returns accounts on the caller's RPC. */
export async function saveKeys({ wallet, serviceWallet, claim }, load) {
  const user = address(wallet),
    account = address(claim.account),
    reserveKey = address(claim.reserve),
    [reserveRow] = await load([claim.reserve]),
    reserve = readReserve(reserveRow),
    [marketRow] = await load([String(reserve.market)]),
    market = read(marketRow, SAVE, 290);
  need(market[0] === 1 && pk(market, 66).equals(TOKEN), 'ACCOUNT_CHANGED');
  const k = {
    user,
    account,
    reserve: reserveKey,
    market: reserve.market,
    authority: PublicKey.createProgramAddressSync(
      [reserve.market.toBuffer(), Buffer.from([market[1]])],
      SAVE,
    ),
    destination: associated(user, reserve.mint),
    service: associated(address(serviceWallet), reserve.mint),
    // A position first pays its receipts here; the account is closed again if it was not there.
    receipts: associated(user, reserve.receiptMint),
  };
  return {
    ...k,
    list: [
      wallet,
      serviceWallet,
      claim.account,
      ...[k.reserve, k.destination, k.service, k.receipts].map(String),
    ],
  };
}

/** Rebuilds the whole transaction from `rows` (in the order of `keys.list`) and compares its bytes. */
export function saveAction(p, plan, keys, rows, rent, fee) {
  const { user, account, reserve: reserveKey, destination, service } = keys,
    receipt = p.claim.receipt === true,
    [, , source, reserveRow, destinationRow, serviceRow, receiptsRow] = rows,
    reserve = readReserve(reserveRow),
    position = receipt ? null : readPosition(source);
  need(reserve.market.equals(keys.market), 'ACCOUNT_CHANGED');
  if (position) {
    need(position.borrows === 0, 'SAVE_LOAN');
    need(
      position.owner.equals(user) && position.market.equals(reserve.market),
      'ACCOUNT_CHANGED',
    );
  }
  const own = position
    ? (position.deposits.find((d) => d.reserve === String(reserveKey))?.units ??
      0n)
    : held(source, reserve.receiptMint, user);
  need(own > 0n, 'ACCOUNT_CHANGED');
  const openingRaw = destinationRow
      ? held(destinationRow, reserve.mint, user)
      : 0n,
    asset = plan.assets?.[0];
  need(
    plan.wallet === p.wallet &&
      plan.serviceWallet === p.serviceWallet &&
      plan.kind === 'save-withdraw' &&
      plan.feeMode === 'claimed-tokens' &&
      !plan.advanceLamports &&
      !plan.sponsored &&
      plan.serviceFeeBps === p.feeBps &&
      plan.accounts?.length === (receipt ? 1 : 2) &&
      plan.accounts[0] === p.claim.account &&
      (receipt || plan.accounts[1] === p.claim.reserve) &&
      plan.assets?.length === 1 &&
      [asset.claimedRaw, asset.customerNetRaw].every(
        (n) => typeof n === 'string' && /^[1-9][0-9]{0,18}$/.test(n),
      ),
  );
  const claimed = BigInt(asset.claimedRaw),
    cut = (claimed * BigInt(p.feeBps)) / 10000n,
    net = claimed - cut;
  need(
    asset.mint === String(reserve.mint) &&
      asset.program === String(TOKEN) &&
      asset.decimals === reserve.decimals &&
      asset.userAccount === String(destination) &&
      asset.serviceAccount === String(service) &&
      asset.customerNetRaw === String(net) &&
      asset.serviceDebitRaw === String(cut) &&
      asset.serviceNetRaw === String(cut) &&
      asset.serviceTransferFeeRaw === '0',
  );
  const deposits =
    (destinationRow ? 0 : rent) + (cut > 0n && !serviceRow ? rent : 0);
  need(
    natural(fee) && fee >= 5000 && fee <= p.maxNetworkLamports,
    'NETWORK_LIMIT',
  );
  need(natural(rent) && rent > 0 && rent <= 3000000, 'RPC_FAILED');
  // A token account opened or closed since the proposal changes what has to be deposited.
  need(plan.accountDepositLamports === deposits, 'ACCOUNT_CHANGED');
  need(
    plan.networkFeeLamports === fee &&
      plan.customerSolChangeLamports === -fee - deposits,
  );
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
  const wire = Buffer.from(plan.transaction, 'base64');
  need(wire.length <= 1232 && wire.toString('base64') === plan.transaction);
  const original = Transaction.from(wire),
    proposed = original.instructions.filter((i) => i.programId.equals(SAVE));
  // Only how much to withdraw is taken from the proposal, never more than this deposit holds. Less
  // is proposed when the pool is lent out; what is not withdrawn stays in the deposit.
  need(proposed.length === 1 && proposed[0].data.length === 9);
  const amount = proposed[0].data.readBigUInt64LE(1);
  need(amount > 0n && amount <= own);
  // The last instruction pins the balance after the withdrawal. If the wallet received or spent the
  // same token since the proposal, the pin is out of date: an ordinary reason to ask again later.
  const pin = original.instructions.at(-1);
  need(
    pin.programId.equals(TOKEN) &&
      pin.data.length === 10 &&
      [0, 2].every((i) => pin.keys[i]?.pubkey.equals(destination)),
    'MESSAGE_CHANGED',
  );
  need(pin.data.readBigUInt64LE(1) === openingRaw + net, 'ACCOUNT_CHANGED');
  const create = (who, target, mint, idempotent) =>
      ix(
        ATA,
        [
          [user, true, true],
          [target, true],
          [who],
          [mint],
          [SystemProgram.programId],
          [TOKEN],
        ],
        idempotent ? Buffer.from([1]) : Buffer.alloc(0),
      ),
    transfer = (target, n) => {
      const d = Buffer.alloc(10);
      d[0] = 12;
      d.writeBigUInt64LE(n, 1);
      d[9] = reserve.decimals;
      return ix(
        TOKEN,
        [
          [destination, true],
          [reserve.mint],
          [target, true],
          [user, false, true],
        ],
        d,
      );
    },
    withdraw = (tag, list) => {
      const d = Buffer.alloc(9);
      d[0] = tag;
      d.writeBigUInt64LE(amount, 1);
      return ix(SAVE, list, d);
    },
    opened = position !== null && !receiptsRow;
  // Receipts the wallet already holds must stay as they are.
  if (position && receiptsRow) held(receiptsRow, reserve.receiptMint, user);
  const instructions = [
    create(user, destination, reserve.mint, true),
    ...(opened
      ? [create(user, keys.receipts, reserve.receiptMint, false)]
      : []),
    position
      ? withdraw(15, [
          [reserve.receiptVault, true],
          [keys.receipts, true],
          [reserveKey, true],
          [account, true],
          [reserve.market, true],
          [keys.authority],
          [destination, true],
          [reserve.receiptMint, true],
          [reserve.vault, true],
          [user, false, true],
          [user, false, true],
          [TOKEN],
          ...position.deposits.map((d) => [address(d.reserve), true]),
        ])
      : withdraw(5, [
          [account, true],
          [destination, true],
          [reserveKey, true],
          [reserve.receiptMint, true],
          [reserve.vault, true],
          [reserve.market, true],
          [keys.authority],
          [user, false, true],
          [TOKEN],
        ]),
    ...(opened
      ? [
          ix(
            TOKEN,
            [
              [keys.receipts, true],
              [user, true],
              [user, false, true],
            ],
            Buffer.from([9]),
          ),
        ]
      : []),
    ...(cut
      ? [
          create(address(p.serviceWallet), service, reserve.mint, true),
          transfer(service, cut),
        ]
      : []),
    // Moves nothing: it fails the whole transaction when less than the reviewed amount arrived.
    transfer(destination, openingRaw + net),
  ];
  const tx = new Transaction({
    feePayer: user,
    recentBlockhash: original.recentBlockhash,
  }).add(
    ComputeBudgetProgram.setComputeUnitLimit({ units }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: price }),
    ...instructions,
  );
  need(
    tx
      .serialize({ requireAllSignatures: false, verifySignatures: false })
      .equals(wire) && tx.signatures.length === 1,
    'MESSAGE_CHANGED',
  );
  return {
    tx,
    deposits,
    partial: amount < own,
    result: {
      mint: String(reserve.mint),
      decimals: reserve.decimals,
      netRaw: String(net),
      serviceRaw: String(cut),
      depositLamports: deposits,
      partial: amount < own,
    },
    /** True when the simulation changes only this deposit and pays what was reviewed. */
    matches(now, after) {
      const native = String(reserve.mint) === NATIVE;
      if (
        after[0]?.lamports !== now[0]?.lamports - fee - deposits ||
        after[1]?.lamports !== now[1]?.lamports ||
        !after[4] ||
        (cut > 0n && !after[5])
      )
        return false;
      const arrived =
          held(after[4], reserve.mint, user) -
          (now[4] ? held(now[4], reserve.mint, user) : 0n),
        recipient = address(p.serviceWallet),
        share = cut
          ? held(after[5], reserve.mint, recipient) -
            (now[5] ? held(now[5], reserve.mint, recipient) : 0n)
          : 0n;
      if (arrived < net || arrived > net + growth(claimed) || share !== cut)
        return false;
      // Nothing else about an existing receiving account changes, such as its owner or a delegate.
      if (now[4]) {
        const expected = read(now[4], TOKEN, 165);
        expected.writeBigUInt64LE(expected.readBigUInt64LE(64) + arrived, 64);
        if (
          !expected.equals(read(after[4], TOKEN, 165)) ||
          after[4].lamports !== now[4].lamports + (native ? Number(arrived) : 0)
        )
          return false;
      }
      let left;
      if (position) {
        const old = readPosition(now[2]),
          next = readPosition(after[2]),
          others = (r) =>
            r.deposits
              .filter((d) => d.reserve !== String(reserveKey))
              .map((d) => d.reserve + ':' + d.units)
              .join();
        const units_ = (r) =>
          r.deposits.find((d) => d.reserve === String(reserveKey))?.units ?? 0n;
        left = units_(old) - units_(next);
        if (
          !next.owner.equals(user) ||
          !next.market.equals(old.market) ||
          next.borrows !== 0 ||
          others(next) !== others(old) ||
          after[2].lamports !== now[2].lamports ||
          (opened
            ? after[6] !== null && after[6]?.lamports !== 0
            : after[6]?.lamports !== now[6]?.lamports ||
              after[6]?.data?.[0] !== now[6]?.data?.[0])
        )
          return false;
      } else
        left =
          held(now[2], reserve.receiptMint, user) -
          held(after[2], reserve.receiptMint, user);
      return (
        left > 0n &&
        left <= amount &&
        // At least what Save's own books say these receipts are worth, less rounding.
        arrived + share + 1n >= readReserve(now[3]).value(left)
      );
    },
  };
}
