"""교전 감지 사이드카 프로세스.

Electron 이 stdin 으로 JSON 한 줄씩 보낸다:
  {"type":"config","rois":{...},"reference":{...}|null,"dataDir":"...","collect":true,
   "barColors":{"preset":"default|protan|deutan|tritan|custom","custom":{"self":[r,g,b],...}|null},"spectate":true}
  {"type":"bar_colors","preset":"...","custom":{...}|null}   # 게임 체력바 색 설정만 바꿈 (판·교전 상태 유지)
  {"type":"frame","t":<epoch ms>,"image":"<base64 png/jpg>"}
  {"type":"flush"}                                  # 감지 중지: 열린 교전 구간 마감
  {"type":"idle","t":<epoch ms>}                    # 게임 창 최소화: 화면 없이 시각만 (판 유지, 끝난 교전은 내보냄)
  {"type":"end_match","reason":"game_log"}          # 게임 로그 로비 복귀: 열린 판 끝 → match_ended {ended}
  {"type":"collect_list"}
  {"type":"build_templates","labels":{"<clusterId>": 0~9 | -1 | null}}
  {"type":"collect_reset"}
stdout 으로 JSON 한 줄씩 응답한다 (ready / frame_done / engagement / collect_list / templates_built / log / error /
bar_hint — 설정은 기본값인데 색약 프리셋 체력바나 색 표에 없는 색 바가 자주 보임, 프로세스마다 한 번).
"""
from __future__ import annotations

import base64
import json
import sys
import time
import traceback
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).parent))

from collector import Collector  # noqa: E402
from engine import Engine, Profile, Sample  # noqa: E402
from enemy_bars import Palette, palette_for  # noqa: E402
from game_area import GameArea  # noqa: E402
from lumia_detect.badge import classify_badge  # noqa: E402
from swords import SwordModel  # noqa: E402
from utf8_io import use_utf8_stdio  # noqa: E402

COLLECT_SAVE_INTERVAL_SEC = 30.0
# 묶음이 다 찬 뒤에는 개수와 표본 교체만 바뀐다 — 그것만으로 30초마다 파일 전체(약 1MB)를 다시 쓰지 않는다
COLLECT_IDLE_SAVE_INTERVAL_SEC = 600.0
LOG_MAX_FRAMES = 7200  # 2fps 기준 1시간
LOG_THUMB_SIZE = (640, 360)
# 색약 프리셋 아군 초록 바가 이만큼의 프레임에서 보이면 안내 (2fps 기준 누적 약 15초)
CB_HINT_FRAMES = 30
UNKNOWN_HINT_BARS = 200  # 모르는 색 비율은 바를 이만큼 본 뒤에 판단
UNKNOWN_HINT_RATE = 0.1


class FrameLog:
    """감지 기록: 프레임마다 배지 판정 근거를 남긴다 (배지 색 규칙을 사용자 화면에 맞추는 용도).

    <dataDir>/log/<시작시각>/
      frames.csv          프레임별 배지 색 수·판정·초상화·팀원·K/A
      badge/<n>.png       배지 조각 (감지기가 실제로 보는 크기 그대로)
      thumb/<n>.jpg       화면 전체 축소본 (그 순간이 교전이었는지 확인용)
    """

    FIELDS = [
        "n", "t_ms", "combat", "orange", "yellow", "blue", "green", "total",
        "face_v", "face_s", "team_combat", "dead_teammates", "k", "a", "tk",
    ]

    def __init__(self, root: Path):
        self.dir = root / time.strftime("%Y%m%d_%H%M%S")
        (self.dir / "badge").mkdir(parents=True, exist_ok=True)
        (self.dir / "thumb").mkdir(parents=True, exist_ok=True)
        self.csv = open(self.dir / "frames.csv", "w", encoding="utf-8", newline="")
        self.csv.write(",".join(self.FIELDS) + "\n")
        self.n = 0
        self.full = False

    def write(self, t_ms: int, img: np.ndarray, badge: np.ndarray, s: Sample) -> None:
        if self.full:
            return
        if self.n >= LOG_MAX_FRAMES:
            self.full = True
            log("info", f"감지 기록이 {LOG_MAX_FRAMES}프레임에 도달해 기록을 멈춥니다: {self.dir}")
            self.close()
            return
        c = classify_badge(badge)
        fmt = lambda v: "" if v is None else (f"{v:.1f}" if isinstance(v, float) else str(v))  # noqa: E731
        row = [
            self.n, t_ms, s.combat, c.orange, c.yellow, c.blue, c.green, c.orange + c.yellow + c.blue + c.green,
            s.face_value, s.face_sat, s.team_combat,
            "" if s.dead_teammates is None else "|".join(map(str, s.dead_teammates)), s.k, s.a, s.tk,
        ]
        self.csv.write(",".join(fmt(v) for v in row) + "\n")
        self.csv.flush()
        name = f"{self.n:05d}"
        cv2.imwrite(str(self.dir / "badge" / f"{name}.png"), cv2.cvtColor(badge, cv2.COLOR_RGB2BGR))
        thumb = cv2.resize(img, LOG_THUMB_SIZE, interpolation=cv2.INTER_AREA)
        cv2.imwrite(str(self.dir / "thumb" / f"{name}.jpg"), cv2.cvtColor(thumb, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 75])
        self.n += 1

    def close(self) -> None:
        if not self.csv.closed:
            self.csv.close()


def emit(msg: dict) -> None:
    sys.stdout.write(json.dumps(msg, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def log(level: str, message: str) -> None:
    emit({"type": "log", "level": level, "message": message})


def decode_image(b64: str) -> np.ndarray:
    if b64.startswith("data:"):
        b64 = b64.split(",", 1)[1]
    buf = np.frombuffer(base64.b64decode(b64), dtype=np.uint8)
    bgr = cv2.imdecode(buf, cv2.IMREAD_COLOR)
    if bgr is None:
        raise ValueError("이미지 디코딩 실패")
    return cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)  # 원본 판정 함수는 RGB 기준


def bar_hint_due(engine: Engine) -> bool:
    """기본값 설정인데 게임 체력바 색을 바꾼 것 같으면 True.

    색약 아군 초록 바가 자주 보이거나, 찾은 바 중 색 표에 없는 색이 많을 때 (맞춤 색).
    기본 색 녹화 600장에선 모르는 색 0.2%, 맞춤 색 영상에선 21.6% (2026-12-11 측정).
    """
    st = engine.bar_stats
    return engine.cb_hint_frames >= CB_HINT_FRAMES or (
        st["seen"] >= UNKNOWN_HINT_BARS and st["unknown"] >= UNKNOWN_HINT_RATE * st["seen"]
    )


def bar_palette(msg: dict | None) -> Palette:
    """앱 설정 "게임 체력바 색" → 팔레트 ({"preset": ..., "custom": {"self": [r,g,b], ...}})"""
    msg = msg or {}
    custom = msg.get("custom") or None
    if custom:
        custom = {k: tuple(int(c) for c in v) for k, v in custom.items() if isinstance(v, (list, tuple)) and len(v) == 3}
    return palette_for(str(msg.get("preset") or "default"), custom)


class Sidecar:
    def __init__(self) -> None:
        self.engine: Engine | None = None
        self.collector: Collector | None = None
        self.collect = False
        self.size: tuple[int, int] | None = None
        self.last_collect_save = time.monotonic()
        self.frame_log: FrameLog | None = None
        self.cb_hint_sent = False
        self.config_key: str | None = None  # 엔진을 만든 설정 (좌표·화면 크기·데이터 폴더·가중치)
        self.area: GameArea | None = None  # 넓은 화면 안의 게임 영역 (게임만 16:9 인 경우)

    def configure(self, msg: dict) -> None:
        profile = Profile(msg["rois"], msg.get("reference"))
        w, h = profile.crop_size("k_value")
        data_dir = Path(msg["dataDir"])
        size = (int(msg["width"]), int(msg["height"]))
        key = json.dumps([msg["rois"], msg.get("reference"), msg.get("baseRois"), msg.get("weights"), size, str(data_dir)], sort_keys=True)
        swords = SwordModel.load(data_dir)
        palette = bar_palette(msg.get("barColors"))
        if self.engine and self.collector and key == self.config_key:
            # 같은 설정을 다시 받음 (앱은 화면 캡처가 한 번 실패해도, 보정 적용·감지 기록 토글 때도 config 를 다시 보낸다).
            # 엔진을 새로 만들면 진행 중이거나 마감을 기다리는 교전과 판 상태가 사라지므로 바뀔 수 있는 것만 갈아 끼운다
            self.engine.swords = swords or SwordModel.default()
            self.engine.bar_palette = palette
        else:
            old = self.engine
            if old:
                # 화면 크기·좌표가 바뀜: 옛 엔진의 열린 교전은 지금까지 분량으로 내보내고, 판은 새 엔진이 이어받는다
                for e in old.flush():
                    emit({"type": "engagement", **e.to_json()})
                self.report_lobby()
            if self.collector:
                self.collector.save()
            self.collector = Collector(data_dir, (h, w))
            self.engine = Engine(profile, self.collector.load_templates(), msg.get("weights"), swords, palette)
            if old:
                self.engine.adopt_match(old)
            self.area = GameArea(msg["rois"], msg.get("baseRois"), msg.get("reference"), size[0])
            self.config_key = key
        # 죽어 있는 동안의 팀원 교전 (앱 설정 "죽어 있는 동안 팀원 교전도 저장"). 판 중에 바꿔도 엔진은 그대로 두고 이것만 바꾼다
        self.engine.spectate = bool(msg.get("spectate", True))
        self.collect = bool(msg.get("collect", True))
        self.size = size
        # 감지 기록: 켜져 있으면 config 마다 새 폴더 (이미 같은 세션이 열려 있으면 이어서 씀)
        if msg.get("log"):
            if self.frame_log is None or self.frame_log.full:
                self.frame_log = FrameLog(data_dir / "log")
        elif self.frame_log:
            self.frame_log.close()
            self.frame_log = None
        emit({
            "type": "configured",
            "countersAvailable": self.engine.counters_available,
            "templatesPath": str(self.collector.templates_path),
            "logDir": str(self.frame_log.dir) if self.frame_log else None,
            "badgeMode": "calibrated" if swords else "default",
            "badgeMeta": swords.meta if swords else None,
        })

    def frame(self, msg: dict) -> None:
        assert self.engine and self.collector
        t = float(msg["t"]) / 1000.0
        img = decode_image(msg["image"])
        if self.size and (img.shape[1], img.shape[0]) != self.size:
            raise ValueError(f"프레임 크기 {img.shape[1]}x{img.shape[0]} 가 설정 {self.size[0]}x{self.size[1]} 와 다름")
        if self.area:
            # 넓은 화면인데 게임만 좁게(16:9) 그려지면 양옆 검은 띠를 빼고 그 폭의 좌표로 읽는다
            img, self.engine.profile = self.area.fit(img)
            if self.area.changed:
                full = self.area.game_width >= self.area.width
                log("info", f"게임 화면 폭 {self.area.game_width}px" + (" (화면 전체)" if full else f" — {self.area.width}px 화면 가운데, 양옆 검은 띠는 빼고 읽습니다"))
        sample = self.engine.analyze(img, t)
        if self.frame_log:
            self.frame_log.write(int(msg["t"]), img, self.engine.profile.crop(img, "badge"), sample)
        if self.collect and sample.combat is not None:
            p = self.engine.profile
            self.collector.add(p.crop(img, "k_value"))
            self.collector.add(p.crop(img, "a_value"))
        for e in self.engine.push(sample):
            emit({"type": "engagement", **e.to_json()})
        self.report_lobby()
        self.report_match()
        if not self.cb_hint_sent and bar_hint_due(self.engine):
            self.cb_hint_sent = True
            emit({"type": "bar_hint"})
        emit({
            "type": "frame_done",
            "t": msg["t"],
            "state": {
                "combat": sample.combat,
                "k": sample.k,
                "a": sample.a,
                "tk": sample.tk,
                "deadTeammates": list(sample.dead_teammates) if sample.dead_teammates is not None else None,
                "teamCombat": sample.team_combat,
                # 내 배지는 꺼져 있지만 팀원이 싸우고 적이 보임 (앱이 '싸움이 이어지는 중'을 아는 데 쓴다 — clipManager 의 저장 미루기)
                "teamTrigger": sample.team_trigger,
            },
        })
        # 새 묶음·새 표본이 생겼으면 30초마다, 개수만 늘었으면 가끔만 저장 (끝낼 때·flush 때는 늘 저장)
        due = COLLECT_SAVE_INTERVAL_SEC if self.collector.grew else COLLECT_IDLE_SAVE_INTERVAL_SEC
        if time.monotonic() - self.last_collect_save > due:
            self.collector.save()
            self.last_collect_save = time.monotonic()

    def report_match(self) -> None:
        while self.engine and self.engine.match_events:
            ev = self.engine.match_events.pop(0)
            emit({"type": "match", **ev.to_json()})

    def report_lobby(self) -> None:
        while self.engine and self.engine.lobby_skipped:
            g = self.engine.lobby_skipped.pop(0)
            log("info", f"대기로비 교전 제외 ({g.end - g.start:.1f}초, 상단 시계 멈춤)")

    def handle(self, msg: dict) -> None:
        kind = msg.get("type")
        if kind == "config":
            self.configure(msg)
        elif kind == "frame":
            self.frame(msg)
        elif kind == "flush":
            for e in (self.engine.flush() if self.engine else []):
                emit({"type": "engagement", **e.to_json()})
            self.report_lobby()
            if self.collector:
                self.collector.save()
            emit({"type": "flushed"})
        elif kind == "bar_colors":
            if self.engine:
                self.engine.bar_palette = bar_palette(msg)
        elif kind == "idle":
            if self.engine:
                # 최소화 직전에 끝난 교전은 프레임이 다시 오기를 기다리지 않고 여기서 나간다
                for e in self.engine.hold(float(msg["t"]) / 1000.0):
                    emit({"type": "engagement", **e.to_json()})
                self.report_lobby()
        elif kind == "end_match":
            engagements = self.engine.end_match(str(msg.get("reason") or "game_log")) if self.engine else []
            for e in engagements:  # 교전을 판 끝 이벤트보다 먼저 보내 앱이 이 판 클립으로 저장하게
                emit({"type": "engagement", **e.to_json()})
            ended = bool(self.engine and self.engine.match_events)
            self.report_match()
            emit({"type": "match_ended", "ended": ended})
        elif kind == "collect_list":
            emit({"type": "collect_list", **(self.collector.listing() if self.collector else {"clusters": [], "templates": {"digits": [], "complete": False}})})
        elif kind == "build_templates":
            if not self.collector or not self.engine:
                raise ValueError("감지기가 아직 설정되지 않았습니다")
            labels = {int(k): (None if v is None else int(v)) for k, v in msg["labels"].items()}
            result = self.collector.build(labels)
            self.engine.set_templates(self.collector.load_templates())
            emit({"type": "templates_built", **result, "countersAvailable": self.engine.counters_available})
        elif kind == "collect_reset":
            if self.collector:
                self.collector.reset()
            emit({"type": "collect_list", **(self.collector.listing() if self.collector else {})})
        else:
            raise ValueError(f"알 수 없는 메시지: {kind}")


def main() -> None:
    use_utf8_stdio()
    sidecar = Sidecar()
    emit({"type": "ready", "python": sys.version.split()[0]})
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        msg: dict = {}
        try:
            msg = json.loads(line)
            sidecar.handle(msg)
        except Exception as e:  # 한 메시지 실패가 프로세스를 죽이지 않게
            traceback.print_exc(file=sys.stderr)
            emit({"type": "error", "for": msg.get("type"), "t": msg.get("t"), "message": f"{type(e).__name__}: {e}"})
    if sidecar.collector:
        sidecar.collector.save()
    if sidecar.frame_log:
        sidecar.frame_log.close()


if __name__ == "__main__":
    main()
