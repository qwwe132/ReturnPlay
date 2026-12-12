import type { Clip } from './types';

/** 편집에서 따로 끌 수 있는 소리 (내장 녹화 트랙 2·3·4) */
export const SOUND_KEYS = ['game', 'other', 'mic'] as const;
export type SoundKey = (typeof SOUND_KEYS)[number];
export type EditSounds = Record<SoundKey, boolean>;
export const SOUND_LABELS: Record<SoundKey, string> = { game: '게임 소리', other: '게임 외 소리', mic: '마이크' };
/** 파일 안 오디오 순번 (0부터. 0 = 켠 소리 합본) */
export const SOUND_STREAM: Record<SoundKey, number> = { game: 1, other: 2, mic: 3 };
export const allSoundsOn = (s: EditSounds): boolean => SOUND_KEYS.every((k) => s[k]);

/** 미리 듣기 PCM: 게임·게임 외·마이크 스테레오 3쌍 = 6채널, 16비트 */
export const PREVIEW_RATE = 48_000;
export const PREVIEW_CHANNELS = 6;

export interface EditItem {
  clipId: string;
  /** 클립 안 시작·끝 (초) */
  start: number;
  end: number;
}

/** 저장 크기: 원본 화질, 또는 이 크기(MB) 이하 */
export const EDIT_SIZES = ['original', 10, 25, 50] as const;
export type EditSize = (typeof EDIT_SIZES)[number];

export interface EditRequest {
  items: EditItem[];
  sounds: EditSounds;
  size: EditSize;
}

export interface EditClipInfo {
  id: string;
  duration: number;
  width: number;
  height: number;
  fps: number;
  /** 영상 비트레이트 (kbps) */
  videoKbps: number;
  /** 트랙 2·3·4 가 게임·게임 외·마이크인 것이 확실한지 — 아니면 합본만 쓴다 */
  soundsKnown: boolean;
}

export interface EditProgress {
  /** 0~1 */
  ratio: number;
  /** 용량 맞춤이 한 번에 안 들어가 다시 만드는 중이면 2 이상 */
  attempt: number;
}

export interface EditResult {
  path: string;
  bytes: number;
}

/**
 * 첫 공개 릴리스(0.3.5)가 올라온 시각. 이 뒤에 찍힌 4트랙 클립은 지금 트랙 순서로 본다.
 * 0.2.0(직접 전달한 시험판)도 트랙이 4개지만 순서가 3 마이크 · 4 디스코드라, 트랙 수만 보면 친구 목소리를 마이크로 잘못 안다.
 */
export const TRACKS_V3_SINCE = Date.parse('2026-12-11T07:23:39Z');

/** 클립의 소리 트랙 구성을 확실히 아는지 (모르면 소리별 끄기를 쓰지 않음) */
export function soundsKnown(clip: Pick<Clip, 'soundTracks' | 'startAt'>, audioStreams: number): boolean {
  if (audioStreams !== 4) return false; // 예전 OBS 클립은 6개
  if (clip.soundTracks) return clip.soundTracks === 'mix-game-other-mic';
  return clip.startAt >= TRACKS_V3_SINCE;
}

/** "10MB" 는 10,000,000 바이트로 본다 — 1MB 를 1024² 로 세는 곳의 제한에도 늘 들어간다 */
export const limitBytes = (mb: number): number => mb * 1_000_000;

export interface OutputPlan {
  width: number;
  height: number;
  fps: number;
  /** 용량 맞춤일 때만 */
  videoKbps?: number;
  audioKbps: number;
  /** good: 괜찮음 / soft: 흐릿함 / bad: 많이 뭉개짐 / impossible: 이 크기로는 못 만듦 */
  quality: 'good' | 'soft' | 'bad' | 'impossible';
}

/** 화소·프레임당 비트가 이보다 적으면 해상도나 프레임을 한 단계 낮춘다 (움직임 많은 게임 화면, H.264) */
const MIN_BPP = 0.04;
const MIN_VIDEO_KBPS = 120;
const even = (n: number): number => Math.max(2, Math.round(n / 2) * 2);

/** 이어 붙일 화면 크기·프레임: 가장 큰 클립 크기, 가장 높은 프레임(최대 60). 작은 클립은 비율을 지켜 늘리고 남는 곳은 검게 */
export function canvasOf(clips: Pick<EditClipInfo, 'width' | 'height' | 'fps'>[]): { width: number; height: number; fps: number } {
  const big = clips.reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a));
  const fps = Math.min(60, Math.max(...clips.map((c) => c.fps)));
  return { width: even(big.width), height: even(big.height), fps: Math.abs(fps - Math.round(fps)) < 0.01 ? Math.round(fps) : fps };
}

/**
 * 결과 화면 크기와 비트레이트 정하기. 용량 맞춤이면 화질이 덜 상하게 해상도·프레임을 낮춘다.
 * scale: 만들어 보니 크기를 넘었을 때 영상 몫을 줄이는 비율
 */
export function planOutput(clips: Pick<EditClipInfo, 'width' | 'height' | 'fps'>[], seconds: number, size: EditSize, hasAudio: boolean, scale = 1): OutputPlan {
  const base = canvasOf(clips);
  if (size === 'original') return { ...base, audioKbps: hasAudio ? 192 : 0, quality: 'good' };
  const total = (limitBytes(size) * 8) / 1000 / Math.max(0.1, seconds);
  const audioKbps = !hasAudio ? 0 : total > 900 ? 128 : total > 350 ? 96 : 64;
  // 3% 는 여유, 12kbps 는 mp4 목록(프레임 위치표) 몫
  const videoKbps = Math.floor((total * 0.97 - audioKbps - 12) * scale);
  const steps = [
    base,
    ...[
      [1080, 60],
      [720, 60],
      [720, 30],
      [540, 30],
      [360, 30],
    ].map(([h, f]) => {
      const height = Math.min(base.height, h);
      return { height: even(height), width: even((base.width * height) / base.height), fps: Math.min(base.fps, f) };
    }),
  ];
  const bpp = (s: { width: number; height: number; fps: number }) => (videoKbps * 1000) / (s.width * s.height * s.fps);
  const pick = steps.find((s) => bpp(s) >= MIN_BPP) ?? steps[steps.length - 1];
  const quality = videoKbps < MIN_VIDEO_KBPS ? 'impossible' : bpp(pick) < MIN_BPP || (pick.height < 540 && pick.height < base.height) ? 'bad' : pick.height < 720 && pick.height < base.height ? 'soft' : 'good';
  // 아주 짧은 영상에 끝없이 높은 비트레이트를 주지 않는다
  return { ...pick, videoKbps: Math.min(videoKbps, 40_000), audioKbps, quality };
}

/** 이 크기로 720p 화질이 유지되는 길이 (초) — 경고에 같이 보여 준다 */
export function comfortableSeconds(clips: Pick<EditClipInfo, 'width' | 'height' | 'fps'>[], size: EditSize, hasAudio: boolean): number {
  if (size === 'original') return Infinity;
  let s = 5;
  while (s < 3600 && planOutput(clips, s + 5, size, hasAudio).quality === 'good') s += 5;
  return s;
}

/** 교전 구간 (클립 안 초): 확실한 교전이 있으면 그것만, 없으면 감지된 교전 전체. 앞뒤 여유를 조금 둔다. 교전 기록이 없으면 null */
export function fightRange(clip: Pick<Clip, 'startAt' | 'engagements'>, duration: number, before = 3, after = 2): { start: number; end: number } | null {
  const all = clip.engagements ?? [];
  const sure = all.filter((e) => e.score > 0);
  const list = sure.length ? sure : all;
  if (!list.length) return null;
  const start = Math.max(0, (Math.min(...list.map((e) => e.start)) - clip.startAt) / 1000 - before);
  const end = Math.min(duration, (Math.max(...list.map((e) => e.end)) - clip.startAt) / 1000 + after);
  return end - start >= 0.5 ? { start, end } : null;
}

/** 녹화를 지키려고 지금 편집 저장을 막아야 하면 이유, 아니면 null */
export function saveBlockedBy(s: { recording: boolean; inMatch: boolean; matchKnown: boolean }): string | null {
  if (s.inMatch) return '판 진행 중에는 저장하지 않습니다 — 녹화가 끊기지 않게, 판이 끝나면 저장할 수 있습니다';
  // 교전 감지가 꺼져 있으면 판이 진행 중인지 알 수 없다
  if (s.recording && !s.matchKnown) return '녹화 중에는 저장하지 않습니다 — 판이 진행 중인지 알 수 없어서, 게임을 끄면 저장할 수 있습니다';
  return null;
}
