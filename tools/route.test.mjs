import test from 'node:test';
import assert from 'node:assert/strict';
import { recoveryRoute } from './recovery-route.mjs';
const policy = {
  maxFeeBps: 1000,
  cleanupFeeBps: 1000,
  minEstimatedNetLamports: 100n,
  networkReserveLamports: 10n,
  bulkMinAccounts: 200,
  recentActivity: false,
};
const input = {
  complete: true,
  recoverySummary: {
    complete: true,
    bulkGrossLamports: '130',
    bulkCandidateAccounts: 120,
  },
  createReviewLink: (o) => o,
  prepareBulk: () => {
    throw Error('No automatic jobs');
  },
};
test('sub-threshold operators can explicitly choose a private review with optional attribution', () => {
  const r = recoveryRoute(input, policy);
  assert.equal(r.route, 'web');
  assert.equal(r.estimatedNet, 108n);
  assert.equal(r.review().attribute, false);
  assert.equal(r.review({ consentToAttribution: true }).attribute, true);
  assert.equal(
    recoveryRoute(input, { ...policy, bulkMinAccounts: 120 }).route,
    'bulk-review',
  );
});
test('incomplete coverage, high fees, thin margins and active wallets cannot fall through to recovery', () => {
  for (const [delta, expected] of [
    [{ maxFeeBps: 500 }, 'fee-limit'],
    [{ recentActivity: true }, 'active'],
    [{ networkReserveLamports: 100n }, 'below-minimum'],
  ]) {
    const r = recoveryRoute(input, { ...policy, ...delta });
    assert.equal(r.route, expected);
    assert(!r.review && !r.prepare);
  }
  assert.equal(
    recoveryRoute({ ...input, complete: false }, policy).route,
    'hold',
  );
  assert.equal(
    recoveryRoute(
      {
        ...input,
        recoverySummary: {
          complete: true,
          bulkGrossLamports: '0',
          protocolRows: 3,
        },
      },
      policy,
    ).route,
    'inspect',
  );
});
