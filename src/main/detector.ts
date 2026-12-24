import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import type {
  DetectorStatus,
  DigitCollection,
  EngagementTag,
  Settings,
  TemplateBuildResult,
} from '../shared/types';
import type { BuiltinRecorder } from './builtinRecorder';
import { DETECT_CAPTURE, detectCaptureSize, detectorConfig } from './rois';

interface Options {
  appRoot: string;
  dataDir: string;
  settings: () => Pick<Settings, 'detectEnabled' | 'detectFps' | 'pythonPath' | 'detectLog' | 'barColors' | 'barCustomColors' | 'saveSpectate'>;
}

/** 감지기에 보내는 "게임 체력바 색" (detector/main.py bar_palette) */
export function barColorsMessage(s: Pick<Settings, 'barColors' | 'barCustomColors'>): { preset: string; custom: Settings['barCustomColors'] | null } {
  return { preset: s.barColors, custom: s.barColors === 'custom' ? (s.barCustomColors ?? null) : null };
}

type Waiter = { type: string; resolve: (msg: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

const FRAME_TIMEOUT_MS = 10_000;
const RESTART_DELAYS_MS = [1_000, 3_000, 10_000, 30_000];
/** 윈도우가 프로세스를 끝냈을 때의 종료 코드 (0x40010004, DBG_TERMINATE_PROCESS) — PC 종료·로그오프 때 나온다 */
const ENDED_BY_WINDOWS = 0x40010004;

/**
 * Python 감지 사이드카(detector/main.py) 관리 + 녹화 화면 공급.
 *
 * 녹화 프로그램·리플레이 버퍼·감지 설정이 모두 켜져 있을 때만 detectFps 로
 * 화면을 한 장씩 찍어 넘긴다. 한 번에 한 프레임만 보내고
 * frame_done 을 받은 뒤 다음 프레임을 찍는다 (느리면 fps 가 자연히 떨어짐).
 *
 * 이벤트: 'status' (DetectorStatus), 'engagement' (EngagementTag), 'match' ({event, t, reason}), 'log' (string)
 */
export class Detector extends EventEmitter {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private waiters: Waiter[] = [];
  private configuredFor: string | null = null;
  private captureSize: { width: number; height: number } | null = null;
  /** 감지용으로 받는 화면 크기 (녹화 점검이 같은 크기로 받아 감지 화면을 흔들지 않게). 아직 모르면 null */
  get frameRequestSize(): { width: number; height: number } | null {
    return this.status.feeding ? this.captureSize : null;
  }
  private inFlight = false;
  /** 지금 싸우는 중(내 교전 표시, 또는 팀원 교전 + 적)으로 읽힌 마지막 프레임 시각 (epoch ms). 아직 없으면 null */
  liveAt: number | null = null;
  /** 보낸 프레임 번호 — 타임아웃 타이머가 자기 프레임만 풀게 */
  private frameSeq = 0;
  private lastSentAt = 0;
  private tickTimer: NodeJS.Timeout | null = null;
  private frameTimes: number[] = [];
  private restarts = 0;
  private restartTimer: NodeJS.Timeout | null = null;
  private stopping = false;
  status: DetectorStatus = { running: false, feeding: false, fps: 0, countersAvailable: false };

  constructor(
    private readonly recorder: BuiltinRecorder,
    private readonly opts: Options,
  ) {
    super();
  }

  start(): void {
    this.stopping = false;
    if (!this.proc) this.spawn();
    if (!this.tickTimer) this.tickTimer = setInterval(() => void this.tick(), 100);
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = null;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    const p = this.proc;
    this.proc = null;
    if (p) {
      p.stdin.end();
      setTimeout(() => p.kill(), 2000);
    }
    this.setStatus({ ...this.status, running: false, feeding: false, fps: 0 });
  }

  /** 설정(감지 기록 등)이 바뀌었을 때 다음 프레임 전에 다시 config 를 보낸다 */
  reconfigure(): void {
    this.configuredFor = null;
  }

  /** "게임 체력바 색"만 바뀜: 판·교전 상태는 그대로 두고 팔레트만 바꾼다 (아직 config 전이면 config 에 실려 감) */
  updateBarColors(): void {
    if (!this.proc || !this.configuredFor) return;
    this.send({ type: 'bar_colors', ...barColorsMessage(this.opts.settings()) });
  }

  /** 버퍼 정지 직전: 열려 있는 교전 구간을 지금까지 분량으로 닫는다 */
  async flush(): Promise<void> {
    if (!this.proc || !this.configuredFor) return;
    await this.request({ type: 'flush' }, 'flushed', 5000).catch(() => undefined);
  }

  /** 화면 밖 신호(게임 로그의 로비 복귀)로 열린 판을 닫게 한다. 판 끝은 평소처럼 'match' 이벤트로 온다.
   *  감지기가 판을 닫았으면 true, 열린 판이 없었거나 감지기가 응답할 수 없으면 false */
  async endMatch(reason: string): Promise<boolean> {
    if (!this.proc || !this.configuredFor) return false;
    const r = await this.request({ type: 'end_match', reason }, 'match_ended', 5000).catch(() => null);
    return !!r?.ended;
  }

  digitCollection(): Promise<DigitCollection> {
    return this.request({ type: 'collect_list' }, 'collect_list');
  }

  buildTemplates(labels: Record<number, number | null>): Promise<TemplateBuildResult> {
    return this.request({ type: 'build_templates', labels }, 'templates_built', 30_000).then((r) => {
      this.setStatus({ ...this.status, countersAvailable: !!r.countersAvailable });
      return r;
    });
  }

  resetCollection(): Promise<DigitCollection> {
    return this.request({ type: 'collect_reset' }, 'collect_list');
  }

  // ---------- 프로세스 ----------

  private spawn(): void {
    const { cmd, args } = detectorCommand(this.opts.appRoot, this.opts.settings().pythonPath, 'main.py');
    let proc: ChildProcessWithoutNullStreams;
    try {
      proc = spawn(cmd, args, {
        windowsHide: true,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', PYTHONUNBUFFERED: '1' },
      });
    } catch (e) {
      this.fail(`감지 프로세스 시작 실패: ${(e as Error).message}`);
      return;
    }
    this.proc = proc;
    this.configuredFor = null;
    this.inFlight = false;
    // 감지기가 죽은 직후나 끄는 중에 쓰면 EPIPE 가 난다 — 리스너가 없으면 메인의 처리 안 된 예외가 된다 (종료는 'exit' 에서 처리)
    proc.stdin.on('error', (e) => console.warn(`[detector] stdin: ${e.message}`));
    readline.createInterface({ input: proc.stdout }).on('line', (line) => this.onLine(line));
    readline.createInterface({ input: proc.stderr }).on('line', (line) => {
      console.error(`[detector] ${line}`);
      this.recentStderr.push(line);
      if (this.recentStderr.length > 40) this.recentStderr.shift();
      this.emit('log', line);
    });
    proc.on('error', (e) => this.fail(`감지 프로세스 오류: ${e.message} (Python 경로: ${cmd})`));
    proc.on('exit', (code) => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.rejectAll(new Error('감지 프로세스가 종료되었습니다'));
      if (this.stopping) return;
      // PC 를 끄거나 로그오프하면 윈도우가 감지기를 앱보다 먼저 끝낸다 — 고장이 아니므로 오류 보고는 안 보낸다 (다시 띄우기는 그대로)
      this.fail(`감지 프로세스가 종료됨 (code ${code})`, code !== ENDED_BY_WINDOWS);
    });
  }

  /** 오류 보고용 감지기 stderr 마지막 줄들 */
  private recentStderr: string[] = [];

  private fail(message: string, report = true): void {
    if (report && !this.stopping) this.emit('failure', { message, stderr: [...this.recentStderr] });
    this.proc = null;
    this.configuredFor = null;
    this.inFlight = false;
    this.setStatus({ ...this.status, running: false, feeding: false, fps: 0, error: message });
    if (this.stopping) return;
    const delay = RESTART_DELAYS_MS[Math.min(this.restarts, RESTART_DELAYS_MS.length - 1)];
    this.restarts++;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => {
      if (!this.stopping && !this.proc) this.spawn();
    }, delay);
  }

  private send(msg: object): void {
    this.proc?.stdin.write(JSON.stringify(msg) + '\n');
  }

  private request(msg: object, replyType: string, timeoutMs = 10_000): Promise<any> {
    if (!this.proc) return Promise.reject(new Error('감지 프로세스가 실행 중이 아닙니다'));
    if (!this.configuredFor && (msg as { type: string }).type !== 'config') {
      return Promise.reject(new Error('감지기가 아직 설정되지 않았습니다 (녹화가 시작된 뒤 잠시 기다려 주세요)'));
    }
    return new Promise((resolve, reject) => {
      const w: Waiter = {
        type: replyType,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.waiters = this.waiters.filter((x) => x !== w);
          reject(new Error(`감지 프로세스 응답 없음 (${replyType})`));
        }, timeoutMs),
      };
      this.waiters.push(w);
      this.send(msg);
    });
  }

  private resolveWaiter(type: string, msg: any): boolean {
    const w = this.waiters.find((x) => x.type === type);
    if (!w) return false;
    clearTimeout(w.timer);
    this.waiters = this.waiters.filter((x) => x !== w);
    w.resolve(msg);
    return true;
  }

  private rejectAll(e: Error): void {
    for (const w of this.waiters) {
      clearTimeout(w.timer);
      w.reject(e);
    }
    this.waiters = [];
  }

  private onLine(line: string): void {
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      console.log(`[detector] ${line}`);
      return;
    }
    switch (msg.type) {
      case 'ready':
        this.restarts = 0;
        this.setStatus({ ...this.status, running: true, error: undefined });
        break;
      case 'configured':
        this.setStatus({ ...this.status, countersAvailable: !!msg.countersAvailable });
        this.resolveWaiter('configured', msg);
        break;
      case 'frame_done': {
        this.inFlight = false;
        const now = Date.now();
        this.frameTimes = [...this.frameTimes.filter((t) => now - t < 5000), now];
        this.setStatus({ ...this.status, last: msg.state, fps: Math.round((this.frameTimes.length / 5) * 10) / 10 });
        // 지금 싸우는 중으로 읽힌 마지막 프레임 시각 — 교전은 끝나고 십여 초 뒤에야 알려지므로, 그 전에 이어지는 싸움을 아는 데 쓴다
        if (msg.state?.combat || msg.state?.teamTrigger) this.liveAt = typeof msg.t === 'number' ? msg.t : now; // frame_done 의 t 는 보낸 프레임 시각 그대로 (epoch ms)
        break;
      }
      case 'engagement':
        this.emit('engagement', toTag(msg));
        break;
      case 'match':
        // 화면 기준 판 시작/끝 (detector/match_state.py)
        // ka: 판 끝의 놓친 교전 지표 재료 (detector/match_metrics.py → matchMetrics.ts)
        this.emit('match', { event: msg.event, t: Math.round(msg.t * 1000), reason: msg.reason, k: msg.k, tk: msg.tk, ka: msg.ka });
        break;
      case 'error':
        if (msg.for === 'frame') this.inFlight = false;
        console.error(`[detector] ${msg.message}`);
        if (!this.resolveWaiterError(msg)) this.setStatus({ ...this.status, error: msg.message });
        break;
      case 'log':
        this.emit('log', msg.message);
        break;
      case 'bar_hint':
        // 설정은 기본값인데 색약 프리셋 체력바나 색 표에 없는 색 바가 자주 보임
        this.emit('bar-hint');
        break;
      default:
        this.resolveWaiter(msg.type, msg);
    }
  }

  private resolveWaiterError(msg: { for?: string; message: string }): boolean {
    const replyFor: Record<string, string> = {
      config: 'configured',
      flush: 'flushed',
      collect_list: 'collect_list',
      build_templates: 'templates_built',
      collect_reset: 'collect_list',
    };
    const type = msg.for ? replyFor[msg.for] : undefined;
    const w = type ? this.waiters.find((x) => x.type === type) : undefined;
    if (!w) return false;
    clearTimeout(w.timer);
    this.waiters = this.waiters.filter((x) => x !== w);
    w.reject(new Error(msg.message));
    return true;
  }

  // ---------- 프레임 공급 ----------
  private async tick(): Promise<void> {
    const s = this.opts.settings();
    const feeding = !!this.proc && this.status.running && s.detectEnabled && this.recorder.status.connected && this.recorder.status.bufferActive;
    if (feeding !== this.status.feeding) {
      this.setStatus({ ...this.status, feeding, fps: feeding ? this.status.fps : 0 });
      if (!feeding) this.configuredFor = this.recorder.status.connected ? this.configuredFor : null;
    }
    if (!feeding || this.inFlight) return;
    const now = Date.now();
    if (now - this.lastSentAt < 1000 / Math.max(0.2, s.detectFps)) return;

    this.inFlight = true;
    this.lastSentAt = now;
    const seq = ++this.frameSeq;
    try {
      // 캔버스 크기가 바뀌었으면(녹화 프로그램 재연결·해상도 변경) 설정을 다시 보낸다
      if (this.configuredFor && this.configuredFor !== sizeKey(detectCaptureSize(await this.recorder.baseSize()))) this.configuredFor = null;
      if (!this.configuredFor) await this.configure();
      const t = Date.now();
      const { dataUrl, gameMinimized } = await this.recorder.captureProgram(DETECT_CAPTURE.format, DETECT_CAPTURE.quality, this.captureSize ?? undefined);
      if (!this.proc) {
        this.inFlight = false;
        return;
      }
      if (gameMinimized) {
        // 전체화면 게임을 알트탭해 최소화됨: 화면이 멈춰 있어 판정에 쓰지 않고 판만 유지 (판 끝은 게임 로그·게임 종료로)
        this.send({ type: 'idle', t });
        this.inFlight = false;
        if (!this.status.idle) this.setStatus({ ...this.status, idle: true, fps: 0 });
        return;
      }
      if (this.status.idle) this.setStatus({ ...this.status, idle: false });
      this.send({ type: 'frame', t, image: dataUrl });
      // frame_done 이 안 오면 막히지 않게
      // 이 프레임의 답만 기다린다: 그 사이 다음 프레임이 나갔으면 건드리지 않는다 (한 번에 한 장 규칙이 깨지지 않게)
      setTimeout(() => {
        if (this.inFlight && this.frameSeq === seq) this.inFlight = false;
      }, FRAME_TIMEOUT_MS + 50).unref();
    } catch (e) {
      // 화면 캡처가 한 번 실패했다고 설정을 다시 보내지 않는다 (설정 실패는 configure 가 스스로 되돌린다)
      this.inFlight = false;
      this.setStatus({ ...this.status, error: `프레임 캡처 실패: ${(e as Error).message}` });
    }
  }

  private async configure(): Promise<void> {
    const base = await this.recorder.baseSize();
    const { width, height } = detectCaptureSize(base);
    const cfg = detectorConfig(width, height);
    const key = sizeKey({ width, height });
    this.configuredFor = key; // request() 가 config 이후 메시지만 허용하므로 먼저 표시
    let reply: { logDir?: string | null; badgeMode?: 'calibrated' | 'default' };
    try {
      reply = await this.request(
        {
          type: 'config',
          width,
          height,
          rois: cfg.rois,
          reference: cfg.reference,
          baseRois: cfg.baseRois,
          dataDir: this.opts.dataDir,
          collect: true,
          log: this.opts.settings().detectLog,
          barColors: barColorsMessage(this.opts.settings()),
          spectate: this.opts.settings().saveSpectate,
        },
        'configured',
      );
    } catch (e) {
      this.configuredFor = null;
      throw e;
    }
    this.captureSize = { width, height };
    const scaled = base.width !== width || base.height !== height;
    this.setStatus({
      ...this.status,
      frameSize: `${key} JPEG${scaled ? ` (캔버스 ${base.width}x${base.height}에서 축소)` : ''}`,
      profile: cfg.set.profile + (cfg.set.measured ? '' : ' (추정)'),
      logDir: reply.logDir ?? undefined,
      badgeMode: reply.badgeMode,
      error: undefined,
    });
  }

  private setStatus(s: DetectorStatus): void {
    this.status = s;
    this.emit('status', s);
  }
}

const sizeKey = (s: { width: number; height: number }) => `${s.width}x${s.height}`;

/** 설정의 Python 경로 → 없으면 detector/.venv → 없으면 PATH 의 python */
export function pythonExecutable(appRoot: string, configured: string): string {
  if (configured.trim()) return configured.trim();
  const venv = path.join(appRoot, 'detector', '.venv', 'Scripts', 'python.exe');
  return fs.existsSync(venv) ? venv : 'python';
}

/** 설치본에 같이 묶인 감지기 실행 파일 (PyInstaller, detector/detector.spec) */
export function bundledDetector(): string | null {
  const candidates = [
    process.env.CLIP_ASSIST_DETECTOR_EXE,
    process.resourcesPath ? path.join(process.resourcesPath, 'detector', 'detector.exe') : undefined,
  ];
  return candidates.find((p): p is string => !!p && fs.existsSync(p)) ?? null;
}

const BUNDLED_COMMANDS: Record<string, string> = { 'main.py': 'main', 'scan_video.py': 'scan', 'badge_calib.py': 'calib' };

/**
 * 감지기 스크립트 실행 명령.
 * 설정에 Python 경로를 직접 넣었으면 그 Python 으로 스크립트를 돌리고,
 * 아니면 설치본에 묶인 detector.exe, 그것도 없으면(개발 중) .venv 의 Python 을 쓴다.
 */
export function detectorCommand(appRoot: string, configuredPython: string, script: string, args: string[] = []): { cmd: string; args: string[] } {
  const exe = configuredPython.trim() ? null : bundledDetector();
  if (exe) return { cmd: exe, args: [BUNDLED_COMMANDS[script], ...args] };
  return { cmd: pythonExecutable(appRoot, configuredPython), args: ['-u', path.join(appRoot, 'detector', script), ...args] };
}

function toTag(m: any): EngagementTag {
  return {
    start: Math.round(m.start * 1000),
    end: Math.round(m.end * 1000),
    badgeEnd: Math.round(m.badge_end * 1000),
    score: m.score,
    signals: m.signals,
    kDelta: m.k_delta,
    aDelta: m.a_delta,
    tkDelta: m.tk_delta,
    died: m.died,
    teammateDeaths: m.teammate_deaths,
    teamCombatRatio: m.team_combat_ratio,
    countersAvailable: m.counters_available,
    enemySamples: m.extra?.enemy_samples,
    enemyTeams: m.extra?.enemy_teams,
    ...(Array.isArray(m.extra?.kill_times) ? { killTimes: m.extra.kill_times.map((t: number) => Math.round(t * 1000)) } : {}),
    ...(Array.isArray(m.extra?.assist_times) ? { assistTimes: m.extra.assist_times.map((t: number) => Math.round(t * 1000)) } : {}),
    ...(typeof m.live_start === 'number' ? { matchStart: Math.round(m.live_start * 1000) } : {}),
  };
}
