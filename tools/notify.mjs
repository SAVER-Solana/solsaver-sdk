// Optional private operator alerts. Never transmit addresses, amounts or review links.
export async function notify(index, env = process.env, send = fetch) {
  const chat = env.SOLSAVER_ALERT_CHAT;
  if (!chat) return;
  const token = env.TELEGRAM_BOT_TOKEN;
  if (!/^[1-9]\d{0,15}$/.test(chat) || !/^\d+:[\w-]{20,}$/.test(token) ||
      !Number.isSafeInteger(index) || index < 0)
    throw Error('Invalid private notification settings');
  try {
    const response = await send('https://api.telegram.org/bot' + token + '/sendMessage', {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text: 'SOLSAVER • Wallet #' + (index+1) + ' has a new estimate to review. Open solsaver.site to check current fees. No funds moved.' }),
      signal: AbortSignal.timeout(10000),
    });
    const data = await response.json();
    if (!response.ok || data.ok !== true || data.result?.chat?.type !== 'private' || String(data.result.chat.id) !== chat)
      throw Error();
  } catch {
    throw Error('Private alert failed. Check Telegram settings before retrying.');
  }
}
