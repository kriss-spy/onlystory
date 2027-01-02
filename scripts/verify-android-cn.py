"""Check opening-story inputs from mainland China using a temporary private function.

Run with a locally built Onlystory APK. Without --run this only lists the plan.
--run uses the configured aliyun CLI profile and may incur Function Compute fees.
No triggers are created. The function returns checks, never the source files.
"""

import argparse
import base64
import errno
import gzip
import hashlib
import io
import json
import os
import re
import secrets
import signal
import socket
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPException, HTTPSConnection, IncompleteRead
from pathlib import Path
from urllib.parse import urlsplit
from zipfile import ZIP_DEFLATED, ZipFile

REGION = "cn-hangzhou"
RAW = "https://raw.githubusercontent.com/"
SEKAI = "https://storage.sekai.best/"
LUKA = SEKAI + "sekai-live2d-assets/live2d/motion/v1/main/24_luka/24luka_motion_base/facial/"
# Small non-audio resource samples from the reviewed regional resdata manifests.
# Bind each sample to its manifest's Git blob ID so refreshing pins fails closed.
GFL = {
    "gf-data-us": (
        "294b48b3f6d964a9c6c73d39e6d9c0dd0ddf328e",
        (
            "https://gfus-cdn.sunborngame.com/android/"
            "7McKHevTcjk7Xov3Tg2ilenwPDLaM18Ar1KOOSO28HKeqjpwzynsd7tHS4TK4nKassettextes.ab"
        ),
        1367245,
        "57368ecd7cf87d6150675d738d3de88a8bf20834",
    ),
    "gf-data-ch": (
        "7f7da3db58721921054e28808ed46e8b4a2184ab",
        (
            "https://gf-cn.cdn.sunborngame.com/pc3080/"
            "UneBV7kQD6soDYnw8pfRTF6Tw4Y38yOuzExxrlk4xyIvKEK6cqxx3sxOO1pUIassettextes.ab"
        ),
        1436139,
        "50586da204feb3244cea884b483bd1eaf2399922",
    ),
}


def github(repo, revision, path, live=False):
    if not re.fullmatch("[0-9a-f]{40}", revision):
        raise ValueError("Invalid GitHub revision")
    pinned = f"{repo}/{revision}/{path}"
    return [
        RAW + (f"{repo}/main/{path}" if live else pinned),
        "https://gh-proxy.com/" + RAW + pinned,
        f"https://cdn.jsdelivr.net/gh/{repo}@{revision}/{path}",
    ]


def plan(apk):
    checks = {}

    def add(name, urls, algorithm, pins):
        for size, digest in pins:
            if not 0 < size <= 2_000_000 or not re.fullmatch("[0-9a-f]+", digest):
                raise ValueError(f"Invalid pin for {name}")
        checks[name] = {"urls": urls, "algorithm": algorithm, "pins": pins}

    with ZipFile(apk) as bundle:
        repo = None
        for row in bundle.read("assets/github-pins.tsv").decode().splitlines():
            fields = row.split("\t")
            if fields[0] == "@":
                repo, revision = fields[1:3]
                continue
            blob, size, path = fields
            if repo == "gf-data-tools/gf-data-us" and path == "asset/avgtxt/1-1-1.txt":
                add("gfl1-1-1-1", github(repo, revision, path, True), "blob", [(int(size), blob)])
            if (
                repo in ("gf-data-tools/gf-data-us", "gf-data-tools/gf-data-ch")
                and path == "resdata_no_hash.json"
            ):
                key = repo.split("/")[1]
                expected, url, size, digest = GFL[key]
                if blob != expected:
                    raise ValueError(f"Review {key} asset_textes pin after manifest update")
                add(key + "-asset_textes", [url], "sha1", [(size, digest)])

        for item in json.loads(bundle.read("assets/sources.json")):
            url = item["url"]
            original = re.fullmatch(
                re.escape(RAW) + r"ba-archive/blue-archive/([0-9a-f]{40})/"
                r"(apps/blue-archive-story-viewer/public/story/main/11000\.json)",
                url,
            )
            if original:
                add(
                    "ba-jp-11000",
                    github("ba-archive/blue-archive", *original.groups()),
                    "sha256",
                    [(item["bytes"], item["sha256"])],
                )
            if re.fullmatch(
                r"https://prod-clientpatch\.bluearchiveyostar\.com/\w+/"
                r"MediaResources/Prologue/UIs/03_Scenario/01_Background/BG_Black\.jpg",
                url,
            ):
                add("ba-jp-background", [url], "sha256", [(item["bytes"], item["sha256"])])
        if len(checks) != 5:
            raise ValueError("APK is missing expected GFL1 or BA inputs")

        # A previous APK can contain the same recipe but lack its alternate digests.
        js = b"\n".join(
            bundle.read(f)
            for f in bundle.namelist()
            if f.startswith("assets/public/assets/pjsk-") and f.endswith(".js")
        )
        revisions = json.loads(
            (
                Path(__file__).resolve().parents[1] / "src/downloads/pjsk-live2d-revisions.json"
            ).read_bytes()
        )
        for unit in (4, 50000):
            name = f"pjsk-cn-unit-{unit}"
            (recipe,) = [
                f
                for f in bundle.namelist()
                if f.startswith(f"assets/public/assets/{name}.json-") and f.endswith(".bin")
            ]
            chapter = json.loads(gzip.decompress(bundle.read(recipe)))
            script = chapter["scenario"]
            url = script["sourceUrl"]
            if not re.fullmatch(
                re.escape(SEKAI) + r"sekai-cn-assets/scenario/unitstory/[\w-]+/\w+\.asset", url
            ):
                raise ValueError(f"Unexpected scenario URL for {name}")
            add(name, [url], "sha256", [(script["bytes"], script["sha256"])])
            faces = 0
            for item in chapter["media"]["files"]:
                url = item.get("sourceUrl") or ""
                if not re.fullmatch(re.escape(LUKA) + r"face_\w+\.motion3\.json", url):
                    continue
                faces += 1
                pins = [(item["bytes"], item["sha256"])]
                alternate = revisions.get(url)
                if alternate and alternate["sha256"].encode() in js:
                    pins.append((alternate["bytes"], alternate["sha256"]))
                add(url.rsplit("/", 1)[1], [url], "sha256", pins)
            if not faces:
                raise ValueError(f"No Luka motion files found in {name}")
    return checks


def matches(data, algorithm, pins):
    if algorithm == "blob":
        digest = hashlib.sha1(f"blob {len(data)}\0".encode() + data)
    else:
        digest = hashlib.new(algorithm, data)
    return any(len(data) == size and digest.hexdigest() == expected for size, expected in pins)


def probe(check):
    attempts = []
    limit = max(size for size, _ in check["pins"])
    urls = check["urls"]
    sekai = urls[0].startswith(SEKAI)
    backoff = [0, 0.5, 1.5]
    for i, url in enumerate(urls * len(backoff) if sekai else urls):
        if sekai and i:
            time.sleep(backoff[i])
        source = urlsplit(url)
        connect, idle = (15, 30)
        if len(check["urls"]) > 1:
            connect, idle = (5, 8) if url.startswith(RAW) else (8, 15)
        conn = HTTPSConnection(source.hostname, timeout=connect)
        started = time.monotonic()
        result = {"host": source.hostname}
        attempts.append(result)
        try:
            conn.connect()
            conn.sock.settimeout(idle)
            conn.request(
                "GET",
                source.path,
                headers={
                    "User-Agent": "Dalvik/2.1.0 (Linux; U; Android 15)",
                    "Accept-Encoding": "identity",
                },
            )
            response = conn.getresponse()
            if response.status != 200:
                result["error"] = f"HTTP {response.status}"
                if sekai and response.status not in (408, 429, 500, 502, 503, 504):
                    break
                continue
            body = response.read(limit + 1)
            result["bytes"] = len(body)
            if matches(body, check["algorithm"], check["pins"]):
                break
            result["error"] = "size or checksum mismatch"
            if sekai:
                break
        except (OSError, HTTPException) as exc:
            result["error"] = type(exc).__name__
            transient = isinstance(
                exc, (TimeoutError, ConnectionError, socket.gaierror, IncompleteRead)
            )
            if type(exc) is OSError:
                result["error"] = errno.errorcode.get(exc.errno, "OSError")
                transient = exc.errno in (errno.ENETUNREACH, errno.EHOSTUNREACH, errno.ENETDOWN)
            if sekai and not transient:
                break
        finally:
            conn.close()
            result["ms"] = round((time.monotonic() - started) * 1000)
    return attempts


def handler(event, context):
    # The invocation payload cannot specify a URL or retrieve a response body.
    checks = json.loads(Path(__file__).with_name("checks.json").read_bytes())
    with ThreadPoolExecutor(max_workers=5) as pool:
        results = dict(zip(checks, pool.map(probe, checks.values())))
    return json.dumps(
        {"region": os.getenv("FC_REGION") or getattr(context, "region", None), "results": results}
    )


def cli(service, action, *args):
    # Suppress raw provider output on errors. It can contain account identifiers.
    try:
        result = subprocess.run(
            ["aliyun", service, action, "--region", REGION, *args],
            capture_output=True,
            timeout=220,
            check=True,
        )
        return json.loads(result.stdout.strip() or b"{}")
    except (subprocess.SubprocessError, OSError, ValueError):
        raise RuntimeError(f"aliyun {service} {action} failed") from None


def run(checks):
    account = cli("sts", "GetCallerIdentity")["AccountId"]
    if not account.isdecimal():
        raise RuntimeError("Unexpected Aliyun account identifier")
    name = "onlystory-preflight-" + secrets.token_hex(8)

    def fc(action, *args):
        return cli(
            "fc",
            action,
            "--endpoint",
            f"{account}.{REGION}.fc.aliyuncs.com",
            "--read-timeout",
            "200",
            *args,
        )

    data = io.BytesIO()
    with ZipFile(data, "w", ZIP_DEFLATED) as package:
        package.write(__file__, "index.py")
        package.writestr("checks.json", json.dumps(checks))
    config = {
        "functionName": name,
        "runtime": "python3.10",
        "handler": "index.handler",
        "internetAccess": True,
        "memorySize": 512,
        "cpu": 0.35,
        "diskSize": 512,
        "timeout": 180,
        "code": {"zipFile": base64.b64encode(data.getvalue()).decode()},
    }

    def exists():
        return any(
            f["functionName"] == name for f in fc("ListFunctions", "--prefix", name)["functions"]
        )

    print(f"Private function {name} in {REGION}", flush=True)
    created = False
    try:
        fc("CreateFunction", "--body", json.dumps(config))
        created = True
        report = fc("InvokeFunction", "--functionName", name, "--body", "{}")
        if isinstance(report, str):
            report = json.loads(report)
        if report.get("region") != REGION or report.get("results", {}).keys() != checks.keys():
            raise RuntimeError("Incomplete or unexpected Function Compute response")
        return report["results"]
    finally:
        # A dropped CreateFunction response can leave a resource behind.
        if created or exists():
            fc("DeleteFunction", "--functionName", name)
        if exists():
            raise RuntimeError(f"Check cleanup for {name}")
        print("Verified function removal.", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("apk", type=Path)
    parser.add_argument("--run", action="store_true", help="Run billable probes in Hangzhou")
    args = parser.parse_args()
    checks = plan(args.apk)
    if not args.run:
        for name, sample in checks.items():
            print(name, " -> ".join(urlsplit(url).hostname for url in sample["urls"]))
        print(f"{len(checks)} planned checks. Add --run to execute.")
        return 0

    def stop(signum, frame):
        raise SystemExit(128 + signum)

    signal.signal(signal.SIGTERM, stop)
    results = run(checks)
    failed = 0
    for name, attempts in results.items():
        success = "error" not in attempts[-1]
        if not success:
            failed += 1
        route = " -> ".join(
            f"{r['host']} {r.get('error', 'verified')} ({r['ms']} ms)" for r in attempts
        )
        print("PASS" if success else "FAIL", name, route)
    print(f"{len(results) - failed}/{len(results)} inputs verified in {REGION}.")
    return int(failed > 0)


if __name__ == "__main__":
    raise SystemExit(main())
