"""Offline tests for the optional Aliyun preflight. No CLI credentials required."""

import errno
import hashlib
import importlib.util
import socket
import subprocess
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location(
    "preflight", Path(__file__).with_name("verify-android-cn.py")
)
preflight = importlib.util.module_from_spec(spec)
spec.loader.exec_module(preflight)


class PreflightTests(unittest.TestCase):
    def test_checks_the_body_against_both_pins(self):
        pins = [(3, hashlib.sha256(b"old").hexdigest()), (5, hashlib.sha256(b"newer").hexdigest())]
        self.assertTrue(preflight.matches(b"old", "sha256", pins))
        self.assertTrue(preflight.matches(b"newer", "sha256", pins))
        self.assertFalse(preflight.matches(b"other", "sha256", pins))

    def probe(self, urls, responses):
        with (
            patch.object(preflight, "HTTPSConnection") as connection,
            patch.object(preflight.time, "sleep"),
        ):
            connection.return_value.getresponse.side_effect = responses
            return preflight.probe(
                {
                    "urls": urls,
                    "algorithm": "sha256",
                    "pins": [(4, hashlib.sha256(b"good").hexdigest())],
                }
            )

    def test_github_fallback_verifies_mirror_bytes(self):
        urls = preflight.github(
            "gf-data-tools/gf-data-us", "b" * 40, "asset/avgtxt/1-1-1.txt", True
        )
        self.assertIn("/main/", urls[0])
        self.assertTrue(all("b" * 40 in u for u in urls[1:]))
        result = self.probe(
            urls,
            [
                ConnectionResetError(),
                Mock(status=200, read=lambda n: b"fake"),
                Mock(status=200, read=lambda n: b"good"),
            ],
        )
        self.assertEqual(
            [r.get("error") for r in result],
            ["ConnectionResetError", "size or checksum mismatch", None],
        )

    def test_retries_only_transient_sekai_failures(self):
        url = preflight.SEKAI + "sample.json"
        result = self.probe(
            [url], [socket.gaierror(), Mock(status=503), Mock(status=200, read=lambda n: b"good")]
        )
        self.assertEqual([r.get("error") for r in result], ["gaierror", "HTTP 503", None])
        failures = [OSError(errno.ENETUNREACH, "No network")] * 4
        self.assertEqual([a["error"] for a in self.probe([url], failures)], ["ENETUNREACH"] * 3)
        self.assertEqual(len(self.probe([url], [Mock(status=403)])), 1)
        self.assertEqual(len(self.probe([url], [TimeoutError()] * 5)), 3)
        self.assertEqual(len(self.probe([url], [Mock(status=200, read=lambda n: b"fake")])), 1)

    def test_cleanup_runs_on_failed_invocation(self):
        actions = []

        def fake_cli(service, action, *args):
            actions.append(action)
            if action == "GetCallerIdentity":
                return {"AccountId": "123"}
            if action == "InvokeFunction":
                raise RuntimeError("test invocation")
            if action == "ListFunctions":
                return {"functions": []}
            return {}

        with (
            patch.object(preflight, "cli", fake_cli),
            patch("builtins.print"),
            self.assertRaisesRegex(RuntimeError, "test invocation"),
        ):
            preflight.run({})
        self.assertEqual(actions[-2:], ["DeleteFunction", "ListFunctions"])

    def test_cli_handles_empty_delete_response_and_redacts_failure(self):
        with patch.object(subprocess, "run", return_value=Mock(stdout=b"\n")):
            self.assertEqual(preflight.cli("fc", "DeleteFunction"), {})
        with (
            patch.object(subprocess, "run", side_effect=subprocess.TimeoutExpired(["private"], 1)),
            self.assertRaisesRegex(RuntimeError, "^aliyun fc DeleteFunction failed$"),
        ):
            preflight.cli("fc", "DeleteFunction")


if __name__ == "__main__":
    unittest.main()
