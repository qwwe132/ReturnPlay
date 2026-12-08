import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import type { BadgeCalibStatus, CalibProgress, CalibResult, CalibVideo } from '../shared/types';
import { pythonExecutable } from './detector';
import { ffmpegPath, probeDuration } from './ffmpeg';
import { roisFor } from './rois';

interface Options {
  appRoot: string;
  userData: string;
  /** 감지기 데이터 폴더 (badge_calib.json 이 여기 저장되고 감지기가 읽는다) */
  dataDir: string;
  pythonPath: () => string;
}

/** 스캔이 이만큼 아무 진행도 없으면 멈춘 것으로 보고 끊는다 */
const SCAN_STALL_MS = 120_000;
/** 분석(보정 계산)은 이 안에 끝나야 한다 */
const ANALYZE_TIMEOUT_MS = 180_000;
const CALIB_FILE = 'badge_calib.json';

/**
 * 녹화본으로 교전 배지(칼 아이콘) 판정 보정.
 *
 * 1) 사용자가 앱에서 녹화본을 재생하며 M 으로 '교전 끝'을 표시 (marks.json 에 영상별 저장)
 * 2) detector/scan_video.py 가 녹화본을 2fps 로 훑어 배지 조각·점수 기록 (같은 파일이면 재사용)
 * 3) detector/badge_calib.py 가 표시 시점과 맞춰 칼 기준을 배우고 결과를 보여 줌
 * 4) 저장하면 <dataDir>/badge_calib.json → 감지기가 다음 설정부터 사용
 *
 * 이벤트: 'progress' (CalibProgress)
 */
export class BadgeCalibration extends EventEmitter {
  private proc: ChildProcessWithoutNullStreams | null = null;

  constructor(private readonly opts: Options) {
    super();
  }

  status(): BadgeCalibStatus {
    const file = path.join(this.opts.dataDir, CALIB_FILE);
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      const m = d.meta ?? {};
      return { mode: 'calibrated', video: m.video, createdAt: m.createdAt, marks: m.marks, matched: m.matched };
    } catch {
      return { mode: 'default' };
    }
  }

  openVideo(file: string): CalibVideo {
    const st = fs.statSync(file);
    if (!st.isFile()) throw new Error('파일이 아닙니다');
    const saved = this.readMarks()[file];
    const marks = saved && saved.size === st.size && saved.mtime === Math.floor(st.mtimeMs) ? saved.marks : [];
    return {
      path: file,
      fileUrl: pathToFileURL(file).href,
      name: path.basename(file),
      marks,
      scanned: fs.existsSync(path.join(this.scanDir(file), 'scan.json')),
    };
  }

  saveMarks(file: string, marks: number[]): void {
    const st = fs.statSync(file);
    const all = this.readMarks();
    all[file] = { size: st.size, mtime: Math.floor(st.mtimeMs), marks: cleanMarks(marks) };
    fs.mkdirSync(path.dirname(this.marksFile), { recursive: true });
    fs.writeFileSync(this.marksFile, JSON.stringify(all, null, 1));
  }

  async analyze(file: string, marks: number[], save = false): Promise<CalibResult> {
    if (this.proc) throw new Error('이미 분석 중입니다');
    this.saveMarks(file, marks);
    const scanDir = await this.ensureScan(file);
    this.emit('progress', { phase: 'analyze' } satisfies CalibProgress);
    const args = [this.script('badge_calib.py'), '--scan', scanDir, '--marks', JSON.stringify(cleanMarks(marks))];
    if (save) args.push('--save', '--data-dir', this.opts.dataDir);
    const out = await this.runPython(args, { totalMs: ANALYZE_TIMEOUT_MS });
    if (out.type !== 'result') throw new Error(out.message ?? '보정 분석 실패');
    return out as CalibResult;
  }

  reset(): BadgeCalibStatus {
    fs.rmSync(path.join(this.opts.dataDir, CALIB_FILE), { force: true });
    return this.status();
  }

  cancel(): void {
    if (this.proc) killTree(this.proc);
  }

  // ---------- 내부 ----------
  private get marksFile(): string {
    return path.join(this.opts.userData, 'calib', 'marks.json');
  }

  private readMarks(): Record<string, { size: number; mtime: number; marks: number[] }> {
    try {
      return JSON.parse(fs.readFileSync(this.marksFile, 'utf8'));
    } catch {
      return {};
    }
  }

  private scanDir(file: string): string {
    const st = fs.statSync(file);
    const key = crypto.createHash('sha1').update(`${path.resolve(file)}|${st.size}|${Math.floor(st.mtimeMs)}`).digest('hex').slice(0, 16);
    return path.join(this.opts.dataDir, 'scans', key);
  }

  private script(name: string): string {
    return path.join(this.opts.appRoot, 'detector', name);
  }

  private async ensureScan(file: string): Promise<string> {
    const dir = this.scanDir(file);
    if (fs.existsSync(path.join(dir, 'scan.json'))) return dir;
    const duration = await probeDuration(file);
    const badge = roisFor(1920, 1080).rois.badge;
    this.emit('progress', { phase: 'scan', t: 0, duration, frames: 0 } satisfies CalibProgress);
    const args = [this.script('scan_video.py'), '--video', file, '--ffmpeg', ffmpegPath(), '--out', dir, '--roi', badge.join(','), '--fps', '2'];
    if (duration) args.push('--duration', String(duration));
    const out = await this.runPython(args, {
      stallMs: SCAN_STALL_MS,
      onMessage: (m) => {
        if (m.type === 'progress') this.emit('progress', { phase: 'scan', t: m.t, duration, frames: m.frames } satisfies CalibProgress);
      },
    });
    if (out.type !== 'done') {
      fs.rmSync(dir, { recursive: true, force: true });
      throw new Error(out.message ?? '녹화본 스캔 실패');
    }
    return dir;
  }

  /** JSON 줄을 내는 Python 스크립트 실행. 마지막 done/result/error 메시지를 돌려준다. */
  private runPython(
    args: string[],
    o: { stallMs?: number; totalMs?: number; onMessage?: (m: any) => void },
  ): Promise<any> {
    return new Promise((resolve, reject) => {
      const cmd = pythonExecutable(this.opts.appRoot, this.opts.pythonPath());
      let proc: ChildProcessWithoutNullStreams;
      try {
        proc = spawn(cmd, ['-u', ...args], {
          windowsHide: true,
          env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
        });
      } catch (e) {
        reject(new Error(`Python 실행 실패: ${(e as Error).message}`));
        return;
      }
      this.proc = proc;
      let final: any = null;
      let stderr = '';
      let timedOut = '';
      let stall: NodeJS.Timeout | null = null;
      const armStall = () => {
        if (!o.stallMs) return;
        if (stall) clearTimeout(stall);
        stall = setTimeout(() => {
          timedOut = `${Math.round(o.stallMs! / 1000)}초 동안 진행이 없어 중단했습니다`;
          killTree(proc);
        }, o.stallMs);
      };
      const total = o.totalMs
        ? setTimeout(() => {
            timedOut = `${Math.round(o.totalMs! / 1000)}초 안에 끝나지 않아 중단했습니다`;
            killTree(proc);
          }, o.totalMs)
        : null;
      armStall();
      readline.createInterface({ input: proc.stdout }).on('line', (line) => {
        armStall();
        let m: any;
        try {
          m = JSON.parse(line);
        } catch {
          return;
        }
        if (m.type === 'done' || m.type === 'result' || m.type === 'error') final = m;
        o.onMessage?.(m);
      });
      proc.stderr.on('data', (d: Buffer) => {
        stderr = (stderr + d.toString()).slice(-4000);
      });
      proc.on('error', (e) => {
        timedOut ||= `Python 실행 실패: ${e.message} (경로: ${cmd})`;
      });
      proc.on('close', (code) => {
        if (stall) clearTimeout(stall);
        if (total) clearTimeout(total);
        if (this.proc === proc) this.proc = null;
        if (timedOut) return reject(new Error(timedOut));
        if (final) return resolve(final);
        const tail = stderr.trim().split(/\r?\n/).slice(-2).join(' / ');
        reject(new Error(code === null ? '취소했습니다' : `Python 종료 (code ${code})${tail ? `: ${tail}` : ''}`));
      });
    });
  }
}

function cleanMarks(marks: number[]): number[] {
  return [...new Set(marks.filter((m) => Number.isFinite(m) && m >= 0).map((m) => Math.round(m * 10) / 10))].sort((a, b) => a - b);
}

/** Python 이 띄운 ffmpeg 까지 같이 끝낸다 (이 프로세스 트리만) */
function killTree(proc: ChildProcessWithoutNullStreams): void {
  if (proc.pid && process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true });
  } else {
    proc.kill();
  }
}
