import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { Clip, Settings } from '../shared/types';

interface StoreData {
  settings: Settings;
  clips: Clip[];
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
    this.data = { settings: defaultSettings(), clips: [] };
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<StoreData>;
      this.data = {
        settings: { ...defaultSettings(), ...(raw.settings ?? {}) },
        clips: Array.isArray(raw.clips) ? raw.clips : [],
      };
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
