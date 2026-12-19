// 「检索范围」小窗（app/settings/find-scope-view.js）：有「恢复默认」这个钮；
// 点它把范围恢复成默认那几个。界面代码跑在渲染进程里，这里用一个够用的假 DOM 摆起来。

import assert from 'node:assert/strict'
import test from 'node:test'
import { openFindScopeDialog } from '../../app/settings/find-scope-view.js'
import { t } from '../../app/copy/copy.mjs'

// 一个够用的假节点
class FakeNode {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase()
    this.className = ''
    this.children = []
    this.parentNode = null
    this.attributes = {}
    this.listeners = new Map()
    this.textContent = ''
    this.hidden = false
  }

  setAttribute(name, value) { this.attributes[name] = String(value) }

  get classList() {
    const node = this
    return { toggle() {}, add() {}, remove() {}, contains() { return false } }
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type).add(fn)
  }

  removeEventListener(type, fn) {
    const set = this.listeners.get(type)
    if (set) set.delete(fn)
  }

  dispatch(type) {
    for (const fn of [...(this.listeners.get(type) || [])]) fn({ type, target: this })
  }

  append(...nodes) {
    for (const node of nodes) {
      if (!node) continue
      if (node.parentNode) node.parentNode.removeChild(node)
      node.parentNode = this
      this.children.push(node)
    }
  }

  replaceChildren(...nodes) {
    this.children = []
    this.append(...nodes)
  }

  removeChild(node) {
    const index = this.children.indexOf(node)
    if (index >= 0) this.children.splice(index, 1)
    node.parentNode = null
  }

  remove() { if (this.parentNode) this.parentNode.removeChild(this) }

  focus() {}
}


// 树上按字找节点
function findByText(node, text) {
  if (node.textContent === text) return node
  for (const child of node.children) {
    const hit = findByText(child, text)
    if (hit) return hit
  }
  return null
}

function findAll(node, out = []) {
  out.push(node)
  for (const child of node.children) findAll(child, out)
  return out
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

test('小窗里：范围一个一个列着，「恢复默认」这个钮点了就把范围换回默认那几个', async () => {
  const calls = []
  const doc = {
    body: new FakeNode('body'),
    createElement: (tag) => new FakeNode(tag),
    addEventListener() {},
    removeEventListener() {},
  }
  global.document = doc
  const dialog = openFindScopeDialog({
    list: async () => ({ scopes: [{ path: 'C:\\材料', name: '材料' }] }),
    add: async () => ({ scopes: [{ path: 'C:\\材料', name: '材料' }] }),
    remove: async () => ({ scopes: [] }),
    reset: async () => { calls.push('reset'); return { scopes: [{ path: 'C:\\文档', name: '文档' }] } },
  })
  try {
    await tick()
    const nodes = findAll(doc.body)
    assert.ok(findByText(doc.body, '材料'), '列着当前的范围')
    const button = findByText(doc.body, t('findScope.reset'))
    assert.ok(button, '有「恢复默认」这个钮')
    assert.equal(button.tagName, 'BUTTON')
    button.dispatch('click')
    await tick()
    await tick()
    assert.deepEqual(calls, ['reset'], '点了就恢复默认')
    assert.ok(findByText(doc.body, '文档'), '范围换回默认那几个')
    assert.equal(findByText(doc.body, '材料'), null)
  } finally {
    delete global.document
  }
})
