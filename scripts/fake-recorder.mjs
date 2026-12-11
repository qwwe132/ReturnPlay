// e2e 용 가짜 내장 녹화 프로그램 (recorder/ 의 returnplay-recorder.exe 와 같은 파이프 통신, libobs 없음).
//   앱이 띄울 때: fake-recorder.exe(scripts/fake-launcher.cs) → node fake-recorder.mjs <아래 옵션> --pipe <이름> --server-exe <앱>
//   --frame <png 또는 폴더>  : screenshot 에 돌려줄 화면 (폴더면 파일 이름 순으로 순환 → 프레임 시퀀스 재생)
//   --replay <영상>          : save 때 output_dir 에 복사해 저장 경로로 돌려줌
//   --width/--height         : 녹화 캔버스 크기 (기본 1920x1080). 요청 크기가 프레임 크기와 다르면 거부 (앱이 1080 으로 줄여 요청하는지 확인)
//   --trace <파일>           : 진행 기록 (JSON 한 줄씩, configure 때 캡처 방식 포함) — e2e 가 단계 확인에 씀
// 통신 형식은 recorder/README.md "통신": 앱→헬퍼 `<이름>-in`, 헬퍼→앱 `<이름>-out`, 한 줄 JSON.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith('--') ? [...acc, [a.slice(2), arr[i + 1]]] : acc), []),
);
const frameArg = args.frame;
const frames = !frameArg
  ? []
  : fs.statSync(frameArg).isDirectory()
    ? fs.readdirSync(frameArg).filter((f) => /\.(png|jpe?g)$/i.test(f)).sort().map((f) => path.join(frameArg, f))
    : [frameArg];
let frameIdx = 0;
const base = { width: Number(args.width ?? 1920), height: Number(args.height ?? 1080) };
let config = {};
let bufferActive = false;

function trace(ev, extra = {}) {
  if (args.trace) fs.appendFileSync(args.trace, `${JSON.stringify({ ev, t: Date.now(), pid: process.pid, ...extra })}\n`);
}

function pngSize(file) {
  if (!/\.png$/i.test(file)) return null;
  const h = Buffer.alloc(24);
  const fd = fs.openSync(file, 'r');
  fs.readSync(fd, h, 0, 24, 0);
  fs.closeSync(fd);
  return { width: h.readUInt32BE(16), height: h.readUInt32BE(20) };
}

if (!args.pipe) {
  console.error('--pipe 없음');
  process.exit(2);
}
trace('started', { pipe: args.pipe });

const toApp = net.connect(`\\\\.\\pipe\\${args.pipe}-out`);
const fromApp = net.connect(`\\\\.\\pipe\\${args.pipe}-in`);
for (const s of [toApp, fromApp]) {
  s.on('error', () => process.exit(1));
  s.on('close', () => process.exit(0)); // 앱이 파이프를 닫으면 끝 (실제 헬퍼와 같음)
}

const send = (msg) => toApp.write(`${JSON.stringify(msg)}\n`);
const event = (name, extra = {}) => send({ event: name, ...extra });
const status = () =>
  event('status', {
    base_width: base.width,
    base_height: base.height,
    buffer_active: bufferActive,
    encoder: 'fake_encoder',
    capture_active: 'game',
    capture_reason: '가짜 헬퍼',
    hooked: true,
    game_window: true,
    black: false,
  });

toApp.once('connect', () => {
  event('ready', { obs_version: 'fake', elevated: false });
  // 실제 헬퍼처럼 음량계를 주기적으로 보낸다
  setInterval(() => event('meters', { sources: { game: { peak_db: -20, updates: 10 } }, game_elevated: false }), 1000);
});

const handlers = {
  configure: (req) => {
    config = { ...config, ...(req.config ?? {}) };
    trace('configure', { capture: config.capture, volumes: [config.game_volume, config.other_volume, config.mic_volume] });
    setImmediate(status);
    return {};
  },
  start_buffer: () => {
    if (!config.output_dir) throw new Error('output_dir 없음');
    bufferActive = true;
    trace('buffer_started');
    setImmediate(status);
    return { encoder: 'fake_encoder' };
  },
  stop_buffer: () => {
    if (bufferActive) {
      bufferActive = false;
      trace('buffer_stopped');
      setImmediate(() => event('buffer_stopped', { code: 0 }));
    }
    return {};
  },
  save: (req) => {
    if (!bufferActive) throw new Error('리플레이 버퍼가 꺼져 있음');
    if (!args.replay) throw new Error('--replay 없음');
    fs.mkdirSync(config.output_dir, { recursive: true });
    const out = path.join(config.output_dir, `Replay ${Date.now()}${path.extname(args.replay)}`);
    fs.copyFileSync(args.replay, out);
    trace('save_requested', { path: out });
    // 실제 헬퍼처럼 저장이 끝난 뒤에 응답
    setTimeout(() => {
      send({ id: req.id, ok: true, path: out });
      trace('replay_saved_event', { path: out });
    }, 300);
    return null; // 응답은 위에서
  },
  screenshot: (req) => {
    if (!frames.length) throw new Error('--frame 없음');
    const f = frames[frameIdx % frames.length];
    const actual = pngSize(f);
    if (actual && req.width && (req.width !== actual.width || req.height !== actual.height)) {
      throw new Error(`requested ${req.width}x${req.height}, frames are ${actual.width}x${actual.height}`);
    }
    frameIdx++;
    if (frameIdx === 1 || frameIdx % 20 === 0) trace('screenshot', { n: frameIdx, requested: `${req.width}x${req.height}` });
    const mime = /\.png$/i.test(f) ? 'image/png' : 'image/jpeg';
    return { data_url: `data:${mime};base64,${fs.readFileSync(f).toString('base64')}`, game_minimized: false };
  },
  volumes: (req) => {
    trace('volumes', { game: req.game_volume, other: req.other_volume, mic: req.mic_volume, buffer_active: bufferActive });
    return {};
  },
  status: () => ({ base_width: base.width, base_height: base.height, buffer_active: bufferActive }),
  quit: () => {
    trace('quit');
    setTimeout(() => process.exit(0), 100);
    return {};
  },
};

readline.createInterface({ input: fromApp }).on('line', (line) => {
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    return;
  }
  const h = handlers[req.cmd] ?? (() => ({}));
  try {
    const r = h(req);
    if (r) send({ id: req.id, ok: true, ...r });
  } catch (e) {
    send({ id: req.id, ok: false, error: e.message });
  }
});
