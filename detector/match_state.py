"""화면만 보고 판(한 경기) 시작·끝을 정한다. 게임 프로그램이 켜진 채 여러 판을 해도 판마다 나뉜다.

판 시작: 본게임 HUD — 상단 시계가 움직이는(대기로비는 시계가 멈춰 있음) 상태가 START_SEC 이어지면.
  배지는 보지 않는다: 코발트 프로토콜 같은 모드는 배지가 거의 안 잡혀 판 시작이 9분 늦었다 (2일차 VOD g11).
판 끝 (먼저 오는 것):
  1) 결과 화면·순위표의 "나가기" 버튼 (EXIT_SCORE 이상이 EXIT_CONFIRM 샘플 연속)
  2) 대기로비처럼 시계가 멈춤 (다음 판 대기로비로 바로 들어간 경우)
  3) HUD(배지·시계)가 GONE_SEC 동안 전혀 안 보임 (결과 화면을 놓쳤거나 게임 밖 화면)
  4) 앱이 게임 로그에서 로비 복귀([LOADING][LOBBY])를 보고 end_now("game_log") 를 부름
     — 전체화면 게임을 알트탭해 결과 화면을 안 본 경우 화면 신호가 하나도 안 온다
게임 창이 최소화된 동안은 화면이 마지막 장면에서 멈춰 있어 hold() 로 판을 그대로 둔다 (판 끝은 4나 게임 종료로).
끝 시각은 마지막으로 본게임 HUD 를 본 때 (결과 화면이 뜬 시각이 아니라 실제 플레이가 끝난 때).

값은 실제 녹화본(video.mp4 한 판, 다른 사람 방송 녹화 여러 판)에서 맞췄다 — docs/DEVELOPMENT.md "판 나누기" 참고.
"""
from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from typing import Any

from hud_signals import MIN_INK

START_SEC = 15.0  # 본게임 HUD 가 이만큼 이어져야 판 시작 (대기로비 시작 직전 시계가 ~10초 움직임)
START_WINDOW_SEC = 20.0  # 이 창 안에서 본게임 샘플 비율로 판단
START_RATIO = 0.7
EXIT_SCORE = 0.6
EXIT_CONFIRM = 2
GONE_SEC = 90.0  # 사망 후 부활 대기(25~30초)·관전 전환보다 충분히 길게


@dataclass
class MatchEvent:
    kind: str  # "start" | "end"
    t: float
    reason: str  # start: "hud" / end: "result" | "lobby" | "hud_gone" | "game_log" | "flush"
    # end 만: 이 판에서 마지막으로 확정된 HUD K(내 킬)·TK(팀 킬). 숫자 본보기가 없거나 못 읽었으면 None
    k: int | None = None
    tk: int | None = None
    # end 만: 놓친 교전 지표 (match_metrics.MatchKA). 판 시작을 못 본 판이면 None
    ka: Any = None

    def to_json(self) -> dict:
        out = {"event": self.kind, "t": self.t, "reason": self.reason}
        if self.k is not None:
            out["k"] = self.k
        if self.tk is not None:
            out["tk"] = self.tk
        if self.ka is not None:
            out["ka"] = self.ka.to_json()
        return out


class MatchTracker:
    def __init__(self) -> None:
        self.in_match = False
        self.start_t: float | None = None
        self.last_live: float | None = None  # 마지막 본게임 HUD 샘플
        self.last_hud: float | None = None  # 배지나 시계가 보인 마지막 샘플
        self.recent: deque[tuple[float, bool]] = deque()  # (t, live) 시작 판단용
        self.exit_run = 0

    def update(self, t: float, badge: bool | None, clock_ink: int, clock_state: bool | None, exit_score: float) -> list[MatchEvent]:
        """badge: None = 배지 안 보임, clock_state: True 로비(멈춤) / False 본게임(움직임) / None 모름."""
        hud = badge is not None or clock_ink >= MIN_INK
        live = clock_state is False
        if hud:
            self.last_hud = t
        if live:
            self.last_live = t
        self.exit_run = self.exit_run + 1 if exit_score >= EXIT_SCORE and not live else 0

        if not self.in_match:
            self.recent.append((t, live))
            while self.recent and self.recent[0][0] < t - START_WINDOW_SEC:
                self.recent.popleft()
            lives = [x for x, ok in self.recent if ok]
            if lives and t - lives[0] >= START_SEC - 0.01 and len(lives) >= START_RATIO * len(self.recent):
                self.in_match = True
                self.start_t = lives[0]
                self.recent.clear()
                return [MatchEvent("start", lives[0], "hud")]
            return []

        if self.exit_run >= EXIT_CONFIRM:
            return [self._end("result")]
        if clock_state is True:
            return [self._end("lobby")]
        if self.last_hud is not None and t - self.last_hud >= GONE_SEC:
            return [self._end("hud_gone")]
        return []

    def hold(self, t: float) -> None:
        """게임 창이 최소화돼 화면을 못 보는 동안: 판을 그대로 둔다 (HUD 사라짐으로 끝내지 않고, 판 시작도 이어 세지 않음)."""
        if self.in_match:
            self.last_hud = t
        self.exit_run = 0
        self.recent.clear()

    def shift(self, d: float) -> None:
        """가진 시각을 d 만큼 옮긴다 (시각이 뒤로 갔을 때 — engine._keep_time_forward)."""
        self.start_t = None if self.start_t is None else self.start_t + d
        self.last_live = None if self.last_live is None else self.last_live + d
        self.last_hud = None if self.last_hud is None else self.last_hud + d
        self.recent = deque((t + d, live) for t, live in self.recent)

    def end_now(self, reason: str) -> list[MatchEvent]:
        """화면 밖 신호(게임 로그의 로비 복귀)로 열린 판을 닫는다. 열린 판이 없으면 빈 목록."""
        return [self._end(reason)] if self.in_match else []

    def flush(self) -> list[MatchEvent]:
        """감지 중지(게임 종료) 시 열린 판을 닫는다."""
        return [self._end("flush")] if self.in_match else []

    def _end(self, reason: str) -> MatchEvent:
        end = self.last_live if self.last_live is not None and self.start_t is not None and self.last_live >= self.start_t else self.start_t
        self.in_match = False
        self.start_t = None
        self.exit_run = 0
        self.recent.clear()
        return MatchEvent("end", float(end or 0.0), reason)
