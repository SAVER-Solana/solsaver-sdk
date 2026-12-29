import { scanSmart } from 'solsaver-sdk';
import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
const wallet = process.argv[2];
const file = process.argv[3];
if (!wallet || !file) throw Error('Pass a public address and a dedicated private checkpoint path');
let previousFull;
try {
  previousFull = JSON.parse(await readFile(file, 'utf8'));
} catch (e) {
  if (e.code !== 'ENOENT') throw e;
}
const run = await scanSmart(wallet, {
  previousFull,
  integrationKey: process.env.SOLSAVER_INTEGRATION_KEY,
  onHumanCheck({ url }) {
    if (!process.stderr.isTTY) throw Error('Private terminal required');
    process.stderr.write('Open privately and start the deeper scan: ' + url + '\n');
  },
});
console.log(
  JSON.stringify({ mode: run.mode, reason: run.reason, summary: run.result.recoverySummary }),
);
if (!run.result.complete) process.exitCode = 2;
if (run.mode === 'full' && run.checkpoint) {
  const temp = file + '.' + randomUUID();
  try {
    await writeFile(temp, JSON.stringify(run.checkpoint), { flag: 'wx', mode: 0o600 });
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}
