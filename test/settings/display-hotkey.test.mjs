// 设置 · 显示 › 视窗快捷键那一行（app/settings/display-view.js、app/copy/ui-settings.mjs）：
// 关掉以后钮上写的字和旁边链接写的字；录的键被拦下时，现在用的那组还被别的程序占着的那句还在不在。
// 假 DOM 的写法照 test/main/hotkey.test.mjs。

import assert from 'node:assert/strict'
import test from 'node:test'
import { renderHotkey } from '../../app/settings/display-view.js'
import { t } from '../../app/copy/copy.mjs'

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

const noopApi = { set: async () => ({ on: true, text: 'Ctrl + Alt + Space' }) }

test('关掉以后：钮上写「未设置」，旁边链接写「用回默认」', () => {
  const fake = fakeDom()
  withDom(fake, () => {
    renderHotkey({ on: false, text: '', accelerator: '' }, noopApi)
    assert.equal(fake.nodes['#hotkey-btn'].textContent, '未设置')
    assert.equal(fake.nodes['#hotkey-off'].textContent, '用回默认')
    // 文案就是那两句，不带句号
    assert.equal(t('display.hotkeyNone'), '未设置')
    assert.equal(t('display.hotkeyDefault'), '用回默认')
    assert.ok(!t('display.hotkeyNone').endsWith('。'))
    assert.ok(!t('display.hotkeyDefault').endsWith('。'))
    // 跟别处已有的说法不重样（原来那个「关闭」「恢复」容易看成点了就关掉）
    assert.notEqual(t('display.hotkeyNone'), t('display.hotkeyOff'))
    assert.notEqual(t('display.hotkeyDefault'), '恢复')
  })
})

test('关掉以后点钮还是进录制，点链接才是用回默认', async () => {
  const fake = fakeDom()
  const beforeDoc = globalThis.document
  const beforeWin = globalThis.window
  globalThis.document = fake.doc
  globalThis.window = fake.win
  try {
    const asked = []
    const api = { set: async (input) => { asked.push(input); return { on: false, text: '' } } }
    renderHotkey({ on: false, text: '', accelerator: '' }, api)
    fake.nodes['#hotkey-btn'].click()
    assert.equal(fake.nodes['#hotkey-btn'].classList.contains('recording'), true, '钮是进录制的')
    fake.nodes['#hotkey-off'].click()
    await Promise.resolve()
    assert.deepEqual(asked, [null], '链接是「用回默认」')
  } finally {
    globalThis.document = beforeDoc
    globalThis.window = beforeWin
  }
})

test('录的键被拦下（Alt+F4 那种）时，现在用的那组还被占着：「被占了」那句还在', () => {
  const fake = fakeDom()
  withDom(fake, () => {
    // 现在用的是 Ctrl + Alt + Space，被别的程序占了；用户刚录了 Alt+F4，被系统键拦下
    renderHotkey({ on: true, text: 'Ctrl + Alt + Space', bad: true, problem: 'system', taken: true, suggest: 'Ctrl + Alt + K' }, noopApi)
    const note = fake.nodes['#hotkey-note']
    assert.equal(note.hidden, false)
    assert.ok(note.textContent.includes(t('display.hotkeySystem')), '说的是录的那个不让用')
    assert.ok(note.textContent.includes(t('display.hotkeyTaken')), '现在用的那组被占着这句没被盖掉')
    // 钮上写的还是现在用的那组
    assert.equal(fake.nodes['#hotkey-btn'].textContent, 'Ctrl + Alt + Space')
  })
})

test('没被占的时候不说「被占了」；只有被占才说', () => {
  const fake = fakeDom()
  withDom(fake, () => {
    renderHotkey({ on: true, text: 'Ctrl + Alt + Space', bad: true, problem: 'system', taken: false }, noopApi)
    const note = fake.nodes['#hotkey-note']
    assert.equal(note.textContent, t('display.hotkeySystem'))
    assert.ok(!note.textContent.includes(t('display.hotkeyTaken')))
  })
})
