import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline';
import type { RecorderStatus, Settings } from '../shared/types';
import { helperArgs, pipeName, TaskElevation } from './elevation';
import { recordSize, videoBitrateFor } from '../shared/recordQuality';
import { parseNames } from './processWatch';

interface Options {
  /** returnplay-recorder.exe 경로 (테스트는 가짜 헬퍼, scripts/fake-recorder.mjs) */
  helperExe: () => string;
  settings: () => Settings;
  /** 헬퍼가 리플레이 원본을 저장할 폴더 (클립으로 자른 뒤 지움) */
  rawDir: () => string;
  /** 작업 스케줄러 등록 기록 파일 */
  taskRecordFile: string;
}

interface Waiter {
  resolve: (msg: HelperMsg) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

type HelperMsg = Record<string, unknown> & { id?: number; ok?: boolean; error?: string; event?: string };

const CONNECT_TIMEOUT_MS = 20_000;
const REQUEST_TIMEOUT_MS = 15_000;
const SAVE_TIMEOUT_MS = 20_000;
const STOP_WAIT_MS = 5_000;

export const CAPTURE_LABEL: Record<string, string> = { game: '게임 캡처', window: '창 캡처', monitor: '모니터 캡처' };

/**
 * 내장 녹화 — libobs 를 넣은 별도 프로그램(recorder/, returnplay-recorder.exe)을 띄우고 조종한다.
 *
 * 통신: 앱이 이름 있는 파이프 두 개(-in: 앱→헬퍼, -out: 헬퍼→앱)를 만들고 헬퍼가 붙는다. 한 줄 JSON.
 * 관리자 실행(설정 recorderAdmin)이면 작업 스케줄러로 띄운다 (elevation.ts).
 *
 * 이벤트: 'status' (RecorderStatus), 'buffer-stopped', 'notice' ({level, message})
 */
export class BuiltinRecorder extends EventEmitter {
  status: RecorderStatus = { connected: false, connecting: false, bufferActive: false };
  bufferStartedByApp = false;
  /** 녹화 점검: 게임이 꺼져 있을 때 잠깐 모니터 캡처로 바꿔 찍는다 (null = 설정대로) */
  captureOverride: Settings['captureMode'] | null = null;

  private readonly elevation: TaskElevation;
  private servers: net.Server[] = [];
  private toHelper: net.Socket | null = null;
  private fromHelper: net.Socket | null = null;
  private nextId = 1;
  private waiters = new Map<number, Waiter>();
  private eventWaiters: { name: string; resolve: (m: HelperMsg) => void }[] = [];
  private connecting: Promise<RecorderStatus> | null = null;
  private closing = false;
  private base = { width: 1920, height: 1080 };
  private lastMeterEmit = 0;
  /** 게임이 관리자 권한인데 게임 소리가 안 들어오기 시작한 때 */
  private noGameAudioSince: number | null = null;
  /** 이번 게임 실행에서 관리자 권한 안내를 이미 했는지 */
  private adminWarned = false;
  private restartTimes: number[] = [];

  constructor(private readonly opts: Options) {
    super();
    this.elevation = new TaskElevation(opts.taskRecordFile);
  }

  // ---------- 연결 ----------

  /** 헬퍼를 띄우고 연결·설정까지 */
  connect(): Promise<RecorderStatus> {
    if (this.status.connected) return Promise.resolve(this.status);
    if (!this.connecting) this.connecting = this.doConnect().finally(() => (this.connecting = null));
    return this.connecting;
  }

  private async doConnect(): Promise<RecorderStatus> {
    this.closing = false;
    this.setStatus({ connected: false, connecting: true, bufferActive: false });
    try {
      const exe = this.opts.helperExe();
      if (!fs.existsSync(exe)) throw new Error(`녹화 프로그램을 찾지 못했습니다: ${exe}`);
      // 헬퍼는 파이프를 만든 프로그램이 이 실행 파일인지 확인한다 (정션·심볼릭 링크를 풀어 실제 경로로)
      const serverExe = fs.realpathSync.native(process.execPath);
      const args = helperArgs(serverExe);

      const accepted = this.listen(pipeName());
      const ready = this.waitEvent('ready', CONNECT_TIMEOUT_MS);
      // 아래에서 기다리기 전에 실패해도 처리 안 된 거부로 남지 않게
      accepted.catch(() => undefined);
      ready.catch(() => undefined);
      let launched = false;
      if (this.opts.settings().recorderAdmin) {
        try {
          if (!(await this.elevation.isRegistered(exe, args))) {
            this.notice('info', '관리자 권한 녹화를 처음 설정합니다 — 윈도우 확인 창에서 "예"를 눌러 주세요');
            await this.elevation.register(exe, args);
          }
          await this.elevation.run();
          launched = true;
        } catch (e) {
          this.notice('error', `관리자 권한으로 실행하지 못해 일반 권한으로 실행합니다 (관리자 권한 게임은 게임 캡처가 안 될 수 있음): ${(e as Error).message}`);
        }
      }
      if (!launched) {
        const child = spawn(exe, args, { cwd: path.dirname(exe), windowsHide: true, stdio: 'ignore', detached: false });
        child.on('error', (e) => this.notice('error', `녹화 프로그램 실행 실패: ${e.message}`));
        child.unref();
      }

      await withTimeout(accepted, CONNECT_TIMEOUT_MS, '녹화 프로그램이 연결하지 않았습니다');
      const r = await ready;
      // 원본 해상도 비트레이트는 게임 화면 크기로 정하므로 configure 전에 받아 둔다 (옛 헬퍼는 없음 → status 때 채움)
      if (Number(r.base_width) > 0 && Number(r.base_height) > 0) this.base = { width: Number(r.base_width), height: Number(r.base_height) };
      await this.request('configure', { config: this.helperConfig() });
      this.setStatus({
        ...this.status,
        connected: true,
        connecting: false,
        error: undefined,
        version: `내장 (libobs ${String(r.obs_version ?? '')})`,
        elevated: !!r.elevated,
        baseSize: this.base,
      });
    } catch (e) {
      this.teardown();
      this.setStatus({ connected: false, connecting: false, bufferActive: false, error: (e as Error).message });
    }
    return this.status;
  }

  /** 파이프 두 개를 열고 헬퍼가 둘 다 붙으면 resolve */
  private listen(name: string): Promise<void> {
    this.teardown();
    const base = `\\\\.\\pipe\\${name}`;
    let inOk = false;
    let outOk = false;
    return new Promise<void>((resolve, reject) => {
      const done = () => inOk && outOk && resolve();
      const inSrv = net.createServer((sock) => {
        if (this.toHelper) return sock.destroy(); // 하나만
        this.toHelper = sock;
        sock.on('error', () => undefined);
        inOk = true;
        done();
      });
      const outSrv = net.createServer((sock) => {
        if (this.fromHelper) return sock.destroy();
        this.fromHelper = sock;
        sock.on('error', () => undefined);
        sock.on('close', () => this.onHelperClosed(sock));
        readline.createInterface({ input: sock }).on('line', (line) => this.onLine(line));
        outOk = true;
        done();
      });
      for (const srv of [inSrv, outSrv]) srv.on('error', (e) => reject(new Error(`파이프를 만들지 못했습니다: ${e.message}`)));
      inSrv.listen(`${base}-in`);
      outSrv.listen(`${base}-out`);
      this.servers = [inSrv, outSrv];
    });
  }

  private teardown(): void {
    this.toHelper?.destroy();
    this.fromHelper?.destroy();
    this.toHelper = null;
    this.fromHelper = null;
    for (const s of this.servers) s.close();
    this.servers = [];
  }

  async disconnect(): Promise<void> {
    this.closing = true;
    if (this.toHelper) await this.request('quit', {}, 3000).catch(() => undefined);
    this.teardown();
    this.rejectAll(new Error('녹화 프로그램을 껐습니다'));
    this.bufferStartedByApp = false;
    const wasActive = this.status.bufferActive;
    this.setStatus({ connected: false, connecting: false, bufferActive: false });
    if (wasActive) this.emit('buffer-stopped');
  }

  private onHelperClosed(sock: net.Socket): void {
    if (sock !== this.fromHelper) return;
    const wasActive = this.status.bufferActive;
    const byApp = this.bufferStartedByApp;
    this.teardown();
    this.rejectAll(new Error('녹화 프로그램이 종료되었습니다'));
    this.bufferStartedByApp = false;
    if (this.closing) return;
    this.setStatus({ connected: false, connecting: false, bufferActive: false, error: '녹화 프로그램이 예기치 않게 종료되었습니다' });
    if (wasActive) this.emit('buffer-stopped');
    // 녹화 중에 죽었으면 다시 띄운다 (1분에 3번까지)
    const now = Date.now();
    this.restartTimes = this.restartTimes.filter((t) => now - t < 60_000);
    this.emit('helper-crashed', { wasActive, restarting: wasActive && this.restartTimes.length < 3 });
    if (wasActive && this.restartTimes.length < 3) {
      this.restartTimes.push(now);
      this.notice('error', '녹화 프로그램이 종료되어 다시 시작합니다');
      setTimeout(() => {
        // 다시 띄우기·버퍼 시작이 안 되면 'restart-failed' — 게임 감시(autoSession)가 간격을 두고 다시 준비한다
        void this.connect()
          .then((st) => {
            if (!st.connected) throw new Error(st.error ?? '녹화 프로그램을 다시 시작하지 못했습니다');
            return this.startBuffer(byApp);
          })
          .catch(() => this.emit('restart-failed'));
      }, 2000);
    } else if (wasActive) {
      this.notice('error', '녹화 프로그램이 계속 종료됩니다 — 로그: %LOCALAPPDATA%\\ReturnPlay\\recorder\\logs');
      this.emit('restart-failed');
    }
  }

  // ---------- 헬퍼 설정 ----------

  private helperConfig(): Record<string, unknown> {
    const s = this.opts.settings();
    // 화면 비율을 지킨 크기 (21:9 면 2580x1080·1720x720) — 16:9 로 고정하면 넓은 화면이 가로로 눌려 녹화된다
    const out = recordSize('1080p', this.base);
    const small = recordSize('720p', this.base);
    return {
      game_exe: parseNames(s.gameProcess)[0] ?? 'EternalReturn.exe',
      capture: this.captureOverride ?? s.captureMode,
      skip_window: s.autoSkipWindow,
      output_dir: this.opts.rawDir(),
      extension: 'mp4',
      // 클립은 버퍼 끝부분을 잘라 쓰므로 최대 클립 길이보다 넉넉하게
      buffer_sec: s.maxClipSeconds + 30,
      // 캔버스(감지기 화면의 바탕): 원본이면 모니터 크기, 아니면 예전처럼 1920x1080. 720p 는 인코더에서만 줄인다
      out_width: s.recordResolution === 'source' ? 0 : out.width,
      out_height: s.recordResolution === 'source' ? 0 : out.height,
      scale_width: s.recordResolution === '720p' ? small.width : 0,
      scale_height: s.recordResolution === '720p' ? small.height : 0,
      fps: s.recordFps === 30 ? 30 : 60,
      bitrate_kbps: videoBitrateFor(s, this.base),
      game_audio: s.recordGame,
      other_audio: s.recordOther,
      mic_audio: s.recordMic,
      mic_mono: s.micMono,
      mic_device: s.micDevice || 'default',
      ...this.volumes(),
    };
  }

  private volumes(): { game_volume: number; other_volume: number; mic_volume: number; mic_gate_db: number } {
    const s = this.opts.settings();
    return { game_volume: s.gameVolume, other_volume: s.otherVolume, mic_volume: s.micVolume, mic_gate_db: s.micGateDb ?? -60 };
  }

  /** 소리 크기·마이크 입력 감도만 바뀌었을 때 — 녹화 중에도 바로 반영 (헬퍼 재시작·버퍼 재시작 없음) */
  async applyVolumes(): Promise<void> {
    if (!this.status.connected) return; // 다음에 연결할 때 configure 로 들어감
    await this.request('volumes', this.volumes()).catch((e) => this.notice('error', `소리 크기 반영 실패: ${(e as Error).message}`));
  }

  /** 설정이 바뀌면 부른다 — 버퍼가 꺼져 있을 때만 바로 반영 (켜져 있으면 다음 시작 때) */
  async reconfigure(): Promise<void> {
    if (!this.status.connected || this.status.bufferActive) return;
    await this.request('configure', { config: this.helperConfig() }).catch((e) => this.notice('error', `녹화 설정 반영 실패: ${(e as Error).message}`));
  }

  // ---------- 녹화 ----------

  async startBuffer(byApp = true): Promise<void> {
    if (this.status.bufferActive) return;
    if (!this.status.connected) throw new Error('녹화 프로그램이 실행 중이 아닙니다');
    fs.mkdirSync(this.opts.rawDir(), { recursive: true });
    await this.request('configure', { config: this.helperConfig() });
    const r = await this.request('start_buffer', {}, 30_000);
    this.bufferStartedByApp = byApp;
    this.setStatus({ ...this.status, bufferActive: true, encoder: String(r.encoder ?? '') });
  }

  async stopBuffer(): Promise<void> {
    if (!this.status.bufferActive) return;
    // 헬퍼는 정지를 시작만 하고 바로 답한다. 실제로 멈추기 전에 configure·start_buffer 를 보내면 거부되므로
    // buffer_stopped 알림까지 기다린다 (안 오면 예전처럼 그냥 진행)
    const stopped = this.waitEvent('buffer_stopped', STOP_WAIT_MS).catch(() => undefined);
    const r = await this.request('stop_buffer', {});
    if (r.stopping === true) await stopped;
    this.bufferStartedByApp = false;
    if (!this.status.bufferActive) return; // buffer_stopped 처리에서 이미 상태·알림을 냈다
    this.setStatus({ ...this.status, bufferActive: false });
    this.emit('buffer-stopped');
  }

  async baseSize(): Promise<{ width: number; height: number }> {
    return this.base;
  }

  /** 감지기·ROI 화면용 한 장 (형식과 관계없이 JPEG data URL) */
  async captureProgram(
    _format: 'png' | 'jpg' = 'png',
    quality = -1,
    size?: { width: number; height: number },
  ): Promise<{ dataUrl: string; sceneName: string; gameMinimized?: boolean }> {
    if (!this.status.connected) throw new Error('녹화 프로그램이 실행 중이 아닙니다');
    const target = size ?? this.base;
    const r = await this.request('screenshot', { width: target.width, height: target.height, quality: quality < 0 ? 92 : quality });
    const active = this.status.capture?.active;
    return {
      dataUrl: String(r.data_url),
      sceneName: `내장 녹화 (${active ? (CAPTURE_LABEL[active] ?? active) : '캡처'})`,
      // 게임 창 최소화(전체화면 알트탭) — 이 화면은 마지막 장면에서 멈춰 있다
      gameMinimized: !!r.game_minimized,
    };
  }

  /** 리플레이 버퍼 저장 — 저장이 끝난 원본 파일 경로 */
  async saveReplay(): Promise<string> {
    const r = await this.request('save', {}, SAVE_TIMEOUT_MS);
    return path.normalize(String(r.path));
  }

  // ---------- 통신 ----------

  private request(cmd: string, extra: Record<string, unknown>, timeoutMs = REQUEST_TIMEOUT_MS): Promise<HelperMsg> {
    const sock = this.toHelper;
    if (!sock) return Promise.reject(new Error('녹화 프로그램과 연결되어 있지 않습니다'));
    const id = this.nextId++;
    return new Promise<HelperMsg>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(id);
        reject(new Error(`녹화 프로그램 응답 시간 초과 (${cmd})`));
      }, timeoutMs);
      this.waiters.set(id, { resolve, reject, timer });
      sock.write(`${JSON.stringify({ id, cmd, ...extra })}\n`);
    });
  }

  private waitEvent(name: string, timeoutMs: number): Promise<HelperMsg> {
    return withTimeout(
      new Promise<HelperMsg>((resolve) => this.eventWaiters.push({ name, resolve })),
      timeoutMs,
      `녹화 프로그램이 시작되지 않았습니다 (${name} 없음)`,
    );
  }

  private rejectAll(err: Error): void {
    for (const w of this.waiters.values()) {
      clearTimeout(w.timer);
      w.reject(err);
    }
    this.waiters.clear();
  }

  private onLine(line: string): void {
    let msg: HelperMsg;
    try {
      msg = JSON.parse(line) as HelperMsg;
    } catch {
      return;
    }
    if (typeof msg.id === 'number') {
      const w = this.waiters.get(msg.id);
      if (!w) return;
      this.waiters.delete(msg.id);
      clearTimeout(w.timer);
      if (msg.ok) w.resolve(msg);
      else w.reject(new Error(msg.error ?? '알 수 없는 오류'));
      return;
    }
    const ev = msg.event;
    if (!ev) return;
    for (const w of this.eventWaiters.filter((x) => x.name === ev)) w.resolve(msg);
    this.eventWaiters = this.eventWaiters.filter((x) => x.name !== ev);

    switch (ev) {
      case 'status':
        this.onStatus(msg);
        break;
      case 'buffer_stopped': {
        const wasActive = this.status.bufferActive;
        this.bufferStartedByApp = false;
        this.setStatus({ ...this.status, bufferActive: false });
        if (wasActive) this.emit('buffer-stopped');
        if (Number(msg.code) !== 0) this.notice('error', `리플레이 버퍼가 멈췄습니다: ${String(msg.error || `코드 ${msg.code}`)}`);
        break;
      }
      case 'capture_changed': {
        const active = String(msg.active);
        const label = CAPTURE_LABEL[active] ?? active;
        const prev = this.status.capture;
        this.setStatus({
          ...this.status,
          capture: { active, reason: String(msg.reason ?? ''), hooked: false, gameWindow: prev?.gameWindow ?? false, black: false },
        });
        // 자동 전환만 알린다 (설정에서 고른 것은 사용자가 이미 앎)
        this.emit('capture-changed', active);
        if (prev?.active && prev.active !== active && this.opts.settings().captureMode === 'auto' && this.status.bufferActive) this.notice('info', `화면 캡처를 ${label}(으)로 바꿨습니다 — ${String(msg.reason ?? '')}`);
        break;
      }
      case 'capture':
        if (this.status.capture) this.setStatus({ ...this.status, capture: { ...this.status.capture, hooked: !!msg.hooked } });
        break;
      case 'meters':
        this.onMeters(msg);
        break;
      case 'error':
        this.notice('error', `녹화 프로그램: ${String(msg.error ?? '')}`);
        break;
    }
  }

  private onStatus(msg: HelperMsg): void {
    this.base = { width: Number(msg.base_width) || 1920, height: Number(msg.base_height) || 1080 };
    const active = String(msg.capture_active ?? '');
    this.setStatus({
      ...this.status,
      baseSize: this.base,
      bufferActive: !!msg.buffer_active,
      encoder: String(msg.encoder ?? '') || this.status.encoder,
      micName: String(msg.mic_device_name ?? '') || undefined,
      capture: active
        ? { active, reason: String(msg.capture_reason ?? ''), hooked: !!msg.hooked, gameWindow: !!msg.game_window, black: !!msg.black }
        : this.status.capture,
    });
  }

  private onMeters(msg: HelperMsg): void {
    const sources = (msg.sources ?? {}) as Record<string, { peak_db?: number; updates?: number }>;
    const meters: NonNullable<RecorderStatus['meters']> = {};
    for (const [k, v] of Object.entries(sources)) meters[k] = { peakDb: Number(v.peak_db ?? -100), updates: Number(v.updates ?? 0) };
    this.status = { ...this.status, meters };
    const now = Date.now();
    this.checkElevation(!!msg.game_elevated, now);
    // 화면 갱신은 2초에 한 번이면 충분
    if (now - this.lastMeterEmit >= 2000) {
      this.lastMeterEmit = now;
      this.emit('status', this.status);
    }
  }

  /**
   * 게임만 관리자 권한이면 녹화가 안 될 수 있다. 실제로 안 될 때만(화면이 검거나 게임 소리가 15초 넘게 안 들어옴)
   * 게임 실행마다 한 번 'admin-needed' 를 낸다. 녹화 프로그램이 이미 관리자 권한이면 할 일 없음.
   */
  private checkElevation(gameElevated: boolean, now: number): void {
    if (!gameElevated) {
      this.adminWarned = false;
      this.noGameAudioSince = null;
      return;
    }
    if (this.status.elevated || !this.status.bufferActive || this.adminWarned) return;
    const game = this.status.meters?.game;
    const noGameAudio = this.opts.settings().recordGame && (!game || game.updates === 0);
    if (noGameAudio) this.noGameAudioSince ??= now;
    else this.noGameAudioSince = null;
    const black = !!this.status.capture?.black;
    if (black || (this.noGameAudioSince !== null && now - this.noGameAudioSince >= 15_000)) {
      this.adminWarned = true;
      this.emit('admin-needed', black ? '화면' : '게임 소리');
    }
  }

  private notice(level: 'info' | 'error', message: string): void {
    this.emit('notice', { level, message });
  }

  private setStatus(s: RecorderStatus): void {
    this.status = s;
    this.emit('status', s);
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(message)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}
