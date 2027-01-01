// Portable discovery rules. Sync with scripts/sync-discovery.mjs. No authorization or signing.
// A web-only close takes precedence over excess rent. Bulk has a separate, narrower scope.
function route(row, protectedAccounts, bulk) {
  if (!row || protectedAccounts?.has(row.account) || row.isNative) return null;
  const owner = row.tokenOwnerMatches !== false;
  if (!owner && (bulk || row.closeAuthorityMatches !== true)) return null;
  const funded = Number.isSafeInteger(row.lamports) && row.lamports > 0;
  const closable = funded && row.closeAuthorityMatches !== false;
  if (row.status === 'candidate') return closable && !row.closureBlocked ? 'token' : null;
  if (!bulk && row.harvestable === true && closable) return 'token-harvest';
  return owner &&
    row.excessEligible === true &&
    Number.isSafeInteger(row.excessLamports) &&
    row.excessLamports > 0 &&
    ((!bulk && row.lamports === undefined) || (funded && row.excessLamports <= row.lamports))
    ? 'token-excess'
    : null;
}
export function tokenRoute(row, protectedAccounts) {
  return route(row, protectedAccounts, false);
}
export function bulkKind(row, protectedAccounts) {
  if (!protectedAccounts) return null;
  return route(row, protectedAccounts, true);
}
const positiveRaw = value =>
  ((typeof value === 'string' && /^\d+$/.test(value)) ||
    typeof value === 'bigint' ||
    Number.isSafeInteger(value)) &&
  BigInt(value) > 0n;
// The same three mint actions the review offers: excess SOL (unknown or above zero), closing a mint
// with no withheld fees, and withdrawing withheld fees. A mint with none of them left is not counted.
function mintHasAction(finding) {
  const authority =
    finding.mintAuthorityMatches || (finding.type === 'mint' && finding.mintAuthorityMatches === undefined);
  return (
    (authority && (finding.excessLamports == null || finding.excessLamports > 0)) ||
    (finding.canPotentiallyClose &&
      finding.closeAuthorityMatches &&
      !positiveRaw(finding.withheldOnMintRaw)) ||
    (finding.withdrawWithheldAuthorityMatches && positiveRaw(finding.withheldOnMintRaw))
  );
}

const inventory = new Set([
  'stake-staker-authority',
  'program-data',
  'raydium-locked-cpmm',
  'raydium-farm-3',
  'raydium-farm-5',
  'raydium-farm-6',
  'jupiter-limit-v1',
  'kamino-obligations',
  'liquid-staking-holdings'
]);
const tokenPrograms = new Set([
  'tokens-current-TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'tokens-current-TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
]);

export function reviewAction(name, f) {
  if (!f) return false;
  if (name === 'raydium-locked-cpmm')
    return Array.isArray(f.incomeKinds) && f.incomeKinds.includes('lp-fees');
  if (name === 'token-2022-holder-fees') return Array.isArray(f.sources) && f.sources.length > 0;
  if (name === 'raydium-launchlab' || name === 'meteora-dbc-creator')
    return f.claimable === true || (name === 'meteora-dbc-creator' && f.surplusClaimable === true);
  if (name === 'raydium-cpmm-creator')
    return positiveRaw(f.creatorFeesMintARaw) || positiveRaw(f.creatorFeesMintBRaw);
  if (name === 'known-mint-authorities-and-fees') return mintHasAction(f);
  return Array.isArray(f.incomeKinds) && f.incomeKinds.length > 0;
}

export function classifyModule(name, findings, complete, expected) {
  if (!complete) return 'hold';
  if (!expected.includes(name)) return 'unsupported';
  if (!Array.isArray(findings)) return 'hold';
  if (tokenPrograms.has(name)) return 'check-bulk-inventory';
  if (!findings.length) return 'empty';
  if (name === 'kamino-obligations' && findings.some(f => f?.deposits?.length)) return 'owner-review';
  if (inventory.has(name) && !(name === 'raydium-locked-cpmm' && findings.some(f => reviewAction(name, f))))
    return 'inventory';
  return 'owner-review';
}
