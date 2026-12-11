# Third-Party Notices

ReturnPlay itself is released under the MIT License (see [LICENSE](LICENSE)),
except the built-in recorder in `recorder/`, which is GPL-2.0-or-later (see [recorder/LICENSE](recorder/LICENSE)).
The ReturnPlay **installer** also contains the programs and libraries below. Each one keeps its own license.
The versions are the ones used for `ReturnPlay-Setup-0.3.0.exe`.

설치 파일(ReturnPlay-Setup)에 함께 들어가는 프로그램과 라이브러리입니다. 각자의 라이선스를 따릅니다.

## Source code included in this repository

| Component | License | Where |
|---|---|---|
| [lumia-briefing-room](https://github.com/NCookies/lumia-briefing-room) (commit `d063c419`) | MIT | `detector/lumia_detect/`, `vendor/lumia-briefing-room/` — full text in [LICENSE](LICENSE) and [vendor/lumia-briefing-room/LICENSE](vendor/lumia-briefing-room/LICENSE) |

## Bundled in the installer

| Component | Version | License | License text in the installed app |
|---|---|---|---|
| [OBS Studio](https://obsproject.com/) (libobs, win-capture, win-wasapi, obs-ffmpeg, obs-nvenc, obs-x264, obs-qsv11 and their FFmpeg/x264 DLLs) — used by the built-in recorder `recorder/` | 33.0.3 (unmodified official Windows release) | **GPL-2.0-or-later** | `resources/recorder/LICENSE.obs-studio.txt`, `resources/recorder/LICENSE.txt`, `resources/recorder/SOURCE.txt` |
| [Electron](https://www.electronjs.org/) | 33.4.11 | MIT | `LICENSE.electron.txt` |
| [Chromium](https://www.chromium.org/) (part of Electron) | — | BSD-3-Clause and others | `LICENSES.chromium.html` |
| [FFmpeg](https://ffmpeg.org/) via [ffmpeg-static](https://github.com/eugeneware/ffmpeg-static) 5.3.0 | 6.1.1 (gyan.dev essentials build) | **GPL-3.0** (binary) / ffmpeg-static package: GPL-3.0-or-later | `resources/app.asar.unpacked/node_modules/ffmpeg-static/ffmpeg.exe.LICENSE`, build info in `ffmpeg.exe.README` |
| [obs-websocket-js](https://github.com/obs-websocket-community-projects/obs-websocket-js) and its dependencies | 5.0.8 | MIT | `resources/app.asar` → `node_modules/*/LICENSE` |
| [OpenCV](https://opencv.org/) (opencv-python-headless) | 5.1.0.95 | Apache-2.0 | `resources/detector/_internal/opencv_python_headless-*.dist-info/LICENSE.txt` |
| FFmpeg inside OpenCV (`opencv_videoio_ffmpeg*.dll`) and other OpenCV third-party parts | — | LGPL-2.1 and others | `resources/detector/_internal/opencv_python_headless-*.dist-info/LICENSE-3RD-PARTY.txt` |
| [NumPy](https://numpy.org/) | 2.5.5 | BSD-3-Clause (bundled parts: see file) | `resources/detector/_internal/numpy-*.dist-info/licenses/` |
| [Python](https://www.python.org/) runtime | 3.14.0 | PSF License | https://docs.python.org/3/license.html |
| [PyInstaller](https://pyinstaller.org/) bootloader | 6.22.3 | GPL-2.0-or-later **with the bootloader exception** (allows distributing programs built with it under any license) | https://github.com/pyinstaller/pyinstaller/blob/develop/COPYING.txt |

### Built-in recorder — OBS Studio / libobs (GPL-2.0-or-later)

The built-in recorder (`resources/recorder/bin/64bit/returnplay-recorder.exe`) is a separate program that links to libobs.
It is licensed under the GNU General Public License v2 or later; its source code is the `recorder/` folder of this repository
(https://github.com/qwwe132/ReturnPlay/tree/main/recorder). The ReturnPlay app itself (MIT) only starts it and talks to it over a pipe.

- OBS Studio files (`obs.dll`, `core/*`, `data/*`, FFmpeg/x264 DLLs, game-capture hook files) are copied **unmodified** from the official
  OBS Studio 33.0.3 Windows release: https://github.com/obsproject/obs-studio/releases/tag/33.0.3
- Source code of that exact version: https://github.com/obsproject/obs-studio/tree/33.0.3
  (FFmpeg/x264 sources used by that release: https://github.com/obsproject/obs-deps)
- Full license text: `resources/recorder/LICENSE.txt` (GPL-2.0) and `resources/recorder/LICENSE.obs-studio.txt`

내장 녹화 프로그램은 OBS Studio(libobs)를 이용한 별도 프로그램이며 GPL-2.0 이상을 따릅니다. 소스는 이 저장소의 `recorder/` 폴더,
OBS 파일은 공식 33.0.3 배포판을 수정 없이 그대로 넣었고 소스는 위 주소에 있습니다. 앱 본체(MIT)는 이 프로그램을 실행하고 파이프로 통신만 합니다.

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

- The **OBS Studio application** (its UI, `obs64.exe`) is not included — only the libobs parts listed above, for the built-in recorder.
  In OBS mode, ReturnPlay talks to the OBS you installed yourself through obs-websocket.
  OBS Studio 프로그램 자체는 들어 있지 않고, 내장 녹화에 필요한 libobs 부분만 위 표처럼 들어 있습니다. OBS 모드에서는 직접 설치한 OBS 를 obs-websocket 으로 씁니다.
- **Eternal Return** names, character names, game screens, logos and trademarks belong to Nimble Neuron.
  ReturnPlay is an unofficial fan tool and is not affiliated with Nimble Neuron.
  `detector/templates/exit_button.png` is a small mask taken from a game screen (see [LICENSE](LICENSE)).
  The README screenshots in `docs/screenshots/` contain an Eternal Return game frame (Nimble Neuron's work).
- [LuoRenMu/EternalReturnResource](https://github.com/LuoRenMu/EternalReturnResource) was only viewed to check character numbers. Nothing from it is included.
