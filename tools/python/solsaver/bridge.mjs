// No transaction operations, receipt tokens, handoff links or raw findings cross this boundary.
import { scan, scanFull } from 'solsaver-sdk';
import { readFileSync } from 'node:fs';
try {
  const { address, full } = JSON.parse(readFileSync(0, 'utf8'));
  const integrationKey = process.env.SOLSAVER_INTEGRATION_KEY;
  if (full && !integrationKey) throw Error();
  const result = await (full ? scanFull : scan)(address, { integrationKey });
  console.log(
    JSON.stringify({
      mode: full ? 'full' : 'quick',
      ...result.recoverySummary,
      quickGrossLamports: String(result.grossLamports),
      emptyAccounts: result.emptyAccounts,
      excessAccounts: result.excessAccounts,
      reused: result.reused,
      scannedAt: result.scannedAt,
      modules: result.modules?.map((m) => ({
        name: m.name,
        status: m.status,
        rows: m.findings.length,
      })),
      coverage: result.coverage,
    }),
  );
} catch (e) {
  console.log(
    JSON.stringify({
      error: /^[A-Z_]{2,50}$/.test(e.code) ? e.code : 'SCAN_UNAVAILABLE',
    }),
  );
}
