// 마커 단축키 칸에서 누른 키 → 전역 단축키 글자(src/shared/hotkey.ts) 단위 테스트
// 실행: node scripts/test-hotkey.mjs
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const dir = mkdtempSync(path.join(tmpdir(), 'hotkey-test-'));
const out = path.join(dir, 'hotkey.mjs');
await build({ entryPoints: ['src/shared/hotkey.ts'], outfile: out, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' });
const { hotkeyFromKey } = await import(pathToFileURL(out).href);
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

const key = (code, mods = '') => ({ code, ctrlKey: mods.includes('c'), altKey: mods.includes('a'), shiftKey: mods.includes('s') });
const accel = (code, mods) => {
  const r = hotkeyFromKey(key(code, mods));
  return r.kind === 'accel' ? r.accel : r.kind;
};

test('기능 키는 혼자서도, 조합으로도 잡힌다', () => {
  assert.equal(accel('F9'), 'F9');
  assert.equal(accel('F24'), 'F24');
  assert.equal(accel('F10', 'cs'), 'Ctrl+Shift+F10');
  assert.equal(accel('F8', 'cas'), 'Ctrl+Alt+Shift+F8');
  assert.equal(accel('F25'), 'unsupported');
});

test('글자를 치지 않는 키는 혼자 눌러도 된다', () => {
  assert.equal(accel('Insert'), 'Insert');
  assert.equal(accel('PageDown'), 'PageDown');
  assert.equal(accel('ScrollLock'), 'Scrolllock');
  assert.equal(accel('Numpad5'), 'num5');
  assert.equal(accel('NumpadAdd', 'a'), 'Alt+numadd');
});

test('글자·숫자·기호 키는 Ctrl 이나 Alt 가 있어야 한다', () => {
  assert.equal(accel('KeyK'), 'needModifier');
  assert.equal(accel('KeyK', 's'), 'needModifier'); // Shift 만으로는 글자를 못 가린다
  assert.equal(accel('KeyK', 'c'), 'Ctrl+K');
  assert.equal(accel('Digit1', 'a'), 'Alt+1');
  assert.equal(accel('Space'), 'needModifier');
  assert.equal(accel('Space', 'cs'), 'Ctrl+Shift+Space');
  assert.equal(accel('ArrowUp', 'ca'), 'Ctrl+Alt+Up');
  assert.equal(accel('Backquote', 'c'), 'Ctrl+`');
});

test('보조 키만 누르면 다음 키를 기다린다', () => {
  assert.equal(accel('ControlLeft', 'c'), 'wait');
  assert.equal(accel('ShiftRight', 's'), 'wait');
  assert.equal(accel('AltLeft', 'a'), 'wait');
  assert.equal(accel('MetaLeft'), 'wait');
});

test('쓸 수 없는 키', () => {
  assert.equal(accel('CapsLock'), 'unsupported');
  assert.equal(accel('ContextMenu'), 'unsupported');
});
