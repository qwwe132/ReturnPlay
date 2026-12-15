// 게임 감시 자동 세션 E2E: 가짜 게임 프로세스 + 가짜 녹화 프로그램(scripts/fake-recorder.mjs) + 실제 앱 + 감지기.
//   node scripts/e2e-auto.mjs            (먼저 npm run build)
// 1) 앱은 게임 감시 모드로 켜지고 녹화 프로그램은 꺼져 있다
// 2) 가짜 게임(FakeGame.exe)이 뜨면 앱이 녹화 프로그램을 띄움 → 리플레이 버퍼 → 감지 시작
// 3) 화면 기준 판: 대기로비(시계 멈춤)에선 판이 안 열리고, 본게임 시계가 움직이면 판 시작
// 4) 교전 클립이 저장 대기 중일 때 결과 화면("나가기")이 뜨면 → 판 끝 + 대기 클립 즉시 저장 + 이번 판 클립 알림
// 5) 게임을 끄지 않아도 다음 판이 따로 열린다 (가짜 녹화 프로그램이 로비→판→결과 화면을 반복)
// 6) 게임을 끄면 열린 판은 'exit' 로 닫히고 버퍼·녹화 프로그램도 꺼진다 (클립 저장 뒤). 다시 켜면 다시 띄운다
// 7) 녹화 중에 녹화 프로그램이 죽으면 앱이 다시 띄우고 버퍼를 다시 켠다
// 8) 결과 화면을 안 봐도 게임 로그(Player.log)의 로비 복귀 줄로 판이 끝난다
// 8-2) 연습 모드(게임 로그 InitTester)는 판 기록도 자동 클립도 없고 F9 는 저장된다. 바로 이어진 일반 판은 정상으로 열린다
// 9) 사용자가 버퍼를 직접 껐다 켰으면 게임 종료 때 그 버퍼(와 녹화 프로그램)는 그대로 둔다
// 사용자 설정·시작 프로그램은 건드리지 않는다 (임시 CLIP_ASSIST_USER_DATA). 프로세스는 PID 로만 종료.
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { appCommand, fakeRecorder, PACKAGED } from './e2e-app.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CDP_PORT = 9341;
const GLOBAL_TIMEOUT_MS = 480_000;
const POLL_MS = 1000;
const CDP_CALL_TIMEOUT_MS = 5000;

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-auto-'));
const userData = path.join(work, 'userData');
const framesDir = path.join(work, 'frames');
const clipsDir = path.join(work, 'clips');
const recDir = path.join(work, 'recorder');
for (const d of [userData, clipsDir]) fs.mkdirSync(d, { recursive: true });
let rec = null;

const children = [];
const extraPids = new Set();
let lastState = null;
const t0 = Date.now();

function log(msg) {
  console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s] ${msg}`);
}

function killPid(pid) {
  spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
}

const launches = () => rec?.launches() ?? [];
const recEvents = () => rec?.events() ?? [];
const has = (ev) => recEvents().find((e) => e.ev === ev);

function killAll() {
  // 앱이 띄운 가짜 녹화 프로그램은 실행 기록의 PID 로 종료 (보통은 앱과 함께 끝남)
  for (const l of launches()) extraPids.add(l.pid);
  for (const pid of extraPids) killPid(pid);
  for (const c of children) if (c.exitCode === null) killPid(c.pid);
}

function finish(ok, msg) {
  killAll();
  if (!ok) {
    console.error(`\n✗ 실패: ${msg}`);
    console.error('  가짜 녹화 프로그램 실행 기록:', JSON.stringify(launches()));
    console.error('  가짜 녹화 프로그램 기록:', JSON.stringify(recEvents().slice(-6)));
    console.error('  마지막 앱 상태:', JSON.stringify(lastState, null, 1)?.slice(0, 2000));
    console.error(`  작업 폴더: ${work}`);
  } else {
    console.log(`\n✓ ${msg}`);
    try {
      fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    } catch {
      /* 프로세스가 늦게 놓는 파일 — 임시 폴더라 무시 */
    }
  }
  process.exit(ok ? 0 : 1);
}

setTimeout(() => finish(false, `전체 제한 시간 ${GLOBAL_TIMEOUT_MS / 1000}초 초과`), GLOBAL_TIMEOUT_MS).unref();
process.on('SIGINT', () => finish(false, '중단됨'));

// ---------- 준비: 합성 프레임, 리플레이 영상, 가짜 녹화 프로그램·게임 실행 파일 ----------
const py = path.join(ROOT, 'detector', '.venv', 'Scripts', 'python.exe');
const gen = spawnSync(
  fs.existsSync(py) ? py : 'python',
  [
    '-c',
    `import sys, cv2
sys.path.insert(0, r'${path.join(ROOT, 'detector', 'tests')}'); sys.path.insert(0, r'${path.join(ROOT, 'detector')}')
import test_engine as T
import os; os.makedirs(sys.argv[1], exist_ok=True)
# 2fps 한 판: 대기로비 10초(시계 00:00 멈춤) → 본게임(시계가 1초마다 줄어듦) 15초 평상시 → 5초 교전 → 1초 교전+사망
# → 10초 사망 → 20초 평상시 → 결과 화면 6초(HUD 없음 + 나가기) → 검은 화면 5초. 가짜 녹화 프로그램은 이 순서를 반복한다 (= 연속 여러 판)
clk = lambda i: f"{9 - i // 120:02d}:{59 - (i // 2) % 60:02d}"
seq = [T.frame(clock="00:00") for _ in range(20)]
live = [{}]*30 + [dict(combat=True)]*10 + [dict(combat=True, dead=True)]*2 + [dict(dead=True)]*20 + [{}]*40
seq += [T.frame(clock=clk(i), **k) for i, k in enumerate(live)]
seq += [T.frame(hud=False, exit=True)]*12 + [T.frame(hud=False)]*10
for i, f in enumerate(seq): cv2.imwrite(f"{sys.argv[1]}/{i:04d}.png", cv2.cvtColor(f, cv2.COLOR_RGB2BGR))`,
    framesDir,
  ],
  { encoding: 'utf8', timeout: 90_000 },
);
if (gen.status !== 0) finish(false, `합성 프레임 생성 실패: ${gen.stderr || gen.error}`);
const replay = path.join(work, 'replay.mp4');
execFileSync(require('ffmpeg-static'), ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=30', '-t', '120', '-c:v', 'libx264', '-g', '30', replay], { timeout: 60_000 });

rec = fakeRecorder(ROOT, recDir, { frame: framesDir, replay });
// 가짜 게임: node.exe 복사본을 다른 이름으로 실행 (프로세스 이름만 맞으면 됨)
const gameExe = path.join(work, 'FakeGame.exe');
fs.copyFileSync(process.execPath, gameExe);

fs.writeFileSync(
  path.join(userData, 'store.json'),
  JSON.stringify({
    settings: {
      preSeconds: 30, // 본게임 시작~첫 교전(15초)보다 길게 → 클립이 대기로비까지 거슬러 가지 않는지 확인
      postSeconds: 120, // 판 끝(결과 화면) 시점에 아직 저장 대기 중이도록 길게 → 판 끝에 즉시 저장되는지 확인
      maxClipSeconds: 120,
      hotkey: 'F9',
      outputDir: clipsDir,
      autoStartBuffer: true,
      keepSourceReplay: false,
      detectEnabled: true,
      detectFps: 2,
      minPvpScore: 0,
      pythonPath: '',
      detectLog: false,
      launchAtLogin: true, // 테스트에선 시작 프로그램에 등록하지 않아야 함
      autoGame: true,
      gameProcess: 'FakeGame.exe',
    },
    clips: [],
  }),
);
log(`준비 완료 (작업 폴더 ${work})`);

// ---------- 가짜 이터널 리턴 로그 (판별 실험체) ----------
// 실제 Player.log 형식: 본게임 접속 → 10초쯤 뒤 CharacterCode. 18 = 쇼이치
const erLogDir = path.join(work, 'er-log');
fs.mkdirSync(erLogDir, { recursive: true });
const logTime = (ms) => {
  const d = new Date(ms);
  const p2 = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())},${p2(d.getMilliseconds(), 3)}`;
};
fs.writeFileSync(
  path.join(erLogDir, 'Player.log'),
  [
    `[INFO][PC][${logTime(Date.now() - 20_000)}][1][GameClient:Init:232] [GameClient] battleTokenKey: , host: 0.0.0.0, userId: 1`,
    `[INFO][PC][${logTime(Date.now() - 10_000)}][1][ItemGuide:UpdateGuide:54] [InitGuide] Start Load Guide. CharacterCode(18))`,
  ].join('\r\n'),
);

// ---------- 앱 ----------
const launch = appCommand(ROOT, CDP_PORT);
const app = spawn(launch.cmd, launch.args, {
  cwd: ROOT,
  env: { ...process.env, CLIP_ASSIST_USER_DATA: userData, CLIP_ASSIST_ER_LOG_DIR: erLogDir, CLIP_ASSIST_RECORDER_EXE: rec.exe },
});
children.push(app);
// 판 끝 놓친 교전 지표 요약 줄 (main.ts sendMatchMetrics)
const metricsLines = [];
app.stdout?.on('data', (d) => metricsLines.push(...String(d).split(/\r?\n/).filter((l) => l.includes('[metrics]'))));
app.on('exit', (code) => finish(false, `앱이 종료됨 (code ${code})`));

async function cdpEval(expression) {
  const list = await withTimeout(fetch(`http://127.0.0.1:${CDP_PORT}/json/list`).then((r) => r.json()), 'CDP 목록');
  const page = list.find((t) => t.type === 'page');
  if (!page) throw new Error('페이지 없음');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  try {
    await withTimeout(new Promise((r, j) => (ws.once('open', r), ws.once('error', j))), 'CDP 연결');
    const res = await withTimeout(
      new Promise((r) => {
        ws.on('message', (m) => {
          const d = JSON.parse(m);
          if (d.id === 1) r(d);
        });
        ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
      }),
      'Runtime.evaluate',
    );
    return res.result?.result?.value;
  } finally {
    ws.close();
  }
}

function withTimeout(p, what) {
  return Promise.race([p, new Promise((_, j) => setTimeout(() => j(new Error(`${what} 응답 없음 (${CDP_CALL_TIMEOUT_MS}ms)`)), CDP_CALL_TIMEOUT_MS))]);
}

const STATE_EXPR = `window.api.getState().then(s => ({
  recorder: s.recorder, auto: s.auto, detector: { running: s.detector.running, feeding: s.detector.feeding }, pending: s.pending,
  autoPill: document.getElementById('autoStatus')?.textContent,
  games: s.games, dev: s.dev,
  devMenuVisible: document.getElementById('btnCalib').offsetParent !== null,
  matchCards: [...document.querySelectorAll('.mcard')].map(e => e.textContent),
  toasts: [...document.querySelectorAll('#toasts > *')].map(e => e.textContent),
  fightStarts: [...s.pending.flatMap(p => p.engagements ? p.markers : []), ...s.clips.flatMap(c => c.markers.filter(m => m.kind === 'engagement').map(m => m.at))],
  clips: s.clips.map(c => ({ file: c.filePath, duration: c.duration, engagements: c.engagements?.length ?? 0, startAt: c.startAt, endAt: c.endAt, matchStart: c.engagements?.[0]?.matchStart, fightAt: c.engagements?.[0]?.start }))
}))`;

async function poll() {
  try {
    lastState = await cdpEval(STATE_EXPR);
  } catch (e) {
    lastState = { pollError: String(e.message ?? e) };
  }
  return lastState;
}

async function stage(name, timeoutMs, check) {
  const start = Date.now();
  for (;;) {
    const s = await poll();
    const r = s && !s.pollError ? check(s) : null;
    if (r) {
      log(`✓ ${name}${typeof r === 'string' ? ` — ${r}` : ''}`);
      return s;
    }
    if (Date.now() - start > timeoutMs) finish(false, `'${name}' 단계가 ${timeoutMs / 1000}초 안에 끝나지 않음`);
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

function startGame() {
  const g = spawn(gameExe, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  children.push(g);
  return g;
}

await stage('앱 시작 — 게임 기다리는 중, 녹화 프로그램 꺼짐', 40_000, (s) =>
  s.auto.phase === 'waiting' && !s.recorder.connected && !s.detector.running && launches().length === 0 ? s.autoPill : null,
);
await new Promise((r) => setTimeout(r, 4000));
if (launches().length) finish(false, '게임이 없는데 녹화 프로그램을 실행함');

log('가짜 게임 실행');
let game = startGame();
await stage('녹화 프로그램 실행 (파이프 이름·앱 경로 인자, 실행 파일 폴더에서)', 30_000, () => {
  const l = launches()[0];
  return l ? `인자 "${l.args}", 작업 폴더 ${path.relative(work, l.cwd) || '.'}` : null;
});
await stage('녹화 프로그램 연결 + 리플레이 버퍼 + 감지 시작', 60_000, (s) =>
  s.recorder.connected && s.recorder.bufferActive && s.auto.phase === 'detecting' && s.detector.running ? s.autoPill : null,
);
if (PACKAGED) {
  // 설치본은 .venv 가 아니라 묶인 detector.exe 로 감지해야 한다
  const t = spawnSync('tasklist', ['/FI', 'IMAGENAME eq detector.exe', '/FO', 'CSV', '/NH'], { encoding: 'utf8' });
  if (!/detector\.exe/i.test(t.stdout ?? '')) finish(false, '설치본인데 detector.exe 가 실행되지 않음');
  log('✓ 묶인 detector.exe 로 감지 중');
}
await stage('본게임 시계 → 판 시작 (진행 중 표시)', 60_000, (s) =>
  s.games.length === 1 && s.games[0].endAt === null && s.auto.inMatch && /판 진행 중/.test(s.autoPill) ? s.autoPill : null,
);
// 판 진행 중에 녹화 설정을 바꾸면 버퍼를 끄지 않고 미룬다 (알림만) — 판이 끝나면 버퍼를 다시 켜서 적용
await cdpEval('window.api.updateSettings({ micMono: true }).then(() => true)');
await stage('판 중 녹화 설정 변경 → 미룸 알림 (버퍼는 그대로)', 10_000, (s) =>
  s.recorder.bufferActive ? (s.toasts.find((t) => t.includes('이번 판이 끝나면 적용')) ?? null) : null,
);
await stage('교전 감지 → 클립 저장 대기', 60_000, (s) => {
  const p = s.pending.find((x) => x.engagements > 0);
  return p ? `저장까지 ${Math.round((p.saveAt - Date.now()) / 1000)}초 남음` : null;
});
const ended = await stage('결과 화면 → 판 끝 + 대기 클립 즉시 저장', 60_000, (s) =>
  s.games[0]?.endAt && !s.auto.inMatch && s.pending.length === 0 && s.clips.some((c) => c.engagements > 0)
    ? `끝난 이유 ${s.games[0].endReason}, 상태 "${s.autoPill}"`
    : null,
);
await stage('판 끝 → 미뤄 둔 녹화 설정 적용 (버퍼 다시 시작)', 20_000, (s) =>
  s.recorder.bufferActive ? (s.toasts.find((t) => t.includes('녹화 설정을 적용했습니다')) ?? null) : null,
);
const notiFile = path.join(userData, 'last-notification.json');
await stage('이번 판 클립 알림', 10_000, () => (fs.existsSync(notiFile) ? JSON.parse(fs.readFileSync(notiFile, 'utf8')).title : null));
const noti = JSON.parse(fs.readFileSync(notiFile, 'utf8'));

await stage('게임을 끄지 않고 다음 판 시작 → 판이 따로 열림', 90_000, (s) =>
  s.games.length === 2 && s.games[1].endAt === null && s.auto.inMatch ? `판 ${s.games.length}개` : null,
);
log('가짜 게임 종료 (두 번째 판 도중)');
killPid(game.pid);
await stage('게임 종료 → 열린 판 닫힘 + 감지 중지 + 버퍼 끔 + 녹화 프로그램 종료', 40_000, (s) =>
  s.auto.phase === 'waiting' && !s.detector.running && !s.recorder.bufferActive && !s.recorder.connected && s.games.every((g) => g.endAt) && has('quit')
    ? `${s.auto.message}, 두 번째 판 끝 이유 ${s.games[1].endReason}`
    : null,
);
const firstCycle = recEvents();

log('가짜 게임 다시 실행');
game = startGame();
await stage('게임 다시 켬 — 녹화 프로그램 다시 실행 + 버퍼 + 감지', 40_000, (s) =>
  s.auto.phase === 'detecting' && s.detector.running && s.recorder.bufferActive && launches().length === 2 ? `실행 횟수 ${launches().length}` : null,
);

// 7) 녹화 중 녹화 프로그램이 죽음 → 앱이 다시 띄우고 버퍼를 다시 켠다
log('녹화 프로그램 강제 종료 (녹화 중)');
killPid(launches()[1].pid);
await stage('녹화 프로그램 다시 실행 + 버퍼 다시 켜짐', 30_000, (s) =>
  s.recorder.connected && s.recorder.bufferActive && launches().length === 3 && s.auto.phase === 'detecting' ? `실행 횟수 ${launches().length}` : null,
);

// 8) 결과 화면 없이 게임 로그의 로비 복귀만으로 판 끝 (전체화면 알트탭으로 결과 화면을 못 본 경우)
const logMatchIdx = (await poll()).games.length;
await stage('판 시작 (게임 로그 판 끝 확인용)', 120_000, (s) =>
  s.games.length === logMatchIdx + 1 && s.games[logMatchIdx].endAt === null && s.auto.inMatch ? `판 ${s.games.length}개` : null,
);
log('가짜 게임 로그에 로비 복귀 줄 추가 (결과 화면은 아직)');
fs.appendFileSync(path.join(erLogDir, 'Player.log'), `\r\n[INFO][PC][${logTime(Date.now())}][1][LoadingView:Show:136] [PROFILE TIME][LOADING][LOBBY]\r\n`);
await stage('게임 로그 로비 복귀 → 판 끝', 20_000, (s) =>
  s.games[logMatchIdx]?.endAt && !s.auto.inMatch ? `끝난 이유 ${s.games[logMatchIdx].endReason}` : null,
);

// 8-2) 연습 모드: 화면은 본게임과 똑같이 반복되지만(한 바퀴 약 70초) 판도 교전 클립도 생기면 안 된다
const erLog = (msg) => fs.appendFileSync(path.join(erLogDir, 'Player.log'), `[INFO][PC][${logTime(Date.now())}][1]${msg}\r\n`);
log('게임 로그에 연습 모드 접속 추가');
const before = await stage('연습 전 대기 클립 없음', 20_000, (s) => (s.pending.length === 0 ? `판 ${s.games.length}개, 클립 ${s.clips.length}개` : null));
// 가짜 화면은 로그와 따로 돌아 접속 줄 직전에 교전이 시작될 수 있다 (실제 게임은 접속 뒤에야 HUD 가 뜸) → 접속 뒤에 시작한 교전만 따진다
const practiceAt = Date.now();
erLog('[GameClient:InitTester:265] [GameClient] standalone: True, host: localhost:1, userId: 1');
await stage('연습 모드 안내 (판은 안 열림)', 90_000, (s) => s.toasts.find((t) => t.includes('연습 모드')) ?? null);
for (const until = Date.now() + 75_000; Date.now() < until; await new Promise((r) => setTimeout(r, POLL_MS))) {
  const s = await poll();
  if (s.pollError) continue;
  if (s.games.length !== before.games.length || s.auto.inMatch) finish(false, '연습 모드인데 판이 열림');
  if (s.fightStarts.some((at) => at > practiceAt)) finish(false, '연습 모드인데 교전 클립이 저장됨');
}
await cdpEval('window.api.mark().then(() => true)');
await stage('연습 모드에서도 F9 저장 대기', 10_000, (s) => (s.pending.some((p) => p.engagements === 0) ? '대기 중' : null));
erLog('[LoadingView:Show:136] [PROFILE TIME][LOADING][LOBBY]');
await new Promise((r) => setTimeout(r, 4000)); // 앱이 로비 복귀를 읽고(3초마다) 감지기의 연습 판을 닫을 시간
erLog('[GameClient:Init:232] [GameClient] battleTokenKey: , host: 0.0.0.0, userId: 1');
await stage('연습 뒤 바로 이어진 일반 판은 정상으로 열림', 90_000, (s) =>
  s.games.length === before.games.length + 1 && s.auto.inMatch && s.clips.some((c) => c.engagements === 0) ? `판 ${s.games.length}개, F9 클립 저장됨` : null,
);

// 9) 사용자가 버퍼 버튼으로 껐다 다시 켠 버퍼는 사용자 것 → 게임 종료 때 끄지 않는다
log('사용자가 리플레이 버퍼를 껐다 다시 켬 (버퍼 버튼과 같은 api)');
await cdpEval('window.api.stopBuffer().then(() => window.api.startBuffer()).then(() => true)');
await stage('버퍼 다시 켜짐', 10_000, (s) => (s.recorder.bufferActive ? '버퍼 켜짐' : null));
const cycle3From = recEvents().length;
killPid(game.pid);
await stage('게임 끔 — 감지는 멈추지만 사용자가 켠 버퍼는 그대로', 40_000, (s) =>
  s.auto.phase === 'waiting' && !s.detector.running ? s.auto.message : null,
);
await new Promise((r) => setTimeout(r, 3000)); // 버퍼 끄기가 늦게 오는지 잠깐 더 본다
const cycle3 = recEvents().slice(cycle3From);
const after3 = await poll();

// ---------- 결과 검증 ----------
const problems = [];
const ls = launches();
if (ls.length !== 3) problems.push(`녹화 프로그램 실행 ${ls.length}번 (기대 3번: 첫 게임, 다시 켠 게임, 강제 종료 뒤)`);
for (const [i, l] of ls.entries()) {
  if (!/--pipe "?ReturnPlay-recorder-/.test(l.args) || !l.args.includes('--server-exe')) problems.push(`${i + 1}번째 실행 인자 "${l.args}"`);
  if (path.resolve(l.cwd).toLowerCase() !== path.resolve(recDir).toLowerCase()) problems.push(`${i + 1}번째 작업 폴더 ${l.cwd}`);
}
if (cycle3.some((e) => e.ev === 'buffer_stopped' || e.ev === 'quit') || !after3.recorder.bufferActive || !after3.recorder.connected)
  problems.push(`사용자가 다시 켠 버퍼를 게임 종료 때 끔 (기록 ${JSON.stringify(cycle3.map((e) => e.ev))}, 지금 켜짐 ${after3.recorder.bufferActive})`);
{
  // 첫 게임 종료 때 버퍼 끄기는 그 전에 요청된 클립 저장이 다 끝난 뒤여야 하고, 녹화 프로그램 종료는 그 뒤
  const stop = firstCycle.findIndex((e) => e.ev === 'buffer_stopped');
  const quit = firstCycle.findIndex((e) => e.ev === 'quit');
  if (stop < 0) problems.push('첫 게임 종료 때 버퍼를 끄지 않음');
  const before = firstCycle.slice(0, Math.max(stop, 0));
  const saves = before.filter((e) => e.ev === 'save_requested').length;
  const saved = before.filter((e) => e.ev === 'replay_saved_event').length;
  if (stop >= 0 && saves !== saved) problems.push(`버퍼를 클립 저장 전에 끔 (저장 요청 ${saves}, 완료 ${saved})`);
  if (quit < stop) problems.push('버퍼를 끄기 전에 녹화 프로그램을 끔');
}
// 원본 리플레이는 클립으로 자른 뒤 지운다
const raws = recEvents().filter((e) => e.ev === 'replay_saved_event').map((e) => e.path);
const leftover = raws.filter((p) => fs.existsSync(p));
if (!raws.length) problems.push('저장된 리플레이 없음');
else if (leftover.length) problems.push(`원본 리플레이 ${leftover.length}/${raws.length}개가 남아 있음`);
const fight = ended.clips.find((c) => c.engagements > 0);
if (!/^쇼이치 TK \d+ K \d+ — 이번 판 교전 클립 [1-9]개 저장 \(\d+(\.\d)?(MB|GB)\)$/.test(noti.title)) problems.push(`알림 제목 "${noti.title}"`);
if (noti.skip !== null) problems.push(`판 끝 윈도우 알림을 건너뜀 (${noti.skip})`);
// 개발판은 PvP 점수·신호까지, 설치본은 "교전 N" 만
if (PACKAGED ? !/교전 [1-9]/.test(noti.body) || noti.body.includes('PvP') : !noti.body.includes('교전 PvP 0.9') || !noti.body.includes('사망'))
  problems.push(`알림 내용 "${noti.body}"`);
if (!ended.toasts.some((t) => t.includes('이번 판 교전 클립'))) problems.push(`앱 안 알림 없음: ${JSON.stringify(ended.toasts)}`);
if (!metricsLines.length || !/교전 [1-9]/.test(metricsLines[0])) problems.push(`판 끝 감지 지표 로그 ${JSON.stringify(metricsLines)}`);
// 앞 여유 30초 > 본게임 시작~교전 15초: 클립은 본게임 시작에서 시작해야 한다 (전체 시작점 오차 여유 1초), 교전은 그대로 들어 있어야 한다
if (!fight.matchStart || fight.startAt < fight.matchStart - 1000 || fight.startAt > fight.fightAt || fight.fightAt - fight.startAt > 20_000)
  problems.push(`클립 앞에 대기로비가 들어감: 클립 시작 ${fight.startAt}, 본게임 시작 ${fight.matchStart}, 교전 ${fight.fightAt}`);
if (fight.duration > 60) problems.push(`클립 길이 ${fight.duration}s — 판 끝에 즉시 저장되지 않음 (postSeconds 120)`);
// 판 기록: 첫 판은 결과 화면으로, 두 번째 판은 게임 종료로 끝남. 판 카드에 교전 수 표시
const fin = await poll();
const reasons = (fin.games ?? []).map((g) => g.endReason);
if ((fin.games?.length ?? 0) < 2 || fin.games.some((g) => !g.endAt) || reasons[0] !== 'result' || reasons[1] !== 'exit') problems.push(`판 기록 ${JSON.stringify(fin.games)}`);
if (reasons[logMatchIdx] !== 'game_log') problems.push(`게임 로그로 끝나야 할 판의 끝 이유 ${reasons[logMatchIdx]} (기대 game_log)`);
if (fin.games?.[0] && fin.games[0].endAt - fin.games[0].startAt > 90_000) problems.push(`첫 판 길이 ${(fin.games[0].endAt - fin.games[0].startAt) / 1000}s — 대기로비까지 판에 들어감`);
if (!fin.matchCards?.some((t) => /교전 [1-9]/.test(t))) problems.push(`판 카드 ${JSON.stringify(fin.matchCards)}`);
// 판 제목: 게임 로그의 실험체 + TK/K, "판 01" 같은 번호는 없음
if (fin.games?.[0]?.character !== 18) problems.push(`실험체 번호 ${fin.games?.[0]?.character} (기대 18)`);
if (!fin.matchCards?.some((t) => /쇼이치 TK \d+ K \d+/.test(t)) || fin.matchCards.some((t) => /판 \d/.test(t))) problems.push(`판 카드 제목 ${JSON.stringify(fin.matchCards)}`);
// 개발용 메뉴는 개발 실행에서만
if (fin.dev !== !PACKAGED || fin.devMenuVisible !== !PACKAGED) problems.push(`개발 메뉴 dev=${fin.dev} 보임=${fin.devMenuVisible} (설치본=${PACKAGED})`);
// 테스트 실행이 실제 시작 프로그램에 등록되면 안 됨
const run = spawnSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'], { encoding: 'utf8' });
if (/electron\.exe/i.test(run.stdout ?? '')) problems.push('시작 프로그램에 electron.exe 가 등록됨');
if (problems.length) finish(false, problems.join('; '));
finish(true, `통과${PACKAGED ? ' [설치본]' : ''} — 녹화 프로그램 ${ls.length}번 실행, 알림 "${noti.title}" / ${noti.body.split('\n')[0]}`);
