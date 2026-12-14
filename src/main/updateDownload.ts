// 앱 안 업데이트: 릴리스에 붙은 설치 파일을 받아, GitHub 가 알려 준 크기·SHA-256 과 같은지 확인한다.
// 이 파일은 electron 을 쓰지 않는다 — scripts/test-update.mjs 가 그대로 불러 시험한다.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { InstallerAsset } from './updateCheck';

export interface DownloadOptions {
  /** 받은 바이트 수가 늘 때마다 (많아야 0.2초에 한 번) */
  onProgress?: (received: number, total: number) => void;
  signal?: AbortSignal;
  userAgent?: string;
}

export function fileSha256(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    fs.createReadStream(file)
      .on('data', (d) => hash.update(d))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });
}

async function verified(file: string, asset: InstallerAsset): Promise<boolean> {
  try {
    return (await fs.promises.stat(file)).size === asset.size && (await fileSha256(file)) === asset.sha256;
  } catch {
    return false;
  }
}

/**
 * 설치 파일을 dir 에 받아 그 경로를 돌려준다. 이미 받아 둔 같은 파일이 있으면 다시 받지 않는다.
 * 크기나 해시가 다르면 받은 것을 지우고 예외 — 확인되지 않은 파일은 남기지 않는다.
 */
export async function downloadInstaller(asset: InstallerAsset, dir: string, opts: DownloadOptions = {}): Promise<string> {
  await fs.promises.mkdir(dir, { recursive: true });
  const dest = path.join(dir, path.basename(asset.name));
  if (await verified(dest, asset)) {
    opts.onProgress?.(asset.size, asset.size);
    return dest;
  }
  const part = `${dest}.part`;
  const res = await fetch(asset.url, { redirect: 'follow', signal: opts.signal, headers: { 'User-Agent': opts.userAgent ?? 'ReturnPlay', Accept: 'application/octet-stream' } });
  if (!res.ok || !res.body) throw new Error(`내려받기 응답 ${res.status}`);
  const declared = Number(res.headers.get('content-length') ?? asset.size);
  if (declared !== asset.size) throw new Error('파일 크기가 릴리스 정보와 다릅니다');
  const hash = createHash('sha256');
  const out = fs.createWriteStream(part);
  let received = 0;
  let lastTick = 0;
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      received += chunk.length;
      if (received > asset.size) throw new Error('파일 크기가 릴리스 정보와 다릅니다');
      hash.update(chunk);
      if (!out.write(chunk)) await new Promise<void>((r) => out.once('drain', () => r()));
      const now = Date.now();
      if (now - lastTick >= 200) {
        lastTick = now;
        opts.onProgress?.(received, asset.size);
      }
    }
    await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())));
    if (received !== asset.size) throw new Error('파일을 끝까지 받지 못했습니다');
    if (hash.digest('hex') !== asset.sha256) throw new Error('받은 파일이 릴리스의 파일과 다릅니다 (SHA-256 불일치)');
    await fs.promises.rm(dest, { force: true });
    await fs.promises.rename(part, dest);
  } catch (e) {
    out.destroy();
    await fs.promises.rm(part, { force: true }).catch(() => undefined);
    throw e;
  }
  opts.onProgress?.(asset.size, asset.size);
  return dest;
}

/** 받아 둔 설치 파일 정리: keep 만 남기고 지운다 (지난 버전 파일·받다 만 파일). 실패는 넘어간다 */
export async function cleanInstallers(dir: string, keep?: string): Promise<void> {
  let names: string[];
  try {
    names = await fs.promises.readdir(dir);
  } catch {
    return;
  }
  for (const n of names) {
    if (n === keep || !/^ReturnPlay-Setup-.*\.exe(\.part)?$/.test(n)) continue;
    await fs.promises.rm(path.join(dir, n), { force: true }).catch(() => undefined);
  }
}
