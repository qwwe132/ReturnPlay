// 클립 편집(src/main/clipEditor.ts, src/shared/clipEdit.ts) 검사 — ffmpeg 로 만든 작은 영상을 실제로 자르고 붙인 뒤 결과 파일을 다시 읽어 본다.
//   npm run test:edit            (NVENC 가 되는 PC 면 NVENC 와 CPU 둘 다)
// 시험 영상: 화면 위 흑백 칸 10개가 프레임 번호(2진수), 소리는 1초마다 0.1초 울리는 게임(440Hz) + 게임 외(1000Hz) + 마이크(2500Hz), 1번 트랙은 합본.
// 파일은 모두 임시 폴더에 만들고 지운다.
import { build } from 'esbuild';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';

const ffmpeg = createRequire(import.meta.url)('ffmpeg-static');
const dir = fs.mkdtempSync(path.join(tmpdir(), 'clipedit-test-'));
after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

const load = async (entry, name) => {
  const out = path.join(dir, name);
  await build({
    entryPoints: [entry],
    outfile: out,
    bundle: true,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
    plugins: [{ name: 'ffmpeg', setup: (b) => (b.onResolve({ filter: /^ffmpeg-static$/ }, () => ({ path: 'f', namespace: 'f' })), b.onLoad({ filter: /.*/, namespace: 'f' }, () => ({ contents: `export default ${JSON.stringify(ffmpeg)}` }))) }],
  });
  return import(pathToFileURL(out).href);
};
const { renderEdit, probeMedia, previewAudio, nvencAvailable, EditCancelled } = await load('src/main/clipEditor.ts', 'editor.mjs');
const { planOutput, soundsKnown, fightRange, saveBlockedBy, TRACKS_V3_SINCE } = await load('src/shared/clipEdit.ts', 'shared.mjs');

// ---------- 시험 영상 ----------
const run = (args) => execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { maxBuffer: 1 << 30 });
/** base: 프레임 번호 시작값 (어느 클립인지도 이걸로 구분) */
function makeClip(name, { seconds = 6, w = 640, h = 360, fps = 60, base = 0, tracks = 4 } = {}) {
  const file = path.join(dir, name);
  const cell = w / 10;
  const bits = `if(mod(floor((N+${base})/pow(2\\,floor(X/${cell})))\\,2)\\,235\\,16)`;
  const tone = (hz, gate) => `aevalsrc=0.2*sin(2*PI*${hz}*t)${gate ? '*lt(mod(t\\,1)\\,0.1)' : ''}:s=48000:d=${seconds}:c=stereo`.replace(/aevalsrc=(.*?):s=/, "aevalsrc='$1|$1':s=").replace(/\\,/g, ',');
  const maps = tracks === 4 ? ['[mix]', '1:a', '2:a', '3:a'] : Array(tracks).fill('[mix]');
  run([
    '-f', 'lavfi', '-i', `color=c=black:s=${w}x${h}:r=${fps}:d=${seconds},format=gray,geq=lum='${bits}',format=yuv420p`,
    '-f', 'lavfi', '-i', tone(440, true), '-f', 'lavfi', '-i', tone(1000), '-f', 'lavfi', '-i', tone(2500),
    '-filter_complex', tracks === 4 ? '[1:a][2:a][3:a]amix=inputs=3:normalize=0[mix]' : `[1:a][2:a][3:a]amix=inputs=3:normalize=0,asplit=${tracks}${maps.map((_, i) => `[m${i}]`).join('')}`,
    '-map', '0:v', ...(tracks === 4 ? maps : maps.map((_, i) => `[m${i}]`)).flatMap((m) => ['-map', m]),
    '-c:v', 'libx264', '-preset', 'ultrafast', '-g', String(fps), '-bf', '2', '-c:a', 'aac', '-b:a', '160k', file,
  ]);
  return file;
}
const A = makeClip('a.mp4');
const B = makeClip('b.mp4', { w: 480, h: 360, fps: 30, base: 500 }); // 해상도·비율·프레임이 다름
const OBS = makeClip('obs.mp4', { tracks: 6, seconds: 2 });
const hash = (f) => createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const originals = new Map([A, B, OBS].map((f) => [f, hash(f)]));

// ---------- 결과 읽기 ----------
/** 프레임마다 화면에 적힌 번호. pillar: 비율이 달라 좌우에 검은 띠가 있는 폭 */
function frameNumbers(file, { w = 640, h = 360, content = 640 } = {}) {
  const raw = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', file, '-map', '0:v:0', '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 1 << 30 }).stdout;
  const n = raw.length / (w * h);
  const cols = (content0) => Array.from({ length: 10 }, (_, b) => Math.round((w - content0) / 2 + ((b + 0.5) * content0) / 10));
  const read = (f, content0) => cols(content0).reduce((a, x, b) => a + (raw[f * w * h + (h / 2) * w + x] > 125 ? 2 ** b : 0), 0);
  return Array.from({ length: n }, (_, f) => (typeof content === 'function' ? read(f, content(f)) : read(f, content)));
}
function pcm(file, stream = 0) {
  const b = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', file, '-map', `0:a:${stream}`, '-af', 'pan=mono|c0=c0', '-ar', '48000', '-f', 'f32le', '-'], { maxBuffer: 1 << 30 }).stdout;
  return new Float32Array(b.buffer, b.byteOffset, b.length / 4);
}
/** 한 주파수의 크기 (0.2 로 녹음했으므로 켜져 있으면 ~0.2) */
function level(x, hz, from = 0, to = x.length) {
  let re = 0;
  let im = 0;
  for (let i = from; i < to; i++) {
    re += x[i] * Math.cos((2 * Math.PI * hz * i) / 48000);
    im += x[i] * Math.sin((2 * Math.PI * hz * i) / 48000);
  }
  return (2 * Math.hypot(re, im)) / (to - from);
}
/** 440Hz 가 처음 울리기 시작하는 시각 */
function beepAt(x, from = 0) {
  for (let i = Math.round(from * 48000); i + 480 < x.length; i += 48) if (level(x, 440, i, i + 480) > 0.1) return i / 48000;
  return null;
}
const streams = (f) => (spawnSync(ffmpeg, ['-hide_banner', '-i', f], { encoding: 'utf8' }).stderr.match(/Audio:/g) ?? []).length;

// ---------- 저장 ----------
const ON = { game: true, other: true, mic: true };
const seg = async (file, start, end, known = true) => {
  const info = await probeMedia(file);
  return { file, start, end: end ?? info.duration, info, soundsKnown: known };
};
/** CLIPEDIT_TEST_GENTLE=1: 다른 일을 하는 동안 돌릴 때 저장을 가장 낮은 우선순위로 */
const GENTLE = process.env.CLIPEDIT_TEST_GENTLE === '1';
let n = 0;
const save = (segments, o = {}) =>
  renderEdit({ segments, sounds: ON, size: 'original', dest: path.join(dir, `out${++n}.mp4`), overwrite: false, protect: [...originals.keys()], signal: new AbortController().signal, onProgress: () => undefined, gentle: GENTLE, ...o });
const leftovers = () => fs.readdirSync(dir).filter((f) => f.includes('.part'));

const encoders = (await nvencAvailable()) ? ['x264', 'nvenc'] : ['x264'];
if (encoders.length === 1) console.log('# NVENC 를 쓸 수 없는 PC — CPU 인코딩만 검사');

for (const encoder of encoders) {
  test(`[${encoder}] 자르기: 찍은 프레임에서 정확히 시작하고 길이가 맞음, 소리도 안 밀림`, async () => {
    // 키프레임(1초마다) 사이인 2.35초 = 141번 프레임 ~ 4.35초 직전
    const r = await save([await seg(A, 2.35, 4.35)], { encoder });
    const f = frameNumbers(r.path);
    assert.equal(f.length, 120);
    assert.deepEqual([f[0], f[1], f.at(-1)], [141, 142, 260]);
    const x = pcm(r.path);
    assert.ok(Math.abs(x.length / 48000 - 2) < 0.05, `소리 길이 ${x.length / 48000}`);
    assert.ok(Math.abs(beepAt(x) - 0.65) < 0.02, `3초 신호음이 ${beepAt(x)}초에 (0.65 여야 함)`);
  });

  test(`[${encoder}] 이어 붙이기: 고른 순서대로, 해상도·비율·프레임이 달라도 안 깨짐`, async () => {
    const r = await save([await seg(B, 1, 2), await seg(A, 4.5, 5.5), await seg(A, 0, 0.5)], { encoder });
    const info = await probeMedia(r.path);
    assert.deepEqual([info.width, info.height, info.fps], [640, 360, 60]);
    // B(480x360)는 좌우에 검은 띠 80px 씩
    const f = frameNumbers(r.path, { content: (i) => (i < 60 ? 480 : 640) });
    assert.equal(f.length, 150);
    assert.deepEqual([f[0], f[58], f[60], f[119], f[120], f[149]], [530, 559, 270, 329, 0, 29]);
    const x = pcm(r.path);
    assert.ok(Math.abs(x.length / 48000 - 2.5) < 0.05);
    // 신호음: B 1초 → 0, A 5초 → 1.5, A 0초 → 2.0
    assert.ok(beepAt(x) < 0.02 && Math.abs(beepAt(x, 0.3) - 1.5) < 0.02 && Math.abs(beepAt(x, 1.75) - 2) < 0.02, `${beepAt(x)} ${beepAt(x, 0.3)} ${beepAt(x, 1.75)}`);
  });

  test(`[${encoder}] 용량 맞춤: 결과가 고른 크기 이하`, async () => {
    // 잘 안 줄어드는 노이즈 영상으로 상한을 시험
    const noisy = path.join(dir, `noise-${encoder}.mp4`);
    run(['-f', 'lavfi', '-i', 'color=c=gray:s=1280x720:r=60:d=12,noise=alls=80:allf=t', '-f', 'lavfi', '-i', 'anoisesrc=d=12:r=48000', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '20', '-c:a', 'aac', noisy]);
    const r = await save([await seg(noisy, 0, 11.5, false)], { encoder, size: 10 });
    assert.ok(r.bytes <= 10_000_000, `${r.bytes} 바이트`);
    assert.ok(r.bytes > 6_000_000, `너무 작음: ${r.bytes}`);
    assert.equal(fs.statSync(r.path).size, r.bytes);
    assert.ok(Math.abs((await probeMedia(r.path)).duration - 11.5) < 0.1);
  });
}

test('클립이 많을 때(30·60개): 나눠 만들어 이어도 순서·길이·소리가 맞고 조각이 안 남음', async () => {
  const a = await seg(A, 0);
  const b = await seg(B, 0);
  for (const count of [30, 60]) {
    // 클립마다 다른 곳 0.5초씩, 가끔 프레임·비율이 다른 B 를 섞음
    const list = Array.from({ length: count }, (_, i) => ({ ...(i % 7 === 3 ? b : a), start: (i % 10) / 2, end: (i % 10) / 2 + 0.5 }));
    let top = 0;
    const r = await save(list, { onProgress: (p) => (assert.ok(p.ratio >= top, '진행률이 뒤로 감'), (top = p.ratio)), sounds: { ...ON, other: false } });
    const f = frameNumbers(r.path, { content: (i) => (Math.floor(i / 30) % 7 === 3 ? 480 : 640) });
    assert.equal(f.length, count * 30);
    list.forEach((s, i) => assert.equal(f[i * 30], i % 7 === 3 ? 500 + s.start * 30 : s.start * 60, `${i + 1}번째 클립 첫 프레임`));
    const x = pcm(r.path);
    assert.ok(Math.abs(x.length / 48000 - count / 2) < 0.05, `소리 길이 ${x.length / 48000}`);
    // 정수 초에서 시작하는 클립마다 신호음: 끝까지 가도 소리가 밀리지 않아야 함
    list.forEach((s, i) => Number.isInteger(s.start) && assert.ok(Math.abs(beepAt(x, Math.max(0, i / 2 - 0.1)) - i / 2) < 0.03, `${i + 1}번째 클립 소리`));
    assert.ok(level(x, 1000, 4800, x.length - 4800) < 0.001, '끈 소리가 남음');
    assert.deepEqual(leftovers(), []);
  }
});

test('나눠 만드는 중에 취소해도 조각이 안 남음', async () => {
  const ac = new AbortController();
  const a = await seg(A, 0.1, 2);
  await assert.rejects(save(Array(14).fill(a), { encoder: 'x264', signal: ac.signal, onProgress: (p) => p.ratio > 0.5 && ac.abort() }), EditCancelled);
  assert.deepEqual(leftovers(), []);
});

test('소리별 끄기: 끈 소리는 결과 어디에도 없고 켠 소리는 그대로', async () => {
  const cases = [
    [{ game: true, other: false, mic: true }, [1000]],
    [{ game: false, other: true, mic: false }, [440, 2500]],
    [{ game: true, other: false, mic: false }, [1000, 2500]],
  ];
  for (const trimmed of [false, true]) // 자르지 않은 클립(영상 복사 길)과 자른 클립 둘 다
    for (const [sounds, off] of cases) {
      const r = await save([trimmed ? await seg(A, 0.5, 4.5) : await seg(A, 0)], { sounds });
      assert.equal(r.encoder === 'copy', !trimmed);
      assert.equal(streams(r.path), 1, '소리 트랙은 하나만');
      const x = pcm(r.path);
      for (const [hz, on] of [[1000, sounds.other], [2500, sounds.mic]]) {
        const v = level(x, hz, 4800, 4800 + 48000 * 3);
        if (on) assert.ok(v > 0.18 && v < 0.22, `${hz}Hz 크기 ${v}`);
        else assert.ok(v < 0.001, `끈 ${hz}Hz 가 남음 ${v}`);
      }
      assert.equal(beepAt(x) !== null, !off.includes(440));
    }
});

test('소리를 전부 끄면 소리 트랙이 없음', async () => {
  for (const s of [await seg(A, 0), await seg(A, 1, 2)]) {
    const r = await save([s], { sounds: { game: false, other: false, mic: false } });
    assert.equal(streams(r.path), 0);
  }
});

test('소리 구성을 모르는 클립이 있으면 끄기를 거절하고, 다 켜면 합본을 씀', async () => {
  const obs = await seg(OBS, 0.2, 1.7, false);
  await assert.rejects(save([await seg(A, 0, 1), obs], { sounds: { ...ON, other: false } }), /소리 구성을 알 수 없는/);
  const r = await save([obs]);
  assert.ok(level(pcm(r.path), 1000, 4800, 48000) > 0.18);
});

test('미리 듣기 PCM: 트랙별로 나뉘고 저장 결과와 같은 파형', async () => {
  const buf = await previewAudio(A, 2.35, 2);
  const s = new Int16Array(buf.buffer, buf.byteOffset, buf.length / 2);
  assert.equal(s.length, 2 * 48000 * 6);
  // 게임 외를 끈 상태로 더한 것 ↔ 저장 결과 (AAC 로 한 번 더 압축돼 조금 다름)
  const mix = Float32Array.from({ length: 96000 }, (_, i) => (s[i * 6] + s[i * 6 + 4]) / 32768);
  const out = pcm((await save([await seg(A, 2.35, 4.35)], { sounds: { ...ON, other: false } })).path);
  for (const hz of [1000, 2500]) assert.ok(Math.abs(level(mix, hz, 4800, 90000) - level(out, hz, 4800, 90000)) < 0.005, `${hz}Hz`);
  assert.ok(Math.abs(beepAt(mix) - beepAt(out)) < 0.01);
});

test('취소하면 만들다 만 파일을 지움', async () => {
  const ac = new AbortController();
  const before = fs.readdirSync(dir);
  let seen = 0;
  const p = save([await seg(A, 0.1, 5.9), await seg(B, 0.1, 5.9), await seg(A, 0.2, 5.9)], { encoder: 'x264', signal: ac.signal, onProgress: (q) => q.ratio > 0 && (seen++, ac.abort()) });
  await assert.rejects(p, EditCancelled);
  assert.ok(seen > 0);
  assert.deepEqual(fs.readdirSync(dir), before);
});

test('실패하면 이유를 알려 주고 만들다 만 파일을 지움', async () => {
  const s = await seg(A, 1, 2);
  await assert.rejects(save([{ ...s, file: path.join(dir, 'gone.mp4') }]), /클립 파일이나 저장 폴더가 없습니다/);
  await assert.rejects(save([await seg(A, 0.5, 5.5)], { size: 10, dest: path.join(A, 'x.mp4') })); // 폴더가 아닌 곳
  assert.deepEqual(leftovers(), []);
});

test('같은 이름은 덮어쓰지 않고, 원본 클립에는 저장 안 함', async () => {
  const dest = path.join(dir, 'same.mp4');
  fs.writeFileSync(dest, 'keep');
  const r = await save([await seg(A, 1, 1.5)], { dest });
  assert.equal(path.basename(r.path), 'same (2).mp4');
  assert.equal(fs.readFileSync(dest, 'utf8'), 'keep');
  await save([await seg(A, 1, 1.5)], { dest, overwrite: true });
  assert.ok(fs.statSync(dest).size > 1000);
  await assert.rejects(save([await seg(A, 1, 1.5)], { dest: A.toUpperCase(), overwrite: true }), /원본 클립 파일에는/);
});

test('원본 클립은 모든 검사 뒤에도 그대로', () => {
  for (const [f, h0] of originals) assert.equal(hash(f), h0);
  assert.deepEqual(leftovers(), []);
});

// ---------- 계산만 ----------
const HD = [{ width: 1920, height: 1080, fps: 60 }];
test('용량 맞춤 화질: 길어질수록 해상도를 낮추고 나쁘면 알림', () => {
  const at = (s, mb = 10) => planOutput(HD, s, mb, true);
  assert.equal(at(10).quality, 'good');
  assert.equal(at(40).height, 720);
  assert.equal(at(40).quality, 'good');
  assert.equal(at(90).quality, 'soft');
  assert.equal(at(180).quality, 'bad');
  assert.equal(at(1200).quality, 'impossible');
  assert.equal(at(90, 50).quality, 'good');
  for (const s of [10, 40, 90, 180]) assert.ok(((at(s).videoKbps + at(s).audioKbps) * 1000 * s) / 8 < 10_000_000);
});

test('소리 트랙 구성: 확실한 것만', () => {
  assert.equal(soundsKnown({ startAt: 0, soundTracks: 'mix-game-other-mic' }, 4), true);
  assert.equal(soundsKnown({ startAt: TRACKS_V3_SINCE + 1 }, 4), true);
  assert.equal(soundsKnown({ startAt: TRACKS_V3_SINCE - 1 }, 4), false); // 0.2.0 은 3 마이크 · 4 디스코드
  assert.equal(soundsKnown({ startAt: TRACKS_V3_SINCE + 1, soundTracks: 'unknown' }, 4), false);
  assert.equal(soundsKnown({ startAt: TRACKS_V3_SINCE + 1 }, 6), false); // OBS
});

test('교전 구간: 확실한 교전만, 클립 안으로', () => {
  const e = (s, t, score) => ({ start: s * 1000, end: t * 1000, score });
  assert.deepEqual(fightRange({ startAt: 0, engagements: [e(2, 5, 0), e(15, 30, 0.8)] }, 31), { start: 12, end: 31 });
  assert.equal(fightRange({ startAt: 0 }, 30), null);
});

test('판 진행 중에는 저장을 막음', () => {
  assert.ok(saveBlockedBy({ recording: true, inMatch: true, matchKnown: true }));
  assert.ok(saveBlockedBy({ recording: true, inMatch: false, matchKnown: false }));
  assert.equal(saveBlockedBy({ recording: true, inMatch: false, matchKnown: true }), null);
  assert.equal(saveBlockedBy({ recording: false, inMatch: false, matchKnown: false }), null);
});
