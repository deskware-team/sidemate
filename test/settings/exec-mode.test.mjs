// 「伙伴在我电脑上跑命令」那三档（0.5.2，设置 · 能力 · 权限页顶）：照常 / 每次都问 / 从不。
// 跟检索范围一样存 ability.json 的 execMode 字段（别的字段原样留着）；值的认定（没存过、坏文件、不认得的都当「照常」）
// 是 app/dsh/exec-mode.mjs 的 execModeOf——bot 范围插件（生成时嵌进源码）也用它，两边一个规矩

import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execModeOf } from '../../app/dsh/exec-mode.mjs'
import { loadExecMode, saveExecMode } from '../../app/settings/permissions.mjs'

const roots = []
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-exec-mode-'))
  roots.push(dir)
  return dir
}
test.after(() => {
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* Windows 上进程还占着：留给系统清 */ } }
})

test('值的认定：只认那三个；没存过、别的值、不是对象都当「照常」', () => {
  assert.equal(execModeOf(null), 'normal')
  assert.equal(execModeOf({}), 'normal')
  assert.equal(execModeOf({ execMode: 'always' }), 'always')
  assert.equal(execModeOf({ execMode: 'never' }), 'never')
  assert.equal(execModeOf({ execMode: 'always ' }), 'normal', '多一个空格不认')
  assert.equal(execModeOf({ execMode: 'ALWAYS' }), 'normal', '大小写不认')
  assert.equal(execModeOf({ execMode: '别的' }), 'normal')
  assert.equal(execModeOf([{ execMode: 'always' }]), 'normal', '数组不当对象')
})

test('读：没有这份文件、坏文件、只存过别的字段都当「照常」；存了哪档就是哪档', () => {
  const file = join(scratch(), 'ability.json')
  assert.equal(loadExecMode(file), 'normal', '还没有这份文件')
  writeFileSync(file, '{坏的', 'utf8')
  assert.equal(loadExecMode(file), 'normal', '坏文件')
  writeFileSync(file, `${JSON.stringify({ findScopes: ['C:\\资料'] })}\n`, 'utf8')
  assert.equal(loadExecMode(file), 'normal', '存过别的字段、没存 execMode')
  writeFileSync(file, `${JSON.stringify({ execMode: 'never' })}\n`, 'utf8')
  assert.equal(loadExecMode(file), 'never')
})

test('写：记下那一档、别的字段原样留着；不认得的值当「照常」存；文件还没有也能直接写', () => {
  const dir = scratch()
  const file = join(dir, 'ability.json')
  writeFileSync(file, `${JSON.stringify({ findScopes: ['C:\\资料'], tools: { web: true } }, null, 2)}\n`, 'utf8')
  assert.equal(saveExecMode(file, 'always'), 'always')
  const raw = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(raw.execMode, 'always')
  assert.deepEqual(raw.findScopes, ['C:\\资料'])
  assert.deepEqual(raw.tools, { web: true })
  assert.equal(saveExecMode(file, 'never'), 'never')
  assert.equal(loadExecMode(file), 'never')
  assert.equal(saveExecMode(file, '不认得的'), 'normal', '不认得的当「照常」存')
  assert.equal(loadExecMode(file), 'normal')
  const fresh = join(dir, '子文件夹', 'ability.json')
  assert.equal(saveExecMode(fresh, 'always'), 'always')
  assert.equal(loadExecMode(fresh), 'always')
})

// ───────── 页面那组分段按钮：假 DOM 摆一遍（画法照显示页那两组档位）─────────

class FakeNode {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase()
    this.className = ''
    this.textContent = ''
    this.children = []
    this.attributes = {}
    this.listeners = new Map()
  }
  setAttribute(name, value) { this.attributes[name] = String(value) }
  getAttribute(name) { return name in this.attributes ? this.attributes[name] : null }
  addEventListener(type, fn) { this.listeners.set(type, fn) }
  removeEventListener(type) { this.listeners.delete(type) }
  dispatch(type, extra = {}) { this.listeners.get(type)?.({ type, target: this, preventDefault() {}, ...extra }) }
  focus() { focused = this }
  get classList() {
    const set = new Set(this.className.split(/\s+/).filter(Boolean))
    return {
      add: (name) => { set.add(name); this.className = [...set].join(' ') },
      remove: (name) => { set.delete(name); this.className = [...set].join(' ') },
      toggle: (name, on) => { (on === undefined ? !set.has(name) : on) ? set.add(name) : set.delete(name); this.className = [...set].join(' ') },
      contains: (name) => set.has(name),
    }
  }
  append(...nodes) { for (const node of nodes) if (node) this.children.push(node) }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes) }
}
let focused = null

function makeDocument() {
  const byId = new Map()
  const get = (selector) => {
    if (!byId.has(selector)) byId.set(selector, new FakeNode('div'))
    return byId.get(selector)
  }
  return { createElement: (tag) => new FakeNode(tag), querySelector: get, querySelectorAll: () => [] }
}

const texts = (node, out = []) => { if (node.textContent) out.push(node.textContent); for (const child of node.children) texts(child, out); return out }

test('页面：三颗钮照 view 里的档标好选中，下面一句那档的说明；点了报给 onPick', async () => {
  global.document = makeDocument()
  const picked = []
  try {
    const { renderExecMode } = await import('../../app/settings/perms-view.js')
    renderExecMode({ execMode: 'never' }, (kind, value) => picked.push([kind, value]))
    const seg = document.querySelector('#exec-seg')
    const labels = texts(seg)
    assert.equal(seg.children.length, 3, '三档三颗钮')
    assert.ok(labels.includes('照常') && labels.includes('每次都问') && labels.includes('从不'), JSON.stringify(labels))
    const on = seg.children.map((one) => one.getAttribute('aria-checked'))
    assert.deepEqual(on, ['false', 'false', 'true'], '选中「从不」那颗')
    assert.equal(seg.children[2].className.includes('on'), true)
    assert.equal(document.querySelector('#exec-note').textContent, '一条命令都不执行，读写文件不受影响，要用时换回别的档')
    // 没给 view、给了不认得的值：当「照常」
    renderExecMode({}, (kind, value) => picked.push([kind, value]))
    assert.equal(document.querySelector('#exec-seg').children[0].getAttribute('aria-checked'), 'true')
    assert.equal(document.querySelector('#exec-note').textContent, '命令只能修改伙伴自己干活用的文件夹，要动别处会先问你')
    // 点一颗：报 kind 和值
    document.querySelector('#exec-seg').children[1].dispatch('click')
    assert.deepEqual(picked, [['exec', 'always']])
  } finally {
    delete global.document
  }
})
