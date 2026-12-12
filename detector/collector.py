"""K/A 숫자 본보기를 사용자 PC 화면에서 만드는 수집기 (OCR 없음).

1) 감지 중 K/A 칸 조각을 모아 모양이 비슷한 것끼리 묶는다 (글자 점수맵 상관계수)
2) 사용자가 앱에서 각 묶음에 숫자(0~9) 또는 '무시'를 붙인다
3) 숫자별로 모든 조각을 lumia_detect.glyph.build_template 로 합쳐 본보기를 만든다

조각은 기준 해상도(2560x1440) k_value ROI 크기로 정규화된 RGB 이다.
"""
from __future__ import annotations

import base64
import json
import random
import sys
from dataclasses import dataclass, field
from pathlib import Path

import cv2
import numpy as np

from lumia_detect.counter import load_templates, save_templates
from lumia_detect.glyph import build_template, similarity, text_score

MATCH_SIMILARITY = 0.9
MAX_CLUSTERS = 80
MAX_SAMPLES_PER_CLUSTER = 40
# 글자가 있다고 볼 최소 조건 (빈 칸/배경만 있는 조각 제외)
MIN_PEAK = 0.6
MIN_INK = 0.015  # 가는 '1' 도 통과하도록 낮게 (빈 칸은 0 에 가까움)
MAX_INK = 0.6


@dataclass
class Cluster:
    id: int
    rep: np.ndarray  # 대표 글자 점수맵 (첫 조각들의 평균)
    samples: list[np.ndarray] = field(default_factory=list)
    count: int = 0
    label: int | None = None  # 0~9, None = 미지정, -1 = 무시

    def add(self, crop: np.ndarray, score: np.ndarray) -> bool:
        """표본이 새로 늘었으면 True (다 찬 묶음은 개수만 늘거나 표본 하나가 바뀐다)."""
        self.count += 1
        if len(self.samples) < MAX_SAMPLES_PER_CLUSTER:
            self.samples.append(crop)
            n = len(self.samples)
            self.rep = self.rep + (score - self.rep) / n
            return True
        # 저수지 샘플링: 오래된 것만 남지 않게
        j = random.randrange(self.count)
        if j < MAX_SAMPLES_PER_CLUSTER:
            self.samples[j] = crop
        return False


class Collector:
    def __init__(self, data_dir: Path, shape: tuple[int, int]):
        """shape = (h, w) 정규화된 k_value 조각 크기"""
        self.dir = data_dir
        self.shape = shape
        self.clusters: list[Cluster] = []
        self.dirty = False
        # 저장한 뒤로 묶음이나 표본이 새로 늘었는지 — 개수만 바뀐 것과 달리 곧 저장할 값어치가 있다 (main.py 저장 주기)
        self.grew = False
        self._load()

    @property
    def templates_path(self) -> Path:
        h, w = self.shape
        return self.dir / f"digits_{w}x{h}.npz"

    @property
    def _collect_path(self) -> Path:
        h, w = self.shape
        return self.dir / f"collect_{w}x{h}.npz"

    def add(self, crop: np.ndarray) -> None:
        if crop.shape[:2] != self.shape:
            return
        score = text_score(crop)
        ink = float((score > 0.5).mean())
        if score.max() < MIN_PEAK or not (MIN_INK <= ink <= MAX_INK):
            return
        best, best_sim = None, -1.0
        for c in self.clusters:
            s = similarity(score, c.rep)
            if s > best_sim:
                best, best_sim = c, s
        if best is not None and best_sim >= MATCH_SIMILARITY:
            grew = best.add(crop, score)
        elif len(self.clusters) < MAX_CLUSTERS:
            c = Cluster(id=max((c.id for c in self.clusters), default=-1) + 1, rep=score.copy())
            grew = c.add(crop, score)
            self.clusters.append(c)
        else:
            return
        self.dirty = True
        self.grew = self.grew or grew

    # ---------- 앱과 주고받는 형태 ----------
    def listing(self) -> dict:
        clusters = sorted(self.clusters, key=lambda c: -c.count)
        present = sorted(self.load_templates() or {})  # 기본 본보기 포함
        return {
            "clusters": [
                {"id": c.id, "count": c.count, "samples": len(c.samples), "label": c.label, "preview": _preview(c)}
                for c in clusters
            ],
            "templates": {"digits": present, "complete": all(d in present for d in range(10))},
        }

    def build(self, labels: dict[int, int | None]) -> dict:
        for c in self.clusters:
            if c.id in labels:
                c.label = labels[c.id]
        self.dirty = True
        self.save()
        by_digit: dict[int, list[np.ndarray]] = {}
        for c in self.clusters:
            if c.label is not None and 0 <= c.label <= 9:
                by_digit.setdefault(c.label, []).extend(c.samples)
        templates = {d: build_template(np.stack(s)) for d, s in by_digit.items() if s}
        missing = [d for d in range(10) if d not in templates]
        if templates:
            self.dir.mkdir(parents=True, exist_ok=True)
            # 임시 파일에 쓴 뒤 바꿔치기 — 쓰는 도중 꺼지면 반쯤 쓰인 파일이 남아 다음 실행에 못 읽는다
            tmp = self.templates_path.with_suffix(".tmp.npz")
            save_templates(templates, tmp)
            tmp.replace(self.templates_path)
        return {"digits": sorted(templates), "missing": missing, "complete": not missing, "path": str(self.templates_path)}

    def load_templates(self) -> dict[int, np.ndarray] | None:
        """사용자가 만든 본보기 + 빠진 숫자는 앱 기본 본보기로 채움 (기본 본보기만 있어도 K·A·TK 판독)"""
        try:
            user = load_templates(self.templates_path) if self.templates_path.exists() else {}
            # 크기가 다른 본보기가 하나라도 섞이면 숫자 판독 전체가 안 되므로 뺀다
            user = {d: t for d, t in user.items() if 0 <= d <= 9 and t.shape == self.shape}
        except Exception:  # 깨진 파일은 없는 것으로 (config 가 매번 실패해 감지 전체가 꺼지지 않게)
            user = {}
        default = default_templates(self.shape)
        merged = {**default, **user}
        return merged or None

    def reset(self) -> None:
        self.clusters = []
        self.dirty = True
        self.save()

    # ---------- 저장 ----------
    def save(self) -> None:
        if not self.dirty:
            return
        self.dir.mkdir(parents=True, exist_ok=True)
        arrays = {f"c{c.id}": np.stack(c.samples) for c in self.clusters if c.samples}
        arrays["meta"] = np.frombuffer(
            json.dumps([{"id": c.id, "count": c.count, "label": c.label} for c in self.clusters]).encode(), dtype=np.uint8
        )
        tmp = self._collect_path.with_suffix(".tmp.npz")
        np.savez_compressed(tmp, **arrays)
        tmp.replace(self._collect_path)
        self.dirty = False
        self.grew = False

    def _load(self) -> None:
        if not self._collect_path.exists():
            return
        try:
            data = np.load(self._collect_path)
            meta = json.loads(bytes(data["meta"]).decode())
            for m in meta:
                key = f"c{m['id']}"
                if key not in data.files:
                    continue
                samples = list(data[key])
                rep = np.mean([text_score(s) for s in samples], axis=0).astype(np.float32)
                self.clusters.append(Cluster(id=m["id"], rep=rep, samples=samples, count=m["count"], label=m["label"]))
        except Exception:  # 손상된 수집 파일은 새로 시작
            self.clusters = []


def default_templates(shape: tuple[int, int]) -> dict[int, np.ndarray]:
    """앱에 들어 있는 기본 숫자 본보기 detector/templates/default_digits_<w>x<h>.npz (설치본은 PyInstaller 압축 해제 폴더).

    실제 게임 화면에서 모은 조각으로 만든 것 — 0~8 은 K/A 칸, 9 는 TK 칸 조각을 K 글자 크기로 맞춘 것.
    조각은 기준 해상도로 정규화되므로 화면 해상도와 상관없이 같은 크기다.
    """
    h, w = shape
    base = Path(getattr(sys, "_MEIPASS", Path(__file__).parent))
    path = base / "templates" / f"default_digits_{w}x{h}.npz"
    return load_templates(path) if path.exists() else {}


def _preview(c: Cluster) -> str:
    """대표 조각(중앙값 RGB)을 6배 확대한 PNG data URL"""
    img = np.median(np.stack(c.samples), axis=0).astype(np.uint8)
    h, w = img.shape[:2]
    big = cv2.resize(img, (w * 6, h * 6), interpolation=cv2.INTER_NEAREST)
    ok, buf = cv2.imencode(".png", cv2.cvtColor(big, cv2.COLOR_RGB2BGR))
    return "data:image/png;base64," + base64.b64encode(buf.tobytes()).decode() if ok else ""
