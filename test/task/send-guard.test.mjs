// 双击「发送」：第二下会点在同一位置的「停止」上，把刚发出去的活停掉。
// 停止钮刚露出来那半秒里点了不算数（露出来不够 delay 毫秒就不让停）。
// 输入框里只有空格、换行、零宽字符时不算有字，发不出去。纯逻辑，不碰 DOM。

import assert from 'node:assert/strict'
import test from 'node:test'
import { STOP_DELAY_MS, createStopGuard, isBlank } from '../../app/task/send-guard.mjs'

// 假钟：now 回现在的毫秒数，自己往前拨
function fakeClock(start = 0) {
  let t = start
  return { now: () => t, at: (ms) => { t = ms } }
}

test('停止钮刚露出来：半秒内点了不算数', () => {
  const clock = fakeClock()
  const guard = createStopGuard({ now: clock.now })
  guard.shown()
  clock.at(150)
  assert.equal(guard.canStop(), false)
  clock.at(250)
  assert.equal(guard.canStop(), false)
  clock.at(499)
  assert.equal(guard.canStop(), false)
})

test('露出来够半秒：点了就真停', () => {
  const clock = fakeClock()
  const guard = createStopGuard({ now: clock.now })
  guard.shown()
  clock.at(500)
  assert.equal(guard.canStop(), true)
  clock.at(600)
  assert.equal(guard.canStop(), true)
})

test('藏起来再露出来：重新计时', () => {
  const clock = fakeClock()
  const guard = createStopGuard({ now: clock.now })
  guard.shown()
  clock.at(600)
  assert.equal(guard.canStop(), true)
  guard.hidden()
  assert.equal(guard.canStop(), false)
  guard.shown()
  clock.at(700)
  assert.equal(guard.canStop(), false)
  clock.at(1100)
  assert.equal(guard.canStop(), true)
})

test('一直露着：反复调 shown() 不重置时间', () => {
  const clock = fakeClock()
  const guard = createStopGuard({ now: clock.now })
  guard.shown()
  clock.at(300)
  guard.shown()
  clock.at(499)
  assert.equal(guard.canStop(), false)
  clock.at(500)
  assert.equal(guard.canStop(), true)
})

test('藏着的时候：点了也不停', () => {
  const clock = fakeClock()
  const guard = createStopGuard({ now: clock.now })
  clock.at(1000)
  assert.equal(guard.canStop(), false)
})

test('默认半秒', () => {
  assert.equal(STOP_DELAY_MS, 500)
})

test('只有空白和零宽字符：算没字', () => {
  assert.equal(isBlank(''), true)
  assert.equal(isBlank('  '), true)
  assert.equal(isBlank('\n\t'), true)
  assert.equal(isBlank('\u200b'), true)
  assert.equal(isBlank(' \u200b\u2060\ufeff '), true)
  assert.equal(isBlank(null), true)
  assert.equal(isBlank(undefined), true)
})

test('真有字：不算没字', () => {
  assert.equal(isBlank('a'), false)
  assert.equal(isBlank(' 你好 '), false)
  assert.equal(isBlank('\u200ba'), false)
  assert.equal(isBlank('0'), false)
})
