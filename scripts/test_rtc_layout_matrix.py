import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location('layout_matrix', Path(__file__).with_name('rtc-matrix-report.py'))
report = importlib.util.module_from_spec(spec)
spec.loader.exec_module(report)


class LayoutMatrixPolicy(unittest.TestCase):
    def apply(self, members=2, matching=100, supply=14.8, missing_layout=False):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            snapshot = folder/'source-snapshot/client/shared'
            snapshot.mkdir(parents=True)
            # Historical report fixtures are self-contained; current hosts consume
            # a versioned package and no longer ship a client/shared source tree.
            capture = chr(10).join('"'+q+'": { width: 640, height: 360, frameRate: 15 }' for q in ['360p','720p'])
            publish = 'maxFramerate: 15, maxFramerate: 15, maxFramerate: 5, width: 320, height: 180, frameRate: 5'
            (snapshot/'rtc-browser-media.ts').write_text(capture)
            (snapshot/'rtc-subscriptions.ts').write_text(publish)
            (folder/'manifest.json').write_text(json.dumps({'target_video_fps':15, 'thumbnail_video_fps':5, 'completed':True, 'results':[{'exit_code':0}]}))
            (folder/'browser').mkdir()
            (folder/'browser/layout-validation.json').write_text(json.dumps({'main':100,'matchingMain':matching,'thumbnail':100 if members>2 else 0,'matchingThumbnail':100 if members>2 else 0}))
            if missing_layout:
                (folder/'browser/layout-validation.json').unlink()
            return report.layout_checks(folder, {'participants':members,'generator_min_submitted_fps':supply}, {'worst_track_decode_fps_p5':False,'remote_rtp_freeze_max_ratio':True}, fps=15)

    def test_two_people_do_not_require_thumbnails(self):
        result=self.apply()
        self.assertTrue(all(result.values()))
        self.assertNotIn('layout_thumbnail_dimensions', result)
        self.assertNotIn('worst_track_decode_fps_p5', result)

    def test_wrong_main_size_still_fails(self):
        self.assertFalse(self.apply(matching=90)['layout_main_dimensions'])

    def test_slow_generator_still_fails(self):
        self.assertFalse(self.apply(supply=14)['generator_supply'])

    def test_large_room_requires_thumbnails(self):
        self.assertTrue(self.apply(members=100)['layout_thumbnail_dimensions'])

    def test_driver_failure_keeps_other_checks_when_layout_evidence_is_missing(self):
        result = self.apply(members=100, missing_layout=True)
        self.assertFalse(result['layout_main_dimensions'])
        self.assertFalse(result['layout_thumbnail_dimensions'])
        self.assertTrue(result['remote_rtp_freeze_max_ratio'])
        self.assertTrue(result['configured_15fps'])


class ConfiguredFrameRate(unittest.TestCase):
    def test_main_and_thumbnail_targets_are_checked_separately(self):
        capture = chr(10).join('"'+quality+'": { width: 640, height: 360, frameRate: 24 }' for quality in ['360p', '720p'])
        publish = 'maxFramerate: 24, maxFramerate: 24, maxFramerate: 5, width: 320, height: 180, frameRate: 5'
        manifest = {'target_video_fps':24, 'thumbnail_video_fps':5}
        self.assertTrue(report.configured_24fps(manifest, capture, publish))
        self.assertFalse(report.configured_24fps(manifest, capture, publish.replace('maxFramerate: 5', 'maxFramerate: 24')))
        self.assertFalse(report.configured_24fps(manifest, capture, publish.replace('height: 180', 'height: 360')))

    def test_15fps_policy_rejects_24fps_and_preserves_thumbnail(self):
        capture = chr(10).join('"'+q+'": { width: 640, height: 360, frameRate: 15 }' for q in ['360p', '720p'])
        publish = 'maxFramerate: 15, maxFramerate: 15, maxFramerate: 5, width: 320, height: 180, frameRate: 5'
        manifest = {'target_video_fps':15, 'thumbnail_video_fps':5}
        self.assertTrue(report.configured_15fps(manifest, capture, publish))
        self.assertFalse(report.configured_24fps(manifest, capture, publish))
        self.assertFalse(report.configured_15fps(manifest, capture, publish.replace('maxFramerate: 5', 'maxFramerate: 15')))
        self.assertFalse(report.configured_15fps(manifest, capture.replace('frameRate: 15', 'frameRate: 24'), publish))

    def test_manifest_alone_cannot_prove_capture_and_encoder_settings(self):
        capture = chr(10).join('"'+quality+'": { width: 640, height: 360, frameRate: 24 }' for quality in ['360p', '720p', '1080p'])
        publish = 'maxFramerate: 24, maxFramerate: 24'
        self.assertTrue(report.configured_24fps({'target_video_fps': 24}, capture, publish))
        self.assertFalse(report.configured_24fps({'target_video_fps': 24}, capture.replace('frameRate: 24', 'frameRate: 15', 1), publish))
        self.assertFalse(report.configured_24fps({'target_video_fps': 24}, capture, publish.replace('24', '15', 1)))
        self.assertFalse(report.configured_24fps({'target_video_fps': 30}, capture, publish))
        self.assertFalse(report.configured_24fps({'target_video_fps': 24}, '', ''))


if __name__ == '__main__':
    unittest.main()
