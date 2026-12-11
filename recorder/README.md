# ReturnPlay 녹화 헬퍼 (`returnplay-recorder.exe`)

OBS 를 설치하지 않아도 리플레이 버퍼가 돌도록 libobs(OBS Studio 의 녹화 엔진)를 내장한 별도 프로그램.
앱(일렉트론)이 자식 프로세스로 띄우고 stdin/stdout 한 줄 JSON 으로 조종한다.

**라이선스: GPL-2.0-or-later** ([LICENSE](LICENSE)). 앱 본체(MIT)와는 별도 프로세스로 통신만 한다.
OBS Studio 33.0.3 공식 배포판의 DLL·플러그인을 수정 없이 쓴다 (소스: https://github.com/obsproject/obs-studio/releases/tag/33.0.3).

## 빌드

```powershell
powershell -ExecutionPolicy Bypass -File recorder\scripts\build.ps1
```

- OBS 33.0.3 Windows zip 과 소스를 `D:\dev\obs-sdk\33.0.3` 에 내려받아 푼다 (`-SdkRoot` 로 바꿀 수 있음).
- `obs.dll` 내보내기 목록으로 `obs.lib` 를 만들고, MSVC(VS 2019/2022) + CMake 로 빌드.
- 결과: `build\recorder-dist` (약 55MB, OBS 배포판과 같은 구조 `bin/64bit`, `data/libobs`, `core/<플러그인>`).
- 게임 후킹 파일(graphics-hook, inject-helper, get-graphics-offsets)은 공식 배포판과 해시가 같은지, OBS 서명이 유효한지 검사한다.
- `obs-shim/obsconfig.h`: OBS 빌드 때 생성되는 헤더를 Windows 배포판 값으로 대신한 것.

## 화면 캡처 방식 (`capture`)

| 값 | 동작 |
|---|---|
| `auto` (기본) | 창 캡처(WGC) → 모니터 캡처 순. 게임 창이 맨 앞인데 `black_timeout_sec`(10초) 동안 화면이 검으면 모니터 캡처로. 게임 캡처는 넣지 않음 (아래) |
| `game` | 게임 캡처만 (OBS 기본 설정 그대로, 안티치트 호환 후킹 켬). `hook_timeout_sec` 는 auto 에 game 을 다시 넣을 때만 쓰임 |
| `window` | 창 캡처(Windows Graphics Capture)만 — 윈도우 11 은 노란 테두리 없음 |
| `monitor` | 게임 창이 있는 모니터 캡처만 |

자동에서 게임 캡처를 뺀 이유: 게임 하나에 게임 캡처 후킹은 한 프로그램만 연결된다. 헬퍼가 먼저 후킹하면
사용자가 같이 켠 OBS 의 게임 캡처가 `init_pipe: failed to start pipe` 로 계속 실패해 OBS 화면이 안 나온다.
클립 앱은 후킹을 양보하는 쪽이 맞고, 안티치트 걱정도 덜하다. 되돌리려면 `src/recorder.cpp` 의 `kAutoCaptureChain` 앞에 `"game"` 을 넣는다.

## 오디오 트랙

1 켠 소리 합본(재생·공유용) · 2 게임 프로세스 · 3 게임 외 소리(게임 프로세스만 뺀 PC 전체 소리, 윈도우 프로세스 루프백 exclude 모드 — Windows 10 2004 이상) · 4 마이크. 끈 소리는 소스를 만들지 않아 합본에도 들어가지 않는다.
소스별 최대 음량(dB)을 `meters` 알림으로 1초마다 보낸다 (콘솔에서 직접 돌리면 5초마다).

## 명령줄 시험

```powershell
build\recorder-dist\bin\64bit\returnplay-recorder-console.exe --dir D:\ReplayHelperTest --seconds 30 --autostart
```

실행 중에 `save` / `status` / `shot` / `stop` / `start` / `quit` 를 입력. `--help` 로 옵션 목록.
`node recorder\scripts\smoke-test.mjs` 는 띄우기 → 저장 → 스크린샷 → ffprobe 로 트랙 확인까지 자동으로 한다.
로그: `%LOCALAPPDATA%\ReturnPlay\recorder\logs`.

## 통신 (stdin/stdout 한 줄 JSON)

- 요청 `{"id":1,"cmd":"..."}` → 응답 `{"id":1,"ok":true,...}` 또는 `{"id":1,"ok":false,"error":"..."}`
- 명령: `configure {config:{...}}` · `start_buffer` · `stop_buffer` · `save`(저장이 끝나면 `path` 와 함께 응답) ·
  `screenshot {width,height,quality}`(`data_url` = JPEG base64, `game_minimized` = 게임 창 최소화 — 이때 화면은 마지막 장면에서 멈춰 있음) · `stop_frames` · `meters {interval_ms}` · `status` · `encoders` · `quit`
- 알림: `ready` · `status` · `saved {path}` · `buffer_stopped {code,error}` · `capture {hooked,exe}` ·
  `capture_changed {active,reason}` · `meters {sources}` · `error` · `exit`
- `status` 의 `capture_mode`(설정값) / `capture_active`(지금 쓰는 방식) / `capture_reason` / `game_window` / `game_minimized` / `black`
- stdin 이 닫히면(앱 종료) 정리하고 끝난다.
