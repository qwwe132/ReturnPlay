// 이번 빌드가 어느 커밋에서 나왔는지 (build.mjs · dist.mjs 공용)
import { execFileSync } from 'node:child_process';

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

/** 설치본에 들어가는 폴더. 여기 새로 만든 파일은 커밋 전이어도 빌드에 섞인다 */
const SHIPPED = ['src', 'detector', 'recorder', 'assets', 'scripts'];

export function readCommit() {
  try {
    const commit = git('rev-parse', 'HEAD').slice(0, 7);
    const dirty = git('status', '--porcelain', '--untracked-files=no') !== '' || git('status', '--porcelain', '--untracked-files=all', '--', ...SHIPPED) !== '';
    return { commit, dirty };
  } catch {
    return { commit: '', dirty: false };
  }
}

/** 공개용으로 만들면 안 되는 이유. 괜찮으면 null */
export function releaseBlocked({ commit, dirty }) {
  if (!commit) return '커밋을 읽지 못했습니다 (git 저장소에서 실행해 주세요)';
  if (dirty) return '커밋하지 않은 수정이 있습니다. 커밋한 뒤 다시 만들어 주세요';
  return null;
}

/** 공개용만 번호만 있는 이름. 시험용은 파일 이름으로도 구분된다 */
export function installerName(version, release, { commit, dirty }) {
  const base = `ReturnPlay-Setup-${version}`;
  if (release) return base;
  return [base, 'test', commit, dirty ? 'dirty' : ''].filter(Boolean).join('-');
}
