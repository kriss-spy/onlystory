"""Offline tests for emulator selection and the instrumentation pass criteria."""

import importlib.util
import unittest
from argparse import Namespace
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "lab", Path(__file__).with_name("test-android.py")
)
lab = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lab)


class EmulatorTests(unittest.TestCase):
    def test_refuses_unrelated_release_or_mismatched_apks_before_install(self):
        package = f"package: name='{lab.PACKAGE}' versionCode='3'"
        debug = package + "\napplication-debuggable"
        certificate = "Signer #1 certificate SHA-256 digest: "
        apk, tests = Path("reader.apk"), Path("test.apk")
        with (
            patch.dict(lab.os.environ, {"ANDROID_HOME": "/sdk"}),
            patch.object(Path, "glob", return_value=[Path("36.0.0")]),
            patch.object(lab, "output") as output,
        ):
            for value in (package, debug.replace(lab.PACKAGE, "other.app")):
                output.return_value = value
                with self.assertRaisesRegex(ValueError, "Onlystory debug"):
                    lab.verify_pair(apk, tests)
            output.side_effect = [debug, debug]
            with self.assertRaisesRegex(ValueError, "onlystory.test"):
                lab.verify_pair(apk, tests)
            output.side_effect = [
                debug,
                debug.replace(lab.PACKAGE, lab.PACKAGE + ".test"),
                certificate + "a" * 64,
                certificate + "b" * 64,
            ]
            with self.assertRaisesRegex(ValueError, "signing key"):
                lab.verify_pair(apk, tests)

    def test_prebuilt_pair_skips_builds_and_verifies_before_install(self):
        adb = ["adb", "-s", "emulator-5554"]
        argv = ["lab", "--avd", "test", "--apk", "app.apk", "--test-apk", "tests.apk"]
        with (
            patch.object(lab.sys, "argv", argv),
            patch.object(lab.os, "chdir"),
            patch.object(Path, "is_file", return_value=True),
            patch.object(lab, "verify_pair") as verify,
            patch.object(lab, "device") as device,
            patch.object(lab, "instrument") as instrument,
            patch.object(lab.subprocess, "run") as run,
            patch("builtins.print"),
        ):
            device.return_value.__enter__.return_value = adb
            verify.side_effect = ValueError("invalid pair")
            with self.assertRaisesRegex(ValueError, "invalid pair"):
                lab.main()
            run.assert_not_called()
            device.assert_not_called()
            verify.side_effect = None
            lab.main()
            pair = [Path("app.apk").resolve(), Path("tests.apk").resolve()]
            self.assertEqual(verify.call_args.args, tuple(pair))
            self.assertEqual(
                [call.args[0] for call in run.call_args_list],
                [[*adb, "install", "-r", "-t", p] for p in pair],
            )
            instrument.assert_called_once_with(adb, disposable=True, native_only=False)

    def test_rejects_physical_and_unverified_devices(self):
        with patch.object(lab, "output") as adb:
            for serial in ("device", "192.0.2.1:5555", "emulator-5554 extra", ""):
                with self.assertRaises(ValueError):
                    lab.booted_emulator(serial, 10)
            adb.assert_not_called()
            adb.side_effect = ["1", "0"]
            with self.assertRaisesRegex(ValueError, "non-emulator"):
                lab.booted_emulator("emulator-5554", 10)

    def test_external_emulator_is_never_shut_down_or_given_a_fixture(self):
        args = Namespace(serial="emulator-5556", boot_timeout=10)
        passed = "OK (4 tests)\n\nINSTRUMENTATION_CODE: -1"
        with (
            patch.object(lab, "output", side_effect=["1", "1", passed]) as output,
            patch.object(lab.subprocess, "run") as run,
            patch("builtins.print"),
        ):
            with lab.device(args) as adb:
                self.assertEqual(adb, ["adb", "-s", args.serial])
                lab.instrument(adb, disposable=False)
            run.assert_called_once()
            self.assertIn("dismiss-keyguard", run.call_args.args[0])
            command = output.call_args.args
            self.assertEqual(command[command.index("disposable") + 1], "false")
            self.assertNotIn("StoryPlaybackTest", " ".join(command))

    def test_rejects_failed_partial_and_crashed_runs_even_on_shell_success(self):
        passed = "INSTRUMENTATION_RESULT: stream=\n\nOK (3 tests)\n\nINSTRUMENTATION_CODE: -1\n"
        self.assertTrue(lab.result_ok(passed, 3))
        self.assertFalse(lab.result_ok(passed, 4))
        self.assertFalse(lab.result_ok(passed.replace("-1", "0"), 3))
        self.assertFalse(lab.result_ok("FAILURES!!!\nINSTRUMENTATION_CODE: -1", 3))
        self.assertFalse(lab.result_ok("INSTRUMENTATION_FAILED: Process crashed.", 3))

    def test_split_mode_requires_all_native_tests_and_excludes_webview(self):
        with (
            patch.object(lab.subprocess, "run"),
            patch.object(
                lab, "output", return_value="OK (3 tests)\nINSTRUMENTATION_CODE: -1"
            ) as output,
            patch("builtins.print"),
        ):
            lab.instrument(
                ["adb", "-s", "emulator-5554"], disposable=True, native_only=True
            )
            command = " ".join(output.call_args.args)
            self.assertIn("MediaStorageTest", command)
            self.assertNotIn("OfflineSmokeTest", command)
            with self.assertRaises(RuntimeError):
                lab.instrument(["adb", "-s", "emulator-5554"], disposable=True)


if __name__ == "__main__":
    unittest.main()
