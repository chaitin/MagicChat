"""Opt-in admission profiling for the isolated local RTC runner."""

import json
import re
import time
import urllib.request
from datetime import UTC, datetime


def online_participants(raw):
    values = re.findall(r"^livekit_participant_total(?:\{[^\n]*\})? ([\d.eE+-]+)$", raw.decode(), re.MULTILINE)
    return sum(float(value) for value in values) if values else None


def capture_admission(output, threshold, stopped, budget_seconds, event, role="sfu"):
    if role not in {"sfu", "generator"}:
        raise ValueError("unsupported diagnostic role")
    base = "http://127.0.0.1:17899/debug/pprof" if role == "sfu" else "http://127.0.0.1:17490/__rtc-test"
    prefix = f"{role}-admission"
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    state = {"role": role, "threshold": threshold, "status": "waiting", "forced_gc_after_cpu": True, "captures": []}

    def save():
        (output / f"{prefix}-diagnostics.json").write_text(json.dumps(state, indent=2))

    def fetch(path, name, timeout):
        record = {"file": name, "path": path, "started_at": datetime.now(UTC).isoformat()}
        with opener.open(base + path, timeout=timeout) as response:
            raw = response.read()
        (output / name).write_bytes(raw)
        record.update(finished_at=datetime.now(UTC).isoformat(), bytes=len(raw))
        state["captures"].append(record)
        save()

    deadline = time.monotonic() + budget_seconds
    save()
    try:
        while not stopped.is_set() and time.monotonic() < deadline:
            with opener.open("http://127.0.0.1:17898/metrics", timeout=3) as response:
                metrics = response.read()
            online = online_participants(metrics)
            if online is not None and online >= threshold:
                state.update(status="capturing", trigger_online=online, triggered_at=datetime.now(UTC).isoformat())
                (output / f"{prefix}-trigger.prom").write_bytes(metrics)
                save()
                event(f"{prefix}-profile", online=online, status="started")
                fetch("/profile?seconds=15" if role == "sfu" else "/cpu-profile?seconds=15", f"{prefix}-cpu.pprof", 25)
                if stopped.is_set():
                    state["status"] = "cancelled_after_cpu"
                    break
                # Force GC only after the CPU sample. The whole run is diagnostic.
                fetch("/heap?gc=1", f"{prefix}-heap.pprof", 20)
                if stopped.is_set():
                    state["status"] = "cancelled_after_heap"
                    break
                fetch("/goroutine", f"{prefix}-goroutines.pprof", 10)
                state["status"] = "captured"
                break
            stopped.wait(1)
        else:
            state["status"] = "cancelled" if stopped.is_set() else "threshold_not_reached"
    except (OSError, ValueError) as error:
        state.update(status="error", error=f"{type(error).__name__}: {error}")
    finally:
        save()
        event(f"{prefix}-profile", status=state["status"])
