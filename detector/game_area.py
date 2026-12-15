"""넓은 화면(21:9 등) 캡처 안에서 게임이 실제로 그려지는 가로 영역을 찾는다.

모니터는 21:9 인데 게임만 16:9 로 돌면 녹화 화면 가운데에 게임이, 양옆에는 검은 띠가 온다
(녹화 프로그램이 게임 화면을 비율을 지켜 가운데에 맞춘다). 이때 넓은 화면 좌표를 그대로 쓰면
가운데 기준(배지·초상화·시계)은 맞지만 오른쪽 끝 기준(TK·K·A, 팀원 초상화)은 검은 띠 폭만큼 어긋난다
(2026-12-15 사용자 판: 2560x1080 화면에 1920x1080 게임 → 죽은 뒤 팀원 교전을 못 읽음).

그래서 양옆 검은 띠를 재서 게임 영역만 잘라 내고, 그 폭에 맞는 좌표를 쓴다.
"""
from __future__ import annotations

import numpy as np

from engine import Profile

BLACK = 12  # 검은 띠의 밝기 상한 (JPEG 로 받아도 띠는 0 근처)
ROW_STEP = 8  # 열마다 이 간격의 행만 본다
MIN_BAND = 8  # 이보다 좁은 어두운 가장자리는 띠로 치지 않는다 (게임 화면 가장자리의 어두운 장면)
SIDE_TOL = 8  # 양쪽 띠 폭 차이 허용 (게임은 가운데에 온다)
SNAP = 12  # 게임 폭이 1920 에서 이만큼 안이면 16:9 로 본다 (가장자리가 어두운 장면)
SAME = 4  # 같은 폭으로 치는 차이
CONFIRM = 3  # 같은 폭이 이만큼 이어져야 바꾼다 (2fps 기준 1.5초)
BASE_W = 1920  # 16:9 게임의 폭 (넓은 화면은 세로 1080 으로 받는다)


def measure_width(frame: np.ndarray) -> int | None:
    """이 프레임에서 잰 게임 영역 폭. 판단할 수 없으면(전체가 어둡다, 띠가 한쪽으로 치우쳤다) None."""
    w = frame.shape[1]
    lit = np.flatnonzero(frame[::ROW_STEP].max(axis=(0, 2)) > BLACK)
    if lit.size == 0:
        return None
    left, right = int(lit[0]), w - 1 - int(lit[-1])
    if abs(left - right) > SIDE_TOL:
        return None
    band = min(left, right)
    if band < MIN_BAND:
        return w
    gw = w - 2 * band
    if gw < BASE_W - SNAP:
        return None  # 16:9 보다 좁은 화면: 로딩 그림·암전일 수 있어 판단하지 않는다
    if gw <= BASE_W + SNAP:
        return BASE_W
    return gw - gw % 2


class GameArea:
    """프레임을 게임 영역으로 잘라 그 폭에 맞는 Profile 과 함께 돌려준다."""

    def __init__(self, rois: dict[str, list[int]], base_rois: dict[str, list[int]] | None,
                 reference: dict[str, list[int]] | None, width: int):
        self.width = width
        self.rois = rois
        self.base_rois = base_rois if base_rois and width > BASE_W else None
        self.reference = reference
        self.full = Profile(rois, reference)
        self.profiles: dict[int, Profile] = {width: self.full}
        self.game_width = width
        self.candidate: int | None = None
        self.count = 0
        self.changed = False  # 방금 fit() 에서 게임 폭이 바뀌었는지

    def profile_for(self, gw: int) -> Profile:
        """폭 gw 인 게임 화면의 좌표: 16:9 좌표에서 넓은 화면 좌표 쪽으로 남는 가로 비율만큼 옮긴다
        (가운데 기준은 절반, 오른쪽 끝 기준은 전부 옮겨지는 규칙이 그대로 따라온다)."""
        if gw not in self.profiles:
            assert self.base_rois is not None
            k = (gw - BASE_W) / (self.width - BASE_W)
            rois = {}
            for name, (bx0, by0, bx1, by1) in self.base_rois.items():
                dx = round((self.rois[name][0] - bx0) * k) if name in self.rois else 0
                rois[name] = [bx0 + dx, by0, bx1 + dx, by1]
            self.profiles[gw] = Profile(rois, self.reference)
        return self.profiles[gw]

    def fit(self, frame: np.ndarray) -> tuple[np.ndarray, Profile]:
        self.changed = False
        if self.base_rois is None or frame.shape[1] != self.width:
            return frame, self.full
        gw = measure_width(frame)
        if gw is not None and abs(gw - self.game_width) > SAME:
            if self.candidate is not None and abs(gw - self.candidate) <= SAME:
                self.count += 1
            else:
                self.candidate, self.count = gw, 1
            if self.count >= CONFIRM:
                self.game_width, self.candidate, self.count = self.candidate, None, 0
                self.changed = True
        elif gw is not None:
            self.candidate, self.count = None, 0
        if self.game_width >= self.width:
            return frame, self.full
        x0 = (self.width - self.game_width) // 2
        return frame[:, x0:x0 + self.game_width], self.profile_for(self.game_width)
