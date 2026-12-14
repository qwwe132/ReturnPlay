// 새 버전 알림의 버전 비교·릴리스 고르기(src/main/updateCheck.ts)와 앱 안 업데이트의 받기·검증(src/main/updateDownload.ts) 단위 테스트.
// 바깥 네트워크는 쓰지 않는다 (받기는 이 PC 안에 잠깐 띄운 서버로).
// 실행: node scripts/test-update.mjs
import { build } from 'esbuild';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { installerName, releaseBlocked } from './buildInfo.mjs';

const dir = mkdtempSync(path.join(tmpdir(), 'update-test-'));
const out = path.join(dir, 'update.mjs');
await build({ entryPoints: ['src/main/updateCheck.ts'], outfile: out, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' });
const { parseVersion, compareVersions, pickLatest, pickInstaller, isReleasePage, checkForUpdate } = await import(pathToFileURL(out).href);
const dlOut = path.join(dir, 'download.mjs');
await build({ entryPoints: ['src/main/updateDownload.ts'], outfile: dlOut, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' });
const { downloadInstaller, cleanInstallers, fileSha256 } = await import(pathToFileURL(dlOut).href);
const infoOut = path.join(dir, 'info.mjs');
await build({ entryPoints: ['src/shared/appInfo.ts'], outfile: infoOut, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' });
const { versionLabel } = await import(pathToFileURL(infoOut).href);
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

const realFetch = globalThis.fetch;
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

// ---------- 앱 안 업데이트 ----------
const dl = (v, name = `ReturnPlay-Setup-${v}.exe`) => `https://github.com/qwwe132/ReturnPlay/releases/download/v${v}/${name}`;
const SHA = 'a'.repeat(64);
const asset = (v, extra = {}) => ({ name: `ReturnPlay-Setup-${v}.exe`, size: 200 * 1024 * 1024, digest: `sha256:${SHA}`, browser_download_url: dl(v), ...extra });

test('설치 파일 고르기: 이름·주소·크기·해시가 모두 맞는 공개용 파일만', () => {
  const ok = { name: 'ReturnPlay-Setup-0.6.1.exe', url: dl('0.6.1'), size: 200 * 1024 * 1024, sha256: SHA };
  assert.deepEqual(pickInstaller({ assets: [{ name: 'notes.txt' }, asset('0.6.1')] }, '0.6.1'), ok);
  const none = (assets) => assert.equal(pickInstaller({ assets }, '0.6.1'), null, JSON.stringify(assets)?.slice(0, 120));
  none(undefined);
  none([]);
  none([asset('0.6.1', { name: 'ReturnPlay-Setup-0.6.1-test-1a2b3c4.exe' })]); // 시험용
  none([asset('0.6.0')]); // 다른 버전 파일
  none([asset('0.6.1', { digest: undefined })]);
  none([asset('0.6.1', { digest: 'sha256:' + 'A'.repeat(64) })]);
  none([asset('0.6.1', { digest: 'md5:' + SHA })]);
  none([asset('0.6.1', { size: 1000 })]);
  none([asset('0.6.1', { size: '많음' })]);
  none([asset('0.6.1', { browser_download_url: 'https://evil.example/ReturnPlay-Setup-0.6.1.exe' })]);
  none([asset('0.6.1', { browser_download_url: dl('0.6.1').replace('ReturnPlay/', 'ReturnPlayX/') })]);
  none([asset('0.6.1', { browser_download_url: dl('0.6.0', 'ReturnPlay-Setup-0.6.1.exe') })]); // 다른 태그 아래
  assert.equal(pickInstaller({ assets: [asset('0.6.1')] }, 'latest'), null);
});

test('가장 높은 릴리스에 설치 파일이 있으면 같이 돌려줌', () => {
  const got = pickLatest([rel('v0.6.0', { assets: [asset('0.6.0')] }), rel('v0.6.1', { assets: [asset('0.6.1')] })]);
  assert.equal(got.version, '0.6.1');
  assert.equal(got.installer.url, dl('0.6.1'));
  assert.equal(pickLatest([rel('v0.6.1', { assets: [asset('0.6.1', { digest: null })] })]).installer, undefined);
});

test('받기: 크기·SHA-256 이 맞을 때만 파일이 남음', async (t) => {
  // 앞 검사가 fetch 를 여러 번 바꿔 끼워, 검사가 끝나도 가짜가 남아 있을 수 있다
  globalThis.fetch = realFetch;
  const body = randomBytes(300_000);
  const sha256 = createHash('sha256').update(body).digest('hex');
  let hits = 0;
  const server = http.createServer((req, res) => {
    hits++;
    if (req.url === '/moved') return res.writeHead(302, { Location: '/file' }).end();
    if (req.url === '/missing') return res.writeHead(404).end();
    if (req.url === '/short') {
      // 길이는 맞다고 하고 중간에 끊는다
      res.writeHead(200, { 'Content-Length': body.length });
      res.write(body.subarray(0, 1000));
      return setTimeout(() => res.destroy(), 50);
    }
    if (req.url === '/other') return res.writeHead(200, { 'Content-Length': body.length }).end(randomBytes(body.length));
    res.writeHead(200, { 'Content-Length': body.length }).end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const make = (p, extra = {}) => ({ name: 'ReturnPlay-Setup-9.9.9.exe', url: base + p, size: body.length, sha256, ...extra });
  const work = () => mkdtempSync(path.join(dir, 'dl-'));
  const files = (d) => readdirSync(d);

  // 정상: 진행률이 끝까지 오고, 파일 내용이 같음
  let d = work();
  const seen = [];
  const file = await downloadInstaller(make('/file'), d, { onProgress: (r, total) => seen.push([r, total]) });
  assert.equal(path.basename(file), 'ReturnPlay-Setup-9.9.9.exe');
  assert.ok(readFileSync(file).equals(body));
  assert.equal(await fileSha256(file), sha256);
  assert.deepEqual(seen.at(-1), [body.length, body.length]);
  assert.deepEqual(files(d), ['ReturnPlay-Setup-9.9.9.exe']);

  // 이미 받아 둔 같은 파일은 다시 받지 않음
  const before = hits;
  assert.equal(await downloadInstaller(make('/file'), d), file);
  assert.equal(hits, before);
  // 받아 둔 파일이 바뀌어 있으면(해시 다름) 다시 받음
  writeFileSync(file, randomBytes(body.length));
  await downloadInstaller(make('/file'), d);
  assert.ok(readFileSync(file).equals(body));

  // 다른 주소로 넘겨도 따라가서 받음 (GitHub 는 저장 서버로 넘김)
  d = work();
  assert.ok(readFileSync(await downloadInstaller(make('/moved'), d)).equals(body));

  // 실패하는 경우: 아무 파일도 남지 않음
  for (const [p, extra, why] of [
    ['/other', {}, /SHA-256/],
    ['/file', { sha256: 'b'.repeat(64) }, /SHA-256/],
    ['/file', { size: body.length + 1 }, /크기/],
    ['/file', { size: body.length - 1 }, /크기/],
    ['/missing', {}, /404/],
    ['/short', {}, /./],
  ]) {
    d = work();
    await assert.rejects(downloadInstaller(make(p, extra), d), why, p);
    assert.deepEqual(files(d), [], `${p} 뒤에 파일이 남음`);
  }

  // 받는 도중 취소
  d = work();
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(downloadInstaller(make('/file'), d, { signal: ac.signal }));
  assert.deepEqual(files(d), []);
});

test('받아 둔 설치 파일 정리: 남길 것만 남기고, 다른 파일은 건드리지 않음', async () => {
  const d = mkdtempSync(path.join(dir, 'clean-'));
  for (const n of ['ReturnPlay-Setup-0.6.0.exe', 'ReturnPlay-Setup-0.6.1.exe', 'ReturnPlay-Setup-0.6.1.exe.part', 'notes.txt', 'other.exe']) writeFileSync(path.join(d, n), 'x');
  await cleanInstallers(d, 'ReturnPlay-Setup-0.6.1.exe');
  assert.deepEqual(readdirSync(d).sort(), ['ReturnPlay-Setup-0.6.1.exe', 'notes.txt', 'other.exe']);
  await cleanInstallers(d);
  assert.deepEqual(readdirSync(d).sort(), ['notes.txt', 'other.exe']);
  await cleanInstallers(path.join(d, '없는 폴더')); // 예외 없이 넘어감
  assert.ok(existsSync(d));
});
