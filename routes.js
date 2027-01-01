// Shared by the SDK and CLI. Discovery never authorizes a transaction.
import { expectedModules } from './modules.js';
import { classifyModule } from './eligibility.js';
export function recoveryRoutes(result) {
  const rows = new Map(result.modules.map((m) => [m.name, m]));
  const invalid = new Set([
    ...result.coverage.missingModules,
    ...result.coverage.incompleteModules,
  ]);
  const names = [...new Set([...expectedModules, ...invalid, ...rows.keys()])];
  const complete =
    result.complete &&
    result.coverage.supported &&
    !invalid.size &&
    names.every(
      (name) => rows.get(name)?.status === 'complete' && !rows.get(name).error,
    );
  const modules = names.map((name) => {
    const row = rows.get(name);
    const findings = row?.findings.length ?? 0;
    const status = !row
      ? 'missing'
      : invalid.has(name) || row.error || row.status !== 'complete'
        ? 'incomplete'
        : 'complete';
    const route = classifyModule(name, row?.findings, complete, expectedModules);
    return Object.freeze({ name, status, findings, route });
  });
  return Object.freeze({
    complete,
    modules: Object.freeze(modules),
    hasBulkCandidates: complete && result.bulkInventory.accounts > 0,
    historyRows: result.history.findings.length,
    nonceRows: result.history.nonces.length,
    ownerReview:
      complete &&
      (result.closeOnlyReviewAccounts > 0 ||
        result.withheldReviewAccounts > 0 ||
        result.history.findings.length > 0 ||
        result.history.nonces.length > 0 ||
        modules.some((m) => m.route === 'owner-review') ||
        result.bulkInventory.accounts > 0),
  });
}
export const scanHandles = new WeakMap();

// A find that would pay about its own network fee is not worth a transaction.
const DUST = 10000;
/** The finds of a full report that claimDirect can collect, with the gross SOL each would pay. */
export function findClaims({ modules, history }) {
  const out = [],
    seen = new Set(),
    rows = (name) =>
      modules?.[name]?.status === 'complete' &&
      Array.isArray(modules[name].findings)
        ? modules[name].findings
        : [];
  const add = (kind, row, lamports = row.lamports) => {
    if (
      typeof row?.account !== 'string' ||
      !Number.isSafeInteger(lamports) ||
      lamports <= DUST ||
      seen.has(kind + row.account)
    )
      return;
    seen.add(kind + row.account);
    out.push(
      Object.freeze({ kind, account: row.account, lamports: BigInt(lamports) }),
    );
  };
  for (const f of rows('pump-creator-fees')) add('pump-creator', f);
  for (const f of rows('raydium-launchlab'))
    if (
      f.claimable === true &&
      f.mint === 'So11111111111111111111111111111111111111112'
    )
      add('launch-sol', f, Number(f.amountRaw));
  for (const f of rows('meteora-dbc-creator'))
    if (f.surplusClaimable === true) add('dbc-surplus', f, f.surplusLamports);
  for (const f of rows('stake-withdraw-authority'))
    if (f.withdrawable !== true && f.excessLamports > 0)
      add('stake-excess', f, f.excessLamports);
  for (const f of [
    ...rows('known-mint-authorities-and-fees'),
    ...(history?.findings ?? []).filter((f) => f.type === 'mint'),
  ])
    // A mint that can be closed for its whole balance is worth more on the site.
    if (f.mintAuthorityMatches === true && f.canPotentiallyClose !== true)
      add('mint-excess', f, f.excessLamports);
  for (const f of rows('marinade-tickets'))
    if (f.claimable === true) add('marinade-claim', f, f.claimLamports);
  for (const name of ['serum-v3', 'openbook-v1'])
    for (const f of rows(name))
      if (f.closable === true) add('openorders-close', f);
  for (const f of rows('marginfi-accounts'))
    if (f.activeBalances === 0 && f.closable !== false) add('marginfi-close', f);
  for (const f of rows('mango-v4-accounts'))
    if (f.closable === true) add('mango-close', f);
  for (const [name, kind] of [
    ['kamino-farms', 'kamino-farm-close'],
    ['jupiter-dca', 'jupiter-dca-close'],
    ['jito-claim-status', 'jito-claim-close'],
  ])
    for (const f of rows(name))
      if (f.rentOnlyCandidate === true && f.pilotReview === true) add(kind, f);
  for (const f of rows('pump-volume-accounts'))
    // Accounts with rewards waiting are paid out on the site in the same step.
    if (
      f.closable === true &&
      !f.cashbackPending &&
      f.program === '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P'
    )
      add('pump-volume-close', f);
  for (const f of rows('lookup-table-authority'))
    if (f.closable === true) add('lut-close', f);
  for (const f of history?.nonces ?? []) add('nonce', f);
  for (const f of rows('vote-withdraw-authority'))
    if (f.closable === true) add('vote-withdraw', f);
  for (const name of ['candy-machines', 'candy-machines-v2'])
    for (const f of rows(name)) add('candy-withdraw', f);
  for (const f of rows('magiceden-bid-escrow')) add('me-escrow-withdraw', f);
  for (const f of rows('wrapped-sol')) add('wsol-unwrap', f);
  return out;
}
