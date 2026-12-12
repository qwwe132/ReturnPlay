import type { EngagementTag } from '../shared/types';

/** 클립은 재인코딩 없이 잘라 시작점이 직전 키프레임으로 최대 1초 당겨진다 (recorder 의 keyint_sec = 1) */
const KEYFRAME_MS = 1000;

/**
 * 자동 교전 클립의 시작 시각 (epoch ms): 교전 시작 − 앞 여유. 단, 본게임 시작보다 앞으로 가지 않는다 (대기실 장면이 안 들어가게).
 * 본게임 시작을 모르면(대기실을 못 본 경우) 앞 여유 그대로.
 */
export function engagementClipStart(tag: Pick<EngagementTag, 'start' | 'matchStart'>, preSeconds: number): number {
  const want = tag.start - preSeconds * 1000;
  if (tag.matchStart === undefined || want >= tag.matchStart + KEYFRAME_MS) return want;
  // 키프레임으로 당겨져도 대기실이 안 들어가게 1초 뒤에서 자르되, 본게임 교전의 시작은 넘지 않는다
  return Math.max(tag.matchStart, Math.min(tag.matchStart + KEYFRAME_MS, tag.start));
}

/**
 * 다음 리플레이 저장을 보내기 전에 기다릴 시간 (ms). 리플레이 파일 이름이 초 단위라
 * 앞 저장이 끝난 초와 같은 초에 또 저장하면 같은 파일을 덮어쓴다 → 다음 초가 될 때까지 기다린다.
 */
export function saveDelayMs(lastDoneAt: number | null, now: number): number {
  if (lastDoneAt === null) return 0;
  const nextSecond = (Math.floor(lastDoneAt / 1000) + 1) * 1000;
  return Math.max(0, nextSecond - now);
}
