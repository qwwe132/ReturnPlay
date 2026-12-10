"""MatchTracker: 화면만으로 판 시작·끝을 정하는지."""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from match_state import GONE_SEC, START_SEC, MatchTracker  # noqa: E402

STEP = 0.5


def feed(mt: MatchTracker, t: float, secs: float, *, badge=False, ink=20, clock=False, exit_score=0.0):
    """secs 동안 같은 화면을 STEP 간격으로 넣고 (이벤트들, 다음 t) 를 돌려준다.
    badge: True/False = 배지 보임(칼 있음/없음), None = 안 보임. clock: False 본게임(움직임) / True 로비(멈춤) / None 모름."""
    out = []
    end = t + secs
    while t < end - 1e-9:
        out += mt.update(t, badge, ink, clock, exit_score)
        t += STEP
    return out, t


class MatchTrackerTest(unittest.TestCase):
    def test_lobby_does_not_start(self):
        """대기로비: 배지는 보여도 시계가 멈춰 있으면 판이 시작되지 않는다"""
        mt = MatchTracker()
        out, _ = feed(mt, 0.0, 120, clock=True)
        self.assertEqual(out, [])
        self.assertFalse(mt.in_match)

    def test_short_running_clock_does_not_start(self):
        """대기로비 시작 직전 시계가 잠깐(10초) 움직이는 건 판 시작이 아니다"""
        mt = MatchTracker()
        out, t = feed(mt, 0.0, 10, clock=False)
        out2, _ = feed(mt, t, 60, clock=True)
        self.assertEqual(out + out2, [])

    def test_running_clock_starts_at_first_live_sample(self):
        mt = MatchTracker()
        out, t = feed(mt, 0.0, 30, clock=True)
        out2, _ = feed(mt, t, START_SEC + 5, clock=False)
        events = out + out2
        self.assertEqual([e.kind for e in events], ["start"])
        self.assertAlmostEqual(events[0].t, 30.0)

    def test_starts_without_badge(self):
        """코발트 프로토콜처럼 배지가 안 잡혀도 시계가 움직이면 판 시작"""
        mt = MatchTracker()
        out, _ = feed(mt, 0.0, START_SEC + 5, badge=None, clock=False)
        self.assertEqual([e.kind for e in out], ["start"])

    def test_result_screen_ends_at_last_live(self):
        mt = MatchTracker()
        _, t = feed(mt, 0.0, 300, clock=False)
        last_live = t - STEP
        # 결과 화면: HUD 없음 + 나가기 버튼
        out, _ = feed(mt, t + 3, 5, badge=None, ink=0, clock=None, exit_score=0.8)
        self.assertEqual([(e.kind, e.reason) for e in out], [("end", "result")])
        self.assertAlmostEqual(out[0].t, last_live)

    def test_single_exit_blip_is_ignored(self):
        mt = MatchTracker()
        _, t = feed(mt, 0.0, 60, clock=False)
        out = mt.update(t, None, 0, None, 0.9)
        out += mt.update(t + STEP, True, 20, False, 0.0)
        self.assertEqual(out, [])
        self.assertTrue(mt.in_match)

    def test_hud_gone_ends(self):
        mt = MatchTracker()
        _, t = feed(mt, 0.0, 120, clock=False)
        # 사망 대기(30초) 정도는 판이 이어진다
        out, t2 = feed(mt, t, 30, badge=None, ink=0, clock=None)
        self.assertEqual(out, [])
        out, t3 = feed(mt, t2, 30, clock=False)
        self.assertEqual(out, [])
        out, _ = feed(mt, t3, GONE_SEC + 2, badge=None, ink=0, clock=None)
        self.assertEqual([(e.kind, e.reason) for e in out], [("end", "hud_gone")])
        self.assertAlmostEqual(out[0].t, t3 - STEP)

    def test_lobby_clock_ends(self):
        """결과 화면을 놓치고 바로 다음 판 대기로비로 가면 시계가 멈춘 것으로 끝낸다"""
        mt = MatchTracker()
        _, t = feed(mt, 0.0, 120, clock=False)
        out, _ = feed(mt, t, 5, clock=True)
        self.assertEqual([(e.kind, e.reason) for e in out], [("end", "lobby")])

    def test_two_matches_in_a_row(self):
        """게임을 켠 채 두 판: 로비 → 판 → 결과 → 로비 → 판 → 결과"""
        mt = MatchTracker()
        events = []
        t = 0.0
        for _ in range(2):
            out, t = feed(mt, t, 60, clock=True)  # 대기로비
            events += out
            out, t = feed(mt, t, 600, clock=False)  # 본게임
            events += out
            out, t = feed(mt, t, 20, badge=None, ink=0, clock=None, exit_score=0.8)  # 결과 화면
            events += out
            out, t = feed(mt, t, 30, badge=None, ink=0, clock=None)  # 로딩
            events += out
        self.assertEqual([(e.kind, e.reason) for e in events], [("start", "hud"), ("end", "result")] * 2)
        self.assertLess(events[1].t, events[2].t)

    def test_flush_closes_open_match(self):
        mt = MatchTracker()
        self.assertEqual(mt.flush(), [])
        _, t = feed(mt, 0.0, 60, clock=False)
        out = mt.flush()
        self.assertEqual([(e.kind, e.reason) for e in out], [("end", "flush")])
        self.assertFalse(mt.in_match)

    def test_hold_keeps_match_while_minimized(self):
        """게임 창 최소화(알트탭) 동안 hold: HUD 가 안 보이는 시간이 GONE_SEC 를 넘어도 판이 안 끝난다"""
        mt = MatchTracker()
        _, t = feed(mt, 0.0, 60, clock=False)
        end = t + GONE_SEC * 2
        while t < end:
            mt.hold(t)
            t += STEP
        # 다시 게임 화면 — 판이 이어진다
        out, t = feed(mt, t, 10, clock=False)
        self.assertEqual(out, [])
        self.assertTrue(mt.in_match)

    def test_hold_does_not_start_match(self):
        """판 밖에서 hold 는 시작 판단을 이어 세지 않는다 (멈춘 화면으로 판이 시작되지 않게)"""
        mt = MatchTracker()
        _, t = feed(mt, 0.0, START_SEC - 5, clock=False)
        mt.hold(t)
        out, _ = feed(mt, t + 60, 5, clock=False)
        self.assertEqual(out, [])
        self.assertFalse(mt.in_match)

    def test_end_now_from_game_log(self):
        """게임 로그 로비 복귀: 끝 시각은 마지막 본게임 화면, 열린 판이 없으면 빈 목록"""
        mt = MatchTracker()
        self.assertEqual(mt.end_now("game_log"), [])
        _, t = feed(mt, 0.0, 120, clock=False)
        last_live = t - STEP
        mt.hold(t + 30)
        out = mt.end_now("game_log")
        self.assertEqual([(e.kind, e.reason) for e in out], [("end", "game_log")])
        self.assertAlmostEqual(out[0].t, last_live)
        self.assertFalse(mt.in_match)
        self.assertEqual(mt.end_now("game_log"), [])


if __name__ == "__main__":
    unittest.main()
