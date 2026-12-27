// Shared by the SDK and CLI. Discovery never authorizes a transaction.
import { expectedModules } from './modules.js';
const inventory = new Set([
  'stake-staker-authority',
  'program-data',
  'raydium-locked-cpmm',
  'raydium-farm-3',
  'raydium-farm-5',
  'raydium-farm-6',
  'jupiter-limit-v1',
  'kamino-obligations',
  'liquid-staking-holdings',
]);
const tokenPrograms = new Set([
  'tokens-current-TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'tokens-current-TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
]);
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
    const feeKey =
      name === 'raydium-locked-cpmm' &&
      row?.findings.some(
        (f) =>
          Array.isArray(f.incomeKinds) && f.incomeKinds.includes('lp-fees'),
      );
    const route = !complete
      ? 'hold'
      : !expectedModules.includes(name)
        ? 'unsupported'
        : tokenPrograms.has(name)
          ? 'check-bulk-inventory'
          : !findings
            ? 'empty'
            : inventory.has(name) && !feeKey
              ? 'inventory'
              : 'owner-review';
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
      (result.withheldReviewAccounts > 0 ||
        result.history.findings.length > 0 ||
        result.history.nonces.length > 0 ||
        modules.some((m) => m.route === 'owner-review') ||
        result.bulkInventory.accounts > 0),
  });
}
export const scanHandles = new WeakMap();
