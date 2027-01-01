// What the full scan found that pays out in its own tokens: deposits in lending apps and balances
// left in apps that closed. Kept apart from `claims`, which are all in SOL. claimDirect from 'solsaver-sdk/direct'
// collects them once the caller names the kind.
const raw = (value) =>
  typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value);
const text = (...values) =>
  values.every((v) => typeof v === 'string' && v.length > 0);
const rows = (list) => (Array.isArray(list) ? list : []);

/** Deposits in Save (formerly Solend) without a loan. */
function saveDeposits(modules) {
  return rows(modules['save-solend']?.findings).flatMap((row) =>
    rows(row?.deposits)
      .filter(
        (d) =>
          d?.withdrawable === true &&
          !row.borrowEntries &&
          text(row.account, d.reserve, d.mint) &&
          Number.isSafeInteger(d.decimals) &&
          raw(d.estimatedRaw),
      )
      .map((d) =>
        Object.freeze({
          kind: 'save-withdraw',
          account: row.account,
          reserve: d.reserve,
          receipt: row.receipt === true,
          mint: d.mint,
          decimals: d.decimals,
          estimatedRaw: BigInt(d.estimatedRaw),
          limited: d.limited === true,
        }),
      ),
  );
}
/** Deposits in Kamino Lend without a loan. */
function kaminoDeposits(modules) {
  return rows(modules['kamino-obligations']?.findings).flatMap((row) =>
    rows(row?.deposits)
      .filter(
        (d) =>
          d?.withdrawable === true &&
          row.hasDebt !== true &&
          text(row.account, d.reserve, d.mint) &&
          Number.isSafeInteger(d.decimals) &&
          raw(d.estimatedRaw),
      )
      .map((d) =>
        Object.freeze({
          kind: 'kamino-withdraw',
          account: row.account,
          reserve: d.reserve,
          mint: d.mint,
          decimals: d.decimals,
          estimatedRaw: BigInt(d.estimatedRaw),
          limited: d.limited === true,
        }),
      ),
  );
}
/** Tokens from trades on Serum v3 and OpenBook v1 that were never moved to the wallet. */
function orderBookDeposits(modules) {
  return ['serum-v3', 'openbook-v1'].flatMap((source) =>
    rows(modules[source]?.findings)
      .filter(
        (row) =>
          row?.withdrawable === true &&
          text(row.account) &&
          Number.isSafeInteger(row.lamports) &&
          row.lamports > 0 &&
          rows(row.deposits).length > 0 &&
          row.deposits.every(
            (d) =>
              text(d?.mint) &&
              Number.isSafeInteger(d.decimals) &&
              raw(d.estimatedRaw),
          ),
      )
      .map((row) =>
        Object.freeze({
          kind: 'openorders-settle',
          account: row.account,
          source,
          openOrders: Number.isSafeInteger(row.openOrders) ? row.openOrders : 0,
          lamports: BigInt(row.lamports),
          assets: Object.freeze(
            row.deposits.map((d) =>
              Object.freeze({
                mint: d.mint,
                decimals: d.decimals,
                estimatedRaw: BigInt(d.estimatedRaw),
              }),
            ),
          ),
        }),
      ),
  );
}
export function findDeposits(modules) {
  const save = saveDeposits(modules);
  return {
    saveDeposits: Object.freeze(save),
    deposits: Object.freeze([
      ...save,
      ...kaminoDeposits(modules),
      ...orderBookDeposits(modules),
    ]),
  };
}
