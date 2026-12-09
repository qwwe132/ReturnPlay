"""화면 속 캐릭터 머리 위 체력바로 '적 플레이어가 보이는지' 판단한다 (ReturnPlay 자체 코드).

체력바 왼쪽의 레벨 상자(어두운 사각형 + 흰 숫자)를 찾고, 오른쪽 바 색을 게임 기본 색과 비교한다.
- 플레이어 레벨 상자는 1080p 기준 약 22x25px, 몬스터는 약 18x17px → 크기로 몬스터를 거른다
  (몬스터 기본 색이 팀1 색과 같은 빨강이라 색만으로는 못 가른다)
- 바 색: 자신(초록)·아군(파랑) = 아군, 팀1~8 색 = 적, 환경 오브젝트(황갈색) = 무시
- 색은 게임 설정 → 색상 커스텀의 **기본값** 기준. 바꾼 색은 아직 지원하지 않는다.

2026-12-09 실측 (PvP 교전 클립 80개, 체력바 1960개): 킬·어시가 오른 교전 25/25 에서 적이 보였고,
증거 없는 교전(대부분 사냥)은 3/25 만 보였다.
"""
from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

# 게임 기본 색 (RGB, 게임 설정 화면에서 뽑은 값)
PALETTE: dict[str, tuple[int, int, int]] = {
    "self": (65, 203, 29),
    "ally": (23, 140, 215),
    "env": (214, 175, 114),
    "t1": (190, 33, 61),  # 몬스터 기본 색도 이것
    "t2": (198, 111, 41),
    "t3": (195, 157, 39),
    "t4": (208, 183, 148),
    "t5": (224, 127, 145),
    "t6": (198, 59, 160),
    "t7": (163, 73, 98),
    "t8": (204, 198, 239),
}
ALLY = frozenset({"self", "ally"})
IGNORE = frozenset({"env"})
MAX_COLOR_DIST = 70.0  # 가장 가까운 기본 색과 이보다 멀면 판단 안 함

# 1080p 기준 플레이어 레벨 상자 크기 (몬스터 상자는 더 작아 여기서 빠진다)
BOX_W = (19, 26)
BOX_H = (23, 31)
DARK = 45  # 상자 안쪽 어두운 부분
BAR_LEN = 96  # 상자 오른쪽으로 볼 바 길이
MIN_FILL_PX = 15  # 바 색을 정할 최소 픽셀 (체력이 거의 없으면 판단 안 함)


@dataclass(frozen=True)
class Bar:
    team: str  # PALETTE 키
    x: int
    y: int

    @property
    def enemy(self) -> bool:
        return self.team not in ALLY and self.team not in IGNORE


def _hud(x: int, y: int) -> bool:
    """1080p 화면의 HUD 자리(상단 정보·하단 스킬바·미니맵·오른쪽 위 아이템 칸·스킬바 위 버프 아이콘 줄).
    버프 아이콘의 숫자 칸이 레벨 상자처럼 보여 오탐이 났다 (2026-12-09 재채점·판정 리포트). 버프 줄 수에 따라 위로 올라온다."""
    return (
        y < 130 or y > 950 or (x > 1640 and y > 700) or (x > 1580 and y < 260)
        or (600 <= x <= 860 and 800 <= y <= 950)
    )


def _nearest(rgb: np.ndarray) -> str | None:
    best, dist = None, MAX_COLOR_DIST
    for name, c in PALETTE.items():
        d = float(np.linalg.norm(rgb - np.array(c, np.float32)))
        if d < dist:
            best, dist = name, d
    return best


def read_bars(frame_rgb: np.ndarray) -> list[Bar]:
    """RGB 프레임(16:9)에서 플레이어 체력바를 찾아 팀 색으로 분류한다."""
    h, w = frame_rgb.shape[:2]
    if h != 1080:
        frame_rgb = cv2.resize(frame_rgb, (round(w * 1080 / h), 1080), interpolation=cv2.INTER_AREA)
    gray = cv2.cvtColor(frame_rgb, cv2.COLOR_RGB2GRAY)
    n, _, stats, _ = cv2.connectedComponentsWithStats((gray < DARK).astype(np.uint8), connectivity=8)
    bars: list[Bar] = []
    for i in range(1, n):
        x, y, bw, bh, area = (int(v) for v in stats[i])
        if not (BOX_W[0] <= bw <= BOX_W[1] and BOX_H[0] <= bh <= BOX_H[1]):
            continue
        if area < 0.55 * bw * bh or _hud(x, y):
            continue
        inner = gray[y + 3:y + bh - 3, x + 3:x + bw - 3]
        if inner.size == 0 or (inner > 150).mean() < 0.06:
            continue  # 숫자가 없으면 레벨 상자가 아님
        cy = y + bh // 2
        band = frame_rgb[cy - 6:cy + 6, x + bw + 4:x + bw + 4 + BAR_LEN]
        if band.shape[1] < BAR_LEN // 2:
            continue
        hsv = cv2.cvtColor(band, cv2.COLOR_RGB2HSV)
        v = hsv[..., 2]
        fill = v > 100
        if (v < 40).mean() + fill.mean() < 0.6:
            continue  # 바처럼 생기지 않음 (어두운 빈칸 + 색 칸이 대부분이어야)
        if fill.sum() < MIN_FILL_PX:
            continue
        team = _nearest(np.median(band[fill].astype(np.float32), axis=0))
        if team:
            bars.append(Bar(team=team, x=x, y=y))
    return bars


def enemy_teams(bars: list[Bar]) -> frozenset[str]:
    return frozenset(b.team for b in bars if b.enemy)
