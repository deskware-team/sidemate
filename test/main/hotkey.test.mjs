// 全局快捷键叫出 / 收起任务窗（app/main/hotkey.mjs，0.5.1）

import assert from 'node:assert/strict'
import test from 'node:test'
import { DEFAULT_HOTKEY, createHotkey, hotkeyOf, hotkeyProblem, hotkeyText, validHotkey } from '../../app/main/hotkey.mjs'
import { renderHotkey } from '../../app/settings/display-view.js'
import { t } from '../../app/copy/copy.mjs'

test('默认 Ctrl+Alt+Space（Ctrl+Space 是输入法、Alt+Space 是系统菜单，11-13 定的）', () => {
  assert.equal(DEFAULT_HOTKEY, 'Control+Alt+Space')
  assert.equal(hotkeyText(DEFAULT_HOTKEY), 'Ctrl + Alt + Space')
})

test('像不像样：要带 Ctrl 或 Alt，加一个不是修饰键的键', () => {
  for (const ok of ['Control+Alt+Space', 'Alt+J', 'Control+Shift+K', 'Control+F1']) assert.equal(validHotkey(ok), true, ok)
  for (const bad of ['Space', 'Shift+A', 'Control+Alt', 'Control+A+B', '', 'Control+Control+A']) assert.equal(validHotkey(bad), false, bad)
})

test('这组键有没有毛病：空串是能用，shape 不像样，system 系统键，edit 常用编辑键', () => {
  for (const ok of [
    'Control+Alt+Space', 'Control+Alt+K', 'Control+Shift+Space', 'Control+Alt+F12', 'Alt+F1',
    'Control+Alt+Shift+M', 'Control+F12', 'Control+Alt+1', 'Control+Shift+K', 'Alt+Shift+S',
    'Control+Alt+C', 'Control+Shift+S',
  ]) assert.equal(hotkeyProblem(ok), '', ok)
  for (const [accel, problem] of [
    ['Alt+F4', 'system'], ['Alt+Tab', 'system'], ['Alt+Space', 'system'],
    ['Super+L', 'system'], ['Control+Super+K', 'system'],
    ['Control+Alt+Delete', 'system'], ['Alt+Control+Delete', 'system'], ['Control+Shift+Escape', 'system'],
    ['Control+C', 'edit'], ['Control+V', 'edit'], ['Control+X', 'edit'], ['Control+Z', 'edit'],
    ['Control+A', 'edit'], ['Control+S', 'edit'], ['Control+F', 'edit'], ['Control+P', 'edit'], ['Control+W', 'edit'],
    ['Shift+A', 'shape'], ['Control+Alt+Shift+Super+K', 'shape'],
  ]) assert.equal(hotkeyProblem(accel), problem, accel)
  // validHotkey 就是「没毛病」
  assert.equal(validHotkey('Control+C'), false)
  assert.equal(validHotkey('Alt+F4'), false)
  assert.equal(validHotkey('Control+Alt+K'), true)
})

test('页面上按下去那一下换成 Electron 的写法', () => {
  assert.equal(hotkeyOf({ key: ' ', code: 'Space', ctrlKey: true, altKey: true }), 'Control+Alt+Space')
  assert.equal(hotkeyOf({ key: 'k', code: 'KeyK', altKey: true }), 'Alt+K')
  assert.equal(hotkeyOf({ key: '1', code: 'Digit1', ctrlKey: true, shiftKey: true }), 'Control+Shift+1')
  assert.equal(hotkeyOf({ key: 'F2', code: 'F2', ctrlKey: true }), 'Control+F2')
  assert.equal(hotkeyOf({ key: 'Control', code: 'ControlLeft', ctrlKey: true }), '', '只按了修饰键')
  assert.equal(hotkeyOf({ key: 'a', code: 'KeyA', shiftKey: true }), '', '没带 Ctrl / Alt')
  assert.equal(hotkeyOf({ key: 'a', code: 'KeyA' }), '')
  // 带 Win 键的也要给出来，页面上才能说清「这是系统键」
  assert.equal(hotkeyOf({ key: 'l', code: 'KeyL', metaKey: true }), 'Super+L')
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

test('有毛病的（系统键、常用编辑键）不记，状态里说是哪一种', () => {
  const shortcut = fakeShortcut()
  let saved
  const hk = createHotkey({ shortcut, read: () => saved, write: (v) => { saved = v }, onPress: () => {} })
  assert.deepEqual([hk.set('Alt+F4').problem], ['system'])
  assert.deepEqual([hk.set('Control+C').problem], ['edit'])
  assert.equal(saved, undefined, '有毛病的不记')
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

test('被占了：推荐一个没被占的（试完马上注销，不占着）', () => {
  const shortcut = fakeShortcut(['Control+Alt+Space'])
  let saved
  const hk = createHotkey({ shortcut, read: () => saved, write: (v) => { saved = v }, onPress: () => {} })
  const got = hk.start()
  assert.equal(got.taken, true)
  assert.equal(got.suggest, 'Ctrl + Alt + K')
  assert.equal(shortcut.registered.has('Control+Alt+K'), false, '推荐的那个试完就注销了')
  assert.equal(shortcut.registered.size, 0)
})

// ---- 设置页那一行：红字按毛病说什么、录制超时就退出

function fakeNode() {
  const node = {
    textContent: '', hidden: false, className: '', onclick: null, listeners: new Map(),
    get classList() {
      const self = node
      return {
        add(name) { if (!self.classList.contains(name)) self.className = [self.className, name].filter(Boolean).join(' ') },
        remove(name) { self.className = self.className.split(/\s+/).filter((one) => one && one !== name).join(' ') },
        toggle(name, on) { if (on) self.classList.add(name); else node.classList.remove(name) },
        contains(name) { return node.className.split(/\s+/).includes(name) },
      }
    },
    addEventListener(type, fn) { if (!node.listeners.has(type)) node.listeners.set(type, new Set()); node.listeners.get(type).add(fn) },
    removeEventListener(type, fn) { node.listeners.get(type)?.delete(fn) },
    dispatch(type, payload = {}) { for (const fn of [...(node.listeners.get(type) || [])]) fn({ preventDefault() {}, stopPropagation() {}, ...payload }) },
    click() { node.onclick?.() },
  }
  return node
}

function fakeDom() {
  const nodes = { '#hotkey-btn': fakeNode(), '#hotkey-off': fakeNode(), '#hotkey-note': fakeNode(), '#hotkey-row': fakeNode() }
  const doc = {
    visibilityState: 'visible',
    querySelector: (selector) => nodes[selector] ?? null,
    addEventListener(type, fn) { if (!doc.listeners.has(type)) doc.listeners.set(type, new Set()); doc.listeners.get(type).add(fn) },
    removeEventListener(type, fn) { doc.listeners.get(type)?.delete(fn) },
    dispatch(type, payload = {}) { for (const fn of [...(doc.listeners.get(type) || [])]) fn({ preventDefault() {}, stopPropagation() {}, ...payload }) },
    listeners: new Map(),
  }
  const win = {
    addEventListener(type, fn) { if (!win.listeners.has(type)) win.listeners.set(type, new Set()); win.listeners.get(type).add(fn) },
    removeEventListener(type, fn) { win.listeners.get(type)?.delete(fn) },
    dispatch(type, payload = {}) { for (const fn of [...(win.listeners.get(type) || [])]) fn({ preventDefault() {}, stopPropagation() {}, ...payload }) },
    listeners: new Map(),
  }
  return { nodes, doc, win }
}

function withDom(fake, run) {
  const beforeDoc = globalThis.document
  const beforeWin = globalThis.window
  globalThis.document = fake.doc
  globalThis.window = fake.win
  try { run() } finally { globalThis.document = beforeDoc; globalThis.window = beforeWin }
}

test('红字：有毛病的说清是哪一种；被占了顺带推荐一个', () => {
  const fake = fakeDom()
  withDom(fake, () => {
    const api = { set: async () => ({ on: true, text: 'Ctrl + Alt + Space' }) }
    renderHotkey({ on: true, text: 'Ctrl + Alt + Space' }, api)
    const note = fake.nodes['#hotkey-note']
    assert.equal(note.hidden, true, '没事不写红字')
    renderHotkey({ on: true, text: 'x', bad: true, problem: 'system' }, api)
    assert.equal(note.textContent, t('display.hotkeySystem'))
    renderHotkey({ on: true, text: 'x', bad: true, problem: 'edit' }, api)
    assert.equal(note.textContent, t('display.hotkeyEdit'))
    renderHotkey({ on: true, text: 'x', bad: true, problem: 'shape' }, api)
    assert.equal(note.textContent, t('display.hotkeyBad'))
    renderHotkey({ on: true, text: 'x', taken: true, suggest: 'Ctrl + Alt + K' }, api)
    assert.equal(note.textContent, `${t('display.hotkeyTaken')} ${t('display.hotkeyTry', { key: 'Ctrl + Alt + K' })}`)
  })
})

test('录制：5 秒没按完就退出；切到别的页、窗口失焦也一样退出', (ctx) => {
  const fake = fakeDom()
  ctx.mock.timers.enable({ apis: ['setTimeout'] })
  withDom(fake, () => {
    let asked = 0
    const api = { set: async () => { asked += 1; return { on: true, text: 'Ctrl + Alt + K' } } }
    const state = { on: true, text: 'Ctrl + Alt + Space' }
    renderHotkey(state, api)
    const btn = fake.nodes['#hotkey-btn']
    btn.click()
    assert.equal(btn.classList.contains('recording'), true, '进了录制')
    ctx.mock.timers.tick(5000)
    assert.equal(btn.classList.contains('recording'), false, '5 秒到了退出录制')
    fake.win.dispatch('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, altKey: true })
    assert.equal(asked, 0, '退出录制以后按的键不算数')

    // 切到别的页：退出
    btn.click()
    fake.doc.visibilityState = 'hidden'
    fake.doc.dispatch('visibilitychange')
    assert.equal(btn.classList.contains('recording'), false, '切走退出录制')
    // 窗口失焦：退出
    btn.click()
    fake.win.dispatch('blur')
    assert.equal(btn.classList.contains('recording'), false, '失焦退出录制')
  })
})
