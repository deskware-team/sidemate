// node --test test/main/stall.test.mjs
// 主进程卡顿观察算不算「程序卡住」：睡眠、锁屏中不算，醒来头 10 秒不算，单次超过 60 秒不算
import assert from 'node:assert/strict'
import test from 'node:test'
import { justWoke, noteWake, WAKE_WINDOW_MS } from '../../app/main/stall.mjs'

test('刚醒来：30 秒内 justWoke 为真（任务窗的「没响应」不算卡住），过了就不算；没醒过就是假', () => {
  assert.equal(justWoke(1_000), false, '还没记过醒来')
  noteWake(100_000)
  assert.equal(justWoke(100_000 + 5_000), true)
  assert.equal(justWoke(100_000 + WAKE_WINDOW_MS + 1), false)
})
import { HANG_MS, SLEEP_MS, SLOW_MS, WAKE_QUIET_MS, stallKind } from '../../app/main/stall.mjs'

test('平时：150ms 以下不记，150ms 起只进 perf.log，2 秒起算卡住一次', () => {
  const now = 1_000_000
  assert.equal(stallKind(SLOW_MS - 1, { now }), '')
  assert.equal(stallKind(SLOW_MS, { now }), 'slow')
  assert.equal(stallKind(HANG_MS - 1, { now }), 'slow')
  assert.equal(stallKind(HANG_MS, { now }), 'hang')
  assert.equal(stallKind(30_000, { now }), 'hang')
  assert.equal(stallKind(SLEEP_MS, { now }), 'hang')
})

test('单次超过 60 秒：只会是睡眠、挂起，不算卡住，也不进 perf.log', () => {
  assert.equal(stallKind(SLEEP_MS + 1, { now: 1_000_000 }), '')
  assert.equal(stallKind(8 * 3600_000, { now: 1_000_000 }), '', '睡了一整夜')
})

test('睡着、锁屏中：量到多少都不算', () => {
  assert.equal(stallKind(5000, { now: 1_000_000, paused: true }), '')
  assert.equal(stallKind(300, { now: 1_000_000, paused: true }), '')
})

test('醒来、解锁后头 10 秒：量到的不算；过了这段照常算', () => {
  const woke = 1_000_000
  const quietUntil = woke + WAKE_QUIET_MS
  assert.equal(stallKind(5000, { now: woke, quietUntil }), '')
  assert.equal(stallKind(5000, { now: quietUntil - 1, quietUntil }), '')
  assert.equal(stallKind(5000, { now: quietUntil, quietUntil }), 'hang')
  assert.equal(stallKind(300, { now: quietUntil + 5000, quietUntil }), 'slow')
})

test('量出来的不是数：不记', () => {
  assert.equal(stallKind(Number.NaN, { now: 1 }), '')
  assert.equal(stallKind(undefined, { now: 1 }), '')
})
