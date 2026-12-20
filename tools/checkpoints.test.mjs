import test from 'node:test';
import assert from 'node:assert/strict';
import { checkpoints } from './checkpoints.mjs';
test('alternate quick and full runs retain both histories, pruning removed wallets', () => {
  const quick = { wallet: 'a', mode: 'quick', reviewDeferred: true };
  const full = { wallet: 'a', mode: 'full', fingerprint: 'first' };
  const run = checkpoints([quick, full, { ...full, wallet: 'removed' }], ['a'], 'full');
  assert.equal(run.previous.get('a'), full);
  run.previous.set('a', { ...full, fingerprint: 'second' });
  const next = checkpoints(JSON.parse(run.serialize()), ['a'], 'quick');
  assert.deepEqual(next.previous.get('a'), quick);
  assert.deepEqual(JSON.parse(next.serialize()), [quick, { ...full, fingerprint: 'second' }]);
});
test('invalid or ambiguous files fail before rewriting', () => {
  const row = { wallet: 'a', mode: 'full' };
  for (const saved of [{}, [null], [row, row], [{ ...row, mode: 'bad' }]])
    assert.throws(() => checkpoints(saved, ['a'], 'quick'));
});
