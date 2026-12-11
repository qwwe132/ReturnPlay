// 베타 오류 보고 (Sentry). docs/beta-feedback-plan.md
// - 설치본에서만 켬. 개발 실행·테스트(CLIP_ASSIST_USER_DATA)는 SDK 자체를 안 켬
// - 사용자가 동의(설정 telemetry === 'on')했을 때만 전송 단계에서 내보냄. 동의 전·거절이면 아무것도 안 나감
// - 보내기 전에 사용자 폴더 경로·윈도우 사용자 이름·컴퓨터 이름을 지움. 메모리 덤프(minidump)·화면은 보내지 않음
import { app } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeSession, updateSession, type SessionContext } from '@sentry/core';
import * as Sentry from '@sentry/electron/main';
import type { MatchMetrics } from './matchMetrics';

/** 받기 전용 공개 키 (소스에 공개돼도 괜찮음 — Sentry 프로젝트에서 요청 한도·Spike Protection 켜 둠) */
const SENTRY_DSN = 'https://1e9cfe6f2c386b478a718bad1769c0fd@o4512580651450368.ingest.us.sentry.io/4512580654661632';
/** 의견·제안 폼 (Tally). 비어 있으면 "피드백 보내기" 버튼을 숨김 */
const FEEDBACK_FORM_URL = 'https://tally.so/r/aOBegy';

/** 보내지 않을 Sentry 기본 기능: 메모리 덤프(개인정보가 섞일 수 있음), 렌더러 SDK 주입(화면 오류는 IPC 로 직접 받음) */
const DROPPED_INTEGRATIONS = new Set(['SentryMinidump', 'ElectronMinidump', 'PreloadInjection', 'Screenshots']);
/** 같은 오류가 반복돼도 한 번 실행에 이만큼만 */
const MAX_SAME_REPORT = 3;
const MAX_REPORTS = 50;
/** 놓친 교전 지표는 판마다 1개 — 한 번 실행에 이만큼만 */
const MAX_MATCH_METRICS = 30;
let matchMetricsSent = 0;

let enabled = false;
let consent: () => boolean = () => false;
let reports = 0;
const sameCount = new Map<string, number>();
/** 지난 실행이 끝맺지 못한 세션 (initTelemetry 가 Sentry 를 켜기 전에 읽어 둠) */
let previousSession: SessionContext | null = null;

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
  // Sentry 가 켜지면서 이번 실행의 세션으로 덮어쓰기 전에 읽는다
  previousSession = readPreviousSession();
  Sentry.init({
    dsn: SENTRY_DSN,
    release: `returnplay@${app.getVersion()}`,
    environment: 'production',
    dataCollection: { userInfo: false },
    // 그래픽카드: 기본('basic')은 어느 카드를 쓰는지(active)가 빠짐 — 내장+외장 노트북에서 캡처 문제를 가르려면 필요.
    // 'complete' 는 첫 보고 때 한 번만 읽음 (약 0.3초)
    integrations: (defaults) => [
      ...defaults.filter((i) => !DROPPED_INTEGRATIONS.has(i.name) && i.name !== 'GpuContext'),
      Sentry.gpuContextIntegration({ infoLevel: 'complete' }),
    ],
    // 동의했을 때만 내보낸다 (오류·세션 모두). 오프라인이면 쌓아 뒀다가 다음에 보냄
    transport: (transportOptions) => {
      const inner = Sentry.makeElectronOfflineTransport()(transportOptions);
      return {
        send: (envelope) => (consent() ? inner.send(envelope) : Promise.resolve({})),
        flush: (timeout) => inner.flush(timeout),
      };
    },
    // 판 지표의 놓친 시점 목록(contexts.match.missed[i].필드)이 잘리지 않게 (기본 3)
    normalizeDepth: 5,
    beforeSend: (event) => scrubEvent(event),
    beforeBreadcrumb: (crumb) => scrubValue(crumb),
  });
}

/**
 * Sentry 는 실행 중인 세션을 sentry/session.json 에 1분마다 저장하고, 트레이 "종료"처럼 정상으로 끝나면 보낸 뒤 지운다.
 * 파일이 남아 있으면 지난 실행은 그렇게 끝나지 못한 것: 'ok' = 멈춤·강제 종료, 'exited' = Windows 종료·로그오프·app.exit.
 * 이걸 다음 실행 때 보내는 일은 Sentry 에선 메모리 덤프 기능이 하는데, 그 기능을 뺐으므로(DROPPED_INTEGRATIONS) 직접 한다
 */
function readPreviousSession(): SessionContext | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'sentry', 'session.json'), 'utf8')) as SessionContext;
    return raw && (raw.status === 'ok' || raw.status === 'exited') ? raw : null;
  } catch {
    return null; // 지난 실행이 정상으로 끝남(파일 없음) 또는 읽을 수 없음
  }
}

/** 지난 실행의 세션을 보낸다 — 설정을 불러와 동의 여부를 알 수 있게 된 뒤 한 번 부름 */
export function sendPreviousSession(): void {
  const prev = previousSession;
  previousSession = null;
  const client = Sentry.getClient();
  if (!enabled || !prev || !client || !consent()) return;
  const session = makeSession(prev);
  // 끝난 시각은 마지막으로 저장된 시각 (지금으로 두면 꺼져 있던 시간까지 실행 시간에 들어감)
  if (prev.status === 'ok') updateSession(session, { status: 'abnormal', errors: session.errors + 1, timestamp: prev.timestamp });
  else updateSession(session, { timestamp: prev.timestamp });
  client.sendSession(session);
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

/**
 * 놓친 교전 자동 지표 (docs/beta-feedback-plan.md 2-0). 오류와 같은 동의를 따르고 오프라인이면 쌓였다가 나감.
 * Sentry 에서 한 이슈("판 감지 지표")로 묶이고, 환경·덮은 수는 태그라 이슈 화면·Discover 에서 걸러 볼 수 있음
 */
export function reportMatchMetrics(m: MatchMetrics, sampleRate: number, env: Record<string, string | number | boolean | undefined>): void {
  if (!enabled || matchMetricsSent >= MAX_MATCH_METRICS) return;
  matchMetricsSent++;
  Sentry.withScope((scope) => {
    scope.setLevel('info');
    scope.setFingerprint(['match-metrics']);
    scope.setTag('source', 'match-metrics');
    for (const [k, v] of Object.entries(env)) if (v !== undefined) scope.setTag(k, String(v));
    scope.setTags({
      sample_rate: String(sampleRate),
      practice: String(m.practice),
      counter_source: m.counterSource,
      k_total: String(m.k.total),
      k_missed: String(m.k.total - m.k.detected),
      a_total: String(m.a.total),
      a_missed: String(m.a.total - m.a.detected),
    });
    scope.setContext('match', { ...m });
    Sentry.captureMessage('판 감지 지표');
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
