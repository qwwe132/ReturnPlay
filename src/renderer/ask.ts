/** 확인창 단추 */
export interface AskOptions {
  /** 확인 단추 글자 (기본 "확인") */
  ok?: string;
  /** 되돌릴 수 없는 일(영구 삭제 등): 확인 단추를 빨갛게 하고, 처음 초점을 취소에 둔다 */
  danger?: boolean;
}

/** 지금 떠 있는 확인창을 닫는 함수 (겹쳐 부르면 앞의 것은 취소로 닫는다) */
let closeOpen: ((ok: boolean) => void) | null = null;

/**
 * 앱 모양의 확인창. 윈도우 기본 confirm() 대신 쓴다. message 의 첫 줄이 제목, 나머지 줄이 설명.
 * 확인하면 true, 취소·Esc·바깥 클릭이면 false.
 * e2e 는 window.__autoConfirm(문구) 를 넣어 창 없이 바로 답한다.
 */
export function askConfirm(message: string, o: AskOptions = {}): Promise<boolean> {
  const auto = (window as { __autoConfirm?: (m: string) => boolean }).__autoConfirm;
  if (auto) return Promise.resolve(auto(message));
  closeOpen?.(false);

  const modal = document.getElementById('askModal')!;
  const ok = document.getElementById('askOk') as HTMLButtonElement;
  const cancel = document.getElementById('askCancel') as HTMLButtonElement;
  const [title, ...rest] = message.split('\n').filter((l) => l.trim());
  document.getElementById('askTitle')!.textContent = title ?? '';
  document.getElementById('askText')!.replaceChildren(
    ...rest.map((line) => {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = line;
      return p;
    }),
  );
  ok.textContent = o.ok ?? '확인';
  ok.className = `btn ${o.danger ? 'danger-fill' : 'accent'}`;
  const before = document.activeElement as HTMLElement | null;
  modal.hidden = false;
  (o.danger ? cancel : ok).focus();

  return new Promise((resolve) => {
    const done = (v: boolean) => {
      closeOpen = null;
      modal.hidden = true;
      ok.onclick = cancel.onclick = modal.onclick = modal.onkeydown = null;
      before?.focus?.();
      resolve(v);
    };
    closeOpen = done;
    ok.onclick = () => done(true);
    cancel.onclick = () => done(false);
    modal.onclick = (e) => {
      if (e.target === modal) done(false);
    };
    // 뒤에 떠 있는 창(설정 등)의 Esc 처리가 같이 돌지 않게 여기서 멈춘다
    modal.onkeydown = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      done(false);
    };
  });
}
