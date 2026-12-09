# Vendored from https://github.com/NCookies/lumia-briefing-room (MIT License)
# commit d063c419eb89360efca6c935218debe89966f2a9 - src/lumia_briefing_room/detect/types.py
# Copyright (c) 2026 Lumia Briefing Room contributors. See vendor/lumia-briefing-room/LICENSE.
# Change: import paths only (lumia_briefing_room.detect -> lumia_detect).

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np


@dataclass(frozen=True)
class FrameState:
    """세그먼트 하나에서 읽은 프레임별 원시 판독값. (plan.md §4)

    combat/day_night 은 None 이면 판독 불가(로비·암전 등)다.
    face_value/face_sat 은 사망 검출을 위해 매치 전체를 모아 나중에 판단한다.
    cobalt_face_value/cobalt_face_sat 은 코발트 전용 얼굴 ROI(배틀로얄과 자리가 다르다,
    실측 2026-09-29) 판독값 - game_mode 를 프레임 단위로는 아직 모르므로 둘 다 재둔다.
    """

    t: float
    combat: bool | None
    face_value: float | None
    face_sat: float | None
    k: int | None
    a: int | None
    day_night: str | None
    spectating: bool | None = None
    dead_teammates: tuple[int, ...] | None = None
    region: str | None = None
    enemy_rings: int | None = None
    game_day: int | None = None
    team_combat: bool | None = None
    ally_rings: int | None = None
    clock_zero: bool | None = None
    ultimate_blue: float | None = None
    ultimate_locked: bool | None = None
    tk: int | None = None
    cobalt_phase: int | None = None
    cobalt_face_value: float | None = None
    cobalt_face_sat: float | None = None
    select_screen: bool | None = None
    select_practice: bool | None = None


@dataclass(frozen=True)
class CombatInterval:
    start: float
    end: float
    tags: frozenset[str]
    k_delta: int
    a_delta: int
    died: bool
    day_night: str | None
    confidence: float
    teammate_deaths: int = 0
    region: str | None = None
    enemy_ring_mean: float | None = None
    game_day: int | None = None
    ultimate_delta: float | None = None
    team_combat_unreliable: bool = False
    cobalt_phase: int | None = None


@dataclass(frozen=True, eq=False)
class PortraitCrops:
    """캐릭터 선택/루트 선택 화면에서 자른 초상화 3장. 이미지라 값 비교는 하지 않는다.

    `source`: 어느 화면에서 잘랐는지(`detect/portrait.py` 의 `PORTRAIT_SOURCE_*`, 옛 관전 판정 경로는 None)."""

    me: np.ndarray
    teammate1: np.ndarray
    teammate2: np.ndarray
    source: str | None = None


@dataclass(frozen=True)
class MatchDetection:
    intervals: list[CombatInterval]
    k_final: int | None
    a_final: int | None
    gaps: list[tuple[float, float]]
    source_incomplete: bool
    spectator_ranges: list[tuple[float, float]] = field(default_factory=list)
    teammate_deaths: list[tuple[float, int]] = field(default_factory=list)
    game_mode: str = "battle_royale"
    markers: list[tuple[float, str]] = field(default_factory=list)
