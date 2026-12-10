import { EventEmitter } from 'node:events';
import type { ObsStatus, RecorderKind } from '../shared/types';
import type { BuiltinRecorder } from './builtinRecorder';
import type { ObsController, SavedReplay } from './obs';
import type { Store } from './store';

/**
 * 녹화 방식(설정 recorder)에 따라 내장 녹화(BuiltinRecorder) 또는 OBS 연결(ObsController)을 쓴다.
 * 감지기·클립 관리·게임 감시는 이것만 본다.
 *
 * 이벤트: 'status' (ObsStatus), 'buffer-stopped' — 지금 쓰는 쪽에서 온 것만 내보낸다.
 */
export class Recorder extends EventEmitter {
  constructor(
    private readonly store: Store,
    readonly obs: ObsController,
    readonly builtin: BuiltinRecorder,
  ) {
    super();
    for (const impl of [obs, builtin] as const) {
      impl.on('status', () => {
        if (impl === this.impl) this.emit('status', this.status);
      });
      impl.on('buffer-stopped', () => {
        if (impl === this.impl) this.emit('buffer-stopped');
      });
    }
  }

  get kind(): RecorderKind {
    return this.store.settings.recorder === 'obs' ? 'obs' : 'builtin';
  }

  private get impl(): ObsController | BuiltinRecorder {
    return this.kind === 'obs' ? this.obs : this.builtin;
  }

  get status(): ObsStatus {
    return { ...this.impl.status, backend: this.kind };
  }

  get bufferStartedByApp(): boolean {
    return this.impl.bufferStartedByApp;
  }

  /** OBS 면 obs-websocket 연결, 내장이면 녹화 프로그램 실행 */
  async connect(url: string, password: string): Promise<ObsStatus> {
    if (this.kind === 'obs') await this.obs.connect(url, password);
    else await this.builtin.connect();
    return this.status;
  }

  async disconnect(): Promise<void> {
    await this.impl.disconnect();
  }

  /** 녹화 방식을 바꾼 뒤: 안 쓰는 쪽을 끊는다 */
  async switched(): Promise<void> {
    const other = this.kind === 'obs' ? this.builtin : this.obs;
    if (other.status.connected || other.status.connecting) await other.disconnect().catch(() => undefined);
    this.emit('status', this.status);
  }

  startBuffer(byApp = true): Promise<void> {
    return this.impl.startBuffer(byApp);
  }

  stopBuffer(): Promise<void> {
    return this.impl.stopBuffer();
  }

  baseSize(): Promise<{ width: number; height: number }> {
    return this.impl.baseSize();
  }

  /** gameMinimized: 내장 녹화만 — 게임 창이 최소화돼 화면이 마지막 장면에서 멈춰 있음 (OBS 연동은 알 수 없어 없음) */
  captureProgram(
    format: 'png' | 'jpg' = 'png',
    quality = -1,
    size?: { width: number; height: number },
  ): Promise<{ dataUrl: string; sceneName: string; gameMinimized?: boolean }> {
    return this.impl.captureProgram(format, quality, size);
  }

  saveReplay(): Promise<SavedReplay> {
    return this.impl.saveReplay();
  }

  /** 앱 종료: 둘 다 정리 (내장 녹화 프로그램은 파이프가 닫히면 스스로도 끝난다) */
  async shutdown(): Promise<void> {
    await Promise.all([this.builtin.disconnect().catch(() => undefined), this.obs.disconnect().catch(() => undefined)]);
  }
}
