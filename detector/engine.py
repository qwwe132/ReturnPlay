"""실시간 교전 감지 엔진.

lumia_detect(= lumia-briefing-room detect, MIT)의 판정 함수를 그대로 쓰고,
원본 match.finalize_match 가 녹화 전체를 모아 한 번에 하던 일을
"최근 N분 샘플 창"에서 구간이 닫힐 때마다 하도록 옮겼다.

원본과 다른 점 (실시간이라 생략/단순화):
- 관전·대기방·코발트 모드·궁극기·미니맵·일차 판독 없음
- 교전 구간 = 내 배지(badge) 구간. 내 배지가 꺼져 있어도 팀원 전투 링이 빨갛고 내 화면에 적 체력바가
  보이면(enemy_bars.py) '팀원 교전' 구간으로 잡는다 (내가 근처에서 쫓아가거나 빠진 장면 — 피드백용)
- 배지 없이 킬만 난 경우 새 구간을 만들지 않음
- 교전 배지 판정: 원본은 배지 링 색(주황)으로 보지만, 링 색은 게임에서 바꿀 수 있어
  교전 중 배지 위에 뜨는 칼 두 개(X) 아이콘으로 본다 (swords.py). 원본 색 규칙은 '배지가 보이는지'만 판단.
"""
from __future__ import annotations

import math
from collections import deque
from dataclasses import asdict, dataclass, field

import cv2
import numpy as np

from lumia_detect.badge import read_badge
from lumia_detect.color import channel_stats
from lumia_detect.counter import final_confirmed_value, read_field, to_events, with_two_digit_templates
from lumia_detect.death import FaceStat, detect_death
from lumia_detect.glyph import text_score
from lumia_detect.intervals import GAP_FILL_SAMPLES, to_intervals
from lumia_detect.pvp import DEFAULT_WEIGHTS, score_interval
from lumia_detect.teammate import combat_slots, dead_slots, new_deaths
from lumia_detect.types import CombatInterval
from hud_signals import EXIT_ROI_1080, MIN_INK, ClockStill, ShapeChange, exit_button_score, ink_mask
from enemy_bars import DEFAULT_PALETTE, Palette, cb_ally_like, enemy_teams, read_bars
from match_metrics import MatchKA
from match_state import MatchEvent, MatchTracker
from swords import HOLD_SEC, SwordModel, badge_patch

HOLD_WINDOW_SEC = 2.5  # 유지 조건: 이 시간 안에 밝은 칼이 2번 이상

# 원본 match.py 상수
TAG_TOLERANCE_SEC = 3.0
DEATH_LINK_SEC = 8.0
TRAILING_KILL_EXTEND_SEC = 12.0
# 사망 = 부활 대기 화면이라 길게 어둡다 (실제 녹화본: 25~30초). 화면 전환·스킬 연출로 2~3초 어두워지는 건 사망이 아님
DEATH_MERGE_SEC = 3.0  # 이만큼 이내로 끊긴 사망 조각은 하나로
DEATH_MIN_SEC = 5.0  # 이보다 짧으면 사망으로 보지 않음
# 팀원 전투 링이 교전 구간의 이 비율 이상이면 '팀원 교전' 신호.
# 점수는 0: 팀원이 같이 사냥(변이 멧돼지·곰 등)할 때도 링이 빨개진다. 2026-12-08 녹화에서 이 신호만으로 빨강이 된 4건이
# 모두 사냥이었고, video.mp4 에선 이 신호만으로 잡힌 진짜 교전이 1건뿐이었다 → 신호로만 남겨 클립 정보에 보인다
TEAM_FIGHT_RATIO = 0.3
# 화면에 적 플레이어 체력바(enemy_bars.py)가 이만큼 이상의 샘플에서 보이면 '적 보임' 신호.
# 2026-12-09 실측: 킬·어시 교전 25/25 에서 보였고 증거 없는 교전(대부분 사냥)은 3/25.
# 가중치는 사망(0.9)·팀원 사망(0.8)보다 낮게 — 적이 지나가기만 한 사냥도 있을 수 있다
ENEMY_MIN_SAMPLES = 2
EXTRA_WEIGHTS = {"team_fight": 0.0, "enemyVisible": 0.7}
# 구간 샘플 중 이 비율 이상이 대기로비(상단 시계 멈춤)면 그 교전은 내보내지 않는다 (본게임 아님)
LOBBY_RATIO = 0.5
CLOCK_SIZE = (76, 22)  # 1080p 시계 ROI 크기 — 다른 해상도면 이 크기로 맞춰 픽셀 수 기준을 유지
EXIT_SIZE = (EXIT_ROI_1080[2] - EXIT_ROI_1080[0], EXIT_ROI_1080[3] - EXIT_ROI_1080[1])  # 1080 기준 크기로 맞춰 템플릿과 비교
# 구간이 닫힌 뒤 꼬리 킬·사망·팀원 사망이 확정될 때까지 기다리는 시간
SETTLE_SEC = TRAILING_KILL_EXTEND_SEC + 1.5
HISTORY_SEC = 600.0
# 프레임이 이만큼 넘게 끊기면(게임 최소화·캡처 실패) 그 앞뒤는 다른 구간이다. 구간은 샘플 수로만 이어 붙이므로,
# 시간으로 끊지 않으면 몇 분 떨어진 두 싸움이 하나로 붙고 최소화 중에는 끝난 교전이 나가지 못한다.
# 화면 캡처 타임아웃 한 번(15초)으로는 끊기지 않게 그보다 길게
FRAME_GAP_SEC = 20.0
# 죽어 있는 동안의 팀원 교전 (2026-12-14). 죽으면 카메라가 팀원을 따라가 내 체력바가 화면에 없다.
# - 부활 대기: HUD 는 그대로, 초상화만 어둡다 (detect_death). 초상화는 배지가 꺼지고 2~3초 뒤에 어두워지므로 그만큼 앞에서부터 본다
# - 완전 사망 관전: 아래쪽 HUD(초상화·배지)가 통째로 없고 위쪽 시계는 간다 (analyze 의 spectating)
# 둘 다 팀원 전투 링 + 화면의 적 체력바가 같이 보이면 교전으로 친다. 실측: 2026-12-10·12-11·12-12 녹화본
DEATH_LEAD_SEC = 3.0
# 시각이 뒤로 갔을 때(시스템 시계 보정) 직전 프레임과 새 프레임 사이로 칠 간격
REBASE_STEP_SEC = 0.5


def real_deaths(ranges: list[tuple[float, float]]) -> list[tuple[float, float]]:
    """detect_death 결과를 이어 붙이고 짧은 어두워짐을 버린다."""
    merged: list[list[float]] = []
    for d0, d1 in sorted(ranges):
        if merged and d0 - merged[-1][1] <= DEATH_MERGE_SEC:
            merged[-1][1] = max(merged[-1][1], d1)
        else:
            merged.append([d0, d1])
    return [(a, b) for a, b in merged if b - a >= DEATH_MIN_SEC]


class Profile:
    """ROI 자르기. reference 가 있으면 원본처럼 기준 해상도(2560x1440) ROI 크기로 키운다."""

    def __init__(self, rois: dict[str, list[int]], reference: dict[str, list[int]] | None):
        self.rois = rois
        self.reference = reference or {}

    def crop(self, frame: np.ndarray, name: str) -> np.ndarray:
        x0, y0, x1, y1 = self.rois[name]
        piece = frame[y0:y1, x0:x1]
        ref = self.reference.get(name)
        if not ref:
            return piece
        rw, rh = ref[2] - ref[0], ref[3] - ref[1]
        if piece.shape[:2] == (rh, rw):
            return piece
        return cv2.resize(piece, (rw, rh), interpolation=cv2.INTER_CUBIC)

    def crop_size(self, name: str) -> tuple[int, int]:
        x0, y0, x1, y1 = self.reference.get(name) or self.rois[name]
        return x1 - x0, y1 - y0


@dataclass
class Sample:
    t: float
    combat: bool | None
    swords: bool = False  # 이 프레임에 밝은 칼이 실제로 보였는지 (combat 은 깜빡임 유지 포함)
    face_value: float | None = None
    face_sat: float | None = None
    k: int | None = None
    a: int | None = None
    tk: int | None = None
    dead_teammates: tuple[int, ...] | None = None
    team_combat: bool | None = None
    enemy_teams: frozenset[str] | None = None  # 내 캐릭터와 같은 화면에 체력바가 보인 적 팀 색 (enemy_bars 팔레트 키)
    team_trigger: bool = False  # 내 배지는 꺼져 있지만 팀원 전투 + 적이 보임
    enemy_any: frozenset[str] | None = None  # 내 체력바와 상관없이 화면에 보인 적 팀 색 (죽어 있는 동안에만 쓴다)
    spectating: bool = False  # 완전 사망 관전 화면: 판 진행 중인데 배지는 없고 위쪽 시계는 가는 프레임
    watch: bool = False  # 죽어 있는 동안 본 팀원 교전 프레임 (_mark_watch 가 켠다)
    # 숫자 본보기가 없을 때: K/A 칸 글자 모양이 바뀐 시각 (이 샘플에서 확정된 변화)
    k_shape_event: float | None = None
    a_shape_event: float | None = None
    lobby: bool | None = None  # 상단 시계가 멈춰 있음 = 대기로비
    clock_ink: int = 0  # 상단 시계 글자 픽셀 수 (HUD 가 보이는지)
    exit_score: float = 0.0  # 결과 화면 "나가기" 버튼 점수


@dataclass
class Engagement:
    start: float
    end: float
    badge_end: float
    score: float
    signals: list[str]
    k_delta: int
    a_delta: int
    tk_delta: int
    died: bool
    teammate_deaths: int
    team_combat_ratio: float
    counters_available: bool
    extra: dict = field(default_factory=dict)
    # 이 교전 앞의 대기로비가 끝나고 본게임 시계가 움직이기 시작한 시각 (대기로비를 못 봤으면 None). 앱이 클립 앞을 여기서 자른다
    live_start: float | None = None

    def to_json(self) -> dict:
        return asdict(self)


def tk_templates_from(k_templates: dict[int, np.ndarray], size: tuple[int, int]) -> dict[int, np.ndarray]:
    """원본 match.resolve_tk_templates: K 본보기를 TK 칸 크기로 리사이즈해 재사용."""
    w, h = size
    resized = {d: cv2.resize(t, (w, h), interpolation=cv2.INTER_LINEAR) for d, t in k_templates.items()}
    return with_two_digit_templates(resized)


class Engine:
    def __init__(
        self,
        profile: Profile,
        digit_templates: dict[int, np.ndarray] | None = None,
        weights: dict[str, float] | None = None,
        swords: SwordModel | None = None,
        bar_palette: Palette | None = None,
    ):
        self.profile = profile
        # 게임 체력바 색 (앱 설정 "게임 체력바 색"). 판 중에 바꿔도 엔진을 새로 만들지 않고 이것만 바꾼다
        self.bar_palette = bar_palette or DEFAULT_PALETTE
        # 기본 팔레트인데 색약 프리셋 아군 초록 바가 보인 프레임 수, 찾은 바 중 색 표에 없는 색 바 수
        # (main.py 가 '체력바 색을 바꾸셨나요?' 안내를 띄운다)
        self.cb_hint_frames = 0
        self.bar_stats: dict[str, int] = {"seen": 0, "unknown": 0}
        # 죽어 있는 동안의 팀원 교전도 잡을지 (앱 설정. 끄면 예전 동작 그대로)
        self.spectate = True
        self.swords = swords or SwordModel.default()
        self.weights = dict(DEFAULT_WEIGHTS) | EXTRA_WEIGHTS | (weights or {})
        self.k_shape = ShapeChange()
        self.a_shape = ShapeChange()
        self.clock = ClockStill()
        self.lobby_skipped: list[Engagement] = []
        self.match = MatchTracker()
        self.match_events: list[MatchEvent] = []  # main.py 가 꺼내 보낸다
        # 진행 중인 판의 K·TK 판독값 — 판 끝 이벤트에 마지막 확정값(판 전체 킬 수)을 붙인다
        self.match_k: list[tuple[float, int | None]] = []
        self.match_tk: list[tuple[float, int | None]] = []
        # 놓친 교전 지표: 판 동안 K·A 증가와 신호를 모아 판 끝 이벤트에 붙인다 (match_metrics.py).
        # 판이 끝난 뒤에도 다음 판 시작 전까지 남겨 둔다 — 판 끝 직후 닫히는 마지막 교전 구간까지 맞춰 봐야 하므로
        self.match_ka: MatchKA | None = None
        self.close_on_match_end = False
        self.samples: deque[Sample] = deque()
        # 화면으로 확인한 판 시작 시각들 — 앞 판의 K·A·TK 판독을 새 판 교전 점수에 섞지 않는 경계 (_score)
        self.match_starts: deque[float] = deque(maxlen=8)
        self.last_t: float | None = None  # 마지막으로 받은 프레임·idle 시각
        self.closed_until = -math.inf
        self.swords_times: deque[float] = deque()
        self.set_templates(digit_templates)

    def set_templates(self, digit_templates: dict[int, np.ndarray] | None) -> None:
        if digit_templates and all(d in digit_templates for d in range(10)):
            self.ka_templates = with_two_digit_templates(digit_templates)
            self.tk_templates = tk_templates_from(digit_templates, self.profile.crop_size("tk_value"))
        else:
            self.ka_templates = None
            self.tk_templates = None

    @property
    def counters_available(self) -> bool:
        return self.ka_templates is not None

    # ---------- 프레임 판독 (원본 match.analyze_frame 의 해당 부분) ----------
    def analyze(self, frame: np.ndarray, t: float) -> Sample:
        self._keep_time_forward(t)
        p = self.profile
        combat = self.read_combat(frame)
        swords = bool(combat)
        if swords:
            self.swords_times.append(t)
        while self.swords_times and self.swords_times[0] < t - HOLD_WINDOW_SEC:
            self.swords_times.popleft()
        # 칼 깜빡임의 어두운 단계·애니메이션 재시작: 최근 밝은 칼이 2번 이상 보였으면 HOLD_SEC 동안 유지
        # (한 프레임짜리 잡음은 유지하지 않아 원본의 최소 2샘플 규칙에 걸러진다)
        if not swords and len(self.swords_times) >= 2 and t - self.swords_times[-1] <= HOLD_SEC:
            combat = True
        s = Sample(t=t, combat=combat, swords=swords)
        clock_crop = self.native_crop(frame, "clock", CLOCK_SIZE)
        s.lobby = self.clock.update(t, clock_crop)
        if s.lobby:
            self._mark_lobby_since(self.clock.still_since)
        s.clock_ink = int(ink_mask(clock_crop).sum()) if clock_crop is not None else 0
        s.exit_score = exit_button_score(self.native_crop(frame, "exit_button", EXIT_SIZE))
        self._apply_match_events(self.match.update(t, combat, s.clock_ink, s.lobby, s.exit_score))
        if combat is None:
            # 배지가 안 보이면 로비·로딩·암전 — 원본처럼 초상화/팀원 판독도 하지 않는다.
            # 단, 판 진행 중이고 위쪽 시계가 가고 있으면 완전 사망 관전 화면 → 팀원 전투 링과 적 체력바만 읽는다
            if self.spectate and self.match.in_match and s.clock_ink >= MIN_INK and s.lobby is False:
                s.spectating = True
                bars = [p.crop(frame, "team_bar1"), p.crop(frame, "team_bar2")]
                rings = [p.crop(frame, "team_ring1"), p.crop(frame, "team_ring2")]
                s.team_combat = bool(combat_slots(rings, bars))
                s.enemy_any = enemy_teams(read_bars(frame, self.bar_palette))
            self._record_ka(s)
            return s
        face = channel_stats(p.crop(frame, "face"))
        s.face_value = float(face.v.mean())
        s.face_sat = float(face.s.mean())
        bars = [p.crop(frame, "team_bar1"), p.crop(frame, "team_bar2")]
        rings = [p.crop(frame, "team_ring1"), p.crop(frame, "team_ring2")]
        s.dead_teammates = tuple(dead_slots(bars))
        s.team_combat = bool(combat_slots(rings, bars))
        default_colors = self.bar_palette == DEFAULT_PALETTE
        bars_on_screen = read_bars(frame, self.bar_palette, self.bar_stats if default_colors else None)
        fh, fw = frame.shape[:2]
        if default_colors and cb_ally_like(bars_on_screen, max(0, round(fw * 1080 / fh) - 1920)):
            self.cb_hint_frames += 1
        # 내 체력바(자신 색)가 같은 화면에 있을 때만 적을 센다 — 카메라만 옮겨 멀리 있는 팀원 교전을 구경하는 장면은
        # 내가 갈 수 없는 싸움이라 내 교전이 아님 (2026-12-09 사용자 판정 #4). 킬 교전 25개에서 이 조건으로 잃은 것 없음
        me_on_screen = any(b.team == "self" for b in bars_on_screen)
        s.enemy_any = enemy_teams(bars_on_screen)
        s.enemy_teams = s.enemy_any if me_on_screen else frozenset()
        # 내 배지는 꺼져 있는데 팀원이 싸우고 내 화면에 적이 보임 = 내가 근처에 있는 팀원 교전
        s.team_trigger = not combat and s.team_combat and bool(s.enemy_teams)
        if self.ka_templates:
            s.k = read_field(text_score(p.crop(frame, "k_value")), self.ka_templates).value
            s.a = read_field(text_score(p.crop(frame, "a_value")), self.ka_templates).value
        else:
            # 본보기가 없으면 글자 모양 변화로 킬/어시 시점만 잡는다 (+1 씩)
            s.k_shape_event = self.k_shape.update(t, self.native_crop(frame, "k_value"))
            s.a_shape_event = self.a_shape.update(t, self.native_crop(frame, "a_value"))
        if self.tk_templates:
            s.tk = read_field(text_score(p.crop(frame, "tk_value")), self.tk_templates).value
        if self.match.in_match:
            if self.ka_templates:
                self.match_k.append((t, s.k))
            if self.tk_templates:
                self.match_tk.append((t, s.tk))
        self._record_ka(s)
        return s

    def _mark_lobby_since(self, since: float | None) -> None:
        """시계가 since 부터 그대로였음이 이제 확인됨 → 그동안 본게임·모름으로 적어 둔 샘플도 로비로 고친다.
        안 고치면 대기로비가 뜨자마자 한 짧은 싸움이 본게임 교전으로 나간다. 교전은 끝나고 SETTLE_SEC(13.5초) 뒤에
        판정하므로 그 전에 고쳐진다. 본게임 시계는 매초 바뀌어 여기 걸리지 않는다."""
        if since is None:
            return
        for s in reversed(self.samples):
            if s.t < since:
                break
            s.lobby = True

    def _record_ka(self, s: Sample) -> None:
        if self.match.in_match and self.match_ka is not None:
            self.match_ka.record(s, self.ka_templates is not None)

    def _apply_match_events(self, events: list[MatchEvent]) -> None:
        for ev in events:
            if ev.kind == "start":
                self.match_starts.append(ev.t)
                self.match_k, self.match_tk = [], []
                self.match_ka = MatchKA(ev.t, TAG_TOLERANCE_SEC)
            else:
                ev.k = final_confirmed_value(self.match_k)
                ev.tk = final_confirmed_value(self.match_tk)
                if self.match_ka is not None and self.match_ka.increments is None:
                    faces = [FaceStat(t=r.t, value=r.face_v, sat=r.face_s) for r in self.match_ka.recs if r.face_v is not None and r.face_s is not None]
                    self.match_ka.close(real_deaths(detect_death(faces)))
                    ev.ka = self.match_ka
                # 판 끝(전멸·우승 결과 화면)은 마지막 교전 몇 초 뒤라 보통 SETTLE_SEC 대기가 안 끝났다.
                # 다음 push 에서 열린 구간을 바로 닫아, 앱이 판 끝 즉시 저장할 때 마지막 교전도 함께 저장되게 한다
                self.close_on_match_end = True
            self.match_events.append(ev)

    def hold(self, t: float) -> list[Engagement]:
        """게임 창이 최소화돼 화면을 못 보는 동안 (main.py 의 idle 메시지).
        프레임이 안 와도 시간은 가므로, 최소화 직전에 끝난 교전은 여기서 닫아 돌려준다
        (돌아올 때까지 미루면 리플레이 버퍼에서 그 장면이 밀려난다)."""
        self._keep_time_forward(t)
        self.match.hold(t)
        return self._finalize_ready(now=t) if self.samples else []

    def _keep_time_forward(self, t: float) -> None:
        """시각이 뒤로 갔으면(시스템 시계 보정) 가진 기록을 통째로 같은 만큼 옮겨 새 시계에 맞춘다.
        안 옮기면 시계가 따라잡을 때까지 샘플이 전부 버려지고, 그동안 시계·판 기록은 순서가 섞인 채 쌓인다.
        옮긴 뒤 나가는 교전 시각은 앱의 지금 시각과 같은 기준이라 클립도 제자리에서 잘린다."""
        if self.last_t is not None and t <= self.last_t:
            self._shift_time(t - REBASE_STEP_SEC - self.last_t)
        self.last_t = t

    def _shift_time(self, d: float) -> None:
        for s in self.samples:
            s.t += d
            if s.k_shape_event is not None:
                s.k_shape_event += d
            if s.a_shape_event is not None:
                s.a_shape_event += d
        self.closed_until += d  # -inf 는 그대로
        self.swords_times = deque(x + d for x in self.swords_times)
        self.match_starts = deque((x + d for x in self.match_starts), maxlen=self.match_starts.maxlen)
        self.match_k = [(x + d, v) for x, v in self.match_k]
        self.match_tk = [(x + d, v) for x, v in self.match_tk]
        for ev in self.match_events:
            ev.t += d
        for part in (self.k_shape, self.a_shape, self.clock, self.match):
            part.shift(d)
        if self.match_ka is not None:
            self.match_ka.shift(d)

    def adopt_match(self, old: "Engine") -> None:
        """설정(화면 크기·좌표)이 바뀌어 엔진을 새로 만들 때 진행 중인 판을 이어받는다 (main.py configure).
        프레임 샘플은 넘기지 않는다 — 열린 교전은 옛 엔진이 flush 로 이미 내보냈다."""
        self.match = old.match
        self.match_events = old.match_events
        self.match_k, self.match_tk = old.match_k, old.match_tk
        self.match_ka = old.match_ka
        self.match_starts = old.match_starts
        self.last_t = old.last_t

    def end_match(self, reason: str) -> list[Engagement]:
        """화면 밖 신호로 판 끝 (게임 로그의 로비 복귀). 판 끝 이벤트를 match_events 에 넣고,
        열린 교전 구간은 지금까지 분량으로 바로 닫아 돌려준다 — 다음 프레임이 언제 올지 모르므로."""
        events = self.match.end_now(reason)
        if not events:
            return []
        self._apply_match_events(events)
        self.close_on_match_end = False
        return self._finalize_ready(now=math.inf) if self.samples else []

    def native_crop(self, frame: np.ndarray, name: str, size: tuple[int, int] | None = None) -> np.ndarray | None:
        """기준 크기로 키우지 않은 원래 크기 조각 (없는 ROI 면 None)."""
        box = self.profile.rois.get(name)
        if not box:
            return None
        x0, y0, x1, y1 = box
        piece = frame[y0:y1, x0:x1]
        if size and (piece.shape[1], piece.shape[0]) != size:
            piece = cv2.resize(piece, size, interpolation=cv2.INTER_AREA)
        return piece

    def read_combat(self, frame: np.ndarray) -> bool | None:
        """이 프레임 하나만 본 판정. None = 배지가 안 보임(로비·로딩·암전), True = 밝은 칼, False = 그 밖.
        칼이 깜빡이므로 실제 교전 판정은 analyze() 가 HOLD_SEC 동안 이어 준다."""
        present = read_badge(self.profile.crop(frame, "badge"))
        score = self.swords.score(badge_patch(frame, self.profile.rois["badge"]))
        if score >= self.swords.threshold * 1.5:
            return True  # 칼이 뚜렷하면 링 색과 관계없이 교전
        if present is None:
            return None
        return score >= self.swords.threshold

    # ---------- 실시간 처리 ----------
    def push(self, sample: Sample) -> list[Engagement]:
        if self.samples and sample.t <= self.samples[-1].t:
            return []  # 순서가 뒤집힌 프레임은 버림
        self.samples.append(sample)
        while self.samples and self.samples[0].t < sample.t - HISTORY_SEC:
            self.samples.popleft()
        if self.close_on_match_end:
            self.close_on_match_end = False
            return self._finalize_ready(now=math.inf)  # 판 끝: 열린 교전을 지금까지 분량으로 닫음 (판 끝 이벤트보다 먼저 나감)
        return self._finalize_ready(now=sample.t)

    def flush(self) -> list[Engagement]:
        """감지 종료 시: 아직 열려 있는 구간도 지금까지 분량으로 닫는다."""
        if not self.samples:
            return []
        return self._finalize_ready(now=math.inf)

    def _finalize_ready(self, now: float) -> list[Engagement]:
        samples = list(self.samples)
        if self.spectate:
            self._mark_watch(samples)
        window = [
            # 관전 화면은 배지가 없어도 '교전 아님/팀원 교전'으로 확정 (None 으로 두면 죽기 직전 상태가 관전 내내 이어진다)
            (s.t, (s.team_trigger if s.spectating else None) if s.combat is None else (s.combat or s.team_trigger))
            for s in samples
            if s.t > self.closed_until
        ]
        if not window:
            return []
        out: list[Engagement] = []
        # 프레임이 오래 끊긴 곳에서 나눠 따로 구간을 만든다 (끊긴 곳이 없으면 전체가 한 덩어리 = 예전과 같음)
        chunks: list[list[tuple[float, bool | None]]] = [[window[0]]]
        for prev, cur in zip(window, window[1:]):
            if cur[0] - prev[0] > FRAME_GAP_SEC:
                chunks.append([])
            chunks[-1].append(cur)
        for ci, chunk in enumerate(chunks):
            # 뒤가 오래 끊겼으면(다음 덩어리가 있거나, 마지막 샘플 뒤로 프레임이 안 옴) 이 덩어리의 구간은 더 이어지지 않는다
            cut = ci < len(chunks) - 1 or now - chunk[-1][0] > FRAME_GAP_SEC
            waiting = False
            for start, end in to_intervals(chunk):
                after = sum(1 for t, _ in chunk if t > end)
                # 뒤에 False 가 GAP_FILL 보다 많이 와야 더는 이어붙지 않는다 (to_intervals 규칙 2)
                closed = after > GAP_FILL_SAMPLES or cut or now == math.inf
                if not closed or now < end + SETTLE_SEC:
                    waiting = True
                    break
                # 유지로 늘어난 꼬리는 잘라 '마지막으로 칼이 보인 시점'을 구간 끝으로 (원본 의미 유지)
                seen = [s.t for s in samples if start <= s.t <= end and (s.swords or s.team_trigger)]
                g = self._score(samples, start, seen[-1] if seen else end)
                # 처리 완료 지점은 자르기 전 끝 (꼬리 샘플이 새 구간으로 다시 잡히지 않게)
                self.closed_until = max(g.end, end)
                if self._is_lobby(samples, start, end):
                    self.lobby_skipped.append(g)  # 대기로비에서 손 푸는 싸움 — 본게임 아님
                    self._note_interval(g, "lobby")
                    continue
                if "teammate_only" in g.signals and "enemy_visible" not in g.signals:
                    self._note_interval(g, "teammate_no_enemy")
                    continue  # 팀원 교전은 적이 충분히 보였을 때만 (한 프레임 잡음 방지)
                self._note_interval(g, "emitted")
                g.live_start = self._live_start(samples, g.start)
                out.append(g)
            if waiting:
                break
        return out

    def _mark_watch(self, samples: list[Sample]) -> None:
        """죽어 있는 동안 팀원 전투 링 + 적 체력바가 같이 보인 샘플을 팀원 교전으로 표시한다.
        부활 대기인지는 초상화 밝기(사망 구간)로 보는데, 사망 구간은 5초 넘게 어두워야 확정되므로 뒤늦게 거슬러 표시된다
        (구간은 끝나고 SETTLE_SEC 뒤에 닫히므로 그 전에 이어진다)."""
        cand = [s for s in samples if not s.watch and s.t > self.closed_until and s.team_combat and s.enemy_any and not s.enemy_teams]
        if not cand:
            return
        deaths: list[tuple[float, float]] | None = None
        for s in cand:
            if s.spectating:
                dead = s.lobby is False
            else:
                if deaths is None:
                    faces = [FaceStat(t=x.t, value=x.face_value, sat=x.face_sat) for x in samples if x.face_value is not None and x.face_sat is not None]
                    deaths = real_deaths(detect_death(faces))
                dead = any(d0 - DEATH_LEAD_SEC <= s.t <= d1 for d0, d1 in deaths)
            if dead:
                s.watch = True
                s.enemy_teams = s.enemy_any
                s.team_trigger = not s.combat

    def _note_interval(self, g: Engagement, status: str) -> None:
        if self.match_ka is not None:
            self.match_ka.add_interval(g.start, g.end, status)

    @staticmethod
    def _is_lobby(samples: list[Sample], start: float, end: float) -> bool:
        flags = [s.lobby for s in samples if start <= s.t <= end and s.lobby is not None]
        return bool(flags) and sum(flags) / len(flags) >= LOBBY_RATIO

    @staticmethod
    def _live_start(samples: list[Sample], start: float) -> float | None:
        """교전 시작 전(또는 시작할 때) 마지막 대기로비가 끝난 시각. 샘플에 대기로비가 없으면 None.
        판 시작 이벤트는 15초 늦게 와서 첫 교전이 먼저 나갈 수 있으므로, 이미 가진 시계 기록에서 바로 찾는다.
        그때그때 이 교전 바로 앞의 대기로비를 보므로 이전 판의 시작 시각이 섞이지 않는다."""
        last = next((i for i in range(len(samples) - 1, -1, -1) if samples[i].t <= start and samples[i].lobby), None)
        if last is None:
            return None
        live = next((s.t for s in samples[last + 1 :] if s.lobby is False), None)
        if live is None:
            return None
        # 시계가 잠깐 안 보이는 사이 교전이 시작됐으면 교전 시작까지만 (교전 장면은 자르지 않음)
        return min(live, start) if samples[last].t < start else live

    def _score(self, samples: list[Sample], start: float, end: float) -> Engagement:
        # 숫자는 이 교전이 속한 판의 판독만 본다. 앞 판을 K 5 로 끝내면 그 샘플이 창에 남아 있는 동안
        # 새 판의 0→1→2 가 '줄어든 값'으로 버려져 킬이 안 세어졌다. 경계는 화면으로 확인한 판 시작만 쓰고,
        # 교전의 집계 범위(시작 - 여유) 안에 걸친 경계는 쓰지 않는다 (경계 앞에서 오른 킬을 잃지 않게)
        bound = max((b for b in self.match_starts if b <= start - TAG_TOLERANCE_SEC), default=-math.inf)
        counted = [s for s in samples if s.t >= bound]
        k_events = to_events([(s.t, s.k) for s in counted], "K")
        a_events = to_events([(s.t, s.a) for s in counted], "A")
        tk_events = to_events([(s.t, s.tk) for s in counted], "TK")
        # 본보기가 없을 때: 글자 모양 변화 시각 (변화마다 +1)
        k_shape = [s.k_shape_event for s in samples if s.k_shape_event is not None]
        a_shape = [s.a_shape_event for s in samples if s.a_shape_event is not None]

        # 배지가 꺼진 뒤 곧 결착이 나면 구간 끝을 그 시점까지 늘림 (원본 TRAILING_KILL_EXTEND_SEC)
        ext_end = max(
            [end]
            + [e.t for e in k_events + a_events + tk_events if e.delta > 0 and end < e.t <= end + TRAILING_KILL_EXTEND_SEC]
            + [t for t in k_shape + a_shape if end < t <= end + TRAILING_KILL_EXTEND_SEC]
        )

        def near(t: float, tol: float) -> bool:
            return start - tol <= t <= ext_end + tol

        k_delta = sum(e.delta for e in k_events if near(e.t, TAG_TOLERANCE_SEC))
        a_delta = sum(e.delta for e in a_events if near(e.t, TAG_TOLERANCE_SEC))
        ka_source = "templates" if self.ka_templates else None
        if not self.ka_templates:
            k_delta = sum(1 for t in k_shape if near(t, TAG_TOLERANCE_SEC))
            a_delta = sum(1 for t in a_shape if near(t, TAG_TOLERANCE_SEC))
            ka_source = "shape" if k_delta or a_delta else None
        tk_delta = sum(e.delta for e in tk_events if near(e.t, TAG_TOLERANCE_SEC))
        # 킬·어시 숫자가 오른 시각 (앱이 타임라인에 점으로 찍는다). 위에서 센 것과 같은 범위, 한 번에 2 오르면 두 번
        if self.ka_templates:
            kill_times = [e.t for e in k_events if e.delta > 0 and near(e.t, TAG_TOLERANCE_SEC) for _ in range(e.delta)]
            assist_times = [e.t for e in a_events if e.delta > 0 and near(e.t, TAG_TOLERANCE_SEC) for _ in range(e.delta)]
        else:
            kill_times = [t for t in k_shape if near(t, TAG_TOLERANCE_SEC)]
            assist_times = [t for t in a_shape if near(t, TAG_TOLERANCE_SEC)]

        # 사망: 최근 HISTORY_SEC 동안의 초상화 밝기/채도 중앙값 대비 하락 (원본 detect_death)
        face_stats = [
            FaceStat(t=s.t, value=s.face_value, sat=s.face_sat)
            for s in samples
            if s.face_value is not None and s.face_sat is not None
        ]
        death_ranges = real_deaths(detect_death(face_stats))
        # 사망 화면(초상화 어두워짐)은 배지가 꺼진 뒤 몇 초 늦게 시작한다 (실제 녹화본: 배지 끝 +2.5초).
        # 원본의 팀원 사망 연결처럼 구간 끝 뒤 DEATH_LINK_SEC 까지 시작한 사망을 이 교전의 사망으로 본다.
        died = any(start <= d1 and d0 <= ext_end + DEATH_LINK_SEC for d0, d1 in death_ranges)

        teammate_deaths = new_deaths([(s.t, list(s.dead_teammates)) for s in samples if s.dead_teammates is not None])
        team_deaths = sum(1 for t, _ in teammate_deaths if near(t, DEATH_LINK_SEC))

        in_range = [s for s in samples if start <= s.t <= ext_end and s.team_combat is not None]
        team_ratio = sum(1 for s in in_range if s.team_combat) / len(in_range) if in_range else 0.0

        seen_enemy = [s for s in samples if start <= s.t <= ext_end and s.enemy_teams]
        enemy_visible = len(seen_enemy) >= ENEMY_MIN_SAMPLES
        # 팀원 사망은 내 화면에 적이 보였을 때만 점수로 — 적이 안 보이면 팀원이 다른 곳(동물·다른 교전)에서 죽은 것.
        # 2026-12-09 사용자 판정: '교전 아님' 6개 중 팀원 사망 5개 모두 적 0~1샘플, '교전 맞음'은 적이 보임
        scored_team_deaths = team_deaths if enemy_visible else 0
        interval = CombatInterval(
            start=start,
            end=ext_end,
            tags=frozenset(),
            k_delta=k_delta,
            a_delta=a_delta,
            died=died,
            day_night=None,
            confidence=1.0,
            teammate_deaths=scored_team_deaths,
        )
        pvp = score_interval(interval, self.weights)
        signals = list(pvp.signals)
        if tk_delta > 0:
            signals.append("team_kill_delta")
        if team_ratio > 0:
            signals.append("teammate_in_combat")
        score = pvp.score
        if team_ratio >= TEAM_FIGHT_RATIO:
            signals.append("team_fight")
            score = max(score, self.weights["team_fight"])
        if team_deaths and not enemy_visible:
            signals.append("teammate_death_far")  # 기록만 (점수 없음)
        teams = sorted(frozenset().union(*(s.enemy_teams for s in seen_enemy))) if seen_enemy else []
        if enemy_visible:
            signals.append("enemy_visible")
            score = max(score, self.weights["enemyVisible"])
        if not any(s.swords for s in samples if start <= s.t <= end):
            signals.append("teammate_only")  # 내 배지 없이 팀원만 싸운 구간
        if any(s.watch for s in samples if start <= s.t <= ext_end):
            signals.append("spectate")  # 죽어 있는 동안 본 팀원 교전이 들어 있음 (앱이 "관전" 표시)
        extra: dict = {"enemy_samples": len(seen_enemy), "enemy_teams": teams}
        if ka_source:
            extra["ka_source"] = ka_source
        if kill_times:
            extra["kill_times"] = [round(t, 2) for t in sorted(kill_times)]
        if assist_times:
            extra["assist_times"] = [round(t, 2) for t in sorted(assist_times)]
        return Engagement(
            start=start,
            end=ext_end,
            badge_end=end,
            score=score,
            signals=signals,
            k_delta=k_delta,
            a_delta=a_delta,
            tk_delta=tk_delta,
            died=died,
            teammate_deaths=team_deaths,
            team_combat_ratio=round(team_ratio, 3),
            counters_available=self.counters_available,
            extra=extra,
        )
