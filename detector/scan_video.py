"""녹화본 배지 스캔: 영상을 2fps 로 훑으며 배지 조각과 판정 근거를 기록한다.

  python scan_video.py --video <녹화본> --ffmpeg <ffmpeg.exe> --out <폴더> --roi x0,y0,x1,y1 [--fps 2] [--duration 초]

--roi 는 1920x1080 기준 배지 ROI. 영상은 1920x1080 으로 맞춰 읽는다 (게임 해상도 기준).
stdout 으로 JSON 한 줄씩: progress / done / error.

<out>/
  scan.json       영상 경로·크기·수정시각·fps·프레임 수
  frames.csv      n,t,present,color_combat,orange,yellow,blue,green,swords  (swords = 기본 X 칼 점수)
  patches.npy     (N, 34+2PAD, 39+2PAD, 3) uint8 배지 조각 (RGB, 둘레 PAD 포함)
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).parent))

from lumia_detect.badge import classify_badge, read_badge  # noqa: E402
from swords import CANON_H, CANON_W, PAD, SwordModel, pale_map  # noqa: E402
from utf8_io import use_utf8_stdio  # noqa: E402

REF_BADGE = (52, 45)  # 원본 규칙(2560 기준 ROI 크기)으로 '배지 있음'을 볼 때의 크기
FRAME_W, FRAME_H = 1920, 1080


def emit(msg: dict) -> None:
    sys.stdout.write(json.dumps(msg, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def scan(video: Path, ffmpeg: str, out: Path, roi: list[int], fps: float, duration: float | None) -> dict:
    x0, y0, x1, y1 = roi
    if (x1 - x0, y1 - y0) != (CANON_W, CANON_H):
        raise ValueError(f"배지 ROI 크기가 {x1 - x0}x{y1 - y0} 입니다 (1080p 기준 {CANON_W}x{CANON_H} 필요)")
    # 화면 밖으로 나가는 부분은 ffmpeg crop 이 못 하므로 pad 로 화면 안쪽만 자르고 나중에 채운다
    cx0, cy0 = max(0, x0 - PAD), max(0, y0 - PAD)
    cx1, cy1 = min(FRAME_W, x1 + PAD), min(FRAME_H, y1 + PAD)
    cw, ch = cx1 - cx0, cy1 - cy0
    # 16:9 보다 넓은 녹화본(21:9 등)은 세로 1080 에 맞추고 가운데 1920 을 본다 — 배지는 화면 가운데 기준으로 붙는다.
    # 16:9 면 예전처럼 1920x1080 으로 맞춘 것과 같다 (좁은 화면은 예전대로 늘려서 맞춤)
    vf = (f"fps={fps},scale='if(gt(a,1.79),-2,{FRAME_W})':{FRAME_H}:flags=area,"
          f"crop={cw}:{ch}:(iw-{FRAME_W})/2+{cx0}:{cy0}")
    ffmpeg = os.path.abspath(ffmpeg) if os.path.exists(ffmpeg) else ffmpeg  # 상대 경로면 Windows 가 못 찾음
    cmd = [ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-i", str(video),
           "-an", "-sn", "-dn", "-vf", vf, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]
    out.mkdir(parents=True, exist_ok=True)
    model = SwordModel.default()
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    size = cw * ch * 3
    patches: list[np.ndarray] = []
    rows: list[str] = ["n,t,present,color_combat,orange,yellow,blue,green,swords"]
    last_emit = 0.0
    n = 0
    assert proc.stdout
    while True:
        buf = proc.stdout.read(size)
        if not buf or len(buf) < size:
            break
        piece = np.frombuffer(buf, dtype=np.uint8).reshape(ch, cw, 3)
        patch = cv2.copyMakeBorder(piece, cy0 - (y0 - PAD), (y1 + PAD) - cy1, cx0 - (x0 - PAD), (x1 + PAD) - cx1,
                                   cv2.BORDER_REPLICATE)
        inner = patch[PAD:PAD + CANON_H, PAD:PAD + CANON_W]
        ref = cv2.resize(inner, REF_BADGE, interpolation=cv2.INTER_CUBIC)
        present_combat = read_badge(ref)
        c = classify_badge(ref)
        t = n / fps
        sc = model.score_map(pale_map(patch))
        rows.append(",".join(str(v) for v in [
            n, f"{t:.2f}", int(present_combat is not None),
            "" if present_combat is None else int(present_combat),
            c.orange, c.yellow, c.blue, c.green, f"{sc:.4f}",
        ]))
        patches.append(patch.copy())
        n += 1
        now = time.monotonic()
        if now - last_emit > 0.5:
            last_emit = now
            emit({"type": "progress", "t": t, "duration": duration, "frames": n})
    err = proc.stderr.read().decode("utf-8", "replace").strip() if proc.stderr else ""
    code = proc.wait()
    if code != 0 and n == 0:
        raise RuntimeError(f"ffmpeg 실패 (code {code}): {err[-500:]}")
    if n == 0:
        raise RuntimeError("영상에서 프레임을 하나도 읽지 못했습니다")
    np.save(out / "patches.npy", np.stack(patches))
    (out / "frames.csv").write_text("\n".join(rows) + "\n", encoding="utf-8")
    st = video.stat()
    meta = {
        "video": str(video),
        "videoSize": st.st_size,
        "videoMtime": int(st.st_mtime),
        "fps": fps,
        "frames": n,
        "roi": roi,
        "pad": PAD,
        "scannedAt": int(time.time()),
        "ffmpegWarning": err[-500:] if err else None,
    }
    (out / "scan.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")
    return meta


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--video", required=True)
    ap.add_argument("--ffmpeg", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--roi", required=True)
    ap.add_argument("--fps", type=float, default=2.0)
    ap.add_argument("--duration", type=float, default=None)
    a = ap.parse_args()
    use_utf8_stdio()
    try:
        roi = [int(v) for v in a.roi.split(",")]
        meta = scan(Path(a.video), a.ffmpeg, Path(a.out), roi, a.fps, a.duration)
        emit({"type": "done", "dir": a.out, **meta})
    except Exception as e:  # noqa: BLE001
        emit({"type": "error", "message": f"{type(e).__name__}: {e}"})
        sys.exit(1)


if __name__ == "__main__":
    os.environ.setdefault("PYTHONUTF8", "1")
    main()
