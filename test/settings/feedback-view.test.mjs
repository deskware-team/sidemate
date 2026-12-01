// 通行证页的问题反馈：「附带诊断信息」默认勾上、能取消；没写字不交；
// 交好了清空、下面「我的反馈」换成服务器回的那份；失败说对应那一句。
// 界面跑在渲染进程里，这里用一个够用的假 DOM 摆出来，只验看得见的事和交给主进程的东西。
import assert from 'node:assert/strict'
import test from 'node:test'

import { MAX_SHOTS, renderFeedback } from '../../app/settings/feedback-view.js'

class FakeNode {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase()
    this.className = ''
    this.children = []
    this.parentNode = null
    this.attributes = {}
    this.listeners = new Map()
    this.textContent = ''
    this.value = ''
    this.checked = false
    this.disabled = false
    this.hidden = false
    this.classList = { toggle: () => {} }
  }
  setAttribute(name, value) { this.attributes[name] = String(value) }
  getAttribute(name) { return name in this.attributes ? this.attributes[name] : null }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type).add(fn)
  }
  dispatch(type) { for (const fn of [...(this.listeners.get(type) || [])]) fn({ type, target: this }) }
  append(...nodes) {
    for (const node of nodes) {
      if (!node) continue
      if (node.parentNode) node.parentNode.removeChild(node)
      node.parentNode = this
      this.children.push(node)
    }
  }
  replaceChildren(...nodes) { for (const one of this.children) one.parentNode = null; this.children = []; this.append(...nodes) }
  removeChild(node) { const i = this.children.indexOf(node); if (i >= 0) this.children.splice(i, 1); node.parentNode = null }
  remove() { if (this.parentNode) this.parentNode.removeChild(this) }
  get firstChild() { return this.children[0] || null }
  get childElementCount() { return this.children.length }
}

function setup() {
  const doc = { body: new FakeNode('body'), createElement: (tag) => new FakeNode(tag), addEventListener() {}, removeEventListener() {} }
  global.document = doc
  return doc
}
const all = (node, pred, out = []) => { if (pred(node)) out.push(node); for (const c of node.children) all(c, pred, out); return out }
const byText = (node, text) => all(node, (one) => one.textContent === text)[0] || null
const byClass = (node, name) => all(node, (one) => String(one.className).split(/\s+/).includes(name))[0] || null
const tick = () => new Promise((r) => setTimeout(r, 0))

test('问题反馈：附带诊断信息默认勾上；没写字不交；交好了清空，「我的反馈」换成回来的那份', async () => {
  setup()
  const box = new FakeNode('div')
  const sent = []
  renderFeedback(box, {
    pick: async () => ({ files: [] }),
    diag: async () => ({ text: '{}' }),
    submit: async (form) => { sent.push(form); return { ok: true, list: [{ id: 9, at: 1796000000, text: '刚交的', status: 'pending', source: 'app' }] } },
    list: async () => ({ ok: true, list: [] }),
  })
  await tick()
  assert.ok(byText(box, '问题反馈'))
  assert.ok(byText(box, '还没有提过反馈'), '一条都没有时说一句')
  const check = all(box, (one) => one.type === 'checkbox')[0]
  assert.equal(check.checked, true, '默认附带诊断信息')
  assert.ok(byText(box, '诊断信息详情'))
  const submit = byText(box, '提交')
  submit.dispatch('click')
  await tick()
  assert.equal(sent.length, 0, '没写字不交')
  assert.ok(byText(box, '请先写一下遇到的问题'))
  const area = byClass(box, 'fb-text')
  area.value = '  新闻一直没出来  '
  submit.dispatch('click')
  await tick()
  assert.deepEqual(sent[0], { text: '新闻一直没出来', shots: [], diag: true })
  assert.equal(area.value, '', '交好了清空')
  assert.ok(byText(box, '已提交，我们会尽快回复'))
  assert.ok(byText(box, '刚交的'), '我的反馈换成回来的那份')
  // 取消勾选再交：不带诊断
  area.value = '再说一句'
  check.checked = false
  submit.dispatch('click')
  await tick()
  assert.equal(sent[1].diag, false)
})

test('问题反馈：失败说对应那一句；截图最多 3 张，满了不再给「添加截图」', async () => {
  setup()
  const box = new FakeNode('div')
  let n = 0
  renderFeedback(box, {
    pick: async (room) => ({ files: Array.from({ length: room }, () => ({ path: `p${++n}`, name: 'a.png', thumb: 'data:,' })) }),
    diag: async () => ({ text: '{}' }),
    submit: async () => ({ ok: false, kind: 'limit' }),
    list: async () => ({ ok: false, kind: 'net' }),
  })
  await tick()
  assert.ok(byText(box, '没取到，稍后再看'))
  byText(box, '添加截图').dispatch('click')
  await tick()
  await tick()
  assert.equal(all(box, (one) => one.className === 'fb-shot').length, MAX_SHOTS)
  assert.equal(byText(box, '添加截图'), null, '满了不给加')
  assert.ok(byText(box, '最多 3 张'))
  byClass(box, 'fb-text').value = '登录以后看不到额度'
  byText(box, '提交').dispatch('click')
  await tick()
  assert.ok(byText(box, '今天提交得太多了，明天再试'))
})

test('问题反馈：主进程那头抛了（IPC 失败）按钮不卡住、字还在；超过 300 字点提交说一句，不交', async () => {
  setup()
  const box = new FakeNode('div')
  let calls = 0
  renderFeedback(box, {
    pick: async () => { throw new Error('ipc gone') },
    diag: async () => ({ text: '{}' }),
    submit: async () => { calls += 1; throw new Error('ipc gone') },
    list: async () => ({ ok: true, list: [] }),
  })
  await tick()
  byText(box, '添加截图').dispatch('click')
  await tick()
  assert.ok(byText(box, '添加截图'), '选图失败了按钮还在')
  const area = byClass(box, 'fb-text')
  const submit = byText(box, '提交')
  area.value = '新闻一直没出来'
  submit.dispatch('click')
  await tick()
  await tick()
  assert.equal(submit.disabled, false, '按钮不卡在灰着')
  assert.equal(area.value, '新闻一直没出来', '字还在')
  assert.ok(byText(box, '没提交上，再试一次'))
  area.value = '字'.repeat(301)
  submit.dispatch('click')
  await tick()
  assert.equal(calls, 1, '超了不交')
  assert.ok(byText(box, '最多 300 字，删掉一些再提交'))
})

test('问题反馈、我的反馈两张卡默认收着（点标题展开）；我的反馈收着时标题旁边写几条、几条待处理', async () => {
  setup()
  const box = new FakeNode('div')
  renderFeedback(box, {
    pick: async () => ({ files: [] }),
    diag: async () => ({ text: '{}' }),
    submit: async () => ({ ok: true, list: [] }),
    list: async () => ({ ok: true, list: [{ id: 1, at: 1796000000, text: '一', status: 'pending' }, { id: 2, at: 1796000000, text: '二', status: 'handled', reply: '好了' }] }),
  })
  await tick()
  const folds = all(box, (one) => one.tagName === 'DETAILS')
  assert.equal(folds.length, 2, '两张卡都能折')
  assert.ok(folds.every((one) => !one.open), '默认收着')
  assert.equal(folds[0].children[0].tagName, 'SUMMARY')
  assert.ok(byText(folds[0], '问题反馈') && byText(folds[1], '我的反馈'))
  assert.ok(byText(folds[1], '2 条 · 1 条待处理'), '收着也看得到有几条没处理')
  assert.ok(byText(folds[1], '回复：好了'), '展开就是原来的列表')
})
