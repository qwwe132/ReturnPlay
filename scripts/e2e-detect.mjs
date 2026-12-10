// 교전 감지 E2E: 가짜 OBS + 실제 앱(Electron) + Python 감지기.
//   node scripts/e2e-detect.mjs            (먼저 npm run build)
// 사용자 설정을 건드리지 않도록 임시 데이터 폴더(CLIP_ASSIST_USER_DATA)에서 실행한다.
// 단계마다 제한 시간이 있고, 실패하면 어느 단계에서 멈췄는지와 마지막 상태를 출력한다.
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { appCommand, PACKAGED } from './e2e-app.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// --canvas 1080 (기본): OBS 캔버스 1920x1080, 프레임 그대로
// --canvas 4k: OBS 캔버스 3840x2160 → 앱이 1920x1080 JPEG 로 줄여 요청해야 함 (가짜 OBS 는 크기가 다르면 거부)
const CANVAS = process.argv.includes('--canvas') ? process.argv[process.argv.indexOf('--canvas') + 1] : '1080';
if (!['1080', '4k'].includes(CANVAS)) throw new Error(`--canvas 1080|4k (받은 값: ${CANVAS})`);
const IS_4K = CANVAS === '4k';
const OBS_PORT = 4467;
const CDP_PORT = 9339;
const GLOBAL_TIMEOUT_MS = 240_000;
const POLL_MS = 1000;
const CDP_CALL_TIMEOUT_MS = 5000;

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-e2e-'));
const userData = path.join(work, 'userData');
const framesDir = path.join(work, 'frames');
const clipsDir = path.join(work, 'clips');
fs.mkdirSync(userData, { recursive: true });
fs.mkdirSync(clipsDir, { recursive: true });

const children = [];
const obsEvents = [];
let lastState = null;

function log(msg) {
  console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s] ${msg}`);
}

function killAll() {
  for (const c of children) {
    if (c.exitCode !== null) continue;
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(c.pid), '/T', '/F'], { stdio: 'ignore' });
    else c.kill('SIGKILL');
  }
}

function finish(ok, msg) {
  killAll();
  if (!ok) {
    console.error(`\n✗ 실패: ${msg}`);
    console.error('  가짜 OBS 이벤트:', JSON.stringify(obsEvents.slice(-6)));
    console.error('  마지막 앱 상태:', JSON.stringify(lastState, null, 1)?.slice(0, 2000));
    console.error(`  작업 폴더: ${work}`);
  } else {
    console.log(`\n✓ ${msg}`);
    fs.rmSync(work, { recursive: true, force: true });
  }
  process.exit(ok ? 0 : 1);
}

const t0 = Date.now();
setTimeout(() => finish(false, `전체 제한 시간 ${GLOBAL_TIMEOUT_MS / 1000}초 초과`), GLOBAL_TIMEOUT_MS).unref();
process.on('SIGINT', () => finish(false, '중단됨'));

// ---------- 준비: 합성 프레임 + 리플레이 영상 ----------
const py = path.join(ROOT, 'detector', '.venv', 'Scripts', 'python.exe');
const gen = spawnSync(
  fs.existsSync(py) ? py : 'python',
  [
    '-c',
    `import sys, cv2
sys.path.insert(0, r'${path.join(ROOT, 'detector', 'tests')}'); sys.path.insert(0, r'${path.join(ROOT, 'detector')}')
import test_engine as T
import os; os.makedirs(sys.argv[1], exist_ok=True)
# 20초 평상시 → 5초 교전 → 1초 교전+사망 → 10초 사망(부활 대기) → 평상시 (2fps 기준)
r = int(sys.argv[2])
F = lambda **k: T.frame(res=r, **k)
seq = [F()]*40 + [F(combat=True)]*10 + [F(combat=True, dead=True)]*2 + [F(dead=True)]*20 + [F()]*200
for i, f in enumerate(seq): cv2.imwrite(f"{sys.argv[1]}/{i:04d}.png", cv2.cvtColor(f, cv2.COLOR_RGB2BGR))`,
    framesDir,
    '1080', // 어느 캔버스든 감지는 게임 해상도 1920x1080 으로 받는다
  ],
  { encoding: 'utf8', timeout: 60_000 },
);
if (gen.status !== 0) finish(false, `합성 프레임 생성 실패: ${gen.stderr || gen.error}`);
const replay = path.join(work, 'replay.mkv');
const ffmpeg = require('ffmpeg-static');
execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=30', '-t', '120', '-c:v', 'libx264', '-g', '60', replay], { timeout: 60_000 });

fs.writeFileSync(
  path.join(userData, 'store.json'),
  JSON.stringify({
    settings: {
      recorder: 'obs',
      obsUrl: `ws://127.0.0.1:${OBS_PORT}`,
      autoGame: false, // 게임 감시 없이 바로 연결 (게임 감시는 e2e-auto.mjs)
      obsPassword: '',
      preSeconds: 30,
      postSeconds: 30,
      maxClipSeconds: 120,
      hotkey: 'F9',
      outputDir: clipsDir,
      autoStartBuffer: true,
      keepSourceReplay: false,
      detectEnabled: true,
      detectFps: 2,
      minPvpScore: 0,
      pythonPath: '',
      detectLog: true,
    },
    clips: [],
  }),
);
log(`준비 완료 (캔버스 ${IS_4K ? '3840x2160' : '1920x1080'}, 작업 폴더 ${work})`);

// ---------- 가짜 OBS ----------
const canvasArgs = IS_4K ? ['--width', '3840', '--height', '2160'] : ['--width', '1920', '--height', '1080'];
const obs = spawn(process.execPath, [path.join(ROOT, 'scripts', 'fake-obs.mjs'), '--port', String(OBS_PORT), '--frame', framesDir, '--replay', replay, '--remux', '1', ...canvasArgs]);
children.push(obs);
readline.createInterface({ input: obs.stdout }).on('line', (l) => {
  try {
    obsEvents.push(JSON.parse(l));
  } catch {
    /* ignore */
  }
});
obs.stderr.on('data', (d) => process.stderr.write(`[fake-obs] ${d}`));

// ---------- 앱 ----------
const launch = appCommand(ROOT, CDP_PORT);
const app = spawn(launch.cmd, launch.args, {
  cwd: ROOT,
  env: { ...process.env, CLIP_ASSIST_USER_DATA: userData },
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
  obs: s.obs, detector: s.detector, pending: s.pending,
  clips: s.clips.map(c => ({ file: c.filePath, duration: c.duration, trimmed: c.trimmed, sourceDeleted: c.sourceDeleted, markers: c.markers, engagements: c.engagements }))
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

const has = (ev) => obsEvents.find((e) => e.ev === ev);

await stage('앱 시작 + OBS 연결 + 리플레이 버퍼', 40_000, (s) => s.obs.connected && s.obs.bufferActive && has('buffer_started'));
await stage('감지기 실행 + 프레임 입력', 40_000, (s) =>
  s.detector.running && s.detector.last && has('screenshot')
    ? `${s.detector.frameSize}, 프로필 ${s.detector.profile}, OBS 요청 ${has('screenshot').requested}`
    : null,
);
await stage('교전 감지 (배지 구간 종료 + 점수)', 70_000, (s) => {
  const p = s.pending.find((x) => x.engagements > 0);
  return p ? `저장 대기 중, ${Math.round((p.saveAt - Date.now()) / 1000)}초 후 저장` : null;
});
await stage('SaveReplayBuffer → ReplayBufferSaved', 50_000, () => (has('replay_saved_event') ? has('replay_saved_event').path : null));
const final = await stage('클립 등록 (트림 + 태그 + 원본 삭제)', 30_000, (s) => {
  const c = s.clips.find((x) => x.engagements?.length && x.sourceDeleted);
  return c ? path.basename(c.file) : null;
});
await stage('OBS 리먹스 복사본(.mp4)도 삭제', 30_000, () => {
  const r = has('remux_done');
  return r && !fs.existsSync(r.path) ? path.basename(r.path) : null;
});

// ---------- 결과 검증 ----------
const clip = final.clips.find((x) => x.engagements?.length);
const e = clip.engagements[0];
const m = clip.markers.find((x) => x.kind === 'engagement');
const problems = [];
if (e.score !== 0.9) problems.push(`PvP 점수 ${e.score} (기대 0.9: 사망)`);
if (!e.signals.includes('death')) problems.push(`신호 ${e.signals} 에 death 없음`);
const fightSec = (e.end - e.start) / 1000;
if (Math.abs(fightSec - 6) > 1.5) problems.push(`교전 길이 ${fightSec}s (기대 약 6s)`);
const expect = 30 + fightSec + 30;
if (clip.duration < expect - 2 || clip.duration > expect + 4) problems.push(`클립 길이 ${clip.duration}s (기대 약 ${expect}s)`);
if (!m || Math.abs(m.offset - (clip.duration - 30 - fightSec)) > 1.5) problems.push(`교전 마커 위치 ${m?.offset}s`);
if (!clip.trimmed) problems.push('트림 안 됨');
if (fs.existsSync(has('replay_saved_event').path)) problems.push('원본 리플레이가 남아 있음');

// 캡처 크기 / 프로필
const wantReq = '1920x1080';
if (has('screenshot').requested !== wantReq) problems.push(`OBS 캡처 요청 ${has('screenshot').requested} (기대 ${wantReq})`);
if (!final.detector.profile?.startsWith(wantReq) || final.detector.profile.includes('추정')) problems.push(`프로필 ${final.detector.profile} (기대: ${wantReq} 실측)`);

// 감지 기록
const logDir = final.detector.logDir;
let logInfo = '';
if (!logDir || !fs.existsSync(path.join(logDir, 'frames.csv'))) problems.push(`감지 기록 없음 (${logDir})`);
else {
  const rows = fs.readFileSync(path.join(logDir, 'frames.csv'), 'utf8').trim().split('\n');
  const header = rows[0].split(',');
  const data = rows.slice(1).map((r) => Object.fromEntries(r.split(',').map((v, i) => [header[i], v])));
  const combatRows = data.filter((r) => r.combat === 'True').length;
  const badges = fs.readdirSync(path.join(logDir, 'badge')).length;
  const thumbs = fs.readdirSync(path.join(logDir, 'thumb')).length;
  if (data.length < 60 || badges !== data.length || thumbs !== data.length) problems.push(`기록 ${data.length}행, 배지 ${badges}, 축소본 ${thumbs}`);
  if (combatRows < 8) problems.push(`기록상 교전 프레임 ${combatRows}개 (기대 12 전후)`);
  logInfo = `, 기록 ${data.length}프레임(교전 ${combatRows})`;
}
if (problems.length) finish(false, problems.join('; '));
finish(true, `통과${PACKAGED ? ' [설치본]' : ''} (${CANVAS}) — PvP ${e.score} [${e.signals}], 교전 ${fightSec}s, 클립 ${clip.duration.toFixed(1)}s, 마커 ${m.offset.toFixed(1)}s${logInfo}`);
