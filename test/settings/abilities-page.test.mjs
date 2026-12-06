// 能力页的技能列表这一条链：从文件夹和从压缩包各导一个同名技能，
// 页面上的两行要分得清。
// 这里走的是整条链：导入 → 记下来处 → 列出来 → 页面画出来。
// 少一环，页面上就会又变成两个一样的名字，看不出哪个来自哪个。
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { importSkill, listSkills } from '../../app/abilities/skills.mjs'
import { skillRows } from '../../app/settings/abilities.mjs'
import { renderAbilities } from '../../app/settings/abilities-view.js'

// 够摆列表的假 DOM：页面把行摆进 #ab-skills 这些列表里
class FakeNode {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase()
    this.className = ''
    this.textContent = ''
    this.children = []
    this.parentNode = null
    this.attributes = {}
  }

  setAttribute(name, value) { this.attributes[name] = String(value) }
  addEventListener() { /* 摆样子用，点了不用管 */ }
  append(...nodes) {
    for (const node of nodes) {
      if (!node) continue
      node.parentNode = this
      this.children.push(node)
    }
  }

  replaceChildren(...nodes) {
    this.children = []
    this.append(...nodes)
  }
}

// 假 document：按选择器记住同一个列表节点（页面重画时还是那个）
function makeDocument() {
  const lists = new Map()
  return {
    body: new FakeNode('body'),
    createElement(tag) { return new FakeNode(tag) },
    querySelector(selector) {
      if (!lists.has(selector)) lists.set(selector, new FakeNode('ul'))
      return lists.get(selector)
    },
  }
}

// 树里某个 class 的文字，按画的顺序
function textsOf(node, className, out = []) {
  if (node.className === className) out.push(node.textContent)
  for (const child of node.children) textsOf(child, className, out)
  return out
}

// 拼一个只有一个文件、不压缩的 zip（导入只认 stored 和 deflate）
function storedZip(name, data) {
  const file = Buffer.from(name, 'utf8')
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(20, 4)
  local.writeUInt32LE(data.length, 18)
  local.writeUInt32LE(data.length, 22)
  local.writeUInt16LE(file.length, 26)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50, 0)
  central.writeUInt16LE(file.length, 28)
  central.writeUInt32LE(data.length, 24)
  central.writeUInt32LE(data.length, 20)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(1, 8)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(46 + file.length, 12)
  end.writeUInt32LE(30 + file.length + data.length, 16)
  return Buffer.concat([local, file, data, central, file, end])
}

test('同名技能从文件夹和从压缩包各导一个：页面上摆两行，第二行写各来自哪儿', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidemate-ability-page-'))
  try {
    const user = join(dir, 'user')
    const stateFile = join(dir, 'ability.json')

    // 文件夹里的一个：SKILL.md 里的名字是中文，导入后 id 兜底成 imported-skill
    const folder = join(dir, 'from-folder', '周报写法')
    mkdirSync(folder, { recursive: true })
    const body = '---\nname: 周报写法\ndescription: 照老规矩写周报\n---\n\n正文第一行。\n'
    writeFileSync(join(folder, 'SKILL.md'), body, 'utf8')
    const first = importSkill(folder, user, { stateFile })
    assert.equal(first.ok, true, '文件夹里的那个要导得进来')

    // 压缩包里的一个：同一个名字，来源是压缩包
    const zip = join(dir, '周报写法.zip')
    writeFileSync(zip, storedZip('周报写法/SKILL.md', Buffer.from(body, 'utf8')))
    const second = importSkill(zip, user, { stateFile })
    assert.equal(second.ok, true, '压缩包里的那个也要导得进来')
    assert.notEqual(first.id, second.id, '两个都要留下，不能互相顶掉')

    const rows = skillRows(listSkills({ bundledDir: '', recommendedDir: '', userDir: user, stateFile }))
    const doc = makeDocument()
    global.document = doc
    renderAbilities({ skills: rows, tools: [], mcp: [] })

    const list = doc.querySelector('#ab-skills')
    const names = textsOf(list, 'name')
    assert.equal(names.length, 2, '两个同名技能都摆出来了')
    assert.ok(names.every((one) => one.includes('周报写法')), '两行的名字一样')
    const notes = textsOf(list, 'note')
    assert.equal(notes.length, 2, '两行都有第二行')
    assert.ok(notes.some((one) => one.includes('来自文件夹')), '有一行写着来自文件夹')
    assert.ok(notes.some((one) => one.includes('来自压缩包')), '有一行写着来自压缩包')
  } finally {
    rmSync(dir, { recursive: true, force: true })
    delete global.document
  }
})
