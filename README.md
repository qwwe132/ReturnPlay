# 타임 트레일

OBS 리플레이 버퍼를 이용해 **F9를 누른 시점 기준 앞 30초 + 뒤 30초** 클립을 저장하고, 마커 타임라인으로 확인하는 Electron 앱.

## OBS 준비
1. **도구 → WebSocket 서버 설정**: 서버 활성화, 포트(기본 4455), 비밀번호 확인
2. **설정 → 출력 → 리플레이 버퍼**: 활성화, **최대 리플레이 시간 ≥ 120초** (앱의 "최대 클립 길이" 이상)

## 설치 (설치 파일)
`release\TimeTrail-Setup-<버전>.exe` 실행 → 설치 폴더 선택 → 완료. Python 감지기가 같이 들어 있어 따로 설치할 것이 없음.
- **윈도우 시작 시 트레이로 실행** (기본 켜짐, 설정·트레이 메뉴에서 끄기). 창의 X는 트레이로 숨기기, 종료는 트레이 메뉴 "종료"
- **게임 감시** (기본 켜짐): `EternalReturn.exe`가 뜨면
  1. OBS가 안 켜져 있으면 `obs64.exe --startreplaybuffer --disable-shutdown-check`로 실행 (창은 그대로 보임, 비정상 종료 뒤 뜨는 안전 모드 확인 창은 건너뜀)
  2. obs-websocket 연결될 때까지 최대 90초 재시도 → 리플레이 버퍼 확인 → 교전 감지 시작
  3. **판 시작·끝은 화면으로 판단** (게임을 켠 채 여러 판을 해도 판마다 나뉨, 아래 "판 나누기")
  4. 판이 끝나면 대기 중 클립 즉시 저장 → **이번 판 클립 알림** (누르면 앱 열림, 사냥/불확실 클립은 개수만)
  5. 게임이 꺼지면(8초 이상 안 보이면) 열린 판을 닫고 감지 중지. OBS는 켜 둔 채로 둠
- **OBS 실행 파일**: 레지스트리(`HKLM\SOFTWARE\OBS Studio`) → `Program Files\obs-studio` → Steam 라이브러리 순으로 자동으로 찾음. 못 찾으면 설정 → OBS 실행 파일 "지정"
- OBS WebSocket 비밀번호는 앱 상단에서 한 번 연결하면 저장됨 (다음부터 게임이 뜰 때 자동 연결)
- 설정 폴더는 개발 때와 같은 `%APPDATA%\game-clip-assistant`

## 화면
- **위**: 판(게임 한 판) 카드 — 화면으로 잡은 판 시작~끝 기준. 기록 없는 클립은 15분 간격으로 묶어 "기록 없음" 판으로 표시.
  카드 문구 `PvP 교전 M · 클립 K · 사냥/불확실 U`, 아이콘 숫자는 PvP 교전 수
- **사냥/불확실 클립** = PvP 점수가 0이고 F9 마커도 없는 클립(동물 사냥 등). 지우지 않고 기본으로 **접어 둠** —
  타임라인 위 "사냥/불확실 N개 보기"를 켜면 회색으로 같이 나옴. 설정 → 클립의 "최대 개수"/"보관 일수"(0 = 무제한)를 넣으면
  판이 끝날 때·앱 시작 때 넘치거나 오래된 것부터 휴지통으로
- 상단 상태: "판 진행 중" / "게임 켜짐 (판 대기)"
- **가운데**: 선택한 클립 재생 (끝나면 같은 판의 다음 클립으로). 제목 줄에서 이전/다음 교전, 폴더 열기, 삭제
- **아래**: 판 전체 타임라인 — 교전마다 칼 교차 아이콘(PvP 신호가 있으면 빨강), 아래 막대에 교전 구간과 저장된 클립 구간, F9 마커는 노란 마름모. 아이콘을 누르면 교전 3초 전부터 재생
- 단축키: `Space` 재생/정지, `Alt+←/→` 이전/다음 교전
- **설정**은 왼쪽 아래 톱니바퀴. 배지 보정·숫자 본보기·ROI 확인과 감지 프레임·Python 경로·감지 기록은 **개발용**이라 개발 실행(`npm start`)이나 설치본을 `--dev`로 실행할 때만 보임
- 앱 이름은 `src/shared/brand.ts`(+ package.json `build.productName`), 아이콘 원본은 `assets/icon.svg` → `npm run icon`으로 icon.png·icon.ico(16/32/48/256)·tray.png 생성

## 설치 파일 만들기
```
npm install
detector\.venv\Scripts\python -m pip install -r detector\requirements.txt -r detector\requirements-build.txt
npm run dist            # 감지기 detector.exe(PyInstaller) + electron-builder NSIS → release\
```

## 개발 실행
```
npm install
npm start
```

## 동작
- F9 시각 T → T+30초에 `SaveReplayBuffer` 호출 → 저장 파일 끝 60초를 ffmpeg로 잘라 `동영상\GameClips\clip_*.mp4`
- 대기 중 F9를 또 누르면 같은 클립에 마커를 추가하고 저장을 뒤로 미룸 (최대 클립 길이까지)
- 트림 성공 시 OBS 원본 리플레이 파일(`ReplayBufferSaved`로 받은 경로 하나)을 삭제. 잠겨 있으면 최대 5회 재시도. 설정의 "OBS 원본 리플레이 유지"로 끌 수 있음. 트림 실패 시 원본은 남김
- 버퍼 정지 시 대기 중인 클립은 그때까지 분량으로 즉시 저장
- 트림은 재인코딩 없는 스트림 복사라 시작점이 직전 키프레임으로 1~2초 당겨질 수 있음 (마커 위치는 실제 길이 기준으로 보정)

## 실시간 교전 감지 (이터널 리턴)
- 감지 프로세스: `detector/` (Python). 처음 한 번:
  ```
  python -m venv detector\.venv
  detector\.venv\Scripts\python -m pip install -r detector\requirements.txt
  ```
- OBS 현재 장면을 `GetSourceScreenshot`으로 초당 2프레임, 1920x1080 JPEG로 캡처해 감지기에 넘김 (캔버스가 4K여도 1080으로 줄여 받음, OCR 없음)
- **교전 판정 = 배지 위 칼 두 개(X) 아이콘** (`detector/swords.py`). 원본의 배지 색 규칙은 '배지가 보이는지'만 판단
  - 칼은 약 1.05초 주기로 깜빡이고(어두운 단계엔 거의 안 보임), 새로 맞으면 애니메이션이 다시 시작됨 →
    최근 2.5초 안에 밝은 칼이 2번 이상 보였으면 1.6초 동안 교전 유지, 구간 끝은 마지막으로 칼이 보인 시점
  - 실제 녹화본(23분) 검증: 칼 없는 프레임 최고 점수 0.074, 밝은 칼 최저 0.187 → 기본 문턱 0.13
- **배지 보정** (개발용, 왼쪽 레일): 녹화본을 앱에서 재생하며 교전이 끝날 때마다 `M` → "분석"(2fps 스캔) →
  표시 시점과 칼 구간을 비교해 보고 "이 기준 저장". 저장 안 하면 기본 X 모양 기준을 씀
- 교전 배지 구간이 끝나면 PvP 점수(가장 큰 신호 하나) 계산 → 앞뒤 30초 클립 저장 → 점수·신호를 클립 태그로
  | 신호 | 점수 | 판단 |
  |---|---|---|
  | 킬/어시 | 1.0 | 숫자 본보기가 있으면 K/A 숫자 증가. 없으면 **K/A 칸 글자 모양이 새로 바뀜** (`detector/hud_signals.py`, 2프레임 연속 확인) |
  | 내 사망 | 0.9 | 어두운 화면 5초 이상 (3초 이내 조각은 합침), 교전 끝 8초 안에 시작 |
  | 팀원 사망 | 0.8 | 팀원 초상화 사망 표시 |
  | **팀원 교전** | 0.5 | 구간의 30% 이상 동안 팀원 초상화 테두리가 빨강 (내 화면은 사냥·이동 중이어도 팀원이 싸우는 장면) |
- **대기로비 제외**: 화면 위쪽 시계(1080 기준 `922,14 – 998,36`)가 10초 넘게 그대로면 로비. 교전 구간의 절반 이상이
  로비면 클립을 만들지 않고 감지기 로그에 "대기로비 교전 제외"만 남김
- 실제 녹화본 재채점(23분, 라벨 비교): 대기로비 2개 제외, 본게임 교전 9개 중 7개 잡음, 사냥 17개 중 오탐 1개(팀원 사망)
- **판 나누기** (`detector/match_state.py`, 게임 프로세스가 아니라 화면 기준):
  - 시작: 상단 시계가 움직이는 상태(대기로비는 시계가 멈춤)가 15초 이어지면. 시작 시각은 처음 움직인 때
  - 끝 (먼저 오는 것): 결과 화면·순위표의 흰 "나가기" 글자(`detector/templates/exit_button.png` 템플릿, 2번 연속) /
    시계가 멈춤(바로 다음 판 대기로비) / 배지·시계가 90초 동안 안 보임 / 게임 종료. 끝 시각은 마지막으로 시계가 움직인 때
  - 검증: video.mp4 한 판(시작 2:13.5, 결과 화면 23:07.5, 대기로비 오탐 없음), 다른 사람 방송 3시간 VOD 11판 —
    11판 모두 1:1로 나뉨, 끝 시각은 참고 저장소 판 구간과 30초 안. 참고 저장소는 로딩·대기로비도 판에 넣어 시작이 2~3분 빠름.
    배지는 시작 조건에서 뺌 (코발트 프로토콜 모드는 배지가 거의 안 잡혀 시작이 9분 늦었음)
- **ROI 확인** (개발용): 왼쪽 레일 → OBS 캡처에 감지 ROI를 그려 좌표가 맞는지 확인
- **숫자 본보기** (개발용): K/A 판독용. 감지 중 모인 숫자 조각 묶음에 0~9를 붙이면 생성 (0~9가 다 모이면 K/A 칸 모양 변화 대신 숫자 판독 사용)
- 감지 로직·좌표 출처: [lumia-briefing-room](https://github.com/NCookies/lumia-briefing-room) (MIT) — [vendor/lumia-briefing-room](vendor/lumia-briefing-room/README.md)

## 테스트
```
npm run test:detector   # 감지 엔진 단위 테스트 (합성 프레임)
npm run test:e2e        # 가짜 OBS + 앱 + 감지기 전체 흐름(1080/4K 캔버스) + 배지 보정 화면 + 게임 감시 자동 세션, 단계별 제한 시간
node scripts/e2e-auto.mjs --packaged   # 각 e2e 에 --packaged 를 붙이면 release\win-unpacked 설치본(묶인 detector.exe)으로 검사
```
- `e2e-auto.mjs`: node.exe 복사본(`FakeGame.exe`)을 게임으로, csc 로 컴파일한 `fake-obs64.exe`(`scripts/fake-obs-launcher.cs`)를 OBS 로 써서
  OBS 실행 옵션·작업 폴더·1회 실행·시작 프로그램 미등록, 그리고 가짜 화면(대기로비 → 본게임 → 교전 → 결과 화면 반복)으로
  로비에선 판이 안 열림·결과 화면에서 판 끝 + 대기 클립 즉시 저장 + 알림·게임을 켠 채 다음 판이 따로 열림·게임 종료 시 판 닫힘을 확인

## 구조
| 파일 | 역할 |
|---|---|
| `src/main/main.ts` | 창, 트레이, 시작 프로그램, 알림, 전역 단축키, IPC |
| `src/main/autoSession.ts` | 게임 감시 → OBS 실행·연결 → 감지 시작 / 종료 |
| `detector/match_state.py` | 화면 기준 판 시작·끝 (시계 움직임, "나가기" 버튼, HUD 사라짐) |
| `src/main/processWatch.ts` | 게임 프로세스 감시 (tasklist 폴링) |
| `src/main/obsLocator.ts` | OBS 실행 파일 자동 찾기 |
| `detector/entry.py`, `detector/detector.spec` | 설치본용 감지기 단일 실행 파일 (`detector.exe main/scan/calib`) |
| `src/main/obs.ts` | obs-websocket v5 래퍼 |
| `src/main/clipManager.ts` | 마커 → 대기 → 저장 → 트림 → 클립 등록 |
| `src/main/ffmpeg.ts` | 길이 측정, 끝 N초 자르기 (ffmpeg-static) |
| `src/main/store.ts` | 설정/클립 JSON 저장 (`%APPDATA%\game-clip-assistant\store.json`) |
| `src/preload/preload.ts` | `window.api` 브리지 |
| `src/renderer/*` | UI (판 카드, 큰 플레이어, 판 타임라인, 설정 창, 개발용 창), `icons.ts` 선 아이콘 |
| `src/shared/brand.ts` | 앱 이름 |
