# Vendored from https://github.com/NCookies/lumia-briefing-room (MIT License)
# commit d063c419eb89360efca6c935218debe89966f2a9 - src/lumia_briefing_room/detect/counter.py
# Copyright (c) 2026 Lumia Briefing Room contributors. See vendor/lumia-briefing-room/LICENSE.
# Change: import paths only (lumia_briefing_room.detect -> lumia_detect).

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np

from lumia_detect.glyph import similarity

MIN_SCORE = 0.5
MIN_MARGIN = 0.05
NMS_RADIUS = 8
CONFIRM_SAMPLES = 2
LOCATE_MIN_SCORE = 0.6


@dataclass(frozen=True)
class ReadResult:
    value: int | None
    confidence: float


def _slide_correlate(score_map: np.ndarray, template: np.ndarray) -> np.ndarray:
    """template 을 score_map 위에서 가로로 슬라이드하며 위치별 유사도를 낸다."""
    th, tw = template.shape
    h, w = score_map.shape
    if h != th or w < tw:
        return np.array([])
    return np.array(
        [similarity(score_map[:, x : x + tw], template) for x in range(w - tw + 1)]
    )


def read_field(
    score_map: np.ndarray,
    templates: dict[int, np.ndarray],
    *,
    max_digits: int = 2,
    nms_radius: int = NMS_RADIUS,
    min_score: float = MIN_SCORE,
    min_margin: float = MIN_MARGIN,
) -> ReadResult:
    """ROI 전체를 슬라이딩 매칭해 숫자를 읽는다. (plan.md §5.5)

    자릿수를 먼저 판정하지 않고 전체를 훑어 피크를 묶는다 — research §4.2:
    자릿수가 늘면 필드 중심 기준으로 확장되어 우측 정렬이 아니기 때문이다.
    """
    if not templates:
        return ReadResult(value=None, confidence=0.0)

    digit_ids = sorted(templates)
    curves = {d: _slide_correlate(score_map, templates[d]) for d in digit_ids}
    n_positions = min((len(c) for c in curves.values()), default=0)
    if n_positions == 0:
        return ReadResult(value=None, confidence=0.0)

    best_digit = np.full(n_positions, -1, dtype=int)
    best_score = np.full(n_positions, -1.0, dtype=float)
    margin = np.full(n_positions, -1.0, dtype=float)
    for x in range(n_positions):
        ranked = sorted(((curves[d][x], d) for d in digit_ids), reverse=True)
        best_score[x], best_digit[x] = ranked[0]
        margin[x] = ranked[0][0] - ranked[1][0] if len(ranked) > 1 else ranked[0][0]

    candidates = [
        x
        for x in range(n_positions)
        if best_score[x] >= min_score and margin[x] >= min_margin
    ]
    if not candidates:
        return ReadResult(value=None, confidence=0.0)

    peaks: list[int] = []
    for x in candidates:
        if peaks and x - peaks[-1] < nms_radius:
            if best_score[x] > best_score[peaks[-1]]:
                peaks[-1] = x
            continue
        peaks.append(x)

    if not peaks or len(peaks) > max_digits:
        return ReadResult(value=None, confidence=0.0)

    digits = "".join(str(best_digit[x]) for x in peaks)
    confidence = float(np.clip(min(best_score[x] for x in peaks), 0.0, 1.0))
    return ReadResult(value=int(digits), confidence=confidence)


def locate_digit(
    score: np.ndarray,
    templates: dict[int, np.ndarray],
    *,
    min_score: float = LOCATE_MIN_SCORE,
) -> tuple[int, int, int, float] | None:
    """숫자 본보기 하나를 넓은 영역(score) 안 아무 데서나 찾는다. (plan.md §10-13)

    read_field 는 ROI 폭이 본보기 폭과 같아야 한다(칸 위치를 이미 안다고 가정) - 이 함수는
    위치를 몰라서 넓게 뒤져야 할 때 쓴다(예: 실측해 둔 자리가 이 영상에서는 안 맞을 때
    자동으로 실제 위치를 찾는 용도, calibrate_counter_position 이 호출한다). 자릿수 조합은
    안 보고 낱자 하나만 찾는다 - 위치를 찾는 게 목적이라 어떤 숫자든 상관없다.
    """
    best: tuple[float, int, int, int] | None = None
    for digit, template in templates.items():
        th, tw = template.shape
        if score.shape[0] < th or score.shape[1] < tw:
            continue
        corr = cv2.matchTemplate(score.astype(np.float32), template.astype(np.float32), cv2.TM_CCOEFF_NORMED)
        y, x = np.unravel_index(int(np.argmax(corr)), corr.shape)
        s = float(corr[y, x])
        if best is None or s > best[0]:
            best = (s, x, y, digit)
    if best is None or best[0] < min_score:
        return None
    s, x, y, digit = best
    return x, y, digit, s


TWO_DIGIT_SHIFT = 6


def _shifted(template: np.ndarray, dx: int) -> np.ndarray:
    out = np.zeros_like(template)
    if dx > 0:
        out[:, dx:] = template[:, :-dx]
    elif dx < 0:
        out[:, :dx] = template[:, -dx:]
    else:
        out[:] = template
    return out


def with_two_digit_templates(
    templates: dict[int, np.ndarray], *, shift: int = TWO_DIGIT_SHIFT
) -> dict[int, np.ndarray]:
    """한 자리 본보기에 10~99 조합 본보기를 더한다.

    본보기가 ROI 전체 폭이고 한 자리가 가운데에 있다. 두 자릿수는 십의 자리가 왼쪽, 일의 자리가 오른쪽으로 각각
    shift 픽셀 벌어져 ROI 를 꽉 채운다(2560x1440 기준 6, 실측). 그래서 두 본보기를 밀어 겹친 것을 새 분류로 쓴다.
    """
    expanded = dict(templates)
    for tens in range(1, 10):
        for ones in range(10):
            if tens in templates and ones in templates:
                expanded[tens * 10 + ones] = np.maximum(
                    _shifted(templates[tens], -shift), _shifted(templates[ones], shift)
                )
    return expanded


def save_templates(templates: dict[int, np.ndarray], path: Path) -> None:
    np.savez(path, **{str(d): t for d, t in templates.items()})


def load_templates(path: Path) -> dict[int, np.ndarray]:
    data = np.load(path)
    return {int(k): data[k] for k in data.files}


@dataclass(frozen=True)
class CounterEvent:
    t: float
    field: str
    frm: int
    to: int
    delta: int


def _confirmed_transitions(
    readings: list[tuple[float, int | None]], confirm_samples: int
):
    """확정값이 바뀔 때마다 (시각, 이전값, 새값) 을 낸다. 이전값이 None 이면 첫 확정(기준값)이다.

    규칙:
      1) None(신뢰도 낮음/판독 실패)은 스트릭을 끊는다. 보간하지 않는다
      2) 같은 값이 confirm_samples 연속이어야 확정값이 된다
      3) 확정값은 매치 내에서 줄지 않는다(단조) — 감소는 오판으로 버린다
      4) 시각은 그 값이 처음 보인 프레임이다(확정된 프레임이 아니라)
    """
    confirmed: int | None = None
    pending_value: int | None = None
    pending_count = 0
    pending_first_t = 0.0

    for t, v in readings:
        if v is None:
            pending_value = None
            pending_count = 0
            continue

        if v == pending_value:
            pending_count += 1
        else:
            pending_value = v
            pending_count = 1
            pending_first_t = t

        if pending_count < confirm_samples:
            continue

        if confirmed is None:
            confirmed = v
            yield (pending_first_t, None, v)
            continue

        if v == confirmed or v < confirmed:
            continue

        yield (pending_first_t, confirmed, v)
        confirmed = v


def to_events(
    readings: list[tuple[float, int | None]],
    field: str,
    *,
    confirm_samples: int = CONFIRM_SAMPLES,
) -> list[CounterEvent]:
    """확정된 값이 바뀔 때만 이벤트를 만든다. (plan.md §5.5)

    첫 확정값은 매치 시작 시점의 기존 상태로 보고 이벤트를 만들지 않는다.
    """
    return [
        CounterEvent(t=t, field=field, frm=frm, to=to, delta=to - frm)
        for t, frm, to in _confirmed_transitions(readings, confirm_samples)
        if frm is not None
    ]


def final_confirmed_value(
    readings: list[tuple[float, int | None]],
    *,
    confirm_samples: int = CONFIRM_SAMPLES,
) -> int | None:
    """스트림 전체에서 마지막으로 확정된 값. 변화가 없어도(예: 킬 0회) 값을 낸다."""
    result: int | None = None
    for _, _frm, to in _confirmed_transitions(readings, confirm_samples):
        result = to
    return result
