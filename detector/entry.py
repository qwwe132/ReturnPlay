"""설치본용 단일 실행 파일 진입점 (PyInstaller 로 detector.exe 로 묶는다).

    detector.exe main  ...   → main.py        (실시간 감지 사이드카)
    detector.exe scan  ...   → scan_video.py  (배지 보정용 녹화본 스캔)
    detector.exe calib ...   → badge_calib.py (배지 보정 분석)

개발 중에는 이 파일을 거치지 않고 .venv 의 python 으로 각 스크립트를 바로 실행한다.
"""
from __future__ import annotations

import sys

COMMANDS = {"main": "main", "scan": "scan_video", "calib": "badge_calib"}


def run() -> None:
    if len(sys.argv) < 2 or sys.argv[1] not in COMMANDS:
        print(f"usage: detector.exe {{{'|'.join(COMMANDS)}}} [args...]", file=sys.stderr)
        sys.exit(2)
    name = COMMANDS[sys.argv[1]]
    sys.argv = [f"{name}.py", *sys.argv[2:]]
    if name == "main":
        import main as mod
    elif name == "scan_video":
        import scan_video as mod
    else:
        import badge_calib as mod
    mod.main()


if __name__ == "__main__":
    run()
