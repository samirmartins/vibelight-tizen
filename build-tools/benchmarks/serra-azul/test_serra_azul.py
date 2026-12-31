"""Host-only tests. No graphics context, audio server or streaming session required."""

import contextlib
import io
import unittest
from unittest.mock import Mock, patch

import numpy as np

import serra_azul as scene


class SceneTests(unittest.TestCase):
    def test_defaults_match_the_ten_lap_run(self):
        args = scene.parse_args([])
        self.assertEqual((args.duration, args.fps), (600, 75))
        self.assertIsNone(args.sink)
        self.assertIsNone(args.interface)
        self.assertIsNone(args.gpu_busy)
        self.assertFalse(args.wait_for_sunshine)

    def test_invalid_settings_fail_before_opening_devices(self):
        for flag, value in [("--duration", "0"), ("--fps", "-1"), ("--fps", "nan")]:
            with self.subTest(flag=flag), contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit):
                    scene.parse_args([flag, value])

    def test_countdown_does_not_add_a_lap_at_the_finish(self):
        self.assertEqual(scene.hud_text(-1, 600), ("READY", "WARMING UP"))
        self.assertEqual(scene.hud_text(0, 600), ("10:00", "LAP   01   /   10"))
        self.assertEqual(scene.hud_text(60, 600), ("09:00", "LAP   02   /   10"))
        self.assertEqual(scene.hud_text(600, 600), ("00:00", "LAP   10   /   10"))
        self.assertEqual(scene.hud_text(60, 65), ("00:05", "LAP   02   /   02"))

    def test_pulse_starts_at_two_and_a_half_seconds_and_repeats(self):
        for cycle in (0, 1, 119):
            start = 2.5 + cycle * 5
            self.assertFalse(scene.flash(start - 1 / 48000))
            self.assertTrue(scene.flash(start))
            self.assertTrue(scene.flash(start + 0.099))
            self.assertFalse(scene.flash(start + 0.100))
        self.assertFalse(scene.flash(-2.5))

    def test_tone_is_40_ms_at_1_khz_in_both_channels(self):
        for start in (120000, 360000):
            samples = np.arange(start - 1920, start + 3840)
            signal = scene.signal_audio(samples)
            self.assertEqual(signal.shape, (5760, 2))
            self.assertLess(np.max(np.abs(signal)), 1)
            for block, expected in zip(np.split(signal, 3), [0, 0.075, 0]):
                spectrum = 2 * np.abs(np.fft.rfft(block, axis=0)) / len(block)
                np.testing.assert_allclose(spectrum[40], expected, atol=0.001)

    def test_markers_follow_estimated_playout_even_with_a_queued_buffer(self):
        # 2.52 s submitted, 40 ms queued at host time 10.0.
        self.assertFalse(scene.flash(scene.playback_time(10.0, (10.0, 2.52, 0.04))))
        self.assertTrue(scene.flash(scene.playback_time(10.03, (10.0, 2.52, 0.04))))
        self.assertFalse(scene.flash(scene.playback_time(10.2, (10.0, 2.52, 0.04))))

    def test_frame_report_counts_intervals_and_keeps_stalls(self):
        report = scene.frame_report([0.0, 0.015, 0.040, 0.080])
        self.assertIn("37.500 fps", report)
        self.assertIn("40.00 ms", report)
        self.assertIn(">25 ms: 1", report)

    def test_unknown_sink_fails_before_pipewire_can_reroute_audio(self):
        with patch("subprocess.check_output", return_value='[{"name":"virtual"}]'):
            with patch.object(
                scene, "display", side_effect=AssertionError("unexpected display")
            ) as display:
                with self.assertRaisesRegex(ValueError, "sink"):
                    scene.run(scene.parse_args(["--sink", "missing"]))
                display.assert_not_called()

    def test_only_an_active_sunshine_recording_starts_the_run(self):
        with patch("subprocess.check_output") as capture:
            capture.return_value = """[
                {"properties": {"application.name": "Other"}, "corked": false},
                {"properties": {"application.name": "Sunshine"}, "corked": true},
                {}]"""
            self.assertFalse(scene.sunshine_active())
            capture.return_value = '[{"properties":{"application.name":"sunshine"},"corked":false}]'
            self.assertTrue(scene.sunshine_active())

    def test_audio_is_deterministic_and_uses_10_ms_pcm_blocks(self):
        first, second = scene.audio_blocks(), scene.audio_blocks()
        for _ in range(4):
            block = next(first)
            self.assertEqual(len(block), 480 * 2 * 2)
            self.assertEqual(block, next(second))
            self.assertGreater(np.std(np.frombuffer(block, dtype="<i2")), 0)

    def test_host_counters_are_deltas_over_elapsed_time(self):
        start = dict(time=10, cpu=20, rss=50, tx=100, errors=1, drops=4, gpu=30)
        end = dict(time=12, cpu=21, rss=60, tx=250100, errors=3, drops=5, gpu=70)
        report = scene.host_report([start, end])
        for value in (
            "50.0/50.0%",
            "50.0/60.0/60.0 MiB",
            "1.00 Mbps",
            "errors 2",
            "drops 1",
            "50.0/70%",
        ):
            self.assertIn(value, report)
        self.assertEqual(scene.host_report([dict(time=5), dict(time=6)]), "")

    def test_transient_capture_gap_does_not_end_a_run(self):
        stop = Mock()
        stop.wait.side_effect = [False] * 5 + [True]
        with patch.object(scene, "sunshine_active", side_effect=[False, False, True, False, False]):
            scene.watch_capture(stop)
        with patch.object(scene, "sunshine_active", return_value=False):
            stop.wait.side_effect = [False] * 3
            with self.assertRaisesRegex(RuntimeError, "Sunshine"):
                scene.watch_capture(stop)

    def test_ten_minute_run_with_virtual_clocks(self):
        args = scene.parse_args([])
        now = 0.0
        positions = []
        flashes = []
        was_lit = False

        def advance(delay):
            nonlocal now
            now += delay
            positions.append((now, now + 0.05, 0.05))

        def draw(elapsed, lit):
            nonlocal was_lit
            if elapsed >= 0 and lit and not was_lit:
                flashes.append(elapsed)
            was_lit = lit

        output = io.StringIO()
        with (
            patch.object(scene.time, "monotonic", lambda: now),
            patch.object(scene.time, "sleep", advance),
            contextlib.redirect_stdout(output),
        ):
            scene.measure(args, draw, None, positions, [])
        self.assertEqual(output.getvalue().count("Lap "), 10)
        self.assertIn("Finished.", output.getvalue())
        np.testing.assert_allclose(flashes, np.arange(2.5, 600, 5), atol=1 / 75 + 1e-5)

    def test_invalid_hud_label_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "shorter"):
            scene.make_hud(scene.parse_args(["--label", "X" * 100]))


if __name__ == "__main__":
    unittest.main()
