import type { ClipView } from '../shared/types';
import { mainFight } from '../shared/clipName';

const W = 256;
const H = 144;
const KEEP = 200;

/** 이 클립에서 무슨 일이 있었는지 가장 잘 보이는 시각: 가장 큰 교전의 한가운데, 없으면 클립 가운데 */
function keyMoment(clip: ClipView, duration: number): number {
  const e = mainFight(clip);
  const t = e ? ((e.start + e.end) / 2 - clip.startAt) / 1000 : duration / 2;
  return Math.min(Math.max(0, t), Math.max(0, duration - 0.1));
}

/** 클립 그림. 영상을 하나씩만 열어 그리고, 한 번 그린 것은 기억해 둔다 */
export class ClipThumbs {
  private readonly cache = new Map<string, HTMLCanvasElement>();
  private queue: { clip: ClipView; canvas: HTMLCanvasElement }[] = [];
  private running = false;

  static canvas(cls: string): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.className = cls;
    c.width = W;
    c.height = H;
    return c;
  }

  fill(canvas: HTMLCanvasElement, clip: ClipView): void {
    const done = this.cache.get(clip.id);
    if (done) canvas.getContext('2d')?.drawImage(done, 0, 0);
    else {
      this.queue.push({ clip, canvas });
      if (!this.running) void this.run();
    }
  }

  private async run(): Promise<void> {
    this.running = true;
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'auto';
    await Promise.resolve(); // 부른 쪽이 canvas 를 화면에 붙일 때까지
    for (let job = this.queue.shift(); job; job = this.queue.shift()) {
      const { clip, canvas } = job;
      if (!canvas.isConnected) continue; // 화면이 바뀌어 필요 없어짐
      const done = this.cache.get(clip.id) ?? (await this.draw(v, clip));
      if (!done) continue;
      this.cache.set(clip.id, done);
      if (this.cache.size > KEEP) this.cache.delete(this.cache.keys().next().value!);
      canvas.getContext('2d')?.drawImage(done, 0, 0);
    }
    v.onerror = null;
    v.removeAttribute('src');
    v.load();
    this.running = false;
  }

  private draw(v: HTMLVideoElement, clip: ClipView): Promise<HTMLCanvasElement | null> {
    return new Promise((resolve) => {
      const end = (c: HTMLCanvasElement | null) => {
        clearTimeout(timer);
        v.onerror = v.onloadedmetadata = v.onseeked = null;
        resolve(c);
      };
      const timer = setTimeout(() => end(null), 5000);
      v.onerror = () => end(null);
      v.onloadedmetadata = () => (v.currentTime = keyMoment(clip, v.duration));
      v.onseeked = () => {
        const c = ClipThumbs.canvas('');
        const s = Math.min(W / v.videoWidth, H / v.videoHeight);
        const [w, h] = [v.videoWidth * s, v.videoHeight * s];
        c.getContext('2d')?.drawImage(v, (W - w) / 2, (H - h) / 2, w, h);
        end(c);
      };
      v.src = clip.fileUrl;
    });
  }
}
