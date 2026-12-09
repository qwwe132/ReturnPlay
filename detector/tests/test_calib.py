"""합성 녹화본(mp4)으로 스캔 → M 표시 보정 → 저장 → 엔진 사용까지 검증한다.
ffmpeg 는 node_modules/ffmpeg-static 의 것을 쓴다 (없으면 건너뜀).
"""
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "detector"))
sys.path.insert(0, str(Path(__file__).parent))

from badge_calib import analyze  # noqa: E402
from engine import Engine  # noqa: E402
from scan_video import scan  # noqa: E402
from swords import SwordModel  # noqa: E402
from test_engine import PROFILE, R1080, frame  # noqa: E402

FFMPEG = ROOT / "node_modules" / "ffmpeg-static" / "ffmpeg.exe"
FPS_IN = 4
FIGHTS = [(20, 30), (50, 58), (75, 80)]  # 초. 마지막 교전은 M 을 안 누른 경우
MARKS = [31.0, 59.5]
DURATION = 90


BLINK_PERIOD, BLINK_ON = 1.05, 0.6  # 실제 녹화본에서 잰 칼 깜빡임 (주기, 밝은 단계)


def combat_at(t: float) -> bool:
    """교전 중이면서 칼이 밝게 보이는 순간 (깜빡임의 어두운 단계엔 칼이 안 보인다)"""
    return any(a <= t < b and ((t - a) % BLINK_PERIOD) < BLINK_ON for a, b in FIGHTS)


def make_video(path: Path) -> None:
    cmd = [str(FFMPEG), "-hide_banner", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24",
           "-s", "1920x1080", "-r", str(FPS_IN), "-i", "-", "-c:v", "libx264", "-preset", "ultrafast",
           "-crf", "18", "-pix_fmt", "yuv420p", str(path)]
    p = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    rng = np.random.default_rng(1)
    assert p.stdin
    for i in range(DURATION * FPS_IN):
        t = i / FPS_IN
        img = frame(combat=combat_at(t))
        noise = rng.integers(-6, 7, img.shape, dtype=np.int16)
        p.stdin.write(np.clip(img.astype(np.int16) + noise, 0, 255).astype(np.uint8).tobytes())
    p.stdin.close()
    if p.wait(timeout=120) != 0:
        raise RuntimeError("ffmpeg 인코딩 실패")


@unittest.skipUnless(FFMPEG.exists(), "ffmpeg-static 없음")
class CalibTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.dir = Path(cls.tmp.name)
        cls.video = cls.dir / "rec.mp4"
        make_video(cls.video)
        cls.scan_dir = cls.dir / "scan"
        cls.meta = scan(cls.video, str(FFMPEG), cls.scan_dir, R1080["badge"], 2.0, DURATION)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_scan_records_every_half_second(self):
        self.assertAlmostEqual(self.meta["frames"], DURATION * 2, delta=2)
        rows = (self.scan_dir / "frames.csv").read_text(encoding="utf-8").strip().split("\n")
        self.assertEqual(len(rows) - 1, self.meta["frames"])
        patches = np.load(self.scan_dir / "patches.npy")
        self.assertEqual(patches.shape[1:], (38, 43, 3))

    def test_calibration_matches_marks_and_finds_unmarked_fight(self):
        result, model = analyze(self.scan_dir, MARKS)
        self.assertEqual(result["verdict"]["level"], "ok", result["verdict"])
        self.assertEqual(result["matched"], 2)
        for m, (a, b) in zip(result["marks"], FIGHTS[:2]):
            self.assertAlmostEqual(m["start"], a, delta=1.0)
            self.assertAlmostEqual(m["end"], b - 0.5, delta=1.1)  # 끝 = 마지막 밝은 칼 (깜빡임 위상만큼 오차)
            self.assertTrue(m["before"].startswith("data:image/png;base64,"))
        self.assertEqual(len(result["unmarked"]), 1)
        self.assertAlmostEqual(result["unmarked"][0]["start"], FIGHTS[2][0], delta=1.0)
        # 링 색이 그대로인 커스텀 배지 → 원본 색 규칙은 교전을 못 잡는다
        self.assertLess(result["colorRule"]["onSwords"], 0.1)
        self.assertGreater(result["stats"]["balancedAccuracy"], 0.97)
        json.dumps(result)  # Electron 으로 보낼 수 있어야 함

    def test_saved_calibration_is_used_by_engine(self):
        _, model = analyze(self.scan_dir, MARKS)
        data = self.dir / "data"
        model.save(data)
        loaded = SwordModel.load(data)
        self.assertIsNotNone(loaded)
        e = Engine(PROFILE, swords=loaded)
        self.assertEqual(e.swords.source, "calibrated")
        self.assertTrue(e.read_combat(frame(combat=True)))
        self.assertFalse(e.read_combat(frame()))
        self.assertIsNone(e.read_combat(np.zeros((1080, 1920, 3), np.uint8)))


if __name__ == "__main__":
    unittest.main()
