// 설정의 "마커 단축키" 칸에서 누른 키를 Electron 전역 단축키 글자(예: "Ctrl+Shift+F9")로 바꾼다.

export interface KeyPress {
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

export type HotkeyCapture =
  | { kind: 'accel'; accel: string }
  /** Ctrl·Alt·Shift 만 눌린 상태 — 다음 키를 기다린다 */
  | { kind: 'wait' }
  /** 글자·숫자·기호 키를 혼자 누름 — 전역 단축키로 잡으면 다른 곳에서 그 글자를 못 치게 된다 */
  | { kind: 'needModifier' }
  | { kind: 'unsupported' };

/** 혼자 눌러도 되는 키 (글자를 치는 데 쓰지 않는 키) */
const ALONE: Record<string, string> = {
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ScrollLock: 'Scrolllock',
  NumpadAdd: 'numadd',
  NumpadSubtract: 'numsub',
  NumpadMultiply: 'nummult',
  NumpadDivide: 'numdiv',
  NumpadDecimal: 'numdec',
};

/** Ctrl·Alt 와 함께 눌러야 하는 키 */
const WITH_MODIFIER: Record<string, string> = {
  Space: 'Space',
  Delete: 'Delete',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
};

const MODIFIER_CODES = /^(Control|Alt|Shift|Meta)(Left|Right)$/;

export function hotkeyFromKey(e: KeyPress): HotkeyCapture {
  if (MODIFIER_CODES.test(e.code)) return { kind: 'wait' };
  const mods = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift'].filter((x): x is string => !!x);
  const strong = e.ctrlKey || e.altKey; // Shift 만으로는 글자 키를 못 가린다 (Shift+A = 대문자 A)
  const done = (key: string): HotkeyCapture => ({ kind: 'accel', accel: [...mods, key].join('+') });

  const fn = /^F([1-9]|1\d|2[0-4])$/.exec(e.code);
  if (fn) return done(e.code);
  const num = /^Numpad(\d)$/.exec(e.code);
  if (num) return done(`num${num[1]}`);
  if (ALONE[e.code]) return done(ALONE[e.code]);

  const letter = /^Key([A-Z])$/.exec(e.code);
  const digit = /^Digit(\d)$/.exec(e.code);
  const typed = letter?.[1] ?? digit?.[1] ?? WITH_MODIFIER[e.code];
  if (typed) return strong ? done(typed) : { kind: 'needModifier' };
  return { kind: 'unsupported' };
}
