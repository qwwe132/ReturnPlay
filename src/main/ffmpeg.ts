import { spawn } from 'node:child_process';
// ffmpeg-static은 바이너리 경로 문자열을 export 한다 (CJS)
import ffmpegStatic from 'ffmpeg-static';

export function ffmpegPath(): string {
  const p = ffmpegStatic as unknown as string | null;
  if (!p) throw new Error('이 플랫폼용 ffmpeg 바이너리를 찾을 수 없습니다');
  // 패키징 시 asar 내부 바이너리는 실행할 수 없으므로 unpacked 경로 사용
  return p.replace('app.asar', 'app.asar.unpacked');
}

function run(args: string[]): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath(), args, { windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (d: Buffer) => {
      stderr += d.toString();
      if (stderr.length > 200_000) stderr = stderr.slice(-100_000);
    });
    proc.on('error', reject);
    proc.on('close', (code) => resolve({ code: code ?? -1, stderr }));
  });
}

/** 미디어 길이(초). 알 수 없으면 null */
export async function probeDuration(file: string): Promise<number | null> {
  const { stderr } = await run(['-hide_banner', '-i', file]);
  const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

/**
 * src의 마지막 seconds초를 재인코딩 없이 잘라 dest(mp4)로 저장.
 * 스트림 복사라 시작점은 직전 키프레임으로 당겨질 수 있다.
 */
export async function trimTail(src: string, dest: string, seconds: number, keepSeconds?: number): Promise<void> {
  const { code, stderr } = await run([
    '-hide_banner',
    '-y',
    '-sseof',
    `-${seconds.toFixed(3)}`,
    '-i',
    src,
    // 늦게 저장한 리플레이: 끝에서 seconds 초 앞부터 keepSeconds 초만 (뒤는 버림)
    ...(keepSeconds !== undefined ? ['-t', keepSeconds.toFixed(3)] : []),
    '-map',
    '0',
    '-c',
    'copy',
    '-avoid_negative_ts',
    'make_zero',
    '-movflags',
    '+faststart',
    dest,
  ]);
  if (code !== 0) {
    const tail = stderr.trim().split(/\r?\n/).slice(-3).join(' / ');
    throw new Error(`ffmpeg 트림 실패 (code ${code}): ${tail}`);
  }
}

/** ffmpeg 를 돌려 stdout 을 통째로 받는다 (작은 이미지 한 장 뽑기용) */
export function runToBuffer(args: string[]): Promise<{ code: number; stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath(), args, { windowsHide: true });
    const out: Buffer[] = [];
    let stderr = '';
    proc.stdout.on('data', (d: Buffer) => out.push(d));
    proc.stderr.on('data', (d: Buffer) => {
      stderr += d.toString();
      if (stderr.length > 20_000) stderr = stderr.slice(-10_000);
    });
    proc.on('error', reject);
    proc.on('close', (code) => resolve({ code: code ?? -1, stdout: Buffer.concat(out), stderr }));
  });
}
