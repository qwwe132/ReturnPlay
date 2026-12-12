import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { allSoundsOn, limitBytes, planOutput, PREVIEW_RATE, SOUND_KEYS, SOUND_STREAM, type EditProgress, type EditResult, type EditSize, type EditSounds, type OutputPlan } from '../shared/clipEdit';
import { ffmpegPath } from './ffmpeg';

/*
 * 클립 편집: 자르기 + 이어 붙이기 + 소리별 끄기 + 원본 화질/용량 맞춤 저장.
 * electron 을 쓰지 않는다 (scripts/test-clipedit.mjs 가 그대로 불러 실제 영상으로 검사).
 * 원본은 읽기만 한다. 결과는 같은 폴더의 임시 이름에 만들고 다 되면 이름을 바꾼다 — 취소·실패하면 임시 파일만 지운다.
 */

export interface MediaInfo {
  duration: number;
  width: number;
  height: number;
  fps: number;
  videoCodec: string;
  videoKbps: number;
  audioStreams: number;
}

export interface EditSegment {
  file: string;
  start: number;
  end: number;
  info: MediaInfo;
  /** 트랙 2·3·4 가 게임·게임 외·마이크인 것이 확실한지 */
  soundsKnown: boolean;
}

export interface RenderOptions {
  segments: EditSegment[];
  sounds: EditSounds;
  size: EditSize;
  /** 사용자가 고른 저장 위치 (.mp4) */
  dest: string;
  /** 저장 창에서 "바꾸기"를 확인한 경우만 true. 아니면 같은 이름이 있을 때 이름 뒤에 (2) 를 붙인다 */
  overwrite: boolean;
  /** 절대 덮어쓰면 안 되는 파일 (앱의 모든 클립 원본) */
  protect: string[];
  signal: AbortSignal;
  onProgress: (p: EditProgress) => void;
  /** 녹화 버퍼가 돌고 있음 — 우선순위를 가장 낮추고 CPU 를 절반만 쓴다 */
  gentle?: boolean;
  /** 테스트용: 인코더 고정 */
  encoder?: Encoder;
}

export type Encoder = 'nvenc' | 'x264';

export class EditCancelled extends Error {}

const MAX_ATTEMPTS = 6;
/**
 * ffmpeg 한 번에 여는 클립 수. 더 많으면 나눠 만든 뒤 잇는다 —
 * 전부 한 명령에 넣으면 윈도우 명령줄 한도(32,767자)를 넘고, 디코더를 한꺼번에 열어 메모리도 많이 쓴다.
 */
export const CLIPS_PER_RUN = 6;

// ---------- 읽기 ----------

export async function probeMedia(file: string): Promise<MediaInfo> {
  if (!fs.existsSync(file)) throw new Error(`클립 파일이 없습니다 (지워졌거나 옮겨짐): ${path.basename(file)}`);
  const { stderr } = await runFfmpeg(['-hide_banner', '-i', file]);
  const d = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  const v = /Stream #0:\d+[^\n]*Video:\s*(\w+)([^\n]*)/.exec(stderr);
  const size = v && /\b(\d{2,5})x(\d{2,5})\b/.exec(v[2]);
  if (!d || !v || !size) throw new Error(`영상을 읽지 못했습니다: ${path.basename(file)}`);
  const total = Number(/bitrate:\s*(\d+) kb\/s/.exec(stderr)?.[1] ?? 0);
  return {
    duration: Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]),
    width: Number(size[1]),
    height: Number(size[2]),
    fps: Number(/([\d.]+) fps/.exec(v[2])?.[1] ?? 0) || 60,
    videoCodec: v[1],
    videoKbps: Number(/(\d+) kb\/s/.exec(v[2])?.[1] ?? 0) || total || 12_000,
    audioStreams: (stderr.match(/Stream #0:\d+[^\n]*Audio:/g) ?? []).length,
  };
}

/** 미리 듣기용: 게임·게임 외·마이크를 섞지 않고 6채널 16비트 PCM 으로 (48kHz). 화면에서 켠 것만 더한다 = 저장할 때와 같은 계산 */
export async function previewAudio(file: string, from: number, seconds: number): Promise<Buffer> {
  const len = Math.min(60, Math.max(0.05, seconds));
  const parts = SOUND_KEYS.map((k, i) => `[0:a:${SOUND_STREAM[k]}]${cleanAudio},apad,atrim=0:${len.toFixed(6)}[s${i}]`);
  const r = await runFfmpeg(
    ['-hide_banner', '-ss', Math.max(0, from).toFixed(6), '-t', len.toFixed(6), '-i', file, '-filter_complex', `${parts.join(';')};[s0][s1][s2]amerge=inputs=3[o]`, '-map', '[o]', '-f', 's16le', '-c:a', 'pcm_s16le', 'pipe:1'],
    { stdout: true },
  );
  if (r.code !== 0) throw new Error(`소리를 읽지 못했습니다: ${reason(r.stderr)}`);
  return r.stdout;
}

const cleanAudio = `aresample=${PREVIEW_RATE}:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo`;

// ---------- 저장 ----------

let nvencOk: Promise<boolean> | null = null;
/** NVENC 가 실제로 되는지 작은 영상으로 한 번 해 본다 (그래픽카드·드라이버가 없으면 실패) */
export function nvencAvailable(): Promise<boolean> {
  if (nvencOk) return nvencOk;
  const probe: Promise<boolean> = runFfmpeg(['-hide_banner', '-f', 'lavfi', '-i', 'color=c=black:s=640x360:r=30', '-frames:v', '5', '-c:v', 'h264_nvenc', '-preset', 'p5', '-f', 'null', '-'])
    .then((r) => r.code === 0)
    .catch(() => false)
    .then((ok) => {
      // 안 된 결과는 기억하지 않는다 — 게임 중이라 인코더 자리가 없었던 것처럼 잠깐의 실패일 수 있다 (다음 저장 때 다시 확인)
      if (!ok && nvencOk === probe) nvencOk = null;
      return ok;
    });
  nvencOk = probe;
  return probe;
}

/** 프레임 단위로 맞춘 구간: 시작은 화면에 보이던 프레임, 끝은 그 프레임 직전까지 */
export function snapRange(start: number, end: number, fps: number): { first: number; count: number } {
  const first = Math.max(0, Math.floor(start * fps + 0.01));
  return { first, count: Math.max(1, Math.round(end * fps) - first) };
}

/** 구간들을 이어 붙인 결과 길이 (초) */
export function totalSeconds(segments: Pick<EditSegment, 'start' | 'end'>[]): number {
  return segments.reduce((a, s) => a + Math.max(0, s.end - s.start), 0);
}

export async function renderEdit(o: RenderOptions): Promise<EditResult & { encoder: Encoder | 'copy' }> {
  if (!o.segments.length) throw new Error('저장할 클립이 없습니다');
  for (const s of o.segments) {
    if (!(s.end > s.start) || s.start < 0) throw new Error('자를 구간이 올바르지 않습니다');
    // 끈 소리가 섞여 나갈 수 있으면 만들지 않는다
    if (!allSoundsOn(o.sounds) && !s.soundsKnown) throw new Error(`소리 구성을 알 수 없는 클립이 있어 소리를 따로 끌 수 없습니다: ${path.basename(s.file)}`);
  }
  const destReal = realPath(o.dest);
  if (o.protect.some((p) => p && realPath(p) === destReal)) throw new Error('원본 클립 파일에는 저장할 수 없습니다 — 다른 이름을 골라 주세요');
  if (o.signal.aborted) throw new EditCancelled('취소했습니다');

  const hasAudio = SOUND_KEYS.some((k) => o.sounds[k]) && o.segments.some((s) => s.info.audioStreams > 0);
  const seconds = totalSeconds(o.segments);
  const planFor = (scale: number) => planOutput(o.segments.map((s) => s.info), seconds, o.size, hasAudio, scale);
  const plan = planFor(1);
  if (plan.quality === 'impossible') throw new Error(`${o.size}MB 에 담기에는 너무 깁니다 — 더 짧게 자르거나 큰 용량을 골라 주세요`);
  const limit = o.size === 'original' ? Infinity : limitBytes(o.size);

  const dir = path.dirname(o.dest);
  const temp = path.join(dir, `.${path.parse(o.dest).name.slice(0, 60)}.${randomUUID().slice(0, 8)}.part.mp4`);
  /** 나눠 만들 때 조각을 두는 폴더 */
  const pieces = temp.replace(/\.mp4$/, '');
  try {
    await fs.promises.mkdir(dir, { recursive: true });
    const encoders: Encoder[] = o.encoder ? [o.encoder] : (await nvencAvailable()) ? ['nvenc', 'x264'] : ['x264'];
    let used: Encoder | 'copy' = encoders[0];
    const encode = async (p: OutputPlan, attempt: number): Promise<void> => {
      for (;;) {
        // 조각끼리 인코더가 다르면 이을 수 없으므로, 인코더를 바꾸면 첫 조각부터 다시 만든다
        const r = await runCommands(renderCommands(o, p, hasAudio, encoders[0], temp, pieces), pieces, seconds, o, attempt);
        used = encoders[0];
        if (r.code === 0) return;
        // NVENC 가 도중에 안 되면(세션 수 제한·드라이버) CPU 로 처음부터 다시
        if (encoders.length > 1 && !/No space left|Permission denied/i.test(r.stderr)) {
          console.warn('[edit] NVENC 실패 → CPU 인코딩으로', reason(r.stderr));
          encoders.shift();
          continue;
        }
        throw new Error(reason(r.stderr));
      }
    };

    if (canCopyVideo(o)) {
      const r = await runJob(copyArgs(o, hasAudio, temp), o, 1, 0, 1, seconds);
      if (o.signal.aborted) throw new EditCancelled('취소했습니다');
      if (r.code === 0) used = 'copy';
      else await encode(plan, 1);
    } else {
      let scale = 1;
      for (let attempt = 1; ; attempt++) {
        await encode(planFor(scale), attempt);
        const bytes = fs.statSync(temp).size;
        if (bytes <= limit) break;
        if (attempt >= MAX_ATTEMPTS) throw new Error(`${o.size}MB 안에 맞추지 못했습니다 — 더 짧게 자르거나 큰 용량을 골라 주세요`);
        // 잘 안 줄어드는 화면은 비트레이트만 낮춰서는 안 작아진다 → 영상 몫을 줄여 다시 정하면 해상도도 같이 내려간다
        scale *= Math.min(0.9, (limit / bytes) * 0.9);
      }
    }
    const bytes = fs.statSync(temp).size;
    if (!bytes) throw new Error('빈 파일이 만들어졌습니다');
    if (o.signal.aborted) throw new EditCancelled('취소했습니다');
    const final = o.overwrite ? o.dest : freePath(o.dest);
    await fs.promises.rename(temp, final);
    return { path: final, bytes, encoder: used };
  } catch (e) {
    await removePieces(pieces);
    await fs.promises.rm(temp, { force: true, maxRetries: 10, retryDelay: 200 }).catch((x) => console.error('[edit] 임시 파일 정리 실패', temp, x));
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOSPC') throw new Error('저장할 드라이브에 남은 공간이 없습니다');
    if (code === 'EPERM' || code === 'EACCES') throw new Error('그 위치에 저장할 수 없습니다 (쓰기 권한이 없거나 파일이 열려 있음)');
    throw e;
  }
}

/** 자르지 않은 클립 하나를 원본 화질로 저장 → 영상은 다시 인코딩하지 않고 그대로 옮긴다 */
function canCopyVideo(o: RenderOptions): boolean {
  const [s] = o.segments;
  return o.size === 'original' && o.segments.length === 1 && s.info.videoCodec === 'h264' && s.start <= 0.001 && s.end >= s.info.duration - 0.02;
}

function copyArgs(o: RenderOptions, hasAudio: boolean, out: string): string[] {
  const [s] = o.segments;
  const args = ['-i', s.file];
  if (!hasAudio) args.push('-map', '0:v:0', '-an');
  else if (allSoundsOn(o.sounds)) args.push('-map', '0:v:0', '-map', '0:a:0', '-c:a', 'copy');
  else args.push('-filter_complex', `${mixSounds(0, o.sounds)}[a]`, '-map', '0:v:0', '-map', '[a]', '-c:a', 'aac', '-b:a', '192k');
  return [...args, '-c:v', 'copy', ...tailArgs(out)];
}

const tailArgs = (out: string) => ['-map_metadata', '-1', '-map_chapters', '-1', '-movflags', '+faststart', '-f', 'mp4', '-y', out];

/** 켠 트랙만 그대로 더한다 (녹화 프로그램이 합본을 만드는 방식과 같음). 모두 켰으면 합본 트랙 */
function mixSounds(input: number, sounds: EditSounds): string {
  const on = SOUND_KEYS.filter((k) => sounds[k]);
  if (on.length === SOUND_KEYS.length) return `[${input}:a:0]${cleanAudio}`;
  if (on.length === 1) return `[${input}:a:${SOUND_STREAM[on[0]]}]${cleanAudio}`;
  const legs = on.map((k) => `[${input}:a:${SOUND_STREAM[k]}]${cleanAudio}[m${input}${k}]`);
  return `${legs.join(';')};${on.map((k) => `[m${input}${k}]`).join('')}amix=inputs=${on.length}:normalize=0:duration=longest`;
}

export interface RenderCommands {
  /** 차례로 실행. 하나뿐이면 그 결과가 곧 완성본 */
  parts: { args: string[]; seconds: number }[];
  /** 조각이 여럿일 때: 목록 파일 내용과 잇는 명령 (영상은 복사, 소리는 여기서 한 번만 AAC 로) */
  join?: { list: string; args: string[] };
}

const listFile = (pieces: string) => path.join(pieces, 'list.txt');

export function renderCommands(o: RenderOptions, plan: OutputPlan, hasAudio: boolean, encoder: Encoder, out: string, pieces: string): RenderCommands {
  if (o.segments.length <= CLIPS_PER_RUN) return { parts: [{ args: [...renderArgs(o, o.segments, plan, hasAudio, encoder, false), ...tailArgs(out)], seconds: totalSeconds(o.segments) }] };
  const parts: RenderCommands['parts'] = [];
  const names: string[] = [];
  for (let i = 0; i < o.segments.length; i += CLIPS_PER_RUN) {
    const group = o.segments.slice(i, i + CLIPS_PER_RUN);
    const name = `${names.length}.mov`;
    names.push(name);
    parts.push({ args: [...renderArgs(o, group, plan, hasAudio, encoder, true), '-f', 'mov', '-y', path.join(pieces, name)], seconds: totalSeconds(group) });
  }
  const audio = hasAudio ? ['-map', '0:a:0', '-c:a', 'aac', '-b:a', `${plan.audioKbps}k`] : ['-an'];
  return {
    parts,
    join: {
      list: names.map((n) => `file '${n}'\n`).join(''),
      args: ['-f', 'concat', '-safe', '0', '-i', listFile(pieces), '-map', '0:v:0', ...audio, '-c:v', 'copy', ...tailArgs(out)],
    },
  };
}

/** 조각 만들기 → 잇기. 실패하면 그 결과를 돌려주고, 취소면 EditCancelled */
async function runCommands(c: RenderCommands, pieces: string, seconds: number, o: RenderOptions, attempt: number): Promise<RunResult> {
  const share = c.join ? 0.97 : 1; // 잇기는 금방 끝난다
  let done = 0;
  let last: RunResult | undefined;
  if (c.join) {
    await fs.promises.mkdir(pieces, { recursive: true });
    await fs.promises.writeFile(listFile(pieces), c.join.list);
  }
  for (const p of c.parts) {
    last = await runJob(p.args, o, attempt, (done / seconds) * share, (p.seconds / seconds) * share, p.seconds);
    if (o.signal.aborted) throw new EditCancelled('취소했습니다');
    if (last.code !== 0) return last;
    done += p.seconds;
  }
  if (c.join) {
    last = await runJob(c.join.args, o, attempt, share, 1 - share, seconds);
    if (o.signal.aborted) throw new EditCancelled('취소했습니다');
    if (last.code === 0) await removePieces(pieces);
  }
  return last!;
}

const removePieces = (pieces: string): Promise<void> =>
  fs.promises.rm(pieces, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch((e) => console.error('[edit] 임시 조각 정리 실패', pieces, e));

/** 입력·필터·인코더 설정까지 (출력 파일은 부르는 쪽이 붙인다). piece: 나중에 이을 조각 — 이음매에서 소리가 튀지 않게 압축하지 않은 소리로 둔다 */
function renderArgs(o: RenderOptions, segments: EditSegment[], plan: OutputPlan, hasAudio: boolean, encoder: Encoder, piece: boolean): string[] {
  const args: string[] = [];
  const graph: string[] = [];
  const { width: w, height: h, fps } = plan;
  segments.forEach((s, i) => {
    const { first, count } = snapRange(s.start, Math.min(s.end, s.info.duration), s.info.fps);
    // 프레임 시각 사이의 반올림 오차로 한 프레임 밀리지 않게 1/4 프레임 앞에서 자른다
    const from = Math.max(0, (first - 0.25) / s.info.fps);
    const frames = Math.max(1, Math.round((count / s.info.fps) * fps));
    const len = frames / fps;
    args.push('-ss', from.toFixed(6), '-t', (len + 0.5).toFixed(6), '-i', s.file);
    graph.push(
      `[${i}:v:0]setpts=PTS-${(first / s.info.fps - from).toFixed(6)}/TB,fps=${fps}:start_time=0,tpad=stop_mode=clone:stop_duration=2,trim=end_frame=${frames},setpts=PTS-STARTPTS,` +
        `scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=bicubic,pad=${w}:${h}:-1:-1:color=black,setsar=1,format=yuv420p[v${i}]`,
    );
    if (hasAudio) {
      const src = s.info.audioStreams > 0 ? mixSounds(i, o.sounds) : `anullsrc=r=${PREVIEW_RATE}:cl=stereo`;
      graph.push(`${src},apad,atrim=0:${len.toFixed(6)},asetpts=PTS-STARTPTS[a${i}]`);
    }
  });
  const legs = segments.map((_, i) => `[v${i}]${hasAudio ? `[a${i}]` : ''}`).join('');
  graph.push(`${legs}concat=n=${segments.length}:v=1:a=${hasAudio ? 1 : 0}[v]${hasAudio ? '[a]' : ''}`);

  args.push('-filter_complex', graph.join(';'), '-map', '[v]');
  if (hasAudio) args.push('-map', '[a]', ...(piece ? ['-c:a', 'pcm_s16le'] : ['-c:a', 'aac', '-b:a', `${plan.audioKbps}k`]));
  else args.push('-an');
  if (encoder === 'nvenc') args.push('-c:v', 'h264_nvenc', '-preset', 'p5', '-tune', 'hq', '-rc', 'vbr');
  else args.push('-c:v', 'libx264', '-preset', 'veryfast');
  if (plan.videoKbps !== undefined) {
    const b = plan.videoKbps;
    if (encoder === 'nvenc') args.push('-multipass', 'fullres');
    args.push('-b:v', `${b}k`, '-maxrate', `${Math.round(b * 1.4)}k`, '-bufsize', `${b * 2}k`);
  } else {
    // 원본 화질: 눈에 띄는 손실이 없는 품질로, 원본보다 크게 불어나지 않게 상한을 둔다
    const max = Math.max(6000, Math.round(Math.max(...o.segments.map((s) => s.info.videoKbps)) * 1.3));
    if (encoder === 'nvenc') args.push('-cq', '20', '-b:v', '0');
    else args.push('-crf', '18');
    args.push('-maxrate', `${max}k`, '-bufsize', `${max * 2}k`);
  }
  if (o.gentle && encoder === 'x264') args.push('-threads', String(Math.max(1, Math.floor(os.cpus().length / 2))));
  args.push('-profile:v', 'high', '-pix_fmt', 'yuv420p', '-g', String(Math.round(fps * 2)));
  args.push('-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709');
  return args;
}

/** 진행률은 from 에서 from + span 까지 (seconds 초를 만드는 동안) */
function runJob(args: string[], o: RenderOptions, attempt: number, from: number, span: number, seconds: number): Promise<RunResult> {
  o.onProgress({ ratio: Math.min(0.99, from), attempt });
  return runFfmpeg(['-hide_banner', '-nostats', '-progress', 'pipe:1', ...args], {
    signal: o.signal,
    priority: o.gentle ? os.constants.priority.PRIORITY_LOW : os.constants.priority.PRIORITY_BELOW_NORMAL,
    onLine: (line) => {
      const us = /^out_time_us=(\d+)/.exec(line);
      if (us) o.onProgress({ ratio: Math.min(0.99, from + span * Math.min(1, Number(us[1]) / 1e6 / seconds)), attempt });
    },
  });
}

// ---------- 공용 ----------

interface RunResult {
  code: number;
  stdout: Buffer;
  stderr: string;
}


function runFfmpeg(args: string[], opts: { signal?: AbortSignal; stdout?: boolean; priority?: number; onLine?: (line: string) => void } = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    let proc: ChildProcessByStdio<null, Readable, Readable>;
    try {
      proc = spawn(ffmpegPath(), ['-nostdin', ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      reject(cannotRun(e));
      return;
    }
    if (opts.priority !== undefined && proc.pid) {
      try {
        os.setPriority(proc.pid, opts.priority);
      } catch {
        // 이미 끝났거나 권한 없음 — 우선순위만 못 낮춘 것
      }
    }
    const stop = () => proc.kill();
    if (opts.signal?.aborted) stop();
    opts.signal?.addEventListener('abort', stop, { once: true });
    const out: Buffer[] = [];
    let stderr = '';
    let rest = '';
    proc.stdout.on('data', (d: Buffer) => {
      if (opts.stdout) out.push(d);
      if (!opts.onLine) return;
      const lines = (rest + d.toString()).split(/\r?\n/);
      rest = lines.pop() ?? '';
      lines.forEach(opts.onLine);
    });
    proc.stderr.on('data', (d: Buffer) => {
      stderr += d.toString();
      if (stderr.length > 200_000) stderr = stderr.slice(-100_000);
    });
    const done = () => {
      opts.signal?.removeEventListener('abort', stop);
    };
    proc.on('error', (e) => {
      done();
      reject(cannotRun(e));
    });
    proc.on('close', (code) => {
      done();
      resolve({ code: code ?? -1, stdout: Buffer.concat(out), stderr });
    });
  });
}

/** ffmpeg 를 띄우지도 못함 (spawn ENOENT·ENAMETOOLONG 등). 원래 오류는 기록에만 남긴다 */
function cannotRun(e: unknown): Error {
  console.error('[edit] ffmpeg 실행 실패', e);
  return new Error('영상 만드는 프로그램(ffmpeg)을 실행하지 못했습니다 — 앱을 다시 켜 보고, 계속되면 앱을 다시 설치해 주세요');
}

/** ffmpeg 오류 출력 → 사용자에게 보여 줄 이유 */
function reason(stderr: string): string {
  if (/No space left on device/i.test(stderr)) return '저장할 드라이브에 남은 공간이 없습니다';
  if (/Permission denied/i.test(stderr)) return '파일을 열거나 쓸 수 없습니다 (권한이 없거나 다른 프로그램이 쓰는 중)';
  if (/No such file or directory/i.test(stderr)) return '클립 파일이나 저장 폴더가 없습니다';
  if (/Invalid data found|moov atom not found/i.test(stderr)) return '클립 파일이 손상돼 읽지 못했습니다';
  const tail = stderr.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' / ');
  return `영상 만들기 실패: ${tail || '알 수 없는 오류'}`;
}

/** 같은 파일인지 비교할 때 쓰는 경로 (대소문자·링크까지 풀어서) */
function realPath(p: string): string {
  try {
    return fs.realpathSync.native(p).toLowerCase();
  } catch {
    return path.resolve(p).toLowerCase();
  }
}

/** renderEdit 가 만드는 임시 이름: ".이름(60자까지).8자리16진수.part.mp4" 와 조각 폴더 ".이름.8자리16진수.part" */
const PART_FILE = /^\..{0,60}\.[0-9a-f]{8}\.part\.mp4$/;
const PART_DIR = /^\..{0,60}\.[0-9a-f]{8}\.part$/;
const PIECE_FILE = /^(list\.txt|\d+\.mov)$/;

/**
 * 저장 도중 앱이 강제로 꺼져 남은 임시 파일·조각 폴더를 치운다. 지운 경로들을 돌려준다.
 * 사용자 파일을 건드리지 않게: 이름이 위 형식과 정확히 맞고, minAgeMs 보다 오래됐고,
 * 폴더는 안에 조각(list.txt, 숫자.mov)만 있을 때만 — 그 파일들을 하나씩 지운 뒤 빈 폴더를 지운다 (통째 삭제 안 함)
 */
export async function removeStaleParts(dir: string, minAgeMs: number, now = Date.now()): Promise<string[]> {
  const removed: string[] = [];
  const old = (st: fs.Stats) => now - st.mtimeMs >= minAgeMs;
  let names: string[];
  try {
    names = await fs.promises.readdir(dir);
  } catch {
    return removed;
  }
  for (const name of names) {
    const full = path.join(dir, name);
    try {
      const st = await fs.promises.lstat(full);
      if (PART_FILE.test(name) && st.isFile() && old(st)) {
        await fs.promises.unlink(full);
        removed.push(full);
      } else if (PART_DIR.test(name) && st.isDirectory() && old(st)) {
        const inner = await fs.promises.readdir(full);
        const stats = await Promise.all(inner.map((f) => fs.promises.lstat(path.join(full, f))));
        if (!inner.every((f, i) => PIECE_FILE.test(f) && stats[i].isFile() && old(stats[i]))) continue;
        for (const f of inner) await fs.promises.unlink(path.join(full, f));
        await fs.promises.rmdir(full);
        removed.push(full);
      }
    } catch (e) {
      console.warn('[edit] 남은 임시 파일 정리 실패', full, (e as Error).message);
    }
  }
  return removed;
}

/** 같은 이름이 있으면 "이름 (2).mp4" */
export function freePath(p: string): string {
  if (!fs.existsSync(p)) return p;
  const { dir, name, ext } = path.parse(p);
  for (let i = 2; ; i++) {
    const q = path.join(dir, `${name} (${i})${ext}`);
    if (!fs.existsSync(q)) return q;
  }
}
