"""화면 속 캐릭터 머리 위 체력바로 '적 플레이어가 보이는지' 판단한다 (ReturnPlay 자체 코드).

체력바 왼쪽의 레벨 상자(어두운 사각형 + 흰 숫자)를 찾고, 오른쪽 바 색을 게임 체력바 색과 비교한다.
- 플레이어 레벨 상자는 1080p 기준 약 22x25px, 몬스터는 약 18x17px → 크기로 몬스터를 거른다
  (몬스터 기본 색이 팀1 색과 같은 빨강이라 색만으로는 못 가른다)
- 바 색: 자신·아군 = 아군, 팀1~8 색 = 적, 환경 오브젝트·몬스터 = 무시
- 색은 게임 설정 → 색상 커스텀의 색약 간단 설정(기본값 / 적색약 / 녹색약 / 청색약)이나 맞춤 색.
  앱 설정 "게임 체력바 색"으로 고르고, 감지기는 palette_for() 로 만든 팔레트를 쓴다.

체력바 모양 (1080p, 레벨 상자 위쪽 기준 줄): 0~1 회색 테두리, 4~13 체력 칸, 16~19 보조 줄(흰색·노란색),
22~23 회색 테두리. 칸 안쪽 빈 곳은 거의 검정(밝기 40 미만)이다. 색은 체력 칸 줄에서만 읽는다
(보조 줄까지 섞으면 체력이 적은 아군 바를 흰 줄 때문에 팀8 색으로 읽었다, 2026-12-11).

2026-12-09 실측 (PvP 교전 클립 80개, 체력바 1960개): 킬·어시가 오른 교전 25/25 에서 적이 보였고,
증거 없는 교전(대부분 사냥)은 3/25 만 보였다.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import cv2
import numpy as np

RGB = tuple[int, int, int]

# 게임 색상 커스텀의 체력바 색 칸 (게임 화면 순서: 자신·아군·환경 오브젝트·몬스터·팀1~8)
KEYS: tuple[str, ...] = ("self", "ally", "env", "monster", "t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8")

# 게임 기본 색 (RGB, 게임 설정 화면에서 뽑은 값)
PALETTE: dict[str, RGB] = {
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

# 색약 간단 설정 (2026-12-11 사용자 스크린샷에서 뽑은 값, ROADMAP 6번 표). 셋은 팀2·팀7 만 다르다
_CB_COMMON: dict[str, RGB] = {
    "self": (58, 203, 29),
    "ally": (72, 236, 35),
    "env": (213, 175, 115),
    "t1": (190, 33, 60),
    "t3": (62, 38, 99),
    "t4": (82, 55, 21),
    "t5": (224, 127, 146),
    "t6": (23, 141, 215),  # 기본값의 아군 파랑과 같은 색
    "t8": (205, 198, 239),
}
PRESETS: dict[str, dict[str, RGB]] = {
    "default": PALETTE,
    "protan": {**_CB_COMMON, "t2": (13, 89, 143), "t7": (62, 59, 74)},  # 적색약
    "deutan": {**_CB_COMMON, "t2": (60, 121, 98), "t7": (62, 59, 74)},  # 녹색약
    "tritan": {**_CB_COMMON, "self": (57, 204, 29), "t2": (8, 57, 93), "t7": (115, 111, 135)},  # 청색약
}

ALLY = frozenset({"self", "ally"})
IGNORE = frozenset({"env", "monster"})
MAX_COLOR_DIST = 70.0  # 가장 가까운 팔레트 색과 이보다 멀면 판단 안 함
CHROMA_RATIO = 0.5  # 잰 색의 색기(최대-최소)가 팔레트 색의 이 비율보다 낮으면 판단 안 함 (무채색 오탐)
ACHROMA = 24.0  # 색기가 이보다 낮은데 어느 팀도 아니면 체력바가 아닌 것으로 봄 (흰 테두리 채집물 등) — 맞춤 색 안내 집계에서 뺀다

# 1080p 기준 플레이어 레벨 상자 크기 (몬스터 상자는 더 작아 여기서 빠진다)
BOX_W = (19, 26)
BOX_H = (23, 31)
DARK = 45  # 상자 안쪽 어두운 부분
# 레벨 상자 테두리는 팀 색이다. 테두리가 짙으면(회색값 60 미만, 색약 프리셋의 팀2·팀3) DARK 에 걸려 상자 안쪽이
# 바깥 검은 윤곽선과 이어져 상자를 못 찾았다 → 그런 색에 가까운 픽셀은 어두운 칸에서 뺀다
# (상자 기준 자체를 낮추면 상자 안쪽도 끊겨 더 나빴다, 2026-12-11 다시 칠한 프레임 시험)
DARK_BORDER_GRAY = 60
DARK_BORDER_DIST = 45
BAR_LEN = 96  # 상자 오른쪽으로 볼 바 길이
MIN_FILL_PX = 15  # 바 색을 정할 최소 픽셀 (체력이 거의 없으면 판단 안 함)
EMPTY_V = 40  # 바 안쪽 빈 칸(검정)의 밝기 상한
# 찬 칸 밝기 기준: 기본 색은 전부 160 이상이라 100 으로 충분했다 (2026-12-09).
# 짙은 팔레트 색(색약 프리셋의 갈색·보라·회색은 74~99)은 그보다 FILL_MARGIN 낮게, 빈 칸보다는 위로
FILL_V_MAX = 100
FILL_V_MIN = 55
FILL_MARGIN = 22
# 체력 칸 줄 (레벨 상자 높이에 대한 비율): 25px 상자에서 5~12줄
HP_ROWS = (0.2, 0.52)


@dataclass(frozen=True)
class Palette:
    colors: dict[str, RGB]
    fill_v: int = FILL_V_MAX
    dark_borders: tuple[RGB, ...] = ()  # 어두운 칸에서 뺄 짙은 팀 색
    _arr: np.ndarray = field(init=False, repr=False, compare=False)
    _names: tuple[str, ...] = field(init=False, repr=False, compare=False)

    def __post_init__(self) -> None:
        object.__setattr__(self, "_names", tuple(self.colors))
        object.__setattr__(self, "_arr", np.array([self.colors[k] for k in self._names], np.float32))

    def nearest(self, rgb: np.ndarray) -> str | None:
        d = np.linalg.norm(self._arr - rgb.astype(np.float32), axis=1)
        i = int(np.argmin(d))  # 같은 거리면 앞쪽(KEYS 순서) — 몬스터는 팀1 뒤로 둔다
        if d[i] >= MAX_COLOR_DIST:
            return None
        # 무채색(회색·흰색)은 옅은 팀 색(팀4 베이지, 팀8 연보라)과 거리가 가까워 그 팀으로 읽혔다.
        # 2026-12-15 친구 클립: 흰 테두리가 쳐진 채집물이 회색(172,172,172) '팀4 바'로 읽혀 사냥이 교전으로 저장됨
        # → 잰 색의 색기(최대-최소)가 그 팀 색의 절반에 못 미치면 판단 안 함
        ref = self._arr[i]
        if float(rgb.max() - rgb.min()) < CHROMA_RATIO * float(ref.max() - ref.min()):
            return None
        return self._names[i]


def _rgb(c) -> RGB:  # noqa: ANN001
    r, g, b = (int(v) for v in c)
    return (r, g, b)


def make_palette(colors: dict[str, RGB]) -> Palette:
    """색 목록 → 팔레트. 몬스터 색이 팀1 과 같으면 뺀다 (같은 색이면 크기로만 가르므로 '팀1' 로 읽는 게 맞다)."""
    ordered: dict[str, RGB] = {k: _rgb(colors[k]) for k in KEYS if k != "monster" and k in colors}
    if "monster" in colors and _rgb(colors["monster"]) != ordered.get("t1"):
        ordered["monster"] = _rgb(colors["monster"])  # 팀1 뒤에 둬서 같은 거리면 팀1 이 이긴다
    bar_cols = [c for k, c in ordered.items() if k not in IGNORE]
    darkest = min(max(c) for c in bar_cols)
    fill_v = int(min(FILL_V_MAX, max(FILL_V_MIN, darkest - FILL_MARGIN)))
    dark = tuple(c for c in bar_cols if 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2] < DARK_BORDER_GRAY)
    return Palette(ordered, fill_v, dark)


def palette_for(preset: str | None = "default", custom: dict[str, RGB] | None = None) -> Palette:
    """앱 설정 → 팔레트. 'custom' 은 사용자가 컬러 코드로 넣은 색, 모자라거나 모르는 이름이면 기본값."""
    if preset == "custom" and custom:
        base = dict(PALETTE)
        base.update({k: _rgb(v) for k, v in custom.items() if k in KEYS})
        return make_palette(base)
    return make_palette(PRESETS.get(preset or "default", PALETTE))


DEFAULT_PALETTE = palette_for("default")


@dataclass(frozen=True)
class Bar:
    team: str  # 팔레트 키
    x: int
    y: int
    color: RGB = field(default=(0, 0, 0), compare=False)  # 체력 칸 색 중앙값

    @property
    def enemy(self) -> bool:
        return self.team not in ALLY and self.team not in IGNORE


def _hud(x: int, y: int, extra: int = 0) -> bool:
    """1080p 화면의 HUD 자리(상단 정보·하단 스킬바·미니맵·오른쪽 위 아이템 칸·스킬바 위 버프 아이콘 줄).
    버프 아이콘의 숫자 칸이 레벨 상자처럼 보여 오탐이 났다 (2026-12-09 재채점·판정 리포트). 버프 줄 수에 따라 위로 올라온다.
    extra: 16:9 보다 남는 가로(세로 1080 기준 px). 미니맵·아이템 칸은 오른쪽 끝, 버프 줄은 가운데에 붙는다."""
    xr, xc = x - extra, x - extra // 2
    return (
        y < 130 or y > 950 or (xr > 1640 and y > 700) or (xr > 1580 and y < 260)
        or (600 <= xc <= 860 and 800 <= y <= 950)
    )


def _dark_mask(frame_rgb: np.ndarray, gray: np.ndarray, pal: Palette) -> np.ndarray:
    mask = gray < DARK
    if pal.dark_borders:
        ys, xs = np.nonzero(mask)
        px = frame_rgb[ys, xs].astype(np.float32)
        near = np.zeros(len(px), bool)
        for c in pal.dark_borders:
            near |= np.linalg.norm(px - np.array(c, np.float32), axis=1) < DARK_BORDER_DIST
        mask[ys[near], xs[near]] = False
    return mask.astype(np.uint8)


def _box_like(stats: np.ndarray) -> np.ndarray:
    """connectedComponentsWithStats 의 stats 에서 플레이어 레벨 상자 크기인 덩어리 번호 (오름차순, 0번 배경 제외).
    어두운 덩어리는 장면에 따라 수만 개라 하나씩 파이썬으로 보면 프레임 비용의 대부분이 된다 → 크기 조건은 배열로 거른다."""
    bw, bh, area = stats[:, cv2.CC_STAT_WIDTH], stats[:, cv2.CC_STAT_HEIGHT], stats[:, cv2.CC_STAT_AREA]
    ok = (bw >= BOX_W[0]) & (bw <= BOX_W[1]) & (bh >= BOX_H[0]) & (bh <= BOX_H[1]) & (area >= 0.55 * bw * bh)
    ok[:1] = False
    return np.flatnonzero(ok)


def read_bars(frame_rgb: np.ndarray, palette: Palette | None = None, counts: dict[str, int] | None = None) -> list[Bar]:
    """RGB 프레임(16:9 또는 더 넓은 화면)에서 플레이어 체력바를 찾아 팀 색으로 분류한다.

    counts 를 주면 찾은 바 수(seen)와 색 표에 없는 색이라 버린 바 수(unknown)를 더한다.
    """
    pal = palette or DEFAULT_PALETTE
    h, w = frame_rgb.shape[:2]
    if h != 1080:
        frame_rgb = cv2.resize(frame_rgb, (round(w * 1080 / h), 1080), interpolation=cv2.INTER_AREA)
    extra = max(0, frame_rgb.shape[1] - 1920)
    gray = cv2.cvtColor(frame_rgb, cv2.COLOR_RGB2GRAY)
    n, _, stats, _ = cv2.connectedComponentsWithStats(_dark_mask(frame_rgb, gray, pal), connectivity=8)
    bars: list[Bar] = []
    for i in _box_like(stats[:n]):
        x, y, bw, bh, _area = (int(v) for v in stats[i])
        if _hud(x, y, extra):
            continue
        inner = gray[y + 3:y + bh - 3, x + 3:x + bw - 3]
        if inner.size == 0 or (inner > 150).mean() < 0.06:
            continue  # 숫자가 없으면 레벨 상자가 아님
        x0 = x + bw + 4
        cy = y + bh // 2
        band = frame_rgb[cy - 6:cy + 6, x0:x0 + BAR_LEN]
        if band.shape[1] < BAR_LEN // 2:
            continue
        v = cv2.cvtColor(band, cv2.COLOR_RGB2HSV)[..., 2]
        if (v < EMPTY_V).mean() + (v > pal.fill_v).mean() < 0.6:
            continue  # 바처럼 생기지 않음 (어두운 빈칸 + 색 칸이 대부분이어야)
        # 색은 체력 칸 줄에서만 (아래 보조 줄의 흰색·노란색을 섞지 않는다)
        hp = frame_rgb[y + round(bh * HP_ROWS[0]):y + round(bh * HP_ROWS[1]), x0:x0 + BAR_LEN]
        fill = cv2.cvtColor(hp, cv2.COLOR_RGB2HSV)[..., 2] > pal.fill_v
        if fill.sum() < MIN_FILL_PX:
            continue
        # 체력은 왼쪽부터 차고 보호막(노랑·흰색)·방금 깎인 칸(흰색)은 그 오른쪽에 붙는다 → 찬 칸의 왼쪽 절반만
        cols = np.flatnonzero(fill.any(axis=0))
        left = fill[:, : cols[0] + max(2, (cols[-1] - cols[0] + 1) // 2)]
        if left.sum() >= MIN_FILL_PX // 2:
            fill = np.zeros_like(fill)
            fill[:, : left.shape[1]] = left
        color = np.median(hp[fill].astype(np.float32), axis=0)
        team = pal.nearest(color)
        if team is None and float(color.max() - color.min()) < ACHROMA:
            continue  # 무채색: 맞춤 색 바가 아니라 흰 테두리 물체 — "체력바 색을 바꾸셨나요?" 안내가 이걸로 뜨지 않게 세지 않는다
        if counts is not None:
            counts["seen"] = counts.get("seen", 0) + 1
            counts["unknown"] = counts.get("unknown", 0) + (team is None)
        if team:
            bars.append(Bar(team=team, x=x, y=y, color=_rgb(color)))
    return bars


def enemy_teams(bars: list[Bar]) -> frozenset[str]:
    return frozenset(b.team for b in bars if b.enemy)


# 색약 설정 안내: 앱 설정이 기본값인데 색약 프리셋의 아군 밝은 초록 바가 보이면 게임 쪽 설정이 다를 가능성이 크다.
# 기본 팔레트에선 그 초록도 '자신'으로 읽히므로, 색이 기본 자신 색보다 프리셋 아군 색에 가깝고
# 내 캐릭터 자리(화면 가운데 위 — 카메라 고정 때 내 체력바 레벨 상자 위치)가 아닌 바만 센다
CB_ALLY: RGB = _CB_COMMON["ally"]
SELF_BOX_AREA = (700, 1060, 220, 520)  # x0, x1, y0, y1 (1080p 레벨 상자 왼쪽 위)


def cb_ally_like(bars: list[Bar], extra: int = 0) -> bool:
    """기본 팔레트로 읽은 바 중 색약 프리셋 아군 초록으로 보이는 바가 있는지.
    extra: 16:9 보다 남는 가로(세로 1080 기준 px) — 내 캐릭터 자리는 화면 가운데라 절반만큼 옮긴다."""
    me = np.array(PALETTE["self"], np.float32)
    cb = np.array(CB_ALLY, np.float32)
    selfs = [b for b in bars if b.team == "self"]
    for b in selfs:
        c = np.array(b.color, np.float32)
        x0, x1, y0, y1 = SELF_BOX_AREA
        away = not (x0 <= b.x - extra // 2 <= x1 and y0 <= b.y <= y1)
        if np.linalg.norm(c - cb) < np.linalg.norm(c - me) and (away or len(selfs) >= 2):
            return True
    return False
