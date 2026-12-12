# PyInstaller 설정: python -m PyInstaller detector/detector.spec --distpath build/detector-dist --workpath build/pyi
# 결과: build/detector-dist/detector/detector.exe (+ _internal), 설치본의 resources/detector 로 들어간다.
from pathlib import Path

from PyInstaller.utils.hooks import copy_metadata

HERE = Path(SPECPATH)

a = Analysis(
    [str(HERE / "entry.py")],
    pathex=[str(HERE)],
    hiddenimports=["main", "scan_video", "badge_calib"],
    # 결과 화면 "나가기" 템플릿 + OpenCV 라이선스 파일(LICENSE.txt, LICENSE-3RD-PARTY.txt — THIRD_PARTY_NOTICES.md)
    datas=[(str(HERE / "templates"), "templates"), *copy_metadata("opencv-python-headless")],
    excludes=["tkinter", "unittest", "pydoc", "matplotlib", "PIL"],
)
pyz = PYZ(a.pure)
# u = 출력 버퍼링 끔 (앱이 JSON 줄을 바로 읽어야 함)
# X utf8 = UTF-8 모드 (실행 파일은 PYTHONUTF8 환경변수를 안 따른다. 표준 입출력은 utf8_io.py 가 한 번 더 고정)
exe = EXE(
    pyz, a.scripts, [("u", None, "OPTION"), ("X utf8", None, "OPTION")],
    exclude_binaries=True, name="detector", console=True, upx=False,
)
coll = COLLECT(exe, a.binaries, a.datas, name="detector", upx=False)
