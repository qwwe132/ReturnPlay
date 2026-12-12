// 새 버전 알림의 버전 비교·릴리스 고르기(src/main/updateCheck.ts) 단위 테스트. 네트워크는 쓰지 않는다.
// 실행: node scripts/test-update.mjs
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { installerName, releaseBlocked } from './buildInfo.mjs';

const dir = mkdtempSync(path.join(tmpdir(), 'update-test-'));
const out = path.join(dir, 'update.mjs');
await build({ entryPoints: ['src/main/updateCheck.ts'], outfile: out, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' });
const { parseVersion, compareVersions, pickLatest, isReleasePage, checkForUpdate } = await import(pathToFileURL(out).href);
const infoOut = path.join(dir, 'info.mjs');
await build({ entryPoints: ['src/shared/appInfo.ts'], outfile: infoOut, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' });
const { versionLabel } = await import(pathToFileURL(infoOut).href);
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

const page = (v) => `https://github.com/qwwe132/ReturnPlay/releases/tag/${v}`;
const rel = (tag, extra = {}) => ({ tag_name: tag, html_url: page(tag), draft: false, prerelease: true, ...extra });

test('버전 비교는 숫자 단위', () => {
  assert.ok(compareVersions('0.3.10', '0.3.9') > 0);
  assert.ok(compareVersions('0.4.0', '0.3.99') > 0);
  assert.ok(compareVersions('1.0.0', '0.99.99') > 0);
  assert.ok(compareVersions('0.3.4', '0.3.5') < 0);
  assert.equal(compareVersions('0.3.4', '0.3.4'), 0);
  assert.equal(compareVersions('v0.3.4', '0.3.4'), 0);
});

test('이상한 버전 모양은 무시', () => {
  for (const bad of ['0.3', '0.3.4-beta', '1.2.3.4', 'latest', '', null, undefined, 'v.1.2', ' 0.3.x']) assert.equal(parseVersion(bad), null, String(bad));
  assert.deepEqual(parseVersion('v0.3.10'), [0, 3, 10]);
  assert.equal(compareVersions('nightly', '0.3.4'), 0);
});

test('가장 높은 릴리스: Pre-release 포함, draft 제외, 이상한 태그 무시', () => {
  const list = [
    rel('v0.3.4'),
    rel('v0.3.10'),
    rel('v0.3.9', { prerelease: false }),
    rel('v0.9.0', { draft: true }),
    rel('v1.0.0-beta'),
    rel('nightly'),
    rel('0.5.0'), // v 없는 태그
    { tag_name: 'v0.8.0', html_url: 'https://evil.example/releases/v0.8.0', draft: false },
  ];
  assert.deepEqual(pickLatest(list), { version: '0.3.10', url: page('v0.3.10') });
});

test('응답이 배열이 아니거나 비면 null', () => {
  assert.equal(pickLatest({ message: 'API rate limit exceeded' }), null);
  assert.equal(pickLatest([]), null);
  assert.equal(pickLatest([null, 1, 'x']), null);
});

test('릴리스 페이지 주소 확인', () => {
  assert.ok(isReleasePage('https://github.com/qwwe132/ReturnPlay/releases/tag/v0.3.5'));
  assert.ok(!isReleasePage('https://github.com/qwwe132/ReturnPlay/issues/1'));
  assert.ok(!isReleasePage('https://github.com/qwwe132/ReturnPlayX/releases/tag/v1.0.0'));
  assert.ok(!isReleasePage('http://github.com/qwwe132/ReturnPlay/releases/tag/v0.3.5'));
  assert.ok(!isReleasePage(undefined));
});

test('버전 표시: 공개용으로 명시한 설치본만 번호만, 나머지는 시험용·개발판', () => {
  const b = { release: false, commit: '1a2b3c4', dirty: false };
  assert.equal(versionLabel('0.4.1', true, { ...b, release: true }), 'ReturnPlay 0.4.1');
  assert.equal(versionLabel('0.4.1', true, b), 'ReturnPlay 0.4.1 (시험용 1a2b3c4)');
  assert.equal(versionLabel('0.4.1', true, { ...b, dirty: true }), 'ReturnPlay 0.4.1 (시험용 1a2b3c4 + 수정)');
  assert.equal(versionLabel('0.4.1', true, { ...b, commit: '' }), 'ReturnPlay 0.4.1 (시험용)');
  assert.equal(versionLabel('0.4.1', false, { ...b, release: true }), 'ReturnPlay 0.4.1 (개발판 1a2b3c4)');
});

test('확인 결과: 새 버전 / 최신(null) / 확인 못 함(예외)', async (t) => {
  const reply = (body, ok = true) => t.mock.method(globalThis, 'fetch', async () => ({ ok, status: ok ? 200 : 403, json: async () => body }));
  reply([rel('v0.4.1')]);
  assert.equal((await checkForUpdate('0.4.0')).version, '0.4.1');
  assert.equal(await checkForUpdate('0.4.1'), null);
  reply([]);
  await assert.rejects(checkForUpdate('0.4.1'));
  reply({}, false);
  await assert.rejects(checkForUpdate('0.4.1'));
});

test('설치 파일 이름: 시험용은 -test-커밋, 공개용은 번호만. 공개용은 수정이 섞이면 막음', () => {
  const clean = { commit: '1a2b3c4', dirty: false };
  assert.equal(installerName('0.4.1', true, clean), 'ReturnPlay-Setup-0.4.1');
  assert.equal(installerName('0.4.1', false, clean), 'ReturnPlay-Setup-0.4.1-test-1a2b3c4');
  assert.equal(installerName('0.4.1', false, { ...clean, dirty: true }), 'ReturnPlay-Setup-0.4.1-test-1a2b3c4-dirty');
  assert.equal(installerName('0.4.1', false, { commit: '', dirty: false }), 'ReturnPlay-Setup-0.4.1-test');
  assert.equal(releaseBlocked(clean), null);
  assert.match(releaseBlocked({ ...clean, dirty: true }), /커밋하지 않은/);
  assert.ok(releaseBlocked({ commit: '', dirty: false }));
});
