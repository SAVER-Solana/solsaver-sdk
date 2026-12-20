import { assistant } from './telegram.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
test('Private operator bot rejects strangers, groups, extra input and unapproved deep scans', async () => {
  let calls = 0,
    now = 0;
  const w = '1'.repeat(32);
  const bot = assistant({
    users: new Set(['7']),
    clock: () => now,
    quick: async () => ({ complete: true, grossLamports: BigInt(++calls) }),
  });
  const msg = (text, id = 7, type = 'private') =>
    bot.command({ text, chat: { id, type }, from: { id } });
  assert.equal(await msg('/scan ' + w, 8), undefined);
  assert.equal(await msg('/scan ' + w, 7, 'group'), undefined);
  assert.match(await msg('/scan ' + w + ' other'), /one public/);
  assert.match(await msg('/fullscan ' + w), /approval/);
  assert.equal(calls, 0);
  assert.match(await msg('/watch ' + w), /Hourly/);
  now += 3601000;
  const sent = [];
  await bot.tick((id, text) => sent.push([id, text]));
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], 7);
  assert(!sent[0][1].includes(w));
  await msg('/stop');
  now += 3601000;
  await bot.tick(() => assert.fail());
  assert.equal(calls, 2);
});
