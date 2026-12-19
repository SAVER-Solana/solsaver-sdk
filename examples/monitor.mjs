// One process per state file. Run from a private working directory.
import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { scanChanges } from 'solsaver-sdk';

const wallets = process.argv.slice(2);
if (!wallets.length) throw Error('Pass public Solana addresses');
const file = '.solsaver-checkpoints.json';
let previous = [];
try {
  previous = JSON.parse(await readFile(file, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
const wanted = new Set(wallets);
const saved = new Map(
  previous.filter((row) => wanted.has(row.wallet)).map((row) => [row.wallet, row]),
);
async function persist() {
  const tmp = file + '.' + randomUUID();
  try {
    await writeFile(tmp, JSON.stringify([...saved.values()]), { mode: 0o600, flag: 'wx' });
    await rename(tmp, file);
  } finally {
    await rm(tmp, { force: true });
  }
}
try {
  for await (const event of scanChanges(wallets, {
    previous,
    minIntervalMs: 60 * 60 * 1000,
    minIncreaseLamports: 1_000_000n,
  })) {
    if (!('checkpoint' in event)) {
      console.error(
        event.kind,
        event.ok ? '' : event.error.code,
        event.ok ? '' : event.error.retryAfterMs,
      );
      process.exitCode = 1;
      continue;
    }
    if (event.alert) {
      // Replace with delivery to the authenticated owner. Keep private links out of logs.
      console.log('Quick estimate increase in lamports:', event.deltaLamports.toString());
    }
    saved.set(event.wallet, event.checkpoint);
    await persist();
  }
} catch (error) {
  console.error(error.name, error.code);
  process.exitCode = 1;
}
