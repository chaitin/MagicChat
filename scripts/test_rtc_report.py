"""Checks for the counter and window calculations used in RTC reports."""

import contextlib
import importlib.util
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "rtc_report", Path(__file__).with_name("rtc-report.py")
)
report = importlib.util.module_from_spec(spec)
spec.loader.exec_module(report)


def video_samples(rates):
    frames = 900  # Pretend warmup has already produced frames and freezes.
    rows = []
    for second in range(len(rates) + 1):
        if second:
            frames += rates[second - 1]
        rows.append(
            {
                "peerIndex": 0,
                "id": "video",
                "kind": "video",
                "type": "inbound-rtp",
                "timestamp": second * 1000,
                "framesDecoded": frames,
                "frameWidth": 640,
                "frameHeight": 360,
                "bytesReceived": 10000 + second * 1000,
                "packetsLost": 10 + second,
                "packetsReceived": 100 + second * 99,
                "totalFreezesDuration": 5 + second * 0.01,
                "freezeCount": 3,
            }
        )
    return rows


class RTCReportCalculations(unittest.TestCase):
    def test_presentation_stays_in_denominator_after_last_frame(self):
        track = {"samples": [{"now": 0, "frames": 0}, {"now": 1000, "frames": 15},
                             {"now": 2000, "frames": 30}, {"now": 3000, "frames": 30},
                             {"now": 4000, "frames": 30}],
                 "observedStartNow": 0, "observedEndNow": 4000,
                 "frozenMs": 2000, "longestGapMs": 2000}
        result = report.presentation_summary(track)
        self.assertEqual(result["fps"], 7.5)
        self.assertEqual(result["rates"], [15, 15, 0, 0])
        self.assertEqual(result["freeze_ratio"], .5)
        self.assertEqual(result["longest_gap_ms"], 2000)

    def test_presentation_without_any_callback_is_zero_over_observed_window(self):
        result = report.presentation_summary({"samples": [], "observedStartNow": 10,
            "observedEndNow": 4010, "frozenMs": 4000, "longestGapMs": 4000})
        self.assertEqual(result["fps"], 0)
        self.assertEqual(result["rates"], [0])
        self.assertEqual(result["freeze_ratio"], 1)

    def test_setup_failure_without_a_process_log_still_generates_report(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "manifest.json").write_text(json.dumps({"run_id": "setup-failure", "git_sha": "12345678", "hybrid": True, "limitations": [], "results": [{"case": "setup", "exit_code": 1, "error": "image unavailable"}]}))
            (root / "process-resources.jsonl").write_text("")
            (root / "phases.jsonl").write_text("")
            with patch.object(sys, "argv", ["rtc-report.py", str(root)]), contextlib.redirect_stdout(io.StringIO()):
                report.main()
            self.assertIn("setup", (root / "report.html").read_text())
            self.assertIn("fail", (root / "summary.csv").read_text())

    def test_sender_validation_does_not_count_old_encoded_frames_as_active(self):
        old = {"type": "outbound-rtp", "kind": "video", "framesEncoded": 300}
        self.assertEqual(report.encoded_frame_delta({"old": [old, dict(old)]}), 0)
        self.assertEqual(
            report.encoded_frame_delta(
                {
                    "old": [old, dict(old)],
                    "active": [old, {**old, "framesEncoded": 600}],
                }
            ),
            300,
        )
        self.assertIsNone(report.encoded_frame_delta({}))
        self.assertIsNone(
            report.encoded_frame_delta({"reset": [old, {**old, "framesEncoded": 1}]})
        )

    def test_cpu_uses_elapsed_cpu_time_in_cores(self):
        resources = [
            {
                "monotonic": 10,
                "processes": {
                    "browser-1": [{"pid": 1, "cpu_time": "0:02.00"}],
                    "sfu": [{"pid": 2, "cpu_time": "0:30.00"}],
                },
            },
            {
                "monotonic": 12,
                "processes": {
                    "browser-1": [{"pid": 1, "cpu_time": "0:03.00"}],
                    "sfu": [{"pid": 2, "cpu_time": "0:50.00"}],
                },
            },
        ]
        self.assertEqual(report.process_cpu_samples(resources, r"browser-\d+"), [0.5])

    def test_slow_interval_is_not_a_ten_second_average(self):
        result = report.track_summary(
            video_samples([30] * 9 + [0] + [30] * 10), "360p", "alice"
        )
        self.assertEqual(result["fps_p5"], 0)
        self.assertEqual(result["fps_worst_10s"], 27)
        self.assertAlmostEqual(result["packet_loss_ratio"], 0.01)
        self.assertAlmostEqual(result["rtp_freeze_ratio"], 0.01)
        self.assertEqual(result["rtp_freeze_count"], 0)

    def test_missing_capabilities_remain_missing(self):
        rows = video_samples([30] * 2)
        for row in rows:
            for key in ["packetsLost", "totalFreezesDuration", "freezeCount"]:
                del row[key]
        result = report.track_summary(rows, "360p", "alice")
        for key in [
            "packet_loss_ratio",
            "rtp_freeze_ratio",
            "rtp_freeze_count",
            "jitter_ms_p95",
            "fps_worst_10s",
        ]:
            self.assertIsNone(result[key], key)

    def test_freeze_booked_from_before_the_window_keeps_raw_delta(self):
        rows = video_samples([30] * 10)
        rows[-1]["totalFreezesDuration"] = rows[0]["totalFreezesDuration"] + 20
        result = report.track_summary(rows, "360p", "alice")
        self.assertEqual(result["rtp_freeze_seconds_delta"], 20)
        self.assertIsNone(result["rtp_freeze_ratio"])

    def test_counter_reset_does_not_create_negative_rates(self):
        self.assertIsNone(report.counter_delta({"n": 10}, {"n": 1}, "n"))
        rows = video_samples([30] * 12)
        rows[6]["framesDecoded"] = 0
        result = report.track_summary(rows, "360p", "alice")
        # No complete 10-second window can bridge the invalid interval.
        self.assertIsNone(result["fps_worst_10s"])

    def test_dimension_ratio_uses_time(self):
        rows = video_samples([30] * 10)
        for row in rows[6:]:
            row["frameWidth"], row["frameHeight"] = 320, 180
        result = report.track_summary(rows, "360p", "alice")
        self.assertEqual(result["target_dimensions_time_ratio"], 0.5)
        self.assertEqual(result["dimensions"], "320x180,640x360")

    def test_zero_frames_are_measured(self):
        result = report.track_summary(video_samples([0] * 10), "360p", "alice")
        self.assertEqual(result["fps_p5"], 0)
        self.assertEqual(result["fps_worst_10s"], 0)


if __name__ == "__main__":
    unittest.main()
