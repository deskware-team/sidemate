// 小岛窗口的开合（app/pet/resize.mjs）：窗口只在开合那一瞬改一次大小。
// 长开一次开到位；收窄先等页面里的动画（CSS 把看得见的岛收窄）演完再一次缩回去；
// 出场那一下只挪位置不改大小，照老办法逐帧挪。纯逻辑：假的 BrowserWindow 记
// setBounds，假的钟走到点才走。

import assert from 'node:assert/strict'
import test from 'node:test'
import { createResize } from '../../app/pet/resize.mjs'

// 假窗：记下每次 setBounds，getBounds 回最后一次
function fakeWindow(bounds) {
  const calls = []
  let now = { ...bounds }
  return {
    calls,
    isDestroyed: () => false,
    getBounds: () => ({ ...now }),
    setBounds(next) { calls.push({ ...next }); now = { ...next } },
  }
}

// 假钟：到了点不自己走，测试里 tick 一下才走
function fakeClock() {
  let now = 0
  const jobs = []
  return {
    setTimer: (fn, ms) => { const job = { fn, at: now + ms, alive: true }; jobs.push(job); return job },
    clearTimer: (job) => { job.alive = false },
    tick(ms) {
      now += ms
      for (const job of jobs) {
        if (job.alive && job.at <= now) { job.alive = false; job.fn() }
      }
    },
  }
}

function harness(bounds, still = () => false) {
  const win = fakeWindow(bounds)
  const clock = fakeClock()
  const resize = createResize({ getWindow: () => win, still, setTimer: clock.setTimer, clearTimer: clock.clearTimer })
  return { win, clock, resize }
}

test('长开（悬停展开、拖文件张托）：窗口一次开到位，只改一次大小', () => {
  const { win, clock, resize } = harness({ x: 400, y: 0, width: 112, height: 30 })
  resize.fit({ x: 232, y: 0, width: 360, height: 30 }, 240)
  clock.tick(1000)
  assert.equal(win.calls.length, 1, '长开从头到尾只 setBounds 一次')
  assert.deepEqual(win.calls[0], { x: 232, y: 0, width: 360, height: 30 }, '直接开到展开后的大小')
})

test('收起：页面里的动画没演完窗口先不动，演完再一次缩回去', () => {
  const { win, clock, resize } = harness({ x: 232, y: 0, width: 360, height: 30 })
  let done = 0
  resize.fit({ x: 400, y: 0, width: 112, height: 30 }, 200, () => { done += 1 })
  assert.equal(win.calls.length, 0, '动画期间窗口不动')
  clock.tick(199)
  assert.equal(win.calls.length, 0, '还差 1ms：仍不动')
  clock.tick(1)
  assert.equal(win.calls.length, 1, '演完了：缩一次')
  assert.deepEqual(win.calls[0], { x: 400, y: 0, width: 112, height: 30 })
  assert.equal(done, 1, '落定后的回调（任务窗重摆）调了')
})

test('收起等的中途又长开：原来那下缩不来了，停在长开的大小', () => {
  const { win, clock, resize } = harness({ x: 232, y: 0, width: 360, height: 30 })
  resize.fit({ x: 400, y: 0, width: 112, height: 30 }, 200)
  resize.fit({ x: 0, y: 0, width: 420, height: 30 }, 240)
  clock.tick(1000)
  assert.equal(win.calls.length, 1, '只有长开那一次')
  assert.equal(win.calls[0].width, 420, '没收回去')
})

test('关了「显示动画」：不等页面，立刻落位', () => {
  const { win, clock, resize } = harness({ x: 232, y: 0, width: 360, height: 30 }, () => true)
  resize.fit({ x: 400, y: 0, width: 112, height: 30 }, 200)
  clock.tick(0)
  assert.equal(win.calls.length, 1)
  assert.equal(win.calls[0].width, 112)
})

test('要立刻的那下（拖着收、量完宽重来、换小岛大小那档）：不看宽窄直接摆', () => {
  const { win, clock, resize } = harness({ x: 232, y: 0, width: 360, height: 30 })
  resize.set({ x: 400, y: 0, width: 112, height: 30 })
  clock.tick(1000)
  assert.equal(win.calls.length, 1)
  assert.deepEqual(win.calls[0], { x: 400, y: 0, width: 112, height: 30 })
})

test('窗口没了：什么都不做也不炸', () => {
  const clock = fakeClock()
  const resize = createResize({ getWindow: () => null, setTimer: clock.setTimer, clearTimer: clock.clearTimer })
  resize.fit({ x: 0, y: 0, width: 112, height: 30 }, 200)
  clock.tick(1000)
  resize.set({ x: 0, y: 0, width: 112, height: 30 })
  resize.slide({ x: 0, y: 0, width: 112, height: 30 }, 320, (t) => t)
})

test('出场：一帧一帧挪位置，从头到尾不改大小', () => {
  const win = fakeWindow({ x: 600, y: -30, width: 112, height: 30 })
  let t = 0
  let loopFn = null
  const resize = createResize({
    getWindow: () => win,
    now: () => t,
    setTimer: () => null,
    clearTimer: () => {},
    setLoop: (fn) => { loopFn = fn; return fn },
    clearLoop: () => { loopFn = null },
  })
  resize.slide({ x: 600, y: 0, width: 112, height: 30 }, 320, (x) => x)
  const run = () => { if (loopFn) loopFn() } // 走一格帧循环
  t = 0
  run()
  t = 160
  run()
  t = 320
  run()
  assert.ok(win.calls.length >= 3, '一帧一帧挪')
  for (const call of win.calls) {
    assert.equal(call.width, 112, '宽没变')
    assert.equal(call.height, 30, '高没变')
  }
  assert.ok(win.calls.some((call) => call.y > -30 && call.y < 0), '中间确实在挪')
  assert.deepEqual(win.calls[win.calls.length - 1], { x: 600, y: 0, width: 112, height: 30 }, '最后落定贴顶')
})
