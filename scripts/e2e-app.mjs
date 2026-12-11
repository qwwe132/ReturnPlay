// e2e 공용: 실행할 앱 명령 + 가짜 녹화 프로그램.
//   기본          : node_modules 의 electron 으로 현재 폴더(개발 빌드 dist/) 실행, 감지기는 detector/.venv
//   --packaged    : electron-builder 결과물 release/win-unpacked/ReturnPlay.exe 실행, 감지기는 묶인 detector.exe
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export const PACKAGED = process.argv.includes('--packaged');

export function appCommand(root, cdpPort) {
  if (!PACKAGED) return { cmd: require('electron'), args: ['.', `--remote-debugging-port=${cdpPort}`] };
  const exe = path.join(root, 'release', 'win-unpacked', 'ReturnPlay.exe');
  if (!fs.existsSync(exe)) throw new Error(`설치본 빌드 없음: ${exe} (npm run dist 먼저)`);
  return { cmd: exe, args: [`--remote-debugging-port=${cdpPort}`] };
}

/**
 * 가짜 녹화 프로그램 준비: scripts/fake-launcher.cs 를 dir/fake-recorder.exe 로 컴파일하고
 * 그 exe 가 `node scripts/fake-recorder.mjs <options>` 를 띄우게 한다. 앱에는 env CLIP_ASSIST_RECORDER_EXE=exe 로 넘긴다.
 * options: { frame, replay, width, height } → trace 파일·실행 기록을 읽는 함수도 돌려준다.
 */
export function fakeRecorder(root, dir, options) {
  fs.mkdirSync(dir, { recursive: true });
  const exe = path.join(dir, 'fake-recorder.exe');
  const traceFile = path.join(dir, 'trace.jsonl');
  const csc = path.join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  if (!fs.existsSync(csc)) throw new Error(`가짜 녹화 프로그램 컴파일러 없음: ${csc}`);
  execFileSync(csc, ['/nologo', `/out:${exe}`, path.join(root, 'scripts', 'fake-launcher.cs')], { timeout: 60_000 });
  const opts = { ...options, trace: traceFile };
  const q = (s) => `"${s}"`;
  const line = [path.join(root, 'scripts', 'fake-recorder.mjs'), ...Object.entries(opts).flatMap(([k, v]) => (v === undefined ? [] : [`--${k}`, String(v)]))];
  fs.writeFileSync(path.join(dir, 'cmd.txt'), [process.execPath, line.map(q).join(' ')].join('\r\n'), 'utf8');

  const readLines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).filter(Boolean) : []);
  return {
    exe,
    /** 가짜 녹화 프로그램의 진행 기록 (started, buffer_started, save_requested, replay_saved_event, screenshot, buffer_stopped, quit) */
    events: () => readLines(traceFile).map((l) => JSON.parse(l)),
    /** 앱이 실행한 기록 — 실행기(fake-recorder.exe) PID·작업 폴더·인자 */
    launches: () =>
      readLines(path.join(dir, 'launch.txt')).map((l) => {
        const [pid, cwd, args] = l.split('|');
        return { pid: Number(pid), cwd, args };
      }),
  };
}
