import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * 이터널 리턴 클라이언트 로그(Player.log)에서 판별 실험체를 읽는다. 게임 파일·메모리는 건드리지 않고 로그 글만 읽는다.
 *
 * 2026-12-08~09 실제 로그에서 확인한 형식 (시각은 PC 현지 시각):
 *   [INFO][PC이름][2026-12-08 22:52:27,123][1][GameClient:Init:232] ...        ← 본게임 접속
 *   [INFO][PC이름][2026-12-08 23:34:11,802][1][GameClient:InitTester:265] ...  ← 연습 모드 (standalone)
 *   [INFO][PC이름][2026-12-08 22:52:40,596][1][ItemGuide:UpdateGuide:54] [InitGuide] Start Load Guide. CharacterCode(89))
 * 본게임은 접속 10초쯤 뒤 CharacterCode 가 한 번 찍히고, 앱의 화면 기준 판 시작은 그보다 0.5~3분 뒤.
 * 연습 모드는 실험체를 바꿀 때마다 다시 찍힌다 → 판 끝 전 마지막 것.
 * 로그는 지금 실행분(Player.log)과 직전 실행분(Player-prev.log)만 남는다.
 *
 * 판 끝 (2026-12-10 연습 모드 2판에서 확인, 일반 판은 아직 확인 못 함):
 *   [INFO][PC이름][2026-12-10 23:07:50,633][1][LoadingView:Show:136] [PROFILE TIME][LOADING][LOBBY]   ← 로비로 돌아가는 로딩
 * 결과 화면을 안 봐도(전체화면 알트탭) 찍히므로 화면 신호가 없을 때 판 끝으로 쓴다.
 */
export interface LogEvent {
  t: number;
  kind: 'battle' | 'practice' | 'pick' | 'lobby';
  code?: number;
}

const LOBBY_MARK = '[LOADING][LOBBY]';

const LINE = /^\[\w+\]\[[^\]]*\]\[(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d),(\d{3})\]\[\d+\]\[([^\]]+)\](.*)$/;

export function parseGameLog(text: string): LogEvent[] {
  const out: LogEvent[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.includes('GameClient:Init') && !line.includes('CharacterCode(') && !line.includes(LOBBY_MARK)) continue;
    const m = LINE.exec(line);
    if (!m) continue;
    const t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +m[7]).getTime();
    const where = m[8];
    if (m[9].includes(LOBBY_MARK)) out.push({ t, kind: 'lobby' });
    else if (where.startsWith('GameClient:InitTester')) out.push({ t, kind: 'practice' });
    else if (where.startsWith('GameClient:Init:')) out.push({ t, kind: 'battle' });
    else {
      const c = /CharacterCode\((\d+)\)/.exec(m[9]);
      if (c) out.push({ t, kind: 'pick', code: +c[1] });
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

/** 접속 기록이 판 시작보다 이만큼까지 앞설 수 있다 (로딩·실험체 선택 포함 넉넉히) */
const JOIN_BEFORE_MS = 10 * 60_000;
/** 화면 기준 판 시작이 접속 기록보다 살짝 이를 수도 있어 여유 */
const JOIN_AFTER_MS = 60_000;

/** 판(startAt~endAt)에 해당하는 실험체: 판 시작 직전 마지막 접속 기록 뒤, 판 끝 전 마지막 CharacterCode */
export function characterFor(events: LogEvent[], startAt: number, endAt: number | null): { code: number; practice: boolean } | null {
  const end = endAt ?? Infinity;
  const joins = events.filter((e) => (e.kind === 'battle' || e.kind === 'practice') && e.t >= startAt - JOIN_BEFORE_MS && e.t <= startAt + JOIN_AFTER_MS);
  const join = joins[joins.length - 1];
  const from = join ? join.t : startAt - JOIN_BEFORE_MS;
  // 본게임은 접속 직후 한 번만 찍히므로 판 시작 무렵까지만, 연습은 판 끝까지 바뀐 것 중 마지막
  const until = join?.kind === 'practice' ? end : Math.min(end, startAt + JOIN_AFTER_MS);
  const picks = events.filter((e) => e.kind === 'pick' && e.t >= from && e.t <= until);
  const pick = picks[picks.length - 1];
  if (!pick || pick.code == null) return null;
  return { code: pick.code, practice: join?.kind === 'practice' };
}

/** 판(startAt 에 시작, 아직 열림) 뒤 첫 로비 복귀 시각. 없으면 null.
 *  화면 기준 판 시작은 접속 기록보다 0.5~3분 늦으므로, 그 전의 로비 복귀(이전 판 끝)는 자연히 빠진다 */
export function lobbyReturnAfter(events: LogEvent[], startAt: number): number | null {
  const hit = events.find((e) => e.kind === 'lobby' && e.t > startAt);
  return hit ? hit.t : null;
}

/** 이 시각에 연습 모드 안이었는지: 그때까지의 마지막 접속·로비 복귀 기록이 연습 접속이면 true.
 *  기록이 없거나 모르면 false — 일반 판으로 보고 저장한다 (놓치는 것보다 낫다) */
export function inPracticeAt(events: LogEvent[], at: number): boolean {
  const last = events.filter((e) => e.kind !== 'pick' && e.t <= at).pop();
  return last?.kind === 'practice';
}

/** Player.log 를 이어 읽는다: read() 는 지난번 뒤로 새로 붙은 줄의 이벤트만 돌려준다.
 *  파일이 작아지면(게임을 다시 켬 → 새 로그) 처음부터 다시 읽는다. 끝이 줄 중간이면 그 줄은 다음 번에 */
export class GameLogTail {
  private offset = 0;
  constructor(private readonly file = path.join(gameLogDir(), 'Player.log')) {}

  read(): LogEvent[] {
    let fd: number | null = null;
    try {
      const size = fs.statSync(this.file).size;
      if (size < this.offset) this.offset = 0;
      if (size === this.offset) return [];
      fd = fs.openSync(this.file, 'r');
      const buf = Buffer.alloc(size - this.offset);
      const n = fs.readSync(fd, buf, 0, buf.length, this.offset);
      // 마지막 줄바꿈까지만 (바이트 기준 — 여러 바이트 글자가 잘린 채 읽히지 않게). 나머지는 다음 번에
      const cut = n > 0 ? buf.lastIndexOf(0x0a, n - 1) : -1;
      if (cut < 0) return [];
      this.offset += cut + 1;
      return parseGameLog(buf.subarray(0, cut + 1).toString('utf8')); // \n 까지 넣어야 줄 끝 \r 이 남지 않는다
    } catch {
      return []; // 게임을 한 번도 안 켰거나 다른 위치
    } finally {
      if (fd != null) fs.closeSync(fd);
    }
  }
}

/** 로그 폴더 (테스트는 CLIP_ASSIST_ER_LOG_DIR 로 바꿈) */
export function gameLogDir(): string {
  return process.env.CLIP_ASSIST_ER_LOG_DIR || path.join(os.homedir(), 'AppData', 'LocalLow', 'NimbleNeuron', 'Eternal Return');
}

/** 지금·직전 실행 로그를 읽어 이벤트로 (없으면 빈 목록) */
export function readGameLog(dir = gameLogDir(), names = ['Player-prev.log', 'Player.log']): LogEvent[] {
  const out: LogEvent[] = [];
  for (const name of names) {
    try {
      out.push(...parseGameLog(fs.readFileSync(path.join(dir, name), 'utf8')));
    } catch {
      /* 게임을 한 번도 안 켰거나 다른 위치 */
    }
  }
  return out.sort((a, b) => a.t - b.t);
}
