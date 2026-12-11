// 놓친 교전 자동 지표(src/main/matchMetrics.ts) 단위 테스트. 실행: node scripts/test-metrics.mjs
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const dir = mkdtempSync(path.join(tmpdir(), 'metrics-test-'));
const out = path.join(dir, 'metrics.mjs');
await build({ entryPoints: ['src/main/matchMetrics.ts'], outfile: out, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' });
const { buildMatchMetrics, metricsSummary, sampleRateFor } = await import(pathToFileURL(out).href);
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

const T0 = 1_700_000_000; // 판 시작 (epoch 초)
const inc = (field, at, covered, extra = {}) => ({
  field, t: T0 + at, at, delta: 1, covered, dropped: null, nearest: covered ? 0 : 30,
  samples: 40, hud: 40, badge: 0, enemy: 0, died: false, mateDeath: false, ...extra,
});
const tag = (score) => ({ start: 0, end: 0, badgeEnd: 0, score, signals: [], kDelta: 0, aDelta: 0, tkDelta: 0, died: false, teammateDeaths: 0, teamCombatRatio: 0, countersAvailable: true });
const clip = (fromAt, toAt) => ({ id: 'c', filePath: 'x', sourcePath: 'y', startAt: (T0 + fromAt) * 1000, endAt: (T0 + toAt) * 1000, duration: toAt - fromAt, markers: [], trimmed: true });

test('덮은 수·저장된 클립·교전 분류를 센다', () => {
  const m = buildMatchMetrics({
    game: { id: 'g', process: 'screen', startAt: T0 * 1000, endAt: (T0 + 1200) * 1000, practice: false },
    ka: {
      source: 'templates',
      intervals: 3,
      dropped: { lobby: 1 },
      increments: [inc('K', 100, true), inc('A', 100, true), inc('K', 500, false, { dropped: 'teammate_no_enemy', enemy: 1 }), { ...inc('K', 900, false), delta: 2 }],
    },
    tags: [tag(1), tag(0.7), tag(0), tag(0.3)],
    clips: [clip(80, 130), clip(890, 920)], // 900초 킬은 감지 구간 밖이지만 클립 여유 구간 안
    minPvpScore: 0.5,
  });
  assert.equal(m.durationSec, 1200);
  assert.deepEqual(m.k, { total: 4, detected: 1, saved: 3 });
  assert.deepEqual(m.a, { total: 1, detected: 1, saved: 1 });
  assert.deepEqual(m.engagements, { total: 4, pvp: 2, uncertain: 1, belowMin: 1, droppedByDetector: { lobby: 1 } });
  assert.equal(m.missed.length, 2);
  assert.equal(m.missed[0].dropped, 'teammate_no_enemy');
  assert.equal(m.missed[0].saved, false);
  assert.equal(m.missed[1].saved, true);
  // epoch 시각은 보내지 않음 (판 시작 뒤 초만)
  assert.ok(m.missed.every((x) => !('t' in x) && !('covered' in x)));
  assert.match(metricsSummary(m), /K 덮음 1\/4/);
});

test('놓친 시점은 30개까지만', () => {
  const m = buildMatchMetrics({
    game: { id: 'g', process: 'screen', startAt: T0 * 1000, endAt: (T0 + 60) * 1000 },
    ka: { source: 'shape', intervals: 0, dropped: {}, increments: Array.from({ length: 50 }, (_, i) => inc('A', i, false)) },
    tags: [],
    clips: [],
    minPvpScore: 0,
  });
  assert.equal(m.a.total, 50);
  assert.equal(m.missed.length, 30);
  assert.equal(m.practice, false);
});

test('보내는 비율: 놓친 판은 항상, 전부 덮은 판은 25%, 연습 모드는 안 보냄', () => {
  const make = (increments, practice = false) =>
    buildMatchMetrics({
      game: { id: 'g', process: 'screen', startAt: T0 * 1000, endAt: (T0 + 600) * 1000, practice },
      ka: { source: 'templates', intervals: 1, dropped: {}, increments },
      tags: [tag(1)],
      clips: [],
      minPvpScore: 0.5,
    });
  assert.equal(sampleRateFor(make([inc('K', 100, true), inc('A', 300, false)])), 1); // 어시만 놓쳐도
  assert.equal(sampleRateFor(make([inc('K', 100, true), inc('A', 100, true)])), 0.25);
  assert.equal(sampleRateFor(make([])), 0.25); // 킬·어시 없는 판
  assert.equal(sampleRateFor(make([inc('K', 100, false)], true)), 0); // 연습 모드는 놓쳐도 안 보냄
});
