import { scanMany, scanMetrics } from 'solsaver-sdk';

const wallets = process.argv.slice(2);
if (!wallets.length) throw Error('Provide public Solana addresses');
try {
  for await (const item of scanMany(wallets)) {
    if (!item.ok) {
      console.error(item.error.name, item.error.code, item.error.retryAfterMs);
      process.exitCode = 1;
      continue;
    }
    console.log(JSON.stringify(scanMetrics(item.result)));
    if (!item.result.complete) process.exitCode = 1;
  }
} catch (error) {
  console.error(error.name, error.code);
  process.exitCode = 1;
}
