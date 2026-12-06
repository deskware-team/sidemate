// 长 md 的 Ctrl+F：md 切成一段一段往下画（app/preview/page-views.js 的 markdownDoc），
// findInPage 只找得到画出来的。查找时没画的段里有这个词，就只往下画到含下一处的那一段再找；
// 「下一个」到了画出来的最后一处、后面还有时同理；数字后面写「下面还有」，不让人以为后面没了。
// page-find.js 要 window.preview 和几个元素：这里用假的，假的 findInPage 照 Chromium 的样子数、往前往后走、到头绕回。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createFind } from '../../app/preview/page-find.js'

const read = (rel) => readFileSync(fileURLToPath(new URL(`../../app/preview/${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms))

function element() {
  const el = { value: '', textContent: '', hidden: true, inert: false, focused: 0, on: {} }
  el.addEventListener = (type, fn) => { el.on[type] = fn }
  el.focus = () => { el.focused += 1 }
  el.select = () => {}
  return el
}

// 一份切成 chunks 段的 md，先画了前 drawn 段；ahead 是 markdownDoc 给查找的那两样（问没画的段里有没有、往下画到含它的那一段）
function fakeDoc(chunks, drawn = 1) {
  let found = () => {}
  let active = 0
  const doc = { drawn }
  const later = (query) => chunks.findIndex((one, at) => at >= doc.drawn && one.toLowerCase().includes(query.toLowerCase()))
  doc.ahead = {
    has: (query) => later(query) >= 0,
    draw: (query) => { const at = later(query); if (at >= 0) doc.drawn = at + 1; return at >= 0 },
  }
  globalThis.window = {
    preview: {
      onFound: (fn) => { found = fn },
      // 跟 Chromium 一样只找画出来的、不分大小写：换了词从第一处找起，同一个词往后 / 往前走一处，到头绕回
      find: (query, { forward, findNext }) => {
        const text = chunks.slice(0, doc.drawn).join('\n').toLowerCase()
        const matches = query === '' ? 0 : text.split(query.toLowerCase()).length - 1
        if (matches === 0) active = 0
        else if (!findNext || active === 0) active = forward ? 1 : matches
        else active = forward ? (active % matches) + 1 : ((active + matches - 2) % matches) + 1
        setTimeout(() => found({ active, matches, final: true }), 1)
      },
    },
  }
  return doc
}

// 查找条；enter 是在框里按回车（shift：上一个），等这一次找完再回查找条上的字
function finder(doc) {
  const els = { bar: element(), input: element(), count: element(), prev: element(), next: element(), close: element() }
  createFind({ ...els, ahead: () => doc.ahead })
  return async (query, shift = false) => {
    const before = els.input.focused
    els.input.value = query
    els.input.on.keydown({ key: 'Enter', shiftKey: shift, isComposing: false, preventDefault() {} })
    for (let at = 0; at < 400 && els.input.focused === before; at += 1) await sleep(5)
    return els.count.textContent
  }
}

// 10 段，「关键词」只在第 6 段和第 9 段（下标 5、8）；先只画了第 1 段
const CHUNKS = Array.from({ length: 10 }, (_, at) => `## 第 ${at + 1} 段\n\n正文${at === 5 || at === 8 ? '，这里有关键词' : ''}`)

test('没画的段里有：只往下画到含下一处的那一段再找，不一下画完；数字后面写「下面还有」', async () => {
  const doc = fakeDoc(CHUNKS)
  const enter = finder(doc)
  assert.equal(await enter('关键词'), '1/1，下面还有')
  assert.equal(doc.drawn, 6)
  // 「下一个」到了画出来的最后一处、后面还有：画到第 9 段再走，不绕回第一处
  assert.equal(await enter('关键词'), '2/2')
  assert.equal(doc.drawn, 9)
  // 后面没了：照 Chromium 绕回第一处，也不再往下画
  assert.equal(await enter('关键词'), '1/2')
  assert.equal(doc.drawn, 9)
})

test('画出来的部分已经有：不多画，只提一句「下面还有」；不分大小写；哪儿都没有就说没找到', async () => {
  const chunks = ['Sidemate 开头', '中间', '结尾的 SIDEMATE']
  const doc = fakeDoc(chunks)
  const enter = finder(doc)
  assert.equal(await enter('sidemate'), '1/1，下面还有')
  assert.equal(doc.drawn, 1)
  // 往上找（Shift+回车）不往下画
  assert.equal(await enter('sidemate', true), '1/1，下面还有')
  assert.equal(doc.drawn, 1)
  assert.equal(await enter('哪儿都没有'), '没找到')
  assert.equal(doc.drawn, 1)
})

test('不是长 md（网页、文本、分页文档）：没有 ahead，照旧只交给 findInPage', async () => {
  const doc = fakeDoc(['一段 关键词'])
  doc.ahead = null
  const enter = finder(doc)
  assert.equal(await enter('关键词'), '1/1')
})

test('页面：md 那一块把 ahead 挂在 .mddoc 上（按原文分段查，./text.mjs 的 chunkWith），查找条从画布里拿', () => {
  const views = read('page-views.js')
  const md = views.slice(views.indexOf('export function markdownDoc('), views.indexOf('export function webView('))
  assert.match(md, /doc\.ahead = \{/)
  assert.match(md, /chunkWith\(chunks, next, query\)/)
  // 只画到含下一处的那一段
  assert.match(md, /while \(next <= at\) add\(\)/)
  assert.match(read('page.js'), /ahead: \(\) => els\.content\.querySelector\('\.mddoc'\)\?\.ahead/)
})
