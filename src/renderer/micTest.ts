/**
 * 설정 화면의 마이크 장치 고르기 + 마이크 테스트.
 *
 * 장치 목록은 녹화 프로그램이 읽은 WASAPI 장치(id 를 그대로 설정에 저장 → 녹화 프로그램이 그 장치를 녹음).
 * 테스트는 앱 화면이 같은 장치를 직접 연다: 윈도우 장치 이름 = 크로뮴 장치 이름(label)으로 짝을 찾는다.
 * 녹화 프로그램이나 게임이 켜져 있지 않아도 된다.
 * 마이크 크기 슬라이더도 반영한다: 녹화 프로그램처럼 키운 뒤 -1dB 를 넘는 소리는 리미터로 누른다 (recorder/src/gain_limiter.h).
 * 입력 감도(게이트)도 흉내 낸다: 키운 뒤 크기가 기준을 넘으면 열고, 기준 -6dB 아래로 0.25초 머물면 닫는다.
 * 화면 갱신 주기(약 16ms)로 여닫아서 녹화 프로그램보다 말 첫머리가 조금 더 잘릴 수 있다 — 기준을 잡는 용도.
 */
import type { MicDevice } from '../shared/types';

export interface MicTestElements {
  select: HTMLSelectElement;
  level: HTMLElement; // 음량 막대 안쪽 (width % 로 그림)
  levelText: HTMLElement;
  btnListen: HTMLButtonElement;
  btnRecord: HTMLButtonElement;
  msg: HTMLElement;
  mono: HTMLInputElement;
  volume: HTMLInputElement; // 마이크 크기 % (0~300)
  gate: HTMLInputElement; // 입력 감도 dB (-60 = 끔)
  gateMark: HTMLElement; // 음량 막대 위의 기준선
}

const GATE_CLOSE_DB = 6; // 닫는 기준 = 여는 기준 - 6dB
const GATE_HOLD_MS = 250;

const RECORD_SEC = 5;

export class MicTest {
  private mics: MicDevice[] = [];
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private gain: GainNode | null = null;
  private gateNode: GainNode | null = null;
  private out: AudioNode | null = null; // 크기·리미터를 거친 소리 (음량 막대·녹음이 이걸 씀)
  private raf = 0;
  private recorder: MediaRecorder | null = null;
  private player: HTMLAudioElement | null = null;
  private playerUrl = '';
  private countdown = 0;
  private discard = false; // 닫는 중 — 녹음이 끝나도 재생하지 않음
  /** 마이크를 여는 중이면 그 작업 (다 열리기 전에 또 누르면 하나 더 열지 않고 이걸 기다린다) */
  private opening: Promise<void> | null = null;
  /** 멈출 때마다 올라감 — 그 전에 열기 시작한 마이크가 뒤늦게 열리면 바로 닫으려고 */
  private gen = 0;
  private starting = false; // 녹음을 시작하려고 마이크를 기다리는 중

  constructor(
    private el: MicTestElements,
    private listMics: () => Promise<MicDevice[]>,
  ) {
    // 여는 중에 다시 누르면 열기를 그만둔다
    el.btnListen.addEventListener('click', () => void (this.stream || this.opening ? this.stop() : this.listen()));
    el.btnRecord.addEventListener('click', () => void this.recordAndPlay());
    // 장치를 바꾸면 듣던 것을 멈춘다 (새 장치로 다시 누르게)
    el.select.addEventListener('change', () => this.close());
    // 슬라이더를 움직이면 듣는 중에도 바로 반영
    el.volume.addEventListener('input', () => {
      if (this.gain && this.ctx) this.gain.gain.setTargetAtTime(this.volume(), this.ctx.currentTime, 0.02);
    });
    el.gate.addEventListener('input', () => this.renderGateMark());
  }

  /** 입력 감도 기준 (dB). 끔이면 null */
  private gateDb(): number | null {
    const v = Number(this.el.gate.value);
    return Number.isFinite(v) && v > -60 ? Math.min(-10, v) : null;
  }

  /** 음량 막대 위의 기준선 (설정을 열 때·슬라이더를 움직일 때) */
  renderGateMark(): void {
    const th = this.gateDb();
    this.el.gateMark.hidden = th === null;
    if (th !== null) this.el.gateMark.style.left = `${((th + 60) / 60) * 100}%`;
  }

  private volume(): number {
    const v = Number(this.el.volume.value);
    return Number.isFinite(v) ? Math.min(3, Math.max(0, v / 100)) : 1;
  }

  /** 설정을 열 때: 장치 목록을 다시 읽어 채우고 저장된 값을 고른다 */
  async load(saved: string): Promise<void> {
    const sel = this.el.select;
    if (!sel.options.length) this.fill(saved); // 목록을 읽는 동안에도 저장값이 보이게
    try {
      this.mics = await this.listMics();
    } catch {
      this.mics = [];
    }
    this.fill(saved);
  }

  /** 지금 고른 값 (저장용) */
  value(): string {
    return this.el.select.value || 'default';
  }

  private fill(saved: string): void {
    const sel = this.el.select;
    sel.textContent = '';
    const def = this.mics.find((m) => m.default);
    sel.add(new Option(def ? `윈도우 기본 장치 (지금: ${def.name})` : '윈도우 기본 장치', 'default'));
    for (const m of this.mics) sel.add(new Option(m.name, m.id));
    if (saved && saved !== 'default' && !this.mics.some((m) => m.id === saved)) {
      // 고른 장치가 빠져 있음 — 설정은 그대로 두고(다시 꽂으면 그 장치로), 녹화는 기본 장치로 대신한다
      sel.add(new Option(this.mics.length ? '고른 마이크 (지금 연결 안 됨 — 기본 장치로 녹음)' : '고른 마이크', saved));
    }
    sel.value = saved || 'default';
    if (!sel.value) sel.value = 'default';
  }

  /** 고른 장치에 맞는 크로뮴 장치 id */
  private async browserDeviceId(): Promise<string | null> {
    const chosen = this.value();
    if (chosen === 'default') return 'default'; // 크로뮴 'default' = 윈도우 기본 장치(콘솔)
    const name = this.mics.find((m) => m.id === chosen)?.name;
    if (!name) return null;
    let devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
    if (devices.every((d) => !d.label)) {
      // 이름(label)은 한 번 마이크를 열어 본 뒤에야 나온다
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.getTracks().forEach((t) => t.stop());
      devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
    }
    const real = devices.filter((d) => d.deviceId !== 'default' && d.deviceId !== 'communications');
    const hit = real.find((d) => d.label === name) ?? real.find((d) => d.label.includes(name) || name.includes(d.label));
    return hit?.deviceId ?? null;
  }

  private async open(): Promise<MediaStream | null> {
    const id = await this.browserDeviceId();
    if (!id) {
      this.say('이 마이크를 찾지 못했습니다. 연결을 확인하고 설정을 다시 열어 보세요', true);
      return null;
    }
    // 녹화와 같게 들리도록 소리 보정(잡음 제거·자동 음량)은 끈다
    return navigator.mediaDevices.getUserMedia({
      audio: { deviceId: { exact: id }, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
  }

  /** 실시간 음량 막대 */
  private listen(): Promise<void> {
    if (this.opening) return this.opening;
    const p = this.startListening().finally(() => {
      if (this.opening === p) this.opening = null;
    });
    return (this.opening = p);
  }

  private async startListening(): Promise<void> {
    this.stopPlayback();
    const gen = this.gen;
    try {
      const stream = await this.open();
      if (!stream) return;
      if (gen !== this.gen) {
        // 여는 사이에 멈췄거나 설정을 닫았다 — 켜 두지 않는다
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.stream = stream;
      this.ctx = new AudioContext();
      const src = this.ctx.createMediaStreamSource(stream);
      this.gain = this.ctx.createGain();
      this.gain.gain.value = this.volume();
      // 녹화 프로그램의 리미터와 비슷하게: -1dB 넘는 소리를 바로 누르고 0.15초에 걸쳐 푼다
      const limiter = this.ctx.createDynamicsCompressor();
      limiter.threshold.value = -1;
      limiter.knee.value = 0;
      limiter.ratio.value = 20;
      limiter.attack.value = 0;
      limiter.release.value = 0.15;
      // 입력 감도: 키운 뒤(리미터 앞) 크기를 재서 여닫는다
      this.gateNode = this.ctx.createGain();
      this.gateNode.gain.value = this.gateDb() === null ? 1 : 0;
      src.connect(this.gain).connect(this.gateNode).connect(limiter);
      this.out = limiter;
      const an = this.ctx.createAnalyser();
      an.fftSize = 2048;
      this.gain.connect(an); // 막대는 게이트 앞 크기 — 잡음이 기준 아래인지 보이게
      const buf = new Float32Array(an.fftSize);
      let hold = 0;
      let open = false;
      let quietSince = 0;
      const draw = () => {
        an.getFloatTimeDomainData(buf);
        let peak = 0;
        for (const v of buf) peak = Math.max(peak, Math.abs(v));
        const db = peak > 0 ? 20 * Math.log10(peak) : -100;
        const th = this.gateDb();
        if (th === null) {
          open = true;
        } else if (db >= th) {
          open = true;
          quietSince = 0;
        } else if (open && db < th - GATE_CLOSE_DB) {
          const now = performance.now();
          if (!quietSince) quietSince = now;
          else if (now - quietSince >= GATE_HOLD_MS) open = false;
        } else {
          quietSince = 0;
        }
        if (this.gateNode && this.ctx) this.gateNode.gain.setTargetAtTime(open ? 1 : 0, this.ctx.currentTime, open ? 0.002 : 0.05);
        this.el.level.classList.toggle('closed', !open);
        // -60dB ~ 0dB 를 막대 0~100% 로
        const pct = Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
        hold = Math.max(pct, hold - 1.5);
        this.el.level.style.width = `${hold}%`;
        this.el.level.classList.toggle('hot', db > -3);
        this.el.levelText.textContent = db <= -99 ? '무음' : `${Math.round(db)}dB`;
        this.raf = requestAnimationFrame(draw);
      };
      draw();
      this.el.btnListen.textContent = '멈춤';
      this.say('말해 보세요 — 막대가 움직이면 녹음됩니다');
    } catch (e) {
      if (gen !== this.gen) return; // 이미 멈춘 뒤의 실패
      this.stop();
      this.say(`마이크를 열지 못했습니다: ${(e as Error).message}`, true);
    }
  }

  /** 5초 녹음해서 바로 들려준다 (모노 옵션을 켜면 모노로) */
  private async recordAndPlay(): Promise<void> {
    if (this.recorder || this.starting) return;
    this.stopPlayback();
    // "테스트"로 켜 둔(켜는 중인) 마이크면 녹음이 끝나도 끄지 않는다
    const wasListening = !!this.stream || !!this.opening;
    if (!this.stream) {
      this.starting = true;
      try {
        await this.listen();
      } finally {
        this.starting = false;
      }
    }
    if (!this.stream || !this.ctx || !this.out) return;
    // 크기·리미터를 거친 소리를 녹음한다
    const dest = this.ctx.createMediaStreamDestination();
    if (this.el.mono.checked) {
      // 녹화 프로그램의 모노처럼 좌우를 합쳐 한 채널로
      dest.channelCount = 1;
      dest.channelCountMode = 'explicit';
    }
    this.out.connect(dest);
    const rec = dest.stream;
    this.discard = false;
    const chunks: Blob[] = [];
    const mr = new MediaRecorder(rec);
    this.recorder = mr;
    mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    mr.onstop = () => {
      this.recorder = null;
      clearInterval(this.countdown);
      this.el.btnRecord.disabled = false;
      this.el.btnRecord.textContent = `${RECORD_SEC}초 녹음해서 듣기`;
      if (!wasListening) this.stop();
      if (this.discard || !chunks.length) return;
      this.playerUrl = URL.createObjectURL(new Blob(chunks, { type: mr.mimeType }));
      this.player = new Audio(this.playerUrl);
      this.player.onended = () => this.say('다 들었습니다');
      void this.player.play().catch(() => this.say('녹음한 소리를 재생하지 못했습니다'));
      this.say('녹음한 소리를 재생합니다');
    };
    mr.start();
    let left = RECORD_SEC;
    this.el.btnRecord.disabled = true;
    this.el.btnRecord.textContent = `녹음 중… ${left}`;
    this.say('말해 보세요');
    this.countdown = window.setInterval(() => {
      left--;
      if (left > 0) this.el.btnRecord.textContent = `녹음 중… ${left}`;
      else if (mr.state === 'recording') mr.stop();
    }, 1000);
  }

  private stopPlayback(): void {
    if (this.player) {
      this.player.pause();
      this.player = null;
    }
    if (this.playerUrl) {
      URL.revokeObjectURL(this.playerUrl);
      this.playerUrl = '';
    }
  }

  /** 테스트를 모두 멈춘다 (설정을 닫을 때·장치를 바꿀 때) */
  stop(): void {
    this.gen++;
    this.opening = null;
    if (this.recorder?.state === 'recording') this.recorder.stop();
    cancelAnimationFrame(this.raf);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    void this.ctx?.close();
    this.ctx = null;
    this.gain = null;
    this.gateNode = null;
    this.out = null;
    this.el.level.style.width = '0%';
    this.el.level.classList.remove('hot', 'closed');
    this.el.levelText.textContent = '';
    this.el.btnListen.textContent = '테스트';
  }

  close(): void {
    this.discard = true;
    this.stop();
    this.stopPlayback();
    this.say('');
  }

  private say(text: string, err = false): void {
    this.el.msg.textContent = text;
    this.el.msg.style.color = err ? 'var(--err)' : '';
  }
}
