// 설치본 만들기. npm run dist = 시험용, npm run dist:release = 공개용 (--release)
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { installerName, readCommit, releaseBlocked } from './buildInfo.mjs';

const release = process.argv.includes('--release');
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const before = readCommit();

function stopIfBlocked(info) {
  const why = release && releaseBlocked(info);
  if (!why) return;
  console.error(`[dist] 공개용 설치본을 만들지 않았습니다: ${why}`);
  process.exit(1);
}
stopIfBlocked(before);

const run = (cmd) => {
  console.log(`\n[dist] ${cmd}`);
  try {
    execSync(cmd, { stdio: 'inherit' });
  } catch (e) {
    process.exit(e.status || 1);
  }
};
run('npx install-electron');
run(`npm run build${release ? ' -- --release' : ''}`);
run('npm run build:detector');
run('npm run build:recorder');
// 몇 분 걸리는 빌드 사이에 파일이 바뀌었으면 공개용으로 내보내지 않는다
const after = readCommit();
stopIfBlocked(after);
if (release && after.commit !== before.commit) {
  console.error('[dist] 공개용 설치본을 만들지 않았습니다: 빌드하는 동안 커밋이 바뀌었습니다');
  process.exit(1);
}
const name = installerName(version, release, before);
run(`npx electron-builder --win --x64 "-c.artifactName=${name}.\${ext}"`);
console.log(`\n[dist] ${release ? '공개용' : '시험용'}: release\\${name}.exe`);
