"""Optional, bounded Linux resource reads and windowed RTC measurements."""

import json
import math
import re
from datetime import datetime
from itertools import pairwise


# One exec per container; omit unreadable files without creating placeholder data.
LINUX_FILES = (
    "/sys/fs/cgroup/cpu.stat", "/sys/fs/cgroup/memory.events",
    "/sys/fs/cgroup/memory.stat", "/sys/fs/cgroup/memory.current",
    "/sys/fs/cgroup/memory.peak", "/sys/fs/cgroup/pids.current",
    "/sys/fs/cgroup/io.stat", "/sys/fs/cgroup/cpu.pressure",
    "/sys/fs/cgroup/memory.pressure", "/sys/fs/cgroup/io.pressure",
    "/proc/net/snmp", "/proc/net/dev", "/proc/1/status",
)
LINUX_READ = "for f in " + " ".join(LINUX_FILES) + '; do if test -r "$f"; then printf "\\n@%s\\n" "$f"; cat "$f" 2>/dev/null; fi; done'
DB_QUERY = """SELECT json_build_object(
  'database', (SELECT row_to_json(s) FROM (SELECT numbackends, xact_commit,
    xact_rollback, blks_read, blks_hit, tup_returned, tup_fetched, tup_inserted,
    tup_updated, tup_deleted, conflicts, temp_files, temp_bytes, deadlocks,
    blk_read_time, blk_write_time FROM pg_stat_database
    WHERE datname=current_database()) s),
  'connections', (SELECT count(*) FROM pg_stat_activity WHERE datname=current_database()),
  'active_connections', (SELECT count(*) FROM pg_stat_activity
    WHERE datname=current_database() AND state='active' AND pid<>pg_backend_pid()),
  'waiting_connections', (SELECT count(*) FROM pg_stat_activity
    WHERE datname=current_database() AND wait_event_type='Lock'));
"""


def finite(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def observed(value):
    """Keep measured zero; omit absent fields throughout JSON exports."""
    if isinstance(value, dict):
        return {key: observed(item) for key, item in value.items() if item is not None and item != "unsupported"}
    if isinstance(value, list):
        return [observed(item) for item in value]
    return value


def parse_linux(raw):
    sections = {}
    name = None
    for line in raw.splitlines():
        if line.startswith("@/"):
            name = line[1:]
            sections[name] = []
        elif name:
            sections[name].append(line)
    result = {}
    for path, lines in sections.items():
        key = path.rsplit("/", 1)[-1].replace(".", "_")
        if path.endswith(("cpu.stat", "memory.events", "memory.stat")):
            result[key] = {parts[0]: int(parts[1]) for line in lines if len(parts := line.split()) == 2 and parts[1].isdigit()}
        elif path.endswith(("memory.current", "memory.peak", "pids.current")):
            text = "".join(lines).strip()
            if text.isdigit():
                result[key] = int(text)
        elif path.endswith(".pressure"):
            result[key] = {parts[0]: {k: float(v) for entry in parts[1:] if "=" in entry for k, v in [entry.split("=", 1)]} for line in lines if (parts := line.split())}
        elif path.endswith("io.stat"):
            result[key] = {parts[0]: {k: int(v) for entry in parts[1:] if "=" in entry for k, v in [entry.split("=", 1)]} for line in lines if (parts := line.split())}
        elif path.endswith("/snmp"):
            for first, last in pairwise(lines):
                if first.startswith("Udp:") and last.startswith("Udp:"):
                    result["udp"] = dict(zip(first.split()[1:], map(int, last.split()[1:]), strict=True))
                    break
        elif path.endswith("/dev"):
            devices = {}
            for line in lines:
                if ":" not in line:
                    continue
                interface, values = line.split(":", 1)
                values = values.split()
                if len(values) == 16 and interface.strip() != "lo":
                    fields = ["rx_bytes", "rx_packets", "rx_errors", "rx_dropped", "rx_fifo", "rx_frame", "rx_compressed", "rx_multicast", "tx_bytes", "tx_packets", "tx_errors", "tx_dropped", "tx_fifo", "tx_collisions", "tx_carrier", "tx_compressed"]
                    devices[interface.strip()] = dict(zip(fields, map(int, values), strict=True))
            if devices:
                result["network"] = devices
        elif path.endswith("/status"):
            status = {}
            for line in lines:
                match = re.match(r"^(VmRSS|VmHWM|VmSize|VmSwap|Threads|FDSize):\s+(\d+)", line)
                if match:
                    status[match[1]] = int(match[2])
            if status:
                result["pid1"] = status
    return {key: value for key, value in result.items() if value != {}}


def json_lines(path):
    if path.exists():
        for line in path.read_text().splitlines():
            try:
                yield json.loads(line)
            except json.JSONDecodeError:
                # The live dashboard may read while the last record is being written.
                continue


def window_rows(path, start, end):
    return [row for row in json_lines(path) if start <= datetime.fromisoformat(row["utc"]) <= end]


def flatten(value, prefix=""):
    result = {}
    for key, item in value.items():
        name = f"{prefix}_{key}" if prefix else key
        if isinstance(item, dict):
            result.update(flatten(item, name))
        elif finite(item):
            result[name] = item
    return result


def stats(values):
    values = sorted(value for value in values if finite(value))
    if not values:
        return {}
    return {"mean": sum(values)/len(values), "p95": values[int((len(values)-1)*.95)], "peak": values[-1], "min": values[0]}


def measured_deltas(rows, field):
    """Require both adjacent counters. Never bridge absence or a counter reset."""
    for old, new in pairwise(rows):
        elapsed = (datetime.fromisoformat(new["utc"])-datetime.fromisoformat(old["utc"])).total_seconds()
        if elapsed <= 0 or field not in old["values"] or field not in new["values"]:
            continue
        before, after = old["values"][field], new["values"][field]
        if after >= before:
            yield elapsed, after-before


def camera_role_summary(samples, presented):
    """Separate camera roles using observed subscription IDs, not image size."""
    def roles(sample):
        return {row["trackIdentifier"]: "main" if row["quality"] == 2 else "thumbnail"
                for row in sample.get("videoSubscriptions", [])
                if row.get("source") == "camera" and row.get("subscribed") and row.get("trackIdentifier")
                and row.get("quality") in (0, 2)}
    values = {}
    known = {}
    for sample in samples:
        for identifier, role in roles(sample).items():
            known.setdefault(identifier, set()).add(role)
    for previous, current in pairwise(samples):
        old_roles, new_roles = roles(previous), roles(current)
        old = {(r["peerIndex"], r["id"]): r for r in previous.get("reports", [])}
        totals = {}
        for row in current.get("reports", []):
            if row.get("type") != "inbound-rtp" or row.get("kind") != "video":
                continue
            identifier = row.get("trackIdentifier")
            role = new_roles.get(identifier)
            before = old.get((row["peerIndex"], row["id"]))
            if not role or old_roles.get(identifier) != role or not before:
                continue
            seconds = (row["timestamp"] - before["timestamp"]) / 1000
            if seconds <= 0:
                continue
            for counter, metric, scale in [("framesDecoded", "decode_fps", 1), ("bytesReceived", "receive_mbps", 8e-6)]:
                if finite(row.get(counter)) and finite(before.get(counter)) and row[counter] >= before[counter]:
                    rate = (row[counter] - before[counter]) / seconds * scale
                    key = f"client_camera_{role}_{metric}"
                    if metric == "receive_mbps":
                        totals[key] = totals.get(key, 0) + rate
                    else:
                        values.setdefault(key, []).append(rate)
        for key, value in totals.items():
            values.setdefault(key, []).append(value)
    if isinstance(presented, str):
        presented = json.loads(presented)
    for track in presented:
        assigned = known.get(track.get("trackIdentifier"), set())
        if len(assigned) != 1:
            continue
        role = next(iter(assigned))
        rates = [(b["frames"]-a["frames"])*1000/(b["now"]-a["now"])
                 for a, b in pairwise(track.get("samples", []))
                 if b["now"] > a["now"] and b["frames"] >= a["frames"]]
        if rates:
            values.setdefault(f"client_camera_{role}_presented_fps", []).extend(rates)
    result = {}
    for name, rates in values.items():
        result.update({f"{name}_{stat}": value for stat, value in stats(rates).items()})
        result[f"{name}_p5"] = sorted(rates)[int((len(rates)-1)*.05)]
    return result


def extended_summary(root, samples):
    if len(samples) < 2:
        return {}
    start, end = (datetime.fromisoformat(row["utc"]) for row in [samples[0], samples[-1]])
    result = {}
    rtt = []
    for sample in samples:
        reports = {(row["peerIndex"], row["id"]): row for row in sample["reports"]}
        for transport in sample["reports"]:
            if transport["type"] != "transport" or "selectedCandidatePairId" not in transport:
                continue
            pair = reports.get((transport["peerIndex"], transport["selectedCandidatePairId"]), {})
            if finite(pair.get("currentRoundTripTime")):
                rtt.append(pair["currentRoundTripTime"]*1000)
    for stat, value in stats(rtt).items():
        result[f"selected_candidate_rtt_ms_{stat}"] = value
    resources = window_rows(root / "container-telemetry.jsonl", start, end)
    for role in ["sfu", "generator", "db"]:
        rows = [{"utc": row["utc"], "values": flatten(row["data"])} for row in resources if row["role"] == role]
        keys = {key for row in rows for key in row["values"]}
        for key in keys:
            # Raw network and io per-device counters stay in JSONL. Report sums below.
            if key.startswith(("network_", "io_stat_")):
                continue
            memory_counter = key.startswith(("memory_stat_pg", "memory_stat_workingset_", "memory_stat_thp_", "memory_stat_zswp"))
            if (key.startswith(("memory_current", "pids_current", "pid1_", "memory_stat_")) and not memory_counter) or "_avg" in key:
                for stat, value in stats([row["values"].get(key) for row in rows]).items():
                    result[f"{role}_{key}_{stat}"] = value
            elif memory_counter or key.startswith(("udp_", "memory_events_")) or key.endswith("_total"):
                deltas = list(measured_deltas(rows, key))
                if deltas:
                    result[f"{role}_{key}_delta"] = sum(delta for _, delta in deltas)
        for group, fields in [("network", ["rx_bytes", "tx_bytes", "rx_packets", "tx_packets", "rx_errors", "tx_errors", "rx_dropped", "tx_dropped"]), ("io_stat", ["rbytes", "wbytes", "rios", "wios"])]:
            totals = [{"utc": row["utc"], "values": {field: sum(device[field] for device in row["data"][group].values() if field in device) for field in fields if any(field in device for device in row["data"][group].values())}} for row in resources if row["role"] == role and group in row["data"]]
            for field in fields:
                deltas = list(measured_deltas(totals, field))
                if deltas:
                    result[f"{role}_{group}_{field}_delta"] = sum(delta for _, delta in deltas)
                    scale = 8e-6 if group == "network" and field.endswith("bytes") else 1
                    unit = "mbps" if scale != 1 else "per_second"
                    for stat, value in stats([delta/seconds*scale for seconds, delta in deltas]).items():
                        result[f"{role}_{group}_{field}_{unit}_{stat}"] = value
    database = [{"utc": row["utc"], "values": flatten(row["data"])} for row in window_rows(root/"database-stats.jsonl", start, end)]
    for key in {key for row in database for key in row["values"]}:
        if key.endswith("connections") or key == "database_numbackends":
            for stat, value in stats([row["values"].get(key) for row in database]).items():
                result[f"db_{key}_{stat}"] = value
        else:
            deltas = list(measured_deltas(database, key))
            if deltas:
                result[f"db_{key}_delta"] = sum(delta for _, delta in deltas)
                duration = sum(seconds for seconds, _ in deltas)
                result[f"db_{key}_per_second"] = sum(delta for _, delta in deltas)/duration
    # SFU exposes these natively; keep its complete Prometheus payload separately.
    metric_samples = []
    gauges = ["process_resident_memory_bytes", "process_virtual_memory_bytes", "process_open_fds", "go_goroutines", "go_memstats_heap_alloc_bytes", "go_memstats_heap_inuse_bytes", "go_memstats_heap_objects", "go_memstats_stack_inuse_bytes"]
    counters = ["go_gc_duration_seconds_count", "go_gc_duration_seconds_sum", "go_memstats_alloc_bytes_total", "process_cpu_seconds_total"]
    for entry in window_rows(root/"metrics-index.jsonl", start, end):
        data = (root/entry["file"]).read_text()
        values = {}
        for key in gauges+counters:
            match = re.search(r"^"+key+r" ([\d.eE+-]+)$", data, re.MULTILINE)
            if match:
                values[key] = float(match[1])
        metric_samples.append({"utc": entry["utc"], "values": values})
    for key in gauges:
        for stat, value in stats([row["values"].get(key) for row in metric_samples]).items():
            result[f"sfu_{key}_{stat}"] = value
    for key in counters:
        deltas = list(measured_deltas(metric_samples, key))
        if deltas:
            result[f"sfu_{key}_delta"] = sum(delta for _, delta in deltas)
    browser = {}
    for sample in samples:
        for field, value in sample.get("page", {}).items():
            if finite(value):
                browser.setdefault(field, []).append(value)
    for key, values in browser.items():
        for stat, value in stats(values).items():
            result[f"client_page_{key}_{stat}"] = value
    host = window_rows(root/"process-resources.jsonl", start, end)
    for group in ["test_browser", "virtual_machines", "docker_backend", "other_processes"]:
        values = [row.get("host_cpu_window", {}).get("cpu_cores", {}).get(group) for row in host if isinstance(row.get("host_cpu_window", {}).get("cpu_cores"), dict)]
        for stat, value in stats(values).items():
            result[f"host_{group}_cpu_cores_{stat}"] = value
    runtime = [{"utc": row["utc"], "values": {key: value for key, value in row.get("go_runtime", {}).items() if finite(value)}} for row in window_rows(root/"browser/generator.jsonl", start, end)]
    for key in {key for row in runtime for key in row["values"]}:
        if key.endswith((":bytes", ":objects", ":goroutines")):
            for stat, value in stats([row["values"].get(key) for row in runtime]).items():
                result[f"generator_runtime_{key}_{stat}"] = value
        elif key.endswith((":cpu-seconds", ":gc-cycles")):
            deltas = list(measured_deltas(runtime, key))
            if deltas:
                result[f"generator_runtime_{key}_per_second"] = sum(delta for _, delta in deltas)/sum(seconds for seconds, _ in deltas)
    rendering = root/"browser/rendering.json"
    if rendering.exists():
        data = json.loads(rendering.read_text())
        tasks = [row["duration"] for row in data.get("longTasks", []) if finite(row.get("duration"))]
        if "longTasks" in data:
            result["client_long_tasks_count"] = len(tasks)
            result["client_long_tasks_total_ms"] = sum(tasks)
            for stat, value in stats(tasks).items():
                result[f"client_long_tasks_ms_{stat}"] = value
        if finite(data.get("droppedLongTaskEntries")):
            result["client_long_tasks_dropped_entries"] = data["droppedLongTaskEntries"]
    # Per-track values stay per-track until the final distribution: this avoids
    # subtracting counters belonging to different SSRCs or peer connections.
    derived = {}
    for old, new in pairwise(samples):
        previous = {(r["peerIndex"], r["id"]): r for r in old["reports"]}
        totals = {}
        for row in new["reports"]:
            key = row["peerIndex"], row["id"]
            if key not in previous or row["type"] not in {"inbound-rtp", "outbound-rtp"}:
                continue
            before = previous[key]
            seconds = (row["timestamp"]-before["timestamp"])/1000
            if seconds <= 0:
                continue
            direction = "receive" if row["type"] == "inbound-rtp" else "send"
            kind = row.get("kind", "media")
            def delta(field):
                if field in row and field in before and row[field] >= before[field]:
                    return row[field]-before[field]
                return None
            for field, label, scale in [("bytesReceived", "mbps", 8e-6), ("bytesSent", "mbps", 8e-6), ("packetsReceived", "pps", 1), ("packetsSent", "pps", 1), ("framesDropped", "dropped_fps", 1), ("nackCount", "nack_per_second", 1), ("pliCount", "pli_per_second", 1), ("firCount", "fir_per_second", 1), ("retransmittedBytesSent", "retransmit_mbps", 8e-6)]:
                value = delta(field)
                if value is not None:
                    name = f"client_{kind}_{direction}_{label}"
                    totals[name] = totals.get(name, 0)+value/seconds*scale
            for numerator, denominator, label in [("totalEncodeTime", "framesEncoded", "encode_ms_per_frame"), ("totalDecodeTime", "framesDecoded", "decode_ms_per_frame"), ("jitterBufferDelay", "jitterBufferEmittedCount", "jitter_buffer_ms"), ("totalProcessingDelay", "framesDecoded", "processing_ms_per_frame")]:
                a, b = delta(numerator), delta(denominator)
                if a is not None and b is not None and b > 0:
                    derived.setdefault(f"client_{kind}_{direction}_{label}", []).append(a/b*1000)
            if finite(row.get("jitter")):
                derived.setdefault(f"client_{kind}_{direction}_jitter_ms", []).append(row["jitter"]*1000)
        for key, value in totals.items():
            derived.setdefault(key, []).append(value)
    for key, values in derived.items():
        for stat, value in stats(values).items():
            result[f"{key}_{stat}"] = value
    return result
