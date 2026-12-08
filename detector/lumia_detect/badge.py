# Vendored from https://github.com/NCookies/lumia-briefing-room (MIT License)
# commit d063c419eb89360efca6c935218debe89966f2a9 - src/lumia_briefing_room/detect/badge.py
# Copyright (c) 2026 Lumia Briefing Room contributors. See vendor/lumia-briefing-room/LICENSE.
# Change: import paths only (lumia_briefing_room.detect -> lumia_detect).

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from lumia_detect.color import channel_stats, count, vivid_mask

V_MIN = 90
S_MIN = 60
ORANGE_MIN = 100
PRESENT_MIN = 250


@dataclass(frozen=True)
class BadgeColorCounts:
    orange: int
    yellow: int
    blue: int
    green: int = 0


def classify_badge(rgb: np.ndarray) -> BadgeColorCounts:
    """SPEC §2.7: 배지 ROI의 선명한 픽셀을 색 계열별로 센다.

    주황 = V≥90 AND S≥60 AND R>B+60 AND R≥G AND G<R*0.80  (교전 중)
    노랑 = V≥90 AND S≥60 AND R>B+60 AND G≥R*0.80          (평상시, 노랑 배지)
    파랑 = V≥90 AND S≥60 AND B>R+40                        (평상시, 파랑 배지)
    초록 = V≥90 AND S≥60 AND G>R+40 AND G>B+20              (평상시, 레벨 숫자 원. 다시보기 방송에서 확인)
    """
    stats = channel_stats(rgb)
    vivid = vivid_mask(stats, v_min=V_MIN, s_min=S_MIN)
    warm = vivid & (stats.r > stats.b + 60)
    orange = warm & (stats.r >= stats.g) & (stats.g < stats.r * 0.80)
    yellow = warm & (stats.g >= stats.r * 0.80)
    blue = vivid & (stats.b > stats.r + 40)
    green = vivid & (stats.g > stats.r + 40) & (stats.g > stats.b + 20)
    return BadgeColorCounts(
        orange=count(orange), yellow=count(yellow), blue=count(blue), green=count(green)
    )


def read_badge(rgb: np.ndarray) -> bool | None:
    """교전 중이면 True, 평상시면 False, 배지가 안 보이면(로비/암전) None."""
    counts = classify_badge(rgb)
    total = counts.orange + counts.yellow + counts.blue + counts.green
    if total < PRESENT_MIN:
        return None
    return counts.orange >= ORANGE_MIN
