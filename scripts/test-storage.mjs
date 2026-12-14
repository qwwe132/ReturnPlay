// 저장공간 자동 정리 규칙(src/main/storagePolicy.ts)·감지 판정 리포트(src/main/feedbackReport.ts) 단위 테스트. 파일은 건드리지 않는다.
// 실행: node scripts/test-storage.mjs
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const dir = mkdtempSync(path.join(tmpdir(), 'storage-test-'));
const out = path.join(dir, 'policy.mjs');
await build({ entryPoints: ['src/main/storagePolicy.ts'], outfile: out, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' });
const { pickStorageVictims, GB } = await import(pathToFileURL(out).href);
const outR = path.join(dir, 'report.mjs');
await build({ entryPoints: ['src/main/feedbackReport.ts'], outfile: outR, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' });
const { buildFeedbackReport } = await import(pathToFileURL(outR).href);
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 9);
let n = 0;
/** daysAgo 일 전 클립. pvp=true 면 점수 있는 교전, false 면 사냥/불확실 */
function clip(daysAgo, { pvp = true, kept = false, file } = {}) {
  const id = `c${++n}`;
  const startAt = NOW - daysAgo * DAY;
  return {
    id,
    filePath: file ?? `D:/clips/${id}.mp4`,
    sourcePath: '',
    startAt,
    endAt: startAt + 60_000,
    duration: 60,
    markers: [],
    trimmed: true,
    kept,
    engagements: [{ score: pvp ? 0.8 : 0 }],
  };
}
const size1 = () => GB;
const policy = (o) => ({ limitBytes: 0, keepDays: 0, now: NOW, protectSince: NOW - DAY, ...o });
const ids = (v) => v.map((x) => x.clip.id);

test('둘 다 끄면 아무것도 지우지 않음', () => {
  assert.deepEqual(pickStorageVictims([clip(100), clip(50)], size1, policy({})), []);
});

test('보관 일수: 지난 것만, 보관 표시·최근 24시간 제외', () => {
  const old = clip(40);
  const oldKept = clip(40, { kept: true });
  const recent = clip(10);
  const v = pickStorageVictims([old, oldKept, recent], size1, policy({ keepDays: 30 }));
  assert.deepEqual(ids(v), [old.id]);
  assert.equal(v[0].reason, 'age');
});

test('용량 한도: 사냥/불확실 먼저, 그다음 오래된 PvP', () => {
  const pvpOld = clip(10);
  const huntNew = clip(5, { pvp: false });
  const pvpMid = clip(7);
  const pvpNew = clip(3);
  // 4GB → 한도 2GB: 사냥 1개 + 가장 오래된 PvP 1개
  const v = pickStorageVictims([pvpOld, huntNew, pvpMid, pvpNew], size1, policy({ limitBytes: 2 * GB }));
  assert.deepEqual(ids(v), [huntNew.id, pvpOld.id]);
  assert.ok(v.every((x) => x.reason === 'limit'));
});

test('용량 한도: 보관·최근 클립은 한도를 넘어도 남김', () => {
  const kept = clip(10, { kept: true });
  const fresh = clip(0.5);
  const old = clip(9);
  const v = pickStorageVictims([kept, fresh, old], size1, policy({ limitBytes: 1 * GB }));
  assert.deepEqual(ids(v), [old.id]); // 남은 2GB > 1GB 지만 더 지울 수 있는 게 없음
});

test('한도 이하면 지우지 않음', () => {
  assert.deepEqual(pickStorageVictims([clip(10), clip(9)], size1, policy({ limitBytes: 2 * GB })), []);
});

test('보관 일수로 지운 만큼 한도 계산에서 빠짐', () => {
  const a = clip(40);
  const b = clip(20);
  const c = clip(10);
  const v = pickStorageVictims([a, b, c], size1, policy({ keepDays: 30, limitBytes: 2 * GB }));
  assert.deepEqual(ids(v), [a.id]);
});

test('같은 파일을 쓰는 클립은 크기를 한 번만 셈', () => {
  const a = clip(10, { file: 'D:/clips/shared.mp4' });
  const b = clip(9, { file: 'D:/clips/shared.mp4' });
  const c = clip(8);
  // 실제 합계 2GB, 한도 1GB: 공유 파일은 두 클립을 다 지워야 줄어든다
  const v = pickStorageVictims([a, b, c], size1, policy({ limitBytes: 1 * GB }));
  assert.deepEqual(ids(v), [a.id, b.id]);
});

test('감지 판정을 남긴 클립은 자동 정리에서 빠짐', () => {
  const judged = clip(40, { pvp: false });
  judged.feedback = [{ kind: 'missed', at: judged.startAt + 10_000, createdAt: NOW }];
  const plain = clip(40, { pvp: false });
  const v = pickStorageVictims([judged, plain], size1, policy({ keepDays: 30, limitBytes: 1 }));
  assert.deepEqual(ids(v), [plain.id]);
});

test('판정 리포트: 종류별 개수·오탐 신호·놓친 교전 근처 감지', () => {
  const a = clip(1);
  a.filePath = 'C:\\Users\\someone\\Videos\\GameClips\\fight_a.mp4';
  a.engagements = [{ start: a.startAt + 5000, end: a.startAt + 15000, score: 0.5, signals: ['teammate_death'], kDelta: 0, aDelta: 0, tkDelta: 0, died: false, teammateDeaths: 1, teamCombatRatio: 0.2, countersAvailable: true }];
  a.feedback = [{ kind: 'reject', at: a.engagements[0].start, engStart: a.engagements[0].start, createdAt: NOW }];
  const b = clip(1, { pvp: false });
  b.engagements = [{ start: b.startAt + 5000, end: b.startAt + 12000, score: 0, signals: [], kDelta: 0, aDelta: 0, tkDelta: 0, died: false, teammateDeaths: 0, teamCombatRatio: 0, countersAvailable: true }];
  b.feedback = [{ kind: 'missed', at: b.startAt + 20_000, createdAt: NOW }];
  const games = [{ id: 'g', process: 'screen', startAt: a.startAt - 60_000, endAt: b.endAt + 60_000 }];
  const { report, md } = buildFeedbackReport([a, b], games, { appVersion: 't', generatedAt: NOW, minPvpScore: 0, detectFps: 2 });
  assert.equal(report.summary.reject, 1);
  assert.equal(report.summary.missed, 1);
  assert.deepEqual(report.summary.rejectSignals, { teammate_death: 1 });
  const rej = report.entries.find((e) => e.kind === 'reject');
  assert.equal(rej.engagement.score, 0.5);
  assert.equal(rej.offsetSec, 5);
  assert.equal(rej.game.id, 'g');
  const miss = report.entries.find((e) => e.kind === 'missed');
  assert.equal(miss.offsetSec, 20);
  assert.equal(miss.nearby.length, 1); // 사냥 클립의 0점 교전(5~12초)이 ±30초 안
  assert.match(md, /교전 아님 \(오탐\)/);
  assert.match(md, /놓친 교전/);
  // 남에게 보내는 파일이라 폴더 경로(윈도우 사용자명)가 없어야 함
  for (const e of report.entries) assert.doesNotMatch(e.clip.file, /[\\/]/);
  assert.equal(rej.clip.file, 'fight_a.mp4');
  assert.doesNotMatch(md + JSON.stringify(report), /Users|someone/);
});

// ---- store.json 읽기: 파일 없음과 읽기·해석 실패를 구분하고, 못 읽은 파일은 사본을 남긴다 (src/main/store.ts) ----
{
  const { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } = await import('node:fs');
  const noElectron = { name: 'electron', setup: (b) => (b.onResolve({ filter: /^electron$/ }, () => ({ path: 'e', namespace: 'e' })), b.onLoad({ filter: /.*/, namespace: 'e' }, () => ({ contents: "export const app = { getPath: () => '' }" }))) };
  const outS = path.join(dir, 'store.mjs');
  await build({ entryPoints: ['src/main/store.ts'], outfile: outS, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent', plugins: [noElectron] });
  const { readStoreFile } = await import(pathToFileURL(outS).href);
  const sdir = path.join(dir, 'userdata');
  mkdirSync(sdir);
  const file = path.join(sdir, 'store.json');

  test('store.json 이 없으면 첫 실행 — 사본을 만들지 않는다', () => {
    assert.deepEqual(readStoreFile(file), { state: 'missing' });
    assert.deepEqual(readdirSync(sdir), []);
  });

  test('정상 파일은 그대로 읽는다', () => {
    writeFileSync(file, JSON.stringify({ settings: { hotkey: 'F8' }, clips: [{ id: 'a' }], games: [] }));
    const r = readStoreFile(file);
    assert.equal(r.state, 'ok');
    assert.equal(r.raw.settings.hotkey, 'F8');
    assert.equal(r.raw.clips.length, 1);
    assert.deepEqual(readdirSync(sdir), ['store.json']);
  });

  for (const [name, text] of [['잘린 파일', '{"settings": {"hotkey": "F8"}, "clips": [{"id"'], ['빈 파일', ''], ['모양이 다른 내용', 'null'], ['배열', '[]']]) {
    test(`${name}: 못 읽음으로 알리고 원래 내용을 다른 이름으로 남긴다`, () => {
      writeFileSync(file, text);
      const r = readStoreFile(file, new Date(2026, 11, 13, 9, 5, 7));
      assert.equal(r.state, 'broken');
      assert.ok(r.reason);
      assert.equal(path.basename(r.backup), 'store.broken-20261213-090507.json');
      assert.equal(readFileSync(r.backup, 'utf8'), text);
      assert.equal(existsSync(file), true);
    });
  }

  // ---- store.json 쓰기 실패 (디스크 가득 참 등): 던지지 않고, 원래 파일을 지키고, 나중에 다시 쓴다 ----
  const { Store, writeStoreFile } = await import(pathToFileURL(outS).href);
  const { rmSync } = await import('node:fs');
  const wdir = path.join(dir, 'userdata-write');
  mkdirSync(wdir);
  const wfile = path.join(wdir, 'store.json');
  const tmp = `${wfile}.tmp`;
  // 임시 파일 자리에 폴더를 두면 열기가 실패한다 — 쓰기 실패를 흉내 낸다
  const block = () => mkdirSync(tmp);
  const unblock = () => rmSync(tmp, { recursive: true, force: true });

  test('쓰기 실패: 던지고, 원래 store.json 은 그대로 둔다', () => {
    writeStoreFile(wfile, '{"a":1}');
    assert.equal(readFileSync(wfile, 'utf8'), '{"a":1}');
    assert.equal(existsSync(tmp), false);
    block();
    assert.throws(() => writeStoreFile(wfile, '{"a":2}'));
    assert.equal(readFileSync(wfile, 'utf8'), '{"a":1}');
    unblock();
  });

  test('Store: 저장이 실패해도 던지지 않고 한 번만 알리며, 풀리면 밀린 내용까지 쓴다', () => {
    rmSync(wfile, { force: true });
    const st = new Store(wfile);
    const seen = [];
    st.onSaveState = (e) => seen.push(e ? 'fail' : 'ok');
    const g1 = st.startGame('EternalReturn.exe', 1000);
    assert.equal(st.savePending, false);
    block();
    // 판 끝 기록 — 0.4.0 에서 여기서 예외가 나 판 끝 처리가 끊겼다
    assert.ok(st.endGame(g1.id, 2000, 'test'));
    st.startGame('EternalReturn.exe', 3000);
    assert.equal(st.savePending, true);
    assert.deepEqual(seen, ['fail']);
    assert.equal(st.flush(), false);
    assert.deepEqual(seen, ['fail']);
    // 파일에는 실패 전 내용이 남아 있다
    assert.equal(JSON.parse(readFileSync(wfile, 'utf8')).games.length, 1);
    unblock();
    assert.equal(st.flush(), true);
    assert.equal(st.savePending, false);
    assert.deepEqual(seen, ['fail', 'ok']);
    const games = JSON.parse(readFileSync(wfile, 'utf8')).games;
    assert.equal(games.length, 2);
    assert.equal(games[0].endAt, 2000);
    assert.equal(existsSync(tmp), false);
  });
}
