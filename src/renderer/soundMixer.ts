import { PREVIEW_CHANNELS, PREVIEW_RATE, SOUND_KEYS, type EditSounds } from '../shared/clipEdit';

/** 한 번에 읽는 길이 (초) — 긴 클립도 메모리를 조금만 쓰게 */
const CHUNK = 10;
const KEEP_CHUNKS = 6;
/** 영상과 이만큼 어긋나면 다시 맞춘다 (초) */
const MAX_DRIFT = 0.06;

/**
 * 소리를 일부만 켠 미리 듣기. 영상 파일의 합본 소리는 끄고, 메인이 읽어 준 게임·게임 외·마이크 PCM 중 켠 것만 더해
 * 영상에 맞춰 튼다 (저장할 때 ffmpeg 가 하는 계산과 같음). 모두 켰으면 쓰지 않고 영상의 합본을 그대로 듣는다.
 */
export class SoundMixer {
  private ctx: AudioContext | null = null;
  private gains: GainNode[] = [];
  private master: GainNode | null = null;
  private on = false;
  private sounds: EditSounds = { game: true, other: true, mic: true };
  private volume = 1;
  private cache = new Map<string, Promise<AudioBuffer[]>>();
  private clip: { id: string; duration: number } | null = null;
  private playing: AudioBufferSourceNode[] = [];
  /** 재생 중: 영상 mediaAt 초 = 오디오 시계 ctxAt 초 */
  private base: { mediaAt: number; ctxAt: number } | null = null;
  private nextChunk = 0;
  private run = 0;

  constructor(
    /** 화면에 나오는 영상. 전체 이어 보기에서 다음 클립으로 넘어가면 use() 로 바뀐다 */
    private video: HTMLVideoElement,
    others: HTMLVideoElement[],
    private readonly load: (id: string, from: number, seconds: number) => Promise<Uint8Array>,
  ) {
    for (const v of [video, ...others]) {
      v.addEventListener('playing', () => v === this.video && void this.start());
      for (const ev of ['pause', 'seeking', 'waiting', 'ended', 'emptied']) v.addEventListener(ev, () => v === this.video && this.stop());
    }
    setInterval(() => this.follow(), 200);
  }

  set(sounds: EditSounds, on: boolean, volume: number): void {
    this.sounds = { ...sounds };
    this.volume = volume;
    this.on = on;
    this.video.muted = on;
    this.video.volume = volume;
    if (!on) this.stop();
    this.applyGains();
  }

  use(video: HTMLVideoElement): void {
    if (video === this.video) return;
    this.stop();
    this.video = video;
    video.muted = this.on;
    video.volume = this.volume;
  }

  clear(): void {
    this.stop();
    this.cache.clear();
    this.clip = null;
  }

  prefetch(id: string, at: number, duration: number, on: boolean): void {
    this.clip = { id, duration };
    if (on) void this.chunk(Math.floor(at / CHUNK)).catch(() => undefined);
  }

  /** 다음에 나올 클립의 앞부분 소리를 미리 읽어 둔다 */
  warm(id: string, at: number, duration: number): void {
    void this.chunk(Math.floor(at / CHUNK), { id, duration }).catch(() => undefined);
  }

  async ready(id: string, at: number, duration: number): Promise<void> {
    this.clip = { id, duration };
    const ctx = this.context();
    if (ctx.state === 'suspended') await ctx.resume();
    await this.chunk(Math.floor(at / CHUNK));
  }

  stop(): void {
    this.run++;
    this.base = null;
    for (const s of this.playing) {
      try {
        s.stop();
      } catch {
        // 아직 시작 안 한 소리
      }
      s.disconnect();
    }
    this.playing = [];
  }

  private context(): AudioContext {
    if (this.ctx) return this.ctx;
    this.ctx = new AudioContext({ sampleRate: PREVIEW_RATE });
    this.master = this.ctx.createGain();
    this.master.connect(this.ctx.destination);
    this.gains = SOUND_KEYS.map(() => {
      const g = this.ctx!.createGain();
      g.connect(this.master!);
      return g;
    });
    this.applyGains();
    return this.ctx;
  }

  private applyGains(): void {
    SOUND_KEYS.forEach((k, i) => this.gains[i] && (this.gains[i].gain.value = this.sounds[k] ? 1 : 0));
    if (this.master) this.master.gain.value = this.volume;
  }

  private chunk(idx: number, { id, duration } = this.clip!): Promise<AudioBuffer[]> {
    const key = `${id}:${idx}`;
    const hit = this.cache.get(key);
    if (hit) {
      this.cache.delete(key); // 최근 쓴 것을 뒤로
      this.cache.set(key, hit);
      return hit;
    }
    const from = idx * CHUNK;
    const p = this.load(id, from, Math.min(CHUNK, Math.max(0.05, duration - from))).then((bytes) => {
      const pcm = new Int16Array(bytes.slice().buffer);
      const frames = Math.max(1, Math.floor(pcm.length / PREVIEW_CHANNELS));
      return SOUND_KEYS.map((_, k) => {
        const b = this.context().createBuffer(2, frames, PREVIEW_RATE);
        for (let ch = 0; ch < 2; ch++) {
          const out = b.getChannelData(ch);
          for (let i = 0, j = k * 2 + ch; j < pcm.length; i++, j += PREVIEW_CHANNELS) out[i] = pcm[j] / 32768;
        }
        return b;
      });
    });
    p.catch(() => this.cache.delete(key)); // 실패한 것은 다음에 다시 읽는다
    this.cache.set(key, p);
    while (this.cache.size > KEEP_CHUNKS) this.cache.delete(this.cache.keys().next().value!);
    return p;
  }

  /** 영상이 실제로 움직이기 시작한 때 그 위치에 맞춰 튼다 */
  private async start(): Promise<void> {
    this.stop();
    if (!this.on || !this.clip) return;
    const run = this.run;
    const ctx = this.context();
    const first = Math.floor(this.video.currentTime / CHUNK);
    const bufs = await this.chunk(first).catch(() => null);
    if (run !== this.run || !bufs || this.video.paused) return;
    // 스피커로 나가기까지 걸리는 시간만큼 앞선 소리를 튼다
    this.base = { mediaAt: this.video.currentTime + 0.02 + this.latency(), ctxAt: ctx.currentTime + 0.02 };
    this.nextChunk = first;
    this.schedule(bufs);
  }

  private latency(): number {
    return this.ctx?.outputLatency || this.ctx?.baseLatency || 0;
  }

  private schedule(bufs: AudioBuffer[]): void {
    const ctx = this.ctx!;
    const { mediaAt, ctxAt } = this.base!;
    const from = this.nextChunk * CHUNK;
    const when = ctxAt + (from - mediaAt);
    const offset = Math.max(0, ctx.currentTime - when, mediaAt - from);
    bufs.forEach((b, i) => {
      if (offset >= b.duration) return;
      const s = ctx.createBufferSource();
      s.buffer = b;
      s.connect(this.gains[i]);
      s.start(when + offset, offset);
      s.onended = () => (this.playing = this.playing.filter((x) => x !== s));
      this.playing.push(s);
    });
    this.nextChunk++;
  }

  /** 다음 조각을 미리 이어 붙이고, 영상과 어긋나면 다시 맞춘다 */
  private follow(): void {
    if (!this.base || !this.clip || !this.ctx || this.video.paused) return;
    const heard = this.base.mediaAt + (this.ctx.currentTime - this.base.ctxAt) - this.latency();
    if (Math.abs(heard - this.video.currentTime) > MAX_DRIFT) {
      void this.start();
      return;
    }
    const from = this.nextChunk * CHUNK;
    if (from >= this.clip.duration || from - heard > 4) return;
    const run = this.run;
    const idx = this.nextChunk;
    void this.chunk(idx)
      .then((b) => {
        if (run === this.run && this.base && idx === this.nextChunk) this.schedule(b);
      })
      .catch(() => undefined);
  }
}
