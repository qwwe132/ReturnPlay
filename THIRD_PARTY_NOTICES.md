# Third-Party Notices

ReturnPlay itself is released under the MIT License (see [LICENSE](LICENSE)).
The ReturnPlay **installer** also contains the programs and libraries below. Each one keeps its own license.
The versions are the ones used for `ReturnPlay-Setup-0.1.0.exe`.

설치 파일(ReturnPlay-Setup)에 함께 들어가는 프로그램과 라이브러리입니다. 각자의 라이선스를 따릅니다.

## Source code included in this repository

| Component | License | Where |
|---|---|---|
| [lumia-briefing-room](https://github.com/NCookies/lumia-briefing-room) (commit `d063c419`) | MIT | `detector/lumia_detect/`, `vendor/lumia-briefing-room/` — full text in [LICENSE](LICENSE) and [vendor/lumia-briefing-room/LICENSE](vendor/lumia-briefing-room/LICENSE) |

## Bundled in the installer

| Component | Version | License | License text in the installed app |
|---|---|---|---|
| [Electron](https://www.electronjs.org/) | 33.4.11 | MIT | `LICENSE.electron.txt` |
| [Chromium](https://www.chromium.org/) (part of Electron) | — | BSD-3-Clause and others | `LICENSES.chromium.html` |
| [FFmpeg](https://ffmpeg.org/) via [ffmpeg-static](https://github.com/eugeneware/ffmpeg-static) 5.3.0 | 6.1.1 (gyan.dev essentials build) | **GPL-3.0** (binary) / ffmpeg-static package: GPL-3.0-or-later | `resources/app.asar.unpacked/node_modules/ffmpeg-static/ffmpeg.exe.LICENSE`, build info in `ffmpeg.exe.README` |
| [obs-websocket-js](https://github.com/obs-websocket-community-projects/obs-websocket-js) and its dependencies | 5.0.8 | MIT | `resources/app.asar` → `node_modules/*/LICENSE` |
| [OpenCV](https://opencv.org/) (opencv-python-headless) | 5.1.0.95 | Apache-2.0 | `resources/detector/_internal/opencv_python_headless-*.dist-info/LICENSE.txt` |
| FFmpeg inside OpenCV (`opencv_videoio_ffmpeg*.dll`) and other OpenCV third-party parts | — | LGPL-2.1 and others | `resources/detector/_internal/opencv_python_headless-*.dist-info/LICENSE-3RD-PARTY.txt` |
| [NumPy](https://numpy.org/) | 2.5.5 | BSD-3-Clause (bundled parts: see file) | `resources/detector/_internal/numpy-*.dist-info/licenses/` |
| [Python](https://www.python.org/) runtime | 3.14.0 | PSF License | https://docs.python.org/3/license.html |
| [PyInstaller](https://pyinstaller.org/) bootloader | 6.22.3 | GPL-2.0-or-later **with the bootloader exception** (allows distributing programs built with it under any license) | https://github.com/pyinstaller/pyinstaller/blob/develop/COPYING.txt |

### FFmpeg (GPL-3.0)

ReturnPlay runs FFmpeg as a separate program (`ffmpeg.exe`) to cut clips. It does not link to it.
The FFmpeg binary is the unmodified Windows build from [gyan.dev](https://www.gyan.dev/ffmpeg/builds/)
shipped by the `ffmpeg-static` npm package.

- License: GNU General Public License v3 — the full text ships next to the binary (`ffmpeg.exe.LICENSE`)
- Source code of this exact version: https://github.com/FFmpeg/FFmpeg/commit/e38092ef93
- Build configuration: `ffmpeg.exe.README` next to the binary

FFmpeg 은 ReturnPlay 가 별도 프로그램으로 실행만 하며(링크하지 않음), 수정하지 않은 gyan.dev 빌드입니다.
GPL-3.0 전문과 빌드 정보는 설치 폴더의 `ffmpeg.exe.LICENSE`, `ffmpeg.exe.README` 에 있고, 소스는 위 주소에서 받을 수 있습니다.

## Not bundled

- **OBS Studio** is not included. ReturnPlay talks to the OBS you installed yourself through obs-websocket.
- **Eternal Return** names, character names, game screens, logos and trademarks belong to Nimble Neuron.
  ReturnPlay is an unofficial fan tool and is not affiliated with Nimble Neuron.
  `detector/templates/exit_button.png` is a small mask taken from a game screen (see [LICENSE](LICENSE)).
  The README screenshots in `docs/screenshots/` contain an Eternal Return game frame (Nimble Neuron's work).
- [LuoRenMu/EternalReturnResource](https://github.com/LuoRenMu/EternalReturnResource) was only viewed to check character numbers. Nothing from it is included.
