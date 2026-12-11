// 게임 감시 자동 세션 E2E: 가짜 게임 프로세스 + 가짜 OBS 실행 파일 + 실제 앱 + 감지기.
//   node scripts/e2e-auto.mjs            (먼저 npm run build)
// 1) 앱은 게임 감시 모드로 켜지고 OBS 는 꺼져 있다
// 2) 가짜 게임(FakeGame.exe)이 뜨면 앱이 OBS(fake-obs64.exe)를 --startreplaybuffer 로 실행 → 연결 → 감지 시작
// 3) 화면 기준 판: 대기로비(시계 멈춤)에선 판이 안 열리고, 본게임 시계가 움직이면 판 시작
// 4) 교전 클립이 저장 대기 중일 때 결과 화면("나가기")이 뜨면 → 판 끝 + 대기 클립 즉시 저장 + 이번 판 클립 알림
// 5) 게임을 끄지 않아도 다음 판이 따로 열린다 (가짜 OBS 가 로비→판→결과 화면을 반복)
// 8) 결과 화면을 안 봐도 게임 로그(Player.log)의 로비 복귀 줄로 판이 끝난다
// 6) 게임을 끄면 열린 판은 'exit' 로 닫히고, 다시 켜면 이미 켜진 OBS 에 연결만 한다
// 7) OBS 를 끄고 게임을 켜면 다시 띄우는데, 사용자가 버퍼를 껐다 켰으면 게임 종료 때 그 버퍼는 안 끈다
// 사용자 설정·시작 프로그램은 건드리지 않는다 (임시 CLIP_ASSIST_USER_DATA). 프로세스는 PID 로만 종료.
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { appCommand, PACKAGED } from './e2e-app.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OBS_PORT = 4468;
const CDP_PORT = 9341;
const GLOBAL_TIMEOUT_MS = 300_000;
const POLL_MS = 1000;
const CDP_CALL_TIMEOUT_MS = 5000;

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-auto-'));
const userData = path.join(work, 'userData');
const framesDir = path.join(work, 'frames');
const clipsDir = path.join(work, 'clips');
const obsDir = path.join(work, 'obs', 'bin', '64bit');
const obsExe = path.join(obsDir, 'fake-obs64.exe');
const traceFile = path.join(work, 'obs-trace.jsonl');
for (const d of [userData, clipsDir, obsDir]) fs.mkdirSync(d, { recursive: true });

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

function launches() {
  if (!fs.existsSync(path.join(obsDir, 'launch.txt'))) return [];
  return fs
    .readFileSync(path.join(obsDir, 'launch.txt'), 'utf8')
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => {
      const [pid, cwd, args] = l.split('|');
      return { pid: Number(pid), cwd, args };
    });
}

function obsEvents() {
  if (!fs.existsSync(traceFile)) return [];
  return fs
    .readFileSync(traceFile, 'utf8')
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}
/** 사용자가 OBS 를 직접 조작한 것처럼: 앱과 별개의 WebSocket 클라이언트로 요청을 차례로 보낸다 */
function obsUserRequests(types) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${OBS_PORT}`, 'obswebsocket.json');
    const timer = setTimeout(() => (ws.terminate(), reject(new Error('OBS 사용자 요청 시간 초과'))), 10_000);
    let i = 0;
    const next = () => {
      if (i >= types.length) return clearTimeout(timer), ws.close(), resolve();
      ws.send(JSON.stringify({ op: 6, d: { requestType: types[i], requestId: `user-${i}` } }));
    };
    ws.on('error', (e) => (clearTimeout(timer), reject(e)));
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.op === 0) ws.send(JSON.stringify({ op: 1, d: { rpcVersion: 1 } }));
      else if (m.op === 2) next();
      else if (m.op === 7) {
        if (!m.d.requestStatus.result) return clearTimeout(timer), ws.close(), reject(new Error(m.d.requestStatus.comment));
        i++;
        setTimeout(next, 500);
      }
    });
  });
}

const has = (ev) => obsEvents().find((e) => e.ev === ev);

function killAll() {
  // 앱이 detached 로 띄운 가짜 OBS 는 launch.txt 에 남긴 PID 로 종료
  for (const l of launches()) extraPids.add(l.pid);
  for (const pid of extraPids) killPid(pid);
  for (const c of children) if (c.exitCode === null) killPid(c.pid);
}

function finish(ok, msg) {
  killAll();
  if (!ok) {
    console.error(`\n✗ 실패: ${msg}`);
    console.error('  가짜 OBS 실행 기록:', JSON.stringify(launches()));
    console.error('  가짜 OBS 이벤트:', JSON.stringify(obsEvents().slice(-6)));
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

// ---------- 준비: 합성 프레임, 리플레이 영상, 가짜 OBS·게임 실행 파일 ----------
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
# → 10초 사망 → 20초 평상시 → 결과 화면 6초(HUD 없음 + 나가기) → 검은 화면 5초. 가짜 OBS 는 이 순서를 반복한다 (= 연속 여러 판)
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
const replay = path.join(work, 'replay.mkv');
execFileSync(require('ffmpeg-static'), ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=30', '-t', '120', '-c:v', 'libx264', '-g', '60', replay], { timeout: 60_000 });

const csc = path.join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
if (!fs.existsSync(csc)) finish(false, `가짜 OBS 컴파일러 없음: ${csc}`);
execFileSync(csc, ['/nologo', `/out:${obsExe}`, path.join(ROOT, 'scripts', 'fake-obs-launcher.cs')], { timeout: 60_000 });
const q = (s) => `"${s}"`;
fs.writeFileSync(
  path.join(obsDir, 'cmd.txt'),
  [process.execPath, [path.join(ROOT, 'scripts', 'fake-obs.mjs'), '--port', OBS_PORT, '--frame', framesDir, '--replay', replay, '--trace', traceFile].map((a) => q(String(a))).join(' ')].join('\r\n'),
  'utf8',
);
// 가짜 게임: node.exe 복사본을 다른 이름으로 실행 (프로세스 이름만 맞으면 됨)
const gameExe = path.join(work, 'FakeGame.exe');
fs.copyFileSync(process.execPath, gameExe);

fs.writeFileSync(
  path.join(userData, 'store.json'),
  JSON.stringify({
    settings: {
      recorder: 'obs',
      obsUrl: `ws://127.0.0.1:${OBS_PORT}`,
      obsPassword: '',
      preSeconds: 10,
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
      obsPath: obsExe,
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
  env: { ...process.env, CLIP_ASSIST_USER_DATA: userData, CLIP_ASSIST_ER_LOG_DIR: erLogDir },
});
children.push(app);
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
  obs: s.obs, auto: s.auto, detector: { running: s.detector.running, feeding: s.detector.feeding }, pending: s.pending,
  autoPill: document.getElementById('autoStatus')?.textContent,
  games: s.games, dev: s.dev,
  devMenuVisible: document.getElementById('btnCalib').offsetParent !== null,
  matchCards: [...document.querySelectorAll('.mcard')].map(e => e.textContent),
  toasts: [...document.querySelectorAll('#toasts > *')].map(e => e.textContent),
  clips: s.clips.map(c => ({ file: c.filePath, duration: c.duration, engagements: c.engagements?.length ?? 0, endAt: c.endAt }))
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

await stage('앱 시작 — 게임 기다리는 중, OBS 꺼짐', 40_000, (s) =>
  s.auto.phase === 'waiting' && s.auto.obsPath === obsExe && !s.obs.connected && !s.detector.running && launches().length === 0
    ? `OBS 경로 ${path.basename(s.auto.obsPath)}`
    : null,
);
await new Promise((r) => setTimeout(r, 4000));
if (launches().length) finish(false, '게임이 없는데 OBS 를 실행함');

log('가짜 게임 실행');
let game = startGame();
await stage('OBS 실행 (--startreplaybuffer --disable-shutdown-check, 실행 파일 폴더에서)', 30_000, () => {
  const l = launches()[0];
  return l ? `옵션 "${l.args}", 작업 폴더 ${path.relative(work, l.cwd) || '.'}` : null;
});
await stage('OBS 연결 + 리플레이 버퍼 + 감지 시작', 60_000, (s) =>
  s.obs.connected && s.obs.bufferActive && s.auto.phase === 'detecting' && s.detector.running ? s.autoPill : null,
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
await stage('교전 감지 → 클립 저장 대기', 60_000, (s) => {
  const p = s.pending.find((x) => x.engagements > 0);
  return p ? `저장까지 ${Math.round((p.saveAt - Date.now()) / 1000)}초 남음` : null;
});
const ended = await stage('결과 화면 → 판 끝 + 대기 클립 즉시 저장', 60_000, (s) =>
  s.games[0]?.endAt && !s.auto.inMatch && s.pending.length === 0 && s.clips.some((c) => c.engagements > 0)
    ? `끝난 이유 ${s.games[0].endReason}, 상태 "${s.autoPill}"`
    : null,
);
const notiFile = path.join(userData, 'last-notification.json');
await stage('이번 판 클립 알림', 10_000, () => (fs.existsSync(notiFile) ? JSON.parse(fs.readFileSync(notiFile, 'utf8')).title : null));
const noti = JSON.parse(fs.readFileSync(notiFile, 'utf8'));

await stage('게임을 끄지 않고 다음 판 시작 → 판이 따로 열림', 90_000, (s) =>
  s.games.length === 2 && s.games[1].endAt === null && s.auto.inMatch ? `판 ${s.games.length}개` : null,
);
log('가짜 게임 종료 (두 번째 판 도중)');
killPid(game.pid);
await stage('게임 종료 → 열린 판 닫힘 + 감지 중지 + 앱이 켠 리플레이 버퍼 끔', 40_000, (s) =>
  s.auto.phase === 'waiting' && !s.detector.running && !s.obs.bufferActive && s.games.every((g) => g.endAt) ? `${s.auto.message}, 두 번째 판 끝 이유 ${s.games[1].endReason}` : null,
);

log('가짜 게임 다시 실행 (OBS 는 켜져 있음)');
game = startGame();
await stage('게임 다시 켬 — OBS 재실행 없이 버퍼 다시 켜고 감지 시작', 40_000, (s) =>
  s.auto.phase === 'detecting' && s.detector.running && s.obs.bufferActive ? `OBS 실행 횟수 ${launches().length}` : null,
);
killPid(game.pid);
await stage('게임 다시 끔 — 버퍼도 꺼짐', 40_000, (s) => (s.auto.phase === 'waiting' && !s.detector.running && !s.obs.bufferActive ? s.auto.message : null));

// 7) 앱이 띄운 OBS 라도 사용자가 버퍼를 껐다 다시 켰으면 그 버퍼는 사용자 것 → 게임 종료 때 끄지 않음
const cycle3From = obsEvents().length;
log('가짜 OBS 종료 → 게임 다시 실행 (앱이 OBS 를 새로 띄워야 함)');
for (const l of launches()) killPid(l.pid);
await stage('OBS 종료를 앱이 알아챔', 20_000, (s) => (!s.obs.connected ? 'OBS 연결 끊김' : null));
game = startGame();
await stage('게임 켬 — 앱이 OBS 를 다시 띄우고 감지 시작', 60_000, (s) =>
  s.auto.phase === 'detecting' && s.obs.bufferActive && launches().length === 2 ? `OBS 실행 횟수 ${launches().length}` : null,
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
log('사용자가 OBS 에서 리플레이 버퍼를 껐다 다시 켬 (다른 WebSocket 클라이언트로)');
await obsUserRequests(['StopReplayBuffer', 'StartReplayBuffer']);
await stage('앱이 버퍼 다시 켜짐을 앎', 10_000, (s) => (s.obs.bufferActive ? '버퍼 켜짐' : null));
killPid(game.pid);
await stage('게임 끔 — 감지는 멈추지만 사용자가 켠 버퍼는 그대로', 40_000, (s) =>
  s.auto.phase === 'waiting' && !s.detector.running ? s.auto.message : null,
);
await new Promise((r) => setTimeout(r, 3000)); // 버퍼 끄기가 늦게 오는지 잠깐 더 본다
const cycle3 = obsEvents().slice(cycle3From);
const cycle3Stops = cycle3.filter((e) => e.ev === 'buffer_stopped').length;
const after3 = await poll();

// ---------- 결과 검증 ----------
const problems = [];
const ls = launches();
if (ls.length !== 2) problems.push(`OBS 실행 ${ls.length}번 (기대 2번: 처음 + 강제 종료 뒤)`);
if (cycle3Stops !== 1 || !after3.obs.bufferActive) problems.push(`사용자가 다시 켠 버퍼를 게임 종료 때 끔 (버퍼 끄기 ${cycle3Stops}번 — 사용자 1번만 기대, 지금 켜짐 ${after3.obs.bufferActive})`);
for (const opt of ['--startreplaybuffer', '--disable-shutdown-check']) if (!ls[0]?.args.split(' ').includes(opt)) problems.push(`OBS 실행 옵션 "${ls[0]?.args}"에 ${opt} 없음`);
if (ls[0] && path.resolve(ls[0].cwd).toLowerCase() !== path.resolve(obsDir).toLowerCase()) problems.push(`OBS 작업 폴더 ${ls[0].cwd}`);
if (!obsEvents().find((e) => e.ev === 'listening' && e.bufferActive)) problems.push('가짜 OBS 가 리플레이 버퍼 켠 채로 시작하지 않음');
{
  // 게임 종료 때 버퍼 끄기: 두 번 꺼야 하고, 첫 번째는 그 전에 요청된 클립 저장이 다 끝난(저장 이벤트) 뒤여야 함
  const ev = obsEvents().slice(0, cycle3From);
  const stops = ev.map((e, i) => (e.ev === 'buffer_stopped' ? i : -1)).filter((i) => i >= 0);
  if (stops.length !== 2) problems.push(`리플레이 버퍼 끄기 ${stops.length}번 (기대 2번)`);
  const before = ev.slice(0, stops[0] ?? 0);
  const saves = before.filter((e) => e.ev === 'save_requested').length;
  const saved = before.filter((e) => e.ev === 'replay_saved_event').length;
  if (stops.length && saves !== saved) problems.push(`버퍼를 클립 저장 전에 끔 (저장 요청 ${saves}, 완료 ${saved})`);
}
const fight = ended.clips.find((c) => c.engagements > 0);
if (!/^쇼이치 TK \d+ K \d+ — 이번 판 클립 [1-9]/.test(noti.title)) problems.push(`알림 제목 "${noti.title}"`);
// 개발판은 PvP 점수·신호까지, 설치본은 "교전 N" 만
if (PACKAGED ? !/교전 [1-9]/.test(noti.body) || noti.body.includes('PvP') : !noti.body.includes('교전 PvP 0.9') || !noti.body.includes('사망'))
  problems.push(`알림 내용 "${noti.body}"`);
if (!ended.toasts.some((t) => t.includes('이번 판 클립'))) problems.push(`앱 안 알림 없음: ${JSON.stringify(ended.toasts)}`);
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
finish(true, `통과${PACKAGED ? ' [설치본]' : ''} — OBS 2번 실행("${ls[0].args}"), 알림 "${noti.title}" / ${noti.body.split('\n')[0]}`);
