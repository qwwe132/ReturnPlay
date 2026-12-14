import type { ClipView, Notice, RendererApi } from '../shared/types';
import { askConfirm } from './ask';
import {
  allSoundsOn,
  comfortableSeconds,
  EDIT_SIZES,
  fightRange,
  planOutput,
  SOUND_KEYS,
  SOUND_LABELS,
  type EditClipInfo,
  type EditProgress,
  type EditSize,
  type EditSounds,
} from '../shared/clipEdit';
import type { ClipName } from '../shared/clipName';
import { ICONS } from './icons';
import { ClipThumbs } from './clipThumbs';
import { SoundMixer } from './soundMixer';

interface Item {
  clip: ClipView;
  info: EditClipInfo;
  start: number;
  end: number;
  thumb: HTMLCanvasElement;
}

interface Deps {
  api: RendererApi;
  /** 클립 이름과 그 클립이 속한 판 제목 */
  nameOf: (c: ClipView) => ClipName & { match: string };
  thumbs: ClipThumbs;
  toast: (n: Notice) => void;
  show: () => void;
  back: () => void;
  /** 넣고 뺄 클립 다시 고르기 (지금 넣은 클립 id) */
  pick: (ids: string[]) => void;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const pad = (n: number) => String(n).padStart(2, '0');
/** 0:07 — 보여 줄 때만 초 아래를 버린다 (자르는 지점은 프레임 단위 그대로). 끝 프레임(8.99초)이 8초로 보이지 않게 반 프레임쯤 더한다 */
const fmt = (s: number) => {
  const t = Math.floor(Math.max(0, s) + 0.02);
  return `${Math.floor(t / 60)}:${pad(t % 60)}`;
};
const clock = (ms: number) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};
const mb = (bytes: number) => `${(bytes / 1_000_000).toFixed(1)}MB`;
const errText = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** 이보다 짧게는 못 자름 (초) */
const MIN_LEN = 0.2;
/** 가장 크게 늘렸을 때 1초의 폭 (px) */
const MAX_PX_PER_SEC = 120;

/** 타임라인에서 클립 끝을 끄는 중 */
interface Trim {
  edge: 'start' | 'end';
  x: number;
  /** 끌기 시작했을 때의 자른 지점과 클립 길이, 막대 전체가 나타내던 길이 (끄는 동안 배율을 고정) */
  from: number;
  len: number;
  total: number;
}

/**
 * 클립 편집 화면: 고른 클립이 이어진 타임라인 하나에서 블록 양 끝을 끌어 자르고, 순서를 바꾸거나 빼고, 소리를 골라 새 파일 하나로 저장.
 */
export class EditView {
  private items: Item[] = [];
  private cur = 0;
  private sounds: EditSounds = { game: true, other: true, mic: true };
  private size: EditSize = 'original';
  private saving: EditProgress | null = null;
  private blocked: string | null = null;
  private done: string | null = null;
  private error: string | null = null;
  private trim: Trim | null = null;
  /** 타임라인 확대 (1 = 전체가 한눈에) */
  private zoom = 1;
  /** 보던 클립을 바꿀 때마다 올라감 — 늦게 끝난 예전 작업을 버리려고 */
  private gen = 0;
  private openGen = 0;
  private wantPlay = false;
  private active = false;
  /** 화면에 나오는 영상과, 다음 클립을 시작 지점에 세워 두는 영상. 넘어갈 때 둘을 맞바꿔 끊기지 않게 한다 */
  private video = $<HTMLVideoElement>('editVideo');
  private spare = $<HTMLVideoElement>('editVideo2');
  private readonly mixer: SoundMixer;

  constructor(private readonly d: Deps) {
    this.mixer = new SoundMixer(this.video, [this.spare], (id, from, sec) => d.api.editAudio(id, from, sec));
    this.bind();
  }

  get busy(): boolean {
    return !!this.saving;
  }

  /** keep: 지금 편집하던 것에서 클립만 넣고 뺀다 (남은 클립의 자른 지점·순서와 소리·크기는 그대로) */
  async open(clips: ClipView[], keep = false): Promise<void> {
    // 저장 중에는 편집 내용을 바꾸지 않고 그 화면으로 돌아간다
    if (this.saving) {
      this.active = true;
      this.d.show();
      this.d.toast({ level: 'info', message: '저장이 끝난 뒤에 다른 클립을 편집할 수 있습니다' });
      return;
    }
    const list = clips.filter((c) => !c.missing).sort((a, b) => a.startAt - b.startAt);
    if (!list.length) {
      this.d.toast({ level: 'info', message: '편집할 클립이 없습니다' });
      return;
    }
    const gen = ++this.openGen;
    const fresh = keep ? list.filter((c) => !this.items.some((i) => i.clip.id === c.id)) : list;
    const infos = new Map(fresh.length ? (await this.d.api.editProbe(fresh.map((c) => c.id))).map((i) => [i.id, i]) : []);
    if (gen !== this.openGen) return;
    const ok = fresh.filter((c) => infos.has(c.id));
    if (ok.length < fresh.length) this.d.toast({ level: 'error', message: `클립 ${fresh.length - ok.length}개는 파일을 읽지 못해 뺐습니다` });
    const before = keep ? this.items : [];
    const kept = before.filter((i) => list.some((c) => c.id === i.clip.id));
    if (!ok.length && !kept.length) return;
    const now = keep ? this.item : undefined;
    const byTime = before.every((i, n) => !n || before[n - 1].clip.startAt <= i.clip.startAt);
    const added = ok.map((clip) => {
      const info = infos.get(clip.id)!;
      return { clip, info, start: 0, end: info.duration, thumb: ClipThumbs.canvas('ed-thumb') };
    });
    this.items = [...kept, ...added];
    // 순서를 손대지 않았으면 시간순으로 끼워 넣고, 바꿔 놨으면 그 순서 뒤에 붙인다
    if (byTime) this.items.sort((a, b) => a.clip.startAt - b.clip.startAt);
    this.cur = Math.max(0, now ? this.items.indexOf(now) : 0);
    this.done = this.error = null;
    if (!keep) {
      this.sounds = { game: true, other: true, mic: true };
      this.mixer.clear();
    }
    this.active = true;
    this.trim = null;
    this.zoom = 1;
    this.d.show();
    void this.refreshBlocked();
    this.select(this.cur);
    for (const i of added) this.d.thumbs.fill(i.thumb, i.clip);
  }

  /** 고르기에서 취소하고 편집하던 화면으로 */
  resume(): void {
    if (!this.items.length) return this.d.back(); // 그 사이 클립이 모두 지워짐
    this.active = true;
    this.d.show();
    void this.refreshBlocked();
    this.render();
  }

  /** 다른 화면으로 나갈 때 (저장은 계속된다) */
  hide(): void {
    this.active = false;
    this.pause();
  }

  /** 목록에서 지워진 클립은 편집에서도 뺀다 */
  sync(clips: ClipView[]): void {
    const alive = new Set(clips.map((c) => c.id));
    for (const it of [...this.items]) if (!alive.has(it.clip.id)) this.remove(this.items.indexOf(it));
  }

  // ---------- 재생 ----------

  private get item(): Item | undefined {
    return this.items[this.cur];
  }

  /** i 번째 클립을 화면에 올리고 at 초로. play 면 준비되는 대로 재생 */
  private select(i: number, at?: number, play = false): void {
    const it = this.items[i];
    if (!it) return;
    const gen = ++this.gen;
    this.mixer.stop();
    this.cur = i;
    this.wantPlay = play;
    const t = at ?? it.start;
    if (this.video.dataset.clip !== it.clip.id && this.spare.dataset.clip === it.clip.id) {
      this.video.pause();
      [this.video, this.spare] = [this.spare, this.video];
      this.video.classList.add('on');
      this.spare.classList.remove('on');
      this.mixer.use(this.video);
    }
    const go = () => {
      if (gen !== this.gen) return;
      // 이미 그 자리에 세워 둔 영상이면 다시 찾지 않는다 (찾는 동안 화면이 멈춤)
      if (Math.abs(this.video.currentTime - t) > 0.001) this.video.currentTime = Math.min(t, it.info.duration - 0.001);
      if (play) void this.play();
    };
    if (this.video.dataset.clip !== it.clip.id) {
      this.video.pause();
      this.video.dataset.clip = it.clip.id;
      this.video.src = it.clip.fileUrl;
      this.video.addEventListener('loadedmetadata', go, { once: true });
    } else {
      if (!play) this.video.pause();
      if (this.video.readyState > 0) go();
      else this.video.addEventListener('loadedmetadata', go, { once: true });
    }
    this.mixer.prefetch(it.clip.id, t, it.info.duration, this.useMixer);
    this.render();
    this.prime();
  }

  /** 다음 클립을 시작 지점에 미리 세워 둔다 */
  private prime(): void {
    const next = this.items[this.cur + 1];
    const v = this.spare;
    if (!next) return this.release(v);
    if (v.dataset.clip !== next.clip.id) {
      v.dataset.clip = next.clip.id;
      v.src = next.clip.fileUrl;
      v.addEventListener('loadedmetadata', () => v === this.spare && v.dataset.clip === next.clip.id && (v.currentTime = next.start), { once: true });
    } else if (v.readyState > 0 && Math.abs(v.currentTime - next.start) > 0.001) v.currentTime = next.start;
    if (this.useMixer) this.mixer.warm(next.clip.id, next.start, next.info.duration);
  }

  private release(v: HTMLVideoElement): void {
    if (!v.dataset.clip) return;
    delete v.dataset.clip;
    v.removeAttribute('src');
    v.load();
  }

  private async play(): Promise<void> {
    const it = this.item;
    if (!it) return;
    const gen = this.gen;
    this.wantPlay = true;
    // 맨 끝에서 다시 누르면 처음부터
    const atEnd = this.video.currentTime >= it.end - this.frame;
    if (atEnd && this.cur === this.items.length - 1 && this.cur > 0) return this.select(0, undefined, true);
    if (atEnd || this.video.currentTime < it.start - this.frame) this.video.currentTime = it.start;
    try {
      // 소리를 일부만 켰으면 섞을 소리를 먼저 읽어 와서, 앞부분 소리가 비지 않게
      if (this.useMixer) await this.mixer.ready(it.clip.id, this.video.currentTime, it.info.duration);
    } catch (e) {
      this.d.toast({ level: 'error', message: errText(e) });
    }
    if (gen !== this.gen || !this.wantPlay) return;
    await this.video.play().catch(() => undefined);
  }

  private pause(): void {
    this.wantPlay = false;
    this.video.pause();
    this.mixer.stop();
  }

  private toggle(): void {
    if (this.wantPlay) this.pause();
    else void this.play();
    this.renderBar();
  }

  private get frame(): number {
    return 1 / (this.item?.info.fps ?? 60);
  }

  /** 화면에 보이는 프레임의 번호 */
  private frameIndex(t = this.video.currentTime): number {
    return Math.floor(t / this.frame + 0.01);
  }

  /** 지금 클립 안에서 원본 시각 t 의 장면을 보여 준다 (끄는 동안엔 잘린 부분도) */
  private cue(t: number): void {
    const it = this.item;
    if (!it) return;
    this.video.currentTime = Math.max(0, Math.min(t, it.info.duration - 0.001));
    this.renderBar();
  }

  // ---------- 타임라인 위치 (저장될 영상 기준 초) ----------

  /** i 번째 클립이 저장될 영상에서 시작하는 시각 */
  private offset(i: number): number {
    return this.items.slice(0, i).reduce((a, x) => a + x.end - x.start, 0);
  }

  /** 저장될 영상에서 지금 위치 */
  private get at(): number {
    const it = this.item;
    if (!it) return 0;
    const t = this.video.dataset.clip === it.clip.id && this.video.readyState > 0 ? this.video.currentTime : it.start;
    return this.offset(this.cur) + Math.min(Math.max(0, t - it.start), it.end - it.start);
  }

  private seek(t: number, play = this.wantPlay): void {
    let left = Math.max(0, t);
    let i = 0;
    while (i < this.items.length - 1 && left >= this.items[i].end - this.items[i].start) {
      left -= this.items[i].end - this.items[i].start;
      i++;
    }
    const it = this.items[i];
    const at = Math.min(it.start + left, it.end - 0.5 / it.info.fps);
    if (i !== this.cur) return this.select(i, at, play);
    this.video.currentTime = at;
    this.renderBar();
  }

  /** 몇 초 앞뒤로 */
  private jump(sec: number): void {
    this.seek(this.at + sec);
  }

  private step(frames: number): void {
    this.pause();
    this.seek((Math.floor(this.at / this.frame + 0.01) + frames + 0.5) * this.frame);
  }

  private tick(): void {
    const it = this.item;
    if (!this.active || !it) return;
    const v = this.video;
    if (this.wantPlay && !v.paused && !v.seeking && v.dataset.clip === it.clip.id && v.currentTime >= it.end - this.frame / 2) {
      if (this.cur + 1 < this.items.length) this.select(this.cur + 1, undefined, true);
      else {
        this.pause();
        this.cue(it.end - this.frame / 2);
      }
    }
    this.renderBar();
    if (this.wantPlay) this.follow();
  }

  // ---------- 자르기 ----------

  private setStart(t: number): void {
    const it = this.item;
    if (!it || this.saving) return;
    it.start = Math.max(0, Math.min(this.frameIndex(t) * this.frame, it.end - MIN_LEN));
    this.changed();
  }

  /** 지금 보이는 프레임까지 담는다 */
  private setEnd(t: number): void {
    const it = this.item;
    if (!it || this.saving) return;
    it.end = Math.min(it.info.duration, Math.max(it.start + MIN_LEN, (this.frameIndex(t) + 1) * this.frame));
    this.changed();
  }

  private fit(list: Item[]): void {
    if (this.saving) return;
    for (const it of list) {
      const r = fightRange(it.clip, it.info.duration);
      if (r) [it.start, it.end] = [r.start, r.end];
    }
    this.changed();
    this.cue(this.item?.start ?? 0);
  }

  private move(i: number, to: number): void {
    if (this.saving || to < 0 || to >= this.items.length || i === to) return;
    const now = this.item;
    const [it] = this.items.splice(i, 1);
    this.items.splice(to, 0, it);
    this.cur = this.items.indexOf(now!);
    this.changed();
  }

  private remove(i: number): void {
    if (!this.items[i]) return;
    const wasCur = i === this.cur;
    this.items.splice(i, 1);
    if (!this.items.length) {
      this.pause();
      this.gen++;
      this.release(this.video);
      this.release(this.spare);
      if (this.active) this.d.back();
      return;
    }
    if (i < this.cur) this.cur--;
    this.cur = Math.min(this.cur, this.items.length - 1);
    this.changed();
    if (wasCur) this.select(this.cur);
  }

  private changed(): void {
    this.done = this.error = null;
    this.render();
    this.prime();
  }

  // ---------- 소리 ----------

  /** 모든 클립의 소리 구성을 알 때만 따로 끌 수 있다 */
  private get soundsKnown(): boolean {
    return this.items.every((i) => i.info.soundsKnown);
  }
  private get effective(): EditSounds {
    return this.soundsKnown ? this.sounds : { game: true, other: true, mic: true };
  }
  private get useMixer(): boolean {
    return !allSoundsOn(this.effective);
  }

  private applySounds(): void {
    this.mixer.set(this.effective, this.useMixer, Number($<HTMLInputElement>('editVolume').value));
  }

  // ---------- 저장 ----------

  private get seconds(): number {
    return this.items.reduce((a, i) => a + i.end - i.start, 0);
  }

  private async refreshBlocked(): Promise<void> {
    const b = await this.d.api.editBlocked().catch(() => null);
    if (b === this.blocked) return;
    this.blocked = b;
    this.renderSide();
  }

  private async save(): Promise<void> {
    if (this.saving || !this.items.length) return;
    const plan = this.plan();
    if (plan.quality === 'bad' && !(await askConfirm(`그래도 저장할까요?\n${this.size}MB 에 담기에는 길어서 화면이 많이 뭉개집니다 (${plan.height}p).`, { ok: '저장' }))) return;
    this.pause();
    this.done = this.error = null;
    this.saving = { ratio: 0, attempt: 1 };
    this.render();
    try {
      const r = await this.d.api.editSave({
        items: this.items.map((i) => ({ clipId: i.clip.id, start: i.start, end: i.end })),
        sounds: this.effective,
        size: this.size,
      });
      if (r) {
        this.done = `저장했습니다 (${mb(r.bytes)})\n${r.path}`;
        this.d.toast({ level: 'success', message: `편집한 영상 저장: ${r.path}` });
      }
    } catch (e) {
      this.error = errText(e);
      this.d.toast({ level: 'error', message: this.error });
    } finally {
      this.saving = null;
      this.render();
      void this.refreshBlocked();
    }
  }

  private plan() {
    return planOutput(
      this.items.map((i) => i.info),
      this.seconds,
      this.size,
      SOUND_KEYS.some((k) => this.effective[k]),
    );
  }

  // ---------- 그리기 ----------

  private render(): void {
    if (!this.items.length) return;
    this.names.clear(); // 판 제목이 바뀌었을 수 있으니 전체를 그릴 때마다 새로 찾는다
    this.applySounds();
    this.renderBar();
    this.renderTrack();
    this.renderList();
    this.renderSide();
  }

  /** 한 번 그리는 동안(그리고 끝을 끄는 동안) 클립 이름을 다시 찾지 않게 */
  private names = new Map<string, ClipName & { match: string }>();
  private nameOf(c: ClipView): ClipName & { match: string } {
    let n = this.names.get(c.id);
    if (!n) this.names.set(c.id, (n = this.d.nameOf(c)));
    return n;
  }

  /** 마지막으로 화면에 쓴 재생 위치·시간 — 매 프레임 불려도 바뀐 것만 쓴다 */
  private shownHead = '';
  private shownTime = '';

  /** 재생 위치·시간·재생 버튼 */
  private renderBar(): void {
    const it = this.item;
    if (!it) return;
    const at = this.at;
    const head = `${this.pct(this.origin + at)}%`;
    if (head !== this.shownHead) $('editHead').style.left = this.shownHead = head;
    const time = `${fmt(at)} / ${fmt(this.seconds)}`;
    if (time !== this.shownTime) $('editTime').textContent = this.shownTime = time;
    const b = $('editPlay');
    const name = this.wantPlay ? 'vcPause' : 'vcPlay';
    if (b.dataset.icon !== name) {
      b.dataset.icon = name;
      b.innerHTML = ICONS[name];
    }
  }

  /** 막대에서의 위치 (%). 끄는 동안은 배율이 바뀌지 않게 시작할 때의 길이로 잰다 */
  private pct(sec: number): number {
    return (sec / (this.trim?.total ?? this.seconds)) * 100;
  }

  /** 앞쪽 끝을 끄는 동안은 뒤쪽 끝이 제자리에 있게 전체를 밀어, 잡은 끝이 마우스를 따라오게 한다 */
  private get origin(): number {
    const it = this.item;
    return it && this.trim?.edge === 'start' ? this.trim.len - (it.end - it.start) : 0;
  }

  /** 타임라인: 자르고 남은 클립이 이어 붙일 순서대로. 블록 양 끝이 자르는 손잡이, 아래는 클립 이름표 */
  private renderTrack(): void {
    const saving = !!this.saving;
    $('editTrack').style.width = `${this.zoom * 100}%`;
    const segs: HTMLElement[] = [];
    const names: HTMLElement[] = [];
    let at = this.origin;
    this.items.forEach((it, i) => {
      const len = it.end - it.start;
      const n = this.nameOf(it.clip);
      const cls = i === this.cur ? 'cur' : undefined;
      const seg = h('div', cls);
      const tag = h('div', cls);
      for (const e of [seg, tag]) {
        e.style.left = `${this.pct(at)}%`;
        e.style.width = `${this.pct(len)}%`;
      }
      at += len;
      for (const e of it.clip.engagements ?? []) {
        const a = Math.max(0, (e.start - it.clip.startAt) / 1000 - it.start);
        const b = Math.min(len, (e.end - it.clip.startAt) / 1000 - it.start);
        if (b <= a) continue;
        const m = h('i', e.score > 0 ? 'pvp' : undefined);
        m.style.left = `${(a / len) * 100}%`;
        m.style.width = `${((b - a) / len) * 100}%`;
        seg.append(m);
      }
      if (!saving)
        for (const edge of ['start', 'end'] as const) {
          const cut = edge === 'start' ? it.start : it.info.duration - it.end;
          const grip = h('b', cut > 0.05 ? 'cut' : undefined);
          grip.dataset.edge = edge;
          grip.dataset.i = String(i);
          grip.title = `끌어서 ${edge === 'start' ? '앞' : '뒤'}을 자릅니다${cut > 0.05 ? `. 잘린 ${cut >= 1 ? `${fmt(cut)} 은` : '부분은'} 바깥으로 끌면 되살아납니다` : ''}`;
          seg.append(grip);
        }
      tag.append(h('em', undefined, String(i + 1)), `${n.time} ${n.what}`);
      tag.title = `${i + 1}. ${n.match} · ${n.tip} · ${n.what} (${fmt(len)})`;
      segs.push(seg);
      names.push(tag);
    });
    $('editSegs').replaceChildren(...segs);
    $('editNames').replaceChildren(...names);

    const it = this.item!;
    $('editRange').textContent = `${this.items.length > 1 ? `${this.cur + 1}번 클립 ` : ''}${fmt(it.end - it.start)} (원본 ${fmt(it.start)} ~ ${fmt(it.end)} / ${fmt(it.info.duration)})`;
    const canFit = !!fightRange(it.clip, it.info.duration);
    $('editFit').title = canFit ? '지금 클립을 감지된 교전의 3초 앞부터 2초 뒤까지로 자릅니다' : '이 클립에는 감지된 교전이 없습니다 (직접 저장한 클립)';
    $('editFitAll').hidden = this.items.length < 2;
    for (const id of ['editIn', 'editOut', 'editWhole', 'editFitAll']) $<HTMLButtonElement>(id).disabled = saving;
    $<HTMLButtonElement>('editFit').disabled = !canFit || saving;
    $<HTMLButtonElement>('editZoomOut').disabled = this.zoom <= 1;
    $<HTMLButtonElement>('editZoomIn').disabled = this.zoom >= this.maxZoom;
  }

  private get maxZoom(): number {
    return Math.max(1, (this.seconds * MAX_PX_PER_SEC) / ($('editScroll').clientWidth || 800));
  }

  /** 배율을 바꿔도 keep 초(기본: 재생 위치)가 화면의 같은 자리에 있게 */
  private setZoom(z: number, keep = this.at): void {
    const box = $('editScroll');
    const x = (keep / this.seconds) * box.scrollWidth - box.scrollLeft;
    this.zoom = Math.min(this.maxZoom, Math.max(1, z));
    this.renderTrack();
    this.renderBar();
    const near = Math.min(box.clientWidth, Math.max(0, x));
    box.scrollLeft = (keep / this.seconds) * box.scrollWidth - near;
  }

  /** 확대해 놓았을 때 재생 위치가 화면 밖으로 나가면 따라간다 */
  private follow(): void {
    if (this.zoom <= 1 || this.trim) return;
    const box = $('editScroll');
    const x = (this.at / this.seconds) * box.scrollWidth;
    if (x < box.scrollLeft || x > box.scrollLeft + box.clientWidth - 20) box.scrollLeft = x - box.clientWidth * 0.1;
  }

  private renderList(): void {
    const many = this.items.length > 1;
    $<HTMLButtonElement>('editRepick').disabled = !!this.saving;
    $('editListHead').textContent = many ? '이어 붙일 순서 — 끌거나 화살표로 바꾸고, ✕ 로 뺍니다 (원본 클립은 그대로)' : '클립 하나 — 자르기만 합니다 (원본 클립은 그대로)';
    // 여러 판을 섞었을 때만 어느 판인지 보여 준다 (한 판이면 모두 같은 말)
    const mixed = new Set(this.items.map((x) => this.nameOf(x.clip).match)).size > 1;
    $('editList').replaceChildren(...this.items.map((it, i) => this.card(it, i, many, mixed)));
  }

  private card(it: Item, i: number, many: boolean, mixed: boolean): HTMLElement {
    const card = h('div', `ed-card${i === this.cur ? ' sel' : ''}`);
    const cut = it.start > 0.001 || it.end < it.info.duration - 0.001;
    const n = this.nameOf(it.clip);
    card.title = `${n.match} · ${n.tip}`;
    const body = h('div', 'ed-card-body');
    body.append(
      h('b', undefined, `${many ? `${i + 1}. ` : ''}${n.time} ${n.what}`),
      h('span', 'muted', mixed ? n.match : clock(it.clip.startAt)),
      h('span', cut ? 'cut' : 'muted', cut ? `${fmt(it.end - it.start)} (원본 ${fmt(it.info.duration)})` : fmt(it.info.duration)),
    );
    card.append(it.thumb, body);
    card.addEventListener('click', () => this.select(i));
    if (!many) return card;

    const btns = h('div', 'ed-card-btns');
    const btn = (text: string, title: string, off: boolean, run: () => void) => {
      const b = h('button', undefined, text);
      b.title = title;
      b.disabled = off || !!this.saving;
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        run();
      });
      btns.append(b);
    };
    btn('◀', '앞으로', i === 0, () => this.move(i, i - 1));
    btn('▶', '뒤로', i === this.items.length - 1, () => this.move(i, i + 1));
    btn('✕', '편집에서 빼기 (클립은 지워지지 않음)', false, () => this.remove(i));
    card.append(btns);

    const TYPE = 'text/x-edit-item';
    card.draggable = !this.saving;
    card.addEventListener('dragstart', (e) => e.dataTransfer?.setData(TYPE, String(i)));
    card.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types.includes(TYPE)) return;
      e.preventDefault();
      card.classList.add('over');
    });
    card.addEventListener('dragleave', () => card.classList.remove('over'));
    card.addEventListener('drop', (e) => {
      e.preventDefault();
      card.classList.remove('over');
      const from = e.dataTransfer?.getData(TYPE);
      if (from) this.move(Number(from), i);
    });
    return card;
  }

  private renderSide(): void {
    if (!this.items.length) return;
    const saving = !!this.saving;
    const known = this.soundsKnown;
    $('editSounds').hidden = !known;
    $('editSoundsNote').textContent = known
      ? '끈 소리는 저장한 영상에 전혀 들어가지 않습니다. 디스코드와 음악은 둘 다 게임 외 소리입니다.'
      : `소리 구성을 알 수 없는 예전 클립${this.items.length > 1 ? '이 섞여 있어' : '이라'} 소리를 따로 끌 수 없습니다. 녹음된 소리가 모두 들어갑니다.`;
    $('editSoundsNote').classList.toggle('warn', !known);
    for (const k of SOUND_KEYS) {
      const c = $<HTMLInputElement>(`editSound-${k}`);
      c.checked = this.sounds[k];
      c.disabled = saving;
    }
    const size = $<HTMLSelectElement>('editSize');
    size.value = String(this.size);
    size.disabled = saving;

    const plan = this.plan();
    // 다시 인코딩하면 화질을 지키려고 원본보다 조금 커진다 (상한 1.3배, clipEditor renderArgs). 안 자른 클립 하나는 그대로 복사
    const asIs = this.items.length === 1 && this.seconds >= this.items[0].info.duration - 0.02;
    const est = this.items.reduce((a, i) => a + ((i.end - i.start) * (i.info.videoKbps * (asIs ? 1 : 1.3) + plan.audioKbps) * 1000) / 8, 0);
    $('editSummary').textContent = [
      this.items.length > 1 ? `클립 ${this.items.length}개` : '',
      `길이 ${fmt(this.seconds)}`,
      `${plan.height}p ${Math.round(plan.fps)}프레임`,
      this.size === 'original' ? `약 ${mb(est)}` : `${this.size}MB 이하`,
    ]
      .filter(Boolean)
      .join(' · ');
    const max = comfortableSeconds(this.items.map((i) => i.info), this.size, plan.audioKbps > 0);
    const maxText = max >= 60 ? `${Math.floor(max / 60)}분${max % 60 ? ` ${max % 60}초` : ''}` : `${max}초`;
    const why = { good: '', soft: '길이에 비해 용량이 작아 화면이 흐릿해집니다.', bad: '길이에 비해 용량이 작아 화면이 많이 뭉개집니다.', impossible: `너무 길어서 ${this.size}MB 에 담을 수 없습니다.` }[plan.quality];
    $('editWarn').textContent = why && `${why} ${this.size}MB 에는 ${maxText} 정도까지가 알맞습니다.`;
    $('editWarn').classList.toggle('bad', plan.quality === 'bad' || plan.quality === 'impossible');

    const btn = $<HTMLButtonElement>('editSave');
    btn.hidden = saving;
    btn.disabled = plan.quality === 'impossible' || !!this.blocked;
    $('editBlocked').textContent = saving ? '' : (this.blocked ?? '');
    $('editProgress').hidden = !saving;
    this.renderProgress();
    const msg = $('editResult');
    msg.textContent = this.error ?? this.done ?? '';
    msg.classList.toggle('err', !!this.error);
    $('editReveal').hidden = !this.done;
  }

  private renderProgress(): void {
    const p = this.saving;
    if (!p) return;
    const pct = Math.floor(p.ratio * 100);
    $('editFill').style.width = `${pct}%`;
    $('editPct').textContent = p.attempt > 1 ? `크기를 맞추려고 다시 만드는 중 (${p.attempt}번째) ${pct}%` : `저장하는 중 ${pct}%`;
  }

  // ---------- 조작 ----------

  private bind(): void {
    const on = (id: string, run: () => void) =>
      $(id).addEventListener('click', () => {
        run();
        (document.activeElement as HTMLElement | null)?.blur(); // 단축키가 다시 영상에 가도록
      });
    on('editBack', () => this.d.back());
    on('editRepick', () => this.d.pick(this.items.map((i) => i.clip.id)));
    on('editPlay', () => this.toggle());
    on('editZoomIn', () => this.setZoom(this.zoom * 2));
    on('editZoomOut', () => this.setZoom(this.zoom / 2));
    on('editBack5', () => this.jump(-5));
    on('editFwd5', () => this.jump(5));
    on('editBackF', () => this.step(-1));
    on('editFwdF', () => this.step(1));
    on('editIn', () => this.setStart(this.video.currentTime));
    on('editOut', () => this.setEnd(this.video.currentTime));
    on('editFit', () => this.item && this.fit([this.item]));
    on('editFitAll', () => this.fit(this.items));
    on('editWhole', () => {
      const it = this.item;
      if (!it || this.saving) return;
      [it.start, it.end] = [0, it.info.duration];
      this.changed();
    });
    on('editSave', () => void this.save());
    on('editCancel', () => void this.d.api.editCancel());
    on('editReveal', () => void this.d.api.editReveal());
    for (const k of SOUND_KEYS) {
      const c = $<HTMLInputElement>(`editSound-${k}`);
      c.parentElement!.append(SOUND_LABELS[k]);
      c.addEventListener('change', () => {
        // 재생 중이면 끈 소리를 바로 멈추고, 새로 섞을 소리가 준비되면 이어 간다
        const resume = this.wantPlay;
        if (resume) this.pause();
        this.sounds[k] = c.checked;
        c.blur();
        this.changed();
        if (resume) void this.play();
      });
    }
    const size = $<HTMLSelectElement>('editSize');
    size.replaceChildren(
      ...EDIT_SIZES.map((s) => {
        const o = h('option', undefined, s === 'original' ? '원본 화질' : `${s}MB 이하`);
        o.value = String(s);
        return o;
      }),
    );
    size.addEventListener('change', () => {
      this.size = EDIT_SIZES.find((s) => String(s) === size.value) ?? 'original';
      size.blur();
      this.changed();
    });
    const vol = $<HTMLInputElement>('editVolume');
    vol.value = String(Number(localStorage.getItem('playbackVolume') ?? 1) || 1);
    vol.addEventListener('input', () => this.applySounds());
    vol.addEventListener('change', () => vol.blur());
    this.bindTrack();

    // 끝 지점은 timeupdate(0.25초 간격)보다 촘촘히 봐야 정확히 멈춘다
    const loop = () => {
      if (this.active) this.tick();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
    for (const v of [this.video, this.spare]) {
      v.addEventListener('click', () => this.toggle());
      v.addEventListener('ended', () => {
        if (!this.active || v !== this.video) return;
        if (this.wantPlay && this.cur + 1 < this.items.length) this.select(this.cur + 1, undefined, true);
        else this.pause();
        this.renderBar();
      });
      v.addEventListener('error', () => {
        if (this.active && v === this.video && v.dataset.clip) this.d.toast({ level: 'error', message: '이 클립을 재생할 수 없습니다 (파일이 없거나 지원하지 않는 코덱)' });
      });
    }
    setInterval(() => this.active && void this.refreshBlocked(), 2000);
    this.d.api.onEditProgress((p) => {
      if (!this.saving) return;
      this.saving = p;
      this.renderProgress();
    });
    document.addEventListener('keydown', (e) => this.key(e), true);
  }

  /** 타임라인: 블록 끝을 끌면 자르면서 그 지점 화면을 보여 주고, 다른 곳을 누르거나 끌면 이동 */
  private bindTrack(): void {
    const bar = $('editBar');
    const box = $('editScroll');
    let seeking = false;
    let resume = false;
    const timeAt = (x: number) => {
      const r = $('editTrack').getBoundingClientRect();
      return Math.min(1, Math.max(0, (x - r.left) / r.width)) * this.seconds;
    };
    const cut = (x: number) => {
      const it = this.item;
      const d = this.trim;
      if (!it || !d) return;
      const t = d.from + ((x - d.x) / $('editTrack').getBoundingClientRect().width) * d.total;
      const f = 1 / it.info.fps;
      if (d.edge === 'start') {
        it.start = Math.max(0, Math.min(Math.round(t / f) * f, it.end - MIN_LEN));
        this.cue(it.start + f / 2);
      } else {
        it.end = Math.min(it.info.duration, Math.max(Math.round(t / f) * f, it.start + MIN_LEN));
        this.cue(it.end - f / 2);
      }
      // 끄는 동안은 타임라인과 요약만 다시 그린다 (카드 목록·다음 클립 준비는 손을 뗄 때 한 번)
      this.done = this.error = null;
      this.renderTrack();
      this.renderSide();
    };
    bar.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !this.item) return;
      const grip = e.target as HTMLElement;
      const edge = grip.dataset.edge as 'start' | 'end' | undefined;
      resume = this.wantPlay && !edge;
      this.pause();
      bar.setPointerCapture(e.pointerId);
      if (!edge || this.saving) {
        seeking = true;
        this.seek(timeAt(e.clientX), false);
        return;
      }
      const i = Number(grip.dataset.i);
      const it = this.items[i];
      const f = 1 / it.info.fps;
      if (i !== this.cur) this.select(i, edge === 'start' ? it.start + f / 2 : it.end - f / 2);
      this.trim = { edge, x: e.clientX, from: it[edge], len: it.end - it.start, total: this.seconds };
      bar.classList.add('trimming');
    });
    bar.addEventListener('pointermove', (e) => {
      if (this.trim) cut(e.clientX);
      else if (seeking) this.seek(timeAt(e.clientX), false);
    });
    const end = () => {
      if (this.trim) {
        this.trim = null;
        bar.classList.remove('trimming');
        this.zoom = Math.min(this.zoom, this.maxZoom);
        this.render();
        this.prime();
      } else if (seeking && resume) void this.play();
      seeking = resume = false;
    };
    for (const ev of ['pointerup', 'pointercancel'] as const) bar.addEventListener(ev, end);
    // Ctrl+휠 = 마우스 자리를 기준으로 확대, 그냥 휠 = 좌우로 이동
    box.addEventListener(
      'wheel',
      (e) => {
        if (!this.items.length || this.trim) return;
        if (e.ctrlKey) {
          e.preventDefault();
          this.setZoom(this.zoom * (e.deltaY < 0 ? 1.5 : 1 / 1.5), timeAt(e.clientX));
        } else if (this.zoom > 1 && e.deltaY) {
          e.preventDefault();
          box.scrollLeft += e.deltaY;
        }
      },
      { passive: false },
    );
  }

  private key(e: KeyboardEvent): void {
    if (!this.active || document.querySelector('.modal:not([hidden])') || e.ctrlKey || e.altKey || e.metaKey) return;
    if ((e.target instanceof HTMLInputElement && e.target.type !== 'range') || e.target instanceof HTMLSelectElement) return;
    const run = {
      Space: () => this.toggle(),
      KeyI: () => this.setStart(this.video.currentTime),
      KeyO: () => this.setEnd(this.video.currentTime),
      ArrowLeft: () => this.jump(-5),
      ArrowRight: () => this.jump(5),
      Comma: () => this.step(-1),
      Period: () => this.step(1),
    }[e.code];
    if (!run) return;
    e.preventDefault();
    e.stopPropagation();
    run();
  }
}
