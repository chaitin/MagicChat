import io
import json
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from rtc_sfu_diagnostics import capture_admission, online_participants


class SFUDiagnostics(unittest.TestCase):
    def test_online_gauge_does_not_count_join_events(self):
        self.assertEqual(online_participants(b'livekit_participant_total{node="a"} 70\nlivekit_participant_total{node="b"} 5\nlivekit_participant_join_total 900\n'), 75)
        self.assertIsNone(online_participants(b"livekit_participant_join_total 900\n"))

    def test_cpu_precedes_forced_gc_and_capture_state_is_persisted(self):
        calls = []

        class Opener:
            def open(self, url, timeout):
                calls.append(url)
                return io.BytesIO(b"livekit_participant_total 75\n" if url.endswith("/metrics") else b"profile")

        with tempfile.TemporaryDirectory() as temporary, patch("rtc_sfu_diagnostics.urllib.request.build_opener", return_value=Opener()):
            root = Path(temporary)
            capture_admission(root, 70, threading.Event(), 10, lambda *args, **kwargs: None)
            state = json.loads((root / "sfu-admission-diagnostics.json").read_text())
            self.assertEqual(state["status"], "captured")
            self.assertEqual(state["trigger_online"], 75)
            self.assertTrue(calls[1].endswith("/profile?seconds=15"))
            self.assertTrue(calls[2].endswith("/heap?gc=1"))
            self.assertEqual(len(state["captures"]), 3)
            for capture in state["captures"]:
                self.assertEqual((root / capture["file"]).read_bytes(), b"profile")

    def test_cancellation_during_cpu_does_not_force_gc_in_cleanup(self):
        stopped = threading.Event()
        calls = []

        class Opener:
            def open(self, url, timeout):
                calls.append(url)
                if "/profile?" in url:
                    stopped.set()
                return io.BytesIO(b"livekit_participant_total 75\n" if url.endswith("/metrics") else b"profile")

        with tempfile.TemporaryDirectory() as temporary, patch("rtc_sfu_diagnostics.urllib.request.build_opener", return_value=Opener()):
            root = Path(temporary)
            capture_admission(root, 70, stopped, 10, lambda *args, **kwargs: None)
            state = json.loads((root / "sfu-admission-diagnostics.json").read_text())
            self.assertEqual(state["status"], "cancelled_after_cpu")
            self.assertEqual(len(calls), 2)

    def test_generator_profiles_use_fixture_routes_and_separate_artifacts(self):
        calls = []

        class Opener:
            def open(self, url, timeout):
                calls.append(url)
                return io.BytesIO(b"livekit_participant_total 75\n" if url.endswith("/metrics") else b"profile")

        with tempfile.TemporaryDirectory() as temporary, patch("rtc_sfu_diagnostics.urllib.request.build_opener", return_value=Opener()):
            root = Path(temporary)
            capture_admission(root, 70, threading.Event(), 10, lambda *args, **kwargs: None, role="generator")
            state = json.loads((root / "generator-admission-diagnostics.json").read_text())
            self.assertEqual(state["status"], "captured")
            self.assertEqual(state["role"], "generator")
            self.assertEqual(calls[1:], ["http://127.0.0.1:17490/__rtc-test/cpu-profile?seconds=15", "http://127.0.0.1:17490/__rtc-test/heap?gc=1", "http://127.0.0.1:17490/__rtc-test/goroutine"])
            self.assertEqual(len(list(root.glob("generator-admission-*.pprof"))), 3)
            self.assertEqual(list(root.glob("sfu-admission-*")), [])

    def test_request_failure_is_recorded_without_an_empty_profile(self):
        class Opener:
            def open(self, url, timeout):
                if url.endswith("/metrics"):
                    return io.BytesIO(b"livekit_participant_total 75\n")
                raise TimeoutError("profile request timed out")

        with tempfile.TemporaryDirectory() as temporary, patch("rtc_sfu_diagnostics.urllib.request.build_opener", return_value=Opener()):
            root = Path(temporary)
            capture_admission(root, 70, threading.Event(), 10, lambda *args, **kwargs: None)
            state = json.loads((root / "sfu-admission-diagnostics.json").read_text())
            self.assertEqual(state["status"], "error")
            self.assertIn("TimeoutError", state["error"])
            self.assertEqual(list(root.glob("*.pprof")), [])
