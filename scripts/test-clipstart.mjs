// 자동 교전 클립의 시작점(본게임 시작보다 앞으로 가지 않음) 테스트. 실제 ClipManager + 만든 영상 + ffmpeg, 녹화 프로그램은 가짜.
// 실행: node scripts/test-clipstart.mjs   (파일은 임시 폴더와 dist/test 만 쓴다)
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const dir = mkdtempSync(path.join(tmpdir(), 'clipstart-test-'));
const outDir = path.resolve('dist/test'); // ffmpeg-static 을 node_modules 에서 찾을 수 있게 저장소 안에
mkdirSync(outDir, { recursive: true });
const load = async (entry, name) => {
  const out = path.join(outDir, name);
  await build({ entryPoints: [entry], outfile: out, bundle: true, format: 'esm', platform: 'node', external: ['ffmpeg-static'], logLevel: 'silent' });
  return import(pathToFileURL(out).href);
};
const { engagementClipStart } = await load('src/main/clipWindow.ts', 'clipWindow.mjs');
const { ClipManager } = await load('src/main/clipManager.ts', 'clipManager.mjs');
process.on('exit', () => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(outDir, { recursive: true, force: true });
});

// 실제 녹화 프로그램처럼 키프레임 1초 간격인 60초 영상
const replay = path.join(dir, 'replay.mp4');
execFileSync(require('ffmpeg-static'), ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=30', '-t', '60', '-c:v', 'libx264', '-g', '30', replay]);

const T = 1_000_000_000_000;

test('본게임 시작 직후 교전: 앞 여유를 본게임 시작에서 자른다', () => {
  // 키프레임으로 최대 1초 당겨지는 만큼 뒤에서
  assert.equal(engagementClipStart({ start: T + 5000, matchStart: T }, 15), T + 1000);
});

test('교전 시작은 자르지 않는다', () => {
  assert.equal(engagementClipStart({ start: T + 400, matchStart: T }, 15), T + 400);
  assert.equal(engagementClipStart({ start: T, matchStart: T }, 15), T);
});

test('대기실에서 시작해 본게임까지 이어진 싸움은 본게임 시작부터', () => {
  assert.equal(engagementClipStart({ start: T - 3000, matchStart: T }, 15), T);
});

test('본게임 시작에서 멀거나(이전 판 포함) 시작을 모르면 앞 여유 그대로', () => {
  assert.equal(engagementClipStart({ start: T + 60_000, matchStart: T }, 15), T + 45_000);
  assert.equal(engagementClipStart({ start: T + 5000 }, 15), T - 10_000);
});

/** 설정 앞 30초·뒤 0초로 ClipManager 를 돌려 저장된 클립을 돌려준다 */
async function saveClips(act) {
  const clips = [];
  let n = 0;
  const store = {
    settings: { preSeconds: 30, postSeconds: 0, manualPreSeconds: 30, manualPostSeconds: 0, minPvpScore: 0, saveUncertain: true, maxClipSeconds: 120, outputDir: dir, keepSourceReplay: true },
    addClip: (c) => clips.push(c),
    updateClip: () => {},
  };
  const recorder = {
    status: { connected: true, bufferActive: true },
    saveReplay: async () => {
      const p = path.join(dir, `raw${++n}.mp4`);
      copyFileSync(replay, p);
      return p;
    },
  };
  const m = new ClipManager(store, recorder);
  act(m);
  await m.flushAll(); // 판 시작 이벤트를 기다리지 않고 바로 저장 (게임이 꺼진 경우와 같음)
  return clips;
}
const tag = (start, end, matchStart) => ({ start, end, badgeEnd: end, score: 1, signals: [], kDelta: 1, aDelta: 0, tkDelta: 0, died: false, teammateDeaths: 0, teamCombatRatio: 0, countersAvailable: true, matchStart });

test('저장된 영상 파일도 본게임 시작보다 앞에서 시작하지 않고 교전은 다 들어 있다', async () => {
  for (const offset of [0, 250, 500, 750]) {
    const now = Date.now() - offset; // 키프레임과 여러 각도로 어긋나게
    const [c] = await saveClips((m) => m.addEngagement(tag(now - 10_000, now - 2000, now - 15_000)));
    assert.ok(c.trimmed);
    // 뒤를 잘라 낸 클립은 끝 시각이 한두 프레임(이 영상은 30fps) 늦게 끝나, 거기서 역산한 시작 시각도 그만큼 앞으로 잡힌다
    assert.ok(c.startAt >= now - 15_000 - 100, `대기실 ${now - 15_000 - c.startAt}ms 들어감`);
    assert.ok(c.startAt <= now - 10_000, '교전 앞이 잘림');
    assert.ok(c.duration > 10 && c.duration < 17, `길이 ${c.duration}`);
  }
});

test('시작을 모르는 교전과 F9 는 앞 30초 그대로', async () => {
  const now = Date.now();
  const [a] = await saveClips((m) => m.addEngagement(tag(now - 10_000, now - 2000, undefined)));
  // 앞 30초 + 교전 8초. 교전이 끝나고 2초 뒤에 저장했어도 뒤 여유(0초)를 넘는 부분은 잘라 낸다
  assert.ok(a.duration >= 37.5 && a.duration <= 39.6, `길이 ${a.duration}`);
  const [b] = await saveClips((m) => m.mark());
  assert.ok(b.duration >= 29.5, `길이 ${b.duration}`);
});

test('F9 와 합쳐진 클립은 F9 앞 여유를 지킨다', async () => {
  const now = Date.now();
  const clips = await saveClips((m) => {
    m.mark();
    m.addEngagement(tag(now - 10_000, now - 2000, now - 15_000));
  });
  assert.equal(clips.length, 1);
  assert.ok(clips[0].duration >= 29.5, `길이 ${clips[0].duration}`);
});

// ---- 리플레이 저장 요청은 한 번에 하나씩 (녹화 프로그램은 겹친 저장을 한 번으로 합치거나 옛 요청을 버린다) ----
const { saveDelayMs } = await load('src/main/clipWindow.ts', 'clipWindow2.mjs');

test('앞 저장이 끝난 초와 같은 초에는 다음 초까지 기다린다 (리플레이 파일 이름이 초 단위)', () => {
  assert.equal(saveDelayMs(null, 5_000), 0);
  assert.equal(saveDelayMs(10_200, 10_700), 300); // 같은 초 → 11초 정각까지
  assert.equal(saveDelayMs(10_999, 10_999), 1);
  assert.equal(saveDelayMs(10_200, 11_000), 0); // 이미 다음 초
  assert.equal(saveDelayMs(10_200, 25_000), 0);
});

test('동시에 요청해도 저장은 하나씩 나가고, 실패해도 다음 것은 진행한다', async () => {
  let active = 0;
  let maxActive = 0;
  const sentAt = [];
  const recorder = {
    status: { connected: true, bufferActive: true },
    saveReplay: async () => {
      const i = sentAt.push(Date.now());
      maxActive = Math.max(maxActive, ++active);
      await new Promise((r) => setTimeout(r, 50));
      active--;
      if (i === 2) throw new Error('저장 실패');
      return `raw${i}.mp4`;
    },
  };
  const m = new ClipManager({ settings: {} }, recorder);
  const results = await Promise.allSettled([m.saveReplay(), m.saveReplay(), m.saveReplay()]);
  assert.deepEqual(results.map((r) => r.status), ['fulfilled', 'rejected', 'fulfilled']);
  assert.equal(maxActive, 1);
  assert.equal(results[0].value.src, 'raw1.mp4');
  assert.equal(results[2].value.src, 'raw3.mp4');
  // at = 실제로 보낸 시각, 그리고 서로 다른 초
  assert.ok(Math.abs(results[2].value.at - sentAt[2]) < 20);
  const secs = sentAt.map((t) => Math.floor(t / 1000));
  assert.equal(new Set(secs).size, 3, `같은 초에 두 번 보냄: ${secs}`);
});

// ---- 이어지는 교전은 한 클립으로 (2026-12-16 마지막 판: 한 싸움이 10~20초 간격으로 끊겨 클립 여러 개로 저장됨) ----
const { shouldHoldSave, engagementSaveTime, FOLLOW_UP_WAIT_MS } = await load('src/main/clipWindow.ts', 'clipWindow3.mjs');

test('교전 클립은 클립 끝에서 앞 여유만큼 기다렸다 저장하되, 클립 시작이 리플레이 버퍼를 벗어나지 않게 한다', () => {
  assert.equal(engagementSaveTime(T, T + 40_000, 15, 120_000), T + 55_000);
  assert.equal(engagementSaveTime(T, T + 120_000, 60, 120_000), T + 145_000); // 앞 여유 60초여도 버퍼(최대 길이 + 30초) 안에서
  assert.equal(engagementSaveTime(T, T + 200_000, 15, 120_000), T + 200_000); // 이미 한도를 넘었으면 바로
});

test('저장 미루기: 교전 뒤에 싸우는 프레임이 있었고 그 교전이 아직 알려질 수 있을 때만', () => {
  const base = { windowStart: T - 20_000, lastEngagementEnd: T, maxClipMs: 120_000 };
  assert.equal(shouldHoldSave({ ...base, now: T + 30_000, liveAt: null }), false);
  assert.equal(shouldHoldSave({ ...base, now: T + 30_000, liveAt: T + 1500 }), false, '교전 끝 직후의 깜빡임 유지는 새 싸움이 아님');
  assert.equal(shouldHoldSave({ ...base, now: T + 30_000, liveAt: T + 25_000 }), true);
  assert.equal(shouldHoldSave({ ...base, now: T + 25_000 + FOLLOW_UP_WAIT_MS, liveAt: T + 25_000 }), false, '알려질 시간이 지남');
  assert.equal(shouldHoldSave({ ...base, windowStart: T - 130_000, now: T + 30_000, liveAt: T + 29_000 }), false, '리플레이 버퍼 한도');
});

/** 앞·뒤 여유를 정해 ClipManager 를 돌리고, 대기 중인 클립이 타이머로 다 저장될 때까지 기다린다 (flushAll 을 쓰지 않음) */
async function runClips({ pre, post, liveAt }, act) {
  const clips = [];
  let n = 0;
  const store = {
    settings: { preSeconds: pre, postSeconds: post, manualPreSeconds: pre, manualPostSeconds: post, minPvpScore: 0, saveUncertain: true, maxClipSeconds: 120, outputDir: dir, keepSourceReplay: true },
    addClip: (c) => clips.push(c),
    updateClip: () => {},
  };
  const recorder = {
    status: { connected: true, bufferActive: true },
    saveReplay: async () => {
      const p = path.join(dir, `raw-m${++n}-${Date.now()}.mp4`);
      copyFileSync(replay, p);
      return p;
    },
  };
  const m = new ClipManager(store, recorder, false, liveAt);
  await act(m);
  const until = Date.now() + 15_000;
  while (m.busy && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
  assert.ok(!m.busy, '클립 저장이 끝나지 않음');
  return clips;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('앞 클립의 끝 뒤에 알려진 교전도 겹치면 한 클립으로 합친다', async () => {
  const now = Date.now();
  const clips = await runClips({ pre: 1, post: 1 }, async (m) => {
    m.addEngagement(tag(now - 3000, now - 1000)); // 클립 끝 = now. 예전에는 여기서 바로 저장돼 다음 교전과 못 합쳤다
    await sleep(300);
    m.addEngagement(tag(now - 500, now + 200));
  });
  assert.equal(clips.length, 1);
  assert.equal(clips[0].engagements.length, 2);
});

test('싸우는 프레임이 이어지면 그 교전이 알려질 때까지 기다렸다가 합친다', async () => {
  const now = Date.now();
  const clips = await runClips({ pre: 1, post: 1, liveAt: () => now - 500 }, async (m) => {
    m.addEngagement(tag(now - 10_000, now - 5000)); // 클립 끝 now-4초, 저장할 시각 now-3초 — 이미 지남
    await sleep(500);
    assert.equal(m.pendingList.length, 1, '싸움이 이어지는데 저장해 버림');
    m.addEngagement(tag(now - 3200, now - 300)); // 앞 클립과 겹침 (시작-1초 <= now-4초)
  });
  assert.equal(clips.length, 1);
  assert.equal(clips[0].engagements.length, 2);
});

test('기다리던 클립과 못 합치는 교전이 오면 앞 클립은 바로 저장한다', async () => {
  const now = Date.now();
  const clips = await runClips({ pre: 1, post: 1, liveAt: () => now - 500 }, async (m) => {
    m.addEngagement(tag(now - 10_000, now - 8000)); // 클립 끝 now-7초
    await sleep(300);
    m.addEngagement(tag(now - 2000, now - 300)); // 시작-1초 > now-7초 → 안 겹침
  });
  assert.equal(clips.length, 2);
});

test('기다렸다 저장해도 클립은 원하는 끝에서 끝난다 (늦게 저장한 만큼 잘라 냄)', async () => {
  const now = Date.now();
  const [c] = await runClips({ pre: 3, post: 0 }, (m) => m.addEngagement(tag(now - 8000, now - 2000))); // 저장은 now+1초쯤
  assert.ok(c.trimmed);
  assert.ok(c.duration >= 8.5 && c.duration <= 10.6, `길이 ${c.duration} (원하는 것 9초 + 키프레임 최대 1초)`);
  assert.ok(Math.abs(c.endAt - (now - 2000)) <= 50, `끝이 ${c.endAt - (now - 2000)}ms 어긋남`);
  assert.ok(c.startAt <= now - 11_000 + 50, '앞 여유가 잘림');
});
