"""0.5.0 검수에서 고친 것: 표준 입출력 인코딩, config 재수신, 판 경계의 K 집계, 프레임 공백·최소화, 수집 저장 주기,
체력바 후보 거르기, 시각 역행, 깨진 보정·본보기 파일.
실행: detector/.venv/Scripts/python -m unittest discover -s detector/tests -v
"""
from __future__ import annotations

import base64
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import main as sidecar_main  # noqa: E402
from collector import MAX_SAMPLES_PER_CLUSTER, Collector  # noqa: E402
from enemy_bars import BOX_H, BOX_W, _box_like, read_bars  # noqa: E402
from engine import FRAME_GAP_SEC, SETTLE_SEC, Engine  # noqa: E402
from swords import CALIB_FILE, SwordModel  # noqa: E402
from test_engine import CLOCK, PROFILE, built_templates, frame, run  # noqa: E402

DETECTOR = Path(__file__).resolve().parents[1]


def config_msg(data_dir: Path, **over) -> dict:
    return {"type": "config", "width": 1920, "height": 1080, "rois": PROFILE.rois, "reference": PROFILE.reference,
            "dataDir": str(data_dir), "collect": False, **over}


def frame_msg(img: np.ndarray, t: float) -> dict:
    ok, buf = cv2.imencode(".png", cv2.cvtColor(img, cv2.COLOR_RGB2BGR))
    assert ok
    return {"type": "frame", "t": round(t * 1000), "image": base64.b64encode(buf.tobytes()).decode()}


class Utf8StdioTest(unittest.TestCase):
    def test_korean_path_and_text_survive_cp949_default(self):
        """설치본처럼 기본 인코딩이 cp949 여도 한글 dataDir 를 읽고 한글 문구를 UTF-8 로 돌려준다"""
        with tempfile.TemporaryDirectory() as d:
            data = Path(d) / "한글 계정" / "detector"
            lines = [json.dumps(config_msg(data), ensure_ascii=False), json.dumps({"type": "없는 메시지"}, ensure_ascii=False)]
            env = {**os.environ, "PYTHONIOENCODING": "cp949", "PYTHONUTF8": "0"}
            p = subprocess.run([sys.executable, str(DETECTOR / "main.py")], input=("\n".join(lines) + "\n").encode("utf-8"),
                               capture_output=True, env=env, timeout=120)
            self.assertEqual(p.returncode, 0, p.stderr.decode("utf-8", "replace"))
            got = [json.loads(x) for x in p.stdout.decode("utf-8").splitlines()]
            self.assertEqual([m["type"] for m in got], ["ready", "configured", "error"])
            self.assertIn("한글 계정", got[1]["templatesPath"])
            self.assertIn("없는 메시지", got[2]["message"])


class ReconfigureTest(unittest.TestCase):
    def setUp(self):
        self.sent: list[dict] = []
        patch = mock.patch.object(sidecar_main, "emit", self.sent.append)
        patch.start()
        self.addCleanup(patch.stop)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)

    def engagements(self):
        return [m for m in self.sent if m["type"] == "engagement"]

    def feed(self, s, frames, t):
        for f in frames:
            s.handle(frame_msg(f, t))
            t += 0.5
        return t

    def test_same_config_again_keeps_open_engagement(self):
        """캡처 실패 뒤 앱이 같은 config 를 다시 보내도 마감을 기다리던 교전이 사라지지 않는다"""
        s = sidecar_main.Sidecar()
        s.handle(config_msg(self.dir))
        engine = s.engine
        t = self.feed(s, [frame()] * 20 + [frame(combat=True)] * 6 + [frame()] * 4, 1000.0)
        s.handle(config_msg(self.dir, barColors={"preset": "protan"}))
        self.assertIs(s.engine, engine)
        self.assertEqual(s.engine.bar_palette, sidecar_main.palette_for("protan"))  # 바뀐 설정은 반영
        self.assertEqual(self.engagements(), [])
        self.feed(s, [frame()] * 30, t)
        self.assertEqual(len(self.engagements()), 1)
        self.assertAlmostEqual(self.engagements()[0]["start"], 1010.0, delta=0.01)

    def test_calibration_is_reloaded_without_new_engine(self):
        s = sidecar_main.Sidecar()
        s.handle(config_msg(self.dir))
        engine = s.engine
        self.assertEqual(engine.swords.source, "default")
        SwordModel(engine.swords.weights, 0.2, "calibrated").save(self.dir)
        s.handle(config_msg(self.dir))
        self.assertIs(s.engine, engine)
        self.assertEqual((engine.swords.source, engine.swords.threshold), ("calibrated", 0.2))
        self.assertEqual(self.sent[-1]["badgeMode"], "calibrated")

    def test_changed_geometry_flushes_engagement_and_keeps_match(self):
        """좌표가 바뀌어 엔진을 새로 만들 때: 열린 교전은 먼저 내보내고 진행 중인 판은 이어받는다"""
        s = sidecar_main.Sidecar()
        s.handle(config_msg(self.dir))
        frames = [frame(clock=CLOCK(i)) for i in range(40)] + [frame(clock=CLOCK(40 + i), combat=True) for i in range(6)]
        self.feed(s, frames, 1000.0)
        old = s.engine
        self.assertTrue(old.match.in_match)
        rois = {**PROFILE.rois, "face": [x + 1 for x in PROFILE.rois["face"]]}
        s.handle(config_msg(self.dir, rois=rois))
        self.assertIsNot(s.engine, old)
        self.assertEqual(len(self.engagements()), 1)
        self.assertEqual(self.sent[-1]["type"], "configured")  # 교전이 먼저, 응답이 나중
        self.assertTrue(s.engine.match.in_match)
        self.assertIs(s.engine.match_ka, old.match_ka)

    def test_idle_emits_engagement_that_ended_before_minimize(self):
        s = sidecar_main.Sidecar()
        s.handle(config_msg(self.dir))
        t = self.feed(s, [frame()] * 20 + [frame(combat=True)] * 6, 1000.0)
        for i in range(60):
            s.handle({"type": "idle", "t": round((t + i * 0.5) * 1000)})
        self.assertEqual(len(self.engagements()), 1)


class MatchBoundaryCounterTest(unittest.TestCase):
    def two_matches(self, second_fight_at: int):
        """앞 판을 K 5 로 끝내고 바로 다음 판: 둘째 판 시작 뒤 second_fight_at 번째 프레임에 킬이 나는 교전"""
        with tempfile.TemporaryDirectory() as d:
            e = Engine(PROFILE, built_templates(d))
        frames = [frame(clock=CLOCK(i), k=5) for i in range(60)]
        frames += [frame(hud=False, exit=True) for _ in range(6)]
        frames += [frame(clock="00:00", k=0) for _ in range(60)]  # 다음 판 대기로비
        seq = [dict(k=0)] * second_fight_at + [dict(combat=True, k=0)] * 6 + [dict(combat=True, k=1)] * 4 + [dict(k=1)] * 40
        frames += [frame(clock=CLOCK(i), **kw) for i, kw in enumerate(seq)]
        out, _ = run(e, frames)
        return e, out

    def test_kill_early_in_next_match_is_counted(self):
        e, out = self.two_matches(40)
        self.assertEqual([m.kind for m in e.match_events], ["start", "end", "start"])
        self.assertEqual(len(out), 1)
        self.assertEqual((out[0].k_delta, out[0].score), (1, 1.0))
        self.assertIn("kill_delta", out[0].signals)

    def test_boundary_inside_engagement_range_is_not_used(self):
        """판 시작이 교전의 집계 범위에 걸치면 경계로 쓰지 않는다 (예전 방식 그대로 — 보수적으로)"""
        e, out = self.two_matches(2)
        self.assertEqual(len(out), 1)
        self.assertEqual(out[0].k_delta, 0)


class FrameGapTest(unittest.TestCase):
    def test_hold_emits_after_settle(self):
        """최소화 중에도 시간이 가면 직전 교전이 나간다 (돌아올 때까지 미루지 않는다)"""
        e = Engine(PROFILE)
        out, t = run(e, [frame()] * 20 + [frame(combat=True)] * 6)
        self.assertEqual(out, [])
        end = t - 0.5
        when = [(t + i * 0.5, g) for i in range(120) for g in e.hold(t + i * 0.5)]
        self.assertEqual(len(when), 1)
        at, g = when[0]
        self.assertGreater(at - end, max(SETTLE_SEC, FRAME_GAP_SEC) - 0.01)
        self.assertLess(at - end, max(SETTLE_SEC, FRAME_GAP_SEC) + 1.0)
        self.assertAlmostEqual(g.badge_end, end, delta=0.01)

    def test_fights_across_long_gap_are_separate(self):
        """프레임이 5분 끊긴 앞뒤의 두 싸움은 한 구간으로 붙지 않는다"""
        e = Engine(PROFILE)
        out, t = run(e, [frame()] * 20 + [frame(combat=True)] * 6)
        more, _ = run(e, [frame(combat=True)] * 6 + [frame()] * 40, t0=t + 300.0)
        got = [(g.start, g.badge_end) for g in out + more]
        self.assertEqual(len(got), 2, got)
        self.assertAlmostEqual(got[0][1], t - 0.5, delta=0.01)
        self.assertAlmostEqual(got[1][0], t + 300.0, delta=0.01)

    def test_short_gap_does_not_split(self):
        """캡처가 잠깐(공백 기준 미만) 끊긴 것으로는 한 싸움이 둘로 나뉘지 않는다"""
        e = Engine(PROFILE)
        out, t = run(e, [frame()] * 20 + [frame(combat=True)] * 6)
        more, _ = run(e, [frame(combat=True)] * 6 + [frame()] * 40, t0=t + FRAME_GAP_SEC - 1.0)
        self.assertEqual(len(out + more), 1)


class BackwardClockTest(unittest.TestCase):
    def test_engagement_survives_clock_set_back(self):
        """교전 중 시스템 시계가 1시간 뒤로 가도 교전은 한 번, 새 시계 기준 시각으로 나가고 판도 이어진다"""
        e = Engine(PROFILE)
        frames = [frame(clock=CLOCK(i)) for i in range(40)] + [frame(clock=CLOCK(40 + i), combat=True) for i in range(6)]
        out, t = run(e, frames)
        back = t - 3600.0
        frames = [frame(clock=CLOCK(46 + i), combat=True) for i in range(4)] + [frame(clock=CLOCK(50 + i)) for i in range(40)]
        more, t2 = run(e, frames, t0=back)
        got = out + more
        self.assertEqual(len(got), 1, [(g.start, g.badge_end) for g in got])
        self.assertAlmostEqual(got[0].badge_end, back + 1.5, delta=0.01)
        self.assertAlmostEqual(got[0].badge_end - got[0].start, 4.5, delta=0.01)
        times = [s.t for s in e.samples]
        self.assertEqual(times, sorted(times))
        self.assertEqual(len(times), 90)  # 버린 샘플 없음
        self.assertLessEqual(len(e.clock.hist), 22)  # 시계 기록이 쌓이지 않는다
        self.assertTrue(e.match.in_match)
        self.assertEqual([m.kind for m in e.match_events], ["start"])
        self.assertLess(e.match.start_t, t2)
        rec_times = [r.t for r in e.match_ka.recs]
        self.assertEqual(rec_times, sorted(rec_times))

    def test_hold_with_earlier_time(self):
        e = Engine(PROFILE)
        _, t = run(e, [frame()] * 10)
        self.assertEqual(e.hold(t - 100.0), [])
        self.assertLess(e.samples[-1].t, t - 100.0)


class CollectorSaveTest(unittest.TestCase):
    def test_full_cluster_does_not_ask_for_quick_save(self):
        """묶음이 다 찬 뒤 같은 숫자가 계속 보이는 것만으로는 '곧 저장'이 서지 않는다 (30초마다 다시 쓰지 않게)"""
        with tempfile.TemporaryDirectory() as d:
            w, h = PROFILE.crop_size("k_value")
            col = Collector(Path(d), (h, w))
            crop = PROFILE.crop(frame(k=3), "k_value")
            for _ in range(MAX_SAMPLES_PER_CLUSTER):
                col.add(crop)
            self.assertTrue(col.grew)
            col.save()
            self.assertFalse(col.grew or col.dirty)
            for _ in range(20):
                col.add(crop)
            self.assertTrue(col.dirty)  # 개수는 바뀌었으니 끝낼 때는 저장
            self.assertFalse(col.grew)
            col.add(PROFILE.crop(frame(k=8), "k_value"))  # 새 묶음
            self.assertTrue(col.grew)
            col.save()
            self.assertEqual(Collector(Path(d), (h, w)).clusters[0].count, MAX_SAMPLES_PER_CLUSTER + 20)

    def test_sidecar_save_interval(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(sidecar_main, "emit", lambda m: None):
            s = sidecar_main.Sidecar()
            s.handle(config_msg(Path(d), collect=True))
            saves: list[int] = []
            s.collector.save = lambda: saves.append(1)
            s.collector.add = lambda crop: None  # 이 검사는 저장 주기만 본다
            msg = frame_msg(frame(k=3), 1000.0)
            s.collector.grew = False
            s.last_collect_save -= sidecar_main.COLLECT_SAVE_INTERVAL_SEC + 1
            s.handle(msg)
            self.assertEqual(saves, [])  # 개수만 바뀐 상태로 30초 지남
            s.collector.grew = True
            s.handle({**msg, "t": msg["t"] + 500})
            self.assertEqual(saves, [1])
            s.collector.grew = False
            s.last_collect_save -= sidecar_main.COLLECT_IDLE_SAVE_INTERVAL_SEC + 1
            s.handle({**msg, "t": msg["t"] + 1000})
            self.assertEqual(saves, [1, 1])


class BrokenFilesTest(unittest.TestCase):
    def test_broken_calibration_is_ignored(self):
        with tempfile.TemporaryDirectory() as d:
            for text in ("{\"kind\": \"swords\", \"wei", "{}", "[1, 2]", json.dumps({"kind": "swords", "weights": [[1]], "threshold": 0.1})):
                (Path(d) / CALIB_FILE).write_text(text, encoding="utf-8")
                self.assertIsNone(SwordModel.load(Path(d)))
            good = SwordModel.default()
            good.save(Path(d))
            self.assertIsNotNone(SwordModel.load(Path(d)))

    def test_broken_templates_fall_back_to_default(self):
        with tempfile.TemporaryDirectory() as d:
            w, h = PROFILE.crop_size("k_value")
            col = Collector(Path(d), (h, w))
            col.templates_path.write_bytes(b"PK\x03\x04 not a zip")
            t = col.load_templates()
            self.assertEqual(sorted(t), list(range(10)))
            self.assertTrue(Engine(PROFILE, t).counters_available)

    def test_wrong_size_template_is_ignored(self):
        with tempfile.TemporaryDirectory() as d:
            w, h = PROFILE.crop_size("k_value")
            col = Collector(Path(d), (h, w))
            np.savez(col.templates_path, **{"3": np.zeros((h + 2, w), np.float32)})
            t = col.load_templates()
            self.assertEqual(t[3].shape, (h, w))

    def test_build_leaves_no_temp_file(self):
        with tempfile.TemporaryDirectory() as d:
            built_templates(d)
            names = sorted(p.name for p in Path(d).iterdir())
            self.assertEqual([n for n in names if "tmp" in n], [])
            self.assertIn("digits_36x24.npz", names)

    def test_config_with_broken_files_still_configures(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(sidecar_main, "emit") as emit:
            (Path(d) / CALIB_FILE).write_text("깨짐", encoding="utf-8")
            (Path(d) / "digits_36x24.npz").write_bytes(b"x")
            sidecar_main.Sidecar().handle(config_msg(Path(d)))
            reply = emit.call_args.args[0]
            self.assertEqual((reply["type"], reply["badgeMode"], reply["countersAvailable"]), ("configured", "default", True))


class BoxFilterTest(unittest.TestCase):
    @staticmethod
    def old_filter(stats: np.ndarray) -> list[int]:
        """고치기 전 read_bars 의 덩어리 거르기 (하나씩 파이썬으로)"""
        keep = []
        for i in range(1, len(stats)):
            x, y, bw, bh, area = (int(v) for v in stats[i])
            if not (BOX_W[0] <= bw <= BOX_W[1] and BOX_H[0] <= bh <= BOX_H[1]):
                continue
            if area < 0.55 * bw * bh:
                continue
            keep.append(i)
        return keep

    def test_same_candidates_as_python_loop(self):
        rng = np.random.default_rng(1)
        # 경계값 전부: 너비·높이는 범위 안팎, 넓이는 0.55 배 바로 위아래
        rows = [[0, 0, 1920, 1080, 999]]
        for bw in range(BOX_W[0] - 2, BOX_W[1] + 3):
            for bh in range(BOX_H[0] - 2, BOX_H[1] + 3):
                edge = 0.55 * bw * bh
                for area in {int(edge) - 1, int(edge), int(edge) + 1, bw * bh}:
                    rows.append([int(rng.integers(0, 1900)), int(rng.integers(0, 1000)), bw, bh, area])
        stats = np.array(rows, np.int32)
        self.assertEqual(_box_like(stats).tolist(), self.old_filter(stats))
        self.assertGreater(len(_box_like(stats)), 50)

    def test_same_candidates_on_noisy_frame(self):
        rng = np.random.default_rng(2)
        mask = (rng.random((1080, 1920)) < 0.35).astype(np.uint8)
        for _ in range(200):
            x, y = int(rng.integers(0, 1880)), int(rng.integers(0, 1040))
            mask[y:y + int(rng.integers(15, 36)), x:x + int(rng.integers(15, 32))] = int(rng.integers(0, 2))
        n, _, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
        self.assertGreater(n, 1000)
        self.assertEqual(_box_like(stats[:n]).tolist(), self.old_filter(stats[:n]))

    def test_empty_frame(self):
        self.assertEqual(read_bars(np.full((1080, 1920, 3), 200, np.uint8)), [])
        self.assertEqual(read_bars(np.zeros((1080, 1920, 3), np.uint8)), [])


if __name__ == "__main__":
    unittest.main()
