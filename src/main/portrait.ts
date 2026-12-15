import type { Clip, GameRecord } from '../shared/types';
import { runToBuffer } from './ffmpeg';

/**
 * 판 카드에 쓸 실험체 얼굴: 판 녹화 클립의 HUD 초상화(화면 아래 가운데 원)를 잘라 저장한다.
 * - 게임 그림 파일 없이 새 실험체·스킨도 그대로 나온다
 * - 죽어 있을 때는 초상화가 회색으로 바뀌므로, 판 안의 여러 장면 중 가장 색이 살아 있는 장면을 쓴다
 * 좌표는 1920x1080 기준 (영상은 세로 1080 으로 맞춰 읽는다). 원 안쪽만 잘라 가장자리 레벨 숫자·무기 아이콘을 뺀다.
 */
const CX = 580;
const CY = 1020;
const R = 44;
/**
 * 16:9 보다 넓은 화면(21:9 등)은 HUD 가 가로로 늘어나지 않고 가운데에 그대로 있다 —
 * 세로 1080 에 맞추고 비율을 지킨 뒤, 남는 가로의 절반만큼 옮겨 자른다. 16:9 이하는 예전처럼 1920x1080 으로 맞춘다.
 */
const CROP =
  `scale=w='max(1920,trunc(iw*1080/ih/2)*2)':h=1080:flags=area,` +
  `crop=${R * 2}:${R * 2}:(iw-1920)/2+${CX - R}:${CY - R}`;
const PROBE = 24; // 점수 계산용 축소 크기
const OUT = 96; // 저장 크기
const MAX_SAMPLES = 6;
/**
 * 이보다 색이 없으면(검은 화면·완전한 회색) 초상화로 쓰지 않는다.
 * 흰 머리·검은 옷 실험체는 살아 있어도 0.07~0.08 이라 문턱은 낮게 두고, 여러 장면 중 가장 높은 것을 고르는 데 기댄다
 * (2026-12-10 실제 판 37개: 색 많은 얼굴 0.13~0.24, 흰 머리 0.076)
 */
export const MIN_SCORE = 0.03;

export interface PortraitSample {
  file: string;
  /** 영상 안 시각(초) */
  t: number;
}

/** 판 안에서 고를 장면 후보: 판 시작 30초 뒤 ~ 판 끝 5초 전, 클립마다 앞쪽·가운데 */
export function portraitCandidates(g: GameRecord, clips: Clip[], exists: (f: string) => boolean): PortraitSample[] {
  if (g.endAt == null) return [];
  const lo = g.startAt + 30_000;
  const hi = g.endAt - 5_000;
  const out: PortraitSample[] = [];
  const mine = clips.filter((c) => c.trimmed && c.endAt >= lo && c.startAt <= hi && exists(c.filePath)).sort((a, b) => a.startAt - b.startAt);
  for (const c of mine) {
    for (const frac of [0.1, 0.5]) {
      const at = c.startAt + c.duration * 1000 * frac;
      if (at >= lo && at <= hi) out.push({ file: c.filePath, t: Math.round(c.duration * frac * 10) / 10 });
    }
  }
  if (out.length <= MAX_SAMPLES) return out;
  // 판 전체에 고르게
  return Array.from({ length: MAX_SAMPLES }, (_, i) => out[Math.floor(((i + 0.5) * out.length) / MAX_SAMPLES)]);
}

/**
 * 부활 대기 화면은 초상화 위에 진한 빨강과 남은 초가 덮인다 — 원 안의 이 비율 이상이 진한 빨강이면 버린다.
 * (2026-12-10 실측: 부활 화면 0.90, 빨간 머리 실험체 얼굴은 최대 0.66)
 */
export const MAX_RED_SHARE = 0.8;

/** 원 안쪽 픽셀의 채도 × 밝기 평균 (0~1). 회색(사망)·어두운 화면은 낮고, 빨간 부활 화면은 0 */
export function colorScore(rgb: Buffer, size: number): number {
  const c = (size - 1) / 2;
  const r2 = (size / 2) * (size / 2) * 0.8;
  let sum = 0;
  let n = 0;
  let red = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if ((x - c) ** 2 + (y - c) ** 2 > r2) continue;
      const i = (y * size + x) * 3;
      const [r, g, b] = [rgb[i], rgb[i + 1], rgb[i + 2]];
      const mx = Math.max(r, g, b);
      const mn = Math.min(r, g, b);
      const sat = mx ? (mx - mn) / mx : 0;
      sum += sat * (mx / 255);
      n++;
      // 진한 빨강: 빨강이 가장 크고 색상각 ±20° 안 (초록·파랑 차이가 작음)
      if (sat > 0.35 && mx > 64 && r === mx && Math.abs(g - b) < (mx - mn) * 0.35) red++;
    }
  }
  if (!n || red / n >= MAX_RED_SHARE) return 0;
  return sum / n;
}

async function sampleScore(s: PortraitSample): Promise<number> {
  const { code, stdout } = await runToBuffer([
    '-hide_banner', '-loglevel', 'error', '-nostdin',
    '-ss', s.t.toFixed(2), '-i', s.file, '-frames:v', '1', '-an',
    '-vf', `${CROP},scale=${PROBE}:${PROBE}:flags=area`,
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
  ]);
  if (code !== 0 || stdout.length < PROBE * PROBE * 3) return 0;
  return colorScore(stdout, PROBE);
}

/** 후보 장면 중 가장 색이 살아 있는 초상화를 out(jpg)으로 저장. 쓸 만한 장면이 없으면 false */
export async function makePortrait(samples: PortraitSample[], out: string): Promise<boolean> {
  let best: PortraitSample | null = null;
  let bestScore = MIN_SCORE;
  for (const s of samples) {
    const score = await sampleScore(s).catch(() => 0);
    if (score > bestScore) {
      best = s;
      bestScore = score;
    }
  }
  if (!best) return false;
  const { code } = await runToBuffer([
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-ss', best.t.toFixed(2), '-i', best.file, '-frames:v', '1', '-an',
    '-vf', `${CROP},scale=${OUT}:${OUT}:flags=lanczos`, '-q:v', '3', out,
  ]);
  return code === 0;
}
