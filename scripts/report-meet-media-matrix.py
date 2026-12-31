#!/usr/bin/env python3
"""Summarize successful joint media cases without retaining account identifiers."""
import argparse
import importlib.util
import json
from pathlib import Path
import statistics

spec = importlib.util.spec_from_file_location("rtc_report", Path(__file__).with_name("rtc-report.py"))
report = importlib.util.module_from_spec(spec)
spec.loader.exec_module(report)


def mean(values):
    return statistics.mean(values) if values else None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directories", type=Path, nargs="+")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    cases = {}
    for directory in args.directories:
        for result in json.loads((directory / "results.json").read_text()):
            if result["exit_code"]:
                continue
            members, quality, audio = result["participants"], result["quality"], result["audio_only"]
            root = directory / f"{members}p-{quality}"
            data = json.loads((root / f"{quality}-alice.json").read_text())
            samples = data["samples"]
            received, main_fps, thumbnail_fps, gaps = [], [], [], []
            for first, last in zip(samples, samples[1:]):
                seconds = (last["monotonicMs"] - first["monotonicMs"]) / 1000
                before = {row["id"]: row for row in first["reports"] if row["type"] == "inbound-rtp" and row.get("kind") == ("audio" if audio else "video")}
                deltas = [row["bytesReceived"] - before[row["id"]]["bytesReceived"] for row in last["reports"] if row["id"] in before and "bytesReceived" in row and row["bytesReceived"] >= before[row["id"]]["bytesReceived"]]
                if seconds > 0 and deltas:
                    received.append(sum(deltas) * 8 / seconds / 1e6)
            for track in data.get("presented", []):
                dimensions = [(s.get("width"), s.get("height")) for s in track.get("samples", [])]
                if not dimensions:
                    continue
                value = report.presentation_summary(track)
                width, height = dimensions[-1]
                if width == 320 and height == 180:
                    thumbnail_fps.append(value["fps"])
                elif width == {"360p": 640, "720p": 1280}[quality]:
                    main_fps.append(value["fps"])
                if value["longest_gap_ms"] is not None:
                    gaps.append(value["longest_gap_ms"])
            cleanup = json.loads((root / "cleanup-observation.json").read_text())
            generator = json.loads((root / "generator-summary.json").read_text())
            layout = json.loads((root / "layout-validation.json").read_text()) if not audio else None
            validation = json.loads((root / "audio-only-validation.json").read_text()) if audio else None
            cases[(audio, members, quality)] = {
                **result, "samples": len(samples), "sample_window_seconds": (samples[-1]["monotonicMs"] - samples[0]["monotonicMs"]) / 1000,
                "received_rtp_mbps_mean": mean(received), "main_presented_fps_mean": mean([v for v in main_fps if v is not None]),
                "thumbnail_presented_fps_mean": mean([v for v in thumbnail_fps if v is not None]), "longest_presented_gap_ms": max(gaps, default=None),
                "resolution_checks": layout, "audio_checks": validation,
                "generator_minimum_sent_fps": min((row["sent_fps"] for row in generator["bots"]), default=None),
                "generator_write_errors": sum(row["write_errors"] for row in generator["bots"]),
                "cleanup_completed": cleanup["completed"], "cleanup_observed_seconds": cleanup["observed_seconds"],
                "evidence_directory": str(root.resolve()),
            }
    output = {"scope": "single local host; real Chrome decode/presentation through MagicChat and independent MagicMeet; synthetic SDK publishers; RTP bandwidth excludes network overhead; no public network/TURN or physical-device heat claim", "cases": [cases[k] for k in sorted(cases)]}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(output, indent=2, ensure_ascii=False) + "\n")
    print(f"Recorded {len(cases)} successful cases in {args.output}")


if __name__ == "__main__":
    main()
