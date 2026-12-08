import { isProtectedClip, isUncertainClip, type Clip } from '../shared/types';

export const GB = 1024 ** 3;
const DAY = 86_400_000;

export interface StoragePolicy {
  /** 클립 합계 한도 (바이트, 0 = 끔) */
  limitBytes: number;
  /** 보관 일수 (0 = 끔) */
  keepDays: number;
  now: number;
  /** 이 시각 이후에 시작한 클립은 건드리지 않음 (진행 중이거나 막 끝난 판) */
  protectSince: number;
}

export interface StorageVictim {
  clip: Clip;
  reason: 'age' | 'limit';
}

/**
 * 자동 정리로 영구 삭제할 클립을 고른다 (파일은 건드리지 않는 순수 함수).
 * - 보관 표시(kept)·감지 판정을 남긴 클립과 protectSince 이후 클립은 절대 고르지 않음
 * - 보관 일수: 끝난 지 keepDays 일이 지난 클립
 * - 용량 한도: 남은 합계가 한도를 넘으면 사냥/불확실 → PvP·F9 순으로, 각각 오래된 것부터 한도 아래가 될 때까지
 * 같은 파일을 여러 클립이 가리키면 크기는 한 번만 센다.
 */
export function pickStorageVictims(clips: Clip[], sizeOf: (c: Clip) => number, p: StoragePolicy): StorageVictim[] {
  const victims: StorageVictim[] = [];
  const gone = new Set<string>();
  const removable = (c: Clip) => !isProtectedClip(c) && c.startAt < p.protectSince;

  if (p.keepDays > 0) {
    const cutoff = p.now - p.keepDays * DAY;
    for (const c of clips) {
      if (removable(c) && c.endAt < cutoff) {
        victims.push({ clip: c, reason: 'age' });
        gone.add(c.id);
      }
    }
  }

  if (p.limitBytes > 0) {
    const fileSize = new Map<string, number>();
    const refs = new Map<string, number>();
    for (const c of clips) {
      if (gone.has(c.id)) continue;
      fileSize.set(c.filePath, sizeOf(c));
      refs.set(c.filePath, (refs.get(c.filePath) ?? 0) + 1);
    }
    let total = [...fileSize.values()].reduce((a, b) => a + b, 0);
    const order = clips
      .filter((c) => !gone.has(c.id) && removable(c))
      .sort((a, b) => Number(isUncertainClip(b)) - Number(isUncertainClip(a)) || a.startAt - b.startAt);
    for (const c of order) {
      if (total <= p.limitBytes) break;
      victims.push({ clip: c, reason: 'limit' });
      const left = (refs.get(c.filePath) ?? 1) - 1;
      refs.set(c.filePath, left);
      if (left === 0) total -= fileSize.get(c.filePath) ?? 0;
    }
  }
  return victims;
}
