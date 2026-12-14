// 배지 보정 E2E: 합성 녹화본 → 앱 보정 창에서 재생 + M 표시 → 분석(2fps 스캔) → 저장 → 감지기가 보정 기준 사용.
//   node scripts/e2e-calib.mjs            (먼저 npm run build)
// 임시 데이터 폴더(CLIP_ASSIST_USER_DATA)에서 실행하고, 단계마다 제한 시간이 있다.
// 녹화 프로그램은 띄우지 않는다 (없는 경로) — 보정은 녹화 없이 동작해야 한다.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { appCommand, PACKAGED } from './e2e-app.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CDP_PORT = 9341;
const GLOBAL_TIMEOUT_MS = 240_000;
const CDP_CALL_TIMEOUT_MS = 8000;
const POLL_MS = 500;
const MARKS = [31.0, 59.5]; // detector/tests/test_calib.py 의 FIGHTS 와 맞춤 (세 번째 교전은 표시 안 함)

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-calib-'));
const userData = path.join(work, 'userData');
fs.mkdirSync(userData, { recursive: true });
const video = path.join(work, 'rec.mp4');
const children = [];
const t0 = Date.now();
let last = null;

const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s] ${m}`);

function finish(ok, msg) {
  for (const c of children) {
    if (c.exitCode === null) spawnSync('taskkill', ['/PID', String(c.pid), '/T', '/F'], { stdio: 'ignore' });
  }
  if (ok) {
    console.log(`\n✓ ${msg}`);
    try {
      fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (e) {
      console.log(`  (임시 폴더 정리 실패, 남겨 둠: ${work} — ${e.code})`);
    }
  } else {
    console.error(`\n✗ 실패: ${msg}`);
    console.error('  마지막 화면 상태:', JSON.stringify(last, null, 1)?.slice(0, 2500));
    console.error(`  작업 폴더: ${work}`);
  }
  process.exit(ok ? 0 : 1);
}
setTimeout(() => finish(false, `전체 제한 시간 ${GLOBAL_TIMEOUT_MS / 1000}초 초과`), GLOBAL_TIMEOUT_MS).unref();

// ---------- 합성 녹화본 (커스텀 배지: 링 색 그대로, 교전 때만 칼 X) ----------
const py = path.join(ROOT, 'detector', '.venv', 'Scripts', 'python.exe');
const gen = spawnSync(
  fs.existsSync(py) ? py : 'python',
  ['-c', `import sys; sys.path.insert(0, r'${path.join(ROOT, 'detector', 'tests')}'); sys.path.insert(0, r'${path.join(ROOT, 'detector')}')
import test_calib as T
from pathlib import Path
T.make_video(Path(sys.argv[1]))`, video],
  { encoding: 'utf8', timeout: 120_000 },
);
if (gen.status !== 0) finish(false, `합성 녹화본 생성 실패: ${gen.stderr || gen.error}`);
fs.writeFileSync(
  path.join(userData, 'store.json'),
  JSON.stringify({ settings: { detectEnabled: true, autoStartBuffer: false, autoGame: false }, clips: [] }),
);
log(`합성 녹화본 준비 (${(fs.statSync(video).size / 1e6).toFixed(1)}MB)`);

// ---------- 앱 ----------
const launch = appCommand(ROOT, CDP_PORT);
const app = spawn(launch.cmd, launch.args, {
  cwd: ROOT,
  // 녹화 프로그램은 없는 경로 → 실행 실패 (보정은 녹화 없이 동작해야 하고, 진짜 녹화 프로그램을 띄우면 안 됨)
  env: { ...process.env, CLIP_ASSIST_USER_DATA: userData, CLIP_ASSIST_TEST_VIDEO: video, CLIP_ASSIST_RECORDER_EXE: path.join(work, 'no-recorder.exe') },
});
children.push(app);
app.on('exit', (code) => finish(false, `앱이 종료됨 (code ${code})`));

function withTimeout(p, what, ms = CDP_CALL_TIMEOUT_MS) {
  return Promise.race([p, new Promise((_, j) => setTimeout(() => j(new Error(`${what} 응답 없음 (${ms}ms)`)), ms))]);
}

async function cdp(expression) {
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
    if (res.result?.exceptionDetails) throw new Error(res.result.exceptionDetails.exception?.description ?? 'JS 예외');
    return res.result?.result?.value;
  } finally {
    ws.close();
  }
}

const SNAP = `(() => {
  const v = document.getElementById('calibVideo');
  const q = (s) => [...document.querySelectorAll(s)];
  return {
    open: !document.getElementById('calibModal').hidden,
    name: document.getElementById('calibName').textContent,
    current: document.getElementById('calibCurrent').textContent,
    video: { ready: v.readyState, duration: v.duration, t: v.currentTime, error: v.error && v.error.code },
    chips: q('#calibMarks .mchip').map(c => ({ text: c.firstChild.textContent, cls: c.className })),
    verdict: document.querySelector('#calibResult .verdict:not(.warn)')?.textContent ?? document.querySelector('#calibResult .verdict')?.textContent ?? null,
    verdictCls: document.querySelector('#calibResult .verdict')?.className ?? null,
    progress: document.querySelector('#calibResult .progress') ? document.querySelector('#calibResult .hint')?.textContent : null,
    cards: q('#calibResult .rcard').map(c => c.className + ' | ' + c.textContent.slice(0, 80)),
    apply: !document.getElementById('calibApply').disabled,
    analyze: document.getElementById('calibAnalyze').textContent,
  };
})()`;

async function stage(name, ms, check) {
  const start = Date.now();
  for (;;) {
    try {
      last = await cdp(SNAP);
    } catch (e) {
      last = { error: String(e.message ?? e) };
    }
    const r = last && !last.error ? check(last) : null;
    if (r) {
      log(`✓ ${name}${typeof r === 'string' ? ` — ${r}` : ''}`);
      return last;
    }
    if (Date.now() - start > ms) finish(false, `'${name}' 단계가 ${ms / 1000}초 안에 끝나지 않음`);
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

await stage('앱 시작', 40_000, () => true);
await cdp(`document.getElementById('btnCalib').click(); document.getElementById('calibOpen').click(); true`);
await stage('보정 창 + 녹화본 재생 준비', 30_000, (s) =>
  s.open && s.video.ready >= 1 && s.video.duration > 80 ? `${s.name}, ${s.video.duration.toFixed(1)}초` : s.video.error ? finish(false, `영상 오류 ${s.video.error}`) : null,
);
if (!last.current.includes('기본')) finish(false, `처음 상태가 기본이 아님: ${last.current}`);

// 재생 위치를 옮기고 M 키 (보정 창 안에서만 동작해야 함)
for (const m of MARKS) {
  await cdp(`new Promise(r => { const v = document.getElementById('calibVideo'); v.addEventListener('seeked', () => r(true), { once: true }); v.currentTime = ${m}; })`);
  await cdp(`document.getElementById('calibVideo').dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyM', key: 'm', bubbles: true })); true`);
}
// 같은 키가 입력란에서는 무시되는지 (설정 입력란)
await cdp(`document.getElementById('setHotkey').dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyM', key: 'm', bubbles: true })); true`);
await stage('M 표시 2개', 10_000, (s) => (s.chips.length === 2 ? s.chips.map((c) => c.text).join(', ') : null));

await cdp(`document.getElementById('calibAnalyze').click(); true`);
let sawProgress = false;
await stage('녹화본 스캔(2fps) + 분석', 150_000, (s) => {
  if (s.progress) sawProgress = true;
  return s.verdict ? `${s.verdict}` : null;
});
const r = last;
const problems = [];
if (!r.verdictCls?.includes('ok')) problems.push(`판정 ${r.verdictCls}: ${r.verdict}`);
if (!r.chips.every((c) => c.cls.includes('ok'))) problems.push(`표시 칩 ${JSON.stringify(r.chips)}`);
const unmarked = r.cards.filter((c) => !c.includes(' ok') && !c.includes('miss'));
if (unmarked.length !== 1 || !unmarked[0].includes('1:15')) problems.push(`표시 안 한 구간 ${JSON.stringify(unmarked)}`);
if (!r.apply) problems.push('저장 버튼이 비활성');
if (problems.length) finish(false, problems.join('; '));
log(`  진행 표시 ${sawProgress ? '확인' : '못 봄(스캔이 빨라서일 수 있음)'} · 카드 ${r.cards.length}개`);

await cdp(`document.getElementById('calibApply').click(); true`);
await stage('보정 저장', 60_000, (s) => (s.current.includes('보정됨') ? s.current : null));
const calibFile = path.join(userData, 'detector', 'badge_calib.json');
if (!fs.existsSync(calibFile)) finish(false, `보정 파일 없음 ${calibFile}`);
const saved = JSON.parse(fs.readFileSync(calibFile, 'utf8'));
const marksFile = JSON.parse(fs.readFileSync(path.join(userData, 'calib', 'marks.json'), 'utf8'));
if (JSON.stringify(marksFile[video]?.marks) !== JSON.stringify(MARKS)) finish(false, `저장된 표시 ${JSON.stringify(marksFile)}`);

// 감지기가 보정 기준을 읽는지: Python 감지기에 직접 config 를 보내 badgeMode 확인
const det = spawnSync(
  fs.existsSync(py) ? py : 'python',
  [path.join(ROOT, 'detector', 'main.py')],
  {
    input:
      JSON.stringify({
        type: 'config', width: 1920, height: 1080, dataDir: path.join(userData, 'detector'), collect: false,
        rois: { badge: [510, 1046, 549, 1080], face: [518, 938, 645, 1050], k_value: [1838, 20, 1866, 38], a_value: [1885, 20, 1912, 38], tk_value: [1793, 20, 1815, 38], team_ring1: [1575, 874, 1635, 919], team_ring2: [1575, 977, 1635, 1022], team_bar1: [1584, 921, 1628, 933], team_bar2: [1584, 1024, 1628, 1036] },
        reference: null,
      }) + '\n',
    encoding: 'utf8',
    timeout: 30_000,
  },
);
const configured = det.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((m) => m.type === 'configured');
if (configured?.badgeMode !== 'calibrated') finish(false, `감지기 badgeMode ${configured?.badgeMode} (${det.stderr})`);

await cdp(`window.__autoConfirm = () => true; document.getElementById('calibReset').click(); true`);
await stage('기본으로 되돌리기', 10_000, (s) => (s.current.includes('기본') ? s.current : null));
if (fs.existsSync(calibFile)) finish(false, '되돌린 뒤에도 보정 파일이 남아 있음');

finish(true, `통과${PACKAGED ? ' [설치본]' : ''} — 문턱 ${saved.threshold.toFixed(2)}, 표시 ${saved.meta.matched}/${saved.meta.marks} 일치, 감지기 badgeMode=calibrated, 되돌리기 확인`);
