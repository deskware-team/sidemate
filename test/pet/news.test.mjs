// 小岛红点的判断：有没看的新闻才亮；正在干活的先等，活干完再亮。
// 纯逻辑（app/pet/news.mjs），不碰盘。

import assert from 'node:assert/strict'
import test from 'node:test'

import { createNewsGate, newsDotOf } from '../../app/pet/news.mjs'

test('红点：有没看的新闻才亮；正在干活的先等，活干完再亮', () => {
  assert.deepEqual(newsDotOf({ pending: true, busy: false }), { dot: true, hold: false })
  assert.deepEqual(newsDotOf({ pending: true, busy: true }), { dot: false, hold: true })
  assert.deepEqual(newsDotOf({ pending: false, busy: false }), { dot: false, hold: false })
  assert.deepEqual(newsDotOf({ pending: false, busy: true }), { dot: false, hold: false })
})

test('任务窗开着时新闻不上小岛；开着时来的收起来也不补；收着时来的没看，收起来照旧亮（12-10）', () => {
  // 收着时来的：亮；开窗：不亮；没切过去看就收起：再亮；看过了（unread 没了）：不亮
  let gate = createNewsGate()
  assert.equal(gate(true, false), true)
  assert.equal(gate(true, true), false)
  assert.equal(gate(true, false), true, '开过窗但没切过去看：还算没看')
  assert.equal(gate(false, false), false)
  // 开着时来的：开着不亮，收起来也不补（左边头像栏上冒过「有新消息」了）
  gate = createNewsGate()
  assert.equal(gate(false, true), false)
  assert.equal(gate(true, true), false)
  assert.equal(gate(true, false), false)
  // 看过以后，收着时又来了新的一批：照旧亮
  assert.equal(gate(false, false), false)
  assert.equal(gate(true, false), true)
})
