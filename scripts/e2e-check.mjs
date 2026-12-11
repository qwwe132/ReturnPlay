// 녹화 점검 E2E (설정 → 녹화 "녹화 점검"): 가짜 녹화 프로그램(scripts/fake-recorder.mjs) + 실제 앱. 게임은 띄우지 않는다.
//   node scripts/e2e-check.mjs            (먼저 npm run build)
// 1) 게임이 꺼져 있으면: 녹화 프로그램을 띄워 모니터 캡처로 바꿔 5초 녹화 → 화면 판정 "✓ 화면이 녹화됩니다 (모니터 화면)", 5초 영상 파일
//    → 끝나면 캡처 설정을 되돌리고 녹화 프로그램을 끈다 (점검 전 상태). 원본 리플레이는 지운다
// 2) 까만 화면이면 "✗ 까만 화면만 녹화됩니다"
// 3) 트레이 상태: 대기 → 점검 중 녹화 중 → 다시 대기
// 사용자 설정은 건드리지 않는다 (임시 CLIP_ASSIST_USER_DATA). CDP 포트는 다른 e2e 와 겹치지 않게 따로 쓴다.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { appCommand, fakeRecorder, PACKAGED } from './e2e-app.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CDP_PORT = 9348;
const GLOBAL_TIMEOUT_MS = 180_000;
const CDP_CALL_TIMEOUT_MS = 5000;
const POLL_MS = 400;

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-check-'));
const userData = path.join(work, 'userData');
const clipsDir = path.join(work, 'clips');
const framesDir = path.join(work, 'frames');
const erLogDir = path.join(work, 'erlog');
for (const d of [userData, clipsDir, framesDir, erLogDir]) fs.mkdirSync(d, { recursive: true });
const children = [];
const t0 = Date.now();
let last = null;
let rec = null;
const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s] ${m}`);
const killPid = (pid) => spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });

function finish(ok, msg) {
  for (const l of rec?.launches() ?? []) killPid(l.pid);
  for (const c of children) if (c.exitCode === null) killPid(c.pid);
  if (ok) {
    console.log(`\n✓ ${msg}`);
    try {
      fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (e) {
      console.log(`  (임시 폴더 정리 실패, 남겨 둠: ${work} — ${e.code})`);
    }
  } else {
    console.error(`\n✗ 실패: ${msg}`);
    console.error('  가짜 녹화 프로그램 기록:', JSON.stringify(rec?.events().slice(-10)));
    console.error('  마지막 상태:', JSON.stringify(last, null, 1)?.slice(0, 2500));
    console.error(`  작업 폴더: ${work}`);
  }
  process.exit(ok ? 0 : 1);
}
setTimeout(() => finish(false, `전체 제한 시간 ${GLOBAL_TIMEOUT_MS / 1000}초 초과`), GLOBAL_TIMEOUT_MS).unref();
process.on('SIGINT', () => finish(false, '중단됨'));
process.on('unhandledRejection', (e) => finish(false, String(e?.message ?? e)));

// ---------- 화면(밝은 / 까만)과 리플레이 영상 ----------
const ffmpeg = require('ffmpeg-static');
const frame = path.join(framesDir, 'frame.png');
const bright = path.join(work, 'bright.png');
const black = path.join(work, 'black.png');
const ff = (...a) => execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...a], { timeout: 60_000 });
ff('-f', 'lavfi', '-i', 'testsrc=size=640x360', '-frames:v', '1', bright);
ff('-f', 'lavfi', '-i', 'color=black:size=640x360', '-frames:v', '1', black);
fs.copyFileSync(bright, frame);
const replay = path.join(work, 'replay.mp4');
ff('-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=30', '-t', '20', '-c:v', 'libx264', '-g', '30', replay);
rec = fakeRecorder(ROOT, path.join(work, 'recorder'), { frame: framesDir, replay });

fs.writeFileSync(
  path.join(userData, 'store.json'),
  JSON.stringify({ settings: { outputDir: clipsDir, autoGame: true, gameProcess: 'NoSuchGame-e2e.exe', telemetry: 'off', checkUpdates: false, captureMode: 'auto' }, clips: [], games: [] }),
);

// ---------- 앱 ----------
const launch = appCommand(ROOT, CDP_PORT);
const app = spawn(launch.cmd, launch.args, {
  cwd: ROOT,
  env: { ...process.env, CLIP_ASSIST_USER_DATA: userData, CLIP_ASSIST_ER_LOG_DIR: erLogDir, CLIP_ASSIST_RECORDER_EXE: rec.exe },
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
    if (res.result?.exceptionDetails) throw new Error(res.result.exceptionDetails.exception?.description ?? '페이지 오류');
    return res.result?.result?.value;
  } finally {
    ws.close();
  }
}
function withTimeout(p, what) {
  return Promise.race([p, new Promise((_, j) => setTimeout(() => j(new Error(`${what} 응답 없음 (${CDP_CALL_TIMEOUT_MS}ms)`)), CDP_CALL_TIMEOUT_MS))]);
}

const trayFile = path.join(userData, 'last-tray.json');
const tray = () => (fs.existsSync(trayFile) ? JSON.parse(fs.readFileSync(trayFile, 'utf8')) : null);
const trayLevels = [];
setInterval(() => {
  const t = tray();
  if (t && trayLevels[trayLevels.length - 1] !== t.level) trayLevels.push(t.level);
}, 200).unref();

const STATE_EXPR = `window.api.getState().then(s => ({
  recorder: { connected: s.recorder.connected, bufferActive: s.recorder.bufferActive },
  msg: document.getElementById('recCheckMsg')?.textContent,
  verdict: document.getElementById('recCheckVerdict')?.innerText,
  boxShown: !document.getElementById('recCheckBox').hidden,
  video: document.getElementById('recCheckVideo')?.getAttribute('src'),
  btnDisabled: document.getElementById('btnRecCheck').disabled,
}))`;

async function stage(name, timeoutMs, check) {
  const start = Date.now();
  for (;;) {
    try {
      last = await cdpEval(STATE_EXPR);
    } catch (e) {
      last = { pollError: String(e.message ?? e) };
    }
    const r = last && !last.pollError ? check(last) : null;
    if (r) {
      log(`✓ ${name}${typeof r === 'string' ? ` — ${r}` : ''}`);
      return last;
    }
    if (Date.now() - start > timeoutMs) finish(false, `'${name}' 단계가 ${timeoutMs / 1000}초 안에 끝나지 않음`);
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

const problems = [];
const expect = (ok, what) => {
  if (!ok) problems.push(what);
};
const ev = () => rec.events();

await stage('앱 시작 — 녹화 프로그램 꺼짐', 40_000, (s) => (!s.recorder.connected && rec.launches().length === 0 ? '대기' : null));
await stage('트레이 대기', 5000, () => (tray()?.level === 'idle' ? tray().text : null));

// 0) 소리 크기: 녹화 프로그램이 꺼져 있을 때 저장 → 다음 실행의 configure 에 실림
await cdpEval(`window.api.updateSettings({ micVolume: 250 }).then(() => true)`);
expect(!ev().some((e) => e.ev === 'volumes'), '꺼져 있는데 volumes 명령을 보냄');

// 1) 게임 꺼진 채 점검 → 모니터 캡처로 5초
await cdpEval(`(document.getElementById('btnSettings').click(), document.getElementById('btnRecCheck').click(), true)`);
const volText = await cdpEval(`document.getElementById('setMicVolText').textContent + '/' + document.getElementById('setMicVol').value`);
expect(volText === '250%/250', `마이크 크기 슬라이더 표시 "${volText}"`);
await stage('점검 중 — 녹화 프로그램 실행 + 버퍼', 20_000, (s) => (s.recorder.bufferActive && /녹화 중/.test(s.msg ?? '') ? s.msg : null));
const r1 = await stage('점검 결과 (밝은 화면)', 30_000, (s) => (s.boxShown && !s.btnDisabled ? s.verdict.split('\n')[0] : null));
expect(/✓ 화면이 녹화됩니다 \(모니터 화면\)/.test(r1.verdict), `판정 "${r1.verdict}"`);
expect(r1.verdict.includes('게임이 꺼져 있어 모니터 화면으로 대신 확인했습니다'), `모니터 안내 없음 "${r1.verdict}"`);
const video1 = r1.video ? decodeURIComponent(new URL(r1.video).pathname.slice(1)) : '';
expect(video1 && fs.existsSync(video1), `점검 영상 파일 없음 (${r1.video})`);
const configs = ev().filter((e) => e.ev === 'configure').map((e) => e.capture);
const cfgVols = ev().filter((e) => e.ev === 'configure').map((e) => JSON.stringify(e.volumes));
expect(cfgVols.length && cfgVols.every((v) => v === '[100,100,250]'), `configure 소리 크기 ${cfgVols.join(' ')}`);
expect(configs.includes('monitor'), `모니터 캡처로 바꾸지 않음 ${JSON.stringify(configs)}`);
await stage('점검 뒤 — 녹화 프로그램 꺼짐 (점검 전 상태)', 15_000, (s) => (!s.recorder.connected && ev().some((e) => e.ev === 'quit') ? '꺼짐' : null));
const raws = ev().filter((e) => e.ev === 'replay_saved_event').map((e) => e.path);
expect(raws.length === 1, `리플레이 저장 ${raws.length}번`);
await new Promise((r) => setTimeout(r, 1500));
expect(raws.every((p) => !fs.existsSync(p)), '점검용 원본 리플레이가 남아 있음');
expect(trayLevels.includes('rec') && tray()?.level === 'idle', `트레이 상태 변화 ${JSON.stringify(trayLevels)}`);

// 2) 까만 화면
fs.copyFileSync(black, frame);
await cdpEval(`(document.getElementById('btnRecCheck').click(), true)`);
await stage('두 번째 점검 시작', 20_000, (s) => (s.btnDisabled && s.recorder.bufferActive ? s.msg : null));
// 녹화(버퍼) 중에 소리 크기를 바꾸면 버퍼를 멈추지 않고 바로 반영
await cdpEval(`window.api.updateSettings({ gameVolume: 50 }).then(() => true)`);
await stage('녹화 중 소리 크기 반영', 5000, () => (ev().some((e) => e.ev === 'volumes') ? 'volumes' : null));
const liveVol = ev().find((e) => e.ev === 'volumes');
expect(liveVol.game === 50 && liveVol.other === 100 && liveVol.mic === 250 && liveVol.buffer_active === true, `volumes 명령 ${JSON.stringify(liveVol)}`);
const r2 = await stage('점검 결과 (까만 화면)', 30_000, (s) => (s.boxShown && !s.btnDisabled ? s.verdict.split('\n')[0] : null));
expect(/✗ 까만 화면만 녹화됩니다/.test(r2.verdict), `까만 화면 판정 "${r2.verdict}"`);
const video2 = r2.video ? decodeURIComponent(new URL(r2.video).pathname.slice(1)) : '';
expect(video2 && fs.existsSync(video2) && !fs.existsSync(video1), '지난 점검 영상을 지우지 않았거나 새 영상이 없음');
// 점검이 끝나면 캡처 설정을 되돌린다 (다음 실행의 configure 는 설정값 auto)
await stage('두 번째 점검 뒤 녹화 프로그램 꺼짐', 15_000, (s) => (!s.recorder.connected ? '꺼짐' : null));

if (problems.length) finish(false, problems.join('; '));
finish(true, `통과${PACKAGED ? ' [설치본]' : ''} — 밝은 화면 "${r1.verdict.split('\n')[0]}", 까만 화면 "${r2.verdict.split('\n')[0]}", 트레이 ${trayLevels.join('→')}, 소리 크기 configure [100,100,250] · 녹화 중 volumes 게임 50%`);
