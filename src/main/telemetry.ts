// 베타 오류 보고 (Sentry). docs/beta-feedback-plan.md
// - 설치본에서만 켬. 개발 실행·테스트(CLIP_ASSIST_USER_DATA)는 SDK 자체를 안 켬
// - 사용자가 동의(설정 telemetry === 'on')했을 때만 전송 단계에서 내보냄. 동의 전·거절이면 아무것도 안 나감
// - 보내기 전에 사용자 폴더 경로·윈도우 사용자 이름·컴퓨터 이름을 지움. 메모리 덤프(minidump)·화면은 보내지 않음
import { app } from 'electron';
import os from 'node:os';
import * as Sentry from '@sentry/electron/main';

/** 받기 전용 공개 키 (소스에 공개돼도 괜찮음 — Sentry 프로젝트에서 요청 한도·Spike Protection 켜 둠) */
const SENTRY_DSN = 'https://1e9cfe6f2c386b478a718bad1769c0fd@o4512580651450368.ingest.us.sentry.io/4512580654661632';
/** 의견·제안 폼 (Tally). 비어 있으면 "피드백 보내기" 버튼을 숨김 */
const FEEDBACK_FORM_URL = 'https://tally.so/r/aOBegy';

/** 보내지 않을 Sentry 기본 기능: 메모리 덤프(개인정보가 섞일 수 있음), 렌더러 SDK 주입(화면 오류는 IPC 로 직접 받음) */
const DROPPED_INTEGRATIONS = new Set(['SentryMinidump', 'ElectronMinidump', 'PreloadInjection', 'Screenshots']);
/** 같은 오류가 반복돼도 한 번 실행에 이만큼만 */
const MAX_SAME_REPORT = 3;
const MAX_REPORTS = 50;

let enabled = false;
let consent: () => boolean = () => false;
let reports = 0;
const sameCount = new Map<string, number>();

/**
 * 이 실행에서 오류 보고를 쓸 수 있는지 (설치본이고 테스트가 아님) — 동의 창·설정 항목을 보일지.
 * CLIP_ASSIST_CONSENT_PREVIEW=1 은 화면 시험용: 동의 창·설정 항목만 보이고 Sentry 는 켜지지 않음
 */
export function telemetryAvailable(): boolean {
  return enabled || process.env.CLIP_ASSIST_CONSENT_PREVIEW === '1';
}

/** 피드백 폼 주소 (앱 버전을 숨은 필드로). 폼이 없으면 '' */
export function feedbackUrl(): string {
  if (!FEEDBACK_FORM_URL) return '';
  const u = new URL(FEEDBACK_FORM_URL);
  u.searchParams.set('version', app.getVersion());
  return u.href;
}

/** app ready 전에 불러야 함 (main.ts 맨 위). allowed() 는 보낼 때마다 다시 물어봄 */
export function initTelemetry(opts: { active: boolean; allowed: () => boolean }): void {
  if (!opts.active) return;
  consent = opts.allowed;
  enabled = true;
  Sentry.init({
    dsn: SENTRY_DSN,
    release: `returnplay@${app.getVersion()}`,
    environment: 'production',
    dataCollection: { userInfo: false },
    integrations: (defaults) => defaults.filter((i) => !DROPPED_INTEGRATIONS.has(i.name)),
    // 동의했을 때만 내보낸다 (오류·세션 모두). 오프라인이면 쌓아 뒀다가 다음에 보냄
    transport: (transportOptions) => {
      const inner = Sentry.makeElectronOfflineTransport()(transportOptions);
      return {
        send: (envelope) => (consent() ? inner.send(envelope) : Promise.resolve({})),
        flush: (timeout) => inner.flush(timeout),
      };
    },
    beforeSend: (event) => scrubEvent(event),
    beforeBreadcrumb: (crumb) => scrubValue(crumb),
  });
}

/** 오류 하나 보고 (동의 안 했으면 전송 단계에서 버려짐) */
export function reportError(err: unknown, context: { source: string; extra?: Record<string, unknown> }): void {
  if (!enabled || !allowMore(`${context.source}:${(err as Error)?.message ?? String(err)}`)) return;
  Sentry.withScope((scope) => {
    scope.setTag('source', context.source);
    if (context.extra) scope.setExtras(context.extra);
    Sentry.captureException(err);
  });
}

/** 예외가 아닌 이상 상황 (녹화 프로그램 비정상 종료, 관리자 권한 필요 등) */
export function reportProblem(message: string, context: { source: string; level?: 'error' | 'warning'; extra?: Record<string, unknown> }): void {
  if (!enabled || !allowMore(`${context.source}:${message}`)) return;
  Sentry.withScope((scope) => {
    scope.setTag('source', context.source);
    scope.setLevel(context.level ?? 'error');
    if (context.extra) scope.setExtras(context.extra);
    Sentry.captureMessage(message);
  });
}

/** 화면(렌더러)에서 넘어온 오류 — 스택은 화면 쪽 것을 그대로 씀 */
export function reportRendererError(e: { message: string; stack?: string; kind: string }): void {
  const err = new Error(String(e.message).slice(0, 500));
  err.name = e.kind === 'rejection' ? 'UnhandledRejection' : 'RendererError';
  if (e.stack) err.stack = String(e.stack).slice(0, 4000);
  reportError(err, { source: 'renderer' });
}

/** 종료 전에 쌓인 보고를 내보냄 */
export async function flushTelemetry(): Promise<void> {
  if (enabled) await Sentry.flush(2000).catch(() => undefined);
}

function allowMore(key: string): boolean {
  if (reports >= MAX_REPORTS) return false;
  const n = sameCount.get(key) ?? 0;
  if (n >= MAX_SAME_REPORT) return false;
  sameCount.set(key, n + 1);
  reports++;
  return true;
}

// ---------- 개인정보 지우기 ----------

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 사용자 폴더(C:\Users\이름)와 사용자 이름. 경로는 \ · / · \\(JSON) 모양을 모두 */
const SCRUB: Array<[RegExp, string]> = (() => {
  const rules: Array<[RegExp, string]> = [];
  const home = os.homedir();
  if (home) {
    const parts = home.split(/[\\/]+/).filter(Boolean);
    rules.push([new RegExp(parts.map(escapeRe).join('[\\\\/]+'), 'gi'), '~']);
  }
  const user = (() => {
    try {
      return os.userInfo().username;
    } catch {
      return process.env.USERNAME ?? '';
    }
  })();
  if (user && user.length >= 2) rules.push([new RegExp(escapeRe(user), 'gi'), '<user>']);
  const host = os.hostname();
  if (host && host.length >= 2) rules.push([new RegExp(escapeRe(host), 'gi'), '<pc>']);
  return rules;
})();

export function scrubText(s: string): string {
  let out = s;
  for (const [re, to] of SCRUB) out = out.replace(re, to);
  return out;
}

function scrubValue<T>(v: T): T {
  try {
    return JSON.parse(scrubText(JSON.stringify(v))) as T;
  } catch {
    return v;
  }
}

function scrubEvent<T extends { server_name?: string; user?: unknown; contexts?: Record<string, unknown> }>(event: T): T {
  const out = scrubValue(event);
  delete out.server_name;
  delete out.user;
  const device = out.contexts?.device as { name?: string } | undefined;
  if (device) delete device.name;
  return out;
}
