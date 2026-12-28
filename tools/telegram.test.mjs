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

test('stopping a watch during a lookup prevents late success and failure alerts', async () => {
  for (const fails of [false, true]) {
    let now = 0, finish;
    const bot = assistant({
      users: new Set(['7']),
      clock: () => now,
      quick: async () => now === 0
        ? { complete: true, grossLamports: 1n }
        : new Promise((resolve, reject) => {
            finish = () => fails ? reject(Error('offline')) : resolve({ complete: true, grossLamports: 2n });
          }),
    });
    const command = text => bot.command({ text, chat: { id: 7, type: 'private' }, from: { id: 7 } });
    await command('/watch ' + '1'.repeat(32));
    now = 3600000;
    const alerts = [];
    const tick = bot.tick((id, text) => alerts.push(text));
    await command('/stop');
    finish();
    await tick;
    assert.deepEqual(alerts, []);
  }
});

test('a cached watch result cannot lower the baseline and trigger a false increase', async () => {
  let now = 0;
  const bot = assistant({
    users: new Set(['7']),
    clock: () => now,
    quick: async () => ({
      complete: true,
      reused: now === 3600000,
      grossLamports: now === 3600000 ? 1n : 5000000n,
    }),
  });
  await bot.command({ text: '/watch ' + '1'.repeat(32), chat: { id: 7, type: 'private' }, from: { id: 7 } });
  const alerts = [];
  for (now of [3600000, 7200000]) await bot.tick((id, text) => alerts.push(text));
  assert.deepEqual(alerts, []);
});

test('stop during the first lookup cannot recreate a watch or history', async () => {
  let finish, now = 0;
  const bot = assistant({
    users: new Set(['7']),
    clock: () => now,
    quick: () => new Promise(resolve => { finish = resolve; }),
  });
  const command = text => bot.command({ text, chat: { id: 7, type: 'private' }, from: { id: 7 } });
  const starting = command('/watch ' + '1'.repeat(32));
  await command('/stop');
  finish({ complete: true, grossLamports: 50n });
  assert.equal(await starting, undefined);
  assert.equal(await command('/history'), 'No checks in this session.');
});
