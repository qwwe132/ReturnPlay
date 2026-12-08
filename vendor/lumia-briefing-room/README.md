# lumia-briefing-room (vendored)

- 출처: https://github.com/NCookies/lumia-briefing-room
- 커밋: `d063c419eb89360efca6c935218debe89966f2a9` (2026-12-04)
- 라이선스: MIT — 전문은 같은 폴더의 [LICENSE](LICENSE)

## 가져온 것
| 원본 경로 | 여기 |
|---|---|
| `src/lumia_briefing_room/profiles/builtin/*.json` | `profiles/builtin/` (수정 없음) |
| `src/lumia_briefing_room/detect/{badge,teammate,death,counter,pvp,intervals,color,glyph,types}.py` | `detector/lumia_detect/` (import 경로만 수정, 파일마다 출처 주석) |

`color`, `glyph`, `types` 는 요청한 모듈들이 의존해서 함께 가져왔습니다.
원 저장소의 숫자 본보기(`data/templates/*.npz`)는 게임 화면에서 뽑은 데이터라 **가져오지 않았고**,
사용자 PC 화면에서 앱의 "숫자 본보기" 기능으로 직접 만듭니다.

원 저장소 LICENSE에 적힌 대로, MIT 라이선스는 소스 코드에만 적용되며 이터널 리턴의 게임 화면·로고·상표 등 님블뉴런의 저작물은 포함하지 않습니다.
