import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';

/** 실행 중인 프로세스 이미지 이름 목록 (소문자). 실패하면 null */
export function listProcesses(): Promise<Set<string> | null> {
  return new Promise((resolve) => {
    execFile('tasklist', ['/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 8000, maxBuffer: 8 * 1024 * 1024 }, (err, out) => {
      if (err) return resolve(null);
      const names = new Set<string>();
      for (const line of out.split(/\r?\n/)) {
        const m = /^"([^"]+)"/.exec(line);
        if (m) names.add(m[1].toLowerCase());
      }
      resolve(names);
    });
  });
}

/** "EternalReturn.exe, Other" → ['EternalReturn.exe', 'Other.exe'] (비교는 소문자로) */
export function parseNames(s: string): string[] {
  return s
    .split(/[,;\n]/)
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x) => (x.toLowerCase().endsWith('.exe') ? x : `${x}.exe`));
}

interface Options {
  /** 감시할 프로세스 이름들 (매 폴링마다 다시 읽음 → 설정 변경 즉시 반영) */
  names: () => string[];
  intervalMs?: number;
  /** 이 시간 동안 계속 안 보여야 종료로 본다 (패치·재시작 중 잠깐 사라지는 경우 무시) */
  exitGraceMs?: number;
}

/**
 * 게임 프로세스 감시. 이벤트: 'start' (프로세스 이름), 'stop'
 * tasklist 를 주기적으로 읽는 단순 폴링 (WMI 이벤트보다 느리지만 권한·의존성이 필요 없음).
 */
export class ProcessWatcher extends EventEmitter {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private lastSeen = 0;
  running: string | null = null;

  constructor(private readonly opts: Options) {
    super();
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.poll(), this.opts.intervalMs ?? 3000);
    void this.poll();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.running) {
      this.running = null;
      this.emit('stop');
    }
  }

  private async poll(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const procs = await listProcesses();
      if (!procs || !this.timer) return;
      const hit = this.opts.names().find((n) => procs.has(n.toLowerCase())) ?? null;
      const now = Date.now();
      if (hit) {
        this.lastSeen = now;
        if (!this.running) {
          this.running = hit;
          this.emit('start', hit);
        }
      } else if (this.running && now - this.lastSeen >= (this.opts.exitGraceMs ?? 8000)) {
        this.running = null;
        this.emit('stop');
      }
    } finally {
      this.busy = false;
    }
  }
}
