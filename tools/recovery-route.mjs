// Server-side routing for an authenticated wallet owner, after a scan.
// No link, bulk job or approval is created until the caller explicitly requests it.
import { SolsaverError } from 'solsaver-sdk';

export function recoveryRoute(report, policy) {
  if (!report?.complete || !report.recoverySummary?.complete)
    return { route: 'hold' };
  const {
    maxFeeBps,
    minEstimatedNetLamports,
    networkReserveLamports,
    recentActivity,
    cleanupFeeBps,
    bulkMinAccounts,
  } = policy;
  if (
    ![maxFeeBps, cleanupFeeBps].every(
      (n) => Number.isSafeInteger(n) && n >= 0 && n <= 10000,
    ) ||
    typeof minEstimatedNetLamports !== 'bigint' ||
    minEstimatedNetLamports <= 0n ||
    typeof networkReserveLamports !== 'bigint' ||
    networkReserveLamports < 0n ||
    typeof recentActivity !== 'boolean' ||
    !Number.isSafeInteger(bulkMinAccounts) ||
    bulkMinAccounts < 1
  )
    throw new SolsaverError('INVALID_POLICY');
  if (recentActivity) return { route: 'active' };
  const summary = report.recoverySummary;
  const review = ({ consentToAttribution = false } = {}) =>
    report.createReviewLink({ attribute: consentToAttribution === true });
  const gross = BigInt(summary.bulkGrossLamports);
  if (gross === 0n) {
    if (
      summary.protocolRows ||
      summary.historyRows ||
      report.history?.nonces?.length
    )
      return { route: 'inspect', review };
    return { route: report.coverage ? 'no-findings' : 'consider-full' };
  }
  if (cleanupFeeBps > maxFeeBps) return { route: 'fee-limit' };
  const estimatedNet =
    gross > networkReserveLamports
      ? ((gross - networkReserveLamports) * BigInt(10000 - cleanupFeeBps)) /
        10000n
      : 0n;
  if (estimatedNet < minEstimatedNetLamports)
    return { route: 'below-minimum', estimatedNet };
  if (summary.bulkCandidateAccounts < bulkMinAccounts)
    return { route: 'web', estimatedNet, review };
  return {
    route: 'bulk-review',
    estimatedNet,
    prepare: () =>
      report.prepareBulk({
        maxFeeBps: Math.min(maxFeeBps, 1000),
        minEstimatedNetLamports,
      }),
  };
}
