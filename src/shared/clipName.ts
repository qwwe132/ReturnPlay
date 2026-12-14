import type { Clip, EngagementTag } from './types';

export interface ClipName {
  /** 판 시작 뒤 "9:40". 판 기록이 없으면 실제 시각 "20:36:41" */
  time: string;
  /** "1킬 2어시", "사망 관전", "교전", "사냥/불확실", "직접 저장" */
  what: string;
  /** PvP 교전이 든 클립 */
  fight: boolean;
  tip: string;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** 클립에서 가장 중요한 교전: 점수가 높은 것, 같으면 긴 것 */
export function mainFight(clip: Pick<Clip, 'engagements'>): EngagementTag | undefined {
  return [...(clip.engagements ?? [])].sort((a, b) => b.score - a.score || b.end - b.start - (a.end - a.start))[0];
}

/** 같은 판에서 나온 클립끼리도 구분되는 이름: 언제 · 무슨 일 */
export function clipName(clip: Pick<Clip, 'startAt' | 'engagements' | 'markers'>, matchStart?: number): ClipName {
  const sure = (clip.engagements ?? []).filter((e) => e.score > 0);
  const main = mainFight(clip);
  const at = main?.start ?? clip.markers.find((m) => m.kind === 'manual')?.at ?? clip.startAt;
  const d = new Date(at);
  const clock = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  const s = matchStart === undefined ? 0 : Math.max(0, Math.floor((at - matchStart) / 1000));
  const sum = (f: (e: EngagementTag) => number) => sure.reduce((a, e) => a + Math.max(0, f(e) || 0), 0);
  const [k, a, tk] = [sum((e) => e.kDelta), sum((e) => e.aDelta), sum((e) => e.tkDelta)];
  const parts = [
    k ? `${k}킬` : '',
    a ? `${a}어시` : '',
    !k && !a && tk ? `팀 ${tk}킬` : '',
    sure.some((e) => e.died) ? '사망' : '',
    !k && !a && sure.some((e) => !e.died && e.signals.includes('teammate_death')) ? '팀원 사망' : '',
    sure.some((e) => e.signals.includes('spectate')) ? '관전' : '',
  ].filter(Boolean);
  return {
    time: matchStart === undefined ? clock : `${Math.floor(s / 60)}:${pad(s % 60)}`,
    what: !main ? '직접 저장' : !sure.length ? '사냥/불확실' : parts.join(' ') || '교전',
    fight: sure.length > 0,
    tip: matchStart === undefined ? clock : `판 시작 ${Math.floor(s / 60)}분 ${s % 60}초 뒤 (${clock})`,
  };
}
