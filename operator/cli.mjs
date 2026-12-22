import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { capabilities, fingerprint, recoverOne } from './index.mjs';
export async function main(args) {
  const [cmd, file] = args;
  if (cmd === 'coverage' && args.length === 1) return capabilities();
  if (cmd === 'fingerprint' && args.length === 2)
    return fingerprint(file, process.env.SOLSAVER_RPC);
  if (
    !['preview', 'execute'].includes(cmd) ||
    args.length !== 2 ||
    !isAbsolute(file) ||
    !file.endsWith('.json')
  )
    throw Error('USAGE');
  const policy = JSON.parse(await readFile(file, 'utf8'));
  const adapter = process.env.SOLSAVER_BOT_ADAPTER;
  if (!adapter || !isAbsolute(adapter) || !adapter.endsWith('.mjs'))
    throw Error('ADAPTER_REQUIRED');
  if (cmd === 'execute' && policy.execute !== true)
    throw Error('POLICY_DISABLED');
  const bot = await import(pathToFileURL(adapter).href);
  return recoverOne({
    policy: { ...policy, execute: cmd === 'execute' },
    signer: cmd === 'execute' ? bot.signer : undefined,
    withIdleWallet: bot.withIdleWallet,
    stateDir: process.env.SOLSAVER_STATE_DIR,
    rpc: process.env.SOLSAVER_RPC,
    integrationKey: process.env.SOLSAVER_INTEGRATION_KEY,
  });
}
export async function command(args) {
  try {
    const row = await main(args);
    console.log(JSON.stringify(row));
    if (row.state === 'held') process.exitCode = 3;
  } catch (e) {
    const codes = [
      'BAD_CREATOR_SOURCE',
      'PUMP_VAULT_CHANGED',
      'POOL_CHANGED',
      'MINT_MISMATCH',
      'DEPOSIT_LIMIT',
      'TOKEN_LIMIT',
      'TOKEN_SIMULATION',
      'RECEIVER_EXISTS',
      'TOKEN_SETTLEMENT_MISMATCH',
      'INVALID_RAW_LIMIT',
      'ASSET_MISMATCH',
      'USAGE',
      'ADAPTER_REQUIRED',
      'POLICY_DISABLED',
      'NOT_RETIRED',
      'AUTHORIZATION_CHANGED',
      'COVERAGE_REQUIRED',
      'NO_MATCH',
      'GRANT_SPENT',
      'KEY_REQUIRED',
      'SOURCE_CHANGED',
      'VALIDATOR_NOT_RETIRED',
      'UNSUPPORTED_VOTE_ACCOUNT',
      'DAILY_BUDGET',
      'NET_LIMIT',
      'NETWORK_LIMIT',
      'CHECK_BULK_JOURNAL',
      'CHECK_PENDING',
      'MESSAGE_CHANGED',
      'SIMULATION_MISMATCH',
      'RECEIPT_MISMATCH',
      'SETTLEMENT_MISMATCH',
    ];
    console.error(
      codes.includes(e.message)
        ? e.message
        : 'Recovery stopped. Check the private journal and RPC before retrying.',
    );
    process.exitCode = 1;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  command(process.argv.slice(2));
