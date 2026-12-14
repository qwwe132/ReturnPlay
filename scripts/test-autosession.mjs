// 게임 감시(src/main/autoSession.ts) 단위 테스트: 게임 도중 녹화가 꺼졌을 때 다시 준비하는 흐름.
// 실행: node scripts/test-autosession.mjs   (실제 게임·녹화 프로그램은 쓰지 않는다)
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import assert from 'node:assert/strict';

const dir = mkdtempSync(path.join(tmpdir(), 'autosession-test-'));
const out = path.join(dir, 'auto.mjs');
await build({ entryPoints: ['src/main/autoSession.ts'], outfile: out, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' });
const { AutoSession, MAX_RECOVERIES } = await import(pathToFileURL(out).href);
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 가짜 녹화 프로그램·감지기로 게임 감시를 만든다. failConnects = 앞으로 실패할 연결 횟수 */
function setup() {
  const rec = new EventEmitter();
  Object.assign(rec, {
    status: { connected: false, bufferActive: false },
    bufferStartedByApp: false,
    failConnects: 0,
    connects: 0,
    async startBuffer() {
      rec.status = { ...rec.status, bufferActive: true };
    },
    async stopBuffer() {
      rec.status = { ...rec.status, bufferActive: false };
    },
    async disconnect() {
      rec.status = { connected: false, bufferActive: false };
    },
    /** 녹화 프로그램이 죽고 스스로 되살리기도 실패한 상황 */
    die() {
      rec.status = { connected: false, bufferActive: false, error: '죽음' };
      rec.emit('restart-failed');
    },
  });
  const notices = [];
  const auto = new AutoSession({
    store: { settings: { autoGame: true, detectEnabled: true, gameProcess: 'EternalReturn.exe', stopBufferOnGameExit: true } },
    recorder: rec,
    detector: { start() {}, async stop() {}, async flush() {} },
    clips: { async flushAll() {} },
    connect: async () => {
      rec.connects++;
      if (rec.failConnects > 0) {
        rec.failConnects--;
        rec.status = { connected: false, bufferActive: false, error: '시작 실패' };
      } else rec.status = { ...rec.status, connected: true };
      return rec.status;
    },
    retryMs: [20, 20],
  });
  auto.on('notice', (n) => notices.push(n.message));
  const start = () => auto.watcher.emit('start', 'EternalReturn.exe');
  const stop = () => auto.watcher.emit('stop');
  return { auto, rec, notices, start, stop };
}

test('게임 시작: 녹화 준비가 실패해도 간격을 두고 다시 해서 켠다', async () => {
  const { auto, rec, start } = setup();
  rec.failConnects = 1;
  start();
  await sleep(80);
  assert.equal(auto.status.phase, 'detecting');
  assert.equal(rec.status.bufferActive, true);
  assert.equal(rec.connects, 2);
});

test('게임 도중 녹화가 꺼지고 되살리기도 실패: 게임 감시가 다시 준비한다', async () => {
  const { auto, rec, notices, start } = setup();
  start();
  await sleep(20);
  assert.equal(auto.status.phase, 'detecting');
  rec.failConnects = 1; // 첫 재시도는 실패, 다음에 성공
  rec.die();
  await sleep(10);
  assert.notEqual(auto.status.phase, 'detecting');
  await sleep(80);
  assert.equal(auto.status.phase, 'detecting');
  assert.equal(auto.status.game, 'EternalReturn.exe');
  assert.equal(rec.status.bufferActive, true);
  assert.ok(notices.includes('녹화를 다시 시작했습니다'));
});

test('끝까지 안 되면 오류 상태로 남고, 게임이 꺼지면 대기로 돌아간다', async () => {
  const { auto, rec, start, stop } = setup();
  start();
  await sleep(20);
  rec.failConnects = 99;
  rec.die();
  await sleep(120);
  assert.equal(auto.status.phase, 'error');
  assert.equal(rec.connects, 1 + 3); // 처음 1번 + (바로 1번 + 재시도 2번)
  stop();
  await sleep(20);
  assert.equal(auto.status.phase, 'waiting');
});

test('게임이 꺼져 있으면 되살리지 않는다', async () => {
  const { auto, rec } = setup();
  rec.die();
  await sleep(40);
  assert.equal(rec.connects, 0);
  assert.equal(auto.status.phase, 'off');
});

test(`한 게임에서 ${MAX_RECOVERIES}번까지만 되살린다`, async () => {
  const { auto, rec, notices, start } = setup();
  start();
  await sleep(20);
  for (let i = 0; i < MAX_RECOVERIES; i++) {
    rec.die();
    await sleep(20);
    assert.equal(auto.status.phase, 'detecting', `${i + 1}번째 되살리기`);
  }
  const before = rec.connects;
  rec.die();
  await sleep(40);
  assert.equal(rec.connects, before);
  assert.equal(auto.status.phase, 'error');
  assert.ok(notices.some((m) => m.includes('더 다시 시작하지 않습니다')));
});

test('되살리는 중에 게임이 꺼졌다 다시 켜지면 새 게임의 준비가 막히지 않는다', async () => {
  const { auto, rec, start, stop } = setup();
  start();
  await sleep(20);
  rec.failConnects = 1;
  rec.die(); // 재시도 대기(20ms)에 들어감
  await sleep(5);
  stop();
  await sleep(5);
  start();
  await sleep(100);
  assert.equal(auto.status.phase, 'detecting');
  assert.equal(rec.status.bufferActive, true);
});
