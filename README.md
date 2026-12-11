<div align="center">

<img src="docs/readme/banner.svg" alt="ReturnPlay — 이터널 리턴에서 교전 장면만 골라 자동으로 남겨 주는 녹화 앱" width="100%">

<br><br>

<a href="https://github.com/qwwe132/ReturnPlay/releases"><img src="docs/readme/btn-download.svg" alt="설치 파일 받기" height="44"></a> <a href="docs/INSTALL.md"><img src="docs/readme/btn-install.svg" alt="설치 안내" height="44"></a> <a href="docs/GUIDE.md"><img src="docs/readme/btn-guide.svg" alt="사용 설명서" height="44"></a>

</div>

![영상 화면: 판 카드, 플레이어, 교전 타임라인](docs/screenshots/player.png)

## 이런 걸 해 줘요

- **교전만 클립으로** — 게임 화면을 실시간으로 읽어 싸운 장면 앞뒤만 저장합니다. 한 판을 통째로 녹화해 뒤질 필요가 없어요.
- **판마다 정리** — 판 제목이 `쇼이치 TK 7 K 3` 처럼 실험체와 킬 수로 붙고, 타임라인에 교전이 칼 아이콘으로 표시됩니다.
- **정리는 판 단위로** — 필요 없는 판은 골라서 통째로 지우고, ★ 를 단 클립만 남길 수 있어요. 몬스터 사냥 장면은 기본으로 저장하지 않습니다.
- **F9 로 직접 저장** — 자동으로 안 잡힌 멋진 장면은 누른 순간 앞 30초·뒤 10초를 바로 남깁니다.
- **OBS 없이 녹화** — 녹화 프로그램이 들어 있어요. 게임·디스코드 등 다른 소리·마이크를 트랙으로 나눠 녹음하고, 소리마다 크기를 조절합니다.
- **잘 되고 있는지 바로 확인** — 설정의 **녹화 점검**으로 5초 찍어 보고, 게임 중에는 트레이 아이콘의 빨간 점으로 녹화 중인 걸 알 수 있어요.

**일자별 목록** — 날짜마다 판 수·교전·클립 수를 한눈에

![일자별 목록](docs/screenshots/days.png)

<details>
<summary><b>사냥 클립 골라서 삭제</b> 화면 보기</summary>

![사냥/불확실 클립 골라서 삭제](docs/screenshots/pick-delete.png)

</details>

<sub>스크린샷의 판·클립 기록과 영상은 모두 실제 플레이 기록입니다.</sub>

## 시작하기

1. [Releases](https://github.com/qwwe132/ReturnPlay/releases)에서 `ReturnPlay-Setup-<버전>.exe` 를 받아 설치합니다.
2. 이터널 리턴을 켜면 ReturnPlay 가 알아서 녹화와 교전 감지를 시작합니다.
3. 판이 끝나면 **"이번 판 교전 클립 N개 저장"** 알림이 뜹니다. 누르면 앱이 열려 그 판의 영상을 볼 수 있어요.

새 버전이 나오면 앱 위쪽에 알림이 뜹니다. **[받기]** 를 눌러 새 설치 파일을 받아 그대로 덮어 설치하면 돼요 (클립과 설정은 그대로 남아요).

처음이라면 컴퓨터를 잘 몰라도 순서대로 따라 할 수 있게 쓴 [설치 안내](docs/INSTALL.md)를 보세요. 전체 10분쯤 걸립니다.

## 꼭 알아 두세요

> [!WARNING]
> 지금은 **베타**입니다. 교전 감지 정확도를 개선하는 중이라 놓치거나 잘못 잡은 교전이 있을 수 있어요.

> [!IMPORTANT]
> 게임 설정의 **체력바 색(색상 커스텀)** 을 바꿨다면 앱도 **설정 → 교전 감지 → 게임 체력바 색** 을 게임과 같게 맞춰 주세요 (기본값 / 적색약 / 녹색약 / 청색약 / 맞춤 설정). 다르면 적을 알아보지 못해 교전을 놓치거나 사냥으로 분류될 수 있습니다. (0.4.0 부터)

- 일반 모드만 지원합니다. 코발트 프로토콜(4:4)은 화면 배치가 달라 감지하지 않아요.
- 창의 X 를 누를 때 **종료**를 고르면 녹화도 멈춥니다. 보통은 **트레이에 최소화**를 고르세요.

## 보내는 정보

처음 실행할 때 **익명 기록**(앱 오류 기록과 판마다의 감지 요약)을 보낼지 묻습니다. **기본은 보내지 않음**이고, 설정 → 일반에서 언제든 바꿀 수 있어요.
영상·화면, 파일 경로, 윈도우 사용자 이름, 닉네임은 보내지 않습니다.
익명 기록과 별개로, 새 버전이 나왔는지 확인하려고 GitHub 릴리스 목록에 접속합니다 (앱 버전 외에는 보내지 않음). 설정 → 일반 **새 버전 확인**을 끄면 접속하지 않아요. 자세한 내용은 [사용 설명서 → 보내는 정보](docs/GUIDE.md#보내는-정보-익명-기록-베타).

## 더 보기

| 문서 | 내용 |
|---|---|
| [설치 안내](docs/INSTALL.md) | 처음 설치하고 설정하는 순서 |
| [사용 설명서](docs/GUIDE.md) | 녹화·화면·설정 항목 하나하나 |
| [변경 기록](CHANGELOG.md) | 버전마다 달라진 것 |
| [개발 문서](docs/DEVELOPMENT.md) | 빌드, 교전 감지 원리, 테스트, 파일 구조 |

## 라이선스

ReturnPlay 는 [MIT](LICENSE) 입니다. 단 내장 녹화 프로그램 `recorder/` 는 GPL-2.0 이상([recorder/LICENSE](recorder/LICENSE))이고, 설치 파일에 함께 들어가는 libobs·FFmpeg·OpenCV·Electron 등의 고지는 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)에 있습니다.
감지 로직과 화면 좌표는 [lumia-briefing-room](https://github.com/NCookies/lumia-briefing-room)(MIT)을 바탕으로 했습니다.

이터널 리턴 관련 저작물은 님블뉴런 소유이며, ReturnPlay 는 비공식 팬 도구입니다.
