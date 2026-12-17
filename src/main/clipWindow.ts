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

/** 감지기는 교전이 끝나고 13.5초(detector/engine.py SETTLE_SEC) 뒤에야 교전을 알린다 — 프레임 간격·전달 여유를 더한 값 */
export const FOLLOW_UP_WAIT_MS = 16_000;
/** 교전 끝 직후 잠깐 켜져 보이는 것(칼 깜빡임 유지 1.6초)은 새 싸움으로 치지 않는다 */
const SAME_FIGHT_TAIL_MS = 3000;
/** 저장을 미룰 수 있는 한도: 리플레이 버퍼는 최대 클립 길이 + 30초를 담는다 (builtinRecorder buffer_sec) */
const BUFFER_SPARE_MS = 25_000;

/**
 * 교전 클립을 저장할 시각: 클립 끝 + 앞 여유 (그 안에 시작한 다음 교전은 이 클립과 겹친다).
 * 단, 클립 시작이 리플레이 버퍼 밖으로 밀려나지 않는 데까지만 기다린다.
 */
export function engagementSaveTime(windowStart: number, clipEnd: number, preSeconds: number, maxClipMs: number): number {
  return Math.max(clipEnd, Math.min(clipEnd + preSeconds * 1000, windowStart + maxClipMs + BUFFER_SPARE_MS));
}

/**
 * 교전 클립을 저장할 때가 됐는데 싸움이 이어지는 중이라 더 기다릴지.
 * 클립 끝(교전 끝 + 뒤 여유) 뒤로 앞 여유만큼은 늘 기다린다 — 그 안에 시작한 다음 교전은 이 클립과 겹치므로 한 클립이 된다.
 * 그사이 싸우는 프레임이 있었으면, 그 교전이 알려질 때까지(FOLLOW_UP_WAIT_MS) 더 기다린다.
 * 기다려도 클립 내용은 그대로다 (늦게 저장한 만큼은 잘라 낸다). 다음 교전이 오면 합쳐진다.
 */
export function shouldHoldSave(a: { now: number; windowStart: number; lastEngagementEnd: number; liveAt: number | null; maxClipMs: number }): boolean {
  if (a.now - a.windowStart >= a.maxClipMs + BUFFER_SPARE_MS) return false;
  if (a.liveAt === null || a.liveAt <= a.lastEngagementEnd + SAME_FIGHT_TAIL_MS) return false;
  return a.now - a.liveAt < FOLLOW_UP_WAIT_MS;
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
