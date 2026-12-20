import os
import unittest
from unittest.mock import patch
from types import SimpleNamespace
import solsaver
import server

address = "1" * 32


class Tests(unittest.TestCase):
    def test_invalid(self):
        with self.assertRaises(ValueError):
            solsaver.scan("not a public address")

    def test_bridge(self):
        with patch("subprocess.run", return_value=SimpleNamespace(stdout='{"complete":false}')) as call:
            self.assertFalse(solsaver.scan(address)["complete"])
            self.assertNotIn(address, call.call_args.args[0])

    def test_no_key(self):
        with patch.dict(os.environ, {}, clear=True), self.assertRaises(solsaver.ScanError):
            solsaver.scan(address, full=True)

    def test_mcp(self):
        with patch.object(server, "allowed", {address}), patch.dict(os.environ, {}, clear=True):
            self.assertEqual(server.check_solana_rent("bad")["error"], "ADDRESS_NOT_ENABLED")
            self.assertEqual(server.check_solana_rent(address, True)["error"], "FULL_DISABLED")
