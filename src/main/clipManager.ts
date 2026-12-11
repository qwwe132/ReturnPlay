import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Clip, EngagementTag, MarkerKind, Notice, PendingCapture } from '../shared/types';
import type { Recorder } from './recorder';
import type { Store } from './store';
import { deleteFileWithRetry, deleteRemuxCopy } from './deleteWithRetry';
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
  /** 저장 시각 = 원하는 클립 끝 (epoch ms) */
  saveAt: number;
  markers: PendingMarker[];
  engagements: EngagementTag[];
  timer?: NodeJS.Timeout;
}

/**
 * 마커(F9)·감지된 교전 → 대기 → 리플레이 저장 → 트림 → 클립 등록.
 *
 * 리플레이 버퍼는 "저장 시점 직전 N초"를 담고 있으므로,
 * 구간 [A, B] 를 얻으려면 B 시점에 저장하고 결과 파일의 끝에서 (B-A)초를 잘라내면 된다.
 * 겹치는 요청은 최대 클립 길이 안에서 한 클립으로 합친다.
 *
 * 이벤트: 'pending' (PendingCapture[]), 'clip' (Clip), 'notice' (Notice)
 */
export class ClipManager extends EventEmitter {
  private pending: Pending[] = [];
  /** 저장·트림이 진행 중인 캡처 (게임 종료 알림 전에 끝나길 기다림) */
  private inflight = new Set<Promise<void>>();

  constructor(
    private readonly store: Store,
    private readonly obs: Recorder,
    /** 개발판: 알림에 PvP 점수·감지 신호까지 보여 준다 (설치본은 간단히) */
    private readonly dev = false,
  ) {
    super();
  }

  get pendingList(): PendingCapture[] {
    return this.pending.map((p) => ({
      id: p.id,
      markers: p.markers.map((m) => m.at),
      saveAt: p.saveAt,
      engagements: p.engagements.length,
    }));
  }

  mark(): void {
    if (!this.ready()) return;
    const { preSeconds, postSeconds } = this.store.settings;
    const now = Date.now();
    const merged = this.request(now - preSeconds * 1000, now + postSeconds * 1000, { at: now, kind: 'manual' });
    this.notice('info', merged ? `마커 추가 (마커 ${merged.markers.length}개)` : `마커 저장됨 — ${postSeconds}초 후 클립 저장`);
  }

  /** 감지기가 낸 교전 구간을 앞뒤 pre/post 초 붙여 클립으로 저장 예약 */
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
    const saveIn = Math.max(0, Math.round((tag.end + postSeconds * 1000 - Date.now()) / 1000));
    this.request(
      tag.start - preSeconds * 1000,
      tag.end + postSeconds * 1000,
      { at: tag.start, kind: 'engagement', label: `PvP ${tag.score}`, endAt: tag.end },
      tag,
    );
    this.notice('info', this.dev ? `교전 감지 (PvP ${tag.score}: ${why}) — ${saveIn}초 후 클립 저장` : `교전 감지 — ${saveIn}초 후 클립 저장`);
  }

  private ready(): boolean {
    const { connected, bufferActive } = this.obs.status;
    if (!connected)
      this.notice('error', this.obs.kind === 'obs' ? 'OBS에 연결되어 있지 않아 클립을 저장할 수 없습니다' : '녹화 프로그램이 실행 중이 아니라 클립을 저장할 수 없습니다');
    else if (!bufferActive) this.notice('error', '리플레이 버퍼가 꺼져 있습니다');
    return connected && bufferActive;
  }

  /** 구간 저장 요청. 대기 중인 마지막 캡처와 겹치고 합쳐도 최대 길이 이내면 합친 캡처를 돌려준다. */
  private request(from: number, to: number, marker: PendingMarker, engagement?: EngagementTag): Pending | null {
    const maxMs = this.store.settings.maxClipSeconds * 1000;
    const last = this.pending[this.pending.length - 1];
    let merged: Pending | null = null;
    if (last && from <= last.saveAt && Math.max(to, last.saveAt) - Math.min(from, last.windowStart) <= maxMs) {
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

  dispose(): void {
    for (const p of this.pending) clearTimeout(p.timer);
    this.pending = [];
  }

  private schedule(p: Pending): void {
    clearTimeout(p.timer);
    p.timer = setTimeout(() => void this.finalize(p), Math.max(0, p.saveAt - Date.now()));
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
    const saveCalledAt = Date.now();
    const wantLen = (saveCalledAt - p.windowStart) / 1000;
    const firstAt = Math.min(...p.markers.map((m) => m.at));

    try {
      const saved = await this.obs.saveReplay();
      const src = saved.path;
      const srcDuration = await probeDuration(src).catch(() => null);

      let filePath = src;
      let duration = srcDuration ?? wantLen;
      let trimmed = false;
      try {
        fs.mkdirSync(outputDir, { recursive: true });
        const prefix = p.engagements.length ? 'fight' : 'clip';
        const dest = uniquePath(path.join(outputDir, `${prefix}_${stamp(new Date(firstAt))}.mp4`));
        const len = srcDuration ? Math.min(wantLen, srcDuration) : wantLen;
        await trimTail(src, dest, len);
        filePath = dest;
        duration = (await probeDuration(dest).catch(() => null)) ?? len;
        trimmed = true;
      } catch (e) {
        console.error(`[clip] 트림 실패 — 원본 유지: ${src}\n`, e);
        this.notice('error', `트림 실패, 원본 리플레이를 사용합니다: ${(e as Error).message}`);
      }

      // 파일 끝 = 저장 호출 시각 으로 보고 역산
      const startAt = saveCalledAt - duration * 1000;
      const clip: Clip = {
        id: randomUUID(),
        filePath,
        sourcePath: src,
        startAt,
        endAt: saveCalledAt,
        duration,
        trimmed,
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
        void this.deleteSource(clip.id, src, filePath, saved.fromEvent, saveCalledAt);
      }
    } catch (e) {
      this.notice('error', `클립 저장 실패: ${(e as Error).message}`);
    }
  }

  /** 트림이 끝난 OBS 원본 리플레이 파일 하나만 삭제 */
  private async deleteSource(clipId: string, src: string, trimmedPath: string, fromEvent: boolean, savedAt: number): Promise<void> {
    if (!fromEvent) {
      // GetLastReplayBufferReplay로 추정한 경로는 이번 저장분이라는 보장이 없으므로 건드리지 않음
      console.warn(`[clip] 원본 경로가 ReplayBufferSaved 이벤트에서 온 것이 아니라 삭제하지 않음: ${src}`);
      return;
    }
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
    // OBS 자동 MP4 리먹스 복사본 (같은 이름 .mp4) — 트림 결과와 같은 파일이면 건드리지 않음
    if (path.resolve(src).replace(/\.[^.\/]+$/, '.mp4').toLowerCase() === path.resolve(trimmedPath).toLowerCase()) return;
    const c = await deleteRemuxCopy(src, savedAt);
    if (c.deleted) console.info(`[clip] OBS 리먹스 복사본 삭제: ${c.path}`);
    else if (c.found && !c.alreadyGone) {
      console.error(`[clip] OBS 리먹스 복사본 삭제 실패: ${c.path}`, c.error);
      this.notice('error', `OBS 리먹스 복사본 삭제 실패: ${path.basename(c.path)} (${c.error?.message ?? '파일이 계속 쓰이는 중'})`);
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
