/**
 * 게임 소리가 "게임 외 소리" 트랙에도 다시 녹음되는지(메아리) 재는 계산.
 *
 * "게임 외 소리"는 게임 프로세스만 빼고 PC 의 모든 소리를 녹음한다. 그런데 게임 소리를 받아 다시 내보내는
 * 오디오 프로그램(SteelSeries Sonar 등)을 쓰면, 그 프로그램이 내보낸 게임 소리가 게임 외 소리 트랙에
 * 0.1초쯤 늦게 한 번 더 들어가 합본 트랙에서 메아리가 된다 (0.7.0 피드백).
 * 두 트랙이 조금 밀린 채 거의 같은 모양이면 그 경우다.
 */

export interface EchoResult {
  /** 가장 잘 맞는 밀림에서의 닮은 정도 (0~1, 1 = 같은 소리) */
  corr: number;
  /** 게임 외 소리가 게임 소리보다 늦은 시간 (ms) */
  lagMs: number;
}

/** 이 정도로 닮으면 같은 소리가 다시 녹음된 것으로 본다. 피드백의 실제 값은 0.90~0.96(게임 외 소리에 게임 소리만 있을 때)이고,
 *  디스코드·음악이 같이 크게 들어 있으면 0.4 근처까지 내려간다 (합성 영상으로 확인). 서로 다른 소리는 0.2 아래 */
export const ECHO_CORR_MIN = 0.4;
/** 이보다 조용한 트랙은 재지 않는다 (RMS, 약 -54 dBFS) */
const SILENT_RMS = 0.002;
const MAX_LAG_SEC = 0.3;

function rms(x: Float32Array): number {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, x.length));
}

/**
 * game·other: 같은 구간의 모노 샘플 (-1~1), rate: 샘플 수/초.
 * other 를 0~0.3초 늦춰 가며 game 과 가장 닮은 밀림을 찾는다. 둘 중 하나가 조용하면 null.
 */
export function measureEcho(game: Float32Array, other: Float32Array, rate: number): EchoResult | null {
  const n = Math.min(game.length, other.length);
  const maxLag = Math.min(Math.floor(MAX_LAG_SEC * rate), n - Math.floor(rate / 2));
  if (maxLag <= 0) return null; // 0.5초보다 짧으면 재지 않는다
  if (rms(game.subarray(0, n)) < SILENT_RMS || rms(other.subarray(0, n)) < SILENT_RMS) return null;
  let best = { corr: 0, lagMs: 0 };
  for (let lag = 0; lag <= maxLag; lag++) {
    let ab = 0;
    let aa = 0;
    let bb = 0;
    const len = n - lag;
    for (let i = 0; i < len; i++) {
      const a = game[i];
      const b = other[i + lag];
      ab += a * b;
      aa += a * a;
      bb += b * b;
    }
    if (aa <= 0 || bb <= 0) continue;
    const c = ab / Math.sqrt(aa * bb);
    if (c > best.corr) best = { corr: c, lagMs: Math.round((lag / rate) * 1000) };
  }
  return best;
}

/** 16비트 PCM(리틀 엔디언, 모노) → -1~1 샘플 */
export function pcm16ToFloat(buf: Uint8Array): Float32Array {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength - (buf.byteLength % 2));
  const out = new Float32Array(view.byteLength / 2);
  for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true) / 32768;
  return out;
}
