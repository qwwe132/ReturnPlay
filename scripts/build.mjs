// esbuild로 main / preload / renderer를 번들하고 정적 파일을 복사한다.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync } from 'node:fs';

rmSync('dist', { recursive: true, force: true });

// 설정 → 앱 정보에 나오는 빌드 종류. --release(npm run dist:release) 를 명시하지 않으면 시험용으로 표시된다
const git = (...args) => {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
};
const buildInfo = {
  release: process.argv.includes('--release'),
  commit: git('rev-parse', 'HEAD').slice(0, 7),
  dirty: git('status', '--porcelain', '--untracked-files=no') !== '',
};

const common = { bundle: true, sourcemap: true, target: 'es2022', logLevel: 'info' };

await Promise.all([
  build({
    ...common,
    entryPoints: ['src/main/main.ts'],
    outfile: 'dist/main/main.js',
    define: { __BUILD_INFO__: JSON.stringify(buildInfo) },
    platform: 'node',
    format: 'cjs',
    // package.json "dependencies" 만 node_modules 로 두고(설치본에 그대로 들어감 — ffmpeg-static 은 자기 위치 기준으로 바이너리를 찾음),
    // 나머지(devDependencies 의 @sentry/electron 등)는 main.js 에 묶는다. electron-builder 가 깊은 의존성 폴더를
    // 잘못 정리해 설치본에서 모듈을 못 찾는 일을 피하려고 (2026-12-11 @sentry/browser-utils)
    external: ['electron', ...Object.keys(JSON.parse(readFileSync('package.json', 'utf8')).dependencies ?? {})],
  }),
  build({
    ...common,
    entryPoints: ['src/preload/preload.ts'],
    outfile: 'dist/preload/preload.js',
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
  }),
  build({
    ...common,
    entryPoints: ['src/renderer/renderer.ts'],
    outfile: 'dist/renderer/renderer.js',
    platform: 'browser',
    format: 'iife',
  }),
]);

mkdirSync('dist/renderer', { recursive: true });
cpSync('src/renderer/index.html', 'dist/renderer/index.html');
cpSync('src/renderer/styles.css', 'dist/renderer/styles.css');
