import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';

/** tasklist CSV 출력 → 이미지 이름(소문자)별 PID 하나 */
export function parseTasklist(out: string): Map<string, number> {
  const procs = new Map<string, number>();
  for (const line of out.split(/\r?\n/)) {
    const m = /^"([^"]+)","(\d+)"/.exec(line);
    if (m) procs.set(m[1].toLowerCase(), Number(m[2]));
  }
  return procs;
}

/** 실행 중인 프로세스 (이미지 이름 소문자 → PID). 실패하면 null */
export function listProcesses(): Promise<Map<string, number> | null> {
  return new Promise((resolve) => {
    execFile('tasklist', ['/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 8000, maxBuffer: 8 * 1024 * 1024 }, (err, out) => {
      resolve(err ? null : parseTasklist(out));
    });
  });
}

/**
 * 그 PID 가 아직 살아 있는지 프로세스를 띄우지 않고 확인한다.
 * 'unknown' = 권한이 없어 알 수 없음 (관리자 권한 게임) → 부르는 쪽이 tasklist 로 확인한다
 */
export function pidState(pid: number): 'alive' | 'gone' | 'unknown' {
  try {
    process.kill(pid, 0);
    return 'alive';
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM' ? 'unknown' : 'gone';
  }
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
  /** 게임이 떠 있는 동안 PID 확인만으로 넘어가는 최대 시간. 지나면 tasklist 로 다시 확인 (PID 재사용 대비) */
  fullCheckMs?: number;
  /** 테스트용 */
  list?: () => Promise<Map<string, number> | null>;
  pidState?: (pid: number) => 'alive' | 'gone' | 'unknown';
}

/**
 * 게임 프로세스 감시. 이벤트: 'start' (프로세스 이름), 'stop'
 * tasklist 를 주기적으로 읽는 단순 폴링 (WMI 이벤트보다 느리지만 권한·의존성이 필요 없음).
 * 게임이 떠 있는 동안은 3초마다 tasklist 를 띄우지 않고 그 PID 가 살아 있는지만 본다 (게임 중 부하를 줄이려고).
 * PID 가 사라졌거나 알 수 없으면 바로 tasklist 로 확인하므로 종료 감지는 늦어지지 않는다.
 */
export class ProcessWatcher extends EventEmitter {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private lastSeen = 0;
  private pid: number | null = null;
  private lastFullAt = 0;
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
    this.pid = null;
    if (this.running) {
      this.running = null;
      this.emit('stop');
    }
  }

  private async poll(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      if (this.running && this.pid !== null && Date.now() - this.lastFullAt < (this.opts.fullCheckMs ?? 15_000)) {
        if ((this.opts.pidState ?? pidState)(this.pid) === 'alive') {
          this.lastSeen = Date.now();
          return;
        }
      }
      const procs = await (this.opts.list ?? listProcesses)();
      if (!procs || !this.timer) return;
      const hit = this.opts.names().find((n) => procs.has(n.toLowerCase())) ?? null;
      const now = Date.now();
      this.lastFullAt = now;
      this.pid = hit ? (procs.get(hit.toLowerCase()) ?? null) : null;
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
