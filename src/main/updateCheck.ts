// 새 버전 알림: GitHub 릴리스 목록에서 가장 높은 버전을 찾는다 (자동 업데이트는 아님, docs/decisions.md 2026-12-11).
// 이 파일은 electron 을 쓰지 않는다 — scripts/test-update.mjs 가 그대로 불러 시험한다.

/** 릴리스 목록 (`releases/latest` 는 Pre-release 를 안 돌려줘서 안 씀, decisions.md 2026-12-09) */
export const RELEASES_API = 'https://api.github.com/repos/qwwe132/ReturnPlay/releases?per_page=10';
/** [받기] 로 여는 주소는 이 저장소의 릴리스 페이지만 */
export const RELEASE_PAGE_PREFIX = 'https://github.com/qwwe132/ReturnPlay/releases/';

export interface UpdateInfo {
  /** "0.3.5" (v 없이) */
  version: string;
  /** 그 릴리스 페이지 */
  url: string;
}

/** "0.3.10" · "v0.3.10" → [0, 3, 10]. 다른 모양(0.3, 0.3.4-beta, 1.2.3.4 등)은 null */
export function parseVersion(text: unknown): [number, number, number] | null {
  const m = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(String(text ?? '').trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** 숫자 단위 비교 (a > b 면 양수). 둘 중 하나라도 버전 모양이 아니면 0 */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

export function isReleasePage(url: unknown): url is string {
  return typeof url === 'string' && url.startsWith(RELEASE_PAGE_PREFIX) && !/[\s"'<>\\]/.test(url);
}

/** GitHub 응답에서 draft 를 빼고(Pre-release 는 넣음) 태그가 vX.Y.Z 이고 주소가 이 저장소 릴리스인 것 중 가장 높은 버전 */
export function pickLatest(releases: unknown): UpdateInfo | null {
  if (!Array.isArray(releases)) return null;
  let best: UpdateInfo | null = null;
  for (const r of releases as Array<Record<string, unknown>>) {
    if (!r || typeof r !== 'object' || r.draft) continue;
    const tag = String(r.tag_name ?? '');
    if (!/^v/.test(tag)) continue;
    const v = parseVersion(tag);
    if (!v || !isReleasePage(r.html_url)) continue;
    const version = v.join('.');
    if (!best || compareVersions(version, best.version) > 0) best = { version, url: r.html_url };
  }
  return best;
}

/** 지금 버전보다 높은 릴리스가 있으면 그것, 없으면 null. 확인하지 못하면 예외. 보내는 것은 User-Agent(앱 이름·버전)와 Accept 뿐 */
export async function checkForUpdate(current: string, timeoutMs = 10_000, api = RELEASES_API): Promise<UpdateInfo | null> {
  const res = await fetch(api, {
    headers: { 'User-Agent': `ReturnPlay/${current}`, Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`GitHub 응답 ${res.status}`);
  const latest = pickLatest(await res.json());
  // 읽을 수 있는 릴리스가 하나도 없으면 "최신"이라고 말할 수 없다
  if (!latest) throw new Error('릴리스 목록을 읽지 못함');
  return compareVersions(latest.version, current) > 0 ? latest : null;
}
