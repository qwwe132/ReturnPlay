import { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, Notification, shell, Tray } from 'electron';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { BAR_COLOR_KEYS, Events, Invoke, isProtectedClip, isUncertainClip, type AppLink, type AppState, type EngagementTag, type ClipFeedback, type DeleteClipsResult, type DeleteMatchRequest, type DeleteMatchesResult, type RecordCheckResult, type Clip, type ClipView, type FrameImage, type GameRecord, type MicDevice, type Rgb, type Settings, type StorageInfo, type UpdateNotice, type UpdateProgress } from '../shared/types';
import { APP_NAME } from '../shared/brand';
import { AutoSession } from './autoSession';
import { BadgeCalibration } from './calibration';
import { ClipManager } from './clipManager';
import { Detector } from './detector';
import { BuiltinRecorder, CAPTURE_LABEL } from './builtinRecorder';
import { trimTail, runToBuffer } from './ffmpeg';
import { ECHO_CORR_MIN, measureEcho, pcm16ToFloat, type EchoResult } from '../shared/audioEcho';
import { EditCancelled, freePath, previewAudio, probeMedia, removeStaleParts, renderEdit } from './clipEditor';
import { TaskElevation } from './elevation';
import { EDIT_SIZES, limitBytes, saveBlockedBy, SOUND_KEYS, soundsKnown, type EditClipInfo, type EditRequest, type EditResult } from '../shared/clipEdit';
import { roisFor } from './rois';
import { Store } from './store';
import { deleteFileWithRetry } from './deleteWithRetry';
import { GB, pickStorageVictims } from './storagePolicy';
import { buildFeedbackReport } from './feedbackReport';
import { characterFor, GameLogTail, inPracticeAt, lobbyReturnAfter, readGameLog, type LogEvent } from './gameLog';
import { makePortrait, portraitCandidates } from './portrait';
import { characterName, countsFromEngagements, gameTitle } from '../shared/characters';
import { feedbackUrl, flushTelemetry, initTelemetry, reportError, reportMatchMetrics, reportProblem, reportRendererError, sendPreviousSession, telemetryAvailable } from './telemetry';
import { buildMatchMetrics, metricsSummary, sampleRateFor, type DetectorMatchKA } from './matchMetrics';
import { trayState, type TrayLevel } from './trayState';
import { checkForUpdate, compareVersions, isReleasePage, parseVersion, RELEASE_PAGE_PREFIX, type UpdateInfo } from './updateCheck';
import { cleanInstallers, downloadInstaller } from './updateDownload';
import { versionLabel, type BuildInfo } from '../shared/appInfo';

// 테스트(scripts/e2e-detect.mjs)가 사용자 설정을 건드리지 않도록 데이터 폴더를 바꿀 수 있게 함
// 설치본은 productName(한글) 폴더를 쓰게 되므로, 개발 때와 같은 %APPDATA%\game-clip-assistant 로 고정
app.setPath('userData', process.env.CLIP_ASSIST_USER_DATA || path.join(app.getPath('appData'), 'game-clip-assistant'));

// 설치본: package.json build.appId 와 같아야 알림이 앱 이름으로 뜸. 'ReturnPlay' 로 이름을 바꿀 때 일부러 그대로 둠:
// 설치본이 예전 '타임 트레일' 위에 덮어 설치되고, 시작 프로그램 등록(레지스트리 값 이름 = 이 ID)도 새 경로로 바뀜.
// 개발판은 따로 써서 작업표시줄 아이콘·창 묶음이 설치본과 섞이지 않게 (docs/decisions.md 2026-12-11)
const APP_ID = app.isPackaged ? 'com.timetrail.app' : 'com.timetrail.app.dev';
/** 윈도우 시작 시 자동 실행 → 창 없이 트레이로 */
const START_HIDDEN = process.argv.includes('--hidden');
/** 테스트는 실제 사용자 시작 프로그램을 건드리지 않는다 */
const IS_TEST = !!process.env.CLIP_ASSIST_USER_DATA;
/** 테스트를 화면에 아무것도 안 띄우고 돌린다: 창·윈도우 알림을 보이지 않고 전역 단축키도 잡지 않음 (사용자가 PC 를 쓰는 동안용) */
const TEST_HIDDEN = IS_TEST && process.env.CLIP_ASSIST_TEST_HIDDEN === '1';
/** 개발용 메뉴(배지 보정·숫자 본보기·ROI 확인·Python 경로 등)는 개발 실행이나 --dev 일 때만 */
const DEV = !app.isPackaged || process.argv.includes('--dev');

/** 관리자 권한 녹화용 작업 스케줄러 등록 기록 */
const taskRecordFile = () => path.join(app.getPath('userData'), 'recorder-task.json');
/**
 * 제거 프로그램이 부른다(scripts/installer.nsh): 관리자 권한 녹화용 작업을 지우고 바로 끝낸다. 창·녹화는 띄우지 않는다.
 * 작업이 남으면 제거 뒤에도 "확인 창 없이 관리자 권한으로 실행"되는 항목이 빈 경로를 가리킨 채 남는다
 */
const REMOVE_TASK = process.argv.includes('--remove-admin-task');
if (REMOVE_TASK) {
  const task = new TaskElevation(taskRecordFile());
  setTimeout(() => app.exit(0), 150_000);
  void (task.hasRecord() ? task.unregister() : Promise.resolve(true)).catch(() => false).finally(() => app.exit(0));
}

/** 이미 켜져 있으면 그쪽 창을 띄우고(second-instance) 이 프로세스는 바로 끝낸다 */
const GOT_LOCK = !REMOVE_TASK && app.requestSingleInstanceLock();
if (!GOT_LOCK && !REMOVE_TASK) app.exit(0);

// 앱 화면(하이라이트 재생)도 고성능 그래픽카드를 쓰게 한다 — 내장+외장 그래픽 노트북에서 재생이 내장 그래픽으로 도는 것 방지 (0.7.0 피드백).
// 녹화 프로그램은 따로 고성능 GPU 를 고른다 (recorder.cpp). 그래픽카드가 하나인 PC 에서는 달라지는 것이 없다. 앱이 준비되기 전에 넣어야 한다
app.commandLine.appendSwitch('force_high_performance_gpu');

// 베타 오류 보고 — 설치본에서만, 사용자가 동의했을 때만 실제로 보냄 (app ready 전에 켜야 함)
// 곧 끝날 두 번째 실행은 켜지 않는다: 켜면 실행 중인 앱의 세션 기록(sentry/session.json)을 덮어씀
initTelemetry({ active: GOT_LOCK && app.isPackaged && !IS_TEST, allowed: () => store?.settings.telemetry === 'on' });

/** scripts/build.mjs 가 번들할 때 넣는 빌드 종류 */
declare const __BUILD_INFO__: BuildInfo;
/** 설정 → 앱 정보에서 여는 주소 */
const APP_LINKS: Record<AppLink, string> = { releases: RELEASE_PAGE_PREFIX, site: 'https://qwwe132.github.io/ReturnPlay/' };

let win: BrowserWindow | null = null;
let store: Store;
let recorder: BuiltinRecorder;
let clips: ClipManager;
let detector: Detector;
let calib: BadgeCalibration;
let auto: AutoSession;
let tray: Tray | null = null;
let quitting = false;
let hotkeyRegistered = false;
let registeredHotkey: string | null = null;

function send(channel: string, payload: unknown): void {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

/**
 * 화면에 보낼 클립의 파일 크기·있는지 여부. 클립이 하나 바뀔 때마다 전체 목록을 다시 보내므로,
 * 방금 본 파일은 잠깐(STAT_KEEP_MS) 다시 읽지 않는다. 앱이 파일을 지우면 비운다. 삭제 판정(저장공간 정리)은 이 값을 쓰지 않는다
 */
const STAT_KEEP_MS = 120_000;
const statCache = new Map<string, { size: number; missing: boolean; at: number }>();
function clipFileStat(file: string): { size: number; missing: boolean } {
  const now = Date.now();
  const hit = statCache.get(file);
  if (hit && now - hit.at < STAT_KEEP_MS) return hit;
  let st: { size: number; missing: boolean };
  try {
    st = { size: fs.statSync(file).size, missing: false };
  } catch {
    st = { size: 0, missing: true };
  }
  statCache.set(file, { ...st, at: now });
  return st;
}

function toView(c: Clip): ClipView {
  const { size, missing } = clipFileStat(c.filePath);
  return { ...c, fileUrl: pathToFileURL(c.filePath).href, missing, size };
}

function state(): AppState {
  statCache.clear(); // 화면을 새로 그릴 때는 지금 상태로
  return {
    settings: store.settings,
    recorder: recorder.status,
    clips: store.clips.map(toView),
    pending: clips.pendingList,
    hotkeyRegistered,
    detector: detector.status,
    auto: auto.status,
    games: store.games,
    dev: DEV,
    telemetry: { available: telemetryAvailable(), feedback: !!feedbackUrl() },
    update: updateNotice(),
    updateProgress,
    gpuDegraded,
  };
}

function registerHotkey(accel: string): void {
  if (registeredHotkey) globalShortcut.unregister(registeredHotkey);
  registeredHotkey = null;
  hotkeyRegistered = TEST_HIDDEN;
  if (TEST_HIDDEN) return;
  try {
    hotkeyRegistered = globalShortcut.register(accel, () => clips.mark());
    if (hotkeyRegistered) registeredHotkey = accel;
  } catch {
    hotkeyRegistered = false;
  }
  if (!hotkeyRegistered) {
    send(Events.notice, { level: 'error', message: `단축키 "${accel}" 등록 실패 (다른 앱이 사용 중이거나 잘못된 형식)` });
  }
}

/** 녹화 프로그램을 띄우고, 설정이 켜져 있으면 리플레이 버퍼도 켠다 */
async function connectRecorder() {
  const status = await recorder.connect();
  if (status.connected && store.settings.autoStartBuffer && !status.bufferActive) {
    try {
      await recorder.startBuffer();
    } catch (e) {
      send(Events.notice, { level: 'error', message: `리플레이 버퍼 시작 실패: ${(e as Error).message}` });
    }
  }
  return recorder.status;
}

/**
 * 내장 녹화 프로그램: 설치본은 resources/recorder, 개발 실행은 recorder/scripts/build.ps1 결과.
 * 테스트(CLIP_ASSIST_USER_DATA)만 CLIP_ASSIST_RECORDER_EXE 로 가짜 헬퍼를 쓸 수 있다 (scripts/fake-recorder.mjs)
 */
function helperExePath(): string {
  if (IS_TEST && process.env.CLIP_ASSIST_RECORDER_EXE) return process.env.CLIP_ASSIST_RECORDER_EXE;
  const root = app.isPackaged ? path.join(process.resourcesPath, 'recorder') : path.join(app.getAppPath(), 'build', 'recorder-dist');
  return path.join(root, 'bin', '64bit', 'returnplay-recorder.exe');
}

/** 오류 보고에 붙일 녹화 프로그램 로그 끝부분 (가장 최근 로그 파일의 마지막 줄들. 경로·사용자 이름은 보낼 때 지워짐) */
function helperLogTail(lines = 60): string {
  try {
    const dir = path.join(process.env.LOCALAPPDATA ?? path.join(app.getPath('home'), 'AppData', 'Local'), 'ReturnPlay', 'recorder', 'logs');
    const newest = fs
      .readdirSync(dir)
      .filter((f) => /^recorder-.*\.txt$/i.test(f))
      .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t)[0];
    if (!newest) return '';
    return fs.readFileSync(path.join(dir, newest.f), 'utf8').split(/\r?\n/).slice(-lines).join('\n');
  } catch {
    return '';
  }
}

/** 녹음 장치 목록: 녹화 프로그램을 --list-mics 로 잠깐 띄워 읽는다 (libobs 는 켜지 않아 금방 끝남) */
function listMics(): Promise<MicDevice[]> {
  return new Promise((resolve) => {
    execFile(helperExePath(), ['--list-mics'], { windowsHide: true, timeout: 10_000, encoding: 'utf8' }, (err, stdout) => {
      if (err) {
        console.warn('[mics] 목록 실패', err.message);
        resolve([]);
        return;
      }
      try {
        const list = (JSON.parse(stdout.trim()) as { mics?: MicDevice[] }).mics ?? [];
        resolve(list.filter((m) => m && typeof m.id === 'string' && m.id).map((m) => ({ id: m.id, name: String(m.name || m.id), default: !!m.default })));
      } catch (e) {
        console.warn('[mics] 목록 해석 실패', (e as Error).message);
        resolve([]);
      }
    });
  });
}

function iconPath(name: string): string {
  return path.join(app.getAppPath(), 'assets', name);
}

/** 트레이에서 열거나 알림을 누르면 창을 띄운다 */
function showWindow(): void {
  if (!win) createWindow();
  if (!win || TEST_HIDDEN) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

let confirmingQuit = false;
/** 창의 X: 앱 화면(같은 스타일)에 트레이에 최소화 / 종료 / 취소 창을 띄운다. 화면이 죽어 있으면 윈도우 기본 확인 창 */
async function confirmQuit(): Promise<void> {
  if (confirmingQuit || !win) return;
  if (!win.webContents.isDestroyed() && !win.webContents.isCrashed()) {
    showWindow();
    send(Events.confirmQuit, null);
    return;
  }
  confirmingQuit = true;
  try {
    const { response } = await dialog.showMessageBox(win, {
      type: 'question',
      title: APP_NAME,
      message: '창을 닫을까요?',
      detail: '트레이에 최소화하면 게임 감시와 교전 감지가 계속됩니다. 종료하면 모두 멈춥니다.',
      buttons: ['트레이에 최소화', '종료', '취소'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    if (response === 0) win?.hide();
    else if (response === 1) quitApp();
  } finally {
    confirmingQuit = false;
  }
}

function quitApp(): void {
  quitting = true;
  app.quit();
}

/** 앱을 껐다 다시 켠다. 판 진행 중·저장 대기 클립이 있으면 하지 않는다 (녹화가 끊기므로) */
function restartApp(): void {
  if (store.openGame() || clips.busy) {
    send(Events.notice, { level: 'info', message: '판이 끝난 뒤(대기 중인 클립이 저장된 뒤) 다시 시작해 주세요 — 지금 끄면 녹화가 끊깁니다' });
    return;
  }
  app.relaunch();
  quitApp();
}

/**
 * 앱 화면의 그래픽 가속이 실행 중에 꺼졌는지 살핀다 (0.7.0 피드백: 오래 켜 둔 뒤 하이라이트 재생이 심하게 끊기고, 앱을 다시 켜면 나음).
 * 크롬 엔진은 GPU 프로세스가 여러 번 죽으면(게임 중 드라이버 리셋 등) 소프트웨어 렌더링으로 내려가고, 앱을 다시 켜기 전에는 돌아오지 않는다.
 * 처음부터 가속이 없는 PC(가상 머신 등)에서는 다시 켜도 소용없으므로, 한 번이라도 켜져 있던 기능이 꺼졌을 때만 알린다.
 */
let gpuDegraded = false;
let gpuCrashes = 0;
const gpuEverOn: Record<string, boolean> = {};
const GPU_FEATURES = ['gpu_compositing', 'video_decode'] as const;
function checkGpu(): void {
  let status: Record<string, string>;
  try {
    status = app.getGPUFeatureStatus() as unknown as Record<string, string>;
  } catch {
    return;
  }
  let degraded = false;
  for (const f of GPU_FEATURES) {
    const on = status[f] === 'enabled';
    if (on) gpuEverOn[f] = true;
    else if (gpuEverOn[f]) degraded = true;
  }
  if (degraded === gpuDegraded) return;
  gpuDegraded = degraded;
  console.warn(`[gpu] 그래픽 가속 ${degraded ? '꺼짐' : '돌아옴'} — GPU 프로세스 종료 ${gpuCrashes}번, ${GPU_FEATURES.map((f) => `${f}=${status[f]}`).join(', ')}`);
  send(Events.gpuDegraded, gpuDegraded);
}
function watchGpu(): void {
  app.on('child-process-gone', (_e, d) => {
    if (d.type !== 'GPU') return;
    gpuCrashes++;
    console.warn(`[gpu] GPU 프로세스 종료 (${d.reason}, 코드 ${d.exitCode}) — ${gpuCrashes}번째`);
    setTimeout(checkGpu, 3000);
  });
  app.on('gpu-info-update', checkGpu);
  setTimeout(checkGpu, 5000);
}

function createTray(): void {
  tray = new Tray(trayIcon('idle'));
  tray.setToolTip(APP_NAME);
  tray.on('click', showWindow);
  updateTray();
  // 까만 화면이 이어진 시간처럼 이벤트 없이 바뀌는 상태도 반영
  setInterval(updateTrayState, 5000).unref();
}

/** 트레이 아이콘에 상태 색 점: 녹화 중 빨강, 문제 노랑, 대기는 점 없음 */
const TRAY_DOT: Record<TrayLevel, [number, number, number] | null> = { idle: null, rec: [229, 72, 77], problem: [245, 181, 36] };
const trayIcons = new Map<TrayLevel, Electron.NativeImage>();
function trayIcon(level: TrayLevel): Electron.NativeImage {
  const cached = trayIcons.get(level);
  if (cached) return cached;
  const base = nativeImage.createFromPath(iconPath('tray.png'));
  const dot = TRAY_DOT[level];
  let img = base;
  if (dot) {
    img = nativeImage.createEmpty();
    for (const scaleFactor of [1, 2]) {
      const { width: w, height: h } = base.getSize(scaleFactor);
      const px = Buffer.from(base.toBitmap({ scaleFactor })); // BGRA
      if (!w || px.length < w * h * 4) continue;
      // 오른쪽 아래 원 (테두리는 어둡게 — 밝은 작업표시줄에서도 보이게)
      const r = w * 0.27;
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const d = Math.hypot(x + 0.5 - (w - r), y + 0.5 - (h - r));
          if (d > r + 0.5) continue;
          const i = (y * w + x) * 4;
          const [R, G, B] = d > r - Math.max(1, scaleFactor) ? [20, 22, 26] : dot;
          px[i] = B;
          px[i + 1] = G;
          px[i + 2] = R;
          px[i + 3] = 255;
        }
      img.addRepresentation({ scaleFactor, width: w, height: h, buffer: px });
    }
    if (img.isEmpty()) img = base;
  }
  trayIcons.set(level, img);
  return img;
}

/** 녹화 화면이 까맣게 이어진 시작 시각 (녹화 프로그램 상태로 잰다) */
let blackSince: number | null = null;
let lastTrayKey = '';
function currentTrayState(): { level: TrayLevel; text: string } {
  return trayState({
    auto: auto.status,
    recorder: recorder.status,
    detector: detector.status,
    gameRunning: auto.gameRunning,
    autoGame: store.settings.autoGame,
    autoStartBuffer: store.settings.autoStartBuffer,
    detectWanted: shouldDetect(),
    blackForMs: blackSince === null ? 0 : Date.now() - blackSince,
  });
}

/** 아이콘·툴팁만 (상태가 바뀔 때만 다시 그림). 메뉴는 updateTray */
function updateTrayState(): void {
  if (!tray) return;
  const black = !!recorder.status.bufferActive && !!recorder.status.capture?.black;
  if (!black) blackSince = null;
  else blackSince ??= Date.now();
  const st = currentTrayState();
  const key = `${st.level}|${st.text}`;
  if (key === lastTrayKey) return;
  lastTrayKey = key;
  tray.setImage(trayIcon(st.level));
  tray.setToolTip(`${APP_NAME} — ${st.text}`);
  // E2E 는 트레이를 볼 수 없어 상태를 파일로 확인한다
  if (IS_TEST) fs.writeFileSync(path.join(app.getPath('userData'), 'last-tray.json'), JSON.stringify(st));
  updateTrayMenu(st.text);
}

function updateTray(): void {
  lastTrayKey = '';
  updateTrayState();
}

function updateTrayMenu(label: string): void {
  if (!tray) return;
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '열기', click: showWindow },
      { label: label, enabled: false },
      { type: 'separator' },
      {
        label: '게임 감시 (녹화·감지 자동 시작)',
        type: 'checkbox',
        checked: store.settings.autoGame,
        click: (item) => applySettings({ autoGame: item.checked }),
      },
      {
        label: '윈도우 시작 시 실행',
        type: 'checkbox',
        checked: store.settings.launchAtLogin,
        enabled: app.isPackaged,
        click: (item) => applySettings({ launchAtLogin: item.checked }),
      },
      { type: 'separator' },
      { label: '종료', click: quitApp },
    ]),
  );
}

/** 설치본에서만 시작 프로그램 등록 (개발 중 electron.exe 가 등록되는 것을 막음) */
function applyLoginItem(): void {
  if (!app.isPackaged || IS_TEST) return;
  app.setLoginItemSettings({ openAtLogin: store.settings.launchAtLogin, args: ['--hidden'] });
}

const SIGNAL_TEXT: Record<string, string> = {
  kill_delta: '킬',
  assist_delta: '어시',
  death: '사망',
  teammate_death: '팀원 사망',
  team_fight: '팀원 교전',
  enemy_visible: '적 보임',
  teammate_only: '나 없이 팀원 교전',
  teammate_death_far: '팀원 사망(화면 밖)',
  spectate: '관전',
};

function clipLine(c: Clip): string {
  const at = new Date(c.startAt);
  const time = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  const engs = c.engagements ?? [];
  if (!engs.length) return `${time} ${store.settings.hotkey} 마커 (${Math.round(c.duration)}초)`;
  if (!DEV) return `${time} 교전 ${engs.length}`;
  const best = engs.reduce((a, b) => (b.score > a.score ? b : a));
  const sig = [...new Set(engs.flatMap((e) => e.signals).map((s) => SIGNAL_TEXT[s]).filter(Boolean))].join('·');
  return `${time} 교전 PvP ${best.score.toFixed(1)}${sig ? ` (${sig})` : ''}`;
}

/** 클립 파일 합계 (같은 파일을 쓰는 클립은 한 번만) */
function clipsBytes(list: Clip[]): number {
  return [...new Set(list.map((c) => c.filePath))].reduce((a, f) => a + fileSize(f), 0);
}
const sizeLabel = (b: number) => (b >= GB ? `${(b / GB).toFixed(1)}GB` : `${Math.max(0.1, b / 1024 ** 2).toFixed(b >= 100 * 1024 ** 2 ? 0 : 1)}MB`);

/**
 * 판 끝(로비로 돌아옴·게임 종료) → "이번 판 교전 클립 n개 저장 (크기)" 알림 (누르면 앱 열림). 사냥/불확실(0점) 클립은 개수만.
 * 앱 안 알림은 늘, 윈도우 알림은 설정(notifyMatchEnd)이 켜져 있고 연습 판이 아니고 다음 판이 아직 안 열렸을 때만
 */
function notifySession(list: Clip[], g?: GameRecord): void {
  const sure = list.filter((c) => !isUncertainClip(c));
  const unsure = list.length - sure.length;
  const head = g ? `${gameLabel(g, list)} — ` : '';
  const size = list.length ? ` (${sizeLabel(clipsBytes(list))})` : '';
  const saved = sure.length ? `이번 판 교전 클립 ${sure.length}개 저장${size}` : '이번 판 교전 클립 없음';
  send(Events.notice, { level: 'info', message: `판 끝 — ${head}${saved}${unsure ? ` · 사냥/불확실 ${unsure}개 접어 둠` : ''}` });
  const lines = sure.slice(0, 4).map(clipLine);
  if (sure.length > 4) lines.push(`외 ${sure.length - 4}개`);
  if (unsure) lines.push(`사냥/불확실 ${unsure}개는 접어 둠`);
  const title = head + saved;
  const body = lines.join('\n') || `교전 감지나 ${store.settings.hotkey} 마커로 저장된 클립이 없습니다.`;
  const skip = !store.settings.notifyMatchEnd ? 'off' : g?.practice ? 'practice' : store.openGame() ? 'in-match' : null;
  // E2E(scripts/e2e-auto.mjs)는 윈도우 알림 센터를 볼 수 없어 내용을 파일로 확인한다
  if (IS_TEST) fs.writeFileSync(path.join(app.getPath('userData'), 'last-notification.json'), JSON.stringify({ title, body, supported: Notification.isSupported(), skip }));
  if (skip || !Notification.isSupported()) return;
  const n = new Notification({ title, body, icon: iconPath('icon.png') });
  n.on('click', showWindow);
  if (!TEST_HIDDEN) n.show();
  lastNotification = n; // 가비지 컬렉션되면 클릭 이벤트가 사라짐
}
let lastNotification: Notification | null = null;

/** 윈도우 10 은 창 캡처(WGC)로 찍히는 창에 노란 테두리를 그리고 끌 수 없다 (윈도우 11 = 빌드 22000 부터는 안 그림). 개발판은 CLIP_ASSIST_FAKE_WIN10=1 로 흉내 */
function windowCaptureHasBorder(): boolean {
  if (!app.isPackaged && process.env.CLIP_ASSIST_FAKE_WIN10 === '1') return true;
  const build = Number(os.release().split('.')[2]);
  return Number.isFinite(build) && build < 22000;
}

/**
 * 자동이 창 캡처로 내려갔을 때 (OBS 가 게임 캡처 중·게임 캡처 실패) 윈도우 10 이면 한 번 묻는다:
 * 노란 테두리를 두고 창 캡처로 찍을지, 모니터 캡처로 바꿀지. 답은 앱 화면의 알림창에서 고르고 설정에 남는다
 */
function askAboutBorder(): void {
  const s = store.settings;
  if (s.captureMode !== 'auto' || s.autoSkipWindow || s.borderAskDone || s.borderAskAt || recorder.captureOverride) return;
  if (!windowCaptureHasBorder()) return;
  store.updateSettings({ borderAskAt: Date.now() });
  send(Events.settings, store.settings);
  if (win?.isVisible() || !Notification.isSupported()) return;
  const n = new Notification({ title: '게임 창에 노란 테두리가 보이나요?', body: '윈도우가 화면을 찍는 중이라고 표시하는 것입니다. 눌러서 ReturnPlay 를 열면 없애는 방법을 고를 수 있어요.', icon: iconPath('icon.png') });
  n.on('click', showWindow);
  if (!TEST_HIDDEN) n.show();
  lastNotification = n;
}

/** 게임이 관리자 권한이라 녹화가 안 될 때 (내장 녹화가 판 하나에 한 번 알림) — 앱 안 알림 + 윈도우 알림 */
function notifyAdminNeeded(what: string): void {
  const message = `이터널 리턴이 관리자 권한으로 실행 중이라 ${what}이(가) 녹화되지 않고 있습니다. 설정 → 녹화 → "관리자 권한으로 녹화"를 켜 주세요. (다음 녹화 시작부터 적용)`;
  send(Events.notice, { level: 'error', message });
  if (IS_TEST) fs.writeFileSync(path.join(app.getPath('userData'), 'last-admin-needed.json'), JSON.stringify({ what, message }));
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: '관리자 권한 녹화가 필요합니다', body: message, icon: iconPath('icon.png') });
  n.on('click', showWindow);
  if (!TEST_HIDDEN) n.show();
  lastNotification = n;
}

/** 판 제목 "쇼이치 TK 3 K 5" — HUD 판 끝 값이 없으면 교전 기록으로 근사 */
function gameLabel(g: GameRecord, list: Clip[]): string {
  const est = g.kills == null && g.teamKills == null ? countsFromEngagements(list) : {};
  return gameTitle(characterName(g, store.settings.characterNames), g.kills ?? est.kills, g.teamKills ?? est.teamKills, g.practice);
}

/** 내보내기 기본 파일 이름: "쇼이치 TK 3 K 5 2026-12-08 19-35-51.mp4" (판을 모르면 "클립 …") */
function exportName(c: Clip, ext: string): string {
  const g = store.games.find((x) => inGame(c, x));
  const title = g ? gameLabel(g, store.clips.filter((x) => inGame(x, g))) : '클립';
  const d = new Date(c.startAt);
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
  return `${title} ${stamp}`.replace(/[\\/:*?"<>|]/g, '_') + ext;
}

function inGame(c: Clip, g: GameRecord): boolean {
  return c.endAt >= g.startAt && c.startAt <= (g.endAt ?? Date.now());
}

/** 판 끝: 대기 중 클립을 지금까지 분량으로 저장 → 판 기록 → 알림 → 오래된 사냥/불확실 정리 */
async function endMatch(id: string, endAt: number, reason: string, counts?: { k?: number; tk?: number }, ka?: DetectorMatchKA): Promise<void> {
  const tags = matchTags;
  matchTags = [];
  const g = store.endGame(id, endAt, reason);
  auto.setInMatch(false);
  if (!g) return;
  if (counts?.k != null || counts?.tk != null) store.updateGame(g.id, { kills: counts.k, teamKills: counts.tk });
  fillCharacters();
  send(Events.games, store.games);
  await clips.flushAll().catch(() => undefined);
  // 판 끝 직후 저장된 클립(교전 뒤 여유 구간이 판 끝을 넘는 경우)도 이 판으로 친다
  const gameClips = store.clips.filter((c) => c.startAt <= g.endAt! && c.endAt >= g.startAt);
  notifySession(gameClips, store.games.find((x) => x.id === g.id));
  // 사냥/불확실 클립을 정리하기 전에 센다
  if (ka) sendMatchMetrics(store.games.find((x) => x.id === g.id) ?? g, ka, tags, gameClips);
  await cleanupUncertain();
  await cleanupStorage();
  warnLowSpace();
  void ensurePortraits();
  void applyRecorderSettings(true);
}

/**
 * 녹화 설정(해상도·화질·녹음할 소리·마이크 장치 등)이 바뀌었을 때 녹화 프로그램에 반영한다.
 * 녹화 프로그램은 리플레이 버퍼가 꺼져 있을 때만 설정을 받는다. 예전에는 버퍼가 켜져 있으면 아무 말 없이 넘어가서,
 * 설정 화면에는 바뀐 것으로 보이는데 게임을 끌 때까지 옛 설정으로 녹화됐다 (0.7.0 피드백: 끈 마이크·게임 외 소리가 계속 녹음됨).
 *  - 버퍼가 꺼져 있으면: 바로 반영
 *  - 버퍼가 켜져 있고 판 중이 아니면: 버퍼를 잠깐 껐다 켜서 반영 (버릴 장면이 없음)
 *  - 판 진행 중·저장 대기 중인 클립이 있음·녹화 점검 중: 버퍼를 끄면 방금 장면이 사라지므로 미루고 알린 뒤, 판이 끝나면(대기 클립이 다 저장되면) 반영
 * retry = 미뤄 둔 것을 다시 해 보는 호출 (판 끝·대기 클립 저장 뒤) — 미뤄 둔 것이 없으면 아무것도 안 함
 */
let recorderSettingsDeferred = false;
let recorderSettingsApplying = false;
let recorderSettingsRetry: NodeJS.Timeout | null = null;
async function applyRecorderSettings(retry = false): Promise<void> {
  if (retry && !recorderSettingsDeferred) return;
  if (!recorder.status.connected || !recorder.status.bufferActive) {
    recorderSettingsDeferred = false;
    return recorder.reconfigure(); // 연결 전이면 다음에 버퍼를 켤 때 들어간다
  }
  // clips.busy: 대기 중인 클립뿐 아니라 지금 저장하는 중인 것도 본다 — 저장 도중에 버퍼를 끄면 그 클립이 사라진다
  // finishing: 게임 종료 정리가 버퍼·녹화 프로그램을 끄는 중 — 여기서 버퍼를 껐다 켜면 둘이 엇갈려 버퍼가 켜진 채 남는다
  const isFinishing = (): boolean => auto.status.phase === 'finishing';
  const finishing = isFinishing();
  if (store.openGame() || skippedPractice || clips.busy || recordChecking || recorderSettingsApplying || finishing) {
    if (!recorderSettingsDeferred && !retry && !recorderSettingsApplying) {
      const why = recordChecking ? '녹화 점검이 끝나면' : store.openGame() || skippedPractice ? '이번 판이 끝나면' : '대기 중인 클립을 저장한 뒤';
      send(Events.notice, { level: 'info', message: `바꾼 녹화 설정은 ${why} 적용됩니다 (지금 바꾸면 방금 장면이 녹화에서 사라져서)` });
    }
    recorderSettingsDeferred = true;
    // 판 밖에서 클립 저장만 기다리는 중이면 잠시 뒤 다시 본다 (판 중·점검 중은 끝날 때 부른다)
    if (!store.openGame() && !skippedPractice && !recordChecking && !recorderSettingsRetry) {
      recorderSettingsRetry = setTimeout(() => {
        recorderSettingsRetry = null;
        void applyRecorderSettings(true);
      }, 2000);
    }
    return;
  }
  recorderSettingsDeferred = false;
  recorderSettingsApplying = true;
  const byApp = recorder.bufferStartedByApp;
  try {
    await recorder.stopBuffer();
    await recorder.startBuffer(byApp); // 시작할 때 지금 설정으로 configure 한다
    send(Events.notice, { level: 'info', message: '바꾼 녹화 설정을 적용했습니다 (리플레이 버퍼를 다시 시작함)' });
  } catch (e) {
    // 버퍼를 끈 뒤 다시 켜지 못하면 녹화가 꺼진 채 남는다 — 한 번 더 해 보고, 그래도 안 되면 게임 감시에 다시 준비시킨다
    const reason = (e as Error).message;
    let back = recorder.status.bufferActive;
    if (!back && !isFinishing()) {
      await new Promise<void>((r) => setTimeout(r, 2000));
      if (!isFinishing()) {
        back = recorder.status.bufferActive || (await recorder.startBuffer(byApp).then(() => true, () => false));
      }
    }
    if (back) {
      send(Events.notice, { level: 'info', message: '바꾼 녹화 설정을 적용했습니다 (리플레이 버퍼를 다시 시작함)' });
    } else if (auto.gameRunning && !isFinishing()) {
      send(Events.notice, { level: 'error', message: `바꾼 녹화 설정으로 녹화를 다시 켜지 못했습니다: ${reason} — 다시 준비합니다` });
      recorder.emit('restart-failed');
    } else {
      send(Events.notice, { level: 'error', message: `바꾼 녹화 설정으로 녹화를 다시 켜지 못했습니다: ${reason} — 리플레이 버퍼가 꺼져 있습니다` });
    }
  } finally {
    recorderSettingsApplying = false;
  }
  // 다시 시작하는 사이에 설정을 또 바꿨으면 한 번 더
  if (recorderSettingsDeferred) void applyRecorderSettings(true);
}

/** 이 판 동안 감지기가 보낸 교전 (저장하지 않은 것 포함) — 판 끝 지표용 */
let matchTags: EngagementTag[] = [];

/** 놓친 교전 자동 지표: 판마다 이벤트 1개 (오류 보고에 동의했을 때만 나감, docs/beta-feedback-plan.md 2-0) */
function sendMatchMetrics(g: GameRecord, ka: DetectorMatchKA, tags: EngagementTag[], gameClips: Clip[]): void {
  try {
    const m = buildMatchMetrics({ game: g, ka, tags, clips: gameClips, minPvpScore: store.settings.minPvpScore });
    const rate = sampleRateFor(m);
    const send = rate > 0 && Math.random() < rate;
    console.info(`[metrics] ${metricsSummary(m)} · 보내는 비율 ${rate}${send ? '' : ' (이번 판은 안 보냄)'}`);
    if (!send) return;
    const d = detector.status;
    reportMatchMetrics(m, rate, {
      capture: recorder.status.capture?.active,
      encoder: recorder.status.encoder,
      frameSize: d.frameSize?.split(' ')[0],
      profile: d.profile,
      badgeMode: d.badgeMode,
      detectFps: store.settings.detectFps,
      minPvpScore: store.settings.minPvpScore,
      saveUncertain: store.settings.saveUncertain,
    });
  } catch (e) {
    console.error('[metrics]', e);
  }
}

/** 저장하지 않기로 한 연습 판 (감지기에는 열려 있지만 판 기록은 만들지 않음). 감지기의 판을 로비 복귀 때 닫으려고 기억한다 —
 *  안 닫으면 바로 이어진 일반 판의 시작 이벤트가 오지 않을 수 있다 */
let skippedPractice: { startAt: number } | null = null;

/** 이 시각의 화면이 저장하지 않을 연습 모드인지 (설정 "연습 모드도 저장"이 꺼져 있을 때). 지금 실행 로그만 본다 */
function skipAsPractice(at: number): boolean {
  return !store.settings.savePractice && inPracticeAt(readGameLog(undefined, ['Player.log']), at);
}

/** 판이 열려 있는 동안 게임 로그(Player.log)를 이어 읽어, 판 시작 뒤 로비 복귀가 찍히면 판을 닫는다.
 *  전체화면 게임을 알트탭해 결과 화면을 안 보면 화면 신호(나가기 버튼·로비 시계·HUD 사라짐)가 하나도 안 와서
 *  판이 게임을 끌 때까지 열려 있었다 (2026-12-10). 감지기가 닫으면 끝 시각·K·TK 는 평소처럼 마지막 본게임 화면 기준 */
let logTail: GameLogTail | null = null;
let logLobby: LogEvent[] = [];
let logEnding = false;
async function endMatchFromGameLog(): Promise<void> {
  const game = store.openGame();
  const open = game ?? skippedPractice;
  if (!open) {
    logTail = null;
    logLobby = [];
    return;
  }
  if (logEnding) return;
  logTail ??= new GameLogTail();
  logLobby.push(...logTail.read().filter((e) => e.kind === 'lobby'));
  const at = lobbyReturnAfter(logLobby, open.startAt);
  if (at == null) return;
  logEnding = true;
  try {
    const ended = await detector.endMatch('game_log');
    // 감지기가 판을 몰랐거나(재시작 등) 응답하지 않으면 로그 시각으로 직접 닫는다
    if (!game) {
      if (skippedPractice === open) {
        skippedPractice = null;
        void applyRecorderSettings(true);
      }
    } else if (!ended && store.openGame()?.id === game.id) await endMatch(game.id, at, 'game_log');
  } finally {
    logEnding = false;
  }
}

/** 끝난 판마다 실험체 얼굴을 클립에서 잘라 둔다 (앱 시작·판 끝 뒤). 한 번 실패한 판은 이번 실행 동안 다시 안 함 */
const portraitTried = new Set<string>();
let portraitBusy = false;
async function ensurePortraits(): Promise<void> {
  if (portraitBusy) return;
  portraitBusy = true;
  try {
    const dir = path.join(app.getPath('userData'), 'portraits');
    for (const g of [...store.games].sort((a, b) => b.startAt - a.startAt)) {
      if (g.endAt == null || portraitTried.has(g.id) || (g.portrait && fs.existsSync(g.portrait))) continue;
      portraitTried.add(g.id);
      const samples = portraitCandidates(g, store.clips, (f) => fs.existsSync(f));
      if (!samples.length) continue;
      await fs.promises.mkdir(dir, { recursive: true });
      const out = path.join(dir, `${g.id}.jpg`);
      if (await makePortrait(samples, out).catch(() => false)) {
        store.updateGame(g.id, { portrait: out });
        send(Events.games, store.games);
      }
    }
  } finally {
    portraitBusy = false;
  }
}

/** 실험체를 아직 모르는 판을 게임 로그에서 채운다 (판 시작·끝·앱 시작 때). 바뀐 판이 있으면 true */
function fillCharacters(): boolean {
  const todo = store.games.filter((g) => g.character == null && !g.characterName);
  if (!todo.length) return false;
  const events = readGameLog();
  if (!events.length) return false;
  let changed = false;
  for (const g of todo) {
    const hit = characterFor(events, g.startAt, g.endAt);
    if (!hit) continue;
    store.updateGame(g.id, { character: hit.code, ...(hit.practice ? { practice: true } : {}) });
    changed = true;
  }
  return changed;
}

/** 설정에 따라 오래된·넘치는 사냥/불확실 클립을 휴지통으로 (F9 마커나 PvP 점수가 있는 클립은 건드리지 않음) */
async function cleanupUncertain(): Promise<void> {
  const { uncertainKeepCount: keep, uncertainKeepDays: days } = store.settings;
  if (!keep && !days) return;
  const list = store.clips.filter((c) => isUncertainClip(c) && !isProtectedClip(c)).sort((a, b) => b.startAt - a.startAt);
  const cutoff = days ? Date.now() - days * 86_400_000 : -Infinity;
  const victims = list.filter((c, i) => (keep && i >= keep) || c.endAt < cutoff);
  if (!victims.length) return;
  store.removeClips(victims.map((c) => c.id));
  for (const c of victims) {
    if (c.trimmed && fs.existsSync(c.filePath)) await shell.trashItem(c.filePath).catch(() => undefined);
  }
  statCache.clear();
  send(Events.clips, store.clips.map(toView));
  send(Events.notice, { level: 'info', message: `사냥/불확실 클립 ${victims.length}개를 휴지통으로 보냈습니다 (설정 → 클립 정리)` });
}

function fileSize(file: string): number {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

/** 저장 폴더 드라이브의 남은 공간 (폴더가 아직 없으면 가장 가까운 상위 폴더 기준) */
function freeBytes(dir: string): number | null {
  return driveSpace(dir)?.free ?? null;
}

/** 저장 폴더 드라이브의 남은 공간과 전체 크기 */
function driveSpace(dir: string): { free: number; total: number } | null {
  let d = path.resolve(dir);
  for (;;) {
    try {
      const st = fs.statfsSync(d);
      return { free: st.bavail * st.bsize, total: st.blocks * st.bsize };
    } catch {
      const up = path.dirname(d);
      if (up === d) return null;
      d = up;
    }
  }
}

function storageInfo(): StorageInfo {
  const seen = new Set<string>();
  const space = driveSpace(store.settings.outputDir);
  const info: StorageInfo = { clipCount: store.clips.length, totalBytes: 0, uncertainBytes: 0, keptCount: 0, keptBytes: 0, freeBytes: space?.free ?? null, driveBytes: space?.total ?? null, drive: path.parse(path.resolve(store.settings.outputDir)).root };
  for (const c of store.clips) {
    if (c.kept) info.keptCount++;
    if (seen.has(c.filePath)) continue;
    seen.add(c.filePath);
    const n = fileSize(c.filePath);
    info.totalBytes += n;
    if (isUncertainClip(c)) info.uncertainBytes += n;
    if (c.kept) info.keptBytes += n;
  }
  return info;
}

const gbText = (b: number) => `${(b / GB).toFixed(1)}GB`;
let storageBusy = false;

/**
 * 저장공간 정리: 보관 일수가 지났거나 용량 한도를 넘는 클립을 영구 삭제 (휴지통은 같은 드라이브 공간을 그대로 쓰므로).
 * 보관 표시한 클립과 최근 24시간 안의 클립은 건드리지 않는다. 고르는 규칙은 storagePolicy.ts
 */
async function cleanupStorage(): Promise<void> {
  const { storageLimitGB, clipKeepDays } = store.settings;
  if ((!storageLimitGB && !clipKeepDays) || storageBusy) return;
  storageBusy = true;
  try {
    const now = Date.now();
    const victims = pickStorageVictims(store.clips, (c) => fileSize(c.filePath), {
      limitBytes: storageLimitGB * GB,
      keepDays: clipKeepDays,
      now,
      protectSince: now - 86_400_000,
    });
    if (!victims.length) return;
    const { removed, freedBytes: freed, failed } = await removeClipsPermanently(victims.map((v) => v.clip));
    const why = [victims.some((v) => v.reason === 'age') ? `${clipKeepDays}일 지난 클립` : '', victims.some((v) => v.reason === 'limit') ? `용량 한도 ${storageLimitGB}GB 초과` : ''].filter(Boolean).join(', ');
    if (removed) send(Events.notice, { level: 'info', message: `저장공간 정리: 클립 ${removed}개 영구 삭제, ${gbText(freed)} 확보 (${why})` });
    if (failed.length) send(Events.notice, { level: 'error', message: `저장공간 정리: ${failed.length}개는 지우지 못했습니다 (${failed[0]})` });
  } finally {
    storageBusy = false;
  }
}

const samePath = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

/**
 * 클립 기록과 파일을 영구 삭제 (다른 클립이 같은 파일을 쓰면 기록만). 지우지 못한 파일의 기록은 남긴다.
 * withSource: 클립 기록의 sourcePath(앱이 녹화해 잘라 낸 원본 리플레이)가 아직 남아 있으면 그 파일 하나도 지운다.
 * 이름 패턴·폴더로 찾지 않는다 — 저장 폴더에 사용자가 직접 녹화한 영상이 있을 수 있다
 */
async function removeClipsPermanently(list: Clip[], opts: { withSource?: boolean } = {}): Promise<DeleteClipsResult> {
  let freedBytes = 0;
  let removed = 0;
  const failed: string[] = [];
  // 기록은 끝에 한꺼번에 지운다 (하나씩 지우면 그때마다 store.json 전체를 다시 쓴다). 그동안은 이 목록으로 "이미 지운 클립"을 가린다
  const gone = new Set<string>();
  try {
    for (const clip of list) {
      // 같은 파일을 쓰는 다른 클립이 남아 있으면 기록만 지운다 (목록 안의 클립끼리면 마지막 차례에 파일까지)
      const others = store.clips.filter((c) => c.id !== clip.id && !gone.has(c.id));
      const lastUser = !others.some((c) => samePath(c.filePath, clip.filePath));
      if (lastUser) {
        const size = fileSize(clip.filePath);
        const r = await deleteFileWithRetry(clip.filePath);
        if (!r.deleted && !r.alreadyGone) {
          failed.push(`${path.basename(clip.filePath)}: ${r.error?.message ?? '알 수 없는 오류'}`);
          continue;
        }
        if (r.deleted) freedBytes += size;
      }
      const src = clip.sourcePath;
      if (opts.withSource && src && !clip.sourceDeleted && !samePath(src, clip.filePath) && !others.some((c) => samePath(c.filePath, src) || samePath(c.sourcePath ?? '', src))) {
        const size = fileSize(src);
        const r = await deleteFileWithRetry(src);
        if (r.deleted) freedBytes += size;
        else if (!r.alreadyGone) console.error('[storage] 원본 리플레이 삭제 실패', src, r.error?.message);
      }
      gone.add(clip.id);
      removed++;
      }
  } finally {
    store.removeClips([...gone]);
    statCache.clear();
  }
  for (const f of failed) console.error('[storage] 삭제 실패', f);
  send(Events.clips, store.clips.map(toView));
  return { removed, freedBytes, failed };
}

/**
 * 판 통째 영구 삭제. ★ 보관 클립은 남기고 나머지 클립(과 앱 기록으로 이어진 원본 리플레이)을 지운다.
 * ★ 가 하나도 안 남고 클립도 다 지워진 판은 판 기록(과 앱이 잘라 둔 초상화)까지 지워 빈 카드로 남지 않게 한다.
 * 진행 중인 판은 건너뛴다
 */
async function deleteMatches(reqs: DeleteMatchRequest[]): Promise<DeleteMatchesResult> {
  const open = store.openGame();
  const todo = (Array.isArray(reqs) ? reqs : []).filter((r) => r && Array.isArray(r.clipIds) && !(r.gameId && r.gameId === open?.id));
  const groups = todo.map((r) => {
    const ids = new Set(r.clipIds);
    const list = store.clips.filter((c) => ids.has(c.id));
    // 진행 중인 판의 시간에 걸친 클립은 지우지 않는다 (판 기록 없는 구간으로 잘못 넘어온 경우까지)
    const safe = list.filter((c) => !(open && inGame(c, open)));
    return { gameId: r.gameId, kept: safe.filter((c) => c.kept).length, blocked: safe.length < list.length, victims: safe.filter((c) => !c.kept) };
  });
  const r = await removeClipsPermanently(
    groups.flatMap((g) => g.victims),
    { withSource: true },
  );
  let matchesRemoved = 0;
  const portraitDir = path.join(app.getPath('userData'), 'portraits');
  const left = new Set(store.clips.map((c) => c.id));
  const gameIds: string[] = [];
  for (const g of groups) {
    const allGone = g.victims.every((v) => !left.has(v.id));
    if (g.kept || g.blocked || !allGone) continue;
    matchesRemoved++;
    if (g.gameId) gameIds.push(g.gameId);
  }
  for (const game of store.removeGames(gameIds)) {
    if (game.portrait && samePath(path.dirname(game.portrait), portraitDir)) await deleteFileWithRetry(game.portrait).catch(() => undefined);
  }
  send(Events.games, store.games);
  return { ...r, matchesRemoved, keptLeft: groups.reduce((a, g) => a + g.kept, 0) };
}

/**
 * 파일을 클립보드에 (탐색기·메신저에 Ctrl+V). Electron 의 clipboard 는 파일 목록을 못 넣어서 PowerShell 로 넣는다.
 * 경로는 명령 문자열에 끼우지 않고 환경 변수로 넘긴다 (한글·따옴표가 든 경로도 그대로)
 */
function copyFileToClipboard(file: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', 'Set-Clipboard -LiteralPath $env:RETURNPLAY_COPY_PATH'],
      { windowsHide: true, timeout: 10_000, env: { ...process.env, RETURNPLAY_COPY_PATH: file } },
      (err) => (err ? reject(new Error('클립 파일을 복사하지 못했습니다')) : resolve()),
    );
  });
}

// ---------- 클립 편집: 자르고 이어 붙여 새 파일로 저장 (원본은 읽기만) ----------
let editJob: AbortController | null = null;
/** 편집 저장이 인코딩 단계에 들어갔는지 (그 전은 클립 읽기·저장 위치 고르는 창 — 앱을 끌 때 기다리지 않는다) */
let editEncoding = false;
let lastEdit: string | null = null;

/** 판 진행 중이면 편집 저장을 막는다 — 같은 그래픽카드 인코더·디스크를 나눠 써서 녹화가 끊길 수 있다 */
function editBlocked(): string | null {
  return saveBlockedBy({
    recording: recorder.status.bufferActive,
    inMatch: !!store.openGame() || !!skippedPractice,
    matchKnown: detector.status.running && !detector.status.error,
  });
}

async function editInfo(c: Clip): Promise<EditClipInfo> {
  const m = await probeMedia(c.filePath);
  return { id: c.id, duration: m.duration, width: m.width, height: m.height, fps: m.fps, videoKbps: m.videoKbps, soundsKnown: soundsKnown(c, m.audioStreams) };
}

/** fixedDest: 저장 위치를 묻지 않고 이 파일로 (줄여서 복사용 임시 파일 — 같은 이름이 있으면 덮어쓴다) */
async function editSave(req: EditRequest, fixedDest?: string): Promise<EditResult | null> {
  if (editJob) throw new Error('이미 저장하는 중입니다');
  const why = editBlocked();
  if (why) throw new Error(why);
  if (!EDIT_SIZES.includes(req.size)) throw new Error('저장 크기가 올바르지 않습니다');
  const job = new AbortController();
  editJob = job;
  let stopped: string | null = null;
  let watch: NodeJS.Timeout | undefined;
  try {
    const items = Array.isArray(req.items) ? req.items : [];
    const picked = items.map((it) => {
      const c = store.clips.find((x) => x.id === it.clipId);
      if (!c) throw new Error('목록에서 지워진 클립이 있습니다 — 빼고 다시 저장해 주세요');
      return { it, c };
    });
    const segments = [];
    // 클립마다 ffmpeg 를 띄워 읽는다 — 하나씩 하면 클립이 많을 때 오래 걸리므로 몇 개씩 (순서는 그대로)
    for (let i = 0; i < picked.length; i += 4) {
      const some = await Promise.all(
        picked.slice(i, i + 4).map(async ({ it, c }) => {
          const info = await probeMedia(c.filePath);
          return { file: c.filePath, start: Math.max(0, Number(it.start)), end: Math.min(info.duration, Number(it.end)), info, soundsKnown: soundsKnown(c, info.audioStreams) };
        }),
      );
      segments.push(...some);
    }
    if (!segments.length) throw new Error('저장할 클립이 없습니다');
    if (quitting) return null;
    // E2E 는 저장 대화 상자를 조작할 수 없어 저장 경로를 환경 변수로 넘긴다
    let dest = fixedDest ?? (process.env.CLIP_ASSIST_TEST_EXPORT || null);
    let overwrite = !!fixedDest;
    if (!dest) {
      const last = store.settings.lastExportDir;
      const dir = last && fs.existsSync(last) ? last : app.getPath('videos');
      const first = store.clips.find((x) => x.id === req.items[0].clipId)!;
      const r = await dialog.showSaveDialog(win!, {
        title: '편집한 영상 저장',
        defaultPath: freePath(path.join(dir, exportName(first, ' 편집.mp4'))),
        filters: [{ name: '영상', extensions: ['mp4'] }],
      });
      // 저장 위치를 고르는 동안 앱 종료를 눌렀으면 저장하지 않고 종료를 이어 간다
      if (quitting) {
        setImmediate(() => app.quit());
        return null;
      }
      if (r.canceled || !r.filePath) return null;
      // 확장자를 앱이 붙였으면 그 이름은 저장 창이 "바꾸기"를 묻지 않은 것
      const typed = r.filePath;
      dest = /\.mp4$/i.test(typed) ? typed : `${typed}.mp4`;
      overwrite = dest === typed && fs.existsSync(dest);
      store.updateSettings({ lastExportDir: path.dirname(dest) });
    }
    // 저장하는 동안 판이 시작되면 녹화를 지키려고 멈춘다
    const check = () => {
      stopped ??= editBlocked();
      if (stopped) job.abort();
    };
    check();
    watch = setInterval(check, 1000);
    editEncoding = true;
    const r = await renderEdit({
      segments,
      sounds: Object.fromEntries(SOUND_KEYS.map((k) => [k, req.sounds?.[k] === true])) as EditRequest['sounds'],
      size: req.size,
      dest,
      overwrite,
      protect: store.clips.flatMap((c) => [c.filePath, c.sourcePath]),
      signal: job.signal,
      gentle: recorder.status.bufferActive,
      onProgress: (p) => send(Events.editProgress, p),
    });
    console.info(`[edit] 저장 (${r.encoder}, ${sizeLabel(r.bytes)})`);
    if (!fixedDest) lastEdit = r.path;
    return { path: r.path, bytes: r.bytes };
  } catch (e) {
    if (e instanceof EditCancelled) {
      if (stopped) throw new Error(`저장을 멈췄습니다. ${stopped}`);
      return null;
    }
    throw e;
  } finally {
    clearInterval(watch);
    editJob = null;
    editEncoding = false;
  }
}

// ---------- 녹화 점검 (설정 → 녹화): 5초 녹화해서 화면이 나오는지 보여 줌 ----------
const CHECK_SECONDS = 5;
let recordChecking = false;

/**
 * 게임이 켜져 있으면 지금 녹화(게임 캡처 등) 그대로, 꺼져 있으면 잠깐 모니터 캡처로 바꿔 5초 녹화한다
 * (게임 없이는 게임 캡처가 아무것도 못 찍으므로 — 녹화 프로그램·인코더·저장이 되는지를 대신 확인).
 * 리플레이 버퍼를 저장해 끝 5초만 잘라 userData/record-check 에 두고, 원본 리플레이는 지운다.
 * 판 진행 중에는 하지 않는다 (클립 저장과 겹치지 않게). 끝나면 녹화 프로그램·버퍼를 점검 전 상태로 돌린다
 */
/** 리플레이 원본의 끝 5초에서 게임 트랙(오디오 2번째)과 게임 외 소리 트랙(3번째)이 밀린 채 같은 소리인지 잰다 */
async function measureGameEcho(src: string): Promise<EchoResult | null> {
  const RATE = 8000;
  const track = async (idx: number): Promise<Float32Array | null> => {
    const r = await runToBuffer(['-hide_banner', '-v', 'error', '-sseof', `-${CHECK_SECONDS}`, '-i', src, '-map', `0:a:${idx}`, '-ac', '1', '-ar', String(RATE), '-f', 's16le', '-']);
    return r.code === 0 && r.stdout.length ? pcm16ToFloat(r.stdout) : null;
  };
  const game = await track(1);
  const other = await track(2);
  return game && other ? measureEcho(game, other, RATE) : null;
}

async function recordCheck(): Promise<RecordCheckResult> {
  if (recordChecking) throw new Error('이미 점검 중입니다');
  if (store.openGame()) throw new Error('판 진행 중에는 점검하지 않습니다 — 판이 끝난 뒤(로비에서) 눌러 주세요');
  recordChecking = true;
  const gameOn = auto.gameRunning;
  const wasConnected = recorder.status.connected;
  const wasBuffer = recorder.status.bufferActive;
  const wasByApp = recorder.bufferStartedByApp;
  let startedBuffer = false;
  try {
    if (!gameOn) {
      // 게임 캡처 설정 그대로 버퍼가 돌고 있으면(게임 감시 끔) 잠깐 끄고 모니터 캡처로 바꾼다 — 게임이 없어 버릴 장면도 없음
      if (wasBuffer) await recorder.stopBuffer();
      recorder.captureOverride = 'monitor';
      if (wasConnected) await recorder.reconfigure();
    }
    if (!recorder.status.connected) await recorder.connect();
    if (!recorder.status.connected) throw new Error(`녹화 프로그램을 켜지 못했습니다${recorder.status.error ? `: ${recorder.status.error}` : ''}`);
    if (!recorder.status.bufferActive) {
      await recorder.startBuffer(true);
      startedBuffer = true;
    }
    // 5초 동안 화면 몇 장과 소리 크기를 모은다. 감지기가 화면을 받는 중이면 같은 크기로 받아 감지를 흔들지 않는다
    const base = await recorder.baseSize();
    const size = detector.frameRequestSize ?? { width: 640, height: Math.round((640 * base.height) / base.width / 2) * 2 };
    const frames: string[] = [];
    const peaks: Record<string, number> = {};
    const started = Date.now();
    let nextShot = started + 1000;
    while (Date.now() - started < CHECK_SECONDS * 1000 + 500) {
      for (const [k, m] of Object.entries(recorder.status.meters ?? {})) if (m.updates > 0) peaks[k] = Math.max(peaks[k] ?? -100, m.peakDb);
      if (Date.now() >= nextShot && frames.length < 4) {
        nextShot += 1500;
        const shot = await recorder.captureProgram('jpg', 70, size).catch(() => null);
        if (shot) frames.push(shot.dataUrl);
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    const active = recorder.status.capture?.active ?? (gameOn ? store.settings.captureMode : 'monitor');
    const result: RecordCheckResult = {
      source: gameOn ? 'game' : 'monitor',
      captureLabel: CAPTURE_LABEL[active] ?? active,
      frames,
      videoUrl: null,
      encoder: recorder.status.encoder,
      black: !!recorder.status.capture?.black,
      peaks,
    };
    // 영상: 버퍼를 저장해 끝 5초만
    const dir = path.join(app.getPath('userData'), 'record-check');
    let src: string | null = null;
    try {
      // 클립 저장과 같은 줄에 세운다 (녹화 프로그램에는 저장 요청이 한 번에 하나만 가야 한다)
      src = (await clips.saveReplay()).src;
      await fs.promises.mkdir(dir, { recursive: true });
      // 지난 점검 영상은 지운다 (이 폴더에는 앱이 만든 점검 영상만 있음)
      for (const f of await fs.promises.readdir(dir)) if (/^check-\d+\.mp4$/.test(f)) await deleteFileWithRetry(path.join(dir, f), [300]);
      const out = path.join(dir, `check-${Date.now()}.mp4`);
      await trimTail(src, out, CHECK_SECONDS);
      result.videoUrl = pathToFileURL(out).href;
      // 게임 소리가 게임 외 소리 트랙에도 다시 녹음되는지 (소리를 받아 다시 내보내는 오디오 프로그램) — 둘 다 녹음할 때만
      if (gameOn && store.settings.recordGame && store.settings.recordOther) {
        const echo = await measureGameEcho(src).catch(() => null);
        if (echo && echo.corr >= ECHO_CORR_MIN) result.gameEcho = echo;
      }
    } catch (e) {
      result.videoError = (e as Error).message;
    } finally {
      // 녹화 프로그램이 이번 저장 요청에 돌려준 원본 하나만 지운다
      if (src) void deleteFileWithRetry(src);
    }
    return result;
  } finally {
    recordChecking = false;
    // 점검하는 동안 게임이 켜졌으면 게임 감시가 녹화를 이어 가도록 그대로 둔다
    // (모니터 캡처로 바꿔 둔 채 게임이 켜졌으면 설정한 캡처로 버퍼를 다시 켠다)
    const gameNow = auto.gameRunning;
    const overridden = recorder.captureOverride !== null;
    recorder.captureOverride = null;
    if (startedBuffer && (!gameNow || overridden)) await recorder.stopBuffer().catch(() => undefined);
    if (overridden && recorder.status.connected && !recorder.status.bufferActive) await recorder.reconfigure();
    if (gameNow) {
      if (startedBuffer && overridden && recorder.status.connected && !recorder.status.bufferActive) await recorder.startBuffer(true).catch(() => undefined);
    } else {
      if (wasBuffer && recorder.status.connected && !recorder.status.bufferActive) await recorder.startBuffer(wasByApp).catch(() => undefined);
      if (!wasConnected && recorder.status.connected) await recorder.disconnect();
    }
    updateTrayState();
    void applyRecorderSettings(true); // 점검 중에 바꿔서 미뤄 둔 녹화 설정
  }
}

/** 판정 리포트: 저장 폴더 아래 feedback/report_날짜.md, .json */
function writeFeedbackReport() {
  const now = Date.now();
  const { report, md } = buildFeedbackReport(store.clips, store.games, {
    appVersion: app.getVersion(),
    generatedAt: now,
    minPvpScore: store.settings.minPvpScore,
    detectFps: store.settings.detectFps,
    badgeMode: detector.status.badgeMode,
    frameSize: detector.status.frameSize,
    profile: detector.status.profile,
  });
  if (!report.entries.length) throw new Error('아직 남긴 판정이 없습니다. 영상 위 ✓ / ✗ / ＋ 버튼으로 먼저 표시하세요');
  const dir = path.join(store.settings.outputDir, 'feedback');
  fs.mkdirSync(dir, { recursive: true });
  const d = new Date(now);
  const p2 = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
  const mdPath = path.join(dir, `report_${stamp}.md`);
  const jsonPath = path.join(dir, `report_${stamp}.json`);
  fs.writeFileSync(mdPath, md, 'utf8');
  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2), 'utf8');
  return { entries: report.entries.length, mdPath, jsonPath };
}

/** 판 끝: 저장 드라이브 남은 공간이 기준보다 적으면 경고만 (지우지 않음) */
function warnLowSpace(): void {
  const limit = store.settings.lowSpaceWarnGB;
  const free = freeBytes(store.settings.outputDir);
  if (!limit || free === null || free >= limit * GB) return;
  const drive = path.parse(path.resolve(store.settings.outputDir)).root;
  const message = `저장 드라이브(${drive}) 남은 공간이 ${gbText(free)}입니다 (경고 기준 ${limit}GB). 설정 → 저장공간에서 정리하세요.`;
  send(Events.notice, { level: 'error', message });
  if (IS_TEST) fs.writeFileSync(path.join(app.getPath('userData'), 'last-low-space.json'), JSON.stringify({ free, limit }));
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: '저장공간 부족', body: message, icon: iconPath('icon.png') });
  n.on('click', showWindow);
  if (!TEST_HIDDEN) n.show();
  lowSpaceNotification = n;
}
let lowSpaceNotification: Notification | null = null;

/**
 * 설정·클립 목록 파일(store.json) 저장 실패 — 주로 앱 데이터가 있는 드라이브가 가득 찬 경우.
 * 저장 폴더와 다른 드라이브일 수 있어 warnLowSpace 로는 안 잡힌다. 실패가 시작될 때와 풀릴 때 한 번씩만 알린다
 */
function onStoreSaveState(err: NodeJS.ErrnoException | null): void {
  if (!err) {
    send(Events.notice, { level: 'info', message: '설정·클립 목록을 다시 저장했습니다.' });
    return;
  }
  const drive = path.parse(app.getPath('userData')).root;
  const full = err.code === 'ENOSPC';
  // 디스크가 가득 찬 것은 사용자 PC 사정이라 오류로 보내지 않는다. 그 밖의 실패(권한·잠김)는 원인을 알아야 한다
  if (!full) reportError(err, { source: 'store-save' });
  const message = full
    ? `${drive} 드라이브에 빈 공간이 없어 설정·클립 목록을 저장하지 못했습니다. 공간을 비우면 자동으로 다시 저장합니다. 그 전에 앱을 끄면 방금 판·클립이 목록에서 빠질 수 있습니다 (영상 파일은 남습니다).`
    : `설정·클립 목록을 저장하지 못했습니다 (${err.code ?? err.message}). 자동으로 다시 시도합니다. 그 전에 앱을 끄면 방금 판·클립이 목록에서 빠질 수 있습니다 (영상 파일은 남습니다).`;
  send(Events.notice, { level: 'error', message });
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: full ? '저장 공간이 없습니다' : '설정 저장 실패', body: message, icon: iconPath('icon.png') });
  n.on('click', showWindow);
  if (!TEST_HIDDEN) n.show();
  storeSaveNotification = n;
}
let storeSaveNotification: Notification | null = null;

// ---------- 새 버전 알림 + 앱 안 업데이트 (알려 주고, 사용자가 누르면 받아서 설치. 몰래 설치하지 않음, docs/decisions.md 2026-12-14) ----------
/** 앱을 켠 뒤 첫 확인까지. 켜자마자 게임을 켜는 사람이 많아, 게임 전에 알림이 뜨도록 바로 확인한다 (docs/decisions.md 2026-12-14) */
const UPDATE_FIRST_CHECK_MS = 3_000;
/** 첫 확인을 못 했을 때(PC 를 막 켜서 인터넷이 아직 안 붙음 등) 다시 해 볼 간격 */
const UPDATE_RETRY_MS = [30_000, 5 * 60_000];
const UPDATE_INTERVAL_MS = 6 * 3600_000;
/** 마지막으로 확인한 더 높은 버전 (실패하면 이전 값 유지) */
let latestUpdate: UpdateInfo | null = null;
let updateChecking = false;
let updateNotification: Notification | null = null;

/** 지금 버전. 개발판에서만 CLIP_ASSIST_FAKE_VERSION=0.3.0 처럼 낮춰서 배너를 볼 수 있다 */
function currentVersion(): string {
  const fake = app.isPackaged ? undefined : process.env.CLIP_ASSIST_FAKE_VERSION;
  return fake && parseVersion(fake) ? fake.trim().replace(/^v/, '') : app.getVersion();
}

/** 배너에 띄울 새 버전 ([나중에] 누른 버전 이하·확인 꺼짐이면 null) */
function updateNotice(): UpdateNotice | null {
  const u = latestUpdate;
  const s = store?.settings;
  if (!u || !s?.checkUpdates) return null;
  if (s.dismissedUpdate && compareVersions(u.version, s.dismissedUpdate) <= 0) return null;
  return noticeOf(u);
}
const noticeOf = (u: UpdateInfo): UpdateNotice => ({ version: u.version, url: u.url, canInstall: !!u.installer });

/** 개발판에서만: 공개 릴리스가 없을 때도 시험하도록 확인 주소를 바꿀 수 있다 (가짜 목록) */
function fetchUpdate(): Promise<UpdateInfo | null> {
  const api = app.isPackaged ? undefined : process.env.CLIP_ASSIST_RELEASES_URL;
  return checkForUpdate(currentVersion(), 10_000, api || undefined);
}

/** 설정 → 앱 정보의 확인 버튼: 자동 확인이 꺼져 있거나 [나중에] 를 누른 버전이어도 알려 준다. 실패는 화면에만 (오류 보고 안 보냄) */
async function checkUpdateNow(): Promise<UpdateNotice | null> {
  latestUpdate = await fetchUpdate();
  send(Events.update, updateNotice());
  return latestUpdate && noticeOf(latestUpdate);
}

/** GitHub 릴리스 목록 확인. 테스트·꺼짐이면 안 하고, 실패(오프라인·GitHub 제한)는 조용히 넘어간다 (오류 보고도 안 보냄). 확인을 못 했으면 false */
async function runUpdateCheck(): Promise<boolean> {
  if (IS_TEST || !store.settings.checkUpdates || updateChecking) return true;
  updateChecking = true;
  try {
    latestUpdate = await fetchUpdate();
  } catch (e) {
    console.info('[update] 확인 못 함:', (e as Error).message);
    return false;
  } finally {
    updateChecking = false;
  }
  send(Events.update, updateNotice());
  maybeNotifyUpdate();
  return true;
}

/** 앱을 켠 직후의 첫 확인. 못 했으면 조금 뒤 다시 해 본다 (그 뒤로는 6시간마다 하는 확인에 맡김) */
async function firstUpdateCheck(retries = UPDATE_RETRY_MS): Promise<void> {
  if ((await runUpdateCheck()) || !retries.length) return;
  setTimeout(() => void firstUpdateCheck(retries.slice(1)), retries[0]).unref();
}

/** 창이 트레이에 숨어 있으면 윈도우 알림 한 번 (같은 버전은 한 번만). 게임 중이면 다음 기회(게임 감시 상태가 바뀔 때)로 */
function maybeNotifyUpdate(): void {
  const u = updateNotice();
  if (!u || store.settings.notifiedUpdate === u.version) return;
  if (auto.gameRunning || store.openGame()) return;
  // 창이 보이면 배너로 충분 — 이 버전은 알린 것으로 친다
  if (!win || !win.isVisible()) {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title: `새 버전 ${u.version} 가 나왔어요`, body: '눌러서 ReturnPlay 를 열고 [지금 업데이트] 를 누르면 앱이 받아서 설치합니다.', icon: iconPath('icon.png') });
    n.on('click', showWindow);
    n.show();
    updateNotification = n; // 가비지 컬렉션되면 클릭 이벤트가 사라짐
  }
  store.updateSettings({ notifiedUpdate: u.version });
}

// ----- 앱 안 업데이트: 받기 → 크기·SHA-256 확인 → (판이 없을 때) 설치 파일을 조용히 실행하고 앱 종료 → 설치가 끝나면 앱이 다시 켜짐 -----
const UPDATE_DIR = path.join(app.getPath('temp'), 'ReturnPlay-update');
let updateProgress: UpdateProgress = { state: 'idle', version: '', received: 0, total: 0 };
/** 받아서 확인까지 끝난 설치 파일 */
let updateFile: { version: string; path: string } | null = null;

function setUpdateProgress(p: UpdateProgress): void {
  updateProgress = p;
  send(Events.updateProgress, p);
}

/** 판이 진행 중이거나 게임이 켜져 있으면 설치하지 않는다 (녹화가 끊기고 판 기록이 잘림) */
const updateBlockedByGame = () => auto.gameRunning || !!store.openGame();

/** [지금 업데이트]: 받아 둔 파일이 있으면 바로 설치, 없으면 받고 나서 설치 */
async function startUpdateInstall(): Promise<void> {
  const u = latestUpdate;
  if (!u?.installer) {
    if (u && isReleasePage(u.url)) await shell.openExternal(u.url);
    return;
  }
  if (updateProgress.state === 'downloading' || updateProgress.state === 'installing') return;
  if (updateFile?.version === u.version && fs.existsSync(updateFile.path)) return runUpdateInstaller(u.version, updateFile.path);
  const total = u.installer.size;
  setUpdateProgress({ state: 'downloading', version: u.version, received: 0, total });
  try {
    await cleanInstallers(UPDATE_DIR, u.installer.name);
    const file = await downloadInstaller(u.installer, UPDATE_DIR, {
      userAgent: `ReturnPlay/${currentVersion()}`,
      onProgress: (received) => setUpdateProgress({ state: 'downloading', version: u.version, received, total }),
    });
    updateFile = { version: u.version, path: file };
  } catch (e) {
    console.info('[update] 받지 못함:', (e as Error).message);
    setUpdateProgress({ state: 'error', version: u.version, received: 0, total, error: (e as Error).message });
    return;
  }
  runUpdateInstaller(u.version, updateFile.path);
}

/** 설치 파일 실행: /S 조용히, --updated 덮어 설치(바로가기·관리자 작업 유지), --force-run 끝나면 앱 다시 켜기. 설치 위치는 설치 파일이 레지스트리에서 읽는다 */
function runUpdateInstaller(version: string, file: string): void {
  const total = updateProgress.total;
  if (updateBlockedByGame()) {
    setUpdateProgress({ state: 'ready', version, received: total, total });
    send(Events.notice, { level: 'info', message: `새 버전 ${version} 을 받아 두었습니다. 게임이 끝난 뒤 위쪽 [설치하고 다시 켜기] 를 눌러 주세요` });
    return;
  }
  if (!app.isPackaged) {
    // 개발판은 설치본을 건드리지 않는다 (받기·확인까지만 시험)
    setUpdateProgress({ state: 'ready', version, received: total, total });
    send(Events.notice, { level: 'info', message: `개발판에서는 설치하지 않습니다. 받은 파일: ${file}` });
    return;
  }
  setUpdateProgress({ state: 'installing', version, received: total, total });
  try {
    const child = spawn(file, ['/S', '--updated', '--force-run'], { detached: true, stdio: 'ignore' });
    child.on('error', (e) => {
      console.info('[update] 설치 파일 실행 실패:', e.message);
      setUpdateProgress({ state: 'error', version, received: 0, total, error: '설치 파일을 실행하지 못했습니다' });
    });
    child.unref();
    // 설치 파일이 떴으면 앱을 끈다 (클립 저장 마무리는 before-quit 가 기다림). 설치가 끝나면 설치 파일이 앱을 다시 켠다
    child.once('spawn', () => setTimeout(quitApp, 500));
  } catch (e) {
    console.info('[update] 설치 파일 실행 실패:', (e as Error).message);
    setUpdateProgress({ state: 'error', version, received: 0, total, error: '설치 파일을 실행하지 못했습니다' });
  }
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#14161a',
    title: APP_NAME,
    icon: iconPath('icon.png'),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      ...(TEST_HIDDEN ? { backgroundThrottling: false } : {}),
    },
  });
  win.setMenuBarVisibility(false);
  // 앱 화면은 다른 주소로 옮겨 가지 않는다: 창에 파일을 끌어다 놓으면 그 파일로 바뀌고, 그 페이지가 앱 기능(window.api)을 쓸 수 있게 된다
  const wc = win.webContents;
  wc.on('will-navigate', (e, url) => {
    if (url !== wc.getURL()) e.preventDefault();
  });
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  void win.loadFile(path.join(__dirname, '../renderer/index.html'));
  win.once('ready-to-show', () => {
    if (!TEST_HIDDEN && (!START_HIDDEN || shownOnce)) win?.show();
    shownOnce = true;
  });
  // 닫기(X) = 트레이에 최소화 / 종료 / 취소 창 (트레이 메뉴 "종료"는 확인 없이 종료)
  win.on('close', (e) => {
    if (quitting || !tray) return;
    e.preventDefault();
    void confirmQuit();
  });
  win.on('closed', () => {
    win = null;
  });
}

let shownOnce = false;

/** 설정 변경 반영 (렌더러 저장 버튼, 트레이 메뉴 공용) */
function applySettings(patch: Partial<Settings>): void {
  const prev = { ...store.settings };
  store.updateSettings(sanitize(patch));
  const s = store.settings;
  if (s.hotkey !== prev.hotkey) registerHotkey(s.hotkey);
  if (s.detectLog !== prev.detectLog || s.saveSpectate !== prev.saveSpectate) detector.reconfigure();
  if (s.barColors !== prev.barColors || JSON.stringify(s.barCustomColors) !== JSON.stringify(prev.barCustomColors)) detector.updateBarColors();
  if (s.launchAtLogin !== prev.launchAtLogin) applyLoginItem();
  if (prev.recorderAdmin && !s.recorderAdmin) void removeAdminTask();
  if (s.checkUpdates !== prev.checkUpdates) {
    send(Events.update, updateNotice()); // 끄면 배너도 숨김
    if (s.checkUpdates) void runUpdateCheck();
  }
  if (s.uncertainKeepCount !== prev.uncertainKeepCount || s.uncertainKeepDays !== prev.uncertainKeepDays) void cleanupUncertain();
  if (s.storageLimitGB !== prev.storageLimitGB || s.clipKeepDays !== prev.clipKeepDays) void cleanupStorage();
  if (s.autoGame !== prev.autoGame || s.gameProcess !== prev.gameProcess) {
    void auto.apply();
  }
  if (
    s.captureMode !== prev.captureMode ||
    s.autoSkipWindow !== prev.autoSkipWindow ||
    s.recordMic !== prev.recordMic ||
    s.micMono !== prev.micMono ||
    s.micDevice !== prev.micDevice ||
    s.recordGame !== prev.recordGame ||
    s.recordOther !== prev.recordOther ||
    s.videoBitrateKbps !== prev.videoBitrateKbps ||
    s.recordResolution !== prev.recordResolution ||
    s.recordFps !== prev.recordFps ||
    s.recordQuality !== prev.recordQuality ||
    s.maxClipSeconds !== prev.maxClipSeconds ||
    s.gameProcess !== prev.gameProcess ||
    s.outputDir !== prev.outputDir
  ) {
    void applyRecorderSettings();
  }
  if (s.gameVolume !== prev.gameVolume || s.otherVolume !== prev.otherVolume || s.micVolume !== prev.micVolume || s.micGateDb !== prev.micGateDb) {
    void recorder.applyVolumes();
  }
  if (s.detectEnabled !== prev.detectEnabled || s.pythonPath !== prev.pythonPath || s.autoGame !== prev.autoGame) {
    void detector.stop().then(() => {
      if (shouldDetect()) detector.start();
    });
  }
  updateTray();
  send(Events.settings, s);
}

/** "관리자 권한으로 녹화"를 껐을 때: 등록해 둔 작업을 지운다 (남겨 두면 확인 창 없이 관리자 권한으로 실행되는 항목이 계속 남는다) */
async function removeAdminTask(): Promise<void> {
  if (IS_TEST) return;
  const task = new TaskElevation(taskRecordFile());
  if (!task.hasRecord()) return;
  const ok = await task.unregister().catch(() => false);
  // 그 사이 다시 켰으면 다음 녹화 시작 때 새로 등록된다
  if (!ok) send(Events.notice, { level: 'error', message: '관리자 권한 녹화용 작업을 지우지 못했습니다 (확인 창에서 취소). 설정을 켰다가 다시 끄면 다시 시도합니다.' });
}

/** 게임 감시 모드에서는 게임이 떠 있을 때만 감지 */
function shouldDetect(): boolean {
  return store.settings.detectEnabled && (!auto.controlsDetector || auto.gameRunning);
}

function setupIpc(): void {
  /** 개발용 메뉴(배지 보정·숫자 본보기·ROI 확인)의 기능 — 화면이 준 경로·데이터를 그대로 쓰므로 개발판에서만 받는다 */
  const devOnly = <A extends unknown[], R>(fn: (...args: A) => R) => (...args: A): R => {
    if (!DEV) throw new Error('개발판에서만 쓸 수 있는 기능입니다');
    return fn(...args);
  };
  ipcMain.handle(Invoke.getState, () => state());
  ipcMain.handle(Invoke.quitApp, () => quitApp());
  ipcMain.handle(Invoke.restartApp, () => restartApp());
  ipcMain.handle(Invoke.hideToTray, () => win?.hide());
  ipcMain.handle(Invoke.reportError, (_e, err: { message: string; stack?: string; kind: string }) => reportRendererError(err));
  ipcMain.handle(Invoke.openFeedback, async () => {
    const url = feedbackUrl();
    if (url) await shell.openExternal(url);
  });
  ipcMain.handle(Invoke.openUpdate, async () => {
    const u = latestUpdate;
    if (u && isReleasePage(u.url)) await shell.openExternal(u.url);
  });
  ipcMain.handle(Invoke.installUpdate, () => startUpdateInstall());
  ipcMain.handle(Invoke.appVersion, () => versionLabel(currentVersion(), app.isPackaged, __BUILD_INFO__));
  ipcMain.handle(Invoke.checkUpdateNow, () => checkUpdateNow());
  ipcMain.handle(Invoke.openAppLink, async (_e, link: AppLink) => {
    if (Object.hasOwn(APP_LINKS, link)) await shell.openExternal(APP_LINKS[link]);
  });
  ipcMain.handle(Invoke.dismissUpdate, () => {
    const u = updateNotice();
    if (u) store.updateSettings({ dismissedUpdate: u.version });
    send(Events.update, null);
    // 받아 뒀거나 실패한 상태였으면 배너도 같이 내린다 (받아 둔 파일은 남겨 두고, 설정 → 앱 정보에서 다시 시작할 수 있음)
    if (updateProgress.state === 'ready' || updateProgress.state === 'error') setUpdateProgress({ state: 'idle', version: '', received: 0, total: 0 });
  });
  ipcMain.handle(Invoke.connectRecorder, () => connectRecorder());
  ipcMain.handle(Invoke.disconnectRecorder, () => recorder.disconnect());
  ipcMain.handle(Invoke.startBuffer, () => recorder.startBuffer(false));
  ipcMain.handle(Invoke.stopBuffer, async () => {
    // 열린 교전 구간을 먼저 닫고, 대기 중인 클립은 버퍼가 꺼지기 전에 지금까지 분량으로 저장
    await detector.flush();
    await clips.flushAll();
    await recorder.stopBuffer();
  });
  ipcMain.handle(Invoke.mark, () => clips.mark());
  ipcMain.handle(Invoke.updateSettings, (_e, patch: Partial<Settings>) => {
    applySettings(patch);
    return state();
  });
  ipcMain.handle(Invoke.chooseOutputDir, async () => {
    const r = await dialog.showOpenDialog(win!, {
      defaultPath: store.settings.outputDir,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    store.updateSettings({ outputDir: r.filePaths[0] });
    return r.filePaths[0];
  });
  ipcMain.handle(Invoke.deleteClip, async (_e, id: string, deleteFile: boolean) => {
    const removed = store.removeClip(id);
    if (removed && deleteFile && removed.trimmed && fs.existsSync(removed.filePath)) {
      await shell.trashItem(removed.filePath).catch(() => undefined);
    }
    statCache.clear();
    send(Events.clips, store.clips.map(toView));
  });
  ipcMain.handle(Invoke.setClipKept, (_e, id: string, kept: boolean) => {
    store.updateClip(id, { kept: !!kept });
    send(Events.clips, store.clips.map(toView));
  });
  ipcMain.handle(Invoke.storageInfo, () => storageInfo());
  ipcMain.handle(Invoke.listMics, () => listMics());
  ipcMain.handle(Invoke.setClipFeedback, (_e, id: string, feedback: ClipFeedback[]) => {
    const ok = (f: ClipFeedback) => ['confirm', 'reject', 'missed'].includes(f?.kind) && Number.isFinite(f.at);
    store.updateClip(id, { feedback: (Array.isArray(feedback) ? feedback : []).filter(ok) });
    send(Events.clips, store.clips.map(toView));
  });
  ipcMain.handle(Invoke.deleteClipsPermanently, async (_e, ids: string[]) => {
    const want = new Set(Array.isArray(ids) ? ids : []);
    const list = store.clips.filter((c) => want.has(c.id));
    const r = await removeClipsPermanently(list);
    if (r.failed.length) send(Events.notice, { level: 'error', message: `${r.failed.length}개는 지우지 못했습니다 (${r.failed[0]})` });
    return r;
  });
  ipcMain.handle(Invoke.deleteMatches, async (_e, list: DeleteMatchRequest[]) => {
    const r = await deleteMatches(list);
    if (r.failed.length) send(Events.notice, { level: 'error', message: `${r.failed.length}개는 지우지 못했습니다 (${r.failed[0]})` });
    return r;
  });
  ipcMain.handle(Invoke.recordCheck, () => recordCheck());
  ipcMain.handle(Invoke.setGameCharacter, (_e, gameId: string, name: string) => {
    const g = store.games.find((x) => x.id === gameId);
    if (!g) return;
    const v = String(name ?? '').trim().slice(0, 30);
    store.updateGame(g.id, { characterName: v || undefined });
    // 번호를 아는 판이면 그 번호의 이름으로도 기억 → 같은 실험체의 다른 판·다음 판에도 쓰임
    if (g.character != null && v) {
      const names = { ...(store.settings.characterNames ?? {}), [String(g.character)]: v };
      store.updateSettings({ characterNames: names });
      for (const x of store.games) if (x.character === g.character && x.characterName === v) store.updateGame(x.id, { characterName: undefined });
      send(Events.settings, store.settings);
    }
    send(Events.games, store.games);
  });
  ipcMain.handle(Invoke.feedbackReport, () => {
    const r = writeFeedbackReport();
    if (!IS_TEST) shell.showItemInFolder(r.mdPath); // 테스트는 탐색기 창을 띄우지 않는다
    return r;
  });
  ipcMain.handle(Invoke.revealClip, (_e, id: string) => {
    const c = store.clips.find((x) => x.id === id);
    if (c) shell.showItemInFolder(c.filePath);
  });
  ipcMain.handle(Invoke.exportClip, async (_e, id: string): Promise<string | null> => {
    const c = store.clips.find((x) => x.id === id);
    if (!c) throw new Error('클립을 찾지 못했습니다');
    if (!fs.existsSync(c.filePath)) throw new Error('클립 파일이 없습니다 (지워졌거나 옮겨짐)');
    const ext = path.extname(c.filePath) || '.mp4';
    // E2E 는 저장 대화 상자를 조작할 수 없어 저장 경로를 환경 변수로 넘긴다
    let target = process.env.CLIP_ASSIST_TEST_EXPORT || null;
    if (!target) {
      const dir = store.settings.lastExportDir && fs.existsSync(store.settings.lastExportDir) ? store.settings.lastExportDir : app.getPath('videos');
      const r = await dialog.showSaveDialog(win!, {
        title: '클립 내보내기',
        defaultPath: path.join(dir, exportName(c, ext)),
        filters: [{ name: '영상', extensions: [ext.slice(1)] }],
      });
      if (r.canceled || !r.filePath) return null;
      target = r.filePath;
      store.updateSettings({ lastExportDir: path.dirname(target) });
    }
    if (path.resolve(target).toLowerCase() === path.resolve(c.filePath).toLowerCase()) return target; // 같은 파일
    await fs.promises.copyFile(c.filePath, target);
    return target;
  });
  ipcMain.handle(Invoke.copyClipFile, async (_e, id: string): Promise<void> => {
    const c = store.clips.find((x) => x.id === id);
    if (!c) throw new Error('클립을 찾지 못했습니다');
    if (!fs.existsSync(c.filePath)) throw new Error('클립 파일이 없습니다 (지워졌거나 옮겨짐)');
    await copyFileToClipboard(c.filePath);
  });
  // 메신저 용량 제한에 맞게 줄인 사본을 임시 폴더에 만들어 복사한다 (원본 클립은 그대로)
  ipcMain.handle(Invoke.copyClipSmall, async (_e, id: string, mb: number): Promise<{ bytes: number; shrunk: boolean } | null> => {
    const c = store.clips.find((x) => x.id === id);
    if (!c) throw new Error('클립을 찾지 못했습니다');
    if (!fs.existsSync(c.filePath)) throw new Error('클립 파일이 없습니다 (지워졌거나 옮겨짐)');
    const size = EDIT_SIZES.find((s) => s !== 'original' && s === mb);
    if (size === undefined || size === 'original') throw new Error('줄일 크기가 올바르지 않습니다');
    const bytes = fs.statSync(c.filePath).size;
    if (bytes <= limitBytes(size)) {
      await copyFileToClipboard(c.filePath);
      return { bytes, shrunk: false };
    }
    const dir = path.join(app.getPath('temp'), 'ReturnPlay-copy');
    fs.mkdirSync(dir, { recursive: true });
    // 예전에 만든 사본은 하루가 지나면 지운다 (방금 복사한 것은 붙여 넣을 때까지 있어야 한다)
    for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f);
      try {
        if (Date.now() - fs.statSync(p).mtimeMs > 24 * 3600_000) fs.rmSync(p, { force: true });
      } catch {
        // 다른 프로그램이 잡고 있으면 다음에
      }
    }
    const r = await editSave(
      { items: [{ clipId: c.id, start: 0, end: Number.MAX_SAFE_INTEGER }], sounds: { game: true, other: true, mic: true }, size },
      path.join(dir, exportName(c, ` ${size}MB.mp4`)),
    );
    if (!r) return null;
    await copyFileToClipboard(r.path);
    return { bytes: r.bytes, shrunk: true };
  });
  // 클립을 창 밖(탐색기·메신저)으로 끌어다 놓기
  ipcMain.on(Invoke.dragClip, (e, id: string) => {
    const c = store.clips.find((x) => x.id === id);
    if (!c || !fs.existsSync(c.filePath)) return;
    const icon = nativeImage.createFromPath(iconPath('icon.png')).resize({ width: 48 });
    if (icon.isEmpty()) return; // 아이콘이 비면 startDrag 가 던진다
    e.sender.startDrag({ file: c.filePath, icon });
  });

  ipcMain.handle(Invoke.editProbe, async (_e, ids: string[]): Promise<EditClipInfo[]> => {
    const list = store.clips.filter((c) => ids.includes(c.id));
    const out: EditClipInfo[] = [];
    // 클립마다 ffmpeg 를 띄우므로 많이 골랐을 때 한꺼번에 뜨지 않게 몇 개씩
    for (let i = 0; i < list.length; i += 4) {
      const some = await Promise.all(list.slice(i, i + 4).map((c) => editInfo(c).catch((e) => (console.warn('[edit]', (e as Error).message), null))));
      out.push(...some.filter((x): x is EditClipInfo => !!x));
    }
    return out;
  });
  ipcMain.handle(Invoke.editAudio, (_e, id: string, from: number, seconds: number) => {
    const c = store.clips.find((x) => x.id === id);
    if (!c) throw new Error('클립을 찾지 못했습니다');
    return previewAudio(c.filePath, Number(from) || 0, Number(seconds) || 0);
  });
  ipcMain.handle(Invoke.editSave, (_e, req: EditRequest) => editSave(req));
  ipcMain.handle(Invoke.editCancel, () => editJob?.abort());
  ipcMain.handle(Invoke.editBlocked, () => editBlocked());
  ipcMain.handle(Invoke.editReveal, () => {
    if (lastEdit && !IS_TEST) shell.showItemInFolder(lastEdit);
  });

  // Electron 43 부터 defaultPath 없는 열기 창은 늘 다운로드 폴더에서 열린다 → 마지막으로 고른 폴더(없으면 클립 폴더)를 넘긴다
  let lastPickedDir: string | undefined;
  const pickStartDir = (): string | undefined =>
    [lastPickedDir, store.settings.outputDir].find((d): d is string => !!d && fs.existsSync(d));
  const rememberPicked = (file: string | undefined): void => {
    if (file) lastPickedDir = path.dirname(file);
  };

  // ---- ROI 확인 ----
  ipcMain.handle(Invoke.captureFrame, devOnly(async (): Promise<FrameImage> => {
    const { dataUrl, sceneName } = await recorder.captureProgram('png');
    return { dataUrl, label: sceneName };
  }));
  ipcMain.handle(Invoke.openImageFile, devOnly(async (): Promise<FrameImage | null> => {
    const r = await dialog.showOpenDialog(win!, {
      defaultPath: pickStartDir(),
      properties: ['openFile'],
      filters: [{ name: '이미지', extensions: ['png', 'jpg', 'jpeg'] }],
    });
    const file = r.filePaths[0];
    if (r.canceled || !file) return null;
    rememberPicked(file);
    const mime = /\.png$/i.test(file) ? 'image/png' : 'image/jpeg';
    return { dataUrl: `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`, label: path.basename(file) };
  }));
  ipcMain.handle(Invoke.getRois, (_e, w: number, h: number) => roisFor(w, h));

  // ---- K/A 숫자 본보기 ----
  ipcMain.handle(Invoke.digitCollection, () => detector.digitCollection());
  ipcMain.handle(Invoke.buildDigitTemplates, devOnly((_e: unknown, labels: Record<number, number | null>) => detector.buildTemplates(labels)));
  ipcMain.handle(Invoke.resetDigitCollection, devOnly(() => detector.resetCollection()));
  // ---- 배지 보정 (녹화본) ----
  ipcMain.handle(Invoke.calibStatus, () => calib.status());
  ipcMain.handle(Invoke.calibOpenVideo, devOnly(async () => {
    // E2E(scripts/e2e-calib.mjs)는 파일 선택 창을 조작할 수 없어 경로를 환경 변수로 넘긴다
    if (process.env.CLIP_ASSIST_TEST_VIDEO) return calib.openVideo(process.env.CLIP_ASSIST_TEST_VIDEO);
    const r = await dialog.showOpenDialog(win!, {
      title: '배지 보정용 녹화본',
      defaultPath: pickStartDir(),
      properties: ['openFile'],
      filters: [
        { name: '영상', extensions: ['mp4', 'mkv', 'mov', 'webm', 'flv', 'ts', 'm4v'] },
        { name: '모든 파일', extensions: ['*'] },
      ],
    });
    const file = r.filePaths[0];
    if (r.canceled || !file) return null;
    rememberPicked(file);
    return calib.openVideo(file);
  }));
  ipcMain.handle(Invoke.calibSaveMarks, devOnly((_e: unknown, file: string, marks: number[]) => calib.saveMarks(file, marks)));
  ipcMain.handle(Invoke.calibAnalyze, devOnly((_e: unknown, file: string, marks: number[]) => calib.analyze(file, marks)));
  ipcMain.handle(Invoke.calibApply, devOnly(async (_e: unknown, file: string, marks: number[]) => {
    await calib.analyze(file, marks, true);
    detector.reconfigure(); // 다음 프레임 전에 새 기준을 읽는다
    return calib.status();
  }));
  ipcMain.handle(Invoke.calibReset, devOnly(() => {
    const s = calib.reset();
    detector.reconfigure();
    return s;
  }));
  ipcMain.handle(Invoke.calibCancel, () => calib.cancel());
  ipcMain.handle(Invoke.saveRoiCheck, devOnly((_e: unknown, overlayPng: string, rawPng: string) => {
    const dir = path.join(app.getPath('userData'), 'roi-check');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '_');
    const decode = (u: string) => Buffer.from(u.replace(/^data:image\/\w+;base64,/, ''), 'base64');
    const overlayPath = path.join(dir, `roi_${stamp}.png`);
    fs.writeFileSync(overlayPath, decode(overlayPng));
    fs.writeFileSync(path.join(dir, `raw_${stamp}.png`), decode(rawPng));
    return overlayPath;
  }));
}

/** 맞춤 체력바 색: 아는 칸만, 0~255 정수 RGB 만 남긴다 */
function sanitizeBarColors(v: unknown): Settings['barCustomColors'] {
  const out: NonNullable<Settings['barCustomColors']> = {};
  if (!v || typeof v !== 'object') return out;
  for (const k of BAR_COLOR_KEYS) {
    const c = (v as Record<string, unknown>)[k];
    if (Array.isArray(c) && c.length === 3 && c.every((x) => Number.isFinite(Number(x)))) {
      out[k] = c.map((x) => Math.min(255, Math.max(0, Math.round(Number(x))))) as Rgb;
    }
  }
  return out;
}

/** 화면(설정 창)이 바꿀 수 있는 켜고 끄는 설정. 여기와 아래 sanitize 에 없는 키는 받지 않는다 */
const BOOL_SETTINGS = ['recorderAdmin', 'recordGame', 'recordOther', 'recordMic', 'micMono', 'autoStartBuffer', 'detectEnabled', 'saveUncertain', 'saveSpectate', 'savePractice', 'launchAtLogin', 'autoGame', 'checkUpdates', 'notifyMatchEnd', 'barHintDismissed', 'autoSkipWindow', 'borderAskDone', 'uncertainOffNotice'] as const;
/** 개발용 설정 — 개발판에서만 받는다 (pythonPath 는 그 경로의 프로그램을 실행한다) */
const DEV_BOOL_SETTINGS = ['keepSourceReplay', 'detectLog', 'stopBufferOnGameExit'] as const;

/**
 * 화면에서 온 설정 변경을 아는 키만, 맞는 모양으로 고쳐서 받는다.
 * 저장 폴더(outputDir)·내보내기 폴더·실험체 이름·새 버전 알림 기록처럼 메인이 정하는 값은 여기로 못 바꾼다
 */
function sanitize(patch: Partial<Settings>): Partial<Settings> {
  const out: Partial<Settings> = {};
  if (!patch || typeof patch !== 'object') return out;
  const num = (v: unknown, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(Number(v) || lo)));
  for (const k of BOOL_SETTINGS) if (patch[k] !== undefined) out[k] = !!patch[k];
  if (patch.preSeconds !== undefined) out.preSeconds = num(patch.preSeconds, 1, 600);
  if (patch.postSeconds !== undefined) out.postSeconds = num(patch.postSeconds, 1, 600);
  if (patch.manualPreSeconds !== undefined) out.manualPreSeconds = num(patch.manualPreSeconds, 1, 600);
  if (patch.manualPostSeconds !== undefined) out.manualPostSeconds = num(patch.manualPostSeconds, 1, 600);
  if (patch.recordResolution !== undefined) out.recordResolution = (['source', '1080p', '720p'] as const).includes(patch.recordResolution) ? patch.recordResolution : '1080p';
  if (patch.recordFps !== undefined) out.recordFps = Number(patch.recordFps) === 30 ? 30 : 60;
  if (patch.recordQuality !== undefined) out.recordQuality = (['normal', 'high', 'custom'] as const).includes(patch.recordQuality) ? patch.recordQuality : 'normal';
  if (patch.maxClipSeconds !== undefined) out.maxClipSeconds = num(patch.maxClipSeconds, 10, 3600);
  if (patch.uncertainKeepCount !== undefined) out.uncertainKeepCount = num(patch.uncertainKeepCount, 0, 100_000);
  if (patch.uncertainKeepDays !== undefined) out.uncertainKeepDays = num(patch.uncertainKeepDays, 0, 3650);
  if (patch.storageLimitGB !== undefined) out.storageLimitGB = num(patch.storageLimitGB, 0, 100_000);
  if (patch.clipKeepDays !== undefined) out.clipKeepDays = num(patch.clipKeepDays, 0, 3650);
  if (patch.lowSpaceWarnGB !== undefined) out.lowSpaceWarnGB = num(patch.lowSpaceWarnGB, 0, 100_000);
  if (patch.captureMode !== undefined) out.captureMode = (['auto', 'game', 'window', 'monitor'] as const).includes(patch.captureMode) ? patch.captureMode : 'auto';
  if (patch.videoBitrateKbps !== undefined) out.videoBitrateKbps = num(patch.videoBitrateKbps, 2000, 100_000);
  if (patch.micDevice !== undefined) out.micDevice = String(patch.micDevice).trim() || 'default';
  if (patch.hotkey !== undefined) out.hotkey = String(patch.hotkey).trim().slice(0, 60) || 'F9';
  for (const k of ['gameVolume', 'otherVolume', 'micVolume'] as const) {
    if (patch[k] !== undefined) out[k] = Number.isFinite(Number(patch[k])) ? Math.round(Math.min(300, Math.max(0, Number(patch[k])))) : 100;
  }
  if (patch.micGateDb !== undefined) out.micGateDb = Number.isFinite(Number(patch.micGateDb)) ? Math.round(Math.min(-10, Math.max(-60, Number(patch.micGateDb)))) : -60;
  if (patch.barColors !== undefined) out.barColors = (['default', 'protan', 'deutan', 'tritan', 'custom'] as const).includes(patch.barColors) ? patch.barColors : 'default';
  if (patch.barCustomColors !== undefined) out.barCustomColors = sanitizeBarColors(patch.barCustomColors);
  if (patch.telemetry !== undefined) out.telemetry = (['unset', 'on', 'off'] as const).includes(patch.telemetry) ? patch.telemetry : 'off';
  if (DEV) {
    for (const k of DEV_BOOL_SETTINGS) if (patch[k] !== undefined) out[k] = !!patch[k];
    if (patch.detectFps !== undefined) out.detectFps = Math.min(5, Math.max(0.5, Number(patch.detectFps) || 2));
    if (patch.minPvpScore !== undefined) out.minPvpScore = Math.min(1, Math.max(0, Number(patch.minPvpScore) || 0));
    if (patch.gameProcess !== undefined) out.gameProcess = String(patch.gameProcess).trim() || 'EternalReturn.exe';
    if (patch.pythonPath !== undefined) out.pythonPath = String(patch.pythonPath).trim();
  }
  return out;
}

app.on('second-instance', () => showWindow());

app.whenReady().then(() => {
  if (REMOVE_TASK) return;
  app.setAppUserModelId(APP_ID);
  watchGpu();
  store = new Store();
  store.onSaveState = onStoreSaveState;
  // 사냥/불확실 클립 저장은 감지 개선용인데 판정을 받아 볼 길이 없어 일반 사용에는 용량만 쓴다 —
  // 예전 버전에서 켜져 있던 사람은 한 번 꺼 준다 (그 뒤에 설정에서 다시 켜면 그대로 둔다)
  // 켜져 있던 사람에게는 화면이 왜 껐는지 알리고 이미 있는 사냥/불확실 클립을 지울지 묻는다 (uncertainOffNotice, 답하면 화면이 끔)
  if (!store.settings.uncertainOffDone) {
    store.updateSettings({ saveUncertain: false, uncertainOffDone: true, ...(store.settings.saveUncertain ? { uncertainOffNotice: true } : {}) });
  }
  // 동의 여부를 이제 알 수 있으므로, 지난 실행이 남긴 세션(강제 종료·Windows 종료)을 보냄
  sendPreviousSession();
  // 원본 리플레이 유지는 개발용(화면에서 숨김) — 설치본에서 켜져 있으면 보이지 않는 곳에 원본이 쌓이므로 끈다
  if (!DEV && !IS_TEST && store.settings.keepSourceReplay) store.updateSettings({ keepSourceReplay: false });
  recorder = new BuiltinRecorder({
    helperExe: helperExePath,
    settings: () => store.settings,
    // 클립으로 잘라 낸 뒤 지우는 원본 리플레이 — 클립과 같은 드라이브에
    rawDir: () => path.join(store.settings.outputDir, '.replay-buffer'),
    taskRecordFile: taskRecordFile(),
  });
  recorder.on('notice', (n) => send(Events.notice, n));
  recorder.on('capture-changed', (active: string) => {
    if (active === 'window') askAboutBorder();
  });
  recorder.on('admin-needed', (what: string) => {
    notifyAdminNeeded(what);
    reportProblem(`관리자 권한 녹화 필요: ${what}`, { source: 'recorder', level: 'warning', extra: { captureMode: store.settings.captureMode, helperLog: helperLogTail() } });
  });
  recorder.on('helper-crashed', (info: { wasActive: boolean; restarting: boolean }) =>
    reportProblem('녹화 프로그램이 예기치 않게 종료됨', { source: 'recorder', extra: { ...info, captureMode: store.settings.captureMode, helperLog: helperLogTail() } }),
  );
  clips = new ClipManager(store, recorder, DEV, () => detector?.liveAt ?? null);
  detector = new Detector(recorder, {
    appRoot: app.getAppPath(),
    dataDir: path.join(app.getPath('userData'), 'detector'),
    settings: () => store.settings,
  });
  calib = new BadgeCalibration({
    appRoot: app.getAppPath(),
    userData: app.getPath('userData'),
    dataDir: path.join(app.getPath('userData'), 'detector'),
    pythonPath: () => store.settings.pythonPath,
  });
  calib.on('progress', (p) => send(Events.calibProgress, p));
  detector.on('status', (s) => {
    send(Events.detector, s);
    updateTrayState();
  });
  detector.on('failure', (f: { message: string; stderr: string[] }) =>
    reportProblem(`감지기 오류: ${f.message.replace(/\(Python 경로:.*\)$/, '').trim()}`, { source: 'detector', extra: { stderr: f.stderr.join('\n') } }),
  );
  detector.on('bar-hint', () => {
    // 설정은 기본값인데 색약 프리셋 체력바(아군 밝은 초록)가 자주 보임 → 화면 위 안내 ("아니요"로 닫으면 다시 안 띄움)
    const st = store.settings;
    if (st.barColors !== 'default' || st.barHintDismissed || st.barHintAt) return;
    store.updateSettings({ barHintAt: Date.now() });
    send(Events.settings, store.settings);
  });
  detector.on('engagement', (tag: EngagementTag) => {
    if (skipAsPractice(tag.start)) return;
    if (store.openGame()) matchTags.push(tag);
    clips.addEngagement(tag);
  });
  auto = new AutoSession({ store, recorder, detector, clips, connect: connectRecorder });
  auto.on('status', (s) => {
    send(Events.autoStatus, s);
    updateTray();
    maybeNotifyUpdate(); // 게임 중이라 미룬 새 버전 알림
  });
  auto.on('notice', (n) => send(Events.notice, n));
  // 게임 프로그램 종료: 열린 판이 있으면 닫고 알림, 판으로 안 잡힌 클립만 있으면 그것만 알림
  auto.on('session-end', (s: { startedAt: number; endedAt: number }) => {
    skippedPractice = null;
    const open = store.openGame();
    if (open) void endMatch(open.id, s.endedAt, 'exit');
    else {
      const loose = store.clips.filter((c) => c.endAt >= s.startedAt && !store.games.some((g) => inGame(c, g)));
      if (loose.length) notifySession(loose);
    }
  });
  detector.on('match', (m: { event: 'start' | 'end'; t: number; reason: string; k?: number; tk?: number; ka?: DetectorMatchKA }) => {
    const open = store.openGame();
    if (m.event === 'start') {
      if (open) return;
      skippedPractice = null;
      // 판 시작(m.t)은 로딩 화면 때로 잡혀 접속 기록보다 이를 수 있다 — 이벤트는 15초 뒤에 오므로 지금 기준으로 본다
      if (skipAsPractice(Date.now())) {
        skippedPractice = { startAt: m.t };
        send(Events.notice, { level: 'info', message: `연습 모드 — 자동 저장 안 함 (${store.settings.hotkey} 직접 저장은 됩니다. 설정 → 클립에서 바꿀 수 있음)` });
        return;
      }
      matchTags = [];
      store.startGame(auto.status.game ?? 'screen', m.t);
      fillCharacters();
      send(Events.games, store.games);
      auto.setInMatch(true);
    } else if (skippedPractice) {
      skippedPractice = null;
      void applyRecorderSettings(true);
    } else if (open) {
      void endMatch(open.id, m.t, m.reason, { k: m.k, tk: m.tk }, m.ka);
    }
  });
  setInterval(() => void endMatchFromGameLog().catch((e) => console.error('[gameLog]', e)), 3000);
  if (shouldDetect()) detector.start();

  recorder.on('status', (s) => {
    send(Events.recorderStatus, s);
    updateTrayState();
  });
  clips.on('pending', (p) => send(Events.pending, p));
  clips.on('notice', (n) => send(Events.notice, n));
  clips.on('clip', (c: Clip) => {
    send(Events.clipAdded, toView(c));
    send(Events.clips, store.clips.map(toView));
  });

  setupIpc();
  createWindow();
  createTray();
  registerHotkey(store.settings.hotkey);
  applyLoginItem();
  if (fillCharacters()) send(Events.games, store.games);
  void cleanupUncertain()
    .then(() => cleanupStorage())
    .then(() => ensurePortraits());
  // 새 버전 확인: 켜고 3초 뒤 한 번(못 하면 30초·5분 뒤 다시) + 켜 둔 동안 6시간마다 (테스트는 네트워크에 기대지 않게 안 함)
  if (!IS_TEST) {
    setTimeout(() => void firstUpdateCheck(), UPDATE_FIRST_CHECK_MS);
    // 지난 업데이트 때 받은 설치 파일 정리 (업데이트 직후에는 설치 파일이 아직 떠 있을 수 있어 조금 뒤에)
    setTimeout(() => void cleanInstallers(UPDATE_DIR, updateFile ? path.basename(updateFile.path) : undefined), 60_000).unref();
    setInterval(() => void runUpdateCheck(), UPDATE_INTERVAL_MS);
  }

  // 게임 감시가 꺼져 있으면 바로 녹화 프로그램을 띄운다 (게임 감시 모드면 게임이 뜰 때)
  win?.webContents.once('did-finish-load', () => {
    if (!store.settings.autoGame) void connectRecorder();
    void auto.apply();
    const lost = store.loadProblem;
    if (lost) {
      const kept = lost.backup ? `원래 파일은 ${path.basename(lost.backup)} 로 남겨 두었습니다 (설정 폴더).` : '원래 파일은 따로 남기지 못했습니다.';
      send(Events.notice, { level: 'error', message: `설정·클립 목록 파일을 읽지 못해 처음 상태로 시작했습니다. ${kept} 클립 영상 파일은 저장 폴더에 그대로 있습니다.` });
    }
  });
  // 편집 저장 도중 앱이 강제로 꺼져 남은 임시 파일 (마지막 내보내기 폴더에서, 하루 넘은 것만)
  const exportDir = store.settings.lastExportDir;
  if (exportDir && !IS_TEST) void removeStaleParts(exportDir, STALE_PART_MS).then((r) => r.length && console.info(`[edit] 남은 임시 파일 ${r.length}개 정리`));
});

const STALE_PART_MS = 86_400_000;
/** 앱을 끌 때 대기 중·저장 중인 클립을 마무리하려고 기다리는 최대 시간 */
const QUIT_WAIT_MS = 15_000;
let quitReady = false;
let quitWaiting = false;

app.on('before-quit', (e) => {
  quitting = true;
  if (quitReady) return;
  // 편집 저장은 인코딩 중일 때만 기다린다 (저장 위치를 고르는 창이 떠 있는 동안은 기다리지 않는다 — 창을 닫을 때까지 안 꺼졌다)
  const editing = !!editJob && editEncoding;
  if (!editing && !clips?.busy) return;
  e.preventDefault();
  if (quitWaiting) return;
  quitWaiting = true;
  // 편집 저장은 멈추고 만들다 만 파일을 지운다. 클립은 지금까지 분량으로 저장을 마친다 (안 그러면 방금 교전·F9 클립이 사라진다)
  editJob?.abort();
  const work = (async () => {
    await clips.settle().catch(() => undefined);
    while (editJob && editEncoding) await new Promise((r) => setTimeout(r, 100));
  })();
  void Promise.race([work, new Promise((r) => setTimeout(r, QUIT_WAIT_MS))]).finally(() => {
    quitReady = true;
    app.quit();
  });
});

app.on('will-quit', () => {
  // 저장이 밀려 있으면 끄기 전에 한 번 더 써 본다
  store?.flush();
  globalShortcut.unregisterAll();
  auto?.dispose();
  void recorder?.disconnect().catch(() => undefined);
  tray?.destroy();
  clips?.dispose();
  void detector?.stop();
  calib?.cancel();
  void flushTelemetry();
});

// 창을 닫아도 트레이에 남는다 (트레이 메뉴 "종료"로 끝냄)
app.on('window-all-closed', () => {
  if (!tray) app.quit();
});
