// 놓친 교전 자동 지표 (docs/beta-feedback-plan.md 2-0).
// 판이 끝날 때 감지기가 보낸 K·A 증가 목록(detector/match_metrics.py)을 이 판의 교전·클립과 맞춰 이벤트 하나로 만든다.
// 영상·이미지·파일 경로·닉네임·게임 로그 원문은 넣지 않는다. 시각은 판 시작 뒤 초로만 보낸다.
import type { Clip, EngagementTag, GameRecord } from '../shared/types';

/** 감지기 판 끝 이벤트의 ka (detector/match_metrics.py MatchKA.to_json) */
export interface DetectorMatchKA {
  source: 'templates' | 'shape' | 'none';
  /** 앱에 보낸 교전 구간 수 */
  intervals: number;
  /** 감지기 안에서 버린 교전 구간 수 (lobby: 대기로비 / teammate_no_enemy: 적이 안 보인 팀원 교전) */
  dropped: Record<string, number>;
  increments: Array<{
    field: 'K' | 'A';
    /** 증가 시각 (epoch 초) — 클립과 맞춰 보는 데만 쓰고 보내지 않음 */
    t: number;
    /** 판 시작 뒤 초 */
    at: number;
    delta: number;
    /** 감지기가 앱에 보낸 교전 구간(앞뒤 3초)에 덮임 */
    covered: boolean;
    /** 안 덮였는데 감지기가 버린 구간에 걸림 */
    dropped: string | null;
    /** 가장 가까운 교전 구간과의 거리 (초, 교전이 없으면 null) */
    nearest: number | null;
    /** 앞뒤 10초의 샘플 수와 신호별 샘플 수 */
    samples: number;
    hud: number;
    badge: number;
    enemy: number;
    died: boolean;
    mateDeath: boolean;
  }>;
}

export interface CounterCoverage {
  /** 증가 수 (한 번에 2 오르면 2) */
  total: number;
  /** 감지 구간이 덮은 수 */
  detected: number;
  /** 저장된 클립이 덮은 수 (점수 기준 미달·사냥/불확실 저장 끔으로 저장 안 한 교전은 빠짐) */
  saved: number;
}

export interface MatchMetrics {
  durationSec: number;
  /** 연습 모드 판 (게임 로그 기준). 코발트 프로토콜은 아직 가를 수 없음 */
  practice: boolean;
  counterSource: DetectorMatchKA['source'];
  engagements: { total: number; pvp: number; uncertain: number; belowMin: number; droppedByDetector: Record<string, number> };
  clips: number;
  k: CounterCoverage;
  a: CounterCoverage;
  /** 감지 구간이 못 덮은 증가 (최대 MAX_MISSED 개) */
  missed: Array<Omit<DetectorMatchKA['increments'][number], 't' | 'covered'> & { saved: boolean }>;
}

const MAX_MISSED = 30;

export function buildMatchMetrics(input: {
  game: GameRecord;
  ka: DetectorMatchKA;
  /** 이 판 동안 감지기가 앱에 보낸 교전 (저장 안 한 것 포함) */
  tags: EngagementTag[];
  /** 이 판 클립 */
  clips: Clip[];
  minPvpScore: number;
}): MatchMetrics {
  const { game, ka, tags, clips, minPvpScore } = input;
  const end = game.endAt ?? game.startAt;
  const savedAt = (tSec: number) => clips.some((c) => c.startAt <= tSec * 1000 && tSec * 1000 <= c.endAt);
  const coverage = (field: 'K' | 'A'): CounterCoverage => {
    const list = ka.increments.filter((i) => i.field === field);
    const sum = (xs: typeof list) => xs.reduce((n, i) => n + i.delta, 0);
    return { total: sum(list), detected: sum(list.filter((i) => i.covered)), saved: sum(list.filter((i) => savedAt(i.t))) };
  };
  return {
    durationSec: Math.max(0, Math.round((end - game.startAt) / 1000)),
    practice: !!game.practice,
    counterSource: ka.source,
    engagements: {
      total: tags.length,
      pvp: tags.filter((t) => t.score > 0 && t.score >= minPvpScore).length,
      uncertain: tags.filter((t) => t.score <= 0).length,
      belowMin: tags.filter((t) => t.score > 0 && t.score < minPvpScore).length,
      droppedByDetector: ka.dropped,
    },
    clips: clips.length,
    k: coverage('K'),
    a: coverage('A'),
    missed: ka.increments
      .filter((i) => !i.covered)
      .slice(0, MAX_MISSED)
      .map(({ t, covered: _covered, ...rest }) => ({ ...rest, saved: savedAt(t) })),
  };
}

/** 전부 덮은 판을 보내는 비율 */
export const COVERED_SAMPLE_RATE = 0.25;

/**
 * 이 판 지표를 보낼 비율. 0 = 보내지 않음.
 * - 연습 모드 판은 보내지 않음 (본게임과 HUD·상대가 달라 비율을 흐림)
 * - 놓친 K 또는 A 가 1개 이상이면 항상 (1)
 * - 전부 덮은 판은 COVERED_SAMPLE_RATE 만 — Sentry 무료 한도를 아끼고 오류 보고 자리를 남기려고.
 *   이벤트의 sample_rate 태그로 나중에 전체 판 수·덮은 비율을 다시 계산한다 (전부 덮은 판 1건 = 4판)
 */
export function sampleRateFor(m: MatchMetrics): number {
  if (m.practice) return 0;
  const missed = m.k.total - m.k.detected + (m.a.total - m.a.detected);
  return missed > 0 ? 1 : COVERED_SAMPLE_RATE;
}

/** 개발판 로그용 한 줄 요약 */
export function metricsSummary(m: MatchMetrics): string {
  const c = (x: CounterCoverage) => `${x.detected}/${x.total}`;
  return `판 ${m.durationSec}초 · 교전 ${m.engagements.total}(PvP ${m.engagements.pvp}, 불확실 ${m.engagements.uncertain}) · K 덮음 ${c(m.k)} · A 덮음 ${c(m.a)} · 놓침 ${m.missed.length} (${m.counterSource})`;
}
