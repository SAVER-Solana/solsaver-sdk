"""Local MCP server. Only explicitly allowed public addresses may be scanned."""
import os
import threading
import time

from mcp.server.fastmcp import FastMCP
from solsaver import scan

server = FastMCP("SOLSAVER")
allowed = set(os.getenv("SOLSAVER_WALLETS", "").split(","))
lock = threading.Lock()
last = float("-inf")


@server.tool()
def check_solana_rent(address: str, full: bool = False) -> dict:
    """Read-only estimates for an approved address. Never sign or send funds."""
    global last
    if not address or address not in allowed:
        return {"error": "ADDRESS_NOT_ENABLED"}
    if full and os.getenv("SOLSAVER_ALLOW_FULL") != "1":
        return {"error": "FULL_DISABLED"}
    with lock:
        if time.monotonic() - last < 22:
            return {"error": "RATE_LIMIT"}
        last = time.monotonic()
        return scan(address, full=full)


if __name__ == "__main__":
    server.run(transport="stdio")
