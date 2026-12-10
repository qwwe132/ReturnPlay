import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import type { AutoStatus, ObsStatus, Settings } from '../shared/types';
import type { ClipManager } from './clipManager';
import type { Detector } from './detector';
import type { Recorder } from './recorder';
import { locateObs } from './obsLocator';
import { listProcesses, parseNames, ProcessWatcher } from './processWatch';
import type { Store } from './store';

interface Deps {
  store: Store;
  obs: Recorder;
  detector: Detector;
  clips: ClipManager;
  /** main.ts 의 connectObs (설정 저장 + 버퍼 자동 시작 포함) */
  connect: (url: string, password: string) => Promise<ObsStatus>;
}

/** OBS 가 뜨고 obs-websocket 이 열릴 때까지 기다리는 최대 시간 */
const CONNECT_TIMEOUT_MS = 90_000;
const CONNECT_RETRY_MS = 2_000;
/**
 * OBS 실행 옵션: 리플레이 버퍼를 켠 채로 시작 + 비정상 종료 뒤 뜨는 "안전 모드로 시작할까요?" 확인 창 건너뛰기
 * (확인 창이 뜨면 누가 누를 때까지 OBS 가 멈춰 자동 연결이 실패한다)
 */
export const OBS_ARGS = ['--startreplaybuffer', '--disable-shutdown-check'];

/**
 * 게임 감시 자동 세션.
 *
 * 게임 프로세스가 뜨면: OBS 가 안 켜져 있으면 OBS_ARGS 로 실행(창은 보이게) →
 * obs-websocket 연결될 때까지 재시도 → 리플레이 버퍼 확인 → 감지 시작.
 * 게임이 꺼지면: 열린 교전 닫기 → 대기 중 클립 저장 → 감지 중지 → (설정이 켜져 있고 앱이 켠 버퍼면) 리플레이 버퍼 끄기
 * → 'session-end' (이번 판 클립 목록). 사용자가 직접 켜 둔 버퍼는 그대로 둔다.
 *
 * 이벤트: 'status' (AutoStatus), 'notice' ({level, message}), 'session-end' ({startedAt, endedAt}: 게임 프로그램 종료)
 * 판 기록(시작·끝)은 게임 프로그램이 아니라 화면 기준 — main.ts 가 감지기의 'match' 이벤트로 한다.
 */
export class AutoSession extends EventEmitter {
  private readonly watcher: ProcessWatcher;
  private session: { startedAt: number; token: number; launchedObs: boolean } | null = null;
  private token = 0;
  status: AutoStatus = { phase: 'off', game: null, obsPath: null };

  constructor(private readonly d: Deps) {
    super();
    this.watcher = new ProcessWatcher({ names: () => parseNames(this.settings.gameProcess) });
    this.watcher.on('start', (name: string) => void this.onGameStart(name));
    this.watcher.on('stop', () => void this.onGameStop());
    // 앱이 띄운 OBS 의 버퍼라도 한 번 꺼지면 그 뒤에 (사용자가) 다시 켠 버퍼는 앱 것이 아니다
    this.d.obs.on('buffer-stopped', () => {
      if (this.session) this.session.launchedObs = false;
    });
  }

  private get settings(): Settings {
    return this.d.store.settings;
  }

  /** 설정(autoGame)에 맞춰 감시를 켜고 끈다. 설정이 바뀔 때마다 호출 */
  async apply(): Promise<void> {
    void this.refreshObsPath();
    if (this.settings.autoGame) {
      if (this.status.phase === 'off') this.setStatus({ ...this.status, phase: 'waiting', message: undefined });
      this.watcher.start();
    } else {
      this.watcher.stop(); // 진행 중인 세션이 있으면 'stop' → 정리
      this.setStatus({ ...this.status, phase: 'off', game: null, message: undefined });
    }
  }

  /** 자동 모드에서는 게임이 떠 있을 때만 감지한다 */
  get controlsDetector(): boolean {
    return this.settings.autoGame;
  }

  get gameRunning(): boolean {
    return !!this.session;
  }

  dispose(): void {
    this.watcher.removeAllListeners();
    this.watcher.stop();
  }

  async refreshObsPath(): Promise<string | null> {
    const p = await locateObs(this.settings.obsPath);
    if (p !== this.status.obsPath) this.setStatus({ ...this.status, obsPath: p });
    return p;
  }

  // ---------- 게임 시작 ----------
  private async onGameStart(game: string): Promise<void> {
    const token = ++this.token;
    this.session = { startedAt: Date.now(), token, launchedObs: false };
    const alive = () => this.session?.token === token;
    const builtin = this.d.obs.kind === 'builtin';
    this.setStatus({ ...this.status, phase: 'connecting', game, message: builtin ? '게임 감지 — 녹화 준비 중' : '게임 감지 — OBS 연결 중' });

    let st = this.d.obs.status;
    if (!st.connected) st = await this.tryConnect();
    if (builtin) {
      // 내장 녹화는 OBS 실행·재시도가 필요 없다 (connect 가 녹화 프로그램을 띄우고 준비될 때까지 기다림)
      if (!alive()) return;
      if (!st.connected) {
        this.fail(`녹화 프로그램을 시작하지 못했습니다: ${st.error ?? '알 수 없는 오류'}`);
        return;
      }
    } else if (!st.connected && alive()) {
      const launched = await this.launchObs();
      if (!alive()) return;
      // 앱이 --startreplaybuffer 로 OBS 를 띄웠으면 그 버퍼도 앱이 켠 것
      if (launched === 'launched' && this.session) this.session.launchedObs = true;
      if (launched === 'missing') {
        this.fail('OBS 실행 파일을 찾지 못했습니다. 설정 → OBS 실행 파일에서 지정해 주세요. (직접 켜면 계속 연결을 시도합니다)');
      }
      st = await this.connectUntil(alive);
    }
    if (!alive()) return;
    if (!st.connected && !builtin) {
      this.fail(`OBS에 연결하지 못했습니다: ${st.error ?? '시간 초과'} — OBS의 WebSocket 서버 설정을 확인해 주세요.`);
      return;
    }
    if (!this.d.obs.status.bufferActive) {
      try {
        await this.d.obs.startBuffer();
      } catch (e) {
        this.fail(`리플레이 버퍼 시작 실패: ${(e as Error).message}`);
        return;
      }
    }
    if (!alive()) return;
    if (this.settings.detectEnabled) this.d.detector.start();
    this.setStatus({
      ...this.status,
      phase: 'detecting',
      message: this.settings.detectEnabled ? '게임 중 — 교전 감지 중' : '게임 중 — 리플레이 버퍼 켜짐 (감지 꺼짐)',
    });
    this.emit('notice', { level: 'info', message: `${game} 감지 — 리플레이 버퍼${this.settings.detectEnabled ? '·교전 감지' : ''} 시작` });
  }

  private async tryConnect(): Promise<ObsStatus> {
    try {
      return await this.d.connect(this.settings.obsUrl, this.settings.obsPassword);
    } catch {
      return this.d.obs.status;
    }
  }

  private async connectUntil(alive: () => boolean): Promise<ObsStatus> {
    const deadline = Date.now() + CONNECT_TIMEOUT_MS;
    let st = this.d.obs.status;
    while (alive() && !st.connected && Date.now() < deadline) {
      await sleep(CONNECT_RETRY_MS);
      if (!alive()) break;
      st = await this.tryConnect();
    }
    return st;
  }

  /** OBS 가 안 떠 있으면 리플레이 버퍼 시작 옵션으로 실행 (창은 보이게) */
  private async launchObs(): Promise<'launched' | 'running' | 'missing'> {
    const exe = await this.refreshObsPath();
    if (!exe) return 'missing';
    const procs = await listProcesses();
    if (procs?.has(path.basename(exe).toLowerCase())) return 'running'; // 켜져 있는데 WebSocket 이 아직 안 열림
    this.setStatus({ ...this.status, phase: 'launching', message: 'OBS 실행 중 (리플레이 버퍼 시작)' });
    try {
      // OBS 는 작업 폴더가 실행 파일 폴더가 아니면 로캘·플러그인을 못 찾는다
      const child = spawn(exe, OBS_ARGS, { cwd: path.dirname(exe), detached: true, stdio: 'ignore' });
      child.on('error', (e) => this.emit('notice', { level: 'error', message: `OBS 실행 실패: ${e.message}` }));
      child.unref();
    } catch (e) {
      this.emit('notice', { level: 'error', message: `OBS 실행 실패: ${(e as Error).message}` });
      return 'missing';
    }
    this.setStatus({ ...this.status, phase: 'connecting', message: 'OBS 실행됨 — 연결 기다리는 중' });
    return 'launched';
  }

  private fail(message: string): void {
    this.setStatus({ ...this.status, phase: 'error', message });
    this.emit('notice', { level: 'error', message });
  }

  // ---------- 게임 종료 ----------
  private async onGameStop(): Promise<void> {
    const s = this.session;
    this.session = null;
    if (!s) return;
    this.setStatus({ ...this.status, phase: 'finishing', game: null, message: '게임 종료 — 클립 정리 중' });
    await this.d.detector.flush().catch(() => undefined); // 열린 교전 구간을 닫아 클립 대기열로
    await this.d.clips.flushAll().catch(() => undefined); // 대기 중인 클립을 지금까지 분량으로 저장
    await this.d.detector.stop();
    await this.stopOwnBuffer(s.launchedObs); // 클립 저장이 끝난 뒤에 (먼저 끄면 마지막 클립이 날아감)
    // 내장 녹화: 버퍼가 꺼졌으면 녹화 프로그램도 끈다 (화면 캡처·인코더가 GPU 를 계속 쓰지 않게). 다음 게임 때 다시 띄운다
    if (this.d.obs.kind === 'builtin' && !this.d.obs.status.bufferActive) await this.d.obs.disconnect().catch(() => undefined);
    this.setStatus({ ...this.status, phase: this.settings.autoGame ? 'waiting' : 'off', inMatch: false, message: '게임 종료' });
    this.emit('session-end', { startedAt: s.startedAt, endedAt: Date.now() });
  }

  private async stopOwnBuffer(launchedObs: boolean): Promise<void> {
    const obs = this.d.obs;
    if (!this.settings.stopBufferOnGameExit || !obs.status.connected || !obs.status.bufferActive) return;
    if (!obs.bufferStartedByApp && !launchedObs) return; // 사용자가 직접 켠 버퍼
    try {
      await obs.stopBuffer();
      this.emit('notice', { level: 'info', message: '게임 종료 — 리플레이 버퍼를 껐습니다' });
    } catch (e) {
      this.emit('notice', { level: 'error', message: `리플레이 버퍼 끄기 실패: ${(e as Error).message}` });
    }
  }

  /** 화면 기준 판 진행 여부 (main.ts 가 감지기 이벤트로 알려 줌) */
  setInMatch(inMatch: boolean): void {
    if (this.status.inMatch === inMatch) return;
    const message = this.status.phase === 'detecting' ? (inMatch ? '판 진행 중 — 교전 감지 중' : '게임 켜짐 — 다음 판 기다리는 중') : this.status.message;
    this.setStatus({ ...this.status, inMatch, message });
  }

  private setStatus(s: AutoStatus): void {
    this.status = s;
    this.emit('status', s);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
