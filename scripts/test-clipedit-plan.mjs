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
