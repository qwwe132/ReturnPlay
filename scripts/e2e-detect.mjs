// 교전 감지 E2E: 가짜 녹화 프로그램(scripts/fake-recorder.mjs) + 실제 앱(Electron) + Python 감지기.
//   node scripts/e2e-detect.mjs            (먼저 npm run build)
//   node scripts/e2e-detect.mjs --two-fights   끊긴 싸움이 클립 하나로 합쳐지는지
// 사용자 설정을 건드리지 않도록 임시 데이터 폴더(CLIP_ASSIST_USER_DATA)에서 실행한다.
// 단계마다 제한 시간이 있고, 실패하면 어느 단계에서 멈췄는지와 마지막 상태를 출력한다.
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
// --canvas 1080 (기본): 녹화 캔버스 1920x1080, 프레임 그대로
// --canvas 4k: 녹화 캔버스 3840x2160 → 앱이 1920x1080 으로 줄여 요청해야 함 (가짜 녹화 프로그램은 크기가 다르면 거부)
const CANVAS = process.argv.includes('--canvas') ? process.argv[process.argv.indexOf('--canvas') + 1] : '1080';
if (!['1080', '4k'].includes(CANVAS)) throw new Error(`--canvas 1080|4k (받은 값: ${CANVAS})`);
const IS_4K = CANVAS === '4k';
// --two-fights: 한 싸움이 10초 틈으로 끊긴 경우 — 교전 두 개가 클립 하나로 합쳐지는지 (앞·뒤 여유 15초, 기본값과 같음)
// 두 번째 교전은 앞 클립의 끝(교전 끝 + 15초)이 지난 뒤에야 알려지므로, 앱이 저장을 기다려 주지 않으면 클립이 두 개 생긴다
const TWO_FIGHTS = process.argv.includes('--two-fights');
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
let rec = null;
let lastState = null;

function log(msg) {
  console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s] ${msg}`);
}

function killAll() {
  // 앱이 띄운 가짜 녹화 프로그램은 실행 기록의 PID 로 (보통은 앱과 함께 끝남)
  for (const l of rec?.launches() ?? []) spawnSync('taskkill', ['/PID', String(l.pid), '/T', '/F'], { stdio: 'ignore' });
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
    console.error('  가짜 녹화 프로그램 기록:', JSON.stringify(rec?.events().slice(-6)));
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
# --two-fights: 20초 평상시 → 5초 교전 → 10초 틈 → 5초 교전 → 평상시
if sys.argv[3] == '2': seq = [F()]*40 + [F(combat=True)]*10 + [F()]*20 + [F(combat=True)]*10 + [F()]*200
for i, f in enumerate(seq): cv2.imwrite(f"{sys.argv[1]}/{i:04d}.png", cv2.cvtColor(f, cv2.COLOR_RGB2BGR))`,
    framesDir,
    '1080', // 어느 캔버스든 감지는 게임 해상도 1920x1080 으로 받는다
    TWO_FIGHTS ? '2' : '1',
  ],
  { encoding: 'utf8', timeout: 60_000 },
);
if (gen.status !== 0) finish(false, `합성 프레임 생성 실패: ${gen.stderr || gen.error}`);
const replay = path.join(work, 'replay.mp4');
const ffmpeg = require('ffmpeg-static');
execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=30', '-t', '120', '-c:v', 'libx264', '-g', '60', replay], { timeout: 60_000 });

fs.writeFileSync(
  path.join(userData, 'store.json'),
  JSON.stringify({
    settings: {
      autoGame: false, // 게임 감시 없이 바로 녹화 프로그램 시작 (게임 감시는 e2e-auto.mjs)
      preSeconds: TWO_FIGHTS ? 15 : 30,
      postSeconds: TWO_FIGHTS ? 15 : 30,
      // 증거(킬·사망) 없는 교전도 저장하게 — 예전 버전 설정을 한 번 끄는 처리(uncertainOffDone)는 이미 지난 것으로
      ...(TWO_FIGHTS ? { saveUncertain: true, uncertainOffDone: true } : {}),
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

// ---------- 가짜 녹화 프로그램 ----------
rec = fakeRecorder(ROOT, path.join(work, 'recorder'), { frame: framesDir, replay, width: IS_4K ? 3840 : 1920, height: IS_4K ? 2160 : 1080 });

// ---------- 앱 ----------
const launch = appCommand(ROOT, CDP_PORT);
const app = spawn(launch.cmd, launch.args, {
  cwd: ROOT,
  env: { ...process.env, CLIP_ASSIST_USER_DATA: userData, CLIP_ASSIST_RECORDER_EXE: rec.exe },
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
  recorder: s.recorder, detector: s.detector, pending: s.pending,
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

const has = (ev) => rec.events().find((e) => e.ev === ev);

await stage('앱 시작 + 녹화 프로그램 + 리플레이 버퍼', 40_000, (s) => s.recorder.connected && s.recorder.bufferActive && has('buffer_started'));
await stage('감지기 실행 + 프레임 입력', 40_000, (s) =>
  s.detector.running && s.detector.last && has('screenshot')
    ? `${s.detector.frameSize}, 프로필 ${s.detector.profile}, 화면 요청 ${has('screenshot').requested}`
    : null,
);
await stage('교전 감지 (배지 구간 종료 + 점수)', 70_000, (s) => {
  const p = s.pending.find((x) => x.engagements > 0);
  return p ? `저장 대기 중, ${Math.round((p.saveAt - Date.now()) / 1000)}초 후 저장` : null;
});
await stage('리플레이 저장 요청 → 저장 완료', 50_000, () => (has('replay_saved_event') ? has('replay_saved_event').path : null));
const final = await stage('클립 등록 (트림 + 태그 + 원본 삭제)', 30_000, (s) => {
  const c = s.clips.find((x) => x.engagements?.length && x.sourceDeleted);
  return c ? path.basename(c.file) : null;
});

if (TWO_FIGHTS) {
  // 따로 저장되는 두 번째 클립이 뒤늦게 생기지 않는지 조금 더 지켜본다 (예전 동작이면 첫 클립 15초쯤 뒤에 생김)
  await new Promise((r) => setTimeout(r, 25_000));
  const s = await poll();
  const fights = (s.clips ?? []).filter((x) => x.engagements?.length);
  const saves = rec.events().filter((x) => x.ev === 'replay_saved_event').length;
  const problems = [];
  if (fights.length !== 1) problems.push(`교전 클립 ${fights.length}개 (기대 1개)`);
  if (s.pending?.length) problems.push(`아직 대기 중인 클립 ${s.pending.length}개`);
  if (saves !== 1) problems.push(`리플레이 저장 ${saves}번 (기대 1번)`);
  const c = fights[0];
  const es = [...(c?.engagements ?? [])].sort((a, b) => a.start - b.start);
  if (es.length !== 2) problems.push(`클립 안 교전 ${es.length}개 (기대 2개)`);
  else {
    const gap = (es[1].start - es[0].end) / 1000;
    if (gap < 6 || gap > 13) problems.push(`교전 사이 틈 ${gap}s (기대 약 10s)`);
    // 앞 15 + 첫 교전 시작~둘째 교전 끝 + 뒤 15 (시작은 키프레임으로 최대 2초 당겨짐)
    const expect = 15 + (es[1].end - es[0].start) / 1000 + 15;
    if (c.duration < expect - 2 || c.duration > expect + 4) problems.push(`클립 길이 ${c.duration}s (기대 약 ${expect}s — 기다린 만큼 뒤가 늘어지면 안 됨)`);
    if (c.markers.filter((x) => x.kind === 'engagement').length !== 2) problems.push('교전 마커가 2개가 아님');
    if (problems.length) finish(false, problems.join('; '));
    finish(true, `통과${PACKAGED ? ' [설치본]' : ''} (끊긴 싸움) — 교전 2개(틈 ${gap.toFixed(1)}s)가 클립 1개, 길이 ${c.duration.toFixed(1)}s (기대 약 ${expect.toFixed(1)}s), 저장 1번`);
  }
  finish(false, problems.join('; '));
}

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
if (has('screenshot').requested !== wantReq) problems.push(`화면 요청 ${has('screenshot').requested} (기대 ${wantReq})`);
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
