import { EventEmitter } from 'node:events';
import type { AutoStatus, RecorderStatus, Settings } from '../shared/types';
import type { BuiltinRecorder } from './builtinRecorder';
import type { ClipManager } from './clipManager';
import type { Detector } from './detector';
import { parseNames, ProcessWatcher } from './processWatch';
import type { Store } from './store';

interface Deps {
  store: Store;
  recorder: BuiltinRecorder;
  detector: Detector;
  clips: ClipManager;
  /** main.ts 의 connectRecorder (버퍼 자동 시작 포함) */
  connect: () => Promise<RecorderStatus>;
}

/**
 * 게임 감시 자동 세션.
 *
 * 게임 프로세스가 뜨면: 녹화 프로그램 실행(준비될 때까지 기다림) → 리플레이 버퍼 확인 → 감지 시작.
 * 게임이 꺼지면: 열린 교전 닫기 → 대기 중 클립 저장 → 감지 중지 → (설정이 켜져 있고 앱이 켠 버퍼면) 리플레이 버퍼 끄기
 * → 녹화 프로그램 종료 → 'session-end'. 사용자가 버퍼 버튼으로 직접 켠 버퍼는 그대로 둔다.
 *
 * 이벤트: 'status' (AutoStatus), 'notice' ({level, message}), 'session-end' ({startedAt, endedAt}: 게임 프로그램 종료)
 * 판 기록(시작·끝)은 게임 프로그램이 아니라 화면 기준 — main.ts 가 감지기의 'match' 이벤트로 한다.
 */
export class AutoSession extends EventEmitter {
  private readonly watcher: ProcessWatcher;
  private session: { startedAt: number; token: number } | null = null;
  private token = 0;
  status: AutoStatus = { phase: 'off', game: null };

  constructor(private readonly d: Deps) {
    super();
    this.watcher = new ProcessWatcher({ names: () => parseNames(this.settings.gameProcess) });
    this.watcher.on('start', (name: string) => void this.onGameStart(name));
    this.watcher.on('stop', () => void this.onGameStop());
  }

  private get settings(): Settings {
    return this.d.store.settings;
  }

  /** 설정(autoGame)에 맞춰 감시를 켜고 끈다. 설정이 바뀔 때마다 호출 */
  async apply(): Promise<void> {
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

  // ---------- 게임 시작 ----------
  private async onGameStart(game: string): Promise<void> {
    const token = ++this.token;
    this.session = { startedAt: Date.now(), token };
    const alive = () => this.session?.token === token;
    this.setStatus({ ...this.status, phase: 'connecting', game, message: '게임 감지 — 녹화 준비 중' });

    let st = this.d.recorder.status;
    if (!st.connected) {
      // connect 가 녹화 프로그램을 띄우고 준비될 때까지 기다린다
      try {
        st = await this.d.connect();
      } catch {
        st = this.d.recorder.status;
      }
    }
    if (!alive()) return;
    if (!st.connected) {
      this.fail(`녹화 프로그램을 시작하지 못했습니다: ${st.error ?? '알 수 없는 오류'}`);
      return;
    }
    if (!this.d.recorder.status.bufferActive) {
      try {
        await this.d.recorder.startBuffer();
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
    await this.stopOwnBuffer(); // 클립 저장이 끝난 뒤에 (먼저 끄면 마지막 클립이 날아감)
    // 버퍼가 꺼졌으면 녹화 프로그램도 끈다 (화면 캡처·인코더가 GPU 를 계속 쓰지 않게). 다음 게임 때 다시 띄운다
    if (!this.d.recorder.status.bufferActive) await this.d.recorder.disconnect().catch(() => undefined);
    this.setStatus({ ...this.status, phase: this.settings.autoGame ? 'waiting' : 'off', inMatch: false, message: '게임 종료' });
    this.emit('session-end', { startedAt: s.startedAt, endedAt: Date.now() });
  }

  private async stopOwnBuffer(): Promise<void> {
    const rec = this.d.recorder;
    if (!this.settings.stopBufferOnGameExit || !rec.status.connected || !rec.status.bufferActive) return;
    if (!rec.bufferStartedByApp) return; // 사용자가 직접 켠 버퍼
    try {
      await rec.stopBuffer();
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
