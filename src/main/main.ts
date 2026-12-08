import { app, BrowserWindow, dialog, globalShortcut, ipcMain, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Events, Invoke, type AppState, type Clip, type ClipView, type FrameImage, type Settings } from '../shared/types';
import { BadgeCalibration } from './calibration';
import { ClipManager } from './clipManager';
import { Detector } from './detector';
import { ObsController } from './obs';
import { roisFor } from './rois';
import { Store } from './store';

// 테스트(scripts/e2e-detect.mjs)가 사용자 설정을 건드리지 않도록 데이터 폴더를 바꿀 수 있게 함
if (process.env.CLIP_ASSIST_USER_DATA) app.setPath('userData', process.env.CLIP_ASSIST_USER_DATA);

let win: BrowserWindow | null = null;
let store: Store;
let obs: ObsController;
let clips: ClipManager;
let detector: Detector;
let calib: BadgeCalibration;
let hotkeyRegistered = false;
let registeredHotkey: string | null = null;

function send(channel: string, payload: unknown): void {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function toView(c: Clip): ClipView {
  return { ...c, fileUrl: pathToFileURL(c.filePath).href, missing: !fs.existsSync(c.filePath) };
}

function state(): AppState {
  return {
    settings: store.settings,
    obs: obs.status,
    clips: store.clips.map(toView),
    pending: clips.pendingList,
    hotkeyRegistered,
    detector: detector.status,
  };
}

function registerHotkey(accel: string): void {
  if (registeredHotkey) globalShortcut.unregister(registeredHotkey);
  registeredHotkey = null;
  hotkeyRegistered = false;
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

async function connectObs(url: string, password: string) {
  store.updateSettings({ obsUrl: url, obsPassword: password });
  const status = await obs.connect(url, password);
  if (status.connected && store.settings.autoStartBuffer && !status.bufferActive) {
    try {
      await obs.startBuffer();
    } catch (e) {
      send(Events.notice, { level: 'error', message: `리플레이 버퍼 시작 실패: ${(e as Error).message}` });
    }
  }
  return obs.status;
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#14161a',
    title: '게임 클립 보조',
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.setMenuBarVisibility(false);
  void win.loadFile(path.join(__dirname, '../renderer/index.html'));
  win.on('closed', () => {
    win = null;
  });
}

function setupIpc(): void {
  ipcMain.handle(Invoke.getState, () => state());
  ipcMain.handle(Invoke.connectObs, (_e, url: string, password: string) => connectObs(url, password));
  ipcMain.handle(Invoke.disconnectObs, () => obs.disconnect());
  ipcMain.handle(Invoke.startBuffer, () => obs.startBuffer());
  ipcMain.handle(Invoke.stopBuffer, async () => {
    // 열린 교전 구간을 먼저 닫고, 대기 중인 클립은 버퍼가 꺼지기 전에 지금까지 분량으로 저장
    await detector.flush();
    await clips.flushAll();
    await obs.stopBuffer();
  });
  ipcMain.handle(Invoke.mark, () => clips.mark());
  ipcMain.handle(Invoke.updateSettings, (_e, patch: Partial<Settings>) => {
    const prev = { ...store.settings };
    store.updateSettings(sanitize(patch));
    if (store.settings.hotkey !== prev.hotkey) registerHotkey(store.settings.hotkey);
    if (store.settings.detectLog !== prev.detectLog) detector.reconfigure();
    if (store.settings.detectEnabled !== prev.detectEnabled || store.settings.pythonPath !== prev.pythonPath) {
      void detector.stop().then(() => {
        if (store.settings.detectEnabled) detector.start();
      });
    }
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
    send(Events.clips, store.clips.map(toView));
  });
  ipcMain.handle(Invoke.revealClip, (_e, id: string) => {
    const c = store.clips.find((x) => x.id === id);
    if (c) shell.showItemInFolder(c.filePath);
  });

  // ---- ROI 확인 ----
  ipcMain.handle(Invoke.captureObsFrame, async (): Promise<FrameImage> => {
    const { dataUrl, sceneName } = await obs.captureProgram('png');
    return { dataUrl, label: `OBS 장면: ${sceneName}` };
  });
  ipcMain.handle(Invoke.openImageFile, async (): Promise<FrameImage | null> => {
    const r = await dialog.showOpenDialog(win!, {
      properties: ['openFile'],
      filters: [{ name: '이미지', extensions: ['png', 'jpg', 'jpeg'] }],
    });
    const file = r.filePaths[0];
    if (r.canceled || !file) return null;
    const mime = /\.png$/i.test(file) ? 'image/png' : 'image/jpeg';
    return { dataUrl: `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`, label: path.basename(file) };
  });
  ipcMain.handle(Invoke.getRois, (_e, w: number, h: number) => roisFor(w, h));

  // ---- K/A 숫자 본보기 ----
  ipcMain.handle(Invoke.digitCollection, () => detector.digitCollection());
  ipcMain.handle(Invoke.buildDigitTemplates, (_e, labels: Record<number, number | null>) => detector.buildTemplates(labels));
  ipcMain.handle(Invoke.resetDigitCollection, () => detector.resetCollection());
  // ---- 배지 보정 (녹화본) ----
  ipcMain.handle(Invoke.calibStatus, () => calib.status());
  ipcMain.handle(Invoke.calibOpenVideo, async () => {
    // E2E(scripts/e2e-calib.mjs)는 파일 선택 창을 조작할 수 없어 경로를 환경 변수로 넘긴다
    if (process.env.CLIP_ASSIST_TEST_VIDEO) return calib.openVideo(process.env.CLIP_ASSIST_TEST_VIDEO);
    const r = await dialog.showOpenDialog(win!, {
      title: '배지 보정용 녹화본',
      properties: ['openFile'],
      filters: [
        { name: '영상', extensions: ['mp4', 'mkv', 'mov', 'webm', 'flv', 'ts', 'm4v'] },
        { name: '모든 파일', extensions: ['*'] },
      ],
    });
    const file = r.filePaths[0];
    return r.canceled || !file ? null : calib.openVideo(file);
  });
  ipcMain.handle(Invoke.calibSaveMarks, (_e, file: string, marks: number[]) => calib.saveMarks(file, marks));
  ipcMain.handle(Invoke.calibAnalyze, (_e, file: string, marks: number[]) => calib.analyze(file, marks));
  ipcMain.handle(Invoke.calibApply, async (_e, file: string, marks: number[]) => {
    await calib.analyze(file, marks, true);
    detector.reconfigure(); // 다음 프레임 전에 새 기준을 읽는다
    return calib.status();
  });
  ipcMain.handle(Invoke.calibReset, () => {
    const s = calib.reset();
    detector.reconfigure();
    return s;
  });
  ipcMain.handle(Invoke.calibCancel, () => calib.cancel());
  ipcMain.handle(Invoke.saveRoiCheck, (_e, overlayPng: string, rawPng: string) => {
    const dir = path.join(app.getPath('userData'), 'roi-check');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '_');
    const decode = (u: string) => Buffer.from(u.replace(/^data:image\/\w+;base64,/, ''), 'base64');
    const overlayPath = path.join(dir, `roi_${stamp}.png`);
    fs.writeFileSync(overlayPath, decode(overlayPng));
    fs.writeFileSync(path.join(dir, `raw_${stamp}.png`), decode(rawPng));
    return overlayPath;
  });
}

function sanitize(patch: Partial<Settings>): Partial<Settings> {
  const out: Partial<Settings> = { ...patch };
  const num = (v: unknown, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(Number(v) || lo)));
  if (patch.preSeconds !== undefined) out.preSeconds = num(patch.preSeconds, 1, 600);
  if (patch.postSeconds !== undefined) out.postSeconds = num(patch.postSeconds, 1, 600);
  if (patch.maxClipSeconds !== undefined) out.maxClipSeconds = num(patch.maxClipSeconds, 10, 3600);
  if (patch.detectFps !== undefined) out.detectFps = Math.min(5, Math.max(0.5, Number(patch.detectFps) || 2));
  if (patch.minPvpScore !== undefined) out.minPvpScore = Math.min(1, Math.max(0, Number(patch.minPvpScore) || 0));
  return out;
}

app.whenReady().then(() => {
  store = new Store();
  obs = new ObsController();
  clips = new ClipManager(store, obs);
  detector = new Detector(obs, {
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
  detector.on('status', (s) => send(Events.detector, s));
  detector.on('engagement', (tag) => clips.addEngagement(tag));
  if (store.settings.detectEnabled) detector.start();

  obs.on('status', (s) => send(Events.obsStatus, s));
  clips.on('pending', (p) => send(Events.pending, p));
  clips.on('notice', (n) => send(Events.notice, n));
  clips.on('clip', (c: Clip) => {
    send(Events.clipAdded, toView(c));
    send(Events.clips, store.clips.map(toView));
  });

  setupIpc();
  createWindow();
  registerHotkey(store.settings.hotkey);

  // 이전에 연결 정보가 있으면 자동 연결 시도
  win?.webContents.once('did-finish-load', () => {
    void connectObs(store.settings.obsUrl, store.settings.obsPassword);
  });
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  clips?.dispose();
  void detector?.stop();
  calib?.cancel();
});

app.on('window-all-closed', () => app.quit());
