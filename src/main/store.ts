import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Clip, GameRecord, Settings } from '../shared/types';

interface StoreData {
  settings: Settings;
  clips: Clip[];
  games: GameRecord[];
}

/** 없앤 설정 — 옛 store.json 에 남아 있으면 불러올 때 지운다 (OBS 연결 비밀번호가 남지 않게) */
const REMOVED_SETTINGS = ['recorder', 'obsUrl', 'obsPassword', 'obsPath', 'recordDiscord'];

function defaultSettings(): Settings {
  return {
    captureMode: 'auto',
    recorderAdmin: false,
    videoBitrateKbps: 20000,
    recordMic: true,
    micMono: false,
    micDevice: 'default',
    gameVolume: 100,
    otherVolume: 100,
    micVolume: 100,
    recordGame: true,
    recordOther: true,
    preSeconds: 15,
    postSeconds: 15,
    maxClipSeconds: 120,
    hotkey: 'F9',
    outputDir: path.join(app.getPath('videos'), 'GameClips'),
    autoStartBuffer: true,
    keepSourceReplay: false,
    detectEnabled: true,
    detectFps: 2,
    minPvpScore: 0,
    saveUncertain: false,
    savePractice: false,
    pythonPath: '',
    detectLog: false,
    barColors: 'default',
    launchAtLogin: false,
    telemetry: 'unset',
    autoGame: true,
    stopBufferOnGameExit: true,
    gameProcess: 'EternalReturn.exe',
    uncertainKeepCount: 0,
    uncertainKeepDays: 0,
    storageLimitGB: 0,
    clipKeepDays: 0,
    lowSpaceWarnGB: 50,
    checkUpdates: true,
    notifyMatchEnd: true,
    recordResolution: '1080p',
    recordFps: 60,
    recordQuality: 'normal',
    manualPreSeconds: 30,
    manualPostSeconds: 10,
  };
}

/** userData/store.json 에 설정과 클립 목록을 보관하는 단순 JSON 저장소 */
export class Store {
  private readonly file = path.join(app.getPath('userData'), 'store.json');
  private data: StoreData;

  constructor() {
    this.data = { settings: defaultSettings(), clips: [], games: [] };
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<StoreData>;
      this.data = {
        settings: { ...defaultSettings(), ...(raw.settings ?? {}) },
        clips: Array.isArray(raw.clips) ? raw.clips : [],
        games: Array.isArray(raw.games) ? raw.games : [],
      };
      const settings = this.data.settings as unknown as Record<string, unknown>;
      // 0.2.0(소리 트랙 순서가 달랐던 시험판)에서 바로 올라온 경우: 지금까지의 클립은 소리 구성을 모르는 것으로 둔다
      if ('recordDiscord' in settings) for (const c of this.data.clips) c.soundTracks = 'unknown';
      for (const k of REMOVED_SETTINGS) delete settings[k];
      // 화질 설정이 생기기 전(0.3.5 이하) 설치본: 비트레이트를 직접 바꿔 둔 사람은 그 값을 그대로 쓴다 (직접 입력).
      // 예전 기본값(20000) 그대로인 사람은 새 기본값(1080p 60 보통)을 따른다
      const saved = (raw.settings ?? {}) as Record<string, unknown>;
      if (saved.recordQuality === undefined && typeof saved.videoBitrateKbps === 'number' && saved.videoBitrateKbps !== 20000) {
        this.data.settings.recordQuality = 'custom';
      }
      // 앱이 게임 중에 꺼졌던 판: 그 판의 마지막 클립 끝(없으면 시작)으로 닫는다
      for (const g of this.data.games.filter((x) => x.endAt === null)) {
        const ends = this.data.clips.filter((c) => c.endAt >= g.startAt).map((c) => c.endAt);
        g.endAt = Math.max(g.startAt, ...ends);
      }
    } catch {
      // 첫 실행이거나 손상된 파일 → 기본값
    }
  }

  get settings(): Settings {
    return this.data.settings;
  }

  get clips(): Clip[] {
    return this.data.clips;
  }

  get games(): GameRecord[] {
    return this.data.games;
  }

  startGame(process: string, startAt: number): GameRecord {
    const g: GameRecord = { id: randomUUID(), process, startAt, endAt: null };
    this.data.games.push(g);
    this.save();
    return g;
  }

  /** 진행 중인 판 (화면 기준) */
  openGame(): GameRecord | undefined {
    return this.data.games.find((x) => x.endAt === null);
  }

  endGame(id: string, endAt: number, reason: string): GameRecord | undefined {
    const g = this.data.games.find((x) => x.id === id && x.endAt === null);
    if (!g) return undefined;
    g.endAt = Math.max(g.startAt, endAt);
    g.endReason = reason;
    this.save();
    return g;
  }

  updateGame(id: string, patch: Partial<GameRecord>): GameRecord | undefined {
    const g = this.data.games.find((x) => x.id === id);
    if (!g) return undefined;
    Object.assign(g, patch);
    this.save();
    return g;
  }

  removeGame(id: string): GameRecord | undefined {
    const idx = this.data.games.findIndex((g) => g.id === id);
    if (idx < 0) return undefined;
    const [removed] = this.data.games.splice(idx, 1);
    this.save();
    return removed;
  }

  updateSettings(patch: Partial<Settings>): Settings {
    this.data.settings = { ...this.data.settings, ...patch };
    this.save();
    return this.data.settings;
  }

  addClip(clip: Clip): void {
    this.data.clips.push(clip);
    this.data.clips.sort((a, b) => a.startAt - b.startAt);
    this.save();
  }

  updateClip(id: string, patch: Partial<Clip>): void {
    const clip = this.data.clips.find((c) => c.id === id);
    if (!clip) return;
    Object.assign(clip, patch);
    this.save();
  }

  removeClip(id: string): Clip | undefined {
    const idx = this.data.clips.findIndex((c) => c.id === id);
    if (idx < 0) return undefined;
    const [removed] = this.data.clips.splice(idx, 1);
    this.save();
    return removed;
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
  }
}
