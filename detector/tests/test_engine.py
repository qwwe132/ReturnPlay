"""합성 1920x1080 프레임으로 실시간 엔진/수집기를 검증한다.
실행: detector/.venv/Scripts/python -m unittest discover -s detector/tests -v
"""
from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "detector"))

from collector import Collector, default_templates  # noqa: E402
from lumia_detect.counter import save_templates  # noqa: E402
from engine import SETTLE_SEC, Engine, Profile  # noqa: E402

PROFILES = ROOT / "vendor" / "lumia-briefing-room" / "profiles" / "builtin"
R1080 = json.loads((PROFILES / "1920x1080.json").read_text(encoding="utf-8"))["rois"]
R1440 = json.loads((PROFILES / "2560x1440.json").read_text(encoding="utf-8"))["rois"]
NAMES = ["badge", "face", "k_value", "a_value", "tk_value", "team_ring1", "team_ring2", "team_bar1", "team_bar2"]
CLOCK1080 = [922, 14, 998, 36]  # src/main/rois.ts EXTRA_1080.clock
EXIT1080 = [880, 930, 1040, 1040]  # src/main/rois.ts EXTRA_1080.exit_button
R1080 = {**R1080, "clock": CLOCK1080, "exit_button": EXIT1080}
PROFILE = Profile({n: R1080[n] for n in NAMES + ["clock", "exit_button"]}, {n: R1440[n] for n in NAMES})

ORANGE, YELLOW = (255, 120, 0), (255, 230, 0)
FACE_ALIVE, FACE_DEAD = (200, 100, 50), (60, 50, 45)
BAR_GREEN, BAR_ORANGE = (60, 220, 60), (240, 150, 40)


def fill(img, rois, name, color):
    x0, y0, x1, y1 = rois[name]
    img[y0:y1, x0:x1] = color


def draw_digits(img, rois, name, text, scale, thick=1):
    x0, y0, x1, y1 = rois[name]
    img[y0:y1, x0:x1] = (20, 20, 25)
    (tw, th), _ = cv2.getTextSize(text, cv2.FONT_HERSHEY_SIMPLEX, scale, thick)
    org = (x0 + (x1 - x0 - tw) // 2, y0 + (y1 - y0 + th) // 2)
    cv2.putText(img, text, org, cv2.FONT_HERSHEY_SIMPLEX, scale, (255, 255, 255), thick, cv2.LINE_AA)


def draw_swords(img, rois, name):
    """교전 배지 위 칼 두 개(X) — swords.X_LINES 를 ROI 크기에 맞춰 흰색으로 그린다."""
    from swords import CANON_H, CANON_W, X_LINES
    x0, y0, x1, y1 = rois[name]
    sx, sy = (x1 - x0) / CANON_W, (y1 - y0) / CANON_H
    for (ax, ay), (bx, by) in X_LINES:
        cv2.line(img, (x0 + round(ax * sx), y0 + round(ay * sy)), (x0 + round(bx * sx), y0 + round(by * sy)),
                 (235, 230, 225), max(2, round(3 * sx)), cv2.LINE_AA)


def paste_exit(img):
    """결과 화면의 흰 "나가기" 글자 (템플릿 잉크 마스크) 를 실제 위치 (926,964) 에 붙인다."""
    from hud_signals import exit_template
    m = exit_template() > 0.5
    y, x = 964, 926
    img[y:y + m.shape[0], x:x + m.shape[1]][m] = (240, 240, 240)


def frame(*, combat=False, dead=False, mate_dead=False, k=None, a=None, res=1080, mate_fight=False, clock=None, exit=False, hud=True):
    """res=1080 → 1920x1080 프레임, res=1440 → 2560x1440 프레임 (각 실측 프로필 좌표에 그림)"""
    rois, (w, h), scale = (R1080, (1920, 1080), 0.5) if res == 1080 else (R1440, (2560, 1440), 0.65)
    img = np.full((h, w, 3), 40, np.uint8)
    if exit:
        paste_exit(img)
    if not hud:
        return img
    # face ROI 아래쪽이 badge ROI 와 겹친다(실제 HUD 배치) → badge 를 나중에 칠한다
    fill(img, rois, "face", FACE_DEAD if dead else FACE_ALIVE)
    # 커스텀 배지처럼 링 색은 평상시/교전이 같고, 교전 때만 칼 X 가 뜬다
    fill(img, rois, "badge", YELLOW)
    if combat:
        draw_swords(img, rois, "badge")
    fill(img, rois, "team_bar1", BAR_ORANGE if mate_dead else BAR_GREEN)
    fill(img, rois, "team_bar2", BAR_GREEN)
    if mate_fight:
        fill(img, rois, "team_ring1", (220, 30, 30))  # 팀원 초상화 링이 빨개짐
    if clock is not None and "clock" in rois:
        # 실제 HUD 시계와 비슷한 굵기·크기 (글자 ~400픽셀, 10초 안 최대 변화 ~100픽셀)
        draw_digits(img, rois, "clock", clock, 0.75, thick=2)
    if k is not None:
        draw_digits(img, rois, "k_value", str(k), scale)
    if a is not None:
        draw_digits(img, rois, "a_value", str(a), scale)
    return img


def run(engine, frames, t0=1000.0, step=0.5):
    out = []
    t = t0
    for f in frames:
        out += engine.push(engine.analyze(f, t))
        t += step
    return out, t


class ClockStillTest(unittest.TestCase):
    def test_background_bleed_is_still_lobby(self):
        """대기로비: 시계 00:00 은 그대로인데 반투명 배경에 비친 바닥 때문에 프레임끼리 흰 점 ~40개가 달라져도 로비 (실측 최대 37)"""
        from hud_signals import ClockStill
        rng = np.random.default_rng(0)
        base = np.zeros((22, 76, 3), np.uint8)
        cv2.putText(base, "00:00", (6, 18), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (255, 255, 255), 2, cv2.LINE_AA)
        cs = ClockStill()
        states = []
        for i in range(30):
            crop = base.copy()
            ys, xs = rng.integers(0, 22, 20), rng.integers(0, 76, 20)  # 두 프레임 차이 최대 40
            crop[ys, xs] = 255
            states.append(cs.update(1000 + i * 0.5, crop))
        self.assertNotIn(False, states)
        self.assertEqual(states[-1], True)

    @staticmethod
    def clock_crop(text):
        crop = np.zeros((22, 76, 3), np.uint8)
        if text:
            cv2.putText(crop, text, (6, 18), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (255, 255, 255), 2, cv2.LINE_AA)
        return crop

    def test_same_clock_after_hidden_gap_is_lobby(self):
        """대기로비에서 설정 창을 열면 시계가 안 읽힌다: 3.5초 보임 → 11.5초 안 보임 → 다시 같은 00:00 이면
        처음 보인 때부터 멈춰 있던 것 (2026-12-16 19:29 클립)"""
        from hud_signals import ClockStill
        cs = ClockStill()
        seq = ["00:00"] * 7 + [None] * 23 + ["00:00"] * 6
        states = [cs.update(1000 + i * 0.5, self.clock_crop(c)) for i, c in enumerate(seq)]
        self.assertEqual(states[:30], [None] * 30)
        self.assertIs(states[30], True)
        self.assertEqual(cs.still_since, 1000.0)

    def test_running_clock_after_hidden_gap_is_not_lobby(self):
        """본게임: 시계가 가려졌다 다시 보이면 숫자가 달라져 있다 → 로비로 보지 않는다"""
        from hud_signals import ClockStill
        cs = ClockStill()
        clock = lambda i: f"02:{59 - i // 2:02d}"  # noqa: E731
        seq = [clock(i) for i in range(7)] + [None] * 23 + [clock(i) for i in range(30, 36)]
        states = [cs.update(1000 + i * 0.5, self.clock_crop(c)) for i, c in enumerate(seq)]
        self.assertNotIn(True, states)


class EngineTest(unittest.TestCase):
    def test_blinking_swords_make_one_interval(self):
        """칼은 약 1초 주기로 깜빡인다: 2fps 에서 밝은/어두운 프레임이 번갈아 와도 한 구간,
        애니메이션 재시작으로 어두운 프레임이 3개 연달아 와도 끊기지 않아야 한다."""
        e = Engine(PROFILE)
        frames = [frame() for _ in range(40)]
        frames += [frame(combat=True), frame()] * 6  # 깜빡임 (1020~1025.5)
        frames += [frame()] * 2 + [frame(combat=True)]  # 재시작: 어두운 프레임 3개 연속 → 1027 다시 밝음
        frames += [frame(combat=True), frame()] * 4  # 마지막 밝은 칼 1030.5
        frames += [frame() for _ in range(60)]
        out, _ = run(e, frames)
        self.assertEqual(len(out), 1, [(g.start, g.end) for g in out])
        self.assertAlmostEqual(out[0].start, 1020.0, delta=0.01)
        self.assertAlmostEqual(out[0].badge_end, 1030.5, delta=0.01)  # 유지 꼬리는 잘림


    def test_badge_interval_closes_after_settle_and_scores_death(self):
        e = Engine(PROFILE)
        frames = [frame() for _ in range(40)]  # 20초 평상시 (사망 기준선)
        frames += [frame(combat=True) for _ in range(10)]  # 5초 교전
        frames += [frame(combat=True, dead=True) for _ in range(2)]  # 교전 끝에 사망
        frames += [frame(dead=True) for _ in range(20)]  # 부활 대기 (실제는 25초 이상)
        frames += [frame() for _ in range(40)]  # 20초 뒤
        out, _ = run(e, frames)
        self.assertEqual(len(out), 1)
        g = out[0]
        self.assertAlmostEqual(g.start, 1000.0 + 20.0)
        self.assertAlmostEqual(g.badge_end, 1000.0 + 25.5)
        self.assertTrue(g.died)
        self.assertEqual(g.score, 0.9)
        self.assertIn("death", g.signals)

    def test_not_emitted_before_settle(self):
        e = Engine(PROFILE)
        frames = [frame() for _ in range(20)] + [frame(combat=True) for _ in range(6)]
        frames += [frame() for _ in range(int(SETTLE_SEC / 0.5) - 2)]
        out, _ = run(e, frames)
        self.assertEqual(out, [])
        self.assertEqual(len(e.flush()), 1)

    def test_death_screen_after_badge_end_is_linked(self):
        """실제 녹화본: 배지가 꺼지고 2~3초 뒤에 초상화가 어두워진다 → 그 교전의 사망"""
        e = Engine(PROFILE)
        frames = [frame() for _ in range(40)] + [frame(combat=True) for _ in range(10)]
        frames += [frame() for _ in range(5)] + [frame(dead=True) for _ in range(20)] + [frame() for _ in range(40)]
        out, _ = run(e, frames)
        self.assertEqual(len(out), 1)
        self.assertTrue(out[0].died)
        self.assertEqual(out[0].score, 0.9)

    def test_ka_shape_change_scores_without_templates(self):
        """숫자 본보기가 없어도 K 칸 글자 모양이 바뀌면 킬 (1.0)"""
        e = Engine(PROFILE)
        self.assertFalse(e.counters_available)
        frames = [frame(k=0) for _ in range(40)] + [frame(combat=True, k=0) for _ in range(6)]
        frames += [frame(combat=True, k=1) for _ in range(4)] + [frame(k=1) for _ in range(40)]
        out, _ = run(e, frames)
        self.assertEqual(len(out), 1)
        self.assertEqual(out[0].k_delta, 1)
        self.assertEqual(out[0].score, 1.0)
        self.assertIn("kill_delta", out[0].signals)
        self.assertEqual(out[0].extra.get("ka_source"), "shape")
        # 킬 숫자가 오른 시각이 교전 안에 하나 남는다 (앱이 타임라인에 찍음)
        times = out[0].extra.get("kill_times")
        self.assertEqual(len(times), 1)
        self.assertTrue(out[0].start <= times[0] <= out[0].end + 1.0)
        self.assertNotIn("assist_times", out[0].extra)

    def test_ka_shape_unchanged_scores_nothing(self):
        e = Engine(PROFILE)
        frames = [frame(k=2, a=1) for _ in range(40)] + [frame(combat=True, k=2, a=1) for _ in range(10)]
        frames += [frame(k=2, a=1) for _ in range(40)]
        out, _ = run(e, frames)
        self.assertEqual((out[0].k_delta, out[0].a_delta, out[0].score), (0, 0, 0.0))
        self.assertNotIn("kill_times", out[0].extra)

    def test_team_fight_is_signal_only(self):
        """팀원 교전 링은 팀원이 사냥할 때도 빨개지므로 신호로만 남기고 점수는 주지 않는다"""
        e = Engine(PROFILE)
        frames = [frame() for _ in range(40)] + [frame(combat=True, mate_fight=True) for _ in range(6)]
        frames += [frame(combat=True) for _ in range(4)] + [frame() for _ in range(40)]
        out, _ = run(e, frames)
        self.assertEqual(out[0].score, 0.0)
        self.assertIn("team_fight", out[0].signals)

    def test_lobby_fight_is_dropped(self):
        """대기로비(시계 00:00 멈춤)에서 손 푸는 싸움은 교전으로 내보내지 않는다"""
        e = Engine(PROFILE)
        frames = [frame(clock="00:00") for _ in range(40)] + [frame(combat=True, clock="00:00") for _ in range(10)]
        frames += [frame(clock="00:00") for _ in range(40)]
        out, _ = run(e, frames)
        self.assertEqual(out, [])
        self.assertEqual(len(e.lobby_skipped), 1)

    def test_short_fight_right_after_lobby_appears_is_dropped(self):
        """로딩 화면(시계 자리에 다른 흰 글자) 직후 대기로비: 처음 10초는 시계가 '움직임'으로 보이지만,
        곧 멈춘 것이 확인되므로 그 사이에 끝난 짧은 싸움도 로비로 본다 (2026-12-12 녹화 11:29·11:45 대기로비)"""
        e = Engine(PROFILE)
        loading = frame(hud=False)
        x0, y0, x1, y1 = CLOCK1080
        loading[y0:y1, x0:x1 - 30] = 255  # 로딩 화면의 흰 그림이 시계 자리에 비침
        frames = [loading] * 30
        frames += [frame(clock="00:00") for _ in range(2)]
        frames += [frame(combat=True, clock="00:00") for _ in range(10)]  # 로비 1~6초
        frames += [frame(clock="00:00") for _ in range(50)]
        first = [e.analyze(f, 1000 + i * 0.5).lobby for i, f in enumerate(frames[:40])]
        self.assertIs(first[-1], False)  # 이 시점엔 아직 본게임처럼 보인다 (재현 조건)
        e = Engine(PROFILE)
        out, _ = run(e, frames)
        self.assertEqual(out, [])
        self.assertEqual(len(e.lobby_skipped), 1)

    def test_fight_right_after_match_start_is_kept(self):
        """대기로비에서 바로 이어진 본게임 시작 3초 뒤의 짧은 싸움은 그대로 내보낸다 (로비로 거슬러 고치지 않음)"""
        e = Engine(PROFILE)
        clock = lambda i: f"02:{19 - (i // 2) % 20:02d}"  # noqa: E731
        frames = [frame(clock="00:00") for _ in range(60)]
        frames += [frame(clock=clock(i), combat=6 <= i < 16) for i in range(40)]
        frames += [frame(clock=f"01:{59 - i // 2:02d}") for i in range(20)]
        out, _ = run(e, frames)
        self.assertEqual(len(out), 1)
        self.assertEqual(e.lobby_skipped, [])
        self.assertAlmostEqual(out[0].start, 1033.0, delta=0.5)
        # 앱이 클립 앞을 자를 본게임 시작 시각이 교전과 함께 나간다
        self.assertEqual(out[0].live_start, 1030.0)
        self.assertEqual(out[0].to_json()["live_start"], 1030.0)

    def test_live_start_known_before_match_event(self):
        """본게임 시작 직후 교전 중에 게임이 꺼지면 판 시작 이벤트(15초 뒤)보다 교전이 먼저 나가지만, 본게임 시작 시각은 이미 안다"""
        e = Engine(PROFILE)
        frames = [frame(clock="00:00") for _ in range(60)]
        frames += [frame(clock=f"02:{19 - i // 2:02d}", combat=i >= 6) for i in range(16)]
        out, _ = run(e, frames)
        self.assertEqual((out, e.match_events), ([], []))
        out = e.flush()
        self.assertEqual([g.live_start for g in out], [1030.0])
        self.assertEqual(e.match_events, [])

    def test_live_start_is_of_this_match(self):
        """두 판을 이어서 하면 둘째 판 교전에는 둘째 판의 시작 시각이 붙는다. 대기로비를 못 본 교전은 None"""
        e = Engine(PROFILE)
        fight = lambda n: [frame(clock=f"0{2 - i // 120}:{59 - (i // 2) % 60:02d}", combat=6 <= i < 16) for i in range(n)]  # noqa: E731
        lobby = [frame(clock="00:00") for _ in range(60)]
        out, _ = run(e, fight(60) + lobby + fight(60) + lobby + fight(60))
        self.assertEqual([g.live_start for g in out], [None, 1060.0, 1120.0])

    def test_fade_before_match_start_is_still_lobby(self):
        """본게임 시작 6초 전 화면이 잠깐 어두워져 시계가 반쯤 지워져도 본게임 시작은 시계가 실제로 움직인 때
        (2026-12-12 14:55 실제 클립: 글자 435픽셀 → 10 → 0 → 397)"""
        x0, y0, x1, y1 = CLOCK1080
        full = frame(clock="00:00")
        bleed = full.copy()  # 대기로비에서도 시계 칸 배경에 비친 흰 점으로 조금씩 달라진다
        bleed[y0:y0 + 1, x0 + 2:x0 + 22] = 255
        for keep in (0.05, 0.5, 0.86, 0.89):  # 남은 글자 비율 (실제 녹화에서 나온 범위)
            with self.subTest(keep=keep):
                e = Engine(PROFILE)
                dim = full.copy()
                ys, xs = np.nonzero(dim[y0:y1, x0:x1].min(axis=2) >= 190)
                gone = np.random.default_rng(0).permutation(len(ys))[int(len(ys) * keep):]
                dim[y0 + ys[gone], x0 + xs[gone]] = 40
                frames = [bleed, full] * 30 + [dim, np.zeros_like(full), dim] + [full] * 11
                frames += [frame(clock=f"02:{19 - (i // 2) % 20:02d}", combat=8 <= i < 16) for i in range(38)]
                frames += [frame(clock=f"01:{59 - i // 2:02d}") for i in range(20)]
                out, _ = run(e, frames)
                self.assertEqual([g.live_start for g in out], [1037.0])
                self.assertEqual([(m.kind, m.t) for m in e.match_events], [("start", 1037.0)])

    def test_clock_is_read_again_after_white_screen(self):
        """시계 칸이 통째로 하얘졌다가(로딩 화면·번쩍임) 돌아오면 시계를 다시 읽는다: 본게임이면 판 시작, 대기로비면 로비"""
        x0, y0, x1, y1 = CLOCK1080
        white = frame(hud=False)
        white[y0:y1, x0:x1] = 255
        e = Engine(PROFILE)
        run(e, [white] * 4 + [frame(clock=CLOCK(i)) for i in range(60)])
        self.assertEqual([(m.kind, m.t) for m in e.match_events], [("start", 1002.0)])
        e = Engine(PROFILE)
        run(e, [white] * 4 + [frame(clock="00:00") for _ in range(60)])
        self.assertTrue(all(s.lobby for s in e.samples if s.t >= 1002.0))
        self.assertEqual(e.match_events, [])

    def test_clock_stuck_inside_old_shape_recovers(self):
        """직전 글자 안쪽에만 있는 모양이 3초 넘게 이어지면 흐려지는 중이 아니라 새 시계로 본다"""
        from hud_signals import ClockStill
        big = np.zeros((22, 76, 3), np.uint8)
        big[4:18, 8:48] = 255  # 560픽셀 — 시계만큼의 양이지만 다른 무늬
        small = np.zeros_like(big)
        small[6:16, 12:40] = 255
        cs = ClockStill()
        cs.update(0.0, big)
        got = [cs.update(0.5 * i, small) for i in range(1, 60)]
        self.assertIsNone(got[0])
        self.assertIs(got[-1], True)

    def test_live_start_when_fight_spans_lobby_end(self):
        """대기로비에서 시작해 본게임까지 이어진 싸움: 본게임 시작 시각은 교전 시작보다 뒤 (앱이 로비 부분만 자른다)"""
        e = Engine(PROFILE)
        frames = [frame(clock="00:00", combat=i >= 56) for i in range(60)]
        frames += [frame(clock=f"02:{59 - i // 2:02d}", combat=i < 16) for i in range(60)]
        out, _ = run(e, frames)
        self.assertEqual([(g.start, g.live_start) for g in out], [(1028.0, 1030.0)])

    def test_running_clock_is_not_lobby(self):
        e = Engine(PROFILE)
        clock = lambda i: f"01:{59 - (i // 2) % 60:02d}"  # 1초마다 줄어드는 본게임 시계  # noqa: E731
        frames = [frame(clock=clock(i)) for i in range(40)]
        frames += [frame(combat=True, clock=clock(40 + i)) for i in range(10)]
        frames += [frame(clock=clock(50 + i)) for i in range(40)]
        out, _ = run(e, frames)
        self.assertEqual(len(out), 1)

    def test_result_screen_ends_match(self):
        """본게임 시계가 움직이면 판 시작, 결과 화면 "나가기" 가 뜨면 판 끝"""
        e = Engine(PROFILE)
        clock = lambda i: f"{5 - i // 120:02d}:{59 - (i // 2) % 60:02d}"  # noqa: E731
        frames = [frame(clock="00:00") for _ in range(40)]
        frames += [frame(clock=clock(i)) for i in range(80)]
        frames += [frame(hud=False, exit=True) for _ in range(6)]
        run(e, frames)
        got = [(m.kind, m.reason) for m in e.match_events]
        self.assertEqual(got, [("start", "hud"), ("end", "result")])
        self.assertAlmostEqual(e.match_events[0].t, 1020.0, delta=1.0)
        self.assertAlmostEqual(e.match_events[1].t, 1059.5, delta=1.0)
        # 숫자 본보기가 없으면 판 끝에 킬 수를 붙이지 않는다
        self.assertIsNone(e.match_events[1].k)
        self.assertNotIn("k", e.match_events[1].to_json())

    def test_match_end_closes_last_engagement_right_away(self):
        """전멸·우승: 마지막 교전 몇 초 뒤 결과 화면이 뜨면, 13.5초 대기를 기다리지 않고 판 끝과 같은 프레임에 교전을 내보낸다
        (앱은 판 끝에 대기 클립을 바로 저장하므로, 교전이 늦게 오면 그 판 클립에 안 들어감)"""
        e = Engine(PROFILE)
        clock = lambda i: f"{5 - i // 120:02d}:{59 - (i // 2) % 60:02d}"  # noqa: E731
        frames = [frame(clock=clock(i)) for i in range(60)]
        frames += [frame(clock=clock(60 + i), combat=True) for i in range(8)]
        frames += [frame(clock=clock(68 + i), dead=True) for i in range(6)]  # 전멸 3초 뒤
        frames += [frame(hud=False, exit=True) for _ in range(6)]  # 결과 화면
        t, seen_end_at, eng_at = 1000.0, None, None
        for i, f in enumerate(frames):
            out = e.push(e.analyze(f, t))
            if out and eng_at is None:
                eng_at = i
            if seen_end_at is None and any(m.kind == "end" for m in e.match_events):
                seen_end_at = i
            t += 0.5
        self.assertIsNotNone(seen_end_at)
        self.assertEqual(eng_at, seen_end_at, "교전이 판 끝 프레임에 같이 나와야 함")

    def test_game_log_end_while_minimized_closes_open_engagement(self):
        """전체화면 알트탭: 교전 직후 게임 창이 최소화(hold)되고 게임 로그로 판 끝 → 열린 교전을 바로 내보내고 판 끝"""
        e = Engine(PROFILE)
        clock = lambda i: f"{5 - i // 120:02d}:{59 - (i // 2) % 60:02d}"  # noqa: E731
        frames = [frame(clock=clock(i)) for i in range(60)]
        frames += [frame(clock=clock(60 + i), combat=True) for i in range(8)]
        out, t = run(e, frames)
        self.assertEqual(out, [])  # 아직 SETTLE 대기 중
        self.assertEqual([m.kind for m in e.match_events], ["start"])
        e.match_events.clear()
        for i in range(20):  # 10초 최소화 — 아직 SETTLE 대기 중
            self.assertEqual(e.hold(t + i * 0.5), [])
        self.assertTrue(e.match.in_match)
        engs = e.end_match("game_log")
        self.assertEqual(len(engs), 1)
        self.assertEqual([(m.kind, m.reason) for m in e.match_events], [("end", "game_log")])
        self.assertEqual(e.end_match("game_log"), [])  # 두 번째는 아무것도 안 함

    def test_long_minimize_keeps_match_and_emits_engagement_once(self):
        """200초 최소화: HUD 사라짐(90초)으로 판이 끝나면 안 되고, 직전 교전은 최소화 중에 한 번만 나간다"""
        e = Engine(PROFILE)
        clock = lambda i: f"{5 - i // 120:02d}:{59 - (i // 2) % 60:02d}"  # noqa: E731
        frames = [frame(clock=clock(i)) for i in range(60)]
        frames += [frame(clock=clock(60 + i), combat=True) for i in range(8)]
        out, t = run(e, frames)
        e.match_events.clear()
        engs = [g for i in range(400) for g in e.hold(t + i * 0.5)]
        self.assertEqual(len(engs), 1)
        self.assertTrue(e.match.in_match)
        self.assertEqual(e.end_match("game_log"), [])  # 이미 나간 교전을 또 내보내지 않는다
        self.assertEqual([(m.kind, m.reason) for m in e.match_events], [("end", "game_log")])

    def test_short_dark_flash_is_not_death(self):
        """화면 전환·스킬 연출로 2~3초 어두워지는 건 사망이 아니다 (실제 녹화본 오탐 3건)"""
        e = Engine(PROFILE)
        frames = [frame() for _ in range(40)] + [frame(combat=True) for _ in range(10)]
        frames += [frame(dead=True) for _ in range(5)] + [frame() for _ in range(50)]
        out, _ = run(e, frames)
        self.assertFalse(out[0].died)

    def test_death_long_after_badge_end_is_not_linked(self):
        e = Engine(PROFILE)
        frames = [frame() for _ in range(40)] + [frame(combat=True) for _ in range(10)]
        frames += [frame() for _ in range(30)] + [frame(dead=True) for _ in range(20)] + [frame() for _ in range(40)]
        out, _ = run(e, frames)
        self.assertFalse(out[0].died)

    def test_short_blip_ignored_and_gap_filled(self):
        e = Engine(PROFILE)
        frames = [frame() for _ in range(10)]
        frames += [frame(combat=True)]  # 1샘플 → 버림 (MIN_COMBAT_SAMPLES=2)
        frames += [frame() for _ in range(10)]
        frames += [frame(combat=True)] * 4 + [frame()] * 2 + [frame(combat=True)] * 4  # 2샘플 끊김 → 메움
        frames += [frame() for _ in range(40)]
        out, _ = run(e, frames)
        self.assertEqual(len(out), 1)
        self.assertAlmostEqual(out[0].badge_end - out[0].start, 4.5)

    def test_teammate_death_scores(self):
        e = Engine(PROFILE)
        frames = [frame() for _ in range(20)] + [frame(combat=True) for _ in range(6)]
        frames += [frame(combat=True, mate_dead=True) for _ in range(2)] + [frame(mate_dead=True) for _ in range(40)]
        out, _ = run(e, frames)
        self.assertEqual(len(out), 1)
        self.assertEqual(out[0].teammate_deaths, 1)
        # 내 화면에 적이 안 보이면 팀원이 다른 곳에서 죽은 것 → 기록만 (적이 보이는 경우는 test_enemy_bars)
        self.assertEqual(out[0].score, 0.0)
        self.assertIn("teammate_death_far", out[0].signals)
        self.assertFalse(out[0].died)

    def test_no_evidence_scores_zero(self):
        e = Engine(PROFILE)
        out, _ = run(e, [frame() for _ in range(20)] + [frame(combat=True)] * 6 + [frame()] * 40)
        self.assertEqual(out[0].score, 0.0)
        self.assertEqual(out[0].signals, [])


class Native1440Test(unittest.TestCase):
    """2560x1440 프레임 (4K 캔버스를 OBS 가 축소해 준 경우) — reference 없이 실측 좌표 그대로"""

    def test_badge_interval_at_1440(self):
        p = Profile({n: R1440[n] for n in NAMES}, None)
        e = Engine(p)
        frames = [frame(res=1440) for _ in range(20)] + [frame(combat=True, res=1440)] * 6
        frames += [frame(combat=True, dead=True, res=1440)] * 2 + [frame(dead=True, res=1440)] * 20 + [frame(res=1440)] * 40
        out, _ = run(e, frames)
        self.assertEqual(len(out), 1)
        self.assertTrue(out[0].died)
        self.assertEqual(out[0].score, 0.9)


class CollectorTest(unittest.TestCase):
    def test_collect_label_build_then_kill_delta(self):
        with tempfile.TemporaryDirectory() as d:
            w, h = PROFILE.crop_size("k_value")
            col = Collector(Path(d), (h, w))
            truth: dict[int, int] = {}
            for digit in range(10):
                for _ in range(5):
                    img = frame(k=digit)
                    before = {c.id for c in col.clusters}
                    col.add(PROFILE.crop(img, "k_value"))
                    for c in col.clusters:
                        if c.id not in before:
                            truth[c.id] = digit
            self.assertEqual(len(col.clusters), 10, "숫자마다 묶음 하나")
            listing = col.listing()
            self.assertTrue(listing["clusters"][0]["preview"].startswith("data:image/png;base64,"))
            res = col.build(truth)
            self.assertTrue(res["complete"])

            # 다시 불러와도 그대로
            col2 = Collector(Path(d), (h, w))
            self.assertEqual(len(col2.clusters), 10)

            e = Engine(PROFILE, col2.load_templates())
            self.assertTrue(e.counters_available)
            s = e.analyze(frame(k=7, a=3), 0.0)
            self.assertEqual((s.k, s.a), (7, 3))

            frames = [frame(k=2, a=1) for _ in range(20)]
            frames += [frame(combat=True, k=2, a=1) for _ in range(6)]
            frames += [frame(combat=True, k=3, a=1) for _ in range(2)]
            frames += [frame(k=3, a=1) for _ in range(40)]
            out, _ = run(e, frames)
            self.assertEqual(len(out), 1)
            self.assertEqual(out[0].k_delta, 1)
            self.assertEqual(out[0].score, 1.0)
            self.assertIn("kill_delta", out[0].signals)

    def test_match_end_carries_final_kill_count(self):
        """판 끝 이벤트에 그 판에서 마지막으로 확정된 HUD K 값을 붙인다 (판 제목 "실험체 TK n K n")"""
        with tempfile.TemporaryDirectory() as d:
            w, h = PROFILE.crop_size("k_value")
            col = Collector(Path(d), (h, w))
            truth = {}
            for digit in range(10):
                img = frame(k=digit)
                before = {c.id for c in col.clusters}
                col.add(PROFILE.crop(img, "k_value"))
                truth.update({c.id: digit for c in col.clusters if c.id not in before})
            col.build(truth)
            e = Engine(PROFILE, col.load_templates())
            clock = lambda i: f"{5 - i // 120:02d}:{59 - (i // 2) % 60:02d}"  # noqa: E731
            frames = [frame(clock="00:00", k=9) for _ in range(40)]  # 대기로비(이전 판 숫자가 남아 있어도 안 셈)
            frames += [frame(clock=clock(i), k=0) for i in range(40)]
            frames += [frame(clock=clock(40 + i), k=2) for i in range(20)]
            frames += [frame(clock=clock(60 + i), k=4) for i in range(20)]
            frames += [frame(hud=False, exit=True) for _ in range(6)]
            run(e, frames)
            got = [(m.kind, m.reason) for m in e.match_events]
            self.assertEqual(got, [("start", "hud"), ("end", "result")])
            self.assertEqual(e.match_events[1].k, 4)
            self.assertIsNone(e.match_events[1].tk)  # TK 본보기는 이 테스트에서 안 만듦
            self.assertEqual(e.match_events[1].to_json()["k"], 4)

    def test_trailing_kill_extends_end(self):
        with tempfile.TemporaryDirectory() as d:
            w, h = PROFILE.crop_size("k_value")
            col = Collector(Path(d), (h, w))
            truth = {}
            for digit in range(10):
                img = frame(k=digit)
                before = {c.id for c in col.clusters}
                col.add(PROFILE.crop(img, "k_value"))
                truth.update({c.id: digit for c in col.clusters if c.id not in before})
            col.build(truth)
            e = Engine(PROFILE, col.load_templates())
            frames = [frame(k=0) for _ in range(20)] + [frame(combat=True, k=0) for _ in range(6)]
            frames += [frame(k=0) for _ in range(8)]  # 배지 꺼지고 4초 뒤 킬
            frames += [frame(k=1) for _ in range(50)]
            out, _ = run(e, frames)
            self.assertEqual(len(out), 1)
            self.assertEqual(out[0].k_delta, 1)
            self.assertGreater(out[0].end, out[0].badge_end + 3.5)


def built_templates(d: str):
    w, h = PROFILE.crop_size("k_value")
    col = Collector(Path(d), (h, w))
    truth = {}
    for digit in range(10):
        img = frame(k=digit)
        before = {c.id for c in col.clusters}
        col.add(PROFILE.crop(img, "k_value"))
        truth.update({c.id: digit for c in col.clusters if c.id not in before})
    col.build(truth)
    return col.load_templates()


CLOCK = lambda i: f"{5 - i // 120:02d}:{59 - (i // 2) % 60:02d}"  # noqa: E731


class MissedKillMetricTest(unittest.TestCase):
    """놓친 교전 자동 지표: 판 끝 이벤트에 K·A 증가와 교전 구간에 덮였는지가 붙는다 (match_metrics.py)"""

    def test_kill_outside_engagement_is_missed(self):
        with tempfile.TemporaryDirectory() as d:
            e = Engine(PROFILE, built_templates(d))
            seq = [dict(k=0, a=0)] * 40  # 판 시작 (20초)
            seq += [dict(combat=True, k=0, a=0)] * 6 + [dict(combat=True, k=1, a=0)] * 4  # 교전 중 킬 (덮임)
            seq += [dict(k=1, a=0)] * 60  # 30초 조용
            seq += [dict(k=2, a=1)] * 40  # 배지 없이 킬·어시 (놓침)
            frames = [frame(clock=CLOCK(i), **kw) for i, kw in enumerate(seq)]
            frames += [frame(hud=False, exit=True) for _ in range(6)]
            run(e, frames)
            end = [m for m in e.match_events if m.kind == "end"]
            self.assertEqual(len(end), 1)
            ka = end[0].to_json()["ka"]
            self.assertEqual(ka["source"], "templates")
            self.assertEqual(ka["intervals"], 1)
            incs = [(i["field"], i["delta"], i["covered"]) for i in ka["increments"]]
            self.assertEqual(incs, [("K", 1, True), ("A", 1, False), ("K", 1, False)])
            missed = ka["increments"][2]
            self.assertAlmostEqual(missed["at"], 55.0, delta=1.0)  # 판 시작 뒤 초
            self.assertEqual(missed["badge"], 0)
            self.assertEqual(missed["enemy"], 0)
            self.assertEqual(missed["hud"], missed["samples"])
            self.assertFalse(missed["died"])
            self.assertIsNone(missed["dropped"])
            self.assertGreater(missed["nearest"], 20)
            json.dumps(end[0].to_json())  # 앱으로 보낼 수 있는 모양

    def test_shape_mode_without_templates(self):
        """숫자 본보기가 없으면 글자 모양 변화로 증가를 센다"""
        e = Engine(PROFILE)
        seq = [dict(k=0)] * 40 + [dict(k=1)] * 40
        frames = [frame(clock=CLOCK(i), **kw) for i, kw in enumerate(seq)]
        frames += [frame(hud=False, exit=True) for _ in range(6)]
        run(e, frames)
        ka = e.match_events[-1].to_json()["ka"]
        self.assertEqual(ka["source"], "shape")
        self.assertEqual([(i["field"], i["covered"]) for i in ka["increments"]], [("K", False)])
        self.assertIsNone(ka["increments"][0]["nearest"])  # 교전이 하나도 없음

    def test_last_engagement_closed_at_match_end_counts(self):
        """판 끝 직전 교전 중 킬: 교전 구간은 판 끝 다음 프레임에 닫히지만 덮인 것으로 센다"""
        with tempfile.TemporaryDirectory() as d:
            e = Engine(PROFILE, built_templates(d))
            seq = [dict(k=0)] * 40 + [dict(combat=True, k=0)] * 6 + [dict(combat=True, k=1)] * 4
            frames = [frame(clock=CLOCK(i), **kw) for i, kw in enumerate(seq)]
            frames += [frame(hud=False, exit=True) for _ in range(6)]
            run(e, frames)
            ka = e.match_events[-1].to_json()["ka"]
            self.assertEqual([(i["field"], i["covered"]) for i in ka["increments"]], [("K", True)])


class DefaultDigitTemplatesTest(unittest.TestCase):
    """앱 기본 숫자 본보기: 사용자가 숫자를 지정하지 않아도 실제 게임 화면의 K·A·TK 를 읽는다"""

    REAL = np.load(Path(__file__).parent / "fixtures" / "real_digits.npz")  # 실제 녹화에서 자른 조각

    def test_without_user_templates_all_digits_from_default(self):
        with tempfile.TemporaryDirectory() as d:
            w, h = PROFILE.crop_size("k_value")
            col = Collector(Path(d), (h, w))
            t = col.load_templates()
            self.assertEqual(sorted(t), list(range(10)))
            self.assertTrue(col.listing()["templates"]["complete"])
            self.assertTrue(Engine(PROFILE, t).counters_available)

    def test_reads_real_k_and_tk_crops(self):
        from engine import tk_templates_from
        from lumia_detect.counter import read_field, with_two_digit_templates
        from lumia_detect.glyph import text_score

        base = default_templates((24, 36))
        ka = with_two_digit_templates(base)
        for digit in (0, 1, 2, 3, 4, 5, 7, 8):
            for crop in self.REAL[f"k{digit}"]:
                self.assertEqual(read_field(text_score(crop), ka).value, digit)
        tk = tk_templates_from(base, PROFILE.crop_size("tk_value"))
        for name, want in (("tk9", 9), ("tk11", 11), ("tk7", 7)):
            for crop in self.REAL[name]:
                self.assertEqual(read_field(text_score(crop), tk).value, want, name)

    def test_user_templates_override_default(self):
        with tempfile.TemporaryDirectory() as d:
            w, h = PROFILE.crop_size("k_value")
            col = Collector(Path(d), (h, w))
            mine = np.zeros((h, w), np.float32)
            save_templates({3: mine}, col.templates_path)
            t = col.load_templates()
            self.assertEqual(sorted(t), list(range(10)))
            self.assertTrue(np.array_equal(t[3], mine))  # 사용자 것이 이김


if __name__ == "__main__":
    unittest.main()
