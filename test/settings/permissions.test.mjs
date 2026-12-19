// 设置 · 能力 · 权限（12-10，照 Grok Bot 的权限页）：所有伙伴放行过的（始终允许，能收回）、
// 点过「本次允许」的（能改成始终允许、删记录）。「始终停下并询问」那几类 12-11 起不列了。
// 数据从每个伙伴目录里的 grants.json / grants-once.json 现读（app/task/grants.mjs），页面用假 DOM 摆。
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { botDir, createBot, ensureBotsHome, removeBot } from '../../app/bots/index.mjs'
import { addGrant, noteOnce, readGrants, readOnce } from '../../app/task/grants.mjs'
import { permissionAct, permissionsView } from '../../app/settings/permissions.mjs'
import { dayText } from '../../app/settings/day.mjs'
import { renderPerms } from '../../app/settings/perms-view.js'
import { t } from '../../app/copy/copy.mjs'

function stage() {
  const root = mkdtempSync(join(tmpdir(), 'sidemate-perms-'))
  ensureBotsHome(root)
  const extra = createBot(root, { name: '周报' })
  return { root, extra, desk: botDir(root, 'desk'), news: botDir(root, 'news'), done: () => rmSync(root, { recursive: true, force: true }) }
}

test('整块的数据：所有伙伴放在一起、新的在前；每行写做什么事、哪个伙伴（小标）、悬停全路径、用过几次 / 允许过几次和最近一次', () => {
  const s = stage()
  try {
    addGrant(s.desk, { act: 'change', folder: 'D:\\工作\\outbox' }, { now: 1000 })
    addGrant(s.news, { act: 'run', program: 'D:\\工具\\setup.exe' }, { now: 3000 })
    const at = new Date(2026, 11, 10, 9, 5).getTime()
    noteOnce(s.extra.dir, { act: 'change', folder: 'D:\\归档' }, { now: at })
    noteOnce(s.extra.dir, { act: 'change', folder: 'D:\\归档' }, { now: at })
    const view = permissionsView(s.root, { now: at })
    assert.deepEqual(view.keep.map((row) => [row.bot, row.name, row.title, row.badges[0].text, row.note]), [
      ['news', t('perm.grantRun', { name: 'D:\\工具\\setup.exe' }), 'D:\\工具\\setup.exe', '新闻', '用过 0 次'],
      ['desk', '往「D:\\工作\\outbox」里修改文件', 'D:\\工作\\outbox', '桌伴', '用过 0 次'],
    ])
    assert.equal(view.keep[0].name, '执行「D:\\工具\\setup.exe」', '运行程序那条说「执行」（12-15）')
    assert.deepEqual(view.once.map((row) => [row.bot, row.name, row.title, row.badges[0].text, row.note]), [
      [s.extra.id, '往「D:\\归档」里修改文件', 'D:\\归档', '周报', `允许过 2 次，最近一次 ${dayText(at, { now: at })} 09:05`],
    ])
    assert.equal('ask' in view, false, '「始终停下并询问」不列了（12-11）')
  } finally {
    s.done()
  }
})

test('按钮：收回删放行清单那一条；改成始终允许挪进放行清单；删除记录只删那一笔；编号不对、条目没了都不动', () => {
  const s = stage()
  try {
    const keep = addGrant(s.desk, { act: 'change', folder: 'D:\\outbox' })
    const once = noteOnce(s.news, { act: 'run', program: 'D:\\工具\\setup.exe' })
    const gone = noteOnce(s.news, { act: 'change', folder: 'D:\\临时' })
    assert.equal(permissionAct(s.root, 'revoke', 'news', keep.id), false, '别的伙伴的编号对不上')
    assert.equal(permissionAct(s.root, 'revoke', 'desk', keep.id), true)
    assert.deepEqual(readGrants(s.desk), [])
    assert.equal(permissionAct(s.root, 'keep', 'news', once.id), true)
    assert.deepEqual(readGrants(s.news).map((one) => one.program), ['D:\\工具\\setup.exe'])
    assert.equal(permissionAct(s.root, 'forget', 'news', gone.id), true)
    assert.deepEqual(readOnce(s.news), [])
    assert.equal(permissionAct(s.root, 'forget', 'news', gone.id), false)
    assert.equal(permissionAct(s.root, 'nope', 'news', once.id), false)
    assert.equal(permissionAct(s.root, 'keep', '..\\news', once.id), false)
    assert.deepEqual(permissionsView(s.root).once, [])
  } finally {
    s.done()
  }
})

test('删掉的伙伴不列；没有数据根也不出错', () => {
  const s = stage()
  try {
    addGrant(s.extra.dir, { act: 'change', folder: 'D:\\outbox' })
    assert.equal(permissionsView(s.root).keep.length, 1)
    assert.equal(removeBot(s.root, s.extra.id), true)
    assert.equal(permissionsView(s.root).keep.length, 0)
    assert.deepEqual(permissionsView(join(s.root, '没有')).keep, [])
  } finally {
    s.done()
  }
})

// ───────── 页面：假 DOM 摆一遍 ─────────

class FakeNode {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase()
    this.className = ''
    this.textContent = ''
    this.children = []
    this.attributes = {}
    this.listeners = new Map()
    this.dataset = {}
  }

  setAttribute(name, value) { this.attributes[name] = String(value) }
  getAttribute(name) { return name in this.attributes ? this.attributes[name] : null }
  addEventListener(type, fn) { this.listeners.set(type, fn) }
  dispatch(type, extra = {}) { this.listeners.get(type)?.({ type, target: this, stopPropagation() {}, ...extra }) }
  focus() { focused = this }
  get classList() { return { add: (name) => { this.className = `${this.className} ${name}`.trim() } } }
  append(...nodes) { for (const node of nodes) if (node) this.children.push(node) }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes) }
}
let focused = null

function makeDocument() {
  const lists = new Map()
  const all = (node, out = []) => { out.push(node); for (const child of node.children) all(child, out); return out }
  return {
    createElement(tag) { return new FakeNode(tag) },
    querySelector(selector) {
      if (!lists.has(selector)) lists.set(selector, new FakeNode('ul'))
      return lists.get(selector)
    },
    querySelectorAll(selector) {
      const [list] = selector.split(' ')
      return all(this.querySelector(list)).filter((node) => node.getAttribute('data-focus') !== null)
    },
  }
}

const texts = (node, out = []) => { if (node.textContent) out.push(node.textContent); for (const child of node.children) texts(child, out); return out }
const buttons = (node, out = []) => { if (node.tagName === 'BUTTON') out.push(node); for (const child of node.children) buttons(child, out); return out }

test('页面：空的时候各写一句怎么才会有；有了一行一条，名字右边伙伴小标，悬停看全路径', () => {
  const doc = makeDocument()
  global.document = doc
  try {
    renderPerms({ keep: [], once: [] })
    // 卡上的钮 12-15 起叫「本次允许」「始终允许」：空的时候那两句跟着改
    assert.deepEqual(texts(doc.querySelector('#perm-keep')), [t('permPage.keepEmpty')])
    assert.deepEqual(texts(doc.querySelector('#perm-keep')), ['在对话里的权限卡上点「始终允许」，就会记在这里'])
    assert.deepEqual(texts(doc.querySelector('#perm-once')), [t('permPage.onceEmpty')])
    assert.deepEqual(texts(doc.querySelector('#perm-once')), ['在权限卡上点过「本次允许」的修改文件会记在这里，可以设为始终允许'])
    const row = { bot: 'desk', id: 'g-1', name: '往「outbox」里修改文件', title: 'D:\\工作\\outbox', badges: [{ text: '桌伴' }], note: '用过 3 次' }
    renderPerms({ keep: [row], once: [] })
    const item = doc.querySelector('#perm-keep').children[0]
    assert.deepEqual(texts(item), ['往「outbox」里修改文件', '桌伴', '用过 3 次', '收回'])
    assert.equal(item.children[0].children[0].getAttribute('title'), 'D:\\工作\\outbox')
  } finally {
    delete global.document
  }
})

test('页面：「收回」先原地问一句（取消 / 收回），点了收回才交给主进程；取消、Esc 回原样；允许过一次的两个钮', () => {
  const doc = makeDocument()
  global.document = doc
  const acts = []
  try {
    const keep = { bot: 'desk', id: 'g-1', name: '往「outbox」里修改文件', title: 'D:\\outbox', badges: [{ text: '桌伴' }], note: '用过 3 次' }
    const once = { bot: 'news', id: 'o-1', name: '执行「setup.exe」', title: 'D:\\setup.exe', badges: [{ text: '新闻' }], note: '允许过 1 次，最近一次 12 月 10 日 09:05' }
    const view = { keep: [keep], once: [once] }
    const handlers = { onAct: (kind, row) => acts.push([kind, row.bot, row.id]) }
    renderPerms(view, handlers)
    const list = doc.querySelector('#perm-keep')
    buttons(list)[0].dispatch('click')
    assert.deepEqual(acts, [], '点了「收回」先问，不直接收')
    assert.deepEqual(texts(list.children[0]), ['收回这条放行？', '桌伴', '往「outbox」里修改文件', '取消', '收回'])
    assert.equal(list.children[0].className, 'asking')
    assert.equal(focused?.textContent, '取消', '焦点落在「取消」上')
    buttons(list)[0].dispatch('click')
    assert.deepEqual(texts(list.children[0]), ['往「outbox」里修改文件', '桌伴', '用过 3 次', '收回'], '取消回原样')
    assert.equal(focused?.textContent, '收回')
    buttons(list)[0].dispatch('click')
    list.children[0].dispatch('keydown', { key: 'Escape' })
    assert.deepEqual(texts(list.children[0]).at(-1), '收回', 'Esc 也回原样')
    buttons(list)[0].dispatch('click')
    const [, yes] = buttons(list)
    assert.equal(yes.className, 'btn danger')
    yes.dispatch('click')
    assert.deepEqual(acts, [['revoke', 'desk', 'g-1']])
    const [keepBtn, forgetBtn] = buttons(doc.querySelector('#perm-once'))
    assert.deepEqual([keepBtn.textContent, forgetBtn.textContent], ['设为始终允许', '删除记录'])
    keepBtn.dispatch('click')
    forgetBtn.dispatch('click')
    assert.deepEqual(acts.slice(1), [['keep', 'news', 'o-1'], ['forget', 'news', 'o-1']])
  } finally {
    delete global.document
  }
})
