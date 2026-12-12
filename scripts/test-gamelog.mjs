// 게임 로그 → 판별 실험체(src/main/gameLog.ts)·판 제목(src/shared/characters.ts) 단위 테스트. 파일은 임시 폴더만 쓴다.
// 실행: node scripts/test-gamelog.mjs
import { build } from 'esbuild';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const dir = mkdtempSync(path.join(tmpdir(), 'gamelog-test-'));
const load = async (entry, name) => {
  const out = path.join(dir, name);
  await build({ entryPoints: [entry], outfile: out, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' });
  return import(pathToFileURL(out).href);
};
const { parseGameLog, characterFor, readGameLog, lobbyReturnAfter, inPracticeAt, GameLogTail } = await load('src/main/gameLog.ts', 'gamelog.mjs');
const { characterName, gameTitle, countsFromEngagements, CHARACTER_NAMES } = await load('src/shared/characters.ts', 'chars.mjs');
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

// 2026-12-08~09 실제 Player.log 에서 뽑은 줄 (PC 이름만 바꿈). 시각은 현지 시각.
const L = (ts, where, msg) => `[INFO][PC][${ts}][1][${where}] ${msg}`;
const LOG = [
  L('2026-12-08 22:49:20,264', 'ChannelServerService:OnReceiveMatchingUpdate:569', '[OnReceiveMatchingUpdate] matchingNotification : StartMatching'),
  L('2026-12-08 22:52:27,001', 'GameClient:Init:232', '[GameClient] battleTokenKey: , host: 0.0.0.0, userId: 1'),
  L('2026-12-08 22:52:40,596', 'ItemGuide:UpdateGuide:54', '[InitGuide] Start Load Guide. CharacterCode(89))'),
  L('2026-12-08 23:07:14,000', 'GameClient:Init:232', '[GameClient] battleTokenKey: , host: 0.0.0.0, userId: 1'),
  L('2026-12-08 23:07:27,349', 'ItemGuide:UpdateGuide:54', '[InitGuide] Start Load Guide. CharacterCode(46))'),
  L('2026-12-08 23:34:11,802', 'GameClient:InitTester:265', '[GameClient] standalone: True, host: localhost:1, userId: 1'),
  L('2026-12-08 23:34:15,177', 'ItemGuide:UpdateGuide:54', '[InitGuide] Start Load Guide. CharacterCode(70))'),
  L('2026-12-08 23:36:39,176', 'ItemGuide:UpdateGuide:54', '[InitGuide] Start Load Guide. CharacterCode(18))'),
  L('2026-12-08 23:41:32,394', 'ItemGuide:UpdateGuide:54', '[InitGuide] Start Load Guide. CharacterCode(48))'),
  'Some stack trace line without header',
  L('2026-12-08 23:50:25,000', 'GameClient:Init:232', '[GameClient] battleTokenKey: , host: 0.0.0.0, userId: 1'),
  L('2026-12-08 23:50:39,736', 'ItemGuide:UpdateGuide:54', '[InitGuide] Start Load Guide. CharacterCode(44))'),
  L('2026-12-08 23:59:40,531', 'GameResultTeamPlayerSlot:SetComplimentBtn:104', 'ResultPreMadeTeamMember ObjectId: 1317, nickname: x'),
  L('2026-12-09 00:01:30,000', 'GameClient:Init:232', '[GameClient] battleTokenKey: , host: 0.0.0.0, userId: 1'),
  L('2026-12-09 00:01:40,368', 'ItemGuide:UpdateGuide:54', '[InitGuide] Start Load Guide. CharacterCode(44))'),
].join('\r\n');
const at = (s) => new Date(s.replace(' ', 'T')).getTime(); // 현지 시각
const events = parseGameLog(LOG);

test('로그 줄을 접속·연습·실험체 선택으로 읽는다', () => {
  assert.equal(events.filter((e) => e.kind === 'battle').length, 4);
  assert.equal(events.filter((e) => e.kind === 'practice').length, 1);
  assert.deepEqual(events.filter((e) => e.kind === 'pick').map((e) => e.code), [89, 46, 70, 18, 48, 44, 44]);
  assert.equal(events[0].t, at('2026-12-08 22:52:27.001'));
});

test('실제 판 시작·끝(앱 기록)에 맞는 실험체를 고른다', () => {
  // 앱이 기록한 판: 22:53:33~23:04:15, 23:08:41~23:27:32, 23:50:58~23:59:40, 00:03:38~00:22:48
  assert.deepEqual(characterFor(events, at('2026-12-08 22:53:33'), at('2026-12-08 23:04:15')), { code: 89, practice: false });
  assert.deepEqual(characterFor(events, at('2026-12-08 23:08:41'), at('2026-12-08 23:27:32')), { code: 46, practice: false });
  assert.deepEqual(characterFor(events, at('2026-12-08 23:50:58'), at('2026-12-08 23:59:40')), { code: 44, practice: false });
  assert.deepEqual(characterFor(events, at('2026-12-09 00:03:38'), at('2026-12-09 00:22:48')), { code: 44, practice: false });
});

test('연습 모드는 판 끝 전 마지막으로 바꾼 실험체', () => {
  assert.deepEqual(characterFor(events, at('2026-12-08 23:34:15'), at('2026-12-08 23:42:19')), { code: 48, practice: true });
});

test('진행 중인 판(endAt null)도 시작 무렵 기록으로 채운다', () => {
  assert.deepEqual(characterFor(events, at('2026-12-08 22:53:33'), null), { code: 89, practice: false });
});

test('근처에 로그가 없으면 null (오래전 판, 로그 없음)', () => {
  assert.equal(characterFor(events, at('2026-12-08 19:24:26'), at('2026-12-08 19:44:33')), null);
  assert.equal(characterFor([], at('2026-12-08 22:53:33'), null), null);
});

test('다음 판 접속 기록이 지난 판 실험체를 가져가지 않는다', () => {
  // 23:07 판은 46 — 22:52 의 89 가 섞이면 안 됨
  assert.equal(characterFor(events, at('2026-12-08 23:08:41'), at('2026-12-08 23:27:32')).code, 46);
});

test('로그 폴더에서 Player-prev.log + Player.log 를 함께 읽는다', () => {
  const logDir = path.join(dir, 'er');
  mkdirSync(logDir, { recursive: true });
  const lines = LOG.split(/\r?\n/);
  writeFileSync(path.join(logDir, 'Player-prev.log'), lines.slice(0, 5).join('\n'));
  writeFileSync(path.join(logDir, 'Player.log'), lines.slice(5).join('\n'));
  assert.equal(readGameLog(logDir).length, events.length);
  assert.deepEqual(readGameLog(path.join(dir, 'none')), []);
});

// 2026-12-10 연습 모드 판의 실제 줄 (판 시작 접속 → 로비 복귀)
const PRACTICE = [
  L('2026-12-10 23:01:40,321', 'LobbyClient:Start:73', '[PROFILE TIME][LOBBY]'),
  L('2026-12-10 23:03:34,227', 'LoadingView:Show:195', '[PROFILE TIME][LOADING][GAME]'),
  L('2026-12-10 23:03:40,727', 'GameClient:InitTester:265', '[GameClient] standalone: True, host: localhost:36947, userId: 1, nickname: x'),
  L('2026-12-10 23:03:44,215', 'ItemGuide:UpdateGuide:54', '[InitGuide] Start Load Guide. CharacterCode(35))'),
  L('2026-12-10 23:07:50,633', 'LoadingView:Show:136', '[PROFILE TIME][LOADING][LOBBY]'),
  L('2026-12-10 23:07:59,068', 'LobbyClient:Start:73', '[PROFILE TIME][LOBBY]'),
].join('\r\n');

test('로비 복귀 로딩([LOADING][LOBBY])만 lobby 로 읽고, 게임 시작 시 로비 진입은 무시', () => {
  const ev = parseGameLog(PRACTICE);
  assert.deepEqual(ev.map((e) => e.kind), ['practice', 'pick', 'lobby']);
  assert.equal(ev[2].t, at('2026-12-10 23:07:50.633'));
});

test('판 시작 뒤 첫 로비 복귀를 판 끝으로 (판 전 로비 복귀는 무시)', () => {
  const ev = parseGameLog([L('2026-12-10 22:48:32,596', 'LoadingView:Show:136', '[PROFILE TIME][LOADING][LOBBY]'), PRACTICE].join('\n'));
  assert.equal(lobbyReturnAfter(ev, at('2026-12-10 23:04:00')), at('2026-12-10 23:07:50.633'));
  assert.equal(lobbyReturnAfter(ev, at('2026-12-10 23:08:00')), null);
  // 로비 복귀 기록이 실험체 판단의 접속 기록으로 섞이지 않는다
  assert.deepEqual(characterFor(ev, at('2026-12-10 23:04:00'), at('2026-12-10 23:07:00')), { code: 35, practice: true });
});

test('연습 모드 안인지: 연습 접속 ~ 로비 복귀 사이만 true, 바로 이어진 일반 판·모르는 때는 false', () => {
  // 2026-12-12 실제 순서: 일반 판 끝 → 연습 → 로비 → 일반 판
  const ev = parseGameLog([
    L('2026-12-12 14:54:10,043', 'GameClient:Init:232', '[GameClient] battleTokenKey: , host: 0.0.0.0, userId: 1'),
    L('2026-12-12 15:13:36,825', 'LoadingView:Show:136', '[PROFILE TIME][LOADING][LOBBY]'),
    L('2026-12-12 15:14:34,958', 'GameClient:InitTester:265', '[GameClient] standalone: True, host: localhost:36947, userId: 1'),
    L('2026-12-12 15:14:38,006', 'ItemGuide:UpdateGuide:54', '[InitGuide] Start Load Guide. CharacterCode(86))'),
    L('2026-12-12 15:16:12,531', 'LoadingView:Show:136', '[PROFILE TIME][LOADING][LOBBY]'),
    L('2026-12-12 15:18:11,288', 'GameClient:Init:232', '[GameClient] battleTokenKey: , host: 0.0.0.0, userId: 1'),
  ].join('\r\n'));
  assert.equal(inPracticeAt(ev, at('2026-12-12 14:40:00')), false); // 접속 기록 전 = 모름
  assert.equal(inPracticeAt(ev, at('2026-12-12 15:13:10')), false);
  for (const t of ['15:15:00', '15:15:38', '15:16:03']) assert.equal(inPracticeAt(ev, at(`2026-12-12 ${t}`)), true); // 잘못 저장됐던 클립 3개
  assert.equal(inPracticeAt(ev, at('2026-12-12 15:16:30')), false);
  assert.equal(inPracticeAt(ev, at('2026-12-12 15:19:43')), false);
  assert.equal(inPracticeAt([], Date.now()), false);
});

test('GameLogTail: 새로 붙은 줄만, 줄 중간은 다음 번에, 파일이 줄면 처음부터', () => {
  const logDir = path.join(dir, 'tail');
  mkdirSync(logDir, { recursive: true });
  const file = path.join(logDir, 'Player.log');
  const lines = PRACTICE.split('\r\n');
  writeFileSync(file, lines.slice(0, 4).join('\r\n') + '\r\n');
  const tail = new GameLogTail(file);
  assert.deepEqual(tail.read().map((e) => e.kind), ['practice', 'pick']);
  assert.deepEqual(tail.read(), []);
  // 로비 줄이 반쯤만 써진 상태 → 아직 없음, 마저 써지면 나옴
  const half = Math.floor(lines[4].length / 2);
  writeFileSync(file, lines.slice(0, 4).join('\r\n') + '\r\n' + lines[4].slice(0, half));
  assert.deepEqual(tail.read(), []);
  writeFileSync(file, lines.join('\r\n') + '\r\n');
  assert.deepEqual(tail.read().map((e) => e.kind), ['lobby']);
  // 게임을 다시 켬 → 새 로그(더 작음)
  writeFileSync(file, lines[4] + '\r\n');
  assert.deepEqual(tail.read().map((e) => e.kind), ['lobby']);
  assert.deepEqual(new GameLogTail(path.join(dir, 'none', 'Player.log')).read(), []);
});

test('실험체 이름: 직접 정한 이름 > 번호별 이름 > 표 > 실험체 #번호', () => {
  assert.equal(CHARACTER_NAMES[18], '쇼이치');
  assert.equal(characterName({ character: 18 }, undefined), '쇼이치');
  assert.equal(characterName({ character: 89 }, undefined), '크레이버');
  assert.equal(characterName({ character: 93 }, undefined), '실험체 #93');
  assert.equal(characterName({ character: 93 }, { 93: '새 실험체' }), '새 실험체');
  assert.equal(characterName({ character: 18, characterName: '직접' }, { 18: '번호' }), '직접');
  assert.equal(characterName({}, undefined), null);
  assert.equal(characterName(undefined, undefined), null);
});

test('판 제목은 "실험체 TK n K n" (판 번호 없음, 모르는 값은 뺌)', () => {
  assert.equal(gameTitle('쇼이치', 5, 3), '쇼이치 TK 3 K 5');
  assert.equal(gameTitle('쇼이치', 0, 0), '쇼이치 TK 0 K 0');
  assert.equal(gameTitle(null, 2, 4), '실험체 미확인 TK 4 K 2');
  assert.equal(gameTitle('띠아', undefined, undefined, true), '연습 띠아');
  assert.doesNotMatch(gameTitle('쇼이치', 1, 1), /판/);
});

test('HUD 값이 없을 때 교전 기록으로 킬 수 근사 (같은 교전은 한 번)', () => {
  const e1 = { start: 1, kDelta: 1, tkDelta: 2 };
  const e2 = { start: 2, kDelta: 0, tkDelta: 1 };
  assert.deepEqual(countsFromEngagements([{ engagements: [e1] }, { engagements: [e1, e2] }]), { kills: 1, teamKills: 3 });
  assert.deepEqual(countsFromEngagements([{ engagements: [] }, {}]), {});
});

test('숫자 본보기가 없어 TK 를 못 읽은 판은 TK 를 빼고 K 만 (TK 0 으로 표시하지 않음)', () => {
  const noTpl = (start, kDelta) => ({ start, kDelta, tkDelta: 0, countersAvailable: false });
  const est = countsFromEngagements([{ engagements: [noTpl(1, 1), noTpl(2, 2)] }]);
  assert.deepEqual(est, { kills: 3 });
  assert.equal(gameTitle('쇼이치', est.kills, est.teamKills), '쇼이치 K 3');
  // 한 교전이라도 판독 가능했으면 TK 표시
  assert.deepEqual(countsFromEngagements([{ engagements: [noTpl(1, 1), { start: 2, kDelta: 1, tkDelta: 2, countersAvailable: true }] }]), { kills: 2, teamKills: 2 });
});
