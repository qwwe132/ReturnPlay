"""숫자 본보기·OCR 없이 HUD 모양만으로 읽는 신호.

- ShapeChange: K/A 칸의 흰 글자 모양이 '새 모양으로 안정'되면 값이 바뀐 것 (킬/어시 시점).
  숫자가 무엇인지는 모르므로 바뀔 때마다 +1 로 센다. 숫자 본보기가 생기면 엔진이 그걸로 대체한다.
- ClockStill: 상단 시계 글자가 오래 그대로면 대기로비 (본게임 시계는 매초 바뀜).
- exit_button_score: 결과 화면·순위표 아래 가운데 "나가기" 버튼 글자 (판 끝).
  참고 저장소(detect/result.py)는 결과 패널을 OCR 로 읽지만, 여기선 판 끝만 알면 되므로
  두 화면에 똑같이 나오는 버튼 글자 모양(흰 글자 58x19)을 템플릿으로 찾는다.

실제 녹화본(video.mp4, 23분)에서 맞춰 본 값:
  K 0→1 192.5초, A 0→1 406.5초, K 1→2 415.5초 (모두 교전 중), 사냥 중 변화 없음.
  대기로비 시계 00:00 이 수십 초 멈춤, 본게임 시계는 1초마다 바뀜.
"""
from __future__ import annotations

import sys
from collections import deque
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np

INK_MIN_VALUE = 190  # 흰 글자: 밝고
INK_MAX_SPREAD = 60  # 채도 낮음 (max-min)
MIN_INK = 8  # 이보다 글자 픽셀이 적으면 판독 불가 (가려짐·HUD 없음)
SAME_SHAPE = 0.25  # Dice 거리 이하면 같은 모양
CONFIRM_SAMPLES = 2  # 새 모양이 이만큼 연달아 보여야 '바뀜'
# 시계: 로비에서도 시계 칸 배경(반투명)에 밝은 바닥이 비치면 10초 안에 최대 37픽셀까지 달라진다 (2026-12-08 녹화).
# 본게임은 10초 안에 초 자리가 여러 번 바뀌어 최대 차이가 늘 100픽셀을 넘는다 (video.mp4, 2026-12-08 녹화)
CLOCK_STILL_MAX_PIXELS = 60
# 화면이 어두워지거나 밝아지는 중의 시계: 직전 글자 안쪽에만(95% 이상) 남고 글자 픽셀이 8% 넘게 줄어든 모양.
# 대기로비에서 시작 위치로 옮길 때(본게임 시작 6초 전) 이런 프레임이 하나 끼면 시계가 움직인 것으로 보여 시작이 6초 일러졌다
# (2026-12-12 14:55, fight_20261212_145605.mp4). 본게임에서 숫자가 바뀌면 새 글자가 옛 글자 밖으로 나와 여기 걸리지 않는다
FADE_INSIDE = 0.95
# 어두워지기 시작한 첫 프레임은 실제 녹화에서 86~90% 남음. 바로 앞과는 60픽셀 안쪽이어도 10초 안의 다른 프레임과는 넘을 수 있어 따로 본다
FADE_INK = 0.92
# 비교할 직전 글자가 시계다울 때만: 3초 안의 것이고 글자 픽셀이 시계만큼(실측 최대 약 480). 시계 칸이 통째로 하얘진 조각(1672)이
# 기준으로 남으면 뒤의 정상 시계가 모두 그 안쪽이라 계속 건너뛰게 된다
FADE_MAX_GAP_SEC = 3.0
CLOCK_MAX_INK = 700
# "나가기" 버튼: 결과 화면은 글자 위쪽이 y=968, 순위표는 987 → 둘 다 들어가게 넉넉히 (1080 기준)
EXIT_ROI_1080 = (880, 930, 1040, 1040)
EXIT_MIN_INK = 120  # 글자 픽셀이 이보다 적으면 버튼 없음


def ink_mask(rgb: np.ndarray) -> np.ndarray:
    c = rgb.astype(np.int16)
    mx, mn = c.max(axis=2), c.min(axis=2)
    return (mx >= INK_MIN_VALUE) & ((mx - mn) <= INK_MAX_SPREAD)


def shape_distance(a: np.ndarray, b: np.ndarray) -> float:
    """Dice 거리: 0 = 같은 모양, 1 = 전혀 안 겹침."""
    sa, sb = int(a.sum()), int(b.sum())
    if sa + sb == 0:
        return 0.0
    return 1.0 - 2.0 * int((a & b).sum()) / (sa + sb)


class ShapeChange:
    """한 칸(K 또는 A)의 글자 모양 변화 추적."""

    def __init__(self) -> None:
        self.stable: np.ndarray | None = None
        self.cand: list[tuple[float, np.ndarray]] = []

    def update(self, t: float, crop: np.ndarray | None) -> float | None:
        """새 모양으로 바뀐 것이 확정되면 바뀐 시각(새 모양이 처음 보인 샘플)을 돌려준다."""
        if crop is None:
            return None
        m = ink_mask(crop)
        if m.sum() < MIN_INK:
            return None
        if self.stable is not None and shape_distance(m, self.stable) <= SAME_SHAPE:
            self.cand = []
            return None
        if self.cand and shape_distance(m, self.cand[-1][1]) > SAME_SHAPE:
            self.cand = []  # 후보와도 다르면 배경 잡음 — 다시 시작
        self.cand.append((t, m))
        if len(self.cand) < CONFIRM_SAMPLES:
            return None
        first_t = self.cand[0][0]
        first = self.stable is None
        self.stable = self.cand[-1][1]
        self.cand = []
        return None if first else first_t  # 처음 본 모양은 기준일 뿐 변화가 아님

    def shift(self, d: float) -> None:
        """가진 시각을 d 만큼 옮긴다 (시각이 뒤로 갔을 때 — engine._keep_time_forward)."""
        self.cand = [(t + d, m) for t, m in self.cand]


def _is_fading(m: np.ndarray, prev: np.ndarray, gap: float) -> bool:
    if gap > FADE_MAX_GAP_SEC or int(prev.sum()) > CLOCK_MAX_INK:
        return False
    ink = int(m.sum())
    return ink <= FADE_INK * int(prev.sum()) and int((m & prev).sum()) >= FADE_INSIDE * ink


class ClockStill:
    """상단 시계가 still_sec 넘게 그대로인지 (대기로비)."""

    def __init__(self, still_sec: float = 10.0) -> None:
        self.still_sec = still_sec
        self.hist: deque[tuple[float, np.ndarray]] = deque()
        # 마지막 update 가 True 였으면, 그 판정에 쓴 '시계가 그대로였던' 구간의 시작 시각
        self.still_since: float | None = None
        # 지금 모양의 시계가 처음 보인 때 (시각, 글자). 사이에 시계가 안 보인 시간이 끼어도 이어진다 — 대기로비에서 설정 창을
        # 열면 화면이 어두워져 시계가 안 읽히고, 창을 닫은 몇 초만으로는 still_sec 를 못 채운다 (2026-12-16 19:29 클립)
        self.run: tuple[float, np.ndarray] | None = None

    def update(self, t: float, crop: np.ndarray | None) -> bool | None:
        """True = 로비(시계 멈춤), False = 본게임(시계 움직임), None = 아직 모름/시계 안 보임.

        대기로비가 막 뜬 뒤 약 10초는 기록에 로딩 화면이 섞여 있어 False 로 나온다 (2026-12-12 녹화, 세 판 모두).
        엔진은 True 가 나온 순간 still_since 까지 거슬러 로비로 고쳐 적는다."""
        self.still_since = None
        if crop is None:
            return None
        m = ink_mask(crop)
        if m.sum() < MIN_INK:
            return None  # 페이드 등으로 잠깐 안 보임 — 기록은 유지
        if self.hist and _is_fading(m, self.hist[-1][1], t - self.hist[-1][0]):
            return None  # 반쯤 어두워진 같은 시계 — 움직임으로 세지 않는다
        self.hist.append((t, m))
        while self.hist and self.hist[0][0] < t - self.still_sec:
            self.hist.popleft()
        if self.run is None or int((m ^ self.run[1]).sum()) > CLOCK_STILL_MAX_PIXELS:
            self.run = (t, m)
        if any(int((m ^ h).sum()) > CLOCK_STILL_MAX_PIXELS for _, h in self.hist):
            return False
        if len(self.hist) >= 2 and t - self.hist[0][0] >= self.still_sec - 1.0:
            self.still_since = self.hist[0][0]
            return True
        # 최근 기록만으로는 모자라도, 안 보이던 시간을 사이에 두고 같은 시계가 다시 보였으면 그동안 멈춰 있던 것
        # (본게임 시계는 1초마다 바뀌어 몇 초 뒤에 같은 모양으로 다시 보일 수 없다)
        if t - self.run[0] >= self.still_sec - 1.0:
            self.still_since = self.run[0]
            return True
        return None

    def shift(self, d: float) -> None:
        """가진 시각을 d 만큼 옮긴다 (시각이 뒤로 갔을 때 — engine._keep_time_forward)."""
        self.hist = deque((t + d, m) for t, m in self.hist)
        if self.run is not None:
            self.run = (self.run[0] + d, self.run[1])
        if self.still_since is not None:
            self.still_since += d


@lru_cache(maxsize=1)
def exit_template() -> np.ndarray:
    """detector/templates/exit_button.png (설치본은 PyInstaller 압축 해제 폴더)."""
    base = Path(getattr(sys, "_MEIPASS", Path(__file__).parent))
    # cv2.imread 는 한글 경로를 못 읽어서 바이트로 읽어 디코드
    path = base / "templates" / "exit_button.png"
    img = cv2.imdecode(np.fromfile(str(path), np.uint8), cv2.IMREAD_GRAYSCALE) if path.exists() else None
    if img is None:
        raise FileNotFoundError(path)
    return (img > 127).astype(np.float32)


def exit_button_score(crop: np.ndarray | None) -> float:
    """EXIT_ROI_1080 조각(RGB)에서 "나가기" 글자 모양과 가장 잘 맞는 정도 (0~1)."""
    if crop is None:
        return 0.0
    ink = ink_mask(crop)
    if int(ink.sum()) < EXIT_MIN_INK:
        return 0.0
    tmpl = exit_template()
    if ink.shape[0] < tmpl.shape[0] or ink.shape[1] < tmpl.shape[1]:
        return 0.0
    res = cv2.matchTemplate(ink.astype(np.float32), tmpl, cv2.TM_CCOEFF_NORMED)
    return float(max(0.0, res.max()))
