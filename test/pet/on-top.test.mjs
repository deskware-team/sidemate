// 小岛右键菜单里的「置顶」
// 菜单里有这一项（右边一个小开关）、开没开跟存的值一致、切换会调 setAlwaysOnTop 对应参数。

import assert from 'node:assert/strict'
import test from 'node:test'
import { petMenuItems } from '../../app/pet/menu.mjs'
import { applyOnTop, createOnTop, onTopFromPlace, ON_TOP_LEVEL } from '../../app/pet/on-top.mjs'

// 假的窗：只记 setAlwaysOnTop 调了什么
function fakeWindow() {
  const calls = []
  return {
    calls,
    isDestroyed: () => false,
    setAlwaysOnTop: (...args) => calls.push(args),
  }
}

function topItem(items) {
  const item = items.find((one) => one.label === '置顶')
  assert.ok(item, '菜单里没有「置顶」')
  return item
}

test('右键菜单里有「置顶」这一项，是开关，默认开着；读屏念开没开', () => {
  const items = petMenuItems({ onTop: true })
  const item = topItem(items)
  assert.equal(item.toggle, true)
  assert.equal(item.on, true)
  assert.equal(item.say, '置顶，开')
  assert.equal(topItem(petMenuItems({ onTop: false })).say, '置顶，关')
  // 别的项还在
  assert.deepEqual(
    items.map((one) => one.label || one.id),
    ['设置', '置顶', 'sep', '退出'],
  )
})

test('右键菜单：设置、置顶、退出；没有「最近」「新任务」，也没有「新闻」（12-11：新闻是头像栏里的伙伴，有新的小岛亮红点）', () => {
  const items = petMenuItems({ onTop: true, news: { dot: true } })
  assert.deepEqual(
    items.map((one) => one.label || one.id),
    ['设置', '置顶', 'sep', '退出'],
  )
  assert.equal(items.some((one) => one.dot), false)
})

test('开没开跟存的值一致：存了关就是关，没存过就默认开着', () => {
  assert.equal(onTopFromPlace(null), true)
  assert.equal(onTopFromPlace({}), true)
  assert.equal(onTopFromPlace({ onTop: true }), true)
  assert.equal(onTopFromPlace({ onTop: false }), false)
  assert.equal(topItem(petMenuItems({ onTop: false })).on, false)
  assert.equal(topItem(petMenuItems({ onTop: onTopFromPlace({ onTop: false }) })).on, false)
})

test('切一下会调 setAlwaysOnTop：开着用 screen-saver 层级，关了就退回普通', () => {
  const win = fakeWindow()
  const top = createOnTop({ initial: true, getWindows: () => [win] })

  top.set(!top.onTop)
  assert.deepEqual(win.calls, [[false]])
  assert.equal(top.onTop, false)
  assert.equal(topItem(petMenuItems({ onTop: top.onTop })).on, false)

  top.set(!top.onTop)
  assert.deepEqual(win.calls, [[false], [true, ON_TOP_LEVEL]])
  assert.equal(top.onTop, true)
})

test('勾选状态存下来：换一次记一次，下次启动照存的来', () => {
  const saved = []
  const top = createOnTop({ initial: true, persist: (value) => saved.push(value) })
  top.set(false)
  top.set(true)
  assert.deepEqual(saved, [false, true])
  // 下次启动：存的是 false 就默认不勾
  const next = createOnTop({ initial: onTopFromPlace({ onTop: saved[saved.length - 1] }) })
  assert.equal(next.onTop, true)
  const off = createOnTop({ initial: onTopFromPlace({ onTop: false }) })
  assert.equal(off.onTop, false)
})

test('层级：勾上是 screen-saver（压得住别的置顶窗），不勾就是普通窗口', () => {
  assert.equal(ON_TOP_LEVEL, 'screen-saver')
  const win = fakeWindow()
  applyOnTop(win, true)
  applyOnTop(win, false)
  assert.deepEqual(win.calls, [[true, 'screen-saver'], [false]])
})

test('窗已经没了就别再设层级', () => {
  const gone = { isDestroyed: () => true, setAlwaysOnTop: () => assert.fail('不该再设') }
  assert.equal(applyOnTop(gone, true), false)
  assert.equal(applyOnTop(null, true), false)
})
