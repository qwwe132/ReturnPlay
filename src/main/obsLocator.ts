import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const EXE_REL = path.join('bin', '64bit', 'obs64.exe');

function regQuery(key: string, value?: string): Promise<string | null> {
  const args = ['query', key, ...(value ? ['/v', value] : ['/ve'])];
  return new Promise((resolve) => {
    execFile('reg', args, { windowsHide: true, timeout: 5000 }, (err, out) => {
      if (err) return resolve(null);
      const m = /REG_(?:EXPAND_)?SZ\s+(.+)$/m.exec(out);
      resolve(m ? m[1].trim() : null);
    });
  });
}

/** Steam 라이브러리 폴더들 (Steam 판 OBS 용) */
async function steamLibraries(): Promise<string[]> {
  const steam = (await regQuery('HKCU\\Software\\Valve\\Steam', 'SteamPath')) ?? 'C:\\Program Files (x86)\\Steam';
  const libs = [path.normalize(steam)];
  try {
    const vdf = fs.readFileSync(path.join(steam, 'steamapps', 'libraryfolders.vdf'), 'utf8');
    for (const m of vdf.matchAll(/"path"\s+"([^"]+)"/g)) libs.push(path.normalize(m[1].replace(/\\\\/g, '\\')));
  } catch {
    /* Steam 없음 */
  }
  return [...new Set(libs)];
}

/**
 * OBS 실행 파일 찾기.
 * 설정값 → 레지스트리(설치 프로그램이 남기는 HKLM\SOFTWARE\OBS Studio) → 기본 설치 폴더 → Steam 판 순.
 */
export async function locateObs(configured: string): Promise<string | null> {
  const c = configured.trim();
  if (c) return fs.existsSync(c) ? c : null;
  const candidates: string[] = [];
  for (const key of ['HKLM\\SOFTWARE\\OBS Studio', 'HKLM\\SOFTWARE\\WOW6432Node\\OBS Studio', 'HKCU\\SOFTWARE\\OBS Studio']) {
    const dir = await regQuery(key);
    if (dir) candidates.push(path.join(dir, EXE_REL));
  }
  for (const env of ['ProgramFiles', 'ProgramW6432', 'ProgramFiles(x86)']) {
    const base = process.env[env];
    if (base) candidates.push(path.join(base, 'obs-studio', EXE_REL));
  }
  for (const lib of await steamLibraries()) candidates.push(path.join(lib, 'steamapps', 'common', 'OBS Studio', EXE_REL));
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}
