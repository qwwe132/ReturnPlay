"""앱 아이콘 생성 (assets/icon.png 256px, assets/icon.ico, assets/tray.png 32px).
detector/.venv/Scripts/python scripts/make-icon.py
"""
import struct
import cv2
import numpy as np

S = 1024  # 크게 그리고 줄여서 가장자리를 부드럽게


def draw(size: int) -> np.ndarray:
    img = np.zeros((S, S, 4), np.uint8)
    r = 200
    bg = (40, 34, 30, 255)  # BGR 짙은 남색
    cv2.rectangle(img, (r, 0), (S - r, S), bg, -1)
    cv2.rectangle(img, (0, r), (S, S - r), bg, -1)
    for cx, cy in ((r, r), (S - r, r), (r, S - r), (S - r, S - r)):
        cv2.circle(img, (cx, cy), r, bg, -1, cv2.LINE_AA)
    cv2.circle(img, (S // 2, S // 2), 330, (60, 60, 230, 255), -1, cv2.LINE_AA)  # 빨간 녹화 원
    tri = np.array([[430, 330], [430, 694], [720, 512]], np.int32)  # 흰 재생 삼각형
    cv2.fillPoly(img, [tri], (255, 255, 255, 255), cv2.LINE_AA)
    return cv2.resize(img, (size, size), interpolation=cv2.INTER_AREA)


def png(img: np.ndarray) -> bytes:
    return cv2.imencode(".png", img)[1].tobytes()


cv2.imwrite("assets/icon.png", draw(256))
cv2.imwrite("assets/tray.png", draw(32))
sizes = [256, 64, 48, 32, 16]
blobs = [png(draw(s)) for s in sizes]
head = struct.pack("<HHH", 0, 1, len(sizes))
off = 6 + 16 * len(sizes)
entries = b""
for s, b in zip(sizes, blobs):
    entries += struct.pack("<BBBBHHII", s % 256, s % 256, 0, 0, 1, 32, len(b), off)
    off += len(b)
open("assets/icon.ico", "wb").write(head + entries + b"".join(blobs))
print("ok")
