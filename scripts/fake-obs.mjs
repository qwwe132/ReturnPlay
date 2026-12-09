// 개발용 가짜 obs-websocket v5 서버 (인증 없음).
//   node scripts/fake-obs.mjs --port 4466 --frame <png|jpg 또는 이미지 폴더> [--replay <영상 파일>]
// - GetSourceScreenshot: --frame 이미지를 돌려준다 (폴더면 파일 이름 순으로 순환 → 프레임 시퀀스 재생)
// - SaveReplayBuffer: --replay 파일을 임시 폴더에 복사하고 ReplayBufferSaved 이벤트를 보낸다
// - --startreplaybuffer: 실제 OBS 실행 옵션처럼 버퍼를 켠 채로 시작
// - --remux 1: OBS "자동으로 MP4로 리먹스"처럼 저장 이벤트 뒤 같은 이름 .mp4 를 두 번에 나눠 쓴다 (앱이 이것도 지우는지 확인)
// - --trace <파일>: 진행 기록을 stdout 대신(함께) 파일에도 남긴다 (앱이 stdout 없이 실행할 때)
import { WebSocketServer } from 'ws';
import { decode, encode } from '@msgpack/msgpack';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith('--') ? [...acc, [a.slice(2), arr[i + 1]]] : acc), []),
);
const port = Number(args.port ?? 4466);
const frameArg = args.frame;
const frames = !frameArg
  ? []
  : fs.statSync(frameArg).isDirectory()
    ? fs.readdirSync(frameArg).filter((f) => /\.(png|jpe?g)$/i.test(f)).sort().map((f) => path.join(frameArg, f))
    : [frameArg];
let frameIdx = 0;
let bufferActive = 'startreplaybuffer' in args;

/** e2e 스크립트가 진행 단계를 알 수 있게 stdout 에 JSON 한 줄씩 남긴다 */
function trace(ev, extra = {}) {
  const line = JSON.stringify({ ev, t: Date.now(), ...extra });
  console.log(line);
  if (args.trace) fs.appendFileSync(args.trace, `${line}\n`);
}

function pngSize(file) {
  if (!/\.png$/i.test(file)) return null;
  const h = Buffer.alloc(24);
  const fd = fs.openSync(file, 'r');
  fs.readSync(fd, h, 0, 24, 0);
  fs.closeSync(fd);
  return { width: h.readUInt32BE(16), height: h.readUInt32BE(20) };
}

function dataUrl(file) {
  const mime = /\.png$/i.test(file) ? 'image/png' : 'image/jpeg';
  return `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
}

const handlers = {
  GetVersion: () => ({ obsVersion: '31.0.0-fake', obsWebSocketVersion: '5.5.0', rpcVersion: 1 }),
  GetReplayBufferStatus: () => ({ outputActive: bufferActive }),
  StartReplayBuffer: (_d, ws) => {
    bufferActive = true;
    trace('buffer_started');
    event(ws, 'ReplayBufferStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' });
    return {};
  },
  StopReplayBuffer: (_d, ws) => {
    bufferActive = false;
    trace('buffer_stopped');
    event(ws, 'ReplayBufferStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED' });
    return {};
  },
  SaveReplayBuffer: (_d, ws) => {
    if (!args.replay) throw Object.assign(new Error('no --replay file'), { code: 500 });
    const out = path.join(os.tmpdir(), `fake-obs-replay-${Date.now()}${path.extname(args.replay)}`);
    fs.copyFileSync(args.replay, out);
    trace('save_requested', { path: out });
    setTimeout(() => {
      event(ws, 'ReplayBufferSaved', { savedReplayPath: out });
      trace('replay_saved_event', { path: out });
      if (args.remux && path.extname(out).toLowerCase() !== '.mp4') {
        const copy = out.slice(0, -path.extname(out).length) + '.mp4';
        const data = fs.readFileSync(args.replay);
        setTimeout(() => {
          fs.writeFileSync(copy, data.subarray(0, data.length >> 1));
          setTimeout(() => {
            fs.appendFileSync(copy, data.subarray(data.length >> 1));
            trace('remux_done', { path: copy });
          }, 1500);
        }, 1000);
      }
    }, 300);
    return {};
  },
  GetCurrentProgramScene: () => ({ sceneName: 'Fake Scene', currentProgramSceneName: 'Fake Scene' }),
  GetVideoSettings: () => ({ baseWidth: Number(args.width ?? 1920), baseHeight: Number(args.height ?? 1080), outputWidth: 1920, outputHeight: 1080, fpsNumerator: 60, fpsDenominator: 1 }),
  GetSourceScreenshot: (d) => {
    if (!frames.length) throw Object.assign(new Error('no --frame'), { code: 600 });
    const f = frames[frameIdx % frames.length];
    // 실제 OBS 는 요청 크기로 스케일해서 준다. 여기선 미리 만든 프레임 크기와 요청이 같아야 한다.
    const actual = pngSize(f);
    if (actual && d.imageWidth && (d.imageWidth !== actual.width || d.imageHeight !== actual.height)) {
      throw Object.assign(new Error(`requested ${d.imageWidth}x${d.imageHeight}, frames are ${actual.width}x${actual.height}`), { code: 600 });
    }
    frameIdx++;
    if (frameIdx === 1 || frameIdx % 20 === 0) trace('screenshot', { n: frameIdx, requested: `${d.imageWidth}x${d.imageHeight}` });
    return { imageData: dataUrl(f) };
  },
};

// obs-websocket-js 는 Node(require)에서 msgpack, 브라우저에서 json 서브프로토콜을 쓴다
function send(ws, msg) {
  ws.send(ws.protocol === 'obswebsocket.msgpack' ? encode(msg) : JSON.stringify(msg));
}

// 실제 OBS 처럼 이벤트는 연결된 모든 클라이언트에 (e2e 가 따로 붙어 '사용자 조작'을 흉내 낼 때 앱도 받아야 함)
function event(_ws, eventType, eventData) {
  for (const c of wss.clients) if (c.readyState === 1) send(c, { op: 5, d: { eventType, eventIntent: 64, eventData } });
}

const wss = new WebSocketServer({
  port,
  handleProtocols: (p) => (p.has('obswebsocket.msgpack') ? 'obswebsocket.msgpack' : p.has('obswebsocket.json') ? 'obswebsocket.json' : false),
});
wss.on('connection', (ws) => {
  send(ws, { op: 0, d: { obsWebSocketVersion: '5.5.0', rpcVersion: 1 } });
  ws.on('message', (raw, isBinary) => {
    const msg = isBinary ? decode(raw) : JSON.parse(raw.toString());
    if (msg.op === 1) return send(ws, { op: 2, d: { negotiatedRpcVersion: 1 } });
    if (msg.op !== 6) return;
    const { requestType, requestId, requestData } = msg.d;
    let d;
    try {
      const h = handlers[requestType];
      if (!h) throw Object.assign(new Error(`unsupported ${requestType}`), { code: 204 });
      d = { requestType, requestId, requestStatus: { result: true, code: 100 }, responseData: h(requestData, ws) };
    } catch (e) {
      d = { requestType, requestId, requestStatus: { result: false, code: e.code ?? 500, comment: e.message } };
    }
    send(ws, { op: 7, d });
  });
});
trace('listening', { port, frames: frames.length, pid: process.pid, bufferActive });
