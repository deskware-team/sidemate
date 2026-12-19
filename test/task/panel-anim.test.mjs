// 面板垂下来 / 往上收（app/task/panel-anim.mjs）：
// 放完了就落定；放不完（窗被别的窗压着、页面被判成看不见，动画的时间线停住）也有兜底：
// 到点也落定，面板别卡在 enter / leave（任务窗露着，页面一片空白）。

import assert from 'node:assert/strict'
import test from 'node:test'
import { ANIM_FALLBACK_MS, createPanelAnim } from '../../app/task/panel-anim.mjs'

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

// 假面板：记类名，记放没放动画
function fakePanel({ name = 'win-drop', playState = 'running', finish = true } = {}) {
  const classes = new Set(['closed'])
  const listeners = {}
  const anim = {
    animationName: name,
    playState,
    reversed: 0,
    cancelled: 0,
    reverse: () => { anim.reversed += 1 },
    cancel: () => { anim.cancelled += 1 },
    addEventListener: (kind, fn) => { listeners[kind] = fn },
  }
  const panel = {
    classes,
    offsetHeight: 100,
    classList: {
      add: (one) => classes.add(one),
      remove: (...ones) => ones.forEach((one) => classes.delete(one)),
      toggle: (one, on) => { if (on) classes.add(one); else classes.delete(one) },
    },
    getAnimations: () => [anim],
    addEventListener: (kind, fn) => { listeners[`panel:${kind}`] = fn },
    anim,
    // 动画放完了（CSS 的 animationend 走这里）
    ended: () => { if (listeners['panel:animationend']) listeners['panel:animationend']({ target: panel, animationName: name }) },
  }
  // 动画自己放完（Web Animations 的 finish）
  panel.finish = () => { if (finish && listeners.finish) listeners.finish() }
  return panel
}

test('垂下来：放完了落定，面板是展开的样子', () => {
  const { timers, advance } = clock()
  const panel = fakePanel()
  const anim = createPanelAnim({ panel, timers })
  anim.play('in')
  assert.ok(panel.classes.has('enter'), '该放一段垂下来的动画')
  panel.finish()
  assert.ok(!panel.classes.has('enter'), '放完了该落定')
  assert.ok(!panel.classes.has('closed'), '落定后是展开的')
  advance(ANIM_FALLBACK_MS * 2)
  assert.ok(!panel.classes.has('enter'), '兜底不该再动落定的样子')
})

test('动画冻住了（页面被判成看不见）：到点也落定，面板不卡在 enter', () => {
  const { timers, advance } = clock()
  const panel = fakePanel({ finish: false })
  const anim = createPanelAnim({ panel, timers })
  anim.play('in')
  assert.ok(panel.classes.has('enter'), '刚放的时候是 enter')
  advance(ANIM_FALLBACK_MS - 1)
  assert.ok(panel.classes.has('enter'), '还没到点，先不动')
  advance(1)
  assert.ok(!panel.classes.has('enter'), '到点该落定，别卡在 enter')
  assert.ok(!panel.classes.has('closed'), '落定后是展开的（任务窗露着，页面看得见）')
})

test('往上收：放完了落定，面板是收起的样子', () => {
  const { timers, advance } = clock()
  const panel = fakePanel({ name: 'win-up' })
  const anim = createPanelAnim({ panel, timers })
  anim.play('out')
  assert.ok(panel.classes.has('leave'), '该放一段往上的动画')
  panel.finish()
  assert.ok(panel.classes.has('closed'), '收完了该是收起的')
  assert.ok(!panel.classes.has('leave'), '落定了就不该还留着 leave')
  advance(ANIM_FALLBACK_MS * 2)
  assert.ok(panel.classes.has('closed'), '兜底不该把收起的面板又摆出来')
})

test('中途改了方向：倒着走，倒完也落定', () => {
  const { timers, advance } = clock()
  const panel = fakePanel({ finish: false })
  const anim = createPanelAnim({ panel, timers })
  anim.play('in')
  anim.play('out')
  assert.equal(panel.anim.reversed, 1, '该倒着走')
  advance(ANIM_FALLBACK_MS)
  assert.ok(panel.classes.has('closed'), '倒着走完该是收起的')
})

test('关了「显示动画」：直接落定，不放动画', () => {
  const { timers, advance } = clock()
  const panel = fakePanel()
  const anim = createPanelAnim({ panel, timers, reduce: () => true })
  anim.play('in')
  assert.ok(!panel.classes.has('enter'), '不该放动画')
  assert.ok(!panel.classes.has('closed'), '该直接是展开的')
  advance(ANIM_FALLBACK_MS * 2)
  assert.ok(!panel.classes.has('closed'), '别又收起来了')
})

test('默认计时器在页面里也能用（12-16 鬼窗根因）：window.setTimeout 不能挂在别的对象上调用，兜底照样设得上、到点落定', async () => {
  // 照 Chromium 的规矩：setTimeout / clearTimeout 的 this 不是全局就抛「Illegal invocation」（Node 里不抛，原来的测试测不出）
  const realSet = globalThis.setTimeout
  const realClear = globalThis.clearTimeout
  const strict = (real) => function (...args) {
    if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation')
    return real(...args)
  }
  globalThis.setTimeout = strict(realSet)
  globalThis.clearTimeout = strict(realClear)
  try {
    // 动画冻住（窗被压着、页面被判成看不见）：放不完，等兜底
    const panel = fakePanel({ finish: false })
    const run = createPanelAnim({ panel })
    assert.doesNotThrow(() => run.play('in'))
    assert.ok(panel.classes.has('enter'), '开始放')
    await new Promise((done) => realSet(done, ANIM_FALLBACK_MS + 80))
    assert.equal(panel.classes.has('enter'), false, '到点落定，不卡在半截')
    assert.equal(panel.classes.has('closed'), false)
    // 往上收、半路又垂下来：反方向、停掉旧兜底都不抛
    const other = createPanelAnim({ panel: fakePanel({ name: 'win-up', finish: false }) })
    assert.doesNotThrow(() => other.play('out'))
  } finally {
    globalThis.setTimeout = realSet
    globalThis.clearTimeout = realClear
  }
})
