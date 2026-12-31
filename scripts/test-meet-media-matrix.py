#!/usr/bin/env python3
"""Run the existing real-browser quality checks through both production services."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile
import time
import urllib.request
import zipfile

CHAT = Path(__file__).resolve().parents[1]


def wait(check, seconds=120):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        try:
            result = check()
            if result:
                return result
        except (OSError, ValueError):
            pass
        time.sleep(.5)
    raise TimeoutError("media fixture startup timed out")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("magicmeet", type=Path)
    parser.add_argument("--participants", default="2,9,16,25,50,75,100")
    parser.add_argument("--qualities", default="360p,720p")
    parser.add_argument("--seconds", type=int, default=120)
    parser.add_argument("--audio-only", action="store_true")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    counts = [int(n) for n in args.participants.split(",")]
    qualities = args.qualities.split(",")
    if not counts or any(n < 2 or n > 100 for n in counts) or any(q not in ("360p", "720p") for q in qualities) or not 5 <= args.seconds <= 3600:
        parser.error("participants 2–100, quality 360p/720p and seconds 5–3600 required")
    for name in ("POSTGRES_TEST_DSN", "LIVEKIT_TEST_URL", "LIVEKIT_TEST_API_KEY", "LIVEKIT_TEST_API_SECRET"):
        if not os.environ.get(name):
            parser.error(name + " must identify an isolated test environment")
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=False)
    processes = []
    logs = []
    ready = None
    results = []
    with tempfile.TemporaryDirectory(prefix="magicmeet-media-") as temp, tempfile.TemporaryDirectory(prefix="rtc-matrix-worker-", dir=CHAT / "server/internal") as worker_temp:
        directory = Path(temp)
        media = directory / "media"
        media.mkdir()
        def run(command, **kw):
            return subprocess.run(command, check=True, cwd=kw.pop("cwd", CHAT), **kw)
        def start(command, name, cwd, env):
            log = (output / (name + ".log")).open("w")
            logs.append(log)
            child = subprocess.Popen(command, cwd=cwd, env=env, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
            processes.append(child)
            return child
        try:
            # Use the same explicit codec/SSRC-index generator optimizations as
            # the recorded pre-extraction baseline. Production service modules
            # remain pinned and are built separately without this modfile.
            modfile = directory / "generator.mod"
            modfile.write_bytes((CHAT / "server/go.mod").read_bytes())
            modfile.with_suffix(".sum").write_bytes((CHAT / "server/go.sum").read_bytes())
            provenance = {}
            for name, version, patch in [("github.com/pion/webrtc/v4", "v4.2.26", "webrtc-v4.2.26-ssrc-index.patch"), ("github.com/livekit/server-sdk-go/v2", "v2.20.1", "server-sdk-v2.20.1-rtp-codecs.patch")]:
                info = json.loads(subprocess.check_output(["go", "mod", "download", "-json", name + "@" + version], cwd=CHAT / "server"))
                expected = next(line.split()[2] for line in (CHAT / "server/go.sum").read_text().splitlines() if line.startswith(name + " " + version + " "))
                if info["Sum"] != expected:
                    raise ValueError("generator source checksum mismatch")
                checkout = directory / ("pion" if "pion" in name else "sdk")
                checkout.mkdir()
                with zipfile.ZipFile(info["Zip"]) as archive:
                    for entry in archive.infolist():
                        target = checkout / Path(entry.filename).relative_to(name + "@" + version)
                        if entry.is_dir():
                            target.mkdir(parents=True, exist_ok=True)
                        else:
                            target.parent.mkdir(parents=True, exist_ok=True)
                            target.write_bytes(archive.read(entry))
                patch_file = CHAT / "deploy/rtc-simulation" / patch
                run(["git", "apply", "--check", str(patch_file)], cwd=checkout)
                run(["git", "apply", str(patch_file)], cwd=checkout)
                with modfile.open("a") as f:
                    f.write(f"\nreplace {name} => {checkout}\n")
                provenance[name] = {"version": version, "module_sum": info["Sum"], "patch_sha256": hashlib.sha256(patch_file.read_bytes()).hexdigest()}
            (output / "generator-provenance.json").write_text(json.dumps(provenance, indent=2) + "\n")
            with (output / "generator-tests.log").open("w") as log:
                run(["go", "test", "-modfile", str(modfile), "-tags", "rtc_fixture_codecs", "./internal/httpserver", "-run", "^TestRTCBot", "-count=1"], cwd=CHAT / "server", stdout=log, stderr=subprocess.STDOUT)
            worker = directory / "media-worker.test"
            worker_source = Path(worker_temp)
            for source in (CHAT / "server/internal/httpserver").glob("rtc_bot_*test.go"):
                if source.name in ("rtc_bot_codecs_default_test.go", "rtc_bot_socket_other_test.go"):
                    continue
                (worker_source / source.name).write_bytes(source.read_bytes())
            # Only the existing bot code is compiled for the Linux worker. It
            # does not need Chat's image-processing/CGO handlers or a DB runtime.
            (worker_source / "fixture_types_test.go").write_text('''package httpserver
import (
 "context"
 "net/http"
 "net/http/httptest"
 "app/internal/store"
 "gorm.io/gorm"
)
type rtcMediaFixture struct {
 db, remoteDB *gorm.DB
 server *httptest.Server
 livekitURL string
 users []store.User
 cookies []*http.Cookie
 ctx context.Context
}
''')
            with (output / "generator-linux-build.log").open("w") as log:
                run(["go", "test", "-modfile", str(modfile), "-tags", "rtc_fixture_codecs", "-c", "-o", str(worker), *map(str, sorted(worker_source.glob("*.go")))], cwd=CHAT / "server", env=dict(os.environ, GOOS="linux", GOARCH="arm64", CGO_ENABLED="0"), stdout=log, stderr=subprocess.STDOUT)
            provenance["linux_worker_sha256"] = hashlib.sha256(worker.read_bytes()).hexdigest()
            (output / "generator-provenance.json").write_text(json.dumps(provenance, indent=2) + "\n")
            with (output / "media-build.log").open("w") as log:
                for quality, width, height, bitrate in [("360p", 640, 360, 800000), ("720p", 1280, 720, 2000000), ("1080p", 1920, 1080, 4000000)]:
                    run(["ffmpeg", "-f", "lavfi", "-i", f"testsrc2=size={width}x{height}:rate=30", "-t", "2", "-c:v", "libx264", "-threads", "2", "-preset", "veryfast", "-tune", "zerolatency", "-profile:v", "baseline", "-level:v", "4.0", "-pix_fmt", "yuv420p", "-b:v", str(bitrate), "-maxrate", str(bitrate), "-bufsize", str(bitrate * 2), "-g", "30", "-bf", "0", "-x264-params", "aud=1:repeat-headers=1:scenecut=0:slices=1", "-f", "h264", str(media / f"{quality}.h264")], stdout=log, stderr=subprocess.STDOUT)
                for quality, width, height, bitrate, fps in [("thumbnail", 320, 180, 60000, 5), ("360p", 640, 360, 300000, 15), ("720p", 1280, 720, 750000, 15), ("1080p", 1920, 1080, 480000, 24)]:
                    run(["ffmpeg", "-f", "lavfi", "-i", f"testsrc2=size={width}x{height}:rate={fps}", "-t", "2", "-c:v", "libvpx-vp9", "-threads", "2", "-deadline", "realtime", "-cpu-used", "5", "-row-mt", "1", "-pix_fmt", "yuv420p", "-b:v", str(bitrate), "-minrate", str(bitrate), "-maxrate", str(bitrate), "-bufsize", str(bitrate * 2), "-g", str(fps * 2), "-f", "ivf", str(media / f"{quality}.ivf")], stdout=log, stderr=subprocess.STDOUT)
                run(["ffmpeg", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", "2", "-c:a", "libopus", "-ac", "1", "-b:a", "24k", "-vbr", "off", "-frame_duration", "20", "-application", "voip", str(media / "audio.ogg")], stdout=log, stderr=subprocess.STDOUT)
                run(["ffmpeg", "-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=30", "-t", "2", "-pix_fmt", "yuv420p", "-f", "yuv4mpegpipe", str(directory / "dynamic.y4m")], stdout=log, stderr=subprocess.STDOUT)
            env = dict(os.environ, LIVEKIT_BROWSER_MEMBERS=str(max(counts)), LIVEKIT_BROWSER_BOT_MEDIA_DIR=str(media),
                       LIVEKIT_BROWSER_BOT_PROCESS="separate", GOMAXPROCS="4",
                       LIVEKIT_BROWSER_BOT_CONTAINER_BINARY=str(worker),
                       MAGICMEET_DIAGNOSTIC_LOG=str(output / "meeting-service.log"),
                       LIVEKIT_BROWSER_VIDEO_PROFILE="layout", LIVEKIT_BROWSER_BOT_CODEC_PROFILE="fixture", LIVEKIT_BROWSER_BOT_AUDIO_PROFILE="dtx",
                       LIVEKIT_BROWSER_LAYOUT_REMOTE_VIDEOS="auto",
                       LIVEKIT_BROWSER_BOT_PACING="paced", LIVEKIT_BROWSER_BOT_RTP_COUNT="fast",
                       LIVEKIT_BROWSER_BOT_AUDIO_SUBSCRIPTIONS="active", LIVEKIT_BROWSER_BOT_AUDIO_SCENE="rotating-four")
            if args.audio_only:
                env["LIVEKIT_BROWSER_AUDIO_ONLY"] = "true"
            ready_path = directory / "ready.json"
            fixture = start(["python3", "scripts/test-meet-joint.py", str(args.magicmeet.resolve()), "--components-ready", str(ready_path), "--generator-modfile", str(modfile)], "services", CHAT, env)
            ready = wait(lambda: json.loads(ready_path.read_text()) if fixture.poll() is None else (_ for _ in ()).throw(RuntimeError("services exited")))
            env.update(RTC_TEST_TARGET=ready["url"], RTC_LOAD_STATIC="1")
            start(["pnpm", "exec", "vite", "--config", "tests/browser/vite.config.ts", "--port", "17472", "--strictPort"], "vite", CHAT / "client/web", env)
            wait(lambda: urllib.request.urlopen("http://127.0.0.1:17472/tests/browser/rtc.html", timeout=2).status == 200)
            for members in counts:
                for quality in (["360p"] if args.audio_only else qualities):
                    case = output / f"{members}p-{quality}"
                    case_env = dict(env, RTC_BROWSER_URL="http://127.0.0.1:17472", RTC_LOAD_MEMBERS=str(members), RTC_LOAD_QUALITY=quality,
                                    RTC_LOAD_SECONDS=str(args.seconds), RTC_LOAD_WARMUP="30", RTC_LOAD_POST_LEAVE_SECONDS="30", RTC_LOAD_JOIN_TIMEOUT_SECONDS="300",
                                    RTC_LOAD_VIDEO_PROFILE="layout", RTC_LOAD_LAYOUT_REMOTE_VIDEOS="9" if members >= 18 else "8",
                                    RTC_LOAD_AUDIO_ONLY=str(args.audio_only).lower(), RTC_LOAD_OUTPUT=str(case), RTC_CALIBRATION_VIDEO=str(directory / "dynamic.y4m"))
                    if os.environ.get("RTC_LOAD_BROWSER_EXECUTABLE"):
                        case_env["RTC_LOAD_BROWSER_EXECUTABLE"] = os.environ["RTC_LOAD_BROWSER_EXECUTABLE"]
                    print(f"START members={members} quality={quality} audio_only={args.audio_only}", flush=True)
                    with (output / f"{members}p-{quality}.log").open("w") as log:
                        result = subprocess.run(["node", "tests/browser/rtc-hybrid-load.mjs"], cwd=CHAT / "client/web", env=case_env, stdout=log, stderr=subprocess.STDOUT, timeout=args.seconds + 600)
                    results.append({"participants": members, "quality": quality, "audio_only": args.audio_only, "exit_code": result.returncode})
                    (output / "results.json").write_text(json.dumps(results, indent=2) + "\n")
                    if result.returncode:
                        raise RuntimeError("real-browser media case failed; inspect " + str(output))
            print("PASS all requested joint real-browser media cases", flush=True)
        finally:
            if ready:
                try:
                    urllib.request.urlopen(urllib.request.Request(ready["url"] + "/__rtc-test/stop", data=b"{}"), timeout=5).close()
                except OSError:
                    pass
            for child in reversed(processes):
                if child.poll() is None:
                    os.killpg(child.pid, signal.SIGTERM)
                    try:
                        child.wait(timeout=10)
                    except subprocess.TimeoutExpired:
                        os.killpg(child.pid, signal.SIGKILL)
                        child.wait()
            for log in logs:
                log.close()


if __name__ == "__main__":
    main()
