import type {
  AutoStatus,
  AppState,
  BarColorKey,
  BarColorPreset,
  BadgeCalibStatus,
  CalibProgress,
  CalibResult,
  CalibVideo,
  ClipFeedback,
  ClipView,
  StorageInfo,
  DetectorStatus,
  DigitCollection,
  EngagementTag,
  FrameImage,
  GameRecord,
  Notice,
  CaptureMode,
  RecorderStatus,
  PendingCapture,
  RendererApi,
  RoiSet,
  Rgb,
  UpdateNotice,
  UpdateProgress,
  Settings,
} from '../shared/types';
import { BAR_COLOR_KEYS, BAR_COLOR_LABELS, BAR_PRESET_COLORS, isProtectedClip, isUncertainClip } from '../shared/types';
import { APP_NAME } from '../shared/brand';
import { audioTrackCount, megabytesPerMinute, recordSize, videoBitrateFor } from '../shared/recordQuality';
import { CHARACTER_NAMES, characterName, countsFromEngagements, gameTitle } from '../shared/characters';
import { hotkeyFromKey } from '../shared/hotkey';
import { askConfirm } from './ask';
import { fillIcons, ICONS } from './icons';
import { MicTest } from './micTest';
import { RecordCheck } from './recordCheck';
import { clipName, mainFight } from '../shared/clipName';
import { ClipPicker, isFightClip } from './clipPicker';
import { ClipThumbs } from './clipThumbs';
import { EditView } from './editView';

declare global {
  interface Window {
    api: RendererApi;
  }
}

const api = window.api;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const el = {
  setCapture: $<HTMLSelectElement>('setCapture'),
  setSkipWindow: $<HTMLInputElement>('setSkipWindow'),
  setRecAdmin: $<HTMLInputElement>('setRecAdmin'),
  setBitrate: $<HTMLInputElement>('setBitrate'),
  setRecRes: $<HTMLSelectElement>('setRecRes'),
  setRecFps: $<HTMLSelectElement>('setRecFps'),
  setRecQuality: $<HTMLSelectElement>('setRecQuality'),
  setBitrateRow: $('setBitrateRow'),
  recSizeEstimate: $('recSizeEstimate'),
  setManualPre: $<HTMLInputElement>('setManualPre'),
  setManualPost: $<HTMLInputElement>('setManualPost'),
  setRecMic: $<HTMLInputElement>('setRecMic'),
  setRecGame: $<HTMLInputElement>('setRecGame'),
  setRecOther: $<HTMLInputElement>('setRecOther'),
  setMicMono: $<HTMLInputElement>('setMicMono'),
  setGameVol: $<HTMLInputElement>('setGameVol'),
  setOtherVol: $<HTMLInputElement>('setOtherVol'),
  setMicVol: $<HTMLInputElement>('setMicVol'),
  setMicGate: $<HTMLInputElement>('setMicGate'),
  setMicDevice: $<HTMLSelectElement>('setMicDevice'),
  btnRecStart: $<HTMLButtonElement>('btnRecStart'),
  recStatusText: $('recStatusText'),
  recMeters: $('recMeters'),
  recStatus: $('recStatus'),
  btnBuffer: $<HTMLButtonElement>('btnBuffer'),
  bufferStatus: $('bufferStatus'),
  btnMark: $<HTMLButtonElement>('btnMark'),
  hotkeyLabel: $('hotkeyLabel'),
  pending: $('pending'),
  video: $<HTMLVideoElement>('video'),
  emptyPlayer: $('emptyPlayer'),
  clipTitle: $('clipTitle'),
  clipTime: $('clipTime'),
  btnPrevEng: $<HTMLButtonElement>('btnPrevEng'),
  btnBack5: $<HTMLButtonElement>('btnBack5'),
  btnBackFrame: $<HTMLButtonElement>('btnBackFrame'),
  btnFwdFrame: $<HTMLButtonElement>('btnFwdFrame'),
  btnFwd5: $<HTMLButtonElement>('btnFwd5'),
  btnNextEng: $<HTMLButtonElement>('btnNextEng'),
  btnReveal: $<HTMLButtonElement>('btnReveal'),
  btnExport: $<HTMLButtonElement>('btnExport'),
  btnCopy: $<HTMLButtonElement>('btnCopy'),
  btnKeep: $<HTMLButtonElement>('btnKeep'),
  btnFbYes: $<HTMLButtonElement>('btnFbYes'),
  btnFbNo: $<HTMLButtonElement>('btnFbNo'),
  btnFbMiss: $<HTMLButtonElement>('btnFbMiss'),
  btnPickDelete: $<HTMLButtonElement>('btnPickDelete'),
  pickPanel: $('pickPanel'),
  pickInfo: $('pickInfo'),
  pickList: $('pickList'),
  pickAll: $<HTMLButtonElement>('pickAll'),
  pickNone: $<HTMLButtonElement>('pickNone'),
  pickDelete: $<HTMLButtonElement>('pickDelete'),
  pickCancel: $<HTMLButtonElement>('pickCancel'),
  fbCount: $('fbCount'),
  btnFbReport: $<HTMLButtonElement>('btnFbReport'),
  storageInfo: $('storageInfo'),
  setLimitGB: $<HTMLInputElement>('setLimitGB'),
  setClipDays: $<HTMLInputElement>('setClipDays'),
  setWarnGB: $<HTMLInputElement>('setWarnGB'),
  btnDelete: $<HTMLButtonElement>('btnDelete'),
  dayLabel: $<HTMLButtonElement>('dayLabel'),
  crumbView: $('crumbView'),
  crumbSep2: $('crumbSep2'),
  navPlayer: $<HTMLButtonElement>('navPlayer'),
  navDays: $<HTMLButtonElement>('navDays'),
  navKept: $<HTMLButtonElement>('navKept'),
  playerView: $('playerView'),
  daysView: $('daysView'),
  daysList: $('daysList'),
  stage: document.querySelector<HTMLElement>('.stage')!,
  vc: $<HTMLDivElement>('vc'),
  vcSeek: $<HTMLDivElement>('vcSeek'),
  vcBuffered: $<HTMLDivElement>('vcBuffered'),
  vcEngs: $<HTMLDivElement>('vcEngs'),
  vcFill: $<HTMLDivElement>('vcFill'),
  vcMarks: $<HTMLDivElement>('vcMarks'),
  vcThumb: $<HTMLDivElement>('vcThumb'),
  vcHover: $<HTMLDivElement>('vcHover'),
  vcPlay: $<HTMLButtonElement>('vcPlay'),
  vcMute: $<HTMLButtonElement>('vcMute'),
  vcVolume: $<HTMLInputElement>('vcVolume'),
  vcTime: $<HTMLSpanElement>('vcTime'),
  vcEngLabel: $<HTMLSpanElement>('vcEngLabel'),
  vcFull: $<HTMLButtonElement>('vcFull'),
  speedRange: $<HTMLInputElement>('speedRange'),
  speedValue: $<HTMLButtonElement>('speedValue'),
  speedPop: $('speedPop'),
  speedPopValue: $('speedPopValue'),
  speedReset: $<HTMLButtonElement>('speedReset'),
  matchStrip: $('matchStrip'),
  btnMatchPick: $<HTMLButtonElement>('btnMatchPick'),
  matchPickBar: $('matchPickBar'),
  matchPickInfo: $('matchPickInfo'),
  matchPickAll: $<HTMLButtonElement>('matchPickAll'),
  matchPickNone: $<HTMLButtonElement>('matchPickNone'),
  matchPickDelete: $<HTMLButtonElement>('matchPickDelete'),
  matchPickCancel: $<HTMLButtonElement>('matchPickCancel'),
  ctxMenu: $('ctxMenu'),
  tlInfo: $('tlInfo'),
  tlUncertain: $<HTMLLabelElement>('tlUncertain'),
  tlUncertainChk: $<HTMLInputElement>('tlUncertainChk'),
  tlUncertainText: $('tlUncertainText'),
  tlIcons: $('tlIcons'),
  tlTrack: $('tlTrack'),
  tlSpans: $('tlSpans'),
  tlPlayhead: $('tlPlayhead'),
  tlAxis: $('tlAxis'),
  settingsModal: $('settingsModal'),
  setPre: $<HTMLInputElement>('setPre'),
  setPost: $<HTMLInputElement>('setPost'),
  setMax: $<HTMLInputElement>('setMax'),
  setHotkey: $<HTMLInputElement>('setHotkey'),
  setAuto: $<HTMLInputElement>('setAuto'),
  setKeepSource: $<HTMLInputElement>('setKeepSource'),
  setSaveUncertain: $<HTMLInputElement>('setSaveUncertain'),
  setSaveSpectate: $<HTMLInputElement>('setSaveSpectate'),
  setSavePractice: $<HTMLInputElement>('setSavePractice'),
  setKeepCount: $<HTMLInputElement>('setKeepCount'),
  setKeepDays: $<HTMLInputElement>('setKeepDays'),
  setFrameStep: $<HTMLInputElement>('setFrameStep'),
  setDetect: $<HTMLInputElement>('setDetect'),
  setFps: $<HTMLInputElement>('setFps'),
  setMinScore: $<HTMLInputElement>('setMinScore'),
  setPython: $<HTMLInputElement>('setPython'),
  setLog: $<HTMLInputElement>('setLog'),
  detStatus: $('detStatus'),
  autoStatus: $('autoStatus'),
  setAutoGame: $<HTMLInputElement>('setAutoGame'),
  setGame: $<HTMLInputElement>('setGame'),
  setLogin: $<HTMLInputElement>('setLogin'),
  setTelemetry: $<HTMLInputElement>('setTelemetry'),
  setUpdateCheck: $<HTMLInputElement>('setUpdateCheck'),
  setBarColors: $<HTMLSelectElement>('setBarColors'),
  setNotifyMatch: $<HTMLInputElement>('setNotifyMatch'),
  setStopBuffer: $<HTMLInputElement>('setStopBuffer'),
  setDir: $('setDir'),
  btnDir: $<HTMLButtonElement>('btnDir'),
  btnSaveSettings: $<HTMLButtonElement>('btnSaveSettings'),
  toasts: $('toasts'),
};

let state: AppState;
let selectedId: string | null = null;
let selectedMatch: string | null = null;
let selectedDay: string | null = null;
/** 최신 날짜를 보던 중에 더 새 날짜의 판·클립이 생겼는데 아직 못 옮긴 날짜. 옮겨도 될 때(followNewDay) 그 날짜로 옮긴다 */
let followDay: string | null = null;
/** 사용자가 최신이 아닌 날짜를 직접 골라 보고 있는지 — 그러면 새 날짜를 따라가지 않는다 */
let pinnedOldDay = false;
/** 사냥/불확실(0점) 클립·교전도 보여 줄지 (기본: 접음) */
let showUncertain = localStorage.getItem('showUncertain') === '1';

// ---------- helpers ----------
const pad = (n: number) => String(n).padStart(2, '0');
const fmtClock = (ms: number) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};
const fmtHm = (ms: number) => fmtClock(ms).slice(0, 5);
const fmtSec = (s: number) => `${Math.floor(s / 60)}:${pad(Math.floor(s % 60))}`;
const fmtMin = (ms: number) => {
  const m = Math.round(ms / 60_000);
  return m >= 60 ? `${Math.floor(m / 60)}시간 ${m % 60}분` : `${Math.max(1, m)}분`;
};
const dayKey = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
/** 버튼 아이콘 바꾸기 (고정 문자열) */
function setIcon(b: HTMLElement, name: string): void {
  if (b.dataset.icon === name && b.querySelector('svg')) return;
  b.dataset.icon = name;
  b.innerHTML = ICONS[name];
}
function icon(name: string, cls?: string): HTMLElement {
  const s = h('span', `ico${cls ? ` ${cls}` : ''}`);
  s.innerHTML = ICONS[name]; // 고정 문자열 (사용자 입력 아님)
  return s;
}

function toast(n: Notice): void {
  const t = h('div', `toast ${n.level}`, n.message);
  el.toasts.appendChild(t);
  setTimeout(() => t.remove(), n.level === 'error' ? 7000 : 3500);
  while (el.toasts.children.length > 5) el.toasts.firstElementChild?.remove();
}

async function guard(fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (e) {
    toast({ level: 'error', message: (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') });
  }
}

function chip(e: HTMLElement, cls: '' | 'ok' | 'warn' | 'err' | 'rec', text: string, title = ''): void {
  // data-dev 칩(녹화 프로그램·감지 상태)은 설치본에서 오류일 때만 보인다
  e.className = `dot-chip${cls ? ` ${cls}` : ''}${e.dataset.dev !== undefined && cls !== 'err' ? ' dev-only' : ''}`;
  e.textContent = text;
  e.title = title;
}

// ---------- 녹화 / 버퍼 ----------
const CAPTURE_NAMES: Record<string, string> = { game: '게임 캡처', window: '창 캡처', monitor: '모니터 캡처' };
const ENCODER_NAMES: Record<string, string> = { obs_nvenc_h264_tex: 'NVENC', h264_texture_amf: 'AMF', obs_qsv11_v2: 'QSV', obs_x264: 'x264 (CPU)' };
const METER_NAMES: Record<string, string> = { game: '게임', other: '게임 외', mic: '마이크' };

function builtinSummary(s: RecorderStatus): string {
  if (!s.connected) return s.connecting ? '시작 중…' : (s.error ?? '꺼짐 (게임이 켜지면 자동 시작)');
  const parts = [s.capture ? `${CAPTURE_NAMES[s.capture.active] ?? s.capture.active}${s.capture.active === 'game' ? (s.capture.hooked ? ' (연결됨)' : ' (게임 기다리는 중)') : ''}` : ''];
  if (s.encoder) parts.push(ENCODER_NAMES[s.encoder] ?? s.encoder);
  parts.push(s.elevated ? '관리자 권한' : '일반 권한');
  return parts.filter(Boolean).join(' · ');
}

function renderRecorder(s: RecorderStatus): void {
  const baseChanged = s.baseSize?.width !== state.recorder?.baseSize?.width || s.baseSize?.height !== state.recorder?.baseSize?.height;
  state.recorder = s;
  if (baseChanged) renderRecordEstimate(); // 원본 해상도 예상 용량은 게임 화면 크기에 따라 다름
  if (s.connecting) chip(el.recStatus, 'warn', '녹화 준비 중', '');
  else if (s.connected) chip(el.recStatus, 'ok', '내장 녹화', builtinSummary(s));
  else chip(el.recStatus, s.error ? 'err' : '', '내장 녹화', s.error ?? '꺼짐 — 게임이 켜지면 자동 시작');
  el.recStatusText.textContent = builtinSummary(s);
  el.recStatusText.style.color = s.error && !s.connected ? 'var(--err)' : '';
  el.recStatusText.title = s.capture?.reason ? `캡처 방식: ${s.capture.reason}${s.micName ? `\n마이크: ${s.micName}` : ''}` : '';
  el.btnRecStart.textContent = s.connected ? '녹화 프로그램 끄기' : '녹화 프로그램 시작';
  el.btnRecStart.disabled = s.connecting;
  el.recMeters.textContent =
    s.connected && s.meters
      ? '음량 ' +
        Object.entries(s.meters)
          .map(([k, m]) => `${METER_NAMES[k] ?? k} ${m.updates === 0 ? (k === 'game' ? '게임 없음' : '신호 없음') : m.peakDb <= -99 ? '무음' : `${Math.round(m.peakDb)}dB`}`)
          .join(' · ')
      : '';

  el.btnBuffer.disabled = !s.connected;
  el.btnBuffer.textContent = s.bufferActive ? '리플레이 버퍼 정지' : '리플레이 버퍼 시작';
  chip(
    el.bufferStatus,
    s.bufferActive ? 'rec' : '',
    s.bufferActive ? '녹화 중' : '녹화 꺼짐',
    s.bufferActive ? `최근 장면을 계속 기록하는 중입니다 (교전·${hotkeyName()} 때만 클립으로 저장)` : '게임이 켜지면 자동으로 녹화를 시작합니다',
  );
  el.btnMark.disabled = !(s.connected && s.bufferActive);
  renderMainStatus();
}

let pendingTimer: number | undefined;
function renderPending(list: PendingCapture[]): void {
  state.pending = list;
  clearInterval(pendingTimer);
  const draw = () => {
    el.pending.replaceChildren(
      ...state.pending.map((p) => {
        const c = h('div', 'pending-chip');
        const left = Math.max(0, (p.saveAt - Date.now()) / 1000);
        const total = p.engagements ? state.settings.postSeconds : state.settings.manualPostSeconds;
        const bar = h('div', 'bar');
        const fill = h('i');
        fill.style.width = `${Math.min(100, 100 - (left / total) * 100)}%`;
        bar.appendChild(fill);
        c.append(
          icon(p.engagements ? 'swords' : 'diamond'),
          bar,
          h('span', 'muted', left > 0 ? `${Math.ceil(left)}초 후 저장` : '저장 중…'),
        );
        return c;
      }),
    );
  };
  draw();
  if (list.length) pendingTimer = window.setInterval(draw, 250);
}

// ---------- 판 (게임 한 판) ----------
interface EngView {
  tag: EngagementTag;
  clip: ClipView;
}
interface Match {
  key: string;
  /** 같은 날 안에서 몇 번째 판인지 (시간순, 1부터) */
  index: number;
  startAt: number;
  endAt: number;
  live: boolean;
  /** 게임 감시로 시작·끝을 기록한 판인지 (아니면 클립 시간 간격으로 묶은 것) */
  recorded: boolean;
  /** 게임 감시로 기록한 판이면 그 기록 (실험체·킬 수) */
  game?: GameRecord;
  clips: ClipView[];
  engs: EngView[];
  marks: { at: number; clip: ClipView; offset: number }[];
}

/** 기록이 없는 클립은 이 간격 이상 떨어지면 다른 판으로 본다 */
const UNRECORDED_GAP_MS = 15 * 60_000;

function buildMatches(): Match[] {
  const now = Date.now();
  const clips = [...state.clips].sort((a, b) => a.startAt - b.startAt);
  const used = new Set<string>();
  const out: Omit<Match, 'index' | 'engs' | 'marks'>[] = [];
  const games: GameRecord[] = [...state.games].sort((a, b) => a.startAt - b.startAt);
  // 판마다 클립 전체를 훑지 않게: 시작 시각순이므로 그 판에 걸칠 수 있는 범위만 본다 (가장 긴 클립 길이만큼 앞에서부터)
  const longest = clips.reduce((a, c) => Math.max(a, c.endAt - c.startAt), 0);
  const firstFrom = (t: number) => {
    let lo = 0;
    let hi = clips.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (clips[mid].startAt < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  for (const g of games) {
    const end = g.endAt ?? now;
    const mine: ClipView[] = [];
    for (let i = firstFrom(g.startAt - longest); i < clips.length && clips[i].startAt <= end; i++) {
      const c = clips[i];
      if (!used.has(c.id) && c.endAt >= g.startAt) mine.push(c);
    }
    if (!mine.length && end - g.startAt < 60_000) continue; // 바로 꺼진 게임
    mine.forEach((c) => used.add(c.id));
    out.push({ key: g.id, startAt: g.startAt, endAt: end, live: g.endAt === null, recorded: true, game: g, clips: mine });
  }
  let cur: Omit<Match, 'index' | 'engs' | 'marks'> | null = null;
  for (const c of clips.filter((x) => !used.has(x.id))) {
    if (cur && c.startAt - cur.endAt <= UNRECORDED_GAP_MS) {
      cur.clips.push(c);
      cur.endAt = Math.max(cur.endAt, c.endAt);
    } else {
      cur = { key: `clips-${c.id}`, startAt: c.startAt, endAt: c.endAt, live: false, recorded: false, clips: [c] };
      out.push(cur);
    }
  }
  out.sort((a, b) => a.startAt - b.startAt);
  const perDay = new Map<string, number>();
  return out.map((m) => {
    const d = dayKey(m.startAt);
    perDay.set(d, (perDay.get(d) ?? 0) + 1);
    const seen = new Map<number, EngView>();
    for (const c of m.clips) for (const t of c.engagements ?? []) if (!seen.has(t.start)) seen.set(t.start, { tag: t, clip: c });
    const marks = m.clips.flatMap((c) => c.markers.filter((k) => k.kind === 'manual').map((k) => ({ at: k.at, clip: c, offset: k.offset })));
    return { ...m, index: perDay.get(d)!, engs: [...seen.values()].sort((a, b) => a.tag.start - b.tag.start), marks };
  });
}

/** 판 제목 "쇼이치 TK 3 K 5" — 판 끝 HUD 값이 없으면(진행 중·숫자 본보기 없음) 교전 기록으로 근사 */
function matchTitle(m: Match): string {
  const g = m.game;
  const est = g?.kills == null && g?.teamKills == null ? countsFromEngagements(m.clips) : {};
  return gameTitle(characterName(g, state.settings.characterNames), g?.kills ?? est.kills, g?.teamKills ?? est.teamKills, g?.practice);
}

let matches: Match[] = [];
const currentMatch = () => matches.find((m) => m.key === selectedMatch);
/** 클립 id → 그 클립이 든 판 (판 목록을 다시 묶으면 버리고 처음 찾을 때 다시 만든다) */
let matchByClip: Map<string, Match> | null = null;
function matchOfClip(id: string): Match | undefined {
  if (!matchByClip) {
    matchByClip = new Map();
    for (const m of matches) for (const c of m.clips) matchByClip.set(c.id, m);
  }
  return matchByClip.get(id);
}

/** 화면에 보일 클립: 접었으면 사냥/불확실(0점) 클립은 뺀다 */
/** 사냥/불확실을 보여 줄지: 저장 설정(설정 → 클립 → 사냥/불확실 클립)을 켠 사람에게만 보기 칸이 나온다 */
const seeUncertain = () => showUncertain && !!state?.settings?.saveUncertain;
const shownClips = (m: Match) => (seeUncertain() ? m.clips : m.clips.filter((c) => !isUncertainClip(c)));
/** 화면에 보일 교전: 접었으면 PvP 점수가 있는 것만 */
const shownEngs = (m: Match) => (seeUncertain() ? m.engs : m.engs.filter((e) => e.tag.score > 0));
const uncertainCount = (m: Match) => m.clips.filter(isUncertainClip).length;

/** 지금 마커 단축키 (기본 F9) — 안내 글자에 쓴다 */
const hotkeyName = (): string => state.settings.hotkey || 'F9';
/** 화면에 박아 둔 단축키 글자(.hk, data-hk-title 의 {hk})를 지금 단축키로 맞춘다 */
function applyHotkeyText(): void {
  const k = hotkeyName();
  document.querySelectorAll<HTMLElement>('.hk').forEach((e) => (e.textContent = k));
  document.querySelectorAll<HTMLElement>('[data-hk-title]').forEach((e) => (e.title = e.dataset.hkTitle!.replaceAll('{hk}', k)));
}

function selectedClip(): ClipView | undefined {
  // 앱을 켠 직후 처음 상태를 받기 전에 영상 자리를 누르면 state 가 아직 없다 (Sentry RETURNPLAY-7)
  return state?.clips.find((c) => c.id === selectedId);
}

/** 사용자가 직접 골라 틀었거나 만진 클립이 올라와 있는지 — 그동안은 새 판이 시작돼도 보던 것을 바꾸지 않는다 */
let watching = false;
/** 영상이 준비되면 할 일 (이동·재생). 로드가 실패하거나 취소되면 남아서 다음 클립에서 실행되지 않게 따로 쥐고 있다가 뗀다 */
let pendingGo: (() => void) | null = null;
function dropPendingGo(): void {
  if (pendingGo) el.video.removeEventListener('loadedmetadata', pendingGo);
  pendingGo = null;
}

function loadClip(clip: ClipView, seekTo?: number, play = true): void {
  const changed = selectedId !== clip.id || !el.video.src;
  selectedId = clip.id;
  watching = play; // play=false 는 판을 고를 때 첫 클립을 올려만 두는 것
  dropPendingGo();
  const go = () => {
    pendingGo = null;
    if (seekTo !== undefined) el.video.currentTime = Math.max(0, Math.min(seekTo, (el.video.duration || clip.duration) - 0.1));
    if (play) void el.video.play().catch(() => undefined);
  };
  if (changed) {
    el.video.src = clip.fileUrl;
    pendingGo = go;
    el.video.addEventListener('loadedmetadata', go, { once: true });
  } else go();
  renderPlayerHead();
  renderTimeline();
}

function selectMatch(key: string, opts: { autoload?: boolean } = {}): void {
  followDay = null;
  if (key !== selectedMatch) pickSel = null;
  selectedMatch = key;
  const m = currentMatch();
  if (m) selectedDay = dayKey(m.startAt);
  pinnedOldDay = selectedDay !== latestDay(); // 예전 날짜의 판을 골랐으면 새 날짜를 따라가지 않는다
  if (m && opts.autoload !== false && !shownClips(m).some((c) => c.id === selectedId)) {
    const engs = shownEngs(m);
    const first = engs[0]?.clip ?? shownClips(m)[0];
    if (first) loadClip(first, engs[0] ? engSeek(engs[0]) : 0, false);
    else unloadClip();
  }
  renderAll();
}

function unloadClip(): void {
  selectedId = null;
  watching = false;
  dropPendingGo();
  if (el.video.src) {
    el.video.removeAttribute('src');
    el.video.load();
  }
}

/** 교전 시작 3초 전부터 */
const engSeek = (e: EngView) => Math.max(0, (e.tag.start - e.clip.startAt) / 1000 - 3);

function playEng(e: EngView): void {
  loadClip(e.clip, engSeek(e));
}

/** 지금 재생 위치의 실제 시각 (epoch ms) */
function nowAt(): number | null {
  const c = selectedClip();
  return c ? c.startAt + el.video.currentTime * 1000 : null;
}

// ---------- 5초 / 1프레임 이동 ----------
/** 재생 중 실제 프레임 간격을 재서 쓴다 (모르면 60fps) */
let frameSec = 1 / 60;
type FrameMeta = { mediaTime: number; presentedFrames: number };
function watchFrames(): void {
  const v = el.video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: (now: number, m: FrameMeta) => void) => number };
  if (!v.requestVideoFrameCallback) return;
  let last: { t: number; n: number } | null = null;
  const tick = (_: number, m: FrameMeta) => {
    if (last && m.presentedFrames === last.n + 1) {
      const d = m.mediaTime - last.t;
      if (d > 1 / 241 && d < 1 / 14) frameSec = d; // 15~240fps 사이만 믿는다
    }
    last = { t: m.mediaTime, n: m.presentedFrames };
    v.requestVideoFrameCallback!(tick);
  };
  v.requestVideoFrameCallback(tick);
}

function seekBy(sec: number): void {
  if (!selectedClip()) return;
  watching = true;
  const v = el.video;
  v.currentTime = Math.max(0, Math.min(v.currentTime + sec, (v.duration || 0) - 0.001));
}

/** 1프레임 이동: 일시정지하고 프레임 간격만큼 (프레임 가운데로 맞춰 반올림 오차를 피함) */
/** 프레임 이동 단위 (설정 → 플레이어, 기본 3). Shift 를 누르면 1프레임 */
let frameStep = clampFrameStep(Number(localStorage.getItem('frameStep')) || 3);
function clampFrameStep(n: number): number {
  return Math.min(30, Math.max(1, Math.round(Number.isFinite(n) ? n : 3)));
}
function setFrameStep(n: number): void {
  frameStep = clampFrameStep(n);
  localStorage.setItem('frameStep', String(frameStep));
  el.btnBackFrame.textContent = `−${frameStep}F`;
  el.btnFwdFrame.textContent = `+${frameStep}F`;
}
function stepFrame(dir: 1 | -1, single = false): void {
  if (!selectedClip()) return;
  watching = true;
  const v = el.video;
  v.pause();
  const idx = Math.floor(v.currentTime / frameSec) + dir * (single ? 1 : frameStep);
  v.currentTime = Math.max(0, Math.min((idx + 0.5) * frameSec, (v.duration || 0) - 0.001));
}

/** 킬·어시 숫자가 오른 순간. 이 기록을 남기기 전에 저장한 클립에는 없다 */
interface KillMark {
  at: number;
  kind: 'kill' | 'assist';
  clip: ClipView;
}
/** 순간 앞 몇 초부터 보여 줄지 */
const KILL_LEAD_SEC = 3;
function killMarks(m: Match): KillMark[] {
  const out: KillMark[] = [];
  for (const e of shownEngs(m)) {
    // 순간이 든 클립을 찾는다 (교전이 걸친 클립이 여럿일 수 있음). 없으면 교전의 클립
    const clipAt = (at: number) => m.clips.find((c) => !c.missing && at >= c.startAt && at <= c.endAt) ?? e.clip;
    for (const at of e.tag.killTimes ?? []) out.push({ at, kind: 'kill', clip: clipAt(at) });
    for (const at of e.tag.assistTimes ?? []) out.push({ at, kind: 'assist', clip: clipAt(at) });
  }
  return out.sort((a, b) => a.at - b.at);
}
const killSeek = (k: KillMark) => Math.min(Math.max(0, (k.at - k.clip.startAt) / 1000 - KILL_LEAD_SEC), Math.max(0, k.clip.duration - 1));
/** 다음(+1)/이전(-1) 킬 순간의 몇 초 앞으로 */
function stepKill(dir: 1 | -1): void {
  const m = currentMatch();
  if (!m) return;
  const kills = killMarks(m).filter((k) => k.kind === 'kill');
  if (!kills.length) return void toast({ level: 'info', message: '이 판에는 기록된 킬 순간이 없습니다 (이 버전부터 저장한 클립에만 남습니다)' });
  const t = nowAt();
  const lead = KILL_LEAD_SEC * 1000;
  const target = dir > 0 ? kills.find((k) => t === null || k.at - lead > t + 500) : [...kills].reverse().find((k) => t !== null && k.at - lead < t - 1500);
  if (target) loadClip(target.clip, killSeek(target));
}

function stepEng(dir: 1 | -1): void {
  const m = currentMatch();
  const t = nowAt();
  const engs = m ? shownEngs(m) : [];
  if (!engs.length) return;
  const list = dir > 0 ? engs.filter((e) => t === null || e.tag.start > t + 4000) : engs.filter((e) => t !== null && e.tag.start < t - 1000).reverse();
  const target = dir > 0 ? list[0] : (list[1] ?? list[0]); // 이전: 지금 교전의 시작이 아니라 그 앞 교전
  if (target) playEng(target);
}

// ---------- 화면 그리기 ----------
const WEEKDAY = ['일', '월', '화', '수', '목', '금', '토'];
const dayText = (d: string) => {
  const [y, mo, da] = d.split('-').map(Number);
  return `${mo}월 ${da}일 (${WEEKDAY[new Date(y, mo - 1, da).getDay()]})`;
};

/** 화면: 영상(판·교전 타임라인) / 일자별 목록 / ★ 보관 모아 보기 / 편집할 클립 고르기 / 클립 편집 */
type View = 'player' | 'days' | 'kept' | 'pick' | 'edit';
let view: View = 'player';
function setView(v: View): void {
  view = v;
  el.playerView.hidden = v !== 'player';
  el.daysView.hidden = v !== 'days';
  $('keptView').hidden = v !== 'kept';
  $('pickerView').hidden = v !== 'pick';
  $('editView').hidden = v !== 'edit';
  if (v !== 'edit') editView.hide();
  el.navPlayer.classList.toggle('active', v === 'player');
  el.navDays.classList.toggle('active', v === 'days');
  el.navKept.classList.toggle('active', v === 'kept');
  if (v !== 'player') el.video.pause();
  renderDays();
  renderKept(true);
  if (v === 'player') renderTimeline(); // 숨겨져 있던 동안 폭을 못 쟀다
}

function renderDays(): void {
  const days = [...new Set(matches.map((m) => dayKey(m.startAt)))].sort().reverse();
  if (!selectedDay || !days.includes(selectedDay)) selectedDay = days[0] ?? null;
  el.crumbView.textContent = view === 'days' ? '일자별' : view === 'kept' ? '★ 보관한 클립' : view === 'pick' ? '편집할 클립 고르기' : view === 'edit' ? '클립 편집' : '하이라이트';
  el.dayLabel.textContent = selectedDay ? dayText(selectedDay) : '';
  el.dayLabel.hidden = el.crumbSep2.hidden = view !== 'player' || !selectedDay;
  if (view !== 'days') return;
  if (!days.length) {
    el.daysList.replaceChildren(h('div', 'days-empty', '아직 기록된 판이 없습니다 — 게임을 켜면 날짜별로 정리됩니다'));
    return;
  }
  el.daysList.replaceChildren(
    ...days.map((d) => {
      const list = matches.filter((m) => dayKey(m.startAt) === d);
      const pvpOf = (m: Match) => m.engs.filter((e) => e.tag.score > 0).length;
      const pvp = list.reduce((a, m) => a + pvpOf(m), 0);
      const clips = list.reduce((a, m) => a + m.clips.length - uncertainCount(m), 0);
      const card = h('button', `day-card${d === selectedDay ? ' sel' : ''}`);
      const date = h('div', 'day-card-date');
      date.append(h('b', undefined, dayText(d)), h('span', 'muted', `${fmtHm(list[0].startAt)} ~ ${fmtHm(list[list.length - 1].endAt)}`));
      const big = h('div', 'day-card-big', `${list.length}`);
      big.append(h('small', undefined, '판'));
      const bars = h('div', 'bars');
      const most = Math.max(1, ...list.map(pvpOf));
      for (const m of list) {
        const b = h('i', pvpOf(m) ? 'pvp' : '');
        b.style.height = `${Math.max(14, (pvpOf(m) / most) * 100)}%`;
        b.title = `${matchTitle(m)} · ${fmtHm(m.startAt)} · 교전 ${pvpOf(m)}`;
        bars.append(b);
      }
      const more = h('span', 'day-more', '⋯');
      more.title = '이 날 삭제';
      card.append(date, big, h('div', 'day-card-stat', `교전 ${pvp} · 클립 ${clips}`), bars, more);
      card.addEventListener('click', (e) => {
        if (e.target === more) return openDayMenu(d, e);
        openDay(d);
      });
      card.addEventListener('contextmenu', (e) => openDayMenu(d, e));
      return card;
    }),
  );
}

/** ★ 보관한 클립 모아 보기: 모든 날짜의 보관 클립을 날짜별(최근이 위)로. 누르면 그 판으로 가서 재생 */
let keptDrawn = '';
function renderKept(force = false): void {
  if (view !== 'kept') return;
  const list = matches.flatMap((m) => m.clips.filter((c) => c.kept).map((c) => ({ m, c }))).sort((a, b) => b.c.startAt - a.c.startAt);
  // 달라진 것이 없으면 다시 그리지 않는다 (썸네일·미리 재생이 끊기지 않게)
  const sig = JSON.stringify(list.map(({ m, c }) => [c.id, !!c.missing, matchTitle(m), c.engagements?.length ?? 0]));
  if (!force && sig === keptDrawn) return;
  keptDrawn = sig;
  const body = $('keptBody');
  $('keptInfo').textContent = list.length ? `★ 보관한 클립 ${list.length}개 · 누르면 그 판에서 재생됩니다` : '';
  $('keptEdit').hidden = !list.some((x) => !x.c.missing);
  if (!list.length) {
    const empty = h('div', 'kept-empty');
    empty.append(h('b', undefined, '아직 ★ 보관한 클립이 없습니다'), h('div', undefined, '영상 화면에서 남기고 싶은 클립에 ★ 를 누르면 여기에 모입니다.'));
    body.replaceChildren(empty);
    return;
  }
  const days = [...new Set(list.map((x) => dayKey(x.c.startAt)))];
  body.replaceChildren(
    ...days.map((d) => {
      const mine = list.filter((x) => dayKey(x.c.startAt) === d);
      const box = h('section', 'picker-group');
      const head = h('div', 'picker-group-head');
      head.append(h('b', undefined, dayText(d)), h('span', 'muted', `${mine.length}개`));
      const grid = h('div', 'picker-grid');
      grid.append(...mine.map(({ m, c }) => keptCard(m, c)));
      box.append(head, grid);
      return box;
    }),
  );
}

function keptCard(m: Match, c: ClipView): HTMLElement {
  const card = h('div', 'picker-card');
  const open = h('button', 'kept-card');
  const pic = h('div', 'picker-pic');
  const canvas = ClipThumbs.canvas('');
  pic.append(canvas, h('span', 'picker-len', fmtSec(c.duration)));
  if (!c.missing) thumbs.fill(canvas, c);
  const n = clipName(c, m.recorded ? m.startAt : undefined);
  const text = h('div', 'picker-text');
  text.append(h('b', 'kept-match', matchTitle(m)), h('span', 'muted', n.time), h('span', n.fight ? 'fight' : 'muted', c.missing ? '파일 없음' : n.what));
  open.append(pic, text);
  open.title = `${matchTitle(m)} · ${n.tip}\n창 밖으로 끌어다 놓으면 파일이 갑니다`;
  dragOut(open, () => c);
  open.addEventListener('click', () => {
    setView('player');
    selectMatch(m.key, { autoload: false });
    const main = mainFight(c);
    loadClip(c, main ? Math.max(0, (main.start - c.startAt) / 1000 - 3) : 0);
  });
  const off = h('button', 'kept-off');
  off.append(icon('starOn'));
  off.title = '보관 해제 (이 목록에서 빠지고 자동 정리 대상이 됨)';
  off.addEventListener('click', () => void guard(() => api.setClipKept(c.id, false)));
  card.append(open, off);
  return card;
}

/** 일자 카드 → 그 날 가장 최근 판을 영상 화면으로 */
function openDay(d: string): void {
  followDay = null;
  pinnedOldDay = d !== latestDay();
  if (d !== selectedDay) matchPick = null;
  selectedDay = d;
  const list = matches.filter((m) => dayKey(m.startAt) === d);
  const pick = list.find((m) => m.key === selectedMatch) ?? list[list.length - 1];
  setView('player');
  if (pick) selectMatch(pick.key);
  else renderAll();
}

/** "20:07~20:19 (12분)" — 시작 시각과 길이를 헷갈리지 않게 (진행 중이면 "20:07~ 진행 중 (5분)") */
function matchSpan(m: Match): string {
  return `${fmtHm(m.startAt)}~${m.live ? '' : fmtHm(m.endAt)} (${m.live ? '진행 중 ' : ''}${fmtMin(m.endAt - m.startAt)})`;
}

/** 로컬 파일 경로 → file:// URL (드라이브 문자는 그대로, 나머지 조각만 인코딩) */
function fileUrl(p: string): string {
  const parts = p.replace(/\\/g, '/').split('/');
  return 'file:///' + parts.map((x, i) => (i === 0 && /^[A-Za-z]:$/.test(x) ? x : encodeURIComponent(x))).join('/');
}

/** 판 카드 얼굴: 이 판에서 잘라 둔 초상화, 없으면 같은 실험체의 가장 최근 판 것 */
function portraitUrl(m: Match): string | null {
  const g = m.game;
  if (!g) return null;
  if (g.portrait) return fileUrl(g.portrait);
  const same = (x: GameRecord) =>
    !!x.portrait && (g.characterName ? x.characterName === g.characterName : g.character != null && x.character === g.character && !x.characterName);
  const other = state.games.filter(same).sort((a, b) => b.startAt - a.startAt)[0];
  return other?.portrait ? fileUrl(other.portrait) : null;
}

// 판 카드가 화면보다 길면 마우스 휠로 좌우로 넘긴다 (하루에 판이 많은 날)
el.matchStrip.addEventListener(
  'wheel',
  (e) => {
    if (e.deltaY === 0 || e.shiftKey || el.matchStrip.scrollWidth <= el.matchStrip.clientWidth) return;
    e.preventDefault();
    el.matchStrip.scrollLeft += e.deltaY;
  },
  { passive: false },
);

function renderMatchStrip(): void {
  const list = matches.filter((m) => dayKey(m.startAt) === selectedDay).reverse(); // 최근 판이 왼쪽
  if (!selectedMatch || !matches.some((m) => m.key === selectedMatch)) {
    const live = list.find((m) => m.live);
    selectedMatch = (live ?? list[0])?.key ?? null;
    pickSel = null; // 고르던 판이 없어졌다
  }
  // 기록된 판이 하나도 없으면(새 사용자) 가운데에 시작 안내 단추를 보여 준다
  $('emptyStart').hidden = matches.length > 0;
  $('emptyPickHint').hidden = matches.length === 0;
  if (!list.length) {
    el.matchStrip.replaceChildren(h('div', 'strip-empty', '아직 기록된 판이 없습니다 — 게임을 켜면 여기에 판이 생깁니다'));
    return;
  }
  el.matchStrip.replaceChildren(
    ...list.map((m) => {
      const pvp = m.engs.filter((e) => e.tag.score > 0).length;
      const unc = uncertainCount(m);
      const pvpClips = m.clips.length - unc;
      const pickCls = matchPick ? (m.live ? ' pick-locked' : matchPick.has(m.key) ? ' pick-on' : ' pick-off') : '';
      const card = h('button', `mcard${m.key === selectedMatch ? ' sel' : ''}${m.live ? ' live' : ''}${pickCls}`);
      const face = portraitUrl(m);
      const ico = h('div', `mcard-ico${pvp ? '' : ' none'}${face ? ' face' : ''}`);
      if (face) {
        const img = document.createElement('img');
        img.src = face;
        img.alt = '';
        // 파일이 사라졌으면 칼 아이콘으로
        img.addEventListener('error', () => {
          ico.classList.remove('face');
          img.remove();
          ico.prepend(icon('swords'));
        });
        ico.append(img, h('b', 'mcard-pvp', String(pvp)));
      } else ico.append(icon('swords'), h('b', undefined, String(pvp)));
      ico.title = `교전 ${pvp}`;
      const body = h('div', 'mcard-body');
      const title = h('div', 'mcard-title');
      title.append(h('b', undefined, matchTitle(m)));
      if (m.live) title.append(h('span', 'live-badge', '진행 중'));
      else if (!m.recorded) title.append(h('span', 'muted small', '기록 없음'));
      body.append(
        title,
        h('span', 'muted', matchSpan(m)),
        h('span', 'mcard-stat', [pvp ? `교전 ${pvp}` : '교전 없음', unc ? `사냥 ${unc}` : ''].filter(Boolean).join(' · ')),
      );
      body.title = `교전 ${pvp} · 클립 ${pvpClips}${unc ? ` · 사냥/불확실 클립 ${unc}` : ''}`;
      card.append(ico, body);
      card.title = m.recorded ? '게임 감시로 기록한 판' : '게임 기록 없이 클립 시간으로 묶은 구간';
      card.dataset.key = m.key;
      if (matchPick) {
        card.append(h('span', 'mcard-chk'));
        card.title = m.live ? '진행 중인 판은 지울 수 없습니다' : `${matchPick.has(m.key) ? '삭제 선택됨' : '삭제 안 함'} — 누르면 선택/해제`;
        card.addEventListener('click', () => toggleMatchPick(m));
        return card;
      }
      const more = h('span', 'mcard-more', '⋯');
      more.title = '이 판 편집 · 삭제';
      card.append(more);
      card.addEventListener('click', (e) => {
        if (e.target === more) return openMatchMenu(m, e);
        selectMatch(m.key);
      });
      card.addEventListener('contextmenu', (e) => openMatchMenu(m, e));
      return card;
    }),
  );
}

function renderPlayerHead(): void {
  const m = currentMatch();
  const clip = selectedClip();
  el.emptyPlayer.style.display = clip ? 'none' : '';
  el.video.style.visibility = clip ? 'visible' : 'hidden';
  el.btnReveal.disabled = el.btnDelete.disabled = el.btnKeep.disabled = el.btnExport.disabled = !clip;
  el.btnCopy.disabled = !clip || !!clip.missing;
  $<HTMLButtonElement>('btnEdit').disabled = !clip || clip.missing;
  setIcon(el.btnKeep, clip?.kept ? 'starOn' : 'star');
  el.btnKeep.classList.toggle('on', !!clip?.kept);
  el.btnKeep.title = clip?.kept ? '보관 해제 (자동 정리 대상이 됨) (S)' : '보관 (자동 정리에서 제외) (S)';
  for (const b of [el.btnBack5, el.btnBackFrame, el.vcPlay, el.btnFwdFrame, el.btnFwd5]) b.disabled = !clip;
  renderVcMarks();
  updateFbButtons();
  el.btnPrevEng.disabled = el.btnNextEng.disabled = !(m && shownEngs(m).length);
  el.clipTitle.classList.toggle('editable', !!m?.game);
  el.clipTitle.title = m?.game ? '눌러서 실험체 이름 바꾸기' : '';
  if (!m) {
    el.clipTitle.textContent = '판을 선택하세요';
    el.clipTime.textContent = '';
    return;
  }
  el.clipTitle.textContent = matchTitle(m);
  if (!clip) {
    el.clipTime.textContent = shownClips(m).length
      ? ''
      : m.clips.length && state.settings.saveUncertain
        ? '이 판에는 사냥/불확실 클립만 있습니다 — 타임라인 위 "보기"를 켜면 나옵니다'
        : '이 판에는 저장된 클립이 없습니다';
    return;
  }
  const engs = clip.engagements ?? [];
  const best = engs.length ? engs.reduce((a, b) => (b.score > a.score ? b : a)) : null;
  const sig = [...new Set(engs.flatMap((e) => e.signals))];
  el.clipTime.textContent = [
    `${fmtClock(clip.startAt)} 클립 (${fmtSec(clip.duration)})`,
    best
      ? state.dev
        ? `교전 ${engs.length} · PvP ${best.score.toFixed(1)}${sig.length ? ` (${signalText(sig)})` : ''}`
        : `교전 ${engs.length}${sig.includes('spectate') ? ' · 관전' : ''}`
      : `${hotkeyName()} 마커`,
    clip.kept ? '★ 보관' : '',
    state.dev && clip.feedback?.length ? `판정 ${clip.feedback.length}` : '',
    clip.missing ? '파일 없음' : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** 판 타임라인: 판 전체 길이 위에 저장된 구간, 교전(칼 아이콘 + 활성 구간), F9 마커 */
function renderTimeline(): void {
  const m = currentMatch();
  el.tlIcons.replaceChildren();
  el.tlSpans.replaceChildren();
  el.tlAxis.replaceChildren();
  if (!m) {
    el.tlInfo.textContent = '';
    el.tlUncertain.hidden = true;
    $('btnEditPick').hidden = true;
    el.tlPlayhead.style.display = 'none';
    return;
  }
  const unc = uncertainCount(m);
  el.tlUncertain.hidden = unc === 0 || !state.settings.saveUncertain;
  el.tlUncertainChk.checked = showUncertain;
  el.tlUncertainText.textContent = `사냥/불확실 ${unc}개 보기`;
  el.btnPickDelete.hidden = !seeUncertain() || unc === 0 || !!pickSel;
  renderPick();
  $('btnEditPick').hidden = !!pickSel || !editable(m);
  const clips = shownClips(m);
  const engs = shownEngs(m);
  const [t0, t1] = tlRange(m);
  const x = (t: number) => Math.min(100, Math.max(0, ((t - t0) / (t1 - t0)) * 100));
  const pvpCount = engs.filter((e) => e.tag.score > 0).length;
  el.tlInfo.textContent = `${matchSpan(m)} · ${seeUncertain() ? `교전 ${pvpCount}개 · 사냥/불확실 ${engs.length - pvpCount}개` : `교전 ${engs.length}개`}`;

  for (const c of clips) {
    const picking = !!pickSel && isUncertainClip(c);
    const b = h('div', `tl-clip${c.id === selectedId ? ' sel' : ''}${c.kept ? ' kept' : ''}${picking ? (pickSel!.has(c.id) ? ' pick-on' : ' pick-off') : ''}`);
    b.style.left = `${x(c.startAt)}%`;
    b.style.width = `${Math.max(0.3, x(c.endAt) - x(c.startAt))}%`;
    b.title = `저장된 클립 ${fmtClock(c.startAt)} – ${fmtClock(c.endAt)}${c.kept ? ' (★ 보관)' : ''}`;
    if (picking) b.title = `${pickSel!.has(c.id) ? '삭제 선택됨' : '삭제 안 함'} — 누르면 선택/해제 · ${b.title}`;
    b.addEventListener('click', (e) => {
      if (pickSel && isUncertainClip(c)) return togglePick(c.id);
      const r = b.getBoundingClientRect();
      loadClip(c, ((e.clientX - r.left) / r.width) * c.duration);
    });
    el.tlSpans.appendChild(b);
  }

  // 판 끝 뒤(결과 화면·로비)까지 이어진 마지막 클립: 판 끝에 선을 긋고 그 뒤를 흐리게
  if (m.recorded && !m.live && t1 - m.endAt > 5_000) {
    const after = h('div', 'tl-after');
    after.style.left = `${x(m.endAt)}%`;
    after.title = `판 끝 ${fmtClock(m.endAt)} — 이 뒤는 결과 화면·로비`;
    if (x(t1) - x(m.endAt) >= 8) after.append(h('span', undefined, '판 끝 뒤'));
    el.tlSpans.appendChild(after);
  }

  // 아이콘은 겹치지 않게 최대 2줄로
  const widthPx = el.tlIcons.clientWidth || 800;
  const rows = [-Infinity, -Infinity];
  const place = (pct: number) => {
    const px = (pct / 100) * widthPx;
    const row = rows.findIndex((last) => px - last >= 26);
    const r = row < 0 ? 0 : row;
    rows[r] = px;
    return r;
  };
  type Item = { at: number; el: HTMLElement };
  const items: Item[] = [];
  for (const e of engs) {
    const pvp = e.tag.score > 0;
    const span = h('div', `tl-eng${pvp ? ' pvp' : ''}`);
    span.style.left = `${x(e.tag.start)}%`;
    span.style.width = `${Math.max(0.35, x(e.tag.end) - x(e.tag.start))}%`;
    el.tlSpans.appendChild(span);
    const b = h('button', `tl-icon eng${pvp ? ' pvp' : ''}`);
    b.append(icon('swords'));
    const secs = Math.round((e.tag.end - e.tag.start) / 1000);
    b.title = `교전 ${fmtClock(e.tag.start)} (${secs}초)${state.dev ? ` · PvP ${e.tag.score.toFixed(1)} · ${signalText(e.tag.signals)}` : e.tag.score > 0 ? (e.tag.signals.includes('spectate') ? ' · 관전' : '') : ' · 사냥/불확실'}`;
    const fb = engFeedback(e.clip, e.tag.start);
    if (fb) {
      b.append(h('span', `fb-badge ${fb.kind}`, fb.kind === 'confirm' ? '✓' : '✗'));
      b.title += fb.kind === 'confirm' ? ' · 판정: 교전 맞음' : ' · 판정: 교전 아님';
    }
    b.addEventListener('click', () => playEng(e));
    items.push({ at: (e.tag.start + e.tag.end) / 2, el: b });
  }
  // 킬(빨강)·어시(주황) 순간은 클립 막대 위에 점으로
  for (const k of killMarks(m)) {
    const b = h('button', `tl-kill${k.kind === 'assist' ? ' assist' : ''}`);
    b.style.left = `${x(k.at)}%`;
    b.title = `${k.kind === 'kill' ? '킬' : '어시'} ${fmtClock(k.at)} — 누르면 ${KILL_LEAD_SEC}초 앞부터 재생`;
    b.addEventListener('click', (ev) => {
      ev.stopPropagation();
      loadClip(k.clip, killSeek(k));
    });
    el.tlSpans.appendChild(b);
  }
  for (const k of m.marks) {
    const b = h('button', 'tl-icon mark');
    b.append(icon('diamond'));
    b.title = `${hotkeyName()} 마커 ${fmtClock(k.at)}`;
    b.addEventListener('click', () => loadClip(k.clip, Math.max(0, k.offset - 3)));
    items.push({ at: k.at, el: b });
  }
  // 사용자가 표시한 "여기 교전 있음" (접힌 클립 것도 보여 줌)
  for (const c of m.clips) {
    for (const f of c.feedback ?? []) {
      if (f.kind !== 'missed') continue;
      const b = h('button', 'tl-icon missed');
      b.append(icon('plus'));
      b.title = `내가 표시한 교전 ${fmtClock(f.at)} (감지가 놓침)`;
      b.addEventListener('click', () => loadClip(c, Math.max(0, (f.at - c.startAt) / 1000 - 3)));
      items.push({ at: f.at, el: b });
    }
  }
  for (const it of items.sort((a, b) => a.at - b.at)) {
    const pct = x(it.at);
    it.el.style.left = `${pct}%`;
    it.el.style.top = `${place(pct) * 26}px`;
    el.tlIcons.appendChild(it.el);
  }

  const span = t1 - t0;
  const stepMin = [1, 2, 5, 10, 15, 30, 60].find((s) => span / (s * 60_000) <= 10) ?? 120;
  // 눈금은 판 시작 기준 (첫 클립이 판 시작보다 앞서면 t0 가 더 이르다)
  for (let t = 0; m.startAt + t <= t1; t += stepMin * 60_000) {
    const s = h('span', undefined, `${Math.round(t / 60_000)}m`);
    s.style.left = `${((m.startAt + t - t0) / span) * 100}%`;
    el.tlAxis.appendChild(s);
  }
  updatePlayhead();
}

function updatePlayhead(): void {
  const m = currentMatch();
  const t = nowAt();
  if (!m || t === null || !shownClips(m).some((c) => c.id === selectedId)) {
    el.tlPlayhead.style.display = 'none';
    return;
  }
  const [t0, t1] = tlRange(m);
  el.tlPlayhead.style.display = 'block';
  el.tlPlayhead.style.left = `${Math.min(100, Math.max(0, ((t - t0) / (t1 - t0)) * 100))}%`;
}

/**
 * 타임라인 시간 범위: 판 시작~끝에 클립 전체를 포함한다.
 * 마지막 클립은 판 끝 뒤 여유 구간까지 이어지는데, 판 끝에서 자르면 그 클립 막대가 짧게 그려져
 * 누른 위치 → 영상 시간 변환이 오른쪽으로 밀린다.
 */
function tlRange(m: Match): [number, number] {
  const t0 = Math.min(m.startAt, ...m.clips.map((c) => c.startAt));
  const t1 = Math.max(m.live ? Date.now() : m.endAt, ...m.clips.map((c) => c.endAt), t0 + 60_000);
  return [t0, t1];
}

// ---------- 감지 판정 (개선 리포트용) ----------
const engFeedback = (c: ClipView, engStart: number) => c.feedback?.find((f) => f.kind !== 'missed' && f.engStart === engStart);

/** 지금 재생 위치의 감지 교전 (앞뒤 3초 여유) */
function currentEngTag(): EngagementTag | null {
  const c = selectedClip();
  const t = nowAt();
  if (!c || t === null) return null;
  const hits = (c.engagements ?? []).filter((e) => t >= e.start - 3000 && t <= e.end + 3000);
  return hits.sort((a, b) => Math.abs((a.start + a.end) / 2 - t) - Math.abs((b.start + b.end) / 2 - t))[0] ?? null;
}
const nearMissed = (c: ClipView, t: number) => c.feedback?.find((f) => f.kind === 'missed' && Math.abs(f.at - t) <= 5000);

function updateFbButtons(): void {
  const c = selectedClip();
  const tag = currentEngTag();
  const fb = c && tag ? engFeedback(c, tag.start) : undefined;
  const t = nowAt();
  el.btnFbYes.disabled = el.btnFbNo.disabled = !tag;
  el.btnFbMiss.disabled = !c;
  el.btnFbYes.classList.toggle('on', fb?.kind === 'confirm');
  el.btnFbNo.classList.toggle('on', fb?.kind === 'reject');
  el.btnFbMiss.classList.toggle('on', !!(c && t !== null && nearMissed(c, t)));
  // 접혀 있어도 이 교전에 남긴 판정이 있으면 [판정] 에 색으로 표시
  $('btnFbToggle').classList.toggle('has', !!fb);
}

function saveFeedback(c: ClipView, list: ClipFeedback[]): void {
  c.feedback = list; // 바로 버튼에 반영, 저장 후 main 이 목록을 다시 보낸다
  updateFbButtons();
  void guard(() => api.setClipFeedback(c.id, list));
}

function judgeEng(kind: 'confirm' | 'reject'): void {
  const c = selectedClip();
  const tag = currentEngTag();
  if (!c || !tag) return;
  const rest = (c.feedback ?? []).filter((f) => !(f.kind !== 'missed' && f.engStart === tag.start));
  const had = engFeedback(c, tag.start)?.kind === kind;
  saveFeedback(c, had ? rest : [...rest, { kind, at: tag.start, engStart: tag.start, createdAt: Date.now() }]);
  toast({ level: 'info', message: had ? '판정을 취소했습니다' : kind === 'confirm' ? '✓ 교전 맞음으로 표시했습니다' : '✗ 교전 아님으로 표시했습니다' });
  renderTimeline();
  renderPlayerHead();
}

function judgeMissed(): void {
  const c = selectedClip();
  const t = nowAt();
  if (!c || t === null) return;
  const old = nearMissed(c, t);
  const list = old ? (c.feedback ?? []).filter((f) => f !== old) : [...(c.feedback ?? []), { kind: 'missed' as const, at: Math.round(t), createdAt: Date.now() }];
  saveFeedback(c, list);
  toast({ level: 'info', message: old ? '표시를 취소했습니다' : `＋ ${fmtClock(t)}에 교전 있음으로 표시했습니다` });
  renderTimeline();
  renderPlayerHead();
}

// 판정 단추 세 개는 [판정] 을 눌러야 펼쳐진다 (감지 개선용이라 대부분은 쓰지 않는다). 펼침 여부는 기억한다
const fbToggle = $('btnFbToggle');
function setFbOpen(open: boolean): void {
  $('fbGroup').hidden = !open;
  fbToggle.classList.toggle('open', open);
  localStorage.setItem('fbOpen', open ? '1' : '0');
}
setFbOpen(localStorage.getItem('fbOpen') === '1');
fbToggle.addEventListener('click', () => setFbOpen($('fbGroup').hidden));
el.btnFbYes.addEventListener('click', () => judgeEng('confirm'));
el.btnFbNo.addEventListener('click', () => judgeEng('reject'));
el.btnFbMiss.addEventListener('click', judgeMissed);
el.btnFbReport.addEventListener('click', () =>
  guard(async () => {
    const r = await api.feedbackReport();
    toast({ level: 'success', message: `판정 ${r.entries}개로 리포트를 만들었습니다: ${r.mdPath}` });
  }),
);

// ---------- 클립 편집 ----------
const thumbs = new ClipThumbs();
const editView = new EditView({
  api,
  nameOf: (c) => {
    const m = matchOfClip(c.id);
    return { ...clipName(c, m?.recorded ? m.startAt : undefined), match: m ? matchTitle(m) : '클립' };
  },
  thumbs,
  toast,
  show: () => setView('edit'),
  back: () => setView('player'),
  pick: (ids) =>
    picker.open({
      keys: [],
      checked: ids,
      confirmText: '편집으로 돌아가기',
      done: (list) => openEdit(list, true),
      cancel: () => editView.resume(),
    }),
});
const picker = new ClipPicker({ groups: () => matches, titleOf: (g) => matchTitle(g as Match), thumbs, show: () => setView('pick') });
const openEdit = (list: ClipView[], keep = false) => guard(() => editView.open(list, keep));
const editable = (m: Match) => m.clips.some((c) => !c.missing);

/** 판에서 편집: 클립을 먼저 고른다. 교전 클립은 미리 골라 두고 사냥/불확실·F9 만 있는 클립은 빼 둔다 */
function pickForEdit(m: Match): void {
  if (editView.busy) return void openEdit([]); // 저장 중이면 그 화면으로
  picker.open({
    keys: [m.key],
    checked: m.clips.filter(isFightClip).map((c) => c.id),
    confirmText: '편집하기',
    done: (list) => openEdit(list),
    cancel: () => setView('player'),
  });
}

$('btnEdit').addEventListener('click', () => {
  const c = selectedClip();
  if (c) void openEdit([c]);
});
$('btnEditPick').addEventListener('click', () => {
  const m = currentMatch();
  if (m) pickForEdit(m);
});
// ★ 모아 보기에서 편집: 보관한 클립만 보이는 고르기 화면으로 (미리 골라 두지는 않는다)
$('keptEdit').addEventListener('click', () => {
  if (editView.busy) return void openEdit([]);
  picker.open({ keys: [], checked: [], keptOnly: true, confirmText: '편집하기', done: (list) => openEdit(list), cancel: () => setView('kept') });
});

// ---------- 사냥/불확실 골라서 삭제 ----------
/** 삭제할 클립 고르는 중이면 선택된 클립 id (null = 고르는 중 아님) */
let pickSel: Set<string> | null = null;
const sizeText = (b: number) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)}GB` : `${Math.max(0.1, b / 1024 ** 2).toFixed(1)}MB`);
const pickClips = () => {
  const m = currentMatch();
  return m ? m.clips.filter(isUncertainClip) : [];
};

function togglePick(id: string): void {
  if (!pickSel) return;
  if (pickSel.has(id)) pickSel.delete(id);
  else pickSel.add(id);
  renderTimeline();
}

function renderPick(): void {
  el.pickPanel.hidden = !pickSel;
  if (!pickSel) return;
  const list = pickClips();
  const chosen = list.filter((c) => pickSel!.has(c.id));
  const bytes = chosen.reduce((a, c) => a + c.size, 0);
  el.pickInfo.textContent = `사냥/불확실 ${list.length}개 중 ${chosen.length}개 선택 · ${sizeText(bytes)} — 체크를 풀거나 타임라인 막대를 누르면 삭제에서 빠집니다`;
  el.pickDelete.textContent = `선택한 ${chosen.length}개 삭제 (${sizeText(bytes)})`;
  el.pickDelete.disabled = chosen.length === 0;
  el.pickList.replaceChildren(
    ...list.map((c) => {
      const row = h('label', `pick-row${c.id === selectedId ? ' cur' : ''}`);
      const chk = h('input');
      chk.type = 'checkbox';
      chk.checked = pickSel!.has(c.id);
      chk.addEventListener('change', () => togglePick(c.id));
      const play = h('button', 'play', '▶');
      play.title = '미리 보기';
      play.addEventListener('click', (e) => {
        e.preventDefault();
        loadClip(c, 0);
      });
      const tags = [c.kept ? '★ 보관' : '', c.feedback?.length ? '판정 있음' : ''].filter(Boolean).join(' · ');
      row.append(chk, h('span', undefined, fmtClock(c.startAt)), h('span', 'muted', fmtSec(c.duration)), h('span', 'muted', sizeText(c.size)), h('span', 'tag', tags), h('span', 'grow'), play);
      return row;
    }),
  );
}

el.btnPickDelete.addEventListener('click', () => {
  // 전부 선택해서 시작. ★ 보관·판정 남긴 클립만 빼 둔다
  pickSel = new Set(pickClips().filter((c) => !isProtectedClip(c)).map((c) => c.id));
  renderTimeline();
});
el.pickAll.addEventListener('click', () => {
  pickSel = new Set(pickClips().map((c) => c.id));
  renderTimeline();
});
el.pickNone.addEventListener('click', () => {
  pickSel = new Set();
  renderTimeline();
});
el.pickCancel.addEventListener('click', () => {
  pickSel = null;
  renderTimeline();
});
el.pickDelete.addEventListener('click', async () => {
  if (!pickSel) return;
  const chosen = pickClips().filter((c) => pickSel!.has(c.id));
  if (!chosen.length) return;
  const bytes = chosen.reduce((a, c) => a + c.size, 0);
  const special = chosen.filter(isProtectedClip).length;
  const msg = `선택한 클립 ${chosen.length}개(${sizeText(bytes)})를 영구 삭제할까요?\n휴지통에 남지 않아 되돌릴 수 없습니다.${special ? `\n(★ 보관·판정 있는 클립 ${special}개 포함)` : ''}`;
  if (!(await askConfirm(msg, { ok: '영구 삭제', danger: true }))) return;
  if (chosen.some((c) => c.id === selectedId)) unloadClip();
  pickSel = null;
  void guard(async () => {
    const r = await api.deleteClipsPermanently(chosen.map((c) => c.id));
    toast({ level: 'success', message: `클립 ${r.removed}개 영구 삭제, ${sizeText(r.freedBytes)} 확보` });
  });
});

// ---------- 판 통째 삭제 (여러 판 고르기 · 카드 우클릭 · 일자 카드) ----------
/** 지울 판 고르는 중이면 선택된 판 key (null = 고르는 중 아님). 지금 날짜의 판 줄에서만 고른다 */
let matchPick: Set<string> | null = null;
const stripMatches = () => matches.filter((m) => dayKey(m.startAt) === selectedDay);

function toggleMatchPick(m: Match): void {
  if (!matchPick || m.live) return;
  if (matchPick.has(m.key)) matchPick.delete(m.key);
  else matchPick.add(m.key);
  renderMatchPicking();
}

/** 판 고르기 표시만 다시 그린다 (판 줄과 선택 막대 — 판 목록·타임라인은 그대로) */
function renderMatchPicking(): void {
  renderMatchStrip();
  renderMatchPick();
}

/** 고른 판들에서 지울 클립(★ 보관 제외)·남길 ★·크기 */
function matchDeletePlan(list: Match[]) {
  const ms = list.filter((m) => !m.live);
  const clips = ms.flatMap((m) => m.clips);
  const victims = clips.filter((c) => !c.kept);
  const seen = new Set<string>();
  let bytes = 0;
  for (const c of victims) {
    if (seen.has(c.filePath)) continue;
    seen.add(c.filePath);
    bytes += c.size;
  }
  return { ms, victims, kept: clips.length - victims.length, bytes, skippedLive: list.length - ms.length };
}
const bytesText = (b: number) => (b > 0 ? sizeText(b) : '0MB');

function renderMatchPick(): void {
  // [판 고르기] 단추는 화면에 내놓지 않는다 (판 카드 우클릭 → 여러 판 고르기)
  el.matchPickBar.hidden = !matchPick;
  if (!matchPick) return;
  const chosen = stripMatches().filter((m) => matchPick!.has(m.key));
  const p = matchDeletePlan(chosen);
  el.matchPickInfo.textContent = chosen.length
    ? `${p.ms.length}판 선택 · 클립 ${p.victims.length}개 · ${bytesText(p.bytes)}${p.kept ? ` · ★ 보관 ${p.kept}개는 남김` : ''} — 판 카드를 눌러 선택/해제`
    : '지울 판을 누르세요 (진행 중인 판은 고를 수 없음, ★ 보관 클립은 남깁니다)';
  el.matchPickDelete.textContent = `선택한 ${p.ms.length}판 삭제`;
  el.matchPickDelete.disabled = p.ms.length === 0;
}

/** 확인창 → 영구 삭제. 지웠으면 true */
async function deleteMatchesFlow(list: Match[]): Promise<boolean> {
  const p = matchDeletePlan(list);
  if (!p.ms.length) {
    toast({ level: 'info', message: '진행 중인 판은 지울 수 없습니다' });
    return false;
  }
  const lines = [
    `${p.ms.length}판, 클립 ${p.victims.length}개, ${bytesText(p.bytes)} 를 영구 삭제할까요? 되돌릴 수 없습니다.`,
    '(휴지통에 남지 않습니다)',
    p.kept ? `★ 보관 클립 ${p.kept}개는 남깁니다 (그 클립이 있는 판은 목록에 남음).` : '',
    p.skippedLive ? '진행 중인 판은 빠집니다.' : '',
  ].filter(Boolean);
  if (!(await askConfirm(lines.join('\n'), { ok: '영구 삭제', danger: true }))) return false;
  if (p.victims.some((c) => c.id === selectedId)) unloadClip();
  matchPick = null;
  await guard(async () => {
    const r = await api.deleteMatches(p.ms.map((m) => ({ gameId: m.game?.id, clipIds: m.clips.map((c) => c.id) })));
    toast({
      level: 'success',
      message: `판 ${r.matchesRemoved}개 삭제 · 클립 ${r.removed}개, ${bytesText(r.freedBytes)} 확보${r.keptLeft ? ` (★ 보관 ${r.keptLeft}개 남김)` : ''}`,
    });
  });
  renderAll();
  return true;
}

function hideCtxMenu(): void {
  el.ctxMenu.hidden = true;
}

function showCtxMenu(e: MouseEvent, items: { label: string; danger?: boolean; disabled?: boolean; run: () => void }[]): void {
  e.preventDefault();
  e.stopPropagation();
  el.ctxMenu.replaceChildren(
    ...items.map((it) => {
      const b = h('button', it.danger ? 'danger' : undefined, it.label);
      b.disabled = !!it.disabled;
      b.addEventListener('click', () => {
        hideCtxMenu();
        it.run();
      });
      return b;
    }),
  );
  el.ctxMenu.hidden = false;
  const r = el.ctxMenu.getBoundingClientRect();
  el.ctxMenu.style.left = `${Math.min(e.clientX, window.innerWidth - r.width - 4)}px`;
  el.ctxMenu.style.top = `${Math.min(e.clientY, window.innerHeight - r.height - 4)}px`;
}
document.addEventListener('click', (e) => {
  if (!el.ctxMenu.hidden && !el.ctxMenu.contains(e.target as Node)) hideCtxMenu();
});
document.addEventListener('keydown', (e) => e.key === 'Escape' && hideCtxMenu());
window.addEventListener('blur', hideCtxMenu);
window.addEventListener('resize', hideCtxMenu);

function openMatchMenu(m: Match, e: MouseEvent): void {
  // 메뉴가 떠 있는 동안 클립이 더 들어올 수 있다 — 누르는 시점의 판을 다시 찾아서 쓴다
  const now = (run: (cur: Match) => void) => () => {
    const cur = matches.find((x) => x.key === m.key);
    if (cur) run(cur);
    else toast({ level: 'info', message: '그 사이 판 목록이 바뀌었습니다. 다시 골라 주세요' });
  };
  showCtxMenu(e, [
    { label: '편집…', disabled: !editable(m), run: now((cur) => pickForEdit(cur)) },
    { label: m.live ? '진행 중인 판은 지울 수 없음' : '이 판 삭제…', danger: true, disabled: m.live, run: now((cur) => void deleteMatchesFlow([cur])) },
    { label: '여러 판 고르기', disabled: m.live, run: now((cur) => startMatchPick(cur.live ? [] : [cur.key])) },
  ]);
}

function openDayMenu(d: string, e: MouseEvent): void {
  const dayMatches = () => matches.filter((m) => dayKey(m.startAt) === d);
  const can = dayMatches().filter((m) => !m.live).length;
  // 누르는 시점의 그 날 판으로 (메뉴가 떠 있는 동안 바뀌었을 수 있다)
  showCtxMenu(e, [{ label: can ? `이 날 ${can}판 모두 삭제…` : '진행 중인 판만 있음', danger: true, disabled: !can, run: () => void deleteMatchesFlow(dayMatches()) }]);
}

function startMatchPick(keys: string[] = []): void {
  matchPick = new Set(keys);
  renderMatchPicking();
}

el.btnMatchPick.addEventListener('click', () => startMatchPick());
el.matchPickAll.addEventListener('click', () => {
  matchPick = new Set(stripMatches().filter((m) => !m.live).map((m) => m.key));
  renderMatchPicking();
});
el.matchPickNone.addEventListener('click', () => {
  matchPick = new Set();
  renderMatchPicking();
});
el.matchPickCancel.addEventListener('click', () => {
  matchPick = null;
  renderMatchPicking();
});
el.matchPickDelete.addEventListener('click', () => {
  if (!matchPick) return;
  void deleteMatchesFlow(stripMatches().filter((m) => matchPick!.has(m.key)));
});

function renderAll(): void {
  matches = buildMatches();
  matchByClip = null;
  // 지워졌거나 진행 중이 된 판은 선택에서 뺀다
  if (matchPick) for (const k of [...matchPick]) if (!matches.some((m) => m.key === k && !m.live)) matchPick.delete(k);
  renderDays();
  renderMatchStrip();
  renderMatchPick();
  renderPlayerHead();
  renderTimeline();
  renderKept();
  picker.sync();
}

const gb = (b: number) => `${(b / 1024 ** 3).toFixed(1)}GB`;
/** 막대 옆 짧은 숫자: 10GB 이상은 정수, 그 아래는 소수 한 자리 (단위 없이) */
const gbShort = (b: number) => {
  const v = b / 1024 ** 3;
  return v >= 10 ? String(Math.round(v)) : v.toFixed(1);
};
/** 저장할 공간이 사실상 없다고 보는 남은 공간 */
const STORAGE_FULL_BYTES = 1024 ** 3;
/** 위쪽 저장공간 막대. 한도를 정했으면 한도 대비 클립 합계, 아니면 저장 드라이브가 찬 정도 */
function renderStorageMeter(i: StorageInfo): void {
  const meter = $<HTMLButtonElement>('storageMeter');
  const s = state.settings;
  const limit = s.storageLimitGB * 1024 ** 3;
  let ratio: number | null = null;
  let text = '';
  if (limit > 0) {
    ratio = i.totalBytes / limit;
    text = `${gbShort(i.totalBytes)}/${s.storageLimitGB}GB`;
  } else if (i.freeBytes !== null && i.driveBytes) {
    ratio = 1 - i.freeBytes / i.driveBytes;
    text = `${gbShort(i.freeBytes)}GB 남음`;
  }
  meter.hidden = ratio === null;
  if (ratio === null) return;
  const full = i.freeBytes !== null && i.freeBytes < STORAGE_FULL_BYTES;
  const low = i.freeBytes !== null && s.lowSpaceWarnGB > 0 && i.freeBytes < s.lowSpaceWarnGB * 1024 ** 3;
  const warn = low || (limit > 0 && ratio >= 0.9);
  meter.className = `storage-meter${full ? ' full' : warn ? ' warn' : ''}`;
  $('storageMeterFill').style.width = `${Math.round(Math.min(1, Math.max(0.02, ratio)) * 100)}%`;
  $('storageMeterText').textContent = text;
  meter.title = [
    limit > 0 ? `클립 용량 한도 ${s.storageLimitGB}GB 중 ${gb(i.totalBytes)} 사용 (넘으면 오래된 클립부터 지웁니다)` : `저장 드라이브 ${i.drive} 가 찬 정도`,
    `클립 ${i.clipCount}개 · ${gb(i.totalBytes)}`,
    i.uncertainBytes ? `사냥/불확실 ${gb(i.uncertainBytes)}` : '',
    i.keptCount ? `★ 보관 ${i.keptCount}개 ${gb(i.keptBytes)}` : '',
    i.freeBytes !== null ? `${i.drive} 남은 공간 ${gb(i.freeBytes)}${full ? ' — 저장할 공간이 거의 없습니다' : low ? ` — 경고 기준 ${s.lowSpaceWarnGB}GB 아래` : ''}` : '',
    '누르면 설정 → 저장공간',
  ]
    .filter(Boolean)
    .join('\n');
}
/** 클립이 바뀐 뒤 저장공간 숫자를 다시 읽는다 (잇달아 바뀌면 한 번만) */
let storageTimer = 0;
function scheduleStorageInfo(): void {
  clearTimeout(storageTimer);
  storageTimer = window.setTimeout(() => void renderStorageInfo(), 800);
}

async function renderStorageInfo(): Promise<void> {
  try {
    const i = await api.storageInfo();
    renderStorageMeter(i);
    el.storageInfo.textContent = [
      `클립 ${i.clipCount}개 · ${gb(i.totalBytes)}`,
      i.uncertainBytes ? `사냥/불확실 ${gb(i.uncertainBytes)}` : '',
      i.keptCount ? `★ 보관 ${i.keptCount}개 ${gb(i.keptBytes)}` : '',
      i.freeBytes !== null ? `${i.drive} 남은 공간 ${gb(i.freeBytes)}` : '',
    ]
      .filter(Boolean)
      .join(' · ');
  } catch {
    el.storageInfo.textContent = '사용량을 읽지 못했습니다';
  }
}

/** 설정 화면에서 고른 녹화 화질(저장 전 값)로 예상 용량을 보여 준다 */
function renderRecordEstimate(): void {
  const form = {
    recordResolution: el.setRecRes.value as Settings['recordResolution'],
    recordFps: Number(el.setRecFps.value) === 30 ? 30 : 60,
    recordQuality: el.setRecQuality.value as Settings['recordQuality'],
    videoBitrateKbps: Math.max(2000, Number(el.setBitrate.value) || 0),
  } as const;
  const base = state.recorder.baseSize ?? { width: 1920, height: 1080 };
  const kbps = videoBitrateFor(form, base);
  const tracks = audioTrackCount({ recordGame: el.setRecGame.checked, recordOther: el.setRecOther.checked, recordMic: el.setRecMic.checked });
  const mb = megabytesPerMinute(kbps, tracks);
  el.setBitrateRow.hidden = form.recordQuality !== 'custom';
  const size = recordSize(form.recordResolution, base);
  // 16:9 가 아닌 화면은 1080p·720p 도 화면 비율대로 녹화되므로(21:9 는 2580x1080) 실제 크기를 늘 보여 준다
  const sizeText = ` · ${size.width}x${size.height}`;
  el.recSizeEstimate.textContent = `1분에 약 ${Math.round(mb)}MB (영상 ${Math.round(kbps / 100) / 10}Mbps${sizeText})`;
}
for (const x of [el.setRecRes, el.setRecFps, el.setRecQuality, el.setBitrate, el.setRecGame, el.setRecOther, el.setRecMic]) {
  x.addEventListener('change', renderRecordEstimate);
  x.addEventListener('input', renderRecordEstimate);
}

/** 소리 크기 슬라이더: 옆 % 글자, 끈 소리는 흐리게 */
const volRows = [
  [el.setGameVol, el.setRecGame],
  [el.setOtherVol, el.setRecOther],
  [el.setMicVol, el.setRecMic],
] as const;
function renderVolumes(): void {
  for (const [range, on] of volRows) {
    $(`${range.id}Text`).textContent = `${range.value}%`;
    range.parentElement?.classList.toggle('off', !on.checked);
  }
  const gate = Number(el.setMicGate.value);
  $('setMicGateText').textContent = gate > -60 ? `${gate}dB` : '끔';
  el.setMicGate.parentElement?.classList.toggle('off', !el.setRecMic.checked);
}
el.setMicGate.addEventListener('input', renderVolumes);
for (const [range, on] of volRows) {
  range.addEventListener('input', renderVolumes);
  on.addEventListener('change', renderVolumes);
}

function renderSettings(): void {
  const s = state.settings;
  el.setCapture.value = s.captureMode;
  el.setSkipWindow.checked = s.autoSkipWindow;
  el.setRecAdmin.checked = s.recorderAdmin;
  el.setBitrate.value = String(s.videoBitrateKbps);
  el.setRecMic.checked = s.recordMic;
  el.setRecGame.checked = s.recordGame;
  el.setRecOther.checked = s.recordOther;
  el.setMicMono.checked = s.micMono;
  el.setGameVol.value = String(s.gameVolume);
  el.setOtherVol.value = String(s.otherVolume);
  el.setMicVol.value = String(s.micVolume);
  el.setMicGate.value = String(s.micGateDb ?? -60);
  renderVolumes();
  el.setPre.value = String(s.preSeconds);
  el.setPost.value = String(s.postSeconds);
  el.setManualPre.value = String(s.manualPreSeconds);
  el.setManualPost.value = String(s.manualPostSeconds);
  el.setRecRes.value = s.recordResolution;
  el.setRecFps.value = String(s.recordFps);
  el.setRecQuality.value = s.recordQuality;
  renderRecordEstimate();
  el.setMax.value = String(s.maxClipSeconds);
  el.setHotkey.value = s.hotkey;
  el.setAuto.checked = s.autoStartBuffer;
  el.setKeepSource.checked = s.keepSourceReplay;
  el.setSaveUncertain.checked = s.saveUncertain;
  el.setSaveSpectate.checked = s.saveSpectate;
  el.setSavePractice.checked = s.savePractice;
  el.setKeepCount.value = String(s.uncertainKeepCount);
  el.setKeepDays.value = String(s.uncertainKeepDays);
  el.setFrameStep.value = String(frameStep);
  el.setLimitGB.value = String(s.storageLimitGB);
  el.setClipDays.value = String(s.clipKeepDays);
  el.setWarnGB.value = String(s.lowSpaceWarnGB);
  void renderStorageInfo();
  const fbs = state.clips.flatMap((c) => c.feedback ?? []);
  el.fbCount.textContent = fbs.length
    ? `판정 ${fbs.length}개 (맞음 ${fbs.filter((f) => f.kind === 'confirm').length} · 아님 ${fbs.filter((f) => f.kind === 'reject').length} · 놓침 ${fbs.filter((f) => f.kind === 'missed').length})`
    : '남긴 판정 없음';
  el.btnFbReport.disabled = fbs.length === 0;
  el.setDetect.checked = s.detectEnabled;
  guardSetting(el.setDetect, s.detectEnabled);
  el.setFps.value = String(s.detectFps);
  el.setMinScore.value = String(s.minPvpScore);
  el.setPython.value = s.pythonPath;
  el.setLog.checked = s.detectLog;
  el.setAutoGame.checked = s.autoGame;
  guardSetting(el.setAutoGame, s.autoGame);
  el.setGame.value = s.gameProcess;
  el.setLogin.checked = s.launchAtLogin;
  el.setTelemetry.checked = s.telemetry === 'on';
  el.setUpdateCheck.checked = s.checkUpdates;
  el.setBarColors.value = s.barColors;
  renderBarColors();
  renderBarHint();
  renderGpuBanner(state.gpuDegraded);
  maybeShowBorderAsk();
  maybeShowUncertainOff();
  el.setNotifyMatch.checked = s.notifyMatchEnd;
  $('telemetryRow').hidden = !state.telemetry.available;
  $('feedbackRow').hidden = !state.telemetry.feedback;
  el.setStopBuffer.checked = s.stopBufferOnGameExit;
  el.setDir.textContent = s.outputDir;
  el.setDir.title = s.outputDir;
  el.hotkeyLabel.textContent = s.hotkey;
  applyHotkeyText();
  el.hotkeyLabel.style.textDecoration = state.hotkeyRegistered ? '' : 'line-through';
  el.btnMark.title = state.hotkeyRegistered ? '지금 장면 저장 (전역 단축키)' : '전역 단축키 등록 실패';
}

const AUTO_LABEL: Record<AutoStatus['phase'], [string, '' | 'ok' | 'warn' | 'err']> = {
  off: ['게임 감시 꺼짐', ''],
  waiting: ['게임 기다리는 중', ''],
  connecting: ['녹화 준비 중…', 'warn'],
  detecting: ['게임 중', 'ok'],
  finishing: ['클립 정리 중…', 'warn'],
  error: ['자동 실행 오류', 'err'],
};

function renderAuto(s: AutoStatus): void {
  state.auto = s;
  renderMainStatus();
  renderDetector(state.detector);
}

/** 위쪽 상태 표시 하나: 게임 감시 상태 + 녹화(리플레이 버퍼) 여부. 따로 있던 "녹화 중/꺼짐" 표시는 개발판에서만 보인다 */
function renderMainStatus(): void {
  const s = state.auto;
  if (!s) return;
  const rec = !!state.recorder?.bufferActive;
  let text: string = AUTO_LABEL[s.phase][0];
  let cls: Parameters<typeof chip>[1] = AUTO_LABEL[s.phase][1];
  let title = s.message ?? '';
  if (s.phase === 'detecting') {
    text = `${s.inMatch ? '판 진행 중' : '게임 켜짐 (판 대기)'}${state.dev && s.game ? ` (${s.game.replace(/\.exe$/i, '')})` : ''}`;
    text += rec ? ' · 녹화 중' : ' · 녹화 꺼짐';
    cls = rec ? 'rec' : 'warn';
    if (!rec && !title) title = '녹화가 꺼져 있어 클립이 저장되지 않습니다';
  } else if (rec && (s.phase === 'off' || s.phase === 'waiting')) {
    text = '녹화 중';
    cls = 'rec';
    title = `최근 장면을 계속 기록하는 중입니다 (교전·${hotkeyName()} 때만 클립으로 저장)`;
  } else if (s.phase === 'waiting' && !title) title = '게임이 켜지면 자동으로 녹화를 시작합니다';
  chip(el.autoStatus, cls, text, title);
}

// ---------- events ----------
el.btnRecStart.addEventListener('click', () =>
  guard(async () => {
    if (state.recorder.connected) await api.disconnectRecorder();
    else {
      const s = await api.connectRecorder();
      if (s.error) toast({ level: 'error', message: s.error });
    }
  }),
);
el.btnBuffer.addEventListener('click', () => guard(() => (state.recorder.bufferActive ? api.stopBuffer() : api.startBuffer())));
el.btnMark.addEventListener('click', () => guard(() => api.mark()));
el.btnPrevEng.addEventListener('click', () => stepEng(-1));
el.btnNextEng.addEventListener('click', () => stepEng(1));
el.btnBack5.addEventListener('click', () => seekBy(-5));
el.btnFwd5.addEventListener('click', () => seekBy(5));
el.btnBackFrame.addEventListener('click', (e) => stepFrame(-1, e.shiftKey));
el.btnFwdFrame.addEventListener('click', (e) => stepFrame(1, e.shiftKey));
setFrameStep(frameStep);
el.setFrameStep.addEventListener('change', () => {
  setFrameStep(Number(el.setFrameStep.value));
  el.setFrameStep.value = String(frameStep);
});
// Shift 를 누르고 있는 동안 버튼 글자도 1F 로
const showSingleFrame = (on: boolean) => {
  el.btnBackFrame.textContent = `−${on ? 1 : frameStep}F`;
  el.btnFwdFrame.textContent = `+${on ? 1 : frameStep}F`;
};
document.addEventListener('keydown', (e) => e.key === 'Shift' && showSingleFrame(true));
document.addEventListener('keyup', (e) => e.key === 'Shift' && showSingleFrame(false));
window.addEventListener('blur', () => showSingleFrame(false));
watchFrames();
el.btnReveal.addEventListener('click', () => selectedId && void guard(() => api.revealClip(selectedId!)));
el.btnExport.addEventListener('click', () => {
  if (!selectedId || el.btnExport.classList.contains('busy')) return;
  const id = selectedId;
  el.btnExport.classList.add('busy');
  void guard(async () => {
    const out = await api.exportClip(id);
    if (out) toast({ level: 'info', message: `내보냄: ${out}` });
  }).finally(() => el.btnExport.classList.remove('busy'));
});
/** 클립 파일을 클립보드에 — 메신저·탐색기에 Ctrl+V 로 바로 붙일 수 있게 */
function copyClipFile(id: string): void {
  if (el.btnCopy.classList.contains('busy')) return;
  el.btnCopy.classList.add('busy');
  void guard(async () => {
    await api.copyClipFile(id);
    toast({ level: 'success', message: '클립 파일을 복사했습니다. Ctrl+V 로 붙여 넣으세요' });
  }).finally(() => el.btnCopy.classList.remove('busy'));
}
/** 메신저 용량 제한에 맞게 줄인 사본을 만들어 복사 (원본은 그대로). 줄이는 동안 진행률과 취소 단추를 보여 준다 */
let shrinking = false;
function copyClipSmall(id: string, mb: number): void {
  if (shrinking || el.btnCopy.classList.contains('busy')) return;
  shrinking = true;
  el.btnCopy.classList.add('busy');
  $('copyProgressText').textContent = `${mb}MB 이하로 줄이는 중…`;
  $('copyProgress').hidden = false;
  void guard(async () => {
    const r = await api.copyClipSmall(id, mb);
    if (!r) toast({ level: 'info', message: '줄여서 복사를 취소했습니다' });
    else if (!r.shrunk) toast({ level: 'success', message: `이미 ${mb}MB 보다 작아서 원본을 복사했습니다 (${sizeText(r.bytes)}). Ctrl+V 로 붙여 넣으세요` });
    else toast({ level: 'success', message: `${sizeText(r.bytes)} 로 줄여 복사했습니다. Ctrl+V 로 붙여 넣으세요` });
  }).finally(() => {
    shrinking = false;
    el.btnCopy.classList.remove('busy');
    $('copyProgress').hidden = true;
  });
}
api.onEditProgress((p) => {
  if (!shrinking) return;
  $('copyProgressText').textContent = `줄이는 중 ${Math.round(p.ratio * 100)}%${p.attempt > 1 ? ' (크기를 맞추려고 다시 만드는 중)' : ''}`;
});
$('copyCancel').addEventListener('click', () => void api.editCancel());
/** 메신저 용량 제한에 맞추는 크기 (편집의 크기 맞춤과 같은 값) */
const COPY_SIZES = [10, 25, 50];
el.btnCopy.addEventListener('click', (e) => {
  const c = selectedClip();
  if (!c || c.missing) return;
  if (shrinking) return;
  showCtxMenu(e, [
    { label: `원본 그대로 복사 (${sizeText(c.size)})  Ctrl+C`, run: () => copyClipFile(c.id) },
    ...COPY_SIZES.map((mb) => ({
      label: `${mb}MB 이하로 줄여서 복사`,
      disabled: c.size <= mb * 1_000_000,
      run: () => copyClipSmall(c.id, mb),
    })),
  ]);
});
/** 끌어서 창 밖(메신저·탐색기)에 놓으면 클립 파일이 간다. 기본 끌기(그림·글자)는 막고 파일 끌기로 바꾼다 */
function dragOut(node: HTMLElement, clip: () => ClipView | undefined): void {
  node.draggable = true;
  node.addEventListener('dragstart', (e) => {
    e.preventDefault();
    const c = clip();
    if (c && !c.missing) api.dragClip(c.id);
  });
}
dragOut(el.video, selectedClip);
el.btnKeep.addEventListener('click', () => {
  const c = selectedClip();
  if (c) void guard(() => api.setClipKept(c.id, !c.kept));
});
el.btnDelete.addEventListener('click', async () => {
  const c = selectedClip();
  if (!c) return;
  // 취소하면 아무것도 지우지 않는다. 원본 리플레이를 그대로 쓰는 클립(자르기 실패)은 파일을 건드리지 않고 목록에서만 뺀다
  const withFile = c.trimmed && !c.missing;
  const msg = withFile
    ? '이 클립을 삭제할까요?\n클립 파일은 휴지통으로 갑니다.'
    : c.missing
      ? '이 클립을 목록에서 뺄까요?\n(파일은 이미 없습니다)'
      : '이 클립을 목록에서 뺄까요?\n(파일은 그대로 남습니다)';
  if (!(await askConfirm(msg, { ok: withFile ? '삭제' : '목록에서 빼기', danger: true }))) return;
  unloadClip();
  void guard(() => api.deleteClip(c.id, withFile));
});

el.video.addEventListener('timeupdate', updatePlayhead);
el.tlUncertainChk.addEventListener('change', () => {
  showUncertain = el.tlUncertainChk.checked;
  localStorage.setItem('showUncertain', showUncertain ? '1' : '0');
  if (!showUncertain) pickSel = null;
  const m = currentMatch();
  const c = selectedClip();
  // 접을 때 보던 클립이 사냥/불확실이면 첫 PvP 교전으로
  if (m && c && !seeUncertain() && isUncertainClip(c)) {
    unloadClip();
    selectMatch(m.key);
  } else renderAll();
});
el.video.addEventListener('error', () => {
  if (selectedClip()) toast({ level: 'error', message: CANNOT_PLAY });
});
// 한 클립이 끝나면 같은 판의 다음 클립으로
el.video.addEventListener('ended', () => {
  const m = currentMatch();
  const c = selectedClip();
  if (!m || !c) return;
  const next = shownClips(m).filter((x) => x.startAt > c.startAt).sort((a, b) => a.startAt - b.startAt)[0];
  if (next) loadClip(next, 0);
});

el.navPlayer.addEventListener('click', () => setView('player'));
el.navDays.addEventListener('click', () => setView('days'));
el.navKept.addEventListener('click', () => setView('kept'));
el.dayLabel.addEventListener('click', () => setView('days'));

// ---------- 재생 버튼 · 시간 · 배속 ----------
const CANNOT_PLAY = '이 클립을 재생할 수 없습니다 (파일이 없거나 지원하지 않는 코덱)';
function togglePlay(): void {
  if (!selectedClip()) return;
  // 파일이 없거나 못 읽는 클립이면 play() 가 거절된다 — 오류로 새지 않게 받고, 왜 안 되는지 알려 준다
  if (el.video.paused)
    void el.video.play().catch(() => {
      if (el.video.error || !el.video.src) toast({ level: 'error', message: CANNOT_PLAY });
    });
  else el.video.pause();
}
el.vcPlay.addEventListener('click', togglePlay);
const syncPlayBtn = () => {
  setIcon(el.vcPlay, el.video.paused ? 'vcPlay' : 'vcPause');
  vcWake();
};
el.video.addEventListener('play', syncPlayBtn);
el.video.addEventListener('play', () => (watching = true));
el.video.addEventListener('pause', syncPlayBtn);
el.video.addEventListener('timeupdate', updateFbButtons);
el.video.addEventListener('seeked', updateFbButtons);

/** 배속은 정해진 단계만 (슬라이더 한 칸 = 한 단계). 마지막 값을 기억해 다음 클립에도 쓴다 */
const SPEEDS = [0.1, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3];
const nearestSpeedIdx = (v: number) =>
  SPEEDS.reduce((best, s, i) => (Math.abs(s - v) < Math.abs(SPEEDS[best] - v) ? i : best), SPEEDS.indexOf(1));
const fmtSpeed = (v: number) => `x${Number.isInteger(v) ? v.toFixed(1) : v}`; // x0.1 x0.25 x0.5 x0.75 x1.0 x1.25 x1.5 x2.0 x3.0
let speed = 1;
function setSpeed(v: number): void {
  speed = SPEEDS[nearestSpeedIdx(Number.isFinite(v) ? v : 1)];
  el.video.defaultPlaybackRate = speed;
  el.video.playbackRate = speed;
  el.speedRange.value = String(SPEEDS.indexOf(speed));
  el.speedValue.textContent = el.speedPopValue.textContent = fmtSpeed(speed);
  el.speedValue.classList.toggle('changed', speed !== 1);
  localStorage.setItem('playbackSpeed', String(speed));
}
el.speedRange.addEventListener('input', () => setSpeed(SPEEDS[Number(el.speedRange.value)]));
/** 한 단계 빠르게(+1)/느리게(-1) */
const stepSpeed = (dir: 1 | -1) => setSpeed(SPEEDS[Math.min(SPEEDS.length - 1, Math.max(0, SPEEDS.indexOf(speed) + dir))]);
el.speedRange.addEventListener('change', () => el.speedRange.blur()); // 단축키가 다시 영상에 가도록
// 배속: x1.0 버튼을 누르면 세로 슬라이더가 위로 열린다. 바깥을 누르거나 Esc 면 닫힘
function setSpeedPop(open: boolean): void {
  el.speedPop.hidden = !open;
  el.speedValue.classList.toggle('open', open);
}
el.speedValue.addEventListener('click', (e) => {
  e.stopPropagation();
  setSpeedPop(el.speedPop.hidden);
  el.speedValue.blur();
});
el.speedPop.addEventListener('click', (e) => e.stopPropagation());
el.speedReset.addEventListener('click', () => setSpeed(1));
// 슬라이더 위에서 휠로도 0.1씩
el.speedPop.addEventListener('wheel', (e) => {
  e.preventDefault();
  stepSpeed(e.deltaY < 0 ? 1 : -1);
}, { passive: false });
document.addEventListener('click', () => {
  if (!el.speedPop.hidden) setSpeedPop(false);
});
// 새 클립을 불러오면 브라우저가 배속을 기본값으로 되돌리므로 다시 맞춘다. 영상 자체 메뉴로 바꾼 것도 따라간다
el.video.addEventListener('loadedmetadata', () => (el.video.playbackRate = boosting ? boostRate() : speed));
el.video.addEventListener('ratechange', () => {
  if (boosting) return; // 꾹 눌러 잠깐 빠르게 한 것은 기억하지 않는다
  if (el.video.readyState > 0 && Math.abs(el.video.playbackRate - speed) > 0.001) setSpeed(el.video.playbackRate);
});
setSpeed(Number(localStorage.getItem('playbackSpeed')) || 1);

// ---------- 꾹 누르는 동안만 빠르게 (Space 나 영상을 길게 누름) ----------
/** 이보다 짧게 누르면 평소대로 재생/일시정지 */
const HOLD_MS = 300;
let boosting = false;
let boostWasPaused = false;
/** 2배속. 이미 2배속 이상으로 보고 있으면 3배속 */
const boostRate = () => (speed >= 2 ? 3 : 2);
function startBoost(): void {
  if (boosting || view !== 'player' || !selectedClip() || el.video.error) return;
  boosting = true;
  boostWasPaused = el.video.paused;
  el.video.playbackRate = boostRate();
  $('boostBadge').textContent = `${fmtSpeed(boostRate())} 빠르게 보는 중`;
  $('boostBadge').hidden = false;
  if (el.video.paused) void el.video.play().catch(() => endBoost());
}
function endBoost(): void {
  if (!boosting) return;
  boosting = false;
  $('boostBadge').hidden = true;
  el.video.playbackRate = speed;
  if (boostWasPaused) el.video.pause(); // 멈춰 둔 채로 눌렀으면 놓았을 때 다시 멈춤
}

// ---------- 영상 위 조작 (크롬 기본 컨트롤 대신) ----------
/** 재생 막대 위치(0~1) → 영상 시간 */
const vcDur = () => el.video.duration || selectedClip()?.duration || 0;
function renderVcMarks(): void {
  const c = selectedClip();
  el.vc.hidden = !c;
  el.vcEngs.replaceChildren();
  el.vcMarks.replaceChildren();
  if (!c) return;
  const d = vcDur();
  if (!d) return;
  for (const e of c.engagements ?? []) {
    const a = Math.max(0, (e.start - c.startAt) / 1000 / d);
    const b = Math.min(1, (e.end - c.startAt) / 1000 / d);
    if (b <= 0 || a >= 1) continue;
    const bar = h('div', e.score > 0 ? 'pvp' : undefined);
    bar.style.left = `${a * 100}%`;
    bar.style.width = `${(b - a) * 100}%`;
    el.vcEngs.appendChild(bar);
  }
  for (const e of c.engagements ?? []) {
    for (const [kind, list] of [['kill', e.killTimes], ['assist', e.assistTimes]] as const) {
      for (const at of list ?? []) {
        const off = (at - c.startAt) / 1000;
        if (off < 0 || off > d) continue;
        const dot = h('div', kind);
        dot.style.left = `${(off / d) * 100}%`;
        el.vcMarks.appendChild(dot);
      }
    }
  }
  // 노란 표시는 직접 찍은 마커(F9)만 — 자동 교전 마커는 위 교전 구간과 겹친다
  for (const k of c.markers) {
    if ((k.kind ?? 'manual') !== 'manual' || k.offset < 0 || k.offset > d) continue;
    const m = h('div');
    m.style.left = `${(k.offset / d) * 100}%`;
    el.vcMarks.appendChild(m);
  }
}
function updateVc(): void {
  const v = el.video;
  const d = vcDur();
  const p = d ? Math.min(1, v.currentTime / d) : 0;
  el.vcFill.style.width = el.vcThumb.style.left = `${p * 100}%`;
  el.vcTime.textContent = selectedClip() ? `${fmtSec(v.currentTime)} / ${fmtSec(d)}` : '';
  let buf = 0;
  for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= v.currentTime + 0.5) buf = Math.max(buf, v.buffered.end(i));
  el.vcBuffered.style.width = d ? `${Math.min(100, (buf / d) * 100)}%` : '0';
  const tag = currentEngTag();
  el.vcEngLabel.textContent = tag ? (tag.score > 0 ? '⚔ 교전 구간' : '사냥/불확실 구간') : '';
  el.vcEngLabel.style.color = tag && tag.score > 0 ? '' : 'var(--muted)';
}
for (const ev of ['timeupdate', 'loadedmetadata', 'progress', 'seeked', 'durationchange']) el.video.addEventListener(ev, updateVc);
el.video.addEventListener('loadedmetadata', renderVcMarks);

/** 재생 막대: 누르고 끌어서 이동, 올리면 시간·교전 표시 */
const seekRatio = (x: number) => {
  const r = el.vcSeek.getBoundingClientRect();
  return Math.min(1, Math.max(0, (x - r.left) / r.width));
};
let seekDrag = false;
el.vcSeek.addEventListener('pointerdown', (e) => {
  if (!selectedClip() || e.button !== 0) return;
  seekDrag = true;
  watching = true;
  el.vcSeek.classList.add('drag');
  el.vcSeek.setPointerCapture(e.pointerId);
  el.video.currentTime = seekRatio(e.clientX) * vcDur();
  updateVc();
});
el.vcSeek.addEventListener('pointermove', (e) => {
  const c = selectedClip();
  const d = vcDur();
  if (!c || !d) return;
  const p = seekRatio(e.clientX);
  if (seekDrag) {
    el.video.currentTime = Math.min(p * d, d - 0.001);
    updateVc();
  }
  const t = c.startAt + p * d * 1000;
  const eng = (c.engagements ?? []).find((g) => t >= g.start && t <= g.end);
  el.vcHover.innerHTML = '';
  el.vcHover.append(fmtSec(p * d));
  if (eng) el.vcHover.append(h('span', 'eng', eng.score > 0 ? '교전' : '사냥/불확실'));
  el.vcHover.hidden = false;
  const w = el.vcSeek.getBoundingClientRect().width;
  el.vcHover.style.left = `${Math.min(w - 40, Math.max(40, p * w))}px`;
});
const endSeekDrag = () => {
  seekDrag = false;
  el.vcSeek.classList.remove('drag');
};
el.vcSeek.addEventListener('pointerup', endSeekDrag);
el.vcSeek.addEventListener('pointercancel', endSeekDrag);
el.vcSeek.addEventListener('pointerleave', () => (el.vcHover.hidden = true));

// 영상을 누르면 재생/일시정지, 두 번 누르면 전체 화면
let clickTimer = 0;
let pressTimer = 0;
/** 길게 눌러 빠르게 본 뒤 손을 뗄 때 따라오는 click 은 재생/일시정지로 치지 않는다 */
let pressBoosted = false;
el.video.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !selectedClip()) return;
  pressBoosted = false;
  clearTimeout(pressTimer);
  pressTimer = window.setTimeout(() => {
    startBoost();
    pressBoosted = boosting;
  }, HOLD_MS);
});
const endPress = () => {
  clearTimeout(pressTimer);
  if (pressBoosted) endBoost();
};
el.video.addEventListener('pointerup', endPress);
el.video.addEventListener('pointercancel', endPress);
el.video.addEventListener('pointerleave', endPress);
el.video.addEventListener('click', () => {
  if (pressBoosted) {
    pressBoosted = false;
    return;
  }
  if (!selectedClip()) return;
  clearTimeout(clickTimer);
  clickTimer = window.setTimeout(() => togglePlay(), 200);
});
el.video.addEventListener('dblclick', () => {
  clearTimeout(clickTimer);
  toggleFullscreen();
});

/** 음량: 마지막 값을 기억한다 */
function syncVolume(): void {
  const v = el.video;
  setIcon(el.vcMute, v.muted || v.volume === 0 ? 'vcMuted' : 'vcVol');
  el.vcVolume.value = String(v.muted ? 0 : v.volume);
  localStorage.setItem('playbackVolume', String(v.volume));
  localStorage.setItem('playbackMuted', v.muted ? '1' : '');
}
el.vcMute.addEventListener('click', () => {
  if (el.video.volume === 0) el.video.volume = 1;
  el.video.muted = !el.video.muted;
});
el.vcVolume.addEventListener('input', () => {
  el.video.volume = Number(el.vcVolume.value);
  el.video.muted = el.video.volume === 0;
});
el.vcVolume.addEventListener('change', () => el.vcVolume.blur());
el.video.addEventListener('volumechange', syncVolume);
el.video.volume = Math.min(1, Math.max(0, Number(localStorage.getItem('playbackVolume') ?? 1)));
el.video.muted = localStorage.getItem('playbackMuted') === '1';
syncVolume();

/** 전체 화면은 영상 칸(조작 포함)을 통째로 */
function toggleFullscreen(): void {
  if (document.fullscreenElement) void document.exitFullscreen();
  else if (selectedClip()) void el.stage.requestFullscreen();
}
el.vcFull.addEventListener('click', toggleFullscreen);
document.addEventListener('fullscreenchange', () => setIcon(el.vcFull, document.fullscreenElement ? 'vcExitFull' : 'vcFull'));

/** 재생 중 마우스가 2.5초 가만히 있으면 조작·커서 숨김 */
let idleTimer = 0;
function vcWake(): void {
  el.stage.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = window.setTimeout(() => {
    if (!el.video.paused && !seekDrag && !el.vc.matches(':hover')) el.stage.classList.add('idle');
  }, 2500);
}
el.stage.addEventListener('pointermove', vcWake);
el.stage.addEventListener('pointerleave', () => {
  if (!el.video.paused) el.stage.classList.add('idle');
});

// 진행 중인 판은 타임라인 끝이 계속 늘어난다
setInterval(() => {
  if (currentMatch()?.live) renderTimeline();
}, 5000);
window.addEventListener('resize', () => renderTimeline());

// 설정 (톱니바퀴)
const micTest = new MicTest(
  {
    select: el.setMicDevice,
    level: $('micLevel'),
    levelText: $('micLevelText'),
    btnListen: $<HTMLButtonElement>('btnMicListen'),
    btnRecord: $<HTMLButtonElement>('btnMicRecord'),
    msg: $('micTestMsg'),
    mono: el.setMicMono,
    volume: el.setMicVol,
    gate: el.setMicGate,
    gateMark: $('micGateMark'),
  },
  () => api.listMics(),
);
const recordCheck = new RecordCheck(
  {
    btn: $<HTMLButtonElement>('btnRecCheck'),
    msg: $('recCheckMsg'),
    box: $('recCheckBox'),
    video: $<HTMLVideoElement>('recCheckVideo'),
    verdict: $('recCheckVerdict'),
  },
  () => api.recordCheck(),
  () => state.settings,
);
// 설정 창이 닫히면(닫기·바깥 클릭·저장) 마이크 테스트·점검 영상도 멈춘다
new MutationObserver(() => {
  if (!el.settingsModal.hidden) return;
  micTest.close();
  recordCheck.close();
}).observe(el.settingsModal, { attributes: true, attributeFilter: ['hidden'] });

/**
 * 끄면 앱이 하는 일이 없어지는 설정: 켜져 있으면 일반 사용자에게는 숨긴다(개발판의 개발용 구역에서만 보임).
 * 이미 꺼 둔 사람은 다시 켤 수 있게, 꺼져 있는 동안만 경고와 함께 보여 준다 (docs/decisions.md 2026-12-14)
 */
const guardHome = new Map<HTMLElement, Comment>();
function guardSetting(input: HTMLInputElement, on: boolean): void {
  const row = input.closest('label');
  if (!row) return;
  // 켜져 있으면 개발용 구역으로 옮기고, 꺼져 있으면 원래 자리로 되돌린다 (원래 자리는 주석 노드로 표시해 둔다)
  let home = guardHome.get(row);
  if (!home) {
    home = document.createComment('guard');
    row.before(home);
    guardHome.set(row, home);
  }
  if (on) $('guardedSlot').append(row);
  else home.after(row);
  const warn = row.querySelector<HTMLElement>('.off-warn');
  if (warn) warn.hidden = on;
}

// ---------- 설정 창: 왼쪽 목차 · 검색 ----------
// 목차에서 고른 구역 하나만 보여 준다. 검색 칸에 글자를 치면 모든 구역에서 맞는 항목만 남긴다 (항목 이름·보조 설명·툴팁까지 찾음).
const settingsNav = (() => {
  const body = $('settingsBody');
  const list = $('settingsNavList');
  const search = $('settingsSearch') as HTMLInputElement;
  const empty = $('settingsEmpty');
  const UNIT = 'label.field, label.check, .aud-row, .row';
  let active = 0;

  // 개발용 항목은 styles.css 와 같은 기준(body.dev)으로 가린다
  const dev = () => document.body.classList.contains('dev');
  const shown = (e: Element) => (dev() || !e.closest('.dev-only')) && !e.closest('[hidden]');
  const sections = () => [...body.querySelectorAll<HTMLElement>(':scope > section')].filter((s) => dev() || !s.classList.contains('dev-only'));
  const textOf = (e: Element) =>
    [e.textContent ?? '', e.getAttribute('title') ?? '', ...[...e.querySelectorAll('[title]')].map((t) => t.getAttribute('title') ?? '')].join(' ').toLowerCase();

  /** 구역 안을 위에서부터 훑어 맞는 항목만 남긴다. 설명 글·색 표 같은 딸린 요소는 바로 앞 항목을 따라간다. 맞은 항목 수를 돌려준다 */
  function filter(root: Element, words: string[]): number {
    let hits = 0;
    let last = false;
    for (const c of [...root.children] as HTMLElement[]) {
      if (c.tagName === 'H3' && !c.classList.contains('sub')) continue;
      if (c.tagName === 'H3') {
        last = false;
        c.classList.add('s-miss');
      } else if (c.matches(UNIT)) {
        const t = textOf(c);
        last = shown(c) && words.every((w) => t.includes(w));
        c.classList.toggle('s-miss', !last);
        if (last) hits++;
      } else if (c.querySelector(UNIT)) {
        const n = filter(c, words);
        c.classList.toggle('s-miss', n === 0);
        hits += n;
        last = false;
      } else c.classList.toggle('s-miss', !last);
    }
    return hits;
  }

  function apply(): void {
    const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const secs = sections();
    body.querySelectorAll('.s-miss').forEach((e) => e.classList.remove('s-miss'));
    body.classList.toggle('searching', words.length > 0);
    const counts: number[] = [];
    if (words.length) {
      for (const s of secs) {
        const n = filter(s, words);
        counts.push(n);
        s.classList.toggle('s-miss', n === 0);
      }
      body.querySelector('.credit')?.classList.add('s-miss');
    } else {
      active = Math.min(active, secs.length - 1);
      secs.forEach((s, i) => s.classList.toggle('s-miss', i !== active));
    }
    empty.hidden = !words.length || counts.some((n) => n > 0);

    list.textContent = '';
    secs.forEach((s, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `snav-item${!words.length && i === active ? ' active' : ''}`;
      b.textContent = s.querySelector('h3')?.textContent ?? '';
      if (words.length && counts[i]) {
        const c = document.createElement('span');
        c.className = 'cnt';
        c.textContent = String(counts[i]);
        b.append(c);
      }
      b.addEventListener('click', () => go(i));
      list.append(b);
      for (const sub of s.querySelectorAll<HTMLElement>('h3.sub')) {
        const sb = document.createElement('button');
        sb.type = 'button';
        sb.className = 'snav-item sub';
        sb.textContent = sub.textContent ?? '';
        sb.addEventListener('click', () => go(i, sub));
        list.append(sb);
      }
    });
  }

  /** 그 구역을 연다 (검색 중이었으면 검색을 지운다). target 이 있으면 그 자리로 스크롤 */
  function go(index: number, target?: HTMLElement): void {
    search.value = '';
    active = index;
    apply();
    if (target) target.scrollIntoView({ block: 'start' });
    else body.scrollTop = 0;
  }

  search.addEventListener('input', () => {
    apply();
    body.scrollTop = 0;
  });
  // Esc: 검색 중이면 검색만 지운다 (창은 그대로)
  search.addEventListener('keydown', (e) => {
    if (e.code !== 'Escape' || !search.value) return;
    e.stopPropagation();
    search.value = '';
    apply();
  });

  return {
    /** 설정 창을 열 때: 검색을 지우고 목차를 다시 그린다 */
    open(): void {
      search.value = '';
      apply();
    },
    /** 그 설정 항목이 든 구역을 열고 항목이 보이게 한다 */
    reveal(target: HTMLElement): void {
      const i = sections().findIndex((s) => s.contains(target));
      go(Math.max(0, i), target);
      target.scrollIntoView({ block: 'center' });
    },
  };
})();

/** 설정 창을 연다. target 이 있으면 그 항목이 든 구역을 열어 보여 준다 */
function openSettings(target?: HTMLElement): void {
  renderSettings();
  settingsNav.open();
  el.settingsModal.hidden = false;
  void micTest.load(state.settings.micDevice);
  micTest.renderGateMark();
  if (target) {
    settingsNav.reveal(target);
    target.focus();
  }
}
$('btnSettings').addEventListener('click', () => openSettings());
$('storageMeter').addEventListener('click', () => openSettings(el.setLimitGB));
$('settingsClose').addEventListener('click', () => (el.settingsModal.hidden = true));
el.settingsModal.addEventListener('click', (e) => {
  if (e.target === el.settingsModal) el.settingsModal.hidden = true;
});

el.btnDir.addEventListener('click', () =>
  guard(async () => {
    const dir = await api.chooseOutputDir();
    if (dir) {
      // 폴더 칸만 바꾼다 — 폼 전체를 다시 채우면 저장 전에 고치던 다른 항목이 사라진다
      state.settings.outputDir = dir;
      el.setDir.textContent = dir;
      el.setDir.title = dir;
    }
  }),
);

/** 저장공간 칸의 값을 메인이 저장할 값으로 (0 이상 정수) */
const storageNum = (inp: HTMLInputElement) => Math.max(0, Math.round(Number(inp.value) || 0));
/** 용량 한도·보관 일수를 바꿔 저장하면 메인이 바로 정리(영구 삭제)한다 — 저장 전에 묻는다. 계속하면 true */
function confirmStorageCleanup(): Promise<boolean> {
  const s = state.settings;
  const limit = storageNum(el.setLimitGB);
  const days = storageNum(el.setClipDays);
  const what = [
    limit > 0 && limit !== s.storageLimitGB ? `용량 한도 ${limit}GB 를 넘는 클립` : '',
    days > 0 && days !== s.clipKeepDays ? `${days}일 지난 클립` : '',
  ].filter(Boolean);
  if (!what.length) return Promise.resolve(true);
  return askConfirm(
    `저장하고 지금 바로 정리할까요?\n${what.join(', ')}을 영구 삭제합니다.\n휴지통에 남지 않아 되돌릴 수 없습니다.\n★ 보관 · 판정 남긴 클립 · 최근 24시간 클립은 남깁니다.`,
    { ok: '저장하고 정리', danger: true },
  );
}

/**
 * 사냥/불확실 "저장하기"를 끄면 이미 있는 사냥/불확실 클립은 목록에 안 보이고 용량만 차지한다 — 같이 지울지 묻는다.
 * 지우기로 한 클립을 돌려준다 (안 지우면 빈 배열. 설정 저장은 어느 쪽이든 계속한다). ★ 보관·판정 남긴 클립은 뺀다
 */
async function askUncertainDelete(): Promise<ClipView[]> {
  if (!state.settings.saveUncertain || el.setSaveUncertain.checked) return [];
  const list = state.clips.filter((c) => isUncertainClip(c) && !isProtectedClip(c));
  if (!list.length) return [];
  const bytes = list.reduce((a, c) => a + c.size, 0);
  const ok = await askConfirm(
    `이미 저장된 사냥/불확실 클립 ${list.length}개(${sizeText(bytes)})도 지울까요?\n저장하기를 끄면 이 클립들은 목록에 보이지 않고 용량만 차지합니다.\n영구 삭제하면 휴지통에 남지 않아 되돌릴 수 없습니다.\n★ 보관 · 판정 남긴 클립은 남깁니다.\n취소를 누르면 클립은 그대로 두고 설정만 저장합니다.`,
    { ok: '영구 삭제', danger: true },
  );
  return ok ? list : [];
}

el.btnSaveSettings.addEventListener('click', () =>
  guard(async () => {
    if (!(await confirmStorageCleanup())) return;
    const uncertainGone = await askUncertainDelete();
    state = await api.updateSettings({
      captureMode: el.setCapture.value as CaptureMode,
      autoSkipWindow: el.setSkipWindow.checked,
      recorderAdmin: el.setRecAdmin.checked,
      videoBitrateKbps: Number(el.setBitrate.value),
      recordMic: el.setRecMic.checked,
      recordGame: el.setRecGame.checked,
      recordOther: el.setRecOther.checked,
      micMono: el.setMicMono.checked,
      micDevice: micTest.value(),
      gameVolume: Number(el.setGameVol.value),
      otherVolume: Number(el.setOtherVol.value),
      micVolume: Number(el.setMicVol.value),
      micGateDb: Number(el.setMicGate.value),
      preSeconds: Number(el.setPre.value),
      postSeconds: Number(el.setPost.value),
      manualPreSeconds: Number(el.setManualPre.value),
      manualPostSeconds: Number(el.setManualPost.value),
      recordResolution: el.setRecRes.value as Settings['recordResolution'],
      recordFps: Number(el.setRecFps.value) === 30 ? 30 : 60,
      recordQuality: el.setRecQuality.value as Settings['recordQuality'],
      maxClipSeconds: Number(el.setMax.value),
      hotkey: el.setHotkey.value.trim() || 'F9',
      autoStartBuffer: el.setAuto.checked,
      saveUncertain: el.setSaveUncertain.checked,
      saveSpectate: el.setSaveSpectate.checked,
      savePractice: el.setSavePractice.checked,
      uncertainKeepCount: Number(el.setKeepCount.value),
      uncertainKeepDays: Number(el.setKeepDays.value),
      storageLimitGB: Number(el.setLimitGB.value),
      clipKeepDays: Number(el.setClipDays.value),
      lowSpaceWarnGB: Number(el.setWarnGB.value),
      detectEnabled: el.setDetect.checked,
      autoGame: el.setAutoGame.checked,
      launchAtLogin: el.setLogin.checked,
      checkUpdates: el.setUpdateCheck.checked,
      barColors: el.setBarColors.value as BarColorPreset,
      ...(el.setBarColors.value === 'custom' ? { barCustomColors: readBarCustom() } : {}),
      notifyMatchEnd: el.setNotifyMatch.checked,
      // 아직 안 물어본 상태(unset)는 체크를 안 했다고 '안 보냄'으로 정하지 않는다 (첫 실행 창에서 물어봄)
      ...(state.telemetry.available ? { telemetry: el.setTelemetry.checked ? 'on' : state.settings.telemetry === 'unset' ? 'unset' : 'off' } : {}),
      // 개발용 항목은 개발 버전에서만 바꾼다
      ...(state.dev
        ? {
            keepSourceReplay: el.setKeepSource.checked,
            minPvpScore: Number(el.setMinScore.value),
            gameProcess: el.setGame.value.trim(),
            stopBufferOnGameExit: el.setStopBuffer.checked,
          }
        : {}),
      ...(state.dev ? { detectFps: Number(el.setFps.value), pythonPath: el.setPython.value.trim(), detectLog: el.setLog.checked } : {}),
    });
    renderSettings();
    if (uncertainGone.length) {
      if (uncertainGone.some((c) => c.id === selectedId)) unloadClip();
      const r = await api.deleteClipsPermanently(uncertainGone.map((c) => c.id));
      toast({ level: 'success', message: `설정을 저장하고 사냥/불확실 클립 ${r.removed}개를 영구 삭제했습니다 (${sizeText(r.freedBytes)} 확보)` });
    } else if (state.hotkeyRegistered) toast({ level: 'success', message: '설정을 저장했습니다' });
  }),
);

// ---------- 교전 감지 ----------
const SIGNAL_LABELS: Record<string, string> = {
  kill_delta: '킬',
  assist_delta: '어시',
  death: '사망',
  teammate_death: '팀원 사망',
  team_kill_delta: '팀 킬',
  teammate_in_combat: '팀원 전투',
  team_fight: '팀원 교전',
  enemy_visible: '적 보임',
  teammate_only: '나 없이 팀원 교전',
  teammate_death_far: '팀원 사망(화면 밖)',
  spectate: '관전',
  enemy_rings: '적 표시',
  ultimate_used: '궁극기',
};

function signalText(signals: string[]): string {
  return signals.length ? signals.map((s) => SIGNAL_LABELS[s] ?? s).join('·') : '증거 없음';
}

function engagementFor(clip: ClipView, at: number): EngagementTag | undefined {
  return clip.engagements?.find((e) => e.start === at);
}

function renderDetector(s: DetectorStatus): void {
  state.detector = s;
  const details = [
    s.frameSize ? `프레임 ${s.frameSize}` : '',
    s.profile ? `프로필 ${s.profile}` : '',
    `K/A 판독 ${s.countersAvailable ? '숫자 본보기' : 'K/A 칸 모양 변화'}`,
    `배지 판정: ${s.badgeMode === 'calibrated' ? '녹화본으로 보정한 칼 기준' : '기본 칼(X) 모양'}`,
    s.logDir ? `감지 기록 중: ${s.logDir}` : '',
    s.error ?? '',
  ].filter(Boolean);
  const title = details.join('\n');
  if (!state.settings.detectEnabled) chip(el.detStatus, '', '감지 꺼짐', title);
  else if (!s.running && state.settings.autoGame && state.auto?.phase !== 'detecting') chip(el.detStatus, '', '감지 대기', `게임이 켜지면 감지를 시작합니다\n${title}`);
  else if (!s.running) chip(el.detStatus, s.error ? 'err' : 'warn', s.error ? '감지 오류' : '감지 시작 중', title);
  else if (!s.feeding) chip(el.detStatus, '', '감지 대기', `리플레이 버퍼가 꺼져 있습니다\n${title}`);
  else if (s.idle) chip(el.detStatus, '', '게임 창 내려감', `게임 창이 최소화돼 화면 감지를 쉬는 중입니다. 판 끝은 게임 로그(로비 복귀)로 알아챕니다\n${title}`);
  else {
    const c = s.last?.combat;
    const what = c === true ? '교전 중' : c === false ? '감지 중' : 'HUD 없음';
    chip(el.detStatus, c ? 'err' : 'ok', state.dev ? `${what} · ${s.fps}fps` : what, title);
  }
}

// ---------- K/A 숫자 본보기 ----------
const digit = {
  modal: $('digitModal'),
  info: $('digitInfo'),
  grid: $('digitGrid'),
};
let digitLabels: Record<number, number | null> = {};

function renderDigits(col: DigitCollection): void {
  digitLabels = Object.fromEntries(col.clusters.map((c) => [c.id, c.label]));
  const have = col.templates.digits;
  digit.info.textContent = `묶음 ${col.clusters.length}개 · 본보기: ${have.length ? have.join(',') : '없음'}${
    col.templates.complete ? ' (완성)' : ''
  }`;
  if (!col.clusters.length) {
    digit.grid.replaceChildren(h('div', 'empty-note', '아직 모인 조각이 없습니다. 감지를 켜고 매치를 진행하세요.'));
    return;
  }
  digit.grid.replaceChildren(
    ...col.clusters.map((c) => {
      const card = h('div', `digit-card${c.label === -1 ? ' ignored' : c.label !== null ? ' labeled' : ''}`);
      const img = h('img');
      img.src = c.preview;
      const row = h('div', 'row');
      const sel = h('select');
      const opts: [string, string][] = [['', '미지정'], ...Array.from({ length: 10 }, (_, d) => [String(d), String(d)] as [string, string]), ['-1', '무시']];
      for (const [v, t] of opts) {
        const o = h('option', undefined, t);
        o.value = v;
        o.selected = (c.label === null ? '' : String(c.label)) === v;
        sel.appendChild(o);
      }
      sel.addEventListener('change', () => {
        digitLabels[c.id] = sel.value === '' ? null : Number(sel.value);
        card.className = `digit-card${digitLabels[c.id] === -1 ? ' ignored' : digitLabels[c.id] !== null ? ' labeled' : ''}`;
      });
      row.append(h('span', 'muted', `${c.count}회`), sel);
      card.append(img, row);
      return card;
    }),
  );
}

$('btnDigits').addEventListener('click', () => {
  digit.modal.hidden = false;
  void guard(async () => renderDigits(await api.digitCollection()));
});
$('digitClose').addEventListener('click', () => (digit.modal.hidden = true));
$('digitRefresh').addEventListener('click', () => guard(async () => renderDigits(await api.digitCollection())));
$('digitBuild').addEventListener('click', () =>
  guard(async () => {
    const r = await api.buildDigitTemplates(digitLabels);
    toast(
      r.complete
        ? { level: 'success', message: `본보기 완성 (0~9) — K/A 판독이 켜졌습니다` }
        : { level: 'info', message: `본보기 저장: ${r.digits.join(',') || '없음'} · 아직 없는 숫자: ${r.missing.join(',')}` },
    );
    renderDigits(await api.digitCollection());
  }),
);
$('digitReset').addEventListener('click', async () => {
  if (!(await askConfirm('모은 숫자 조각과 묶음 라벨을 모두 지울까요?\n만들어 둔 본보기 파일은 남습니다.', { ok: '지우기', danger: true }))) return;
  void guard(async () => renderDigits(await api.resetDigitCollection()));
});

// ---------- ROI 확인 ----------
const roi = {
  modal: $('roiModal'),
  info: $('roiInfo'),
  all: $<HTMLInputElement>('roiAll'),
  canvas: $<HTMLCanvasElement>('roiCanvas'),
  empty: $('roiEmpty'),
  save: $<HTMLButtonElement>('roiSave'),
};
let roiFrame: { img: HTMLImageElement; label: string; set: RoiSet } | null = null;

const ROI_COLORS: Record<string, string> = {
  badge: '#ff3b30',
  face: '#ffcc00',
  k_value: '#34c759',
  a_value: '#30d5c8',
  tk_value: '#a3e635',
  team_ring1: '#ff2d92',
  team_ring2: '#ff2d92',
  team_bar1: '#0a84ff',
  team_bar2: '#0a84ff',
  clock: '#bf5af2',
};

async function loadRoiFrame(f: FrameImage): Promise<void> {
  const img = new Image();
  img.src = f.dataUrl;
  await img.decode();
  const set = await api.getRois(img.naturalWidth, img.naturalHeight);
  roiFrame = { img, label: f.label, set };
  drawRoi();
}

/** 전체 프레임 + ROI 박스, 아래에 감지용 ROI 확대 조각을 붙인 캔버스 */
function drawRoi(): void {
  roi.empty.style.display = roiFrame ? 'none' : '';
  roi.save.disabled = !roiFrame;
  if (!roiFrame) return;
  const { img, set, label } = roiFrame;
  const W = img.naturalWidth;
  const H = img.naturalHeight;
  roi.info.textContent = `${label} · ${W}x${H} · 프로필 ${set.profile}${set.measured ? '' : ' (추정)'}`;

  // 확대 조각 배치 계산
  const unit = W / 1920;
  const targetH = Math.round(150 * unit);
  const gap = Math.round(16 * unit);
  const labelH = Math.round(26 * unit);
  const font = `${Math.round(16 * unit)}px Segoe UI, Malgun Gothic, sans-serif`;
  const measure = roi.canvas.getContext('2d')!;
  measure.font = font;
  const caption = (name: string, box: number[]) => `${name} [${box.join(', ')}]`;
  const tiles: { name: string; box: number[]; w: number; h: number; x: number; y: number }[] = [];
  let x = gap;
  let y = gap;
  let rowH = 0;
  for (const name of set.detect) {
    const box = set.rois[name];
    if (!box) continue;
    const bw = box[2] - box[0];
    const bh = box[3] - box[1];
    const s = Math.min(targetH / bh, (W - gap * 2) / bw, 8);
    const w = Math.round(bw * s);
    const h = Math.round(bh * s);
    const cellW = Math.max(w, measure.measureText(caption(name, box)).width);
    if (x + cellW > W - gap) {
      x = gap;
      y += rowH + labelH + gap;
      rowH = 0;
    }
    tiles.push({ name, box, w, h, x, y: y + labelH });
    x += cellW + gap;
    rowH = Math.max(rowH, h);
  }
  const stripH = tiles.length ? y + rowH + labelH + gap : 0;

  const c = roi.canvas;
  c.width = W;
  c.height = H + stripH;
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = '#111';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0);

  ctx.font = font;
  ctx.textBaseline = 'bottom';

  const drawBox = (name: string, b: number[], color: string, lw: number) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    ctx.strokeRect(b[0] + lw / 2, b[1] + lw / 2, b[2] - b[0] - lw, b[3] - b[1] - lw);
    const tw = ctx.measureText(name).width;
    const ty = b[1] > 20 * unit ? b[1] : b[3] + 20 * unit;
    ctx.fillStyle = 'rgba(0,0,0,.65)';
    ctx.fillRect(b[0], ty - 19 * unit, tw + 8 * unit, 19 * unit);
    ctx.fillStyle = color;
    ctx.fillText(name, b[0] + 4 * unit, ty - 2 * unit);
  };

  if (roi.all.checked) {
    for (const [name, b] of Object.entries(set.rois)) {
      if (!set.detect.includes(name)) drawBox(name, b, 'rgba(200,200,200,.8)', Math.max(1, unit));
    }
  }
  for (const name of set.detect) {
    const b = set.rois[name];
    if (b) drawBox(name, b, ROI_COLORS[name] ?? '#fff', Math.max(2, 2 * unit));
  }

  // 확대 조각
  for (const t of tiles) {
    const [x0, y0, x1, y1] = t.box;
    ctx.drawImage(img, x0, y0, x1 - x0, y1 - y0, t.x, H + t.y, t.w, t.h);
    ctx.strokeStyle = ROI_COLORS[t.name] ?? '#fff';
    ctx.lineWidth = Math.max(2, 2 * unit);
    ctx.strokeRect(t.x, H + t.y, t.w, t.h);
    ctx.fillStyle = ROI_COLORS[t.name] ?? '#fff';
    ctx.fillText(caption(t.name, t.box), t.x, H + t.y - 4 * unit);
  }
}

$('btnRoi').addEventListener('click', () => {
  roi.modal.hidden = false;
  drawRoi();
});
$('roiClose').addEventListener('click', () => {
  roi.modal.hidden = true;
});
roi.all.addEventListener('change', drawRoi);
$('roiCapture').addEventListener('click', () => guard(async () => loadRoiFrame(await api.captureFrame())));
$('roiFile').addEventListener('click', () =>
  guard(async () => {
    const f = await api.openImageFile();
    if (f) await loadRoiFrame(f);
  }),
);
roi.save.addEventListener('click', () =>
  guard(async () => {
    if (!roiFrame) return;
    const raw = document.createElement('canvas');
    raw.width = roiFrame.img.naturalWidth;
    raw.height = roiFrame.img.naturalHeight;
    raw.getContext('2d')!.drawImage(roiFrame.img, 0, 0);
    const p = await api.saveRoiCheck(roi.canvas.toDataURL('image/png'), raw.toDataURL('image/png'));
    toast({ level: 'success', message: `저장됨: ${p}` });
  }),
);

// ---------- 교전 배지 보정 (녹화본) ----------
const cal = {
  modal: $('calibModal'),
  name: $('calibName'),
  current: $('calibCurrent'),
  open: $<HTMLButtonElement>('calibOpen'),
  analyze: $<HTMLButtonElement>('calibAnalyze'),
  cancel: $<HTMLButtonElement>('calibCancel'),
  apply: $<HTMLButtonElement>('calibApply'),
  reset: $<HTMLButtonElement>('calibReset'),
  video: $<HTMLVideoElement>('calibVideo'),
  empty: $('calibEmpty'),
  graph: $<HTMLCanvasElement>('calibGraph'),
  marks: $('calibMarks'),
  result: $('calibResult'),
};
const calState: {
  video: CalibVideo | null;
  marks: number[];
  result: CalibResult | null;
  /** 분석에 쓴 표시 (지금 표시와 다르면 '다시 분석' 안내) */
  analyzedMarks: string;
  busy: boolean;
  progress: CalibProgress | null;
} = { video: null, marks: [], result: null, analyzedMarks: '', busy: false, progress: null };
const calHint = cal.result.innerHTML;

const fmtSecFine = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;

function renderCalibStatus(s: BadgeCalibStatus): void {
  if (s.mode === 'calibrated') {
    cal.current.className = 'pill ok';
    cal.current.textContent = `현재: 보정됨 (${s.video ?? '녹화본'}${s.marks !== undefined ? ` · 표시 ${s.matched}/${s.marks}` : ''})`;
    cal.current.title = s.createdAt ? `보정 시각 ${new Date(s.createdAt * 1000).toLocaleString()}` : '';
  } else {
    cal.current.className = 'pill';
    cal.current.textContent = '현재: 기본 칼(X) 모양';
    cal.current.title = '아직 녹화본으로 보정하지 않았습니다';
  }
  cal.reset.disabled = s.mode !== 'calibrated';
}

function calButtons(): void {
  const v = calState.video;
  cal.open.disabled = calState.busy;
  cal.analyze.disabled = !v || calState.busy;
  cal.analyze.textContent = calState.result && calState.analyzedMarks !== JSON.stringify(calState.marks) ? '다시 분석 (표시 바뀜)' : v?.scanned || calState.result ? '분석' : '분석 (2fps 스캔)';
  cal.apply.disabled = !v || calState.busy || !calState.result || calState.result.verdict.level === 'bad';
  cal.cancel.hidden = !calState.busy;
}

function setMarks(marks: number[]): void {
  calState.marks = [...new Set(marks.map((m) => Math.round(m * 10) / 10))].sort((a, b) => a - b);
  renderMarks();
  drawCalibGraph();
  calButtons();
  if (calState.video) void api.calibSaveMarks(calState.video.path, calState.marks).catch(() => undefined);
}

function renderMarks(): void {
  const evals = new Map((calState.result?.marks ?? []).map((m) => [m.t, m]));
  if (!calState.marks.length) {
    cal.marks.replaceChildren(h('span', 'muted', calState.video ? '아직 표시가 없습니다 — 교전이 끝나는 순간 M' : ''));
    return;
  }
  cal.marks.replaceChildren(
    ...calState.marks.map((m) => {
      const ev = evals.get(m);
      const chip = h('span', `mchip${ev ? (ev.matched ? ' ok' : ' miss') : ''}`, fmtSecFine(m));
      chip.title = ev
        ? ev.matched
          ? `칼 구간 ${fmtSecFine(ev.start!)}~${fmtSecFine(ev.end!)} (표시와 ${ev.delta! >= 0 ? '+' : ''}${ev.delta!.toFixed(1)}초)`
          : '근처에 칼 구간이 없습니다'
        : '클릭: 5초 전으로 이동';
      chip.addEventListener('click', () => seekCalib(m - 5));
      const x = h('button', undefined, '×');
      x.title = '표시 지우기';
      x.addEventListener('click', (e) => {
        e.stopPropagation();
        setMarks(calState.marks.filter((v) => v !== m));
      });
      chip.appendChild(x);
      return chip;
    }),
  );
}

function seekCalib(t: number): void {
  const v = cal.video;
  if (!calState.video) return;
  v.currentTime = Math.max(0, Math.min(t, (v.duration || t) - 0.05));
}

function calDuration(): number {
  return cal.video.duration || calState.result?.duration || 0;
}

function drawCalibGraph(): void {
  const c = cal.graph;
  const dpr = window.devicePixelRatio || 1;
  const W = Math.max(1, Math.round(c.clientWidth * dpr));
  const H = Math.max(1, Math.round(c.clientHeight * dpr));
  if (c.width !== W || c.height !== H) {
    c.width = W;
    c.height = H;
  }
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, W, H);
  const dur = calDuration();
  if (!dur) return;
  const x = (t: number) => (t / dur) * W;
  const r = calState.result;
  const top = 6 * dpr;
  const bandH = 8 * dpr;
  const plotH = H - top - bandH - 6 * dpr;
  if (r) {
    const s = r.series;
    const maxY = Math.max(0.5, ...s.learned, ...s.prior) * 1.05;
    const y = (v: number) => top + plotH - (Math.max(0, v) / maxY) * plotH;
    const step = s.t.length > 1 ? s.t[1] - s.t[0] : 0.5;
    // 배지 안 보임
    ctx.fillStyle = 'rgba(120, 70, 120, .28)';
    s.present.forEach((p, i) => {
      if (!p) ctx.fillRect(x(s.t[i]), top, Math.max(1, x(step)), plotH);
    });
    const line = (vals: number[], color: string, w: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = w * dpr;
      ctx.beginPath();
      vals.forEach((v, i) => (i ? ctx.lineTo(x(s.t[i]), y(v)) : ctx.moveTo(x(s.t[i]), y(v))));
      ctx.stroke();
    };
    line(s.prior, 'rgba(139,146,160,.7)', 1);
    line(s.learned, '#3ecf8e', 1.5);
    ctx.setLineDash([4 * dpr, 4 * dpr]);
    ctx.strokeStyle = '#ffc83d';
    ctx.lineWidth = 1 * dpr;
    ctx.beginPath();
    ctx.moveTo(0, y(r.threshold));
    ctx.lineTo(W, y(r.threshold));
    ctx.stroke();
    ctx.setLineDash([]);
    // 아래 띠: 표시와 맞은 칼 구간(초록), 표시 없는 칼 구간(주황)
    const by = H - bandH - 2 * dpr;
    for (const m of r.marks) {
      if (m.start === null || m.end === null) continue;
      ctx.fillStyle = m.matched ? '#3ecf8e' : '#f0a63a';
      ctx.fillRect(x(m.start), by, Math.max(2, x(m.end + step) - x(m.start)), bandH);
    }
    ctx.fillStyle = '#f0a63a';
    for (const u of r.unmarked) ctx.fillRect(x(u.start), by, Math.max(2, x(u.end + step) - x(u.start)), bandH);
  }
  // M 표시
  ctx.fillStyle = '#ff5a4e';
  for (const m of calState.marks) ctx.fillRect(x(m) - 1 * dpr, 0, 2 * dpr, H);
  // 재생 위치
  ctx.fillStyle = '#fff';
  ctx.fillRect(x(cal.video.currentTime) - 0.5 * dpr, 0, 1 * dpr, H);
  // 진행 중인 스캔
  const p = calState.progress;
  if (calState.busy && p?.phase === 'scan' && p.duration) {
    ctx.fillStyle = 'rgba(76,141,255,.18)';
    ctx.fillRect(0, 0, x(p.t ?? 0), H);
  }
}

function renderCalibResult(): void {
  const r = calState.result;
  const p = calState.progress;
  if (calState.busy) {
    const pct = p?.phase === 'scan' && p.duration ? Math.min(100, ((p.t ?? 0) / p.duration) * 100) : p?.phase === 'analyze' ? 100 : 0;
    const msg =
      p?.phase === 'analyze'
        ? '표시 시점과 맞춰 칼 기준을 계산하는 중…'
        : `녹화본 스캔 중 (2fps) — ${fmtSec(p?.t ?? 0)}${p?.duration ? ` / ${fmtSec(p.duration)}` : ''} · ${p?.frames ?? 0}프레임`;
    const bar = h('div', 'progress');
    const fill = h('i');
    fill.style.width = `${pct}%`;
    bar.appendChild(fill);
    cal.result.replaceChildren(h('div', 'hint', msg), bar);
    return;
  }
  if (!r) {
    cal.result.innerHTML = calHint;
    return;
  }
  const pctTxt = (v: number | null) => (v === null ? '-' : `${Math.round(v * 100)}%`);
  const verdict = h('div', `verdict ${r.verdict.level}`, r.verdict.text);
  const kv = h('dl', 'kv');
  const add = (k: string, v: string) => kv.append(h('dt', undefined, k), h('dd', undefined, v));
  add('녹화 길이', `${fmtSec(r.duration)} · ${r.frames}프레임 (배지 보임 ${pctTxt(r.presentRatio)})`);
  add('칼 점수', `있음 평균 ${r.stats.posMean.toFixed(2)} / 없음 평균 ${r.stats.negMean.toFixed(2)}`);
  add('문턱', `${r.threshold.toFixed(2)} (기본 ${r.defaultThreshold.toFixed(2)})`);
  add('구분 정확도', `${(r.stats.balancedAccuracy * 100).toFixed(1)}% · 표본 ${r.stats.nPos}/${r.stats.nNeg}`);
  add('표시 일치', `${r.matched}/${r.marks.length}`);
  add('원본 색 규칙', `칼 있을 때 교전 판정 ${pctTxt(r.colorRule.onSwords)} · 없을 때 ${pctTxt(r.colorRule.onNormal)}`);
  const stale = calState.analyzedMarks !== JSON.stringify(calState.marks) ? h('div', 'verdict warn', '분석 뒤에 표시가 바뀌었습니다. "다시 분석"을 누르세요.') : null;

  const markCards = r.marks.map((m) => {
    const card = h('div', `rcard ${m.matched ? 'ok' : 'miss'}`);
    const head = m.matched
      ? `표시 ${fmtSecFine(m.t)} · 칼 구간 ${fmtSecFine(m.start!)}~${fmtSecFine(m.end!)} (${m.delta! >= 0 ? '+' : ''}${m.delta!.toFixed(1)}초)`
      : `표시 ${fmtSecFine(m.t)} · 근처에 칼 구간 없음${m.source === 'window' ? ' (표시 직전 8초로 학습)' : ''}`;
    const imgs = h('div', 'imgs');
    for (const [src, cap] of [
      [m.before, `3초 전 · ${m.beforeScore.toFixed(2)}`],
      [m.after, `6초 후 · ${m.afterScore.toFixed(2)}`],
    ] as const) {
      const f = h('figure');
      const img = h('img');
      img.src = src;
      f.append(img, h('figcaption', undefined, cap));
      imgs.appendChild(f);
    }
    card.append(h('div', undefined, head), imgs);
    card.addEventListener('click', () => seekCalib((m.start ?? m.t - 8) - 2));
    return card;
  });
  const unmarked = r.unmarked.map((u) => {
    const card = h('div', 'rcard');
    const row = h('div', 'imgs');
    if (u.image) {
      const img = h('img');
      img.src = u.image;
      row.appendChild(img);
    }
    row.appendChild(h('div', undefined, `${fmtSecFine(u.start)}~${fmtSecFine(u.end)} · 최고 ${u.peak.toFixed(2)}`));
    card.appendChild(row);
    card.title = '클릭해서 확인: 진짜 교전이면 끝나는 곳에서 M, 아니면 그대로 두세요';
    card.addEventListener('click', () => seekCalib(u.start - 2));
    return card;
  });
  cal.result.replaceChildren(
    ...(stale ? [stale] : []),
    verdict,
    kv,
    h('h2', undefined, `표시별 결과 (${r.matched}/${r.marks.length})`),
    ...(markCards.length ? markCards : [h('div', 'empty-note', 'M 표시가 없습니다')]),
    h('h2', undefined, `표시 안 한 칼 구간 ${r.unmarked.length}개`),
    ...(unmarked.length ? unmarked : [h('div', 'empty-note', '없음')]),
  );
}

function renderCalib(): void {
  calButtons();
  renderMarks();
  renderCalibResult();
  drawCalibGraph();
}

async function runCalib(apply: boolean): Promise<void> {
  const v = calState.video;
  if (!v || calState.busy) return;
  calState.busy = true;
  calState.progress = null;
  renderCalib();
  const marks = [...calState.marks];
  try {
    if (apply) {
      const s = await api.calibApply(v.path, marks);
      renderCalibStatus(s);
      toast({ level: 'success', message: '배지 기준을 저장했습니다 — 실시간 감지가 이 기준을 씁니다' });
    } else {
      calState.result = await api.calibAnalyze(v.path, marks);
      calState.analyzedMarks = JSON.stringify(marks);
      v.scanned = true;
    }
  } catch (e) {
    toast({ level: 'error', message: (e as Error).message });
  } finally {
    calState.busy = false;
    calState.progress = null;
    renderCalib();
  }
}

$('btnCalib').addEventListener('click', () => {
  cal.modal.hidden = false;
  el.video.pause();
  void guard(async () => renderCalibStatus(await api.calibStatus()));
  renderCalib();
});
$('calibClose').addEventListener('click', () => {
  cal.video.pause();
  cal.modal.hidden = true;
});
cal.open.addEventListener('click', () =>
  guard(async () => {
    const v = await api.calibOpenVideo();
    if (!v) return;
    calState.video = v;
    calState.result = null;
    calState.analyzedMarks = '';
    calState.marks = v.marks;
    cal.name.textContent = v.name + (v.marks.length ? ` · 저장된 표시 ${v.marks.length}개` : '');
    cal.empty.style.display = 'none';
    cal.video.src = v.fileUrl;
    cal.video.focus();
    renderCalib();
  }),
);
cal.analyze.addEventListener('click', () => void runCalib(false));
cal.apply.addEventListener('click', async () => {
  const r = calState.result;
  if (r && r.verdict.level !== 'ok' && !(await askConfirm(`그래도 이 기준을 저장할까요?\n${r.verdict.text}`, { ok: '저장' }))) return;
  void runCalib(true);
});
cal.cancel.addEventListener('click', () => void api.calibCancel());
cal.reset.addEventListener('click', async () => {
  if (!(await askConfirm('저장한 배지 보정을 지울까요?\n기본 칼(X) 모양 기준으로 돌아갑니다.', { ok: '지우기', danger: true }))) return;
  void guard(async () => renderCalibStatus(await api.calibReset()));
});
cal.graph.addEventListener('click', (e) => {
  const r = cal.graph.getBoundingClientRect();
  seekCalib(((e.clientX - r.left) / r.width) * calDuration());
});
cal.video.addEventListener('timeupdate', drawCalibGraph);
cal.video.addEventListener('seeked', drawCalibGraph);
cal.video.addEventListener('loadedmetadata', drawCalibGraph);
cal.video.addEventListener('error', () => {
  if (!calState.video) return;
  toast({
    level: 'error',
    message: '이 녹화본을 재생할 수 없습니다 (mkv·HEVC 등). mp4(H.264)로 바꿔서 여세요. 분석은 그대로 할 수 있습니다.',
  });
});
window.addEventListener('resize', () => !cal.modal.hidden && drawCalibGraph());
api.onCalibProgress((p) => {
  calState.progress = p;
  renderCalibResult();
  drawCalibGraph();
});

// 보정 창 단축키: 창이 열려 있을 때만 (전역 F9 와 별개)
document.addEventListener('keydown', (e) => {
  if (cal.modal.hidden || !calState.video) return;
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.ctrlKey || e.altKey || e.metaKey) return;
  const v = cal.video;
  switch (e.code) {
    case 'KeyM': {
      if (e.repeat) return;
      const t = v.currentTime;
      setMarks([...calState.marks, t]);
      toast({ level: 'info', message: `교전 끝 표시 ${fmtSecFine(t)}` });
      break;
    }
    case 'Space':
      if (v.paused) void v.play().catch(() => undefined);
      else v.pause();
      break;
    case 'ArrowLeft':
      seekCalib(v.currentTime - 5);
      break;
    case 'ArrowRight':
      seekCalib(v.currentTime + 5);
      break;
    case 'Comma':
      seekCalib(v.currentTime - 0.5);
      break;
    case 'Period':
      seekCalib(v.currentTime + 0.5);
      break;
    default:
      return;
  }
  e.preventDefault();
  e.stopPropagation();
}, true); // 캡처 단계: 영상 컨트롤의 기본 단축키보다 먼저

let spaceDown = false;
let spaceTimer = 0;
document.addEventListener('keyup', (e) => {
  if (e.code !== 'Space' || !spaceDown) return;
  e.preventDefault();
  spaceDown = false;
  clearTimeout(spaceTimer);
  if (boosting) endBoost();
  else if (view === 'player' && selectedClip() && !document.querySelector('.modal:not([hidden])')) togglePlay();
}, true);
// 누른 채로 다른 창으로 넘어가면 keyup 이 오지 않는다
window.addEventListener('blur', () => {
  spaceDown = false;
  clearTimeout(spaceTimer);
  clearTimeout(pressTimer);
  endBoost();
});

// 앱 창에 포커스가 있을 때: Space = 재생/일시정지(길게 누르면 빠르게), ←/→ = 5초, ,/. = 1프레임, Alt+←/→ = 이전/다음 교전, Esc = 설정 닫기
// 캡처 단계: 영상에 포커스가 있을 때 브라우저 기본 화살표 동작과 겹치지 않게
document.addEventListener('keydown', (e) => {
  if (e.target === el.setHotkey) return; // 단축키 칸은 누른 키를 직접 받는다 (Esc 로 설정 창이 닫히지 않게)
  if (e.code === 'Escape' && !el.speedPop.hidden) {
    setSpeedPop(false);
    return;
  }
  if (e.code === 'Escape' && !el.settingsModal.hidden) {
    el.settingsModal.hidden = true;
    return;
  }
  if (document.querySelector('.modal:not([hidden])')) return; // 보정 창 등은 자기 단축키를 쓴다
  if ((e.target instanceof HTMLInputElement && e.target.type !== 'range') || e.target instanceof HTMLSelectElement) return;
  if ((e.code === 'BracketLeft' || e.code === 'BracketRight') && !e.ctrlKey && !e.altKey && !e.metaKey) {
    e.preventDefault();
    stepSpeed(e.code === 'BracketRight' ? 1 : -1);
    return;
  }
  if (view !== 'player') return;
  if (e.code === 'Space' && selectedClip()) {
    // 짧게 누르면 (뗄 때) 재생/일시정지, 길게 누르면 누르는 동안만 빠르게
    e.preventDefault();
    if (e.repeat || spaceDown) return;
    spaceDown = true;
    spaceTimer = window.setTimeout(startBoost, HOLD_MS);
  } else if (e.code === 'KeyM' && !e.ctrlKey && !e.altKey && !e.metaKey) {
    e.preventDefault();
    el.video.muted = !el.video.muted;
  } else if (e.code === 'KeyC' && e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && selectedClip() && !window.getSelection()?.toString()) {
    e.preventDefault();
    const c = selectedClip();
    if (c && !c.missing) copyClipFile(c.id);
  } else if (e.code === 'KeyS' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.repeat && selectedClip()) {
    e.preventDefault();
    el.btnKeep.click();
  } else if (e.code === 'Delete' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.repeat && selectedClip()) {
    e.preventDefault();
    el.btnDelete.click();
  } else if (e.code === 'KeyF' && !e.ctrlKey && !e.altKey && !e.metaKey && selectedClip()) {
    e.preventDefault();
    toggleFullscreen();
  } else if (e.code === 'KeyK' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.repeat) {
    e.preventDefault();
    stepKill(e.shiftKey ? -1 : 1);
  } else if (e.code === 'ArrowRight' && e.altKey) {
    e.preventDefault();
    stepEng(1);
  } else if (e.code === 'ArrowLeft' && e.altKey) {
    e.preventDefault();
    stepEng(-1);
  } else if ((e.code === 'ArrowRight' || e.code === 'ArrowLeft') && !e.ctrlKey && !e.metaKey && !e.shiftKey && selectedClip()) {
    e.preventDefault();
    e.stopPropagation();
    seekBy(e.code === 'ArrowRight' ? 5 : -5);
  } else if ((e.code === 'Period' || e.code === 'Comma') && !e.ctrlKey && !e.altKey && !e.metaKey && selectedClip()) {
    e.preventDefault();
    e.stopPropagation();
    stepFrame(e.code === 'Period' ? 1 : -1, e.shiftKey);
  }
}, true);

// ---------- 실험체 이름 직접 정하기 (판 제목 클릭) ----------
el.clipTitle.addEventListener('click', () => {
  const g = currentMatch()?.game;
  if (!g || document.getElementById('charInput')) return;
  const names = [...new Set([...Object.values(CHARACTER_NAMES), ...Object.values(state.settings.characterNames ?? {})])].sort((a, b) => a.localeCompare(b, 'ko'));
  const list = h('datalist');
  list.id = 'charNames';
  for (const n of names) {
    const o = document.createElement('option');
    o.value = n;
    list.append(o);
  }
  const input = document.createElement('input');
  input.id = 'charInput';
  input.className = 'char-input';
  input.setAttribute('list', 'charNames');
  input.placeholder = g.character != null ? `실험체 #${g.character} 이름` : '실험체 이름';
  input.value = characterName(g, state.settings.characterNames) ?? '';
  let done = false;
  const finish = (save: boolean) => {
    if (done) return;
    done = true;
    input.remove();
    list.remove();
    el.clipTitle.style.display = '';
    if (save && input.value.trim() !== (characterName(g, state.settings.characterNames) ?? '')) void api.setGameCharacter(g.id, input.value.trim());
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation(); // 재생 단축키(스페이스·화살표)와 겹치지 않게
    if (e.key === 'Enter') finish(true);
    else if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
  el.clipTitle.style.display = 'none';
  el.clipTitle.after(input, list);
  input.focus();
  input.select();
});

// ---------- 오류 보고 동의 (설치본 첫 실행) · 피드백 ----------
const consentModal = $('consentModal');
function maybeAskConsent(): void {
  if (!state.telemetry.available || state.settings.telemetry !== 'unset') return;
  consentModal.hidden = false;
  $<HTMLButtonElement>('consentNo').focus();
}
async function answerConsent(on: boolean): Promise<void> {
  consentModal.hidden = true;
  state = await api.updateSettings({ telemetry: on ? 'on' : 'off' });
  renderSettings();
  maybeShowWelcome();
}
// ---------- 처음 실행 안내 ----------
const welcomeModal = $('welcomeModal');
function showWelcome(): void {
  welcomeModal.hidden = false;
  $('welcomeClose').focus();
}
/** 닫으면 다시 저절로 뜨지 않게 적어 둔다. after: 닫은 뒤 열 설정 항목 */
function closeWelcome(after?: HTMLElement): void {
  welcomeModal.hidden = true;
  if (!state.settings.welcomeSeen)
    void guard(async () => {
      state = await api.updateSettings({ welcomeSeen: true });
    });
  if (after) openSettings(after);
}
/**
 * 새 사용자(기록된 판·클립이 없음)에게 한 번 띄운다. 이미 쓰던 사람에게는 띄우지 않고 본 것으로 적는다.
 * 설치본에서만 저절로 뜬다(개발판·테스트 실행은 telemetry.available 이 false) — 거기서는 설정 → 앱 정보의 [사용 안내] 로 본다.
 */
function maybeShowWelcome(): void {
  if (state.settings.welcomeSeen || !state.telemetry.available) return;
  if (state.games.length || state.clips.length) {
    void api.updateSettings({ welcomeSeen: true }).then((s) => (state = s));
    return;
  }
  if (document.querySelector('.modal:not([hidden])')) return; // 동의 창이 먼저 — 답하면 이어서 뜬다
  showWelcome();
}
$('welcomeClose').addEventListener('click', () => closeWelcome());
$('welcomeCheck').addEventListener('click', () => closeWelcome($('btnRecCheck')));
$('welcomeBar').addEventListener('click', () => closeWelcome(el.setBarColors));
welcomeModal.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  e.preventDefault();
  e.stopPropagation();
  closeWelcome();
});
// ---------- 단축키 목록 (설정 → 앱 정보) ----------
const keysModal = $('keysModal');
$('btnKeys').addEventListener('click', () => {
  el.settingsModal.hidden = true;
  keysModal.hidden = false;
  $('keysClose').focus();
});
$('keysClose').addEventListener('click', () => (keysModal.hidden = true));
keysModal.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  e.preventDefault();
  e.stopPropagation();
  keysModal.hidden = true;
});
keysModal.addEventListener('click', (e) => {
  if (e.target === keysModal) keysModal.hidden = true;
});

// ---------- 마커 단축키: 칸을 누르고 쓸 키를 누르면 잡힌다 ----------
{
  const hint = $('setHotkeyHint');
  let before = '';
  el.setHotkey.addEventListener('focus', () => {
    before = el.setHotkey.value;
    hint.textContent = '쓸 키를 누르세요';
  });
  el.setHotkey.addEventListener('blur', () => (hint.textContent = ''));
  el.setHotkey.addEventListener('keydown', (e) => {
    if (e.code === 'Tab' || e.code === 'Enter' || e.code === 'NumpadEnter') return; // 칸 옮기기·저장은 그대로
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;
    if (e.code === 'Escape') {
      el.setHotkey.value = before;
      el.setHotkey.blur();
      return;
    }
    if (e.code === 'Backspace') {
      el.setHotkey.value = 'F9';
      hint.textContent = 'F9 로 되돌림';
      return;
    }
    const r = hotkeyFromKey(e);
    if (r.kind === 'accel') {
      el.setHotkey.value = r.accel;
      hint.textContent = '저장을 누르면 바뀝니다';
    } else if (r.kind === 'needModifier') hint.textContent = '글자·숫자 키는 Ctrl 이나 Alt 와 함께';
    else if (r.kind === 'unsupported') hint.textContent = '이 키는 쓸 수 없습니다';
  });
}

$('btnWelcome').addEventListener('click', () => {
  el.settingsModal.hidden = true;
  showWelcome();
});
$('startGuide').addEventListener('click', showWelcome);
$('startCheck').addEventListener('click', () => openSettings($('btnRecCheck')));
$('startBar').addEventListener('click', () => openSettings(el.setBarColors));

$('consentYes').addEventListener('click', () => void guard(() => answerConsent(true)));
$('consentNo').addEventListener('click', () => void guard(() => answerConsent(false)));
$('btnFeedback').addEventListener('click', () => void api.openFeedback());

// ---------- 게임 체력바 색 ----------
const hex = (c: Rgb): string => c.map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase();
function parseHex(t: string): Rgb | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(t.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
/** 고른 프리셋의 색을 칸으로 보여 줌. 맞춤 설정이면 칸마다 컬러 코드 입력 */
function renderBarColors(): void {
  const preset = el.setBarColors.value as BarColorPreset;
  const grid = $('barColorGrid');
  grid.replaceChildren();
  $('barCustomNote').hidden = preset !== 'custom';
  grid.classList.toggle('custom', preset === 'custom');
  const base = BAR_PRESET_COLORS[preset === 'custom' ? 'default' : preset];
  const custom = state.settings.barCustomColors ?? {};
  for (const k of BAR_COLOR_KEYS) {
    const c = preset === 'custom' ? (custom[k] ?? base[k]) : base[k];
    const cell = h('label', 'bar-color');
    const sw = h('i', 'swatch');
    sw.style.background = `rgb(${c.join(',')})`;
    cell.append(sw, h('span', '', BAR_COLOR_LABELS[k]));
    if (preset === 'custom') {
      const inp = h('input', 'inp hex');
      inp.dataset.key = k;
      inp.maxLength = 7;
      inp.spellcheck = false;
      inp.placeholder = hex(base[k]);
      if (custom[k]) inp.value = hex(custom[k]!);
      inp.addEventListener('input', () => {
        const v = parseHex(inp.value);
        inp.classList.toggle('bad', !!inp.value.trim() && !v);
        sw.style.background = `rgb(${(v ?? base[k]).join(',')})`;
      });
      cell.append(inp);
    }
    grid.append(cell);
  }
}
function readBarCustom(): Partial<Record<BarColorKey, Rgb>> {
  const out: Partial<Record<BarColorKey, Rgb>> = {};
  for (const inp of $('barColorGrid').querySelectorAll<HTMLInputElement>('input.hex')) {
    const v = parseHex(inp.value);
    if (v) out[inp.dataset.key as BarColorKey] = v;
  }
  return out;
}
el.setBarColors.addEventListener('change', renderBarColors);

// ---------- 노란 테두리 알림창 (윈도우 10 에서 자동이 창 캡처로 내려갔을 때 한 번, 메인이 borderAskAt 을 찍음) ----------
const borderModal = $('borderModal');
/** 답을 기다리는 중. 다른 창(설정·동의·확인)이 떠 있으면 가리지 않고, 앱 창으로 돌아올 때 띄운다 */
function maybeShowBorderAsk(): void {
  const s = state?.settings;
  const want = !!s && s.captureMode === 'auto' && !!s.borderAskAt && !s.borderAskDone && !s.autoSkipWindow;
  if (!want) {
    borderModal.hidden = true;
    return;
  }
  if (!borderModal.hidden || document.hidden || document.querySelector('.modal:not([hidden])')) return;
  borderModal.hidden = false;
  $('borderMonitor').focus();
}
function answerBorderAsk(monitor: boolean): void {
  borderModal.hidden = true;
  void guard(async () => {
    state = await api.updateSettings(monitor ? { autoSkipWindow: true, borderAskDone: true } : { borderAskDone: true });
    renderSettings();
    if (monitor) toast({ level: 'info', message: '다음에 게임을 켤 때부터 창 캡처 대신 모니터 캡처로 찍습니다 (설정 → 녹화에서 되돌릴 수 있어요)' });
  });
}
$('borderMonitor').addEventListener('click', () => answerBorderAsk(true));
$('borderKeep').addEventListener('click', () => answerBorderAsk(false));
window.addEventListener('focus', maybeShowBorderAsk);
document.addEventListener('visibilitychange', maybeShowBorderAsk);

// ---------- 사냥/불확실 클립 저장을 껐다는 안내 (예전 버전에서 켜져 있던 사람에게 한 번, 메인이 uncertainOffNotice 를 켬) ----------
const uncertainModal = $('uncertainModal');
/** 지울 수 있는 사냥/불확실 클립 (★ 보관·판정 남긴 클립은 뺀다) */
const uncertainLeft = () => state.clips.filter((c) => isUncertainClip(c) && !isProtectedClip(c));
/** 답을 기다리는 중. 다른 창(설정·동의·확인)이 떠 있으면 가리지 않고, 앱 창으로 돌아올 때 띄운다 */
function maybeShowUncertainOff(): void {
  if (!state?.settings?.uncertainOffNotice) {
    uncertainModal.hidden = true;
    return;
  }
  if (!uncertainModal.hidden || document.hidden || document.querySelector('.modal:not([hidden])')) return;
  const list = uncertainLeft();
  const bytes = list.reduce((a, c) => a + c.size, 0);
  $('uncertainModalClips').textContent = list.length
    ? `이미 저장된 사냥/불확실 클립 ${list.length}개(${sizeText(bytes)})는 이제 목록에 보이지 않고 용량만 차지합니다. 같이 지울까요? 영구 삭제하면 휴지통에 남지 않아 되돌릴 수 없습니다 (★ 보관 · 판정 남긴 클립은 남깁니다).`
    : '';
  $('uncertainModalClips').hidden = !list.length;
  $('uncertainDelete').hidden = !list.length;
  $('uncertainKeep').textContent = list.length ? '클립은 남겨 두기' : '확인';
  uncertainModal.hidden = false;
  $('uncertainKeep').focus();
}
function answerUncertainOff(remove: boolean): void {
  uncertainModal.hidden = true;
  void guard(async () => {
    const gone = remove ? uncertainLeft() : [];
    state = await api.updateSettings({ uncertainOffNotice: false });
    renderSettings();
    if (!gone.length) return;
    if (gone.some((c) => c.id === selectedId)) unloadClip();
    const r = await api.deleteClipsPermanently(gone.map((c) => c.id));
    toast({ level: 'success', message: `사냥/불확실 클립 ${r.removed}개를 영구 삭제했습니다 (${sizeText(r.freedBytes)} 확보)` });
  });
}
$('uncertainKeep').addEventListener('click', () => answerUncertainOff(false));
$('uncertainDelete').addEventListener('click', () => answerUncertainOff(true));
window.addEventListener('focus', maybeShowUncertainOff);
document.addEventListener('visibilitychange', maybeShowUncertainOff);

/** 그래픽 가속 꺼짐 안내 배너 */
let gpuBannerHidden = false;
function renderGpuBanner(degraded: boolean): void {
  $('gpuBanner').hidden = !degraded || gpuBannerHidden;
}
$('gpuRestart').addEventListener('click', () => void guard(() => api.restartApp()));
$('gpuLater').addEventListener('click', () => {
  gpuBannerHidden = true;
  renderGpuBanner(false);
});
api.onGpuDegraded((degraded) => {
  state.gpuDegraded = degraded; // 설정 알림이 와서 다시 그릴 때도 배너가 남게
  renderGpuBanner(degraded);
});

/** 색약 설정 안내 배너: 설정은 기본값인데 감지기가 색약 프리셋 체력바를 자주 봤을 때 */
function renderBarHint(): void {
  const s = state.settings;
  $('barHintBanner').hidden = !(s.barColors === 'default' && s.barHintAt && !s.barHintDismissed);
}
$('barHintOpen').addEventListener('click', () => openSettings(el.setBarColors));
$('barHintNo').addEventListener('click', () =>
  void guard(async () => {
    state = await api.updateSettings({ barHintDismissed: true });
    renderSettings();
  }),
);

// ---------- 새 버전 알림 ----------
const updateModal = $('updateModal');
let updateShown: UpdateNotice | null = null;
/** 팝업을 이미 띄운 버전 (앱을 켠 동안 버전마다 한 번만) */
let updatePopupVersion = '';
let updatePopupRetry = 0;

/** 앱 안 업데이트 진행 (받는 중·받아 둠·설치 중·실패) */
let updateProgress: UpdateProgress = { state: 'idle', version: '', received: 0, total: 0 };
const UPDATE_TIP = '앱이 설치 파일을 받아 확인한 뒤 설치하고 다시 켜집니다. 클립과 설정은 그대로 남아요. 게임 중에는 설치하지 않습니다';
const PAGE_TIP = '릴리스 페이지를 브라우저로 엽니다. 새 설치 파일을 받아 덮어 설치하면 클립과 설정은 그대로 남아요';

function renderUpdate(u: UpdateNotice | null): void {
  updateShown = u;
  renderUpdateBanner();
  if (!u) updateModal.hidden = true;
  else maybeShowUpdatePopup();
}

/** 위쪽 배너: 새 버전 알림과 받는 중·설치 대기·실패 상태를 한 줄에 */
function renderUpdateBanner(): void {
  const u = updateShown;
  const p = updateProgress;
  // 받기 시작한 뒤에는 [건너뛰기] 를 누른 버전이어도(설정에서 시작한 경우) 끝날 때까지 배너를 보여 준다
  const busy = p.state !== 'idle';
  const version = busy ? p.version : (u?.version ?? '');
  const get = $<HTMLButtonElement>('updateGet');
  $('updateBanner').hidden = !u && !busy;
  $('updatePage').hidden = p.state !== 'error';
  $('updateLater').hidden = p.state === 'downloading' || p.state === 'installing';
  get.disabled = p.state === 'downloading' || p.state === 'installing';
  if (p.state === 'downloading') {
    const pct = p.total ? Math.floor((p.received / p.total) * 100) : 0;
    $('updateText').textContent = `새 버전 ${version} 받는 중… ${pct}% (${Math.round(p.received / 1024 ** 2)} / ${Math.round(p.total / 1024 ** 2)}MB)`;
    get.textContent = '받는 중';
  } else if (p.state === 'installing') {
    $('updateText').textContent = `새 버전 ${version} 설치를 시작합니다. 앱이 꺼졌다가 다시 켜집니다`;
    get.textContent = '설치 중';
  } else if (p.state === 'ready') {
    $('updateText').textContent = `새 버전 ${version} 을 받아 두었어요`;
    get.textContent = '설치하고 다시 켜기';
    get.title = '앱이 꺼지고 새 버전이 설치된 뒤 다시 켜집니다. 게임 중에는 설치하지 않습니다';
  } else if (p.state === 'error') {
    $('updateText').textContent = `새 버전 ${version} 을 받지 못했어요${p.error ? ` — ${p.error}` : ''}`;
    get.textContent = '다시 시도';
    get.title = UPDATE_TIP;
  } else {
    $('updateText').textContent = u ? `새 버전 ${u.version} 가 나왔어요` : '';
    get.textContent = u?.canInstall ? '지금 업데이트' : '받기';
    get.title = u?.canInstall ? UPDATE_TIP : PAGE_TIP;
  }
  // 설정 → 앱 정보에서 시작했으면 배너가 설정 창에 가려지므로, 그 줄에도 같은 진행 상황을 보여 준다
  if (busy) {
    const btn = $<HTMLButtonElement>('btnGetUpdate');
    $('checkUpdateResult').textContent = $('updateText').textContent;
    btn.hidden = false;
    btn.textContent = get.textContent;
    btn.title = get.title;
    btn.disabled = get.disabled;
  }
}

/** 새 버전 팝업. 다른 창(설정·동의·확인)이 떠 있으면 가리지 않고, 창에 다시 들어올 때 띄운다 */
function maybeShowUpdatePopup(): void {
  const u = updateShown;
  if (!u || updatePopupVersion === u.version) return;
  if (document.hidden) return; // 창에 다시 들어올 때(focus·visibilitychange) 띄운다
  if (document.querySelector('.modal:not([hidden])')) {
    // 설정 같은 다른 창이 떠 있으면 닫힐 때까지 기다렸다가 띄운다
    clearTimeout(updatePopupRetry);
    updatePopupRetry = window.setTimeout(maybeShowUpdatePopup, 1000);
    return;
  }
  updatePopupVersion = u.version;
  $('updateModalTitle').textContent = `새 버전 ${u.version} 가 나왔어요`;
  $('updateModalText').textContent = u.canInstall
    ? '[지금 업데이트] 를 누르면 앱이 새 버전을 받아 설치하고 다시 켜집니다. 클립과 설정은 그대로 남아요. 게임 중이면 받아만 두고, 끝난 뒤 설치할 수 있어요.'
    : '[받기] 를 누르면 릴리스 페이지가 브라우저로 열립니다. 새 설치 파일을 받아 덮어 설치하면 클립과 설정은 그대로 남아요.';
  $('updateModalGet').textContent = u.canInstall ? '지금 업데이트' : '받기';
  updateModal.hidden = false;
  $('updateModalGet').focus();
}
function closeUpdatePopup(): void {
  updateModal.hidden = true;
}
// 앱 안에서 받을 수 없는 릴리스면 메인이 릴리스 페이지를 연다
$('updateGet').addEventListener('click', () => void guard(() => api.installUpdate()));
$('updatePage').addEventListener('click', () => void guard(() => api.openUpdate()));
api.onUpdateProgress((p) => {
  updateProgress = p;
  renderUpdateBanner();
});
$('updateLater').addEventListener('click', () => void guard(() => api.dismissUpdate()));
$('updateModalGet').addEventListener('click', () => {
  closeUpdatePopup();
  void guard(() => api.installUpdate());
});
$('updateModalLater').addEventListener('click', closeUpdatePopup);
$('updateModalSkip').addEventListener('click', () => {
  closeUpdatePopup();
  void guard(() => api.dismissUpdate());
});
updateModal.addEventListener('click', (e) => {
  if (e.target === updateModal) closeUpdatePopup(); // 바깥 누르면 나중에
});
updateModal.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.stopPropagation();
    closeUpdatePopup();
  }
});
window.addEventListener('focus', maybeShowUpdatePopup);
document.addEventListener('visibilitychange', maybeShowUpdatePopup);
api.onUpdate(renderUpdate);

// 설정 → 앱 정보
void api.appVersion().then((v) => ($('appVersion').textContent = v));
$('btnCheckUpdate').addEventListener('click', async () => {
  const btn = $<HTMLButtonElement>('btnCheckUpdate');
  const result = $('checkUpdateResult');
  btn.disabled = true;
  $('btnGetUpdate').hidden = true;
  result.textContent = '확인하는 중…';
  try {
    const u = await api.checkUpdateNow();
    result.textContent = u ? `새 버전 ${u.version}가 나왔어요` : '최신 버전이에요';
    $('btnGetUpdate').hidden = !u;
    $<HTMLButtonElement>('btnGetUpdate').disabled = false;
    $('btnGetUpdate').textContent = u?.canInstall ? '지금 업데이트' : '받기';
    $('btnGetUpdate').title = u?.canInstall ? UPDATE_TIP : PAGE_TIP;
  } catch {
    result.textContent = '확인하지 못했어요';
  } finally {
    btn.disabled = false;
  }
});
$('btnGetUpdate').addEventListener('click', () => void guard(() => api.installUpdate()));
$('btnReleases').addEventListener('click', () => void guard(() => api.openAppLink('releases')));
$('btnSite').addEventListener('click', () => void guard(() => api.openAppLink('site')));

// 창에 파일을 끌어다 놓으면 그 파일로 화면이 넘어가 앱 화면이 사라진다 — 받지 않는다 (편집 카드 순서 바꾸기는 파일이 아니라 그대로 됨)
for (const ev of ['dragover', 'drop'] as const) {
  document.addEventListener(ev, (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'none';
  });
}

// 화면 쪽 처리 안 된 오류 → 메인의 오류 보고로 (동의했을 때만 실제로 나감)
window.addEventListener('error', (e) => {
  void api.reportError({ message: e.message || String(e.error), stack: (e.error as Error | undefined)?.stack, kind: 'error' }).catch(() => undefined);
});
window.addEventListener('unhandledrejection', (e) => {
  const r = e.reason as Error | undefined;
  void api.reportError({ message: r?.message ?? String(e.reason), stack: r?.stack, kind: 'rejection' }).catch(() => undefined);
});

// ---------- 종료 확인 (창의 X) ----------
const quitModal = $('quitModal');
const quitTray = $<HTMLButtonElement>('quitTray');
function closeQuitModal(): void {
  quitModal.hidden = true;
}
api.onConfirmQuit(() => {
  quitModal.hidden = false;
  quitTray.focus();
});
quitTray.addEventListener('click', () => {
  closeQuitModal();
  void api.hideToTray();
});
$('quitExit').addEventListener('click', () => void api.quitApp());
$('quitNo').addEventListener('click', closeQuitModal);
quitModal.addEventListener('click', (e) => {
  if (e.target === quitModal) closeQuitModal(); // 바깥 누르면 취소
});
quitModal.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    closeQuitModal();
  }
});

// 처음 상태(getState)를 받기 전에 온 알림은 버린다 — 곧 받을 상태에 이미 들어 있다
api.onRecorderStatus((s) => state && renderRecorder(s));
api.onDetector((s) => state && renderDetector(s));
api.onAutoStatus((s) => state && renderAuto(s));
api.onSettings((s) => {
  if (!state) return;
  state.settings = s;
  renderSettings();
});
/** 판 줄에 있는 가장 최근 날짜 */
const latestDay = (): string | null => matches.map((m) => dayKey(m.startAt)).sort().pop() ?? null;

api.onGames((g) => {
  if (!state) return;
  const wasLive = state.games.find((x) => x.endAt === null)?.id;
  state.games = g;
  const live = g.find((x) => x.endAt === null);
  // 새 판이 시작되면 그 판을 보여 줌. 단, 클립을 보고 있거나(멈춰 놓고 보는 중 포함) 지울 것을 고르는 중이면 그대로 둔다
  const busy = !el.video.paused || (watching && !!selectedClip()) || !!pickSel || !!matchPick;
  if (live && live.id !== wasLive) {
    if (!busy) {
      followDay = null;
      pinnedOldDay = false;
      selectedMatch = live.id;
      selectedDay = dayKey(live.startAt); // 판 줄도 그 판의 날짜로
    }
  }
  renderAll();
  noteNewDay();
});

/**
 * 판·클립 목록이 바뀐 뒤: 보는 날짜가 가장 최근 날짜가 아니면 그 날짜로 옮길 것을 적어 두고, 될 때 옮긴다.
 * 날짜가 바뀌면 새 판이 지금 보는 날짜의 판 줄에 안 나타나서, 클립이 저장되지 않은 것처럼 보인다.
 * 사용자가 예전 날짜를 직접 골라 보고 있으면(pinnedOldDay) 따라가지 않는다.
 */
function noteNewDay(): void {
  const now = latestDay();
  followDay = now && !pinnedOldDay && selectedDay !== now ? now : null;
  followNewDay();
}

/**
 * 못 옮겼던 새 날짜의 가장 최근 판으로 옮긴다. 영상이 재생 중이거나 고르는·편집하는 중이면 다음 기회에.
 * 멈춰 둔 클립은 앱 창을 앞에 두고 있을 때만 "보는 중"으로 친다 — 게임 중(앱이 뒤에 있거나 숨어 있음)이면 옮긴다.
 */
function followNewDay(): void {
  if (!followDay) return;
  if (!el.video.paused || pickSel || matchPick || view === 'pick' || view === 'edit') return;
  if (watching && selectedClip() && document.hasFocus()) return;
  const list = matches.filter((m) => dayKey(m.startAt) === followDay);
  const last = list[list.length - 1];
  followDay = null;
  if (last) selectMatch(last.key);
}
window.addEventListener('focus', followNewDay);
window.addEventListener('blur', followNewDay);
document.addEventListener('visibilitychange', followNewDay);
el.video.addEventListener('ended', followNewDay);
api.onPending((p) => state && renderPending(p));
api.onNotice(toast);
api.onClips((clips) => {
  if (!state) return;
  state.clips = clips;
  if (selectedId && !clips.some((c) => c.id === selectedId)) unloadClip();
  editView.sync(clips);
  renderAll();
  scheduleStorageInfo();
  noteNewDay();
});
// 새 클립 알림(onClipAdded)은 쓰지 않는다: 바로 뒤에 오는 전체 목록(onClips)으로 판 줄·타임라인이 갱신된다.
// 보던 영상은 바꾸지 않는다 (예전 처리기는 목록보다 먼저 와서 새 클립을 찾지 못했고, 판 묶기만 두 번 더 했다)

// ---------- init ----------
void (async () => {
  state = await api.getState();
  document.title = APP_NAME;
  $('brandName').textContent = APP_NAME;
  document.body.classList.toggle('dev', state.dev);
  fillIcons();
  renderRecorder(state.recorder);
  renderPending(state.pending);
  renderSettings();
  renderDetector(state.detector);
  renderAuto(state.auto);
  updateProgress = state.updateProgress;
  renderUpdate(state.update);
  renderAll();
  if (selectedMatch) selectMatch(selectedMatch);
  maybeAskConsent();
  maybeShowWelcome();
})();
