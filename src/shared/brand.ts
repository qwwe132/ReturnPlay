// 프로그램 이름 — 창 제목, 트레이, 알림, 화면 왼쪽 위에 쓰인다.
// 바꿀 때는 package.json 의 build.productName / build.nsis.shortcutName 도 같이 바꾼다 (설치 폴더·바로가기 이름).
// 아이콘 원본은 assets/icon.svg → npx electron scripts/make-icon.cjs 로 icon.png · icon.ico · tray.png 생성.
export const APP_NAME = 'ReturnPlay';
