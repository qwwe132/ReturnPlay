import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Clip, EngagementTag, MarkerKind, Notice, PendingCapture } from '../shared/types';
import type { BuiltinRecorder } from './builtinRecorder';
import type { Store } from './store';
import { engagementClipStart, engagementSaveTime, saveDelayMs, shouldHoldSave } from './clipWindow';
import { deleteFileWithRetry } from './deleteWithRetry';
import { probeDuration, trimTail } from './ffmpeg';

interface PendingMarker {
  at: number;
  kind: MarkerKind;
  label?: string;
  endAt?: number;
}

interface Pending {
  id: string;
  /** 원하는 클립 시작 시각 (epoch ms) */
  windowStart: number;
  /** 원하는 클립 끝 (epoch ms). F9 클립은 이때 저장하고, 교전 클립은 이어지는 교전을 기다렸다가 저장한다 (saveTime) */
  saveAt: number;
  markers: PendingMarker[];
  engagements: EngagementTag[];
  timer?: NodeJS.Timeout;
}

/** 저장을 미루는 동안 다시 확인하는 간격 */
const HOLD_RECHECK_MS = 1000;
/** 늦게 저장한 시간이 이보다 짧으면 뒤를 자르지 않는다 (타이머 오차·저장 줄 대기) */
const MIN_CUT_SEC = 2;

/**
 * 마커(F9)·감지된 교전 → 대기 → 리플레이 저장 → 트림 → 클립 등록.
 *
 * 리플레이 버퍼는 "저장 시점 직전 N초"를 담고 있으므로,
 * 구간 [A, B] 를 얻으려면 B 시점에 저장하고 결과 파일의 끝에서 (B-A)초를 잘라내면 된다.
 * 겹치는 요청은 최대 클립 길이 안에서 한 클립으로 합친다.
 *
 * 교전 클립은 클립 끝에서 앞 여유만큼 더 기다렸다가 저장한다: 감지기는 교전이 끝나고 십여 초 뒤에야 교전을 알리므로,
 * 바로 저장하면 곧 이어진 교전(한 싸움의 다음 토막)이 겹치는데도 따로 저장된다 (2026-12-16 마지막 판).
 * 기다리는 동안 싸우는 프레임이 보이면 그 교전이 알려질 때까지 더 기다린다 (clipWindow.shouldHoldSave).
 * 늦게 저장한 만큼은 잘라 내므로, 합쳐지지 않은 클립의 내용은 예전과 같다.
 *
 * 이벤트: 'pending' (PendingCapture[]), 'clip' (Clip), 'notice' (Notice)
 */
export class ClipManager extends EventEmitter {
  private pending: Pending[] = [];
  /** 저장·트림이 진행 중인 캡처 (게임 종료 알림 전에 끝나길 기다림) */
  private inflight = new Set<Promise<void>>();
  /** 클립 등록 뒤 백그라운드로 도는 원본 삭제 (앱을 끌 때 끝나길 기다림) */
  private cleanups = new Set<Promise<void>>();
  /** 리플레이 저장 요청 줄 — 한 번에 하나만 보낸다 */
  private saveQueue: Promise<unknown> = Promise.resolve();
  private lastSaveDoneAt: number | null = null;

  constructor(
    private readonly store: Store,
    private readonly recorder: BuiltinRecorder,
    /** 개발판: 알림에 PvP 점수·감지 신호까지 보여 준다 (설치본은 간단히) */
    private readonly dev = false,
    /** 감지기가 '지금 싸우는 중'으로 읽은 마지막 프레임 시각 (Detector.liveAt) */
    private readonly liveAt: () => number | null = () => null,
  ) {
    super();
  }

  get pendingList(): PendingCapture[] {
    return this.pending.map((p) => ({
      id: p.id,
      markers: p.markers.map((m) => m.at),
      saveAt: this.saveTime(p),
      engagements: p.engagements.length,
    }));
  }

  mark(): void {
    if (!this.ready()) return;
    // F9 는 장면이 끝난 뒤 누르는 경우가 많아 교전과 따로 앞뒤 시간을 둔다
    const { manualPreSeconds: preSeconds, manualPostSeconds: postSeconds } = this.store.settings;
    const now = Date.now();
    const merged = this.request(now - preSeconds * 1000, now + postSeconds * 1000, { at: now, kind: 'manual' });
    this.notice('info', merged ? `마커 추가 (마커 ${merged.markers.length}개)` : `마커 저장됨 — ${postSeconds}초 후 클립 저장`);
  }

  /** 감지기가 낸 교전 구간을 앞뒤 pre/post 초 붙여 클립으로 저장 예약 (앞은 본게임 시작까지만) */
  addEngagement(tag: EngagementTag): void {
    const { preSeconds, postSeconds, minPvpScore, saveUncertain } = this.store.settings;
    const why = tag.signals.length ? tag.signals.join(', ') : '증거 없음';
    if (tag.score < minPvpScore) {
      if (this.dev) this.notice('info', `교전 감지 (PvP ${tag.score} < ${minPvpScore}, ${why}) — 저장 안 함`);
      return;
    }
    // 사냥/불확실(0점) 저장 끔: 저장하지 않는다 (이미 대기 중인 교전 클립과 겹치면 그 클립에 어차피 들어감)
    if (tag.score <= 0 && !saveUncertain) {
      if (this.dev) this.notice('info', `사냥/불확실 교전 (${why}) — 저장 안 함 (설정)`);
      return;
    }
    if (!this.ready()) return;
    const saveIn = Math.max(0, Math.round((tag.end + (postSeconds + preSeconds) * 1000 - Date.now()) / 1000));
    this.request(
      engagementClipStart(tag, preSeconds),
      tag.end + postSeconds * 1000,
      { at: tag.start, kind: 'engagement', label: `PvP ${tag.score}`, endAt: tag.end },
      tag,
    );
    this.notice('info', this.dev ? `교전 감지 (PvP ${tag.score}: ${why}) — ${saveIn}초 후 클립 저장` : `교전 감지 — ${saveIn}초 후 클립 저장`);
  }

  private ready(): boolean {
    const { connected, bufferActive } = this.recorder.status;
    if (!connected)
      this.notice('error', '녹화 프로그램이 실행 중이 아니라 클립을 저장할 수 없습니다');
    else if (!bufferActive) this.notice('error', '리플레이 버퍼가 꺼져 있습니다');
    return connected && bufferActive;
  }

  /** 구간 저장 요청. 대기 중인 마지막 캡처와 겹치고 합쳐도 최대 길이 이내면 합친 캡처를 돌려준다. */
  private request(from: number, to: number, marker: PendingMarker, engagement?: EngagementTag): Pending | null {
    const maxMs = this.store.settings.maxClipSeconds * 1000;
    const last = this.pending[this.pending.length - 1];
    let merged: Pending | null = null;
    const fits = !!last && from <= last.saveAt && Math.max(to, last.saveAt) - Math.min(from, last.windowStart) <= maxMs;
    // 이어지는 교전을 기다리던 클립인데 이번 것과는 못 합친다(멀거나 너무 길어짐) → 더 기다릴 것 없이 저장
    if (last && !fits && Date.now() >= last.saveAt) void this.finalize(last);
    if (last && fits) {
      last.windowStart = Math.min(from, last.windowStart);
      last.saveAt = Math.max(to, last.saveAt);
      last.markers.push(marker);
      if (engagement) last.engagements.push(engagement);
      this.schedule(last);
      merged = last;
    } else {
      const p: Pending = {
        id: randomUUID(),
        windowStart: from,
        saveAt: to,
        markers: [marker],
        engagements: engagement ? [engagement] : [],
      };
      this.pending.push(p);
      this.schedule(p);
    }
    this.emitPending();
    return merged;
  }

  /** 대기 중인 캡처를 모두 즉시 저장 (버퍼 정지 직전 등) */
  async flushAll(): Promise<void> {
    const all = [...this.pending];
    await Promise.all([...all.map((p) => this.finalize(p)), ...this.inflight]);
  }

  /** 대기 중·저장 중인 클립이나 끝나지 않은 원본 삭제가 있는지 (앱 종료 전에 확인) */
  get busy(): boolean {
    return this.pending.length > 0 || this.inflight.size > 0 || this.cleanups.size > 0;
  }

  /** 앱 종료 전: 대기 중인 클립을 지금까지 분량으로 저장하고, 원본 삭제까지 끝낸다 */
  async settle(): Promise<void> {
    await this.flushAll();
    await Promise.all([...this.cleanups]);
  }

  /**
   * 리플레이 저장을 한 번에 하나씩 보낸다 (앞 요청이 실패해도 다음은 진행).
   * 녹화 프로그램은 겹친 저장 요청을 한 번으로 합쳐 응답이 밀릴 수 있다 (2026-12-13 검수).
   * at = 실제로 저장 요청을 보낸 시각 — 파일 끝 시각으로 쓴다.
   * 앱의 모든 저장 요청(녹화 점검 포함)은 이 함수로 보낸다: 녹화 프로그램은 새 저장이 오면 대기 중이던 옛 요청을 오류로 끝낸다
   */
  saveReplay(): Promise<{ src: string; at: number }> {
    const run = async () => {
      const wait = saveDelayMs(this.lastSaveDoneAt, Date.now());
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      const at = Date.now();
      try {
        return { src: await this.recorder.saveReplay(), at };
      } finally {
        this.lastSaveDoneAt = Date.now();
      }
    };
    const job = this.saveQueue.then(run, run);
    this.saveQueue = job.catch(() => undefined);
    return job;
  }

  dispose(): void {
    for (const p of this.pending) clearTimeout(p.timer);
    this.pending = [];
  }

  /** 저장할 시각: 교전 클립은 클립 끝 + 앞 여유 (그 안에 시작한 다음 교전은 이 클립과 겹친다). F9 클립은 클립 끝 */
  private saveTime(p: Pending): number {
    if (!p.engagements.length) return p.saveAt;
    const { preSeconds, maxClipSeconds } = this.store.settings;
    return engagementSaveTime(p.windowStart, p.saveAt, preSeconds, maxClipSeconds * 1000);
  }

  private schedule(p: Pending): void {
    clearTimeout(p.timer);
    p.timer = setTimeout(() => this.due(p), Math.max(0, this.saveTime(p) - Date.now()));
  }

  /** 저장할 시각이 됨: 싸움이 이어지는 중이면 그 교전이 알려질 때까지 더 기다린다 */
  private due(p: Pending): void {
    const hold =
      p.engagements.length > 0 &&
      shouldHoldSave({
        now: Date.now(),
        windowStart: p.windowStart,
        lastEngagementEnd: Math.max(...p.engagements.map((e) => e.end)),
        liveAt: this.liveAt(),
        maxClipMs: this.store.settings.maxClipSeconds * 1000,
      });
    if (hold) p.timer = setTimeout(() => this.due(p), HOLD_RECHECK_MS);
    else void this.finalize(p);
  }

  private finalize(p: Pending): Promise<void> {
    clearTimeout(p.timer);
    const idx = this.pending.indexOf(p);
    if (idx < 0) return Promise.resolve(); // 이미 처리됨
    this.pending.splice(idx, 1);
    this.emitPending();
    const job = this.save(p).finally(() => this.inflight.delete(job));
    this.inflight.add(job);
    return job;
  }

  private async save(p: Pending): Promise<void> {
    const { outputDir } = this.store.settings;
    const firstAt = Math.min(...p.markers.map((m) => m.at));

    try {
      const { src, at: saveCalledAt } = await this.saveReplay();
      const wantLen = (saveCalledAt - p.windowStart) / 1000;
      // 이어지는 교전을 기다리느라 늦게 저장했으면 원하는 클립 끝 뒤는 잘라 낸다 (판 끝 등으로 일찍 저장하면 지금까지 분량)
      const extraSec = Math.max(0, (saveCalledAt - p.saveAt) / 1000);
      const endAt = extraSec >= MIN_CUT_SEC ? p.saveAt : saveCalledAt;
      const srcDuration = await probeDuration(src).catch(() => null);

      let filePath = src;
      let duration = srcDuration ?? wantLen;
      let trimmed = false;
      try {
        fs.mkdirSync(outputDir, { recursive: true });
        const prefix = p.engagements.length ? 'fight' : 'clip';
        const dest = uniquePath(path.join(outputDir, `${prefix}_${stamp(new Date(firstAt))}.mp4`));
        const len = srcDuration ? Math.min(wantLen, srcDuration) : wantLen;
        await trimTail(src, dest, len, endAt < saveCalledAt ? Math.max(1, len - extraSec) : undefined);
        filePath = dest;
        duration = (await probeDuration(dest).catch(() => null)) ?? len;
        trimmed = true;
      } catch (e) {
        console.error(`[clip] 트림 실패 — 원본 유지: ${src}\n`, e);
        this.notice('error', `트림 실패, 원본 리플레이를 사용합니다: ${(e as Error).message}`);
      }

      // 파일 끝 = 저장 호출 시각(늦게 저장해 뒤를 잘랐으면 원하는 클립 끝) 으로 보고 역산.
      // 트림에 실패해 원본을 그대로 쓰면 파일 끝은 저장 호출 시각이다
      const fileEnd = trimmed ? endAt : saveCalledAt;
      const startAt = fileEnd - duration * 1000;
      const clip: Clip = {
        id: randomUUID(),
        filePath,
        sourcePath: src,
        startAt,
        endAt: fileEnd,
        duration,
        trimmed,
        soundTracks: 'mix-game-other-mic',
        markers: [...p.markers]
          .sort((a, b) => a.at - b.at)
          .map((m) => ({
            id: randomUUID(),
            at: m.at,
            offset: clamp((m.at - startAt) / 1000, 0, duration),
            kind: m.kind,
            ...(m.label ? { label: m.label } : {}),
            ...(m.endAt !== undefined ? { endOffset: clamp((m.endAt - startAt) / 1000, 0, duration) } : {}),
          })),
        ...(p.engagements.length ? { engagements: p.engagements } : {}),
      };
      this.store.addClip(clip);
      this.emit('clip', clip);
      if (this.dev) {
        const best = p.engagements.length ? `, 최고 PvP ${Math.max(...p.engagements.map((e) => e.score))}` : '';
        this.notice('success', `클립 저장 완료 (${duration.toFixed(1)}초, 마커 ${clip.markers.length}개${best})`);
      } else this.notice('success', `클립 저장 완료 (${Math.round(duration)}초)`);

      if (trimmed && !this.store.settings.keepSourceReplay) {
        // 재시도 대기가 버퍼 정지 등을 막지 않도록 백그라운드로 진행
        const cleanup = this.deleteSource(clip.id, src, filePath)
          .catch((e) => console.error('[clip] 원본 삭제 중 오류', e))
          .finally(() => this.cleanups.delete(cleanup));
        this.cleanups.add(cleanup);
      }
    } catch (e) {
      this.notice('error', `클립 저장 실패: ${(e as Error).message}`);
    }
  }

  /** 트림이 끝난 원본 리플레이 파일 하나만 삭제 (녹화 프로그램이 이번 저장 요청에 돌려준 경로) */
  private async deleteSource(clipId: string, src: string, trimmedPath: string): Promise<void> {
    if (path.resolve(src).toLowerCase() === path.resolve(trimmedPath).toLowerCase()) return;
    try {
      // 트림 결과가 실제로 존재하고 비어 있지 않을 때만 원본 삭제
      if (fs.statSync(trimmedPath).size === 0) throw new Error('트림 결과 파일이 비어 있음');
    } catch (e) {
      console.error(`[clip] 트림 결과 확인 실패 — 원본 유지: ${src}\n`, e);
      return;
    }

    const r = await deleteFileWithRetry(src);
    if (r.deleted || r.alreadyGone) {
      this.store.updateClip(clipId, { sourceDeleted: true });
      if (r.attempts > 1) console.info(`[clip] 원본 삭제 (${r.attempts}회 시도): ${src}`);
    } else {
      console.error(`[clip] 원본 리플레이 삭제 실패 (${r.attempts}회 시도): ${src}\n`, r.error);
      this.notice('error', `원본 리플레이 삭제 실패: ${path.basename(src)} (${r.error?.message ?? '알 수 없는 오류'})`);
    }
  }

  private emitPending(): void {
    this.emit('pending', this.pendingList);
  }

  private notice(level: Notice['level'], message: string): void {
    this.emit('notice', { level, message } satisfies Notice);
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** 같은 초에 두 클립이 저장돼도 덮어쓰지 않게 */
function uniquePath(p: string): string {
  if (!fs.existsSync(p)) return p;
  const { dir, name, ext } = path.parse(p);
  for (let i = 2; ; i++) {
    const q = path.join(dir, `${name}_${i}${ext}`);
    if (!fs.existsSync(q)) return q;
  }
}

function stamp(d: Date): string {
  const z = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}_${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
}
