// Withdrawing a deposit from Kamino Lend with a key on this computer. The server proposes the
// transaction; this file reads the position and its pool from the caller's own RPC, rebuilds every
// instruction and compares the bytes. It accepts one deposit of a position without a loan, paid to
// the wallet's own token account, with the service share taken only from what the withdrawal pays
// out. When the last deposit leaves, Kamino closes the position and its SOL returns to the wallet.
// The transaction itself fails if the wallet would receive less than shown.
import { createHash } from 'node:crypto';
import {
  ComputeBudgetProgram,
  PublicKey,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  Transaction,
} from '@solana/web3.js';
import { address, natural, need } from './verify.mjs';
import {
  NATIVE,
  TOKEN,
  TOKEN_2022,
  associated,
  create,
  held,
  ix,
  networkFee,
  pk,
  read,
  transfer,
  transferFeeSet,
  transferWithFee,
} from './tokens.mjs';

const LEND = address('KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD');
const FARMS = address('FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr');
const SCALE = 60n;
const MAX_DEPOSITS = 6;
/** A Token-2022 account can be larger than a classic one. Its exact deposit is checked in the simulation. */
const MAX_ACCOUNT_DEPOSIT = 4_000_000;
/** Interest added between the review and the transaction. More than this is not interest. */
const growth = (n) => n / 100n + 1000n;
const sha = (name) => createHash('sha256').update(name).digest().subarray(0, 8);
const POSITION_TAG = sha('account:Obligation'),
  POOL_TAG = sha('account:Reserve'),
  // The one argument is true: interest only, no prices. Without a loan none is needed.
  REFRESH_POOLS = Buffer.concat([
    sha('global:refresh_reserves_batch'),
    Buffer.from([1]),
  ]),
  REFRESH_POSITION = sha('global:refresh_obligation'),
  WITHDRAW = sha(
    'global:withdraw_obligation_collateral_and_redeem_reserve_collateral_v2',
  );

const u64 = (d, i) => d.readBigUInt64LE(i);
const u128 = (d, i) => u64(d, i) + (u64(d, i + 8) << 64n);
const isSet = (key) => !key.equals(PublicKey.default);
const gone = (row) => row === null || row?.lamports === 0;
function readPool(row) {
  const d = read(row, LEND, 8624);
  need(
    d.subarray(0, 8).equals(POOL_TAG) && u64(d, 8) === 1n,
    'ACCOUNT_CHANGED',
  );
  const supply = u64(d, 2592),
    // Free and lent out, less the fees that belong to Kamino and referrers.
    total =
      (u64(d, 224) << SCALE) +
      u128(d, 232) -
      u128(d, 344) -
      u128(d, 360) -
      u128(d, 376),
    program = pk(d, 408);
  need(
    supply > 0n &&
      total >= 0n &&
      (program.equals(TOKEN) || program.equals(TOKEN_2022)),
    'ACCOUNT_CHANGED',
  );
  return {
    market: pk(d, 32),
    farm: isSet(pk(d, 64)) ? pk(d, 64) : null,
    mint: pk(d, 128),
    vault: pk(d, 160),
    decimals: Number(u64(d, 272)),
    program,
    receiptMint: pk(d, 2560),
    receiptVault: pk(d, 2600),
    /** What these receipts are worth, before the interest since the pool was last updated. */
    value: (units) => (units * total) / (supply << SCALE),
  };
}
function readPosition(row) {
  const d = read(row, LEND, 3344);
  need(d.subarray(0, 8).equals(POSITION_TAG), 'ACCOUNT_CHANGED');
  return {
    market: pk(d, 32),
    owner: pk(d, 64),
    loan: d[2287] !== 0,
    moving: d[2324] !== 0,
    deposits: Array.from({ length: 8 }, (_, i) => ({
      reserve: pk(d, 96 + 136 * i),
      units: u64(d, 128 + 136 * i),
    })).filter((x) => isSet(x.reserve)),
  };
}
const unitsOf = (position, reserve) =>
  position.deposits.find((d) => d.reserve.equals(reserve))?.units ?? 0n;
const others = (position, reserve) =>
  position.deposits
    .filter((d) => !d.reserve.equals(reserve))
    .map((d) => d.reserve + ':' + d.units)
    .join();

/** The addresses to read, found from the pool itself. `load` returns accounts on the caller's RPC. */
export async function kaminoKeys({ wallet, serviceWallet, claim }, load) {
  const user = address(wallet),
    account = address(claim.account),
    reserve = address(claim.reserve),
    [row] = await load([claim.reserve]),
    pool = readPool(row),
    k = {
      user,
      account,
      reserve,
      authority: PublicKey.findProgramAddressSync(
        [Buffer.from('lma'), pool.market.toBuffer()],
        LEND,
      )[0],
      mint: pool.mint,
      destination: associated(user, pool.mint, pool.program),
      service: associated(address(serviceWallet), pool.mint, pool.program),
    };
  return {
    ...k,
    list: [
      wallet,
      serviceWallet,
      claim.account,
      ...[reserve, k.destination, k.service, k.mint].map(String),
    ],
  };
}

/** Rebuilds the whole transaction from `rows` (in the order of `keys.list`) and compares its bytes. */
export function kaminoAction(p, plan, keys, rows, rent, fee) {
  const { user, account, reserve, destination, service } = keys,
    [, , positionRow, poolRow, destinationRow, serviceRow, mintRow] = rows,
    pool = readPool(poolRow),
    position = readPosition(positionRow),
    token = pool.program,
    modern = token.equals(TOKEN_2022);
  need(!position.loan, 'KAMINO_LOAN');
  need(
    position.owner.equals(user) &&
      position.market.equals(pool.market) &&
      !position.moving &&
      position.deposits.length <= MAX_DEPOSITS &&
      pool.mint.equals(keys.mint),
    'ACCOUNT_CHANGED',
  );
  const own = unitsOf(position, reserve);
  need(own > 0n, 'ACCOUNT_CHANGED');
  const openingRaw = destinationRow
      ? held(destinationRow, pool.mint, user, token)
      : 0n,
    asset = plan.assets?.[0];
  if (serviceRow) held(serviceRow, pool.mint, address(p.serviceWallet), token);
  need(
    plan.wallet === p.wallet &&
      plan.serviceWallet === p.serviceWallet &&
      plan.kind === 'kamino-withdraw' &&
      plan.feeMode === 'claimed-tokens' &&
      !plan.advanceLamports &&
      !plan.sponsored &&
      plan.serviceFeeBps === p.feeBps &&
      plan.accounts?.length === 2 &&
      plan.accounts[0] === p.claim.account &&
      plan.accounts[1] === p.claim.reserve &&
      plan.assets?.length === 1 &&
      [asset.claimedRaw, asset.customerNetRaw].every(
        (n) => typeof n === 'string' && /^[1-9][0-9]{0,18}$/.test(n),
      ),
  );
  const claimed = BigInt(asset.claimedRaw),
    cut = (claimed * BigInt(p.feeBps)) / 10000n,
    net = claimed - cut;
  need(
    asset.mint === String(pool.mint) &&
      asset.program === String(token) &&
      asset.decimals === pool.decimals &&
      asset.userAccount === String(destination) &&
      asset.serviceAccount === String(service) &&
      asset.customerNetRaw === String(net) &&
      asset.serviceDebitRaw === String(cut) &&
      asset.serviceNetRaw === String(cut) &&
      asset.serviceTransferFeeRaw === '0',
  );
  const opened = (destinationRow ? 0 : 1) + (cut > 0n && !serviceRow ? 1 : 0);
  need(
    natural(fee) && fee >= 5000 && fee <= p.maxNetworkLamports,
    'NETWORK_LIMIT',
  );
  need(natural(rent) && rent > 0 && rent <= 3000000, 'RPC_FAILED');
  // A token account opened or closed since the proposal changes what has to be deposited.
  const deposits = plan.accountDepositLamports;
  need(
    modern
      ? natural(deposits) &&
          deposits >= opened * rent &&
          deposits <= opened * MAX_ACCOUNT_DEPOSIT
      : deposits === opened * rent,
    'ACCOUNT_CHANGED',
  );
  const units = plan.computeUnitLimit,
    price = plan.computeUnitPriceMicroLamports;
  need(
    natural(units) &&
      units > 0 &&
      units <= 1400000 &&
      natural(price) &&
      networkFee(units, price) === BigInt(fee),
  );
  const wire = Buffer.from(plan.transaction, 'base64');
  need(wire.length <= 1232 && wire.toString('base64') === plan.transaction);
  const original = Transaction.from(wire),
    proposed = original.instructions.filter(
      (i) => i.programId.equals(LEND) && i.data.subarray(0, 8).equals(WITHDRAW),
    );
  // Only how much to withdraw is taken from the proposal, never more than this deposit holds. Less
  // is proposed when the pool is lent out; what is not withdrawn stays in the position.
  need(proposed.length === 1 && proposed[0].data.length === 16);
  const amount = u64(proposed[0].data, 8);
  need(amount > 0n && amount <= own);
  const closes = position.deposits.length === 1 && amount === own,
    returned = closes ? positionRow.lamports : 0;
  need(
    plan.networkFeeLamports === fee &&
      (plan.returnedLamports ?? 0) === returned &&
      plan.customerSolChangeLamports === returned - fee - deposits,
  );
  // The last instruction pins the balance after the withdrawal. If the wallet received or spent the
  // same token since the proposal, the pin is out of date: an ordinary reason to ask again later.
  const pin = original.instructions.at(-1);
  need(
    pin.programId.equals(token) &&
      pin.data.length === 10 &&
      [0, 2].every((i) => pin.keys[i]?.pubkey.equals(destination)),
    'MESSAGE_CHANGED',
  );
  need(u64(pin.data, 1) === openingRaw + net, 'ACCOUNT_CHANGED');
  const data = Buffer.alloc(8);
  data.writeBigUInt64LE(amount);
  const farmAccount =
      pool.farm &&
      PublicKey.findProgramAddressSync(
        [Buffer.from('user'), pool.farm.toBuffer(), account.toBuffer()],
        FARMS,
      )[0],
    pay = (target, n, program = token) =>
      transfer(user, destination, pool.mint, target, n, pool.decimals, program);
  const instructions = [
    create(user, user, destination, pool.mint, true, token),
    ix(
      LEND,
      position.deposits.flatMap((d) => [[d.reserve, true], [pool.market]]),
      REFRESH_POOLS,
    ),
    ix(
      LEND,
      [
        [pool.market],
        [account, true],
        ...position.deposits.map((d) => [d.reserve, true]),
      ],
      REFRESH_POSITION,
    ),
    ix(
      LEND,
      [
        [user, true, true],
        [account, true],
        [pool.market],
        [keys.authority],
        [reserve, true],
        [pool.mint],
        [pool.receiptVault, true],
        [pool.receiptMint, true],
        [pool.vault, true],
        [destination, true],
        // An account this instruction no longer uses.
        [LEND],
        [TOKEN],
        [token],
        [SYSVAR_INSTRUCTIONS_PUBKEY],
        farmAccount ? [farmAccount, true] : [LEND],
        pool.farm ? [pool.farm, true] : [LEND],
        [FARMS],
      ],
      Buffer.concat([WITHDRAW, data]),
    ),
    ...(cut
      ? [
          create(
            user,
            address(p.serviceWallet),
            service,
            pool.mint,
            true,
            token,
          ),
          modern && transferFeeSet(mintRow)
            ? transferWithFee(
                user,
                destination,
                pool.mint,
                service,
                cut,
                pool.decimals,
              )
            : pay(service, cut),
        ]
      : []),
    // Moves nothing: it fails the whole transaction when less than the reviewed amount arrived.
    pay(destination, openingRaw + net),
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
    result: {
      mint: String(pool.mint),
      decimals: pool.decimals,
      netRaw: String(net),
      serviceRaw: String(cut),
      depositLamports: deposits,
      returnedLamports: returned,
      partial: amount < own,
    },
    /** True when the simulation changes only this deposit and pays what was reviewed. */
    matches(now, after) {
      const native = String(pool.mint) === NATIVE;
      if (
        after[0]?.lamports !== now[0]?.lamports + returned - fee - deposits ||
        (after[1]?.lamports ?? 0) !== (now[1]?.lamports ?? 0) ||
        !after[4] ||
        (cut > 0n && !after[5])
      )
        return false;
      const recipient = address(p.serviceWallet),
        credit = (i, who) =>
          held(after[i], pool.mint, who, token) -
          (now[i] ? held(now[i], pool.mint, who, token) : 0n),
        arrived = credit(4, user),
        share = cut ? credit(5, recipient) : 0n;
      if (arrived < net || arrived > net + growth(claimed) || share !== cut)
        return false;
      // Nothing else about an existing receiving account changes, such as its owner or a delegate.
      if (now[4]) {
        const expected = read(now[4], token);
        expected.writeBigUInt64LE(u64(expected, 64) + arrived, 64);
        if (
          !expected.equals(read(after[4], token)) ||
          after[4].lamports !== now[4].lamports + (native ? Number(arrived) : 0)
        )
          return false;
      }
      const old = readPosition(now[2]);
      // Retry reads may be newer than the snapshot used to build the plan.
      // A closed position has no post-state in which to check the loan or owner.
      if (
        old.loan ||
        old.moving ||
        !old.owner.equals(user) ||
        !old.market.equals(pool.market) ||
        old.deposits.length !== position.deposits.length ||
        others(old, reserve) !== others(position, reserve) ||
        unitsOf(old, reserve) !== own
      )
        return false;
      if (closes) {
        // Only an emptied position may close, and it held nothing but this deposit.
        if (
          !gone(after[2]) ||
          now[2].lamports !== returned ||
          old.deposits.length !== 1 ||
          unitsOf(old, reserve) !== amount
        )
          return false;
      } else {
        if (gone(after[2])) return false;
        const next = readPosition(after[2]);
        if (
          !next.owner.equals(user) ||
          !next.market.equals(old.market) ||
          next.loan ||
          next.moving ||
          others(next, reserve) !== others(old, reserve) ||
          unitsOf(old, reserve) - unitsOf(next, reserve) !== amount ||
          after[2].lamports !== now[2].lamports
        )
          return false;
      }
      // At least what Kamino's own books say these receipts are worth, less rounding.
      return arrived + share + 1n >= readPool(now[3]).value(amount);
    },
  };
}
