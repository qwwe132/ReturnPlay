// 판 카드 실험체 얼굴 고르기 규칙(src/main/portrait.ts) 단위 테스트. 영상·ffmpeg 는 쓰지 않는다.
// 실행: node scripts/test-portrait.mjs
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

// ffmpeg-static 은 이 환경 변수가 있으면 바이너리를 찾지 않는다 (묶은 파일에서 require 를 피함)
process.env.FFMPEG_BIN ||= 'ffmpeg';
const dir = mkdtempSync(path.join(tmpdir(), 'portrait-test-'));
const out = path.join(dir, 'portrait.mjs');
await build({ entryPoints: ['src/main/portrait.ts'], outfile: out, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' });
const { colorScore, portraitCandidates, MIN_SCORE } = await import(pathToFileURL(out).href);
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

const SIZE = 24;
/** (x, y) → [r, g, b] 로 채운 SIZE x SIZE 그림 */
const img = (fn) => {
  const b = Buffer.alloc(SIZE * SIZE * 3);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) b.set(fn(x, y), (y * SIZE + x) * 3);
  return b;
};

test('회색(사망 초상화)·검은 화면은 문턱 아래', () => {
  assert.ok(colorScore(img(() => [120, 120, 120]), SIZE) < MIN_SCORE);
  assert.ok(colorScore(img(() => [0, 0, 0]), SIZE) < MIN_SCORE);
});

test('색이 있는 얼굴은 문턱 위, 색이 많을수록 높다', () => {
  const pale = colorScore(img((x) => (x % 2 ? [200, 190, 185] : [90, 80, 100])), SIZE); // 흰 머리·검은 옷
  const vivid = colorScore(img((x) => (x % 2 ? [230, 180, 150] : [40, 140, 200])), SIZE);
  assert.ok(pale > MIN_SCORE, `흰 머리 ${pale}`);
  assert.ok(vivid > pale);
});

test('빨간 부활 대기 화면은 0, 빨간 머리 얼굴은 통과', () => {
  assert.equal(colorScore(img(() => [200, 30, 40]), SIZE), 0);
  // 빨강 60% + 피부색
  const redHair = colorScore(img((x, y) => (y < SIZE * 0.6 ? [200, 30, 40] : [235, 200, 180])), SIZE);
  assert.ok(redHair > MIN_SCORE, `빨간 머리 ${redHair}`);
});

test('후보 장면은 판 시작 30초 뒤 ~ 판 끝 5초 전 안의 클립에서만', () => {
  const g = { id: 'g', process: 'x', startAt: 0, endAt: 600_000 };
  const clip = (id, start, dur) => ({ id, filePath: `${id}.mp4`, startAt: start, endAt: start + dur * 1000, duration: dur, trimmed: true, markers: [] });
  const clips = [clip('early', 0, 20), clip('mid', 200_000, 60), clip('after', 610_000, 60), clip('gone', 300_000, 60)];
  const c = portraitCandidates(g, clips, (f) => f !== 'gone.mp4');
  assert.deepEqual(c, [
    { file: 'mid.mp4', t: 6 },
    { file: 'mid.mp4', t: 30 },
  ]);
  assert.deepEqual(portraitCandidates({ ...g, endAt: null }, clips, () => true), []);
});

test('후보가 많으면 판 전체에 고르게 6개', () => {
  const g = { id: 'g', process: 'x', startAt: 0, endAt: 3_600_000 };
  const clips = Array.from({ length: 30 }, (_, i) => ({ id: `c${i}`, filePath: `c${i}.mp4`, startAt: 60_000 + i * 100_000, endAt: 60_000 + i * 100_000 + 60_000, duration: 60, trimmed: true, markers: [] }));
  const c = portraitCandidates(g, clips, () => true);
  assert.equal(c.length, 6);
  assert.equal(new Set(c.map((x) => x.file)).size, 6);
});
