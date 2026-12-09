import fs from 'node:fs/promises';
import path from 'node:path';

/** OBS 등이 파일을 잠깐 잡고 있을 때 나는 오류 (Windows 공유 위반 포함) */
const RETRYABLE = new Set(['EBUSY', 'EPERM', 'EACCES']);

export interface DeleteResult {
  deleted: boolean;
  /** 이미 없어서 지울 필요가 없었음 */
  alreadyGone?: boolean;
  attempts: number;
  error?: Error;
}

/**
 * 정확히 지정한 파일 하나만 삭제한다 (패턴/폴더 삭제 없음).
 * 잠금 오류면 delaysMs 간격으로 재시도한다.
 */
export async function deleteFileWithRetry(
  file: string,
  delaysMs: number[] = [500, 1000, 2000, 4000],
): Promise<DeleteResult> {
  let attempts = 0;
  for (;;) {
    attempts++;
    try {
      const st = await fs.lstat(file);
      if (!st.isFile()) {
        return { deleted: false, attempts, error: new Error(`일반 파일이 아니라서 삭제하지 않음: ${file}`) };
      }
      await fs.unlink(file);
      return { deleted: true, attempts };
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      if (err.code === 'ENOENT') return { deleted: false, alreadyGone: true, attempts };
      const delay = delaysMs[attempts - 1];
      if (!RETRYABLE.has(err.code ?? '') || delay === undefined) {
        return { deleted: false, attempts, error: err };
      }
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}

/**
 * OBS "자동으로 MP4로 리먹스"가 켜져 있으면 리플레이 저장(.mkv 등) 뒤에 같은 폴더·같은 이름의 .mp4 를 따로 만든다.
 * 저장 이벤트는 원래 파일 경로만 알려 주므로, 그 .mp4 가 다 써지면(크기가 stableMs 동안 그대로) 정확히 그 파일 하나만 지운다.
 * 지운 뒤에도 graceMs 동안 다시 생기는지 지켜본다 (쓰는 도중 잠깐 멈춘 것을 끝난 것으로 본 경우).
 * - 원본이 이미 .mp4 면 할 일 없음
 * - sinceMs 보다 오래된 파일은 이번 저장분이 아니므로 건드리지 않음
 */
export async function deleteRemuxCopy(
  source: string,
  sinceMs: number,
  opts: { timeoutMs?: number; pollMs?: number; stableMs?: number; graceMs?: number } = {},
): Promise<DeleteResult & { path: string; found: boolean }> {
  const { timeoutMs = 180_000, pollMs = 1000, stableMs = 3000, graceMs = 10_000 } = opts;
  const ext = path.extname(source);
  const copy = source.slice(0, source.length - ext.length) + '.mp4';
  if (ext.toLowerCase() === '.mp4') return { path: copy, found: false, deleted: false, attempts: 0 };
  let deadline = Date.now() + timeoutMs;
  let last: DeleteResult | null = null;
  let size = -1;
  let since = 0; // 지금 크기가 처음 보인 시각
  for (;;) {
    let st: Awaited<ReturnType<typeof fs.stat>> | null = null;
    try {
      st = await fs.stat(copy);
    } catch {
      /* 아직 없음 (또는 지운 뒤) */
    }
    if (st?.isFile()) {
      if (st.mtimeMs < sinceMs - 5000) {
        // 예전부터 있던 같은 이름 파일 — 이번 저장분이 아님
        return last ? { path: copy, found: true, ...last } : { path: copy, found: false, deleted: false, attempts: 0 };
      }
      if (st.size !== size) {
        size = st.size;
        since = Date.now();
      } else if (size > 0 && Date.now() - since >= stableMs) {
        last = await deleteFileWithRetry(copy);
        if (!last.deleted && !last.alreadyGone) return { path: copy, found: true, ...last };
        size = -1;
        deadline = Math.min(deadline, Date.now() + graceMs); // 다시 생기는지 잠깐 더 본다
      }
    }
    if (Date.now() > deadline) {
      return last ? { path: copy, found: true, ...last } : { path: copy, found: size >= 0, deleted: false, attempts: 0 };
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
}
