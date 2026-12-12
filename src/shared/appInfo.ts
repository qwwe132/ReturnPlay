import { APP_NAME } from './brand';

/** 빌드할 때 scripts/build.mjs 가 넣는 값 */
export interface BuildInfo {
  /** 공개용으로 명시해서 만든 빌드인지 (npm run dist:release) */
  release: boolean;
  /** 커밋 앞 7자리 (git 을 못 읽었으면 빈 값) */
  commit: string;
  /** 커밋하지 않은 수정이 섞인 빌드 */
  dirty: boolean;
}

/** 설정 → 앱 정보의 버전 줄. 공개용이라고 명시한 설치본만 번호만 나온다 */
export function versionLabel(version: string, packaged: boolean, b: BuildInfo): string {
  const name = `${APP_NAME} ${version}`;
  if (packaged && b.release) return name;
  const commit = b.commit ? ` ${b.commit}${b.dirty ? ' + 수정' : ''}` : '';
  return `${name} (${packaged ? '시험용' : '개발판'}${commit})`;
}
