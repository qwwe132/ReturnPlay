/**
 * 설정 → 녹화 "녹화 점검": 5초 녹화해서 화면이 나오는지(까만 화면이 아닌지) 보여 준다.
 * 게임이 켜져 있으면 지금 녹화 그대로, 꺼져 있으면 모니터 화면으로 대신 확인한다 (메인 main.ts recordCheck).
 * 까만 화면 판정은 점검 동안 받은 화면 몇 장의 가장 밝은 점으로 한다 (녹화 프로그램의 검은 화면 판정과 같은 방식).
 */
import type { RecordCheckResult, Settings } from '../shared/types';

export interface RecordCheckElements {
  btn: HTMLButtonElement;
  msg: HTMLElement;
  box: HTMLElement;
  video: HTMLVideoElement;
  verdict: HTMLElement;
}

/** 이 밝기(0~255) 이하 화소만 있으면 까만 화면 (JPEG 오차 여유) */
const BLACK_MAX = 20;
const SECONDS = 5;
const METER_NAMES: Record<string, string> = { game: '게임 소리', other: '게임 외 소리', mic: '마이크' };

/** 화면 한 장의 가장 밝은 점 (0~255). 못 읽으면 -1 */
async function brightest(dataUrl: string): Promise<number> {
  const img = new Image();
  img.src = dataUrl;
  try {
    await img.decode();
  } catch {
    return -1;
  }
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 36;
  const g = c.getContext('2d');
  if (!g) return -1;
  g.drawImage(img, 0, 0, c.width, c.height);
  const px = g.getImageData(0, 0, c.width, c.height).data;
  let max = 0;
  for (let i = 0; i < px.length; i += 4) max = Math.max(max, 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]);
  return max;
}

export class RecordCheck {
  private running = false;
  private timer = 0;

  constructor(
    private el: RecordCheckElements,
    private run: () => Promise<RecordCheckResult>,
    private settings: () => Settings,
  ) {
    el.btn.addEventListener('click', () => void this.start());
  }

  /** 설정 창을 닫을 때: 영상 멈춤 (점검 자체는 메인에서 끝까지 감) */
  close(): void {
    this.el.video.pause();
  }

  private async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    const { btn, msg, box, video } = this.el;
    btn.disabled = true;
    box.hidden = true;
    video.removeAttribute('src');
    video.load();
    let left = SECONDS;
    msg.style.color = '';
    msg.textContent = `녹화 중… ${left}초 (저장한 설정으로 찍습니다)`;
    this.timer = window.setInterval(() => {
      left--;
      msg.textContent = left > 0 ? `녹화 중… ${left}초` : '영상 만드는 중…';
    }, 1000);
    try {
      const r = await this.run();
      clearInterval(this.timer);
      msg.textContent = '';
      await this.show(r);
    } catch (e) {
      clearInterval(this.timer);
      msg.style.color = 'var(--err)';
      msg.textContent = `점검 실패: ${(e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`;
    } finally {
      btn.disabled = false;
      this.running = false;
    }
  }

  private async show(r: RecordCheckResult): Promise<void> {
    const { box, video, verdict } = this.el;
    const levels = (await Promise.all(r.frames.map(brightest))).filter((v) => v >= 0);
    const black = levels.length ? levels.every((v) => v <= BLACK_MAX) : r.black;
    const lines: { text: string; cls?: 'ok' | 'bad' | 'note' }[] = [];
    const what = r.source === 'game' ? r.captureLabel : '모니터 화면';
    if (!levels.length && !r.videoUrl) lines.push({ text: `✗ 화면을 받지 못했습니다${r.videoError ? ` (${r.videoError})` : ''}`, cls: 'bad' });
    else if (black) {
      lines.push({ text: `✗ 까만 화면만 녹화됩니다 (${what})`, cls: 'bad' });
      lines.push({
        text:
          r.source === 'game'
            ? '게임을 관리자 권한으로 실행했다면 아래 "관리자 권한으로 녹화"를 켜고, 아니면 화면 캡처를 "창 캡처"나 "모니터 캡처"로 바꿔 저장한 뒤 다시 점검해 보세요.'
            : '모니터 화면도 까맣게 찍힙니다. 그래픽 드라이버를 업데이트하거나 다른 녹화 프로그램(OBS 등)의 화면 캡처가 켜져 있는지 확인해 보세요.',
        cls: 'note',
      });
    } else lines.push({ text: `✓ 화면이 녹화됩니다 (${what})${r.videoUrl ? ' — 아래 5초 영상으로 확인하세요' : ''}`, cls: 'ok' });
    if (r.source === 'monitor')
      lines.push({ text: '게임이 꺼져 있어 모니터 화면으로 대신 확인했습니다 (녹화 프로그램·저장이 되는지). 게임 화면이 찍히는지는 게임을 켜고 로비에서 다시 눌러 보세요.', cls: 'note' });
    if (r.videoError && (levels.length || r.videoUrl)) lines.push({ text: `영상 파일을 만들지 못했습니다: ${r.videoError}`, cls: 'bad' });
    const s = this.settings();
    const want = (['game', 'other', 'mic'] as const).filter((k) => (k === 'game' ? s.recordGame && r.source === 'game' : k === 'other' ? s.recordOther : s.recordMic));
    if (want.length) {
      const parts = want.map((k) => {
        const db = r.peaks[k];
        return `${METER_NAMES[k]} ${db === undefined ? '신호 없음' : db <= -60 ? '거의 무음' : `${Math.round(db)}dB`}`;
      });
      lines.push({ text: `소리: ${parts.join(' · ')}${r.source === 'monitor' ? ' (점검하는 동안 소리가 없었다면 무음으로 나옵니다)' : ''}`, cls: 'note' });
    }
    if (r.gameEcho)
      lines.push({
        text: `✗ 게임 소리가 "게임 외 소리"에도 다시 녹음됩니다 (약 ${(r.gameEcho.lagMs / 1000).toFixed(2)}초 늦게) — 클립에서 게임 소리가 메아리처럼 두 번 들립니다. 게임 소리를 받아 다시 내보내는 오디오 프로그램(SteelSeries Sonar 등)을 쓰면 생깁니다. 그 프로그램에서 게임을 빼거나, 위의 "게임 외 소리"를 끄고 저장한 뒤 다시 점검해 보세요.`,
        cls: 'bad',
      });
    verdict.replaceChildren(
      ...lines.map((l) => {
        const d = document.createElement('div');
        if (l.cls) d.className = l.cls;
        d.textContent = l.text;
        return d;
      }),
    );
    video.hidden = !r.videoUrl;
    if (r.videoUrl) {
      video.src = r.videoUrl;
      video.muted = true;
      void video.play().catch(() => undefined);
    }
    box.hidden = false;
  }
}
