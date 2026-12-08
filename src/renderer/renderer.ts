import type {
  AutoStatus,
  AppState,
  BadgeCalibStatus,
  CalibProgress,
  CalibResult,
  CalibVideo,
  ClipView,
  DetectorStatus,
  DigitCollection,
  EngagementTag,
  FrameImage,
  Notice,
  ObsStatus,
  PendingCapture,
  RendererApi,
  RoiSet,
} from '../shared/types';

declare global {
  interface Window {
    api: RendererApi;
  }
}

const api = window.api;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const el = {
  obsUrl: $<HTMLInputElement>('obsUrl'),
  obsPw: $<HTMLInputElement>('obsPw'),
  btnConnect: $<HTMLButtonElement>('btnConnect'),
  obsStatus: $('obsStatus'),
  btnBuffer: $<HTMLButtonElement>('btnBuffer'),
  bufferStatus: $('bufferStatus'),
  btnMark: $<HTMLButtonElement>('btnMark'),
  hotkeyLabel: $('hotkeyLabel'),
  pending: $('pending'),
  video: $<HTMLVideoElement>('video'),
  emptyPlayer: $('emptyPlayer'),
  clipTitle: $('clipTitle'),
  clipTime: $('clipTime'),
  clipTimeline: $('clipTimeline'),
  playhead: $('playhead'),
  clipMarkers: $('clipMarkers'),
  daySelect: $<HTMLSelectElement>('daySelect'),
  sessionTimeline: $('sessionTimeline'),
  sessionAxis: $('sessionAxis'),
  clipCount: $('clipCount'),
  clipList: $('clipList'),
  setPre: $<HTMLInputElement>('setPre'),
  setPost: $<HTMLInputElement>('setPost'),
  setMax: $<HTMLInputElement>('setMax'),
  setHotkey: $<HTMLInputElement>('setHotkey'),
  setAuto: $<HTMLInputElement>('setAuto'),
  setKeepSource: $<HTMLInputElement>('setKeepSource'),
  setDetect: $<HTMLInputElement>('setDetect'),
  setFps: $<HTMLInputElement>('setFps'),
  setMinScore: $<HTMLInputElement>('setMinScore'),
  setPython: $<HTMLInputElement>('setPython'),
  setLog: $<HTMLInputElement>('setLog'),
  detStatus: $('detStatus'),
  autoStatus: $('autoStatus'),
  setAutoGame: $<HTMLInputElement>('setAutoGame'),
  setGame: $<HTMLInputElement>('setGame'),
  setObsPath: $('setObsPath'),
  btnObsPath: $<HTMLButtonElement>('btnObsPath'),
  btnObsAuto: $<HTMLButtonElement>('btnObsAuto'),
  setLogin: $<HTMLInputElement>('setLogin'),
  setDir: $('setDir'),
  btnDir: $<HTMLButtonElement>('btnDir'),
  btnSaveSettings: $<HTMLButtonElement>('btnSaveSettings'),
  toasts: $('toasts'),
};

let state: AppState;
let selectedId: string | null = null;
let selectedDay: string | null = null;

// ---------- helpers ----------
const pad = (n: number) => String(n).padStart(2, '0');
const fmtClock = (ms: number) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};
const fmtSec = (s: number) => `${Math.floor(s / 60)}:${pad(Math.floor(s % 60))}`;
const dayKey = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function toast(n: Notice): void {
  const t = h('div', `toast ${n.level}`, n.message);
  el.toasts.appendChild(t);
  setTimeout(() => t.remove(), n.level === 'error' ? 7000 : 3500);
  while (el.toasts.children.length > 5) el.toasts.firstElementChild?.remove();
}

async function guard(fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (e) {
    toast({ level: 'error', message: (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') });
  }
}

// ---------- OBS / buffer ----------
function renderObs(s: ObsStatus): void {
  state.obs = s;
  const st = el.obsStatus;
  if (s.connecting) {
    st.className = 'pill warn';
    st.textContent = '연결 중…';
  } else if (s.connected) {
    st.className = 'pill ok';
    st.textContent = `연결됨${s.obsVersion ? ` (OBS ${s.obsVersion})` : ''}`;
  } else {
    st.className = s.error ? 'pill err' : 'pill';
    st.textContent = s.error ? '연결 실패' : '연결 안 됨';
  }
  st.title = s.error ?? '';
  el.btnConnect.textContent = s.connected ? '연결 해제' : '연결';
  el.btnConnect.disabled = s.connecting;

  el.btnBuffer.disabled = !s.connected;
  el.btnBuffer.textContent = s.bufferActive ? '리플레이 버퍼 정지' : '리플레이 버퍼 시작';
  el.bufferStatus.className = s.bufferActive ? 'pill rec ok' : 'pill';
  el.bufferStatus.textContent = s.bufferActive ? '버퍼 기록 중' : '버퍼 꺼짐';
  el.btnMark.disabled = !(s.connected && s.bufferActive);
}

let pendingTimer: number | undefined;
function renderPending(list: PendingCapture[]): void {
  state.pending = list;
  clearInterval(pendingTimer);
  const draw = () => {
    el.pending.replaceChildren(
      ...state.pending.map((p) => {
        const chip = h('div', 'pending-chip');
        const left = Math.max(0, (p.saveAt - Date.now()) / 1000);
        const total = state.settings.postSeconds;
        const bar = h('div', 'bar');
        const fill = h('i');
        fill.style.width = `${Math.min(100, 100 - (left / total) * 100)}%`;
        bar.appendChild(fill);
        chip.append(
          h('span', undefined, `◆ ${fmtClock(p.markers[0])}${p.markers.length > 1 ? ` +${p.markers.length - 1}` : ''}`),
          bar,
          h('span', 'muted', left > 0 ? `${Math.ceil(left)}초 후 저장` : '저장 중…'),
        );
        return chip;
      }),
    );
  };
  draw();
  if (list.length) pendingTimer = window.setInterval(draw, 250);
}

// ---------- clips ----------
function selectedClip(): ClipView | undefined {
  return state.clips.find((c) => c.id === selectedId);
}

function selectClip(id: string, seekTo?: number): void {
  const clip = state.clips.find((c) => c.id === id);
  if (!clip) return;
  const changed = selectedId !== id;
  selectedId = id;
  if (dayKey(clip.startAt) !== selectedDay) selectedDay = dayKey(clip.startAt);

  if (changed || !el.video.src) {
    el.video.src = clip.fileUrl;
    el.video.addEventListener(
      'loadedmetadata',
      () => {
        if (seekTo !== undefined) el.video.currentTime = seekTo;
        void el.video.play().catch(() => undefined);
      },
      { once: true },
    );
  } else if (seekTo !== undefined) {
    el.video.currentTime = seekTo;
    void el.video.play().catch(() => undefined);
  }
  renderAll();
}

function renderPlayer(): void {
  const clip = selectedClip();
  el.emptyPlayer.style.display = clip ? 'none' : '';
  el.playhead.style.display = clip ? 'block' : 'none';
  el.clipMarkers.replaceChildren();
  if (!clip) {
    el.clipTitle.textContent = '선택된 클립 없음';
    el.clipTime.textContent = '';
    if (el.video.src) {
      el.video.removeAttribute('src');
      el.video.load();
    }
    return;
  }
  el.clipTitle.textContent = clip.filePath.split(/[\\/]/).pop() ?? '';
  el.clipTime.textContent = `${fmtClock(clip.startAt)} – ${fmtClock(clip.endAt)} · ${fmtSec(clip.duration)}${clip.missing ? ' · 파일 없음' : ''}`;

  const dur = el.video.duration || clip.duration;
  clip.markers.forEach((m, i) => {
    const pct = (m.offset / dur) * 100;
    const eng = m.kind === 'engagement';
    if (eng && m.endOffset !== undefined) {
      const span = h('div', 'eng-span');
      span.style.left = `${pct}%`;
      span.style.width = `${((m.endOffset - m.offset) / dur) * 100}%`;
      el.clipMarkers.append(span);
    }
    const dot = h('div', `cmarker${eng ? ' eng' : ''}`);
    dot.style.left = `${pct}%`;
    const tag = eng ? engagementFor(clip, m.at) : undefined;
    dot.title = eng
      ? `교전 ${fmtClock(m.at)} (${fmtSec(m.offset)}) · ${m.label ?? ''}${tag ? ` · ${signalText(tag.signals)}` : ''}`
      : `마커 ${i + 1} · ${fmtClock(m.at)} (${fmtSec(m.offset)})`;
    dot.addEventListener('click', (e) => {
      e.stopPropagation();
      el.video.currentTime = Math.max(0, m.offset - 3); // 마커 3초 전부터
      void el.video.play();
    });
    const label = h('div', `cmarker-label${eng ? ' eng' : ''}`, eng ? `${m.label ?? '교전'} ${fmtSec(m.offset)}` : fmtSec(m.offset));
    label.style.left = `${pct}%`;
    el.clipMarkers.append(dot, label);
  });
  updatePlayhead();
}

function updatePlayhead(): void {
  const clip = selectedClip();
  if (!clip) return;
  const dur = el.video.duration || clip.duration;
  el.playhead.style.left = `${Math.min(100, (el.video.currentTime / dur) * 100)}%`;
}

function renderDays(): void {
  const days = [...new Set(state.clips.map((c) => dayKey(c.startAt)))].sort().reverse();
  if (!selectedDay || !days.includes(selectedDay)) selectedDay = days[0] ?? null;
  el.daySelect.replaceChildren(
    ...days.map((d) => {
      const o = h('option', undefined, d);
      o.value = d;
      o.selected = d === selectedDay;
      return o;
    }),
  );
  el.daySelect.disabled = days.length === 0;
}

function renderSessionTimeline(): void {
  const clips = state.clips.filter((c) => dayKey(c.startAt) === selectedDay);
  el.sessionTimeline.replaceChildren();
  el.sessionAxis.replaceChildren();
  if (!clips.length) {
    el.sessionTimeline.appendChild(h('div', 'empty-note', '아직 저장된 클립이 없습니다'));
    return;
  }
  const min = Math.min(...clips.map((c) => c.startAt));
  const max = Math.max(...clips.map((c) => c.endAt));
  const pad = Math.max(30_000, (max - min) * 0.03);
  const t0 = min - pad;
  const span = max + pad - t0;
  const x = (t: number) => ((t - t0) / span) * 100;

  for (const c of clips) {
    const b = h('div', `sblock${c.id === selectedId ? ' sel' : ''}`);
    b.style.left = `${x(c.startAt)}%`;
    b.style.width = `${x(c.endAt) - x(c.startAt)}%`;
    b.title = `${fmtClock(c.startAt)} – ${fmtClock(c.endAt)}`;
    b.addEventListener('click', () => selectClip(c.id, 0));
    el.sessionTimeline.appendChild(b);
    for (const m of c.markers) {
      const mk = h('div', `smarker${m.kind === 'engagement' ? ' eng' : ''}`);
      mk.style.left = `${x(m.at)}%`;
      mk.title = m.kind === 'engagement' ? `교전 ${fmtClock(m.at)} · ${m.label ?? ''}` : `마커 ${fmtClock(m.at)}`;
      mk.addEventListener('click', (e) => {
        e.stopPropagation();
        selectClip(c.id, Math.max(0, m.offset - 3));
      });
      el.sessionTimeline.appendChild(mk);
    }
  }
  const ticks = 4;
  for (let i = 0; i <= ticks; i++) {
    const t = t0 + (span * i) / ticks;
    const s = h('span', undefined, fmtClock(t).slice(0, 5));
    s.style.left = `${(i / ticks) * 100}%`;
    el.sessionAxis.appendChild(s);
  }
}

function renderClipList(): void {
  const clips = [...state.clips].sort((a, b) => b.startAt - a.startAt);
  el.clipCount.textContent = `(${clips.length})`;
  el.clipList.replaceChildren(
    ...clips.map((c) => {
      const li = h('li', `clip-item${c.id === selectedId ? ' sel' : ''}`);
      const row = h('div', 'row');
      const name = h('span', 'name', `${dayKey(c.startAt).slice(5)} ${fmtClock(c.startAt)}`);
      const info = h('span', 'muted', `${fmtSec(c.duration)} · ◆${c.markers.length}`);
      const engs = c.engagements ?? [];
      if (engs.length) {
        const best = engs.reduce((a, b) => (b.score > a.score ? b : a));
        row.append(name, h('span', 'score', `PvP ${best.score}`), info);
      } else {
        row.append(name, info);
      }

      const mini = h('div', 'mini');
      for (const m of c.markers) {
        const i = h('i', m.kind === 'engagement' ? 'eng' : undefined);
        i.style.left = `${(m.offset / c.duration) * 100}%`;
        mini.appendChild(i);
      }
      const sig = engs.length ? h('div', 'signals', engs.map((e) => signalText(e.signals)).join(' / ')) : null;

      const row2 = h('div', 'row');
      const badges = h('span', 'badge', c.missing ? '파일 없음' : c.trimmed ? '' : '원본(트림 안 됨)');
      const actions = h('div', 'actions');
      const reveal = h('button', 'btn small', '폴더');
      reveal.addEventListener('click', (e) => {
        e.stopPropagation();
        void guard(() => api.revealClip(c.id));
      });
      const del = h('button', 'btn small danger', '삭제');
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        const withFile = c.trimmed && !c.missing && confirm('클립 파일도 휴지통으로 보낼까요?\n(취소 = 목록에서만 제거)');
        if (selectedId === c.id) selectedId = null;
        void guard(() => api.deleteClip(c.id, withFile));
      });
      actions.append(reveal, del);
      row2.append(badges, actions);

      li.append(row, mini, ...(sig ? [sig] : []), row2);
      li.addEventListener('click', () => selectClip(c.id, 0));
      return li;
    }),
  );
}

function renderSettings(): void {
  const s = state.settings;
  el.setPre.value = String(s.preSeconds);
  el.setPost.value = String(s.postSeconds);
  el.setMax.value = String(s.maxClipSeconds);
  el.setHotkey.value = s.hotkey;
  el.setAuto.checked = s.autoStartBuffer;
  el.setKeepSource.checked = s.keepSourceReplay;
  el.setDetect.checked = s.detectEnabled;
  el.setFps.value = String(s.detectFps);
  el.setMinScore.value = String(s.minPvpScore);
  el.setPython.value = s.pythonPath;
  el.setLog.checked = s.detectLog;
  el.setAutoGame.checked = s.autoGame;
  el.setGame.value = s.gameProcess;
  el.setLogin.checked = s.launchAtLogin;
  renderObsPath();
  el.setDir.textContent = s.outputDir;
  el.setDir.title = s.outputDir;
  el.hotkeyLabel.textContent = s.hotkey;
  el.hotkeyLabel.style.textDecoration = state.hotkeyRegistered ? '' : 'line-through';
  el.btnMark.title = state.hotkeyRegistered ? '' : '전역 단축키 등록 실패';
}

function renderObsPath(): void {
  const found = state.auto.obsPath;
  const configured = state.settings.obsPath;
  el.setObsPath.textContent = configured
    ? `${configured}${found ? '' : ' (파일 없음)'}`
    : found
      ? `자동: ${found}`
      : '못 찾음 — "지정"으로 선택해 주세요';
  el.setObsPath.title = el.setObsPath.textContent;
  el.setObsPath.style.color = found ? '' : 'var(--err)';
  el.btnObsAuto.disabled = !configured;
}

const AUTO_LABEL: Record<AutoStatus['phase'], [string, string]> = {
  off: ['게임 감시 꺼짐', 'pill'],
  waiting: ['게임 기다리는 중', 'pill'],
  launching: ['OBS 실행 중…', 'pill warn'],
  connecting: ['OBS 연결 중…', 'pill warn'],
  detecting: ['게임 중', 'pill ok'],
  finishing: ['클립 정리 중…', 'pill warn'],
  error: ['자동 실행 오류', 'pill err'],
};

function renderAuto(s: AutoStatus): void {
  state.auto = s;
  const [text, cls] = AUTO_LABEL[s.phase];
  el.autoStatus.textContent = s.game && s.phase === 'detecting' ? `${text} (${s.game})` : text;
  el.autoStatus.className = cls;
  el.autoStatus.title = [s.message, s.obsPath ? `OBS: ${s.obsPath}` : 'OBS 실행 파일 못 찾음'].filter(Boolean).join('\n');
  renderObsPath();
  renderDetector(state.detector);
}

function renderAll(): void {
  renderDays();
  renderSessionTimeline();
  renderClipList();
  renderPlayer();
}

// ---------- events ----------
el.btnConnect.addEventListener('click', () =>
  guard(async () => {
    if (state.obs.connected) await api.disconnectObs();
    else {
      const s = await api.connectObs(el.obsUrl.value.trim(), el.obsPw.value);
      if (s.error) toast({ level: 'error', message: s.error });
    }
  }),
);
el.btnBuffer.addEventListener('click', () =>
  guard(() => (state.obs.bufferActive ? api.stopBuffer() : api.startBuffer())),
);
el.btnMark.addEventListener('click', () => guard(() => api.mark()));

el.clipTimeline.addEventListener('click', (e) => {
  const clip = selectedClip();
  if (!clip) return;
  const r = el.clipTimeline.getBoundingClientRect();
  const dur = el.video.duration || clip.duration;
  el.video.currentTime = ((e.clientX - r.left) / r.width) * dur;
});
el.video.addEventListener('timeupdate', updatePlayhead);
el.video.addEventListener('loadedmetadata', renderPlayer);
el.video.addEventListener('error', () => {
  if (selectedClip()) toast({ level: 'error', message: '이 클립을 재생할 수 없습니다 (파일이 없거나 지원하지 않는 코덱)' });
});

el.daySelect.addEventListener('change', () => {
  selectedDay = el.daySelect.value;
  renderSessionTimeline();
});

el.btnDir.addEventListener('click', () =>
  guard(async () => {
    const dir = await api.chooseOutputDir();
    if (dir) {
      state.settings.outputDir = dir;
      renderSettings();
    }
  }),
);
el.btnObsPath.addEventListener('click', () =>
  guard(async () => {
    if (await api.chooseObsPath()) state = await api.getState();
    renderSettings();
  }),
);
el.btnObsAuto.addEventListener('click', () =>
  guard(async () => {
    state = await api.updateSettings({ obsPath: '' });
    renderSettings();
  }),
);
el.btnSaveSettings.addEventListener('click', () =>
  guard(async () => {
    state = await api.updateSettings({
      preSeconds: Number(el.setPre.value),
      postSeconds: Number(el.setPost.value),
      maxClipSeconds: Number(el.setMax.value),
      hotkey: el.setHotkey.value.trim() || 'F9',
      autoStartBuffer: el.setAuto.checked,
      keepSourceReplay: el.setKeepSource.checked,
      detectEnabled: el.setDetect.checked,
      detectFps: Number(el.setFps.value),
      minPvpScore: Number(el.setMinScore.value),
      pythonPath: el.setPython.value.trim(),
      detectLog: el.setLog.checked,
      autoGame: el.setAutoGame.checked,
      gameProcess: el.setGame.value.trim(),
      launchAtLogin: el.setLogin.checked,
    });
    renderSettings();
    if (state.hotkeyRegistered) toast({ level: 'success', message: '설정을 저장했습니다' });
  }),
);

// ---------- 교전 감지 ----------
const SIGNAL_LABELS: Record<string, string> = {
  kill_delta: '킬',
  assist_delta: '어시',
  death: '사망',
  teammate_death: '팀원 사망',
  team_kill_delta: '팀 킬',
  teammate_in_combat: '팀원 전투',
  team_fight: '팀원 교전',
  enemy_rings: '적 표시',
  ultimate_used: '궁극기',
};

function signalText(signals: string[]): string {
  return signals.length ? signals.map((s) => SIGNAL_LABELS[s] ?? s).join('·') : '증거 없음';
}

function engagementFor(clip: ClipView, at: number): EngagementTag | undefined {
  return clip.engagements?.find((e) => e.start === at);
}

function renderDetector(s: DetectorStatus): void {
  state.detector = s;
  const p = el.detStatus;
  const details = [
    s.frameSize ? `프레임 ${s.frameSize}` : '',
    s.profile ? `프로필 ${s.profile}` : '',
    `K/A 판독 ${s.countersAvailable ? '켜짐' : '꺼짐 (숫자 본보기 필요)'}`,
    s.logDir ? `감지 기록 중: ${s.logDir}` : '',
    s.error ?? '',
  ].filter(Boolean);
  p.title = details.join('\n');
  if (!state.settings.detectEnabled) {
    p.className = 'pill';
    p.textContent = '감지 꺼짐';
  } else if (!s.running && state.settings.autoGame && state.auto?.phase !== 'detecting') {
    p.className = 'pill';
    p.textContent = '감지 대기 (게임 꺼짐)';
  } else if (!s.running) {
    p.className = s.error ? 'pill err' : 'pill warn';
    p.textContent = s.error ? '감지 오류' : '감지 시작 중…';
  } else if (!s.feeding) {
    p.className = 'pill';
    p.textContent = '감지 대기 (버퍼 꺼짐)';
  } else {
    const c = s.last?.combat;
    p.className = c ? 'pill err' : 'pill ok';
    const what = c === true ? '교전 중' : c === false ? '평상시' : 'HUD 없음';
    p.title += `\n배지 판정: ${s.badgeMode === 'calibrated' ? '녹화본으로 보정한 칼 기준' : '기본 칼(X) 모양 (보정 전)'}`;
    p.textContent = `감지: ${what} · ${s.fps}fps${s.countersAvailable ? '' : ' · K/A 없음'}${s.logDir ? ' · 기록 중' : ''}`;
  }
}

// ---------- K/A 숫자 본보기 ----------
const digit = {
  modal: $('digitModal'),
  info: $('digitInfo'),
  grid: $('digitGrid'),
};
let digitLabels: Record<number, number | null> = {};

function renderDigits(col: DigitCollection): void {
  digitLabels = Object.fromEntries(col.clusters.map((c) => [c.id, c.label]));
  const have = col.templates.digits;
  digit.info.textContent = `묶음 ${col.clusters.length}개 · 본보기: ${have.length ? have.join(',') : '없음'}${
    col.templates.complete ? ' (완성)' : ''
  }`;
  if (!col.clusters.length) {
    digit.grid.replaceChildren(h('div', 'empty-note', '아직 모인 조각이 없습니다. 감지를 켜고 매치를 진행하세요.'));
    return;
  }
  digit.grid.replaceChildren(
    ...col.clusters.map((c) => {
      const card = h('div', `digit-card${c.label === -1 ? ' ignored' : c.label !== null ? ' labeled' : ''}`);
      const img = h('img');
      img.src = c.preview;
      const row = h('div', 'row');
      const sel = h('select');
      const opts: [string, string][] = [['', '미지정'], ...Array.from({ length: 10 }, (_, d) => [String(d), String(d)] as [string, string]), ['-1', '무시']];
      for (const [v, t] of opts) {
        const o = h('option', undefined, t);
        o.value = v;
        o.selected = (c.label === null ? '' : String(c.label)) === v;
        sel.appendChild(o);
      }
      sel.addEventListener('change', () => {
        digitLabels[c.id] = sel.value === '' ? null : Number(sel.value);
        card.className = `digit-card${digitLabels[c.id] === -1 ? ' ignored' : digitLabels[c.id] !== null ? ' labeled' : ''}`;
      });
      row.append(h('span', 'muted', `${c.count}회`), sel);
      card.append(img, row);
      return card;
    }),
  );
}

$('btnDigits').addEventListener('click', () => {
  digit.modal.hidden = false;
  void guard(async () => renderDigits(await api.digitCollection()));
});
$('digitClose').addEventListener('click', () => (digit.modal.hidden = true));
$('digitRefresh').addEventListener('click', () => guard(async () => renderDigits(await api.digitCollection())));
$('digitBuild').addEventListener('click', () =>
  guard(async () => {
    const r = await api.buildDigitTemplates(digitLabels);
    toast(
      r.complete
        ? { level: 'success', message: `본보기 완성 (0~9) — K/A 판독이 켜졌습니다` }
        : { level: 'info', message: `본보기 저장: ${r.digits.join(',') || '없음'} · 아직 없는 숫자: ${r.missing.join(',')}` },
    );
    renderDigits(await api.digitCollection());
  }),
);
$('digitReset').addEventListener('click', () => {
  if (!confirm('모은 숫자 조각과 묶음 라벨을 모두 지울까요? (만들어 둔 본보기 파일은 남습니다)')) return;
  void guard(async () => renderDigits(await api.resetDigitCollection()));
});

// ---------- ROI 확인 ----------
const roi = {
  modal: $('roiModal'),
  info: $('roiInfo'),
  all: $<HTMLInputElement>('roiAll'),
  canvas: $<HTMLCanvasElement>('roiCanvas'),
  empty: $('roiEmpty'),
  save: $<HTMLButtonElement>('roiSave'),
};
let roiFrame: { img: HTMLImageElement; label: string; set: RoiSet } | null = null;

const ROI_COLORS: Record<string, string> = {
  badge: '#ff3b30',
  face: '#ffcc00',
  k_value: '#34c759',
  a_value: '#30d5c8',
  tk_value: '#a3e635',
  team_ring1: '#ff2d92',
  team_ring2: '#ff2d92',
  team_bar1: '#0a84ff',
  team_bar2: '#0a84ff',
  clock: '#bf5af2',
};

async function loadRoiFrame(f: FrameImage): Promise<void> {
  const img = new Image();
  img.src = f.dataUrl;
  await img.decode();
  const set = await api.getRois(img.naturalWidth, img.naturalHeight);
  roiFrame = { img, label: f.label, set };
  drawRoi();
}

/** 전체 프레임 + ROI 박스, 아래에 감지용 ROI 확대 조각을 붙인 캔버스 */
function drawRoi(): void {
  roi.empty.style.display = roiFrame ? 'none' : '';
  roi.save.disabled = !roiFrame;
  if (!roiFrame) return;
  const { img, set, label } = roiFrame;
  const W = img.naturalWidth;
  const H = img.naturalHeight;
  roi.info.textContent = `${label} · ${W}x${H} · 프로필 ${set.profile}${set.measured ? '' : ' (추정)'}`;

  // 확대 조각 배치 계산
  const unit = W / 1920;
  const targetH = Math.round(150 * unit);
  const gap = Math.round(16 * unit);
  const labelH = Math.round(26 * unit);
  const font = `${Math.round(16 * unit)}px Segoe UI, Malgun Gothic, sans-serif`;
  const measure = roi.canvas.getContext('2d')!;
  measure.font = font;
  const caption = (name: string, box: number[]) => `${name} [${box.join(', ')}]`;
  const tiles: { name: string; box: number[]; w: number; h: number; x: number; y: number }[] = [];
  let x = gap;
  let y = gap;
  let rowH = 0;
  for (const name of set.detect) {
    const box = set.rois[name];
    if (!box) continue;
    const bw = box[2] - box[0];
    const bh = box[3] - box[1];
    const s = Math.min(targetH / bh, (W - gap * 2) / bw, 8);
    const w = Math.round(bw * s);
    const h = Math.round(bh * s);
    const cellW = Math.max(w, measure.measureText(caption(name, box)).width);
    if (x + cellW > W - gap) {
      x = gap;
      y += rowH + labelH + gap;
      rowH = 0;
    }
    tiles.push({ name, box, w, h, x, y: y + labelH });
    x += cellW + gap;
    rowH = Math.max(rowH, h);
  }
  const stripH = tiles.length ? y + rowH + labelH + gap : 0;

  const c = roi.canvas;
  c.width = W;
  c.height = H + stripH;
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = '#111';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0);

  ctx.font = font;
  ctx.textBaseline = 'bottom';

  const drawBox = (name: string, b: number[], color: string, lw: number) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    ctx.strokeRect(b[0] + lw / 2, b[1] + lw / 2, b[2] - b[0] - lw, b[3] - b[1] - lw);
    const tw = ctx.measureText(name).width;
    const ty = b[1] > 20 * unit ? b[1] : b[3] + 20 * unit;
    ctx.fillStyle = 'rgba(0,0,0,.65)';
    ctx.fillRect(b[0], ty - 19 * unit, tw + 8 * unit, 19 * unit);
    ctx.fillStyle = color;
    ctx.fillText(name, b[0] + 4 * unit, ty - 2 * unit);
  };

  if (roi.all.checked) {
    for (const [name, b] of Object.entries(set.rois)) {
      if (!set.detect.includes(name)) drawBox(name, b, 'rgba(200,200,200,.8)', Math.max(1, unit));
    }
  }
  for (const name of set.detect) {
    const b = set.rois[name];
    if (b) drawBox(name, b, ROI_COLORS[name] ?? '#fff', Math.max(2, 2 * unit));
  }

  // 확대 조각
  for (const t of tiles) {
    const [x0, y0, x1, y1] = t.box;
    ctx.drawImage(img, x0, y0, x1 - x0, y1 - y0, t.x, H + t.y, t.w, t.h);
    ctx.strokeStyle = ROI_COLORS[t.name] ?? '#fff';
    ctx.lineWidth = Math.max(2, 2 * unit);
    ctx.strokeRect(t.x, H + t.y, t.w, t.h);
    ctx.fillStyle = ROI_COLORS[t.name] ?? '#fff';
    ctx.fillText(caption(t.name, t.box), t.x, H + t.y - 4 * unit);
  }
}

$('btnRoi').addEventListener('click', () => {
  roi.modal.hidden = false;
  drawRoi();
});
$('roiClose').addEventListener('click', () => {
  roi.modal.hidden = true;
});
roi.all.addEventListener('change', drawRoi);
$('roiCapture').addEventListener('click', () => guard(async () => loadRoiFrame(await api.captureObsFrame())));
$('roiFile').addEventListener('click', () =>
  guard(async () => {
    const f = await api.openImageFile();
    if (f) await loadRoiFrame(f);
  }),
);
roi.save.addEventListener('click', () =>
  guard(async () => {
    if (!roiFrame) return;
    const raw = document.createElement('canvas');
    raw.width = roiFrame.img.naturalWidth;
    raw.height = roiFrame.img.naturalHeight;
    raw.getContext('2d')!.drawImage(roiFrame.img, 0, 0);
    const p = await api.saveRoiCheck(roi.canvas.toDataURL('image/png'), raw.toDataURL('image/png'));
    toast({ level: 'success', message: `저장됨: ${p}` });
  }),
);

// ---------- 교전 배지 보정 (녹화본) ----------
const cal = {
  modal: $('calibModal'),
  name: $('calibName'),
  current: $('calibCurrent'),
  open: $<HTMLButtonElement>('calibOpen'),
  analyze: $<HTMLButtonElement>('calibAnalyze'),
  cancel: $<HTMLButtonElement>('calibCancel'),
  apply: $<HTMLButtonElement>('calibApply'),
  reset: $<HTMLButtonElement>('calibReset'),
  video: $<HTMLVideoElement>('calibVideo'),
  empty: $('calibEmpty'),
  graph: $<HTMLCanvasElement>('calibGraph'),
  marks: $('calibMarks'),
  result: $('calibResult'),
};
const calState: {
  video: CalibVideo | null;
  marks: number[];
  result: CalibResult | null;
  /** 분석에 쓴 표시 (지금 표시와 다르면 '다시 분석' 안내) */
  analyzedMarks: string;
  busy: boolean;
  progress: CalibProgress | null;
} = { video: null, marks: [], result: null, analyzedMarks: '', busy: false, progress: null };
const calHint = cal.result.innerHTML;

const fmtSecFine = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;

function renderCalibStatus(s: BadgeCalibStatus): void {
  if (s.mode === 'calibrated') {
    cal.current.className = 'pill ok';
    cal.current.textContent = `현재: 보정됨 (${s.video ?? '녹화본'}${s.marks !== undefined ? ` · 표시 ${s.matched}/${s.marks}` : ''})`;
    cal.current.title = s.createdAt ? `보정 시각 ${new Date(s.createdAt * 1000).toLocaleString()}` : '';
  } else {
    cal.current.className = 'pill';
    cal.current.textContent = '현재: 기본 칼(X) 모양';
    cal.current.title = '아직 녹화본으로 보정하지 않았습니다';
  }
  cal.reset.disabled = s.mode !== 'calibrated';
}

function calButtons(): void {
  const v = calState.video;
  cal.open.disabled = calState.busy;
  cal.analyze.disabled = !v || calState.busy;
  cal.analyze.textContent = calState.result && calState.analyzedMarks !== JSON.stringify(calState.marks) ? '다시 분석 (표시 바뀜)' : v?.scanned || calState.result ? '분석' : '분석 (2fps 스캔)';
  cal.apply.disabled = !v || calState.busy || !calState.result || calState.result.verdict.level === 'bad';
  cal.cancel.hidden = !calState.busy;
}

function setMarks(marks: number[]): void {
  calState.marks = [...new Set(marks.map((m) => Math.round(m * 10) / 10))].sort((a, b) => a - b);
  renderMarks();
  drawCalibGraph();
  calButtons();
  if (calState.video) void api.calibSaveMarks(calState.video.path, calState.marks).catch(() => undefined);
}

function renderMarks(): void {
  const evals = new Map((calState.result?.marks ?? []).map((m) => [m.t, m]));
  if (!calState.marks.length) {
    cal.marks.replaceChildren(h('span', 'muted', calState.video ? '아직 표시가 없습니다 — 교전이 끝나는 순간 M' : ''));
    return;
  }
  cal.marks.replaceChildren(
    ...calState.marks.map((m) => {
      const ev = evals.get(m);
      const chip = h('span', `mchip${ev ? (ev.matched ? ' ok' : ' miss') : ''}`, fmtSecFine(m));
      chip.title = ev
        ? ev.matched
          ? `칼 구간 ${fmtSecFine(ev.start!)}~${fmtSecFine(ev.end!)} (표시와 ${ev.delta! >= 0 ? '+' : ''}${ev.delta!.toFixed(1)}초)`
          : '근처에 칼 구간이 없습니다'
        : '클릭: 5초 전으로 이동';
      chip.addEventListener('click', () => seekCalib(m - 5));
      const x = h('button', undefined, '×');
      x.title = '표시 지우기';
      x.addEventListener('click', (e) => {
        e.stopPropagation();
        setMarks(calState.marks.filter((v) => v !== m));
      });
      chip.appendChild(x);
      return chip;
    }),
  );
}

function seekCalib(t: number): void {
  const v = cal.video;
  if (!calState.video) return;
  v.currentTime = Math.max(0, Math.min(t, (v.duration || t) - 0.05));
}

function calDuration(): number {
  return cal.video.duration || calState.result?.duration || 0;
}

function drawCalibGraph(): void {
  const c = cal.graph;
  const dpr = window.devicePixelRatio || 1;
  const W = Math.max(1, Math.round(c.clientWidth * dpr));
  const H = Math.max(1, Math.round(c.clientHeight * dpr));
  if (c.width !== W || c.height !== H) {
    c.width = W;
    c.height = H;
  }
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, W, H);
  const dur = calDuration();
  if (!dur) return;
  const x = (t: number) => (t / dur) * W;
  const r = calState.result;
  const top = 6 * dpr;
  const bandH = 8 * dpr;
  const plotH = H - top - bandH - 6 * dpr;
  if (r) {
    const s = r.series;
    const maxY = Math.max(0.5, ...s.learned, ...s.prior) * 1.05;
    const y = (v: number) => top + plotH - (Math.max(0, v) / maxY) * plotH;
    const step = s.t.length > 1 ? s.t[1] - s.t[0] : 0.5;
    // 배지 안 보임
    ctx.fillStyle = 'rgba(120, 70, 120, .28)';
    s.present.forEach((p, i) => {
      if (!p) ctx.fillRect(x(s.t[i]), top, Math.max(1, x(step)), plotH);
    });
    const line = (vals: number[], color: string, w: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = w * dpr;
      ctx.beginPath();
      vals.forEach((v, i) => (i ? ctx.lineTo(x(s.t[i]), y(v)) : ctx.moveTo(x(s.t[i]), y(v))));
      ctx.stroke();
    };
    line(s.prior, 'rgba(139,146,160,.7)', 1);
    line(s.learned, '#3ecf8e', 1.5);
    ctx.setLineDash([4 * dpr, 4 * dpr]);
    ctx.strokeStyle = '#ffc83d';
    ctx.lineWidth = 1 * dpr;
    ctx.beginPath();
    ctx.moveTo(0, y(r.threshold));
    ctx.lineTo(W, y(r.threshold));
    ctx.stroke();
    ctx.setLineDash([]);
    // 아래 띠: 표시와 맞은 칼 구간(초록), 표시 없는 칼 구간(주황)
    const by = H - bandH - 2 * dpr;
    for (const m of r.marks) {
      if (m.start === null || m.end === null) continue;
      ctx.fillStyle = m.matched ? '#3ecf8e' : '#f0a63a';
      ctx.fillRect(x(m.start), by, Math.max(2, x(m.end + step) - x(m.start)), bandH);
    }
    ctx.fillStyle = '#f0a63a';
    for (const u of r.unmarked) ctx.fillRect(x(u.start), by, Math.max(2, x(u.end + step) - x(u.start)), bandH);
  }
  // M 표시
  ctx.fillStyle = '#ff5a4e';
  for (const m of calState.marks) ctx.fillRect(x(m) - 1 * dpr, 0, 2 * dpr, H);
  // 재생 위치
  ctx.fillStyle = '#fff';
  ctx.fillRect(x(cal.video.currentTime) - 0.5 * dpr, 0, 1 * dpr, H);
  // 진행 중인 스캔
  const p = calState.progress;
  if (calState.busy && p?.phase === 'scan' && p.duration) {
    ctx.fillStyle = 'rgba(76,141,255,.18)';
    ctx.fillRect(0, 0, x(p.t ?? 0), H);
  }
}

function renderCalibResult(): void {
  const r = calState.result;
  const p = calState.progress;
  if (calState.busy) {
    const pct = p?.phase === 'scan' && p.duration ? Math.min(100, ((p.t ?? 0) / p.duration) * 100) : p?.phase === 'analyze' ? 100 : 0;
    const msg =
      p?.phase === 'analyze'
        ? '표시 시점과 맞춰 칼 기준을 계산하는 중…'
        : `녹화본 스캔 중 (2fps) — ${fmtSec(p?.t ?? 0)}${p?.duration ? ` / ${fmtSec(p.duration)}` : ''} · ${p?.frames ?? 0}프레임`;
    const bar = h('div', 'progress');
    const fill = h('i');
    fill.style.width = `${pct}%`;
    bar.appendChild(fill);
    cal.result.replaceChildren(h('div', 'hint', msg), bar);
    return;
  }
  if (!r) {
    cal.result.innerHTML = calHint;
    return;
  }
  const pctTxt = (v: number | null) => (v === null ? '-' : `${Math.round(v * 100)}%`);
  const verdict = h('div', `verdict ${r.verdict.level}`, r.verdict.text);
  const kv = h('dl', 'kv');
  const add = (k: string, v: string) => kv.append(h('dt', undefined, k), h('dd', undefined, v));
  add('녹화 길이', `${fmtSec(r.duration)} · ${r.frames}프레임 (배지 보임 ${pctTxt(r.presentRatio)})`);
  add('칼 점수', `있음 평균 ${r.stats.posMean.toFixed(2)} / 없음 평균 ${r.stats.negMean.toFixed(2)}`);
  add('문턱', `${r.threshold.toFixed(2)} (기본 ${r.defaultThreshold.toFixed(2)})`);
  add('구분 정확도', `${(r.stats.balancedAccuracy * 100).toFixed(1)}% · 표본 ${r.stats.nPos}/${r.stats.nNeg}`);
  add('표시 일치', `${r.matched}/${r.marks.length}`);
  add('원본 색 규칙', `칼 있을 때 교전 판정 ${pctTxt(r.colorRule.onSwords)} · 없을 때 ${pctTxt(r.colorRule.onNormal)}`);
  const stale = calState.analyzedMarks !== JSON.stringify(calState.marks) ? h('div', 'verdict warn', '분석 뒤에 표시가 바뀌었습니다. "다시 분석"을 누르세요.') : null;

  const markCards = r.marks.map((m) => {
    const card = h('div', `rcard ${m.matched ? 'ok' : 'miss'}`);
    const head = m.matched
      ? `표시 ${fmtSecFine(m.t)} · 칼 구간 ${fmtSecFine(m.start!)}~${fmtSecFine(m.end!)} (${m.delta! >= 0 ? '+' : ''}${m.delta!.toFixed(1)}초)`
      : `표시 ${fmtSecFine(m.t)} · 근처에 칼 구간 없음${m.source === 'window' ? ' (표시 직전 8초로 학습)' : ''}`;
    const imgs = h('div', 'imgs');
    for (const [src, cap] of [
      [m.before, `3초 전 · ${m.beforeScore.toFixed(2)}`],
      [m.after, `6초 후 · ${m.afterScore.toFixed(2)}`],
    ] as const) {
      const f = h('figure');
      const img = h('img');
      img.src = src;
      f.append(img, h('figcaption', undefined, cap));
      imgs.appendChild(f);
    }
    card.append(h('div', undefined, head), imgs);
    card.addEventListener('click', () => seekCalib((m.start ?? m.t - 8) - 2));
    return card;
  });
  const unmarked = r.unmarked.map((u) => {
    const card = h('div', 'rcard');
    const row = h('div', 'imgs');
    if (u.image) {
      const img = h('img');
      img.src = u.image;
      row.appendChild(img);
    }
    row.appendChild(h('div', undefined, `${fmtSecFine(u.start)}~${fmtSecFine(u.end)} · 최고 ${u.peak.toFixed(2)}`));
    card.appendChild(row);
    card.title = '클릭해서 확인: 진짜 교전이면 끝나는 곳에서 M, 아니면 그대로 두세요';
    card.addEventListener('click', () => seekCalib(u.start - 2));
    return card;
  });
  cal.result.replaceChildren(
    ...(stale ? [stale] : []),
    verdict,
    kv,
    h('h2', undefined, `표시별 결과 (${r.matched}/${r.marks.length})`),
    ...(markCards.length ? markCards : [h('div', 'empty-note', 'M 표시가 없습니다')]),
    h('h2', undefined, `표시 안 한 칼 구간 ${r.unmarked.length}개`),
    ...(unmarked.length ? unmarked : [h('div', 'empty-note', '없음')]),
  );
}

function renderCalib(): void {
  calButtons();
  renderMarks();
  renderCalibResult();
  drawCalibGraph();
}

async function runCalib(apply: boolean): Promise<void> {
  const v = calState.video;
  if (!v || calState.busy) return;
  calState.busy = true;
  calState.progress = null;
  renderCalib();
  const marks = [...calState.marks];
  try {
    if (apply) {
      const s = await api.calibApply(v.path, marks);
      renderCalibStatus(s);
      toast({ level: 'success', message: '배지 기준을 저장했습니다 — 실시간 감지가 이 기준을 씁니다' });
    } else {
      calState.result = await api.calibAnalyze(v.path, marks);
      calState.analyzedMarks = JSON.stringify(marks);
      v.scanned = true;
    }
  } catch (e) {
    toast({ level: 'error', message: (e as Error).message });
  } finally {
    calState.busy = false;
    calState.progress = null;
    renderCalib();
  }
}

$('btnCalib').addEventListener('click', () => {
  cal.modal.hidden = false;
  el.video.pause();
  void guard(async () => renderCalibStatus(await api.calibStatus()));
  renderCalib();
});
$('calibClose').addEventListener('click', () => {
  cal.video.pause();
  cal.modal.hidden = true;
});
cal.open.addEventListener('click', () =>
  guard(async () => {
    const v = await api.calibOpenVideo();
    if (!v) return;
    calState.video = v;
    calState.result = null;
    calState.analyzedMarks = '';
    calState.marks = v.marks;
    cal.name.textContent = v.name + (v.marks.length ? ` · 저장된 표시 ${v.marks.length}개` : '');
    cal.empty.style.display = 'none';
    cal.video.src = v.fileUrl;
    cal.video.focus();
    renderCalib();
  }),
);
cal.analyze.addEventListener('click', () => void runCalib(false));
cal.apply.addEventListener('click', () => {
  const r = calState.result;
  if (r && r.verdict.level !== 'ok' && !confirm(`${r.verdict.text}\n그래도 이 기준을 저장할까요?`)) return;
  void runCalib(true);
});
cal.cancel.addEventListener('click', () => void api.calibCancel());
cal.reset.addEventListener('click', () => {
  if (!confirm('저장한 배지 보정을 지우고 기본 칼(X) 모양 기준으로 돌아갈까요?')) return;
  void guard(async () => renderCalibStatus(await api.calibReset()));
});
cal.graph.addEventListener('click', (e) => {
  const r = cal.graph.getBoundingClientRect();
  seekCalib(((e.clientX - r.left) / r.width) * calDuration());
});
cal.video.addEventListener('timeupdate', drawCalibGraph);
cal.video.addEventListener('seeked', drawCalibGraph);
cal.video.addEventListener('loadedmetadata', drawCalibGraph);
cal.video.addEventListener('error', () => {
  if (!calState.video) return;
  toast({
    level: 'error',
    message: '이 녹화본을 재생할 수 없습니다 (mkv·HEVC 등). OBS 파일 → 녹화 리먹스로 mp4로 바꾸거나 H.264로 녹화하세요. 분석은 그대로 할 수 있습니다.',
  });
});
window.addEventListener('resize', () => !cal.modal.hidden && drawCalibGraph());
api.onCalibProgress((p) => {
  calState.progress = p;
  renderCalibResult();
  drawCalibGraph();
});

// 보정 창 단축키: 창이 열려 있을 때만 (전역 F9 와 별개)
document.addEventListener('keydown', (e) => {
  if (cal.modal.hidden || !calState.video) return;
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.ctrlKey || e.altKey || e.metaKey) return;
  const v = cal.video;
  switch (e.code) {
    case 'KeyM': {
      if (e.repeat) return;
      const t = v.currentTime;
      setMarks([...calState.marks, t]);
      toast({ level: 'info', message: `교전 끝 표시 ${fmtSecFine(t)}` });
      break;
    }
    case 'Space':
      if (v.paused) void v.play();
      else v.pause();
      break;
    case 'ArrowLeft':
      seekCalib(v.currentTime - 5);
      break;
    case 'ArrowRight':
      seekCalib(v.currentTime + 5);
      break;
    case 'Comma':
      seekCalib(v.currentTime - 0.5);
      break;
    case 'Period':
      seekCalib(v.currentTime + 0.5);
      break;
    default:
      return;
  }
  e.preventDefault();
  e.stopPropagation();
}, true); // 캡처 단계: 영상 컨트롤의 기본 단축키보다 먼저

// 앱 창에 포커스가 있을 때 Space = 재생/일시정지
document.addEventListener('keydown', (e) => {
  if (document.querySelector('.modal:not([hidden])')) return; // 보정 창 등은 자기 단축키를 쓴다
  if (e.code === 'Space' && !(e.target instanceof HTMLInputElement) && selectedClip()) {
    e.preventDefault();
    if (el.video.paused) void el.video.play();
    else el.video.pause();
  }
});

api.onObsStatus(renderObs);
api.onDetector((s) => state && renderDetector(s));
api.onAutoStatus((s) => state && renderAuto(s));
api.onSettings((s) => {
  if (!state) return;
  state.settings = s;
  renderSettings();
});
api.onPending(renderPending);
api.onNotice(toast);
api.onClips((clips) => {
  state.clips = clips;
  if (selectedId && !clips.some((c) => c.id === selectedId)) selectedId = null;
  renderAll();
});
api.onClipAdded((c) => {
  // 플레이어가 재생 중이 아니면 새 클립을 자동 선택
  if (el.video.paused) {
    selectedId = c.id;
    selectedDay = dayKey(c.startAt);
    el.video.src = c.fileUrl;
  }
});

// ---------- init ----------
void (async () => {
  state = await api.getState();
  el.obsUrl.value = state.settings.obsUrl;
  el.obsPw.value = state.settings.obsPassword;
  renderObs(state.obs);
  renderPending(state.pending);
  renderSettings();
  renderDetector(state.detector);
  renderAuto(state.auto);
  renderAll();
})();
