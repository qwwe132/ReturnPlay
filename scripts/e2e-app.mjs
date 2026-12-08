// e2e 공용: 실행할 앱 명령.
//   기본          : node_modules 의 electron 으로 현재 폴더(개발 빌드 dist/) 실행, 감지기는 detector/.venv
//   --packaged    : electron-builder 결과물 release/win-unpacked/GameClipAssist.exe 실행, 감지기는 묶인 detector.exe
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export const PACKAGED = process.argv.includes('--packaged');

export function appCommand(root, cdpPort) {
  if (!PACKAGED) return { cmd: require('electron'), args: ['.', `--remote-debugging-port=${cdpPort}`] };
  const exe = path.join(root, 'release', 'win-unpacked', 'GameClipAssist.exe');
  if (!fs.existsSync(exe)) throw new Error(`설치본 빌드 없음: ${exe} (npm run dist 먼저)`);
  return { cmd: exe, args: [`--remote-debugging-port=${cdpPort}`] };
}
