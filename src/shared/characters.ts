/**
 * 이터널 리턴 실험체 번호(게임 로그의 CharacterCode, 공식 API 의 characterNum) → 한국어 이름.
 * 1~85 는 번호별 공식 초상화(https://github.com/LuoRenMu/EternalReturnResource, 2026-11 데이터)와 대조해 확인했다.
 * 86~92 는 같은 초상화를 보고 사용자가 알려 준 이름 (2026-12-09).
 * 93 이후(새 실험체)는 "실험체 #번호" — 사용자가 한 번 이름을 정하면 settings.characterNames 로 기억한다.
 */
export const CHARACTER_NAMES: Record<number, string> = {
  1: '재키', 2: '아야', 3: '피오라', 4: '매그너스', 5: '자히르', 6: '나딘', 7: '현우', 8: '하트',
  9: '아이솔', 10: '리 다이린', 11: '유키', 12: '혜진', 13: '쇼우', 14: '키아라', 15: '시셀라', 16: '실비아',
  17: '아드리아나', 18: '쇼이치', 19: '엠마', 20: '레녹스', 21: '로지', 22: '루크', 23: '캐시', 24: '아델라',
  25: '버니스', 26: '바바라', 27: '알렉스', 28: '수아', 29: '레온', 30: '일레븐', 31: '리오', 32: '윌리엄',
  33: '니키', 34: '나타폰', 35: '얀', 36: '이바', 37: '다니엘', 38: '제니', 39: '카밀로', 40: '클로에',
  41: '요한', 42: '비앙카', 43: '셀린', 44: '에키온', 45: '마이', 46: '에이든', 47: '라우라', 48: '띠아',
  49: '펠릭스', 50: '엘레나', 51: '프리야', 52: '아디나', 53: '마커스', 54: '칼라', 55: '에스텔', 56: '피올로',
  57: '마르티나', 58: '헤이즈', 59: '아이작', 60: '타지아', 61: '이렘', 62: '테오도르', 63: '이안', 64: '바냐',
  65: '데비&마를렌', 66: '아르다', 67: '아비게일', 68: '알론소', 69: '레니', 70: '츠바메', 71: '케네스', 72: '카티야',
  73: '샬럿', 74: '다르코', 75: '르노어', 76: '가넷', 77: '유민', 78: '히스이', 79: '유스티나', 80: '이슈트반',
  81: '니아', 82: '슈린', 83: '헨리', 84: '블레어', 85: '미르카',
  86: '펜리르', 87: '코렐라인', 88: '비형', 89: '크레이버', 90: '루치아', 91: '세레스', 92: '메이사',
};

/** 판에 보일 실험체 이름: 직접 정한 이름 > 번호별로 정한 이름 > 표 > "실험체 #번호" > null */
export function characterName(
  g: { character?: number; characterName?: string } | undefined,
  overrides: Record<string, string> | undefined,
): string | null {
  if (!g) return null;
  if (g.characterName) return g.characterName;
  if (g.character == null) return null;
  return overrides?.[String(g.character)] || CHARACTER_NAMES[g.character] || `실험체 #${g.character}`;
}

/** 판 제목: "쇼이치 TK 3 K 5" (연습 모드면 앞에 "연습", 모르는 값은 뺌) */
export function gameTitle(name: string | null, kills?: number, teamKills?: number, practice?: boolean): string {
  return [practice ? '연습' : '', name ?? '실험체 미확인', teamKills != null ? `TK ${teamKills}` : '', kills != null ? `K ${kills}` : '']
    .filter(Boolean)
    .join(' ');
}

/**
 * HUD 판 끝 값이 없을 때: 교전마다 늘어난 K·TK 를 더한 근사값 (같은 교전이 여러 클립에 있어도 한 번)
 * - K 는 숫자 본보기가 없어도 글자 모양 변화로 셀 수 있다
 * - TK 는 숫자 본보기가 있어야만 읽힌다 → 판독 가능했던 교전(countersAvailable)이 하나도 없으면 모름(undefined).
 *   예전엔 이때도 0 을 더해 제목에 "TK 0" 이 붙었다
 */
export function countsFromEngagements(
  clips: { engagements?: { start: number; kDelta?: number; tkDelta?: number; countersAvailable?: boolean }[] }[],
): { kills?: number; teamKills?: number } {
  const seen = new Map<number, { kDelta?: number; tkDelta?: number; countersAvailable?: boolean }>();
  for (const c of clips) for (const e of c.engagements ?? []) if (!seen.has(e.start)) seen.set(e.start, e);
  if (!seen.size) return {};
  let k = 0;
  let tk = 0;
  let tkKnown = false;
  for (const e of seen.values()) {
    k += Math.max(0, e.kDelta ?? 0);
    if (e.countersAvailable !== false) {
      tkKnown = true;
      tk += Math.max(0, e.tkDelta ?? 0);
    }
  }
  return tkKnown ? { kills: k, teamKills: tk } : { kills: k };
}
