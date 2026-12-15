// 게임 소리가 게임 외 소리 트랙에 다시 녹음됐는지 재는 계산(src/shared/audioEcho.ts) 단위 테스트
// 실행: node scripts/test-echo.mjs
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const dir = mkdtempSync(path.join(tmpdir(), 'echo-test-'));
const out = path.join(dir, 'echo.mjs');
await build({ entryPoints: ['src/shared/audioEcho.ts'], outfile: out, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' });
const { measureEcho, pcm16ToFloat, ECHO_CORR_MIN } = await import(pathToFileURL(out).href);
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

const RATE = 8000;
// 난수는 고정 (매번 같은 결과)
function noise(n, seed, amp = 0.2) {
  let s = seed;
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    x[i] = (s / 0xffffffff - 0.5) * 2 * amp;
  }
  // 게임 소리처럼 낮은 쪽이 많게 조금 뭉갠다
  for (let i = 1; i < n; i++) x[i] = 0.6 * x[i - 1] + 0.4 * x[i];
  return x;
}
const delayed = (x, samples, gain = 1) => {
  const y = new Float32Array(x.length);
  for (let i = samples; i < x.length; i++) y[i] = x[i - samples] * gain;
  return y;
};
const mix = (a, b) => a.map((v, i) => v + b[i]);

test('게임 소리가 0.1초 늦게 다시 녹음되면 잡는다', () => {
  const game = noise(RATE * 5, 1);
  const r = measureEcho(game, delayed(game, Math.round(0.102 * RATE), 0.8), RATE);
  assert.ok(r.corr > 0.95, `corr ${r.corr}`);
  assert.ok(Math.abs(r.lagMs - 102) <= 1, `lag ${r.lagMs}`);
});

test('디스코드 목소리가 조금 섞여 있어도 잡는다', () => {
  const game = noise(RATE * 5, 1);
  const voice = noise(RATE * 5, 7, 0.06);
  const r = measureEcho(game, mix(delayed(game, Math.round(0.122 * RATE)), voice), RATE);
  assert.ok(r.corr >= ECHO_CORR_MIN, `corr ${r.corr}`);
  assert.ok(Math.abs(r.lagMs - 122) <= 1, `lag ${r.lagMs}`);
});

test('서로 다른 소리(게임 + 음악)는 안 잡는다', () => {
  const r = measureEcho(noise(RATE * 5, 1), noise(RATE * 5, 99), RATE);
  assert.ok(r.corr < 0.2, `corr ${r.corr}`);
});

test('한쪽이 조용하면 재지 않는다', () => {
  assert.equal(measureEcho(noise(RATE * 5, 1), new Float32Array(RATE * 5), RATE), null);
  assert.equal(measureEcho(new Float32Array(RATE * 5), noise(RATE * 5, 1), RATE), null);
});

test('너무 짧으면 재지 않는다', () => {
  assert.equal(measureEcho(noise(1000, 1), noise(1000, 1), RATE), null);
});

test('16비트 PCM 변환', () => {
  const buf = Buffer.alloc(6);
  buf.writeInt16LE(16384, 0);
  buf.writeInt16LE(-32768, 2);
  buf.writeInt16LE(0, 4);
  assert.deepEqual([...pcm16ToFloat(buf)], [0.5, -1, 0]);
});
