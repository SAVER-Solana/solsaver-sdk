import { scanFull } from 'solsaver-sdk';

// Use an interactive private terminal. Never put capability links in service logs.
const result = await scanFull(process.argv[2], {
  integrationKey: process.env.SOLSAVER_INTEGRATION_KEY,
  onProgress({ deepStatus, historyStatus, modulesFinished }) {
    console.error(deepStatus, historyStatus, modulesFinished);
  },
  onHumanCheck: process.stderr.isTTY
    ? ({ url }) => {
        process.stderr.write(
          'Open privately, select "Start deeper scan" and complete the check.\n' +
            url +
            '\n',
        );
      }
    : undefined,
});
console.log({
  complete: result.complete,
  stopReason: result.stopReason,
  historyStatus: result.history.status,
  historyFindings: result.history.findings.length,
  nonces: result.history.nonces.length,
  quickGrossLamports: result.grossLamports.toString(),
});
console.table(result.routes.modules);
if (!result.complete) process.exitCode = 2;
