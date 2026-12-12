// 클립을 아무리 많이 골라도 ffmpeg 명령이 윈도우 한도 안인지 (영상 없이 계산만, 게임 중에 돌려도 됨)
//   node scripts/test-clipedit-plan.mjs
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';

const dir = mkdtempSync(path.join(tmpdir(), 'clipedit-plan-'));
after(() => rmSync(dir, { recursive: true, force: true }));
// 실행하지 않으므로 ffmpeg 경로는 가짜로
const noFfmpeg = { name: 'ffmpeg', setup: (b) => (b.onResolve({ filter: /^ffmpeg-static$/ }, () => ({ path: 'f', namespace: 'f' })), b.onLoad({ filter: /.*/, namespace: 'f' }, () => ({ contents: "export default 'ffmpeg.exe'" }))) };
const load = async (entry, name) => {
  const out = path.join(dir, name);
  await build({ entryPoints: [entry], outfile: out, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent', plugins: [noFfmpeg] });
  return import(pathToFileURL(out).href);
};
const { renderCommands, CLIPS_PER_RUN } = await load('src/main/clipEditor.ts', 'editor.mjs');
const { planOutput } = await load('src/shared/clipEdit.ts', 'shared.mjs');

/** CreateProcess 한도 32,767자에서 실행 파일 경로와 앞쪽 공통 인자 몫을 뺀 값 */
const LIMIT = 30_000;
/** 윈도우가 받는 길이: 빈칸·따옴표가 든 인자는 따옴표로 감싼다 */
const length = (args) => args.reduce((a, x) => a + x.length + (x.match(/"/g)?.length ?? 0) + 3, 0);
const info = { duration: 90, width: 1920, height: 1080, fps: 60, videoCodec: 'h264', videoKbps: 12000, audioStreams: 4 };
// 윈도우 일반 경로의 최대 길이(259자)
const longPath = (i) => `D:\\${'가 '.repeat(120)}\\${i}.mp4`.padEnd(259, 'x');

for (const encoder of ['nvenc', 'x264'])
  for (const size of ['original', 50])
    test(`[${encoder} · ${size}] 클립 1~300개: 명령 길이와 한 번에 여는 수가 한도 안, 빠지는 클립 없음`, () => {
      for (const count of [1, CLIPS_PER_RUN, CLIPS_PER_RUN + 1, 30, 60, 300]) {
        const segments = Array.from({ length: count }, (_, i) => ({ file: longPath(i), start: 12.345678, end: 12.845678, info, soundsKnown: true }));
        const o = { segments, sounds: { game: true, other: false, mic: true }, size, gentle: true };
        const c = renderCommands(o, planOutput(segments.map((s) => s.info), count / 2, size, true), true, encoder, longPath('out'), longPath('pieces'));
        for (const p of c.parts) {
          assert.ok(length(p.args) < LIMIT, `${count}개: ${length(p.args)}자`);
          assert.ok(p.args.filter((a) => a === '-i').length <= CLIPS_PER_RUN);
        }
        const inputs = c.parts.flatMap((p) => p.args.filter((_, i) => p.args[i - 1] === '-i'));
        assert.deepEqual(inputs, segments.map((s) => s.file), '고른 순서 그대로');
        assert.ok(Math.abs(c.parts.reduce((a, p) => a + p.seconds, 0) - count / 2) < 1e-6);
        assert.equal(!!c.join, count > CLIPS_PER_RUN);
        if (c.join) {
          assert.ok(length(c.join.args) < LIMIT);
          assert.equal(c.join.list.trim().split('\n').length, c.parts.length);
        }
      }
    });

const { clipName } = await load('src/shared/clipName.ts', 'name.mjs');
const eng = (at, o = {}) => ({ start: at, end: at + 10_000, badgeEnd: at + 10_000, score: 0.7, signals: ['enemy_visible'], kDelta: 0, aDelta: 0, tkDelta: 0, died: false, teammateDeaths: 0, teamCombatRatio: 0, countersAvailable: true, ...o });
test('클립 이름: 판 안의 시각과 무슨 일이 있었는지', () => {
  const start = new Date(2026, 0, 2, 20, 0, 0).getTime();
  const name = (engagements, markers = [], from = start) => {
    const n = clipName({ startAt: start + 60_000, engagements, markers }, from);
    return `${n.time} ${n.what}`;
  };
  assert.equal(name([eng(start + 580_000, { kDelta: 1, aDelta: 2, tkDelta: 3, score: 1 })]), '9:40 1킬 2어시');
  assert.equal(name([eng(start + 75_000)]), '1:15 교전');
  assert.equal(name([eng(start + 75_000, { tkDelta: 2 })]), '1:15 팀 2킬');
  assert.equal(name([eng(start + 75_000, { died: true, signals: ['death', 'teammate_death'] })]), '1:15 사망');
  assert.equal(name([eng(start + 75_000, { signals: ['teammate_death'] })]), '1:15 팀원 사망');
  assert.equal(name([eng(start + 75_000, { score: 0 })]), '1:15 사냥/불확실');
  // 교전이 둘이면 시각은 큰 것, 결과는 합쳐서. 사냥에서 읽은 숫자는 세지 않는다
  assert.equal(name([eng(start + 70_000, { kDelta: 1 }), eng(start + 90_000, { kDelta: 1, score: 1 }), eng(start + 120_000, { score: 0, kDelta: 5 })]), '1:30 2킬');
  assert.equal(name([], [{ kind: 'manual', at: start + 90_000, offset: 30 }]), '1:30 F9 저장');
  assert.equal(name([eng(start - 5_000)]), '0:00 교전');
  assert.equal(clipName({ startAt: start, engagements: [eng(start + 1_000)], markers: [] }).time, '20:00:01');
});

// ---- 저장 도중 앱이 꺼져 남은 임시 파일 정리: 이름 형식이 정확히 맞고 오래된 것만 ----
test('남은 임시 파일·조각 폴더만 지우고 사용자 파일은 건드리지 않는다', async () => {
  const { mkdirSync, writeFileSync, existsSync, utimesSync } = await import('node:fs');
  const { removeStaleParts } = await load('src/main/clipEditor.ts', 'editor2.mjs');
  const d = path.join(dir, 'export');
  mkdirSync(d);
  const old = new Date(Date.now() - 3 * 86_400_000);
  const make = (name, { fresh = false } = {}) => {
    const p = path.join(d, name);
    writeFileSync(p, 'x');
    if (!fresh) utimesSync(p, old, old);
    return p;
  };
  const makeDir = (name, files, { fresh = false } = {}) => {
    const p = path.join(d, name);
    mkdirSync(p);
    for (const f of files) {
      writeFileSync(path.join(p, f), 'x');
      if (!fresh) utimesSync(path.join(p, f), old, old);
    }
    if (!fresh) utimesSync(p, old, old);
    return p;
  };
  const gone = [make('.쇼이치 TK 3 편집.1a2b3c4d.part.mp4'), makeDir('.쇼이치 TK 3 편집.0f0f0f0f.part', ['list.txt', '0.mov', '1.mov'])];
  const kept = [
    make('내 영상.mp4'),
    make('.숨김.mp4'),
    make('.새것.1a2b3c4d.part.mp4', { fresh: true }), // 지금 저장 중일 수 있음
    make('점없음.1a2b3c4d.part.mp4'), // 점으로 시작하지 않음
    make('.대문자.1A2B3C4D.part.mp4'), // 대문자 — 앱이 만든 이름이 아님
    make('.이름.1a2b3c4.part.mp4'), // 7자리
    make('.이름.1a2b3c4d.part.mov'),
    makeDir('.이름.1a2b3c4d.part.mp4.d', ['0.mov']),
    makeDir('.이름.aaaaaaaa.part', ['list.txt', '내 파일.txt']), // 조각이 아닌 파일이 섞임
    makeDir('.이름.bbbbbbbb.part', ['list.txt', '0.mov'], { fresh: true }),
    makeDir('보통 폴더', ['0.mov']),
  ];
  const removed = await removeStaleParts(d, 86_400_000);
  assert.deepEqual(removed.sort(), [...gone].sort());
  for (const p of gone) assert.equal(existsSync(p), false, p);
  for (const p of kept) assert.equal(existsSync(p), true, p);
  assert.equal(existsSync(path.join(d, '.이름.aaaaaaaa.part', '내 파일.txt')), true);
  assert.deepEqual(await removeStaleParts(path.join(d, '없는 폴더'), 0), []);
});
