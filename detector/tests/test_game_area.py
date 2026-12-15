"""넓은 화면 안의 게임 영역 찾기 (game_area.py): 21:9 화면에서 게임만 16:9 로 도는 경우.
실행: detector/.venv/Scripts/python -m unittest discover -s detector/tests -v
"""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from game_area import CONFIRM, GameArea, measure_width  # noqa: E402

W, H = 2560, 1080
# 16:9 좌표와, 2560 폭 화면의 넓은 화면 좌표 (가운데 기준 +320, 오른쪽 끝 기준 +640, 왼쪽 기준 0)
BASE = {"badge": [510, 1046, 549, 1080], "k_value": [1839, 20, 1866, 38], "left": [10, 10, 50, 30]}
WIDE = {"badge": [830, 1046, 869, 1080], "k_value": [2479, 20, 2506, 38], "left": [10, 10, 50, 30]}


def screen(game_w: int, value: int = 90) -> np.ndarray:
    """가운데 game_w 폭만 밝고 양옆은 검은 화면."""
    img = np.zeros((H, W, 3), np.uint8)
    x0 = (W - game_w) // 2
    img[:, x0:x0 + game_w] = value
    return img


class MeasureWidth(unittest.TestCase):
    def test_full_and_pillarbox(self):
        self.assertEqual(measure_width(screen(W)), W)
        self.assertEqual(measure_width(screen(1920)), 1920)

    def test_dark_edge_of_169_game_snaps_to_1920(self):
        self.assertEqual(measure_width(screen(1916)), 1920)

    def test_black_or_narrow_frame_is_unknown(self):
        self.assertIsNone(measure_width(np.zeros((H, W, 3), np.uint8)))
        self.assertIsNone(measure_width(screen(1440)))  # 4:3 그림 같은 것: 로딩·암전일 수 있음

    def test_off_center_dark_side_is_unknown(self):
        img = screen(W)
        img[:, :300] = 0  # 왼쪽만 어두운 장면
        self.assertIsNone(measure_width(img))

    def test_thin_dark_edge_is_full_width(self):
        img = screen(W)
        img[:, :4] = 0
        img[:, -4:] = 0
        self.assertEqual(measure_width(img), W)

    def test_between_widths(self):
        self.assertEqual(measure_width(screen(2200)), 2200)


class Fit(unittest.TestCase):
    def area(self) -> GameArea:
        return GameArea(WIDE, BASE, None, W)

    def test_full_width_keeps_wide_rois(self):
        a = self.area()
        for _ in range(CONFIRM + 2):
            out, p = a.fit(screen(W))
        self.assertEqual(out.shape[1], W)
        self.assertEqual(p.rois, WIDE)

    def test_pillarbox_switches_after_confirm_frames(self):
        a = self.area()
        for i in range(CONFIRM):
            out, p = a.fit(screen(1920))
            self.assertEqual(a.changed, i == CONFIRM - 1)
        self.assertEqual(out.shape[1], 1920)
        self.assertEqual(p.rois, BASE)
        self.assertTrue((out == 90).all())  # 검은 띠 없이 게임 영역만
        out, p = a.fit(screen(1920))
        self.assertFalse(a.changed)
        self.assertEqual(p.rois, BASE)

    def test_black_frames_keep_the_last_area(self):
        a = self.area()
        for _ in range(CONFIRM):
            a.fit(screen(1920))
        for _ in range(10):
            out, p = a.fit(np.zeros((H, W, 3), np.uint8))
        self.assertEqual(out.shape[1], 1920)
        self.assertEqual(p.rois, BASE)

    def test_one_odd_frame_does_not_switch(self):
        a = self.area()
        for _ in range(CONFIRM):
            a.fit(screen(1920))
        a.fit(screen(W))
        a.fit(screen(1920))
        out, p = a.fit(screen(W))
        self.assertEqual(out.shape[1], 1920)
        for _ in range(CONFIRM):
            out, p = a.fit(screen(W))
        self.assertEqual(out.shape[1], W)
        self.assertEqual(p.rois, WIDE)

    def test_between_width_moves_rois_in_proportion(self):
        a = self.area()
        for _ in range(CONFIRM):
            out, p = a.fit(screen(2240))  # 남는 가로 320 (화면 전체의 절반)
        self.assertEqual(out.shape[1], 2240)
        self.assertEqual(p.rois["badge"], [510 + 160, 1046, 549 + 160, 1080])
        self.assertEqual(p.rois["k_value"], [1839 + 320, 20, 1866 + 320, 38])
        self.assertEqual(p.rois["left"], BASE["left"])

    def test_169_config_never_crops(self):
        a = GameArea(BASE, None, None, 1920)
        img = np.zeros((H, 1920, 3), np.uint8)
        img[:, 240:1680] = 90
        for _ in range(CONFIRM + 1):
            out, p = a.fit(img)
        self.assertIs(out, img)
        self.assertEqual(p.rois, BASE)


if __name__ == "__main__":
    unittest.main()
