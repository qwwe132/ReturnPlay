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

from enemy_bars import PALETTE, PRESETS, cb_ally_like, enemy_teams, palette_for, read_bars  # noqa: E402
from engine import Engine  # noqa: E402
from test_engine import BAR_GREEN, PROFILE, R1080, draw_digits, fill, frame, run  # noqa: E402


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


def draw_real_bar(img, x, y, color, hp=0.7, line=(235, 235, 235), line_len=0.8, level="12", border=None):
    """녹화에서 잰 모양 그대로 (레벨 상자 위쪽 기준 줄): 0~1 회색 테두리, 4~13 체력 칸, 16~18 보조 줄(흰색),
    22~23 회색 테두리, 나머지 안쪽은 검정. 레벨 상자 테두리는 팀 색(border)."""
    bw, bh = 22, 25
    cv2.rectangle(img, (x - 2, y - 2), (x + bw + 1, y + bh + 1), border or color, 2)
    img[y:y + bh, x:x + bw] = 20
    cv2.putText(img, level, (x + 2, y + bh - 7), cv2.FONT_HERSHEY_SIMPLEX, 0.4, (255, 255, 255), 1)
    bx0 = x + bw + 4
    img[y:y + 2, bx0 - 2:bx0 + 100] = 165
    img[y + 22:y + 24, bx0 - 2:bx0 + 100] = 165
    img[y + 2:y + 22, bx0:bx0 + 96] = 5
    img[y + 4:y + 14, bx0:bx0 + int(96 * hp)] = color
    img[y + 16:y + 19, bx0:bx0 + int(96 * line_len)] = line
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


class WideScreenTest(unittest.TestCase):
    """16:9 보다 넓은 화면(21:9, 세로 1080 기준 2580x1080): HUD 는 가로로 안 늘어나고 가운데·오른쪽 끝에 붙는다"""

    W = 2580  # 남는 가로 660

    def wide(self):
        return np.full((1080, self.W, 3), 90, np.uint8)

    def test_bars_found_across_full_width(self):
        img = self.wide()
        draw_bar(img, 100, 500, PALETTE["t3"])
        draw_bar(img, 1700, 800, PALETTE["t5"])  # 16:9 라면 미니맵 자리지만 넓은 화면에서는 맵
        draw_bar(img, 2400, 500, PALETTE["t8"])
        self.assertEqual(enemy_teams(read_bars(img)), frozenset({"t3", "t5", "t8"}))

    def test_hud_moves_with_anchor(self):
        img = self.wide()
        draw_bar(img, 1700 + 660, 800, PALETTE["t5"])  # 미니맵 (오른쪽 끝)
        draw_bar(img, 1600 + 660, 150, PALETTE["t6"])  # 오른쪽 위 아이템 칸
        draw_bar(img, 700 + 330, 850, PALETTE["t7"])  # 스킬바 위 버프 줄 (가운데)
        self.assertEqual(read_bars(img), [])
        img = self.wide()
        draw_bar(img, 700, 850, PALETTE["t7"])  # 16:9 의 버프 줄 자리는 넓은 화면에서는 맵
        self.assertEqual(enemy_teams(read_bars(img)), frozenset({"t7"}))

    def test_cb_hint_self_spot_is_centered(self):
        img = self.wide()
        draw_real_bar(img, 887 + 330, 362, PRESETS["protan"]["ally"])  # 내 캐릭터 자리(가운데)의 초록 바 하나
        bars = read_bars(img)
        self.assertFalse(cb_ally_like(bars, 660))
        self.assertTrue(cb_ally_like(bars))  # 옮기지 않으면 내 자리 밖으로 봄


class PresetTest(unittest.TestCase):
    """게임 색상 커스텀의 색약 간단 설정 (ROADMAP 6번): 짙은 팀 색, 기본값 아군 파랑 = 팀6"""

    def test_dark_preset_colors(self):
        for preset in ("protan", "deutan", "tritan"):
            cols = PRESETS[preset]
            pal = palette_for(preset)
            img = np.full((1080, 1920, 3), 70, np.uint8)  # 어두운 맵 바닥
            spots = [(887, 362), (300, 200), (520, 200), (740, 200), (1100, 200), (300, 600), (520, 600), (740, 600), (1100, 600), (1320, 600)]
            keys = ["self", "ally", "t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8"]
            for (x, y), k in zip(spots, keys):
                draw_real_bar(img, x, y, cols[k])
            got = {(b.x, b.y): b.team for b in read_bars(img, pal)}
            self.assertEqual(sorted(got.values()), sorted(keys), preset)
            self.assertEqual(enemy_teams(read_bars(img, pal)), frozenset(f"t{i}" for i in range(1, 9)), preset)

    def test_team6_blue_is_enemy_only_with_preset(self):
        img = blank()
        draw_real_bar(img, 1000, 500, PRESETS["protan"]["t6"])
        self.assertEqual(enemy_teams(read_bars(img)), frozenset())  # 기본값 팔레트에선 아군 파랑
        self.assertEqual(enemy_teams(read_bars(img, palette_for("protan"))), frozenset({"t6"}))

    def test_default_fill_threshold_unchanged(self):
        """기본 색은 전부 밝아 찬 칸 기준(밝기 100)이 그대로여야 한다 — 기본 색 사용자의 판독을 바꾸지 않게"""
        self.assertEqual(palette_for("default").fill_v, 100)
        self.assertLess(palette_for("protan").fill_v, 74)

    def test_low_hp_ally_with_white_line(self):
        """체력이 적은 아군 바: 아래 흰 보조 줄을 섞으면 팀8(연보라)로 읽혔다 (2026-12-11 녹화)"""
        img = blank()
        draw_real_bar(img, 1000, 500, PALETTE["ally"], hp=0.12, line_len=0.6)
        self.assertEqual([b.team for b in read_bars(img)], ["ally"])

    def test_custom_colors(self):
        pal = palette_for("custom", {"t3": (10, 200, 200), "monster": (250, 250, 0)})
        self.assertEqual(pal.colors["t3"], (10, 200, 200))
        self.assertEqual(pal.colors["t1"], PALETTE["t1"])  # 빠진 칸은 기본값
        img = blank()
        draw_real_bar(img, 1000, 500, (10, 200, 200))
        draw_real_bar(img, 600, 500, (250, 250, 0))
        bars = {b.x: b.team for b in read_bars(img, pal)}
        self.assertEqual(bars[1000], "t3")
        self.assertEqual(bars[600], "monster")  # 몬스터 색은 무시
        self.assertEqual(enemy_teams(read_bars(img, pal)), frozenset({"t3"}))
        self.assertEqual(palette_for("unknown").colors, palette_for("default").colors)

    def test_cb_hint(self):
        """설정은 기본값인데 색약 프리셋 아군 초록 바가 내 자리 밖에 보임 → 안내 후보"""
        img = blank()
        draw_real_bar(img, 887, 362, PALETTE["self"])
        self.assertFalse(cb_ally_like(read_bars(img)))
        draw_real_bar(img, 300, 600, PRESETS["protan"]["ally"])
        self.assertEqual(sorted(b.team for b in read_bars(img)), ["self", "self"])
        self.assertTrue(cb_ally_like(read_bars(img)))
        # 기본 색 팀원(파랑)·적은 안내하지 않음
        img = blank()
        draw_real_bar(img, 887, 362, PALETTE["self"])
        draw_real_bar(img, 300, 600, PALETTE["ally"])
        draw_real_bar(img, 1300, 600, PALETTE["t3"])
        self.assertFalse(cb_ally_like(read_bars(img)))

    def test_app_colors_match(self):
        """앱 설정 화면의 색 표(src/shared/types.ts BAR_PRESET_COLORS)와 감지기 값이 같아야 한다"""
        ts = (Path(__file__).resolve().parents[2] / "src" / "shared" / "types.ts").read_text(encoding="utf-8")
        block = ts[ts.index("export const BAR_PRESET_COLORS"):]
        block = block[:block.index("})();")]
        import re

        def parse(body):
            return {k: (int(r), int(g), int(b)) for k, r, g, b in re.findall(r"(\w+): \[(\d+), (\d+), (\d+)\]", body)}

        def_body = block[block.index("const def"):block.index("const cb")]
        cb_body = block[block.index("const cb"):block.index("return {")]
        tail = block[block.index("return {"):]
        app = {"default": parse(def_body), "protan": parse(cb_body)}
        app["deutan"] = {**app["protan"], **parse(tail[tail.index("deutan"):tail.index("tritan")])}
        app["tritan"] = {**app["protan"], **parse(tail[tail.index("tritan"):])}
        for preset, cols in PRESETS.items():
            for k, c in cols.items():
                self.assertEqual(app[preset][k], c, f"{preset}.{k}")
            self.assertEqual(app[preset]["monster"], cols["t1"], preset)


def with_enemy(img, me=True):
    """적 체력바 + (기본) 화면 가운데 내 체력바"""
    if me:
        draw_bar(img, 887, 362, PALETTE["self"])
    return draw_bar(img, 1100, 500, PALETTE["t5"])


class EngineEnemyTest(unittest.TestCase):
    def test_palette_and_hint_in_engine(self):
        """색약 프리셋 팔레트면 팀6 파랑이 적 보임. 기본값 팔레트면 같은 화면에서 안내 프레임을 센다"""
        def scene(img):
            draw_real_bar(img, 887, 362, PRESETS["protan"]["self"])
            draw_real_bar(img, 300, 600, PRESETS["protan"]["ally"])
            return draw_real_bar(img, 1100, 500, PRESETS["protan"]["t6"])

        frames = [frame() for _ in range(20)] + [scene(frame(combat=True)) for _ in range(6)] + [frame() for _ in range(40)]
        e = Engine(PROFILE, bar_palette=palette_for("protan"))
        out, _ = run(e, frames)
        self.assertIn("enemy_visible", out[0].signals)
        self.assertEqual(out[0].extra["enemy_teams"], ["t6"])
        self.assertEqual(e.cb_hint_frames, 0)
        e = Engine(PROFILE)
        out, _ = run(e, frames)
        self.assertNotIn("enemy_visible", out[0].signals)  # 기본값으론 팀6 이 아군 파랑
        self.assertEqual(e.cb_hint_frames, 6)

    def test_unknown_colors_counted_for_hint(self):
        """기본값인데 색 표에 없는 색(맞춤 색) 바가 많으면 안내. 기본 색 바만 있으면 안내 안 함"""
        from types import SimpleNamespace

        from main import UNKNOWN_HINT_BARS, bar_hint_due

        def scene(img, other):
            draw_real_bar(img, 887, 362, PALETTE["self"])
            draw_real_bar(img, 300, 600, other)
            return draw_real_bar(img, 1100, 500, other)

        custom = [scene(frame(combat=True), (0, 230, 230)) for _ in range(5)]  # 청록: 기본 색 표와 멀다
        e = Engine(PROFILE)
        run(e, [frame() for _ in range(5)] + custom)
        self.assertEqual(e.bar_stats, {"seen": 15, "unknown": 10})
        e = Engine(PROFILE)
        run(e, [frame() for _ in range(5)] + [scene(frame(combat=True), PALETTE["t5"]) for _ in range(5)])
        self.assertEqual(e.bar_stats, {"seen": 15, "unknown": 0})
        e = Engine(PROFILE, bar_palette=palette_for("protan"))  # 기본값이 아니면 세지 않음
        run(e, [frame() for _ in range(5)] + custom)
        self.assertEqual(e.bar_stats, {"seen": 0, "unknown": 0})

        def due(seen, unknown, cb=0):
            return bar_hint_due(SimpleNamespace(cb_hint_frames=cb, bar_stats={"seen": seen, "unknown": unknown}))

        self.assertFalse(due(UNKNOWN_HINT_BARS - 1, 100))  # 아직 적게 봄
        self.assertTrue(due(UNKNOWN_HINT_BARS, 40))
        self.assertFalse(due(5000, 10))  # 기본 색 녹화 수준 (0.2%)
        self.assertTrue(due(0, 0, cb=30))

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


def spectate_frame(clock, *, fight=False, enemy=False):
    """완전 사망 관전 화면: 아래쪽 HUD(초상화·배지)는 없고 위쪽 시계와 미니맵 옆 팀원 칸만 있다"""
    img = frame(hud=False)
    draw_digits(img, R1080, "clock", clock, 0.75, thick=2)
    fill(img, R1080, "team_bar1", BAR_GREEN)
    fill(img, R1080, "team_bar2", BAR_GREEN)
    if fight:
        fill(img, R1080, "team_ring1", (220, 30, 30))
    if enemy:
        draw_bar(img, 1100, 500, PALETTE["t5"])
    return img


class WatchWhileDeadTest(unittest.TestCase):
    """죽어 있는 동안의 팀원 교전 (2026-12-14): 내 체력바가 없어도 팀원 전투 링 + 적이면 교전"""

    @staticmethod
    def clock(i):
        return f"{5 - i // 120:02d}:{59 - (i // 2) % 60:02d}"

    def revive_frames(self):
        frames = [frame() for _ in range(40)]
        frames += [with_enemy(frame(dead=True, mate_fight=True), me=False) for _ in range(8)]  # 부활 대기 중 팀원 교전
        frames += [frame(dead=True) for _ in range(12)] + [frame() for _ in range(40)]
        return frames

    def test_teammate_fight_while_waiting_revive(self):
        e = Engine(PROFILE)
        out, _ = run(e, self.revive_frames())
        self.assertEqual(len(out), 1)
        self.assertIn("spectate", out[0].signals)
        self.assertIn("enemy_visible", out[0].signals)
        self.assertEqual(out[0].score, 0.9)  # 사망 구간과 겹쳐 사망 점수
        self.assertAlmostEqual(out[0].start, 1020.0, delta=0.01)
        self.assertAlmostEqual(out[0].badge_end, 1023.5, delta=0.01)

    def test_setting_off_keeps_old_behavior(self):
        e = Engine(PROFILE)
        e.spectate = False
        out, _ = run(e, self.revive_frames())
        self.assertEqual(out, [])

    def test_my_fight_continues_after_my_death(self):
        """내가 싸우다 죽고 팀원이 이어 싸움 → 한 구간으로 이어지고 끝은 팀원 교전이 끝난 때"""
        e = Engine(PROFILE)
        frames = [frame() for _ in range(40)] + [with_enemy(frame(combat=True)) for _ in range(6)]
        frames += [with_enemy(frame(dead=True, mate_fight=True), me=False) for _ in range(10)]
        frames += [frame(dead=True) for _ in range(12)] + [frame() for _ in range(40)]
        out, _ = run(e, frames)
        self.assertEqual(len(out), 1)
        self.assertIn("spectate", out[0].signals)
        self.assertNotIn("teammate_only", out[0].signals)
        self.assertAlmostEqual(out[0].start, 1020.0, delta=0.01)
        self.assertAlmostEqual(out[0].badge_end, 1027.5, delta=0.01)

    def test_teammate_hunting_while_dead_is_not_clipped(self):
        """죽어 있는 동안 팀원 링만 빨갛고 적이 없으면(사냥) 구간을 만들지 않는다"""
        e = Engine(PROFILE)
        frames = [frame() for _ in range(40)] + [frame(dead=True, mate_fight=True) for _ in range(20)] + [frame() for _ in range(40)]
        out, _ = run(e, frames)
        self.assertEqual(out, [])

    def test_full_death_spectate_fight(self):
        """완전 사망 관전: HUD 가 없어도 판 진행 중이고 시계가 가면 팀원 교전을 잡는다"""
        c = self.clock
        frames = [frame(clock=c(i)) for i in range(60)]
        frames += [spectate_frame(c(60 + i)) for i in range(20)]  # 팀원 혼자 이동
        frames += [spectate_frame(c(80 + i), fight=True, enemy=True) for i in range(8)]
        frames += [spectate_frame(c(88 + i)) for i in range(40)]
        e = Engine(PROFILE)
        out, _ = run(e, frames)
        self.assertEqual(len(out), 1)
        self.assertEqual(sorted(out[0].signals), ["enemy_visible", "spectate", "team_fight", "teammate_in_combat", "teammate_only"])
        self.assertEqual(out[0].score, 0.7)
        self.assertAlmostEqual(out[0].start, 1040.0, delta=0.01)
        self.assertAlmostEqual(out[0].badge_end, 1043.5, delta=0.01)
        e = Engine(PROFILE)
        e.spectate = False
        out, _ = run(e, frames)
        self.assertEqual(out, [])

    def test_full_death_ends_my_last_fight(self):
        """싸우다 완전 사망: 관전 화면이 '교전 아님'으로 읽혀 내 마지막 교전이 관전 내내 열려 있지 않고 제때 닫힌다"""
        c = self.clock
        frames = [frame(clock=c(i)) for i in range(60)] + [with_enemy(frame(clock=c(60 + i), combat=True)) for i in range(8)]
        frames += [spectate_frame(c(68 + i)) for i in range(40)]
        e = Engine(PROFILE)
        out, _ = run(e, frames)
        self.assertEqual(len(out), 1)
        self.assertNotIn("spectate", out[0].signals)
        self.assertAlmostEqual(out[0].badge_end, 1033.5, delta=0.01)

    def test_no_clock_screen_is_not_spectate(self):
        """판 밖 화면(결과·다른 창)은 시계가 없어 관전으로 보지 않는다"""
        c = self.clock
        frames = [frame(clock=c(i)) for i in range(60)]
        for _ in range(8):
            img = frame(hud=False)
            fill(img, R1080, "team_ring1", (220, 30, 30))
            fill(img, R1080, "team_bar1", BAR_GREEN)
            draw_bar(img, 1100, 500, PALETTE["t5"])
            frames.append(img)
        frames += [frame(hud=False) for _ in range(40)]
        e = Engine(PROFILE)
        out, _ = run(e, frames)
        self.assertEqual(out, [])


class GrayIsNotATeamTest(unittest.TestCase):
    """무채색은 옅은 팀 색으로 읽지 않는다 (2026-12-15 친구 클립의 사냥 오탐)."""

    def test_gray_outline_is_unknown(self):
        import numpy as np
        from enemy_bars import DEFAULT_PALETTE

        self.assertIsNone(DEFAULT_PALETTE.nearest(np.array([172, 172, 172], np.float32)))
        self.assertIsNone(DEFAULT_PALETTE.nearest(np.array([232, 241, 240], np.float32)))

    def test_real_pale_teams_still_read(self):
        import numpy as np
        from enemy_bars import DEFAULT_PALETTE

        self.assertEqual(DEFAULT_PALETTE.nearest(np.array([204, 178, 142], np.float32)), "t4")
        self.assertEqual(DEFAULT_PALETTE.nearest(np.array([201, 195, 237], np.float32)), "t8")
        self.assertEqual(DEFAULT_PALETTE.nearest(np.array([165, 69, 93], np.float32)), "t7")

    def test_gray_bar_not_counted_for_color_hint(self):
        """걸러낸 무채색은 '색 표에 없는 색' 집계에 넣지 않는다 (맞춤 색 안내가 채집물 때문에 뜨지 않게). 진짜 맞춤 색은 그대로 센다"""
        counts: dict[str, int] = {}
        self.assertEqual(read_bars(draw_real_bar(blank(), 300, 600, (172, 172, 172)), counts=counts), [])
        self.assertEqual(counts.get("seen", 0), 0)
        self.assertEqual(counts.get("unknown", 0), 0)
        counts = {}
        self.assertEqual(read_bars(draw_real_bar(blank(), 300, 600, (0, 230, 230)), counts=counts), [])
        self.assertEqual(counts, {"seen": 1, "unknown": 1})


if __name__ == "__main__":
    unittest.main()
