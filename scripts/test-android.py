"""Run Onlystory on a test Android emulator, optionally checking sources from Hangzhou."""

import argparse
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import time
from contextlib import contextmanager
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "android/app/build/outputs/apk"
PACKAGE = "io.github.kriss_spy.onlystory"
NATIVE_TESTS = [
    "PluginLifecycleTest",
    "MediaCodecTest#criAudioToVorbis",
    "MediaStorageTest",
]


def output(*command, timeout=30, **kwargs):
    return subprocess.check_output(
        command, text=True, timeout=timeout, **kwargs
    ).strip()


def check_serial(serial):
    if not re.fullmatch(r"emulator-[0-9]+", serial):
        raise ValueError(
            "Choose an Android SDK emulator, for example --serial emulator-5554."
        )
    return serial


def software_emulation():
    return sys.platform == "linux" and not os.access("/dev/kvm", os.R_OK | os.W_OK)


def verify_pair(apk, tests):
    # Installing an unrelated APK could silently run the tests against an
    # earlier Onlystory installation on a persistent emulator.
    home = os.getenv("ANDROID_HOME")
    if not home:
        raise ValueError("Set ANDROID_HOME to the Android SDK root.")
    tools = max((Path(home) / "build-tools").glob("36.*"), default=None)
    if not tools:
        raise ValueError("Install Android SDK Build Tools 36.")
    for path, package in ((apk, PACKAGE), (tests, PACKAGE + ".test")):
        badging = output(tools / "aapt2", "dump", "badging", path).splitlines()
        if "application-debuggable" not in badging or not any(
            line.startswith(f"package: name='{package}' ") for line in badging
        ):
            raise ValueError(f"Expected an Onlystory debug APK for {package}.")

    def signer(path):
        tool = "apksigner.bat" if os.name == "nt" else "apksigner"
        info = output(tools / tool, "verify", "--print-certs", path)
        match = re.search(r"Signer #1 certificate SHA-256 digest: ([a-f0-9]{64})", info)
        if not match:
            raise ValueError(f"Could not identify signer of {path.name}")
        return match[1]

    if signer(apk) != signer(tests):
        raise ValueError("The APK and test APK must share a debug signing key.")
    print(f"Verified {apk.name} and test APK signing key.", flush=True)


def booted_emulator(serial, timeout, process=None, software=False):
    adb = ["adb", "-s", check_serial(serial)]
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if process and process.poll() is not None:
            raise RuntimeError(
                "Emulator exited during startup. Check .cache/android-lab/emulator.log"
            )
        try:
            boot = output(
                *adb,
                "shell",
                "getprop",
                "sys.boot_completed",
                stderr=subprocess.DEVNULL,
            )
            if boot == "1":
                if output(*adb, "shell", "getprop", "ro.kernel.qemu") != "1":
                    raise ValueError("Refusing installation on a non-emulator device.")
                return adb
            if software and process:
                # Before zygote preloads Build, allow extra time for Android's
                # own watchdog on a disposable, software-rendered AOSP image.
                # No changes to attached devices, production images or the APK.
                software = False
                subprocess.run(
                    [
                        *adb,
                        "shell",
                        (
                            'if [ "$(getprop ro.kernel.qemu)" = 1 ] && '
                            '[ "$(getprop ro.build.type)" = userdebug ] && '
                            '[ -z "$(getprop ro.hw_timeout_multiplier)" ] && command -v su >/dev/null; '
                            "then su 0 setprop ro.hw_timeout_multiplier 20; fi"
                        ),
                    ],
                    check=False,
                    timeout=30,
                )
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
            pass
        time.sleep(5)
    raise TimeoutError(f"{serial} did not finish booting in {timeout} seconds")


@contextmanager
def device(args):
    if args.serial:
        yield booted_emulator(args.serial, args.boot_timeout)
        return
    if args.avd not in output("emulator", "-list-avds").splitlines():
        raise ValueError("Unknown AVD. Use emulator -list-avds to see available names.")
    # The emulator reports its own console port. Never select another session's
    # device by guessing the next port or taking the first entry in adb devices.
    log = ROOT / ".cache/android-lab/emulator.log"
    log.parent.mkdir(parents=True, exist_ok=True)
    with socket.socket() as listener, log.open("wb") as stream:
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        listener.settimeout(60)
        software = software_emulation()
        command = [
            "emulator",
            "-avd",
            args.avd,
            "-read-only",
            "-no-snapshot",
            "-no-audio",
            "-no-window",
            "-no-boot-anim",
            "-gpu",
            # Direct SwiftShader crashed libGLESv2 on the accelerated Linux
            # host. Use its ANGLE backend there and keep the tested VPS mode.
            "swangle" if sys.platform == "linux" and not software else "swiftshader",
            "-feature",
            "-Vulkan",
            "-report-console",
            f"tcp:{listener.getsockname()[1]},max=45",
        ]
        env = os.environ.copy()
        if software:
            print(
                "Using slow software emulation. A cold boot can take several minutes.",
                flush=True,
            )
            command += [
                "-accel",
                "off",
                "-cores",
                "2",
                "-memory",
                "3072",
                "-skin",
                "400x780",
            ]
            env["ANDROID_I_WANT_MY_TCG"] = "yes"
        if shutil.which("agent-display"):
            command.insert(0, "agent-display")
        process = subprocess.Popen(
            command,
            stdout=stream,
            stderr=subprocess.STDOUT,
            env=env,
            start_new_session=True,
        )
        serial = None
        try:
            with listener.accept()[0] as peer:
                peer.settimeout(10)
                port = int(peer.makefile("rb").read(32).strip(b"\x00\r\n "))
            serial = f"emulator-{port}"
            print(f"Waiting for {args.avd} on {serial}", flush=True)
            adb = booted_emulator(serial, args.boot_timeout, process, software)
            if software:
                # Match the small software renderer surface to a phone-sized
                # CSS viewport without editing the selected AVD's config.
                subprocess.run(
                    [*adb, "shell", "wm", "density", "160"], check=True, timeout=120
                )
            yield adb
        finally:
            try:
                if serial and process.poll() is None:
                    subprocess.run(
                        ["adb", "-s", serial, "emu", "kill"], timeout=30, check=False
                    )
                process.wait(timeout=30)
            except subprocess.TimeoutExpired:
                if os.name == "posix":
                    os.killpg(process.pid, signal.SIGTERM)
                else:
                    process.terminate()
                process.wait(timeout=30)


def result_ok(text, expected):
    # am instrument can return exit code zero after a failed assertion or a
    # crashed process. Require the runner's test count and completion code.
    return re.search(
        rf"(?m)^OK \({expected} tests?\)\s*$", text
    ) is not None and text.rstrip().endswith("INSTRUMENTATION_CODE: -1")


def instrument(adb, disposable, native_only=False):
    subprocess.run([*adb, "shell", "wm", "dismiss-keyguard"], check=True, timeout=60)
    tests = NATIVE_TESTS if native_only else [*NATIVE_TESTS, "OfflineSmokeTest"]
    classes = ",".join(PACKAGE + "." + test for test in tests)
    print(f"Running {classes} on {adb[-1]}", flush=True)
    if disposable and not native_only:
        print(
            "Including GFL1 final-write recovery on the disposable profile.", flush=True
        )
    # The first WebView launch under software emulation can exceed AndroidX's
    # default 45 seconds before any application JavaScript has run.
    timing = (
        [
            "-e",
            "activityLifecycleChangeTimeoutMillis",
            "600000",
            "-e",
            "webViewTimeoutMillis",
            "600000",
        ]
        if software_emulation()
        else []
    )
    result = output(
        *adb,
        "shell",
        "am",
        "instrument",
        "-w",
        "-r",
        "-e",
        "class",
        classes,
        "-e",
        "disposable",
        str(disposable).lower(),
        *timing,
        PACKAGE + ".test/androidx.test.runner.AndroidJUnitRunner",
        timeout=1800 if timing else 900,
    )
    print(result, flush=True)
    if not result_ok(result, len(tests)):
        raise RuntimeError(
            "Android instrumentation failed or did not run every selected test."
        )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    choice = parser.add_mutually_exclusive_group(required=True)
    choice.add_argument(
        "--avd", help="Launch a disposable copy of this AVD and close it on exit"
    )
    choice.add_argument(
        "--serial",
        type=check_serial,
        help="Use a running dedicated emulator and leave it open",
    )
    parser.add_argument(
        "--boot-timeout", type=int, default=1800, help="Cold boot timeout in seconds"
    )
    parser.add_argument(
        "--apk", type=Path, help="Use a previously built debug APK with the same signer"
    )
    parser.add_argument(
        "--test-apk",
        type=Path,
        help="Use a matching prebuilt test APK with --apk, skipping local builds",
    )
    parser.add_argument(
        "--cn", action="store_true", help="Also run a billable private Aliyun preflight"
    )
    parser.add_argument(
        "--split",
        action="store_true",
        help="Test the APK's reader in host Chromium and native storage and codecs on Android separately",
    )
    args = parser.parse_args()
    if args.test_apk and not args.apk:
        parser.error("--test-apk requires --apk")
    apk = args.apk.resolve() if args.apk else OUTPUT / "debug/app-debug.apk"
    tests = (
        args.test_apk.resolve()
        if args.test_apk
        else OUTPUT / "androidTest/debug/app-debug-androidTest.apk"
    )
    os.chdir(ROOT)
    if args.apk:
        if not apk.is_file():
            parser.error(f"Missing APK: {apk}")
    else:
        subprocess.run(["node", "scripts/build-android.mjs", "--candidate"], check=True)
    if args.test_apk:
        if not tests.is_file():
            parser.error(f"Missing test APK: {tests}")
    else:
        gradle = "gradlew.bat" if os.name == "nt" else "./gradlew"
        subprocess.run(
            [gradle, ":app:assembleDebugAndroidTest", ":app:testDebugUnitTest"],
            cwd="android",
            check=True,
        )
    verify_pair(apk, tests)
    cn = None
    if args.cn:
        cn = subprocess.run(
            [sys.executable, "scripts/verify-android-cn.py", apk, "--run"], check=False
        )
    if args.split:
        display = ["agent-display"] if shutil.which("agent-display") else []
        subprocess.run(
            [*display, "node", "scripts/test-android-web.mjs", apk], check=True
        )
    with device(args) as adb:
        for item in (apk, tests):
            print(f"Installing {item.name} on {adb[-1]}", flush=True)
            # The guest may spend minutes verifying the 157 MiB package after
            # adb has finished uploading it on a host without virtualization.
            subprocess.run(
                [*adb, "install", "-r", "-t", item], check=True, timeout=1800
            )
        instrument(adb, disposable=bool(args.avd), native_only=args.split)
    print(
        "PASS Android native checks. The reader ran separately in Chromium."
        if args.split
        else "PASS Android emulator checks"
    )
    if cn:
        cn.check_returncode()


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as exc:
        sys.exit(str(exc))
