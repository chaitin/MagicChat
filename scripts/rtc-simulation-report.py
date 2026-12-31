#!/usr/bin/env python3
"""Compare single-host container simulations using only observed steady windows."""

import argparse
import csv
import json
import re
from datetime import datetime
from pathlib import Path

from rtc_html import report_html
from rtc_audio_quality import audio_quality, scheduled_audio_quality


def memory_mib(value):
    match = re.fullmatch(r"([\d.]+)(B|kB|KB|MB|GB|KiB|MiB|GiB)", value.strip())
    if not match:
        raise ValueError(f"unsupported Docker memory unit: {value}")
    scales = {"B": 1, "kB": 1000, "KB": 1000, "MB": 1e6, "GB": 1e9, "KiB": 1024, "MiB": 1024**2, "GiB": 1024**3}
    return float(match[1]) * scales[match[2]] / 1024**2


def p95(values):
    return sorted(values)[int((len(values) - 1) * .95)] if values else None


def number(row, key):
    value = row.get(key)
    return float(value) if value not in (None, "") else None


def fmt(value):
    return "—" if value is None else f"{value:.2f}"


def count_fmt(value):
    return "—" if value is None else str(value)


def video_screening(row):
    requirements = [("worst_track_decode_fps_p5", lambda value: value >= 27), ("remote_rtp_freeze_max_ratio", lambda value: value <= .01), ("remote_target_dimensions_min_ratio", lambda value: value >= .95)]
    failed = [field for field, check in requirements if row.get(field) is not None and not check(row[field])]
    if failed:
        return "failed: " + ", ".join(failed)
    if any(row.get(field) is None for field, _ in requirements):
        return "unsupported"
    return "pass"


def admission_resources(root, events):
    joining = next((item["utc"] for item in events if item["phase"] == "joining-bots"), None)
    stopped = next((item["utc"] for item in events if item["phase"] in {"warmup", "failed"}), None)
    rows = []
    if joining and stopped:
        start, end = datetime.fromisoformat(joining), datetime.fromisoformat(stopped)
        path = root / "container-resources.jsonl"
        for line in path.read_text().splitlines() if path.exists() else []:
            tick = json.loads(line)
            utc = datetime.fromisoformat(tick["utc"])
            if start <= utc <= end:
                for container in tick["containers"]:
                    rows.append({"seconds": (utc-start).total_seconds(), "role": container["Name"].rsplit("-", 1)[-1], "cpu_cores": float(container["CPUPerc"].rstrip("%"))/100, "memory_mib": memory_mib(container["MemUsage"].split("/")[0])})
    return rows


def host_memory_window(root, start, end):
    fields = {"compressions_pages": "Compressions", "decompressions_pages": "Decompressions", "swapins_pages": "Swapins", "swapouts_pages": "Swapouts"}
    result = {key: None for key in fields}
    path = root / "host-memory.jsonl"
    rows = [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []
    measured = [row for row in rows if start is not None and end is not None and start <= datetime.fromisoformat(row["utc"]) <= end]
    if len(measured) >= 2:
        for key, label in fields.items():
            first = re.search(r"^" + label + r":\s+(\d+)", measured[0]["vm_stat"], re.MULTILINE)
            last = re.search(r"^" + label + r":\s+(\d+)", measured[-1]["vm_stat"], re.MULTILINE)
            if first and last and int(last[1]) >= int(first[1]):
                result[key] = int(last[1])-int(first[1])
    return result


def allocation_stage(root, lower=25, upper=75):
    result = dict.fromkeys(["start_online", "end_online", "seconds", "allocated_gib", "gc_cycles", "cpu_mean_cores"])
    path = root / "metrics-index.jsonl"
    first = None
    for line in path.read_text().splitlines() if path.exists() else []:
        entry = json.loads(line)
        metrics = (root / entry["file"]).read_text()
        counts = re.findall(r"^livekit_participant_total(?:\{[^\n]*\})? ([\d.eE+-]+)$", metrics, re.MULTILINE)
        if not counts:
            continue
        online = sum(map(float, counts))
        values = {}
        for key in ["go_memstats_alloc_bytes_total", "go_gc_duration_seconds_count", "process_cpu_seconds_total"]:
            match = re.search(r"^" + key + r" ([\d.eE+-]+)$", metrics, re.MULTILINE)
            values[key] = float(match[1]) if match else None
        sample = {"online": online, "utc": datetime.fromisoformat(entry["utc"]), **values}
        if first is None and lower <= online < upper:
            first = sample
        if first is not None and online >= upper:
            seconds = (sample["utc"]-first["utc"]).total_seconds()
            if seconds <= 0:
                return result
            result.update(start_online=first["online"], end_online=online, seconds=seconds)
            for key, field, scale in [("go_memstats_alloc_bytes_total", "allocated_gib", 1/1024**3), ("go_gc_duration_seconds_count", "gc_cycles", 1), ("process_cpu_seconds_total", "cpu_mean_cores", 1/seconds)]:
                if sample[key] is not None and first[key] is not None and sample[key] >= first[key]:
                    result[field] = (sample[key]-first[key])*scale
            return result
    return result


def robot_process_window(before, after):
    result = dict.fromkeys(["robot_process_id", "business_process_id", "robot_process_cpu_mean_cores", "business_process_cpu_mean_cores"])
    first, last = before.get("utc"), after.get("utc")
    if not first or not last:
        return result
    seconds = (datetime.fromisoformat(last)-datetime.fromisoformat(first)).total_seconds()
    if seconds <= 0:
        return result
    for role, pid_key, counter in [("robot", "process_id", "process_cpu_seconds"), ("business", "business_process_id", "business_process_cpu_seconds")]:
        pid = before.get(pid_key)
        old, new = before.get(counter), after.get(counter)
        if pid is not None and pid == after.get(pid_key):
            result[f"{role}_process_id"] = pid
            if old is not None and new is not None and new >= old >= 0:
                result[f"{role}_process_cpu_mean_cores"] = (new-old)/seconds
    return result


def load_run(root):
    manifest = json.loads((root / "manifest.json").read_text())
    if not manifest.get("simulation"):
        raise ValueError(f"not a container simulation: {root}")
    browser_csv = root / "browser-summary.csv"
    browser = next(iter(csv.DictReader(browser_csv.open())), {}) if browser_csv.exists() else {}
    samples = []
    media = list((root / "browser").glob("*-alice.json"))
    if media:
        samples = json.loads(media[0].read_text()).get("samples", [])
    start = datetime.fromisoformat(samples[0]["utc"]) if samples else None
    end = datetime.fromisoformat(samples[-1]["utc"]) if samples else None
    container_path = root / "container-resources.jsonl"
    observations = []
    for line in container_path.read_text().splitlines() if container_path.exists() else []:
        tick = json.loads(line)
        utc = datetime.fromisoformat(tick["utc"])
        if start is None or not start <= utc <= end:
            continue
        for container in tick["containers"]:
            observations.append({"seconds": (utc-start).total_seconds(), "role": container["Name"].rsplit("-", 1)[-1], "cpu_cores": float(container["CPUPerc"].rstrip("%"))/100, "memory_mib": memory_mib(container["MemUsage"].split("/")[0])})
    invalid = False
    events = root / "browser/events.jsonl"
    event_rows = []
    if events.exists():
        event_rows = [json.loads(line) for line in events.read_text().splitlines()]
        invalid = any(item["phase"] in {"invalid-generator", "invalid_environment"} for item in event_rows)
    status = "invalid_environment" if invalid else "pass" if manifest.get("completed") and manifest.get("results") and all(item["exit_code"] == 0 for item in manifest["results"]) else "failed"
    interruption_path = root / "user-interruption.json"
    interruption = json.loads(interruption_path.read_text()) if interruption_path.exists() else {}
    if interruption.get("reason") == "user_requested_pause":
        status = "interrupted"
    row = {"run": root.name, "participants": manifest["browser_members"], "quality": manifest["quality"], "delay_ms": manifest["netem"]["delay_ms"], "loss_percent": manifest["netem"]["loss_percent"], "status": status}
    row["interruption_reason"] = interruption.get("reason")
    row["docker_vm_cpu_count"] = manifest.get("docker_vm", {}).get("NCPU")
    memory_bytes = manifest.get("docker_vm", {}).get("MemTotal")
    row["docker_vm_memory_mib"] = memory_bytes/1024**2 if memory_bytes is not None else None
    row["dut_headed"] = manifest.get("headed")
    row["warmup_seconds"] = manifest.get("warmup_seconds")
    row["baseline_seconds"] = manifest.get("baseline_seconds", 0)
    row["post_leave_seconds"] = manifest.get("post_leave_seconds", 0)
    observation = root / "browser/cleanup-observation.json"
    if observation.exists():
        cleanup_observation = json.loads(observation.read_text())
        row["post_leave_seconds"] = cleanup_observation["observed_seconds"]
        row["post_leave_max_seconds"] = cleanup_observation["max_seconds"]
        row["cleanup_observation_completed"] = cleanup_observation["completed"]
    row.update({f"sfu_stage_{key}": value for key, value in allocation_stage(root).items()})
    admission_samples = admission_resources(root, event_rows)
    for role in ["sfu", "generator", "db"]:
        values = [sample for sample in admission_samples if sample["role"] == role]
        row[f"{role}_admission_cpu_p95_cores"] = p95([sample["cpu_cores"] for sample in values])
        row[f"{role}_admission_memory_peak_mib"] = max((sample["memory_mib"] for sample in values), default=None)
    online = []
    for metric_file in sorted(root.glob("sfu-metrics-*.prom")):
        counts = re.findall(r"^livekit_participant_total(?:\{[^\n]*\})? ([\d.eE+-]+)$", metric_file.read_text(), re.MULTILINE)
        if counts:
            online.append(sum(float(value) for value in counts))
    row["sfu_sampled_online_peak"] = max(online, default=None)
    row["observed_media_seconds"] = (end-start).total_seconds() if samples else None
    cleanup_path = root / "browser/cleanup.json"
    cleanup = json.loads(cleanup_path.read_text()) if cleanup_path.exists() else {}
    row["cleanup_active_leases"] = cleanup.get("active_leases")
    row["cleanup_unconfirmed_rooms"] = cleanup.get("unconfirmed_rooms")
    joining = next((item["utc"] for item in event_rows if item["phase"] == "joining-bots"), None)
    bots_joined = next((item["utc"] for item in event_rows if item["phase"] == "bots-joined"), None)
    warmup = next((item["utc"] for item in event_rows if item["phase"] == "warmup"), None)
    admission_end = next((item["utc"] for item in event_rows if item["phase"] in {"warmup", "failed"}), None)
    admission_start_time = datetime.fromisoformat(joining) if joining else None
    admission_end_time = datetime.fromisoformat(admission_end) if admission_end else None
    row.update({f"admission_host_{key}": value for key, value in host_memory_window(root, admission_start_time, admission_end_time).items()})
    row.update({f"steady_host_{key}": value for key, value in host_memory_window(root, start, end).items()})
    robot_join_end = bots_joined or warmup
    row["robot_join_seconds"] = (datetime.fromisoformat(robot_join_end)-datetime.fromisoformat(joining)).total_seconds() if joining and robot_join_end else None
    row["robot_join_timing"] = "api_return" if bots_joined else "through_video_ready" if warmup else "unsupported"
    opened = next((item["utc"] for item in event_rows if item["phase"] == "open"), None)
    row["open_to_media_ready_seconds"] = (datetime.fromisoformat(warmup)-datetime.fromisoformat(opened)).total_seconds() if opened and warmup else None
    row["join_timeout_seconds"] = manifest.get("join_timeout_seconds", 120)
    business_index = root / "business-metrics-index.jsonl"
    business = []
    for line in business_index.read_text().splitlines() if business_index.exists() else []:
        entry = json.loads(line)
        if start is None or not start <= datetime.fromisoformat(entry["utc"]) <= end:
            continue
        data = (root / entry["file"]).read_text()
        values = []
        for metric in ["magicchat_rtc_control_duration_seconds_count", "magicchat_rtc_control_duration_seconds_sum"]:
            match = re.search(r"^" + metric + r'\{operation="admission_check"\} ([\d.eE+-]+)$', data, re.MULTILINE)
            values.append(float(match[1]) if match else None)
        if all(value is not None for value in values):
            business.append((datetime.fromisoformat(entry["utc"]), *values))
    row["admission_batches_per_second"] = None
    row["admission_batch_mean_ms"] = None
    if len(business) >= 2:
        first, last = business[0], business[-1]
        elapsed = (last[0]-first[0]).total_seconds()
        count, duration = last[1]-first[1], last[2]-first[2]
        if elapsed > 0 and count > 0 and duration >= 0:
            row["admission_batches_per_second"] = count/elapsed
            row["admission_batch_mean_ms"] = duration/count*1000
    batch = manifest.get("sfu_batch_io", {})
    row.update(batch_size=batch.get("batch_size", 0), batch_flush_ms=batch.get("max_flush_interval_ms"), profile_sfu=manifest.get("profile_sfu", False), requested_steady_seconds=manifest.get("steady_seconds"))
    row["admission_source_sha256"] = manifest.get("source_sha256", {}).get("server/internal/application/rtc/admission.go", "unsupported")
    row["admission_monitor_sha256"] = manifest.get("source_sha256", {}).get("server/internal/application/rtc/admission_monitor.go", "absent")
    row["sfu_udp_ports"] = manifest.get("sfu_udp_ports", 8)
    row["sfu_speaker_update_ms"] = manifest.get("sfu_speaker_update_ms", 400)
    row["robot_udp_read_buffer_kib"] = manifest.get("robot_udp_read_buffer_kib", 0)
    row["robot_rtp_count"] = manifest.get("robot_rtp_count", "parsed")
    row["robot_peer_connection"] = manifest.get("robot_peer_connection", "dual")
    row["robot_process"] = manifest.get("robot_process", "combined")
    row["robot_join_concurrency"] = manifest.get("robot_join_concurrency", 1)
    row["robot_codec_profile"] = manifest.get("robot_codec_profile", "default")
    row["robot_codec_sdk_patch"] = (manifest.get("generator_build") or {}).get("sdk_patch_sha256")
    row["robot_audio_scene"] = manifest.get("robot_audio_scene", "quarter")
    row["robot_audio_subscriptions"] = manifest.get("robot_audio_subscriptions", "all")
    row["audio_fixture"] = manifest.get("audio_fixture", "synthetic-tone")
    audio_events_path = root / "browser/audio-events.json"
    audio_events = json.loads(audio_events_path.read_text()) if audio_events_path.exists() else []
    row.update(audio_quality(samples, audio_events))
    scene_path = root / "browser/bots-before.json"
    scene = json.loads(scene_path.read_text()) if scene_path.exists() and manifest.get("robot_audio_scene") == "rotating-four" else {}
    row.update(scheduled_audio_quality(samples, audio_events, scene))
    generator_build = manifest.get("generator_build") or {}
    row["robot_webrtc_mode"] = generator_build.get("mode", "default")
    row["robot_webrtc_patch"] = generator_build.get("patch_sha256", "none")
    row["profile_generator"] = manifest.get("profile_generator", False)
    row["profile_browser"] = manifest.get("profile_browser", False)
    row["browser_executable"] = manifest.get("browser_executable", "agent-browser-default")
    rendering_path = root / "browser/rendering.json"
    row["browser_user_agent"] = json.loads(rendering_path.read_text()).get("browser") if rendering_path.exists() else None
    for role in ["sfu", "generator"]:
        row[f"{role}_go_maxprocs"] = manifest.get("go_maxprocs", {}).get(role, 0)
    row["diagnose_sfu_at_members"] = manifest.get("diagnose_sfu_at_members", 0)
    row["sfu_image"] = manifest.get("sfu_image", "livekit/livekit-server:v1.13.11")
    row["sfu_image_id"] = manifest.get("images", {}).get(row["sfu_image"], "unsupported")
    row["sfu_patch"] = (manifest.get("sfu_image_labels") or {}).get("magicchat.rtc.patch", "release")
    row["sfu_speaker_discovery_patch"] = (manifest.get("sfu_image_labels") or {}).get("magicchat.rtc.speaker-discovery-patch", "none")
    for role in ["sfu", "generator"]:
        row[f"{role}_go_memory_limit_mib"] = manifest.get("go_memory_limits_mib", {}).get(role, 0)
    row["diagnostic_activity"] = "; ".join(manifest.get("diagnostic_activity", []))
    row["diagnose_generator_at_members"] = manifest.get("diagnose_generator_at_members", 0)
    generator_path = root / "browser/generator-summary.json"
    generator = json.loads(generator_path.read_text()) if generator_path.exists() else {}
    bots = generator.get("bots", [])
    row["generator_min_submitted_fps"] = min((bot["sent_fps"] for bot in bots), default=None)
    row["generator_write_errors"] = sum(bot["write_errors"] for bot in bots) if bots else None
    before_path = root / "browser/bots-before.json"
    before = json.loads(before_path.read_text()) if before_path.exists() else {}
    after_path = root / "browser/bots-after.json"
    after = json.loads(after_path.read_text()) if after_path.exists() else {}
    row.update(robot_process_window(before, after))
    buffers = before.get("udp_read_buffers", {})
    row["generator_udp_sockets_before"] = buffers.get("sockets")
    row["generator_udp_rcvbuf_min_bytes"] = buffers.get("min_bytes")
    row["generator_udp_rcvbuf_max_bytes"] = buffers.get("max_bytes")
    row["generator_runtime_memory_limit_mib"] = before.get("go_runtime", {}).get("/gc/gomemlimit:bytes")
    if row["generator_runtime_memory_limit_mib"] is not None:
        row["generator_runtime_memory_limit_mib"] /= 1024**2
    row["sfu_runtime_memory_limit_mib"] = None
    for metric_file in sorted(root.glob("sfu-metrics-*.prom"), reverse=True):
        match = re.search(r"^go_gc_gomemlimit_bytes ([\d.eE+-]+)$", metric_file.read_text(), re.MULTILINE)
        if match:
            row["sfu_runtime_memory_limit_mib"] = float(match[1])/1024**2
            break
    row["robot_video_sha256"] = manifest.get("robot_media_sha256", {}).get(f"{manifest['quality']}.h264", "unsupported")
    row["robot_audio_sha256"] = manifest.get("robot_media_sha256", {}).get("audio.ogg", "unsupported")
    row["dut_capture_sha256"] = manifest.get("dut_capture_sha256", "unsupported")
    paths = set()
    for sample in samples:
        reports = {(item["peerIndex"], item["id"]): item for item in sample["reports"]}
        for item in sample["reports"]:
            if item["type"] != "transport" or "selectedCandidatePairId" not in item:
                continue
            pair = reports.get((item["peerIndex"], item["selectedCandidatePairId"]), {})
            local = reports.get((item["peerIndex"], pair.get("localCandidateId")), {})
            remote = reports.get((item["peerIndex"], pair.get("remoteCandidateId")), {})
            if local and remote:
                paths.add(f"{local.get('candidateType')}/{local.get('protocol')} -> {remote.get('candidateType')}/{remote.get('protocol')}")
    row["selected_ice_paths"] = "; ".join(sorted(paths)) or "unsupported"
    fields = ["worst_track_presented_fps_p5", "presented_longest_gap_ms", "max_observed_freeze_ratio", "worst_track_decode_fps_p5", "worst_track_decode_fps_10s", "encode_fps_p5", "presented_fps_min", "candidate_rtt_ms_p95", "video_packet_loss_max_ratio", "audio_packet_loss_max_ratio", "audio_concealment_max_ratio", "remote_rtp_freeze_max_ratio", "remote_target_dimensions_min_ratio", "all_browsers_cpu_cores_p95", "all_browsers_rss_sum_peak_mib", "steady_sfu_incoming_mbps_p95", "steady_sfu_outgoing_mbps_p95", "sample_time_coverage_ratio"]
    row.update({field: number(browser, field) for field in fields})
    row["video_screening"] = video_screening(row)
    cgroup_path = root / "container-cgroups.jsonl"
    cgroups = [json.loads(line) for line in cgroup_path.read_text().splitlines()] if cgroup_path.exists() else []
    udp_path = root / "container-udp.jsonl"
    udp_samples = [json.loads(line) for line in udp_path.read_text().splitlines()] if udp_path.exists() else []
    for role in ["sfu", "generator", "db"]:
        row[f"{role}_cpu_limit"] = manifest["limits"][role]["cpus"]
        row[f"{role}_memory_limit_mib"] = manifest["limits"][role].get("memory_mib")
        values = [item for item in observations if item["role"] == role]
        cpu = [item["cpu_cores"] for item in values]
        row[f"{role}_container_samples"] = len(values)
        row[f"{role}_cpu_p95_cores"] = p95(cpu)
        if cpu:
            row[f"{role}_cpu_mean_cores"] = sum(cpu)/len(cpu)
            row[f"{role}_cpu_peak_cores"] = max(cpu)
            row[f"{role}_cpu_min_cores"] = min(cpu)
        row[f"{role}_quota_p95_percent"] = p95(cpu) / manifest["limits"][role]["cpus"] * 100 if cpu else None
        row[f"{role}_memory_peak_mib"] = max((item["memory_mib"] for item in values), default=None)
        memory = [item["memory_mib"] for item in values]
        if memory:
            row[f"{role}_memory_mean_mib"] = sum(memory)/len(memory)
            row[f"{role}_memory_p95_mib"] = p95(memory)
            row[f"{role}_memory_min_mib"] = min(memory)
        udp = [item for item in udp_samples if item["role"] == role and start is not None and start <= datetime.fromisoformat(item["utc"]) <= end]
        for field in ["RcvbufErrors", "InErrors", "InDatagrams"]:
            delta = None
            if len(udp) >= 2 and field in udp[0]["counters"] and field in udp[-1]["counters"]:
                first, last = udp[0]["counters"][field], udp[-1]["counters"][field]
                if last >= first:
                    delta = last-first
            row[f"{role}_steady_udp_{field}"] = delta
        measured = [item for item in cgroups if item["role"] == role and start is not None and start <= datetime.fromisoformat(item["utc"]) <= end]
        row[f"{role}_throttled_period_ratio"] = None
        row[f"{role}_throttled_seconds"] = None
        row[f"{role}_cgroup_cpu_mean_cores"] = None
        if len(measured) >= 2:
            first, last = measured[0]["counters"], measured[-1]["counters"]
            periods = last["nr_periods"] - first["nr_periods"]
            elapsed = (datetime.fromisoformat(measured[-1]["utc"]) - datetime.fromisoformat(measured[0]["utc"])).total_seconds()
            if periods > 0 and last["nr_throttled"] >= first["nr_throttled"]:
                row[f"{role}_throttled_period_ratio"] = (last["nr_throttled"] - first["nr_throttled"]) / periods
            if last["throttled_usec"] >= first["throttled_usec"]:
                row[f"{role}_throttled_seconds"] = (last["throttled_usec"] - first["throttled_usec"]) / 1e6
            if elapsed > 0 and last["usage_usec"] >= first["usage_usec"]:
                row[f"{role}_cgroup_cpu_mean_cores"] = (last["usage_usec"] - first["usage_usec"]) / 1e6 / elapsed
    return row, observations


def configuration(row):
    batch = f"batch{row['batch_size']}/{row['batch_flush_ms']}ms" if row["batch_size"] else "batch-off"
    limits = "/".join(f"{row[f'{role}_cpu_limit']:g}c{row[f'{role}_memory_limit_mib']}m" for role in ["sfu", "generator", "db"])
    return f"codec-{row.get('robot_codec_profile', 'default')}/sdk-{str(row.get('robot_codec_sdk_patch') or 'none')[:8]} {batch} udp{row['sfu_udp_ports']} rcv{row['robot_udp_read_buffer_kib']}k/{row['robot_rtp_count']} pc-{row['robot_peer_connection']} process-{row['robot_process']} join{row['robot_join_concurrency']} gen-{row['robot_webrtc_mode']}/{row['robot_webrtc_patch'][:8]} {limits} gomem-{row['sfu_go_memory_limit_mib']}/{row['generator_go_memory_limit_mib']}m procs-{row.get('sfu_go_maxprocs',0)}/{row.get('generator_go_maxprocs',0)} sfu-{row['sfu_image_id'][:19]}/patch-{row['sfu_patch'][:8]} mon-{row['admission_monitor_sha256'][:8]} sql-{row['admission_source_sha256'][:8]} media-{row['robot_video_sha256'][:8]} browser-{Path(row.get('browser_executable','agent-browser-default')).name} speakers-{row.get('sfu_speaker_update_ms',400)}ms"


def plot_label(row):
    return f"{row['quality']} codecs-{row.get('robot_codec_profile', 'default')} {row['robot_peer_connection']} {row['robot_process']} join{row['robot_join_concurrency']} gen-{row['robot_webrtc_mode']} gomem-{row['sfu_go_memory_limit_mib']}/{row['generator_go_memory_limit_mib']}m b{row['batch_size']}/{row['batch_flush_ms']}ms SFU{row['sfu_cpu_limit']:g}c/gen{row['generator_cpu_limit']:g}c patch-{row['sfu_patch'][:8]}"


def profile_label(row):
    roles = [role for role in ["sfu", "generator"] if row[f"profile_{role}"]]
    if row.get("profile_browser"):
        roles.append("browser-rendering")
    if row.get("diagnose_sfu_at_members"):
        roles.append(f"sfu-admission-{row['diagnose_sfu_at_members']}-with-gc")
    if row.get("diagnose_generator_at_members"):
        roles.append(f"generator-admission-{row['diagnose_generator_at_members']}-with-gc")
    return "+".join(roles) or "off"


def plots(runs, output):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    figure, axes = plt.subplots(3, 2, figsize=(13, 10), constrained_layout=True)
    for role, pair in zip(["sfu", "generator", "db"], axes):
        for row, observations in runs:
            values = [item for item in observations if item["role"] == role]
            if not values:
                continue
            label = f"{row['run'][9:15]} {row['participants']}p {plot_label(row)} {profile_label(row)} {row['status']}"
            for axis, field, unit in zip(pair, ["cpu_cores", "memory_mib"], ["CPU cores", "MiB"]):
                axis.plot([item["seconds"] for item in values], [item[field] for item in values], marker=".", label=label)
                axis.set(title=f"{role} container {unit}", xlabel="Observed steady seconds", ylabel=unit)
                axis.grid(alpha=.2)
        for axis in pair:
            axis.set_ylim(bottom=0)
    handles, labels = axes[0, 0].get_legend_handles_labels()
    figure.legend(handles, labels, loc="outside lower center", fontsize=8, ncols=1)
    figure.suptitle("Single physical host: container resources during observed media window")
    for extension in ["svg", "png"]:
        figure.savefig(output / f"container-timelines.{extension}", dpi=140)
    plt.close(figure)

    panels = [("worst_track_decode_fps_p5", "Worst remote decode p5", "fps"), ("candidate_rtt_ms_p95", "Selected path RTT p95", "ms"), ("all_browsers_cpu_cores_p95", "DUT CPU p95", "CPU cores"), ("all_browsers_rss_sum_peak_mib", "DUT RSS sum peak", "MiB"), ("sfu_cpu_p95_cores", "SFU container CPU p95", "CPU cores"), ("sfu_memory_peak_mib", "SFU container memory peak", "MiB"), ("steady_sfu_incoming_mbps_p95", "SFU incoming media p95", "Mbps"), ("steady_sfu_outgoing_mbps_p95", "SFU outgoing media p95", "Mbps")]
    figure, axes = plt.subplots(4, 2, figsize=(13, 13), constrained_layout=True)
    profiles = sorted({(row["quality"], row["delay_ms"], row["loss_percent"], configuration(row), profile_label(row)) for row, _ in runs})
    for axis, (field, title, unit) in zip(axes.flat, panels):
        for quality, delay, loss, config, profiled in profiles:
            values = sorted((row for row, _ in runs if (row["quality"], row["delay_ms"], row["loss_percent"], configuration(row), profile_label(row)) == (quality, delay, loss, config, profiled) and row[field] is not None and row["status"] == "pass"), key=lambda row: row["participants"])
            if values:
                axis.scatter([row["participants"] for row in values], [row[field] for row in values], label=f"{plot_label(values[0])} {delay}ms {loss}% profile-{profiled}")
        failures = [row for row, _ in runs if row["status"] != "pass" and row[field] is not None]
        if failures:
            axis.scatter([row["participants"] for row in failures], [row[field] for row in failures], color="red", marker="x", label="Failed / invalid attempt")
        if unit == "fps":
            axis.axhline(27, color="gray", linestyle="--", linewidth=1)
        axis.set(title=title, xlabel="Participants", ylabel=unit)
        highest = max([row[field] for row, _ in runs if row[field] is not None] + ([27] if unit == "fps" else [0]))
        axis.set_ylim(bottom=0, top=max(1, highest*1.1))
        axis.grid(alpha=.2)
    handles, labels = axes.flat[0].get_legend_handles_labels()
    figure.legend(handles, labels, loc="outside lower center", fontsize=8, ncols=1)
    figure.suptitle("Single-host simulation: individual short probes\nBatch settings and profiled runs shown separately; no distributed capacity estimate")
    for extension in ["svg", "png"]:
        figure.savefig(output / f"comparison.{extension}", dpi=140)
    plt.close(figure)


def admission_plot(runs, roots, output):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    figure, axes = plt.subplots(2, 2, figsize=(13, 8), constrained_layout=True)
    for root, (row, _) in zip(roots, runs):
        path = root / "browser/events.jsonl"
        events = [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []
        samples = admission_resources(root, events)
        label = f"{row['run'][9:15]} {row['participants']}p {row['robot_process']} gen-{row['robot_webrtc_mode']} gomem-{row['sfu_go_memory_limit_mib']}/{row['generator_go_memory_limit_mib']}m patch-{row['sfu_patch'][:8]} {profile_label(row)} {row['status']}"
        for role, pair in zip(["sfu", "generator"], axes):
            values = [sample for sample in samples if sample["role"] == role]
            if not values:
                continue
            for axis, field, unit in zip(pair, ["cpu_cores", "memory_mib"], ["CPU cores", "MiB"]):
                axis.plot([sample["seconds"] for sample in values], [sample[field] for sample in values], marker=".", label=label)
                axis.set(title=f"{role} admission {unit}", xlabel="Seconds since robot admission started", ylabel=unit)
                axis.grid(alpha=.2)
    for axis in axes.flat:
        # Set limits after all traces; setting the lower bound inside the loop
        # disables autoscaling and can clip a later, higher-memory run.
        axis.set_ylim(bottom=0, top=max(1, axis.dataLim.ymax*1.1) if axis.has_data() else 1)
    handles, labels = axes[0, 0].get_legend_handles_labels()
    figure.legend(handles, labels, loc="outside lower center", fontsize=8, ncols=1)
    figure.suptitle("Single-host admission resources, including failed attempts\nEach trace ends at media warmup or failure; not the media steady window")
    for extension in ["svg", "png"]:
        figure.savefig(output / f"admission-timelines.{extension}", dpi=140)
    plt.close(figure)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("runs", nargs="+", type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--plots", action="store_true", help="requires matplotlib")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    runs = [load_run(root) for root in args.runs]
    with (args.output / "comparison.csv").open("w") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(runs[0][0]))
        writer.writeheader()
        writer.writerows(row for row, _ in runs)
    report = ["# 本机容器网络仿真对比", "", "所有角色共用一台物理机和 Docker Linux VM。机器人回放固定单层 H264、K=4 且不解码，DUT 为宿主浏览器，有界面／无头模式按清单分别记录；结果用于本地诊断。各次时长、版本和配置见运行清单，尚未完成正式矩阵的时长与重复。", "", "pass 表示媒体断言与清理通过，画质是否达标仍需逐项判断。容器 CPU 为 Docker stats 的核数估算，内存为 Docker 用量，浏览器内存为进程树 RSS 加总；两者口径不同。资源仅筛选首末端侧采样之间的窗口；5 秒容器采样存在边界及滚动平均误差。SFU 带宽来自 Prometheus 媒体计数器，非物理网卡吞吐。", "", "| 运行 UTC／人数／分辨率 | SFU 单向出口延迟／丢包 | 脚本状态 | 视频初筛 | 最差解码 p5 fps | 最差 10s fps | 最小呈现均值 fps | RTT p95 ms | 视频丢包最大 % | RTP 冻结最大 % |", "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |"]
    for row, _ in runs:
        loss = row["video_packet_loss_max_ratio"]
        freeze = row["remote_rtp_freeze_max_ratio"]
        report.append(f"| {row['run'][:16]}／{row['participants']}／{row['quality']} | {row['delay_ms']} ms／{row['loss_percent']}% | {row['status']} | {'未达标' if row['video_screening'].startswith('failed:') else row['video_screening']} | {fmt(row['worst_track_decode_fps_p5'])} | {fmt(row['worst_track_decode_fps_10s'])} | {fmt(row['presented_fps_min'])} | {fmt(row['candidate_rtt_ms_p95'])} | {fmt(loss*100 if loss is not None else None)} | {fmt(freeze*100 if freeze is not None else None)} |")
    report += ["", "| 运行 UTC／人数／网络延迟／丢包 | DUT CPU p95 核 | DUT RSS 和峰值 MiB | SFU CPU p95 核 | SFU 内存峰值 MiB | 发生器 CPU p95 核 | 发生器内存峰值 MiB | SFU 入口／出口 p95 Mbps |", "| --- | --- | --- | --- | --- | --- | --- | --- |"]
    for row, _ in runs:
        report.append(f"| {row['run'][:16]}／{row['participants']}／{row['delay_ms']}ms／{row['loss_percent']}% | {fmt(row['all_browsers_cpu_cores_p95'])} | {fmt(row['all_browsers_rss_sum_peak_mib'])} | {fmt(row['sfu_cpu_p95_cores'])} | {fmt(row['sfu_memory_peak_mib'])} | {fmt(row['generator_cpu_p95_cores'])} | {fmt(row['generator_memory_peak_mib'])} | {fmt(row['steady_sfu_incoming_mbps_p95'])}／{fmt(row['steady_sfu_outgoing_mbps_p95'])} |")
    report += ["", "| 运行 UTC／人数／网络延迟／丢包 | SFU 配额 CPU p95 % | 发生器配额 CPU p95 % | 音频丢包最大 % | 音频 concealment 最大 % | 实测选中 ICE 路径 |", "| --- | --- | --- | --- | --- | --- |"]
    for row, _ in runs:
        audio_loss = row["audio_packet_loss_max_ratio"]
        concealed = row["audio_concealment_max_ratio"]
        report.append(f"| {row['run'][:16]}／{row['participants']}／{row['delay_ms']}ms／{row['loss_percent']}% | {fmt(row['sfu_quota_p95_percent'])} | {fmt(row['generator_quota_p95_percent'])} | {fmt(audio_loss*100 if audio_loss is not None else None)} | {fmt(concealed*100 if concealed is not None else None)} | {row['selected_ice_paths']} |")
    report += ["", "| 运行 | Docker VM 核数／可见 MiB | DUT 窗口 | 空闲／预热／离会观察秒 | SFU 核数／内存 MiB | 发生器核数／内存 MiB | DB 核数／内存 MiB |", "| --- | --- | --- | --- | --- | --- | --- |"]
    for row, _ in runs:
        mode = "有界面" if row["dut_headed"] is True else "无头" if row["dut_headed"] is False else "未记录"
        report.append(f"| {row['run']} | {count_fmt(row['docker_vm_cpu_count'])}／{fmt(row['docker_vm_memory_mib'])} | {mode} | {count_fmt(row['baseline_seconds'])}／{count_fmt(row['warmup_seconds'])}／{count_fmt(row['post_leave_seconds'])} | {fmt(row['sfu_cpu_limit'])}／{fmt(row['sfu_memory_limit_mib'])} | {fmt(row['generator_cpu_limit'])}／{fmt(row['generator_memory_limit_mib'])} | {fmt(row['db_cpu_limit'])}／{fmt(row['db_memory_limit_mib'])} |")
    report += ["", "interrupted 表示用户主动中断，原始数据保留；未完成的媒体窗口不用于通过判定。环境调整与软件实现分别解释，单机 Docker 资源不能等同于真实分机容量。", ""]
    report += ["", "| 运行 | 批量发送／SQL 摘要 | 稳态目标秒 | CPU profile | SFU cgroup 平均核 | SFU 限流周期 % | 发生器 cgroup 平均核 | 发生器限流周期 % | DB 限流周期 % |", "| --- | --- | --- | --- | --- | --- | --- | --- | --- |"]
    for row, _ in runs:
        sfu_ratio = row["sfu_throttled_period_ratio"]
        generator_ratio = row["generator_throttled_period_ratio"]
        db_ratio = row["db_throttled_period_ratio"]
        report.append(f"| {row['run']} | {configuration(row)} | {row['requested_steady_seconds']} | {profile_label(row)} | {fmt(row['sfu_cgroup_cpu_mean_cores'])} | {fmt(sfu_ratio*100 if sfu_ratio is not None else None)} | {fmt(row['generator_cgroup_cpu_mean_cores'])} | {fmt(generator_ratio*100 if generator_ratio is not None else None)} | {fmt(db_ratio*100 if db_ratio is not None else None)} |")
    report += ["", "上面各表顺序与运行清单一致。cgroup 限流周期比例为窗口内 nr_throttled／nr_periods 的增量之比，不是 CPU 使用率，也不是卡顿时长；抓取开销包含在容器计数内。profile 为诊断运行，与常规运行分别解释。批量发送在 Linux 上合并 UDP 调用，最大 flush 间隔是配置值，不能保证实际排队时延。", ""]
    report += ["", "| 运行 | 视频素材 SHA256 前 12 位 | 发生器最低提交 fps | 写错误 | 远端目标尺寸最低时间占比 % | RTC 时间覆盖 % |", "| --- | --- | --- | --- | --- | --- |"]
    for row, _ in runs:
        dimensions = row["remote_target_dimensions_min_ratio"]
        coverage = row["sample_time_coverage_ratio"]
        report.append(f"| {row['run']} | {row['robot_video_sha256'][:12]} | {fmt(row['generator_min_submitted_fps'])} | {count_fmt(row['generator_write_errors'])} | {fmt(dimensions*100 if dimensions is not None else None)} | {fmt(coverage*100 if coverage is not None else None)} |")
    report += ["", "发生器提交 fps 指送入 pacer 的帧率，实际媒体到达仍以 DUT 逐轨解码和 SFU 字节计数核对。", ""]
    report += ["", "| 运行 | 目标人数 | SFU 采样在线峰值 | 机器人入会秒 | 开页面至媒体就绪秒 | 入会请求上限秒 | 实际媒体窗口秒 | 脚本状态 | 视频初筛 | 清理剩余 lease／room |", "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |"]
    for row, _ in runs:
        report.append(f"| {row['run']} | {row['participants']} | {fmt(row['sfu_sampled_online_peak'])} | {fmt(row['robot_join_seconds'])} | {fmt(row['open_to_media_ready_seconds'])} | {row['join_timeout_seconds']} | {fmt(row['observed_media_seconds'])} | {row['status']} | {row['video_screening']} | {count_fmt(row['cleanup_active_leases'])}／{count_fmt(row['cleanup_unconfirmed_rooms'])} |")
    report += ["", "在线峰值来自 5 秒 SFU 瞬时人数采样，不能由累计入会事件或目标人数替代；实际媒体窗口可能在失败时提前结束，失败运行的部分数据不代表完成目标稳态。机器人入会秒优先取 bots-joined 接口返回事件；旧运行仅有 warmup 时包含 DUT 视频就绪等待，CSV 的 robot_join_timing 标明口径。视频初筛仅检查解码 p5≥27 fps、RTP 冻结≤1%、目标尺寸时间占比≥95%，不代表呈现、音频、入会时限或资源余量验收。", ""]
    report += ["", "| 运行 | 最差呈现 p5 fps | 最大呈现回调间隔 ms | 呈现冻结最大 % |", "| --- | --- | --- | --- |"]
    for row, _ in runs:
        freeze = row["max_observed_freeze_ratio"]
        report.append(f"| {row['run']} | {fmt(row['worst_track_presented_fps_p5'])} | {fmt(row['presented_longest_gap_ms'])} | {fmt(freeze*100 if freeze is not None else None)} |")
    report += ["", "| 运行 | 音频场景／订阅 | DUT 麦克风订阅最大 | 观察到的发言人数 | 有效发言人秒 | 发言中缺包 % | 发言中有信号 % | 发言中 concealment % | 其中非静默 concealment % | 切订阅最大 ms |", "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |"]
    for row, _ in runs:
        report.append(f"| {row['run']} | {row['robot_audio_scene']}／{row['robot_audio_subscriptions']} | {count_fmt(row['audio_desired_microphones_max'])} | {count_fmt(row['audio_speakers_observed'])} | {fmt(row['audio_speaker_seconds'])} | {fmt(row['audio_speaker_missing_ratio']*100 if row['audio_speaker_missing_ratio'] is not None else None)} | {fmt(row['audio_speaker_signal_ratio']*100 if row['audio_speaker_signal_ratio'] is not None else None)} | {fmt(row['audio_active_concealment_ratio']*100 if row['audio_active_concealment_ratio'] is not None else None)} | {fmt(row['audio_active_non_silent_concealment_ratio']*100 if row['audio_active_non_silent_concealment_ratio'] is not None else None)} | {fmt(row['audio_subscription_lag_max_ms'])} |")
    report += ["", "音频发言窗口按 SFU 活跃成员与逐路 RTP／解码能量对应，1 Hz 样本连续两次处于发言且已满一秒后计入持续发言检查；起始切订阅耗时独立按事件计算。DTX 静音累计 concealment 保留于原表，不能当作持续发言质量。非静默 concealment 按原生 concealedSamples 减 silentConcealedSamples 另列，原始总量仍保留；这项拆分不把静默隐藏为无丢包。缺少映射不补造 0；有信号与无缺包不替代语音可懂度或听感。", ""]
    report += ["", "| 运行 | 鉴权检查批次／秒 | 每批平均 ms |", "| --- | --- | --- |"]
    for row, _ in runs:
        report.append(f"| {row['run']} | {fmt(row['admission_batches_per_second'])} | {fmt(row['admission_batch_mean_ms'])} |")
    report += ["", "鉴权批次使用业务 Prometheus 窗口内计数差分；每批最多 100 个唯一连接，计数不是逐连接次数。历史未采集的运行保持缺失，不补造基线。", ""]
    report += ["", "| 运行 | 发生器 UDP 缓冲请求 KiB／计数方式 | 发生器稳态 UDP 收包 | 发生器稳态接收缓冲丢包 | SFU 稳态接收缓冲丢包 |", "| --- | --- | --- | --- | --- |"]
    for row, _ in runs:
        report.append(f"| {row['run']} | {row['robot_udp_read_buffer_kib']}／{row['robot_rtp_count']} | {count_fmt(row['generator_steady_udp_InDatagrams'])} | {count_fmt(row['generator_steady_udp_RcvbufErrors'])} | {count_fmt(row['sfu_steady_udp_RcvbufErrors'])} |")
    report += ["", "UDP 值使用首末端侧采样之间容器计数的增量（5 秒抓取窗口略短），不混入入会与清理；历史缺失保留空值。缓冲实际 SO_RCVBUF（Linux 通常为请求值的两倍）、socket 数量及错误见 browser/bots-before.json、bots-after.json 和 generator.jsonl。调节只作用于隔离测试进程的 IPv4／IPv6 UDP socket，SDK 没有暴露独立机器人 socket 选项；0 为仅观察。计数优化为测试机器人计算 RTP 负载字节，不代表产品编码或转发器优化。", ""]
    report += ["", "pc-dual 为机器人原有收发双 PeerConnection，pc-single 为可选的单连接收发实验；产品 DUT 保持原连接模式。它改变发生器连接拓扑和 SFU 连接工作量，不能直接作为生产客户端提速结论；媒体素材、K=4 视频／全音频订阅仍需核对。profile 列指明采样角色，采样运行与常规运行分别展示。", ""]
    report += ["", "| 运行 | 机器人连接模式 | 预热后进程 UDP socket 数 | 实际 SO_RCVBUF 最小／最大字节 |", "| --- | --- | --- | --- |"]
    for row, _ in runs:
        report.append(f"| {row['run']} | {row['robot_peer_connection']} | {count_fmt(row['generator_udp_sockets_before'])} | {count_fmt(row['generator_udp_rcvbuf_min_bytes'])}／{count_fmt(row['generator_udp_rcvbuf_max_bytes'])} |")
    report += ["", "socket 计数覆盖 fixture 进程的 ICE／STUN 等 UDP socket，不等于活跃媒体连接数，也不能用配置请求值代替实际协商证据。", ""]
    report += ["", "| 运行 | Go 内存软上限请求 SFU／发生器 MiB（0=镜像默认） | SFU／发生器运行时上限 MiB | 入会窗口 SFU CPU p95／内存峰值 MiB | 入会窗口发生器 CPU p95／内存峰值 MiB |", "| --- | --- | --- | --- | --- |"]
    for row, _ in runs:
        report.append(f"| {row['run']} | {row['sfu_go_memory_limit_mib']}／{row['generator_go_memory_limit_mib']} | {fmt(row['sfu_runtime_memory_limit_mib'])}／{fmt(row['generator_runtime_memory_limit_mib'])} | {fmt(row['sfu_admission_cpu_p95_cores'])}／{fmt(row['sfu_admission_memory_peak_mib'])} | {fmt(row['generator_admission_cpu_p95_cores'])}／{fmt(row['generator_admission_memory_peak_mib'])} |")
    report += ["", "入会窗口从 joining-bots 到 warmup 或 failed 事件；与媒体稳态窗口独立。未完成入会可报告这段资源采样，不能补造稳态画质；缺失事件保留空值。运行时软上限来自 SFU Prometheus／发生器预热后 runtime metrics，未设上限可能显示 Go 的极大默认值。GOMEMLIMIT 是 Go 运行时预算，包含堆、协程栈及运行时元数据，不等于容器 RSS 硬上限；不能取代容器限额或通过它保证无 OOM。宿主 vm_stat 和 cgroup memory.stat 为原始诊断资料，不能用单次累计值证明本次交换或压缩。", ""]
    report += ["", "| 运行 | 入会窗口宿主压缩／解压页增量 | 入会窗口宿主换入／换出页增量 | 稳态宿主压缩／解压页增量 |", "| --- | --- | --- | --- |"]
    for row, _ in runs:
        report.append(f"| {row['run']} | {count_fmt(row['admission_host_compressions_pages'])}／{count_fmt(row['admission_host_decompressions_pages'])} | {count_fmt(row['admission_host_swapins_pages'])}／{count_fmt(row['admission_host_swapouts_pages'])} | {count_fmt(row['steady_host_compressions_pages'])}／{count_fmt(row['steady_host_decompressions_pages'])} |")
    report += ["", "宿主 vm_stat 计数仅取各窗口内首末采样差分，覆盖整台 Mac 的活动，不能全部归因于 RTC；同一页可反复压缩，计数不是唯一内存占用量。窗口长度和人数进度不同，累计增量不能直接当作相同负载下的单位时间提速。", ""]
    report += ["", "入会失败时，服务端可能在 HTTP failed 事件产生前已开始断开机器人；缺少内部失败时间点的历史运行无法进一步剔除这一段，曲线末端 CPU 下降不代表性能改善。窗口只保证排除 failed 事件后的 runner 清理。", ""]
    report += ["", "| 运行 | SFU 入会阶段首末在线采样 | 阶段秒 | SFU 累计分配增量 GiB | GC 次数增量 | 进程 CPU 差分平均核 |", "| --- | --- | --- | --- | --- | --- |"]
    for row, _ in runs:
        report.append(f"| {row['run']} | {fmt(row['sfu_stage_start_online'])}／{fmt(row['sfu_stage_end_online'])} | {fmt(row['sfu_stage_seconds'])} | {fmt(row['sfu_stage_allocated_gib'])} | {fmt(row['sfu_stage_gc_cycles'])} | {fmt(row['sfu_stage_cpu_mean_cores'])} |")
    report += ["", "阶段取在线 gauge 首次达到 25（且未到 75）至后续首次达到 75 的采样，边界受约 5 秒抓取影响，首末人数如实列出；未达到条件、缺失计数或计数重置不填造。累计分配包含已释放对象，区别于存活堆和容器内存。该阶段用于诊断相近入会进度，仍不是同等媒体质量的稳态资源比较。", ""]
    report += ["", "| 运行 | 发生器进程模式 | 机器人／业务 PID | 机器人进程窗口平均 CPU 核 | 业务进程窗口平均 CPU 核 |", "| --- | --- | --- | --- | --- |"]
    for row, _ in runs:
        report.append(f"| {row['run']} | {row['robot_process']} | {count_fmt(row['robot_process_id'])}／{count_fmt(row['business_process_id'])} | {fmt(row['robot_process_cpu_mean_cores'])} | {fmt(row['business_process_cpu_mean_cores'])} |")
    report += ["", "进程 CPU 为 bots-before／after 的 getrusage 计数按采样 UTC 差分，窗口略宽于端侧有效媒体窗口；PID 必须一致，缺失、重置或进程变化不填造。combined 的机器人进程计数包含同进程业务，不能再加一个业务 CPU；separate 在同一容器内启动机器人子进程，与业务共享原总 CPU／内存硬配额，只隔离 Go 调度与 GC，不代表分机、独立 cgroup 或额外算力。父子进程 PID 仅在各自容器内有意义，不能跨运行等同。", ""]
    report += ["", "| 运行 | 发生器依赖构建 | 发生器补丁 SHA256 | 机器人入会计时终点 |", "| --- | --- | --- | --- |"]
    for row, _ in runs:
        report.append(f"| {row['run']} | {row['robot_webrtc_mode']} | {row['robot_webrtc_patch']} | {row['robot_join_timing']} |")
    report += ["", "发生器依赖候选通过显式 test-binary 选择，build receipt 与运行 manifest 保留依赖源码、补丁和二进制摘要；它只修改测试机器人依赖，不是产品 DUT 或 SFU 升级。default 为原构建流程。", ""]
    report += ["", "资源建议门槛为 CPU p95 ≤配额的 70%；超过后需先调整资源并重新校准发生器余量。视频冻结建议 ≤1%，30 fps 场景的逐轨帧率 p5 建议 ≥27；呈现列是回调窗口均值，不能代替呈现 fps p5。音频 concealment 如实保留，合成 DTX 下的高值需结合真实语音专项核验，当前不能据此宣称音频质量通过。", ""]
    report += ["", "| 运行 | SFU 发言周期 ms | 源时钟内部发言秒 | 内部发言缺包 % | 内部发言 concealment % | 源发言至发现 p95 ms | 源发言至订阅就绪 p95／最大 ms | 整段订阅未就绪次数 |", "| --- | --- | --- | --- | --- | --- | --- | --- |"]
    for row, _ in runs:
        missing,concealed = row["audio_scheduled_missing_ratio"],row["audio_scheduled_concealment_ratio"]
        report.append(f"| {row['run']} | {row['sfu_speaker_update_ms']} | {fmt(row['audio_scheduled_speech_seconds'])} | {fmt(missing*100 if missing is not None else None)} | {fmt(concealed*100 if concealed is not None else None)} | {fmt(row['audio_source_discovery_lag_p95_ms'])} | {fmt(row['audio_source_subscription_lag_p95_ms'])}／{fmt(row['audio_source_subscription_lag_max_ms'])} | {count_fmt(row['audio_source_subscription_unready_episodes'])} |")
    report += ["", "源时钟统计仅适用于具有发生器开始时间及完整身份映射的 rotating-four 场景。只统计同一发言周期内部且已过首秒的采样区间，首句订阅等待单列；未发现／静音／未订阅／无包的源仍计入缺包。原 SFU 发言窗口指标保持不变。订阅就绪是 TrackSubscribed 事件，不等同于真实可听时延；UTC 对齐和 1 Hz 采样限制另列。源时钟与 SFU 发言标签错位的估算见 CSV，不能靠排除边界就宣称音频质量通过。", ""]
    report += ["", "SFU 出口整形作用于全体成员，并包含信令响应与媒体；不是单个 DUT 弱网，也不是双向各延迟相同的链路。注入的 1% 丢包与接收端统计丢包分别解释，重传会影响结果。未模拟真实 Wi-Fi、公网路由或 TURN。", ""]
    if args.plots:
        plots(runs, args.output)
        admission_plot(runs, args.runs, args.output)
        report.append("![帧率、RTT、客户端及服务端资源与带宽对比](comparison.svg)")
        report.append("![容器资源时间曲线](container-timelines.svg)")
        report.append("![入会阶段资源时间曲线（含失败尝试）](admission-timelines.svg)")
    report += ["", "## 原始运行", ""]
    import os
    for root, (row, _) in zip(args.runs, runs):
        report.append(f"- [{root.name}]({os.path.relpath(root / 'report.html', args.output)})：{configuration(row)}；manifest、逐轨 CSV、原始 JSONL、qdisc 配置／丢包统计均在该目录。")
        if row["diagnostic_activity"]:
            report.append(f"  诊断活动：{row['diagnostic_activity']}")
    markdown = "\n".join(report) + "\n"
    (args.output / "report.md").write_text(markdown)
    (args.output / "report.html").write_text(report_html(markdown, "本机容器网络仿真对比"))
    print(args.output / "report.html")


if __name__ == "__main__":
    main()
