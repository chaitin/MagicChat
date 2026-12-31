import unittest
from rtc_audio_quality import audio_quality, scheduled_audio_quality


class AudioQuality(unittest.TestCase):
    def samples(self, arriving=True, subscribed=True):
        rows = []
        for second in range(5):
            rows.append({"utc": f"2026-12-09T00:00:0{second}+00:00", "audioSubscriptions": [{"identity": "hidden-speaker", "source": "microphone", "muted": False, "desired": subscribed, "subscribed": subscribed, "speaking": True, "trackIdentifier": "audio-track"}], "reports": [{"type": "inbound-rtp", "kind": "audio", "trackIdentifier": "audio-track", "packetsReceived": second*50 if arriving else 0, "totalAudioEnergy": second*.1 if arriving else 0, "totalSamplesReceived": second*48000, "concealedSamples": second*48}]})
        return rows

    def test_speaking_with_decoded_energy_and_no_missing_packets(self):
        events = [{"utc": "2026-12-09T00:00:00+00:00", "event": "speakers", "speakers": ["hidden-speaker"]}, {"utc": "2026-12-09T00:00:00.250+00:00", "event": "audio-subscribed", "identity": "hidden-speaker"}]
        result = audio_quality(self.samples(), events)
        self.assertEqual(result["audio_speaker_seconds"], 3)
        self.assertEqual(result["audio_speaker_missing_ratio"], 0)
        self.assertEqual(result["audio_speaker_signal_ratio"], 1)
        self.assertEqual(result["audio_active_concealment_ratio"], .001)
        self.assertEqual(result["audio_subscription_lag_max_ms"], 250)

    def test_silent_concealment_is_explicit_and_never_substitutes_missing_fields(self):
        rows = self.samples()
        self.assertIsNone(audio_quality(rows, [])["audio_active_non_silent_concealment_ratio"])
        for second, row in enumerate(rows):
            row["reports"][0]["silentConcealedSamples"] = second*24
        result = audio_quality(rows, [])
        self.assertEqual(result["audio_active_concealment_ratio"], .001)
        self.assertEqual(result["audio_active_non_silent_concealment_ratio"], .0005)

    def test_missing_rtp_or_subscription_cannot_pass(self):
        for arriving, subscribed in [(False, True), (True, False)]:
            self.assertEqual(audio_quality(self.samples(arriving, subscribed), [])["audio_speaker_missing_ratio"], 1)

    def test_missing_observer_or_no_speaking_is_unsupported(self):
        self.assertTrue(all(value is None for value in audio_quality([], []).values()))
        self.assertTrue(all(value is None for value in audio_quality([{"audioSubscriptions": []}], []).values()))
        rows = self.samples()
        for row in rows:
            row["audioSubscriptions"][0]["speaking"] = False
        self.assertIsNone(audio_quality(rows, [])["audio_speaker_missing_ratio"])

    def test_source_clock_separates_vad_tail_without_changing_original_audit(self):
        rows = self.samples()
        for second in range(5,9):
            row = self.samples()[-1]
            row["utc"] = f"2026-12-09T00:00:0{second}+00:00"
            row["reports"][0].update(packetsReceived=second*50,totalSamplesReceived=second*48000,concealedSamples=4*48+(second-4)*48000)
            rows.append(row)
        for row in rows:
            row["reports"][0].update(id="stream-1",ssrc=1,silentConcealedSamples=0)
        scene = {"audio_scene_start_unix_ms":1796774400000,"audio_scene_identities":{"hidden-speaker":1,**{f"p{i}":i for i in range(2,9)}}}
        events = [{"utc":"2026-12-09T00:00:00.200+00:00","event":"speakers","speakers":["hidden-speaker"]}]
        result = scheduled_audio_quality(rows,events,scene)
        self.assertEqual(result["audio_scheduled_speech_seconds"],16)
        self.assertEqual(result["audio_scheduled_concealment_ratio"],.001)
        self.assertEqual(result["audio_vad_tail_seconds"],4)
        self.assertEqual(result["audio_source_discovery_lag_max_ms"],200)
        self.assertGreater(audio_quality(rows,events)["audio_active_concealment_ratio"],.1)

    def test_source_clock_does_not_infer_speech_from_unavailable_metadata(self):
        self.assertTrue(all(v is None for v in scheduled_audio_quality(self.samples(),[],{}).values()))

    def test_source_clock_counts_unsubscribed_speech_even_before_vad_notice(self):
        rows = self.samples(subscribed=False)
        for row in rows:
            row["audioSubscriptions"][0]["speaking"] = False
            row["reports"][0].update(id="stream-1",ssrc=1)
        scene = {"audio_scene_start_unix_ms":1796774400000,"audio_scene_identities":{"hidden-speaker":1,**{f"p{i}":i for i in range(2,9)}}}
        result = scheduled_audio_quality(rows,[],scene)
        self.assertEqual(result["audio_scheduled_missing_ratio"],1)
        self.assertIsNone(result["audio_scheduled_concealment_ratio"])

    def test_source_subscription_latency_preserves_ready_and_unready_episodes(self):
        rows = self.samples()
        scene = {"audio_scene_start_unix_ms":1796774400000,"audio_scene_identities":{"hidden-speaker":1,**{f"p{i}":i for i in range(2,9)}}}
        events = [{"utc":"2026-12-08T23:59:59+00:00","event":"audio-subscribed","identity":"hidden-speaker"},{"utc":"2026-12-09T00:00:00.350+00:00","event":"audio-subscribed","identity":"p2"}]
        result = scheduled_audio_quality(rows,events,scene)
        self.assertEqual(result["audio_source_subscription_lag_max_ms"],350)
        self.assertEqual(result["audio_source_subscription_lag_p95_ms"],0)
        self.assertEqual(result["audio_source_subscription_unready_episodes"],2)


if __name__ == "__main__":
    unittest.main()
