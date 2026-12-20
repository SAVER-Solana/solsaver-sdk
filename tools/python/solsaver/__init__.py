"""Read-only Python client for the SOLSAVER Node SDK."""
import json
import os
import re
import subprocess
from pathlib import Path


class ScanError(Exception):
    """A scan could not produce a report."""


def scan(address: str, *, full: bool = False) -> dict:
    """Scan a public address and return estimated lamports as decimal strings."""
    if not isinstance(address, str) or not re.fullmatch(r"[1-9A-HJ-NP-Za-km-z]{32,44}", address):
        raise ValueError("Expected a public Solana address")
    if type(full) is not bool:
        raise ValueError("full must be a boolean")
    env = {k: os.environ[k] for k in ("PATH", "SystemRoot", "SOLSAVER_INTEGRATION_KEY") if k in os.environ}
    if full and not env.get("SOLSAVER_INTEGRATION_KEY"):
        raise ScanError("FULL_ACCESS_REQUIRED")
    try:
        result = subprocess.run(
            ["node", str(Path(__file__).with_name("bridge.mjs"))],
            input=json.dumps({"address": address, "full": full}), capture_output=True,
            text=True, timeout=500 if full else 75, check=True, env=env,
        )
        data = json.loads(result.stdout)
    except (OSError, subprocess.SubprocessError, ValueError):
        raise ScanError("SDK_UNAVAILABLE") from None
    if "error" in data:
        raise ScanError(data["error"])
    return data
