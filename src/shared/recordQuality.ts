import type { Settings } from './types';

/** 녹화 해상도: 원본 = 게임 화면(주 모니터) 크기 그대로 */
export type RecordResolution = 'source' | '1080p' | '720p';
/** 녹화 화질: 보통 = 해상도·프레임에 맞춘 권장값, 높음 = ×1.6, 직접 입력 = videoBitrateKbps */
export type RecordQuality = 'normal' | 'high' | 'custom';

/** "높음" 배율 (1080p60 보통 12000 → 높음 19200 ≈ 예전 기본 20000) */
export const HIGH_QUALITY_FACTOR = 1.6;
/** 녹화 프로그램 오디오 트랙 하나의 비트레이트 (recorder 기본 audio_bitrate_kbps) */
export const AUDIO_TRACK_KBPS = 160;

/**
 * 화질 "보통" 기준 비트레이트 표 (유튜브 업로드 권장값, kbps).
 * 화소 수 사이는 선형으로 잇고, 1080p 보다 작으면 1080p 값, 4K 보다 크면 화소 수에 비례.
 */
const TABLE: { pixels: number; fps60: number; fps30: number }[] = [
  { pixels: 1920 * 1080, fps60: 12000, fps30: 8000 },
  { pixels: 2560 * 1440, fps60: 24000, fps30: 16000 },
  { pixels: 3840 * 2160, fps60: 53000, fps30: 35000 },
];
const P720 = { fps60: 7500, fps30: 5000 };

/**
 * 실제로 녹화되는 영상 크기. 1080p·720p 는 세로를 맞추고 가로는 화면 비율을 따른다
 * (16:9 면 1920x1080·1280x720, 21:9 3440x1440 이면 2580x1080·1720x720). 원본은 게임 화면 크기.
 * 예전에는 16:9 로 고정해 21:9·16:10 화면이 가로로 눌리거나 늘어나 녹화됐다.
 */
export function recordSize(resolution: RecordResolution, base: { width: number; height: number }): { width: number; height: number } {
  if (resolution === 'source') return base;
  const height = resolution === '720p' ? 720 : 1080;
  const ratio = base.width > 0 && base.height > 0 ? base.width / base.height : 16 / 9;
  if (Math.abs(ratio - 16 / 9) < 0.01) return { width: (height * 16) / 9, height };
  return { width: Math.round((height * ratio) / 2) * 2, height }; // 인코더가 받게 짝수로
}

/** 해상도·프레임에 맞춘 "보통" 비트레이트 (kbps) */
export function normalBitrateKbps(resolution: RecordResolution, fps: number, base: { width: number; height: number }): number {
  const key = fps <= 30 ? 'fps30' : 'fps60';
  if (resolution !== 'source') {
    // 16:9 보다 넓은 화면은 픽셀이 그만큼 많으니 같은 비율로 올린다 (좁은 화면은 그대로)
    const size = recordSize(resolution, base);
    const wide = Math.max(1, (size.width * 9) / (size.height * 16));
    return Math.round((resolution === '720p' ? P720[key] : TABLE[0][key]) * wide);
  }
  const px = Math.max(1, base.width * base.height);
  if (px <= TABLE[0].pixels) return TABLE[0][key];
  for (let i = 1; i < TABLE.length; i++) {
    const a = TABLE[i - 1];
    const b = TABLE[i];
    if (px <= b.pixels) return Math.round(a[key] + ((b[key] - a[key]) * (px - a.pixels)) / (b.pixels - a.pixels));
  }
  const top = TABLE[TABLE.length - 1];
  return Math.min(100_000, Math.round((top[key] * px) / top.pixels));
}

/** 설정에 따른 실제 영상 비트레이트 (kbps) */
export function videoBitrateFor(s: Pick<Settings, 'recordResolution' | 'recordFps' | 'recordQuality' | 'videoBitrateKbps'>, base: { width: number; height: number }): number {
  if (s.recordQuality === 'custom') return s.videoBitrateKbps;
  const normal = normalBitrateKbps(s.recordResolution, s.recordFps, base);
  return s.recordQuality === 'high' ? Math.round((normal * HIGH_QUALITY_FACTOR) / 100) * 100 : normal;
}

/** 오디오 트랙 수: 켠 소리 합본 1개 + 켠 소리마다 1개 (아무것도 안 켜면 0) */
export function audioTrackCount(s: Pick<Settings, 'recordGame' | 'recordOther' | 'recordMic'>): number {
  const on = [s.recordGame, s.recordOther, s.recordMic].filter(Boolean).length;
  return on ? on + 1 : 0;
}

/** 1분 녹화의 예상 크기 (MB, 1MB = 1,000,000 바이트) */
export function megabytesPerMinute(videoKbps: number, audioTracks: number): number {
  return ((videoKbps + audioTracks * AUDIO_TRACK_KBPS) * 60) / 8 / 1000;
}
