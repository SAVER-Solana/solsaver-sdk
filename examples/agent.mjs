// One scheduled server-side pass. JSON Lines on stdout. No signing or raw addresses.
import { scanChanges } from 'solsaver-sdk';
import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
const integrationKey = process.env.SOLSAVER_INTEGRATION_KEY;
const wallets = [...new Set(process.argv.slice(2))];
if (!integrationKey || !wallets.length)
  throw Error('Set SOLSAVER_INTEGRATION_KEY and pass public addresses');
const file = '.solsaver-full.json';
let previous = [];
try {
  previous = JSON.parse(await readFile(file, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
const state = new Map(
  previous.filter((row) => wallets.includes(row.wallet)).map((row) => [row.wallet, row]),
);
try {
  for await (const item of scanChanges(wallets, {
    mode: 'full',
    integrationKey,
    previous,
    minIntervalMs: 3600000,
    minIncreaseLamports: 1000000n,
  })) {
    const index = wallets.indexOf(item.wallet);
    if (!('checkpoint' in item)) {
      console.error(
        JSON.stringify({
          index,
          kind: item.kind,
          code: item.kind === 'error' ? item.error.code : undefined,
          retryAfterMs: item.kind === 'error' ? item.error.retryAfterMs : undefined,
        }),
      );
      process.exitCode = 1;
      continue;
    }
    if (item.alert || item.findingsChanged || item.countsChanged || item.kind === 'first')
      console.log(
        JSON.stringify({
          index,
          kind: item.kind,
          alert: item.alert,
          countsChanged: item.countsChanged,
          findingsChanged: item.findingsChanged,
          quickDeltaLamports: item.deltaLamports.toString(),
          protocolFindings: item.result.protocols.reduce((n, p) => n + p.findings, 0),
        }),
      );
    state.set(item.wallet, item.checkpoint);
    const tmp = file + '.' + randomUUID();
    try {
      await writeFile(tmp, JSON.stringify([...state.values()]), { mode: 0o600, flag: 'wx' });
      await rename(tmp, file);
    } finally {
      await rm(tmp, { force: true });
    }
  }
} catch (error) {
  console.error(error.name, error.code);
  process.exitCode = 1;
}
