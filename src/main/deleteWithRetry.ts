import fs from 'node:fs/promises';

/** 녹화 프로그램 등이 파일을 잠깐 잡고 있을 때 나는 오류 (Windows 공유 위반 포함) */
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
