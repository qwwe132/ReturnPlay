// lumia-briefing-room (MIT) profiles/builtin 좌표를 해상도에 맞게 고른다.
// 원본 규칙(profiles/models.py): 측정된 해상도면 그 프로필, 아니면 2560x1440 프로필을 비율로 스케일.
import p1080 from '../../vendor/lumia-briefing-room/profiles/builtin/1920x1080.json';
import p1440 from '../../vendor/lumia-briefing-room/profiles/builtin/2560x1440.json';
import type { RoiSet } from '../shared/types';

type Box = [number, number, number, number];
interface BuiltinProfile {
  width: number;
  height: number;
  rois: Record<string, number[]>;
}

const BUILTIN: BuiltinProfile[] = [p1080 as BuiltinProfile, p1440 as BuiltinProfile];
const BASE = p1440 as BuiltinProfile;

/** 실시간 교전 감지에 쓰는 ROI (badge / face / counter / teammate) */
export const DETECT_ROIS = [
  'badge',
  'face',
  'k_value',
  'a_value',
  'tk_value',
  'team_ring1',
  'team_ring2',
  'team_bar1',
  'team_bar2',
] as const;

/**
 * 원본 프로필에 없는 우리 ROI (1920x1080 실측). 다른 해상도는 비율로 스케일.
 * clock: 상단 가운데 게임 시계 "00:00" — 오래 멈춰 있으면 대기로비 (detector/hud_signals.py)
 */
// 원본 프로필에 없는 영역 (1080 기준): 상단 시계(대기로비·본게임 구분), 결과 화면 "나가기" 버튼(판 끝)
const EXTRA_1080: Record<string, Box> = { clock: [922, 14, 998, 36], exit_button: [880, 930, 1040, 1040] };
const DETECT_ALL = [...DETECT_ROIS, ...Object.keys(EXTRA_1080)];

function withExtra(rois: Record<string, Box>, width: number, height: number): Record<string, Box> {
  const sx = width / 1920;
  const sy = height / 1080;
  const extra = Object.fromEntries(
    Object.entries(EXTRA_1080).map(([k, [x0, y0, x1, y1]]) => [
      k,
      [Math.round(x0 * sx), Math.round(y0 * sy), Math.round(x1 * sx), Math.round(y1 * sy)] as Box,
    ]),
  );
  return { ...rois, ...extra };
}

/**
 * 16:9 보다 넓은 화면(21:9 등)에서 HUD 가 붙는 쪽. HUD 는 세로 크기에 맞춰 그려지고 가로로 늘어나지 않는다:
 * 시계·아래쪽 HUD(배지·초상화)는 화면 가운데, TK·K·A·미니맵·팀원 초상화는 오른쪽 끝 기준
 * (2026-12-15, 3440x1440 방송 녹화 한 판으로 잼. 감지에 쓰는 자리만 확인했고 나머지는 추정).
 */
const RIGHT_ANCHORED = new Set([
  'tk_value', 'k_value', 'a_value', 'team_ring1', 'team_ring2', 'team_bar1', 'team_bar2',
  'region_text', 'minimap', 'minimap_icons', 'cobalt_tk_value', 'cobalt_k_value', 'cobalt_a_value', 'cobalt_minimap_icons',
]);
const LEFT_ANCHORED = new Set(['select_title', 'scoreboard_panel']);

/** 16:9 보다 넓은 화면인지 (가로가 남는 화면) */
export function isWide(width: number, height: number): boolean {
  return width / height > 16 / 9 + 0.01;
}

/** 넓은 화면: 1920x1080 실측 좌표를 세로 비율로 맞추고, 붙는 쪽에 따라 남는 가로만큼 옮긴다 */
function wideRois(width: number, height: number): Record<string, Box> {
  const s = height / 1080;
  const extra = width - 1920 * s; // 16:9 보다 남는 가로
  const all = withExtra(mapRois((p1080 as BuiltinProfile).rois, (b) => b), 1920, 1080);
  return Object.fromEntries(
    Object.entries(all).map(([name, [x0, y0, x1, y1]]) => {
      const dx = RIGHT_ANCHORED.has(name) ? extra : LEFT_ANCHORED.has(name) ? 0 : extra / 2;
      return [name, [Math.round(x0 * s + dx), Math.round(y0 * s), Math.round(x1 * s + dx), Math.round(y1 * s)] as Box];
    }),
  );
}

export function roisFor(width: number, height: number): RoiSet {
  if (isWide(width, height)) {
    return {
      width,
      height,
      profile: `1920x1080 → ${width}x${height} 넓은 화면 (가운데·오른쪽 기준으로 옮김)`,
      measured: false,
      rois: wideRois(width, height),
      detect: DETECT_ALL,
    };
  }
  const exact = BUILTIN.find((p) => p.width === width && p.height === height);
  if (exact) {
    return {
      width,
      height,
      profile: `${width}x${height}`,
      measured: true,
      rois: withExtra(mapRois(exact.rois, (b) => b), width, height),
      detect: DETECT_ALL,
    };
  }
  const sx = width / BASE.width;
  const sy = height / BASE.height;
  return {
    width,
    height,
    profile: `${BASE.width}x${BASE.height} → ${width}x${height} 스케일`,
    measured: false,
    rois: withExtra(
      mapRois(BASE.rois, ([x0, y0, x1, y1]) => [
        Math.round(x0 * sx),
        Math.round(y0 * sy),
        Math.round(x1 * sx),
        Math.round(y1 * sy),
      ]),
      width,
      height,
    ),
    detect: DETECT_ALL,
  };
}

/** 감지용 캡처 크기·형식. 게임 해상도(1920x1080)에 맞춘 실측 프로필을 쓴다. */
export const DETECT_CAPTURE = { width: 1920, height: 1080, format: 'jpg' as const, quality: 90 };

/**
 * 16:9 캔버스면 녹화 프로그램에서 1920x1080 으로 받는다 (게임 해상도 = 1920x1080 실측 프로필).
 * 더 넓으면(21:9 등) 세로 1080 에 맞춰 받는다 (3440x1440 → 2580x1080) — HUD 크기가 1080p 와 같아져 실측 좌표를 옮겨 쓸 수 있다.
 * 더 좁으면(16:10 등) 캔버스 크기 그대로 받고 2560x1440 좌표를 비율로 스케일한다 (추정, 확인 못 함).
 */
export function detectCaptureSize(base: { width: number; height: number }): { width: number; height: number } {
  const is169 = Math.abs(base.width / base.height - 16 / 9) < 0.01;
  if (is169) return { width: DETECT_CAPTURE.width, height: DETECT_CAPTURE.height };
  if (isWide(base.width, base.height)) {
    const w = Math.round((base.width * DETECT_CAPTURE.height) / base.height / 2) * 2; // 짝수로
    return { width: w, height: DETECT_CAPTURE.height };
  }
  return base;
}

/**
 * Python 감지기에 넘길 ROI.
 * reference: 원본 profiles.crop() 처럼 조각을 기준 해상도(2560x1440) ROI 크기로 키워
 * 원본의 픽셀 수 임계·숫자 본보기 크기를 그대로 쓰게 한다. 원본은 1920x1080 에만 이걸 하지만
 * 여기서는 스케일 추정 해상도에도 적용한다 (배지 임계가 픽셀 개수 기준이라).
 */
export function detectorConfig(width: number, height: number) {
  const set = roisFor(width, height);
  // reference(기준 크기로 키우기)에는 원본 ROI 만 — clock 같은 우리 ROI 는 원래 크기로 쓴다
  const pick = (src: Record<string, number[]>, names: readonly string[]) =>
    Object.fromEntries(names.map((n) => [n, src[n]]).filter(([, v]) => v)) as Record<string, Box>;
  const isBase = width === BASE.width && height === BASE.height;
  return {
    set,
    rois: pick(set.rois, DETECT_ALL),
    reference: isBase ? null : pick(BASE.rois, DETECT_ROIS),
    // 넓은 화면인데 게임만 16:9 로 돌면 양옆이 검은 띠가 된다. 감지기가 그 폭을 재서 좌표를 맞추도록
    // 16:9 좌표도 같이 넘긴다 (detector/game_area.py). 넓은 화면은 세로 1080 으로 받으므로 1920x1080 좌표
    baseRois: isWide(width, height) && height === 1080 ? pick(roisFor(1920, 1080).rois, DETECT_ALL) : null,
  };
}

function mapRois(src: Record<string, number[]>, f: (b: Box) => Box): Record<string, Box> {
  const out: Record<string, Box> = {};
  for (const [k, v] of Object.entries(src)) {
    if (v.length === 4) out[k] = f(v as Box);
  }
  return out;
}
