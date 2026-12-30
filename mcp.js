#!/usr/bin/env node
// SOLSAVER MCP server: lets AI assistants (Claude, Cursor and other MCP clients) check a Solana
// wallet for recoverable SOL and hand the owner a private link to review and claim it.
// Read-only: it never asks for, sees or uses a key, and it cannot sign or send anything.
// Protocol: JSON-RPC 2.0 over stdio, one message per line. No dependencies.
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { scan, scanFull } from './index.js';

const { version } = createRequire(import.meta.url)('./package.json');
const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const SITE = 'https://solsaver.site';

/** Exact lamports as SOL, without floating point. */
export function sol(lamports) {
  const n = BigInt(lamports);
  const fraction = String(n % 1000000000n)
    .padStart(9, '0')
    .replace(/0+$/, '');
  return n / 1000000000n + (fraction ? '.' + fraction : '');
}

const ADDRESS = {
  type: 'string',
  description:
    'Public Solana wallet address (base58). Never a private key or seed phrase.',
};
export const TOOLS = [
  {
    name: 'scan_wallet',
    description:
      'Check a Solana wallet for SOL locked in empty token accounts, excess rent, nonce accounts, creator fees, stake and more, 44 sources in all. Read-only and free; needs only the public address. Returns what can be claimed now and what is worth a review.',
    inputSchema: {
      type: 'object',
      properties: {
        address: ADDRESS,
        full: {
          type: 'boolean',
          description:
            'Check all 44 sources (slower, up to a few minutes). Default true. False checks token accounts only, in seconds.',
        },
      },
      required: ['address'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'create_claim_link',
    description:
      'Create a private link where the wallet owner reviews the amount and fees and claims with their own wallet app (Phantom, Solflare and others). Use after scan_wallet finds SOL. The link is valid for about an hour; give it only to the owner.',
    inputSchema: {
      type: 'object',
      properties: { address: ADDRESS },
      required: ['address'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
];

const FEES =
  'Fees come only out of recovered SOL, never up front (10% for token-account clean-up; see ' +
  SITE +
  '/whitepaper). The owner approves every transaction in their own wallet.';

/** Plain advice for the SDK error codes an assistant can act on. */
function advice(error) {
  const code = error?.code;
  if (code === 'INVALID_ADDRESS')
    return 'That is not a valid public Solana address. Ask the user for their public wallet address (never a private key or seed phrase).';
  if (code === 'RATE_LIMITED' || code === 'SCAN_REQUEST_LIMIT')
    return 'SOLSAVER is busy. Wait a minute and try again.';
  if (code === 'SCAN_BUDGET')
    return (
      'SOLSAVER has reached its scan capacity for today. Suggest the user scans at ' +
      SITE +
      ' later.'
    );
  if (['INTEGRATION_DENIED', 'INTEGRATION_LIMIT'].includes(code))
    return 'The SOLSAVER_INTEGRATION_KEY on this server was refused or has used its scans for today. The operator can check it at ' + SITE + '/partners.';
  if (code === 'NETWORK_ERROR')
    return 'solsaver.site could not be reached. Try again shortly.';
  return (
    'The check did not finish (' +
    (code || 'error') +
    '). Try again, or suggest ' +
    SITE +
    '.'
  );
}

/**
 * @param {{scan?: typeof scan, scanFull?: typeof scanFull, integrationKey?: string}} [deps]
 */
export function createHandler(deps = {}) {
  const quick = deps.scan ?? scan,
    full = deps.scanFull ?? scanFull,
    integrationKey =
      deps.integrationKey ??
      (process.env.SOLSAVER_INTEGRATION_KEY || undefined);

  async function scanWallet({ address, full: wantFull = true }) {
    let result,
      depth = 'full';
    if (wantFull !== false) {
      try {
        result = await full(address, { integrationKey, timeoutMs: 300000 });
      } catch (error) {
        // A full scan can need a human check or daily capacity: fall back to the token scan.
        if (
          ![
            'TURNSTILE_REQUIRED',
            'TURNSTILE_UNAVAILABLE',
            'SCAN_BUDGET',
            'SCAN_BUDGET_DEEP',
            // A trial key allows quick scans only.
            'QUICK_ONLY',
          ].includes(error?.code)
        )
          throw error;
      }
    }
    if (!result) {
      result = await quick(address, { integrationKey, timeoutMs: 120000 });
      depth = 'quick';
    }
    const inv = result.bulkInventory;
    const routes = depth === 'full' ? result.routes : null;
    const review = routes
      ? routes.modules.filter((m) => m.route === 'owner-review')
      : [];
    const nonces = routes?.nonceRows ?? 0;
    const history = routes?.historyRows ?? 0;
    const complete =
      depth === 'full'
        ? !!routes?.complete
        : !!result.recoverySummary?.complete;
    const lines = [
      `Wallet ${address} · ${depth === 'full' ? 'full scan (44 sources)' : 'token-account scan'}${complete ? '' : ' · INCOMPLETE, do not rely on it'}`,
      !complete
        ? 'Token-account totals are provisional. Retry before claiming.'
        : inv.accounts
        ? `Claimable now: about ${sol(inv.grossLamports)} SOL before fees, in ${inv.accounts} token account${inv.accounts === 1 ? '' : 's'} (${inv.close} to close, ${inv.excess} with excess rent).`
        : 'No empty token accounts or excess rent qualify for bulk recovery.',
    ];
    const closeOnly = result.closeOnlyReviewAccounts ?? 0;
    if (complete && closeOnly)
      lines.push('Review empty accounts where this wallet has close authority only (' + closeOnly + ').');
    const withheld = result.withheldReviewAccounts ?? 0;
    if (complete && withheld)
      lines.push(
        'Review Token-2022 accounts with withheld fees on the site (' +
          withheld +
          '). May overlap with excess rent.',
      );
    const stakes = result.stakeAccounts ?? 0;
    if (stakes && complete)
      lines.push(
        `Stake that can be withdrawn: about ${sol(result.stakeLamports)} SOL before fees, in ${stakes} stake account${stakes === 1 ? '' : 's'} (check the fee in the review).`,
      );
    if (complete && (review.length || nonces || history))
      lines.push(
        'Worth a review (may or may not pay out): ' +
          [
            ...review.map((m) => `${m.name} (${m.findings})`),
            ...(history ? [`history findings (${history}, may overlap)`] : []),
            ...(nonces ? [`nonce accounts (${nonces})`] : []),
          ].join(', '),
      );
    if (depth === 'quick' && wantFull !== false)
      lines.push(
        (result.stakeChecked
          ? 'Only token accounts and stake were checked; the'
          : 'Only token accounts were checked; the') +
          ' full 44-source scan is available at ' +
          SITE +
          '.',
      );
    if (
      complete &&
      (inv.accounts || stakes || review.length || nonces || history || withheld || closeOnly)
    )
      lines.push(
        'To claim: call create_claim_link and give the link to the wallet owner. ' +
          FEES,
      );
    return {
      text: lines.join('\n'),
      data: {
        address,
        depth,
        complete,
        closeOnlyReviewAccounts: closeOnly,
        withheldReviewAccounts: withheld,
        claimableAccounts: inv.accounts,
        claimableGrossSol: sol(inv.grossLamports),
        withdrawableStakeSol: sol(result.stakeLamports ?? 0n),
        reviewSources: review.map((m) => ({
          name: m.name,
          findings: m.findings,
        })),
        nonceAccounts: nonces,
        historyFindings: history,
      },
    };
  }

  async function claimLink({ address }) {
    const report = await quick(address, { integrationKey, timeoutMs: 120000 });
    const link = await report.createReviewLink(
      // After the owner connects this wallet the page opens Claim all, ready to review.
      { claimAll: true, ...(integrationKey ? { attribute: true } : {}) },
    );
    const minutes = Math.max(
      1,
      Math.round((link.expiresAt - Date.now()) / 60000),
    );
    return {
      text:
        `Private claim link for ${address} (valid about ${minutes} minutes):\n${link.url}\n\n` +
        'Give it only to the wallet owner. It opens the SOLSAVER review on their device; they connect their own wallet, see the amount and fees, and approve each transaction. ' +
        FEES,
      data: {
        address,
        url: link.url,
        expiresAt: new Date(link.expiresAt).toISOString(),
      },
    };
  }

  const tools = { scan_wallet: scanWallet, create_claim_link: claimLink };

  /** One JSON-RPC message in, one response out (or null for notifications). */
  return async function handle(message) {
    const { id, method, params } = message ?? {};
    const reply = (result) => ({ jsonrpc: '2.0', id, result });
    const fail = (code, text) => ({
      jsonrpc: '2.0',
      id,
      error: { code, message: text },
    });
    if (id === undefined || id === null) return null; // notification
    if (method === 'initialize')
      return reply({
        protocolVersion: VERSIONS.includes(params?.protocolVersion)
          ? params.protocolVersion
          : VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'solsaver', version },
        instructions:
          'SOLSAVER finds forgotten SOL in Solana wallets. Use scan_wallet with a public address, then create_claim_link for the owner. Never ask for private keys or seed phrases; SOLSAVER never needs them.',
      });
    if (method === 'ping') return reply({});
    if (method === 'tools/list') return reply({ tools: TOOLS });
    if (method === 'tools/call') {
      const tool = tools[params?.name];
      if (!tool)
        return fail(
          -32602,
          'Unknown tool: ' + String(params?.name).slice(0, 40),
        );
      const args = params?.arguments ?? {};
      if (typeof args.address !== 'string')
        return reply({
          content: [
            { type: 'text', text: advice({ code: 'INVALID_ADDRESS' }) },
          ],
          isError: true,
        });
      try {
        const { text, data } = await tool(args);
        return reply({
          content: [{ type: 'text', text }],
          structuredContent: data,
        });
      } catch (error) {
        return reply({
          content: [{ type: 'text', text: advice(error) }],
          isError: true,
        });
      }
    }
    return fail(-32601, 'Method not found');
  };
}

/** Runs the server on stdin/stdout. Logs go to stderr only, so stdout stays pure protocol. */
export function serve(input = process.stdin, output = process.stdout) {
  const handle = createHandler();
  const lines = createInterface({ input, crlfDelay: Infinity });
  lines.on('line', async (line) => {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      output.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error' },
        }) + '\n',
      );
      return;
    }
    const response = await handle(message);
    if (response) output.write(JSON.stringify(response) + '\n');
  });
}

// Started as a command (also through the npm .bin symlink), not when imported.
let entry = '';
try {
  entry = pathToFileURL(realpathSync(process.argv[1] ?? '')).href;
} catch {}
if (import.meta.url === entry) serve();
