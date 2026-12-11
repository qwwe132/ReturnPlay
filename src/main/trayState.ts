/**
 * 트레이 아이콘 상태: 대기 / 녹화 중 / 문제. 아이콘 색 점과 툴팁에 쓴다 (main.ts updateTray).
 * 처음 쓰는 사람이 창을 열지 않고도 "지금 녹화가 되고 있는지"를 알 수 있게 하는 것이 목적.
 */
import type { AutoStatus, DetectorStatus, RecorderStatus } from '../shared/types';

export type TrayLevel = 'idle' | 'rec' | 'problem';

export interface TrayInput {
  auto: AutoStatus;
  recorder: RecorderStatus;
  detector: DetectorStatus;
  /** 게임 프로세스가 떠 있는지 (게임 감시) */
  gameRunning: boolean;
  /** 게임 감시 설정 (꺼져 있으면 녹화 프로그램을 늘 켜 둠) */
  autoGame: boolean;
  /** 녹화 프로그램이 켜지면 버퍼 자동 시작 */
  autoStartBuffer: boolean;
  /** 감지를 켜 둬야 하는 때인지 (main.ts shouldDetect) */
  detectWanted: boolean;
  /** 녹화 화면이 까맣게 이어진 시간 (ms, 아니면 0) */
  blackForMs: number;
}

/** 이 시간 넘게 까만 화면이면 문제로 (로딩 화면 등 잠깐 까만 것은 넘어감) */
export const BLACK_PROBLEM_MS = 15_000;

const PHASE_IDLE: Record<string, string> = {
  off: '게임 감시 꺼짐',
  waiting: '게임 기다리는 중',
  connecting: '녹화 준비 중',
  detecting: '게임 켜짐',
  finishing: '클립 정리 중',
};

export function trayState(i: TrayInput): { level: TrayLevel; text: string } {
  const r = i.recorder;
  // 녹화가 돌아야 하는 때: 게임 감시면 게임이 떠 있는 동안, 아니면 늘 (버퍼 자동 시작일 때)
  const wantRecording = i.autoGame ? i.gameRunning : i.autoStartBuffer;
  if (i.auto.phase === 'error') return { level: 'problem', text: `문제: ${i.auto.message || '게임 감시 오류'}` };
  if (wantRecording && !r.connected && !r.connecting) {
    return { level: 'problem', text: `문제: 녹화 프로그램이 꺼져 있음${r.error ? ` (${r.error})` : ''}` };
  }
  if (wantRecording && r.connected && !r.bufferActive && i.auto.phase !== 'connecting') {
    return { level: 'problem', text: '문제: 녹화(리플레이 버퍼)가 꺼져 있음' };
  }
  if (r.bufferActive && i.blackForMs >= BLACK_PROBLEM_MS) return { level: 'problem', text: '문제: 화면이 까맣게 녹화되는 중 (화면 캡처 실패)' };
  if (i.detectWanted && i.gameRunning && i.detector.error) return { level: 'problem', text: `문제: 교전 감지 오류 (${i.detector.error})` };
  if (r.bufferActive) return { level: 'rec', text: i.auto.inMatch ? '녹화 중 — 판 진행 중, 교전 감지 중' : '녹화 중' };
  return { level: 'idle', text: `대기 — ${PHASE_IDLE[i.auto.phase] ?? i.auto.phase}` };
}
