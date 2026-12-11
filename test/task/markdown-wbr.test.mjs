// 一长串中文标点卡住排版：一行里连着几千个「）」「。」「”」，Chromium 找不到能断的地方又要自动折行，
// 一个字一个字地试，实测 2000 个 0.15 秒、4000 个 1.2 秒、8000 个 11.6 秒（任务窗回话、预览窗的 md 和纯文本都一样）。
// app/task/markdown-view.js 的 breakableText / breakableParts：这种标点连着 32 个以上时每 16 个插一个 <wbr>，
// 复制出来的字一个不多一个不少。任务窗「我说的」气泡（app/task/task.js）也用 breakableText。

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { breakableParts } from '../../app/task/markdown-view.js'

const VIEW = readFileSync(fileURLToPath(new URL('../../app/task/markdown-view.js', import.meta.url)), 'utf8')
const PREVIEW = readFileSync(fileURLToPath(new URL('../../app/preview/page-views.js', import.meta.url)), 'utf8')

const join = (parts) => parts.filter((one) => one !== null).join('')

test('普通的字、短的标点、英文标点不动：就是一截', () => {
  for (const text of ['', '你好，世界。', '（一）、（二）。', 'a'.repeat(10000), '!'.repeat(5000), '…'.repeat(3000), '—'.repeat(3000), '汉'.repeat(5000), '。'.repeat(31)]) {
    assert.deepEqual(breakableParts(text), [text], text.slice(0, 10))
  }
})

test('中文标点连着 32 个以上：每 16 个插一个 <wbr>（null），拼回去就是原文', () => {
  const run = '）。'.repeat(20)
  const parts = breakableParts(`前面${run}后面`)
  assert.equal(join(parts), `前面${run}后面`)
  assert.deepEqual(parts, ['前面', run.slice(0, 16), null, run.slice(16, 32), null, run.slice(32), '后面'])
  // 几类都算：句号、顿号、逗号、冒号、分号、全角括号、书名号、引号
  for (const ch of ['。', '、', '，', '：', '；', '（', '）', '《', '》', '「', '」', '【', '】', '“', '”', '‘', '’', '［', '］']) {
    const text = ch.repeat(40)
    const out = breakableParts(text)
    assert.equal(join(out), text, ch)
    assert.ok(out.includes(null), ch)
  }
  // 很长的：没有一截超过 16 个字
  const long = breakableParts('）'.repeat(100000))
  assert.ok(long.every((one) => one === null || one.length <= 16))
  assert.equal(join(long).length, 100000)
})

test('够快：20 万字里找这种串也就几毫秒', () => {
  const text = `${'正常的一段话，有标点。'.repeat(18000)}${'。'.repeat(2000)}`
  const start = performance.now()
  const parts = breakableParts(text)
  assert.ok(performance.now() - start < 100)
  assert.equal(join(parts), text)
})

test('markdownEl 里放字的地方都走 breakableText（任务窗回话）；预览的纯文本和 CSV 表格也走', () => {
  assert.match(VIEW, /node\.append\(breakableText\(one\.text\)\)/)
  assert.match(VIEW, /strong\.append\(breakableText\(one\.text\)\)/)
  assert.match(VIEW, /code\.append\(breakableText\(one\.text\)\)/)
  assert.match(VIEW, /a\.append\(breakableText\(show\)\)/)
  assert.equal(/document\.createTextNode\(one\.text\)/.test(VIEW), false)
  assert.match(PREVIEW, /pre\.append\(breakableText\(text\)\)/)
  // CSV 格子里的字包在一层 .cv 里（定宽窄），也走 breakableText
  assert.match(PREVIEW, /box\.append\(breakableText\(value\)\)/)
})
