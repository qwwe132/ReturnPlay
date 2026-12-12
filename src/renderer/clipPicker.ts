import type { ClipView } from '../shared/types';
import { clipName, mainFight } from '../shared/clipName';
import { ClipThumbs } from './clipThumbs';

export interface PickGroup {
  key: string;
  startAt: number;
  /** 시작을 기록한 판인지 (아니면 클립 시각으로 묶은 구간) */
  recorded: boolean;
  clips: ClipView[];
}

interface Deps {
  groups: () => PickGroup[];
  titleOf: (g: PickGroup) => string;
  thumbs: ClipThumbs;
  show: () => void;
}

interface Request {
  /** 처음부터 펼쳐 둘 판 */
  keys: string[];
  checked: string[];
  confirmText: string;
  /** 고른 클립으로 편집 열기. 화면이 넘어가지 않았으면(읽기 실패) 고르기에 머문다 */
  done: (clips: ClipView[]) => Promise<void>;
  cancel: () => void;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const pad = (n: number) => String(n).padStart(2, '0');
const len = (s: number) => `${Math.floor(s / 60)}:${pad(Math.floor(s % 60))}`;
const day = (ms: number) => `${new Date(ms).getMonth() + 1}월 ${new Date(ms).getDate()}일`;
const clock = (ms: number, sec = true) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}${sec ? `:${pad(d.getSeconds())}` : ''}`;
};
function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const fights = (c: ClipView) => (c.engagements ?? []).filter((e) => e.score > 0).length;
/** PvP 점수가 있는 교전 클립 (사냥/불확실·F9 만 있는 클립 제외) */
export const isFightClip = (c: ClipView) => !c.missing && fights(c) > 0;

/** 편집할 클립을 고르는 화면. 판 하나로 시작하고 다른 판을 더할 수 있다 */
export class ClipPicker {
  private req: Request | null = null;
  private keys: string[] = [];
  private checked = new Set<string>();
  private busy = false;
  private drawn = '';

  constructor(private readonly d: Deps) {
    $('pickerGo').addEventListener('click', () => void this.go());
    $('pickerCancel').addEventListener('click', () => this.cancel());
    const add = $<HTMLSelectElement>('pickerAdd');
    add.addEventListener('change', () => {
      const key = add.value;
      add.blur();
      if (!key) return;
      this.keys.push(key);
      this.render();
      $('pickerBody').querySelector(`[data-key="${CSS.escape(key)}"]`)?.scrollIntoView({ block: 'nearest' });
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.active && !document.querySelector('.modal:not([hidden])')) this.cancel();
    });
  }

  private get active(): boolean {
    return !$('pickerView').hidden;
  }

  open(req: Request): void {
    this.req = req;
    this.keys = [...req.keys];
    this.checked = new Set(req.checked);
    this.busy = false;
    $('pickerGo').dataset.text = req.confirmText;
    this.d.show();
    this.render();
    $('pickerBody').scrollTop = 0;
  }

  /** 클립이 생기거나 지워졌을 때. 달라진 것이 없으면 다시 그리지 않는다 */
  sync(): void {
    if (this.active && this.signature() !== this.drawn) this.render();
  }

  private cancel(): void {
    this.req?.cancel();
  }

  private async go(): Promise<void> {
    const clips = this.chosen();
    if (!this.req || this.busy || !clips.length) return;
    this.busy = true;
    this.renderHead();
    try {
      await this.req.done(clips);
    } finally {
      this.busy = false;
      this.renderHead();
    }
  }

  private groups(): PickGroup[] {
    // 기록 없는 구간은 클립이 지워지면 key 가 바뀔 수 있어, 고른 클립이 든 판도 항상 넣는다
    return this.d
      .groups()
      .filter((g) => this.keys.includes(g.key) || g.clips.some((c) => this.checked.has(c.id)))
      .sort((a, b) => a.startAt - b.startAt);
  }

  private chosen(): ClipView[] {
    return this.groups().flatMap((g) => g.clips.filter((c) => !c.missing && this.checked.has(c.id)));
  }

  private signature(): string {
    return JSON.stringify(this.d.groups().map((g) => [g.key, this.d.titleOf(g), g.clips.map((c) => [c.id, !!c.missing, fights(c)])]));
  }

  private render(): void {
    this.drawn = this.signature();
    const shown = this.groups();
    this.keys = shown.map((g) => g.key);
    $('pickerBody').replaceChildren(...shown.map((g) => this.section(g)));
    const rest = this.d
      .groups()
      .filter((g) => !this.keys.includes(g.key) && g.clips.some((c) => !c.missing))
      .sort((a, b) => b.startAt - a.startAt);
    const add = $<HTMLSelectElement>('pickerAdd');
    add.hidden = !rest.length;
    const option = (value: string, text: string) => {
      const o = h('option', undefined, text);
      o.value = value;
      return o;
    };
    add.replaceChildren(
      option('', '+ 다른 판의 클립도 넣기'),
      ...rest.map((g) => option(g.key, `${day(g.startAt)} ${clock(g.startAt, false)} · ${this.d.titleOf(g)} · 클립 ${g.clips.filter((c) => !c.missing).length}개`)),
    );
    this.renderHead();
  }

  private renderHead(): void {
    const list = this.chosen();
    $('pickerInfo').textContent = list.length ? `${list.length}개 선택 · ${len(list.reduce((a, c) => a + c.duration, 0))}` : '편집할 클립을 눌러 고르세요';
    const go = $<HTMLButtonElement>('pickerGo');
    go.disabled = this.busy || !list.length;
    go.textContent = this.busy ? '여는 중…' : (go.dataset.text ?? '');
  }

  private section(g: PickGroup): HTMLElement {
    const clips = g.clips.filter((c) => !c.missing);
    const box = h('section', 'picker-group');
    box.dataset.key = g.key;
    const head = h('div', 'picker-group-head');
    const cards = clips.map((c) => this.card(c, g.recorded ? g.startAt : undefined));
    const all = (text: string, on: boolean) => {
      const b = h('button', 'btn small', text);
      b.addEventListener('click', () => {
        for (const card of cards) card.set(on);
        this.renderHead();
      });
      return b;
    };
    head.append(h('b', undefined, this.d.titleOf(g)), h('span', 'muted', `${day(g.startAt)} ${clock(g.startAt, false)}`), all('전체 선택', true), all('전체 해제', false));
    const grid = h('div', 'picker-grid');
    grid.append(...cards.map((c) => c.el));
    box.append(head, clips.length ? grid : h('p', 'muted', '이 판에는 저장된 클립이 없습니다'));
    return box;
  }

  private card(c: ClipView, matchStart: number | undefined): { el: HTMLElement; set: (on: boolean) => void } {
    const el = h('label', 'picker-card');
    el.dataset.id = c.id;
    const chk = h('input');
    chk.type = 'checkbox';
    const set = (on: boolean) => {
      if (on) this.checked.add(c.id);
      else this.checked.delete(c.id);
      chk.checked = on;
      el.classList.toggle('on', on);
    };
    set(this.checked.has(c.id));
    chk.addEventListener('change', () => {
      set(chk.checked);
      this.renderHead();
    });
    const pic = h('div', 'picker-pic');
    const canvas = ClipThumbs.canvas('');
    pic.append(canvas, h('span', 'picker-len', len(c.duration)));
    this.d.thumbs.fill(canvas, c);
    this.preview(el, pic, c);
    const n = clipName(c, matchStart);
    el.title = n.tip;
    const text = h('div', 'picker-text');
    text.append(h('b', undefined, n.time), h('span', n.fight ? 'fight' : 'muted', n.what));
    if (c.kept) text.append(h('span', 'muted', '★'));
    el.append(pic, chk, text);
    return { el, set };
  }

  /** 마우스를 잠깐 올려 두면 그림 자리에서 교전 무렵부터 소리 없이 재생 */
  private preview(el: HTMLElement, pic: HTMLElement, c: ClipView): void {
    let timer = 0;
    let v: HTMLVideoElement | null = null;
    el.addEventListener('mouseenter', () => {
      timer = window.setTimeout(() => {
        const video = (v = h('video'));
        video.muted = true;
        video.onloadedmetadata = () => (video.currentTime = Math.max(0, ((mainFight(c)?.start ?? c.startAt) - c.startAt) / 1000 - 1));
        video.onseeked = () => {
          video.onseeked = null;
          pic.append(video);
          void video.play().catch(() => undefined);
        };
        video.src = c.fileUrl;
      }, 300);
    });
    el.addEventListener('mouseleave', () => {
      clearTimeout(timer);
      if (!v) return;
      v.onloadedmetadata = v.onseeked = null;
      v.remove();
      v.removeAttribute('src');
      v.load();
      v = null;
    });
  }
}
