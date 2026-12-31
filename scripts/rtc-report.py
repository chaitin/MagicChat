#!/usr/bin/env python3
"""Summarize one local RTC P0 run without converting missing metrics to zero."""

import argparse
import csv
import json
import re
import statistics
from datetime import datetime
from itertools import pairwise
from pathlib import Path

from rtc_html import report_html


def percentile(values, p):
    if not values:
        return None
    values = sorted(values)
    return values[int((len(values) - 1) * p)]


def presentation_summary(track):
    """Use the observation window, including intervals with no new frame."""
    values = list(track.get("samples", []))
    start, end = track.get("observedStartNow"), track.get("observedEndNow")
    if start is not None and end is not None and end > start:
        if not values:
            values = [{"now": start, "frames": 0}, {"now": end, "frames": 0}]
        else:
            if values[0]["now"] > start:
                values.insert(0, {"now": start, "frames": values[0]["frames"]})
            if values[-1]["now"] < end:
                values.append({"now": end, "frames": values[-1]["frames"]})
    rates = [(b["frames"] - a["frames"]) * 1000 / (b["now"] - a["now"])
             for a, b in pairwise(values)
             if b["now"] > a["now"] and b["frames"] >= a["frames"]]
    result = {"rates": rates, "fps": None, "freeze_ratio": None,
              "longest_gap_ms": track.get("longestGapMs")}
    if len(values) >= 2 and values[-1]["now"] > values[0]["now"]:
        duration = values[-1]["now"] - values[0]["now"]
        result["fps"] = (values[-1]["frames"] - values[0]["frames"]) * 1000 / duration
        frozen = track.get("frozenMs", sum(
            b["now"] - a["now"] for a, b in pairwise(values)
            if b["now"] - a["now"] >= 500))
        result["freeze_ratio"] = frozen / duration
    return result


def fmt(value):
    return "" if value is None else f"{value:.2f}"


def cpu_seconds(value):
    total = 0.0
    for part in value.split(":"):
        total = total * 60 + float(part)
    return total


def counter_delta(first, last, field):
    if field not in first or field not in last or last[field] < first[field]:
        return None
    return last[field] - first[field]


def encoded_frame_delta(track_samples):
    deltas = []
    for values in track_samples.values():
        if (
            len(values) < 2
            or values[0]["type"] != "outbound-rtp"
            or values[0].get("kind") != "video"
        ):
            continue
        delta = counter_delta(values[0], values[-1], "framesEncoded")
        if delta is not None:
            deltas.append(delta)
    return sum(deltas) if deltas else None


def process_cpu_samples(resources, role_pattern):
    values = []
    previous = None
    for row in resources:
        times = {
            proc["pid"]: cpu_seconds(proc["cpu_time"])
            for role, processes in row["processes"].items()
            if re.fullmatch(role_pattern, role)
            for proc in processes
        }
        if previous and times:
            elapsed = row["monotonic"] - previous[0]
            if elapsed > 0:
                values.append(
                    sum(
                        max(0, seconds - previous[1][pid])
                        for pid, seconds in times.items()
                        if pid in previous[1]
                    )
                    / elapsed
                )
        previous = row["monotonic"], times
    return values


def track_summary(samples, quality, user):
    """Use counter differences within the observed window, including zero fps."""
    first, last = samples[0], samples[-1]
    elapsed = (last["timestamp"] - first["timestamp"]) / 1000
    frame_field = "framesDecoded" if first["type"] == "inbound-rtp" else "framesEncoded"
    byte_field = "bytesReceived" if first["type"] == "inbound-rtp" else "bytesSent"
    frame_rates, bitrate, intervals = [], [], []
    requested = {"360p": (640, 360), "720p": (1280, 720), "1080p": (1920, 1080)}[
        quality
    ]
    dimensions = set()
    target_seconds = observed_seconds = 0.0
    for old, new in pairwise(samples):
        seconds = (new["timestamp"] - old["timestamp"]) / 1000
        if seconds <= 0:
            continue
        frames = counter_delta(old, new, frame_field)
        if frames is not None:
            fps = frames / seconds
            frame_rates.append(fps)
            intervals.append(
                (
                    (old["timestamp"] - first["timestamp"]) / 1000,
                    (new["timestamp"] - first["timestamp"]) / 1000,
                    fps,
                )
            )
        size = new.get("frameWidth"), new.get("frameHeight")
        if all(size):
            dimensions.add(f"{size[0]}x{size[1]}")
            observed_seconds += seconds
            if size == requested:
                target_seconds += seconds
        bytes_delta = counter_delta(old, new, byte_field)
        if bytes_delta is not None:
            bitrate.append(bytes_delta * 8e-6 / seconds)
    # Integrate full ten-second windows; do not treat a one-second minimum as
    # the worst ten-second fps, or bridge missing/counter-reset intervals.
    windows = []
    for index, (_, end, _) in enumerate(intervals):
        if end < 10:
            continue
        covered = frames = 0.0
        for previous_index in range(index, -1, -1):
            a, b, fps = intervals[previous_index]
            if b <= end - 10:
                break
            duration = max(0.0, min(end, b) - max(end - 10, a))
            covered += duration
            frames += duration * fps
        if covered >= 9.999:
            windows.append(frames / 10)
    lost = counter_delta(first, last, "packetsLost")
    received = counter_delta(first, last, "packetsReceived")
    freezes = counter_delta(first, last, "totalFreezesDuration")
    concealed = counter_delta(first, last, "concealedSamples")
    audio_samples = counter_delta(first, last, "totalSamplesReceived")
    return {
        "quality": quality,
        "user": user,
        "peer_index": first["peerIndex"],
        "id": first["id"],
        "direction": first["type"],
        "kind": first.get("kind"),
        "rid": first.get("rid"),
        "observed_seconds": elapsed,
        "sample_count": len(samples),
        "dimensions": ",".join(sorted(dimensions)),
        "fps_p50": statistics.median(frame_rates) if frame_rates else None,
        "fps_p5": percentile(frame_rates, 0.05),
        "fps_worst_10s": min(windows, default=None),
        "mbps_p50": statistics.median(bitrate) if bitrate else None,
        "target_dimensions_time_ratio": target_seconds / observed_seconds
        if observed_seconds
        else None,
        "packet_loss_ratio": lost / (lost + received)
        if lost is not None and received is not None and lost + received > 0
        else None,
        "jitter_ms_p95": percentile(
            [row["jitter"] * 1000 for row in samples if "jitter" in row], 0.95
        ),
        "rtp_freeze_seconds_delta": freezes,
        # A freeze that began before the window can be booked in full when it
        # ends. Retain the counter delta but do not publish ratios above 100%.
        "rtp_freeze_ratio": freezes / elapsed
        if freezes is not None and elapsed > 0 and freezes <= elapsed
        else None,
        "rtp_freeze_count": counter_delta(first, last, "freezeCount"),
        "audio_concealment_ratio": concealed / audio_samples
        if concealed is not None and audio_samples and audio_samples > 0
        else None,
        "nack_count": counter_delta(first, last, "nackCount"),
        "pli_count": counter_delta(first, last, "pliCount"),
        "quality_limitation_reasons": ",".join(
            sorted(
                {
                    row["qualityLimitationReason"]
                    for row in samples
                    if "qualityLimitationReason" in row
                }
            )
        ),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run", type=Path)
    args = parser.parse_args()
    root = args.run.resolve()
    manifest = json.loads((root / "manifest.json").read_text())
    resources = [
        json.loads(line)
        for line in (root / "process-resources.jsonl").read_text().splitlines()
    ]
    phases = [
        json.loads(line) for line in (root / "phases.jsonl").read_text().splitlines()
    ]
    memory_stop = any(row["phase"] == "memory-pressure-stop" for row in phases)
    local_events = []
    if (root / "browser/events.jsonl").exists():
        local_events = [
            json.loads(line)
            for line in (root / "browser/events.jsonl").read_text().splitlines()
        ]
    generator_invalid = any(row["phase"] == "invalid-generator" for row in local_events)
    metric_samples = []
    if (root / "metrics-index.jsonl").exists():
        index = [
            json.loads(line)
            for line in (root / "metrics-index.jsonl").read_text().splitlines()
        ]
    else:
        index = []
        for filename in sorted(root.glob("sfu-metrics-*.prom")):
            tick = int(filename.stem.split("-")[-1])
            if tick < len(resources):
                index.append({**resources[tick], "file": filename.name})
    previous_metric = None
    for entry in index:
        values = dict.fromkeys(["cpu", "incoming", "outgoing", "participants"])
        for line in (root / entry["file"]).read_text().splitlines():
            if line.startswith("process_cpu_seconds_total "):
                values["cpu"] = float(line.split()[-1])
            if line.startswith("livekit_packet_bytes{"):
                for direction in ["incoming", "outgoing"]:
                    if f'direction="{direction}"' in line:
                        values[direction] = (values[direction] or 0.0) + float(
                            line.split()[-1]
                        )
            if line.startswith("livekit_participant_total{"):
                values["participants"] = (values["participants"] or 0.0) + float(
                    line.split()[-1]
                )
        current = {
            "monotonic": entry["monotonic"],
            "utc": entry["utc"],
            "phase": entry["phase"],
            **values,
        }
        if previous_metric and current["phase"] == previous_metric["phase"]:
            seconds = current["monotonic"] - previous_metric["monotonic"]
            if seconds > 0:

                def delta(
                    field,
                    scale=1,
                    current=current,
                    previous=previous_metric,
                    seconds=seconds,
                ):
                    new, old = current[field], previous[field]
                    return (
                        (new - old) * scale / seconds
                        if new is not None and old is not None and new >= old
                        else None
                    )

                metric_samples.append(
                    {
                        "phase": current["phase"],
                        "start_utc": previous_metric["utc"],
                        "utc": entry["utc"],
                        "participants": current["participants"],
                        "cpu_cores": delta("cpu"),
                        "incoming_mbps": delta("incoming", 8e-6),
                        "outgoing_mbps": delta("outgoing", 8e-6),
                    }
                )
        previous_metric = current
    rows = []
    for result in manifest.get("results", []):
        phase = result["case"]
        samples = [row for row in resources if row["phase"] == phase]
        sfumem = [
            sum(proc["rss_kib"] for proc in row["processes"].get("sfu", [])) / 1024
            for row in samples
        ]
        role = "browser-fixture" if phase == "hybrid-load" else phase
        clientmem = [
            sum(proc["rss_kib"] for proc in row["processes"].get(role, [])) / 1024
            for row in samples
            if row["processes"].get(role)
        ]
        # ps %CPU is a smoothed OS reading, not an instantaneous counter delta.
        sfucpu = [
            sum(proc["cpu_percent_ps"] for proc in row["processes"].get("sfu", []))
            / 100
            for row in samples
        ]
        text = (root / result["log"]).read_text(errors="replace") if result.get("log") else result.get("error", "")
        server = [sample for sample in metric_samples if sample["phase"] == phase]

        def server_peak(field, server=server):
            return max(
                (item[field] for item in server if item[field] is not None),
                default=None,
            )

        invalid = (
            result.get("invalid_reason")
            or (
                "host_memory_pressure"
                if memory_stop and phase in {"browser-calibration", "hybrid-load"}
                else None
            )
            or (
                "generator_send_rate_below_target"
                if generator_invalid and phase == "hybrid-load"
                else None
            )
        )
        rows.append(
            {
                "case": phase,
                "status": "invalid_environment"
                if invalid
                else "pass"
                if result["exit_code"] == 0
                else "fail",
                "invalid_reason": invalid,
                "sample_count": len(samples),
                "sfu_rss_peak_mib": max(sfumem, default=None),
                "sfu_cpu_cores_ps_peak": max(sfucpu, default=None),
                "sfu_cpu_cores_delta_peak": server_peak("cpu_cores"),
                "sfu_incoming_mbps_peak": server_peak("incoming_mbps"),
                "sfu_outgoing_mbps_peak": server_peak("outgoing_mbps"),
                "sfu_participants_peak": server_peak("participants"),
                "test_process_rss_peak_mib": max(clientmem, default=None),
                "steady_audio_packets": next(
                    iter(re.findall(r"steady_audio_packets=(\d+)", text)), None
                ),
                "steady_video_packets": next(
                    iter(re.findall(r"steady_video_packets=(\d+)", text)), None
                ),
                "cleanup_duration": next(
                    iter(re.findall(r"cleanup_duration=([^\s]+)", text)), None
                ),
            }
        )
    browser = []
    track_rows = []
    for filename in sorted((root / "browser").glob("*p-*.json")):
        if not re.fullmatch(r"(?:360|720|1080)p-[a-z0-9]+\.json", filename.name):
            continue
        data = json.loads(filename.read_text())
        if not data.get("samples"):
            continue
        metrics = {
            "encode_fps": [],
            "decode_fps": [],
            "send_mbps": [],
            "receive_mbps": [],
        }
        previous = {}
        codecs = set()
        dimensions = set()
        sent_frames = {}
        sent_pixels = {}
        track_samples = {}
        for sample in data["samples"]:
            for item in sample["reports"]:
                if item["type"] == "outbound-rtp" and item.get("kind") == "video":
                    key = (item["peerIndex"], item["id"])
                    sent_frames[key] = max(
                        sent_frames.get(key, 0), item.get("framesEncoded", 0)
                    )
                    if item.get("framesEncoded", 0) > 0:
                        sent_pixels[key] = max(
                            sent_pixels.get(key, 0),
                            item.get("frameWidth", 0) * item.get("frameHeight", 0),
                        )
                if item["type"] in {"inbound-rtp", "outbound-rtp"}:
                    track_samples.setdefault(
                        (item["peerIndex"], item["id"]), []
                    ).append(item)
        active_sent = [
            key
            for key in sent_frames
            if len(track_samples[key]) > 1
            and (
                counter_delta(
                    track_samples[key][0], track_samples[key][-1], "framesEncoded"
                )
                or 0
            )
            > 0
        ]
        primary = (
            max(
                active_sent, key=lambda key: (sent_pixels.get(key, 0), sent_frames[key])
            )
            if active_sent
            else None
        )
        current_tracks = [
            track_summary(values, data["quality"], data["user"])
            for values in track_samples.values()
        ]
        track_rows.extend(current_tracks)
        primary_send = next(
            (
                row
                for row in current_tracks
                if (row["peer_index"], row["id"]) == primary
            ),
            {},
        )
        for sample in data["samples"]:
            reports = sample["reports"]
            bandwidth = {"send_mbps": [], "receive_mbps": []}
            for report in reports:
                if report["type"] == "codec" and str(
                    report.get("mimeType", "")
                ).startswith("video/"):
                    codecs.add(report["mimeType"])
                if report.get("kind") != "video" or report["type"] not in {
                    "inbound-rtp",
                    "outbound-rtp",
                }:
                    continue
                if report.get("frameWidth") and report.get("frameHeight"):
                    dimensions.add(f"{report['frameWidth']}x{report['frameHeight']}")
                key = (report["peerIndex"], report["id"])
                old = previous.get(key)
                previous[key] = report
                if not old:
                    continue
                seconds = (report["timestamp"] - old["timestamp"]) / 1000
                if seconds <= 0:
                    continue
                for field, name, scale in [
                    ("framesEncoded", "encode_fps", 1),
                    ("framesDecoded", "decode_fps", 1),
                    ("bytesSent", "send_mbps", 8e-6),
                    ("bytesReceived", "receive_mbps", 8e-6),
                ]:
                    if field in report and field in old and report[field] >= old[field]:
                        value = (report[field] - old[field]) / seconds * scale
                        if name in bandwidth:
                            bandwidth[name].append(value)
                        elif name != "encode_fps" or key == primary:
                            metrics[name].append(value)
            for name, values in bandwidth.items():
                if values:
                    metrics[name].append(sum(values))
        presented_fps = []
        presented_p5 = []
        presented_all_rates = []
        presented_gaps = []
        freezes = []
        presented = data.get("presented", [])
        if isinstance(presented, str):
            presented = json.loads(presented)
        for track in presented:
            summary = presentation_summary(track)
            rates = summary["rates"]
            presented_all_rates.extend(rates)
            if rates:
                presented_p5.append(percentile(rates, .05))
            if summary["longest_gap_ms"] is not None:
                presented_gaps.append(summary["longest_gap_ms"])
            if summary["fps"] is not None:
                presented_fps.append(summary["fps"])
                freezes.append(summary["freeze_ratio"])
        interval_start = data["samples"][0]["utc"]
        interval_end = data["samples"][-1]["utc"]
        interval_resources = [
            row
            for row in resources
            if datetime.fromisoformat(interval_start)
            <= datetime.fromisoformat(row["utc"])
            <= datetime.fromisoformat(interval_end)
        ]
        interval_server = [
            row
            for row in metric_samples
            if datetime.fromisoformat(interval_start)
            <= datetime.fromisoformat(row["start_utc"])
            and datetime.fromisoformat(row["utc"])
            <= datetime.fromisoformat(interval_end)
        ]
        steady_resources = {}
        for role in ["sfu", "browser-fixture", "postgres"]:
            memory = [
                sum(proc["rss_kib"] for proc in row["processes"].get(role, [])) / 1024
                for row in interval_resources
                if row["processes"].get(role)
            ]
            steady_resources[f"steady_{role}_rss_sum_peak_mib"] = max(
                memory, default=None
            )
            steady_resources[f"steady_{role}_rss_sum_p95_mib"] = percentile(
                memory, 0.95
            )
            steady_resources[f"steady_{role}_rss_sum_mean_mib"] = (
                statistics.mean(memory) if memory else None
            )
            if role != "sfu":
                cpu = process_cpu_samples(interval_resources, role)
                steady_resources[f"steady_{role}_cpu_cores_p95"] = percentile(cpu, 0.95)
                steady_resources[f"steady_{role}_cpu_cores_mean"] = (
                    statistics.mean(cpu) if cpu else None
                )
        for field in ["cpu_cores", "incoming_mbps", "outgoing_mbps"]:
            values = [row[field] for row in interval_server if row[field] is not None]
            steady_resources[f"steady_sfu_{field}_p95"] = percentile(values, 0.95)
            steady_resources[f"steady_sfu_{field}_mean"] = (
                statistics.mean(values) if values else None
            )
            steady_resources[f"steady_sfu_{field}_peak"] = max(values, default=None)
            steady_resources[f"steady_sfu_{field}_min"] = min(values, default=None)
        resource_gaps = [
            b["monotonic"] - a["monotonic"] for a, b in pairwise(interval_resources)
        ]
        steady_resources.update(
            resource_sample_count=len(interval_resources),
            resource_max_sample_gap_seconds=max(resource_gaps, default=None),
            resource_time_coverage_ratio=sum(
                min(1.0, max(0.0, gap)) for gap in resource_gaps
            )
            / sum(resource_gaps)
            if resource_gaps and sum(resource_gaps) > 0
            else None,
            sfu_metric_interval_count=len(interval_server),
        )
        browser_rss = [
            sum(
                proc["rss_kib"]
                for name, procs in row["processes"].items()
                if re.fullmatch(r"browser-\d+", name)
                for proc in procs
            )
            / 1024
            for row in interval_resources
        ]
        browser_cpu = process_cpu_samples(interval_resources, r"browser-\d+")
        captures = {
            f"{track['width']}x{track['height']}"
            for track in data["samples"][-1]["tracks"]
            if track.get("kind") == "video"
            and track.get("width")
            and track.get("height")
        }
        remote_video = [
            row
            for row in current_tracks
            if row["direction"] == "inbound-rtp" and row["kind"] == "video"
        ]
        remote_audio = [
            row
            for row in current_tracks
            if row["direction"] == "inbound-rtp" and row["kind"] == "audio"
        ]

        def track_extreme(tracks, field, function):
            return function(
                (row[field] for row in tracks if row[field] is not None), default=None
            )

        times = [sample["monotonicMs"] / 1000 for sample in data["samples"]]
        gaps = [b - a for a, b in pairwise(times)]
        duration = times[-1] - times[0]
        # One-second sampler: sparse gaps contribute at most one second of
        # coverage. Duplicate/burst samples cannot compensate for missing time.
        coverage = (
            sum(min(1.0, max(0.0, gap)) for gap in gaps) / duration
            if duration > 0
            else None
        )
        rtt = [
            row["currentRoundTripTime"] * 1000
            for sample in data["samples"]
            for row in sample["reports"]
            if row["type"] == "candidate-pair"
            and row.get("nominated")
            and "currentRoundTripTime" in row
        ]
        browser.append(
            {
                "quality": data["quality"],
                "user": data["user"],
                "members": data.get("members", 2),
                "codec": ",".join(sorted(codecs)),
                "capture_dimensions": ",".join(sorted(captures)),
                "observed_dimensions": ",".join(sorted(dimensions)),
                **{
                    name + "_p50": statistics.median(values) if values else None
                    for name, values in metrics.items()
                },
                **{
                    name+"_"+stat: function(values) if values else None
                    for name, values in metrics.items()
                    for stat, function in [("mean", statistics.mean), ("peak", max), ("min", min), ("p95", lambda values: percentile(values, .95))]
                },
                "presented_fps_sample_mean": statistics.mean(presented_all_rates) if presented_all_rates else None,
                "presented_fps_sample_p95": percentile(presented_all_rates, .95),
                "presented_fps_sample_peak": max(presented_all_rates, default=None),
                "presented_fps_sample_min": min(presented_all_rates, default=None),
                "encode_fps_p5": percentile(metrics["encode_fps"], 0.05),
                "decode_fps_p5": percentile(metrics["decode_fps"], 0.05),
                "presented_fps_min": min(presented_fps, default=None),
                "worst_track_presented_fps_p5": min(presented_p5, default=None),
                "presented_longest_gap_ms": max(presented_gaps,default=None),
                "max_observed_freeze_ratio": max(freezes, default=None),
                "all_browsers_rss_sum_peak_mib": max(browser_rss)
                if browser_rss and any(browser_rss)
                else None,
                "all_browsers_rss_sum_mean_mib": statistics.mean(browser_rss) if browser_rss and any(browser_rss) else None,
                "all_browsers_rss_sum_min_mib": min(browser_rss) if browser_rss and any(browser_rss) else None,
                "all_browsers_cpu_cores_peak": max(browser_cpu, default=None),
                "all_browsers_cpu_cores_min": min(browser_cpu, default=None),
                "all_browsers_cpu_cores_p95": percentile(browser_cpu, 0.95),
                "all_browsers_cpu_cores_mean": statistics.mean(browser_cpu)
                if browser_cpu
                else None,
                "all_browsers_rss_sum_p95_mib": percentile(browser_rss, 0.95)
                if any(browser_rss)
                else None,
                "sample_count": len(times),
                "observed_seconds": duration,
                "sample_time_coverage_ratio": coverage,
                "max_sample_gap_seconds": max(gaps, default=None),
                "remote_video_tracks": len(remote_video),
                "remote_audio_tracks": len(remote_audio),
                "worst_track_decode_fps_p5": track_extreme(remote_video, "fps_p5", min),
                "worst_track_decode_fps_10s": track_extreme(
                    remote_video, "fps_worst_10s", min
                ),
                "remote_target_dimensions_min_ratio": track_extreme(
                    remote_video, "target_dimensions_time_ratio", min
                ),
                "remote_rtp_freeze_max_ratio": track_extreme(
                    remote_video, "rtp_freeze_ratio", max
                ),
                "video_packet_loss_max_ratio": track_extreme(
                    remote_video, "packet_loss_ratio", max
                ),
                "audio_packet_loss_max_ratio": track_extreme(
                    remote_audio, "packet_loss_ratio", max
                ),
                "audio_concealment_max_ratio": track_extreme(
                    remote_audio, "audio_concealment_ratio", max
                ),
                "video_jitter_ms_p95_max": track_extreme(
                    remote_video, "jitter_ms_p95", max
                ),
                "audio_jitter_ms_p95_max": track_extreme(
                    remote_audio, "jitter_ms_p95", max
                ),
                "candidate_rtt_ms_p95": percentile(rtt, 0.95),
                **steady_resources,
            }
        )
        browser[-1].update(
            dut_video_frames_encoded_delta=encoded_frame_delta(track_samples),
            send_dimensions=primary_send.get("dimensions"),
            send_target_dimensions_ratio=primary_send.get(
                "target_dimensions_time_ratio"
            ),
            send_quality_limitation_reasons=primary_send.get(
                "quality_limitation_reasons"
            ),
        )
    for row in rows:
        stalled = (
            manifest.get("hybrid")
            and row["case"] == "hybrid-load"
            and any(
                client.get("dut_video_frames_encoded_delta") == 0 for client in browser
            )
        )
        row["workload_validation"] = (
            "dut_video_send_stalled" if stalled else "not_rejected"
        )
        if stalled and row["status"] == "pass":
            row["status"] = "fail"
    if rows:
        with (root / "summary.csv").open("w") as stream:
            writer = csv.DictWriter(stream, fieldnames=rows[0].keys())
            writer.writeheader()
            writer.writerows(rows)
    if browser:
        with (root / "browser-summary.csv").open("w") as stream:
            writer = csv.DictWriter(stream, fieldnames=browser[0].keys())
            writer.writeheader()
            writer.writerows(browser)
    if track_rows:
        with (root / "track-summary.csv").open("w") as stream:
            writer = csv.DictWriter(stream, fieldnames=track_rows[0].keys())
            writer.writeheader()
            writer.writerows(track_rows)

    generator = None
    if (root / "browser/generator-summary.json").exists():
        generator = json.loads((root / "browser/generator-summary.json").read_text())

    heading = (
        "# 本地 RTC 混合媒体测试结果"
        if manifest.get("hybrid")
        else "# 本地 RTC P0 测试结果"
    )
    report = [
        heading,
        "",
        f"运行：`{manifest['run_id']}`；代码：`{manifest['git_sha'][:8]}`。",
        "",
        "SFU、数据库、业务 worker 与媒体机器人共用本机。资源峰值覆盖对应测试的初始化、入会、持续媒体及清理；测试进程包含业务与发生器。SFU CPU 使用累计时间差分，约 5 秒采样，不能解释为瞬时峰值。",
        "",
        "| 测试 | 结果 | SFU RSS 峰值 MiB | SFU CPU 核数采样峰值 | 测试进程 RSS 峰值 MiB | 稳态音频包 | 稳态视频包 | 清理 |",
        "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for row in rows:
        report.append(
            f"| {row['case']} | {row['status']} | {fmt(row['sfu_rss_peak_mib'])} | {fmt(row['sfu_cpu_cores_delta_peak'])} | {fmt(row['test_process_rss_peak_mib'])} | {row['steady_audio_packets'] or '—'} | {row['steady_video_packets'] or '—'} | {row['cleanup_duration'] or '—'} |"
        )
    report += [
        "",
        "| 测试 | SFU 入／出 Mbps 采样峰值 | 在线人数采样峰值 |",
        "| --- | --- | --- |",
    ]
    for row in rows:
        report.append(
            f"| {row['case']} | {fmt(row['sfu_incoming_mbps_peak'])} / {fmt(row['sfu_outgoing_mbps_peak'])} | {fmt(row['sfu_participants_peak'])} |"
        )
    window_note = (
        "混合测试按预热后的实际采样窗口统计；SFU 稳态速率仅保留完整落入窗口的差分区间。"
        if manifest.get("hybrid")
        else "双端校准包含质量切换过渡，不是正式稳态分位数。"
    )
    report += [
        "",
        "浏览器使用合成动态视频源和无头 Chromium；编码 fps 取有编码帧的最高分辨率发送层，接收 fps 按各远端 RTP 流计算，不把编码层帧率相加。"
        + window_note
        + "带宽为视频 RTP 各流之和，不包括音频和整机协议流量。原始文件保留各层及未活动层，CSV 另给所有浏览器 RSS 相加值（共享页可能重复）。",
        "",
        "| 目标 | 端 | 采集尺寸 | RTP 实际尺寸（含各层） | 编码 fps p50 | 解码 fps p50／p5 | 最低呈现均值 fps | 视频发送／接收 Mbps p50 |",
        "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for row in browser:
        report.append(
            f"| {row['quality']} | {row['user']} | {row['capture_dimensions']} | {row['observed_dimensions']} | {fmt(row['encode_fps_p50'])} | {fmt(row['decode_fps_p50'])} / {fmt(row['decode_fps_p5'])} | {fmt(row['presented_fps_min'])} | {fmt(row['send_mbps_p50'])} / {fmt(row['receive_mbps_p50'])} |"
        )
    report += [
        "",
        "| 目标 | 端侧采样窗口 | 所有测试浏览器 CPU 核数峰值 | 所有测试浏览器 RSS 相加峰值 MiB |",
        "| --- | --- | --- | --- |",
    ]
    for row in browser:
        report.append(
            f"| {row['quality']} | {row['user']} | {fmt(row['all_browsers_cpu_cores_peak'])} | {fmt(row['all_browsers_rss_sum_peak_mib'])} |"
        )
    report += [
        "",
        "| 目标 | 远端视频／音频轨道 | 最差轨道解码 p5／连续 10 秒 fps | 远端目标尺寸最低占比 | RTP 冻结最高占比 | RTC 时间覆盖／最大间隔秒 |",
        "| --- | --- | --- | --- | --- | --- |",
    ]
    for row in browser:
        report.append(
            f"| {row['quality']} | {row['remote_video_tracks']} / {row['remote_audio_tracks']} | {fmt(row['worst_track_decode_fps_p5'])} / {fmt(row['worst_track_decode_fps_10s'])} | {fmt(row['remote_target_dimensions_min_ratio'])} | {fmt(row['remote_rtp_freeze_max_ratio'])} | {fmt(row['sample_time_coverage_ratio'])} / {fmt(row['max_sample_gap_seconds'])} |"
        )
    report += [
        "",
        "逐轨结果见 track-summary.csv。RTP 冻结、丢包与音频掩蔽使用窗口内累计量差分，比例使用 0–1；冻结尚未结束或轨道消失时计数可能不完整，需结合原始事件。脚本 pass 仅表示本地媒体断言和清理通过，不代表所有画质门槛通过。",
        "",
    ]
    if generator:
        bots = generator["bots"]
        report += [
            "",
            f"发生器：{len(bots)} 个机器人，采样窗口 {generator['elapsed']:.2f} 秒；最慢一路发送 {min(row['sent_fps'] for row in bots):.2f} fps，视频发送合计 {sum(row['sent_mbps'] for row in bots):.2f} Mbps，写错误合计 {sum(row['write_errors'] for row in bots)}。",
            "",
        ]
    if any(row.get("workload_validation") == "dut_video_send_stalled" for row in rows):
        report += [
            "",
            "工作量校验失败：DUT 视频在采样窗口内没有新增编码帧；接收侧资源和流畅度不能作为完整发送／接收负载的通过证据。原始脚本退出码保留，汇总按失败列出。",
            "",
        ]
    report += ["", "限制：", ""] + [f"- {item}" for item in manifest["limitations"]]
    if memory_stop:
        report += [
            "- 本轮浏览器扩容触发宿主机内存压力，编排器停止并清理；该轮为环境无效，不能用于产品容量结论。"
        ]
    report += [
        "",
        "本轮校准不能证明 360p／720p／1080p 的百人真实画质、终端功耗或生产部署容量。正式矩阵与长稳需按方案另行执行；失败与未执行阶段保留在 manifest 和日志中。",
        "",
    ]
    markdown = "\n".join(report)
    (root / "report.md").write_text(markdown)
    (root / "report.html").write_text(report_html(markdown, "RTC 本地测试报告"))
    print(root / "report.md")
    print(json.dumps({"cases": rows, "browser": browser}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
