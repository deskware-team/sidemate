// 全局快捷键叫出 / 收起任务窗（app/main/hotkey.mjs，0.5.1）

import assert from 'node:assert/strict'
import test from 'node:test'
import { DEFAULT_HOTKEY, createHotkey, hotkeyOf, hotkeyText, validHotkey } from '../../app/main/hotkey.mjs'

test('默认 Ctrl+Alt+Space（Ctrl+Space 是输入法、Alt+Space 是系统菜单，11-13 定的）', () => {
  assert.equal(DEFAULT_HOTKEY, 'Control+Alt+Space')
  assert.equal(hotkeyText(DEFAULT_HOTKEY), 'Ctrl + Alt + Space')
})

test('像不像样：要带 Ctrl 或 Alt，加一个不是修饰键的键', () => {
  for (const ok of ['Control+Alt+Space', 'Alt+J', 'Control+Shift+K', 'Control+F1']) assert.equal(validHotkey(ok), true, ok)
  for (const bad of ['Space', 'Shift+A', 'Control+Alt', 'Control+A+B', '', 'Control+Control+A']) assert.equal(validHotkey(bad), false, bad)
})

test('页面上按下去那一下换成 Electron 的写法', () => {
  assert.equal(hotkeyOf({ key: ' ', code: 'Space', ctrlKey: true, altKey: true }), 'Control+Alt+Space')
  assert.equal(hotkeyOf({ key: 'k', code: 'KeyK', altKey: true }), 'Alt+K')
  assert.equal(hotkeyOf({ key: '1', code: 'Digit1', ctrlKey: true, shiftKey: true }), 'Control+Shift+1')
  assert.equal(hotkeyOf({ key: 'F2', code: 'F2', ctrlKey: true }), 'Control+F2')
  assert.equal(hotkeyOf({ key: 'Control', code: 'ControlLeft', ctrlKey: true }), '', '只按了修饰键')
  assert.equal(hotkeyOf({ key: 'a', code: 'KeyA', shiftKey: true }), '', '没带 Ctrl / Alt')
  assert.equal(hotkeyOf({ key: 'a', code: 'KeyA' }), '')
})

function fakeShortcut(busy = []) {
  const registered = new Map()
  return {
    registered,
    register: (accel, fn) => { if (busy.includes(accel)) return false; registered.set(accel, fn); return true },
    unregister: (accel) => registered.delete(accel),
  }
}

test('起来注册默认的；按下去叫出；改了换新的、记下来；关掉就不注册', () => {
  const shortcut = fakeShortcut()
  let saved
  let pressed = 0
  const hk = createHotkey({ shortcut, read: () => saved, write: (v) => { saved = v }, onPress: () => { pressed += 1 } })
  const first = hk.start()
  assert.equal(first.on, true)
  assert.equal(first.active, true)
  assert.equal(first.text, 'Ctrl + Alt + Space')
  shortcut.registered.get('Control+Alt+Space')()
  assert.equal(pressed, 1)
  const next = hk.set('Alt+K')
  assert.equal(saved, 'Alt+K')
  assert.deepEqual([...shortcut.registered.keys()], ['Alt+K'])
  assert.equal(next.text, 'Alt + K')
  const off = hk.set('')
  assert.equal(off.on, false)
  assert.equal(saved, '')
  assert.equal(shortcut.registered.size, 0)
  assert.equal(hk.start().active, false, '关着的下次起来也不注册')
  assert.equal(hk.set('Shift+A').bad, true)
  assert.equal(saved, '', '不像样的不记')
})

test('被别的程序占了：记着（下次起来再试），状态里 taken，设置页说一声', () => {
  const shortcut = fakeShortcut(['Control+Alt+Space'])
  let saved
  const hk = createHotkey({ shortcut, read: () => saved, write: (v) => { saved = v }, onPress: () => {} })
  const got = hk.start()
  assert.equal(got.taken, true)
  assert.equal(got.active, false)
  assert.equal(got.on, true)
  const moved = hk.set('Alt+J')
  assert.equal(moved.taken, false)
  assert.equal(moved.active, true)
})
