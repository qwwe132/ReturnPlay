"""녹화본 스캔 + 사용자의 '교전 끝'(M) 표시로 칼 배지 판정을 보정한다.

  python badge_calib.py --scan <스캔 폴더> --marks "[12.5, 340.0]" [--save --data-dir <감지기 데이터 폴더>]

stdout 으로 JSON 한 줄 (type=result | error).

표본 잡는 법 (M 은 '교전 끝' 한 점만 알려 준다):
- 칼 있음: 각 표시 직전(-20초 ~ +10초)에 끝난 '기본 X 칼' 구간의 밝은 칼 프레임 (칼은 깜빡인다).
  그런 구간이 없으면 표시 8초 전 ~ 1초 전 프레임 (사용자 표시를 정답으로 믿는다).
- 칼 없음: 배지는 보이는데 기본 칼 점수가 낮고, 모든 표시·칼 구간에서 15초 넘게 떨어진 프레임.
"""
from __future__ import annotations

import argparse
import base64
import csv
import json
import sys
import time
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).parent))

from swords import DEFAULT_THRESHOLD, PAD, SwordModel, fit, hold_flags, pale_map, shifted_best  # noqa: E402
from utf8_io import use_utf8_stdio  # noqa: E402

MARK_BEFORE_SEC = 20.0  # 표시보다 이만큼 앞에서 끝난 칼 구간까지 그 표시의 교전으로 본다
MARK_AFTER_SEC = 10.0  # 표시 뒤로 이만큼까지 칼이 남아 있어도 같은 교전
FALLBACK_WINDOW = (-8.0, -1.0)
NEG_MARGIN_SEC = 15.0
MATCH_SEC = 10.0  # 보정 후 구간 끝이 표시와 이 안이면 '맞음'
MAX_SAMPLES = 1500
GAP_FILL = 2
MIN_RUN = 2


def runs(flags: np.ndarray, gap: int = GAP_FILL, min_len: int = MIN_RUN) -> list[tuple[int, int]]:
    """True 구간 [시작, 끝] (인덱스, 끝 포함). gap 이하 빈칸은 메우고 min_len 미만은 버린다."""
    out: list[list[int]] = []
    for i, f in enumerate(flags):
        if not f:
            continue
        if out and i - out[-1][1] - 1 <= gap:
            out[-1][1] = i
        else:
            out.append([i, i])
    return [(a, b) for a, b in out if b - a + 1 >= min_len]


def trim_to_bright(rs: list[tuple[int, int]], bright: np.ndarray) -> list[tuple[int, int]]:
    """깜빡임 유지로 늘어난 꼬리를 잘라 구간 끝 = 마지막으로 밝은 칼이 보인 프레임."""
    out = []
    for a, b in rs:
        idx = [i for i in range(a, b + 1) if bright[i]]
        if idx:
            out.append((idx[0], idx[-1]))
    return out


def load_scan(d: Path) -> dict:
    rows = list(csv.DictReader(open(d / "frames.csv", encoding="utf-8")))
    patches = np.load(d / "patches.npy")
    meta = json.loads((d / "scan.json").read_text(encoding="utf-8"))
    return {
        "meta": meta,
        "t": np.array([float(r["t"]) for r in rows]),
        "present": np.array([r["present"] == "1" for r in rows]),
        "color": np.array([r["color_combat"] == "1" for r in rows]),
        "prior": np.array([float(r["swords"]) for r in rows]),
        "pale": [pale_map(p) for p in patches],
        "patches": patches,
    }


def png_url(patch: np.ndarray, scale: int = 4) -> str:
    big = cv2.resize(patch, None, fx=scale, fy=scale, interpolation=cv2.INTER_NEAREST)
    ok, buf = cv2.imencode(".png", cv2.cvtColor(big, cv2.COLOR_RGB2BGR))
    return "data:image/png;base64," + base64.b64encode(buf.tobytes()).decode() if ok else ""


def subsample(idx: list[int], n: int) -> list[int]:
    if len(idx) <= n:
        return idx
    return [idx[i] for i in np.linspace(0, len(idx) - 1, n).astype(int)]


def analyze(scan_dir: Path, marks: list[float]) -> tuple[dict, SwordModel]:
    s = load_scan(scan_dir)
    t, present, prior = s["t"], s["present"], s["prior"]
    n = len(t)
    marks = sorted(float(m) for m in marks)
    fps = s["meta"].get("fps", 2.0)

    prior_bright = prior >= DEFAULT_THRESHOLD
    prior_runs = trim_to_bright(runs(hold_flags(t, prior_bright)), prior_bright)
    pos: set[int] = set()
    mark_src: list[dict] = []
    used_runs: set[int] = set()
    for m in marks:
        best, best_d = None, None
        for ri, (a, b) in enumerate(prior_runs):
            d = t[b] - m
            if -MARK_BEFORE_SEC <= d <= MARK_AFTER_SEC and (best_d is None or abs(d) < abs(best_d)):
                best, best_d = ri, d
        if best is not None:
            a, b = prior_runs[best]
            used_runs.add(best)
            # 깜빡임의 어두운 단계는 칼이 거의 안 보이므로 '칼 있음' 표본에서 뺀다
            pos.update(i for i in range(a, b + 1) if prior_bright[i])
            mark_src.append({"t": m, "source": "swords", "priorEnd": float(t[b]), "priorDelta": float(best_d)})
        else:
            w = [i for i in range(n) if FALLBACK_WINDOW[0] <= t[i] - m <= FALLBACK_WINDOW[1] and present[i]]
            pos.update(w)
            mark_src.append({"t": m, "source": "window", "frames": len(w)})
    if not marks:
        # 표시가 없으면 기본 칼 구간 전체를 '칼 있음'으로 보고 스스로 다듬는다 (신뢰도 낮음)
        for a, b in prior_runs:
            pos.update(i for i in range(a, b + 1) if prior_bright[i])

    busy = [(m - NEG_MARGIN_SEC, m + NEG_MARGIN_SEC) for m in marks]
    busy += [(t[a] - NEG_MARGIN_SEC, t[b] + NEG_MARGIN_SEC) for a, b in prior_runs]
    neg = [
        i for i in range(n)
        if present[i] and prior[i] < DEFAULT_THRESHOLD * 0.5 and i not in pos
        and not any(lo <= t[i] <= hi for lo, hi in busy)
    ]
    pos_l = subsample(sorted(pos), MAX_SAMPLES)
    neg_l = subsample(neg, MAX_SAMPLES)
    weights, stats = fit([s["pale"][i] for i in pos_l], [s["pale"][i] for i in neg_l])
    model = SwordModel(weights, stats["threshold"], "calibrated")

    learned = np.array([shifted_best(p, weights, PAD) for p in s["pale"]])
    learned_bright = (learned >= model.threshold) & present | (learned >= model.threshold * 1.5)
    learned_runs = trim_to_bright(runs(hold_flags(t, learned_bright)), learned_bright)

    # 표시별 채점: 표시 근처에서 끝난 (보정 후) 칼 구간
    mark_eval = []
    matched_runs: set[int] = set()
    for src in mark_src:
        m = src["t"]
        best, best_d = None, None
        for ri, (a, b) in enumerate(learned_runs):
            d = t[b] - m
            if -MARK_BEFORE_SEC <= d <= MARK_AFTER_SEC and (best_d is None or abs(d) < abs(best_d)):
                best, best_d = ri, d
        if best is not None:
            matched_runs.add(best)
        i_before = int(np.argmin(np.abs(t - (m - 3))))
        i_after = int(np.argmin(np.abs(t - (m + 6))))
        mark_eval.append({
            **src,
            "matched": bool(best is not None and abs(best_d) <= MATCH_SEC),
            "start": float(t[learned_runs[best][0]]) if best is not None else None,
            "end": float(t[learned_runs[best][1]]) if best is not None else None,
            "delta": float(best_d) if best is not None else None,
            "before": png_url(s["patches"][i_before]),
            "after": png_url(s["patches"][i_after]),
            "beforeScore": float(learned[i_before]),
            "afterScore": float(learned[i_after]),
        })
    unmarked = []
    for ri, (a, b) in enumerate(learned_runs):
        if ri in matched_runs:
            continue
        mid = (a + b) // 2
        unmarked.append({
            "start": float(t[a]), "end": float(t[b]),
            "peak": float(learned[a:b + 1].max()),
            "image": png_url(s["patches"][mid]) if len(unmarked) < 30 else "",
        })

    pos_arr, neg_arr = np.array(pos_l), np.array(neg_l)
    color_pos = float(s["color"][pos_arr].mean()) if len(pos_arr) else None
    color_neg = float(s["color"][neg_arr].mean()) if len(neg_arr) else None
    matched = sum(1 for e in mark_eval if e["matched"])
    verdict = judge(stats, matched, len(marks))
    model.meta = {
        "video": Path(s["meta"]["video"]).name,
        "marks": len(marks),
        "matched": matched,
        "createdAt": int(time.time()),
        **{k: stats[k] for k in ("balancedAccuracy", "posMean", "negMean", "gap10_90", "nPos", "nNeg")},
    }
    result = {
        "type": "result",
        "scanDir": str(scan_dir),
        "video": s["meta"]["video"],
        "fps": fps,
        "frames": n,
        "duration": float(t[-1]) if n else 0.0,
        "presentRatio": float(present.mean()) if n else 0.0,
        "threshold": model.threshold,
        "defaultThreshold": DEFAULT_THRESHOLD,
        "stats": stats,
        "colorRule": {"onSwords": color_pos, "onNormal": color_neg},
        "marks": mark_eval,
        "matched": matched,
        "unmarked": unmarked,
        "verdict": verdict,
        "series": {
            "t": [round(float(v), 2) for v in t],
            "prior": [round(float(v), 3) for v in prior],
            "learned": [round(float(v), 3) for v in learned],
            "present": [int(v) for v in present],
        },
    }
    return result, model


def judge(stats: dict, matched: int, marks: int) -> dict:
    ok_sep = stats["balancedAccuracy"] >= 0.97 and stats["gap10_90"] > 0.05
    ok_marks = marks == 0 or matched / marks >= 0.8
    if marks == 0:
        level, text = "warn", "M 표시가 없어 기본 칼 모양만으로 학습했습니다. 교전 끝마다 M을 눌러 주면 더 정확합니다."
    elif ok_sep and ok_marks:
        level, text = "ok", f"칼 아이콘으로 교전 배지를 구분할 수 있습니다 (표시 {matched}/{marks}개 일치)."
    elif ok_sep:
        level, text = "warn", f"칼 있음/없음은 잘 갈리지만 표시 {marks - matched}개가 칼 구간과 맞지 않습니다. 아래 그래프에서 확인해 주세요."
    else:
        level, text = "bad", "칼 있음/없음 점수가 충분히 갈리지 않습니다. 배지 위치(ROI)나 녹화 해상도를 확인해 주세요."
    return {"level": level, "text": text}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--scan", required=True)
    ap.add_argument("--marks", default="[]")
    ap.add_argument("--save", action="store_true")
    ap.add_argument("--data-dir")
    a = ap.parse_args()
    use_utf8_stdio()
    try:
        result, model = analyze(Path(a.scan), json.loads(a.marks))
        if a.save:
            if not a.data_dir:
                raise ValueError("--data-dir 가 필요합니다")
            result["savedTo"] = str(model.save(Path(a.data_dir)))
        sys.stdout.write(json.dumps(result, ensure_ascii=False) + "\n")
    except Exception as e:  # noqa: BLE001
        sys.stdout.write(json.dumps({"type": "error", "message": f"{type(e).__name__}: {e}"}, ensure_ascii=False) + "\n")
        sys.exit(1)


if __name__ == "__main__":
    main()
