import type { EditClipInfo, EditProgress, EditRequest, EditResult } from './clipEdit';

/** 내장 녹화의 화면 캡처 방식 (auto = 게임 캡처 → 창 캡처 → 모니터 캡처 자동 전환) */
export type CaptureMode = 'auto' | 'game' | 'window' | 'monitor';

/** 게임 설정 → 색상 커스텀 → 색약 간단 설정과 같은 이름·순서: 기본값 / 적색약 / 녹색약 / 청색약 / 맞춤 설정 */
export type BarColorPreset = 'default' | 'protan' | 'deutan' | 'tritan' | 'custom';
/** 게임 색상 커스텀의 체력바 색 칸 (게임 화면 순서) */
export const BAR_COLOR_KEYS = ['self', 'ally', 'env', 'monster', 't1', 't2', 't3', 't4', 't5', 't6', 't7', 't8'] as const;
export type BarColorKey = (typeof BAR_COLOR_KEYS)[number];
export type Rgb = [number, number, number];
export const BAR_COLOR_LABELS: Record<BarColorKey, string> = {
  self: '자신',
  ally: '아군',
  env: '환경 오브젝트',
  monster: '몬스터',
  t1: '팀1',
  t2: '팀2',
  t3: '팀3',
  t4: '팀4',
  t5: '팀5',
  t6: '팀6',
  t7: '팀7',
  t8: '팀8',
};
/** 프리셋 색 (화면 표시·맞춤 설정 시작값). 감지기 detector/enemy_bars.py PALETTE·PRESETS 와 같아야 함 (test_enemy_bars 가 확인) */
export const BAR_PRESET_COLORS: Record<Exclude<BarColorPreset, 'custom'>, Record<BarColorKey, Rgb>> = (() => {
  const def: Record<BarColorKey, Rgb> = {
    self: [65, 203, 29], ally: [23, 140, 215], env: [214, 175, 114], monster: [190, 33, 61],
    t1: [190, 33, 61], t2: [198, 111, 41], t3: [195, 157, 39], t4: [208, 183, 148],
    t5: [224, 127, 145], t6: [198, 59, 160], t7: [163, 73, 98], t8: [204, 198, 239],
  };
  const cb: Record<BarColorKey, Rgb> = {
    self: [58, 203, 29], ally: [72, 236, 35], env: [213, 175, 115], monster: [190, 33, 60],
    t1: [190, 33, 60], t2: [13, 89, 143], t3: [62, 38, 99], t4: [82, 55, 21],
    t5: [224, 127, 146], t6: [23, 141, 215], t7: [62, 59, 74], t8: [205, 198, 239],
  };
  return {
    default: def,
    protan: cb,
    deutan: { ...cb, t2: [60, 121, 98] },
    tritan: { ...cb, self: [57, 204, 29], t2: [8, 57, 93], t7: [115, 111, 135] },
  };
})();

/** 녹음 장치 (설정 화면 마이크 목록) */
export interface MicDevice {
  /** WASAPI 장치 id — Settings.micDevice 에 그대로 저장 */
  id: string;
  /** 윈도우에 보이는 이름 (예: "마이크(PRO X 2 LIGHTSPEED)") */
  name: string;
  /** 윈도우 기본 장치 */
  default: boolean;
}

export interface Settings {
  captureMode: CaptureMode;
  /** 자동일 때 창 캡처를 건너뛰고 모니터 캡처로 (윈도우 10 은 창 캡처 때 게임 창에 노란 테두리가 생김). 기본 끔 — 모니터 캡처는 다른 창도 찍힌다 */
  autoSkipWindow: boolean;
  /** 윈도우 10 에서 자동이 창 캡처로 내려간 때 (노란 테두리 알림창을 띄움, 메인만 정함) */
  borderAskAt?: number;
  /** 노란 테두리 알림창에 답함 — 다시 안 띄움 */
  borderAskDone?: boolean;
  /** 예전 버전에서 켜져 있던 사냥/불확실 클립 저장을 한 번 꺼 줌 (메인만 정함). 그 뒤에 설정에서 다시 켠 것은 건드리지 않는다 */
  uncertainOffDone?: boolean;
  /** 위에서 꺼 준 사람에게 왜 껐는지 알리고 이미 있는 사냥/불확실 클립을 지울지 물어야 함 (메인이 켜고, 화면이 답을 받은 뒤 끔) */
  uncertainOffNotice?: boolean;
  /** 내장 녹화 프로그램을 관리자 권한으로 실행 (관리자 권한으로 도는 게임을 캡처하려면 필요, 작업 스케줄러 사용).
   *  기본 끔 — 게임이 관리자 권한이라 녹화가 안 되면 앱이 안내한다 */
  recorderAdmin: boolean;
  /** 내장 녹화 영상 비트레이트 (kbps) */
  videoBitrateKbps: number;
  /** 내장 녹화 오디오: 켠 것만 녹음. 트랙 1 = 켠 소리 합본, 2 게임, 3 게임 외 소리, 4 마이크 */
  recordGame: boolean;
  /** 게임 외 소리: 게임 프로세스만 뺀 PC 전체 소리 (디스코드·음악 등) */
  recordOther: boolean;
  recordMic: boolean;
  /** 내장 녹화: 마이크를 모노로 (한쪽 입력에만 꽂힌 마이크를 양쪽에서 들리게) */
  micMono: boolean;
  /** 내장 녹화 마이크 장치: 'default' = 윈도우 기본 장치(바뀌면 따라감), 아니면 WASAPI 장치 id (빠져 있으면 기본 장치로 대신) */
  micDevice: string;
  /** 내장 녹화 소리 크기 (%, 0~300, 100 = 그대로). 100 을 넘기면 녹화 프로그램의 리미터가 넘치는 소리를 눌러 찢어지지 않게 한다.
   *  저장하면 녹화 중에도 바로 반영 */
  gameVolume: number;
  otherVolume: number;
  micVolume: number;
  /** 내장 녹화 마이크 입력 감도 (dB, -59~-10): 키운 뒤 크기가 이보다 작은 소리는 녹음하지 않는다 (노이즈 게이트). -60 = 끔.
   *  저장하면 녹화 중에도 바로 반영 */
  micGateDb: number;
  /** 마커 이전 구간 (초) */
  preSeconds: number;
  /** 마커 이후 구간 (초) */
  postSeconds: number;
  /** 연속 마커 병합 시 클립 최대 길이 (초). 리플레이 버퍼는 이보다 30초 길게 잡음 */
  maxClipSeconds: number;
  hotkey: string;
  outputDir: string;
  /** 클립 내보내기 때 마지막으로 고른 폴더 (다음 저장 대화 상자의 시작 위치) */
  lastExportDir?: string;
  /** 녹화 프로그램이 켜지면 리플레이 버퍼 자동 시작 */
  autoStartBuffer: boolean;
  /** 트림 성공 후에도 원본 리플레이 파일을 남길지 (기본: false = 삭제) */
  keepSourceReplay: boolean;
  /** 실시간 교전 감지 사용 */
  detectEnabled: boolean;
  /** 감지용 화면 캡처 초당 프레임 */
  detectFps: number;
  /** 이 PvP 점수 미만인 교전은 클립으로 저장하지 않음 (0 = 전부 저장, 개발판 설정) */
  minPvpScore: number;
  /** 사냥/불확실(PvP 0점) 교전도 클립으로 저장 (끄면 PvP 점수가 있는 교전과 F9 마커만) */
  saveUncertain: boolean;
  /** 내가 죽어 있는 동안(부활 대기·관전) 팀원이 싸운 교전도 클립으로 남김 */
  saveSpectate: boolean;
  /** 연습 모드도 판 기록·자동 클립으로 저장 (끄면 F9 직접 저장만) */
  savePractice: boolean;
  /** 감지 프로세스용 Python 실행 파일 (비우면 detector/.venv 사용) */
  pythonPath: string;
  /** 감지 기록: 프레임마다 배지 조각·색 수·축소 화면을 저장 (디버그용) */
  detectLog: boolean;
  /** 게임 체력바 색 (게임 설정과 같게 골라야 '적 보임' 감지가 맞음) */
  barColors: BarColorPreset;
  /** 맞춤 설정 색 (barColors 가 'custom' 일 때). 빠진 칸은 기본값 */
  barCustomColors?: Partial<Record<BarColorKey, Rgb>>;
  /** 설정은 기본값인데 색약 프리셋 체력바가 보였던 때 (안내 배너를 띄움, 메인만 정함) */
  barHintAt?: number;
  /** 색약 설정 안내를 "아니요"로 닫음 — 다시 안 띄움 (메인만 정함) */
  barHintDismissed?: boolean;
  /** 처음 실행 안내 팝업을 봤음 (또는 이미 쓰던 사람이라 띄우지 않기로 함) */
  welcomeSeen?: boolean;
  /** 윈도우 시작 시 트레이로 자동 실행 (설치본에서만 적용) */
  launchAtLogin: boolean;
  /** 익명 기록(오류 기록·판 감지 요약) 전송 동의: 'unset' = 아직 안 물어봄(첫 실행 때 물어봄), 'on' 보냄, 'off' 안 보냄 */
  telemetry: 'unset' | 'on' | 'off';
  /** 게임이 켜지면 녹화 프로그램 실행·감지 시작, 꺼지면 감지 중지 + 클립 알림 */
  autoGame: boolean;
  /** 게임이 꺼지면 앱이 켠 리플레이 버퍼를 끈다 (클립 저장이 끝난 뒤) */
  stopBufferOnGameExit: boolean;
  /** 감시할 게임 프로세스 이름 (쉼표로 여러 개) */
  gameProcess: string;
  /** 사냥/불확실(PvP 0점·마커 없음) 클립을 최근 N개만 남기고 휴지통으로 (0 = 끔) */
  uncertainKeepCount: number;
  /** 사냥/불확실 클립을 N일 지나면 휴지통으로 (0 = 끔) */
  uncertainKeepDays: number;
  /** 클립 합계가 이 용량(GB)을 넘으면 오래된 것부터 영구 삭제 (사냥/불확실 먼저, 보관 표시 제외. 0 = 끔) */
  storageLimitGB: number;
  /** 이 일수보다 오래된 클립은 영구 삭제 (보관 표시 제외. 0 = 끔) */
  clipKeepDays: number;
  /** 저장 드라이브 남은 공간이 이보다 적으면 판 끝에 경고 (GB, 0 = 끔) */
  lowSpaceWarnGB: number;
  /** 새 버전 확인: GitHub 릴리스 목록을 앱 시작 뒤·6시간마다 확인해 알려 줌 (끄면 확인 자체를 안 함) */
  checkUpdates: boolean;
  /** 판이 끝나면 "이번 판 교전 클립 n개 저장 (크기)" 윈도우 알림 (연습 판은 안 띄움) */
  notifyMatchEnd: boolean;
  /** 새 버전 배너에서 [나중에] 를 누른 버전 — 이 버전은 다시 안 띄움 (더 새 버전은 띄움) */
  dismissedUpdate?: string;
  /** 윈도우 알림을 이미 보낸 버전 (같은 버전은 한 번만) */
  notifiedUpdate?: string;
  /** 실험체 번호별로 사용자가 정한 이름 (표에 없거나 틀린 번호) — 키는 번호 문자열 */
  characterNames?: Record<string, string>;
  /** 녹화 해상도: 원본(게임 화면 크기) / 1080p / 720p. 감지용 화면은 해상도와 관계없이 그대로 받는다 */
  recordResolution: 'source' | '1080p' | '720p';
  /** 녹화 프레임 (60 / 30) */
  recordFps: 60 | 30;
  /** 녹화 화질: 보통 = 해상도·프레임에 맞춘 권장 비트레이트, 높음 = ×1.6, 직접 입력 = videoBitrateKbps */
  recordQuality: 'normal' | 'high' | 'custom';
  /** F9(직접 저장) 마커 이전 구간 (초) — 장면이 끝난 뒤 누르는 경우가 많아 교전보다 앞을 길게 */
  manualPreSeconds: number;
  /** F9(직접 저장) 마커 이후 구간 (초) */
  manualPostSeconds: number;
}

/** 자동 정리·일괄 삭제에서 빼는 클립: ★ 보관, 또는 감지 판정을 남긴 클립 (개선 분석용) */
export function isProtectedClip(c: Clip): boolean {
  return !!c.kept || (c.feedback?.length ?? 0) > 0;
}

/** PvP 점수가 붙은 교전도, F9 마커도 없는 클립 = 사냥/불확실 */
export function isUncertainClip(c: Clip): boolean {
  if (c.markers.some((m) => m.kind === 'manual')) return false;
  return !(c.engagements ?? []).some((e) => e.score > 0);
}

/** 한 판 (화면 기준: 본게임 HUD 가 나타난 때 ~ 결과 화면/HUD 사라짐) */
export interface GameRecord {
  id: string;
  /** 게임 프로세스 이름 (게임 감시 없이 감지만 켰으면 'screen') */
  process: string;
  /** 판이 끝난 이유: result(결과 화면) / lobby(대기로비 시계) / hud_gone(HUD 사라짐) / game_log(게임 로그의 로비 복귀) / exit(게임 종료) */
  endReason?: string;
  startAt: number;
  /** 진행 중이면 null */
  endAt: number | null;
  /** 게임 로그(Player.log)에서 읽은 실험체 번호 */
  character?: number;
  /** 이 판에 사용자가 직접 정한 실험체 이름 (번호보다 우선) */
  characterName?: string;
  /** 연습 모드 판 (게임 로그 기준) */
  practice?: boolean;
  /** 판 끝 HUD 에서 읽은 내 킬(K)·팀 킬(TK) */
  kills?: number;
  teamKills?: number;
  /** 판 클립에서 잘라 둔 실험체 얼굴(HUD 초상화) jpg 경로 (portrait.ts) */
  portrait?: string;
}

export type AutoPhase = 'off' | 'waiting' | 'connecting' | 'detecting' | 'finishing' | 'error';

/** 게임 감시 자동 세션 상태 */
export interface AutoStatus {
  phase: AutoPhase;
  /** 실행 중인 게임 프로세스 */
  game: string | null;
  /** 화면 기준으로 판이 진행 중인지 */
  inMatch?: boolean;
  message?: string;
}

export type MarkerKind = 'manual' | 'engagement';

export interface Marker {
  id: string;
  /** 마커를 찍은 시각 (epoch ms) */
  at: number;
  /** 클립 시작 기준 오프셋 (초) */
  offset: number;
  /** 없으면 'manual' (F9) */
  kind?: MarkerKind;
  label?: string;
  /** 교전 마커: 교전 끝 오프셋 (초) */
  endOffset?: number;
}

/** 감지기가 낸 교전 구간 (lumia-briefing-room pvp.score_interval 기준) */
export interface EngagementTag {
  /** epoch ms */
  start: number;
  end: number;
  /** 배지가 실제로 꺼진 시각 (end 는 꼬리 킬까지 늘어날 수 있음) */
  badgeEnd: number;
  score: number;
  signals: string[];
  kDelta: number;
  aDelta: number;
  tkDelta: number;
  died: boolean;
  teammateDeaths: number;
  teamCombatRatio: number;
  /** K/A 숫자 본보기가 있어서 킬/어시를 읽을 수 있었는지 */
  countersAvailable: boolean;
  /** 화면에 적 플레이어 체력바가 보인 감지 샘플 수 (detector/enemy_bars.py) */
  enemySamples?: number;
  /** 보인 적 팀 색 (게임 기본 색 기준 t1~t8) */
  enemyTeams?: string[];
  /** 이 교전에서 킬 숫자가 오른 시각들 (epoch ms). 이 기록을 남기기 전에 저장한 클립에는 없음 */
  killTimes?: number[];
  /** 어시 숫자가 오른 시각들 (epoch ms) */
  assistTimes?: number[];
  /** 이 교전 앞의 대기로비가 끝나고 본게임이 시작된 시각 (epoch ms). 대기로비를 못 봤으면 없음 */
  matchStart?: number;
}

export interface DetectorStatus {
  running: boolean;
  /** 프레임을 실제로 넣고 있는지 (녹화 프로그램 + 버퍼 + 감지 켜짐) */
  feeding: boolean;
  /** 게임 창이 최소화돼(전체화면 알트탭) 화면 판정을 쉬는 중 */
  idle?: boolean;
  fps: number;
  countersAvailable: boolean;
  frameSize?: string;
  profile?: string;
  /** 감지 기록이 켜져 있으면 저장 폴더 */
  logDir?: string;
  /** 교전 배지 판정: 녹화본으로 보정한 칼 기준 / 기본 칼(X) 모양 */
  badgeMode?: 'calibrated' | 'default';
  error?: string;
  last?: {
    combat: boolean | null;
    k: number | null;
    a: number | null;
    tk: number | null;
    deadTeammates: number[] | null;
    teamCombat: boolean | null;
  };
}

export interface DigitCluster {
  id: number;
  count: number;
  samples: number;
  /** 0~9, -1 = 무시, null = 미지정 */
  label: number | null;
  preview: string;
}

export interface DigitCollection {
  clusters: DigitCluster[];
  templates: { digits: number[]; complete: boolean };
}

export interface TemplateBuildResult {
  digits: number[];
  missing: number[];
  complete: boolean;
  path: string;
}

export interface Clip {
  id: string;
  filePath: string;
  /** 녹화 프로그램이 저장한 원본 리플레이 파일 */
  sourcePath: string;
  /** 클립 첫 프레임의 실제 시각 (epoch ms, 추정) */
  startAt: number;
  endAt: number;
  duration: number;
  markers: Marker[];
  /** ffmpeg 트림 성공 여부 (실패 시 원본을 그대로 사용) */
  trimmed: boolean;
  /** 트림 후 원본 리플레이 파일을 삭제했는지 */
  sourceDeleted?: boolean;
  /** 이 클립에 담긴 감지 교전 */
  engagements?: EngagementTag[];
  /** 보관: 자동 정리(용량 한도·보관 일수·사냥/불확실 정리)에서 제외 */
  kept?: boolean;
  /** 사용자가 남긴 감지 판정 (개선 리포트용) */
  feedback?: ClipFeedback[];
  /** 소리 트랙 순서: 지금 녹화 프로그램 = 합본·게임·게임 외·마이크, 'unknown' = 순서가 달랐던 옛 시험판. 없으면 clipEdit.soundsKnown 이 판단 */
  soundTracks?: 'mix-game-other-mic' | 'unknown';
}

/**
 * 감지 판정
 * - confirm: 감지 교전이 실제 교전 맞음 / reject: 교전 아님(사냥 등) → engStart 로 어느 교전인지
 * - missed: 감지가 놓쳤거나 사냥/불확실로 분류된 곳에 실제 교전이 있음 → at 시각
 */
export interface ClipFeedback {
  kind: 'confirm' | 'reject' | 'missed';
  /** 판정한 시각 (epoch ms): confirm/reject 는 교전 시작, missed 는 사용자가 누른 재생 위치 */
  at: number;
  engStart?: number;
  createdAt: number;
}

export interface DeleteClipsResult {
  removed: number;
  freedBytes: number;
  failed: string[];
}

/** 판 통째 삭제: 판 하나 (게임 기록이 있는 판이면 gameId, 기록 없이 클립 시간으로 묶은 구간이면 클립만) */
export interface DeleteMatchRequest {
  gameId?: string;
  clipIds: string[];
}

export interface DeleteMatchesResult extends DeleteClipsResult {
  /** 목록에서 없어진 판 (★ 보관 클립이 하나도 안 남은 판) */
  matchesRemoved: number;
  /** 남겨 둔 ★ 보관 클립 */
  keptLeft: number;
}

export interface FeedbackReportResult {
  entries: number;
  mdPath: string;
  jsonPath: string;
}

/** 설정 화면 저장공간 정보 */
export interface StorageInfo {
  clipCount: number;
  /** 클립 파일 합계 (바이트) */
  totalBytes: number;
  uncertainBytes: number;
  keptCount: number;
  keptBytes: number;
  /** 저장 폴더 드라이브 남은 공간 (모르면 null) */
  freeBytes: number | null;
  /** 저장 폴더 드라이브 전체 크기 (모르면 null) */
  driveBytes: number | null;
  drive: string;
}

/** renderer로 보낼 때 file:// URL을 붙인 형태 */
export interface ClipView extends Clip {
  fileUrl: string;
  missing: boolean;
  /** 파일 크기 (바이트, 없으면 0) */
  size: number;
}

/** 내장 녹화 프로그램(recorder/) 상태 */
export interface RecorderStatus {
  connected: boolean;
  connecting: boolean;
  bufferActive: boolean;
  /** 예: "내장 (libobs 33.0.3)" */
  version?: string;
  error?: string;
  /** 내장 녹화: 관리자 권한으로 도는지 */
  elevated?: boolean;
  /** 내장 녹화: 영상 인코더 (obs_nvenc_h264_tex 등) */
  encoder?: string;
  /** 내장 녹화: 화면 캡처 상태 */
  capture?: {
    /** 지금 쓰는 방식 game | window | monitor */
    active: string;
    reason: string;
    hooked: boolean;
    gameWindow: boolean;
    black: boolean;
  };
  /** 내장 녹화: 소스별 최근 최대 음량 (dB, -100 = 무음). updates 0 = 소리 데이터가 안 들어옴 */
  meters?: Record<string, { peakDb: number; updates: number }>;
  /** 내장 녹화: 마이크로 잡은 장치 이름 */
  micName?: string;
  /** 내장 녹화: 게임 화면(주 모니터) 크기 — 원본 해상도 예상 용량 계산용 */
  baseSize?: { width: number; height: number };
}

export interface PendingCapture {
  id: string;
  markers: number[];
  /** 저장 예정 시각 (epoch ms) */
  saveAt: number;
  /** 포함된 감지 교전 수 */
  engagements: number;
}

export interface AppState {
  settings: Settings;
  recorder: RecorderStatus;
  clips: ClipView[];
  pending: PendingCapture[];
  hotkeyRegistered: boolean;
  detector: DetectorStatus;
  auto: AutoStatus;
  games: GameRecord[];
  /** 개발 버전(또는 --dev): 배지 보정·숫자 본보기·ROI 확인 등 개발용 메뉴 표시 */
  dev: boolean;
  /** 오류 보고를 쓸 수 있는 실행인지(설치본·테스트 아님), 피드백 폼이 있는지 */
  telemetry: { available: boolean; feedback: boolean };
  /** 새 버전이 있으면 그 버전과 릴리스 페이지 (없거나 [나중에] 누른 버전이면 null) */
  update: UpdateNotice | null;
  /** 앱 안 업데이트를 받는 중이거나 받아 둔 상태 */
  updateProgress: UpdateProgress;
  /** 앱 화면의 그래픽 가속이 실행 중에 꺼졌는지 (GPU 프로세스가 여러 번 죽으면 소프트웨어 렌더링으로 내려가 영상 재생이 끊김 — 앱을 다시 켜야 돌아옴) */
  gpuDegraded: boolean;
}

/** 설정 → 녹화 "녹화 점검" 결과 (5초 녹화) */
export interface RecordCheckResult {
  /** 무엇을 찍었나: 게임이 켜져 있으면 게임(지금 캡처 방식), 꺼져 있으면 모니터 화면으로 대신 */
  source: 'game' | 'monitor';
  /** 실제 캡처 방식 이름 (게임 캡처 / 창 캡처 / 모니터 캡처) */
  captureLabel: string;
  /** 점검 동안 받은 화면 (JPEG data URL, 작게) */
  frames: string[];
  /** 5초 영상 (file:// URL). 못 만들었으면 null */
  videoUrl: string | null;
  videoError?: string;
  encoder?: string;
  /** 녹화 프로그램이 본 검은 화면 여부 (점검 끝 무렵) */
  black: boolean;
  /** 점검 동안 소리 크기 최대값 (dB, 소스별: game / other / mic) */
  peaks: Record<string, number>;
  /** 게임 소리가 "게임 외 소리" 트랙에도 다시 녹음됨 (합본에서 메아리) — 닮은 정도와 늦은 시간. 아니거나 못 쟀으면 없음 */
  gameEcho?: { corr: number; lagMs: number };
}

/** 새 버전 알림 배너 */
/** 설정 → 앱 정보의 링크: 업데이트 내역(GitHub 릴리스) / 소개 페이지 */
export type AppLink = 'releases' | 'site';

export interface UpdateNotice {
  version: string;
  url: string;
  /** 앱 안에서 받아 설치할 수 있는 릴리스인지 (아니면 릴리스 페이지만 엶) */
  canInstall: boolean;
}

/** 앱 안 업데이트 진행 상태. ready = 받아서 확인까지 끝남(게임 중이라 설치를 미룬 상태 포함) */
export interface UpdateProgress {
  state: 'idle' | 'downloading' | 'ready' | 'installing' | 'error';
  version: string;
  received: number;
  total: number;
  /** state 가 error 일 때 사용자에게 보일 이유 */
  error?: string;
}

export type NoticeLevel = 'info' | 'success' | 'error';
export interface Notice {
  level: NoticeLevel;
  message: string;
}

export interface RoiSet {
  width: number;
  height: number;
  /** 사용한 프로필 설명 (예: "1920x1080", "2560x1440 → 3440x1440 스케일") */
  profile: string;
  /** 실측 프로필이면 true, 비율 스케일 추정이면 false */
  measured: boolean;
  rois: Record<string, [number, number, number, number]>;
  /** 실시간 감지에 쓰는 ROI 이름 */
  detect: string[];
}

export interface FrameImage {
  dataUrl: string;
  /** 어디서 왔는지 (캡처 방식 또는 파일명) */
  label: string;
}

// ---------- 배지 보정 (녹화본) ----------
export interface CalibVideo {
  path: string;
  fileUrl: string;
  name: string;
  /** 사용자가 M 으로 남긴 '교전 끝' 시점 (초, 영상 기준) */
  marks: number[];
  /** 이미 2fps 스캔이 끝나 있으면 true (같은 파일·크기·수정시각) */
  scanned: boolean;
}

export interface CalibProgress {
  phase: 'scan' | 'analyze';
  t?: number;
  duration?: number | null;
  frames?: number;
}

export interface CalibMarkResult {
  t: number;
  source: 'swords' | 'window';
  matched: boolean;
  start: number | null;
  end: number | null;
  delta: number | null;
  before: string;
  after: string;
  beforeScore: number;
  afterScore: number;
}

export interface CalibResult {
  scanDir: string;
  video: string;
  fps: number;
  frames: number;
  duration: number;
  presentRatio: number;
  threshold: number;
  defaultThreshold: number;
  stats: { balancedAccuracy: number; posMean: number; negMean: number; gap10_90: number; nPos: number; nNeg: number };
  colorRule: { onSwords: number | null; onNormal: number | null };
  marks: CalibMarkResult[];
  matched: number;
  unmarked: { start: number; end: number; peak: number; image: string }[];
  verdict: { level: 'ok' | 'warn' | 'bad'; text: string };
  series: { t: number[]; prior: number[]; learned: number[]; present: number[] };
  savedTo?: string;
}

export interface BadgeCalibStatus {
  mode: 'calibrated' | 'default';
  video?: string;
  createdAt?: number;
  marks?: number;
  matched?: number;
}

export interface RendererApi {
  onAutoStatus(cb: (s: AutoStatus) => void): () => void;
  onSettings(cb: (s: Settings) => void): () => void;
  onGames(cb: (g: GameRecord[]) => void): () => void;
  calibStatus(): Promise<BadgeCalibStatus>;
  calibOpenVideo(): Promise<CalibVideo | null>;
  calibSaveMarks(path: string, marks: number[]): Promise<void>;
  calibAnalyze(path: string, marks: number[]): Promise<CalibResult>;
  calibApply(path: string, marks: number[]): Promise<BadgeCalibStatus>;
  calibReset(): Promise<BadgeCalibStatus>;
  calibCancel(): Promise<void>;
  onCalibProgress(cb: (p: CalibProgress) => void): () => void;
  captureFrame(): Promise<FrameImage>;
  openImageFile(): Promise<FrameImage | null>;
  getRois(width: number, height: number): Promise<RoiSet>;
  saveRoiCheck(overlayPng: string, rawPng: string): Promise<string>;
  getState(): Promise<AppState>;
  connectRecorder(): Promise<RecorderStatus>;
  disconnectRecorder(): Promise<void>;
  startBuffer(): Promise<void>;
  stopBuffer(): Promise<void>;
  mark(): Promise<void>;
  updateSettings(patch: Partial<Settings>): Promise<AppState>;
  chooseOutputDir(): Promise<string | null>;
  deleteClip(id: string, deleteFile: boolean): Promise<void>;
  revealClip(id: string): Promise<void>;
  /** 클립 파일을 원본 그대로 다른 곳에 복사. 저장 위치를 묻고, 취소하면 null */
  exportClip(id: string): Promise<string | null>;
  /** 클립 파일을 클립보드에 복사 (탐색기·메신저에 바로 붙여 넣을 수 있음) */
  copyClipFile(id: string): Promise<void>;
  /**
   * 클립을 이 크기(MB) 이하로 줄인 사본을 만들어 클립보드에 복사 (메신저 용량 제한용). 이미 그보다 작으면 원본을 복사한다.
   * 진행률은 onEditProgress, 취소는 editCancel. 취소하면 null
   */
  copyClipSmall(id: string, mb: number): Promise<{ bytes: number; shrunk: boolean } | null>;
  /** 클립 파일을 창 밖으로 끌어다 놓기 시작 (dragstart 안에서 부른다) */
  dragClip(id: string): void;
  /** 클립 편집: 길이·화면 크기·소리 구성 읽기 (읽지 못한 클립은 빠짐) */
  editProbe(ids: string[]): Promise<EditClipInfo[]>;
  /** 클립 편집 미리 듣기: 게임·게임 외·마이크 6채널 16비트 PCM */
  editAudio(id: string, from: number, seconds: number): Promise<Uint8Array>;
  /** 편집 결과를 새 파일로 저장. 저장 위치를 묻고, 저장 창이나 도중에 취소하면 null */
  editSave(req: EditRequest): Promise<EditResult | null>;
  editCancel(): Promise<void>;
  /** 지금 저장할 수 없으면 이유 (판 진행 중) */
  editBlocked(): Promise<string | null>;
  /** 방금 저장한 편집 결과를 폴더에서 보기 */
  editReveal(): Promise<void>;
  onEditProgress(cb: (p: EditProgress) => void): () => void;
  setClipKept(id: string, kept: boolean): Promise<void>;
  storageInfo(): Promise<StorageInfo>;
  /** 지금 꽂혀 있는 녹음 장치 (내장 녹화 프로그램이 읽음) */
  listMics(): Promise<MicDevice[]>;
  setClipFeedback(id: string, feedback: ClipFeedback[]): Promise<void>;
  deleteClipsPermanently(ids: string[]): Promise<DeleteClipsResult>;
  /** 5초 녹화해서 화면이 나오는지 확인 (게임이 꺼져 있으면 모니터 화면으로) */
  recordCheck(): Promise<RecordCheckResult>;
  /** 판 통째 영구 삭제: ★ 보관 클립은 남기고, ★ 가 하나도 안 남은 판은 판 기록까지 지운다 (진행 중인 판은 건너뜀) */
  deleteMatches(list: DeleteMatchRequest[]): Promise<DeleteMatchesResult>;
  feedbackReport(): Promise<FeedbackReportResult>;
  /** 판의 실험체 이름을 직접 정함 (번호가 있는 판이면 그 번호의 이름으로도 기억) */
  setGameCharacter(gameId: string, name: string): Promise<void>;
  onRecorderStatus(cb: (s: RecorderStatus) => void): () => void;
  onPending(cb: (p: PendingCapture[]) => void): () => void;
  onClips(cb: (c: ClipView[]) => void): () => void;
  onNotice(cb: (n: Notice) => void): () => void;
  onClipAdded(cb: (c: ClipView) => void): () => void;
  /** 창의 X 를 눌렀을 때 — 앱 화면에 종료 확인 창을 띄운다 */
  onConfirmQuit(cb: () => void): () => void;
  quitApp(): Promise<void>;
  /** 앱을 껐다 다시 켠다 (판 진행 중이면 하지 않고 알림) */
  restartApp(): Promise<void>;
  onGpuDegraded(cb: (degraded: boolean) => void): () => void;
  /** 창만 숨기고 트레이에서 계속 실행 */
  hideToTray(): Promise<void>;
  /** 화면 쪽 처리 안 된 오류를 오류 보고로 넘김 (동의했을 때만 실제로 나감) */
  reportError(e: { message: string; stack?: string; kind: 'error' | 'rejection' }): Promise<void>;
  /** 피드백 폼을 브라우저로 엶 */
  openFeedback(): Promise<void>;
  /** 새 버전 배너가 바뀜 (null = 숨김) */
  onUpdate(cb: (u: UpdateNotice | null) => void): () => void;
  /** 릴리스 페이지를 기본 브라우저로 (앱 안에서 못 받을 때·실패했을 때) */
  openUpdate(): Promise<void>;
  /** [지금 업데이트]: 설치 파일을 받아 확인하고, 판이 없으면 설치한 뒤 앱을 다시 켠다. 진행은 onUpdateProgress 로 */
  installUpdate(): Promise<void>;
  onUpdateProgress(cb: (p: UpdateProgress) => void): () => void;
  /** 설정 → 앱 정보: "ReturnPlay 0.4.1", 공개용이 아니면 뒤에 "(시험용 1a2b3c4)" */
  appVersion(): Promise<string>;
  /** 새 버전을 지금 확인. 새 버전이 없으면 null, 확인하지 못하면 예외 */
  checkUpdateNow(): Promise<UpdateNotice | null>;
  openAppLink(link: AppLink): Promise<void>;
  /** [나중에]: 이 버전은 다시 안 띄움 */
  dismissUpdate(): Promise<void>;
  onDetector(cb: (s: DetectorStatus) => void): () => void;
  digitCollection(): Promise<DigitCollection>;
  buildDigitTemplates(labels: Record<number, number | null>): Promise<TemplateBuildResult>;
  resetDigitCollection(): Promise<DigitCollection>;
}

/** main → renderer 이벤트 채널 */
export const Events = {
  detector: 'evt:detector',
  recorderStatus: 'evt:recorder-status',
  pending: 'evt:pending',
  clips: 'evt:clips',
  notice: 'evt:notice',
  clipAdded: 'evt:clip-added',
  editProgress: 'evt:edit-progress',
  calibProgress: 'evt:calib-progress',
  autoStatus: 'evt:auto-status',
  settings: 'evt:settings',
  games: 'evt:games',
  confirmQuit: 'evt:confirm-quit',
  update: 'evt:update',
  updateProgress: 'evt:update-progress',
  gpuDegraded: 'evt:gpu-degraded',
} as const;

/** renderer → main invoke 채널 */
export const Invoke = {
  getState: 'state:get',
  quitApp: 'app:quit',
  restartApp: 'app:restart',
  hideToTray: 'app:hide-to-tray',
  reportError: 'app:report-error',
  openFeedback: 'app:open-feedback',
  openUpdate: 'update:open',
  installUpdate: 'update:install',
  appVersion: 'app:version',
  checkUpdateNow: 'update:check-now',
  openAppLink: 'app:open-link',
  dismissUpdate: 'update:dismiss',
  connectRecorder: 'recorder:connect',
  disconnectRecorder: 'recorder:disconnect',
  startBuffer: 'buffer:start',
  stopBuffer: 'buffer:stop',
  mark: 'clip:mark',
  updateSettings: 'settings:update',
  chooseOutputDir: 'settings:choose-dir',
  deleteClip: 'clip:delete',
  revealClip: 'clip:reveal',
  exportClip: 'clip:export',
  copyClipFile: 'clip:copy-file',
  copyClipSmall: 'clip:copy-small',
  dragClip: 'clip:drag',
  editProbe: 'edit:probe',
  editAudio: 'edit:audio',
  editSave: 'edit:save',
  editCancel: 'edit:cancel',
  editBlocked: 'edit:blocked',
  editReveal: 'edit:reveal',
  setClipKept: 'clip:set-kept',
  storageInfo: 'storage:info',
  listMics: 'recorder:list-mics',
  setClipFeedback: 'clip:set-feedback',
  deleteClipsPermanently: 'clip:delete-permanent',
  recordCheck: 'recorder:check',
  deleteMatches: 'match:delete',
  feedbackReport: 'feedback:report',
  setGameCharacter: 'game:set-character',
  captureFrame: 'roi:capture',
  openImageFile: 'roi:open-image',
  getRois: 'roi:get',
  saveRoiCheck: 'roi:save',
  digitCollection: 'digits:list',
  buildDigitTemplates: 'digits:build',
  resetDigitCollection: 'digits:reset',
  calibStatus: 'calib:status',
  calibOpenVideo: 'calib:open-video',
  calibSaveMarks: 'calib:save-marks',
  calibAnalyze: 'calib:analyze',
  calibApply: 'calib:apply',
  calibReset: 'calib:reset',
  calibCancel: 'calib:cancel',
} as const;
