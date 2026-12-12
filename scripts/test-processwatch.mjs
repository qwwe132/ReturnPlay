// 게임 프로세스 감시(src/main/processWatch.ts) 단위 테스트: 게임이 떠 있는 동안은 tasklist 를 띄우지 않고 PID 만 본다.
// 실행: node scripts/test-processwatch.mjs   (실제 tasklist·프로세스는 쓰지 않는다)
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const dir = mkdtempSync(path.join(tmpdir(), 'processwatch-test-'));
const out = path.join(dir, 'pw.mjs');
await build({ entryPoints: ['src/main/processWatch.ts'], outfile: out, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' });
const { ProcessWatcher, parseTasklist, pidState } = await import(pathToFileURL(out).href);
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('tasklist CSV 에서 이름과 PID 를 읽는다', () => {
  const m = parseTasklist('"System Idle Process","0","Services","0","8 K"\r\n"EternalReturn.exe","12345","Console","1","2,345,678 K"\r\n\r\n');
  assert.equal(m.get('eternalreturn.exe'), 12345);
  assert.equal(m.get('system idle process'), 0);
  assert.equal(m.size, 2);
});

test('내 프로세스는 살아 있고, 없는 PID 는 없다고 본다', () => {
  assert.equal(pidState(process.pid), 'alive');
  assert.equal(pidState(0x7ffffff0), 'gone');
});

/** 가짜 목록·PID 상태로 감시를 돌린다 */
function watcher(o = {}) {
  const w = { lists: 0, pidChecks: 0, game: new Map([['eternalreturn.exe', 100]]), pid: 'alive', events: [] };
  w.watch = new ProcessWatcher({
    names: () => ['EternalReturn.exe'],
    intervalMs: 20,
    exitGraceMs: 60,
    fullCheckMs: o.fullCheckMs ?? 10_000,
    list: async () => (w.lists++, new Map(w.game)),
    pidState: () => (w.pidChecks++, w.pid),
  });
  w.watch.on('start', (n) => w.events.push(`start ${n}`));
  w.watch.on('stop', () => w.events.push('stop'));
  return w;
}

test('게임이 떠 있는 동안은 목록을 다시 읽지 않고 PID 만 확인한다', async () => {
  const w = watcher();
  w.watch.start();
  await sleep(200);
  assert.deepEqual(w.events, ['start EternalReturn.exe']);
  assert.equal(w.lists, 1);
  assert.ok(w.pidChecks >= 5);
  w.watch.stop();
});

test('PID 가 사라지면 바로 목록으로 확인하고, 여유 시간 뒤 종료로 본다', async () => {
  const w = watcher();
  w.watch.start();
  await sleep(60);
  w.pid = 'gone';
  w.game.clear();
  await sleep(200);
  assert.deepEqual(w.events, ['start EternalReturn.exe', 'stop']);
  w.watch.stop();
});

test('PID 는 사라졌지만 게임이 다시 떠 있으면(재실행) 종료로 보지 않고 새 PID 를 따라간다', async () => {
  const w = watcher();
  w.watch.start();
  await sleep(60);
  w.pid = 'gone';
  w.game.set('eternalreturn.exe', 200);
  await sleep(50);
  w.pid = 'alive';
  await sleep(150);
  assert.deepEqual(w.events, ['start EternalReturn.exe']);
  w.watch.stop();
});

test('권한이 없어 PID 를 알 수 없으면(관리자 권한 게임) 매번 목록으로 확인한다', async () => {
  const w = watcher();
  w.pid = 'unknown';
  w.watch.start();
  await sleep(200);
  assert.ok(w.lists >= 5, `목록 확인 ${w.lists}번`);
  assert.deepEqual(w.events, ['start EternalReturn.exe']);
  w.game.clear();
  await sleep(200);
  assert.deepEqual(w.events, ['start EternalReturn.exe', 'stop']);
  w.watch.stop();
});

test('PID 가 살아 있다고 나와도 정해 둔 시간마다 목록으로 다시 확인한다 (PID 재사용 대비)', async () => {
  const w = watcher({ fullCheckMs: 60 });
  w.watch.start();
  await sleep(100);
  w.game.clear(); // 게임은 꺼졌는데 같은 PID 를 다른 프로그램이 쓰는 경우
  await sleep(300);
  assert.deepEqual(w.events, ['start EternalReturn.exe', 'stop']);
  w.watch.stop();
});
