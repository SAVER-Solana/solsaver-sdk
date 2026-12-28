// Self-hosted, private-chat adapter. No signing, seeds, referral secrets or claim URLs.
import { scan, scanFull } from 'solsaver-sdk';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
const base = 'https://solsaver.site';
const address = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const amount = (x) =>
  String(x / 1000000000n) +
  '.' +
  String(x % 1000000000n)
    .padStart(9, '0')
    .replace(/0{1,8}$/, '');
export function assistant({
  users,
  quick = scan,
  full = scanFull,
  options = {},
  enableFull = false,
  partner,
  clock = Date.now,
}) {
  const chats = new Map();
  let next = 0;
  async function lookup(wallet, deep = false) {
    if (!address.test(wallet)) throw Error('Invalid address');
    if (clock() < next) throw Error('Wait before scanning');
    next = clock() + 22000;
    const r = await (deep ? full : quick)(wallet, options);
    if (!r.complete) throw Error('Coverage incomplete');
    return r;
  }
  async function command(m) {
    if (
      !m ||
      m.chat?.type !== 'private' ||
      m.chat.id !== m.from?.id ||
      !users.has(String(m.chat.id)) ||
      typeof m.text !== 'string'
    )
      return;
    const [cmd, wallet, extra] = m.text.trim().split(/\s+/, 3);
    const id = m.chat.id;
    if (cmd === '/stop') {
      chats.delete(id);
      return 'Watch stopped and local session cleared.';
    }
    if (cmd === '/portfolio') return base + '/portfolio';
    if (cmd === '/recover') return base + '/';
    if (cmd === '/referral')
      return /^p_[0-9a-f]{16}$/.test(partner || '')
        ? base + '/partners#ref=' + partner
        : base + '/partners';
    if (cmd === '/history')
      return chats.get(id)?.history.join('\n') || 'No checks in this session.';
    if (!['/scan', '/fullscan', '/watch'].includes(cmd))
      return 'Public addresses only. /scan ADDRESS · /fullscan ADDRESS · /watch ADDRESS · /stop · /history · /portfolio · /recover · /referral. Never send wallet secrets.';
    if (extra || !address.test(wallet || ''))
      return 'Send only one public Solana address. Never send a private key or recovery phrase.';
    const deep = cmd === '/fullscan';
    if (deep && !enableFull) return 'Full scans require operator approval.';
    const state = chats.get(id) || { history: [] };
    chats.set(id, state);
    try {
      const r = await lookup(wallet, deep);
      if (chats.get(id) !== state) return;
      const line =
        wallet.slice(0, 5) +
        '…' +
        wallet.slice(-4) +
        ' · ' +
        amount(r.grossLamports) +
        ' SOL estimated quick rent before fees' +
        (deep
          ? ' · ' + r.recoverySummary.protocolRows + ' protocol rows for review'
          : '') +
        (r.reused ? ' · cached' : '');
      state.history = [line, ...state.history].slice(0, 5);
      if (cmd === '/watch')
        state.watch = {
          wallet,
          value: r.reused ? null : r.grossLamports,
          due: clock() + 3600000,
        };
      return (
        line +
        '\n' +
        (cmd === '/watch'
          ? 'Hourly watch active until /stop or restart.\n'
          : '') +
        'Review on ' +
        base
      );
    } catch {
      if (chats.get(id) !== state) return;
      return 'No reliable estimate. Check the address, quota and access or retry later.';
    }
  }
  async function tick(send) {
    for (const [id, state] of chats) {
      const w = state.watch;
      if (!w || w.due > clock() || clock() < next) continue;
      w.due = clock() + 3600000;
      try {
        const r = await lookup(w.wallet);
        // A stopped or replaced watch must never send a late alert.
        if (chats.get(id)?.watch !== w || r.reused) continue;
        if (w.value !== null && r.grossLamports > w.value)
          await send(
            id,
            'Quick rent increased by ' +
              amount(r.grossLamports - w.value) +
              ' SOL before fees. Review on ' +
              base,
          );
        w.value = r.grossLamports;
      } catch {
        if (chats.get(id)?.watch !== w) continue;
        await send(
          id,
          'Watch check unavailable. The previous baseline was preserved.',
        );
      }
    }
  }
  return { command, tick };
}
async function run() {
  const token = process.env.TELEGRAM_BOT_TOKEN,
    users = new Set((process.env.TELEGRAM_ALLOWED_IDS || '').split(','));
  if (
    !/^\d+:[A-Za-z0-9_-]+$/.test(token || '') ||
    users.size > 25 ||
    [...users].some((id) => !/^\d+$/.test(id))
  )
    throw Error('Set a bot token and 1–25 private user IDs.');
  const integrationKey = process.env.SOLSAVER_INTEGRATION_KEY;
  const bot = assistant({
    users,
    options: { integrationKey },
    enableFull: !!integrationKey && process.env.SOLSAVER_ALLOW_FULL === '1',
    partner: process.env.SOLSAVER_PARTNER,
  });
  const call = async (method, data) => {
    const r = await fetch(
      'https://api.telegram.org/bot' + token + '/' + method,
      {
        method: 'POST',
        body: JSON.stringify(data),
        headers: { 'content-type': 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(35000),
      },
    );
    if (!r.ok) throw Error();
    const body = await r.json();
    if (!body.ok) throw Error();
    return body.result;
  };
  const send = (id, text) =>
    call('sendMessage', {
      chat_id: id,
      text,
      link_preview_options: { is_disabled: true },
    });
  let offset = 0;
  for (;;) {
    try {
      const updates = await call('getUpdates', {
        offset,
        timeout: 20,
        allowed_updates: ['message'],
      });
      for (const u of updates) {
        offset = u.update_id + 1;
        if (!u.message || Date.now() / 1000 - u.message.date > 120) continue;
        const reply = await bot.command(u.message);
        if (reply) await send(u.message.chat.id, reply);
      }
      await bot.tick(send);
    } catch {
      console.error('Telegram unavailable. Retrying in 30 seconds.');
      await sleep(30000);
    }
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  run().catch(() => {
    console.error('Check operator configuration.');
    process.exitCode = 1;
  });
