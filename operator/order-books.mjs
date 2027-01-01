// Collecting tokens left on Serum v3 and OpenBook v1 with a key on this computer. A trade there paid
// out to an account at the market; "settle" moves the tokens home. The server proposes the
// transaction; this file reads the account and its market from the caller's own RPC, rebuilds every
// instruction and compares the bytes. One account per transaction: open orders are cancelled, the
// whole balance goes to the wallet's own token accounts, and the service share is taken only from it.
import { ComputeBudgetProgram, PublicKey, Transaction } from '@solana/web3.js';
import { address, natural, need } from './verify.mjs';
import {
  NATIVE,
  TOKEN,
  associated,
  close,
  create,
  held,
  ix,
  networkFee,
  pk,
  read,
  transfer,
} from './tokens.mjs';

const PROGRAMS = {
  'serum-v3': address('9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin'),
  'openbook-v1': address('srmqPvymJeFKQ4zGQed1GFppgkRHL9kaELCbyksJtPX'),
};
const MAX_CANCELS = 6;
const u64 = (d, i) => d.readBigUInt64LE(i);
/** An account of the market program: "serum" first, "padding" last, and these flags exactly. */
function framed(row, program, size, flags) {
  const d = read(row, program, size);
  need(
    d.subarray(0, 5).toString() === 'serum' &&
      d.subarray(-7).toString() === 'padding' &&
      u64(d, 5) === flags,
    'ACCOUNT_CHANGED',
  );
  return d;
}
function readOrders(row, program) {
  const d = framed(row, program, 3228, 5n),
    orders = [];
  const bit = (offset, slot) => (d[offset + (slot >> 3)] >> (slot & 7)) & 1;
  for (let slot = 0; slot < 128; slot++)
    if (!bit(109, slot))
      orders.push({
        bid: bit(125, slot) === 1,
        id: d.subarray(141 + slot * 16, 157 + slot * 16),
      });
  return {
    market: pk(d, 13),
    owner: pk(d, 45),
    free: [u64(d, 77), u64(d, 93)],
    total: [u64(d, 85), u64(d, 101)],
    orders,
  };
}
function readMarket(row, program, key) {
  const d = framed(row, program, 388, 3n);
  need(pk(d, 13).equals(key), 'ACCOUNT_CHANGED');
  return {
    signer: PublicKey.createProgramAddressSync(
      [key.toBuffer(), d.subarray(45, 53)],
      program,
    ),
    mints: [pk(d, 53), pk(d, 85)],
    vaults: [pk(d, 117), pk(d, 165)],
    events: pk(d, 253),
    bids: pk(d, 285),
    asks: pk(d, 317),
  };
}

/** The addresses to read, found from the account itself. `load` returns accounts on the caller's RPC. */
export async function orderBookKeys({ wallet, serviceWallet, claim }, load) {
  const program = Object.hasOwn(PROGRAMS, claim.source)
    ? PROGRAMS[claim.source]
    : undefined;
  need(program);
  const user = address(wallet),
    account = address(claim.account),
    [row] = await load([claim.account]),
    marketKey = readOrders(row, program).market,
    [marketRow] = await load([String(marketKey)]),
    market = readMarket(marketRow, program, marketKey),
    own = market.mints.map((mint) => associated(user, mint)),
    service = market.mints.map((mint) =>
      associated(address(serviceWallet), mint),
    );
  return {
    program,
    user,
    account,
    marketKey,
    own,
    service,
    list: [
      wallet,
      serviceWallet,
      claim.account,
      ...[marketKey, ...market.mints, ...market.vaults, ...own, ...service].map(
        String,
      ),
    ],
  };
}

/** Rebuilds the whole transaction from `rows` (in the order of `keys.list`) and compares its bytes. */
export function orderBookAction(p, plan, keys, rows, rent, fee) {
  const { program, user, account, marketKey, own, service } = keys,
    [, , ordersRow, marketRow, ...rest] = rows,
    pair = (from) => [rest[from], rest[from + 1]],
    [mintRows, ownRows, serviceRows] = [pair(0), pair(4), pair(6)],
    now = readOrders(ordersRow, program),
    market = readMarket(marketRow, program, marketKey);
  need(
    now.owner.equals(user) &&
      now.market.equals(marketKey) &&
      now.total.some((n) => n > 0n) &&
      now.orders.length <= MAX_CANCELS,
    'ACCOUNT_CHANGED',
  );
  need(
    plan.wallet === p.wallet &&
      plan.serviceWallet === p.serviceWallet &&
      plan.kind === 'openorders-settle' &&
      plan.feeMode === 'claimed-tokens' &&
      !plan.advanceLamports &&
      !plan.sponsored &&
      plan.serviceFeeBps === p.feeBps &&
      plan.accounts?.length === 1 &&
      plan.accounts[0] === p.claim.account,
  );
  // Both sides of the market; `paid` are those this account holds something in.
  const sides = [0, 1].map((i) => {
      const claimed = now.total[i],
        cut = (claimed * BigInt(p.feeBps)) / 10000n;
      return {
        i,
        mint: market.mints[i],
        own: own[i],
        service: service[i],
        claimed,
        cut,
        net: claimed - cut,
        opening: ownRows[i] ? held(ownRows[i], market.mints[i], user) : 0n,
      };
    }),
    paid = sides.filter((side) => side.claimed > 0n),
    idle = sides.filter((side) => side.claimed === 0n),
    opened = idle.filter((side) => !ownRows[side.i]),
    decimals = (side) => read(mintRows[side.i], TOKEN, 82)[44];
  // Another balance than the server saw: an ordinary change, asked again later.
  need(
    plan.assets?.length === paid.length &&
      paid.every(
        (side, n) => plan.assets[n].claimedRaw === String(side.claimed),
      ),
    'ACCOUNT_CHANGED',
  );
  paid.forEach((side, n) => {
    const asset = plan.assets[n];
    need(
      asset.mint === String(side.mint) &&
        asset.program === String(TOKEN) &&
        asset.decimals === decimals(side) &&
        asset.userAccount === String(side.own) &&
        asset.serviceAccount === String(side.service) &&
        asset.customerNetRaw === String(side.net) &&
        asset.serviceDebitRaw === String(side.cut) &&
        asset.serviceNetRaw === String(side.cut) &&
        asset.serviceTransferFeeRaw === '0',
    );
  });
  const deposits = paid.reduce(
    (sum, side) =>
      sum +
      (ownRows[side.i] ? 0 : rent) +
      (side.cut > 0n && !serviceRows[side.i] ? rent : 0),
    0,
  );
  need(
    natural(fee) && fee >= 5000 && fee <= p.maxNetworkLamports,
    'NETWORK_LIMIT',
  );
  need(natural(rent) && rent > 0 && rent <= 3000000, 'RPC_FAILED');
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
      networkFee(units, price) === BigInt(fee),
  );
  const wire = Buffer.from(plan.transaction, 'base64');
  need(wire.length <= 1232 && wire.toString('base64') === plan.transaction);
  const original = Transaction.from(wire);
  // The last instructions pin what the wallet ends with. If it received or spent the same token
  // since the proposal, the pin is out of date: an ordinary reason to ask again later.
  const pins = original.instructions.slice(-paid.length);
  need(
    pins.length === paid.length &&
      pins.every(
        (pin, n) =>
          pin.programId.equals(TOKEN) &&
          pin.data.length === 10 &&
          [0, 2].every((k) => pin.keys[k]?.pubkey.equals(paid[n].own)),
      ),
    'MESSAGE_CHANGED',
  );
  need(
    pins.every((pin, n) => u64(pin.data, 1) === paid[n].opening + paid[n].net),
    'ACCOUNT_CHANGED',
  );
  // Version byte 0, then the instruction number.
  const call = (tag, data, list) =>
    ix(program, list, Buffer.concat([Buffer.from([0, tag, 0, 0, 0]), data]));
  const tx = new Transaction({
    feePayer: user,
    recentBlockhash: original.recentBlockhash,
  }).add(
    ComputeBudgetProgram.setComputeUnitLimit({ units }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: price }),
    ...paid.map((side) => create(user, user, side.own, side.mint, true)),
    ...opened.map((side) => create(user, user, side.own, side.mint, false)),
    // CancelOrderV2: side (0 bid, 1 ask) and the order id.
    ...now.orders.map((order) =>
      call(
        11,
        Buffer.concat([Buffer.from([order.bid ? 0 : 1, 0, 0, 0]), order.id]),
        [
          [marketKey, true],
          [market.bids, true],
          [market.asks, true],
          [account, true],
          [user, false, true],
          [market.events, true],
        ],
      ),
    ),
    // ConsumeEvents: clears the slots of the cancelled orders when they are next in line.
    ...(now.orders.length
      ? [
          call(3, Buffer.from([now.orders.length, 0]), [
            [account, true],
            [marketKey, true],
            [market.events, true],
            [market.vaults[0]],
            [market.vaults[1]],
          ]),
        ]
      : []),
    // SettleFunds: everything this account holds.
    call(5, Buffer.alloc(0), [
      [marketKey, true],
      [account, true],
      [user, false, true],
      [market.vaults[0], true],
      [market.vaults[1], true],
      [own[0], true],
      [own[1], true],
      [market.signer],
      [TOKEN],
    ]),
    ...opened.map((side) => close(user, side.own)),
    ...paid.flatMap((side) =>
      side.cut
        ? [
            create(
              user,
              address(p.serviceWallet),
              side.service,
              side.mint,
              true,
            ),
            transfer(
              user,
              side.own,
              side.mint,
              side.service,
              side.cut,
              decimals(side),
            ),
          ]
        : [],
    ),
    // Moves nothing: it fails the whole transaction when less than the reviewed amount arrived.
    ...paid.map((side) =>
      transfer(
        user,
        side.own,
        side.mint,
        side.own,
        side.opening + side.net,
        decimals(side),
      ),
    ),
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
      source: p.claim.source,
      assets: paid.map((side) => ({
        mint: String(side.mint),
        decimals: decimals(side),
        netRaw: String(side.net),
        serviceRaw: String(side.cut),
      })),
      depositLamports: deposits,
    },
    /** True when the simulation empties only this account and pays what was reviewed. */
    matches(before, after) {
      const at = (list, from, i) => list[4 + from + i];
      const [old, next] = [before, after].map((list) =>
        readOrders(list[2], program),
      );
      if (
        after[0]?.lamports !== before[0]?.lamports - fee - deposits ||
        after[1]?.lamports !== before[1]?.lamports ||
        after[2].lamports !== before[2].lamports ||
        after[3]?.lamports !== before[3]?.lamports ||
        !next.owner.equals(user) ||
        !next.market.equals(marketKey) ||
        [...next.free, ...next.total].some((n) => n !== 0n) ||
        next.orders.length > old.orders.length ||
        [0, 1].some((i) => old.total[i] !== now.total[i])
      )
        return false;
      return sides.every((side) => {
        const vault = (list) =>
          held(at(list, 2, side.i), side.mint, market.signer);
        if (vault(before) - vault(after) !== side.claimed) return false;
        const [was, is] = [before, after].map((list) => at(list, 4, side.i));
        if (side.claimed === 0n)
          return was
            ? is?.lamports === was.lamports && is.data?.[0] === was.data?.[0]
            : !is || is.lamports === 0;
        const mine =
            held(is, side.mint, user) - (was ? held(was, side.mint, user) : 0n),
          recipient = address(p.serviceWallet),
          share = side.cut
            ? held(at(after, 6, side.i), side.mint, recipient) -
              (at(before, 6, side.i)
                ? held(at(before, 6, side.i), side.mint, recipient)
                : 0n)
            : 0n;
        if (mine !== side.net || share !== side.cut) return false;
        if (!was) return true;
        // Nothing else about an existing receiving account changes, such as its owner or a delegate.
        const expected = read(was, TOKEN, 165);
        expected.writeBigUInt64LE(expected.readBigUInt64LE(64) + mine, 64);
        return (
          expected.equals(read(is, TOKEN, 165)) &&
          is.lamports ===
            was.lamports + (String(side.mint) === NATIVE ? Number(mine) : 0)
        );
      });
    },
  };
}
