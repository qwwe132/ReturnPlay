// 녹화 헬퍼 시험: 띄우고 → (기다림) → save → 저장 경로 받기 → 스크린샷 → 종료
// 사용: node recorder/scripts/smoke-test.mjs --dir D:\ReplayHelperTest [--capture monitor] [--wait 15] [--seconds 30] [--game X.exe]
//       ffprobe 로 저장 파일의 스트림(영상 1 + 오디오 4트랙)과 길이를 확인한다.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const exe = path.join(repo, 'build', 'recorder-dist', 'bin', '64bit', 'returnplay-recorder-console.exe');

const all = process.argv.slice(2);
const dd = all.indexOf('--');
const args = dd >= 0 ? all.slice(0, dd) : all;
const passthrough = dd >= 0 ? all.slice(dd + 1) : []; // 헬퍼에 그대로 넘길 옵션
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const dir = opt('dir', 'D:\\ReplayHelperTest');
const waitSec = Number(opt('wait', '15'));
const seconds = opt('seconds', '30');
const capture = opt('capture', 'game');
const game = opt('game', 'EternalReturn.exe');

fs.mkdirSync(dir, { recursive: true });
const child = spawn(exe, ['--dir', dir, '--seconds', seconds, '--capture', capture, '--game', game, '--autostart', ...passthrough], {
  cwd: path.dirname(exe),
  stdio: ['pipe', 'pipe', 'inherit'],
  windowsHide: true,
});

let nextId = 1;
const waiters = new Map();
function request(cmd, extra = {}) {
  const id = nextId++;
  child.stdin.write(JSON.stringify({ id, cmd, ...extra }) + '\n');
  return new Promise((resolve, reject) => {
    waiters.set(id, { resolve, reject });
    setTimeout(() => {
      if (waiters.delete(id)) reject(new Error(`${cmd} 응답 시간 초과`));
    }, 30_000);
  });
}

let ready;
const readyP = new Promise((r) => (ready = r));
readline.createInterface({ input: child.stdout }).on('line', (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    console.log('(JSON 아님)', line);
    return;
  }
  if (msg.id != null && waiters.has(msg.id)) {
    const w = waiters.get(msg.id);
    waiters.delete(msg.id);
    if (msg.ok) w.resolve(msg);
    else w.reject(new Error(msg.error));
    return;
  }
  if (msg.event === 'meters') {
    const s = Object.entries(msg.sources ?? {})
      .map(([k, v]) => `${k} ${v.peak_db}dB`)
      .join(' | ');
    console.log(`[음량] ${s}`);
    return;
  }
  console.log('[알림]', JSON.stringify(msg).slice(0, 400));
  if (msg.event === 'status' && msg.buffer_active) ready(msg);
});
child.on('exit', (code) => console.log(`헬퍼 종료 (코드 ${code})`));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  const st = await Promise.race([readyP, sleep(20_000).then(() => null)]);
  if (!st?.buffer_active) throw new Error('리플레이 버퍼가 켜지지 않았습니다');
  console.log(`버퍼 켜짐 (인코더 ${st.encoder}) — ${waitSec}초 기다린 뒤 저장`);
  await sleep(waitSec * 1000);

  const t0 = Date.now();
  const saved = await request('save');
  console.log(`저장 완료 ${Date.now() - t0}ms: ${saved.path}`);

  const shot = await request('screenshot', { width: 1920, height: 1080, quality: 80 });
  const b64 = shot.data_url.replace(/^data:image\/jpeg;base64,/, '');
  const shotPath = path.join(dir, 'smoke-screenshot.jpg');
  fs.writeFileSync(shotPath, Buffer.from(b64, 'base64'));
  console.log(`스크린샷 ${shot.width}x${shot.height}, ${Math.round(b64.length * 0.75 / 1024)}KB → ${shotPath}`);

  // 스크린샷 연속 요청 속도 (감지기는 초당 2장)
  const t1 = Date.now();
  for (let i = 0; i < 6; i++) await request('screenshot', { width: 1920, height: 1080, quality: 80 });
  console.log(`스크린샷 6장 ${Date.now() - t1}ms`);

  const ffprobe = path.join(repo, 'node_modules', 'ffprobe-static', 'bin', 'win32', 'x64', 'ffprobe.exe');
  const probe = fs.existsSync(ffprobe) ? ffprobe : 'ffprobe';
  const r = spawnSync(probe, ['-v', 'error', '-show_entries', 'stream=index,codec_type,codec_name,width,height,channels:format=duration', '-of', 'compact', saved.path], { encoding: 'utf8' });
  console.log(r.stdout || r.stderr || `(ffprobe 실행 실패: ${r.error?.message})`);
} catch (e) {
  console.error('실패:', e.message);
  process.exitCode = 1;
} finally {
  await request('quit').catch(() => undefined);
  await sleep(3000);
  if (child.exitCode == null) child.kill();
}
