#!/usr/bin/env python3
"""Run both production service implementations against isolated test schemas."""
import argparse
import os
from pathlib import Path
import subprocess
import tempfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("magicmeet", type=Path, nargs="?", help="optional development checkout to build")
parser.add_argument("--meet-binary", type=Path, help="prebuilt independent meeting service; no source checkout required")
parser.add_argument("--meet-static-dir", type=Path, help="built standalone meeting web directory; required for embedded mobile UI fixtures")
parser.add_argument("--soak", help="duration per 100-person audio/video test, e.g. 60m")
parser.add_argument("--recovery", action="store_true", help="restart the real meeting service and interrupt parent identity checks")
parser.add_argument("--mobile-ready", type=Path, help="run the native app fixture; requires RTC_MOBILE_TEST_NONCE")
parser.add_argument("--browser-ready", type=Path, help="hold services for browser tests until FILE.stop is created")
parser.add_argument("--components-ready", type=Path, help="serve the loopback browser/Electron production-component fixture")
parser.add_argument("--generator-modfile", type=Path, help="test-only Go module file for the recorded media generator; never used to build MagicMeet")
args = parser.parse_args()
chat = Path(__file__).resolve().parents[1]
if (args.magicmeet is None) == (args.meet_binary is None):
    parser.error("provide either --meet-binary or one development checkout")
meet = args.magicmeet.resolve() if args.magicmeet else None
if args.browser_ready and meet is None:
    parser.error("build-web fixtures require a development checkout; other fixtures support --meet-binary")
for name in ("POSTGRES_TEST_DSN", "LIVEKIT_TEST_URL", "LIVEKIT_TEST_API_KEY", "LIVEKIT_TEST_API_SECRET"):
    if not os.environ.get(name):
        parser.error(f"{name} must identify an isolated PostgreSQL/SFU test environment")
with tempfile.TemporaryDirectory(prefix="magicmeet-joint-") as directory:
    if args.meet_binary:
        binary = args.meet_binary.resolve()
        if not binary.is_file() or not os.access(binary, os.X_OK):
            parser.error("--meet-binary must be an executable file")
    else:
        binary = Path(directory) / "magicmeet"
        subprocess.run(["go", "build", "-o", str(binary), "./cmd/magicmeet"], cwd=meet / "server", check=True)
    env = dict(os.environ, MAGICMEET_TEST_BINARY=str(binary))
    if args.soak:
        env["MAGICMEET_JOINT_SOAK"] = args.soak
    if args.recovery:
        env["MAGICMEET_JOINT_RECOVERY"] = "1"
    web = args.meet_static_dir.resolve() if args.meet_static_dir else (meet / "web/dist" if meet else None)
    if args.mobile_ready and (web is None or not (web / "index.html").is_file()):
        parser.error("mobile UI fixtures require --meet-static-dir containing a built index.html")
    if web is not None:
        env["MAGICMEET_TEST_WEB"] = str(web)
    if args.mobile_ready:
        env["MAGICMEET_JOINT_MOBILE"] = str(args.mobile_ready.resolve())
    if args.components_ready:
        env["MAGICMEET_JOINT_COMPONENTS"] = str(args.components_ready.resolve())
    if args.browser_ready:
        for web in (meet / "web/dist", chat / "client/web/dist"):
            if not (web / "index.html").is_file():
                parser.error(f"build the web application first: {web}")
        env.update(MAGICMEET_JOINT_READY=str(args.browser_ready.resolve()),
                   MAGICMEET_TEST_WEB=str(meet / "web/dist"),
                   MAGICCHAT_TEST_WEB=str(chat / "client/web/dist"))
    generator_flags = ["-modfile", str(args.generator_modfile.resolve()), "-tags", "rtc_fixture_codecs"] if args.generator_modfile else []
    subprocess.run(["go", "test", *generator_flags, "./internal/httpserver", "-run", "^TestRTCJointServices$", "-count=1", "-v", "-timeout=5h"], cwd=chat / "server", env=env, check=True)
