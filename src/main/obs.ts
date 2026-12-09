import { EventEmitter } from 'node:events';
import OBSWebSocket from 'obs-websocket-js';
import type { ObsStatus } from '../shared/types';

export interface SavedReplay {
  path: string;
  /**
   * true  = ReplayBufferSaved 이벤트로 받은, 이번 저장 요청의 파일 경로
   * false = 이벤트를 놓쳐 GetLastReplayBufferReplay로 추정한 경로 (삭제 대상 아님)
   */
  fromEvent: boolean;
}

interface SaveWaiter {
  resolve: (r: SavedReplay) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

const SAVE_TIMEOUT_MS = 20_000;

/**
 * obs-websocket v5 래퍼.
 * 이벤트: 'status' (ObsStatus)
 */
export class ObsController extends EventEmitter {
  private readonly obs = new OBSWebSocket();
  private waiters: SaveWaiter[] = [];
  status: ObsStatus = { connected: false, connecting: false, bufferActive: false };
  /** 지금 켜진 리플레이 버퍼를 앱이 켰는지 (사용자가 OBS 나 버퍼 버튼으로 켠 건 false) — 게임 종료 때 앱이 켠 것만 끈다 */
  bufferStartedByApp = false;

  constructor() {
    super();
    this.obs.on('ConnectionClosed', (err) => {
      const wasConnected = this.status.connected;
      this.bufferStartedByApp = false;
      this.setStatus({
        connected: false,
        connecting: false,
        bufferActive: false,
        error: wasConnected && err?.message ? `연결 끊김: ${err.message}` : this.status.error,
      });
      this.rejectAllWaiters(new Error('OBS 연결이 끊어졌습니다'));
    });
    this.obs.on('ReplayBufferStateChanged', ({ outputActive }) => {
      if (!outputActive) {
        this.bufferStartedByApp = false;
        this.emit('buffer-stopped'); // 누가 껐든 지금까지의 버퍼는 끝 — 다시 켠 버퍼는 새 것
      }
      this.setStatus({ ...this.status, bufferActive: outputActive });
    });
    this.obs.on('ReplayBufferSaved', ({ savedReplayPath }) => {
      const w = this.waiters.shift();
      if (!w) return;
      clearTimeout(w.timer);
      w.resolve({ path: savedReplayPath, fromEvent: true });
    });
  }

  async connect(url: string, password: string): Promise<ObsStatus> {
    if (this.status.connected || this.status.connecting) {
      await this.disconnect();
    }
    this.bufferStartedByApp = false;
    this.setStatus({ connected: false, connecting: true, bufferActive: false });
    try {
      await this.obs.connect(url, password || undefined);
      const version = await this.obs.call('GetVersion');
      let bufferActive = false;
      try {
        bufferActive = (await this.obs.call('GetReplayBufferStatus')).outputActive;
      } catch {
        throw new Error('OBS에서 리플레이 버퍼가 비활성화되어 있습니다. 설정 → 출력 → 리플레이 버퍼를 켜주세요.');
      }
      this.setStatus({
        connected: true,
        connecting: false,
        bufferActive,
        obsVersion: version.obsVersion,
      });
    } catch (e) {
      try {
        await this.obs.disconnect();
      } catch {
        /* ignore */
      }
      this.setStatus({
        connected: false,
        connecting: false,
        bufferActive: false,
        error: describeError(e),
      });
    }
    return this.status;
  }

  async disconnect(): Promise<void> {
    await this.obs.disconnect();
    this.setStatus({ connected: false, connecting: false, bufferActive: false });
  }

  /** byApp = 앱이 알아서 켬(게임 감시·연결 시 자동 시작). 화면의 버퍼 버튼은 false */
  async startBuffer(byApp = true): Promise<void> {
    if (this.status.bufferActive) return;
    await this.obs.call('StartReplayBuffer');
    this.bufferStartedByApp = byApp;
    this.setStatus({ ...this.status, bufferActive: true });
  }

  async stopBuffer(): Promise<void> {
    if (!this.status.bufferActive) return;
    await this.obs.call('StopReplayBuffer');
    this.bufferStartedByApp = false;
    this.emit('buffer-stopped');
    this.setStatus({ ...this.status, bufferActive: false });
  }

  async baseSize(): Promise<{ width: number; height: number }> {
    const v = await this.obs.call('GetVideoSettings');
    return { width: v.baseWidth, height: v.baseHeight };
  }

  /**
   * 현재 프로그램 장면을 캔버스(기본) 해상도 그대로 캡처한다.
   * 반환값은 data URL (data:image/png;base64,...)
   */
  async captureProgram(
    format: 'png' | 'jpg' = 'png',
    quality = -1,
    size?: { width: number; height: number },
  ): Promise<{ dataUrl: string; sceneName: string }> {
    if (!this.status.connected) throw new Error('OBS에 연결되어 있지 않습니다');
    const scene = (await this.obs.call('GetCurrentProgramScene')) as {
      sceneName?: string;
      currentProgramSceneName?: string;
    };
    const sceneName = scene.sceneName ?? scene.currentProgramSceneName;
    if (!sceneName) throw new Error('현재 프로그램 장면을 알 수 없습니다');
    const target = size ?? (await this.baseSize());
    const shot = await this.obs.call('GetSourceScreenshot', {
      sourceName: sceneName,
      imageFormat: format,
      imageWidth: target.width,
      imageHeight: target.height,
      imageCompressionQuality: quality,
    });
    return { dataUrl: shot.imageData, sceneName };
  }

  /** 리플레이 버퍼를 저장하고, 저장된 파일 경로를 돌려준다. */
  saveReplay(): Promise<SavedReplay> {
    return new Promise<SavedReplay>((resolve, reject) => {
      const waiter: SaveWaiter = {
        resolve,
        reject,
        timer: setTimeout(async () => {
          // ReplayBufferSaved 이벤트를 놓친 경우 대비
          this.waiters = this.waiters.filter((w) => w !== waiter);
          try {
            const r = await this.obs.call('GetLastReplayBufferReplay');
            resolve({ path: r.savedReplayPath, fromEvent: false });
          } catch (e) {
            reject(new Error(`리플레이 저장 응답 시간 초과: ${describeError(e)}`));
          }
        }, SAVE_TIMEOUT_MS),
      };
      this.waiters.push(waiter);
      this.obs.call('SaveReplayBuffer').catch((e) => {
        clearTimeout(waiter.timer);
        this.waiters = this.waiters.filter((w) => w !== waiter);
        reject(new Error(`리플레이 저장 실패: ${describeError(e)}`));
      });
    });
  }

  private rejectAllWaiters(err: Error): void {
    for (const w of this.waiters) {
      clearTimeout(w.timer);
      w.reject(err);
    }
    this.waiters = [];
  }

  private setStatus(s: ObsStatus): void {
    this.status = s;
    this.emit('status', s);
  }
}

function describeError(e: unknown): string {
  if (e instanceof Error) {
    const code = (e as Error & { code?: number }).code;
    if (code === 4009) return '비밀번호가 올바르지 않습니다';
    if (e.message.includes('ECONNREFUSED')) return 'OBS에 연결할 수 없습니다 (OBS 실행 및 WebSocket 서버 설정 확인)';
    return e.message || String(code ?? e);
  }
  return String(e);
}
