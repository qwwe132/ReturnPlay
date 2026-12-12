"""교전 배지 판정: 배지 위에 뜨는 '칼 두 개(X자)' 아이콘을 찾는다.

배지 링 색은 게임 안에서 바꿀 수 있지만, 교전 중 칼 아이콘은 그대로라서
색 대신 칼 모양으로 판정한다.

- 배지 조각을 1080p ROI 크기(39x34)로 맞추고 '흰빛(밝고 채도 낮은)' 지도를 만든다.
- 가운데 레벨 숫자(역시 흰색)는 빼고, X자 칼날 자리의 흰빛과 그 밖의 흰빛 차이를 점수로 쓴다.
- 기본은 기하학적 X 모양 가중치. 녹화본 보정을 하면 사용자 화면에서 배운 가중치·문턱을 쓴다.
- 칼은 깜빡이므로 한 프레임이 아니라 '최근 HOLD_SEC 안에 밝은 칼이 있었는지'로 판정한다 (hold_flags).
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np

CANON_W, CANON_H = 39, 34  # 1920x1080 프로필의 badge ROI 크기
# 가운데 레벨 숫자 자리 (x0, y0, x1, y1) — 점수에서 뺀다
DIGIT_BOX = (10, 9, 29, 25)
# 기본 X 칼날 (1080p 캡처에서 측정한 끝점)
X_LINES = (((6, 5), (31, 30)), ((33, 4), (7, 30)))
# 실제 녹화본(23분, 2814프레임) 기준: 칼 없는 프레임 최고 0.074, 밝은 칼 프레임 최저 0.187 → 가운데
DEFAULT_THRESHOLD = 0.13
# 칼 아이콘은 약 1.05초 주기로 깜빡이고(어두운 단계 ~0.3초엔 거의 안 보임), 새로 맞으면 애니메이션이
# 처음부터 다시 시작해 0.5초쯤 사라진다. 밝은 칼이 보인 뒤 이 시간 동안은 교전으로 유지한다.
HOLD_SEC = 1.6
CALIB_FILE = "badge_calib.json"
PAD = 2  # 위치 오차 흡수: ROI 둘레 PAD 픽셀(1080p 기준)까지 밀어 보며 가장 잘 맞는 곳을 쓴다


def badge_patch(frame: np.ndarray, roi: list[int] | tuple[int, ...], pad: int = PAD) -> np.ndarray:
    """프레임에서 배지 ROI 를 둘레 pad 만큼 넓혀 자르고, ROI 가 39x34 가 되게 크기를 맞춘다."""
    x0, y0, x1, y1 = roi
    sx, sy = (x1 - x0) / CANON_W, (y1 - y0) / CANON_H
    px, py = round(pad * sx), round(pad * sy)
    h, w = frame.shape[:2]
    piece = frame[max(0, y0 - py):min(h, y1 + py), max(0, x0 - px):min(w, x1 + px)]
    # 화면 가장자리(배지는 맨 아래)에서 모자란 만큼은 가장자리 픽셀로 채운다
    piece = cv2.copyMakeBorder(
        piece, max(0, py - y0), max(0, y1 + py - h), max(0, px - x0), max(0, x1 + px - w), cv2.BORDER_REPLICATE
    )
    out = (CANON_W + 2 * pad, CANON_H + 2 * pad)
    if piece.shape[1] == out[0] and piece.shape[0] == out[1]:
        return piece
    return cv2.resize(piece, out, interpolation=cv2.INTER_AREA)


def pale_map(crop: np.ndarray) -> np.ndarray:
    """RGB 조각 → 흰빛 지도 (0~1). badge_patch 결과면 (34+2PAD)x(39+2PAD)."""
    c = crop.astype(np.float32)
    mx = c.max(axis=2)
    mn = c.min(axis=2)
    sat = (mx - mn) / np.maximum(mx, 1.0)
    return np.clip((mx - 150.0) / 80.0, 0, 1) * np.clip((0.40 - sat) / 0.25, 0, 1)


def arm_mask() -> np.ndarray:
    m = np.ones((CANON_H, CANON_W), dtype=bool)
    x0, y0, x1, y1 = DIGIT_BOX
    m[y0:y1, x0:x1] = False
    return m


def normalize_weights(w: np.ndarray, mask: np.ndarray) -> np.ndarray:
    """마스크 안에서 평균 0, 양수 합 1 이 되게 맞춘다 → 점수 = (칼 자리 흰빛) - (나머지 흰빛)."""
    w = np.where(mask, w - w[mask].mean(), 0.0).astype(np.float32)
    pos, neg = np.clip(w, 0, None), np.clip(-w, 0, None)
    if pos.sum() <= 0 or neg.sum() <= 0:
        raise ValueError("가중치가 한쪽으로만 치우쳐 있습니다")
    return pos / pos.sum() - neg / neg.sum()


def default_weights() -> np.ndarray:
    lines = np.zeros((CANON_H, CANON_W), dtype=np.uint8)
    for a, b in X_LINES:
        cv2.line(lines, a, b, 255, thickness=3)
    mask = arm_mask()
    on = (lines > 0) & mask
    return normalize_weights(np.where(on, 1.0, -1.0), mask)


@dataclass
class SwordModel:
    weights: np.ndarray
    threshold: float
    source: str = "default"  # default | calibrated
    meta: dict | None = None

    def score_map(self, pale: np.ndarray, pad: int = PAD) -> float:
        """badge_patch 의 흰빛 지도 → ±pad 이동 중 최고 점수."""
        return shifted_best(pale, self.weights, pad)

    def score(self, patch: np.ndarray, pad: int = PAD) -> float:
        return self.score_map(pale_map(patch), pad)

    def is_combat(self, patch: np.ndarray, pad: int = PAD) -> bool:
        return self.score(patch, pad) >= self.threshold

    # ---------- 저장/불러오기 ----------
    def to_json(self) -> dict:
        return {
            "kind": "swords",
            "version": 1,
            "size": [CANON_W, CANON_H],
            "threshold": self.threshold,
            "weights": np.round(self.weights, 6).tolist(),
            "meta": self.meta or {},
        }

    def save(self, data_dir: Path) -> Path:
        path = data_dir / CALIB_FILE
        data_dir.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.to_json(), ensure_ascii=False), encoding="utf-8")
        tmp.replace(path)
        return path

    @staticmethod
    def default() -> "SwordModel":
        return SwordModel(default_weights(), DEFAULT_THRESHOLD, "default")

    @staticmethod
    def load(data_dir: Path) -> "SwordModel | None":
        path = data_dir / CALIB_FILE
        if not path.exists():
            return None
        try:
            d = json.loads(path.read_text(encoding="utf-8"))
            w = np.array(d["weights"], dtype=np.float32)
            threshold = float(d["threshold"])
            if d.get("kind") != "swords" or w.shape != (CANON_H, CANON_W):
                return None
            if not (np.isfinite(w).all() and np.isfinite(threshold)):
                return None
            return SwordModel(w, threshold, "calibrated", d.get("meta"))
        except Exception:  # 깨진 보정 파일은 없는 것으로 → 기본 칼 모양 (config 가 매번 실패하지 않게)
            return None


def shifted_best(pale: np.ndarray, w: np.ndarray, pad: int = PAD) -> float:
    best = -1.0
    for dy in range(2 * pad + 1):
        for dx in range(2 * pad + 1):
            v = float((pale[dy:dy + CANON_H, dx:dx + CANON_W] * w).sum())
            best = max(best, v)
    return best


def best_window(pale: np.ndarray, w: np.ndarray, pad: int = PAD) -> np.ndarray:
    """가장 잘 맞는 위치의 39x34 창 (보정 학습용)."""
    best, out = -2.0, pale[pad:pad + CANON_H, pad:pad + CANON_W]
    for dy in range(2 * pad + 1):
        for dx in range(2 * pad + 1):
            win = pale[dy:dy + CANON_H, dx:dx + CANON_W]
            v = float((win * w).sum())
            if v > best:
                best, out = v, win
    return out


def fit(pos: list[np.ndarray], neg: list[np.ndarray], pad: int = PAD) -> tuple[np.ndarray, dict]:
    """칼 있는/없는 프레임의 흰빛 지도(badge_patch 크기)로 가중치를 배운다. (가중치, 통계) 반환."""
    if len(pos) < 3 or len(neg) < 3:
        raise ValueError(f"보정 표본이 부족합니다 (칼 있음 {len(pos)}, 없음 {len(neg)})")
    mask = arm_mask()
    base = default_weights()
    # 칼 있는 쪽은 기본 X 에 가장 잘 맞는 위치로 정렬해서 평균, 없는 쪽은 가운데 창
    pos_w = [best_window(p, base, pad) for p in pos]
    neg_w = [n[pad:pad + CANON_H, pad:pad + CANON_W] for n in neg]
    diff = np.mean(pos_w, axis=0) - np.mean(neg_w, axis=0)
    # 기본 X 모양을 약하게 섞어 표본이 적을 때 엉뚱한 곳(배경)에 끌려가지 않게 한다
    w = normalize_weights(diff, mask) * 0.8 + default_weights() * 0.2
    w = normalize_weights(w, mask)
    sp = np.array([shifted_best(p, w, pad) for p in pos])
    sn = np.array([shifted_best(n, w, pad) for n in neg])
    return w, separation(sp, sn)


def separation(sp: np.ndarray, sn: np.ndarray) -> dict:
    """두 점수 분포를 가장 잘 나누는 문턱과 분리 정도."""
    cands = np.unique(np.concatenate([sp, sn]))
    best = (-1.0, 0.0)
    for c in cands:
        acc = ((sp >= c).mean() + (sn < c).mean()) / 2
        if acc > best[0]:
            best = (acc, float(c))
    # 문턱을 두 무리 사이 가운데로 (경계값에 딱 붙지 않게)
    thr = best[1]
    lo = sn[sn < thr].max() if (sn < thr).any() else thr
    thr = float((lo + thr) / 2)
    acc = ((sp >= thr).mean() + (sn < thr).mean()) / 2
    gap = float(np.percentile(sp, 10) - np.percentile(sn, 90))
    return {
        "threshold": thr,
        "balancedAccuracy": float(acc),
        "posMean": float(sp.mean()),
        "negMean": float(sn.mean()),
        "gap10_90": gap,
        "nPos": int(len(sp)),
        "nNeg": int(len(sn)),
    }


def hold_flags(t, bright, hold: float = HOLD_SEC) -> np.ndarray:
    """밝은 칼 프레임 뒤 hold 초까지 True 로 이어 준다 (깜빡임·애니메이션 재시작 메우기)."""
    out = np.zeros(len(t), dtype=bool)
    last = -np.inf
    for i, (ti, b) in enumerate(zip(t, bright)):
        if b:
            last = ti
        out[i] = ti - last <= hold
    return out
