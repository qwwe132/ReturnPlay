// 판 통째 삭제 E2E: 미리 채운 판·클립 기록 + 가짜 영상 파일로 앱을 켜고, 화면에서 판을 골라 지운다.
//   node scripts/e2e-delete.mjs            (먼저 npm run build)
// 1) "판 고르기"로 두 판을 골라 삭제 → 확인창 문구(판 수·클립 수·크기·★ 남김), ★ 보관 클립과 그 판은 남고 나머지 판은 기록까지 사라짐
// 2) 앱 기록(sourcePath)으로 이어진 원본 리플레이만 같이 지우고, 같은 폴더의 사용자 녹화 영상은 그대로 둔다
// 3) 일자별 화면에서 하루 통째로 삭제 (기록 없이 클립 시간으로 묶은 구간 포함)
// 4) 판 카드 우클릭 → "이 판 삭제"
// 녹화 프로그램·게임은 띄우지 않는다 (게임 감시 대상이 없는 이름). 사용자 설정은 건드리지 않는다 (임시 CLIP_ASSIST_USER_DATA).
// CDP 포트는 다른 e2e(9341)와 겹치지 않게 따로 쓴다.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { appCommand, PACKAGED } from './e2e-app.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CDP_PORT = 9347;
const GLOBAL_TIMEOUT_MS = 120_000;
const CDP_CALL_TIMEOUT_MS = 5000;
const POLL_MS = 400;

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-delete-'));
const userData = path.join(work, 'userData');
const clipsDir = path.join(work, 'clips');
const rawDir = path.join(clipsDir, '.replay-buffer');
const erLogDir = path.join(work, 'erlog');
for (const d of [userData, clipsDir, rawDir, erLogDir, path.join(userData, 'portraits')]) fs.mkdirSync(d, { recursive: true });
const children = [];
const t0 = Date.now();
let last = null;
const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s] ${m}`);

function finish(ok, msg) {
  for (const c of children) if (c.exitCode === null) spawnSync('taskkill', ['/PID', String(c.pid), '/T', '/F'], { stdio: 'ignore' });
  if (ok) {
    console.log(`\n✓ ${msg}`);
    try {
      fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (e) {
      console.log(`  (임시 폴더 정리 실패, 남겨 둠: ${work} — ${e.code})`);
    }
  } else {
    console.error(`\n✗ 실패: ${msg}`);
    console.error('  마지막 상태:', JSON.stringify(last, null, 1)?.slice(0, 2500));
    console.error(`  작업 폴더: ${work}`);
  }
  process.exit(ok ? 0 : 1);
}
setTimeout(() => finish(false, `전체 제한 시간 ${GLOBAL_TIMEOUT_MS / 1000}초 초과`), GLOBAL_TIMEOUT_MS).unref();
process.on('SIGINT', () => finish(false, '중단됨'));
process.on('unhandledRejection', (e) => finish(false, String(e?.message ?? e)));

// ---------- 판·클립 기록 + 가짜 파일 ----------
const MB = 1024 * 1024;
const file = (name, mb = 1, dir = clipsDir) => {
  const p = path.join(dir, name);
  fs.writeFileSync(p, Buffer.alloc(mb * MB, 1));
  return p;
};
const today = new Date();
today.setHours(0, 0, 0, 0);
const T = today.getTime();
const H = 3600_000;
const OLD = T - 2 * 86_400_000; // 이틀 전 (일자별 화면에서 하루 통째로 지울 날)

const game = (id, startAt, mins) => ({ id, process: 'EternalReturn.exe', startAt, endAt: startAt + mins * 60_000, endReason: 'result', character: 18 });
const fight = (at) => [{ start: at + 5000, end: at + 15000, badgeEnd: at + 15000, score: 0.9, signals: ['kill_delta'], kDelta: 1, aDelta: 0, tkDelta: 1, died: false, teammateDeaths: 0, teamCombatRatio: 0, countersAvailable: true }];
let n = 0;
const clip = (filePath, startAt, extra = {}) => ({
  id: `c${++n}`,
  filePath,
  sourcePath: filePath,
  startAt,
  endAt: startAt + 30_000,
  duration: 30,
  markers: [],
  trimmed: true,
  sourceDeleted: true,
  engagements: fight(startAt),
  ...extra,
});

const g1 = game('g1', T + 10 * H, 20); // ★ 클립이 있는 판 → 판은 남음
const g2 = game('g2', T + 11 * H, 20); // 통째로 사라질 판 (초상화도)
const g3 = game('g3', T + 12 * H, 20); // 우클릭으로 지울 판
const g5 = game('g5', OLD + 10 * H, 20); // 이틀 전 판
g2.portrait = file('g2.jpg', 1, path.join(userData, 'portraits'));

// g1: 잘라 낸 클립 + 아직 남아 있는 원본 리플레이(앱 기록으로 이어짐), ★ 보관 클립
const src1 = file('Replay_2026-12-10_10-01-00.mp4', 3, rawDir);
const c1 = clip(file('fight_1.mp4', 2), g1.startAt + 60_000, { sourcePath: src1, sourceDeleted: false });
const c2 = clip(file('fight_2.mp4', 2), g1.startAt + 120_000, { kept: true });
// g2: 교전 클립 + 사냥/불확실 클립
const c3 = clip(file('fight_3.mp4', 2), g2.startAt + 60_000);
const c4 = clip(file('fight_4.mp4', 1), g2.startAt + 120_000, { engagements: [] });
// g3
const c5 = clip(file('fight_5.mp4', 2), g3.startAt + 60_000);
// 이틀 전: 판 g5 + 판 기록 없는 클립 두 개 (몇 시간 뒤, 한 구간으로 묶임)
const c6 = clip(file('fight_6.mp4', 1), g5.startAt + 60_000);
const c7 = clip(file('clip_7.mp4', 1), OLD + 15 * H, { engagements: [], markers: [{ id: 'm1', at: OLD + 15 * H + 20_000, offset: 20, kind: 'manual' }] });
const c8 = clip(file('clip_8.mp4', 1), OLD + 15 * H + 5 * 60_000);
// 사용자가 같은 폴더에 직접 녹화한 영상 (앱 기록에 없음) — 절대 지우면 안 됨
const userFiles = [file('Replay 2026-12-11 10-05-00.mp4', 1), file('Replay_2026-12-11_10-06-00.mp4', 1, rawDir), file('fight_99.mp4', 1)];

const clips = [c1, c2, c3, c4, c5, c6, c7, c8];
fs.writeFileSync(
  path.join(userData, 'store.json'),
  JSON.stringify({
    settings: { outputDir: clipsDir, autoGame: true, gameProcess: 'NoSuchGame-e2e.exe', telemetry: 'off', checkUpdates: false },
    clips,
    games: [g1, g2, g3, g5],
  }),
);

// ---------- 앱 ----------
const launch = appCommand(ROOT, CDP_PORT);
const app = spawn(launch.cmd, launch.args, {
  cwd: ROOT,
  env: { ...process.env, CLIP_ASSIST_USER_DATA: userData, CLIP_ASSIST_ER_LOG_DIR: erLogDir, CLIP_ASSIST_RECORDER_EXE: path.join(work, 'no-recorder.exe') },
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

const STATE_EXPR = `window.api.getState().then(s => ({
  games: s.games.map(g => g.id),
  clips: s.clips.map(c => c.id),
  cards: [...document.querySelectorAll('.mcard')].map(e => e.dataset.key),
  dayCards: document.querySelectorAll('.day-card').length,
  pickInfo: document.getElementById('matchPickInfo')?.textContent,
  confirms: window.__confirms ?? [],
  toasts: [...document.querySelectorAll('#toasts > *')].map(e => e.textContent),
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

const exists = (p) => fs.existsSync(p);
const problems = [];
const expect = (ok, what) => {
  if (!ok) problems.push(what);
};

await stage('앱 시작 — 오늘 판 3개', 40_000, (s) => (s.cards.length === 3 ? s.cards.join(',') : null));
// 확인창(ask.ts 의 askConfirm)은 자동으로 "확인"하고 문구를 모은다
await cdpEval(`(window.__confirms = [], window.__autoConfirm = (m) => (window.__confirms.push(m), true), true)`);

// 1) 판 고르기로 g1 + g2 삭제
await cdpEval(`(document.getElementById('btnMatchPick').click(), true)`);
await cdpEval(`(['g1','g2'].forEach(k => document.querySelector('.mcard[data-key="' + k + '"]').click()), true)`);
const picked = await stage('두 판 선택', 5000, (s) => (/^2판 선택 · 클립 3개 · 5\.0MB · ★ 보관 1개는 남김/.test(s.pickInfo ?? '') ? s.pickInfo : null));
await cdpEval(`(document.getElementById('matchPickDelete').click(), true)`);
const after1 = await stage('선택 삭제 → g2 사라지고 g1(★)은 남음', 15_000, (s) =>
  s.clips.join() === 'c2,c5,c6,c7,c8' && s.games.join() === 'g1,g3,g5' && s.cards.length === 2 ? s.cards.join(',') : null,
);
const msg1 = after1.confirms[0] ?? '';
expect(/^2판, 클립 3개, 5\.0MB 를 영구 삭제할까요\? 되돌릴 수 없습니다\./.test(msg1), `확인창 문구 "${msg1}"`);
expect(msg1.includes('★ 보관 클립 1개는 남깁니다'), `확인창에 ★ 남김 안내 없음 "${msg1}"`);
expect(!exists(c1.filePath) && !exists(c3.filePath) && !exists(c4.filePath), '지운 클립 파일이 남아 있음');
expect(!exists(src1), '앱 기록으로 이어진 원본 리플레이가 남아 있음');
expect(exists(c2.filePath), '★ 보관 클립 파일이 지워짐');
expect(!exists(g2.portrait), '사라진 판의 초상화가 남아 있음');
expect(after1.toasts.some((t) => /판 1개 삭제 · 클립 3개, 8\.0MB 확보 \(★ 보관 1개 남김\)/.test(t)), `삭제 알림 ${JSON.stringify(after1.toasts)}`);

// 3) 일자별 화면에서 이틀 전 하루 통째로 (판 g5 + 기록 없는 구간)
await cdpEval(`(document.getElementById('navDays').click(), true)`);
await stage('일자별 화면 — 날짜 2개', 5000, (s) => (s.dayCards === 2 ? '날짜 카드 2개' : null));
await cdpEval(`(() => {
  const card = document.querySelectorAll('.day-card')[1];
  const r = card.getBoundingClientRect();
  card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10 }));
  const b = document.querySelector('#ctxMenu button');
  if (!b || !/이 날 2판 모두 삭제/.test(b.textContent)) throw new Error('일자 메뉴 ' + (b && b.textContent));
  b.click();
  return true;
})()`);
const after2 = await stage('하루 통째 삭제', 15_000, (s) => (s.clips.join() === 'c2,c5' && s.games.join() === 'g1,g3' && s.dayCards === 1 ? `남은 판 ${s.games.join(',')}` : null));
expect(/^2판, 클립 3개, 3\.0MB 를 영구 삭제할까요\?/.test(after2.confirms[1] ?? ''), `일자 삭제 확인창 "${after2.confirms[1]}"`);
expect(![c6, c7, c8].some((c) => exists(c.filePath)), '하루 삭제 뒤 클립 파일이 남아 있음');

// 4) 판 카드 우클릭 → 이 판 삭제
await cdpEval(`(document.getElementById('navPlayer').click(), true)`);
await stage('영상 화면 — 판 2개', 5000, (s) => (s.cards.length === 2 ? s.cards.join(',') : null));
await cdpEval(`(() => {
  const card = document.querySelector('.mcard[data-key="g3"]');
  card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 50, clientY: 50 }));
  const items = [...document.querySelectorAll('#ctxMenu button')];
  const b = items.find((x) => /이 판 삭제/.test(x.textContent));
  if (!b || b.disabled) throw new Error('판 메뉴 ' + items.map((x) => x.textContent).join(' / '));
  b.click();
  return true;
})()`);
const after3 = await stage('우클릭 한 판 삭제', 15_000, (s) => (s.clips.join() === 'c2' && s.games.join() === 'g1' && s.cards.join() === 'g1' ? '★ 판만 남음' : null));
expect(/^1판, 클립 1개, 2\.0MB 를 영구 삭제할까요\?/.test(after3.confirms[2] ?? ''), `한 판 삭제 확인창 "${after3.confirms[2]}"`);
expect(!exists(c5.filePath), '우클릭으로 지운 판의 클립 파일이 남아 있음');

// 2) 사용자 녹화 영상은 그대로
for (const f of userFiles) expect(exists(f), `사용자 영상이 지워짐: ${f}`);
// 판 기록이 디스크에도 반영
const saved = JSON.parse(fs.readFileSync(path.join(userData, 'store.json'), 'utf8'));
expect(saved.games.map((g) => g.id).join() === 'g1' && saved.clips.map((c) => c.id).join() === 'c2', `store.json ${JSON.stringify({ games: saved.games.map((g) => g.id), clips: saved.clips.map((c) => c.id) })}`);

if (problems.length) finish(false, problems.join('; '));
finish(true, `통과${PACKAGED ? ' [설치본]' : ''} — 판 고르기 "${picked.pickInfo.split(' — ')[0]}", 일자·우클릭 삭제, 사용자 영상 ${userFiles.length}개 그대로`);
