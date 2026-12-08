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

function defaultSettings(): Settings {
  return {
    obsUrl: 'ws://127.0.0.1:4455',
    obsPassword: '',
    preSeconds: 30,
    postSeconds: 30,
    maxClipSeconds: 120,
    hotkey: 'F9',
    outputDir: path.join(app.getPath('videos'), 'GameClips'),
    autoStartBuffer: true,
    keepSourceReplay: false,
    detectEnabled: true,
    detectFps: 2,
    minPvpScore: 0,
    pythonPath: '',
    detectLog: false,
    launchAtLogin: true,
    autoGame: true,
    gameProcess: 'EternalReturn.exe',
    obsPath: '',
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

  endGame(startAt: number, endAt: number): void {
    const g = this.data.games.find((x) => x.startAt === startAt && x.endAt === null);
    if (!g) return;
    g.endAt = endAt;
    this.save();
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
