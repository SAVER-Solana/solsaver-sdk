import { scan } from 'solsaver-sdk';

const result = await scan(process.argv[2]);
console.log({
  complete: result.complete,
  scannedAt: result.scannedAt,
  emptyAccounts: result.emptyAccounts,
  excessAccounts: result.excessAccounts,
  grossLamports: result.grossLamports.toString(),
  warnings: result.warnings,
});
