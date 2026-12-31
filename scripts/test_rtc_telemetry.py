import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

from rtc_telemetry import extended_summary, measured_deltas, observed, parse_linux, stats, camera_role_summary
from rtc_html import report_html


class TelemetryTests(unittest.TestCase):
    def test_camera_roles_do_not_mix_24fps_main_and_5fps_thumbnails(self):
        def sample(t, main, thumbnail):
            return {"videoSubscriptions": [
                {"source":"camera", "subscribed":True, "trackIdentifier":"main", "quality":2},
                {"source":"camera", "subscribed":True, "trackIdentifier":"small", "quality":0},
            ], "reports":[{"type":"inbound-rtp", "kind":"video", "peerIndex":0, "id":name,
                          "trackIdentifier":identifier, "timestamp":t, "framesDecoded":frames}
                         for name,identifier,frames in [("a","main",main),("b","small",thumbnail)]]}
        samples=[sample(0,0,0),sample(1000,24,5),sample(2000,48,10)]
        presented=[{"trackIdentifier":name,"samples":[{"now":0,"frames":0},{"now":1000,"frames":fps}]}
                   for name,fps in [("main",24),("small",5)]]
        result=camera_role_summary(samples,presented)
        self.assertEqual(result["client_camera_main_decode_fps_mean"],24)
        self.assertEqual(result["client_camera_thumbnail_decode_fps_mean"],5)
        self.assertEqual(result["client_camera_main_presented_fps_mean"],24)
        self.assertEqual(result["client_camera_thumbnail_presented_fps_peak"],5)
        samples[1]["videoSubscriptions"][0]["quality"]=0
        self.assertNotIn("client_camera_main_presented_fps_mean",camera_role_summary(samples,presented))
        self.assertEqual(camera_role_summary([],[]),{})

    def test_peak_retains_spike_separately_from_mean_and_percentile(self):
        measured = stats([1]*99+[101])
        self.assertEqual(measured["mean"], 2)
        self.assertEqual(measured["p95"], 1)
        self.assertEqual(measured["peak"], 101)
        self.assertEqual(measured["min"], 1)
        self.assertEqual(stats([]), {})

    def test_partial_linux_reads_keep_real_zero_and_skip_absent_files(self):
        value = parse_linux("@/sys/fs/cgroup/memory.current\n4096\n@/sys/fs/cgroup/memory.events\noom 0\noom_kill 0\n@/proc/net/snmp\nUdp: InDatagrams RcvbufErrors\nUdp: 50 0\n@/proc/net/dev\n eth0: 1000 10 0 0 0 0 0 0 2000 20 0 0 0 0 0 0\n lo: 9000 9 0 0 0 0 0 0 9000 9 0 0 0 0 0 0\n")
        self.assertEqual(value["memory_current"], 4096)
        self.assertEqual(value["udp"]["RcvbufErrors"], 0)
        self.assertEqual(value["network"]["eth0"]["tx_bytes"], 2000)
        self.assertNotIn("lo", value["network"])
        self.assertNotIn("pid1", value)
        self.assertEqual(observed({"absent": None, "zero": 0, "old": "unsupported", "nested": {"absent": None, "zero": 0}}), {"zero": 0, "nested": {"zero": 0}})

    def test_counter_reset_and_absence_are_not_bridged(self):
        rows = [{"utc": f"2026-12-09T00:00:{second:02d}+00:00", "values": values} for second, values in [(0, {"n": 100}), (5, {"n": 150}), (10, {}), (15, {"n": 400}), (20, {"n": 1}), (25, {"n": 21})]]
        self.assertEqual(list(measured_deltas(rows, "n")), [(5, 50), (5, 20)])

    def test_window_excludes_setup_and_does_not_invent_optional_metrics(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            rows = [{"utc": f"2026-12-09T00:00:{second:02d}+00:00", "role": "sfu", "data": {"memory_current": memory, "network": {"eth0": {"rx_bytes": received}}}} for second, memory, received in [(0, 999999, 0), (10, 4096, 1000000), (20, 8192, 6000000), (30, 9999999, 99999999)]]
            (root/"container-telemetry.jsonl").write_text("\n".join(json.dumps(row) for row in rows))
            samples = [{"utc": f"2026-12-09T00:00:{second:02d}+00:00", "reports": []} for second in [10, 20]]
            summary = extended_summary(root, samples)
            self.assertEqual(summary["sfu_memory_current_peak"], 8192)
            self.assertEqual(summary["sfu_network_rx_bytes_mbps_p95"], 4)
            self.assertNotIn("sfu_network_tx_bytes_delta", summary)
            self.assertFalse(any(key.startswith("db_") for key in summary))

    def test_html_hides_empty_columns_and_unmeasured_metric_rows(self):
        rendered = report_html("| 指标 | 数值 | 其他 |\n| --- | --- | --- |\n| CPU | 0 | unsupported |\n| GPU | unsupported | unsupported |\n", "测试")
        self.assertIn("<td>0</td>", rendered)
        self.assertNotIn("GPU", rendered)
        self.assertNotIn("其他", rendered)
        self.assertNotIn("unsupported", rendered)


if __name__ == "__main__":
    unittest.main()
