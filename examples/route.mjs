// Server-side routing example. Call only for an authenticated wallet owner.
// Never expose a bulk job, its code or a private review URL in shared logs.
import { scan, SolsaverError } from 'solsaver-sdk';

export async function planRecovery(wallet, policy, { allowBulk = false } = {}) {
  const report = await scan(wallet);
  if (!report.complete) return { route: 'incomplete', warnings: report.warnings };
  if (report.grossLamports === 0n) return { route: 'no-quick-findings' };
  if (report.grossLamports < policy.minEstimatedNetLamports) return { route: 'below-minimum' };
  if (allowBulk) {
    try {
      const job = await report.prepareBulk(policy);
      return { route: 'bulk', job };
    } catch (error) {
      if (!(error instanceof SolsaverError)) throw error;
      if (['BELOW_MINIMUM', 'FEE_LIMIT'].includes(error.code))
        return { route: 'policy-stop', reason: error.code };
      if (!['BELOW_BULK_THRESHOLD', 'BULK_NOT_AVAILABLE'].includes(error.code)) throw error;
    }
  }
  // Call this method only on a deliberate request. Web fees are shown separately.
  return { route: 'wallet', createReviewLink: report.createReviewLink };
}
