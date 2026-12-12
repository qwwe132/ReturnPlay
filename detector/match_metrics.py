"""판 하나의 K·A 증가가 교전 구간에 덮였는지 — 놓친 교전 자동 지표 (docs/beta-feedback-plan.md 2-0).

엔진의 프레임 샘플은 최근 HISTORY_SEC 만 남으므로, 판 동안 필요한 것만 가볍게 따로 모은다:
K·A 판독값(또는 글자 모양 변화 시각)과 샘플마다의 신호 몇 개(HUD 보임·배지 칼·적 보임·초상화·팀원 사망 칸).
판 끝에 K·A 증가 시각과 그 앞뒤 신호 요약을 만들고, 감지기가 닫은 교전 구간(내보냄/버림)과 맞춰 본다.
교전 구간은 판 끝 직후에 마지막 것이 닫히므로, 덮였는지는 보낼 때(to_json) 계산한다.
"""
from __future__ import annotations

from bisect import bisect_left, bisect_right
from dataclasses import dataclass

from lumia_detect.counter import to_events
from lumia_detect.teammate import new_deaths

# 놓친 증가 앞뒤로 신호를 볼 범위
SIGNAL_WINDOW_SEC = 10.0
# 한 판에 보낼 증가 수 상한 (이상한 판독으로 수백 개가 되는 것을 막음)
MAX_INCREMENTS = 100


@dataclass
class Rec:
    t: float
    hud: bool  # 내 배지가 보임 (로딩·암전·관전이 아님)
    badge: bool  # 교전 칼이 보임 (팀원 교전 조건 포함)
    enemy: bool  # 내 캐릭터와 같은 화면에 적 체력바
    face_v: float | None
    face_s: float | None
    dead: tuple[int, ...] | None  # 죽은 팀원 칸


class MatchKA:
    def __init__(self, start: float, tolerance: float) -> None:
        self.start = start
        self.tolerance = tolerance  # 교전 구간 앞뒤 여유 (engine.TAG_TOLERANCE_SEC, k_delta 를 세는 기준과 같음)
        self.k: list[tuple[float, int | None]] = []
        self.a: list[tuple[float, int | None]] = []
        self.k_shape: list[float] = []
        self.a_shape: list[float] = []
        self.recs: list[Rec] = []
        # 감지기가 닫은 교전 구간: (시작, 끝, 상태) 상태 = emitted(앱에 보냄) | lobby | teammate_no_enemy (버림)
        self.intervals: list[tuple[float, float, str]] = []
        self.increments: list[dict] | None = None

    def record(self, s, templates: bool) -> None:
        """엔진 analyze() 의 샘플 하나 (판 동안만)."""
        hud = s.combat is not None
        self.recs.append(Rec(
            t=s.t,
            hud=hud,
            badge=bool(s.swords or s.team_trigger),
            enemy=bool(s.enemy_teams),
            face_v=s.face_value,
            face_s=s.face_sat,
            dead=s.dead_teammates,
        ))
        if not hud:
            return
        if templates:
            self.k.append((s.t, s.k))
            self.a.append((s.t, s.a))
        if s.k_shape_event is not None:
            self.k_shape.append(s.k_shape_event)
        if s.a_shape_event is not None:
            self.a_shape.append(s.a_shape_event)

    def add_interval(self, start: float, end: float, status: str) -> None:
        self.intervals.append((start, end, status))

    def shift(self, d: float) -> None:
        """가진 시각을 d 만큼 옮긴다 (시각이 뒤로 갔을 때 — engine._keep_time_forward)."""
        self.start += d
        self.k = [(t + d, v) for t, v in self.k]
        self.a = [(t + d, v) for t, v in self.a]
        self.k_shape = [t + d for t in self.k_shape]
        self.a_shape = [t + d for t in self.a_shape]
        for r in self.recs:
            r.t += d
        self.intervals = [(s + d, e + d, st) for s, e, st in self.intervals]
        for inc in self.increments or []:
            inc["t"] += d

    @property
    def source(self) -> str:
        if any(v is not None for _, v in self.k + self.a):
            return "templates"
        if self.k_shape or self.a_shape:
            return "shape"
        return "none"

    def close(self, death_ranges: list[tuple[float, float]]) -> None:
        """판 끝: K·A 증가 시각과 앞뒤 신호 요약을 만든다. death_ranges = 이 판 샘플로 본 내 사망 구간."""
        if self.source == "templates":
            raw = [(e.t, "K", e.delta) for e in to_events(self.k, "K") if e.delta > 0]
            raw += [(e.t, "A", e.delta) for e in to_events(self.a, "A") if e.delta > 0]
        else:
            raw = [(t, "K", 1) for t in self.k_shape] + [(t, "A", 1) for t in self.a_shape]
        raw.sort()
        times = [r.t for r in self.recs]
        mate_deaths = [t for t, _ in new_deaths([(r.t, list(r.dead)) for r in self.recs if r.dead is not None])]
        out = []
        for t, field, delta in raw[:MAX_INCREMENTS]:
            lo, hi = t - SIGNAL_WINDOW_SEC, t + SIGNAL_WINDOW_SEC
            win = self.recs[bisect_left(times, lo):bisect_right(times, hi)]
            out.append({
                "field": field,
                "t": t,
                "at": round(t - self.start, 1),
                "delta": delta,
                "samples": len(win),
                "hud": sum(r.hud for r in win),
                "badge": sum(r.badge for r in win),
                "enemy": sum(r.enemy for r in win),
                "died": any(d0 <= hi and d1 >= lo for d0, d1 in death_ranges),
                "mateDeath": any(lo <= m <= hi for m in mate_deaths),
            })
        self.increments = out
        self.recs = []  # 다 썼으니 메모리에서 뺀다

    def to_json(self) -> dict:
        """덮였는지는 지금 계산 (판 끝 직후 닫힌 마지막 교전까지 들어간 뒤)."""
        tol = self.tolerance
        emitted = [(s, e) for s, e, st in self.intervals if st == "emitted"]
        dropped_counts: dict[str, int] = {}
        for _, _, st in self.intervals:
            if st != "emitted":
                dropped_counts[st] = dropped_counts.get(st, 0) + 1
        incs = []
        for inc in self.increments or []:
            t = inc["t"]
            covered = any(s - tol <= t <= e + tol for s, e in emitted)
            dropped = next((st for s, e, st in self.intervals if st != "emitted" and s - tol <= t <= e + tol), None)
            gaps = [max(s - t, t - e, 0.0) for s, e in emitted]
            incs.append({
                **inc,
                "covered": covered,
                "dropped": None if covered else dropped,
                "nearest": round(min(gaps), 1) if gaps else None,
            })
        return {
            "source": self.source,
            "intervals": len(emitted),
            "dropped": dropped_counts,
            "increments": incs,
        }
