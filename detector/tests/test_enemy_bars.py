"""적 체력바 판독(enemy_bars.py)과 엔진의 '적 보임'·'나 없이 팀원 교전' 신호.
실행: detector/.venv/Scripts/python -m unittest discover -s detector/tests -v
"""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from enemy_bars import PALETTE, enemy_teams, read_bars  # noqa: E402
from engine import Engine  # noqa: E402
from test_engine import PROFILE, frame, run  # noqa: E402


def draw_bar(img, x, y, color, box=(22, 25), level="12", hp=0.7):
    """실제 HUD 처럼: 회색 테두리 레벨 상자(어두운 안쪽 + 흰 숫자) + 오른쪽 바(색 칸 + 어두운 빈칸)."""
    bw, bh = box
    cv2.rectangle(img, (x - 2, y - 2), (x + bw + 1, y + bh + 1), (150, 150, 150), 2)
    img[y:y + bh, x:x + bw] = 20
    cv2.putText(img, level, (x + 2, y + bh - 7), cv2.FONT_HERSHEY_SIMPLEX, 0.4, (255, 255, 255), 1)
    bx0, bx1 = x + bw + 3, x + bw + 3 + 110
    cy = y + bh // 2
    cv2.rectangle(img, (bx0 - 1, cy - 10), (bx1 + 1, cy + 10), (150, 150, 150), 1)
    img[cy - 9:cy + 10, bx0:bx1] = 10
    img[cy - 9:cy + 10, bx0:bx0 + int(110 * hp)] = color
    return img


def blank():
    return np.full((1080, 1920, 3), 90, np.uint8)


class ReadBarsTest(unittest.TestCase):
    def test_classifies_default_colors(self):
        img = blank()
        draw_bar(img, 887, 362, PALETTE["self"])
        draw_bar(img, 600, 300, PALETTE["ally"])
        draw_bar(img, 1100, 500, PALETTE["t3"])
        draw_bar(img, 700, 650, PALETTE["t8"])
        teams = sorted(b.team for b in read_bars(img))
        self.assertEqual(teams, ["ally", "self", "t3", "t8"])
        self.assertEqual(enemy_teams(read_bars(img)), frozenset({"t3", "t8"}))

    def test_monster_box_too_small(self):
        """몬스터 기본 색은 팀1 과 같은 빨강 — 작은 레벨 상자로 거른다"""
        img = blank()
        draw_bar(img, 600, 400, PALETTE["t1"], box=(18, 17))
        self.assertEqual(read_bars(img), [])
        draw_bar(img, 900, 400, PALETTE["t1"])
        self.assertEqual(enemy_teams(read_bars(img)), frozenset({"t1"}))

    def test_environment_object_ignored(self):
        img = blank()
        draw_bar(img, 800, 400, PALETTE["env"])
        bars = read_bars(img)
        self.assertEqual([b.team for b in bars], ["env"])
        self.assertEqual(enemy_teams(bars), frozenset())

    def test_hud_area_ignored(self):
        img = blank()
        draw_bar(img, 300, 1000, PALETTE["t2"])  # 하단 스킬바 자리
        self.assertEqual(read_bars(img), [])

    def test_scaled_1440(self):
        img = blank()
        draw_bar(img, 1000, 500, PALETTE["t6"])
        big = cv2.resize(img, (2560, 1440), interpolation=cv2.INTER_CUBIC)
        self.assertEqual(enemy_teams(read_bars(big)), frozenset({"t6"}))


def with_enemy(img, me=True):
    """적 체력바 + (기본) 화면 가운데 내 체력바"""
    if me:
        draw_bar(img, 887, 362, PALETTE["self"])
    return draw_bar(img, 1100, 500, PALETTE["t5"])


class EngineEnemyTest(unittest.TestCase):
    def test_enemy_visible_promotes_score(self):
        e = Engine(PROFILE)
        frames = [frame() for _ in range(20)] + [with_enemy(frame(combat=True)) for _ in range(6)] + [frame() for _ in range(40)]
        out, _ = run(e, frames)
        self.assertEqual(len(out), 1)
        self.assertIn("enemy_visible", out[0].signals)
        self.assertEqual(out[0].score, 0.7)
        self.assertEqual(out[0].extra["enemy_teams"], ["t5"])

    def test_single_enemy_frame_is_not_enough(self):
        e = Engine(PROFILE)
        frames = [frame() for _ in range(20)] + [frame(combat=True) for _ in range(5)] + [with_enemy(frame(combat=True))]
        frames += [frame() for _ in range(40)]
        out, _ = run(e, frames)
        self.assertNotIn("enemy_visible", out[0].signals)
        self.assertEqual(out[0].score, 0.0)

    def test_enemy_without_me_on_screen_is_ignored(self):
        """카메라만 옮겨 멀리 있는 팀원 교전을 보는 장면: 적은 보이지만 내 체력바가 없음 → 내 교전 아님"""
        e = Engine(PROFILE)
        frames = [frame() for _ in range(20)] + [with_enemy(frame(mate_fight=True), me=False) for _ in range(6)] + [frame() for _ in range(40)]
        out, _ = run(e, frames)
        self.assertEqual(out, [])
        e = Engine(PROFILE)
        frames = [frame() for _ in range(20)] + [with_enemy(frame(combat=True), me=False) for _ in range(6)] + [frame() for _ in range(40)]
        out, _ = run(e, frames)
        self.assertNotIn("enemy_visible", out[0].signals)

    def test_teammate_death_with_enemy_scores(self):
        """팀원 사망 + 내 화면에 적 = 팀원 사망 점수 0.8"""
        e = Engine(PROFILE)
        frames = [frame() for _ in range(20)] + [with_enemy(frame(combat=True)) for _ in range(6)]
        frames += [with_enemy(frame(combat=True, mate_dead=True)) for _ in range(2)] + [frame(mate_dead=True) for _ in range(40)]
        out, _ = run(e, frames)
        self.assertEqual(out[0].score, 0.8)
        self.assertIn("teammate_death", out[0].signals)
        self.assertNotIn("teammate_death_far", out[0].signals)

    def test_teammate_fight_with_enemy_on_screen(self):
        """내 배지는 꺼져 있고 팀원만 싸우는데 내 화면에 적이 보임 → '나 없이 팀원 교전' 구간"""
        e = Engine(PROFILE)
        frames = [frame() for _ in range(20)] + [with_enemy(frame(mate_fight=True)) for _ in range(6)] + [frame() for _ in range(40)]
        out, _ = run(e, frames)
        self.assertEqual(len(out), 1)
        self.assertIn("teammate_only", out[0].signals)
        self.assertIn("enemy_visible", out[0].signals)
        self.assertEqual(out[0].score, 0.7)

    def test_teammate_fight_without_enemy_is_not_clipped(self):
        """팀원 링만 빨갛고 적이 안 보이면(멀리서 싸움·팀원 사냥) 구간을 만들지 않는다"""
        e = Engine(PROFILE)
        frames = [frame() for _ in range(20)] + [frame(mate_fight=True) for _ in range(6)] + [frame() for _ in range(40)]
        out, _ = run(e, frames)
        self.assertEqual(out, [])


if __name__ == "__main__":
    unittest.main()
