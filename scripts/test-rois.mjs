// 16:9 보다 넓은 화면(21:9)의 감지 캡처 크기·좌표 (src/main/rois.ts) 단위 테스트
// 실행: node scripts/test-rois.mjs   (--print W H 를 주면 그 크기의 감지 좌표를 JSON 으로 찍는다)
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const dir = mkdtempSync(path.join(tmpdir(), 'rois-test-'));
const out = path.join(dir, 'rois.mjs');
await build({ entryPoints: ['src/main/rois.ts'], outfile: out, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent', loader: { '.json': 'json' } });
const { roisFor, detectCaptureSize, detectorConfig } = await import(pathToFileURL(out).href);
const outQ = path.join(dir, 'quality.mjs');
await build({ entryPoints: ['src/shared/recordQuality.ts'], outfile: outQ, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' });
const { recordSize, normalBitrateKbps } = await import(pathToFileURL(outQ).href);
rmSync(dir, { recursive: true, force: true });

const pi = process.argv.indexOf('--print');
if (pi > 0) {
  const cfg = detectorConfig(Number(process.argv[pi + 1]), Number(process.argv[pi + 2]));
  console.log(JSON.stringify({ rois: cfg.rois, reference: cfg.reference, baseRois: cfg.baseRois }));
  process.exit(0);
}

const R = roisFor(1920, 1080).rois;

test('16:9 는 그대로: 1920x1080 으로 받고 실측 좌표', () => {
  assert.deepEqual(detectCaptureSize({ width: 1920, height: 1080 }), { width: 1920, height: 1080 });
  assert.deepEqual(detectCaptureSize({ width: 3840, height: 2160 }), { width: 1920, height: 1080 });
  assert.deepEqual(detectCaptureSize({ width: 2560, height: 1440 }), { width: 1920, height: 1080 });
  assert.equal(roisFor(1920, 1080).measured, true);
  assert.deepEqual(R.badge, [510, 1046, 549, 1080]);
});

test('21:9 는 세로 1080 에 맞춰 받는다', () => {
  assert.deepEqual(detectCaptureSize({ width: 3440, height: 1440 }), { width: 2580, height: 1080 });
  assert.deepEqual(detectCaptureSize({ width: 2560, height: 1080 }), { width: 2560, height: 1080 });
  assert.deepEqual(detectCaptureSize({ width: 5120, height: 1440 }), { width: 3840, height: 1080 });
});

test('21:9 좌표: 가운데 것은 남는 가로의 절반, 오른쪽 것은 전부 옮긴다', () => {
  const W = roisFor(2580, 1080).rois; // 남는 가로 660
  const shift = (b, dx) => [b[0] + dx, b[1], b[2] + dx, b[3]];
  for (const n of ['badge', 'face', 'clock', 'exit_button']) assert.deepEqual(W[n], shift(R[n], 330), n);
  for (const n of ['tk_value', 'k_value', 'a_value', 'team_ring1', 'team_ring2', 'team_bar1', 'team_bar2']) assert.deepEqual(W[n], shift(R[n], 660), n);
  assert.equal(roisFor(2580, 1080).measured, false);
});

test('21:9 좌표는 화면 안에 있고 크기는 1080p 와 같다', () => {
  const cfg = detectorConfig(2580, 1080);
  for (const [n, [x0, y0, x1, y1]] of Object.entries(cfg.rois)) {
    assert.ok(x0 >= 0 && x1 <= 2580 && y0 >= 0 && y1 <= 1080, n);
    assert.equal(x1 - x0, R[n][2] - R[n][0], n);
    assert.equal(y1 - y0, R[n][3] - R[n][1], n);
  }
  assert.ok(cfg.reference?.badge);
});

test('넓은 화면 설정에는 16:9 좌표도 같이 간다 (게임만 16:9 일 때 감지기가 씀), 16:9 화면에는 없다', () => {
  assert.deepEqual(detectorConfig(2560, 1080).baseRois, detectorConfig(1920, 1080).rois);
  assert.equal(detectorConfig(1920, 1080).baseRois, null);
  assert.equal(detectorConfig(2560, 1440).baseRois, null);
});

test('넓은 화면을 원래 크기로 받아도(3440x1440) 같은 규칙으로 맞춘다', () => {
  const W = roisFor(3440, 1440).rois;
  const s = 1440 / 1080;
  const extra = 3440 - 1920 * s; // 880
  assert.deepEqual(W.badge, [Math.round(510 * s + extra / 2), Math.round(1046 * s), Math.round(549 * s + extra / 2), 1440]);
  assert.equal(W.a_value[2], Math.round(1912 * s + extra));
});

test('녹화 크기는 화면 비율을 지킨다 (16:9 는 예전과 같음)', () => {
  const b169 = { width: 2560, height: 1440 };
  const b219 = { width: 3440, height: 1440 };
  assert.deepEqual(recordSize('1080p', b169), { width: 1920, height: 1080 });
  assert.deepEqual(recordSize('720p', b169), { width: 1280, height: 720 });
  assert.deepEqual(recordSize('1080p', b219), { width: 2580, height: 1080 });
  assert.deepEqual(recordSize('720p', b219), { width: 1720, height: 720 });
  assert.deepEqual(recordSize('source', b219), b219);
  assert.deepEqual(recordSize('1080p', { width: 1920, height: 1200 }), { width: 1728, height: 1080 });
  assert.equal(normalBitrateKbps('1080p', 60, b169), 12000);
  assert.equal(normalBitrateKbps('720p', 30, b169), 5000);
  assert.equal(normalBitrateKbps('1080p', 60, b219), Math.round((12000 * 2580) / 1920));
  assert.equal(normalBitrateKbps('1080p', 60, { width: 1920, height: 1200 }), 12000);
});

test('16:10 은 예전대로 (캔버스 크기 그대로, 비율로 늘림)', () => {
  assert.deepEqual(detectCaptureSize({ width: 1920, height: 1200 }), { width: 1920, height: 1200 });
  assert.match(roisFor(1920, 1200).profile, /스케일/);
});
