import importlib.util
import json
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
spec = importlib.util.spec_from_file_location("simulation_report", Path(__file__).with_name("rtc-simulation-report.py"))
report = importlib.util.module_from_spec(spec)
spec.loader.exec_module(report)


class SimulationReport(unittest.TestCase):
    def test_user_pause_keeps_an_interrupted_result_and_explicit_vm_spec(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "manifest.json").write_text(json.dumps({"simulation": True, "browser_members": 100, "quality": "720p", "netem": {"delay_ms": 0, "loss_percent": 0}, "limits": {role: {"cpus": 2, "memory_mib": 1024} for role in ["sfu", "generator", "db"]}, "completed": True, "results": [{"exit_code": 143}], "docker_vm": {"NCPU": 10, "MemTotal": 6*1024**3}, "headed": True, "warmup_seconds": 120}))
            (root / "user-interruption.json").write_text(json.dumps({"reason": "user_requested_pause"}))
            row, _ = report.load_run(root)
            self.assertEqual(row["status"], "interrupted")
            self.assertEqual(row["docker_vm_memory_mib"], 6144)
            self.assertEqual(row["docker_vm_cpu_count"], 10)
            self.assertIsNone(row["observed_media_seconds"])
            self.assertEqual(row["video_screening"], "unsupported")

    def test_robot_cpu_window_requires_same_process_and_counts_no_missing_as_zero(self):
        before = {"utc": "2026-12-07T00:00:10+00:00", "process_id": 14, "business_process_id": 1, "process_cpu_seconds": 10, "business_process_cpu_seconds": 5}
        after = {"utc": "2026-12-07T00:00:20+00:00", "process_id": 14, "business_process_id": 1, "process_cpu_seconds": 30, "business_process_cpu_seconds": 6}
        result = report.robot_process_window(before, after)
        self.assertEqual(result["robot_process_cpu_mean_cores"], 2)
        self.assertEqual(result["business_process_cpu_mean_cores"], .1)
        after["process_id"] = 15
        self.assertIsNone(report.robot_process_window(before, after)["robot_process_cpu_mean_cores"])
        after["business_process_cpu_seconds"] = 4
        self.assertIsNone(report.robot_process_window(before, after)["business_process_cpu_mean_cores"])
        self.assertTrue(all(value is None for value in report.robot_process_window({}, {}).values()))

    def test_allocation_stage_uses_participant_progress_and_counter_deltas(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            rows = []
            for second, online, allocated, gc, cpu in [(5, 24, 0, 0, 0), (10, 26, 1024**3, 10, 5), (20, 77, 3*1024**3, 14, 25), (30, 100, 99*1024**3, 100, 100)]:
                name = f"metrics-{second}.prom"
                (root/name).write_text(f"livekit_participant_total {online}\ngo_memstats_alloc_bytes_total {allocated}\ngo_gc_duration_seconds_count {gc}\nprocess_cpu_seconds_total {cpu}\n")
                rows.append({"utc": f"2026-12-07T00:00:{second:02d}+00:00", "file": name})
            (root/"metrics-index.jsonl").write_text("\n".join(json.dumps(row) for row in rows))
            self.assertEqual(report.allocation_stage(root), {"start_online": 26, "end_online": 77, "seconds": 10, "allocated_gib": 2, "gc_cycles": 4, "cpu_mean_cores": 2})
            (root/"metrics-20.prom").write_text("livekit_participant_total 77\ngo_memstats_alloc_bytes_total 0\n")
            result = report.allocation_stage(root)
            self.assertIsNone(result["allocated_gib"])
            self.assertIsNone(result["gc_cycles"])
            self.assertTrue(all(value is None for value in report.allocation_stage(root, upper=101).values()))

    def test_host_memory_uses_bounded_deltas_and_retains_missing(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            rows = [{"utc": f"2026-12-07T00:00:{second:02d}+00:00", "vm_stat": f"Compressions: {value}.\nDecompressions: {value//2}.\nSwapins: 5.\n"} for second, value in [(5, 0), (11, 100), (19, 110), (25, 9999)]]
            (root / "host-memory.jsonl").write_text("\n".join(json.dumps(row) for row in rows))
            result = report.host_memory_window(root, datetime.fromisoformat("2026-12-07T00:00:10+00:00"), datetime.fromisoformat("2026-12-07T00:00:20+00:00"))
            self.assertEqual(result["compressions_pages"], 10)
            self.assertEqual(result["decompressions_pages"], 5)
            self.assertEqual(result["swapins_pages"], 0)
            self.assertIsNone(result["swapouts_pages"])
            self.assertTrue(all(value is None for value in report.host_memory_window(root, None, None).values()))

    def test_admission_window_includes_failure_but_excludes_teardown(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            events = [{"phase": phase, "utc": f"2026-12-07T00:00:{second:02d}+00:00"} for second, phase in [(10, "joining-bots"), (20, "failed")]]
            ticks = [{"utc": f"2026-12-07T00:00:{second:02d}+00:00", "containers": [{"Name": "test-sfu", "CPUPerc": "150%", "MemUsage": "512MiB / 1GiB"}]} for second in [5, 10, 15, 20, 25]]
            (root / "container-resources.jsonl").write_text("\n".join(json.dumps(tick) for tick in ticks))
            rows = report.admission_resources(root, events)
            self.assertEqual([row["seconds"] for row in rows], [0, 5, 10])
            self.assertTrue(all(row["memory_mib"] == 512 and row["cpu_cores"] == 1.5 for row in rows))
            self.assertEqual(report.admission_resources(root, []), [])
            self.assertEqual(report.admission_resources(root, events[:1]), [])

    def test_video_screening_does_not_confuse_script_pass_with_quality(self):
        row = {"status": "pass", "worst_track_decode_fps_p5": 6.2, "remote_rtp_freeze_max_ratio": .08, "remote_target_dimensions_min_ratio": 1}
        self.assertTrue(report.video_screening(row).startswith("failed:"))
        row.update(worst_track_decode_fps_p5=27, remote_rtp_freeze_max_ratio=.01)
        self.assertEqual(report.video_screening(row), "pass")
        row["worst_track_decode_fps_p5"] = 26.999
        self.assertTrue(report.video_screening(row).startswith("failed:"))
        self.assertEqual(report.video_screening({}), "unsupported")

    def test_docker_memory_units(self):
        self.assertEqual(report.memory_mib("1.5GiB"), 1536)
        self.assertAlmostEqual(report.memory_mib("100MB"), 95.367431640625)
        with self.assertRaises(ValueError):
            report.memory_mib("N/A")

    def test_window_excludes_setup_and_retains_failed_runs(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "browser").mkdir()
            (root / "manifest.json").write_text(json.dumps({"simulation": True, "browser_members": 9, "quality": "720p", "netem": {"delay_ms": 50, "loss_percent": 1}, "limits": {role: {"cpus": 2} for role in ["sfu", "generator", "db"]}, "completed": True, "results": [{"exit_code": 1}]}))
            samples = [{"utc": f"2026-12-07T00:00:{second:02d}+00:00", "reports": []} for second in [10, 20]]
            (root / "browser/720p-alice.json").write_text(json.dumps({"samples": samples}))
            (root / "browser/bots-before.json").write_text(json.dumps({"udp_read_buffers": {"sockets": 64, "min_bytes": 2097152, "max_bytes": 2097152}}))
            ticks = [{"utc": f"2026-12-07T00:00:{second:02d}+00:00", "containers": [{"Name": "test-sfu", "CPUPerc": f"{cpu}%", "MemUsage": f"{memory}MiB / 1GiB"}]} for second, cpu, memory in [(5, 900, 999), (15, 50, 100), (25, 900, 999)]]
            (root / "container-resources.jsonl").write_text("\n".join(json.dumps(tick) for tick in ticks))
            (root / "sfu-metrics-00000.prom").write_text('livekit_participant_total{node_id="a"} 5\nlivekit_participant_join_total{state="rtc_success"} 999\n')
            (root / "sfu-metrics-00001.prom").write_text('livekit_participant_total{node_id="a"} 8\n')
            cgroups = [{"utc": f"2026-12-07T00:00:{second:02d}+00:00", "role": "sfu", "counters": {"nr_periods": periods, "nr_throttled": throttled, "throttled_usec": throttled_us, "usage_usec": usage}} for second, periods, throttled, throttled_us, usage in [(5, 1, 0, 0, 0), (11, 100, 10, 500000, 1000000), (19, 180, 30, 1500000, 5000000), (25, 250, 90, 9000000, 20000000)]]
            (root / "container-cgroups.jsonl").write_text("\n".join(json.dumps(tick) for tick in cgroups))
            business_index = []
            for second, count, duration in [(11, 10, .10), (19, 26, .18)]:
                filename = f"business-{second}.prom"
                (root / filename).write_text(f'magicchat_rtc_control_duration_seconds_count{{operation="admission_check"}} {count}\nmagicchat_rtc_control_duration_seconds_sum{{operation="admission_check"}} {duration}\n')
                business_index.append({"utc": f"2026-12-07T00:00:{second:02d}+00:00", "file": filename})
            (root / "business-metrics-index.jsonl").write_text("\n".join(json.dumps(item) for item in business_index))
            udp = [{"utc": f"2026-12-07T00:00:{second:02d}+00:00", "role": "generator", "counters": {"RcvbufErrors": errors, "InErrors": errors, "InDatagrams": received}} for second, errors, received in [(5, 0, 0), (11, 100, 1000), (19, 110, 11000), (25, 999, 30000)]]
            (root / "container-udp.jsonl").write_text("\n".join(json.dumps(item) for item in udp))
            row, observations = report.load_run(root)
            self.assertEqual(row["status"], "failed")
            self.assertEqual(row["sfu_cpu_p95_cores"], .5)
            self.assertEqual(row["sfu_memory_peak_mib"], 100)
            self.assertEqual(len(observations), 1)
            self.assertIsNone(row["generator_memory_peak_mib"])
            self.assertIsNone(row["all_browsers_rss_sum_peak_mib"])
            self.assertEqual(row["sfu_throttled_period_ratio"], .25)
            self.assertEqual(row["sfu_throttled_seconds"], 1)
            self.assertEqual(row["sfu_cgroup_cpu_mean_cores"], .5)
            self.assertIsNone(row["generator_throttled_period_ratio"])
            self.assertEqual(row["sfu_sampled_online_peak"], 8)
            self.assertEqual(row["admission_batches_per_second"], 2)
            self.assertAlmostEqual(row["admission_batch_mean_ms"], 5)
            self.assertEqual(row["generator_steady_udp_RcvbufErrors"], 10)
            self.assertEqual(row["generator_steady_udp_InDatagrams"], 10000)
            self.assertIsNone(row["sfu_steady_udp_RcvbufErrors"])
            self.assertEqual(row["observed_media_seconds"], 10)
            self.assertIsNone(row["cleanup_active_leases"])
            self.assertEqual(row["robot_peer_connection"], "dual")
            self.assertEqual(row["sfu_go_memory_limit_mib"], 0)
            self.assertIsNone(row["sfu_runtime_memory_limit_mib"])
            self.assertEqual(row["generator_udp_sockets_before"], 64)
            self.assertEqual(row["generator_udp_rcvbuf_min_bytes"], 2097152)
            self.assertEqual(report.profile_label(row), "off")
            row["profile_browser"] = True
            self.assertEqual(report.profile_label(row), "browser-rendering")
            row["profile_browser"] = False
            automatic = report.configuration(row)
            row["generator_go_maxprocs"] = 4
            self.assertNotEqual(report.configuration(row), automatic)
            baseline = report.configuration(row)
            row.update(robot_peer_connection="single", profile_generator=True)
            self.assertNotEqual(report.configuration(row), baseline)
            self.assertEqual(report.profile_label(row), "generator")
            row["profile_sfu"] = True
            self.assertEqual(report.profile_label(row), "sfu+generator")
            row["diagnose_sfu_at_members"] = 70
            self.assertIn("sfu-admission-70-with-gc", report.profile_label(row))
            original = report.configuration(row)
            row["sfu_patch"] = "test-paged-cache"
            self.assertNotEqual(report.configuration(row), original)
            original = report.configuration(row)
            row["robot_process"] = "separate"
            self.assertNotEqual(report.configuration(row), original)
            original = report.configuration(row)
            row.update(robot_webrtc_mode="ssrc-index", robot_webrtc_patch="test-ssrc-index")
            self.assertNotEqual(report.configuration(row), original)
            self.assertIn("gen-ssrc-index", report.plot_label(row))
            original_label = report.plot_label(row)
            row["generator_go_memory_limit_mib"] = 1792
            self.assertNotEqual(report.plot_label(row), original_label)

    def test_no_steady_samples_do_not_report_zero_resources(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "manifest.json").write_text(json.dumps({"simulation": True, "browser_members": 9, "quality": "720p", "netem": {"delay_ms": 0, "loss_percent": 0}, "limits": {role: {"cpus": 2} for role in ["sfu", "generator", "db"]}}))
            row, observations = report.load_run(root)
            self.assertEqual(row["status"], "failed")
            self.assertEqual(observations, [])
            self.assertIsNone(row["sfu_cpu_p95_cores"])
            self.assertIsNone(row["sfu_sampled_online_peak"])
            self.assertIsNone(row["observed_media_seconds"])
            self.assertIsNone(row["generator_udp_sockets_before"])
            (root / "browser").mkdir()
            (root / "browser/events.jsonl").write_text("\n".join(json.dumps({"phase": phase, "utc": f"2026-12-07T00:00:{second:02d}+00:00"}) for phase, second in [("open", 1), ("joining-bots", 3), ("bots-joined", 13), ("failed", 40)]))
            row, _ = report.load_run(root)
            self.assertEqual(row["robot_join_seconds"], 10)
            self.assertEqual(row["robot_join_timing"], "api_return")
            self.assertIsNone(row["open_to_media_ready_seconds"])
            self.assertIsNone(row["observed_media_seconds"])
            self.assertEqual(row["status"], "failed")
            row["diagnose_generator_at_members"] = 65
            self.assertIn("generator-admission-65-with-gc", report.profile_label(row))


if __name__ == "__main__":
    unittest.main()
