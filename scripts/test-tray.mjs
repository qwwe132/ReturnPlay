// 트레이 아이콘 상태(src/main/trayState.ts) 단위 테스트: 대기 / 녹화 중 / 문제
// 실행: node scripts/test-tray.mjs
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const dir = mkdtempSync(path.join(tmpdir(), 'tray-test-'));
const out = path.join(dir, 'tray.mjs');
await build({ entryPoints: ['src/main/trayState.ts'], outfile: out, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' });
const { trayState, BLACK_PROBLEM_MS } = await import(pathToFileURL(out).href);
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

const base = (over = {}) => ({
  auto: { phase: 'waiting', game: null },
  recorder: { connected: false, connecting: false, bufferActive: false },
  detector: { running: false, feeding: false, fps: 0, countersAvailable: false },
  gameRunning: false,
  autoGame: true,
  autoStartBuffer: true,
  detectWanted: true,
  blackForMs: 0,
  ...over,
});
const playing = (over = {}) =>
  base({ auto: { phase: 'detecting', game: 'ER', inMatch: true }, recorder: { connected: true, connecting: false, bufferActive: true }, gameRunning: true, ...over });

test('게임 기다리는 중 = 대기', () => {
  const s = trayState(base());
  assert.equal(s.level, 'idle');
  assert.match(s.text, /게임 기다리는 중/);
});

test('게임 중 버퍼 켜짐 = 녹화 중', () => {
  assert.deepEqual(trayState(playing()), { level: 'rec', text: '녹화 중 — 판 진행 중, 교전 감지 중' });
});

test('게임 중인데 녹화 프로그램이 꺼짐 = 문제', () => {
  const s = trayState(playing({ recorder: { connected: false, connecting: false, bufferActive: false, error: '죽음' } }));
  assert.equal(s.level, 'problem');
  assert.match(s.text, /녹화 프로그램이 꺼져 있음 \(죽음\)/);
});

test('녹화 프로그램 켜는 중은 문제 아님', () => {
  const s = trayState(base({ auto: { phase: 'connecting', game: 'ER' }, recorder: { connected: false, connecting: true, bufferActive: false }, gameRunning: true }));
  assert.equal(s.level, 'idle');
});

test('게임 중 버퍼 꺼짐 = 문제', () => {
  const s = trayState(playing({ recorder: { connected: true, connecting: false, bufferActive: false } }));
  assert.equal(s.level, 'problem');
  assert.match(s.text, /리플레이 버퍼/);
});

test('까만 화면은 15초 넘게 이어져야 문제', () => {
  assert.equal(trayState(playing({ blackForMs: BLACK_PROBLEM_MS - 1 })).level, 'rec');
  assert.match(trayState(playing({ blackForMs: BLACK_PROBLEM_MS })).text, /까맣게/);
});

test('게임 감시 오류·감지 오류 = 문제', () => {
  assert.equal(trayState(base({ auto: { phase: 'error', game: null, message: '실패' } })).text, '문제: 실패');
  assert.match(trayState(playing({ detector: { running: false, feeding: false, fps: 0, countersAvailable: false, error: 'python 없음' } })).text, /교전 감지 오류/);
});

test('게임 감시를 끄고 버퍼 자동 시작이면 늘 녹화해야 함', () => {
  const off = base({ autoGame: false, auto: { phase: 'off', game: null } });
  assert.equal(trayState(off).level, 'problem');
  assert.equal(trayState({ ...off, autoStartBuffer: false }).level, 'idle');
});
