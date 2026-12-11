// 새 버전 알림의 버전 비교·릴리스 고르기(src/main/updateCheck.ts) 단위 테스트. 네트워크는 쓰지 않는다.
// 실행: node scripts/test-update.mjs
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const dir = mkdtempSync(path.join(tmpdir(), 'update-test-'));
const out = path.join(dir, 'update.mjs');
await build({ entryPoints: ['src/main/updateCheck.ts'], outfile: out, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' });
const { parseVersion, compareVersions, pickLatest, isReleasePage } = await import(pathToFileURL(out).href);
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
