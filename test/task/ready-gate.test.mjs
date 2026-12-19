// 开任务窗时等页面说 ready：最多等 1.5 秒，到点也当它好了（页面迟迟不说也别让用户白等）

import assert from 'node:assert/strict'
import test from 'node:test'
import { createReadyGate, READY_WAIT_MS } from '../../app/task/ready-gate.mjs'

// 假时钟：setTimeout / clearTimeout 都记在这儿，advance(毫秒) 就往前拨
function clock() {
  const jobs = new Map()
  let at = 0
  let seq = 0
  const add = (fn, ms) => {
    seq += 1
    jobs.set(seq, { fn, at: at + (ms || 0) })
    return seq
  }
  const timers = {
    setTimeout: (fn, ms) => add(fn, ms || 0),
    clearTimeout: (handle) => jobs.delete(handle),
  }
  const advance = (ms) => {
    const target = at + ms
    for (;;) {
      const due = [...jobs.entries()].filter(([, job]) => job.at <= target).sort((a, b) => a[1].at - b[1].at)[0]
      if (!due) break
      const [handle, job] = due
      jobs.delete(handle)
      at = job.at
      job.fn()
    }
    at = target
  }
  return { timers, advance }
}

test('页面一直不说 ready：到点也当它好了，露脸', () => {
  const { timers, advance } = clock()
  let fired = 0
  const gate = createReadyGate({ timers, onTimeout: () => { fired += 1 } })
  gate.arm()
  assert.equal(gate.armed(), true)
  advance(READY_WAIT_MS - 1)
  assert.equal(fired, 0, '还没到点就当好了')
  advance(1)
  assert.equal(fired, 1, '到点该叫一声')
  assert.equal(gate.armed(), false)
})

test('页面说了 ready：不等了', () => {
  const { timers, advance } = clock()
  let fired = 0
  const gate = createReadyGate({ timers, onTimeout: () => { fired += 1 } })
  gate.arm()
  gate.clear()
  advance(READY_WAIT_MS * 2)
  assert.equal(fired, 0, '页面说了 ready 还等着，白等一场')
})

test('再点一次小岛：只留一个定时器', () => {
  const { timers, advance } = clock()
  let fired = 0
  const gate = createReadyGate({ timers, onTimeout: () => { fired += 1 } })
  gate.arm()
  gate.arm()
  advance(READY_WAIT_MS)
  assert.equal(fired, 1, '露脸了两次')
})
