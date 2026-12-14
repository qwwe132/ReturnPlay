import { isUncertainClip, type Clip, type ClipFeedback, type EngagementTag, type GameRecord } from '../shared/types';

/** 사용자가 남긴 감지 판정을 개선 분석용 리포트(md + json)로 정리 (파일은 쓰지 않는 순수 함수) */

export interface ReportMeta {
  appVersion: string;
  generatedAt: number;
  minPvpScore: number;
  detectFps: number;
  badgeMode?: string;
  frameSize?: string;
  profile?: string;
}

/** 리포트를 남에게 보내도 윈도우 사용자명 등이 드러나지 않게 클립은 파일 이름만 남긴다 */
export function clipFileName(p: string): string {
  return p.split(/[\\/]/).pop() ?? p;
}

interface EngSummary {
  startOffsetSec: number;
  endOffsetSec: number;
  durationSec: number;
  score: number;
  signals: string[];
  kDelta: number;
  aDelta: number;
  tkDelta: number;
  died: boolean;
  teammateDeaths: number;
  teamCombatRatio: number;
  countersAvailable: boolean;
  enemySamples?: number;
  enemyTeams?: string[];
}

export interface ReportEntry {
  no: number;
  kind: ClipFeedback['kind'];
  verdict: string;
  /** 판정 시각 (로컬 시각 문자열) */
  at: string;
  atMs: number;
  game: { id: string; start: string; endReason?: string } | null;
  clip: { id: string; file: string; start: string; durationSec: number; uncertain: boolean };
  /** 클립(영상) 안 위치 (초) */
  offsetSec: number;
  /** confirm/reject: 판정한 교전. missed 면 null */
  engagement: EngSummary | null;
  /** missed: 그 클립에서 판정 위치 ±30초 안의 감지 교전 (없으면 빈 배열 = 감지 자체가 없음) */
  nearby: EngSummary[];
}

export interface Report {
  meta: ReportMeta & { generated: string };
  summary: { confirm: number; reject: number; missed: number; rejectSignals: Record<string, number> };
  entries: ReportEntry[];
}

const VERDICT: Record<ClipFeedback['kind'], string> = {
  confirm: '교전 맞음',
  reject: '교전 아님 (오탐)',
  missed: '놓친 교전',
};

const SIGNAL_TEXT: Record<string, string> = {
  kill_delta: '킬',
  assist_delta: '어시',
  death: '사망',
  teammate_death: '팀원 사망',
  team_fight: '팀원 교전',
  enemy_visible: '적 보임',
  teammate_only: '나 없이 팀원 교전',
  teammate_death_far: '팀원 사망(화면 밖)',
  spectate: '관전',
};

const p2 = (n: number) => String(n).padStart(2, '0');
function local(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
}
const r1 = (n: number) => Math.round(n * 10) / 10;
const mmss = (s: number) => `${Math.floor(s / 60)}:${p2(Math.floor(s % 60))}`;

function summarize(t: EngagementTag, clip: Clip): EngSummary {
  return {
    startOffsetSec: r1((t.start - clip.startAt) / 1000),
    endOffsetSec: r1((t.end - clip.startAt) / 1000),
    durationSec: r1((t.end - t.start) / 1000),
    score: t.score,
    signals: t.signals,
    kDelta: t.kDelta,
    aDelta: t.aDelta,
    tkDelta: t.tkDelta,
    died: t.died,
    teammateDeaths: t.teammateDeaths,
    teamCombatRatio: t.teamCombatRatio,
    countersAvailable: t.countersAvailable,
    enemySamples: t.enemySamples,
    enemyTeams: t.enemyTeams,
  };
}

export function buildFeedbackReport(clips: Clip[], games: GameRecord[], meta: ReportMeta): { report: Report; md: string } {
  const rows: { fb: ClipFeedback; clip: Clip }[] = [];
  for (const clip of clips) for (const fb of clip.feedback ?? []) rows.push({ fb, clip });
  rows.sort((a, b) => a.fb.at - b.fb.at);

  const entries: ReportEntry[] = rows.map(({ fb, clip }, i) => {
    const g = games.find((x) => fb.at >= x.startAt && fb.at <= (x.endAt ?? Infinity)) ?? null;
    const tag = fb.kind !== 'missed' ? (clip.engagements ?? []).find((t) => t.start === fb.engStart) : undefined;
    const nearby =
      fb.kind === 'missed' ? (clip.engagements ?? []).filter((t) => t.end >= fb.at - 30_000 && t.start <= fb.at + 30_000).map((t) => summarize(t, clip)) : [];
    return {
      no: i + 1,
      kind: fb.kind,
      verdict: VERDICT[fb.kind],
      at: local(fb.at),
      atMs: fb.at,
      game: g ? { id: g.id, start: local(g.startAt), endReason: g.endReason } : null,
      clip: { id: clip.id, file: clipFileName(clip.filePath), start: local(clip.startAt), durationSec: r1(clip.duration), uncertain: isUncertainClip(clip) },
      offsetSec: r1((fb.at - clip.startAt) / 1000),
      engagement: tag ? summarize(tag, clip) : null,
      nearby,
    };
  });

  const rejectSignals: Record<string, number> = {};
  for (const e of entries) if (e.kind === 'reject') for (const s of e.engagement?.signals ?? []) rejectSignals[s] = (rejectSignals[s] ?? 0) + 1;
  const report: Report = {
    meta: { ...meta, generated: local(meta.generatedAt) },
    summary: {
      confirm: entries.filter((e) => e.kind === 'confirm').length,
      reject: entries.filter((e) => e.kind === 'reject').length,
      missed: entries.filter((e) => e.kind === 'missed').length,
      rejectSignals,
    },
    entries,
  };

  const sig = (s: string[]) => s.map((x) => SIGNAL_TEXT[x] ?? x).join('·') || '-';
  const engText = (e: EngSummary) =>
    `PvP ${(e.score ?? 0).toFixed(2)} (${sig(e.signals ?? [])}) · ${mmss(e.startOffsetSec)}~${mmss(e.endOffsetSec)} · K+${e.kDelta ?? '-'} A+${e.aDelta ?? '-'}${e.died ? ' 사망' : ''}${e.teammateDeaths ? ` 팀원사망${e.teammateDeaths}` : ''} · 팀교전 ${Number.isFinite(e.teamCombatRatio) ? `${Math.round(e.teamCombatRatio * 100)}%` : '-'}`;
  const lines = [
    `# 감지 판정 리포트 (${report.meta.generated})`,
    '',
    `- 앱 ${meta.appVersion} · 최소 PvP 점수 ${meta.minPvpScore} · 감지 ${meta.detectFps}fps · 배지 ${meta.badgeMode ?? '-'} · 화면 ${meta.frameSize ?? '-'} (${meta.profile ?? '-'})`,
    `- 교전 맞음 ${report.summary.confirm} · **교전 아님(오탐) ${report.summary.reject}** · **놓친 교전 ${report.summary.missed}**`,
    `- 오탐 신호: ${Object.entries(rejectSignals).map(([k, v]) => `${SIGNAL_TEXT[k] ?? k} ${v}`).join(', ') || '-'}`,
    '',
    '| # | 판정 | 시각 | 판 시작 | 클립 파일 | 영상 위치 | 감지 |',
    '|---|---|---|---|---|---|---|',
    ...entries.map((e) => {
      const det = e.engagement
        ? engText(e.engagement)
        : e.nearby.length
          ? `근처 감지: ${e.nearby.map(engText).join(' / ')}`
          : `감지 없음${e.clip.uncertain ? ' (사냥/불확실 클립)' : ''}`;
      const file = e.clip.file.replace(/\|/g, '\\|');
      return `| ${e.no} | ${e.verdict} | ${e.at} | ${e.game?.start ?? '-'} | \`${file}\` | ${mmss(e.offsetSec)} | ${det} |`;
    }),
    '',
    '같은 내용의 기계용 데이터는 같은 이름의 .json 파일에 있습니다.',
    '',
  ];
  return { report, md: lines.join('\n') };
}
