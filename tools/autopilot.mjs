// Schedule this single pass under an operator account with private storage.
import { notify } from './notify.mjs';
import { checkpoints } from './checkpoints.mjs';
import { monitor } from 'solsaver-sdk';
import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
const file = process.env.SOLSAVER_CHECKPOINT;
if (!file) throw Error('Set a dedicated private checkpoint path.');
const wallets = [
  ...new Set((process.env.SOLSAVER_WALLETS || '').split(',').filter(Boolean)),
];
if (!wallets.length || wallets.length > 100)
  throw Error('Configure 1–100 public addresses.');
const recentActivity = (process.env.SOLSAVER_ACTIVE || '')
  .split(',')
  .filter(Boolean);
const integrationKey = process.env.SOLSAVER_INTEGRATION_KEY;
const mode = process.env.SOLSAVER_ALLOW_FULL === '1' ? 'full' : 'quick';
if (mode === 'full' && !integrationKey) throw Error('Approved key required.');
let saved = [];
try {
  saved = JSON.parse(await readFile(file, 'utf8'));
} catch (e) {
  if (e.code !== 'ENOENT') throw Error('Checkpoint unavailable');
}
const { previous, serialize } = checkpoints(saved, wallets, mode);
for (const [index, wallet] of wallets.entries()) {
  if (index) await sleep(22000);
  const options = {
    integrationKey,
    mode,
    recentActivity,
    previous: previous.has(wallet) ? [previous.get(wallet)] : [],
    minEstimatedNetLamports: BigInt(process.env.SOLSAVER_MIN_NET || 100000000),
    networkReserveLamports: BigInt(process.env.SOLSAVER_RESERVE || 1000000),
  };
  for await (const { item, decision, estimatedQuickNetLamports } of monitor(
    [wallet],
    options,
  )) {
    console.log(
      JSON.stringify({
        index,
        decision,
        mode,
        kind: item.kind,
        findingsChanged: item.findingsChanged,
        estimatedQuickNetLamports: estimatedQuickNetLamports?.toString(),
      }),
    );
    if (!item.ok) {
      process.exitCode = 2;
      break;
    }
    if (!item.checkpoint) {
      process.exitCode = 2;
      continue;
    }
    if (decision === 'review') await notify(index);
    previous.set(wallet, item.checkpoint);
    const temp = file + '.' + randomUUID();
    try {
      await writeFile(temp, serialize(), {
        mode: 0o600,
        flag: 'wx',
      });
      await rename(temp, file);
    } finally {
      await rm(temp, { force: true });
    }
  }
  if (process.exitCode) break;
}
