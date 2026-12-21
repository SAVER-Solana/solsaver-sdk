# SOLSAVER operator tools

Clone this repository at the reviewed revision. Use Node.js 22 or later. The tools import the SDK from this checkout. They are separate from the npm tarball. The [Auto Recovery Quickstart](QUICKSTART.md) can submit transactions only through an explicitly enabled bot integration. Its command line is read-only. Each scan shares a public address with solsaver.site. Never provide a seed phrase, keypair or wallet secret.

## Autopilot in review mode

Schedule `node tools/autopilot.mjs` hourly. Use a single writer, no overlapping jobs. Supply comma-separated public addresses in SOLSAVER_WALLETS and a dedicated private file path in SOLSAVER_CHECKPOINT. Set SOLSAVER_ACTIVE to a comma-separated list of addresses currently trading. Decisions for these wallets are marked active. Feed this list from your own trading records. SOLSAVER_MIN_NET defaults to 100000000 lamports. SOLSAVER_RESERVE defaults to 1000000 lamports across the wallet. Adjust it for actual batch count and network fees. The estimate assumes 10% cleanup fees. Output uses zero-based wallet indexes. A hold or exit 2 requires investigation. Preserve checkpoint files as private data. Quick and full checks retain separate histories in the same file. Use the same wallet list for both modes. Removed wallets are dropped on the next successful write. Review deep changes even if quick rent stays below the minimum.

For full scans on any tool, enable SOLSAVER_ALLOW_FULL=1 only with an approved server key in SOLSAVER_INTEGRATION_KEY. Full scans may consume more capacity. Trial keys are quick-only. No retries with anonymous credentials.

## Python and local MCP

Use Python 3.11+ from tools/python. Use the checkout directly or run `python -m pip install -e .` from tools/python in your virtual environment. Keep the checkout intact. The Python adapter calls Node using a JSON pipe. Addresses and access keys stay out of CLI arguments. It is distributed as source here.

```python
import os
from solsaver import scan
report = scan(os.environ["PUBLIC_ADDRESS"])
if report["complete"]:
    print(report["quickGrossLamports"])
```

For MCP, install requirements.txt in a virtual environment and launch server.py with that environment's Python using stdio. Set SOLSAVER_WALLETS to an explicit comma-separated allowlist. The only tool is check_solana_rent. Full mode is disabled by default. Keep your key in the server environment, never in a prompt. Use a trusted MCP client. Review its data policies before disclosing addresses.

## Private Telegram operator bot

Create a dedicated bot with BotFather. Set TELEGRAM_BOT_TOKEN and TELEGRAM_ALLOWED_IDS (comma-separated numeric user IDs, maximum 25). Run one worker with `node tools/telegram.mjs`. Only private messages from the approved individuals are accepted. The bot uses long polling. Disable any competing webhook before deployment. Telegram receives messages, including addresses and estimates. Avoid sensitive wallets. Never use group chats.

Commands are /scan ADDRESS, /fullscan ADDRESS, /watch ADDRESS, /history, /stop, /portfolio, /recover and /referral. Set SOLSAVER_PARTNER to a public partner ID if needed. One hourly watch per user, five recent manual checks and all session state in memory. Restart clears watches. Links open the official website. No funds move from Telegram. The operator is responsible for user consent and service quotas.

## Tests

Run `node --test tools/telegram.test.mjs` and, from tools/python after installing requirements, `python -m unittest`. Tests use simulated responses and do not send messages.

## Route small wallets to an owner review

Use [recovery-route.mjs](./recovery-route.mjs) on your server with a complete SDK result. Supply the current cleanup rate and minimum account count from SOLSAVER's public config, recent activity from your own records, an operator fee cap, a minimum net and a conservative network reserve. The helper estimates eligible token-account proceeds only. It deliberately uses the base cleanup rate even if a volume discount might apply.

For `web`, offer the owner an explicit review. Only call `review({consentToAttribution:true})` after obtaining permission and scanning with a key. Review URLs are private. An `inspect` result only indicates additional inventory that needs investigation. Web review has its own live prices and is never authorized by the local routing estimate. For `bulk-review`, call `prepare()` only when requested. Check the returned quote and local policy again. Never change the route automatically after a policy failure.

### Watch without an open browser

Schedule Autopilot above on your own always-on machine. For optional alerts, start your dedicated Telegram bot in a private chat and set TELEGRAM_BOT_TOKEN and SOLSAVER_ALERT_CHAT (your own positive numeric chat ID). Verify the ID independently before enabling delivery. Every new review decision sends only the one-based wallet number in your configured list. The operator log uses zero-based indexes. No address, amount, signing request or private link is sent. Keep the list order stable. Delivery failure stops before saving that checkpoint. A retry can repeat an alert. Unset SOLSAVER_ALERT_CHAT to disable alerts. Stop the schedule to stop checks.
