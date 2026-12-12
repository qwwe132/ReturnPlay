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
    assert.ok(c.startAt >= now - 15_000 - 50, `대기실 ${now - 15_000 - c.startAt}ms 들어감`);
    assert.ok(c.startAt <= now - 10_000, '교전 앞이 잘림');
    assert.ok(c.duration > 10 && c.duration < 17, `길이 ${c.duration}`);
  }
});

test('시작을 모르는 교전과 F9 는 앞 30초 그대로', async () => {
  const now = Date.now();
  const [a] = await saveClips((m) => m.addEngagement(tag(now - 10_000, now - 2000, undefined)));
  assert.ok(a.duration >= 39.5, `길이 ${a.duration}`);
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
