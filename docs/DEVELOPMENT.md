# ReturnPlay 개발 문서

ReturnPlay = Electron 앱(`src/`) + Python 교전 감지기(`detector/`) + 내장 녹화 프로그램(`recorder/`, OBS Studio 의 libobs).
이 문서는 빌드·개발 실행, 클립 저장과 교전 감지가 동작하는 방식, 테스트, 파일 구조를 다룹니다. 사용법은 [사용 설명서](GUIDE.md).

- [설치 파일 만들기](#설치-파일-만들기) · [개발 실행](#개발-실행) · [개발용 화면](#개발용-화면)
- [동작](#동작) · [실시간 교전 감지](#실시간-교전-감지-이터널-리턴) · [테스트](#테스트) · [구조](#구조)

## 설치 파일 만들기
```
npm install
detector\.venv\Scripts\python -m pip install -r detector\requirements.txt -r detector\requirements-build.txt
npm run dist            # 감지기 detector.exe(PyInstaller) + 녹화 프로그램 + electron-builder NSIS → release\
npm run dist:release    # 공개용 (위는 시험용)
```
- **공개용(GitHub 에 올릴 설치본)은 꼭 `npm run dist:release`** 로 만듭니다. 파일 이름은 `ReturnPlay-Setup-<버전>.exe` 이고, 커밋하지 않은 수정이 있으면 만들지 않고 멈춥니다
- `npm run dist` 는 시험용입니다. 파일 이름이 `ReturnPlay-Setup-<버전>-test-<커밋>.exe` 이고 설정 → 앱 정보에도 "시험용"과 커밋이 나옵니다
  (커밋 안 한 수정이 섞였으면 이름에 `-dirty`, 앱 정보에 "+ 수정")
- 녹화 프로그램 빌드(`npm run build:recorder`)는 Visual Studio 2019 Build Tools 와 OBS Studio 공식 배포판·소스가 필요합니다. 프로젝트 폴더를 옮겼다면 `build\recorder-build` 폴더를 지우고 다시 빌드하세요 (CMake 캐시에 옛 경로가 남아 "CMake 구성 실패"가 남) — [recorder/README.md](../recorder/README.md)

## 개발 실행
```
npm install
npm start
```

## 개발용 화면
- 설정의 녹화 프로그램·버퍼 직접 켜기·원본 리플레이 유지·최소 PvP 점수, 배지 보정·숫자 본보기·ROI 확인과 감지 프레임·Python 경로·감지 기록은 **개발용**이라 개발 실행(`npm start`)이나 설치본을 `--dev`로 실행할 때만 보임
- 앱 이름은 `src/shared/brand.ts`(+ package.json `build.productName`), 아이콘 원본은 `assets/icon.svg` → `npm run icon`으로 icon.png·icon.ico(16/32/48/256)·tray.png 생성

## 동작
- F9 시각 T → T+10초(F9 뒤 시간 `manualPostSeconds`)에 리플레이 버퍼 저장 → T-30초(`manualPreSeconds`)부터 끝까지를 ffmpeg로 잘라 `<저장 폴더>`(기본 `동영상\GameClips`)에 저장.
  교전이 든 클립은 `fight_*.mp4`, F9만 있는 클립은 `clip_*.mp4`
- 대기 중 F9를 또 누르면 같은 클립에 마커를 추가하고 저장을 뒤로 미룸 (최대 클립 길이까지)
- 트림 성공 시 원본 리플레이 파일(저장된 경로 하나)을 삭제. 잠겨 있으면 최대 5회 재시도. 트림 실패 시 원본은 남김.
  개발판만 "원본 리플레이 유지"로 남길 수 있음
- 버퍼 정지 시 대기 중인 클립은 그때까지 분량으로 즉시 저장
- 트림은 재인코딩 없는 스트림 복사라 시작점이 직전 키프레임으로 1~2초 당겨질 수 있음 (마커 위치는 실제 길이 기준으로 보정)

## 실시간 교전 감지 (이터널 리턴)
- 감지 프로세스: `detector/` (Python). 처음 한 번:
  ```
  python -m venv detector\.venv
  detector\.venv\Scripts\python -m pip install -r detector\requirements.txt
  ```
- 녹화 중인 화면을 초당 2프레임, 1920x1080 JPEG로 받아 감지기에 넘김 (녹화 프로그램에서 받음. 4K여도 1080으로 줄여 받음, OCR 없음)
- **교전 판정 = 배지 위 칼 두 개(X) 아이콘** (`detector/swords.py`). 원본의 배지 색 규칙은 '배지가 보이는지'만 판단
  - 칼은 약 1.05초 주기로 깜빡이고(어두운 단계엔 거의 안 보임), 새로 맞으면 애니메이션이 다시 시작됨 →
    최근 2.5초 안에 밝은 칼이 2번 이상 보였으면 1.6초 동안 교전 유지, 구간 끝은 마지막으로 칼이 보인 시점
  - 실제 녹화본(23분) 검증: 칼 없는 프레임 최고 점수 0.074, 밝은 칼 최저 0.187 → 기본 문턱 0.13
- **배지 보정** (개발용, 왼쪽 레일): 녹화본을 앱에서 재생하며 교전이 끝날 때마다 `M` → "분석"(2fps 스캔) →
  표시 시점과 칼 구간을 비교해 보고 "이 기준 저장". 저장 안 하면 기본 X 모양 기준을 씀
- 교전 배지 구간이 끝나면 PvP 점수(가장 큰 신호 하나) 계산 → 앞뒤 15초(`preSeconds`·`postSeconds`) 클립 저장 → 점수·신호를 클립 태그로
  | 신호 | 점수 | 판단 |
  |---|---|---|
  | 킬/어시 | 1.0 | 숫자 본보기가 있으면 K/A 숫자 증가. 없으면 **K/A 칸 글자 모양이 새로 바뀜** (`detector/hud_signals.py`, 2프레임 연속 확인) |
  | 내 사망 | 0.9 | 어두운 화면 5초 이상 (3초 이내 조각은 합침), 교전 끝 8초 안에 시작 |
  | 팀원 사망 | 0.8 | 팀원 초상화 사망 표시 **+ 내 화면에 적이 보일 때만** (판정 12개 재채점: 옛 1/12 → 10/12). 적이 안 보이면 "팀원 사망(화면 밖)" 기록만 — 팀원이 다른 곳에서 죽은 것 (2026-12-09 판정 리포트: '교전 아님' 6개 중 팀원 사망 5개 모두 적 0~1샘플) |
  | 적 보임 | 0.7 | 교전 중 2샘플 이상 화면에 **적 플레이어 체력바**가 보임 (`detector/enemy_bars.py`, 아래) |
  | 팀원 교전 | 0 (표시만) | 구간의 30% 이상 동안 팀원 초상화 테두리가 빨강. 팀원과 같이 사냥할 때도 빨개져서 점수는 주지 않음 (2026-12-08 판: 이 신호만으로 빨강이 된 4건 모두 사냥) |
- **적 체력바 판독** (`detector/enemy_bars.py`, 우리 코드): 캐릭터 머리 위 체력바 왼쪽 레벨 상자(어두운 칸 + 흰 숫자)를 찾아 바 색을 팔레트와 비교
  - 자신·아군 = 아군, 팀1~8 색 = 적, 환경 오브젝트·몬스터 = 무시
  - 팔레트 = 앱 설정 "게임 체력바 색" (게임 색상 커스텀의 색약 간단 설정과 같은 이름·순서: 기본값 / 적색약 / 녹색약 / 청색약 / 맞춤 설정). config 의 `barColors` 로 넘기고, 바꾸면 `bar_colors` 메시지로 팔레트만 바꿈(판 상태 유지). 색 값은 `PRESETS` 와 `src/shared/types.ts` `BAR_PRESET_COLORS` (테스트가 둘이 같은지 확인)
  - 색은 체력 칸 줄(상자 높이의 20~52%)에서, 찬 칸의 왼쪽 절반만 읽음 — 아래 보조 줄(흰·노랑)·보호막·방금 깎인 흰 칸을 섞지 않게
  - 찬 칸 밝기 기준: 기본값 팔레트는 100 그대로, 짙은 색(색약 프리셋의 갈색·보라·회색, 밝기 74~99)이 있으면 가장 짙은 색 − 22 (최소 55). 빈 칸은 거의 검정(<40)
  - 짙은 팀 색(회색값 < 60)이 레벨 상자 테두리면 상자가 바깥 윤곽선과 이어져 못 찾음 → 그 색에 가까운 픽셀은 어두운 칸에서 뺌 (기본값 팔레트엔 해당 없음)
  - 색약 안내: 설정이 기본값인데 색약 프리셋 아군 초록(72,236,35)에 더 가까운 '자신' 바가 내 자리 밖에(또는 둘 이상) 30프레임 보이거나, 찾은 바가 200개를 넘었는데 그중 10% 이상이 색 표에 없는 색이면(맞춤 색) `bar_hint` → 앱 위 배너 "체력바 색을 바꾸셨나요?". 기본 색 녹화 600장은 모르는 색 0.2%, 맞춤 색 유튜브 영상은 21.6%
  - 몬스터 기본 색은 팀1 과 같은 빨강 → 레벨 상자 크기로 거름 (플레이어 ~22x25px, 몬스터 ~18x17px, 1080 기준)
  - HUD(상단·하단 스킬바·버프 아이콘 줄·미니맵·아이템 칸)는 제외
  - **내 체력바(자신 색)가 같은 화면에 있을 때만** 적을 셈 — 카메라만 옮겨 멀리서 팀원 교전을 구경하는 장면(갈 수 없는 싸움)·내가 죽어 있는 동안은 제외
  - 실측(2026-12-09, PvP 교전 클립): 킬·어시 교전 25/25 에서 적이 보였고, 증거 없는 교전(대부분 사냥)은 3/25
- **나 없이 팀원 교전**: 내 배지는 꺼져 있어도 팀원 초상화 링이 빨갛고 내 화면에 적 체력바가 보이면 교전 구간으로 잡음
  (뒤에서 쫓아가거나 빠진 장면). 적이 안 보이거나 내 캐릭터가 화면에 없으면(멀리서 싸움·카메라만 옮김·팀원 사냥) 만들지 않음
- **대기로비 제외**: 화면 위쪽 시계(1080 기준 `922,14 – 998,36`)가 10초 넘게 그대로면 로비 (글자 모양이 60픽셀 넘게 바뀌어야 '움직임' —
  시계 칸 배경이 반투명이라 로비에서도 비친 바닥 때문에 최대 37픽셀까지 흔들림). 교전 구간의 절반 이상이
  로비면 클립을 만들지 않고 감지기 로그에 "대기로비 교전 제외"만 남김.
  화면이 어두워지는 중의 반쯤 지워진 시계는 움직임으로 세지 않음 (본게임 시작 6초 전 시작 위치로 옮길 때 나옴).
  로비가 막 뜬 뒤 약 10초는 로딩 화면과 비교돼 '움직임'으로 읽히므로, 멈춤이 확인되면 멈춰 있던 처음까지 거슬러 로비로 고친다
  (안 고치면 그 10초 안에 끝난 짧은 싸움이 클립이 됨. 2026-12-12 녹화 프레임에서 싸움만 일찍 끝나게 바꿔 재현)
- **클립 앞 자르기**: 감지기가 교전마다 바로 앞 대기로비가 끝난 시각(`live_start`)을 붙이고, 앱(`src/main/clipWindow.ts`)이 클립을 그보다
  앞에서 시작하지 않게 함. 판 시작 이벤트는 15초 늦게 와서 쓰지 않음. 키프레임(1초 간격) 때문에 1초 뒤에서 자르되 교전 시작은 넘지 않음
- **연습 모드 제외** (`src/main/main.ts` skipAsPractice): 게임 로그의 마지막 접속이 `GameClient:InitTester` 이고 그 뒤 로비 복귀가 없으면 연습.
  설정 `savePractice` 가 꺼져 있으면 판·교전 이벤트를 버린다. 감지기의 판은 로비 복귀 때 닫아 다음 일반 판 시작을 놓치지 않게 한다
- 실제 녹화본 재채점(video.mp4 23분, 라벨 비교): 대기로비 2개 제외, 본게임 교전 9개 중 6개 빨강, 사냥 16개 중 빨강 1개(팀원 사망)
- 2026-12-08 판(24분, OBS 풀 녹화): 교전 37개 중 빨강 5개 — 진짜 PvP 4개(킬 3·팀원 사망 1), 사냥 1개(혼자 사냥 중 팀원 사망 신호).
  팀원 교전 점수를 빼기 전엔 사냥 4개가 더 빨강이었고, 대기로비 교전 1개가 걸러지지 않았음(시계 기준 15→60픽셀로 해결)
- **판 나누기** (`detector/match_state.py`, 게임 프로세스가 아니라 화면 기준):
  - 시작: 상단 시계가 움직이는 상태(대기로비는 시계가 멈춤)가 15초 이어지면. 시작 시각은 처음 움직인 때
  - 끝 (먼저 오는 것): 결과 화면·순위표의 흰 "나가기" 글자(`detector/templates/exit_button.png` 템플릿, 2번 연속) /
    시계가 멈춤(바로 다음 판 대기로비) / 배지·시계가 90초 동안 안 보임 / 게임 로그(Player.log)의 로비 복귀 `[LOADING][LOBBY]` / 게임 종료.
    끝 시각은 마지막으로 시계가 움직인 때
  - 전체화면 게임을 알트탭하면 게임 창이 최소화돼 화면이 마지막 장면에서 멈춘다 → 그동안 화면 감지를 쉬고(판 유지),
    결과 화면을 못 봐도 게임 로그의 로비 복귀로 판을 닫는다 (`src/main/main.ts` endMatchFromGameLog)
  - 검증: video.mp4 한 판(시작 2:13.5, 결과 화면 23:07.5, 대기로비 오탐 없음), 다른 사람 방송 3시간 VOD 11판 —
    11판 모두 1:1로 나뉨, 끝 시각은 참고 저장소 판 구간과 30초 안. 참고 저장소는 로딩·대기로비도 판에 넣어 시작이 2~3분 빠름.
    배지는 시작 조건에서 뺌 (코발트 프로토콜 모드는 배지가 거의 안 잡혀 시작이 9분 늦었음)
- **ROI 확인** (개발용): 왼쪽 레일 → 녹화 화면 캡처에 감지 ROI를 그려 좌표가 맞는지 확인
- **숫자 본보기** (개발용): K/A 판독용. 감지 중 모인 숫자 조각 묶음에 0~9를 붙이면 생성 (0~9가 다 모이면 K/A 칸 모양 변화 대신 숫자 판독 사용)
- 감지 로직·좌표 출처: [lumia-briefing-room](https://github.com/NCookies/lumia-briefing-room) (MIT) — [vendor/lumia-briefing-room](../vendor/lumia-briefing-room/README.md)
- 라이선스: ReturnPlay 는 MIT ([LICENSE](../LICENSE)). 단 내장 녹화 프로그램 `recorder/` 는 GPL-2.0 이상 ([recorder/LICENSE](../recorder/LICENSE)). 설치 파일에 함께 들어가는 OBS Studio 의 libobs(GPL-2.0 이상)·FFmpeg(GPL-3.0)·OpenCV·Electron 등은 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md). 이터널 리턴 관련 저작물은 님블뉴런 소유이며 비공식 팬 도구입니다

## 테스트
```
npm run test:detector   # 감지 엔진 단위 테스트 (합성 프레임)
npm run test:storage    # 저장공간 자동 정리 규칙 (storagePolicy.ts) + 판정 리포트 (feedbackReport.ts) 단위 테스트
npm run test:edit       # 클립 편집 (clipEditor.ts): ffmpeg 로 만든 작은 영상을 실제로 자르고 붙여 시작 프레임·순서·끈 소리·용량·취소 뒤 정리·원본 그대로를 확인. 영상 없이 명령 길이만 보려면 node scripts/test-clipedit-plan.mjs
npm run test:gamelog    # 게임 로그 → 판별 실험체 (gameLog.ts) + 판 제목 (characters.ts) 단위 테스트
npm run test:clipstart  # 교전 클립 시작점: 본게임 시작보다 앞으로 가지 않음 (clipWindow.ts·clipManager.ts, 만든 영상을 실제로 자름)
npm run test:portrait   # 판 카드 실험체 얼굴 자르기 (portrait.ts)
npm run test:processwatch  # 게임 감시: tasklist 출력 읽기와 PID 로 살아 있는지 확인 (processWatch.ts)
npm run test:autosession   # 게임 감시: 게임 도중 녹화가 꺼졌을 때 다시 준비·재시도 횟수 (autoSession.ts, 가짜 녹화 프로그램)
npm run test:update     # 새 버전 알림·앱 안 업데이트: 버전 비교·릴리스와 설치 파일 고르기 (updateCheck.ts), 받기·SHA-256 검증 (updateDownload.ts). 개발판은 받아서 검증까지만 하고 설치는 하지 않음. 개발판에서 팝업·배너를 보려면 CLIP_ASSIST_FAKE_VERSION=0.3.0 으로 실행 (공개 릴리스가 없으면 CLIP_ASSIST_RELEASES_URL 로 가짜 목록 주소를 줌, 둘 다 개발판에서만)
                        # 윈도우 10 노란 테두리 알림창은 개발판에서 CLIP_ASSIST_FAKE_WIN10=1 로 실행하고 자동이 창 캡처로 내려가면 뜸 (윈도우 11 에서는 원래 안 뜸)
npm run test:e2e        # 가짜 녹화 프로그램 + 앱 + 감지기 전체 흐름(1080/4K 캔버스) + 배지 보정 화면 + 게임 감시 자동 세션, 단계별 제한 시간
node scripts/e2e-auto.mjs --packaged   # 각 e2e 에 --packaged 를 붙이면 release\win-unpacked 설치본(묶인 detector.exe)으로 검사
```
- 화면에 안 띄우고 돌리기: 환경 변수 `CLIP_ASSIST_TEST_HIDDEN=1` 을 주고 e2e 를 돌리면 앱 창·윈도우 알림이 안 뜨고 전역 단축키도 안 잡음 (테스트일 때만 먹힘).
  창이 실제로 보이는지는 확인하지 못하므로 배포 직전 한 번은 보통으로 돌리거나 직접 켜 본다
- 가짜 녹화 프로그램: `scripts/fake-recorder.mjs` 가 내장 녹화 프로그램과 같은 파이프 통신을 하고, csc 로 컴파일한 `fake-recorder.exe`(`scripts/fake-launcher.cs`)가 그것을 띄움.
  앱은 테스트(`CLIP_ASSIST_USER_DATA`)일 때만 `CLIP_ASSIST_RECORDER_EXE` 로 녹화 프로그램 경로를 바꿀 수 있음
- `e2e-auto.mjs`: node.exe 복사본(`FakeGame.exe`)을 게임으로 써서 녹화 프로그램 실행·종료·비정상 종료 뒤 재시작·시작 프로그램 미등록,
  그리고 가짜 화면(대기로비 → 본게임 → 교전 → 결과 화면 반복)으로 로비에선 판이 안 열림·결과 화면에서 판 끝 + 대기 클립 즉시 저장 + 알림·
  게임을 켠 채 다음 판이 따로 열림·게임 종료 시 판 닫힘·직접 켠 버퍼는 안 끔을 확인

## 구조
| 파일 | 역할 |
|---|---|
| `src/main/main.ts` | 창, 트레이, 시작 프로그램, 알림, 전역 단축키, IPC |
| `src/main/autoSession.ts` | 게임 감시 → 녹화 프로그램 시작 → 감지 시작 / 종료 |
| `src/main/builtinRecorder.ts` | 내장 녹화 프로그램 실행·이름 있는 파이프 통신·비정상 종료 시 재시작 — 감지기·클립·게임 감시가 이것을 씀 |
| `src/main/elevation.ts` | 작업 스케줄러 "가장 높은 권한" 작업 등록·실행 (관리자 권한 녹화) |
| `recorder/` | 내장 녹화 프로그램 (C++, libobs, **GPL-2.0**) — 빌드·명령은 [recorder/README.md](../recorder/README.md) |
| `detector/match_state.py` | 화면 기준 판 시작·끝 (시계 움직임, "나가기" 버튼, HUD 사라짐) |
| `src/main/processWatch.ts` | 게임 프로세스 감시 (tasklist 폴링) |
| `detector/entry.py`, `detector/detector.spec` | 설치본용 감지기 단일 실행 파일 (`detector.exe main/scan/calib`) |
| `src/main/clipManager.ts` | 마커 → 대기 → 저장 → 트림 → 클립 등록 |
| `src/main/ffmpeg.ts` | 길이 측정, 끝 N초 자르기 (ffmpeg-static) |
| `src/main/clipEditor.ts`, `src/shared/clipEdit.ts` | 클립 편집 저장: 자르기·이어 붙이기·소리별 끄기·용량 맞춤 (electron 을 안 써서 테스트가 그대로 불러 씀) |
| `src/renderer/editView.ts`, `src/renderer/soundMixer.ts` | 클립 편집 화면, 켠 소리만 섞어 미리 듣기 |
| `src/main/feedbackReport.ts` | 감지 판정 리포트(md·json) 만들기 |
| `src/main/telemetry.ts` | 오류 보고(Sentry) — 동의했을 때만 전송, 경로·사용자 이름 지우기, 피드백 폼 주소 |
| `src/main/matchMetrics.ts`, `detector/match_metrics.py` | 판 끝 놓친 교전 지표 (K·A 증가가 교전에 덮였는지) |
| `src/main/portrait.ts` | 판 클립에서 실험체 초상화를 잘라 판 카드 얼굴로 저장 |
| `src/renderer/ask.ts` | 앱 모양 확인창 `askConfirm` (윈도우 기본 `confirm()` 대신. e2e 는 `window.__autoConfirm` 으로 답함) |
| `src/renderer/micTest.ts` | 설정의 마이크 테스트 (음량 막대·5초 녹음 듣기) |
| `src/main/gameLog.ts` | 이터널 리턴 Player.log 에서 판별 실험체 번호 읽기 |
| `src/shared/characters.ts` | 실험체 번호→이름 표, 판 제목 "실험체 TK n K n" |
| `src/main/storagePolicy.ts` | 저장공간 자동 정리 대상 고르기 (용량 한도·보관 일수·보관 표시) |
| `src/main/store.ts` | 설정/클립 JSON 저장 (`%APPDATA%\game-clip-assistant\store.json`) |
| `src/preload/preload.ts` | `window.api` 브리지 |
| `src/renderer/*` | UI (판 카드, 큰 플레이어, 판 타임라인, 설정 창, 개발용 창), `icons.ts` 선 아이콘 |
| `src/shared/brand.ts` | 앱 이름 |
| `src/shared/appInfo.ts` | 설정 → 앱 정보의 버전 표시 (공개용 / 시험용 / 개발판, 값은 `scripts/build.mjs` 가 빌드할 때 넣음) |
