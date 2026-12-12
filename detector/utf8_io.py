"""앱과 주고받는 표준 입출력을 UTF-8 로 고정한다.

앱은 JSON 을 UTF-8 로 쓰고 읽는다. 설치본(PyInstaller 실행 파일)은 PYTHONUTF8·PYTHONIOENCODING 환경변수를 따르지 않아
한국어 윈도우에서는 cp949 가 된다 → 한글 계정 이름이 든 경로(dataDir)를 못 읽고, 한글 문구는 앱에서 깨진다.
"""
from __future__ import annotations

import sys


def use_utf8_stdio() -> None:
    # 입력의 깨진 바이트는 그 줄만 JSON 오류로 끝나게 (엄격하게 두면 줄을 읽다 프로세스가 죽는다)
    for stream, errors in ((sys.stdin, "replace"), (sys.stdout, "backslashreplace"), (sys.stderr, "backslashreplace")):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure:  # 테스트가 바꿔 끼운 스트림에는 없을 수 있다
            reconfigure(encoding="utf-8", errors=errors)
