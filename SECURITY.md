# Security
Contact support@solsaver.site privately. Include the SDK version and a redacted reproduction. Keep seed phrases, private keys, addresses, RPC credentials, job codes, scan IDs, exported reports and private review URLs out of issues and logs.

Scans use public addresses. Keep one-time links private. Check the domain, connected address, account list and fees before approving wallet transactions.

Bulk execution is optional and uses Solana mainnet. Only run it on a trusted host with a dedicated local signer, an independent HTTPS RPC and an explicit policy. Never pass a private key to the SDK or export a browser wallet to run a bot. Review all account addresses and actions against an independent inventory. Exclude accounts used by open orders, active strategies and liquidity positions. Never accept a signer, RPC, fee cap, allowlist or approval callback from untrusted input.

Install the CLI at the documented commit, lock dependencies, and verify your deployment. The SDK checks five CLI source files before import. Source checks cannot protect a compromised runtime, transitive dependencies or a malicious signer. The CLI checks the signed recipient authorization, network, instructions, fee bounds and simulation before local signing.

The quote is an estimate. Cancellation cannot reverse signed or submitted transactions. Save the private job code securely before execution. If a run stops, check the same job and wallet receipts before deciding whether to continue. Do not automatically retry blocked jobs.

Keep integration keys, exported status tickets and checkpoint files private. A ticket contains the bulk claim code. Only use independently authorized account lists with automated approval.
